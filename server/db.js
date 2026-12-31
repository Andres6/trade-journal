const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');

const dataDir = path.join(__dirname, 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

const db = new Database(path.join(dataDir, 'journal.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    is_admin INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS positions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    symbol TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',        -- 'open' | 'closed'
    opened_at TEXT NOT NULL,
    closed_at TEXT,
    comment TEXT,
    closing_remarks TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS trades (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    position_id INTEGER NOT NULL REFERENCES positions(id) ON DELETE CASCADE,
    trade_date TEXT NOT NULL,
    action TEXT NOT NULL,                        -- 'SOLD' | 'BOT'
    size INTEGER NOT NULL,
    structure TEXT NOT NULL,
    price REAL NOT NULL,                          -- signed, broker convention: + debit / - credit
    net REAL NOT NULL,                             -- -100 * size * price
    comment TEXT,
    raw_text TEXT,
    schwab_activity_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category TEXT NOT NULL DEFAULT 'Lesson',
    title TEXT,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Calendar events: earnings, economic releases, expirations, reminders.
  -- user_id is on the table from the start, so this needs no ownership
  -- backfill the way positions/notes did.
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id),
    event_date TEXT NOT NULL,                    -- 'YYYY-MM-DD' (local calendar day)
    event_time TEXT,                              -- 'HH:MM' 24h, NULL = all-day
    title TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Other',       -- Earnings | Economic | Fed | Expiration | Other
    symbol TEXT,
    notes TEXT,
    source TEXT NOT NULL DEFAULT 'manual',        -- 'manual' or a feed name, for future imports
    external_id TEXT,                             -- feed's own id, so re-imports update instead of duplicate
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Extra symbols to pull earnings dates for (open-position symbols are automatic).
  CREATE TABLE IF NOT EXISTS watchlist (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    symbol TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (user_id, symbol)
  );

  -- Company headlines pulled from Finnhub for open-position + watchlist symbols.
  -- Headlines only (no article bodies); old rows are pruned on each sync.
  CREATE TABLE IF NOT EXISTS news (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    symbol TEXT NOT NULL,
    headline TEXT NOT NULL,
    source TEXT,
    url TEXT NOT NULL,
    published_at INTEGER NOT NULL,                -- unix seconds (UTC)
    external_id TEXT NOT NULL,                    -- Finnhub's article id (or a url fallback)
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (user_id, symbol, external_id)
  );

  -- Pictures attached to notes. The files live on disk in data/uploads/notes;
  -- this row just tracks who owns each one and which note it belongs to.
  CREATE TABLE IF NOT EXISTS note_images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id),
    filename TEXT NOT NULL,
    mime TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- One row each time a user "closes out" a year (see lib/yearArchive.js).
  CREATE TABLE IF NOT EXISTS year_closeouts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id),
    through_year INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS schwab_tokens (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    access_token TEXT,
    refresh_token TEXT,
    expires_at INTEGER,
    account_number TEXT,
    account_hash TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_trades_position ON trades(position_id);
  CREATE INDEX IF NOT EXISTS idx_positions_status ON positions(status);
  CREATE INDEX IF NOT EXISTS idx_events_date ON events(user_id, event_date);
  CREATE INDEX IF NOT EXISTS idx_note_images_note ON note_images(note_id);
  CREATE INDEX IF NOT EXISTS idx_news_published ON news(user_id, published_at);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_events_external
    ON events(user_id, source, external_id) WHERE external_id IS NOT NULL;
`);

// --- Migration: add user_id to positions/notes if this DB predates accounts ---
// This only ever ADDS a column and backfills it; it never touches existing
// trade/position/note rows beyond stamping them with an owner id, so
// upgrading never loses or alters real trade data.
function columnExists(table, column) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

function migrateOwnership() {
  const needsPositionsMigration = !columnExists('positions', 'user_id');
  const needsNotesMigration = !columnExists('notes', 'user_id');

  if (needsPositionsMigration) {
    db.exec('ALTER TABLE positions ADD COLUMN user_id INTEGER REFERENCES users(id)');
  }
  if (needsNotesMigration) {
    db.exec('ALTER TABLE notes ADD COLUMN user_id INTEGER REFERENCES users(id)');
  }

  // Seed the owner account from server/.env on first run, or if this DB
  // predates accounts entirely (users table empty).
  const userCount = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  if (userCount === 0) {
    const hash = process.env.APP_PASSWORD_HASH;
    if (!hash) {
      console.warn(
        'No users exist yet and APP_PASSWORD_HASH is not set in server/.env — set it and restart before logging in.'
      );
      return;
    }
    const username = process.env.APP_OWNER_USERNAME || 'owner';
    const info = db
      .prepare('INSERT INTO users (username, password_hash, is_admin) VALUES (?, ?, 1)')
      .run(username, hash);
    const ownerId = info.lastInsertRowid;

    // Any pre-existing positions/notes (from before accounts existed) belong
    // to the owner — this is what actually preserves real trade history
    // across the upgrade.
    db.prepare('UPDATE positions SET user_id = ? WHERE user_id IS NULL').run(ownerId);
    db.prepare('UPDATE notes SET user_id = ? WHERE user_id IS NULL').run(ownerId);

    console.log(`Seeded owner account "${username}" (existing data assigned to this account).`);
  }
}

// --- Migration: calendar events gain two flags for imported (Finnhub) rows ---
//   hidden: the user deleted an imported event; keep the row so sync never re-adds it
//   edited: the user changed an imported event; sync leaves it alone from then on
function migrateEvents() {
  if (!columnExists('events', 'hidden')) {
    db.exec('ALTER TABLE events ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0');
  }
  if (!columnExists('events', 'edited')) {
    db.exec('ALTER TABLE events ADD COLUMN edited INTEGER NOT NULL DEFAULT 0');
  }
}

// --- Migration: notes get a manual sort order and an optional group name ---
// sort_order is "lowest first". Existing notes are back-filled so they keep
// their current newest-first order.
function migrateNotes() {
  if (!columnExists('notes', 'group_name')) {
    db.exec('ALTER TABLE notes ADD COLUMN group_name TEXT');
  }
  if (!columnExists('notes', 'sort_order')) {
    db.exec('ALTER TABLE notes ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0');
    db.exec('UPDATE notes SET sort_order = -id');
  }
}

// --- Migration: positions can be archived into a closed-out year ---
// Archiving only tags rows (archived_year / archive_id); no trade or position
// data is ever moved or deleted.
function migrateArchive() {
  if (!columnExists('positions', 'archived_year')) {
    db.exec('ALTER TABLE positions ADD COLUMN archived_year INTEGER');
  }
  if (!columnExists('positions', 'archive_id')) {
    db.exec('ALTER TABLE positions ADD COLUMN archive_id INTEGER');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_positions_archived ON positions(user_id, archived_year)');
}

migrateEvents();
migrateOwnership();
migrateNotes();
migrateArchive();

module.exports = db;
