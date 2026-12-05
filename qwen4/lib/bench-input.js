import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { request } from 'node:http';
import { gunzipSync } from 'node:zlib';
import { sampling } from './reasoning.js';

export const benchmarkPromptTokens = 32768;
export const deepPromptTokens = 943718;

export async function nativeJson(state, path, body) {
  const serialized = JSON.stringify(body);
  // A non-streaming reply can spend several minutes processing 32K tokens before its first header.
  const response = await new Promise((resolve, reject) => {
    const req = request({
      hostname: '127.0.0.1', port: state.port, path,
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        Authorization: 'Bearer ' + state.apiKey,
        'Content-Type': 'application/json',
        ...(serialized === undefined ? {} : { 'Content-Length': Buffer.byteLength(serialized) }),
      },
      signal: AbortSignal.timeout(24 * 60 * 60 * 1000),
    }, resolve);
    req.on('error', reject);
    req.end(serialized);
  });
  const chunks = [];
  for await (const chunk of response) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString('utf8');
  if (response.statusCode < 200 || response.statusCode >= 300)
    throw Error(`${path} HTTP ${response.statusCode}: ${text.slice(0, 650)}`);
  return JSON.parse(text);
}

async function rendered(state, content, effort) {
  const messages = [{ role: 'user', content }];
  const { prompt } = await nativeJson(
    state,
    '/apply-template',
    sampling({ messages }, effort, state.engine),
  );
  const { tokens } = await nativeJson(state, '/tokenize', {
    content: prompt,
    add_special: true,
    parse_special: true,
  });
  return { messages, prompt, ids: tokens, length: tokens.length };
}

