// This pack encodes <|im_start|>system as [248045, 8678]. The native
// checkpoint must stop *before* the one-request instruction below.
export function turnEffortConfig(model) {
  if (
    model.architecture === "qwen4exp" &&
    model.checkpointName === "NVIDIA-Qwen4-35B-A3B-NVFP4" &&
    model.layerCount === 40 &&
    model.embeddingLength === 2048
  )
    return { "tail-role-token": 8678 };
  if (model.architecture === "deepseek41") return { "tail-role-token": 128799 };
  return undefined;
}

// Match Basalt's Qwen4.effort_level and Qwen4ChatEncoder. Only use levels
// from the final, validated thinkingPayload, never text from the caller.
const levels = new Map([
  ["none", "off"],
  ["low", "low"],
  ["medium", "high"],
  ["high", "high"],
  ["xhigh", "xhigh"],
]);

export function withTurnEffort(model, body) {
  if (turnEffortConfig(model)?.["tail-role-token"] !== 8678) return body;
  const level = levels.get(body.reasoning_effort);
  if (!level) throw new Error("Unsupported Qwen4 turn effort");
  // dsh_neutral suppresses the opening effort and enables late system
  // turns. Preserve contiguous leading system turns (such as arrangePrefix
  // snapshots) while keeping the frontend's usual treatment of late
  // system/developer messages. Only our fixed instruction gains a late
  // system role.
  const firstNonSystem = body.messages.findIndex((m) => m.role !== "system");
  const messages = body.messages.map((m, i) =>
    (m.role === "developer" && i > 0) ||
    (m.role === "system" && firstNonSystem >= 0 && i > firstNonSystem)
      ? { ...m, role: "user" }
      : m,
  );
  messages.push({
    role: "system",
    content: "Reasoning effort is set to " + level + ".",
  });
  return {
    ...body,
    messages,
    chat_template_kwargs: { ...body.chat_template_kwargs, dsh_neutral: true },
  };
}
