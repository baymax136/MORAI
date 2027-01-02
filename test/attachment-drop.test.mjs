import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { matchWorkspaceFolder } from '../lib/create-native.mjs';
import { droppedItems, folderPath, prepareAttachments } from '../public/attachment-drop.js';
import { attachmentLimitsText, attachmentTotalError, maxAttachmentBytes, maxDocumentBytes, maxImageBytes } from '../public/attachment-types.js';
import { setLocale, translateUiString } from '../public/i18n.js';

const options = { current: () => true, packing() {}, transform: file => file };
const file = new File(['abc'], 'a.txt');

test('文件夹路径可来自本机路径或 file URI，不把浏览器虚拟路径当成本机路径', async () => {
  const folder = { isDirectory: true, name: '目录', fullPath: '/目录', createReader() { assert.fail('不应遍历文件夹'); } };
  const item = { kind: 'file', webkitGetAsEntry: () => folder, getAsFile: () => ({ lastModified: 1234 }) };
  const [virtual] = droppedItems({ items: [item] });
  assert.equal(virtual.hint, '');
  assert.equal(virtual.modified, 1234);
  assert.equal(folderPath('"D:\\项目\\含 空格"'), 'D:\\项目\\含 空格');
  assert.equal(folderPath('\\\\?\\D:\\file\\MORAI'), 'D:\\file\\MORAI');
  assert.equal(folderPath('"\\\\?\\D:\\目录\\含 空格"'), 'D:\\目录\\含 空格');
  assert.equal(folderPath('//?/D:/目录'), 'D:/目录');
  assert.equal(folderPath('\\\\?\\UNC\\other-host\\share'), '');
  assert.equal(folderPath('file:///Users/test/A%20B'), '/Users/test/A B');
  assert.equal(folderPath('file://another-host/path'), '');
  assert.equal(folderPath('relative/path'), '');
  assert.equal(folderPath('D:\\a\nb'), '');
  const [direct] = droppedItems({ items: [item], getData: type => type === 'text/uri-list' ? 'file:///D:/%E7%9B%AE%E5%BD%95' : '' });
  assert.equal(direct.hint, 'D:/目录');
  const prepared = await prepareAttachments([direct, virtual], Array(10).fill({ file }), {
    ...options, chooseFolder: () => direct.hint, packing() { assert.fail('不应打包'); }
  });
  assert.deepEqual(prepared, { entries: [], paths: ['D:/目录'] });
  assert.equal(await prepareAttachments([direct], [], { ...options, chooseFolder: () => null }), null);
});

