#!/usr/bin/env python3
"""Capture an isolated CUDA run. Requires nvidia-ml-py and psutil on the benchmark host."""
import argparse
from datetime import datetime, timezone
import gzip
import hashlib
import json
from pathlib import Path
import subprocess
import time

import psutil
import pynvml as nvml


def utc():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds')


def stop_owned(command, known):
    """Stop only this benchmark and processes with a verified matching creation time."""
    processes = []
    for pid, created in known.items():
        try:
            process = psutil.Process(pid)
            if process.create_time() == created:
                processes.append(process)
        except psutil.NoSuchProcess:
            pass
    for process in processes:
        try:
            process.terminate()
        except psutil.NoSuchProcess:
            pass
    if command and command.poll() is None:
        command.terminate()
    _, alive = psutil.wait_procs(processes, timeout=10)
    for process in alive:
        try:
            process.kill()
        except psutil.NoSuchProcess:
            pass
    if command:
        try:
            command.wait(timeout=10)
        except subprocess.TimeoutExpired:
            command.kill()
            command.wait()


def engine_owned(pid, parent, known):
    try:
        process = psutil.Process(pid)
        born = process.create_time()
        if known.get(pid) == born:
            return True
        if parent and (pid == parent.pid or any(p.pid == parent.pid for p in process.parents())):
            known[pid] = born
            return True
    except psutil.NoSuchProcess:
        pass
    return False


def run(args):
    args.output.mkdir(parents=True, exist_ok=True)
    trace_path = args.output / (args.label + '.gpu.jsonl.gz')
    summary_path = args.output / (args.label + '.json')
    log_path = args.output / (args.label + '.log')
    if any(p.exists() for p in (trace_path, summary_path, log_path)):
        raise SystemExit('Choose a fresh label to preserve the previous run.')
    nvml.nvmlInit()
    gpu = nvml.nvmlDeviceGetHandleByIndex(args.gpu)
    mem = nvml.nvmlDeviceGetMemoryInfo(gpu, nvml.nvmlMemory_v2)
    start = time.monotonic()
    before = utc()
    peak = 0
    min_free = mem.free / 2**20
    count = 0
    known = {}
    foreign = set()
    command = None
    code = 1
    finish = None
    error = None
    samples_per_second = 10
    with gzip.open(trace_path, 'xt', compresslevel=4) as trace, log_path.open('x') as log:
        def observe():
            nonlocal peak, min_free, count
            apps = nvml.nvmlDeviceGetComputeRunningProcesses(gpu)
            # Retain even a short-lived foreign PID that exits before /proc can be inspected.
            owned = []
            unrelated = []
            for app in apps:
                if engine_owned(app.pid, command, known):
                    owned.append(app.pid)
                else:
                    unrelated.append(app.pid)
            foreign.update(unrelated)
            current = nvml.nvmlDeviceGetMemoryInfo(gpu, nvml.nvmlMemory_v2)
            used = current.used / 2**20
            min_free = min(min_free, current.free / 2**20)
            peak = max(peak, used)
            # PCIe rates expose expert transfers. Sample them once per second without slowing PID polling.
            rx = tx = power = None
            if count % samples_per_second == 0:
                try:
                    rx = nvml.nvmlDeviceGetPcieThroughput(gpu, nvml.NVML_PCIE_UTIL_RX_BYTES)
                    tx = nvml.nvmlDeviceGetPcieThroughput(gpu, nvml.NVML_PCIE_UTIL_TX_BYTES)
                    power = nvml.nvmlDeviceGetPowerUsage(gpu)
                except nvml.NVMLError_NotSupported:
                    pass
            trace.write(json.dumps([round((time.monotonic() - start) * 1000), round(used, 2),
                                    nvml.nvmlDeviceGetUtilizationRates(gpu).gpu,
                                    nvml.nvmlDeviceGetTemperature(gpu, nvml.NVML_TEMPERATURE_GPU),
                                    nvml.nvmlDeviceGetClockInfo(gpu, nvml.NVML_CLOCK_SM),
                                    sorted(owned), sorted(unrelated), round(current.free / 2**20, 2), rx, tx, power], separators=(',', ':')) + '\n')
            count += 1
            if unrelated:
                raise RuntimeError('Unrelated CUDA compute PIDs ' + ', '.join(map(str, unrelated)))
            return owned
        try:
            for _ in range(samples_per_second):
                observe()
                time.sleep(1 / samples_per_second)
            command = subprocess.Popen(args.command, stdout=log, stderr=subprocess.STDOUT)
            while command.poll() is None:
                observe()
                time.sleep(1 / samples_per_second)
            code = command.returncode
            finish = utc()
            for _ in range(2 * samples_per_second):
                if not observe():
                    break
                time.sleep(1 / samples_per_second)
            if observe():
                raise RuntimeError('Benchmark left a CUDA process running.')
        except (KeyboardInterrupt, RuntimeError, OSError, nvml.NVMLError) as exc:
            error = str(exc) or type(exc).__name__
            code = 75 if foreign else 1
            stop_owned(command, known)
        finally:
            remaining = [p.pid for p in nvml.nvmlDeviceGetComputeRunningProcesses(gpu)]
            summary = {'label': args.label, 'startedUtc': before, 'commandFinishedUtc': finish,
                       'closedUtc': utc(), 'command': args.command, 'gpu': nvml.nvmlDeviceGetName(gpu),
                       'uuid': nvml.nvmlDeviceGetUUID(gpu), 'driver': nvml.nvmlSystemGetDriverVersion(),
                       'totalMiB': mem.total / 2**20, 'initialMiB': round(mem.used / 2**20, 2),
                       'reservedMiB': round(mem.reserved / 2**20, 2), 'minFreeMiB': round(min_free, 2),
                       'peakMiB': round(peak, 2), 'peakPercent': round(100 * peak / (mem.total / 2**20), 3),
                       'samplingHz': samples_per_second, 'sampleCount': count, 'observedOwnedPids': sorted(known),
                       'foreignPids': sorted(foreign), 'computePidsAfter': sorted(remaining),
                       'exitCode': code, 'error': error, 'traceColumns': ['elapsedMs', 'usedMiB', 'gpuPercent',
                       'temperatureC', 'smClockMHz', 'ownedComputePids', 'foreignComputePids', 'freeMiB',
                       'pcieRxKBps', 'pcieTxKBps', 'powerMilliwatts']}
            nvml.nvmlShutdown()
    with trace_path.open('rb') as handle:
        summary['traceSha256'] = hashlib.file_digest(handle, 'sha256').hexdigest()
    summary_path.write_text(json.dumps(summary, indent=2) + '\n')
    print(json.dumps({k:summary[k] for k in ('label','exitCode','peakPercent','foreignPids','error')}), flush=True)
    return code


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--label', required=True)
    parser.add_argument('--gpu', type=int, default=0)
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    if args.command and args.command[0] == '--':
        args.command.pop(0)
    if not args.command or Path(args.label).name != args.label or args.label in ('', '.', '..'):
        parser.error('Supply a label and a command after --.')
    raise SystemExit(run(args))
