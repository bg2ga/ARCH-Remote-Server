'use strict';

const fs = require('node:fs');
const path = require('node:path');

const LEGACY_CHAT_TABLES = Object.freeze([
  'codex_thread_initializations',
  'codex_history_requests',
  'codex_thread_actions',
  'codex_projects',
  'chat_approval_decisions',
  'chat_events',
  'chat_threads'
]);
const MIGRATION_KEY = 'migration.legacy_chat_removed_v1';

function existingLegacyTables(db) {
  const placeholders = LEGACY_CHAT_TABLES.map(() => '?').join(',');
  return db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name IN (${placeholders}) ORDER BY name`)
    .all(...LEGACY_CHAT_TABLES)
    .map(row => row.name);
}

function removeLegacyChatSchema(db, dataDir, options = {}) {
  const tables = existingLegacyTables(db);
  const marker = db.prepare('SELECT value FROM settings WHERE key = ?').get(MIGRATION_KEY);
  if (tables.length === 0) {
    if (!marker) {
      db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
        .run(MIGRATION_KEY, JSON.stringify({ removedAt: new Date().toISOString(), tables: [], backup: null }));
    }
    return { migrated: false, backupPath: null, tables: [] };
  }

  const backupDir = path.join(dataDir, 'backups');
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(backupDir, 0o700); } catch { /* Windows does not implement POSIX modes. */ }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupName = `arch-console-pre-ai-removal-${stamp}-${process.pid}.db`;
  const backupPath = path.join(backupDir, backupName);
  if (fs.existsSync(backupPath)) throw new Error('旧 AI 对话数据迁移备份目标已存在');
  const escapedBackup = backupPath.replace(/'/g, "''");

  // VACUUM INTO produces a consistent standalone snapshot even while WAL mode is enabled.
  db.exec(`VACUUM INTO '${escapedBackup}'`);
  try { fs.chmodSync(backupPath, 0o600); } catch { /* Windows does not implement POSIX modes. */ }
  if (!fs.existsSync(backupPath) || fs.statSync(backupPath).size === 0) {
    throw new Error('旧 AI 对话数据迁移备份失败');
  }

  const markerValue = JSON.stringify({
    removedAt: new Date().toISOString(),
    tables,
    backup: path.basename(backupPath)
  });
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const table of tables) {
      if (!LEGACY_CHAT_TABLES.includes(table)) throw new Error('拒绝删除未列入迁移清单的数据表');
      db.exec(`DROP TABLE IF EXISTS ${table}`);
    }
    db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run(MIGRATION_KEY, markerValue);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* preserve original error */ }
    throw error;
  }
  if (typeof options.onBackup === 'function') options.onBackup(backupPath, tables);
  return { migrated: true, backupPath, tables };
}

module.exports = { LEGACY_CHAT_TABLES, MIGRATION_KEY, existingLegacyTables, removeLegacyChatSchema };