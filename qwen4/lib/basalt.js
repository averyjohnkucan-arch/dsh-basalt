import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assetPath, checkpointKv, manifest, modelId, nvfp4Id } from './config.js';

export async function basaltCommand(c, root, runtime, session, port, alias) {
  const nvfp4 = c.weights === 'nvfp4';
  const model = nvfp4
    ? join(c.nvModels, manifest.basaltNvfp4.path)
    : assetPath(c, 'weight');
  const engine = {
    'answer-room': 0,
    'thinking-loop-tokens': 0,
    'script-filter': 'auto',
    ...c.profile.options,
    kv: checkpointKv(c.weights, c.targetKv),
    'max-context': c.context,
    'preallocate-kv': true,
    'expert-profile': join(root, manifest.engines.basalt.expertProfile.path),
    'qwen4-writer-edit': fileURLToPath(new URL('../assets/refusal-edit.safetensors', import.meta.url)),
  };
  // Basalt's exact speculative sampler is the default. Its CLI accepts only positive relaxed thresholds.
  if (engine['relaxed-drafting'] === 0) delete engine['relaxed-drafting'];
  if (!nvfp4 && engine.drafter === 'mtp')
    engine['qwen-mtp-pack'] = join(c.nvModels, manifest.basaltNvfp4.path);
  if (engine.spec > 0 && engine.drafter !== 'dflash2' && manifest.engines.basalt.mtpTextVocabulary)
    engine['qwen-mtp-vocab'] = fileURLToPath(new URL('../assets/qwen4-mtp.txt', import.meta.url));
  if (engine.drafter === 'dflash2' && !nvfp4) {
    engine['draft-safetensors'] = join(c.nvModels, manifest.dflash2.basalt.files[0].path);
    engine['draft-tensor-index'] = fileURLToPath(new URL('../assets/dflash2-tensor-index.json', import.meta.url));
  }
  if (c.vision && !nvfp4) engine.mmproj = assetPath(c, 'vision');
  const cache = join(session, '.cache', 'basalt');
  const config = {
    version: 2,
    models: [{
      // Per-model options are mandatory. The server may skip unsupported shared defaults.
      ...engine,
      alias: alias ?? (nvfp4 ? nvfp4Id : modelId),
      model, gpu: '0', 'max-running': 1, vision: c.vision ? 'dynamic' : 'off',
      ...Object.fromEntries(Object.entries(manifest.modelCard.sampling.thinking).map(
        ([key, value]) => [key.replaceAll('_', '-'), value],
      )),
    }],
    server: { host: '127.0.0.1', port },
  };
  await mkdir(cache, { mode: 0o700, recursive: true });
  const path = join(session, 'config.json');
  await writeFile(path, JSON.stringify(config), { mode: 0o600 });
  return {
    binary: join(root, runtime.python),
    args: ['-m', 'serve.server', '--config', path, '--engine-bin', join(root, runtime.binary),
      '--api-key-file', join(session, 'api-key')],
    env: { HOME: session, PYTHONPATH: root, PYTHONUNBUFFERED: '1', BASALT_MODEL_CACHE_DIR: cache },
  };
}

