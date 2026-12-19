function directConnection(origin) {
  const url = new URL('/copy-receiver.html', origin);
  const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  url.hash = new URLSearchParams({ source: location.origin, token }).toString();
  const popup = window.open(url, '_blank');
  if (!popup) throw new Error('请允许打开目标电脑的接收窗口。');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      window.removeEventListener('message', ready);
      reject(new Error('未收到确认，请检查目标电脑是否已配对并升级。'));
    }, 90000);
    function ready(event) {
      if (event.origin !== url.origin || event.source !== popup || event.data?.type !== 'morai-copy' ||
          event.data.token !== token || !event.ports[0]) return;
      clearTimeout(timer);
      window.removeEventListener('message', ready);
      const port = event.ports[0];
      const pending = new Map();
      let sequence = 0;
      port.onmessage = ({ data }) => {
        const row = pending.get(data.id);
        if (!row) return;
        clearTimeout(row.timer);
        pending.delete(data.id);
        if (data.error) row.reject(new Error(data.error));
        else row.resolve(data.result);
      };
      resolve({
        call(action, body) {
          return new Promise((resolve, reject) => {
            const id = ++sequence;
            const timer = setTimeout(() => {
              pending.delete(id);
              reject(new Error('目标电脑响应超时。'));
            }, 90000);
            pending.set(id, { resolve, reject, timer });
            port.postMessage({ action, body, id });
          });
        },
        close() {
          port.postMessage({ action: 'close' });
          port.close();
          if (!popup.closed) popup.close();
          for (const row of pending.values()) { clearTimeout(row.timer); row.reject(new Error('连接已关闭。')); }
          pending.clear();
        }
      });
    }
    window.addEventListener('message', ready);
  });
}

export async function transferParts(source, target, meta, options, progress, signal) {
  let receiver;
  let completed = false;
  try {
    receiver = await target.call('begin', { meta, ...options });
    for (let seq = 0; ; seq++) {
      signal.throwIfAborted();
      const batch = await source('read', { id: meta.id, seq });
      signal.throwIfAborted();
      const result = await target.call('write', { id: receiver.id, seq, ...batch });
      if (batch.done) {
        if (!result.ok || !result.dest) throw new Error('未确认目标电脑已保存。');
        completed = true;
        return result;
      }
      progress(result.bytes);
    }
  } finally {
    if (!completed) {
      void source('cancel', { id: meta.id }).catch(() => {});
      if (receiver) await target.call('cancel', { id: receiver.id }).catch(() => {});
    }
  }
}

