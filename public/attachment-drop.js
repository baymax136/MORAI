import { attachmentType, attachmentTotalError, maxAttachments, maxAttachmentBytes, maxDocumentBytes } from './attachment-types.js';
import { workspaceZip } from './workspace-download.js';

export function folderPath(value) {
  let path = String(value ?? '').trim().replace(/^"(.+)"$/, '$1');
  if (/^file:/i.test(path)) {
    try {
      const url = new URL(path);
      if (url.hostname && url.hostname !== 'localhost') return '';
      path = decodeURIComponent(url.pathname).replace(/^\/([a-z]:\/)/i, '$1');
    } catch { return ''; }
  }
  // Windows native APIs may return extended drive paths such as \\?\D:\Projects.
  path = path.replace(/^[\\/]{2}\?[\\/](?=[a-z]:[\\/])/i, '');
  if (/[\p{Cc}]/u.test(path) || path.startsWith('//')) return '';
  return /^(?:[a-z]:[\\/]|\/)/i.test(path) ? path : '';
}

// The drag data store is only readable during the synchronous drop event.
export function droppedItems(transfer) {
  const files = Array.from(transfer.files ?? []);
  const items = Array.from(transfer.items ?? []).filter(item => item.kind === 'file');
  if (!items.length) return files;
  // entry.fullPath is relative to the browser's virtual root, never the host path.
  const textPath = items.length === 1 ? folderPath(transfer.getData?.('text/uri-list')) ||
    folderPath(transfer.getData?.('text/plain')) : '';
  return items.map((item, index) => {
    let entry;
    try { entry = item.webkitGetAsEntry?.(); } catch { /* Fall back to a handle or File. */ }
    const file = item.getAsFile?.() ?? files[index];
    const folder = source => ({
      isDirectory: true, source, name: source.name, modified: file?.lastModified, hint: folderPath(file?.path) || textPath
    });
    if (entry?.isDirectory) return folder(entry);
    if (entry) return file ?? entry;
    if (!item.getAsFileSystemHandle) return file;
    try {
      return item.getAsFileSystemHandle().then(handle => handle?.kind === 'directory'
        ? folder(handle) : handle ?? file, () => file);
    }
    catch { return file; }
  });
}

export function installAttachmentDrop(form, enabled, add) {
  const dock = form.closest('.dock');
  const viewport = document.getElementById('viewport');
  const inside = node => node instanceof Node && (dock.contains(node) || viewport.contains(node));
  const clear = () => { delete form.dataset.dropActive; };
  function handle(event) {
    const data = event.dataTransfer;
    if (!data?.types?.includes('Files') && !data?.files?.length) return;
    // Do not navigate away from the draft, even when the current chat is read-only.
    event.preventDefault();
    if (dock.hidden || !inside(event.target)) return clear();
    if (!enabled()) {
      data.dropEffect = 'none';
      return clear();
    }
    if (event.type === 'drop') {
      clear();
      add(droppedItems(data));
    } else {
      data.dropEffect = 'copy';
      form.dataset.dropActive = 'true';
    }
  }
  for (const type of ['dragenter', 'dragover', 'drop']) document.addEventListener(type, handle);
  document.addEventListener('dragleave', event => { if (!inside(event.relatedTarget)) clear(); });
  document.addEventListener('dragend', clear);
  window.addEventListener('blur', clear);
}

async function* children(directory) {
  if (directory.kind === 'directory') {
    yield* directory.values();
    return;
  }
  const reader = directory.createReader();
  // Chromium returns directory entries in batches, including for nested folders.
  while (true) {
    const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) return;
    yield* batch;
  }
}

function readFile(item) {
  if (item.isFile) return new Promise((resolve, reject) => item.file(resolve, reject));
  return item.kind === 'file' ? item.getFile() : item;
}

const isFolder = item => item?.isDirectory || item?.kind === 'directory';

async function folderZip(folder, remaining, check) {
  const entries = [];
  let minimumBytes = 0;
  function append(relPath, file) {
    // The stored ZIP includes each UTF-8 path twice. Bound traversal even for many tiny files.
    minimumBytes += (file?.size ?? 0) + 2 * relPath.length;
    if (minimumBytes > maxDocumentBytes || entries.length >= 65534) {
      throw Error(`文件夹太大，请分批添加或先压缩到 ${maxDocumentBytes / 1024 / 1024} MB 以内。`);
    }
    if (minimumBytes > remaining) throw Error(attachmentTotalError);
    entries.push({ relPath, file, size: file?.size ?? 0, directory: !file });
  }
  async function walk(directory, path) {
    const start = entries.length;
    for await (const child of children(directory)) {
      check();
      const relPath = path + '/' + child.name;
      if (isFolder(child)) await walk(child, relPath);
      else append(relPath, await readFile(child));
    }
    if (entries.length === start) append(path); // Keep empty directories, including an empty root.
  }
  if (folder.selection) {
    for (const file of folder.selection) append(file.webkitRelativePath, file);
  } else await walk(folder.source ?? folder, folder.name);
  const zip = workspaceZip(entries, entry => {
    check();
    return new Response(entry.file ?? new Uint8Array(), { headers: { 'Content-Length': entry.size } });
  });
  return new File([await zip.blob()], folder.name + '.zip', { type: 'application/zip' });
}

// Validate the whole batch before changing the draft or starting the first upload.
export async function prepareAttachments(items, existing, { current, packing, transform, chooseFolder }) {
  let remaining = maxAttachmentBytes - existing.reduce((n, entry) => n + (entry.file?.size ?? entry.size ?? 0), 0);
  const paths = [];
  const files = [];
  const entries = [];
  function check() {
    if (!current()) throw new DOMException('Conversation changed', 'AbortError');
  }
  for (const value of items) {
    const item = await value;
    check();
    if (!item) throw Error('无法读取拖入的项目，请改用文件选择器或先压缩文件夹。');
    if (chooseFolder && (item.pickPath || (isFolder(item) && !item.selection))) {
      const path = await chooseFolder(item, current);
      check();
      if (path === null) return null;
      if (path) {
        if (!paths.includes(path)) paths.push(path);
        continue;
      }
    }
    files.push(item);
  }
  if (files.length + existing.length > maxAttachments) throw Error('每条消息最多 10 个附件。');
  for (const [index, item] of files.entries()) {
    check();
    let file;
    if (isFolder(item)) {
      packing();
      file = await folderZip(item, remaining, check);
    } else {
      file = await transform(await readFile(item), index);
    }
    check();
    const type = attachmentType(file.name);
    if (!type || file.name.length > 255) throw Error('文件名无效。');
    if (!file.size || file.size > type.maxBytes) {
      throw Error('「' + file.name + '」为空或超过 ' + type.maxBytes / 1024 / 1024 + ' MB。');
    }
    remaining -= file.size;
    if (remaining < 0) throw Error(attachmentTotalError);
    entries.push({ file, kind: type.kind });
  }
  return { entries, paths };
}

export function insertFolderPaths(input, paths) {
  if (!paths.length) return;
  const separator = input.value && !input.value.endsWith('\n') ? '\n' : '';
  const text = input.value + separator + paths.map(path => folderPath(path) || path).join('\n');
  if (input.maxLength >= 0 && text.length > input.maxLength) throw Error('消息过长，请分开发送。');
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.focus({ preventScroll: true });
  input.setSelectionRange(text.length, text.length);
}
