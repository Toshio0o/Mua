import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
const dir = path.join(os.homedir(), '.mua-release-signing');
const privatePath = path.join(dir, 'private.pem');
const publicPath = fileURLToPath(new URL('../server/keys/mua-release-public.pem', import.meta.url));
if (fs.existsSync(privatePath) || fs.existsSync(publicPath)) throw new Error('密钥已存在，拒绝覆盖');
const { privateKey, publicKey } = generateKeyPairSync('ed25519', {
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
fs.mkdirSync(dir, { recursive: true });
fs.mkdirSync(path.dirname(publicPath), { recursive: true });
fs.writeFileSync(privatePath, privateKey, { mode: 0o600, flag: 'wx' });
fs.writeFileSync(publicPath, publicKey, { flag: 'wx' });
console.log('签名私钥已保存在 ' + privatePath);
