#!/usr/bin/env node
import { parseArgs } from "node:util";
import { readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { withWriteQueue } from "../lib/conversation-cache.js";
import { BasaltService } from "../lib/service.js";
import { isQwen4, qwenRuntime } from "../lib/qwen4.js";
import { defaultNvfp4Kv } from "../qwen4/lib/config.js";
import { curveFills, measureCurve } from "../qwen4/lib/residency.js";

const { values } = parseArgs({
  options: {
    model: { type: "string", default: "qwen4-35b-a3b-nvfp4-" + defaultNvfp4Kv + "-kv" },
    "gpu-kv-percent": { type: "string" },
    "profile-file": { type: "string" },
    "data-dir": { type: "string" },
    "model-dir": { type: "string" },
    fills: { type: "string" },
    tokens: { type: "string", default: "3072" },
    effort: { type: "string", default: "medium" },
    "check-follow-up": { type: "boolean" },
    cold: { type: "boolean" },
    output: { type: "string" },
    help: { type: "boolean" },
  },
});
if (values.help) {
  console.log(
    "node scripts/bench-qwen4.mjs [--model SAVED_ID] [--gpu-kv-percent 50|80|100] [--fills 32768,104858,262144,524288,838861,943718] [--tokens N] [--effort off|low|medium|xhigh|uncensored] [--cold] [--check-follow-up] [--profile-file FILE] [--output FILE] [--data-dir DIR] [--model-dir DIR]",
  );
  process.exit(0);
}
const tokens = Number(values.tokens);
if (!Number.isSafeInteger(tokens) || tokens < 8)
  throw Error("Output length must be a whole number of at least eight tokens.");
const service = new BasaltService({
  dataDir: values["data-dir"],
  modelDir: values["model-dir"],
});
let runtime;
try {
  await service.init();
  const saved = service.profile(values.model);
  if (!isQwen4(saved.model))
    throw Error("Select a saved Qwen4-35B-A3B profile.");
  if (saved.context !== 1048576)
    throw Error("The benchmark requires a saved 1,048,576-token context.");
  const custom =
    values["profile-file"] &&
    JSON.parse(await readFile(resolve(values["profile-file"]), "utf8"));
  if (
    custom &&
    (custom.engine !== "basalt" || custom.context !== saved.context)
  )
    throw Error("Select a Basalt profile for the same native context.");
  const fraction = Number(
    values["gpu-kv-percent"] ??
      custom?.options?.["qwen-kv-gpu-percent"] ??
      saved.gpuKvPercent,
  );
  if (![50, 80, 100].includes(fraction))
    throw Error("KV residency must be 50, 80 or 100 percent.");
  runtime = await qwenRuntime({ ...saved, gpuKvPercent: fraction }, service);
  if (custom)
    runtime.config.profile = {
      ...custom,
      options: withWriteQueue(
        { ...custom.options, "qwen-kv-gpu-percent": fraction },
        saved,
      ),
    };
  runtime.benchmarkGpuKvFraction = fraction / 100;
  const stop = () => void runtime.dispose();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const result = await measureCurve(runtime, {
    fills: values.fills?.split(",").map(Number) ?? curveFills,
    tokens,
    effort: values.effort,
    followUp: values["check-follow-up"],
    cold: values.cold,
    onProgress: (event) => process.stderr.write(JSON.stringify(event) + "\n"),
  });
  result.cpuAffinity = (await service.state()).cpuBudget.cpuSet;
  const data = JSON.stringify(result, null, 2) + "\n";
  if (values.output) {
    const path = resolve(values.output),
      tmp = path + "." + process.pid + ".tmp";
    await writeFile(tmp, data);
    await rename(tmp, path);
  } else process.stdout.write(data);
  if (result.error) process.exitCode = 1;
} finally {
  if (runtime) await runtime.dispose();
  await service.dispose();
}
