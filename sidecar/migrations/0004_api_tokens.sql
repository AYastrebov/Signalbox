-- Spec 30: API tokens for scripts and agents. Only a hash is stored; the
-- token is shown once. `scope_version` lets a build refuse a scope it
-- doesn't know instead of guessing (an older build must never widen one).
CREATE TABLE api_tokens (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL UNIQUE,
  token_hash    BLOB NOT NULL UNIQUE,
  scope         TEXT NOT NULL,
  scope_version INTEGER NOT NULL,
  created_at    INTEGER NOT NULL,
  last_used_at  INTEGER
);
