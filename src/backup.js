// Passphrase-protected, portable export format (v1, unchanged: scrypt + AES-256-GCM).
const crypto = require('crypto');

const MAX_PASSPHRASE_LEN = 1024;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

function encrypt(passphrase, plainText) {
  if (typeof passphrase !== 'string' || !passphrase) throw new Error('A passphrase is required.');
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(passphrase, salt, 32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  return JSON.stringify({
    v: 1,
    salt: salt.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  });
}

class BackupError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// Throws BackupError with a specific code so the UI can distinguish
// "not a Rexio backup" from "wrong passphrase / tampered".
function decrypt(passphrase, fileContents) {
  if (typeof passphrase !== 'string' || !passphrase || passphrase.length > MAX_PASSPHRASE_LEN) {
    throw new BackupError('BAD_PASSPHRASE', 'Enter the passphrase for this backup.');
  }
  let obj;
  try { obj = JSON.parse(fileContents); } catch { throw new BackupError('NOT_A_BACKUP', 'This file is not a Rexio backup (it is not valid JSON).'); }
  if (!obj || typeof obj !== 'object' || obj.v !== 1
    || ![obj.salt, obj.iv, obj.authTag, obj.data].every((f) => typeof f === 'string')) {
    throw new BackupError('NOT_A_BACKUP', 'This file is not a Rexio backup, or it is from an unsupported version.');
  }
  try {
    const salt = Buffer.from(obj.salt, 'base64');
    const iv = Buffer.from(obj.iv, 'base64');
    const authTag = Buffer.from(obj.authTag, 'base64');
    if (iv.length !== 12 || authTag.length !== 16 || salt.length < 8) throw new Error('bad parameters');
    const key = crypto.scryptSync(passphrase, salt, 32);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(Buffer.from(obj.data, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    throw new BackupError('WRONG_PASSPHRASE', 'Wrong passphrase, or the backup file is damaged.');
  }
}

module.exports = { encrypt, decrypt, BackupError, MAX_FILE_BYTES };
