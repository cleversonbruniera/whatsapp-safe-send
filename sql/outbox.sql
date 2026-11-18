-- PostgreSQL contract for the safe-send outbox.
CREATE TABLE IF NOT EXISTS outbox (
  id            TEXT PRIMARY KEY,
  tenant_id     TEXT NOT NULL,
  recipient     TEXT NOT NULL,
  body          TEXT NOT NULL,
  body_hash     TEXT NOT NULL,
  recipient_tz  TEXT NOT NULL DEFAULT 'UTC',
  status        TEXT NOT NULL CHECK (status IN
                ('DRAFT','APPROVED','SENDING','SENT','BLOCKED','SUPPRESSED','DEFERRED','UNKNOWN_NEEDS_REVIEW')),
  drafted_by    TEXT NOT NULL,
  approved_by   TEXT,
  approved_hash TEXT,
  reason        TEXT,
  provider_id   TEXT,
  sent_at       TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The atomic claim. One row returned = you own the send. Zero rows = someone else does, or it is not approved.
--   UPDATE outbox SET status = 'SENDING'
--   WHERE id = $1 AND status = 'APPROVED' RETURNING id;

CREATE TABLE IF NOT EXISTS opt_outs (
  tenant_id TEXT NOT NULL,
  recipient TEXT NOT NULL,
  source    TEXT NOT NULL,           -- KEYWORD | MANUAL | COMPLAINT
  at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, recipient)
);

CREATE TABLE IF NOT EXISTS send_controls (   -- one row per tenant; the kill switch
  tenant_id TEXT PRIMARY KEY,
  sending_enabled BOOLEAN NOT NULL DEFAULT FALSE   -- default OFF
);

CREATE INDEX IF NOT EXISTS outbox_recipient_sent_idx ON outbox (tenant_id, recipient, sent_at) WHERE status = 'SENT';
-- Add row level security the same way as every tenant table (see multi-tenant-rls-pattern).