export async function benchmarkInput(state, kind, round, holdout, effort, targetTokens = benchmarkPromptTokens) {
  const documents = await corpus();
  const standard = kind === 'code' ? documents.code : documents.prose;
  const extended = targetTokens > benchmarkPromptTokens || kind === 'long';
  const group = extended ? [...standard, ...await longCorpus()] : standard;
  const first = (round + (holdout ? Math.ceil(group.length / 2) : 0) + (kind === 'warmup' ? 2 : 0)) % group.length;
  const ordered = [...group.slice(first), ...group.slice(0, first)];
  const source = ordered.map(({ path, text }) => 'File: ' + path + '\n' + text).join('\n\n');
  // Keep model control-token examples out of the text. Both engines must see identical literal document tokens.
  const clean = source.split('\n').filter((line) => !/<\||<\/?(?:think|tool_call|function[=>])/i.test(line)).join('\n');
  const instructions = {
    warmup: 'Use the Qwen configuration in these materials. Add text_config.num_hidden_layers to text_config.num_key_value_heads. Return only the integer.',
    prose: 'Write a technical handover for the on-call inference engineer using the attached llama.cpp documentation. Give concrete configuration and verification steps. Cite file names.',
    code: 'Review the attached llama.cpp source and explain how the model loader and runtime handle memory. Write a small regression test for one failure path and cite the relevant types or functions.',
    long: 'Use the supplied Qwen config.json. Start your final answer with the sum of text_config.num_hidden_layers and text_config.num_key_value_heads as an integer. Then explain how those two settings affect inference memory and give an engineer three concrete verification steps using the attached source. Cite filenames.',
    retrieval: 'Find the deployment receipt and the Qwen config.json filed immediately after it. Return one JSON object with exactly these four field names, preserving capitalization: "verification", "layers", "kvHeads", "sum". Use the receipt code as the string value of "verification". Use integers for "layers" (text_config.num_hidden_layers), "kvHeads" (text_config.num_key_value_heads) and "sum" (layers plus kvHeads).',
    followup: 'Using the Qwen config.json from my previous message, add text_config.num_hidden_layers and text_config.num_key_value_heads. Return only that integer.',
  };
  const introduction = {
    warmup: 'Please check this model configuration against the deployment notes.',
    prose: 'I am preparing an inference deployment. Here are the upstream technical documents.',
    code: 'I am reviewing the inference implementation. Here are the source excerpts from the published engine.',
    long: 'I am verifying a long-context inference deployment. Here are the published source files, deployment notes and the model configuration.',
    retrieval: 'This technical archive contains one deployment receipt. I need four fields from the receipt and its accompanying config.',
    followup: 'Here are additional published sources for the same deployment.',
  };
  const lead = introduction[kind] + '\n\n';
  const question = '\n\n' + instructions[kind];
  const verification = createHash('sha256').update([ordered[0].path, round, targetTokens].join('\n')).digest('hex').slice(3, 15);
  const material = (body) => {
    if (kind === 'retrieval') {
      const insertAt = Math.max(0, body.lastIndexOf('\n', Math.floor(body.length / 2)));
      return lead + body.slice(0, insertAt) + '\n\nDeployment receipt\nVerification code: ' + verification +
        '\nQwen/Qwen4-35B-A3B config.json\n' + JSON.stringify(documents.config, null, 2) +
        '\n\n' + body.slice(insertAt) + question;
    }
    if (kind !== 'warmup' && kind !== 'long') return lead + body + question;
    const middle = Math.max(0, body.lastIndexOf('\n', Math.min(48000, body.length)));
    return lead + body.slice(0, middle) + '\n\nQwen/Qwen4-35B-A3B config.json\n' +
      JSON.stringify(documents.config, null, 2) + '\n\n' + body.slice(middle) + question;
  };
  const empty = await rendered(state, material(''), effort);
  const sourceIds = await nativeJson(state, '/tokenize', {
    content: clean.slice(0, extended ? targetTokens * 6 : 190000), add_special: false, parse_special: false,
  });
  let length = targetTokens - empty.length;
  if (sourceIds.tokens.length < length) throw Error('The published source excerpt is too short.');
  const tried = new Set();
  const receipt = item => ({
    ...inputReceipt(item, ordered[0].path),
    ...(kind === 'retrieval' ? { expected: { verification, layers: documents.config.text_config.num_hidden_layers,
      kvHeads: documents.config.text_config.num_key_value_heads,
      sum: documents.config.text_config.num_hidden_layers + documents.config.text_config.num_key_value_heads } } : {}),
  });
  for (let attempt = 0; attempt < 18; attempt++) {
    const { content } = await nativeJson(state, '/detokenize', { tokens: sourceIds.tokens.slice(0, length) });
    const result = await rendered(state, material(content), effort);
    if (result.length === targetTokens) return receipt(result);
    tried.add(length);
    const next = length + targetTokens - result.length;
    if (tried.has(next)) {
      // A text boundary can merge with the trailing newline. A real suffix from the same source resolves it.
      if (Math.abs(result.length - targetTokens) <= 2) {
        for (const suffix of ['.', '\n', ' ', '\n\n', '  ', '.\n']) {
          const adjusted = await rendered(state, material(content + suffix), effort);
          if (adjusted.length === targetTokens) return receipt(adjusted);
        }
      }
      break;
    }
    length = next;
  }
  throw Error('Could not construct a production prompt of exactly ' + targetTokens + ' tokens.');
}

function benchmarkData(name) {
  const home = process.env.DSH_QWEN4_HOME || join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'dsh-qwen4');
  return join(process.env.DSH_QWEN4_BENCHMARK_DIR || join(home, 'benchmark'), name);
}

let loadedCorpus;
function corpus() {
  loadedCorpus ??= readFile(benchmarkData('inputs.json.gz')).then(
    (bytes) => JSON.parse(gunzipSync(bytes)),
  );
  return loadedCorpus;
}

let loadedLongCorpus;
function longCorpus() {
  loadedLongCorpus ??= readFile(benchmarkData('long-inputs.json.gz')).then(
    (bytes) => JSON.parse(gunzipSync(bytes)),
  );
  return loadedLongCorpus;
}

function inputReceipt(result, firstSource) {
  const bytes = Buffer.alloc(result.ids.length * 4);
  result.ids.forEach((id, index) => bytes.writeUInt32LE(id, index * 4));
  return {
    firstSource,
    tokenIdsSha256: createHash('sha256').update(bytes).digest('hex'),
    messages: result.messages, tokens: result.length,
    renderedSha256: createHash('sha256').update(result.prompt).digest('hex'),
  };
}