export function openWorkspaceCopy({ content, element, api, agent, client, machine, spec, destinations, picker, onDismiss }) {
  const source = (action, body) => api('/api/configuration/copy/' + action, body);
  const form = element('form', '', 'create-form');
  const field = (label, node) => {
    const row = element('label', '', 'create-field');
    row.append(element('span', label), node);
    return row;
  };
  const option = (name, value) => {
    const el = element('option', name);
    el.value = value;
    return el;
  };
  const status = element('p', '', 'subtext');
  status.setAttribute('role', 'status');
  const title = element('strong', spec.title);
  const select = element('select');
  select.id = 'copy-machine';
  for (const dest of destinations) select.append(option(dest.label, dest.id));
  const connect = element('button', '连接目标电脑', 'action-button');
  connect.type = 'button';
  const account = element('select');
  account.id = 'copy-account';
  const mode = element('select');
  mode.id = 'copy-mode';
  mode.append(option(spec.threadId ? '仅复制这条会话' : '仅复制工作区全部会话', 'sessions'), option('会话和项目文件', 'project'));
  const directory = element('input');
  directory.id = 'copy-directory';
  directory.required = true;
  directory.placeholder = '输入或选择目标电脑上的目录';
  const name = element('input');
  name.id = 'copy-folder-name';
  name.placeholder = '新建文件夹名称';
  name.maxLength = 200;
  const folder = field('项目文件夹名', name);
  const extra = element('input');
  extra.type = 'checkbox';
  const extras = element('label', '', 'config-check');
  extras.append(extra, element('span', '同时复制 .git、依赖、.env 和密钥文件，可能包含敏感信息'));
  const info = element('p', '', 'subtext');
  const start = element('button', '检查复制内容', 'action-button primary');
  start.type = 'submit';
  const cancel = element('button', '取消传输', 'action-button');
  cancel.type = 'button';
  cancel.hidden = true;
  let connection, preview, abort, closed = false;
  const fields = element('fieldset', '', 'create-form');
  fields.style.cssText = 'border:0;padding:0;margin:0;min-width:0';
  const details = element('div', '', 'create-form');
  details.hidden = true;
  details.append(field('接手账号', account), field('复制范围', mode), field('目标目录', directory),
    ...picker(directory, null, path => connection.call('folders', { path })), folder, extras, info);
  for (const input of [account, mode, select]) input.style.cssText = 'width:100%;min-width:0;min-height:42px;background:var(--surface);color:inherit;border:1px solid var(--thin-line);border-radius:10px;padding:6px';
  fields.append(title, field('复制到', select), connect, details);
  start.hidden = true;
  form.append(fields, status, start, cancel);
  content.append(form);
  if (!destinations.length) {
    connect.disabled = true;
    status.textContent = '请先在电脑列表配对另一台电脑。两台电脑都需要升级到支持复制的版本。';
  }
  function clearPreview() {
    if (preview) void source('cancel', { id: preview.id }).catch(() => {});
    preview = undefined;
    start.textContent = '检查复制内容';
    if (connection) status.textContent = '';
  }
  function sync() {
    const project = mode.value === 'project';
    folder.hidden = extras.hidden = !project;
    name.required = project;
    info.textContent = project ? '项目将写入新文件夹，不覆盖现有文件。默认跳过依赖、版本历史和环境文件。始终跳过登录目录与符号链接。'
      : '会话副本保存在所选目录的新子文件夹内，后续对话使用所选目录。仅复制已保存的文字和工具记录，不含原始附件。';
  }
  sync();
  mode.addEventListener('change', sync);
  fields.addEventListener('input', clearPreview);
  select.onchange = () => {
    connection?.close();
    connection = null;
    directory.value = name.value = '';
    details.hidden = start.hidden = true;
    connect.hidden = false;
  };
  connect.onclick = async () => {
    const dest = destinations.find(d => d.id === select.value);
    if (!dest) return;
    connect.disabled = select.disabled = true;
    status.textContent = dest.origin ? '请在接收窗口确认来源，然后回到这里。' : '正在连接目标电脑…';
    try {
      connection = dest.origin ? await directConnection(dest.origin) : dest.open();
      if (closed) { connection.close(); return; }
      const data = await connection.call('targets', { client });
      if (data.machineId === machine.id) throw new Error('请选择另一台电脑。');
      if (dest.machineId && dest.machineId !== data.machineId) throw new Error('目标电脑身份已变化，请重新配对。');
      if (!data.agents?.length) throw new Error('目标电脑尚未接入同类客户端。');
      account.replaceChildren(...data.agents.map(a => option(a.label, a.id)));
      connect.hidden = true;
      details.hidden = start.hidden = false;
      status.textContent = '';
    } catch (error) {
      connection?.close();
      connection = null;
      status.textContent = error.message;
    } finally { connect.disabled = select.disabled = false; }
  };
  cancel.onclick = () => abort?.abort();
  onDismiss(() => {
    closed = true;
    abort?.abort();
    clearPreview();
    if (!abort) connection?.close();
  });
  form.onsubmit = async event => {
    event.preventDefault();
    if (!connection || abort || closed) return;
    fields.disabled = start.disabled = true;
    try {
      if (!preview) {
        status.textContent = '正在清点会话和项目文件…';
        const meta = await source('prepare', { agent, threadId: spec.threadId, workspaceId: spec.workspaceId,
          withFiles: mode.value === 'project', includeExtra: extra.checked });
        if (closed) { void source('cancel', { id: meta.id }).catch(() => {}); return; }
        preview = meta;
        status.textContent = [meta.root, meta.threads + ' 条会话 · ' + meta.files + ' 个文件 · ' +
          (meta.bytes / 1048576).toFixed(2) + ' MB · 跳过 ' + meta.skipped + ' 项',
          '请确认允许目标账号查看以上对话与文件。复制完成后请在目标电脑的「管理客户端」勾选对应的「已接收」入口。'].filter(Boolean).join('\n');
        status.style.whiteSpace = 'pre-wrap';
        start.textContent = '确认复制';
        return;
      }
      const meta = preview;
      preview = null;
      abort = new AbortController();
      start.hidden = true;
      cancel.hidden = false;
      status.textContent = '正在复制，请保持此页打开…';
      const res = await transferParts(source, connection, meta, { agent: account.value,
        directory: directory.value.trim(), name: name.value.trim() }, bytes => {
          status.textContent = '正在复制 ' + (bytes / 1048576).toFixed(2) + ' / ' + (meta.bytes / 1048576).toFixed(2) + ' MB';
        }, abort.signal);
      status.textContent = '复制完成 · ' + res.ids.length + ' 条会话\n' + res.dest + '\n在目标电脑的「管理客户端」选择「' + res.label + '」。';
      fields.hidden = true;
      connection.close();
    } catch (error) {
      status.textContent = abort?.signal.aborted ? '复制已取消。' : error.message;
      start.textContent = '检查复制内容';
      start.hidden = false;
    } finally {
      if (closed) connection?.close();
      abort = null;
      cancel.hidden = true;
      fields.disabled = start.disabled = false;
    }
  };
}
