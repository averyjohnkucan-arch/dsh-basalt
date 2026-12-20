// This pack encodes <|im_start|>system as [248045, 8678]. The native
// checkpoint must stop *before* the one-request instruction below.
export function turnEffortConfig(model) {
  return model.architecture === "qwen4exp" &&
    model.checkpointName === "NVIDIA-Qwen4-35B-A3B-NVFP4" &&
    model.layerCount === 40 &&
    model.embeddingLength === 2048
    ? { "tail-role-token": 8678 }
    : undefined;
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
  if (!turnEffortConfig(model)) return body;
  const level = levels.get(body.reasoning_effort);
  if (!level) throw new Error("Unsupported Qwen4 turn effort");
  // dsh_neutral suppresses the opening effort and enables late system
  // turns. Preserve the frontend's usual treatment of *existing* late
  // system/developer messages. Only our fixed instruction gains that role.
  const messages = body.messages.map((m, i) =>
    i > 0 && (m.role === "system" || m.role === "developer")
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
