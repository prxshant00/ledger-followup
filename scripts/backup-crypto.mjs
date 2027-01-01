import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Writable } from 'node:stream';

// Versioned AES-256-GCM envelope: magic + 96-bit nonce, ciphertext, 128-bit tag.
// Backups are authenticated before use. Keep this key separate from the app master key.
const magic = Buffer.from('LEDGERBK1');
const nonceLength = 12, tagLength = 16, headerLength = magic.length + nonceLength;
export function backupKey(raw = process.env.LEDGER_BACKUP_KEY) {
  const key = Buffer.from(raw || '', 'base64');
  if (key.length !== 32 || key.toString('base64') !== raw)
    throw new Error('LEDGER_BACKUP_KEY must contain 32 random bytes encoded in base64.');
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
    if (size <= headerLength + tagLength) throw new Error('Invalid encrypted backup.');
    const header = Buffer.alloc(headerLength), tag = Buffer.alloc(tagLength);
    await file.read(header, 0, header.length, 0);
    await file.read(tag, 0, tagLength, size - tagLength);
    if (!header.subarray(0, magic.length).equals(magic)) throw new Error('Unknown backup format.');
    const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(magic.length));
    decipher.setAAD(header);
    decipher.setAuthTag(tag);
    return { reader: createReadStream(source, { start: headerLength, end: size - tagLength - 1 }), decipher };
  } finally { await file.close(); }
}

export async function decryptSnapshot(source, destination, key) {
  const { reader, decipher } = await decryptedStream(source, key);
  await pipeline(reader, decipher, createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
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
