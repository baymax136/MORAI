export function sessionSyncRequest(row) {
  const spec = row.retrySpec;
  if (row.status !== 'done' || !row.dest || !spec?.withThreads || !spec.targetAgent || !spec.sourceAgent) return;
  const ids = spec.selection?.threadIds || (spec.threadId ? [spec.threadId] : []);
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string' || !id)) return;
  // A fresh job. Never resume the old transfer or broaden a saved selection.
  return { ownerId: row.id, title: row.title, targetMachine: row.targetMachine, totalThreads: ids.length,
    retrySpec: { ...spec, kind: 'sessions', directory: row.dest, name: '', withFiles: false,
      keepFolders: !!(spec.withFiles || spec.keepFolders), selection: { threadIds: ids },
      includeGit: false, includeBuild: false, includeSecrets: false } };
}

const PAGE_SIZE = 50;
const parent = path => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const leaf = path => path.slice(path.lastIndexOf('/') + 1);

function button(el, label, action) {
  const node = el('button', label, 'action-button');
  node.type = 'button';
  node.onclick = action;
  return node;
}

function searchBox(el, label) {
  const box = el('input');
  box.type = 'search';
  box.placeholder = label;
  box.setAttribute('aria-label', label);
  box.addEventListener('keydown', e => { if (e.key === 'Enter') e.preventDefault(); });
  return box;
}

function filterBox(el, label, options) {
  const input = el('select');
  input.setAttribute('aria-label', label);
  for (const [value, title] of options) {
    const option = el('option', title);
    option.value = String(value);
    input.append(option);
  }
  return input;
}

// Keep the number of DOM nodes bounded even when a whole dependency tree changed.
function checklist(el, selected, onChange) {
  const node = el('div', '', 'copy-checklist');
  const actions = el('div', '', 'copy-pick-actions');
  const count = el('span', '', 'subtext');
  const list = el('div', '', 'copy-pick-list');
  const pages = el('div', '', 'copy-pick-actions');
  const pageText = el('span', '', 'subtext');
  let rows = [], page = 0, controls = [];
  function set(keys, checked) {
    for (const key of keys) {
      if (checked) selected.add(key);
      else selected.delete(key);
    }
    refresh();
    onChange();
  }
  function refresh() {
    for (const { box, keys } of controls) {
      const n = keys.reduce((sum, key) => sum + Number(selected.has(key)), 0);
      box.checked = n > 0 && n === keys.length;
      box.indeterminate = n > 0 && n < keys.length;
    }
  }
  const select = button(el, '全选结果', () => set(rows.flatMap(row => row.keys), true));
  const deselect = button(el, '取消全选', () => set(rows.flatMap(row => row.keys), false));
  const previous = button(el, '上一页', () => { page--; render(); });
  const next = button(el, '下一页', () => { page++; render(); });
  actions.append(count, select, deselect);
  pages.append(pageText, previous, next);
  node.append(actions, list, pages);
  function render() {
    controls = [];
    list.replaceChildren();
    list.scrollTop = 0;
    const totalPages = Math.ceil(rows.length / PAGE_SIZE);
    count.textContent = rows.length ? rows.length + ' 项' : '没有匹配项';
    select.disabled = deselect.disabled = !rows.some(row => row.keys.length);
    pages.hidden = totalPages <= 1;
    pageText.textContent = `第 ${page + 1} / ${totalPages} 页`;
    previous.disabled = page <= 0;
    next.disabled = page + 1 >= totalPages;
    list.hidden = !rows.length;
    for (const row of rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
      const line = el('div', '', 'copy-pick-row');
      const label = el('label');
      const box = el('input');
      box.type = 'checkbox';
      box.disabled = !row.keys.length;
      box.setAttribute('aria-label', row.path || row.title);
      box.onchange = () => set(row.keys, box.checked);
      controls.push({ box, keys: row.keys });
      const description = el('span', '', 'copy-pick-description');
      const title = el('span', row.title);
      title.title = row.path || row.title;
      description.append(title);
      if (row.note) description.append(el('small', row.note));
      label.append(box, description);
      line.append(label);
      if (row.enter) {
        const open = button(el, '进入', row.enter);
        open.setAttribute('aria-label', '进入 ' + row.path);
        line.append(open);
      }
      list.append(line);
    }
    refresh();
  }
  return { node, actions, refresh, show(entries) { rows = entries; page = 0; render(); } };
}

