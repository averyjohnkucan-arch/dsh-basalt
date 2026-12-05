import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import manifest from '../assets.json' with { type: 'json' };
import presets from '../presets.json' with { type: 'json' };

export { manifest, presets };
export const nativeContext = manifest.modelCard.nativeContextTokens;
export const provider = 'qwen4';
export const modelId = 'Qwen4-35B-A3B-UD-Q8_K_XL';
export const nvfp4Id = 'Qwen4-35B-A3B-NVFP4';
export const defaultNvfp4Kv = manifest.basaltNvfp4.defaultTargetKv;
export function nvfp4ModelId(kv) {
  return kv === 'nvfp4' ? nvfp4Id : nvfp4Id + '-' + kv.toUpperCase() + '-KV';
}
export const nvfp4Name = 'Qwen4-35B-A3B · NVFP4';
export const modelName = 'Qwen4-35B-A3B · Q8_K_XL';
export const setupScript = new URL('../scripts/setup.py', import.meta.url);

export function checkpointKv(weights, requested) {
  if (weights !== 'q8' && weights !== 'nvfp4')
    throw Error('Unknown Qwen4 checkpoint: ' + weights);
  const kv = requested ?? (weights === 'nvfp4' ? defaultNvfp4Kv : 'fp16');
  if (kv === 'fp16' || (weights === 'nvfp4' && ['nvfp4', 'int8', 'fp8'].includes(kv))) return kv;
  throw Error('Unsupported target KV precision for ' + weights + ': ' + kv);
}

export function nvfp4Preset(targetKv) {
  return { nvfp4: 'nvfp4', fp8: 'nvfp4Fp8', int8: 'nvfp4Int8', fp16: 'nvfp4Fp16' }[checkpointKv('nvfp4', targetKv)];
}

const llamaCacheSwitches = new Set(['--cache-type-k','--cache-type-v','-ctk','-ctv',
  '--spec-draft-type-k','--spec-draft-type-v','--cache-type-k-draft','--cache-type-v-draft','-ctkd','-ctvd']);

export function engineRelease(profile) {
  const release = manifest.engines[profile.engine];
  if (profile.engine === 'basalt' && profile.options?.kv === 'nvfp4' && profile.runtimeVariant) {
    const variant = release.variants?.[profile.runtimeVariant];
    if (!variant) throw Error('Unknown Basalt runtime variant: ' + profile.runtimeVariant);
    return variant;
  }
  return release;
}

export function fixedCacheProfile(profile, weights, requested = profile.targetKv) {
  const kv = checkpointKv(weights, requested);
  if (profile.engine === 'basalt') return { ...profile, options: { ...profile.options, kv } };
  if (weights !== 'q8') throw Error('The published NVFP4 checkpoint requires Basalt.');
  const args = [];
  for (let i = 0; i < profile.args.length; i++) {
    const flag = profile.args[i];
    if (!llamaCacheSwitches.has(flag.split('=')[0])) args.push(flag);
    else if (!flag.includes('=')) i++;
  }
  args.push('--cache-type-k','f16','--cache-type-v','f16');
  if (profile.draft || profile.drafter) args.push('--spec-draft-type-k','f16','--spec-draft-type-v','f16');
  return { ...profile, args };
}

export function basaltProfileAtResidency(preset, requested, draftMode = 'auto') {
  if (preset.engine !== 'basalt') return preset;
  const percent = Number(requested ?? preset.options['qwen-kv-gpu-percent'] ?? 50);
  if (![50, 80, 100].includes(percent)) throw Error('GPU KV residency must be 50%, 80% or 100%.');
  const { byGpuKvPercent, ...base } = preset;
  const options = { ...(byGpuKvPercent?.[percent] ?? base.options), 'qwen-kv-gpu-percent': percent };
  if (draftMode !== 'auto') {
    const windows = { off: 0, mtp3: 3, mtp8: 8, dflash2: 8 };
    if (!Object.hasOwn(windows, draftMode)) throw Error('Unknown Qwen4 drafter: ' + draftMode);
    delete options.drafter;
    delete options['suffix-draft'];
    options.spec = windows[draftMode];
    if (draftMode === 'dflash2') {
      options.drafter = 'dflash2';
      options['suffix-draft'] = 0;
    } else if (options.spec) options.drafter = 'mtp';
  }
  return { ...base, options };
}

export function selectPreset(query) {
  // This profile is specific to the 24 GiB laptop. Other boards use llama.cpp's fit estimator.
  const [name, capability, memory] = query
    .trim()
    .split(',')
    .map((s) => s.trim());
  return name?.includes('RTX PRO 5000 Blackwell Generation Laptop') &&
    capability === '12.0' &&
    Number(memory) >= 24000
    ? 'blackwell24'
    : 'portable';
}

