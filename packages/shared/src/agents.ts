import { z } from 'zod';
import { resourceAliasSchema } from './aliases.js';
import { modelIdSchema } from './chat.js';

export const actorSchema = z.object({
  id: z.uuid(),
  email: z.email(),
  agentId: z.uuid().optional(),
  clanId: z.uuid().optional(),
});
export type Actor = z.infer<typeof actorSchema>;
export const agentRoleSchema = z.enum(['worker', 'orchestrator']);
const workerModelListSchema = z
  .array(modelIdSchema)
  .max(16)
  .refine((models) => new Set(models).size === models.length, 'Model identifiers must be unique');
export const supportedModelsSchema = workerModelListSchema.min(1);
export const setAgentModelsSchema = z.object({ supportedModels: workerModelListSchema }).strict();

// Provider-qualified IDs require a worker configured to reach that provider.
export function requiresWorkerModelCapability(model: string) {
  return (
    /^(?:openrouter|deepseek|kimi|grok|mistral|qwen|responses|antigravity):/.test(model) ||
    /^[\w.-]+\/[\w.-]+(?::[\w.-]+)?$/.test(model)
  );
}
export const agentSchema = z.object({
  alias: resourceAliasSchema.nullish(),
  id: z.uuid(),
  clanId: z.uuid(),
  ownerId: z.uuid(),
  name: z.string(),
  createdAt: z.iso.datetime(),
  role: agentRoleSchema.default('worker'),
  // Null or omitted leaves available models unspecified. An empty list withdraws the worker from new delegations.
  supportedModels: workerModelListSchema.nullish(),
});
export type Agent = z.infer<typeof agentSchema>;
export const registerAgentSchema = z
  .object({
    alias: resourceAliasSchema.optional(),
    name: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .refine((name) => !name.includes('\0'), 'Agent names cannot contain NUL'),
    role: agentRoleSchema.default('worker'),
    supportedModels: supportedModelsSchema.optional(),
  })
  .strict()
  .refine(({ role, supportedModels }) => role === 'worker' || supportedModels === undefined, {
    message: 'Only workers can advertise supported models',
    path: ['supportedModels'],
  });
export const agentRegistrationSchema = z.object({
  agent: agentSchema,
  token: z.string().regex(/^clqn_[A-Za-z0-9_-]{43}$/),
});
// `active` is false once an agent's token is revoked. `allowedModels` are the owner's model limits; null allows any.
// Older servers omit both.
export const agentsSchema = z.object({
  agents: z.array(
    agentSchema.extend({ active: z.boolean().optional(), allowedModels: z.array(z.string()).nullable().optional() }),
  ),
  nextCursor: z.uuid().optional(),
});
export const revokedAgentSchema = z.object({ agent: agentSchema, revoked: z.literal(true) });
export const logoutSchema = z.object({ revoked: z.boolean() });