export async function basaltLoadLog(session) {
  const cache = join(session, '.cache', 'basalt');
  try {
    const folders = await readdir(cache, { withFileTypes: true });
    for (const entry of folders) {
      if (entry.isDirectory()) return await readFile(join(cache, entry.name, 'engine.log'), 'utf8');
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return '';
}

export function basaltContext(log, expected, expectedFraction = 1, requireResidentVision = false, requireGpuIndex = false, drafter, requiredKv) {
  const match = /physical (?:CUDA(\d+)|split) context backed: (\d+) cells, (\d+) QSA layers, ([\d.]+) MiB session state/.exec(log);
  const byLayer = /physical KV payload: CUDA0 (\d+) bytes, host (\d+) bytes \((\d+)\/(\d+) QSA layers on CUDA\)/.exec(log);
  const byIndex = /physical KV payload: CUDA0 (\d+) bytes, host (\d+) bytes \((\d+)\/(\d+) pooled indexes on CUDA; (\d+) spare index bytes on CUDA\)/.exec(log);
  const backing = byIndex ?? byLayer;
  if (!match || Number(match[2]) !== expected || Number(match[3]) !== 10 || Number(match[4]) <= 0)
    throw Error('Could not verify native physical backing for the ten QSA layers.');
  const result = { device: 'CUDA' + (match[1] || 0), cells: Number(match[2]), layers: Number(match[3]), sessionMiB: Number(match[4]) };
  if (requireGpuIndex && !byIndex) throw Error('The engine did not verify CUDA placement for all pooled index keys.');
  const vision = /physical CUDA0 vision weights: (\d+) bytes, image scratch up to ([\d.]+) GiB/.exec(log);
  if (requireResidentVision && !(Number(vision?.[1]) > 0))
    throw Error('The engine did not confirm the resident CUDA vision allocation.');
  if (vision) {
    result.visionWeightsBytes = Number(vision[1]);
    result.visionMaxScratchGiB = Number(vision[2]);
  }
  const mtp = /draft layer loaded, (\d+) MiB of VRAM/.exec(log);
  if (mtp) result.mtpVramMiB = Number(mtp[1]);
  const vocabulary = /published text vocabulary: (\d+) original token ids/.exec(log);
  if (vocabulary) result.mtpVocabularyTokens = Number(vocabulary[1]);
  const block = /physical CUDA0 DFlash2 weights: (\d+) bytes, block (\d+), source (\d+) bytes, format (nvfp4|bf16)/.exec(log);
  if (block) {
    result.dflash2GpuWeightBytes = Number(block[1]);
    result.dflash2BlockTokens = Number(block[2]);
    result.dflash2SourceBytes = Number(block[3]);
    result.dflash2RuntimeFormat = block[4];
  }
  if (drafter === 'mtp' && !(result.mtpVramMiB > 0)) throw Error('The MTP layer did not report its GPU allocation.');
  if (drafter === 'dflash2' && (result.dflash2BlockTokens !== 8 ||
      !(result.dflash2GpuWeightBytes > 0) || result.dflash2SourceBytes !== manifest.dflash2.basalt.files[0].bytes))
    throw Error('The K7 drafter did not verify the original DFlash2 weights on CUDA.');
  if (!backing) {
    if (expectedFraction !== 1) throw Error('The Basalt engine did not report host/device cache bytes.');
    return result;
  }
  const gpuKvBytes = Number(backing[1]), hostKvBytes = Number(backing[2]);
  if (requiredKv && expected === 1048576) {
    // Ten sparse layers. Native FP32 pooled indexes include two spare rows per layer.
    const expectedMiB = { fp16: 21760, fp8: 11840, int8: 11840, nvfp4: 7040 }[requiredKv];
    if (!expectedMiB || gpuKvBytes + hostKvBytes !== expectedMiB * 1048576 + 10240)
      throw Error('Physical KV bytes do not match the configured ' + requiredKv + ' cache at native context.');
    if (['fp8','int8'].includes(requiredKv)) {
      const physical = /physical target KV encoding: K=(\S+) V=(\S+), group 64, fp16 scales, (\d+) verified layers/.exec(log);
      const type = requiredKv === 'fp8' ? 'e4m3fn' : 'signed-int8';
      if (!physical || physical[1] !== type || physical[2] !== type || Number(physical[3]) !== 10)
        throw Error('The physical K and V encoding could not be verified for ' + requiredKv);
      Object.assign(result, {targetKeyEncoding: type, targetValueEncoding: type, scaled8VerifiedLayers: Number(physical[3])});
    }
    result.targetKvFormat = requiredKv;
  }
  const gpuKvFraction = gpuKvBytes / (gpuKvBytes + hostKvBytes);
  if (byIndex) {
    const spare = Number(byIndex[5]);
    if (Number(byIndex[3]) !== 10 || spare !== 10240 ||
        (gpuKvBytes - spare) / (gpuKvBytes + hostKvBytes - spare) !== expectedFraction)
      throw Error('GPU index cache payload differs from the selected usable cache fraction.');
    Object.assign(result, { gpuPooledIndexLayers: 10, spareIndexBytesOnGpu: spare, usableGpuKvFraction: expectedFraction });
  }
  if (!Number.isSafeInteger(gpuKvBytes + hostKvBytes) || gpuKvBytes <= 0 ||
      Number(backing[4]) !== 10 || (byLayer && Number(backing[3]) / 10 !== expectedFraction) ||
      Math.abs(gpuKvFraction - expectedFraction) > 0.000001)
    throw Error('Measured Basalt KV cache allocation differs from the selected GPU residency.');
  return { ...result, gpuKvBytes, hostKvBytes, gpuKvMiB: gpuKvBytes / 1048576,
    hostKvMiB: hostKvBytes / 1048576, gpuKvFraction };
}
