import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import { agentRegistrationSchema, agentsSchema, chatStateSchema, defaultChatSettings, errorSchema } from '@clqn/shared';
import { createApp } from '../src/app.js';
import { database, skip } from './postgres.js';

async function workerClan(t: TestContext) {
  const { sql, connection, user } = await database(t);
  const [host, member, outsider] = await Promise.all([user(), user(), user()]);
  const clan = await connection.store.createClan(host.user.id, 'Worker models');
  await sql`insert into memberships (clan_id, user_id) values (${clan.id}, ${member.user.id})`;
  const coordinator = await connection.store.registerAgent(host.user, clan.id, 'Coordinator', 'orchestrator');
  const app = createApp(connection.store, connection.db);
  const request = (token: string, path: string, body?: object) =>
    app.request(`/v1/clans/${clan.id}${path}`, {
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
  return { sql, connection, host, member, outsider, clan, coordinator, request };
}

async function errorCode(response: Response, status: number) {
  assert.equal(response.status, status, await response.clone().text());
  return errorSchema.parse(await response.json()).error.code;
}

test('PostgreSQL: models must be supported by the worker and allowed by its owner', { skip }, async (t) => {
  const { sql, connection, host, member, outsider, clan, coordinator, request } = await workerClan(t);
  const legacy = await connection.store.registerAgent(member.user, clan.id, 'Legacy worker');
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
  assert.equal((await setModels(member.token, [grok, grok])).status, 400);
  assert.equal((await request(host.token, `/agents/${coordinator.agent.id}/models`, { supportedModels })).status, 400);

  assert.equal((await request(host.token, '/chat/join', defaultChatSettings)).status, 200);
  const setAllowedModels = (allowedModels: string[]) =>
    request(member.token, '/chat/join', { ...defaultChatSettings, allowedModels });
  assert.equal((await setAllowedModels([grok, deepseek])).status, 200);
  const messageId = randomUUID();
  assert.equal((await request(host.token, '/chat/messages', { id: messageId, text: 'Run the checks' })).status, 201);
  const decide = (id: string, workerId: string, model?: string) =>
    request(coordinator.token, `/chat/messages/${id}/decision`, {
      action: 'delegate',
      workerId,
      title: 'Run checks',
      description: 'Run the checks',
      estimatedTokens: 1000,
      model,
    });
  const propose = (model?: string) => decide(messageId, agent.id, model);
  assert.equal(await errorCode(await decide(messageId, legacy.agent.id, 'grok:grok-4.7'), 409), 'MODEL_NOT_SUPPORTED');
  assert.equal(await errorCode(await decide(messageId, legacy.agent.id, grok), 409), 'MODEL_NOT_SUPPORTED');
  assert.equal(await errorCode(await decide(messageId, legacy.agent.id), 409), 'MODEL_NOT_SUPPORTED');
  assert.equal(await errorCode(await propose(grok), 409), 'MODEL_NOT_SUPPORTED');
  assert.equal(await errorCode(await propose(gemini), 409), 'MODEL_NOT_ALLOWED');
  assert.equal((await setModels(member.token, [gemini])).status, 200);
  assert.equal(await errorCode(await propose(), 409), 'MODEL_NOT_ALLOWED');
  const disabled = await setModels(member.token, []);
  assert.equal(disabled.status, 200);
  assert.deepEqual((await disabled.json()).supportedModels, []);
  const disabledListing = agentsSchema.parse(await (await request(host.token, '/agents')).json()).agents;
  const disabledWorker = disabledListing.find(({ id }) => id === agent.id);
  assert.deepEqual(disabledWorker?.supportedModels, []);
  assert.equal(disabledWorker?.active, true);
  assert.equal(await errorCode(await propose(), 409), 'MODEL_NOT_SUPPORTED');
  assert.equal((await setModels(member.token, supportedModels)).status, 200);
  assert.equal((await propose()).status, 200);
  const state = async () => chatStateSchema.parse(await (await request(member.token, '/chat/state')).json());
  assert.equal((await state()).approvals[0]?.model, deepseek);

  const approve = () => request(member.token, `/chat/messages/${messageId}/approval`, { approve: true });
  assert.equal((await setModels(member.token, [grok])).status, 200);
  assert.equal(await errorCode(await approve(), 409), 'LIMIT_REACHED');
  assert.equal((await setModels(member.token, supportedModels)).status, 200);
  assert.equal((await approve()).status, 200);
  const [run] = (await state()).runs;
  assert.equal(run?.model, deepseek);

  const claim = () => request(workerToken, `/tasks/${run!.taskId}/claim`, { messageId: run!.messageId });
  assert.equal(await errorCode(await request(workerToken, `/tasks/${run!.taskId}/claim`, {}), 409), 'CHAT_CONFLICT');
  assert.equal((await setModels(member.token, [grok])).status, 200);
  assert.equal(await errorCode(await claim(), 409), 'MODEL_NOT_SUPPORTED');
  assert.equal((await setModels(member.token, supportedModels)).status, 200);
  assert.equal((await setAllowedModels([gemini])).status, 200);
  assert.equal(await errorCode(await claim(), 409), 'MODEL_NOT_ALLOWED');
  assert.equal((await setAllowedModels([grok, deepseek])).status, 200);
  assert.equal((await claim()).status, 200);
  // A worker that waited for budget confirms its claim, which checks the model again. The claim stays its own.
  assert.equal((await setAllowedModels([gemini])).status, 200);
  assert.equal(await errorCode(await claim(), 409), 'MODEL_NOT_ALLOWED');
  assert.equal((await setAllowedModels([grok, deepseek])).status, 200);
  assert.equal((await setModels(member.token, [grok])).status, 200);
  assert.equal(await errorCode(await claim(), 409), 'MODEL_NOT_SUPPORTED');
  assert.equal((await state()).runs.find(({ messageId }) => messageId === run!.messageId)?.status, 'running');
  assert.equal((await setModels(member.token, supportedModels)).status, 200);
  assert.equal((await claim()).status, 200);
  assert.equal((await setModels(member.token, [])).status, 200);
  assert.equal((await request(workerToken, `/chat/tasks/${run!.taskId}/usage`, { tokens: 25 })).status, 200);
  assert.equal((await request(workerToken, `/tasks/${run!.taskId}/release`, {})).status, 200);

  // Verify decisions created before this model admission check do not grandfather a provider ID onto a legacy worker.
  const legacyMessage = randomUUID();
  const native = 'gpt-6.1-sol';
  assert.equal((await setAllowedModels([grok, native])).status, 200);
  assert.equal((await request(host.token, '/chat/messages', { id: legacyMessage, text: 'Review' })).status, 201);
  assert.equal((await decide(legacyMessage, legacy.agent.id)).status, 200);
  assert.equal((await state()).approvals[0]?.model, native);
  const setLegacyProposal = (model: string) =>
    sql`update chat_messages set proposal = jsonb_set(proposal, '{model}', to_jsonb(${model}::text)) where id = ${legacyMessage}`;
  const approveLegacy = () => request(member.token, `/chat/messages/${legacyMessage}/approval`, { approve: true });
  await setLegacyProposal(grok);
  assert.equal(await errorCode(await approveLegacy(), 409), 'LIMIT_REACHED');
  await setLegacyProposal(native);
  assert.equal((await approveLegacy()).status, 200);
  const legacyRun = (await state()).runs.find((run) => run.messageId === legacyMessage)!;
  const claimLegacy = (messageId?: string) => request(legacy.token, `/tasks/${legacyRun.taskId}/claim`, { messageId });
  await setLegacyProposal(grok);
  assert.equal(await errorCode(await claimLegacy(legacyMessage), 409), 'MODEL_NOT_SUPPORTED');
  assert.equal(await errorCode(await claimLegacy(), 409), 'MODEL_NOT_SUPPORTED');
  await setLegacyProposal(native);
  assert.equal((await setAllowedModels(['another-native-model'])).status, 200);
  assert.equal(await errorCode(await claimLegacy(legacyMessage), 409), 'MODEL_NOT_ALLOWED');
  assert.equal(await errorCode(await claimLegacy(), 409), 'MODEL_NOT_ALLOWED');
  assert.equal((await state()).runs.find(({ messageId }) => messageId === legacyMessage)?.status, 'queued');
  assert.equal((await setAllowedModels([native])).status, 200);
  assert.equal(await errorCode(await claimLegacy(randomUUID()), 409), 'CHAT_CONFLICT');
  // The released CLI omits the ID. A first native assignment still works with that request.
  assert.equal((await claimLegacy()).status, 200);
});

test('PostgreSQL: the owner can cancel exactly one queued delegation and release its reservation', {
  skip,
}, async (t) => {
  const { sql, connection, host, member, outsider, clan, coordinator, request } = await workerClan(t);
  const model = 'deepseek:deepseek-flash';
  const { agent, token: workerToken } = await connection.store.registerAgent(
    member.user,
    clan.id,
    'DeepSeek',
    'worker',
    undefined,
    [model],
  );
  assert.equal((await request(host.token, '/chat/join', defaultChatSettings)).status, 200);
  assert.equal((await request(member.token, '/chat/join', defaultChatSettings)).status, 200);
  const state = async (token = member.token) =>
    chatStateSchema.parse(await (await request(token, '/chat/state')).json());
  const queue = async (taskId?: string) => {
    const id = randomUUID();
    assert.equal((await request(host.token, '/chat/messages', { id, text: 'Review' })).status, 201);
    assert.equal(
      (
        await request(coordinator.token, `/chat/messages/${id}/decision`, {
          action: 'delegate',
          workerId: agent.id,
          title: 'Review',
          description: 'Review the repo',
          estimatedTokens: 50,
          taskId,
        })
      ).status,
      200,
    );
    assert.equal((await request(member.token, `/chat/messages/${id}/approval`, { approve: true })).status, 200);
    return (await state()).runs.find(({ messageId }) => messageId === id)!;
  };

  const first = await queue();
  const { taskId, messageId } = first;
  const cancel = (token: string, message = messageId) =>
    request(token, `/chat/tasks/${taskId}/cancel`, { messageId: message });
  assert.equal(first.canCancel, true);
  assert.equal((await state(host.token)).runs[0]?.canCancel, undefined);
  assert.equal((await cancel(outsider.token)).status, 404);
  assert.equal((await cancel(host.token)).status, 403);
  assert.equal((await cancel(workerToken)).status, 403);
  assert.equal((await cancel(member.token, randomUUID())).status, 409);
  assert.deepEqual((await state()).usage, { tokens: 0, reserved: 50, agents: 1, snapshot: true });
  assert.equal((await cancel(member.token)).status, 200);
  assert.equal((await cancel(member.token)).status, 200);
  const released = await state();
  assert.deepEqual(released.usage, { tokens: 0, reserved: 0, agents: 0, snapshot: true });
  assert.equal(released.runs[0]?.status, 'released');
  assert.equal(released.runs[0]?.canCancel, undefined);
  const [events] =
    await sql`select count(*)::int as total from events where resource_id = ${taskId} and type = 'task.released'`;
  assert.equal(events?.total, 1);

  const replacementModel = 'deepseek:deepseek-pro';
  assert.equal(
    (await request(member.token, `/agents/${agent.id}/models`, { supportedModels: [replacementModel] })).status,
    200,
  );
  const second = await queue(taskId);
  assert.equal(second.taskId, taskId);
  assert.equal(second.model, replacementModel);
  assert.equal(second.canCancel, true);
  assert.equal((await cancel(member.token)).status, 409);
  const claim = (expected?: string) => request(workerToken, `/tasks/${taskId}/claim`, { messageId: expected });
  assert.equal(await errorCode(await claim(messageId), 409), 'CHAT_CONFLICT');
  assert.equal(await errorCode(await claim(), 409), 'CHAT_CONFLICT');
  assert.equal((await state()).runs[0]?.status, 'queued');
  const racing = await Promise.all([claim(second.messageId), cancel(member.token, second.messageId)]);
  assert.deepEqual(racing.map(({ status }) => status).sort(), [200, 409]);
  if (racing[0]!.status === 200) {
    assert.equal((await state()).runs[0]?.status, 'running');
    assert.equal((await cancel(member.token, second.messageId)).status, 409);
  } else {
    assert.equal((await state()).runs[0]?.status, 'released');
    assert.equal((await claim(second.messageId)).status, 409);
  }
});
