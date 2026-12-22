// Both Qwen4 and DeepSeek V4.1 use native position-0 effort placement so
// Medium/Uncensored, High/Uncensored High, and High/Max vs Uncensored/Uncensored Max
// render identical prompts without appending trailing system turns after tool outputs.
export function turnEffortConfig() {
  return undefined;
}

export function withTurnEffort(_model, body) {
  return body;
}
