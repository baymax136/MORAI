import { createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataDirectory } from '../lib/platform.mjs';
import { publisherId } from './update-bundle.mjs';

// The signing key never travels in a group invitation, settings backup, or
// snapshot. Only the computer explicitly chosen as publisher creates it.
export function loadPublisher(dir = dataDirectory()) {
  const path = join(dir, 'update-publisher.pem');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    const bytes = readFileSync(path);
    const privateKey = createPrivateKey(bytes);
    if (privateKey.asymmetricKeyType !== 'ed25519') throw Error('发布者密钥无效。');
    return { privateKey, trusted: publisherId(privateKey) };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const { privateKey } = generateKeyPairSync('ed25519');
  writeFileSync(path, privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 });
  return { privateKey, trusted: publisherId(privateKey) };
}
