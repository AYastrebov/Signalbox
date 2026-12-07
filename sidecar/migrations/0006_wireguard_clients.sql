-- Spec 32, stage 2: what the hub remembers about a WireGuard client beyond its
-- peer in the config. Keyed by the peer's public key (standard base64), so
-- moving an entry between the forms and YAML, or restoring a revision, finds
-- it again. `private_key` is NULL for a client whose key the hub didn't make.
CREATE TABLE wireguard_clients (
  public_key  TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  private_key TEXT,
  created_at  INTEGER NOT NULL
);
