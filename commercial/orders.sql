-- Run only inside a private commercial schema, never a browser-exposed schema.
CREATE TABLE revive_test_orders (
  id TEXT PRIMARY KEY NOT NULL,
  quote_id TEXT UNIQUE NOT NULL,
  approved_by TEXT NOT NULL,
  approved_at BIGINT NOT NULL,
  expires BIGINT NOT NULL CHECK (expires > approved_at),
  selection TEXT NOT NULL,
  monthly INTEGER NOT NULL CHECK (monthly IN (0,3900,7900,14900)),
  total INTEGER NOT NULL CHECK (total > 0),
  due INTEGER NOT NULL CHECK (due = total OR due * 2 = total),
  session TEXT UNIQUE,
  stripe_event TEXT UNIQUE,
  intent TEXT UNIQUE,
  paid_at BIGINT,
  notification TEXT CHECK (notification IN ('pending','sent')),
  CHECK ((paid_at IS NULL AND stripe_event IS NULL AND intent IS NULL AND notification IS NULL)
      OR (paid_at IS NOT NULL AND stripe_event IS NOT NULL AND intent IS NOT NULL
          AND session IS NOT NULL AND notification IS NOT NULL))
);
