'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { LEGACY_CHAT_TABLES, MIGRATION_KEY, removeLegacyChatSchema } = require('../legacy-chat-migration');

function createLegacyFixture(root) {
  const dbPath = path.join(root, 'arch-console.db');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  for (const table of LEGACY_CHAT_TABLES) {
    db.exec(`CREATE TABLE ${table} (id TEXT PRIMARY KEY, body TEXT)`);
    db.prepare(`INSERT INTO ${table}(id, body) VALUES(?, ?)`).run(`row-${table}`, table);
  }
  return { db, dbPath };
}

test('legacy AI chat tables are backed up once and removed transactionally', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-chat-migration-'));
  try {
    const { db, dbPath } = createLegacyFixture(root);
    const first = removeLegacyChatSchema(db, root);
    assert.equal(first.migrated, true);
    assert.deepEqual(first.tables, [...LEGACY_CHAT_TABLES].sort());
    assert.ok(first.backupPath && fs.existsSync(first.backupPath));
    assert.ok(fs.statSync(first.backupPath).size > 0);

    const remaining = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN (" + LEGACY_CHAT_TABLES.map(() => '?').join(',') + ")").all(...LEGACY_CHAT_TABLES);
    assert.deepEqual(remaining, []);
    const marker = JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get(MIGRATION_KEY).value);
    assert.equal(marker.tables.length, LEGACY_CHAT_TABLES.length);
    assert.equal(marker.backup, path.basename(first.backupPath));

    const backup = new DatabaseSync(first.backupPath, { readOnly: true });
    const backupRow = backup.prepare('SELECT body FROM chat_threads WHERE id=?').get('row-chat_threads');
    assert.equal(backupRow.body, 'chat_threads');
    backup.close();

    const second = removeLegacyChatSchema(db, root);
    assert.equal(second.migrated, false);
    assert.equal(second.backupPath, null);
    const backups = fs.readdirSync(path.join(root, 'backups')).filter(name => name.endsWith('.db'));
    assert.equal(backups.length, 1);
    db.close();
    assert.ok(fs.existsSync(dbPath));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a backup failure leaves every legacy table untouched', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arch-chat-migration-fail-'));
  try {
    const { db } = createLegacyFixture(root);
    const blockedDataDir = path.join(root, 'blocked');
    fs.writeFileSync(blockedDataDir, 'not a directory');
    assert.throws(() => removeLegacyChatSchema(db, blockedDataDir));
    const count = db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name IN (" + LEGACY_CHAT_TABLES.map(() => '?').join(',') + ")").get(...LEGACY_CHAT_TABLES).count;
    assert.equal(count, LEGACY_CHAT_TABLES.length);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM settings WHERE key=?').get(MIGRATION_KEY).count, 0);
    db.close();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