test('只匹配已知位置的同名目录，明确路径必须存在，保留修改时间冲突', async t => {
  const home = await mkdtemp(join(tmpdir(), 'morai-path-match-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = join(home, 'work');
  const name = '资料';
  const path = join(root, name);
  const other = join(home, 'Downloads', name);
  await mkdir(path, { recursive: true });
  await mkdir(other, { recursive: true });
  await writeFile(join(home, name), '同名文件');
  const modified = Math.trunc((await stat(path)).mtimeMs);
  const { matches } = await matchWorkspaceFolder({ name, modified, roots: [root, root, path] }, home);
  assert.deepEqual(matches.map(item => item.path), [path, other]);
  assert.ok(matches[0].sameTime);
  const explicit = await matchWorkspaceFolder({ name, modified: 1, hint: path }, home);
  assert.deepEqual(explicit.matches[0], { path, explicit: true, sameTime: false });
  assert.deepEqual((await matchWorkspaceFolder({ name: 'missing', hint: path }, home)).matches, []);
  await assert.rejects(matchWorkspaceFolder({ name: '../other' }, home), /名称无效/);
});

test('拖放兼容 FileList 和异步文件系统句柄，浏览器释放拖放数据前已抓取全部项目', async () => {
  assert.deepEqual(droppedItems({ files: [file] }), [file]);
  const handle = {
    kind: 'directory', name: '目录',
    async *values() {
      yield { kind: 'file', name: file.name, getFile: async () => file };
      yield { kind: 'directory', name: '空', async *values() {} };
    }
  };
  const calls = [];
  const items = droppedItems({ items: [
    { kind: 'string' },
    { kind: 'file', async getAsFileSystemHandle() { calls.push('folder'); return handle; } },
    { kind: 'file', getAsFile() { calls.push('file'); return file; }, async getAsFileSystemHandle() { throw Error('unavailable'); } }
  ] });
  assert.deepEqual(calls, ['folder', 'file']);
  const { entries: [archive, plain] } = await prepareAttachments(items, [], options);
  assert.equal(plain.file, file);
  assert.equal(archive.file.name, '目录.zip');
  const zip = unzipSync(new Uint8Array(await archive.file.arrayBuffer()));
  assert.equal(Buffer.from(zip['目录/a.txt']).toString(), 'abc');
  assert.equal(zip['目录/空/'].length, 0);
});

test('目录选择保留相对路径和空文件，拒绝路径穿越、读取失败和会话切换', async () => {
  const selected = path => Object.assign(new File([], 'empty'), { webkitRelativePath: path });
  const folder = selection => ({ isDirectory: true, name: '目录', selection });
  const { entries: [archive] } = await prepareAttachments([folder([selected('目录/子/empty')])], [], options);
  const zip = unzipSync(new Uint8Array(await archive.file.arrayBuffer()));
  assert.equal(zip['目录/子/empty'].length, 0);
  await assert.rejects(prepareAttachments([folder([selected('目录/../a')])], [], options), /无法打包/);
  await assert.rejects(prepareAttachments([file, null], [], options), /无法读取/);
  const failed = { isDirectory: true, name: '失败', createReader: () => ({ readEntries(ok, fail) { fail(Error('权限不足')); } }) };
  await assert.rejects(prepareAttachments([file, failed], [], options), /权限不足/);
  let current = true;
  await assert.rejects(prepareAttachments([file], [], {
    ...options, current: () => current, transform(item) { current = false; return item; }
  }), { name: 'AbortError' });
});

test('附件数量和总大小计入已有草稿，目录和单个文件在上传前检查大小', async () => {
  const prepare = (items, existing = []) => prepareAttachments(items, existing, options);
  const full = { name: 'archive.zip', size: 100 * 1024 * 1024 };
  assert.equal((await prepare([full, full])).entries.length, 2);
  await assert.rejects(prepare([full, full], [{ size: 1 }]), /200 MB/);
  await assert.rejects(prepare([file], Array(10).fill({ file })), /10 个附件/);
  await assert.rejects(prepare([file], [{ file: { size: maxAttachmentBytes - 1 } }]), /200 MB/);
  await assert.rejects(prepare([file], [{ size: maxAttachmentBytes }]), /200 MB/);
  await assert.rejects(prepare([{ name: 'large.jpg', size: maxImageBytes + 1 }]), /12 MB/);
  const large = { name: 'large.bin', size: maxDocumentBytes + 1, webkitRelativePath: 'big/large.bin' };
  await assert.rejects(prepare([large]), /100 MB/);
  await assert.rejects(prepare([{ name: 'big', isDirectory: true, selection: [large] }]), /100 MB/);
  await assert.rejects(prepare([new File([], 'empty')]), /为空/);
});

test('中英文附件提示与上传限制一致', t => {
  assert.match(attachmentLimitsText, /10 个附件，合计 200 MB。单张图片最多 12 MB，其他文件每个最多 100 MB/);
  setLocale('en', { persist: false });
  t.after(() => setLocale('zh-CN', { persist: false }));
  assert.match(translateUiString(attachmentLimitsText), /10 attachments and 200 MB.*12 MB.*100 MB/);
  assert.match(translateUiString(attachmentTotalError), /exceed 200 MB/);
});
