import { uiBatches } from "./ui-batches.js";
import { withTurnEffort } from "./qwen4-effort.js";
import { arrangePrefix } from "./prompt-prefix.js";
import { needsMetadata } from "./models.js";
import { isQwen4 } from "./qwen4.js";
import { sampling, efforts } from "../qwen4/lib/reasoning.js";
import {
  LlmAdapter,
  LlmError,
  resolveRetryPolicy,
  resolveImageAttachmentAccess,
} from "@deepseek-ai/dsh-llm";
import { PiAiAdapter } from "@deepseek-ai/dsh-llm-pi-ai";
import { createProvider } from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { samplingPayload } from "./sampling-presets.js";
import { adaptedAlias } from "./projection.js";
import { thinkingInfo, thinkingPayload } from "./thinking.js";
import {
  describeNativeVideo,
  extractToolNativeVideos,
  injectNativeVideoParts,
} from "./video.js";

/** DSH owns wire conversion, tools, streaming and image attachment handling. */
export class BasaltAdapter extends LlmAdapter {
  constructor(ctx, service) {
    super();
    this.ctx = ctx;
    this.service = service;
  }
  providerInfo(provider) {
    return { id: provider, name: "Basalt" };
  }
  profile(id) {
    try {
      return this.service.profile(id);
    } catch {
      throw new LlmError("Saved Basalt model not found", "UNKNOWN_MODEL");
    }
  }
  async listModels(provider) {
    return this.service.profiles.map((p) => ({
      provider,
      id: p.id,
      name: p.name,
      inputModalities: p.vision ? ["text", "image"] : ["text"],
    }));
  }
  delegate(
    provider,
    p,
    state,
    payloadOptions,
    effort,
    wireModel = p.id,
    toolCallVideos = null,
  ) {
    const qwen = isQwen4(p.model);
    const model = {
      id: p.id,
      name: p.name,
      api: "openai-completions",
      provider,
      baseUrl: `http://127.0.0.1:${state?.port || 1}/v1`,
      reasoning: true,
      thinkingLevelMap: { off: "", xhigh: "xhigh" },
      input: p.vision ? ["text", "image"] : ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: p.context,
      maxTokens: p.context,
      compat: {
        supportsDeveloperRole: false,
        supportsStore: false,
        ...(qwen ? { supportsReasoningEffort: false } : {}),
      },
    };
    const api = openAICompletionsApi();
    const wrap =
      (method) =>
      (target, context, options = {}) =>
        api[method](target, context, {
          ...options,
          async onPayload(payload, model) {
            const wire = (await options.onPayload?.(payload, model)) ?? payload;
            const samp = qwen ? null : samplingPayload(p, effort, wire);
            const mergedTemplateKwargs =
              !qwen &&
              (wire.chat_template_kwargs ||
                samp?.chat_template_kwargs ||
                payloadOptions?.chat_template_kwargs)
                ? {
                    ...(wire.chat_template_kwargs ?? {}),
                    ...(samp?.chat_template_kwargs ?? {}),
                    ...(payloadOptions?.chat_template_kwargs ?? {}),
                  }
                : undefined;
            const shaped = qwen
              ? sampling(wire, effort, "basalt")
              : withTurnEffort(p.model, {
                  ...wire,
                  ...samp,
                  ...payloadOptions,
                  ...(mergedTemplateKwargs
                    ? { chat_template_kwargs: mergedTemplateKwargs }
                    : {}),
                  ...(wireModel && wireModel !== p.id
                    ? { model: wireModel }
                    : {}),
                });
            return injectNativeVideoParts(shaped, toolCallVideos);
          },
        });
    const piProvider = createProvider({
      id: provider,
      name: "Basalt",
      baseUrl: model.baseUrl,
      auth: { apiKey: { name: "Basalt", resolve: async () => ({ auth: {} }) } },
      models: [model],
      api: {
        ...api,
        stream: wrap("stream"),
        streamSimple: wrap("streamSimple"),
      },
    });
    const profiles = new Map([
      [
        provider,
        {
          provider,
          displayName: "Basalt",
          piProvider,
          modelErrors: new Map(),
          configuredMaxTokens: new Map(),
          ...(qwen ? { timeoutMs: 86400000 } : {}),
          streamIdleTimeoutMs: qwen ? 86400000 : 900000,
          maxRequestImageBytes: 20 * 1024 * 1024,
          maxRequestImages: 50,
          imageOffloadCountQuantum: 10,
          requestImageBudgetCount: 20,
          requestImagePixelBudget: 4 * 1024 * 1024,
          requestImageMaxBytes: 1024 * 1024,
          maxImageBytes: 1024 * 1024,
          retryPolicy: resolveRetryPolicy(),
          headers: {},
        },
      ],
    ]);
    return new PiAiAdapter({
      profiles: () => profiles,
      resolveApiKey: async () => state?.apiKey || this.service.apiKey,
      auth: {
        credentials: {
          read: async () => undefined,
          list: async () => [],
          modify: async () => {
            throw new Error("Configure local engine credentials in Basalt");
          },
          delete: async () => {},
        },
        authContext: {
          env: async () => undefined,
          fileExists: async () => false,
        },
      },
      resolveAttachments: () => this.ctx.get("attachments"),
      resolveImageAccess: (attachments, ref) =>
        resolveImageAttachmentAccess(
          attachments,
          (path) => this.ctx.get("fs")?.processPathFromHostPath(path),
          ref,
        ),
    });
  }
  imageRequestPricing(provider, id) {
    const p = this.service.profiles.find((x) => x.id === id);
    if (!p) return undefined;
    return this.delegate(provider, p).imageRequestPricing?.(provider, id);
  }
  imageRequestTarget(provider, id, image) {
    return this.delegate(provider, this.profile(id)).imageRequestTarget(
      provider,
      id,
      image,
    );
  }
  async resolveModel(provider, id, signal) {
    let profile = this.profile(id);
    // Harness validates and fills in reasoning effort before it asks for a
    // lease. Retry an offline header here without starting setup or mutating
    // the registry. Only acquisition commits a verified metadata upgrade.
    if (needsMetadata(profile.model) && this.service.inspectModel) {
      signal?.throwIfAborted();
      const stored = profile.model;
      const header = await this.service
        .inspectModel(stored.path)
        .catch(() => undefined);
      signal?.throwIfAborted();
      if (
        header &&
        header.architecture === stored.architecture &&
        header.size === stored.size
      )
        profile = { ...profile, model: header };
    }
    const model = await this.delegate(provider, profile).resolveModel(
      provider,
      id,
      signal,
    );
    return { ...model, reasoning: thinkingInfo(profile) };
  }
  async prepareCall(provider, id, signal) {
    const adapter = this,
      service = this.service;
    const model = await this.resolveModel(provider, id, signal);
    return {
      model,
      async *stream(options) {
        const combined = options.signal
          ? AbortSignal.any([options.signal, service.shutdown.signal])
          : service.shutdown.signal;
        const lease = await service.acquire(id, combined, options.purpose);
        try {
          // A reconnected model drive can resolve the checkpoint during acquisition.
          const profile = adapter.profile(id);
          const qwen = isQwen4(profile.model);
          const effort =
            options.reasoningEffort ?? model.reasoning.defaultEffort;
          if (qwen && !efforts.includes(effort))
            throw new LlmError(
              "Unsupported Qwen4 reasoning effort: " + effort,
              "UNSUPPORTED_REASONING_EFFORT",
            );
          const wire = qwen ? {} : thinkingPayload(profile, effort);
          const wireModel = !qwen && profile.loraAdapter ? adaptedAlias(id) : id;
          const piEffort =
            {
              none: "off",
              max: "xhigh",
            }[wire.reasoning_effort] ?? wire.reasoning_effort;
          const videoCap = describeNativeVideo(profile, {
            state: lease.state,
            hasFfmpegLibs: service.hasFfmpegLibs,
          });
          const toolCallVideos = videoCap.supported
            ? await extractToolNativeVideos(
                options.messages,
                adapter.ctx.get("attachments"),
                { maxFramesCap: videoCap.maxFrames },
              )
            : null;
          const call = await adapter
            .delegate(
              provider,
              profile,
              lease.state,
              wire,
              effort,
              wireModel,
              toolCallVideos,
            )
            .prepareCall(provider, id, lease.signal);
          const events = call.stream({
            ...arrangePrefix(profile, options),
            signal: lease.signal,
            reasoningEffort: piEffort,
          });
          // Bound browser traffic from this unusually fast local pack only.
          yield* profile.model.checkpointName === "NVIDIA-Qwen4-35B-A3B-NVFP4"
            ? uiBatches(events)
            : events;
        } finally {
          lease.release();
        }
      },
    };
  }
  async *stream(options) {
    const call = await this.prepareCall(
      options.provider,
      options.model,
      options.signal,
    );
    yield* call.stream(options);
  }
}
