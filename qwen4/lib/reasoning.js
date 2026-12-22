import { modelSampling } from './config.js';

export const reasoning = {
  defaultEffort: 'medium',
  efforts: [
    {
      id: 'off',
      name: 'Off',
      description: 'Disable thinking with Qwen’s non-thinking sampler.',
    },
    {
      id: 'low',
      name: 'Low',
      description: 'Qwen’s native low reasoning effort.',
    },
    {
      id: 'medium',
      name: 'Medium',
      description: 'Thinking with no added effort instruction.',
    },
    {
      id: 'xhigh',
      name: 'XHigh',
      description: 'Qwen’s native extra-high reasoning effort.',
    },
    {
      id: 'uncensored',
      name: 'Uncensored',
      description:
        'Medium with the published Qwen4 refusal projection enabled.',
    },
    {
      id: 'uncensored-high',
      name: 'Uncensored High',
      description:
        'XHigh (max reasoning) with the published Qwen4 refusal projection enabled.',
    },
  ],
};

export const efforts = reasoning.efforts.map(({ id }) => id);

export function sampling(payload, effort = reasoning.defaultEffort, engine) {
  if (!efforts.includes(effort))
    throw new RangeError('Unsupported Qwen4 reasoning effort: ' + effort);
  const uncensored = effort === 'uncensored' || effort === 'uncensored-high';
  const neutral = effort === 'medium' || effort === 'uncensored';
  const kwargs = { ...payload.chat_template_kwargs, dsh_neutral: neutral };
  delete kwargs.thinking;
  delete kwargs.enable_thinking;
  delete kwargs.reasoning_effort;
  if (!neutral)
    kwargs.reasoning_effort = effort === 'uncensored-high' ? 'xhigh' : effort;
  if (effort === 'off') kwargs.enable_thinking = false;
  // Explicit zero prevents an inherited server-wide adapter from reaching an ordinary turn.
  const result = {
    ...payload,
    ...modelSampling(effort === 'off' ? 'nonThinking' : 'thinking', engine),
    chat_template_kwargs: kwargs,
    lora: [{ id: 0, scale: uncensored ? 1 : 0 }],
  };
  if (engine === 'basalt') {
    result.experimental_speed_projection = uncensored;
    result.relaxed_drafting = false;
    delete result.repeat_penalty;
    delete result.lora;
  } else {
    delete result.repetition_penalty;
  }
  // Clients use several equivalent controls. The DSH selection owns the switch and budget.
  delete result.reasoning_effort;
  delete result.thinking;
  delete result.enable_thinking;
  delete result.reasoning_budget;
  delete result.reasoning_budget_tokens;
  delete result.thinking_budget_tokens;
  if (result.reasoning && typeof result.reasoning === 'object') {
    const { enabled, effort: inheritedEffort, ...rest } = result.reasoning;
    if (Object.keys(rest).length) result.reasoning = rest;
    else delete result.reasoning;
  } else {
    delete result.reasoning;
  }
  return result;
}
