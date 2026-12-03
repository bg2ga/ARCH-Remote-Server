'use strict';
const fs = require('node:fs');
const { readSecret } = require('./secrets');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const dataDir = process.env.ARCH_DATA_DIR || path.join(__dirname, 'data');
const dbPath = path.join(dataDir, 'arch-console.db');
const backupDir = path.join(dataDir, 'backups');
const key = Buffer.from(readSecret('ARCH_BACKUP_KEY'), 'base64');
if (key.length !== 32) throw new Error('ARCH_BACKUP_KEY must be 32 bytes base64');
fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const plain = path.join(backupDir, `.arch-console-${stamp}.db`);
const target = path.join(backupDir, `arch-console-${stamp}.db.enc`);
try {
  const db = new DatabaseSync(dbPath);
  db.exec(`VACUUM INTO '${plain.replaceAll("'", "''")}'`);
  db.close();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(fs.readFileSync(plain)), cipher.final()]);
  const tag = cipher.getAuthTag();
  fs.writeFileSync(target, Buffer.concat([Buffer.from('ARCHBK1'), iv, tag, ciphertext]), { mode: 0o600 });
} finally {
  try { fs.unlinkSync(plain); } catch { }
}
const maxAge = 14 * 24 * 3600 * 1000;
for (const name of fs.readdirSync(backupDir)) {
  if (!name.endsWith('.db.enc')) continue;
  const file = path.join(backupDir, name);
  if (Date.now() - fs.statSync(file).mtimeMs > maxAge) fs.unlinkSync(file);
}
console.log(target);
