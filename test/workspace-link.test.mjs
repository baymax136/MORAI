import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readWorkspaceFileInfo, readWorkspaceFilePreview } from '../lib/workspace-files.mjs';
import { parseWorkspaceLink, workspaceLinkRelative } from '../public/workspace-link.js';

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
