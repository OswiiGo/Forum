CREATE TABLE IF NOT EXISTS forum_installation (
  id INTEGER PRIMARY KEY CHECK (id=1), installation_id TEXT NOT NULL UNIQUE
) STRICT;

CREATE TABLE IF NOT EXISTS memberships (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
) STRICT;

CREATE INDEX IF NOT EXISTS memberships_expiry ON memberships(expires_at);

CREATE TABLE IF NOT EXISTS user_avatars (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  digest TEXT NOT NULL,
  mime TEXT NOT NULL CHECK (mime IN ('image/png','image/jpeg','image/webp')),
  content BLOB NOT NULL CHECK (length(content) BETWEEN 1 AND 524288)
) STRICT;

CREATE TABLE IF NOT EXISTS forum_license (
  id INTEGER PRIMARY KEY CHECK (id=1),
  installation_id TEXT NOT NULL UNIQUE,
  file TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS license_verification (
  id INTEGER PRIMARY KEY CHECK (id=1),
  license_id TEXT NOT NULL,
  proof TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS payment_plans (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, amountCents INTEGER NOT NULL,
      durationDays INTEGER NOT NULL, interval TEXT NOT NULL, color TEXT NOT NULL, active INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS payment_alternates (
      plan_id INTEGER PRIMARY KEY REFERENCES payment_plans(id) ON DELETE CASCADE,
      amount_cents INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS payment_orders (
      id TEXT PRIMARY KEY, userId INTEGER NOT NULL REFERENCES users(id), planId INTEGER NOT NULL REFERENCES payment_plans(id),
      planName TEXT NOT NULL, color TEXT NOT NULL, amountCents INTEGER NOT NULL, currency TEXT NOT NULL DEFAULT 'USD',
      durationDays INTEGER NOT NULL, interval TEXT NOT NULL, provider TEXT NOT NULL, externalId TEXT, subscriptionId TEXT,
      subscriptionStatus TEXT, checkoutUrl TEXT, status TEXT NOT NULL DEFAULT 'pending', createdAt TEXT NOT NULL, paidAt TEXT, expiresAt TEXT,
      UNIQUE(provider,externalId), UNIQUE(provider,subscriptionId)
    );
    CREATE INDEX IF NOT EXISTS order_lookup ON payment_orders(userId,createdAt DESC);
    CREATE TABLE IF NOT EXISTS payment_receipts (
      provider TEXT NOT NULL, receipt TEXT NOT NULL, orderId TEXT NOT NULL REFERENCES payment_orders(id),
      paidAt TEXT NOT NULL, expiresAt TEXT NOT NULL, reversed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(provider,receipt)
    );
    CREATE INDEX IF NOT EXISTS payment_recurrences ON payment_receipts(orderId,expiresAt);
    CREATE TABLE IF NOT EXISTS payment_refunds (provider TEXT NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY(provider,receipt));
    CREATE TABLE IF NOT EXISTS payment_events (provider TEXT NOT NULL, eventId TEXT NOT NULL, handledAt TEXT NOT NULL,
      PRIMARY KEY(provider,eventId));

CREATE INDEX IF NOT EXISTS membership_lookup ON payment_orders(userId,status,expiresAt DESC);
