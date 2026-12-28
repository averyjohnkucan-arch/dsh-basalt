import z from "@deepseek-ai/schemastery";
import { BasaltService } from "./lib/service.js";
import { BasaltAdapter } from "./lib/adapter.js";
import { attachScheduler } from "./lib/scheduler.js";
import { actionPath, handler, attachWebRoute } from "./lib/http.js";

export const inject = ["llm"];
export const Config = z.object({
  dataDir: z
    .string()
    .description("Private Basalt runtime, profiles and cache folder.")
    .default(""),
});
export async function apply(ctx, config) {
  let registration;
  const service = new BasaltService(config, () => {
    try {
      registration?.replace(["basalt"]);
    } catch (error) {
      if (error.code === "REGISTRATION_DISPOSED") registration = undefined;
      else throw error;
    }
  });
  try {
    await service.init();
  } catch (error) {
    await service.dispose().catch(() => {});
    throw error;
  }
  ctx.effect(() => () => service.dispose());
  ctx.provide("basalt", {
    getModelCapabilities(modelId) {
      return service.modelCapabilities(modelId);
    },
    supportsNativeVideo(modelId) {
      return Boolean(
        service.modelCapabilities(modelId)?.nativeVideo?.supported,
      );
    },
  });
  ctx.effect(() => {
    const owned = ctx.llm.registerAdapter(
      ["basalt"],
      new BasaltAdapter(ctx, service),
    );
    registration = owned;
    return () => {
      registration = undefined;
      owned();
    };
  });
  ctx.inject(["connection"], (scope) => {
    const routes = scope.get("connection")?.fetch;
    if (routes?.register)
      scope.effect(() =>
        routes.register({
          path: actionPath,
          methods: ["POST"],
          requestBody: "buffered",
          fetch: handler(service),
        }),
      );
  });
  ctx.inject(["webServer"], (scope) => attachWebRoute(scope, service));
  attachScheduler(ctx, service);
  // Discovery is offline. A chat prepares the selected model before requesting the GPU.
}
