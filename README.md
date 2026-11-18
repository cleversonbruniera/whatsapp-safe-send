# whatsapp-safe-send

How an AI can send WhatsApp (or SMS) messages **without** being able to spam, double-send, or message someone who said stop.

The AI drafts. A person approves. Only one small module sends, and it refuses unless every check passes. This is a provider-agnostic reference (Node 20+, no dependencies, 10 tests). Plug in your own transport (WhatsApp Cloud API, an SMS gateway) and your own store.

```bash
npm test
```

## The pipeline

Every message passes these gates, in order. Each stop is recorded with a reason.

| # | Gate | What it prevents |
|---|---|---|
| 1 | **Kill switch** (default OFF per tenant) | one flag halts all sending instantly |
| 2 | **Opt-out check** | messaging someone who replied STOP / SAIR / PARAR |
| 3 | **Human approval bound to the content hash** | an AI-written message nobody read; edits after approval |
| 4 | **Per-recipient daily limit** | pestering one person |
| 5 | **Per-account hourly limit** | burning the number's reputation |
| 6 | **Quiet hours in the recipient's timezone** | messages at midnight |
| 7 | **Atomic claim** (`UPDATE ... WHERE status='APPROVED' RETURNING`) | double sends from retries, double clicks, two workers |
| 8 | **Send, outside any database transaction** | pinned connections; "rolled back but already delivered" |
| 9 | **On provider error: stop and flag for review** | blind retries that double-send after a timeout |

## Design notes

- **Approval is not a boolean.** It stores the hash of the exact text that was approved. Change one character afterwards and the message is unapproved again.
- **The approver must be a human identity.** The code rejects an agent principal.
- **Claim before send, and never auto-retry on ambiguity.** If the provider call times out you do not know whether it delivered. Marking it `UNKNOWN_NEEDS_REVIEW` costs a minute of human attention; guessing costs a customer.
- **Opt-out is inbound-driven and permanent until the person opts back in.** Keywords differ by language; the set is configurable.
- **Pass the message id as the provider idempotency key** where the provider supports one.

## Files

- `src/safe-send.mjs` the outbox, gates, in-memory store
- `sql/outbox.sql` PostgreSQL contract: outbox, opt-outs, per-tenant kill switch, the claim statement
- `test/safe-send.test.mjs` each gate as a test

## Compliance

This is an engineering pattern, not legal advice. Messaging rules (consent, templates, 24-hour windows, local telemarketing and privacy law) depend on your provider and jurisdiction. Get consent first, and follow your provider's policy.

License: All rights reserved. Published to read and evaluate; see LICENSE.
