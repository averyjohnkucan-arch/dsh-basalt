import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { benchmarkInput, deepPromptTokens, nativeJson } from './bench-input.js';
import { nativeContext } from './config.js';
import { efforts, sampling } from './reasoning.js';

export const curveFills = [32768, 104858, 262144, 524288, 838861, deepPromptTokens];

export async function measureCurve(runtime, { fills = curveFills, tokens = 768, followUp = false, cold = false, effort = 'medium', onProgress = () => {} } = {}) {
  if (!efforts.includes(effort)) throw Error('Unknown reasoning effort: ' + effort);
  const report = { startedUtc: new Date().toISOString(), allocatedContext: null, requestedGpuKvFraction: runtime.benchmarkGpuKvFraction,
    profile: runtime.config.profile, modelId: runtime.modelId, samples: [] };
  const original = runtime.append;
  let pending = '', progress;
  runtime.append = (chunk) => {
    original(chunk);
    const lines = (pending + String(chunk)).split('\n');
    pending = lines.pop();
    if (!progress) return;
    for (const line of lines) {
      const match = /prompt processing, n_tokens\s*=\s*(\d+), progress = [\d.]+, t =\s*([\d.]+) s/.exec(line);
      if (match) progress.push({ tokensInSlot: Number(match[1]), elapsedSeconds: Number(match[2]) });
      const native = /\[server\] s\d+ read\s+pp=(\d+)\/(\d+)\s+([\d.]+)t\/s\s+([\d.]+)s/.exec(line);
      if (native) progress.push({ tokensInSlot: Number(native[1]), promptTarget: Number(native[2]),
        tokensPerSecond: Number(native[3]), elapsedSeconds: Number(native[4]) });
    }
  };
  try {
    let state = await runtime.start();
    if (state.allocatedContext !== nativeContext) throw Error('Long-context tests require one native 1M slot.');
    report.allocatedContext = state.allocatedContext;
    report.contextPlacement = state.contextPlacement;
    if (cold) report.coldProcessPerFill = true;
    for (const target of fills) {
      if (!Number.isSafeInteger(target) || target <= 0 || target + tokens > state.allocatedContext)
        throw Error('Invalid curve occupancy: ' + target);
      if (cold && report.samples.length) {
        await runtime.stop();
        state = await runtime.start();
        if (state.allocatedContext !== nativeContext ||
            state.contextPlacement.gpuKvFraction !== report.contextPlacement.gpuKvFraction)
          throw Error('The restarted server has a different cache allocation.');
      }
      onProgress({ phase: 'tokenizing', target }, report);
      const input = await benchmarkInput(state, 'long', 0, true, effort, target);
      const payload = sampling({ model: state.modelId, messages: input.messages, seed: 42,
        stream: false, max_tokens: tokens, cache_prompt: true }, effort, state.engine);
      if (cold && !report.sampling) {
        const { temperature, top_p, top_k, min_p, presence_penalty } = payload;
        report.sampling = { temperature, top_p, top_k, min_p, presence_penalty,
          repetition_penalty: payload.repetition_penalty ?? payload.repeat_penalty };
        report.effort = effort;
        report.seed = payload.seed;
        report.templateOptions = { ...payload.chat_template_kwargs };
      }
      progress = [];
      const startedUtc = new Date().toISOString();
      onProgress({ phase: 'generating', target, startedUtc, tokenIdsSha256: input.tokenIdsSha256 }, report);
      const start = performance.now();
      const reply = await nativeJson(state, '/v1/chat/completions', payload);
      const seconds = (performance.now() - start) / 1000;
      const finishedUtc = new Date().toISOString();
      const t = reply.timings, u = reply.usage, choice = reply.choices?.[0];
      const cached = t?.cache_n ?? u?.prompt_tokens_details?.cached_tokens ?? u?.prompt_tokens - t?.prompt_n;
      if (u?.prompt_tokens !== target || !Number.isInteger(t?.prompt_n) || !Number.isInteger(cached) ||
          t.prompt_n < 1 || cached < 0 || cached + t.prompt_n !== target ||
          (cold && cached !== 0) ||
          !(t.prompt_per_second > 0 && t.predicted_per_second > 0 && t.predicted_n > 0))
        throw Error('Native token accounting failed: ' + JSON.stringify({ target, usage: u, timings: t }));
      const visible = choice?.message?.content?.trim() ?? '';
      const sample = { occupiedTokens: target, occupancyPercent: 100 * target / nativeContext,
        totalPromptTokens: u.prompt_tokens, promptTokens: t.prompt_n, cachedTokens: cached,
        generatedTokens: t.predicted_n, completionTokens: u.completion_tokens, finishReason: choice?.finish_reason,
        endedBeforeVisibleAnswer: !visible, checkableAnswer: /^[\s#*`]*(?:answer\s*[:=]\s*)?42(?:\b|$)/i.test(visible),
        reasoningTokens: u.completion_tokens_details?.reasoning_tokens ?? null,
        reasoningCharacters: (choice?.message?.reasoning_content ?? choice?.message?.reasoning ?? '').length,
        visibleCharacters: visible.length, visibleExcerpt: visible.slice(0, 260),
        tokenIdsSha256: input.tokenIdsSha256, renderedSha256: input.renderedSha256,
        requestSha256: createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
        firstSource: input.firstSource, startedUtc, finishedUtc, seconds, prefill: t.prompt_per_second,
        decode: t.predicted_per_second, promptMs: t.prompt_ms, decodeMs: t.predicted_ms,
        draft: t.draft_n, accepted: t.draft_n_accepted, nativePrefillProgress: progress };
      progress = undefined;
      report.samples.push(sample);
      onProgress({ phase: 'measured', target, prefill: sample.prefill, decode: sample.decode, cached }, report);
      if (followUp && target === fills.at(-1)) {
        const appendTurn = target + t.predicted_n + 32768 + 8192 < state.allocatedContext;
        let messages, addition;
        if (appendTurn) {
          addition = await benchmarkInput(state, 'followup', 3, true, effort, 32768);
          messages = [...input.messages, choice.message, ...addition.messages];
        } else {
          // Keep the original user prompt so the engine can restore its end-of-turn checkpoint.
          // A short alternate assistant turn leaves room for a new question inside the same allocation.
          messages = [...input.messages, { role: 'assistant', content: 'I have read the supplied document.' },
            { role: 'user', content: 'What is 19 plus 23? Return only the integer as your final answer.' }];
        }
        const next = sampling({ model: state.modelId, messages, seed: 42, stream: false,
          cache_prompt: true, max_tokens: appendTurn ? 8192 : 1024 }, effort, state.engine);
        const response = await nativeJson(state, '/v1/chat/completions', next);
        const txt = response.choices?.[0]?.message?.content?.trim() || '';
        const timings = response.timings, usage = response.usage;
        const reused = timings.cache_n ?? usage.prompt_tokens_details?.cached_tokens ?? usage.prompt_tokens - timings.prompt_n;
        report.followUp = { parentInputTokens: target, promptTokens: usage.prompt_tokens,
          case: appendTurn ? 'appended turn' : 'alternate assistant turn after the full original user prompt',
          newMessageStandaloneTokens: addition?.tokens, newMessageTokenIdsSha256: addition?.tokenIdsSha256,
          evaluatedTokens: timings.prompt_n, cachedTokens: reused, prefill: timings.prompt_per_second,
          decode: timings.predicted_per_second, generatedTokens: timings.predicted_n,
          promptMs: timings.prompt_ms, decodeMs: timings.predicted_ms,
          finishReason: response.choices?.[0]?.finish_reason, answer: txt.slice(0, 500),
          correct: /^\s*42[.!\s]*$/.test(txt), requestSha256: createHash('sha256').update(JSON.stringify(next)).digest('hex') };
        if (reused + timings.prompt_n !== usage.prompt_tokens)
          throw Error('Inconsistent native token accounting on the follow-up.');
      }
    }
  } catch (error) {
    report.error = error.message;
  } finally {
    await runtime.dispose();
    runtime.append = original;
    report.finishedUtc = new Date().toISOString();
  }
  return report;
}
