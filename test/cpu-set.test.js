import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import {
  tunedCpuSet,
  cpuQuota,
  workerCapacity,
  cpuLaunch,
  validateCpuSet,
} from "../lib/cpu-set.js";

test("CPU sets accept core ranges and reject injected or ambiguous arguments", () => {
  assert.equal(validateCpuSet("0-21"), "0-21");
  assert.equal(validateCpuSet("0-3,8,10-12"), "0-3,8,10-12");
  for (const value of ["--all", "0-21;echo x", "3-1", "0,0", "4096", "1-3,3-4"])
    assert.throws(() => validateCpuSet(value));
  assert.equal(validateCpuSet(undefined), "");
});

test("unrestricted profiles keep the original command and tuned profiles use argv-only taskset", () => {
  assert.deepEqual(cpuLaunch("python3", ["serve.py"]), {
    executable: "python3",
    args: ["serve.py"],
  });
  assert.deepEqual(cpuLaunch("python3", ["serve.py"], "0-21", "linux"), {
    executable: "taskset",
    args: ["--cpu-list", "0-21", "python3", "serve.py"],
  });
  assert.throws(
    () => cpuLaunch("python3", [], "0-21", "win32"),
    /requires Linux/,
  );
});

test(
  "the launched process actually inherits the selected CPU affinity",
  { skip: process.platform !== "linux" },
  () => {
    const available = readFileSync("/proc/self/status", "utf8").match(
      /^Cpus_allowed_list:\s*(.+)$/m,
    )[1];
    const first = available.split(/[-,]/)[0];
    const command = cpuLaunch(
      process.execPath,
      [
        "-e",
        "process.stdout.write(require('fs').readFileSync('/proc/self/status','utf8'))",
      ],
      first,
    );
    const output = execFileSync(command.executable, command.args, {
      encoding: "utf8",
    });
    assert.equal(output.match(/^Cpus_allowed_list:\s*(.+)$/m)[1], first);
  },
);

test("worker capacity respects affinity, quota ancestors and the configured CPU reserve", () => {
  const ids = Array.from({ length: 24 }, (_, i) => i);
  const limits = {
    "/proc/self/cgroup": "0::/user.slice/app:worker",
    "/sys/fs/cgroup/user.slice/app:worker/cpu.max": "max 100000",
    "/sys/fs/cgroup/user.slice/cpu.max": "450000 100000",
  };
  const quota = cpuQuota((path) => limits[path] ?? "");
  assert.equal(quota, 4.5);
  assert.equal(workerCapacity(2, ids, 24, quota), 4);
  assert.equal(workerCapacity(2, ids, 24, Infinity), 22);
  assert.equal(workerCapacity(2, ids, 3, Infinity), 3);
  assert.equal(workerCapacity(2, ids, 24, 0.5), 1);
});

test("legacy controller names and container root limits apply to the pool", () => {
  const files = {
    "/proc/self/cgroup": "2:cpu,cpuacct:/nested\n0::/unified",
    "/sys/fs/cgroup/cpu,cpuacct/cpu.cfs_quota_us": "300000",
    "/sys/fs/cgroup/cpu,cpuacct/cpu.cfs_period_us": "100000",
  };
  const quota = () => cpuQuota((path) => files[path] ?? "");
  assert.equal(quota(), 3);
  files["/sys/fs/cgroup/cpu,cpuacct/cpu.cfs_quota_us"] = "-1";
  assert.equal(quota(), Infinity);
  assert.equal(
    cpuQuota(() => ""),
    Infinity,
  );
});

test("quota reads stop at the mounted controller when the current group is root", () => {
  for (const group of ["0::/", "2:cpu,cpuacct:/"]) {
    let reads = 0;
    const limit = cpuQuota((path) => {
      assert.ok(++reads <= 5, "read beyond cgroup mount");
      if (path === "/proc/self/cgroup") return group;
      if (path === "/sys/fs/cgroup/cpu.max") return "400000 100000";
      if (path === "/sys/fs/cgroup/cpu/cpu.cfs_quota_us") return "400000";
      if (path === "/sys/fs/cgroup/cpu/cpu.cfs_period_us") return "100000";
      return "";
    });
    assert.equal(limit, 4);
  }
});

test("Qwen tuning uses the available CPU numbers and still leaves the reserved CPUs free", () => {
  const shifted = Array.from({ length: 24 }, (_, i) => i + 24);
  assert.equal(tunedCpuSet("0-21", 2, shifted), "24-45");
  assert.equal(tunedCpuSet("0-21", 0, shifted), "24-45");
  assert.equal(tunedCpuSet("0-21", 2, [1, 4, 5, 10]), "1,4");
});
