// A safe outbox for messages an AI drafted. The AI may DRAFT. A person approves. Only this module sends.
//
// Pipeline for every message, in order. Any step can stop the send, and every stop is recorded:
//   kill switch -> opt-out -> approval -> content hash -> rate limits -> quiet hours -> atomic claim -> send -> record
//
// `store` and `transport` are injected. Production maps `store` to PostgreSQL (see sql/outbox.sql).
import { createHash } from 'node:crypto';

export const hashBody = (to, body) => createHash('sha256').update(`${to}\n${body}`).digest('hex');

export function createOutbox({ store, transport, config, now = () => new Date() }) {
  const cfg = {
    perRecipientPerDay: 2,
    perAccountPerHour: 30,
    quietHours: { start: 21, end: 8 }, // recipient-local hours; sending is blocked inside this window
    ...config,
  };

  async function draft({ id, to, body, recipientTz = 'UTC', draftedBy }) {
    await store.insertDraft({ id, to, body, bodyHash: hashBody(to, body), recipientTz, draftedBy, status: 'DRAFT', createdAt: now() });
    return id;
  }

  async function approve(id, approvedBy) {
    // The approver must be a human identity; an AI principal is never accepted here.
    if (!approvedBy || approvedBy.kind !== 'human') throw new Error('approval requires a human');
    const m = await store.get(id);
    await store.setApproval(id, { approvedBy: approvedBy.id, approvedHash: m.bodyHash });
  }

  async function send(id) {
    const m = await store.get(id);
    const stop = async (reason, status = 'BLOCKED') => { await store.record(id, status, reason); return { sent: false, reason }; };

    if (await store.killSwitchOn()) return stop('KILL_SWITCH');
    if (await store.isOptedOut(m.to)) return stop('OPTED_OUT', 'SUPPRESSED');
    // Approval is bound to the exact content. Edit the draft after approval and it is no longer approved.
    if (!m.approvedBy || m.approvedHash !== hashBody(m.to, m.body)) return stop('NOT_APPROVED');
    if (await store.countSince(m.to, 24 * 3600e3, now()) >= cfg.perRecipientPerDay) return stop('RECIPIENT_DAILY_LIMIT');
    if (await store.countAccountSince(3600e3, now()) >= cfg.perAccountPerHour) return stop('ACCOUNT_HOURLY_LIMIT');
    if (inQuietHours(now(), m.recipientTz, cfg.quietHours)) return stop('QUIET_HOURS', 'DEFERRED');

    // ATOMIC CLAIM: exactly one worker moves APPROVED -> SENDING. Retries, double clicks and
    // two workers racing all lose here. Provider is called only by the winner, outside any DB transaction.
    const won = await store.claim(id);
    if (!won) return { sent: false, reason: 'ALREADY_CLAIMED' };

    try {
      const providerId = await transport.send({ to: m.to, body: m.body, idempotencyKey: id });
      await store.record(id, 'SENT', null, providerId);
      return { sent: true, providerId };
    } catch (err) {
      // Do NOT auto-retry blindly: the provider may have delivered before the error. A human decides.
      await store.record(id, 'UNKNOWN_NEEDS_REVIEW', String(err.message ?? err));
      return { sent: false, reason: 'PROVIDER_ERROR_NEEDS_REVIEW' };
    }
  }

  /** Inbound handler: STOP-style keywords suppress the number forever (until it opts back in). */
  async function handleInbound({ from, text }) {
    const t = text.trim().toLowerCase();
    if (OPT_OUT.has(t)) { await store.addOptOut(from, 'KEYWORD'); return { optedOut: true }; }
    return { optedOut: false };
  }

  return { draft, approve, send, handleInbound };
}

export const OPT_OUT = new Set(['stop', 'sair', 'parar', 'cancelar', 'unsubscribe', 'no more']);

export function inQuietHours(date, tz, { start, end }) {
  const hour = Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: false, timeZone: tz }).format(date)) % 24;
  return start > end ? hour >= start || hour < end : hour >= start && hour < end;
}

/** In-memory store with the same contract as the SQL version. Used by the tests. */
export function memoryStore() {
  const rows = new Map(); const optOuts = new Set(); let kill = false;
  return {
    setKill(v) { kill = v; },
    async killSwitchOn() { return kill; },
    async insertDraft(r) { rows.set(r.id, { ...r }); },
    async get(id) { return { ...rows.get(id) }; },
    async setApproval(id, a) { Object.assign(rows.get(id), a, { status: 'APPROVED' }); },
    async isOptedOut(to) { return optOuts.has(to); },
    async addOptOut(to) { optOuts.add(to); },
    async countSince(to, ms, now) { return [...rows.values()].filter((r) => r.to === to && r.status === 'SENT' && now - r.sentAt < ms).length; },
    async countAccountSince(ms, now) { return [...rows.values()].filter((r) => r.status === 'SENT' && now - r.sentAt < ms).length; },
    async claim(id) { const r = rows.get(id); if (r.status !== 'APPROVED') return false; r.status = 'SENDING'; return true; },
    async record(id, status, reason, providerId) { const r = rows.get(id); r.status = status; r.reason = reason; if (status === 'SENT') { r.sentAt = new Date(); r.providerId = providerId; } },
    _rows: rows,
  };
}
