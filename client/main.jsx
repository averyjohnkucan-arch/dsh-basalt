import { ImportConfig, DownloadConfig } from "./ProfileTransfer.jsx";
import { EngineHeader } from "./EngineHeader.jsx";
import React, { useEffect, useState } from "react";
import css from "./styles.css";
import { defaultDiskCacheQueueMiB } from "../lib/conversation-cache.js";

async function request(action, payload = {}) {
  const legacy = window.__DSH_BASALT__;
  const response = await fetch(legacy?.path || "/api/dsh-basalt", {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...(legacy ? { Authorization: "Bearer " + legacy.token } : {}),
    },
    body: JSON.stringify({ action, payload }),
  });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || "Basalt request failed");
  return body.result;
}
const repos = [
  "jesdga/Qwen3.8-Flash-Next-Basalt",
  "jesdga/DeepSeek-V4.1-Flash-1017-Basalt",
  "jesdga/Qwen3.8-27B-Basalt",
  "jesdga/Muse-Glimmer-1.5-Basalt",
];
const gib = (bytes) => (bytes / 2 ** 30).toFixed(1) + " GiB";

function Profile({ profile, architectures, busy, act }) {
  const [p, set] = useState(profile);
  const edit = (key, value) => set((old) => ({ ...old, [key]: value }));
  const editEngine = (key, value) =>
    set((old) => {
      const engineOptions = { ...old.engineOptions };
      if (value === "") delete engineOptions[key];
      else engineOptions[key] = Number(value);
      return { ...old, engineOptions };
    });
  useEffect(() => set(profile), [profile.id]);
  // A restored pack may narrow the KV choices. Keep unrelated unsaved edits.
  useEffect(() => {
    set((draft) => ({ ...draft, kv: profile.kv }));
  }, [profile.kv]);
  return (
    <details className="basalt-model">
      <summary>
        {profile.name}{" "}
        <small>
          {profile.running
            ? profile.active
              ? "Answering"
              : "Loaded"
            : "Unloaded"}{" "}
          · {gib(profile.model.size)}
        </small>
      </summary>
      <p className="basalt-path">{profile.model.path}</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          act("save", { profile: p });
        }}
      >
        <fieldset disabled={busy} className="basalt-grid">
          <label>
            Name
            <input
              value={p.name}
              onChange={(e) => edit("name", e.target.value)}
              required
            />
          </label>
          <label>
            Context tokens
            <input
              type="number"
              min="1024"
              max={
                p.model.checkpointName === "NVIDIA-Qwen4-35B-A3B-NVFP4" ||
                (p.model.size === 34384266513 &&
                  p.model.sections?.includes("dflash2"))
                  ? 1048576
                  : architectures[p.model.architecture].context
              }
              value={p.context}
              onChange={(e) => edit("context", Number(e.target.value))}
              required
            />
          </label>
          <label>
            KV cache
            {p.model.architecture === "qwen4-35b-a3b" &&
            p.model.weights === "q8" ? (
              <input readOnly value="FP16" />
            ) : (
              <select value={p.kv} onChange={(e) => edit("kv", e.target.value)}>
                {p.model.architecture === "qwen4-35b-a3b" && p.kv === "fp8" && (
                  <option disabled value="fp8">
                    FP8 unavailable — choose a format
                  </option>
                )}
                {(
                  profile.kvChoices ??
                  architectures[profile.model.architecture].kv
                ).map((k) => (
                  <option key={k} value={k}>
                    {k === "auto" ? "Tuned for GPU residency" : k}
                  </option>
                ))}
              </select>
            )}
          </label>
          {p.model.architecture === "qwen4-35b-a3b" && (
            <>
              <label>
                KV cache on GPU
                <select
                  value={p.gpuKvPercent ?? 50}
                  onChange={(e) => edit("gpuKvPercent", Number(e.target.value))}
                >
                  {[50, 80, 100].map((n) => (
                    <option key={n} value={n}>
                      {n}%
                      {p.context === 1048576 &&
                      p.unavailableOnBlackwellLaptop24?.includes(n)
                        ? " · exceeded memory on the tested 24 GB laptop"
                        : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Speculative decoding
                <select
                  value={p.draftMode ?? "auto"}
                  onChange={(e) => edit("draftMode", e.target.value)}
                >
                  <option value="auto">Tuned for GPU residency</option>
                  <option value="off">Off</option>
                  <option value="mtp3">MTP · 3-token window</option>
                  <option value="mtp8">MTP · 8-token window</option>
                  <option value="dflash2">DFlash2 · K7 (experimental)</option>
                </select>
              </label>
            </>
          )}
          <label>
            GPU device number
            <input
              value={p.gpu}
              onChange={(e) => edit("gpu", e.target.value)}
              placeholder="0"
              inputMode="numeric"
              pattern="[0-9]+"
              title="Choose one GPU by device number, for example 0"
              required
            />
          </label>
          <label>
            Disk conversation cache (MiB)
            <input
              type="number"
              min="0"
              value={p.diskCacheMiB}
              onChange={(e) => edit("diskCacheMiB", Number(e.target.value))}
            />
          </label>
          <label>
            Disk write queue (MiB)
            <input
              type="number"
              min="0"
              max="1048576"
              step="1"
              required
              value={p.diskCacheQueueMiB ?? defaultDiskCacheQueueMiB}
              onChange={(e) =>
                edit(
                  "diskCacheQueueMiB",
                  e.target.value === "" ? "" : Number(e.target.value),
                )
              }
            />
            <small>
              Limits RAM for queued writes. Default 16 GiB. Zero disables
              queueing. Direct writes can still occur. Set the disk cache size
              to zero to disable disk caching.
            </small>
          </label>
          <label>
            RAM conversation cache (MiB)
            <input
              type="number"
              min="0"
              value={p.ramCacheMiB}
              onChange={(e) => edit("ramCacheMiB", Number(e.target.value))}
            />
          </label>
          <label>
            VRAM kept free (MiB)
            <input
              type="number"
              min={p.model.architecture === "deepseek41" ? 0 : 256}
              value={p.vramReserveMiB}
              onChange={(e) => edit("vramReserveMiB", Number(e.target.value))}
            />
          </label>
          <label>
            Answer token reserve
            <input
              type="number"
              min="0"
              value={p.answerRoom}
              onChange={(e) => edit("answerRoom", Number(e.target.value))}
            />
            <small>
              0 keeps native thinking uncapped by an answer reserve.
            </small>
          </label>
          <label>
            Speculation window
            <select
              value={p.engineOptions?.spec ?? (p.specWindow || "")}
              onChange={(e) => {
                const value = e.target.value;
                set((old) => {
                  const engineOptions = { ...old.engineOptions };
                  if (value === "") {
                    delete engineOptions.spec;
                    return { ...old, specWindow: 0, engineOptions };
                  }
                  engineOptions.spec = Number(value);
                  return { ...old, engineOptions };
                });
              }}
            >
              <option value="">Automatic</option>
              {[
                0,
                2,
                4,
                6,
                8,
                ...(["qwen35", "museglimmer"].includes(p.model.architecture)
                  ? [12, 16]
                  : []),
              ].map((value) => (
                <option key={value} value={value}>
                  {value === 0 ? "Off" : value}
                </option>
              ))}
            </select>
          </label>
          <label>
            Script guard
            <select
              value={p.engineOptions?.["script-filter"] ?? "auto"}
              onChange={(e) => {
                const value = e.target.value;
                set((old) => ({
                  ...old,
                  engineOptions: {
                    ...old.engineOptions,
                    "script-filter": value,
                  },
                }));
              }}
            >
              <option value="auto">
                Auto (default · -10 on stray scripts)
              </option>
              <option value="off">Off</option>
              <option value="ban-cjk">Ban CJK / Hangul (-inf)</option>
              <option value="ban-latin">Ban Latin (keep code)</option>
            </select>
          </label>
          {!["qwen35", "museglimmer"].includes(p.model.architecture) && (
            <label>
              CPU workers
              <input
                type="number"
                min="1"
                max="256"
                value={p.engineOptions?.["pool-workers"] ?? ""}
                placeholder="Automatic"
                onChange={(e) => editEngine("pool-workers", e.target.value)}
              />
            </label>
          )}
          {p.model.architecture === "qwen4exp" && (
            <label>
              Expert swaps per update
              <input
                type="number"
                min="0"
                max="96"
                step="1"
                value={p.engineOptions?.["adapt-swaps"] ?? ""}
                placeholder="Native default"
                onChange={(e) => editEngine("adapt-swaps", e.target.value)}
              />
              <small>0 keeps the GPU expert cache fixed.</small>
            </label>
          )}
          <label className="basalt-checkbox">
            <input
              type="checkbox"
              checked={p.vision}
              disabled={!p.model.vision || busy}
              onChange={(e) => edit("vision", e.target.checked)}
            />
            Image input
          </label>
          <div className="basalt-actions">
            <button type="submit">Save</button>
            <button
              type="button"
              onClick={() => act("export-config", { id: p.id })}
            >
              Export config
            </button>
            <button
              type="button"
              onClick={() =>
                act(profile.running ? "stop" : "start", { id: p.id })
              }
            >
              {profile.running ? "Unload" : "Load on GPU"}
            </button>
            <button
              type="button"
              onClick={() => act("purge-cache", { id: p.id })}
            >
              Clear conversation cache
            </button>
            <button type="button" onClick={() => act("remove", { id: p.id })}>
              Remove profile
            </button>
          </div>
        </fieldset>
      </form>
    </details>
  );
}

export function BasaltCard() {
  const [state, setState] = useState(null),
    [error, setError] = useState(""),
    [pending, setPending] = useState(false);
  const [path, setPath] = useState(""),
    [scan, setScan] = useState(null),
    [cores, setCores] = useState(null),
    [runtime, setRuntime] = useState(null);
  const [repo, setRepo] = useState(repos[0]),
    [packs, setPacks] = useState([]),
    [file, setFile] = useState("");
  useEffect(() => {
    let live = true;
    const refresh = () =>
      request("state")
        .then((s) => {
          if (live) setState(s);
        })
        .catch((e) => {
          if (live) setError(e.message);
        });
    refresh();
    const timer = setInterval(refresh, 2500);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, []);
  async function act(action, payload) {
    setPending(true);
    setError("");
    try {
      const result = await request(action, payload);
      setState(await request("state"));
      return result;
    } catch (e) {
      setError(e.message);
    } finally {
      setPending(false);
    }
  }
  const busy = pending || state?.job?.status === "running";
  return (
    <section className="basalt-card dsh-engine-panel" aria-label="Basalt">
      <style>{css}</style>
      <EngineHeader
        name="Basalt"
        status={
          state?.sharedScheduler
            ? "Blackwell · Shared GPU scheduler"
            : "Blackwell · Independent queue. Unload other GPU providers before loading Basalt."
        }
      />
      {error && <p role="alert">{error}</p>}
      {!state ? (
        <p>Connecting to Basalt…</p>
      ) : (
        <>
          <ImportConfig run={act} busy={busy} />
          <details>
            <summary>Engine and CPU settings</summary>
            <p>
              Engine {state.runtime.version}:{" "}
              {state.runtime.ready ? "prepared" : "available on first use"}. The
              first chat prepares the engine and retrieves the selected model.
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                act("settings", {
                  coresKeptFree: cores ?? state.settings.coresKeptFree,
                  runtimeDir: runtime ?? state.settings.runtimeDir,
                });
              }}
            >
              <fieldset disabled={busy} className="basalt-grid">
                <label>
                  Runtime folder
                  <input
                    value={runtime ?? state.settings.runtimeDir}
                    onChange={(e) => setRuntime(e.target.value)}
                  />
                </label>
                <label>
                  Cores kept free
                  <input
                    type="number"
                    min="0"
                    max={state.cpuBudget.available - 1}
                    value={cores ?? state.settings.coresKeptFree}
                    onChange={(e) => setCores(Number(e.target.value))}
                  />
                  <small>
                    {state.cpuBudget.limit} of {state.cpuBudget.available}{" "}
                    logical CPUs allowed. Applies after saving and reloading a
                    model.
                  </small>
                </label>
                <div className="basalt-actions">
                  <button type="submit">Save engine settings</button>
                  <button
                    type="button"
                    disabled={state.runtime.ready}
                    onClick={() => act("setup")}
                  >
                    Prepare engine
                  </button>
                </div>
              </fieldset>
            </form>
            <p>
              Linux x64, AVX2, NVIDIA Blackwell sm_120 and driver 580.95.05 or
              newer. CUDA 13 libraries are installed privately.
            </p>
          </details>
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              const result = await act("scan", { path });
              if (result) setScan(result);
            }}
          >
            <fieldset disabled={busy}>
              <label>
                Model file or folder
                <input
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                  placeholder="/path/to/models"
                  required
                />
              </label>
              <button>Inspect files</button>
            </fieldset>
          </form>
          {scan && (
            <div>
              {scan.models.map((m) => (
                <p key={m.path}>
                  {m.name} · {gib(m.size)}{" "}
                  <button
                    disabled={busy}
                    onClick={() => act("import", { path: m.path })}
                  >
                    Add model
                  </button>
                </p>
              ))}
              {!scan.models.length && (
                <p>No supported .basalt v2 packs found.</p>
              )}
              {scan.errors.map((e) => (
                <p key={e.path} role="alert">
                  {e.path}: {e.error}
                </p>
              ))}
            </div>
          )}
          <details>
            <summary>Download an official model pack</summary>
            <p>
              Model packs can be hundreds of gigabytes. The download verifies
              the published size and SHA-256 before importing.
            </p>
            <fieldset disabled={busy}>
              <label>
                Repository
                <select
                  value={repo}
                  onChange={(e) => {
                    setRepo(e.target.value);
                    setPacks([]);
                    setFile("");
                  }}
                >
                  {repos.map((r) => (
                    <option key={r}>{r}</option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                onClick={async () => {
                  const result = await act("catalog", { repo });
                  if (result) {
                    setPacks(result);
                    setFile(result[0]?.file || "");
                  }
                }}
              >
                List packs
              </button>
              {!!packs.length && (
                <>
                  <label>
                    Pack
                    <select
                      value={file}
                      onChange={(e) => setFile(e.target.value)}
                    >
                      {packs.map((p) => (
                        <option key={p.file} value={p.file}>
                          {p.file} ({gib(p.size)})
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    onClick={() => act("download", { repo, file })}
                  >
                    Download and add
                  </button>
                </>
              )}
            </fieldset>
          </details>
          <div>
            {state.profiles.map((profile) => (
              <Profile
                key={profile.id}
                {...{ profile, architectures: state.architectures, busy, act }}
              />
            ))}
          </div>
          {!state.profiles.length && (
            <p>
              Import a Basalt model pack to make it available in the model
              picker. Strata GGUF profiles are kept separately.
            </p>
          )}
          {state.job && (
            <div role="status">
              <p>
                {state.job.status}
                {state.job.progress &&
                  ` · ${gib(state.job.progress.written)} / ${gib(state.job.progress.total)}`}
              </p>
              {state.job.status === "running" && (
                <button disabled={pending} onClick={() => act("cancel-job")}>
                  Cancel operation
                </button>
              )}
              {state.job.kind === "export-config" &&
                state.job.status === "complete" && (
                  <DownloadConfig config={state.job.result} />
                )}
              <pre>{state.job.log}</pre>
              {state.job.error && <p role="alert">{state.job.error}</p>}
            </div>
          )}
          {state.logs.map((log) => (
            <details key={log.id}>
              <summary>Engine log</summary>
              <pre>{log.text}</pre>
            </details>
          ))}
        </>
      )}
    </section>
  );
}
export const inject = ["slots"];
export function apply(ctx) {
  ctx.slots.inject("settings.models.footer", () =>
    ctx.slots.register(
      { name: "settings.models.footer", id: "dsh-basalt", order: 11 },
      BasaltCard,
    ),
  );
}
