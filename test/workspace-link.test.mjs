import assert from 'node:assert/strict';
import { link as hardlink, mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createThreadFileAccess, readWorkspaceFileInfo, readWorkspaceFilePreview, resolveThreadFile } from '../lib/workspace-files.mjs';
import { localWebAddresses, parseLocalWebAddress, parseWebPath, parseWebPort, parseWorkspaceLink, temporaryFilePath, workspaceLinkRelative } from '../public/workspace-link.js';

test('手动分享和消息入口共用端口范围及规范化后的站内路径', () => {
  for (const port of ['1', '0080', '65535']) assert.equal(parseWebPort(port), Number(port));
  for (const port of ['', '0', '65536', '2e3', '-1', '1.5', '0x20']) assert.equal(parseWebPort(port), null);
  for (const path of ['//example.com', '/a/..//example.com', '/%2e%2e//example.com', '/\\example.com']) {
    assert.equal(parseWebPath(path), null);
    assert.equal(parseLocalWebAddress('localhost:8080' + path), null);
  }
  assert.deepEqual(parseLocalWebAddress('localhost:8080?q=a#tab'), { port: 8080, path: '/?q=a', hash: '#tab' });
  assert.deepEqual(parseWebPath('/项目 A?tab=1#demo'), { path: '/' + encodeURIComponent('项目 A') + '?tab=1', hash: '#demo' });
});

test('本机网页地址保留路径与参数，只识别明确指定端口的 HTTP 回环地址', () => {
  const text = '网页：http://localhost:5173/首页?q=a&n=1。接口（127.0.0.1:8080），也可以用 [::1]:80 或 0.0.0.0:5000/#/list。';
  assert.deepEqual([...localWebAddresses(text)].map(match => match.project), [
    { port: 5173, path: '/' + encodeURIComponent('首页') + '?q=a&n=1', hash: '' },
    { port: 8080, path: '/', hash: '' }, { port: 80, path: '/', hash: '' },
    { port: 5000, path: '/', hash: '#/list' }
  ]);
  for (const address of ['https://localhost:8080', 'ssh://127.0.0.1:22', 'http://example.com:8080',
    'http://localhost:8080@evil.test', 'http://me@localhost:8080', 'foo.localhost:3000', 'notlocalhost:8000',
    'http://127.0.0.1:0', 'localhost:65536', 'localhost:88//', 'localhost:80//example.com',
    'https://site.test/?redirect=http://localhost:8080', '127.0.0.1:123x', '192.168.1.1:8080']) {
    assert.equal(parseLocalWebAddress(address), null, address);
    assert.deepEqual([...localWebAddresses(address)], [], address);
  }
});

test('临时链接区分 Windows 路径、macOS 临时目录、普通网站和工作区路径', () => {
  for (const href of ['D:\\Temp\\文件.pdf', 'file:///C:/Users/user/AppData/Local/Temp/app/a.txt',
    '/tmp/a.png', '/private/tmp/file.txt', '/var/folders/ab/cd/T/output.zip']) {
    assert.equal(temporaryFilePath(parseWorkspaceLink(href).path), true, href);
  }
  for (const path of ['D:/Temp-other/a.txt', '/api/threads', '/tmp2/a', 'temp/a.html', 'https://example.org/temp/a']) {
    assert.equal(temporaryFilePath(path), false, path);
  }
});

test('只允许当前会话里助手明确引用的临时文件，禁止目录、跳转、硬链接和用户自行插入的路径', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'morai-temp-file-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = dir.replaceAll('\\', '/');
  const path = root + '/报告 1+(定稿).txt';
  const other = root + '/other.txt';
  await writeFile(path, '审批记录');
  await writeFile(other, '其他文件');
  const gate = createThreadFileAccess();
  const noLoad = () => {};
  gate.remember('a', [{ kind: 'userMessage', text: '[用户](' + other + ')' },
    { kind: 'commandExecution', text: other }]);
  await assert.rejects(gate.lookup('a', other, noLoad), { status: 403 });
  const url = pathToFileURL(path).href;
  const found = await gate.lookup('a', path, remember => remember([{ kind: 'agentMessage', text: '[下载报告](' + url + ')' }]));
  assert.equal(found.temporary, true);
  assert.equal(readWorkspaceFilePreview(found.root, found.relPath).text, '审批记录');
  await assert.rejects(gate.lookup('b', path, noLoad), { status: 403 });
  const alias = root + '/alias';
  await symlink(dir, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const duplicate = root + '/duplicate.txt';
  await hardlink(other, duplicate);
  gate.remember('a', [{ kind: 'fileChange', changes: [root, alias + '/other.txt', duplicate].map(path => ({ path })) }]);
  for (const raw of [root, alias + '/other.txt', duplicate, root + '/../other.txt', root + '/unknown', path + ':data']) {
    await assert.rejects(gate.lookup('a', raw, noLoad), { status: 403 }, raw);
  }
  await rm(path);
  await assert.rejects(gate.lookup('a', path, noLoad), { status: 404 });
});

