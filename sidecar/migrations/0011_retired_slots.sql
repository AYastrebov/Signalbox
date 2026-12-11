-- Spec 31, stage 4: the slots that were someone's. Where users share a port by
-- a path each, shoes knows theirs by its position, so it is nobody else's
-- until shoes starts again.
CREATE TABLE retired_slots (
  template TEXT NOT NULL,
  slot     INTEGER NOT NULL,
  PRIMARY KEY (template, slot)
) WITHOUT ROWID;
CREATE TRIGGER retire_slot AFTER DELETE ON user_slots BEGIN
  INSERT OR IGNORE INTO retired_slots (template, slot) VALUES (OLD.template, OLD.slot);
END;
