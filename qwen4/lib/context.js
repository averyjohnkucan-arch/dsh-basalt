export function contextBuffers(lines) {
  const buffers = [];
  for (const line of lines) {
    const match = /\b(\S+)\s+(KV|RS) buffer size\s*=\s*([\d.]+) MiB/i.exec(line);
    if (match) buffers.push({ device: match[1], kind: match[2], mib: Number(match[3]) });
  }
  return buffers;
}

export function fullyGpuBacked(buffers) {
  const active = buffers.filter((buffer) => buffer.mib > 0);
  return active.some((buffer) => buffer.kind === 'KV') &&
    active.every((buffer) => /^CUDA\d+$/i.test(buffer.device));
}

export function contextMemory(buffers) {
  const size = { gpuKvMiB: 0, hostKvMiB: 0, gpuRecurrentMiB: 0, hostRecurrentMiB: 0 };
  for (const { device, kind, mib } of buffers) {
    const side = /^CUDA\d+$/i.test(device) ? 'gpu' : /^(CPU|CPU_Mapped|CUDA_Host)$/i.test(device) ? 'host' : '';
    if (!side) throw Error('Unknown context buffer device ' + device);
    size[side + (kind === 'KV' ? 'KvMiB' : 'RecurrentMiB')] += mib;
  }
  const kv = size.gpuKvMiB + size.hostKvMiB;
  return { ...size, gpuKvFraction: kv > 0 ? size.gpuKvMiB / kv : null };
}

export function requestedKvFraction(profile) {
  if (profile.benchmarkGpuKvFraction !== undefined) return profile.benchmarkGpuKvFraction;
  const percent = profile.options?.['qwen-kv-gpu-percent'];
  if (percent !== undefined) return percent / 100;
  const fit = profile.args?.indexOf('--fit') ?? -1;
  return fit >= 0 && profile.args[fit + 1] === 'on' ? 'auto' : 1;
}
