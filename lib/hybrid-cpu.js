import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { reservedCpuSet, availableCpuIds } from "./cpu-set.js";
export function placementFor(p, reserve) {
  const setting = p.qwenHybridPlacement || p.hybridCpuPlacement;
  if (!setting) return { mask: reservedCpuSet(p.cpuSet || "", reserve) };
  const architecture = p.model.architecture;
  const performance = architecture === "qwen4exp" && p.cpuSet === "0-8";
  const eOnly = architecture === "qwen4exp" && p.cpuSet === "8-23";
  const expectedWorkers = performance ? 8 : eOnly ? 15 : 16;
  const needed = performance
    ? Array.from({ length: 9 }, (_, i) => i)
    : eOnly
      ? Array.from({ length: 16 }, (_, i) => 8 + i)
      : [0, ...Array.from({ length: 16 }, (_, i) => 8 + i)];
  if (
    !["fixed", "movable"].includes(setting) ||
    !["qwen4exp", "deepseek41"].includes(architecture) ||
    (!performance && !eOnly && p.cpuSet !== "0,8-23") ||
    p.engineOptions?.["pool-workers"] !== expectedWorkers ||
    (architecture === "qwen4exp" &&
      !eOnly &&
      (p.model.embeddingLength !== 2048 || p.model.layerCount !== 40))
  )
    throw Error("Invalid hybrid CPU placement settings");
  const ids = availableCpuIds();
  if (
    process.platform !== "linux" ||
    ids.length - reserve < needed.length ||
    !needed.every((x) => ids.includes(x)) ||
    readFileSync("/sys/devices/cpu_core/cpus", "utf8").trim() !== "0-7" ||
    readFileSync("/sys/devices/cpu_atom/cpus", "utf8").trim() !== "8-23"
  )
    throw Error(
      "This hybrid profile needs the saved 8P + 16E CPU topology and the requested CPUs available",
    );
  // Keep reserved CPUs outside the worker set.
  return { mask: p.cpuSet, fixed: setting === "fixed" };
}
const program = String.raw`
from pathlib import Path
import os,sys,time
root=Path('/proc')/sys.argv[1]
def children(parent):
    for path in (parent/'task').glob('*/children'):
        try:
            for i in path.read_text().split():yield Path('/proc')/i
        except OSError:pass
def engine():
    for p in children(root):
        if (p/'exe').resolve().name=='basalt':return p
    return None
p=engine()
if not p:raise SystemExit('No running native Basalt child found')
pid=int(p.name)
mode=sys.argv[2]
if mode=='0-8':
    host,workers=8,set(range(8))
elif mode=='8-23':
    host,workers=8,set(range(9,24))
else:
    host,workers=0,set(range(8,24))
mask={host,*workers}
if os.sched_getaffinity(pid)!=mask:raise SystemExit('Unexpected initial Basalt affinity')
identity=(p/'stat').read_text().split(') ')[1].split()[19]
first=True
while root.exists() and p.exists():
    try:
        if (p/'stat').read_text().split(') ')[1].split()[19]!=identity:break
        for task in (p/'task').iterdir():
            tid=int(task.name)
            try:
                desired={host} if tid==pid else workers
                if os.sched_getaffinity(tid)!=desired:os.sched_setaffinity(tid,desired)
                if os.sched_getaffinity(tid)!=desired:raise SystemExit('Could not bind Basalt thread')
            except ProcessLookupError:pass
        if first:print('ready',flush=True);first=False
        time.sleep(.3)
    except FileNotFoundError:break
`;
export function bindWorkers(python, child, mask) {
  return new Promise((resolve, reject) => {
    const worker = spawn(
      python,
      ["-I", "-c", program, String(child.pid), mask],
      {
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let err = "",
      ready = false;
    const deadline = setTimeout(() => {
      worker.kill();
      reject(Error("Timeout applying CPU placement"));
    }, 8000);
    const stop = () => worker.kill();
    child.once("exit", stop);
    worker.on("error", (e) => {
      clearTimeout(deadline);
      reject(e);
    });
    worker.stderr.on("data", (b) => {
      err = (err + b).slice(-320);
    });
    worker.stdout.on("data", (b) => {
      if (b.toString().includes("ready")) {
        clearTimeout(deadline);
        ready = true;
        resolve();
      }
    });
    worker.on("exit", () => {
      child.off("exit", stop);
      clearTimeout(deadline);
      if (!ready) reject(Error(err || "CPU placement failed"));
    });
  });
}
