-- Spec 31, stage 1b: users of listeners that aren't WireGuard's. Each gets a
-- copy of the listener, with credentials derived from their secret.
ALTER TABLE users ADD COLUMN secret BLOB NOT NULL DEFAULT x'';
UPDATE users SET secret = randomblob(32);
-- The shared listeners (their marks, a JSON list) a user has; NULL for all.
ALTER TABLE users ADD COLUMN access TEXT;
-- Which of a shared listener's ports for users is a user's, from 0.
CREATE TABLE user_slots (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  template   TEXT NOT NULL,
  slot       INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, template),
  UNIQUE (template, slot)
);