test('工作区外的文件首次需要用户授权，按设备持久化，支持只授权一个文件、整个文件夹和撤销', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'morai-file-approval-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const base = dir.replaceAll('\\', '/');
  const folder = base + '/backup';
  const path = folder + '/测试 报告.txt';
  const other = folder + '/sub/报告.txt';
  const neighbor = base + '/backup-old/报告.txt';
  for (const name of ['backup/sub', 'backup-old', 'private']) await mkdir(join(dir, name), { recursive: true });
  for (const name of [path, other, neighbor, folder + '/.env', base + '/private/config.json']) await writeFile(name, '内容');
  const options = { tempRoots: [], store: join(dir, 'grants.json'), privateDirs: [join(dir, 'private')] };
  const owner = 'device-a';
  const link = '[报告](' + pathToFileURL(path).href + ')';
  const rollout = join(dir, 'rollout.jsonl');
  await writeFile(rollout, JSON.stringify({ type: 'response_item', payload: {
    type: 'message', role: 'assistant', content: [{ text: link }]
  } }) + '\n');
  let gate = createThreadFileAccess(options);
  const read = (target, name = owner) => gate.lookup('other-thread', target, () => {}, undefined, { owner: name });
  const preview = () => gate.lookup('source', path, () => {}, rollout, { owner, preview: true });
  gate.remember('other-thread', [{ kind: 'userMessage', text: link }, { kind: 'commandExecution', text: link },
    { kind: 'agentMessage', text: '\x60' + link + '\x60\n\n' + path }]);
  await assert.rejects(gate.lookup('other-thread', path, () => {}, undefined, { owner, preview: true }), { status: 403 });
  await assert.rejects(gate.lookup('source', path, () => {}, rollout, { preview: true }), { status: 403 });
  const { permission } = await preview();
  assert.equal(permission.path, path);
  assert.equal(permission.folder, folder);
  assert.deepEqual(gate.list(owner), []);
  await assert.rejects(gate.lookup('source', path, () => {}, rollout, { owner }), { status: 403 });
  const approval = { action: 'grant', id: permission.id, scope: 'file', path: other };
  assert.throws(() => gate.update('device-b', approval), { status: 403 });
  assert.throws(() => gate.update(owner, { ...approval, id: 'guessed' }), { status: 403 });
  gate.update(owner, approval);
  const [file] = gate.list(owner);
  assert.equal(file.path, path);
  assert.throws(() => gate.update(owner, approval), { status: 403 });
  gate = createThreadFileAccess(options);
  const opened = await read(path);
  assert.equal(opened.external, true);
  assert.equal(readWorkspaceFilePreview(opened.root, opened.relPath).text, '内容');
  await assert.rejects(read(other), { status: 403 });
  await assert.rejects(read(path, 'device-b'), { status: 403 });
  assert.deepEqual(gate.list('device-b'), []);
  gate.update('device-b', { action: 'revoke', id: file.id });
  assert.equal(gate.list(owner).length, 1);
  gate.update(owner, { action: 'revoke', id: file.id });
  await assert.rejects(read(path), { status: 403 });
  const retry = await preview();
  gate.update(owner, { action: 'grant', id: retry.permission.id, scope: 'folder' });
  const [group] = gate.list(owner);
  assert.equal(group.path, folder);
  assert.equal((await read(other)).external, true);
  const alias = folder + '/link';
  await symlink(join(dir, 'backup-old'), alias, process.platform === 'win32' ? 'junction' : 'dir');
  await hardlink(neighbor, folder + '/hard.txt');
  for (const target of [neighbor, alias + '/报告.txt', folder + '/hard.txt', folder + '/.env', folder,
    folder + '/sub/../测试 报告.txt', path + ':stream', folder + '//测试 报告.txt', base + '/private/config.json']) {
    await assert.rejects(read(target), { status: 403 }, target);
  }
  await rm(other);
  await assert.rejects(read(other), { status: 404 });
  gate.update(owner, { action: 'revoke', id: group.id });
  assert.deepEqual(gate.list(owner), []);
  await assert.rejects(read(path), { status: 403 });
});