export function settings(config = {}) {
  const state = resolve(
    config.dataDir ||
      process.env.DSH_QWEN4_HOME ||
      join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'dsh-qwen4'),
  );
  const raid = '/mnt/media/AI/Models';
  const models = resolve(
    config.modelDir ||
      process.env.DSH_QWEN4_MODELS ||
      (existsSync(raid)
        ? join(raid, 'Qwen4-35B-A3B', 'unsloth')
        : join(state, 'models')),
  );
  const gpu = Number(config.gpu ?? 0);
  if (!Number.isInteger(gpu) || gpu < 0)
    throw Error('GPU index must be a non-negative integer.');
  let preset = config.preset || 'auto';
  if (preset === 'auto') {
    let query = '';
    try {
      query = execFileSync(
        'nvidia-smi',
        [
          '-i',
          String(gpu),
          '--query-gpu=name,compute_cap,memory.total',
          '--format=csv,noheader,nounits',
        ],
        {
          encoding: 'utf8',
          timeout: 5000,
          stdio: ['ignore', 'pipe', 'ignore'],
        },
      );
    } catch {
      /* Setup reports the CUDA probe if the device is missing. */
    }
    preset = selectPreset(query);
  }
  if (!Object.hasOwn(presets, preset) || preset.startsWith('nvfp4'))
    throw Error('Unknown Qwen4 preset: ' + preset);
  const weights = config.weights || (config.preset && config.preset !== 'auto' ? 'q8' : 'nvfp4');
  if (!['q8', 'nvfp4'].includes(weights)) throw Error('Unknown Qwen4 checkpoint: ' + weights);
  const nvModels = resolve(config.nvfp4Dir || process.env.DSH_QWEN4_NVFP4_MODELS ||
    (existsSync(raid) ? join(raid, 'Qwen4-35B-A3B', manifest.basaltNvfp4.localDirectory) : join(state, 'nvfp4', 'jesdga')));
  const targetKv = checkpointKv(weights, config.targetKv);
  const presetName = weights === 'nvfp4' ? nvfp4Preset(targetKv) : preset;
  const profile = fixedCacheProfile(basaltProfileAtResidency(presets[presetName],
    config.gpuKvPercent, config.draftMode), weights, targetKv);

  const context = Number(config.context || profile.context);
  if (!Number.isInteger(context) || context < 512 || context > nativeContext)
    throw Error('Context must be between 512 and 1048576 tokens.');
  return {
    state,
    models,
    nvModels,
    weights,
    gpu,
    preset: presetName,
    targetKv,
    profile,
    context,
    vision: config.vision ?? true,
  };
}

export function assetPath(config, kind) {
  const file = manifest.files.find((f) => f.kind === kind);
  return join(config.models, file.path);
}

export function modelSampling(mode = 'thinking', engine = 'upstream') {
  const card = manifest.modelCard.sampling[mode];
  if (engine === 'basalt') return { ...card };
  const { repetition_penalty, ...parameters } = card;
  // llama.cpp exposes Qwen’s repetition_penalty as repeat_penalty in its HTTP API.
  return { ...parameters, repeat_penalty: repetition_penalty };
}

export function launchArgs(config, port, keyFile) {
  const profile = fixedCacheProfile(config.profile, config.weights || 'q8');
  const args = [
    '--model',
    assetPath(config, 'weight'),
    '--alias',
    modelId,
    '--host',
    '127.0.0.1',
    '--port',
    String(port),
    '--api-key-file',
    keyFile,
    '--cors-origins',
    'localhost',
    '--ctx-size',
    String(config.context),
    '--parallel',
    '1',
    // This release reports layer and memory placement at its trace verbosity.
    '--verbosity',
    '4',
    '--timeout',
    '86400',
    '--flash-attn',
    profile.args[profile.args.indexOf('--fit') + 1] === 'on' ? 'auto' : 'on',
    '--jinja',
    '--chat-template-file',
    fileURLToPath(new URL('../assets/chat-template.jinja', import.meta.url)),
    '--lora-scaled',
    join(config.state, 'adapters', 'qwen4-refusal-rank2.gguf') + ':0',
    '--lora-init-without-apply',
    ...Object.entries(modelSampling()).flatMap(([name, value]) => [
      name === 'temperature' ? '--temp' : '--' + name.replaceAll('_', '-'),
      String(value),
    ]),
    ...profile.args,
  ];
  if (
    profile.args.includes('--fit') &&
    profile.args[profile.args.indexOf('--fit') + 1] === 'on'
  ) {
    // llama.cpp owns tensor placement in auto-fit mode. Pin the requested cache capacity.
    args.push('--fit-ctx', String(config.context));
  } else {
    args.push('--override-tensor', 'per_layer_token_embd=CPU');
  }
  if (profile.drafter === 'dflash2')
    args.push('--spec-draft-model', join(config.models, manifest.dflash2.llama.files[0].path));
  else if (profile.draft)
    args.push('--spec-draft-model', assetPath(config, 'draft'));
  if (config.vision) args.push('--mmproj', assetPath(config, 'vision'));
  return args;
}
