import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { agentRegistrationSchema, agentsSchema, chatStateSchema, defaultChatSettings, errorSchema } from '@clqn/shared';
import { createApp } from '../src/app.js';
import { database, skip } from './postgres.js';

test('PostgreSQL: models must be supported by the worker and allowed by its owner', { skip }, async (t) => {
  const { sql, connection, user } = await database(t);
  const [host, member, outsider] = await Promise.all([user(), user(), user()]);
  const clan = await connection.store.createClan(host.user.id, 'Worker models');
  await sql`insert into memberships (clan_id, user_id) values (${clan.id}, ${member.user.id})`;
  const coordinator = await connection.store.registerAgent(host.user, clan.id, 'Coordinator', 'orchestrator');
  const legacy = await connection.store.registerAgent(member.user, clan.id, 'Legacy worker');
  const app = createApp(connection.store, connection.db);
  const request = (token: string, path: string, body?: object) =>
    app.request(`/v1/clans/${clan.id}${path}`, {
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
  const errorCode = async (response: Response, status: number) => {
    assert.equal(response.status, status, await response.clone().text());
    return errorSchema.parse(await response.json()).error.code;
  };

  const deepseek = 'deepseek/deepseek-flash';
  const gemini = 'google/gemini-flash';
  const grok = 'x-ai/grok';
  const supportedModels = [gemini, deepseek];
  for (const body of [
    { role: 'orchestrator', supportedModels },
    { supportedModels: [] },
    { supportedModels: [deepseek, deepseek] },
  ]) {
    assert.equal((await request(host.token, '/agents', { name: 'Invalid worker', ...body })).status, 400);
  }
  const registration = await request(member.token, '/agents', { name: 'OpenRouter', supportedModels });
  assert.equal(registration.status, 201, await registration.clone().text());
  const { agent, token: workerToken } = agentRegistrationSchema.parse(await registration.json());
  assert.deepEqual(agent.supportedModels, supportedModels);

  const listed = agentsSchema.parse(await (await request(host.token, '/agents')).json()).agents;
  assert.deepEqual(listed.find(({ id }) => id === agent.id)?.supportedModels, supportedModels);
  assert.equal(listed.find(({ id }) => id === legacy.agent.id)?.supportedModels ?? null, null);

  const setModels = (token: string, supportedModels: string[]) =>
    request(token, `/agents/${agent.id}/models`, { supportedModels });
  assert.equal((await setModels(outsider.token, [grok])).status, 404);
  assert.equal((await setModels(host.token, [grok])).status, 403);
  assert.equal((await setModels(workerToken, [grok])).status, 403);
  assert.equal((await setModels(member.token, [])).status, 400);
  assert.equal((await request(host.token, `/agents/${coordinator.agent.id}/models`, { supportedModels })).status, 400);

  assert.equal((await request(host.token, '/chat/join', defaultChatSettings)).status, 200);
  const setAllowedModels = (allowedModels: string[]) =>
    request(member.token, '/chat/join', { ...defaultChatSettings, allowedModels });
  assert.equal((await setAllowedModels([grok, deepseek])).status, 200);
  const messageId = randomUUID();
  assert.equal((await request(host.token, '/chat/messages', { id: messageId, text: 'Run the checks' })).status, 201);
  const decide = (model?: string) =>
    request(coordinator.token, `/chat/messages/${messageId}/decision`, {
      action: 'delegate',
      workerId: agent.id,
      title: 'Run checks',
      description: 'Run the checks',
      estimatedTokens: 1000,
      model,
    });
  assert.equal(await errorCode(await decide(grok), 409), 'MODEL_NOT_SUPPORTED');
  assert.equal(await errorCode(await decide(gemini), 409), 'MODEL_NOT_ALLOWED');
  assert.equal((await setModels(member.token, [gemini])).status, 200);
  assert.equal(await errorCode(await decide(), 409), 'MODEL_NOT_ALLOWED');
  assert.equal((await setModels(member.token, supportedModels)).status, 200);
  assert.equal((await decide()).status, 200);
  const state = async () => chatStateSchema.parse(await (await request(member.token, '/chat/state')).json());
  assert.equal((await state()).approvals[0]?.model, deepseek);

  const approve = () => request(member.token, `/chat/messages/${messageId}/approval`, { approve: true });
  assert.equal((await setModels(member.token, [grok])).status, 200);
  assert.equal(await errorCode(await approve(), 409), 'LIMIT_REACHED');
  assert.equal((await setModels(member.token, supportedModels)).status, 200);
  assert.equal((await approve()).status, 200);
  const [run] = (await state()).runs;
  assert.equal(run?.model, deepseek);

  const claim = () => request(workerToken, `/tasks/${run!.taskId}/claim`, {});
  assert.equal((await setModels(member.token, [grok])).status, 200);
  assert.equal(await errorCode(await claim(), 409), 'MODEL_NOT_SUPPORTED');
  assert.equal((await setModels(member.token, supportedModels)).status, 200);
  assert.equal((await setAllowedModels([gemini])).status, 200);
  assert.equal(await errorCode(await claim(), 409), 'MODEL_NOT_ALLOWED');
  assert.equal((await setAllowedModels([grok, deepseek])).status, 200);
  assert.equal((await claim()).status, 200);
});