test('message file links resolve relative to the conversation workspace', () => {
  const target = 'release/安卓 + 内测.apk';
  const paths = [
    'D:/file/MORAI/release/安卓%20+%20内测.apk',
    '/d:/file/MORAI/release/安卓%20+%20内测.apk:42',
    'file:///d%3A/file/MORAI/release/安卓%20%2B%20内测.apk#L9',
    'D:\\file\\MORAI\\release\\安卓 + 内测.apk'
  ];
  for (const path of paths) {
    const link = parseWorkspaceLink(path);
    assert.equal(link.explicit, true);
    assert.equal(workspaceLinkRelative(link, 'D:\\FILE\\MORAI'), target);
    assert.equal(workspaceLinkRelative(link, '\\\\?\\D:\\FILE\\MORAI'), target);
  }
  const posix = parseWorkspaceLink('/home/me/morai/release/build.apk');
  assert.equal(posix.explicit, false);
  assert.equal(workspaceLinkRelative(posix, '/home/me/morai'), 'release/build.apk');
  assert.equal(workspaceLinkRelative(parseWorkspaceLink('/api/threads'), '/home/me/morai'), '');
  assert.equal(workspaceLinkRelative(parseWorkspaceLink('D:/file/MORAI-old/release/build.apk'), 'D:/file/MORAI'), '');
  assert.equal(parseWorkspaceLink('D:/file/MORAI/%2e%2e/secret.txt'), null);
  assert.equal(parseWorkspaceLink('https://example.com/download.apk'), null);
  assert.equal(parseWorkspaceLink('file://other-host/private/build.apk'), null);
});

test('native Mac file references keep their workspace target and reject traversal or non-local links', () => {
  const root = '/Users/example/MORAI';
  const fileReference = { fileReference: true };
  const relative = parseWorkspaceLink('./release/安装%20包.zip', fileReference);
  const absolute = parseWorkspaceLink(root + '/release/安装%20包.zip:12:3', fileReference);
  assert.equal(relative.explicit, true);
  assert.equal(absolute.explicit, true);
  assert.equal(workspaceLinkRelative(relative, root), 'release/安装 包.zip');
  assert.equal(workspaceLinkRelative(absolute, root), 'release/安装 包.zip');
  assert.equal(workspaceLinkRelative(absolute, '/Users/example/MORAI-other'), '');
  assert.equal(parseWorkspaceLink('release/%2e%2e/secret.txt', fileReference), null);
  assert.equal(parseWorkspaceLink('https://example.com/download.zip', fileReference), null);
  assert.equal(parseWorkspaceLink('release/build.zip'), null);
});

test('downloads keep the APK MIME type and reject a link outside the real workspace', async t => {
  const parent = await mkdtemp(join(tmpdir(), 'morai-link-bounds-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const workspace = join(parent, 'workspace');
  const outside = join(parent, 'outside');
  await Promise.all([mkdir(workspace), mkdir(outside)]);
  await writeFile(join(workspace, 'build.apk'), Buffer.from([0x50, 0x4b, 0, 1]));
  await writeFile(join(outside, 'unrelated.txt'), 'unrelated file');
  await symlink(outside, join(workspace, 'shortcut'), process.platform === 'win32' ? 'junction' : 'dir');

  const info = readWorkspaceFileInfo(workspace, 'build.apk');
  assert.equal(info.mime, 'application/vnd.android.package-archive');
  assert.equal(info.size, 4);
  assert.equal(readWorkspaceFilePreview(workspace, 'build.apk').kind, 'binary');
  assert.throws(() => readWorkspaceFileInfo(workspace, 'shortcut/unrelated.txt'), { status: 403 });
});

test('Codex 可视化只允许当前账号和会话的 HTML，拒绝跨目录链接', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'morai-visualization-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const home = join(dir, '.codex');
  const thread = { id: '01a271eb-9e8d-7210-aa76-b3923fe13e57', cwd: join(dir, 'project') };
  const folder = join(home, 'visualizations', '2026', '12', '14', thread.id);
  await mkdir(folder, { recursive: true });
  const name = 'feature-picks.html';
  const path = join(folder, name).replaceAll('\\', '/');
  await writeFile(path, '<h1>选择</h1>');
  const file = resolveThreadFile(thread, home, path);
  assert.deepEqual(file, { root: folder, relPath: name, visualization: true });
  assert.equal(readWorkspaceFilePreview(file.root, file.relPath).text, '<h1>选择</h1>');
  assert.deepEqual(resolveThreadFile(thread, home, 'docs/page.html'), { root: thread.cwd, relPath: 'docs/page.html' });
  for (const [row, account, target] of [
    [{ ...thread, id: 'different-thread' }, home, path], [thread, undefined, path], [undefined, home, path],
    [thread, join(dir, 'other'), path], [thread, home, path.replace('/visualizations/', '/a/../visualizations/')]
  ]) assert.throws(() => resolveThreadFile(row, account, target), { status: 403 });
  assert.throws(() => resolveThreadFile(thread, home, path.replace(name, 'missing.html')), { status: 404 });
  const alias = join(folder, '..', 'other');
  await symlink(folder, alias, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => resolveThreadFile({ id: 'other' }, home, path.replace(thread.id, 'other')), { status: 403 });
});
