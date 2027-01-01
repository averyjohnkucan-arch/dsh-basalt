import { isQwen4 } from "./qwen4.js";
import { canonicalArchitecture } from "./models.js";
import { reasoning } from "../qwen4/lib/reasoning.js";

function standardThinking(profile) {
  const arch = canonicalArchitecture(profile.model.architecture);
  if (arch === "mistral5") {
    return {
      defaultEffort: ["low", "high", "max"].includes(profile.defaultEffort)
        ? profile.defaultEffort
        : "high",
      efforts: [
        {
          id: "low",
          name: "Low",
          description: "Native Mistral 5 low reasoning",
        },
        {
          id: "high",
          name: "High",
          description: "Native Mistral 5 high reasoning (default)",
        },
        {
          id: "max",
          name: "Max",
          description: "Native Mistral 5 max reasoning",
        },
      ],
    };
  }
  if (arch === "museglimmer") {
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
  if (arch === "glm5-next") {
    return {
      defaultEffort: ["off", "low", "high", "max"].includes(
        profile.defaultEffort,
      )
        ? profile.defaultEffort
        : "max",
      efforts: [
        { id: "off", name: "Off", description: "Disable thinking" },
        { id: "low", name: "Low", description: "Native GLM-5.3 low reasoning" },
        {
          id: "high",
          name: "High",
          description: "Native GLM-5.3 high reasoning",
        },
        {
          id: "max",
          name: "Max",
          description: "Native GLM-5.3 max reasoning (default)",
        },
      ],
    };
  }
  const deepseek = arch === "deepseek41";
  return {
    defaultEffort: deepseek
      ? ["off", "low", "medium", "high", "max"].includes(profile.defaultEffort)
        ? profile.defaultEffort
        : "high"
      : ["off", "low", "medium", "high"].includes(profile.defaultEffort)
        ? profile.defaultEffort
        : "medium",
    efforts: [
      { id: "off", name: "Off", description: "Disable thinking" },
      {
        id: "low",
        name: "Low",
        description: deepseek
          ? "Native DeepSeek 50/100"
          : "Native low reasoning",
      },
      {
        id: "medium",
        name: "Medium",
        description: deepseek
          ? "Native DeepSeek 75/100"
          : "Native default reasoning",
      },
      {
        id: "high",
        name: "High",
        description: deepseek
          ? "Native DeepSeek 75/100 (default)"
          : "Native xhigh (max) reasoning",
      },
      ...(deepseek
        ? [{ id: "max", name: "Max", description: "Native DeepSeek 100/100" }]
        : []),
    ],
  };
}

export function thinkingInfo(profile) {
  if (isQwen4(profile.model)) return reasoning;
  return standardThinking(profile);
}

export function thinkingPayload(
  profile,
  effort = thinkingInfo(profile).defaultEffort,
) {
  const arch = canonicalArchitecture(profile.model.architecture);
  if (arch === "mistral5") {
    const level =
      effort === "off" || effort === "none" || effort === "minimal"
        ? "low"
        : effort === "medium"
          ? "high"
          : effort === "xhigh"
            ? "max"
            : effort;
    if (!["low", "high", "max"].includes(level))
      throw new Error("Unsupported Basalt reasoning effort: " + effort);
    return {
      reasoning_effort: level,
      enable_thinking: true,
      chat_template_kwargs: { preserve_reasoning: true },
    };
  }
  if (arch === "museglimmer") {
    const level =
      effort === "off" || effort === "none" || effort === "minimal"
        ? "low"
        : effort === "max"
          ? "xhigh"
          : effort;
    if (!["low", "medium", "high", "xhigh"].includes(level))
      throw new Error("Unsupported Basalt reasoning effort: " + effort);
    return {
      reasoning_effort: level,
      enable_thinking: true,
      chat_template_kwargs: { preserve_reasoning: true },
    };
  }
  if (arch === "glm5-next") {
    const level =
      effort === "none"
        ? "off"
        : effort === "medium"
          ? "high"
          : effort === "xhigh"
            ? "max"
            : effort;
    if (!["off", "low", "high", "max"].includes(level))
      throw new Error("Unsupported Basalt reasoning effort: " + effort);
    return level === "off"
      ? {
          reasoning_effort: "none",
          enable_thinking: false,
          chat_template_kwargs: { enable_thinking: false },
        }
      : {
          reasoning_effort: level,
          enable_thinking: true,
          chat_template_kwargs: { preserve_reasoning: true },
        };
  }
  const deepseek = arch === "deepseek41";
  if (deepseek) {
    const level =
      effort === "xhigh" ? "max" : effort === "none" ? "off" : effort;
    if (!["off", "low", "medium", "high", "max"].includes(level))
      throw new Error("Unsupported Basalt reasoning effort: " + effort);
    return level === "off"
      ? {
          reasoning_effort: "none",
          enable_thinking: false,
          chat_template_kwargs: { enable_thinking: false },
        }
      : {
          reasoning_effort: level,
          enable_thinking: true,
          chat_template_kwargs: { preserve_reasoning: true },
        };
  }
  if (effort === "none") effort = "off";
  if (effort === "xhigh") effort = "high";
  if (!thinkingInfo(profile).efforts.some((x) => x.id === effort))
    throw new Error("Unsupported Basalt reasoning effort: " + effort);
  const native = effort === "high" ? "xhigh" : effort;
  return effort === "off"
    ? {
        reasoning_effort: "none",
        enable_thinking: false,
        chat_template_kwargs: { enable_thinking: false },
      }
    : {
        reasoning_effort: native,
        enable_thinking: true,
        chat_template_kwargs: { preserve_reasoning: true },
      };
}