function group(el, title, open) {
  const panel = el('details', '', 'copy-pick-group');
  panel.open = open;
  const head = el('summary');
  const count = el('span');
  head.append(el('strong', title), count);
  const controls = el('div', '', 'copy-pick-filter');
  panel.append(head, controls);
  return { panel, controls, count };
}

export function createCopySelection({ element: el, node, meta, workspace, formatSize, onChange }) {
  const { threads, largeFiles } = meta.choices;
  const repositories = meta.choices.gitRepositories || [];
  const gitRepositories = new Set(repositories.map(repo => repo.name));
  const threadIds = new Set(threads.filter(t => !t.blocked).map(t => t.id));
  const included = new Set(largeFiles.map(f => f.name));
  const blocked = threads.filter(t => t.blocked).length;
  let threadGroup, fileGroup, gitGroup;
  const value = () => ({
    threadIds: [...threadIds],
    ...(repositories.length ? { gitRepositories: [...gitRepositories] } : {}),
    excludedFiles: largeFiles.filter(f => !included.has(f.name)).map(f => f.name)
  });
  function update() {
    const excluded = largeFiles.filter(f => !included.has(f.name));
    const saved = excluded.reduce((sum, f) => sum + f.size, 0);
    if (threadGroup) threadGroup.count.textContent = `已选 ${threadIds.size} / ${threads.length}`;
    if (fileGroup) fileGroup.count.textContent = excluded.length
      ? `排除 ${excluded.length} 项 · 节省 ${formatSize(saved)}` : `${largeFiles.length} 项`;
    let files = meta.files - excluded.length, bytes = meta.bytes - saved;
    if (gitGroup) {
      for (const repo of repositories) {
        if (gitRepositories.has(repo.name)) continue;
        files -= repo.files;
        bytes -= repo.bytes;
      }
      gitGroup.count.textContent = `已选 ${gitRepositories.size} / ${repositories.length}`;
    }
    onChange({ threads: threadIds.size, files, bytes,
      valid: Boolean(threadIds.size || meta.withFiles) });
  }
  if (workspace && threads.length) {
    threadGroup = group(el, '选择会话', Boolean(blocked || !meta.withFiles));
    threadGroup.panel.id = 'copy-thread-selection';
    const query = searchBox(el, '搜索会话标题');
    const list = checklist(el, threadIds, update);
    const render = () => {
      const term = query.value.trim().toLowerCase();
      list.show(threads.filter(t => t.title.toLowerCase().includes(term)).map(t => ({
        title: t.title, note: t.blocked, keys: t.blocked ? [] : [t.id]
      })));
    };
    query.oninput = render;
    threadGroup.controls.append(query);
    if (blocked) threadGroup.panel.append(el('p', `${blocked} 条会话暂不可复制，已自动跳过。`, 'subtext'));
    threadGroup.panel.append(list.node);
    node.append(threadGroup.panel);
    render();
  }
  if (repositories.length) {
    gitGroup = group(el, 'Git 仓库和提交历史', repositories.length > 1);
    gitGroup.panel.id = 'copy-git-selection';
    const list = checklist(el, gitRepositories, update);
    list.show(repositories.map(repo => ({
      title: repo.name, note: `${repo.files} 个文件 · ${formatSize(repo.bytes)}`, keys: [repo.name]
    })));
    gitGroup.panel.append(el('p', '取消勾选只排除该仓库的 Git 数据，保留工作区文件。', 'subtext'), list.node);
    node.append(gitGroup.panel);
  }
  if (largeFiles.length) {
    fileGroup = group(el, '筛选大文件', true);
    fileGroup.panel.id = 'copy-large-files';
    const query = searchBox(el, '搜索文件名或路径');
    const min = filterBox(el, '最小文件大小', [[0.5, '≥ 512 KB'], [1, '≥ 1 MB'], [10, '≥ 10 MB'],
      [50, '≥ 50 MB'], [100, '≥ 100 MB'], [500, '≥ 500 MB'], [1024, '≥ 1 GB']]);
    const list = checklist(el, included, update);
    const render = () => {
      const term = query.value.trim().toLowerCase();
      list.show(largeFiles.filter(f => f.size >= Number(min.value) * 1048576 && f.name.toLowerCase().includes(term))
        .map(f => ({ title: f.name, note: formatSize(f.size), keys: [f.name] })));
    };
    query.oninput = min.onchange = render;
    fileGroup.controls.append(query, min);
    fileGroup.panel.append(el('p', '取消勾选即可排除。搜索和大小筛选只改变列表，批量操作应用于所有匹配项。', 'subtext'), list.node);
    node.append(fileGroup.panel);
    render();
  }
  update();
  return { value };
}

