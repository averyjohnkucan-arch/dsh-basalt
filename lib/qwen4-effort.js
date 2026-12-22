// DeepSeek V4.1 1214 uses native control-token tail effort (tail-role-token 128799).
// Qwen4 uses native position-0 effort placement so Medium/Uncensored and
// High/Uncensored High render identical prompts without trailing system turns
// after tool outputs.
export function turnEffortConfig(model) {
  if (model.architecture === "deepseek41") return { "tail-role-token": 128799 };
  return undefined;
}

export function withTurnEffort(_model, body) {
  return body;
}
