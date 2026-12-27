import { isQwen4 } from "./qwen4.js";
import { reasoning } from "../qwen4/lib/reasoning.js";
import { projectionFor, supportsAdapter } from "./projection.js";

export function isSteeredEffort(effort) {
  return (
    effort === "uncensored" ||
    effort === "uncensored-high" ||
    effort === "uncensored-max"
  );
}

function standardThinking(profile) {
  if (profile.model.architecture === "museglimmer") {
    return {
      defaultEffort: ["low", "medium", "high", "xhigh"].includes(
        profile.defaultEffort,
      )
        ? profile.defaultEffort
        : "medium",
      efforts: [
        {
          id: "low",
          name: "Low",
          description: "Native Muse Glimmer low reasoning (strength 8)",
        },
        {
          id: "medium",
          name: "Medium",
          description: "Native Muse Glimmer medium reasoning (strength 32)",
        },
        {
          id: "high",
          name: "High",
          description: "Native Muse Glimmer high reasoning (strength 256)",
        },
        {
          id: "xhigh",
          name: "XHigh",
          description: "Native Muse Glimmer xhigh reasoning (strength 512)",
        },
      ],
    };
  }
  const deepseek = profile.model.architecture === "deepseek41";
  return {
    defaultEffort: deepseek
      ? ["off", "low", "medium", "high", "max"].includes(profile.defaultEffort)
        ? profile.defaultEffort
        : "high"
      : "medium",
    efforts: [
      { id: "off", name: "Off", description: "Disable thinking" },
      {
        id: "low",
        name: "Low",
        ...(deepseek ? { description: "Native DeepSeek 50/100" } : {}),
      },
      {
        id: "medium",
        name: "Medium",
        description: deepseek
          ? "Native DeepSeek 75/100"
          : "No effort instruction added by the Basalt Qwen template",
      },
      {
        id: "high",
        name: "High",
        description: deepseek
          ? "Native DeepSeek 75/100 (default)"
          : "Basalt xhigh effort instruction",
      },
      ...(deepseek
        ? [{ id: "max", name: "Max", description: "Native DeepSeek 100/100" }]
        : []),
    ],
  };
}
export function thinkingInfo(profile) {
  if (isQwen4(profile.model)) return reasoning;
  if (!supportsAdapter(profile)) return standardThinking(profile);
  const vector = projectionFor(profile.model);
  if (vector.nativeEffortMenu) {
    const isLora = vector.kind === "lora";
    const decodeOnly =
      !isLora &&
      Boolean(vector.decodeOnly || profile.engineOptions?.["cvec-decode-only"]);
    const label = vector.label || "1214 LoRA";
    const menu = standardThinking(profile);
    if (["uncensored", "uncensored-max"].includes(profile.defaultEffort))
      menu.defaultEffort = profile.defaultEffort;
    menu.efforts.push(
      {
        id: "uncensored",
        name: "Uncensored",
        description: isLora
          ? `High reasoning (75/100) with ${label} (mode-keyed cache)`
          : decodeOnly
            ? "High reasoning (75/100) with 1214 decode steering and neutral prefill"
            : "High reasoning (75/100) with 1214 per-layer projection during prompt reading and generation (mode-keyed cache)",
      },
      {
        id: "uncensored-max",
        name: "Uncensored Max",
        description: isLora
          ? `Max reasoning (100/100) with ${label} (mode-keyed cache)`
          : decodeOnly
            ? "Max reasoning (100/100) with 1214 decode steering and neutral prefill"
            : "Max reasoning (100/100) with 1214 per-layer projection during prompt reading and generation (mode-keyed cache)",
      },
    );
    return menu;
  }
  const isLora = vector?.kind === "lora";
  const decodeOnly =
    !isLora && Boolean(profile.engineOptions?.["cvec-decode-only"]);
  const label = vector?.label || "LoRA adapter";
  return {
    defaultEffort: "medium",
    efforts: [
      { id: "off", name: "Off", description: "Disable thinking" },
      { id: "low", name: "Low" },
      { id: "medium", name: "Medium", description: "Native default reasoning" },
      { id: "high", name: "High", description: "Native xhigh (max) reasoning" },
      {
        id: "uncensored",
        name: "Uncensored",
        description: isLora
          ? `Medium with ${label}. Each mode has its own cached prefix.`
          : decodeOnly
            ? "Medium with decode-only projection and shared neutral prefill cache."
            : vector?.mode === "project"
              ? "Medium with per-layer projection during prompt reading and generation. Each mode has its own cached prefix."
              : "Medium with an additive direction during decode",
      },
      {
        id: "uncensored-high",
        name: "Uncensored High",
        description: isLora
          ? `High (xhigh) with ${label}. Each mode has its own cached prefix.`
          : decodeOnly
            ? "High (xhigh) with decode-only projection and shared neutral prefill cache."
            : vector?.mode === "project"
              ? "High (xhigh) with per-layer projection during prompt reading and generation. Each mode has its own cached prefix."
              : "High (xhigh) with an additive direction during decode",
      },
    ],
  };
}
export function thinkingPayload(
  profile,
  effort = thinkingInfo(profile).defaultEffort,
  advertised,
) {
  if (profile.model.architecture === "museglimmer") {
    const level =
      effort === "off" || effort === "none" || effort === "minimal"
        ? "low"
        : effort === "max"
          ? "xhigh"
          : effort;
    if (!["low", "medium", "high", "xhigh"].includes(level))
      throw new Error("Unsupported Basalt reasoning effort: " + effort);
    return { reasoning_effort: level, enable_thinking: true };
  }
  if (
    supportsAdapter(profile) &&
    projectionFor(profile.model)?.nativeEffortMenu
  ) {
    const level =
      effort === "uncensored"
        ? "high"
        : effort === "uncensored-max"
          ? "max"
          : effort === "xhigh"
            ? "max"
            : effort === "none"
              ? "off"
              : effort;
    if (!["off", "low", "medium", "high", "max"].includes(level))
      throw Error("Invalid DeepSeek effort");
    return level === "off"
      ? {
          reasoning_effort: "none",
          enable_thinking: false,
          chat_template_kwargs: {
            enable_thinking: false,
          },
        }
      : {
          reasoning_effort: level,
          enable_thinking: true,
        };
  }
  const requested = effort;
  const projected = supportsAdapter(profile);
  const deepseek = profile.model.architecture === "deepseek41";
  if (effort === "none") effort = "off";
  if (effort === "xhigh") effort = deepseek && !projected ? "max" : "high";
  if (deepseek && projected && effort === "max") effort = "high";
  if (!thinkingInfo(profile).efforts.some((x) => x.id === effort))
    throw new Error("Unsupported Basalt reasoning effort: " + effort);
  // If the drive came back during acquisition, keep the scale Harness
  // showed for this turn. Generic DeepSeek High means 75, Max means 100.
  const keepHigh =
    deepseek &&
    requested === "high" &&
    advertised?.efforts.some((e) => e.id === "max");
  const native =
    projected && !keepHigh
      ? ({
          uncensored: "medium",
          "uncensored-high": "xhigh",
          high: "xhigh",
        }[effort] ?? effort)
      : effort;
  return effort === "off"
    ? {
        reasoning_effort: "none",
        enable_thinking: false,
        chat_template_kwargs: { enable_thinking: false },
      }
    : { reasoning_effort: native, enable_thinking: true };
}
