import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readPublicVerification } from '../.agents/skills/bifang-release-workflow/scripts/public-verification.mjs';

test('打包声明只接受明确列出的独立公开 PEM，记录文件摘要与公开指纹', t => {
  const root = mkdtempSync(path.join(tmpdir(), 'public-verification-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, 'update-verification');
  mkdirSync(folder);
  const file = 'update-verification/release.pem';
  const source = path.join(root, file);
  const manifest = path.join(root, 'update-verification.json');
  const declare = (...publicKeys) => writeFileSync(manifest, JSON.stringify({ publicKeys }));
  const hash = data => createHash('sha256').update(data).digest('hex');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pem = publicKey.export({ format: 'pem', type: 'spki' });
  const privatePem = privateKey.export({ format: 'pem', type: 'pkcs8' });
  const publicDer = publicKey.export({ format: 'der', type: 'spki' });
  assert.deepEqual(readPublicVerification(root), []);
  writeFileSync(source, pem);
  declare(file);
  assert.deepEqual(readPublicVerification(root), [{ path: file, size: Buffer.byteLength(pem), sha256: hash(pem),
    fingerprint: hash(publicDer) }]);
  for (const invalid of [privatePem, pem + privatePem, pem + 'private material',
    '-----BEGIN PUBLIC KEY-----\n' + Buffer.concat([publicDer, Buffer.from('trailing data')]).toString('base64') + '\n-----END PUBLIC KEY-----\n']) {
    writeFileSync(source, invalid);
    assert.throws(() => readPublicVerification(root), /公开验证材料|PEM/u);
  }
  writeFileSync(source, pem);
  declare(file, 'update-verification/RELEASE.pem');
  assert.throws(() => readPublicVerification(root), /互不重复/u);
  declare('update-verification/../release.pem');
  assert.throws(() => readPublicVerification(root), /互不重复/u);
  if (process.platform !== 'win32') {
    const link = 'update-verification/link.pem';
    symlinkSync(source, path.join(root, link));
    declare(link);
    assert.throws(() => readPublicVerification(root), /普通文件/u);
    rmSync(folder, { recursive: true });
    symlinkSync('other', folder, 'dir');
    mkdirSync(path.join(root, 'other'));
    writeFileSync(path.join(root, 'other', 'release.pem'), pem);
    declare(file);
    assert.throws(() => readPublicVerification(root), /普通文件/u);
  }
});
