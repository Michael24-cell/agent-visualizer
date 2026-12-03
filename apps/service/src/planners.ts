import type { RuntimeConfig } from '@harness/config';
import { completeTextClaude } from '@harness/runtime-claude';
import { AGENT_MODELS } from '@harness/contracts';
import { completeTextCodex } from '@harness/runtime-codex';
import { completeText, providerFor } from '@harness/runtime-openai';
import { CHATGPT_RESOURCE, type ChatGptAuth } from './chatgpt-auth.js';
import type { ModelPlanner } from './model-planner.js';

// The Planner for a connected account, or undefined for practice agents.
// Shared by the service and the planner eval so both ask the same way.
export function plannerFor(
  runtime: RuntimeConfig,
  chatgpt: Pick<ChatGptAuth, 'accessToken'>,
): ModelPlanner | undefined {
  switch (runtime.kind) {
    case 'chatgpt':
      return {
        label: runtime.model,
        modelId: runtime.model,
        provider: 'chatgpt',
        complete: (system, user, signal) =>
          completeText(
            {
              baseUrl: CHATGPT_RESOURCE,
              model: runtime.model,
              transport: 'responses',
              accessToken: () => chatgpt.accessToken(),
            },
            system,
            user,
            signal,
          ),
      };
    case 'codex':
      // Codex's own default model, read-only, on the ChatGPT plan.
      return {
        label: 'Codex',
        provider: 'chatgpt',
        complete: async (system, user, signal) => {
          const answer = await completeTextCodex(system, user, signal);
          return {
            text: answer.text,
            ...(answer.usage ? { usage: answer.usage } : {}),
          };
        },
      };
    case 'claude':
      // Planning is a short, structured answer: the balanced model.
      return {
        label: 'Claude Sonnet',
        modelId: AGENT_MODELS.sonnet.modelId,
        provider: 'anthropic',
        complete: (system, user, signal) =>
          completeTextClaude('sonnet', system, user, signal),
      };
    case 'openai':
      return {
        label: runtime.model,
        modelId: runtime.model,
        provider: providerFor(runtime.baseUrl),
        complete: (system, user, signal) =>
          completeText(
            {
              baseUrl: runtime.baseUrl,
              apiKey: runtime.apiKey,
              model: runtime.model,
              maxOutputTokens: 2_048,
            },
            system,
            user,
            signal,
          ),
      };
    default:
      return undefined;
  }
}
