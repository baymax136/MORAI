import { element } from './message.js';

const field = name => document.getElementById('config-mcp-' + name);
const transportLabel = { stdio: 'stdio', http: 'HTTP', sse: 'SSE', '': '沿用全局连接' };

function button(text, onClick, style = '') {
  const node = element('button', text, ('action-button ' + style).trim());
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

function fillPairs(kind, pairs, separator) {
  const placeholders = new Map();
  field(kind).value = (pairs || []).map(item => {
    const value = item.sensitive ? '（保留原值 ' + item.masked + '）' : item.masked;
    if (item.sensitive) placeholders.set(item.key, value);
    return item.key + separator + value;
  }).join('\n');
  return placeholders;
}

function readPairs(kind, separator, placeholders) {
  const pairs = Object.create(null);
  for (const line of field(kind).value.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const i = trimmed.indexOf(separator);
    const key = trimmed.slice(0, i).trim();
    const value = trimmed.slice(i + 1).trim();
    if (i <= 0 || !key) throw new Error('请检查' + (kind === 'env' ? '环境变量' : '请求头') + '格式。');
    if (value === placeholders.get(key)) pairs[key] = '__MORAI_KEEP__';
    else if (value.startsWith('（保留原值')) throw new Error('密钥占位行已变化，请重新填写原值。');
    else pairs[key] = value;
  }
  return pairs;
}

export function installMcpConfiguration(api, report) {
  const panel = document.getElementById('config-mcp');
  const scope = field('scope');
  const status = field('status');
  const form = field('form');
  const action = field('action');
  const list = field('list');
  let clients = [];
  let data;
  let editing;
  let sources = new Map();
  let generation = 0;
  let routes;

  function setRoutes(view) {
    routes = view;
    const primary = new Set(view?.servers.filter(row => row.remote).map(row => row.client + '/' + row.name));
    const local = new Set(view?.locals?.filter(row => row.selected).map(row => row.client + '/' + row.name));
    for (const note of list.querySelectorAll('[data-mcp-route]')) {
      const key = note.dataset.mcpRoute;
      note.hidden = !routes?.locals || !primary.has(key) && local.has(key);
      note.textContent = note.hidden ? '' : primary.has(key) ? (local.has(key) ? '两端已选' : '仅选主力机') : '副机未选';
    }
  }

  function closeEditor() {
    editing = null;
    form.reset();
    form.hidden = true;
    action.hidden = true;
    action.replaceChildren();
  }

  function reset() {
    generation++;
    data = null;
    sources = new Map();
    panel.inert = false;
    closeEditor();
    for (const id of ['clients', 'list', 'projects', 'scope', 'hint', 'status']) field(id).replaceChildren();
  }

  function project() {
    return data.projects?.find(item => item.id === data.projectId);
  }

  function scopeName() {
    return data.projectId ? '项目「' + project().name + '」' : '全局配置';
  }

  function label(id) {
    return clients.find(client => client.id === id)?.label || id;
  }

  async function request(projectId, operation, body, message) {
    if (!data || panel.inert) return;
    const current = ++generation;
    panel.inert = true;
    status.textContent = operation ? '正在更新 MCP 配置…' : '正在读取 MCP 配置…';
    try {
      const prefix = '/api/configuration/mcp';
      const response = operation
        ? await api(prefix + '/' + operation, { ...body, projectId, revision: data.revision })
        : await api(prefix + (projectId ? '?projectId=' + encodeURIComponent(projectId) : ''));
      if (current !== generation) return;
      if ((response.mcp?.projectId ?? '') !== projectId) throw new Error('配置范围不一致，请刷新配置中心。');
      const previous = projectId === data.projectId ? sources : new Map();
      if (operation === 'save' && body.source) previous.set(body.name, body.source);
      display(response.mcp, clients, previous);
      if (operation && !projectId) setRoutes(response.mcpRoutes);
      status.textContent = [message, response.warning].filter(Boolean).join(' ');
    } catch (error) {
      if (current !== generation) return;
      scope.value = data.projectId || '';
      report('config-mcp-status', error);
    } finally {
      if (current === generation) panel.inert = false;
    }
  }

  function selectScope(projectId) {
    if (editing && !window.confirm('切换配置范围会放弃本次编辑，确定继续吗？')) {
      scope.value = data.projectId || '';
      return;
    }
    void request(projectId);
  }

  function write(operation, body, message) {
    return request(data.projectId || '', operation, body, scopeName() + ' · ' + message);
  }

  function transportChanged() {
    const type = field('transport').value;
    field('stdio-fields').hidden = type !== 'stdio';
    field('remote-fields').hidden = type !== 'http' && type !== 'sse';
    field('url').disabled = field('remote-fields').hidden;
    field('timeouts').hidden = type === 'inherit';
    field('targets').hidden = Boolean(editing?.source) || type === 'inherit';
  }

  function edit(server, source) {
    closeEditor();
    const cfg = server?.clients[source]?.config ?? server;
    editing = { server, source, env: fillPairs('env', cfg?.env, '='), headers: fillPairs('headers', cfg?.headers, ': ') };
    form.hidden = false;
    status.textContent = '';
    field('form-title').textContent = scopeName() + (source ? ' · 编辑 ' + label(source) + ' 的 ' + server.name : ' · 新增 MCP');
    field('name').value = field('original-name').value = server?.name || '';
    const inherit = field('transport').querySelector('[value="inherit"]');
    inherit.hidden = inherit.disabled = !data.projectId || (source && source !== 'kimi') || !clients.some(c => c.id === 'kimi');
    field('transport').value = server ? cfg.transport || 'inherit' : 'stdio';
    field('command').value = cfg?.command || '';
    field('args').value = (cfg?.args || []).join('\n');
    field('url').value = cfg?.url || '';
    field('startup-timeout').value = cfg?.startupTimeoutSec || '';
    field('tool-timeout').value = cfg?.toolTimeoutSec || '';
    for (const { id } of clients) {
      const check = field('client-' + id);
      check.disabled = Boolean(data.clients[id]?.error);
      check.checked = !check.disabled && (!source || source === id);
    }
    transportChanged();
    field('name').focus({ preventScroll: true });
    form.scrollIntoView({ block: 'nearest' });
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!editing) return;
    const { source, server } = editing;
    const name = field('name').value.trim();
    const transport = field('transport').value;
    const targets = {};
    for (const { id } of clients) {
      if (transport === 'inherit' ? id !== 'kimi' : source ? id !== source : !field('client-' + id).checked) continue;
      const state = server?.clients[id];
      targets[id] = { installed: true, enabled: transport === 'inherit' && (!state || state.config?.inherited) ? undefined : state?.enabled ?? true };
    }
    if (!Object.keys(targets).length) {
      status.textContent = '请至少选择一个目标客户端。';
      return;
    }
    try {
      void write('save', {
        source, name, originalName: server?.name || '', transport,
        command: field('command').value.trim(), url: field('url').value.trim(),
        args: field('args').value.split(/\r?\n/).filter(Boolean),
        env: transport === 'stdio' ? readPairs('env', '=', editing.env) : {},
        headers: ['http', 'sse'].includes(transport) ? readPairs('headers', ':', editing.headers) : {},
        startupTimeoutSec: Number(field('startup-timeout').value) || null,
        toolTimeoutSec: Number(field('tool-timeout').value) || null,
        clients: targets
      }, '已保存「' + name + '」。');
    } catch (error) { report('config-mcp-status', error); }
  });

  function chooseTargets(server, source, remove, target) {
    closeEditor();
    action.hidden = false;
    status.textContent = '';
    const title = element('strong', scopeName() + ' · ' + (remove ? '删除 ' : '同步 ') + server.name);
    const hint = remove ? '只移除下方勾选的配置。其他范围的同名服务会保留。'
      : '从 ' + label(source) + ' 复制连接和密钥到勾选的客户端。已有同名配置的连接会被覆盖，原启停状态保留。';
    const checks = element('div', '', 'mcp-client-checks');
    for (const { id, label } of clients) {
      const installed = server.clients[id]?.installed;
      if (remove ? !installed : id === source) continue;
      const check = element('input');
      check.type = 'checkbox';
      check.value = id;
      check.disabled = Boolean(data.clients[id].error);
      check.checked = !check.disabled && (remove || (target ? id === target : !installed));
      const item = element('label');
      item.append(check, label + (!remove && installed ? '（覆盖）' : ''));
      checks.append(item);
    }
    const actions = element('div', '', 'config-actions');
    const apply = button(remove ? '确认删除' : '确认同步', () => {
      const selected = [...checks.querySelectorAll('input:checked')].map(input => input.value);
      if (!selected.length) {
        status.textContent = '请至少选择一个客户端。';
        return;
      }
      const names = selected.map(label).join('、');
      if (remove) void write('delete', { name: server.name, clients: selected }, '已从 ' + names + ' 移除「' + server.name + '」。');
      else void write('sync', { name: server.name, source, targets: selected }, '已将「' + server.name + '」同步到 ' + names + '。');
    }, remove ? 'danger' : 'primary');
    actions.append(button('取消', closeEditor), apply);
    action.append(title, element('div', hint, 'config-hint'), checks, actions);
    action.scrollIntoView({ block: 'nearest' });
  }

  function cardFor(server) {
    const card = element('section', '', 'mcp-card');
    const top = element('div', '', 'mcp-card-head');
    const title = element('div', '', 'mcp-card-title');
    const badge = element('span', '', 'mcp-transport-badge');
    const endpoint = element('code', '', 'mcp-endpoint');
    title.append(element('strong', server.name), badge, endpoint);
    const installed = clients.filter(c => server.clients[c.id]?.installed);
    let source = installed.find(c => c.id === sources.get(server.name))?.id || server.source || installed[0]?.id;
    const editButton = button('编辑', () => edit(server, source));
    const syncButton = button('同步', () => chooseTargets(server, source, false));
    syncButton.hidden = clients.length < 2;
    const actions = element('div', '', 'mcp-card-actions');
    actions.append(editButton, syncButton, button('删除', () => chooseTargets(server, source, true), 'danger'));
    top.append(title, actions);
    card.append(top);
    if (installed.length > 1) {
      const sourceLabel = element('label', '查看、编辑及同步来源', 'mcp-source');
      const picker = element('select');
      for (const { id, label } of installed) picker.add(new Option(label, id));
      picker.value = source;
      picker.addEventListener('change', () => {
        source = picker.value;
        showSource();
      });
      sourceLabel.append(picker);
      card.append(sourceLabel);
    }
    const matrix = element('div', '', 'mcp-client-matrix');
    const meta = element('p', '', 'mcp-card-meta');
    card.append(matrix, meta);
    function showSource() {
      sources.set(server.name, source);
      const cfg = server.clients[source]?.config || server;
      const partial = !cfg.transport;
      badge.textContent = transportLabel[cfg.transport];
      endpoint.textContent = cfg.transport === 'stdio' ? [cfg.command, ...cfg.args].join(' ') : cfg.url;
      endpoint.hidden = !endpoint.textContent;
      endpoint.title = endpoint.textContent;
      syncButton.disabled = partial;
      syncButton.title = partial ? '沿用全局连接的条目没有独立连接信息' : '从 ' + label(source) + ' 同步到其他客户端';
      const info = [];
      if (cfg.headers?.length) info.push('请求头 ' + cfg.headers.map(h => h.key).join('、'));
      if (cfg.env?.length) info.push('环境变量 ' + cfg.env.length + ' 项');
      if (cfg.toolTimeoutSec) info.push('工具超时 ' + cfg.toolTimeoutSec + ' 秒');
      if (partial) info.push('此条目仅覆盖 Kimi 全局设置。填写独立连接后可跨端同步。');
      meta.textContent = info.join(' · ');
      meta.hidden = !info.length;
      matrix.replaceChildren();
      for (const { id, label } of clients) {
        const state = server.clients[id] || {};
        const chip = element('button', '', 'mcp-toggle-chip');
        chip.type = 'button';
        chip.dataset.state = !state.installed ? 'missing' : state.enabled ? 'enabled' : 'disabled';
        chip.disabled = Boolean(data.clients[id]?.error || (!state.installed && partial));
        const text = !state.installed ? '未同步' : state.config?.inherited ? '沿用全局' : state.enabled ? '已启用' : '已停用';
        chip.append(element('span', '', 'mcp-toggle-dot'), element('span', label, 'mcp-toggle-client'), element('small', text));
        if (!data.projectId && state.installed) {
          const route = element('small', '', 'mcp-route-state');
          route.dataset.mcpRoute = id + '/' + server.name;
          chip.append(route);
        }
        chip.title = state.installed ? (state.enabled ? '停用' : '启用') + ' ' + label : '同步到 ' + label;
        chip.addEventListener('click', () => {
          if (!state.installed) return chooseTargets(server, source, false, id);
          void write('toggle', { name: server.name, client: id, enabled: !state.enabled },
            label + (state.enabled ? ' 已停用' : ' 已启用') + '「' + server.name + '」。');
        });
        matrix.append(chip);
      }
    }
    showSource();
    return card;
  }

  function display(next, allowed, previous = new Map()) {
    reset();
    sources = previous;
    clients = allowed;
    if (!next) return;
    data = next;
    const projects = data.projects || [];
    scope.add(new Option('全局配置', ''));
    for (const item of projects) {
      scope.add(new Option(item.name + ' · ' + item.servers.length + ' 项 · ' + item.path, item.id));
    }
    scope.value = data.projectId || '';
    field('sync-accounts').hidden = Boolean(data.projectId) || !clients.some(({ id }) => id !== 'antigravity' && data.clients[id]?.secondaryCount);
    field('hint').textContent = data.projectId
      ? project().path + ' · 仅写入此项目。请勿将含密钥的配置提交到仓库。客户端可能要求信任项目或重开会话。'
      : '全局配置跨项目生效，修改会同步到对应副账号。选择项目可管理该目录的独立配置。';
    for (const { id, label } of clients) {
      const info = data.clients[id];
      const pill = element('div', '', 'mcp-client-pill');
      const count = projects.reduce((total, p) => total + (p.counts[id] || 0), 0);
      const note = data.projectId ? info.path.slice(project().path.length).replace(/^[\\/]/, '')
        : '项目配置 ' + count + ' 项' + (info.secondaryCount ? ' · ' + info.secondaryCount + ' 个副账号' : '');
      pill.title = info.path;
      pill.append(element('strong', label + ' · ' + (data.projectId ? '项目 ' : '全局 ') + info.count),
        element('small', info.error || note, info.error ? 'mcp-error' : ''));
      field('clients').append(pill);
    }
    if (!data.projectId) {
      const configured = projects.filter(item => item.servers.length || item.hasError);
      const links = field('projects');
      if (configured.length) links.append(element('h3', '项目 MCP'));
      for (const item of configured) {
        const link = element('button', '', 'mcp-project-link');
        link.type = 'button';
        link.append(element('strong', item.name + ' · ' + item.path), element('small', item.servers.join('、') + (item.hasError ? '  配置异常' : '')),
          element('span', '管理 ›'));
        link.addEventListener('click', () => selectScope(item.id));
        links.append(link);
      }
    }
    list.append(element('h3', scopeName() + ' · ' + data.servers.length + ' 项'));
    if (!data.servers.length) list.append(element('p', '此范围暂无 MCP，点击「新增 MCP」即可添加。', 'config-hint'));
    for (const server of data.servers) list.append(cardFor(server));
    setRoutes(routes);
  }

  scope.addEventListener('change', () => selectScope(scope.value));
  field('transport').addEventListener('change', transportChanged);
  field('add-open').addEventListener('click', () => { if (data) edit(); });
  field('form-cancel').addEventListener('click', closeEditor);
  field('reload').addEventListener('click', () => {
    if (!data || (editing && !window.confirm('刷新会放弃本次编辑，确定继续吗？'))) return;
    void request(data.projectId || '', '', undefined, '已刷新 MCP 配置。');
  });
  field('sync-accounts').addEventListener('click', () => {
    if (data && !data.projectId && window.confirm('将主账号的全局 MCP 同步到副账号？Kimi 副账号的全局配置将被替换。')) {
      void write('sync-accounts', {}, '已同步到副账号。');
    }
  });
  function reloadGlobal() {
    if (!data || data.projectId) return;
    if (editing || !action.hidden) {
      status.textContent = 'MCP 配置来源已变化，请刷新后重试。';
      return;
    }
    void request('');
  }
  return { reset, display, setRoutes, reloadGlobal };
}
