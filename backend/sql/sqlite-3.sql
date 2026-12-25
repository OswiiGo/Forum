ALTER TABLE site ADD COLUMN registration_mode TEXT NOT NULL DEFAULT 'open'
  CHECK (registration_mode IN ('open','closed','invite'));
UPDATE site SET registration_mode=CASE WHEN registration_open=1 THEN 'open' ELSE 'closed' END;
UPDATE site SET name='OswiiGo Forum' WHERE name='Oswiigo Forum';

CREATE TABLE invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  digest TEXT UNIQUE NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  used_by INTEGER REFERENCES users(id),
  revoked_at TEXT,
  CHECK ((used_at IS NULL) = (used_by IS NULL)),
  CHECK (used_at IS NULL OR revoked_at IS NULL)
) STRICT;

CREATE TABLE site_logo (
  id INTEGER PRIMARY KEY CHECK (id=1),
  digest TEXT NOT NULL,
  mime TEXT NOT NULL CHECK (mime IN ('image/png','image/jpeg','image/webp')),
  content BLOB NOT NULL CHECK (length(content) BETWEEN 1 AND 524288)
) STRICT;
