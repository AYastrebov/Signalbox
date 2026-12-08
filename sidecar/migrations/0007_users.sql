-- Spec 31, stage 1: people who use the proxy. They aren't in config revisions.
CREATE TABLE users (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
  note       TEXT NOT NULL,
  -- NULL while enabled; otherwise why not: 'admin' or 'expired'.
  disabled   TEXT,
  expires_at INTEGER,
  created_at INTEGER NOT NULL
);
-- What a user has on one shared listener. `template` is the mark in the
-- listener's managed row. `peer` is their WireGuard peer, as shoes reads it;
-- `private_key` is NULL when the hub doesn't have it.
CREATE TABLE user_access (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  template    TEXT NOT NULL,
  public_key  TEXT NOT NULL,
  private_key TEXT,
  peer        TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, template),
  UNIQUE (template, public_key)
);
-- Keys of deleted users, and old keys of rotated ones, that a kept revision
-- still mentions: restoring it must not let them back in.
CREATE TABLE revoked_keys (
  public_key TEXT PRIMARY KEY
);
