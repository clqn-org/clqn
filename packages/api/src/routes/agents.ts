import { type Actor, ApiError, registerAgentSchema, setAgentModelsSchema, setAliasSchema } from '@clqn/shared';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import type { WorkspaceStore } from '../db/store.js';
import { pageResponse, parsePage } from '../lib/pagination.js';

export function createAgentRoutes(store: WorkspaceStore) {
  const app = new Hono<{ Variables: { user: Actor } }>();
  const smallBody = bodyLimit({
    maxSize: 4096,
    onError: (c) => c.json({ error: { code: 'INVALID_REQUEST', message: 'Request body is too large' } }, 413),
  });
  app.post('/clans/:clanId/agents', smallBody, async (c) => {
    const id = z.uuid().safeParse(c.req.param('clanId'));
    if (!id.success) return c.json({ error: { code: 'NOT_FOUND', message: 'Clan not found' } }, 404);
    const parsed = registerAgentSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success)
      return c.json(
        {
          error: {
            code: 'INVALID_REQUEST',
            message: 'Provide a valid agent name, role, optional alias and worker models',
          },
        },
        400,
      );
    const { name, role, alias, supportedModels } = parsed.data;
    return c.json(await store.registerAgent(c.get('user'), id.data, name, role, alias, supportedModels), 201);
  });
  app.post('/clans/:clanId/agents/:agentId/alias', smallBody, async (c) => {
    const parsed = setAliasSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw new ApiError(400, 'INVALID_REQUEST', 'Provide a valid agent alias');
    return c.json(
      await store.setAgentAlias(c.get('user'), c.req.param('clanId'), c.req.param('agentId'), parsed.data.alias),
    );
  });
  app.post('/clans/:clanId/agents/:agentId/models', smallBody, async (c) => {
    const parsed = setAgentModelsSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) throw new ApiError(400, 'INVALID_REQUEST', 'Provide a list of distinct supported model IDs');
    return c.json(
      await store.setAgentModels(
        c.get('user'),
        c.req.param('clanId'),
        c.req.param('agentId'),
        parsed.data.supportedModels,
      ),
    );
  });
  for (const action of ['revoke', 'token'] as const) {
    app.post(`/clans/:clanId/agents/:agentId/${action}`, smallBody, async (c) => {
      const body = z
        .object({})
        .strict()
        .safeParse(await c.req.json().catch(() => null));
      if (!body.success) throw new ApiError(400, 'INVALID_REQUEST', 'Expected an empty JSON object');
      const result = await store.resetAgentCredentials(
        c.get('user'),
        c.req.param('clanId'),
        c.req.param('agentId'),
        action === 'token',
      );
      return c.json(action === 'token' ? result : { agent: result.agent, revoked: true });
    });
  }
  app.get('/clans/:clanId/agents', async (c) => {
    const id = z.uuid().safeParse(c.req.param('clanId'));
    if (!id.success) return c.json({ error: { code: 'NOT_FOUND', message: 'Clan not found' } }, 404);
    const page = parsePage(c.req.query());
    return c.json(
      pageResponse('agents', await store.listAgents(c.get('user'), id.data, page), page.limit, (agent) => agent.id),
    );
  });
  app.get('/agent', async (c) => {
    const agent = await store.agentStatus(c.get('user'));
    if (!agent) return c.json({ error: { code: 'NOT_FOUND', message: 'Agent registration not found' } }, 404);
    return c.json(agent);
  });
  return app;
}