// Compress paths only for this immutable scan. Keep the exact leaves for
// retries so a newly created sibling is never sent without a fresh review.
export function syncRequestSelection(changes, selectedPaths) {
  const selected = new Set(selectedPaths);
  if (selected.size && selected.size === changes.length && changes.every(item => selected.has(item.name))) return {};
  const partial = new Set();
  for (const item of changes) {
    if (!selected.has(item.name)) {
      for (let dir = parent(item.name); dir && !partial.has(dir); dir = parent(dir)) partial.add(dir);
    }
  }
  const roots = new Set();
  for (const path of selected) {
    let name = path;
    for (let dir = parent(name); dir && !partial.has(dir); dir = parent(dir)) name = dir;
    roots.add(name);
  }
  return { selectedPaths: [...roots] };
}

export function createSyncSelection({ element: el, node, meta, excludedFiles = [], formatSize, onChange }) {
  const changes = meta.choices.changes;
  const excluded = new Set(excludedFiles);
  const selected = new Set(changes.filter(item => !excluded.has(item.name)).map(item => item.name));
  const groupView = group(el, '选择同步内容', true);
  groupView.panel.id = 'sync-selection';
  const query = searchBox(el, '搜索变更路径');
  const kind = filterBox(el, '变更类型', [['all', '全部变更'], ['added', '仅新增'], ['updated', '仅修改']]);
  const list = checklist(el, selected, update);
  const nav = el('div', '', 'copy-pick-nav');
  let directory = '';
  function update() {
    let bytes = 0, files = 0, emptyDirs = 0, updatedFiles = 0;
    for (const item of changes) {
      if (!selected.has(item.name)) continue;
      if (item.kind === 'dir') emptyDirs++;
      else {
        files++;
        if (item.change === 'updated') updatedFiles++;
        bytes += item.size;
      }
    }
    groupView.count.textContent = `已选 ${selected.size} / ${changes.length} 项`;
    onChange({ files, emptyDirs, updatedFiles, addedFiles: files - updatedFiles, bytes, valid: selected.size > 0 });
  }
  function enter(name) {
    directory = name;
    query.value = '';
    render();
  }
  function render() {
    nav.replaceChildren();
    nav.hidden = !directory;
    if (directory) nav.append(button(el, '上一级', () => enter(parent(directory))),
      button(el, '根目录', () => enter('')), el('span', directory + '/'));
    const prefix = directory ? directory + '/' : '';
    const term = query.value.trim().toLowerCase();
    const folders = new Map(), files = [];
    for (const item of changes) {
      if (!item.name.startsWith(prefix) || (kind.value !== 'all' && item.change !== kind.value)) continue;
      const local = item.name.slice(prefix.length);
      if (term && !local.toLowerCase().includes(term)) continue;
      const slash = local.indexOf('/');
      if (!term && slash >= 0) {
        const path = prefix + local.slice(0, slash);
        let folder = folders.get(path);
        if (!folder) {
          folder = { title: leaf(path) + '/', path, keys: [], bytes: 0, enter: () => enter(path) };
          folders.set(path, folder);
        }
        folder.keys.push(item.name);
        folder.bytes += item.size;
      } else {
        files.push({ title: local + (item.kind === 'dir' ? '/' : ''), path: item.name, keys: [item.name],
          note: item.kind === 'dir' ? '新增空文件夹' : (item.change === 'added' ? '新增' : '修改') + ' · ' + formatSize(item.size) });
      }
    }
    const groups = [...folders.values()];
    for (const f of groups) f.note = `${f.keys.length} 项 · ${formatSize(f.bytes)}`;
    list.show([...groups, ...files]);
  }
  query.oninput = kind.onchange = render;
  groupView.controls.append(query, kind);
  groupView.panel.append(nav, list.node);
  node.append(groupView.panel);
  render();
  update();
  return { value: () => ({ selectedPaths: [...selected] }) };
}
