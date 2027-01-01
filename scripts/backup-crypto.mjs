import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, writeFileSync, appendFileSync, openSync, readSync, closeSync, statSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';

// Authenticated, versioned binary format: magic || nonce || ciphertext || GCM tag.
const magic = Buffer.from('LDGRBK01');
const nonceSize = 12;
const tagSize = 16;
const headerSize = magic.length + nonceSize;

export function readBackupKey(value = process.env.LEDGER_BACKUP_KEY || '') {
  if (!value) return null;
  const key = Buffer.from(value, 'base64');
  if (key.length !== 32 || key.toString('base64') !== value)
    throw new Error('LEDGER_BACKUP_KEY must be a 32-byte random key in base64.');
  return key;
}

export async function sealBackup(source, target, key) {
  const nonce = randomBytes(nonceSize);
  const header = Buffer.concat([magic, nonce]);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(header);
  writeFileSync(target, header, { flag: 'wx', mode: 0o600 });
  await pipeline(createReadStream(source), cipher, createWriteStream(target, { flags: 'a' }));
  appendFileSync(target, cipher.getAuthTag());
}

// The destination MUST be a private, newly created temporary path. Never publish
// decrypted bytes until the GCM tag is verified and the SQLite checks have passed.
export async function openBackup(source, target, key) {
  if (!key) throw new Error('LEDGER_BACKUP_KEY is required to restore this encrypted backup.');
  const size = statSync(source).size;
  if (size <= headerSize + tagSize) throw new Error('Invalid encrypted backup.');
  const fd = openSync(source, 'r');
  const header = Buffer.alloc(headerSize);
  const tag = Buffer.alloc(tagSize);
  try {
    if (readSync(fd, header, 0, headerSize, 0) !== headerSize ||
        readSync(fd, tag, 0, tagSize, size - tagSize) !== tagSize ||
        !header.subarray(0, magic.length).equals(magic))
      throw new Error('Invalid encrypted backup header.');
  } finally { closeSync(fd); }
  const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(magic.length));
  decipher.setAAD(header);
  decipher.setAuthTag(tag);
  try {
    await pipeline(createReadStream(source, { start: headerSize, end: size - tagSize - 1 }),
      decipher, createWriteStream(target, { flags: 'wx', mode: 0o600 }));
  } catch {
    throw new Error('Encrypted backup authentication failed; check the key and snapshot integrity.');
  }
}
