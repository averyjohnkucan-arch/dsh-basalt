import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { importedProfile } from "../lib/config-transfer.js";
import { validateManifest } from "../lib/portable.js";
import { validateProfile } from "../lib/models.js";

const profilesDir = fileURLToPath(new URL("../profiles/", import.meta.url));

function readZip(zipPath) {
  const out = execFileSync(
    "python3",
    [
      "-c",
      `import json, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as zf:
    names = zf.namelist()
    jname = [n for n in names if n.endswith(".json") and not n.endswith("engine-launch.json")][0]
    lname = [n for n in names if n.endswith("engine-launch.json")][0]
    print(json.dumps({
        "names": names,
        "manifest": json.loads(zf.read(jname)),
        "launch": json.loads(zf.read(lname)),
    }))`,
      zipPath,
    ],
    { encoding: "utf8" },
  );
  return JSON.parse(out);
}

test("every tuned Basalt profile has a valid self-contained .zip package", async () => {
  const entries = (await readdir(profilesDir)).sort();
  const zips = entries.filter((f) => f.endsWith(".zip"));
  assert.equal(zips.length, 12);
  assert.ok(entries.includes("README.md"));
  assert.ok(entries.includes("SHA256SUMS.txt"));
  // Legacy profile directories were replaced by individual .zip bundles.
  assert.ok(!entries.includes("1214"));
  assert.ok(!entries.includes("dsh-basalt"));

  const fileDigests = new Map();
  for (const zipName of zips) {
    const slug = zipName.slice(0, -4);
    const { names, manifest, launch } = readZip(profilesDir + "/" + zipName);
    assert.ok(names.includes(`${slug}/${slug}.json`), zipName);
    assert.ok(names.includes(`${slug}/README.md`), zipName);
    assert.ok(names.includes(`${slug}/engine-launch.json`), zipName);
    assert.ok(
      names.includes(`${slug}/os-tuning/basalt-power-budget.py`),
      zipName,
    );
    assert.ok(
      names.includes(`${slug}/os-tuning/basalt-power-budget.service`),
      zipName,
    );
    assert.ok(
      names.includes(`${slug}/os-tuning/99-basalt-memlock.conf`),
      zipName,
    );
    assert.ok(names.includes(`${slug}/os-tuning/99-basalt-vm.conf`), zipName);

    const validated = validateManifest(manifest, "basalt");
    for (const f of validated.files) {
      const prev = fileDigests.get(f.name);
      if (prev) assert.deepEqual(prev, [f.size, f.md5], f.name);
      else fileDigests.set(f.name, [f.size, f.md5]);
    }

    // Reconstruct minimal inspected model metadata to verify importedProfile + validateProfile.
    const isDeepSeek = slug.startsWith("deepseek-");
    const isNvidia = slug.includes("nvidia-qwen4-35b");
    const isMuseGlimmer = slug.startsWith("muse-glimmer-");
    const model = {
      path: `/models/${validated.files[0].name}`,
      size: validated.files.reduce((a, f) => a + f.size, 0),
      formatVersion: isDeepSeek || isNvidia ? 3 : 2,
      architecture: isDeepSeek
        ? "deepseek41"
        : isMuseGlimmer
          ? "museglimmer"
          : "qwen4exp",
      checkpointName: isDeepSeek
        ? "DeepSeek-V4.1-Flash-1214"
        : isMuseGlimmer
          ? "Muse Glimmer 1.5 30B NVFP4"
          : isNvidia
            ? "NVIDIA-Qwen4-35B-A3B-NVFP4"
            : "Qwen3.8-Flash-Next-NVFP4-GPTQ",
      layerCount: isMuseGlimmer ? 52 : isDeepSeek || isNvidia ? 40 : 48,
      embeddingLength: isMuseGlimmer
        ? 6656
        : isDeepSeek
          ? 5120
          : isNvidia
            ? 2048
            : 2560,
      name: validated.name,
      vision: true,
    };
    const imported = importedProfile(model, validated);
    validateProfile(imported);

    if (isMuseGlimmer) {
      assert.equal(imported.context, 1048576, slug);
      assert.equal(imported.kv, "nvfp4", slug);
      assert.equal(imported.maxRunning, 8, slug);
      assert.equal(imported.specWindow, 16, slug);
      assert.equal(imported.vramReserveMiB, 512, slug);
      assert.equal(imported.vision, true, slug);
      assert.match(imported.name, /^8x - /, slug);
    } else if (slug.startsWith("qwen38-flash-next-")) {
      assert.equal(imported.cpuSet, "8-23", slug);
      assert.equal(imported.hybridCpuPlacement, "fixed", slug);
      assert.equal(imported.engineOptions?.["pool-workers"], 15, slug);
      assert.equal(imported.vramReserveMiB, 256, slug);
      assert.equal(launch.cpuMask, "8-23", slug);
      assert.equal(launch.fixedPlacement, true, slug);
      if (slug === "qwen38-flash-next-gptq-int8") {
        assert.equal(imported.maxRunning, 2, slug);
        assert.match(imported.name, /^2x - /, slug);
      }
    } else if (isNvidia) {
      assert.equal(imported.cpuSet, "0-8", slug);
      assert.equal(imported.qwenHybridPlacement, "fixed", slug);
      assert.equal(imported.vramReserveMiB, 256, slug);
      assert.equal(launch.cpuMask, "0-8", slug);
      if (slug === "nvidia-qwen4-35b-a3b-nvfp4") {
        assert.equal(imported.maxRunning, 4, slug);
        assert.match(imported.name, /^4x - /, slug);
      } else if (slug === "nvidia-qwen4-35b-a3b-nvfp4-8x") {
        assert.equal(imported.maxRunning, 8, slug);
        assert.match(imported.name, /^8x - /, slug);
      } else {
        assert.equal(imported.maxRunning, 1, slug);
      }
    } else if (slug.includes("-full-")) {
      assert.equal(imported.draftExperts, 32, slug);
      assert.equal(imported.maxRunning, 1, slug);
      assert.equal(imported.cpuSet, "0,8-23", slug);
    } else if (slug === "deepseek-v41-flash-1214-quant-96g") {
      assert.equal(imported.maxRunning, 2, slug);
      assert.equal(imported.engineOptions?.["kv-pool"], true, slug);
      assert.match(imported.name, /^2 Slot - /, slug);
      assert.equal(imported.draftExperts, 32, slug);
      assert.equal(imported.cpuSet, "0,8-23", slug);
    } else {
      assert.equal(imported.maxRunning, 1, slug);
      assert.equal(imported.draftExperts, 32, slug);
      assert.equal(imported.cpuSet, "0,8-23", slug);
    }
  }
  assert.equal(fileDigests.size, 7);
});
