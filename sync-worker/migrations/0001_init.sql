-- Encrypted profile vaults shared across Perihelion and Emberglass.
-- Zero PII: the server stores only opaque ciphertext, IV, auth token hash, and version.
CREATE TABLE IF NOT EXISTS vaults (
  vault_id TEXT NOT NULL,
  app TEXT NOT NULL CHECK (app IN ('perihelion', 'emberglass')),
  auth_hash TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  encoding TEXT NOT NULL DEFAULT 'aes-gcm-v1',
  byte_length INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (vault_id, app)
);

CREATE INDEX IF NOT EXISTS idx_vaults_updated_at ON vaults (updated_at);
