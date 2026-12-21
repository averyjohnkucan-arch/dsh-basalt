import { isQwen4 } from "./qwen4.js";
import { reasoning } from "../qwen4/lib/reasoning.js";
import { projectionFor } from "./projection.js";

function standardThinking(profile) {
  const deepseek = profile.model.architecture === "deepseek41";
  return {
    defaultEffort: deepseek
      ? ["off", "low", "medium", "high", "max"].includes(profile.defaultEffort)
        ? profile.defaultEffort
        : "medium"
      : "medium",
    efforts: [
      { id: "off", name: "Off", description: "Disable thinking" },
      { id: "low", name: "Low" },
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
          ? "Native DeepSeek 75/100"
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
  const vector = projectionFor(profile.model);
  if (!vector) return standardThinking(profile);
  if (vector.decodeOnly) {
    const menu = standardThinking(profile);
    menu.efforts.push({
      id: "uncensored",
      name: "Uncensored",
      description:
        "High reasoning with 1214 decode steering and neutral prefill",
    });
    return menu;
  }
  return {
    defaultEffort: "medium",
    efforts: [
      { id: "off", name: "Off", description: "Disable thinking" },
      { id: "low", name: "Low" },
      { id: "medium", name: "Medium", description: "Native default reasoning" },
      { id: "high", name: "High", description: "Native xhigh reasoning" },
      {
        id: "uncensored",
        name: "Uncensored",
        description: profile.engineOptions?.["cvec-decode-only"]
          ? "Medium with decode-only projection and shared neutral prefill cache."
          : vector?.mode === "project"
            ? "Medium with per-layer projection during prompt reading and generation. Each mode has its own cached prefix."
            : "Medium with an additive direction during decode",
      },
    ],
  };
}
export function thinkingPayload(
  profile,
  effort = thinkingInfo(profile).defaultEffort,
  advertised,
) {
  if (projectionFor(profile.model)?.decodeOnly) {
    const on = effort === "uncensored";
    const level = on
      ? "refusal"
      : effort === "xhigh"
        ? "max"
        : effort === "none"
          ? "off"
          : effort;
    if (!["off", "low", "medium", "high", "max", "refusal"].includes(level))
      throw Error("Invalid DeepSeek effort");
    return {
      ...(level === "off"
        ? {
            reasoning_effort: "none",
            enable_thinking: false,
            chat_template_kwargs: {
              enable_thinking: false,
              dsh_neutral: true,
            },
          }
        : {
            reasoning_effort: level,
            enable_thinking: true,
            chat_template_kwargs: { dsh_neutral: true },
          }),
      ...(on ? {} : { experimental_speed_projection: false }),
    };
  }
  const requested = effort;
  const projected = Boolean(projectionFor(profile.model));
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
      ? ({ uncensored: "medium", high: "xhigh" }[effort] ?? effort)
      : effort;
  const payload =
    effort === "off"
      ? {
          reasoning_effort: "none",
          enable_thinking: false,
          chat_template_kwargs: { enable_thinking: false },
        }
      : { reasoning_effort: native, enable_thinking: true };
  if (projected)
    payload.experimental_speed_projection = effort === "uncensored";
  return payload;
}
