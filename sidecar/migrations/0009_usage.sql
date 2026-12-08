-- Spec 31, stage 2: what each user moved through each shared listener
-- (`template`, its mark), by the minute and by the hour. `bucket` is when that
-- begins, in Unix seconds.
CREATE TABLE usage_minutes (
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bucket   INTEGER NOT NULL,
  template TEXT NOT NULL,
  upload   INTEGER NOT NULL,
  download INTEGER NOT NULL,
  PRIMARY KEY (user_id, bucket, template)
) WITHOUT ROWID;
CREATE TABLE usage_hours (
  user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bucket   INTEGER NOT NULL,
  template TEXT NOT NULL,
  upload   INTEGER NOT NULL,
  download INTEGER NOT NULL,
  PRIMARY KEY (user_id, bucket, template)
) WITHOUT ROWID;
