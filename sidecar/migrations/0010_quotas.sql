-- Spec 31, stage 3: how much a user may move, in bytes; NULL for no limit.
ALTER TABLE users ADD COLUMN quota INTEGER;
-- How often that starts again: 'daily', 'weekly' or 'monthly'; NULL for never.
ALTER TABLE users ADD COLUMN quota_reset TEXT;
-- The bytes of it they used, and since when.
ALTER TABLE users ADD COLUMN quota_used INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN quota_since INTEGER NOT NULL DEFAULT 0;
