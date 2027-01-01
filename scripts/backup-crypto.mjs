import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';

// Versioned AES-256-GCM envelope: magic + 96-bit nonce, ciphertext, 128-bit tag.
// Backups are authenticated before use. Keep this key separate from the app master key.
const magic = Buffer.from('LEDGERBK1');
// Both previously proposed release candidates used the same authenticated envelope
// with different version markers. Read either; write one canonical version.
const legacyMagic = Buffer.from('LDGRBK01');
const nonceLength = 12, tagLength = 16;
export function readBackupKey(raw = process.env.LEDGER_BACKUP_KEY) {
  if (!raw) return null;
  const key = Buffer.from(raw || '', 'base64');
  if (key.length !== 32 || key.toString('base64') !== raw)
    throw new Error('LEDGER_BACKUP_KEY must contain 32 random bytes encoded in base64.');
  return key;
}

export function backupKey(raw = process.env.LEDGER_BACKUP_KEY) {
  const key = readBackupKey(raw);
  if (!key) throw new Error('LEDGER_BACKUP_KEY is required for encrypted backups.');
  return key;
}

export async function encryptSnapshot(source, destination, key) {
  const nonce = randomBytes(nonceLength);
  const header = Buffer.concat([magic, nonce]);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(header);
  const initial = await open(destination, 'wx', 0o600);
  try { await initial.write(header); } finally { await initial.close(); }
  await pipeline(createReadStream(source), cipher, createWriteStream(destination, { flags: 'a' }));
  const file = await open(destination, 'a');
  try {
    await file.write(cipher.getAuthTag());
    await file.sync();
  } finally { await file.close(); }
}

async function decryptedStream(source, key) {
  const file = await open(source, 'r');
  try {
    const { size } = await file.stat();
    const prefix = Buffer.alloc(magic.length);
    if ((await file.read(prefix, 0, prefix.length, 0)).bytesRead !== prefix.length) throw new Error('Invalid encrypted backup.');
    const marker = prefix.equals(magic) ? magic : prefix.subarray(0, legacyMagic.length).equals(legacyMagic) ? legacyMagic : null;
    if (!marker) throw new Error('Unknown backup format.');
    const actualHeaderLength = marker.length + nonceLength;
    if (size <= actualHeaderLength + tagLength) throw new Error('Invalid encrypted backup.');
    const header = Buffer.alloc(actualHeaderLength), tag = Buffer.alloc(tagLength);
    if ((await file.read(header, 0, header.length, 0)).bytesRead !== header.length ||
        (await file.read(tag, 0, tagLength, size - tagLength)).bytesRead !== tagLength)
      throw new Error('Invalid encrypted backup.');
    const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(marker.length));
    decipher.setAAD(header);
    decipher.setAuthTag(tag);
    return { reader: createReadStream(source, { start: actualHeaderLength, end: size - tagLength - 1 }), decipher };
  } finally { await file.close(); }
}

export async function decryptSnapshot(source, destination, key) {
  const { reader, decipher } = await decryptedStream(source, key);
  await pipeline(reader, decipher, createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
}

// Verify an existing archive without writing plaintext anywhere. GCM authentication
// succeeds only once the entire ciphertext has been read and the tag is checked.
export async function authenticateEncryptedSnapshot(source, key) {
  const { reader, decipher } = await decryptedStream(source, key);
  await pipeline(reader, decipher, new Writable({
    write(_chunk, _encoding, callback) { callback(); }
  }));
}

// Read the encrypted copy back from the destination to verify integrity before publication.
// No extra plaintext copy is written to disk.
export async function verifyEncryptedSnapshot(source, encrypted, key) {
  const plaintextHash = createHash('sha256');
  for await (const chunk of createReadStream(source)) plaintextHash.update(chunk);
  const actualHash = createHash('sha256');
  const { reader, decipher } = await decryptedStream(encrypted, key);
  await pipeline(reader, decipher, new Writable({
    write(chunk, _encoding, callback) { actualHash.update(chunk); callback(); }
  }));
  if (!actualHash.digest().equals(plaintextHash.digest())) throw new Error('Encrypted backup verification failed.');
}
