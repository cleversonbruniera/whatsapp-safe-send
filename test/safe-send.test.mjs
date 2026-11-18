import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOutbox, memoryStore, inQuietHours } from '../src/safe-send.mjs';

const human = { kind: 'human', id: 'ops-1' };
const noon = () => new Date('2026-03-10T17:00:00Z'); // noon in America/Chicago
const night = () => new Date('2026-03-11T06:00:00Z'); // midnight in America/Chicago

function setup(over = {}) {
  const store = memoryStore(); const sent = [];
  const transport = { send: async (m) => { sent.push(m); return `prov-${sent.length}`; } };
  const box = createOutbox({ store, transport, now: noon, config: {}, ...over });
  return { store, sent, box, transport };
}
const ready = async (box, id = 'm1', body = 'Hello', to = '+15550000001') => {
  await box.draft({ id, to, body, recipientTz: 'America/Chicago', draftedBy: 'ai-agent' });
  await box.approve(id, human); return id;
};

test('happy path sends once and records the provider id', async () => {
  const { box, sent } = setup(); const id = await ready(box);
  assert.equal((await box.send(id)).sent, true); assert.equal(sent.length, 1);
});

test('an AI cannot approve', async () => {
  const { box } = setup();
  await box.draft({ id: 'm1', to: '+1555', body: 'x', draftedBy: 'ai-agent' });
  await assert.rejects(box.approve('m1', { kind: 'agent', id: 'ai-agent' }), /human/);
});

test('unapproved drafts never send', async () => {
  const { box, sent } = setup();
  await box.draft({ id: 'm1', to: '+1555', body: 'x', draftedBy: 'ai-agent' });
  assert.equal((await box.send('m1')).reason, 'NOT_APPROVED'); assert.equal(sent.length, 0);
});

test('editing the body after approval voids the approval', async () => {
  const { box, store, sent } = setup(); const id = await ready(box);
  store._rows.get(id).body = 'Something the human never saw';
  assert.equal((await box.send(id)).reason, 'NOT_APPROVED'); assert.equal(sent.length, 0);
});

test('double send: second attempt cannot claim', async () => {
  const { box, sent } = setup(); const id = await ready(box);
  const [a, b, c] = await Promise.all([box.send(id), box.send(id), box.send(id)]);
  assert.equal(sent.length, 1);
  assert.equal([a, b, c].filter((r) => r.sent).length, 1);
});

test('kill switch stops everything', async () => {
  const { box, store, sent } = setup(); const id = await ready(box);
  store.setKill(true);
  assert.equal((await box.send(id)).reason, 'KILL_SWITCH'); assert.equal(sent.length, 0);
});

test('opt-out keyword suppresses future sends', async () => {
  const { box, sent } = setup(); const id = await ready(box);
  await box.handleInbound({ from: '+15550000001', text: ' STOP ' });
  assert.equal((await box.send(id)).reason, 'OPTED_OUT'); assert.equal(sent.length, 0);
});

test('per-recipient daily limit', async () => {
  const { box, sent } = setup({ config: { perRecipientPerDay: 2 } });
  for (const id of ['a', 'b', 'c']) { await ready(box, id, `msg ${id}`); }
  const results = []; for (const id of ['a', 'b', 'c']) results.push(await box.send(id));
  assert.equal(sent.length, 2); assert.equal(results[2].reason, 'RECIPIENT_DAILY_LIMIT');
});

test('quiet hours defer the send', async () => {
  const { box, sent } = setup({ now: night }); const id = await ready(box);
  assert.equal((await box.send(id)).reason, 'QUIET_HOURS'); assert.equal(sent.length, 0);
  assert.equal(inQuietHours(night(), 'America/Chicago', { start: 21, end: 8 }), true);
  assert.equal(inQuietHours(noon(), 'America/Chicago', { start: 21, end: 8 }), false);
});

test('provider error is NOT retried automatically: a human reviews (it may have delivered)', async () => {
  const { box, store } = setup({ transport: { send: async () => { throw new Error('timeout'); } } });
  const id = await ready(box);
  assert.equal((await box.send(id)).reason, 'PROVIDER_ERROR_NEEDS_REVIEW');
  assert.equal(store._rows.get(id).status, 'UNKNOWN_NEEDS_REVIEW');
  assert.equal((await box.send(id)).reason, 'ALREADY_CLAIMED'); // no silent second attempt
});
