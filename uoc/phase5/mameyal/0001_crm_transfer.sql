CREATE TABLE IF NOT EXISTS crm_transfers (
  request_id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  approved_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  case_ref TEXT,
  updated_at TEXT NOT NULL
);
