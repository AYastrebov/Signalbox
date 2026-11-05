CREATE TABLE config_revisions (
    id            INTEGER PRIMARY KEY,
    created_at    INTEGER NOT NULL,
    actor         TEXT NOT NULL,
    message       TEXT NOT NULL DEFAULT '',
    custom_yaml   TEXT NOT NULL,
    rendered_yaml TEXT NOT NULL,
    rendered_hash TEXT NOT NULL,
    outcome       TEXT NOT NULL,
    shoes_message TEXT,
    restored_from INTEGER
);

CREATE TABLE config_state (
    id        INTEGER PRIMARY KEY CHECK (id = 1),
    disk_hash TEXT
);
