import { access, readFile, stat } from "node:fs/promises";
import { constants, createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { totalmem } from "node:os";
import { fileURLToPath } from "node:url";
import { execute } from "./process.js";

export const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const engineManifest = JSON.parse(
  await readFile(new URL("../engine.json", import.meta.url), "utf8"),
);
export const engineVersion = engineManifest.version;
export function memoryOptions(
  architecture,
  configured = process.env.DSH_BASALT_RESIDENT_GIB,
  constraint = process.constrainedMemory(),
  host = totalmem(),
) {
  const gib = 1024 ** 3;
  let budget;
  if (configured !== undefined && configured !== "") {
    budget = Number(configured);
    if (!Number.isFinite(budget) || budget <= 0 || budget * gib > host)
      throw new Error(
        "DSH_BASALT_RESIDENT_GIB must be a positive number within installed RAM",
      );
  } else if (constraint > 0 && constraint < host) {
    // The expert tier is only one consumer. Leave room under the service's cgroup for file reads, CUDA and other buffers.
    budget = Math.max(0.25, Math.min(32, Math.floor(constraint / (3 * gib))));
  }
  if (budget === undefined) return {};
  return {
    "resident-budget-gib": budget,
    ...(["deepseek41", "qwen4exp"].includes(architecture)
      ? { "ple-io": "direct" }
      : {}),
  };
}
const runtimeHashes = new Map();
async function fileSha256(path) {
  const info = await stat(path, { bigint: true });
  const key = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(
    ":",
  );
  const cached = runtimeHashes.get(path);
  if (cached && cached.key === key) return cached.hash;
  const hash = await new Promise((resolve, reject) => {
    const digest = createHash("sha256");
    createReadStream(path)
      .on("data", (chunk) => digest.update(chunk))
      .on("end", () => resolve(digest.digest("hex")))
      .on("error", reject);
  });
  runtimeHashes.set(path, { key, hash });
  return hash;
}
export function runtimePaths(root) {
  return {
    root,
    executable: join(root, "bin/basalt"),
    python: join(root, ".venv/bin/python"),
  };
}
async function checkFile(path, mode = constants.R_OK) {
  const info = await stat(path);
  if (!info.isFile() || !info.size)
    throw new Error("Incomplete runtime file: " + path);
  await access(path, mode);
}
export async function runtimeStatus(root) {
  try {
    const paths = runtimePaths(root);
    const receipt = JSON.parse(
      await readFile(join(root, "dsh-engine.json"), "utf8"),
    );
    const isCustom = receipt.customProfileRuntime === true;
    const reqFiles = isCustom
      ? Array.isArray(receipt.requiredRuntimeFiles)
        ? receipt.requiredRuntimeFiles
        : []
      : engineManifest.requiredRuntimeFiles;
    await Promise.all([
      checkFile(paths.executable, constants.X_OK),
      checkFile(paths.python, constants.X_OK),
      ...reqFiles.map((file) => checkFile(join(root, file))),
    ]);
    if (!isCustom) {
      // Native model planning reads these rankings even when no model is being downloaded.
      for (const [file, expected] of Object.entries(
        engineManifest.runtimeFileHashes,
      )) {
        if ((await fileSha256(join(root, file))) !== expected)
          throw new Error("Incorrect runtime file checksum: " + file);
      }
      if (receipt.version !== engineVersion)
        throw new Error("Expected Basalt " + engineVersion);
      if (
        receipt.nativeRevision !== engineManifest.nativeRevision ||
        receipt.sourceRevision !== engineManifest.sourceRevision ||
        receipt.sha256 !== engineManifest.sha256
      )
        throw new Error("Basalt runtime revision mismatch");
    }
    // The binary is always verified: a receipt alone can be stale or edited.
    const onDisk = await fileSha256(paths.executable);
    if (
      receipt.nativeSha256 !== onDisk ||
      (!isCustom && onDisk !== engineManifest.nativeSha256)
    )
      throw new Error(
        isCustom
          ? "Custom Basalt runtime binary checksum mismatch"
          : "Prepare the DSH build with NVFP4 and DeepSeek control-vector support",
      );
    if (!Array.isArray(receipt.libraryDirs) || !receipt.libraryDirs.length)
      throw new Error("Missing private CUDA 13 libraries");
    for (const dir of receipt.libraryDirs) {
      if (typeof dir !== "string" || dir.includes("..") || dir.startsWith("/"))
        throw new Error("Invalid CUDA library folder");
      await access(join(root, dir));
    }
    for (const library of [
      "libcudart.so.13",
      "libcublas.so.13",
      "libcublasLt.so.13",
    ]) {
      const found = await Promise.all(
        receipt.libraryDirs.map((dir) =>
          checkFile(join(root, dir, library)).then(
            () => true,
            () => false,
          ),
        ),
      );
      if (!found.some(Boolean))
        throw new Error("Missing private CUDA library: " + library);
    }
    return {
      ready: true,
      version: receipt.version,
      root,
      libraryDirs: receipt.libraryDirs.map((dir) => join(root, dir)),
      features: Array.isArray(receipt.features) ? receipt.features : [],
    };
  } catch (error) {
    return { ready: false, version: engineVersion, root, error: error.message };
  }
}
export async function prepareRuntime(
  root,
  { python = "python3", signal, onData } = {},
) {
  await execute(
    python,
    [join(packageRoot, "scripts/prepare-engine.py"), root],
    { signal, onData, timeout: 1800000 },
  );
  return runtimeStatus(root);
}
