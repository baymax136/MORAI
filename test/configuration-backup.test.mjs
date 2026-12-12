import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decryptBackup, encryptBackup, planClientBackup, selectedBackupGroups, snapshotClientBackup, writePrivateTransferFile } from '../lib/configuration-backup.mjs';
import { writeImportedConfiguration } from '../lib/configuration-transfer.mjs';

test('backup encrypts keys and authenticates the entire configuration before restoring', async () => {
  const original = { pairing: { code: 'fixture-pairing' }, keys: { apiKey: 'fixture-secret' } };
  const password = 'an unrelated test password';
  const file = await encryptBackup(original, password);
  assert.doesNotMatch(JSON.stringify(file), /fixture-secret|fixture-pairing|test password/);
  assert.deepEqual(await decryptBackup(file, password), original);
  await assert.rejects(decryptBackup(file, 'different long password'), /密码不正确/);
  const encrypted = Buffer.from(file.data, 'base64url');
  encrypted[0] ^= 1;
  await assert.rejects(decryptBackup({ ...file, data: encrypted.toString('base64url') }, password), /文件已损坏/);
  await assert.rejects(encryptBackup(original, 'too short'), /12 至 128/);
  assert.deepEqual(selectedBackupGroups(['pairing', 'pairing'], ['pairing']), ['pairing']);
  assert.throws(() => selectedBackupGroups(['accounts'], ['pairing']), /至少选择/);
});

test('client backup restores known credential files under destination homes and preserves unselected groups', async t => {
  const tmp = await mkdtemp(join(tmpdir(), 'morai-client-backup-test-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const source = join(tmp, 'source', 'managed-account');
  const dest = join(tmp, 'target');
  await mkdir(source, { recursive: true });
  await writeFile(join(source, 'auth.json'), '{"token":"source-fixture"}');
  await writeFile(join(source, 'config.toml'), '[mcp_servers.fixture]\ncommand="example"\n');
  await writeFile(join(source, 'history.json'), '{"test":"not migrated"}');
  const metadata = { id: 'codex-work', label: 'Work', client: 'codex', homeDir: source };
  const auth = snapshotClientBackup([metadata], {}, true);
  const keys = snapshotClientBackup([metadata], {}, false);
  assert.doesNotMatch(JSON.stringify(auth), /managed-account|history.json|config.toml|not migrated/);
  const targetPath = join(dest, 'codex', 'codex-work', 'auth.json');
  const plan = planClientBackup(auth, null, [], dest, {});
  assert.deepEqual([...plan.files.keys()], [targetPath]);
  writeImportedConfiguration({ auth: plan.files.get(targetPath) }, { auth: [targetPath, writePrivateTransferFile] });
  assert.equal(await readFile(targetPath, 'utf8'), '{"token":"source-fixture"}');
  assert.equal(plan.accounts[0].homeDir, join(dest, 'codex', 'codex-work'));
  assert.deepEqual([...planClientBackup(null, keys, plan.accounts, dest, {}).files.keys()], [join(dest, 'codex', 'codex-work', 'config.toml')]);

  const forged = structuredClone(auth);
  forged.secondary['codex-work']['../../outside.json'] = '{}';
  assert.throws(() => planClientBackup(forged, null, [], dest, {}), /配置项无效/);
});
