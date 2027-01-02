import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { createCdpDesktop, createCodexWindowClients, effortOrder } from '../lib/cdp-desktop.mjs';
import { createDesktopChatgpt } from '../lib/chatgpt-desktop.mjs';
import { createDesktopDialogs } from '../lib/desktop-dialog.mjs';
import { startNamedCodexThread } from '../lib/create-native.mjs';

const executablePath = [chromium.executablePath(),
  ...[process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean).flatMap(root => [
    join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
  ]),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/google-chrome'
].find(path => existsSync(path));

test('Mac 新建 Codex 会话直接使用本机 App Server，不等待桌面接口，也不在超时后重发', async () => {
  const params = { cwd: '/Users/test/项目', projectId: 'p', ephemeral: false, historyMode: 'paginated', model: 'test' };
  const calls = [];
  const desktop = { appRequester() { assert.fail('must not contact the desktop bridge'); } };
  const connect = work => work(async (method, input) => {
    calls.push([method, input]);
    if (method === 'thread/start') return { thread: { id: 'mac' } };
  });
  const options = { desktop, connect, creation: {}, params, name: '新会话', platform: 'darwin' };
  assert.equal(await startNamedCodexThread(options), 'mac');
  assert.deepEqual(calls, [['thread/start', params], ['thread/name/set', { threadId: 'mac', name: '新会话' }]]);
  const timeout = Object.assign(new Error('timeout'), { code: 'CODEX_TIMEOUT' });
  const unavailable = work => work(async method => { calls.push(method); throw timeout; });
  await assert.rejects(startNamedCodexThread({ ...options, creation: {}, connect: unavailable }), timeout);
  assert.deepEqual(calls.slice(2), ['thread/start']);
});

test('Codex 首次新建会话遇到旧版接口被拒时，在同一请求内转用 App Server 并保存名称', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const origin = 'https://morai.fixture/';
  await page.route(origin, route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }));
  await page.goto(origin);
  await page.evaluate(() => {
    window.calls = [];
    window.electronBridge = { sendMessageFromView({ request }) {
      window.calls.push(request.method);
      throw new Error('"mcp-request" is not implemented in Electron.');
    } };
  });
  const desktop = createCdpDesktop(origin, { connect: async () => browser, isPage: url => url === origin });
  const params = { cwd: '/Users/test/项目', projectId: 'p', ephemeral: false, historyMode: 'paginated' };
  const calls = [];
  const connect = work => work(async (method, input) => {
    calls.push([method, input]);
    if (method === 'thread/start') return { thread: { id: 'new' } };
  });
  const creation = {};
  const id = await startNamedCodexThread({ desktop, connect, creation, params, name: '新会话', platform: 'win32' });
  assert.equal(id, 'new');
  assert.deepEqual(calls, [['thread/start', params], ['thread/name/set', { threadId: 'new', name: '新会话' }]]);
  assert.equal(await desktop.appRequester(), undefined);
  assert.deepEqual(await page.evaluate(() => window.calls), ['thread/start']);
});

test('Codex 命名被旧版接口拒绝时复用已创建的编号，未确认或其他错误不重放写入', async () => {
  for (const failure of [
    { code: 'CDP_LEGACY_REQUEST_UNSUPPORTED' }, { uncertain: true }, { code: -32602 }
  ]) {
    const creation = {};
    const calls = [];
    const desktop = { async appRequester() {
      return async method => {
        calls.push(method);
        if (method === 'thread/start') return { thread: { id: 'original' } };
        throw Object.assign(new Error('rejected'), failure);
      };
    } };
    const connect = work => work(async (method, params) => calls.push([method, params]));
    const result = startNamedCodexThread({ desktop, connect, creation, params: {}, name: '标题', platform: 'win32' });
    const expected = ['thread/start', 'thread/name/set'];
    if (failure.code === 'CDP_LEGACY_REQUEST_UNSUPPORTED') {
      assert.equal(await result, 'original');
      expected.push(['thread/name/set', { threadId: 'original', name: '标题' }]);
    } else await assert.rejects(result, failure);
    assert.deepEqual(calls, expected);
  }
});

test('Codex 输入框仍在时识别遮挡弹窗，仅原页面、原按钮和有效授权可关闭', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const origin = 'https://morai.dialog/';
  const id = '0195f850-dd81-7292-a814-d06f58eeab05';
  await page.route(origin, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
    <main>
      <div data-request-input-activity-root><div data-above-composer-conversation-id="${id}"></div>Owner</div>
      <div data-codex-composer-root><div data-composer-input><textarea>草稿</textarea></div></div>
    </main>
    <dialog><h2>键盘快捷键</h2><p>press ctrl+s</p><button>关闭</button></dialog>
    <script>
      window.clicks = 0;
      window.modal = document.querySelector('dialog');
      modal.addEventListener('click', e => { if (e.target.tagName === 'BUTTON') { clicks++; modal.close(); } });
    </script>
  ` }));
  await page.goto(origin);
  const desktop = createCdpDesktop(origin, { connect: async () => browser, isPage: url => url === origin });
  const owner = {};
  const read = () => desktop.desktopPrompt(id, null, owner);
  const select = (prompt, automatic = false) => ({ operation: prompt.operation, version: prompt.version,
    buttonId: prompt.buttons[0].id, automatic });
  assert.ok((await desktop.snapshot(id)).canSend);
  await page.evaluate(() => modal.showModal());
  assert.equal((await desktop.snapshot(id)).desktopPrompt, true);
  const initial = await read();
  assert.equal(initial.kind, 'dialog');
  assert.equal(initial.auto, true);
  const local = await desktop.currentDialog(owner);
  assert.equal(local.threadId, id);
  assert.equal(local.operation, initial.operation);
  await assert.rejects(desktop.resolvePrompt(id, {}, select(initial), () => true), /变化/);
  await assert.rejects(desktop.resolvePrompt(id, owner, select(initial), () => false), /解锁/);
  await page.locator('dialog button').evaluate(button => button.replaceWith(button.cloneNode(true)));
  await assert.rejects(desktop.resolvePrompt(id, owner, select(initial, true), () => true), /变化/);
  const beforeSensitive = await read();
  await page.locator('dialog p').evaluate(p => p.textContent = '允许执行命令？private-key');
  await assert.rejects(desktop.resolvePrompt(id, owner, select(beforeSensitive), () => true), /变化/);
  const sensitive = await read();
  assert.equal(sensitive.buttons.length, 0);
  assert.doesNotMatch(JSON.stringify(sensitive), /private-key/);
  await page.evaluate(() => {
    modal.querySelector('p').textContent = '普通说明';
    modal.querySelector('h2').textContent = '其他提示';
  });
  const manual = await read();
  assert.equal(manual.auto, false);
  await assert.rejects(desktop.resolvePrompt(id, owner, select(manual, true), () => true), /变化/);
  assert.equal(await page.evaluate(() => clicks), 0);
  await desktop.resolvePrompt(id, owner, select(manual), () => true);
  assert.equal((await desktop.desktopPrompt(id, manual.operation, owner)).done, true);
  assert.equal((await desktop.currentDialog(owner)).done, true);
  assert.equal((await desktop.snapshot(id)).canSend, true);
  await page.evaluate(() => { modal.querySelector('h2').textContent = '键盘快捷键'; modal.showModal(); });
  const again = await read();
  await desktop.resolvePrompt(id, owner, select(again, true), () => true);
  assert.equal(await page.evaluate(() => clicks), 2);
  assert.equal(await page.locator('textarea').inputValue(), '草稿');
  await page.evaluate(() => { modal.querySelector('h2').textContent = '欢迎使用 Codex'; modal.showModal(); });
  assert.equal((await desktop.dialogTarget(id)).page, page);
  assert.equal(await desktop.dialogTarget('0195f850-dd81-7292-a814-d06f58eeab06'), undefined);
  const mirrored = await read();
  assert.equal(mirrored.auto, false);
  assert.equal(mirrored.buttons.length, 1);
  await assert.rejects(desktop.resolvePrompt(id, owner, select(mirrored, true), () => true), /变化/);
  await page.evaluate(() => modal.close());
  await page.evaluate(() => { modal.showModal(); modal.append(document.createElement('input')); });
  assert.deepEqual((await read()).buttons, []);
  await page.evaluate(() => {
    modal.querySelector('input').remove();
    document.querySelector('main').inert = true;
  });
  const hidden = await read();
  assert.equal(hidden.auto, false);
  await page.evaluate(() => document.querySelector('[data-above-composer-conversation-id]').setAttribute(
    'data-above-composer-conversation-id', '0195f850-dd81-7292-a814-d06f58eeab06'));
  await assert.rejects(desktop.resolvePrompt(id, owner, select(hidden), () => true), /变化/);
  assert.equal(await page.evaluate(() => clicks), 2);
});

test('Ultra confirmations stay actionable when the dialog hides the entire conversation', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const id = '0195f850-dd81-7292-a814-d06f58eeab05';
  const origin = 'https://morai.fixture/';
  await page.route(origin, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
    <main>
      <div data-request-input-activity-root><div data-above-composer-conversation-id="${id}"></div>Owner</div>
      <div data-codex-composer-root>
        <div data-composer-input><textarea></textarea></div>
        <button data-composer-navigation-target="permissions">完整访问权限</button>
        <button id="trigger" aria-controls="menu" data-composer-navigation-target="reasoning"
          data-selected-reasoning-effort="high"><span data-model-selection-label="gpt">GPT</span></button>
      </div>
      <div role="menu" id="menu" hidden>
        <div id="picker" data-model-picker-view="simple">
          <button data-model-picker-view-toggle onclick="picker.dataset.modelPickerView='advanced'">模型</button>
          <button role="menuitemradio" aria-checked="true" onclick="picker.dataset.modelPickerView='simple'">GPT</button>
          <div data-reasoning-slider data-model-picker-power-slider tabindex="0"><span role="slider" aria-valuenow="0" aria-valuemax="1">高</span></div>
        </div>
      </div>
    </main>
    <script>
      window.clicks = [];
      trigger.onclick = () => menu.hidden = false;
      document.onkeydown = event => { if (event.key === 'Escape') menu.hidden = true; };
      document.querySelector('[data-reasoning-slider]').onkeydown = () => {
        menu.hidden = true;
        if (window.noPrompt) { trigger.dataset.selectedReasoningEffort = 'ultra'; return; }
        const main = document.querySelector('main');
        main.inert = true;
        const dialog = document.createElement('dialog');
        dialog.innerHTML = '<h3>是否启用 Ultra 搭配完整访问权限？</h3>' +
          '<p>开启 Ultra 和完整访问权限后，Codex 可在未经询问的前提下，运行命令、联网检索、编辑电脑内任意路径文件，同时启用深度推理。你可切换至管控更严格的权限模式，或使用完整访问权限。</p>' +
          '<button aria-label="关闭"></button><button>使用完整访问权限</button><button>继续</button>';
        if (window.unknown) dialog.querySelector('p').textContent = '不同的风险说明';
        dialog.onclick = event => {
          clicks.push(event.target.textContent);
          trigger.dataset.selectedReasoningEffort = 'ultra';
          main.inert = false;
          dialog.remove();
        };
        document.body.append(dialog);
        dialog.showModal();
      };
    </script>` }));
  await page.goto(origin);
  const desktop = createCdpDesktop(origin, { connect: async () => browser, isPage: url => url === origin });
  const owner = {};
  const catalog = { models: [{ id: 'gpt', name: 'GPT', efforts: ['high', 'ultra'], speeds: [{ id: 'default' }] }] };
  const save = (autoUltra = false) => desktop.setModelSettings(id, { effort: 'ultra', confirmUltra: true, autoUltra },
    catalog, owner, () => true);
  const { operation } = await save();
  assert.ok(operation);
  assert.equal((await desktop.snapshot(id)).desktopPrompt, true);
  const prompt = await desktop.desktopPrompt(id, operation);
  assert.deepEqual(prompt.buttons.map(item => item.label), ['关闭', '使用完整访问权限', '继续']);
  const choice = { operation, version: prompt.version, buttonId: prompt.buttons[2].id };
  await assert.rejects(desktop.resolvePrompt(id, {}, choice, () => true), /弹窗/);
  await assert.rejects(desktop.resolvePrompt(id, owner, choice, () => false), /解锁/);
  await page.locator('dialog button').last().evaluate(node => node.replaceWith(node.cloneNode(true)));
  await assert.rejects(desktop.resolvePrompt(id, owner, choice, () => true), /变化/);
  const updated = await desktop.desktopPrompt(id, operation);
  const fresh = { operation, version: updated.version, buttonId: updated.buttons[2].id };
  await desktop.resolvePrompt(id, owner, fresh, () => true);
  await assert.rejects(desktop.resolvePrompt(id, owner, fresh, () => true), /处理|变化/);
  assert.equal((await desktop.desktopPrompt(id, operation)).matched, true);
  assert.equal((await desktop.snapshot(id)).effort, 'ultra');
  assert.deepEqual(await page.evaluate(() => clicks), ['继续']);
  await page.goto(origin);
  const auto = await save(true);
  assert.equal((await desktop.desktopPrompt(id, auto.operation)).matched, true);
  assert.deepEqual(await page.evaluate(() => clicks), ['使用完整访问权限']);
  await page.goto(origin);
  await page.evaluate(() => { window.unknown = true; });
  const changed = await save(true);
  assert.deepEqual(await page.evaluate(() => clicks), []);
  await page.locator('dialog button').last().click();
  assert.equal((await desktop.desktopPrompt(id, changed.operation)).matched, true);
  await page.goto(origin);
  await page.evaluate(() => { window.noPrompt = true; });
  assert.equal((await save()).effort, 'ultra');
});

test('CDP uses the native sidebar rename action and verifies the updated title', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const origin = 'https://morai.fixture/';
  const id = '0195f850-dd81-7292-a814-d06f58eeab05';
  await page.route(origin, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
    <nav data-sidebar-navigation-root>
      <div id="row" data-app-action-sidebar-thread-row data-app-action-sidebar-thread-id="local:${id}"
        data-app-action-sidebar-thread-host-id="local" data-app-action-sidebar-thread-kind="local"
        data-app-action-sidebar-thread-title="旧名称" data-app-action-sidebar-thread-selected="true">
        <button data-interactive-row-button>旧名称</button>
        <button aria-haspopup="menu" aria-controls="options" onclick="options.hidden=false">更多</button>
      </div>
    </nav>
    <textarea id="draft">用户正在输入</textarea>
    <div id="options" role="menu" hidden>
      <button role="menuitem" onclick="options.hidden=true; renameBox.showModal()">重命名</button>
    </div>
    <dialog id="renameBox"><h2>重命名会话</h2><input id="newName" value="旧名称">
      <button onclick="row.setAttribute('data-app-action-sidebar-thread-title', newName.value); renameBox.close()">保存</button>
    </dialog>` }));
  await page.goto(origin);
  const desktop = createCdpDesktop(origin, { connect: async () => browser, isPage: url => url === origin });
  assert.equal(await desktop.renameVisibleThread(id, '同步后的名称'), true);
  assert.equal((await desktop.snapshot(id)).title, '同步后的名称');
  // A user-supplied name visible only in the renderer must veto RPC fallback.
  assert.equal(await desktop.renameVisibleThread(id, '自动标题', name => name === '新会话'), null);
  assert.equal(await page.locator('#options').isVisible(), false);
  await page.evaluate(() => row.setAttribute('data-app-action-sidebar-thread-title', '新会话'));
  await page.locator('#draft').focus();
  assert.equal(await desktop.renameVisibleThread(id, '自动标题', name => name === '新会话'), false);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'draft');
  await page.locator('#draft').blur();
  // The edit field still has the newer manual name.
  assert.equal(await desktop.renameVisibleThread(id, '自动标题', name => name === '新会话'), null);
  await page.locator('#renameBox').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#newName').inputValue(), '同步后的名称');
  await page.evaluate(() => {
    newName.value = '新会话';
    // Reproduce Chromium's stale activeElement after Escape, even on slower runs.
    Object.defineProperty(document, 'activeElement', { configurable: true, value: newName });
    document.addEventListener('focusin', () => { delete document.activeElement; }, { once: true });
  });
  assert.equal(await desktop.renameVisibleThread(id, '自动标题', name => name === '新会话'), true);
  assert.equal((await desktop.snapshot(id)).title, '自动标题');
  assert.equal(await page.locator('#draft').inputValue(), '用户正在输入');
});

test('桌面窗口无法等待动画稳定或模型列表超时时，仍能核对和切换模型、强度与速度', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const id = '0195f850-dd81-7292-a814-d06f58eeab05';
  const origin = 'https://model-picker.fixture/';
  await page.route(origin, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
    <style>
      @keyframes moving { to { transform: translateX(80px); } }
      #trigger { animation: moving 1s linear infinite alternate; }
      [data-model-picker-view="simple"] #list, [data-model-picker-view="advanced"] #simple { display:none; }
    </style>
    <main>
      <div data-request-input-activity-root><div data-above-composer-conversation-id="${id}"></div>Owner</div>
      <div data-codex-composer-root>
        <div data-composer-input><textarea></textarea></div>
        <button id="trigger" aria-controls="menu" data-composer-navigation-target="reasoning"
          data-selected-reasoning-effort="low"><span id="nameTag" data-model-selection-label="one">One</span>
          <svg width="12" height="12"></svg></button>
      </div>
      <div role="menu" id="menu" hidden>
        <div id="picker" data-model-picker-view="simple">
          <div id="simple">
            <button data-model-picker-view-toggle onclick="picker.dataset.modelPickerView='advanced'">选择模型</button>
            <div role="menuitemcheckbox" aria-label="快速" aria-checked="false" id="speed">用量更多</div>
            <div role="menuitemcheckbox" data-reasoning-slider aria-label="Persistent">Persistent</div>
            <div data-reasoning-slider data-model-picker-power-slider tabindex="0" id="power">
              <span role="slider" aria-valuenow="0" aria-valuemax="2" id="marker">强度</span>
              <span data-selected="true"></span><span data-selected="false"></span>
              <span data-selected="false" data-locked="true"></span>
            </div>
          </div>
          <div id="list">
            <button role="menuitemradio" aria-checked="true">One</button>
            <button role="menuitemradio" aria-checked="false">Two</button>
            <button role="menuitemradio" aria-checked="false" data-disabled>Locked</button>
          </div>
        </div>
      </div>
    </main>
    <script>
      trigger.onclick = () => menu.hidden = false;
      document.onkeydown = event => { if (event.key === 'Escape') menu.hidden = true; };
      const efforts = ['low', 'max', 'ultra'];
      power.__reactFiber$fixture = { memoizedProps: {
        powerSelections: efforts.map(effort => ({ id: 'one:' + effort })),
        modelListConfig: { options: [{ id: 'one' }, { id: 'two' }, { id: 'locked', isLocked: true }] }
      } };
      for (const button of list.children) button.onclick = () => {
        for (const item of list.children) item.setAttribute('aria-checked', String(item === button));
        nameTag.dataset.modelSelectionLabel = button.textContent.toLowerCase();
        picker.dataset.modelPickerView = 'simple';
      };
      speed.onclick = () => {
        const fast = speed.getAttribute('aria-checked') !== 'true';
        speed.setAttribute('aria-checked', String(fast));
        trigger.querySelector('svg').setAttribute('class', fast ? 'ModelPickerTriggerInlineModeIcon' : '');
      };
      power.onkeydown = e => {
        const next = Number(marker.getAttribute('aria-valuenow')) + (e.key === 'ArrowRight' ? 1 : -1);
        marker.setAttribute('aria-valuenow', String(next));
        trigger.dataset.selectedReasoningEffort = efforts[next];
      };
    </script>` }));
  await page.goto(origin);
  const desktop = createCdpDesktop(origin, { connect: async () => browser, isPage: url => url === origin });
  const cold = { models: [], fallback: true };
  const catalog = { fallback: true, models: ['one', 'two', 'locked', 'missing'].map(id => ({
    id, name: id, efforts: ['low', 'max', 'ultra'], speeds: [{ id: 'default' }, { id: 'priority' }]
  })) };
  const first = await desktop.modelSettings(id, cold);
  assert.deepEqual(first.models.map(m => m.id), ['one', 'two']);
  assert.deepEqual(first.models[0].efforts, ['low', 'max']);
  assert.deepEqual(first.models[0].speeds.map(s => s.id), ['default', 'priority']);
  const next = { model: 'two', effort: 'max', serviceTier: 'priority' };
  await desktop.setModelSettings(id, next, catalog);
  const { current, models } = await desktop.modelSettings(id, catalog);
  assert.deepEqual(models.map(m => m.id), ['one', 'two']);
  for (const [key, value] of Object.entries(next)) assert.equal(current[key], value);
  await assert.rejects(desktop.setModelSettings(id, { model: 'locked' }, catalog), /未提供此模型/);
  await assert.rejects(desktop.setModelSettings(id, { effort: 'ultra' }, catalog), /不支持该推理强度/);
  await page.locator('#speed').evaluate(node => node.setAttribute('aria-label', 'Fast'));
  await desktop.setModelSettings(id, { effort: 'low', serviceTier: 'default' }, cold);
  assert.equal((await desktop.modelSettings(id, cold)).current.serviceTier, 'default');
  assert.equal(await page.locator('#menu').isHidden(), true);
});

test('desktop effort options take precedence over the full model catalog', () => {
  const model = { efforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] };
  const panel = { slider: { index: 0, max: 2, options: ['xhigh', 'max', 'ultra'] } };
  assert.deepEqual(effortOrder(model, panel), ['xhigh', 'max', 'ultra']);
  assert.deepEqual(effortOrder(model), ['low', 'medium', 'high', 'xhigh', 'ultra']);
  assert.deepEqual(effortOrder(model, { slider: { index: 0, max: 2, options: ['xhigh', 'max', 'plus'] } }), ['xhigh', 'max', 'plus']);
});

test('Codex 切换只使用本地会话的主入口并确认最终会话编号', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const first = '0195f850-dd81-7292-a814-d06f58eeab05';
  const target = '0195f850-dd81-7292-a814-d06f58eeab06';
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const origin = 'https://switch.fixture/';
  const row = (id, attributes = 'role="button"') => `
    <div data-app-action-sidebar-thread-row data-app-action-sidebar-thread-id="local:${id}"
      data-app-action-sidebar-thread-host-id="local" data-app-action-sidebar-thread-kind="local"
      data-app-action-sidebar-thread-selected="${id === first}" data-app-action-sidebar-thread-title="同名会话"
      ${attributes}><span>同名会话</span><button>固定</button><button>归档</button></div>`;
  await page.route(origin, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
    <nav data-sidebar-navigation-root>${row(first)}${row(target)}</nav>
    <main data-request-input-activity-root>
      <div data-above-composer-conversation-id="${first}" hidden></div>
      <div data-thread-opening-skeleton hidden>加载中</div>
      <div data-local-conversation-final-assistant>测试回复</div>
      <div data-codex-composer-root><div data-composer-input><textarea></textarea></div></div>
    </main>` }));
  const desktop = createCdpDesktop('fixture', { connect: async () => browser, isPage: url => url === origin });
  async function reset() {
    await page.goto(origin);
    await page.evaluate(() => {
      window.actions = [];
      window.reads = 0;
      const message = document.querySelector('[data-local-conversation-final-assistant]');
      Object.defineProperty(message, 'innerText', { get() { window.reads++; return message.textContent; } });
      const rows = [...document.querySelector('nav').children];
      window.display = id => {
        rows.forEach(row => row.setAttribute('data-app-action-sidebar-thread-selected',
          String(row.getAttribute('data-app-action-sidebar-thread-id') === 'local:' + id)));
        document.querySelector('[data-above-composer-conversation-id]').setAttribute('data-above-composer-conversation-id', id);
      };
      rows[1].onclick = event => {
        window.actions.push(event.target.tagName);
        if (event.target.tagName === 'BUTTON' || window.ignore) return;
        window.display(rows[1].getAttribute('data-app-action-sidebar-thread-id').slice(6));
      };
    });
  }
  const destination = page.locator('nav > div').last();
  const actions = () => page.evaluate(() => window.actions);
  const openMissing = id => page.evaluate(id => { window.actions.push('native'); window.display(id); }, id);
  await t.test('整行按钮避开固定和归档，列表和未命中的订阅不读取消息', async () => {
    await reset();
    assert.equal((await desktop.index()).threads.length, 2);
    assert.equal(await desktop.activeThreadId(), first);
    assert.equal(await desktop.snapshot(target), undefined);
    await desktop.open(target, { openMissing });
    await desktop.open(target, { openMissing });
    assert.deepEqual(await actions(), ['DIV']);
    assert.equal(await page.evaluate(() => window.reads), 0);
    assert.equal((await desktop.snapshot(target)).items[0].text, '测试回复');
    assert.ok(await page.evaluate(() => window.reads));
  });
  await t.test('新会话仍用 client-new-thread 临时键时用同一行的稳定编号定位', async () => {
    await reset();
    const temp = 'f4d1833b-b80b-4a28-a393-88175e1edb8f';
    await destination.evaluate((row, { temp, target }) => {
      row.setAttribute('data-app-action-sidebar-thread-id', 'local:client-new-thread:' + temp);
      row.setAttribute('data-sidebar-archive-thread-id', target);
      row.setAttribute('data-sidebar-thread-actions-disabled', 'false');
      row.onclick = event => {
        window.actions.push(event.target.tagName);
        if (event.target !== row) return;
        row.previousElementSibling.setAttribute('data-app-action-sidebar-thread-selected', 'false');
        row.setAttribute('data-app-action-sidebar-thread-selected', 'true');
        document.querySelector('[data-above-composer-conversation-id]').setAttribute('data-above-composer-conversation-id', target);
      };
    }, { temp, target });
    assert.deepEqual((await desktop.index()).threads.map(item => item.id), [first, target]);
    await assert.rejects(desktop.open(temp), { code: 'THREAD_NOT_VISIBLE' });
    await desktop.open(target, { openMissing });
    assert.equal(await desktop.activeThreadId(), target);
    assert.equal((await desktop.snapshot(target)).title, '同名会话');
    assert.deepEqual(await actions(), ['DIV']);
    await page.evaluate(first => {
      document.querySelector('[data-above-composer-conversation-id]').setAttribute('data-above-composer-conversation-id', first);
    }, first);
    assert.equal(await desktop.snapshot(first), undefined);
    assert.equal(await desktop.snapshot(target), undefined);
  });
  await t.test('临时键不能从非本机、损坏数据或子按钮推断编号', async () => {
    for (const issue of ['host', 'kind', 'temporary', 'child', 'namespace']) {
      await reset();
      await destination.evaluate((row, { issue, target }) => {
        const temp = issue === 'temporary' ? 'unknown' : 'f4d1833b-b80b-4a28-a393-88175e1edb8f';
        const prefix = issue === 'namespace' ? 'remote:' : 'local:';
        row.setAttribute('data-app-action-sidebar-thread-id', prefix + 'client-new-thread:' + temp);
        if (issue === 'host') row.setAttribute('data-app-action-sidebar-thread-host-id', 'remote');
        if (issue === 'kind') row.setAttribute('data-app-action-sidebar-thread-kind', 'remote');
        (issue === 'child' ? row.lastElementChild : row).setAttribute('data-sidebar-archive-thread-id', target);
      }, { issue, target });
      await assert.rejects(desktop.open(target), { code: 'THREAD_NOT_VISIBLE' });
      assert.deepEqual(await actions(), []);
    }
  });
  await t.test('点击后处于加载状态时等待完成，不重复唤起桌面', async () => {
    await reset();
    await destination.evaluate(row => row.addEventListener('click', () => {
      const loader = document.querySelector('[data-thread-opening-skeleton]');
      loader.hidden = false;
      setTimeout(() => { loader.hidden = true; }, 400);
    }));
    await desktop.open(target, { openMissing });
    assert.deepEqual(await actions(), ['DIV']);
    assert.ok(await desktop.snapshot(target));
  });
  await t.test('侧栏已选中但编辑区仍属于旧会话时，等待身份一致再返回', async () => {
    await reset();
    await page.evaluate(target => {
      for (const row of document.querySelector('nav').children) {
        row.setAttribute('data-app-action-sidebar-thread-selected', String(row === row.parentNode.lastElementChild));
      }
      setTimeout(() => window.display(target), 180);
    }, target);
    await desktop.open(target, { openMissing });
    assert.deepEqual(await actions(), []);
    assert.ok(await desktop.snapshot(target));
  });
  await t.test('匹配同一编号的原生链接，不点击同名的其他入口', async () => {
    await reset();
    await destination.evaluate((row, { first, target }) => {
      row.removeAttribute('role');
      row.innerHTML = '<a href="codex://threads/' + first + '">同名会话</a>' +
        '<a href="codex://threads/' + target + '">同名会话</a>';
      row.addEventListener('click', event => {
        event.preventDefault();
        window.actions.push(event.target.getAttribute('href'));
      });
    }, { first, target });
    await desktop.open(target, { openMissing });
    assert.deepEqual(await actions(), ['A', 'codex://threads/' + target]);
  });
  await t.test('侧栏折叠、入口失效或点击无响应时按编号补开一次', async () => {
    for (const kind of ['collapsed', 'missing', 'disabled', 'ignored']) {
      await reset();
      await destination.evaluate((row, kind) => {
        if (kind === 'collapsed') row.hidden = true;
        if (kind === 'missing') row.removeAttribute('role');
        if (kind === 'disabled') row.setAttribute('aria-disabled', 'true');
        if (kind === 'ignored') window.ignore = true;
      }, kind);
      if (kind !== 'ignored') await assert.rejects(desktop.open(target), { code: 'THREAD_NOT_VISIBLE' });
      await desktop.open(target, { openMissing });
      assert.equal(await desktop.activeThreadId(), target);
      assert.deepEqual(await actions(), kind === 'ignored' ? ['DIV', 'native'] : ['native']);
    }
  });
  await t.test('取消、弹窗和多窗口歧义均不触发补开', async () => {
    await reset();
    await page.evaluate(() => { window.ignore = true; });
    let current = true;
    const switching = desktop.open(target, { stillCurrent: () => current, openMissing });
    await page.waitForFunction(() => window.actions.length);
    current = false;
    await switching;
    assert.deepEqual(await actions(), ['DIV']);
    await reset();
    await page.evaluate(() => document.body.insertAdjacentHTML('afterbegin', '<dialog open>确认操作</dialog>'));
    await assert.rejects(desktop.open(target, { openMissing }), /弹窗/);
    await page.locator('dialog').evaluate(node => node.remove());
    const second = await browser.newPage();
    await second.route(origin, route => route.fulfill({ contentType: 'text/html',
      body: `<nav data-sidebar-navigation-root>${row(target)}</nav>` }));
    await second.goto(origin);
    await assert.rejects(desktop.open(target, { openMissing }), /唯一/);
    assert.deepEqual(await actions(), []);
    await second.close();
  });
  await t.test('排除远程行、右侧面板和指向其他会话的链接', async () => {
    await reset();
    await destination.evaluate((row, first) => {
      const remote = row.cloneNode(true);
      remote.setAttribute('data-app-action-sidebar-thread-host-id', 'remote');
      const side = row.cloneNode(true);
      side.setAttribute('data-app-shell-focus-area', 'right-panel');
      row.before(remote, side);
      row.removeAttribute('role');
      row.innerHTML = '<a href="codex://threads/' + first + '" data-interactive-row-link>同名会话</a>';
    }, first);
    await assert.rejects(desktop.open(target), { code: 'THREAD_NOT_VISIBLE' });
    await assert.rejects(desktop.open('invalid', { openMissing }), { status: 400 });
    assert.deepEqual(await actions(), []);
  });
});

test('安卓重新打开会立即替换旧连接，迟到的断开、心跳和重新订阅不能挤掉新页面', () => {
  const clients = createCodexWindowClients();
  const phone = 'relay:paired/mobile', other = 'relay:other/mobile', window = {};
  const watch = (key, thread, stream) => {
    const response = new EventEmitter();
    clients.watch(key, thread, response, { stream, platform: 'android', via: 'relay', device: '同名手机' });
    return response;
  };
  const old = watch(phone, 'a', 's1');
  const first = clients.bind('a', window);
  assert(clients.presence(phone, 'a', { stream: 's1', state: 'background', seq: 1 }));
  assert(!clients.inUse('a', phone));
  assert(clients.inUse('a', other));
  const current = watch(phone, 'a', 's2');
  assert.equal(clients.size, 1);
  const report = clients.bind('a', window);
  assert.equal(report.length, 1);
  assert.equal(report[0].tag, first[0].tag);
  old.emit('close');
  assert.equal(clients.presence(phone, 'a', { stream: 's1', state: 'offline', seq: 2 }), false);
  assert(clients.watching(phone, 'a'));
  current.emit('close');
  const next = watch(phone, 'b', 's3');
  watch(phone, 'a', 's2');
  assert.equal(clients.inUse('a'), false);
  assert(clients.watching(phone, 'b'));
  watch(phone, 'b', 's3');
  next.emit('close');
  assert(clients.presence(phone, 'b', { stream: 's3', state: 'online', seq: 1 }));
  watch(other, 'b', 's3');
  assert.equal(clients.viewers('b'), 2);
  assert(clients.inUse('b', phone));
});

test('Codex 端口记录按流续期，后台超时、切换和迟到的心跳不会占住旧窗口', () => {
  let time = 1;
  const clients = createCodexWindowClients({ now: () => time });
  const web = 'direct:host:8787/private-token', phone = 'relay:private-device/private-token';
  const first = {}, second = {};
  const old = new EventEmitter(), current = new EventEmitter(), app = new EventEmitter();
  clients.watch(web, 'a', old, { stream: 'first', port: 8787, via: 'direct', platform: 'desktop-web' });
  clients.watch(phone, 'a', app, { stream: 'mobile', port: 8888, via: 'relay', device: '手机', platform: 'android' });
  const report = clients.bind('a', first);
  assert.equal(report.length, 2);
  assert.equal(report[0].port, 8888);
  assert.equal(report[1].port, 8787);
  assert.ok(!JSON.stringify(report).includes('private'));
  assert.equal(clients.owner('a'), undefined);
  assert.equal(clients.viewers('a'), 2);
  const beat = (client, stream, seq, state, id = 'a') => clients.presence(client, id, { stream, seq, state });
  assert.equal(beat(web, 'mobile', 1, 'offline'), false);
  assert.equal(beat(web, 'first', 1, 'background'), true);
  time += 74999;
  assert.equal(beat(phone, 'mobile', 2, 'online'), true);
  assert.equal(beat(phone, 'mobile', 1, 'offline'), false);
  assert.equal(clients.size, 2);
  time++;
  assert.equal(clients.size, 1);
  assert.equal(clients.owner('a'), phone);
  assert.equal(clients.watching(web, 'a'), false);
  assert.equal(clients.bind('a', first)[1].state, 'inactive');
  assert.equal(beat(web, 'first', 2, 'online'), true);
  clients.watch(web, 'b', current, { stream: 'next' });
  old.emit('close');
  assert.equal(beat(web, 'first', 3, 'offline', 'b'), false);
  assert.equal(beat(web, 'next', 4, 'online'), false);
  assert.equal(clients.watching(web, 'b'), true);
  assert.equal(clients.bind('b', second)[0].tag, report[1].tag);
  assert.equal(clients.bind('a', first)[1].state, 'switched');
  assert.equal(beat(phone, 'mobile', 3, 'offline'), true);
  assert.equal(clients.inUse('a'), false);
  assert.equal(clients.bind('a', first)[0].state, 'offline');
  assert.equal(beat(web, 'next', 3, 'inactive', 'b'), true);
  assert.equal(clients.count('new'), 1);
  clients.watch(undefined, 'legacy', app);
  time += 120000;
  assert.equal(clients.viewers('legacy'), 1);
  app.emit('close');
  assert.equal(clients.size, 0);
});

// The fixture uses HTTPS. Only substitute the Electron location for the
// app-specific reader, leaving Playwright's actual controls intact.
function mockDesktopLocation(page) {
  for (const key of ['evaluate', 'evaluateHandle']) {
    const evaluate = page[key].bind(page);
    page[key] = (fn, arg) => fn.name === 'inspect' ? evaluate(({ code, arg }) =>
      Function('location', 'arg', 'return (' + code + ')(arg)')({ protocol: 'app:', hostname: '-' }, arg),
    { code: fn.toString(), arg }) : evaluate(fn, arg);
  }
}

test('桌面即时模式操作正确的滑块，切回 Work 恢复原档并使旧发送确认失效', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  mockDesktopLocation(page);
  await page.setContent(`<nav data-sidebar-navigation-root><button aria-label="切换模式，当前模式：ChatGPT">ChatGPT</button></nav>
    <div data-app-shell-active-page="false"><button data-selected-reasoning-effort="ultra">隐藏的 Codex</button></div>
    <main data-merged-composer-mode="work"><form data-thread-find-composer>
      <div data-composer-input><div role="textbox" contenteditable="true" aria-label="询问 ChatGPT"></div></div>
      <button type="button" aria-expanded="false" aria-controls="picker" aria-label="选择 ChatGPT 模型"
        data-selected-reasoning-effort="medium">Astra 中</button></form></main>
    <div id="picker" role="menu" hidden><div data-merged-picker="true" data-model-picker-view="simple">
      <div role="menuitem" tabindex="0" data-reasoning-slider="true">
        <span role="slider" aria-valuemin="0" aria-valuemax="2" aria-valuenow="2">强度</span>
        <span data-selected="true"></span><span data-selected="true"></span><span data-selected="true"></span>
      </div></div></div>`);
  await page.evaluate(() => {
    const button = document.querySelector('form button');
    const menu = document.querySelector('#picker');
    const slider = menu.querySelector('[role=slider]');
    button.onclick = () => {
      menu.hidden = false;
      button.setAttribute('aria-expanded', 'true');
    };
    menu.onkeydown = event => {
      const index = Number(slider.getAttribute('aria-valuenow'));
      if (event.key === 'Escape') {
        menu.hidden = true;
        button.setAttribute('aria-expanded', 'false');
        button.textContent = ['即时', 'Sol 中', 'Astra 中'][index];
        document.querySelector('main').setAttribute('data-merged-composer-mode', index ? 'work' : 'chat');
      } else {
        const next = index + (event.key === 'ArrowLeft' ? -1 : 1);
        slider.setAttribute('aria-valuenow', String(next));
        button.setAttribute('data-selected-reasoning-effort', next ? 'medium' : 'none');
      }
    };
  });
  const bridge = createDesktopChatgpt({ pages: async () => [page] });
  await page.locator('[role=textbox]').evaluate(n => {
    n.innerHTML = '<p><span data-cumberbatch inert contenteditable="false">按 Tab 补全</span></p>';
  });
  const old = await bridge.prepare(undefined, 'mobile');
  assert.equal(old.chatMode, 'work');
  await assert.rejects(bridge.selectMode(undefined, 'unknown'), { status: 400 });
  const instant = await bridge.selectMode(undefined, 'instant');
  assert.equal(instant.mode, 'chat');
  assert.equal(instant.chatMode, 'instant');
  assert.equal(instant.model, '即时');
  const ticket = await bridge.prepare(undefined, 'mobile');
  assert.equal(ticket.effort, 'none');
  const work = await bridge.selectMode(undefined, 'work');
  assert.equal(work.mode, 'work');
  assert.equal(work.model, 'Astra 中');
  await assert.rejects(bridge.create('过期确认', [], ticket.token, 'mobile'), /重新核对/);
  await page.locator('[role=textbox]').fill('电脑草稿');
  assert.equal((await bridge.selectMode(undefined, 'instant')).chatMode, 'instant');
  assert.equal(await page.locator('[role=textbox]').innerText(), '电脑草稿');
  await assert.rejects(bridge.prepare(undefined, 'mobile'), /草稿/);
  assert.equal((await bridge.selectMode(undefined, 'work')).chatMode, 'work');
  await page.locator('[role=textbox]').fill('');
  await page.locator('[data-selected]').nth(1).evaluate(n => n.setAttribute('data-locked', 'true'));
  await assert.rejects(bridge.selectMode(undefined, 'instant'), /没有可用的 Instant/);
  assert.equal(await page.locator('#picker').isHidden(), true);
  assert.equal((await bridge.list()).home.model, 'Astra 中');
});

test('桌面 Instant 首次说明遮挡侧栏，发送后本地正文与远端行使用不同编号，保留同窗切回 Codex', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  mockDesktopLocation(page);
  const id = '0195f850-dd81-7292-a814-d06f58eeab05';
  const other = '0195f850-dd81-7292-a814-d06f58eeab06';
  const local = 'local-chatgpt:0195f850-dd81-7292-a814-d06f58eeab07';
  await page.setContent(`<nav data-sidebar-navigation-root><button aria-label="切换模式，当前模式：Codex">模式</button>
    <button role="menuitem" hidden>ChatGPT</button></nav>
    <main data-request-input-activity-root hidden><form data-chatgpt-composer>
      <div data-composer-input><div contenteditable="true" role="textbox" aria-label="询问 ChatGPT"></div></div>
      <button type="button" data-selected-reasoning-effort="none">即时</button>
      <button type="submit" aria-label="发送">发送</button></form></main>`);
  await page.evaluate(({ id, other, local }) => {
    const nav = document.querySelector('nav');
    const [mode, option] = nav.children;
    const main = document.querySelector('main');
    const form = main.querySelector('form');
    window.sent = [];
    window.reopens = 0;
    nav.insertAdjacentHTML('beforeend', `<div role="button" data-sidebar-archive-chatgpt-id="${other}" aria-label="同名" aria-current="page">同名</div>`);
    mode.onclick = () => { option.hidden = false; };
    option.onclick = () => {
      const chat = option.textContent === 'ChatGPT';
      mode.setAttribute('aria-label', '切换模式，当前模式：' + option.textContent);
      option.hidden = true;
      option.textContent = chat ? 'Codex' : 'ChatGPT';
      main.hidden = !chat;
      if (!chat) return;
      setTimeout(() => {
        nav.inert = main.inert = true;
        const intro = document.createElement('div');
        intro.setAttribute('role', 'dialog');
        intro.innerHTML = '<h2>ChatGPT 模式使用说明</h2><button aria-label="关闭">×</button><button>我知道了</button>';
        intro.lastChild.onclick = () => { nav.inert = main.inert = false; intro.remove(); };
        document.body.append(intro);
      }, 50);
    };
    form.onsubmit = e => {
      e.preventDefault();
      const editor = form.querySelector('[role=textbox]');
      window.sent.push(editor.innerText);
      editor.textContent = '';
      form.insertAdjacentHTML('afterbegin', `<div hidden data-above-composer-conversation-id="chatgpt:${local}"></div>`);
      main.insertAdjacentHTML('afterbegin', `<div data-thread-find-target="conversation" data-chatgpt-conversation-selection-target="${local}">
        <div data-turn-key="t"><div data-user-message-bubble>示例</div>
        <div data-local-conversation-final-assistant><p data-response-body>收到</p></div></div></div>`);
      nav.insertAdjacentHTML('beforeend', '<div role="button" data-sidebar-archive-chatgpt-id="11111111-2222-3333-4444-555555555558" aria-label="同名">同名</div>');
      setTimeout(() => {
        nav.querySelector('[aria-current]').removeAttribute('aria-current');
        nav.insertAdjacentHTML('beforeend', `<div role="button" data-sidebar-archive-chatgpt-id="${id}" aria-label="同名" aria-current="page">同名</div>`);
        nav.lastChild.onclick = () => { window.reopens++; };
      }, 430);
    };
  }, { id, other, local });
  const parent = createDesktopChatgpt({ bindings: { check(p) { assert.equal(p, page); } } });
  const bridge = parent.forBinding({ page, id: 'terminal', client: 'instant', single: true });
  assert.equal(await parent.switchClient(page, 'instant', () => {}), 'dialog');
  const exchange = createDesktopDialogs();
  const sync = input => exchange({ input, owner: 'phone', authorized: () => true, resolve: async () => ({ page, threadId: '' }) });
  const { frame, open } = await sync({});
  assert.equal(open, true);
  const point = await page.getByText('我知道了').evaluate(el => {
    const r = el.getBoundingClientRect(), p = el.closest('[role=dialog]').getBoundingClientRect();
    return { x: (r.x + r.width / 2 - p.x) / p.width, y: (r.y + r.height / 2 - p.y) / p.height };
  });
  await sync({ frame, action: { kind: 'tap', ...point } });
  assert.equal(await page.getByRole('dialog').count(), 0);
  const box = page.locator('[role=textbox]');
  await page.locator('[aria-current]').evaluate(n => n.removeAttribute('aria-current'));
  await box.fill('桌面带入的消息');
  await parent.initialize(page, 'instant', () => {});
  assert.equal((await parent.restartState(page)).draft, true);
  assert.equal((await parent.describe(page)).navigable, true);
  const stale = await bridge.draft();
  assert.equal(stale.text, '桌面带入的消息');
  await box.fill('新草稿');
  await assert.rejects(bridge.prepare(undefined, 'phone', stale.token), /草稿已变化/);
  const ticket = await bridge.prepare(undefined, 'phone', (await bridge.draft()).token);
  await page.locator('[data-sidebar-archive-chatgpt-id]').first().evaluate(n => n.setAttribute('aria-current', 'page'));
  assert.deepEqual(await bridge.create('示例', [], ticket.token, 'phone'), { id });
  assert.equal((await bridge.list()).desktopThreadId, id);
  assert.deepEqual((await bridge.read(id, true)).messages.map(m => m.text), ['示例', '收到']);
  assert.equal((await bridge.read(id)).ready, true);
  assert.equal(await page.evaluate(() => window.reopens), 0);
  const follow = await bridge.prepare(id, 'phone');
  await page.evaluate(() => {
    const [old, , active] = document.querySelectorAll('[data-sidebar-archive-chatgpt-id]');
    active.removeAttribute('aria-current');
    old.setAttribute('aria-current', 'page');
  });
  await assert.rejects(bridge.send(id, '不应发送', [], follow.token, 'phone'), /重新核对/);
  await assert.rejects(bridge.read(other), { status: 404 });
  assert.deepEqual(await page.evaluate(() => window.sent), ['示例']);
  await page.locator('[aria-current]').evaluate(n => n.removeAttribute('aria-current'));
  await page.locator('[role=textbox]').fill('保留');
  assert.equal(await bridge.draft(id), undefined);
  await page.locator('[data-sidebar-archive-chatgpt-id="' + id + '"]').evaluate(n => n.setAttribute('aria-current', 'page'));
  assert.equal((await bridge.draft(id)).text, '保留');
  assert.equal(await bridge.draft(other), undefined);
  await page.locator('[aria-current]').evaluate(n => n.removeAttribute('aria-current'));
  await parent.switchClient(page, 'codex', () => {});
  assert.equal(await box.textContent(), '保留');
  assert.match(await page.locator('nav button').first().getAttribute('aria-label'), /Codex$/);
});

test('首次说明晚于输入框出现时保留原弹窗，处理后可以继续发送', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  mockDesktopLocation(page);
  await page.setContent(`<nav data-sidebar-navigation-root><button aria-label="Switch mode Codex">Menu</button>
    <button role="menuitem" hidden>ChatGPT</button></nav>
    <form data-chatgpt-composer hidden><div data-composer-input><div role="textbox" aria-label="Ask ChatGPT" contenteditable="true"></div></div>
    <button data-selected-reasoning-effort="none">Instant</button></form>
    <dialog><h2>Welcome to ChatGPT</h2><button>Got it</button></dialog>`);
  await page.evaluate(() => {
    const nav = document.querySelector('nav');
    const [menu, item] = nav.children;
    const panel = document.querySelector('dialog');
    menu.onclick = () => { item.hidden = false; };
    item.onclick = () => {
      menu.setAttribute('aria-label', 'Switch mode ChatGPT');
      item.hidden = true;
      document.querySelector('form').hidden = false;
    };
    window.showIntro = () => { nav.inert = true; panel.showModal(); };
    panel.querySelector('button').onclick = () => { panel.close(); nav.inert = false; };
  });
  const manager = createDesktopChatgpt({ bindings: { check() {} } });
  await manager.switchClient(page, 'instant', () => {});
  const bound = manager.forBinding({ id: 'phone', page, client: 'instant', single: true });
  await page.evaluate(() => window.showIntro());
  await assert.rejects(bound.prepare(undefined, 'phone'), { status: 409 });
  assert.equal(await page.locator('dialog').isVisible(), true);
  await page.getByText('Got it').click();
  assert.equal((await bound.prepare(undefined, 'phone')).chatMode, 'instant');
  assert.equal(await page.locator('dialog').isVisible(), false);
  await page.evaluate(() => window.showIntro());
  await assert.rejects(bound.prepare(undefined, 'phone'), { status: 409 });
  assert.equal(await page.locator('dialog').isVisible(), true);
});

test('桌面切换保留审批、隐私、表单、其他选择和未知提示，不处理非目标窗口', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  mockDesktopLocation(page);
  const other = await browser.newPage();
  mockDesktopLocation(other);
  await other.setContent('<div role="dialog"><h2>欢迎使用 ChatGPT</h2><button onclick="this.remove()">知道了</button></div>');
  const bridge = createDesktopChatgpt({ pages: async () => [page, other] });
  for (const content of ['<h2>欢迎使用 ChatGPT</h2>请确认隐私条款', '<h2>其他公告</h2>',
    '<h2>ChatGPT 使用说明</h2><input>', '<h2>欢迎使用 ChatGPT</h2><button>其他选择</button>',
    '<h2>欢迎使用 ChatGPT</h2><div data-codex-approval-surface></div>']) {
    await page.setContent(`<nav data-sidebar-navigation-root><button aria-label="切换模式，当前模式：Codex">菜单</button>
      <button role="menuitem" hidden>ChatGPT</button></nav><div role="dialog" hidden>${content}<button>知道了</button></div>`);
    await page.evaluate(() => {
      const [menu, item] = document.querySelector('nav').children;
      const panel = document.querySelector('[role=dialog]');
      menu.onclick = () => { item.hidden = false; };
      item.onclick = () => {
        menu.setAttribute('aria-label', '切换模式，当前模式：ChatGPT');
        item.hidden = true;
        panel.hidden = false;
      };
      panel.onclick = () => panel.remove();
    });
    assert.equal(await bridge.switchClient(page, 'instant', () => {}), 'dialog');
    assert.equal(await page.getByRole('dialog').isVisible(), true);
  }
  assert.equal(await other.getByRole('button').count(), 1);
});

test('桌面 Work 核对目标后才能发送，切项目、模型、对话及重复确认均不误发', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  mockDesktopLocation(page);
  const id = '0195f850-dd81-7292-a814-d06f58eeab00';
  const other = '0195f850-dd81-7292-a814-d06f58eeab01';
  await page.setContent(`<nav data-sidebar-navigation-root><button aria-label="切换模式，当前模式：ChatGPT">ChatGPT</button>
    <button data-app-action-sidebar-thread-row data-app-action-sidebar-thread-kind="local"
      data-app-action-sidebar-thread-host-id="local" data-app-action-sidebar-thread-id="local:${other}"
      data-app-action-sidebar-thread-title="旧项目">旧项目</button></nav>
    <div data-app-shell-active-page="false"><form data-chatgpt-composer><div data-composer-input>
      <div contenteditable="true" role="textbox">别动草稿</div></div></form></div>
    <main><div data-merged-composer-mode="work"><form data-thread-find-composer>
      <div data-composer-leading-controls><button aria-label="移除项目：样例">样例</button></div>
      <div data-composer-input><div contenteditable="true" role="textbox" aria-label="询问 ChatGPT"></div></div>
      <button data-selected-reasoning-effort="ultra">6.3 Astra Pro</button>
      <button type="button" aria-label="发送">发送</button></form></div></main>`);
  await page.evaluate(id => {
    window.sent = [];
    const main = document.querySelector('main');
    main.querySelector('[aria-label="发送"]').onclick = () => {
      window.sent.push(main.querySelector('[role=textbox]').innerText);
      const current = document.querySelector('nav [data-app-action-sidebar-thread-row]').cloneNode();
      current.setAttribute('data-app-action-sidebar-thread-selected', 'true');
      current.setAttribute('data-app-action-sidebar-thread-id', 'local:' + id);
      current.setAttribute('data-app-action-sidebar-thread-title', '工作测试');
      current.textContent = '工作测试';
      document.querySelector('nav').append(current);
      main.setAttribute('data-request-input-activity-root', '');
      main.innerHTML = `<div data-app-action-timeline-scroll><div data-thread-find-target="conversation">
        <div data-turn-key="t1"><div data-user-message-bubble>开始</div>
          <div data-local-conversation-final-assistant>完成</div></div></div></div>
        <div data-above-composer-conversation-id="local:${id}" hidden></div>
        <div data-codex-composer-root><div data-composer-input><div contenteditable="true" role="textbox"
          data-codex-composer aria-label="使用 ChatGPT 工作"></div></div>
        <button aria-label="发送消息">发送</button></div>`;
      main.querySelector('button').onclick = () => {
        const input = main.querySelector('[role=textbox]');
        window.sent.push(input.innerText);
        const turn = document.createElement('div');
        turn.setAttribute('data-turn-key', 't2');
        turn.innerHTML = '<div data-user-message-bubble></div>';
        turn.children[0].textContent = input.innerText;
        main.querySelector('[data-thread-find-target]').append(turn);
        input.textContent = '';
      };
    };
  }, id);
  let project = 'D:/样例';
  const bridge = createDesktopChatgpt({ pages: async () => [page] }, { machineName: '测试机', projectFor: () => project });
  const list = await bridge.list();
  assert.equal(list.state, 'ready', list.error);
  assert.equal(list.supportsWork, true);
  assert.deepEqual(list.chats, [{ id: other, title: '旧项目', work: true }]);
  assert.equal(list.home.model, '6.3 Astra Pro');
  assert.equal(list.home.project, '样例');
  await assert.rejects(bridge.create('无确认'), /确认 Work/);
  const first = await bridge.prepare(undefined, 'phone');
  assert.equal(first.mode, 'work');
  assert.equal(first.machineName, '测试机');
  await page.locator('[data-composer-leading-controls] button').evaluate(n => n.setAttribute('aria-label', '移除项目：其他'));
  await assert.rejects(bridge.create('错项目', [], first.token, 'phone'), /重新核对/);
  const switched = await bridge.prepare(undefined, 'phone');
  await page.locator('main [data-selected-reasoning-effort]').evaluate(n => { n.textContent = 'Instant'; });
  await assert.rejects(bridge.create('错模型', [], switched.token, 'phone'), /重新核对/);
  const prepared = await bridge.prepare(undefined, 'phone');
  await assert.rejects(bridge.create('另一台手机', [], prepared.token, 'other'), /重新核对/);
  assert.deepEqual(await bridge.create('开始', [], prepared.token, 'phone'), { id });
  await assert.rejects(bridge.create('重放', [], prepared.token, 'phone'), /重新核对/);
  const view = await bridge.read(id, true);
  assert.equal(view.work, true);
  assert.equal(view.project, project);
  assert.deepEqual(view.messages.map(m => m.text), ['开始', '完成']);
  await assert.rejects(bridge.send(id, '旧版页面'), /确认 Work/);
  const editor = page.locator('main [role=textbox]');
  await editor.evaluate(n => {
    n.innerHTML = '<p><span data-cumberbatch inert contenteditable="false">建议继续</span></p>';
  });
  const pending = await bridge.prepare(id, 'phone');
  assert.equal(await editor.textContent(), '建议继续');
  await editor.evaluate(n => n.firstChild.prepend('真实输入'));
  await assert.rejects(bridge.prepare(id, 'phone'), /草稿/);
  assert.equal(await editor.textContent(), '真实输入建议继续');
  await editor.fill('');
  for (const markup of ['<button aria-label="停止回复">停止</button>', '<span data-attachment-id="a">附件</span>',
    '<div data-codex-approval-surface>审批</div>', '<div role="dialog">弹窗</div>']) {
    await page.locator('main [data-codex-composer-root]').evaluate((n, html) => n.insertAdjacentHTML('beforeend', html), markup);
    await assert.rejects(bridge.prepare(id, 'phone'), { status: 409 });
    await page.locator('main [data-codex-composer-root] > :last-child').evaluate(n => n.remove());
  }
  await assert.rejects(bridge.send(other, '其他对话', [], pending.token, 'phone'), /重新核对/);
  project = 'D:/新位置';
  await assert.rejects(bridge.send(id, '错路径', [], pending.token, 'phone'), /重新核对/);
  await page.locator('main [role=textbox]').fill('原有草稿');
  await assert.rejects(bridge.prepare(id, 'phone'), /草稿/);
  assert.equal((await bridge.describe(page)).navigable, true);
  await assert.rejects(bridge.create('老页面新建'), /确认 Work/);
  await page.locator('main [role=textbox]').fill('');
  const token = (await bridge.prepare(id, 'phone')).token;
  await bridge.send(id, '继续', [], token, 'phone');
  await assert.rejects(bridge.send(id, '重复', [], token, 'phone'), /重新核对/);
  assert.deepEqual(await page.evaluate(() => window.sent), ['开始', '继续']);
  assert.equal(await page.locator('form [role=textbox]').textContent(), '别动草稿');
});

test('桌面 ChatGPT 识别折叠的侧栏，保留 Codex 任务并在多窗口中复用对话模式', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const origin = 'https://chat-switch.fixture/';
  const desktop = createCdpDesktop(origin, { connect: async () => browser, isPage: url => url.startsWith(origin) });
  const chatId = '0195f850-dd81-7292-a814-d06f58eeab00';
  await context.route(origin + '**', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
    body: `<button data-app-shell-sidebar-trigger aria-expanded="false">侧边栏</button>
      <nav data-sidebar-navigation-root hidden>
        <button aria-label="切换模式，当前模式：Codex" aria-haspopup="menu">Codex</button>
        <button role="menuitem" hidden>ChatGPT</button>
        <div role="button" data-sidebar-archive-chatgpt-id="${chatId}" aria-label="示例" aria-current="page" hidden>示例</div>
      </nav>
      <main data-request-input-activity-root><div data-codex-composer-root>
        <div data-composer-input><textarea></textarea></div></div></main>` }));
  async function add(path = '') {
    const page = await context.newPage();
    mockDesktopLocation(page);
    await page.goto(origin + (path && '?initialRoute=' + encodeURIComponent(path)));
    await page.evaluate(chatId => {
      const sidebar = document.querySelector('nav');
      const toggle = document.querySelector('[data-app-shell-sidebar-trigger]');
      const [switcher, item, row] = sidebar.children;
      toggle.onclick = () => toggle.setAttribute('aria-expanded', String(!(sidebar.hidden = !sidebar.hidden)));
      switcher.onclick = () => { item.hidden = false; };
      item.onclick = () => {
        switcher.setAttribute('aria-label', '切换模式，当前模式：ChatGPT');
        item.hidden = true;
        row.hidden = false;
        document.querySelector('main').innerHTML = `<div data-chatgpt-conversation-selection-target="${chatId}"
          data-thread-find-target="conversation"><div data-turn-key="t"><div data-user-message-bubble>示例提问</div>
          <div data-local-conversation-final-assistant><p data-response-body>回答</p></div></div></div>
          <form data-chatgpt-composer><div data-composer-input><div contenteditable="true" role="textbox"
          aria-label="询问 ChatGPT"></div></div></form>`;
      };
    }, chatId);
    return page;
  }
  const first = await add();
  await first.locator('textarea').fill('请保留草稿');
  await first.locator('main').evaluate(n => n.insertAdjacentHTML('beforeend', '<button data-codex-approval-surface>审批</button>'));
  const hidden = [await add(), await add()];
  for (const page of hidden) {
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { value: true });
      document.querySelector('nav button').setAttribute('aria-label', '切换模式，当前模式：ChatGPT');
    });
    await page.locator('textarea').fill('隐藏窗口的草稿');
  }
  await first.exposeFunction('launchChat', async path => { await add(path); });
  await first.evaluate(() => { window.electronBridge = { sendMessageFromView: ({ path }) => window.launchChat(path) }; });
  const bridge = createDesktopChatgpt(desktop);
  const result = await bridge.list();
  assert.equal(result.state, 'ready', result.error);
  assert.equal(result.desktopThreadId, chatId);
  for (const page of hidden) {
    assert.equal(await page.locator('textarea').inputValue(), '隐藏窗口的草稿');
    await page.close();
  }
  assert.equal(context.pages().length, 2);
  const second = context.pages()[1];
  await second.locator('[data-app-shell-sidebar-trigger]').click();
  await first.bringToFront();
  assert.equal((await bridge.list()).chats[0].id, chatId);
  assert.deepEqual((await bridge.read(chatId, true)).messages.map(m => m.text), ['示例提问', '回答']);
  assert.equal(await bridge.returnToCodex(), false);
  assert.equal(context.pages().length, 2);
  assert.equal(await first.locator('textarea').inputValue(), '请保留草稿');
  assert.equal(await first.locator('nav').isHidden(), true);
});

test('两个终端共用 Codex CDP 时分配独立窗口，并发发送、草稿和重新连接互不覆盖', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'].map(suffix => '0195f850-dd81-7292-a814-d06f58eeab0' + suffix);
  const [a, b, c, d, e, f] = ids;
  const origin = 'https://parallel.fixture/';
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const desktop = createCdpDesktop(origin, { connect: async () => browser, isPage: url => url.startsWith(origin) });
  const opened = [];
  const observed = new Set([a, b]);
  const options = { isInUse: id => observed.has(id), openMissing: () => assert.fail('不能用系统链接抢占原窗口') };
  const rows = ids.map(id => `<button data-app-action-sidebar-thread-row data-app-action-sidebar-thread-kind="local"
    data-app-action-sidebar-thread-host-id="local" data-app-action-sidebar-thread-id="local:${id}"
    data-app-action-sidebar-thread-title="同名会话">同名会话</button>`).join('');
  await context.route(origin + '**', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
    body: `<nav data-sidebar-navigation-root>${rows}</nav><main data-request-input-activity-root>
      <div data-above-composer-conversation-id hidden></div><div data-turn-key="turn"></div>
      <div data-codex-composer-root><div data-composer-input><textarea></textarea></div>
      <button aria-label="Send">发送</button></div></main>` }));
  async function add(id, route = '') {
    const page = await context.newPage();
    await page.goto(origin + (route ? '?initialRoute=' + encodeURIComponent(route) : ''));
    await page.exposeFunction('newWindow', async ({ type, path }) => {
      assert.equal(type, 'open-in-new-window');
      const target = path.split('?')[0].split('/').pop();
      opened.push(target);
      await add(target, path);
    });
    await page.evaluate(id => {
      window.electronBridge = { sendMessageFromView(message) {
        if (message.type === 'open-in-new-window') return window.newWindow(message);
        throw Error('"mcp-request" is not implemented in Electron.');
      } };
      const owner = document.querySelector('[data-above-composer-conversation-id]');
      const rows = [...document.querySelectorAll('nav button')];
      function select(id) {
        owner.dataset.aboveComposerConversationId = id;
        for (const row of rows) row.dataset.appActionSidebarThreadSelected = String(row.dataset.appActionSidebarThreadId === 'local:' + id);
      }
      for (const row of rows) row.onclick = () => select(row.dataset.appActionSidebarThreadId.slice(6));
      select(id);
      document.querySelector('[aria-label="Send"]').onclick = () => {
        const draft = document.querySelector('textarea');
        const anchor = document.createElement('div');
        anchor.setAttribute('data-local-conversation-user-anchor', '');
        anchor.innerHTML = '<h4 data-conversation-role="user">我</h4><div data-user-message-bubble></div>';
        anchor.lastElementChild.textContent = draft.value;
        document.querySelector('[data-turn-key]').append(anchor);
        draft.value = '';
      };
    }, id);
    return page;
  }
  await t.test('同一会话双端分别在自己的窗口打开、发言和切走，订阅持续可读', async () => {
    const view = createCdpDesktop(origin, { connect: async () => browser, isPage: url => url.startsWith(origin) });
    const phone = await add(a), web = await add(b);
    const watching = new Map();
    const occupied = (id, except) => [...watching].some(([who, thread]) => who !== except && thread === id);
    const bindings = view.enableBindings({}, occupied, occupied);
    const run = (who, pin, fn) => bindings.run('codex.' + who.repeat(32) + '.' + pin.id, who, 'codex', fn);
    const open = async (who, thread) => {
      const pin = await view.windowRequest(who, { device: who.repeat(32), action: 'bind', singleWindow: true,
        temporary: true, key: 'auto', windowClient: who, client: 'codex', thread }, () => true);
      watching.set(who, thread);
      await run(who, pin, () => view.open(thread, { windowClient: who, isInUse: id => occupied(id, who) }));
      return pin;
    };
    const selected = page => page.locator('[data-above-composer-conversation-id]').getAttribute('data-above-composer-conversation-id');
    try {
      const one = await open('a', a);
      const two = await open('b', a);
      assert.notEqual(one.id, two.id);
      assert.deepEqual(await Promise.all([selected(phone), selected(web)]), [a, a]);
      const list = await view.windowRequest('a', { device: 'a'.repeat(32), action: 'list', singleWindow: true,
        client: 'codex', windowClient: 'a' }, () => true);
      assert.equal(list.windows.find(row => row.mine).reason, '');
      assert.ok((await view.snapshot(a)).canSend);
      await assert.rejects(view.send(a, { text: '未选择窗口' }));
      await phone.locator('textarea').fill('电脑端的草稿');
      assert.equal(await run('b', two, () => view.draftConflict(a)), null);
      const preview = await run('b', two, () => view.draftConflict(a, { previewPeers: true }));
      assert.deepEqual(preview, { plain: true, text: '电脑端的草稿', peer: true });
      assert.ok((await run('a', one, () => view.draftConflict(a))).token);
      await phone.locator('textarea').fill('');
      for (const [who, pin, page, text] of [['b', two, web, '网页消息'], ['a', one, phone, '手机消息']]) {
        await run(who, pin, () => view.send(a, { text }));
        assert.equal(await page.locator('[data-user-message-bubble]').last().innerText(), text);
        assert.equal((await view.snapshot(a)).items.at(-1).text, text);
      }
      await open('b', c);
      assert.deepEqual(await Promise.all([selected(phone), selected(web)]), [a, c]);
      assert.ok((await view.snapshot(a)).canSend);
      assert.equal((await open('b', a)).id, two.id);
      assert.equal((await open('a', b)).id, one.id);
      assert.deepEqual(await Promise.all([selected(phone), selected(web)]), [b, a]);
      assert.equal(context.pages().length, 2);
    } finally {
      await Promise.all([phone.close(), web.close()]);
    }
  });
  await t.test('单窗口终端在运行的 A、B、Work、Instant 之间切换，后台审批和完成事件仍可接收', async () => {
    const view = createCdpDesktop(origin, { connect: async () => browser, isPage: url => url.startsWith(origin) });
    const page = await add(a);
    mockDesktopLocation(page);
    const bridge = createDesktopChatgpt(view);
    const bindings = view.enableBindings(bridge, () => false);
    const device = 'a'.repeat(32);
    const bind = (client, thread) => view.windowRequest('phone', {
      device, action: 'bind', singleWindow: true, temporary: true, key: 'auto', windowClient: 'phone', client, thread
    }, () => true);
    const run = (pin, work) => bindings.run([pin.mode, device, pin.id].join('.'), 'phone',
      pin.mode === 'codex' ? 'codex' : 'chatgpt', work);
    const emit = (method, threadId) => page.evaluate(({ method, threadId }) => {
      window.dispatchEvent(new MessageEvent('message', { data: {
        type: 'mcp-notification', hostId: 'local', method, params: { threadId, turnId: 'turn-' + threadId }
      } }));
    }, { method, threadId });
    try {
      await page.evaluate(([work, instant]) => {
        const codeNav = document.querySelector('nav');
        const code = document.querySelector('main');
        const modeNav = document.createElement('nav');
        modeNav.setAttribute('data-sidebar-navigation-root', '');
        modeNav.innerHTML = '<button id="mode"></button><button role="menuitem" hidden></button>';
        const chatNav = document.createElement('nav');
        chatNav.setAttribute('data-sidebar-navigation-root', '');
        chatNav.innerHTML = '<button data-app-action-sidebar-thread-row data-app-action-sidebar-thread-kind="local" ' +
          'data-app-action-sidebar-thread-host-id="local" data-app-action-sidebar-thread-id="local:' + work +
          '" data-app-action-sidebar-thread-title="工作">工作</button>' +
          '<div role="button" data-sidebar-archive-chatgpt-id="' + instant + '" aria-label="即时">即时</div>';
        const chat = document.createElement('div');
        document.body.append(modeNav, chatNav, chat);
        const [mode, option] = modeNav.children;
        const [local, remote] = chatNav.children;
        local.onclick = () => {
          local.setAttribute('data-app-action-sidebar-thread-selected', 'true');
          remote.removeAttribute('aria-current');
          chat.innerHTML = '<section data-request-input-activity-root><div data-thread-find-target="conversation">' +
            '<div data-turn-key="w"><div data-user-message-bubble>开始工作</div></div></div>' +
            '<div data-above-composer-conversation-id="' + work + '"></div><div data-codex-composer-root>' +
            '<div data-composer-input><div role="textbox" data-codex-composer contenteditable="true"></div></div>' +
            '<button data-selected-reasoning-effort="medium">Work</button><button aria-label="停止">停止</button></div></section>';
        };
        remote.onclick = () => {
          local.setAttribute('data-app-action-sidebar-thread-selected', 'false');
          remote.setAttribute('aria-current', 'page');
          const temp = 'local-chatgpt:11111111-2222-3333-4444-555555555555';
          chat.innerHTML = '<div data-chatgpt-conversation-selection-target="' + temp +
            '" data-rail-chat-transcript><article data-message-author-role="user">即时消息</article></div>' +
            '<form data-chatgpt-composer><div data-above-composer-conversation-id="chatgpt:' + temp + '"></div>' +
            '<div data-composer-input><div role="textbox" aria-label="询问 ChatGPT" contenteditable="true"></div>' +
            '</div><button data-selected-reasoning-effort="none">即时</button><button aria-label="停止">停止</button></form>';
        };
        function render(isCode) {
          mode.setAttribute('aria-label', '切换模式，当前模式：' + (isCode ? 'Codex' : 'ChatGPT'));
          mode.textContent = isCode ? 'Codex' : 'ChatGPT';
          option.textContent = isCode ? 'ChatGPT' : 'Codex';
          mode.setAttribute('aria-expanded', 'false');
          option.hidden = true;
          codeNav.hidden = code.hidden = !isCode;
          chatNav.hidden = chat.hidden = isCode;
        }
        mode.onclick = () => { option.hidden = false; mode.setAttribute('aria-expanded', 'true'); };
        let firstChat = true;
        option.onclick = () => {
          render(option.textContent === 'Codex');
          if (!firstChat) return;
          firstChat = false;
          modeNav.inert = chatNav.inert = chat.inert = true;
          const modal = document.createElement('dialog');
          modal.innerHTML = '<button>我知道了</button>';
          document.body.append(modal);
          modal.firstChild.onclick = () => {
            modeNav.inert = chatNav.inert = chat.inert = false;
            modal.remove();
          };
          modal.showModal();
        };
        local.click();
        render(true);
        window.stops = 0;
        document.addEventListener('click', e => { if (e.target.getAttribute('aria-label') === '停止') window.stops++; });
      }, [c, d]);
      const first = await bind('codex', a);
      const open = async thread => {
        const pin = await bind('codex', thread);
        assert.equal(pin.number, first.number);
        await run(pin, () => view.open(thread, { windowClient: 'phone', isInUse: () => false, knownThread: () => true }));
        assert.equal(await view.activeThreadId(), thread);
      };
      await view.index();
      await page.locator('main [aria-label="Send"]').evaluate(n => n.setAttribute('aria-label', '停止'));
      await emit('turn/started', a);
      await open(b);
      await emit('turn/started', b);
      await open(a);
      await page.locator('textarea').fill('草稿');
      await open(b);
      await open(a);
      const work = await bind('work', c);
      assert.equal(await page.locator('textarea').inputValue(), '草稿');
      assert.equal(work.number, first.number);
      await assert.rejects(run(first, assert.fail), { code: 'WINDOW_BINDING_CHANGED' });
      const exchange = createDesktopDialogs();
      const sync = input => run(work, () => exchange({ input, owner: 'phone', authorized: () => true,
        resolve: () => view.dialogTarget(c, 'work') }));
      assert.equal(await view.dialogTarget(c, 'work'), undefined);
      assert.equal(await run(work, () => view.dialogTarget(c, 'instant')), undefined);
      const picture = await sync({});
      assert.equal(picture.open, true);
      await sync({ frame: picture.frame, action: { kind: 'tap', x: .5, y: .5 } });
      assert.deepEqual(await sync({}), { open: false });
      assert((await bridge.activity()).some(row => row.id === c && row.work && row.running));
      await emit('turn/started', c);
      await emit('turn/completed', b);
      await page.evaluate(threadId => window.dispatchEvent(new MessageEvent('message', { data: {
        type: 'mcp-request', hostId: 'local', request: { id: 41, method: 'item/commandExecution/requestApproval',
          params: { threadId, turnId: 'turn-' + threadId } }
      } })), a);
      const index = await view.index();
      assert.equal(index.activity[b].active, false);
      assert.equal(index.activity[a].pending, 'approval');
      assert.equal(index.threads.length, 0);
      const instant = await bind('instant', d);
      const read = (pin, id) => run(pin, () => bridge.forBinding(bindings.current()).read(id, true));
      assert.equal((await read(instant, d)).chatMode, 'instant');
      assert((await bridge.activity()).some(row => row.id === d && row.work === false && row.running));
      assert.equal(instant.number, first.number);
      await page.locator('[role=textbox]:visible').fill('未发送');
      const draft = await run(instant, () => bridge.forBinding(bindings.current()).draft(d));
      assert.equal(draft.text, '未发送');
      await open(a);
      assert.equal(await page.locator('[role=textbox]').textContent(), '未发送');
      assert.equal(await page.locator('textarea').inputValue(), '草稿');
      await page.locator('textarea').fill('');
      const status = await bridge.activity();
      assert(status.some(row => row.id === c && row.running && row.work === true));
      assert(status.some(row => row.id === d && row.running && row.work === false));
      await emit('turn/completed', a);
      await emit('turn/completed', c);
      await view.index();
      assert((await bridge.activity()).some(row => row.id === c && !row.running && row.work));
      await page.locator('main [aria-label="停止"]').evaluate(n => n.setAttribute('aria-label', 'Send'));
      const back = await bind('work', c);
      assert.equal((await read(back, c)).chatMode, 'work');
      assert.equal(await page.evaluate(() => window.stops), 0);
      assert.equal(context.pages().length, 1);
      assert.deepEqual(opened, []);
      const spare = await add(e);
      try {
        let time = Date.now();
        const policy = { count: () => 0, viewers: () => 0, inUse: () => false, running: id => id === e };
        const sweep = () => view.windows(policy, { sweep: true, now: () => time, authorized: () => true });
        await page.evaluate(() => {
          Object.defineProperty(document, 'hasFocus', { value: () => false });
          document.querySelector('[data-codex-composer-root] [data-selected-reasoning-effort]').nextElementSibling
            .setAttribute('aria-label', '发送');
        });
        // The foreground Work editor is idle. Instant still has a response
        // without a completion receipt and must keep the renderer alive.
        await sweep();
        time += 300_000;
        await sweep();
        assert(!page.isClosed());
        await emit('turn/completed', d);
        await view.index();
        await sweep();
        time += 299_999;
        await sweep();
        assert(!page.isClosed());
        time++;
        await sweep();
        assert(page.isClosed());
        assert(!spare.isClosed());
      } finally { await spare.close(); }
    } finally { await page.close(); }
  });
  await t.test('手机反复点选正在回复的会话，复用隐藏空窗并保留固定窗口的草稿', async () => {
    const view = createCdpDesktop(origin, { connect: async () => browser, isPage: url => url.startsWith(origin) });
    const fixed = await add(a), target = await add(b), blank = await add(c);
    try {
      await target.evaluate(() => {
        Object.defineProperty(document, 'hidden', { value: true });
        document.querySelector('[aria-label=Send]').setAttribute('aria-label', 'Stop');
      });
      await blank.evaluate(() => {
        Object.defineProperty(document, 'hidden', { value: true });
        document.querySelector('[data-turn-key]').remove();
        document.querySelector('[data-above-composer-conversation-id]').remove();
        document.querySelectorAll('nav button').forEach(el => el.dataset.appActionSidebarThreadSelected = 'false');
      });
      const bindings = view.enableBindings({}, id => id === b, () => false);
      const device = 'b'.repeat(32);
      const request = (action, body = {}) => view.windowRequest('phone',
        { device, client: 'codex', windowClient: 'phone', action, ...body }, () => true);
      const { windows } = await request('list');
      const pin = await request('bind', { key: windows.find(w => w.thread === a).key });
      await fixed.locator('textarea').fill('保留在固定窗口');
      const auto = thread => request('bind', { key: 'auto', temporary: true, preferred: pin.id, thread });
      const bound = (item, thread) => bindings.run('codex.' + device + '.' + item.id, 'phone', 'codex', async () => {
        await view.open(thread, { windowClient: 'phone', isInUse: () => false, knownThread: () => true });
        let found;
        await view.snapshot(thread, { onWindow: page => { found = page; } });
        return found;
      });
      const first = await auto(b);
      assert(first.running);
      assert.equal(await bound(first, b), target);
      const repeat = await Promise.all(Array.from({ length: 10 }, () => auto(b)));
      assert(repeat.every(item => item.id === first.id));
      const withDraft = await auto(a);
      assert.equal(withDraft.id, pin.id);
      assert.equal(await bound(withDraft, a), fixed);
      const preview = await bindings.run('codex.' + device + '.' + pin.id, 'phone', 'codex', () => view.draftConflict(a));
      assert.equal(preview.text, '保留在固定窗口');
      await fixed.locator('main').evaluate(n => n.insertAdjacentHTML('beforeend', '<button data-codex-approval-surface>审批</button>'));
      const another = await auto(d);
      assert.equal(another.number, windows.find(w => !w.thread).number);
      assert.equal(await bound(another, d), blank);
      assert.equal(await fixed.locator('textarea').inputValue(), '保留在固定窗口');
      await fixed.locator('[data-codex-approval-surface]').evaluate(n => n.remove());
      await fixed.locator('textarea').fill('');
      const restore = await auto(a);
      assert.equal(restore.id, pin.id);
      assert.equal(await bound(restore, a), fixed);
      assert.equal(context.pages().length, 3);
      assert.equal(opened.length, 0);
    } finally {
      await Promise.all([fixed.close(), target.close(), blank.close()]);
    }
  });
  await t.test('Work 已选同一条会话时仅导航并聚焦正确的 Codex 窗口', async () => {
    const code = await add(a), work = await add(b);
    try {
      await work.evaluate(() => {
        document.querySelector('nav').insertAdjacentHTML('afterbegin', '<button aria-label="切换模式，当前模式：ChatGPT">ChatGPT</button>');
      });
      await work.locator('textarea').fill('保留在 Work');
      await code.locator('[data-app-action-sidebar-thread-id="local:' + f + '"]').evaluate(n => n.remove());
      assert.equal((await desktop.index()).threads.some(row => row.id === f), false);
      await desktop.open(b, { isInUse: () => false, windowClient: 'phone', knownThread: () => true });
      let bound;
      await desktop.snapshot(b, { onWindow: page => { bound = page; } });
      assert.equal(bound, code);
      let raises = 0;
      await code.evaluate(() => Object.defineProperty(document, 'hasFocus', { value: () => false }));
      code.bringToFront = async () => { raises++; };
      assert.equal(await desktop.focusThread(b, work, () => true), false);
      assert.equal(await desktop.focusThread(b, code, () => false), false);
      assert.equal(raises, 0);
      assert.equal(await desktop.focusThread(b, code, () => true), true);
      assert.equal(raises, 1);
      assert.equal(await work.locator('textarea').inputValue(), '保留在 Work');
    } finally {
      await work.close();
      await code.close();
    }
  });
  await t.test('全部重启绑定确认时的窗口，保护草稿和任务，重启后仅保留一个窗口', async () => {
    const control = createCdpDesktop('http://127.0.0.1:12345', {
      connect: async () => browser, isPage: url => url.startsWith(origin)
    });
    let busy = false;
    const policy = { count: () => 2, viewers: () => 1, inUse: () => true, running: () => busy };
    const restart = options => control.restartWindows(policy, { port: 12345, authorized: () => true, ...options });
    const first = await add(a), second = await add(b);
    const keys = await restart();
    assert.equal(keys.length, 2);
    await assert.rejects(restart({ keys, port: 12346 }), /连接已变化/);
    await assert.rejects(restart({ keys, authorized: () => false }), /连接已变化/);
    await second.locator('textarea').fill('不要丢失');
    await assert.rejects(restart({ keys }), /草稿/);
    await second.locator('textarea').fill('');
    busy = true;
    await assert.rejects(restart({ keys }), /任务/);
    busy = false;
    await add(c);
    await assert.rejects(restart({ keys }), /窗口已变化/);
    assert.equal(context.pages().length, 3);
    await restart({ keys: await restart() });
    assert.equal(context.pages().length, 1);
    assert.ok(first.isClosed() || second.isClosed());
    await context.pages()[0].close();
    await add(a);
    const startup = restart({ startup: true });
    // The old two-second check reported a single window before restore finished.
    await new Promise(resolve => setTimeout(resolve, 2300));
    await add(b);
    await startup;
    assert.equal(context.pages().length, 1);
    await context.pages()[0].close();
  });
  await t.test('整组重启区分两个 Codex、两个 Work 和一个 Instant，逐个保护草稿、附件、弹窗和终端', async () => {
    const control = createCdpDesktop('http://127.0.0.1:12345', {
      connect: async () => browser, isPage: url => url.startsWith(origin)
    });
    control.enableBindings(createDesktopChatgpt(control), () => false);
    const policy = { count: () => 0, viewers: () => 0, inUse: () => false, running: () => false };
    const restart = options => control.restartWindows(policy, { port: 12345, authorized: () => true, ...options });
    const first = await add(a), second = await add(b), work = await add(c), another = await add(d), instant = await add(e);
    const all = [first, second, work, another, instant];
    try {
      for (const page of [work, another, instant]) {
        mockDesktopLocation(page);
        await page.evaluate(chat => {
          document.querySelector('nav').insertAdjacentHTML('afterbegin',
            '<button aria-label="切换模式，当前模式：ChatGPT">ChatGPT</button>');
          if (chat) {
            document.querySelector('main').remove();
            document.body.insertAdjacentHTML('beforeend', '<form data-chatgpt-composer><div data-composer-input>' +
              '<div contenteditable="true" role="textbox" aria-label="询问 ChatGPT"><br></div></div></form>');
          } else document.querySelector('[data-composer-input]').innerHTML =
            '<div role="textbox" contenteditable="true" data-codex-composer><span data-cumberbatch inert>自动补全</span>' +
            '<img class="ProseMirror-separator" alt=""><br></div>';
        }, page === instant);
      }
      const device = 'c'.repeat(32);
      const request = (action, key) => control.windowRequest('phone', { device, action, key, client: 'codex' }, () => true);
      const beforePin = await restart();
      const pin = await request('bind', (await request('list')).windows.find(w => w.thread === b).key);
      await assert.rejects(restart({ keys: beforePin }), /窗口已变化/);
      await control.bindings.run('codex.' + device + '.' + pin.id, 'phone', 'codex',
        () => assert.rejects(restart(), /窗口正在使用/));
      let modes;
      const keys = await restart({ onPlan: result => { modes = result; } });
      assert.deepEqual(modes, { codex: 2, work: 2, instant: 1 });
      const view = await control.windows(policy, { includeProcesses: true });
      assert.equal(view.windows.filter(w => w.chatgptMode && !w.canClose && !w.draft).length, 3);
      await assert.rejects(restart({ keys }), /未经确认/);
      const run = () => restart({ keys, modes });
      await instant.locator('[role=textbox]').fill('未发送');
      await assert.rejects(run(), /Instant #\w+ 有未发送/);
      await instant.locator('[role=textbox]').fill('');
      await work.locator('[role=textbox]').evaluate(n => n.insertAdjacentHTML('beforeend', '<img id="file" alt="图片">'));
      await assert.rejects(run(), /Work .*附件/);
      await work.locator('#file').evaluate(n => n.remove());
      await work.locator('[role=textbox]').fill('已采纳');
      await assert.rejects(run(), /Work #\w+ 有未发送/);
      await work.locator('[role=textbox]').fill('');
      for (const [page, attr, reason] of [[instant, 'data-composer-attachment-pill', /Instant .*附件/],
        [work, 'role=dialog', /Work .*弹窗/], [another, 'class=xterm', /Work .*终端/]]) {
        await page.evaluate(attr => document.querySelector('[data-composer-input]').insertAdjacentHTML('afterend',
          '<div id="extra" ' + attr + '>测试</div>'), attr);
        await assert.rejects(run(), reason);
        await page.locator('#extra').evaluate(node => node.remove());
      }
      await instant.locator('[role=textbox]').evaluate(n => n.hidden = true);
      await assert.rejects(restart(), /无法核实/);
      await assert.rejects(run(), /窗口已变化/);
      await instant.locator('[role=textbox]').evaluate(n => n.hidden = false);
      assert.equal(context.pages().length, 5);
      await run();
      assert.equal(context.pages().length, 1);
      assert.ok([first, second].includes(context.pages()[0]));
    } finally {
      await Promise.all(all.map(page => page.close()));
    }
  });
  await t.test('重启后桌面只恢复 Work 会话时，核实空闲后切回 Codex', async () => {
    const control = createCdpDesktop('http://127.0.0.1:12345', {
      connect: async () => browser, isPage: url => url.startsWith(origin)
    });
    control.enableBindings(createDesktopChatgpt(control), () => false);
    const policy = { count: () => 0, viewers: () => 0, inUse: () => false, running: () => false };
    const work = await add(a);
    try {
      mockDesktopLocation(work);
      await work.evaluate(() => {
        const nav = document.querySelector('nav');
        document.querySelector('textarea').setAttribute('data-codex-composer', '');
        nav.insertAdjacentHTML('afterbegin', '<button id="mode" aria-label="切换模式，当前模式：ChatGPT">ChatGPT</button>');
        const mode = nav.querySelector('#mode');
        mode.onclick = () => {
          nav.insertAdjacentHTML('afterbegin', '<button role="menuitem">Codex</button>');
          nav.firstElementChild.onclick = () => {
            mode.setAttribute('aria-label', '切换模式，当前模式：Codex');
            nav.firstElementChild.remove();
          };
        };
      });
      await control.restartWindows(policy, { port: 12345, authorized: () => true,
        startup: true, modes: { codex: 0, work: 1, instant: 0 } });
      const { windows } = await control.windows(policy, { includeProcesses: true });
      assert.equal(windows.length, 1);
      assert.equal(windows[0].chatgptMode, false);
    } finally { await work.close(); }
  });
  await t.test('按窗口核对接入端，强制关闭只处理确认的窗口，拒绝旧凭据和权限变化', async () => {
    const clients = createCodexWindowClients();
    const closed = [];
    const policy = { count: () => clients.size, viewers: clients.viewers, inUse: clients.inUse, running: id => id === b,
      bind: clients.bind, unbound: clients.unbound, closed: (id, page) => closed.push([id, page]) };
    const first = await add(a), second = await add(b);
    const read = () => desktop.windows(policy, { includeProcesses: true });
    const force = (close, authorized = () => true) => desktop.windows(policy, { close, force: true, authorized });
    const source = new EventEmitter();
    clients.watch('web-secret', b, source, { platform: 'desktop-web', via: 'direct', port: 8787 });
    clients.watch('other-secret', c, new EventEmitter());
    await second.locator('textarea').fill('草稿');
    const view = await read();
    assert.equal(view.unbound.length, 1);
    assert.equal(view.windows[0].bindings.length, 0);
    const row = view.windows[1];
    const session = await browser.newBrowserCDPSession();
    const { processInfo } = await session.send('SystemInfo.getProcessInfo');
    await session.detach();
    assert.equal(await desktop.pid(), processInfo.find(p => p.type === 'browser').id);
    for (const window of view.windows) {
      assert.ok(processInfo.some(p => p.type === 'renderer' && p.id === window.rendererPid));
    }
    assert.equal(row.bindings[0].port, 8787);
    assert.equal(row.bindings[0].state, 'online');
    assert.match(row.number, /^[0-9a-f]{8}$/);
    assert.ok(row.draft && row.running && row.connected && row.forceKey && !row.canClose);
    assert.ok(!JSON.stringify(view).includes('secret'));
    await assert.rejects(desktop.windows(policy, { close: row.key, authorized: () => true }));
    await assert.rejects(force(row.key));
    let checks = 0;
    await assert.rejects(force(row.forceKey, () => ++checks === 1));
    source.emit('close');
    clients.watch('new-tab', b, new EventEmitter());
    await assert.rejects(force(row.forceKey), /窗口已变化/);
    const next = (await read()).windows[1];
    assert.equal(next.rendererPid, row.rendererPid);
    assert.equal(next.bindings[1].state, 'disconnected');
    await second.locator('textarea').fill('');
    await second.locator('[data-app-action-sidebar-thread-id="local:' + d + '"]').click();
    await assert.rejects(force(next.forceKey));
    assert.equal((await read()).windows[1].number, row.number);
    await second.locator('[data-app-action-sidebar-thread-id="local:' + b + '"]').click();
    await second.locator('textarea').fill('确认放弃');
    await force((await read()).windows[1].forceKey);
    assert.deepEqual(context.pages(), [first]);
    assert.deepEqual(closed, [[b, second]]);
    await assert.rejects(force(row.forceKey));
    const last = (await read()).windows[0];
    assert.ok(last.last && !last.canClose && last.forceKey);
    await force(last.forceKey);
    assert.equal(context.pages().length, 0);
  });
  await t.test('同一会话重复打开时单列待核实的接入端，确认目标后只在对应窗口显示连接', async () => {
    const clients = createCodexWindowClients();
    const policy = { count: () => clients.size, viewers: clients.viewers, bind: clients.bind, unbound: clients.unbound,
      running: () => false, inUse: clients.inUse };
    const first = await add(a), second = await add(a);
    clients.watch('tab', a, new EventEmitter());
    const ambiguous = await desktop.windows(policy);
    assert.equal(ambiguous.unbound.length, 1);
    assert.ok(ambiguous.windows.every(w => !w.connected && !w.canClose && w.ambiguous));
    const matched = await desktop.windows({ ...policy, bound: () => second });
    assert.equal(matched.unbound.length, 0);
    assert.deepEqual(matched.windows.map(w => w.viewers), [0, 1]);
    await Promise.all([first.close(), second.close()]);
  });
  await t.test('网页掉线不留占用，重连重置空闲计时，共用同一窗口的多个端不妨碍回收其他窗口', async () => {
    let time = 1;
    const clients = createCodexWindowClients({ now: () => time });
    const policy = { count: () => clients.size, viewers: clients.viewers, bind: clients.bind, running: () => false, inUse: clients.inUse };
    const first = await add(a);
    clients.watch('app', a, new EventEmitter());
    clients.watch('web', a, new EventEmitter());
    const tab = new EventEmitter();
    clients.watch('second', b, tab, { stream: 'session' });
    await desktop.open(b, { ...options, isInUse: id => clients.inUse(id, 'second'), windowClient: 'second' });
    const second = context.pages()[1];
    await second.evaluate(() => Object.defineProperty(document, 'hasFocus', { value: () => false }));
    const sweep = () => desktop.windows(policy, { sweep: true, now: () => time, authorized: () => true });
    await sweep();
    time += 76000;
    await sweep();
    time += 300_000;
    clients.watch('refreshed', b, new EventEmitter(), { stream: 'new' });
    await sweep();
    tab.emit('close');
    assert.equal(second.isClosed(), false);
    assert.equal(clients.presence('refreshed', b, { stream: 'new', state: 'offline', seq: 1 }), true);
    await sweep();
    time += 299_999;
    await sweep();
    assert.equal(second.isClosed(), false);
    time++;
    await sweep();
    assert.deepEqual(context.pages(), [first]);
    await first.close();
    opened.length = 0;
  });
  await t.test('手动和固定绑定的多余窗口都等满五分钟，审批、操作和草稿重新计时，保留最后一个', async () => {
    let time = 1, pending = false;
    const control = createCdpDesktop(origin, { connect: async () => browser, isPage: url => url.startsWith(origin) });
    control.enableBindings({}, () => false);
    const policy = { count: () => 0, viewers: () => 0, inUse: () => false, running: () => false,
      pending: id => id === b && pending };
    const sweep = () => control.windows(policy, { sweep: true, now: () => time, authorized: () => true });
    const first = await add(a), fixed = await add(b), manual = await add(c);
    try {
      await first.evaluate(() => Object.defineProperty(document, 'hasFocus', { value: () => true, configurable: true }));
      for (const page of [fixed, manual]) await page.evaluate(() => Object.defineProperty(document, 'hasFocus', { value: () => false }));
      const request = (action, body) => control.windowRequest('phone', { device: 'a'.repeat(32), client: 'codex', action, ...body }, () => true);
      const { windows } = await request('list');
      const pin = await request('bind', { key: windows.find(w => w.thread === b).key });
      assert.equal(pin.temporary, false);
      await sweep();
      time += 299_999;
      await sweep();
      assert.equal(context.pages().length, 3);
      pending = true;
      time++;
      await sweep();
      assert.ok(manual.isClosed() && !fixed.isClosed());
      pending = false;
      await sweep();
      time += 300_000;
      await fixed.evaluate(() => document.querySelector('main').insertAdjacentHTML('beforeend',
        '<div data-codex-approval-surface>等待审批</div>'));
      await sweep();
      await fixed.locator('[data-codex-approval-surface]').evaluate(el => el.remove());
      await sweep();
      time += 300_000;
      await fixed.locator('textarea').fill('保留草稿');
      await sweep();
      await fixed.locator('textarea').fill('');
      await sweep();
      time += 299_999;
      await fixed.evaluate(() => document.dispatchEvent(new Event('wheel')));
      time++;
      await sweep();
      assert.equal(fixed.isClosed(), false);
      time += 300_000;
      await sweep();
      assert.ok(fixed.isClosed());
      await assert.rejects(request('resume', { id: pin.id }), { status: 410 });
      await first.evaluate(() => Object.defineProperty(document, 'hasFocus', { value: () => false }));
      await sweep();
      time += 300_000;
      await sweep();
      assert.deepEqual(context.pages(), [first]);
    } finally { await Promise.all(context.pages().map(page => page.close())); }
  });
  await t.test('手机后台草稿受保护，前台仅有心跳时五分钟到期无需再等一轮', async () => {
    let time = 1, seq = 0;
    const clients = createCodexWindowClients({ now: () => time });
    const policy = { count: () => clients.size, viewers: clients.viewers, activity: clients.activity,
      running: id => id === a, inUse: clients.inUse };
    const sweep = () => desktop.windows(policy, { sweep: true, now: () => time, authorized: () => true });
    const first = await add(a), second = await add(b);
    try {
      await second.evaluate(() => Object.defineProperty(document, 'hasFocus', { value: () => false }));
      clients.watch('app', b, new EventEmitter(), { stream: 'app' });
      const beat = (state, idleMs, draft = false) =>
        assert.ok(clients.presence('app', b, { stream: 'app', state, idleMs, draft, seq: ++seq }));
      beat('background', 0, true);
      await sweep();
      time += 360_000;
      await sweep();
      assert.ok(!second.isClosed());
      beat('online', 0);
      await sweep();
      for (let idle = 20_000; idle < 300_000; idle += 20_000) {
        time += 20_000;
        beat('online', idle);
        await desktop.snapshot(b, { windowClient: 'app' });
        await sweep();
      }
      assert.equal(second.isClosed(), false);
      time += 20_000;
      beat('inactive', 300_000);
      await sweep();
      assert.deepEqual(context.pages(), [first]);
    } finally { await Promise.all(context.pages().map(page => page.close())); }
  });
  await t.test('同一手机保留运行中的会话，新建窗口后重连和再切换都复用空闲窗口', async () => {
    const clients = createCodexWindowClients();
    const tab = { ...options, windowClient: 'app', windowLimit: () => clients.count('app'),
      isInUse: id => clients.inUse(id, 'app'), knownThread: id => ids.includes(id) };
    const first = await add(a);
    const old = new EventEmitter();
    clients.watch('app', a, old);
    await desktop.snapshot(a, { windowClient: 'app' });
    await first.locator('nav').evaluate(node => { node.hidden = true; });
    await first.locator('[aria-label="Send"]').evaluate(node => node.setAttribute('aria-label', '停止'));
    clients.creating('app', b);
    await desktop.open(b, tab);
    clients.watch('app', b, new EventEmitter());
    old.emit('close');
    await desktop.open(b, tab);
    clients.watch('app', c, new EventEmitter());
    await desktop.open(c, tab);
    assert.deepEqual(opened, [b]);
    assert.equal(context.pages().length, 2);
    assert.equal(await first.locator('[data-above-composer-conversation-id]').getAttribute('data-above-composer-conversation-id'), a);
    assert.equal(await first.locator('[aria-label="停止"]').count(), 1);
    assert.ok((await desktop.snapshot(c)).canSend);
    await Promise.all(context.pages().map(page => page.close()));
    opened.length = 0;
  });
  await t.test('两台手机和一个网页各用一个窗口，新建、迟到的断流和多个空闲窗口都不增开', async () => {
    const clients = createCodexWindowClients();
    function watch(client, id) {
      const response = new EventEmitter();
      clients.watch(client, id, response);
      return () => response.emit('close');
    }
    const tab = windowClient => ({ ...options, windowClient, windowLimit: () => clients.count(windowClient),
      isInUse: id => clients.inUse(id, windowClient), knownThread: id => ids.includes(id) });
    const phone = await add(a);
    watch('phone1', a);
    await desktop.snapshot(a, { windowClient: clients.owner(a) });
    const disconnectPhone = watch('phone2', b);
    await desktop.open(b, tab('phone2'));
    const disconnectWeb = watch('web', c);
    await desktop.open(c, tab('web'));
    const [, other, web] = context.pages();
    assert.deepEqual(opened, [b, c]);
    assert.equal(clients.count('web'), 3);
    const current = page => page.locator('[data-above-composer-conversation-id]').getAttribute('data-above-composer-conversation-id');
    // A new thread has no sidebar row yet, and the old SSE is still active.
    await web.evaluate(({ c, d }) => {
      const nav = document.querySelector('nav');
      const row = nav.querySelector('[data-app-action-sidebar-thread-id="local:' + d + '"]');
      row.hidden = true;
      nav.__reactFiber$fixture = { memoizedProps: { value: {
        navigator: { push() {} }, basename: '/', router: {
          state: { location: { pathname: '/local/' + c } },
          navigate(path) { if (path === '/local/' + d) { row.hidden = false; row.click(); } }
        }
      } } };
    }, { c, d });
    clients.creating('web', d);
    await desktop.open(d, tab('web'));
    assert.equal(clients.inUse(d, 'phone1'), true);
    assert.equal(clients.inUse(d, 'web'), false);
    assert.equal(await current(web), d);
    await desktop.snapshot(c, { boundWindow: web, onSwitch: () => assert.fail('新建不属于电脑接手') });
    watch('web', d);
    disconnectWeb();
    assert.equal(clients.watching('web', d), true);
    assert.equal(clients.inUse(c), false);
    assert.equal(clients.count('web'), 3);
    await web.locator('textarea').fill('不可丢弃的草稿');
    await desktop.open(e, tab('web'));
    assert.equal(await current(web), e);
    assert.equal(await web.locator('textarea').inputValue(), '不可丢弃的草稿');
    await web.locator('textarea').fill('');
    disconnectPhone();
    watch('web', e);
    await desktop.open(e, tab('web'));
    assert.equal(await current(web), e);
    assert.equal(await current(other), b);
    assert.equal(await current(phone), a);
    const leave = watch('phone2', b);
    watch('phone1', f);
    await desktop.open(f, tab('phone1'));
    assert.equal(await current(phone), f);
    assert.equal(context.pages().length, 3);
    assert.deepEqual(opened, [b, c]);
    let time = 100, running = false;
    const policy = { count: () => clients.size, viewers: id => clients.viewers(id),
      running: id => id === b && running, inUse: id => clients.inUse(id) };
    const sweep = () => desktop.windows(policy, { sweep: true, now: () => time, authorized: () => true });
    leave();
    await other.evaluate(() => Object.defineProperty(document, 'hasFocus', { value: () => false }));
    const report = await desktop.windows(policy, { now: () => time });
    assert.equal(report.clients, 2);
    assert.ok(report.windows[1].managed && report.windows[1].canClose, JSON.stringify(report.windows));
    const key = report.windows[1].key;
    await other.locator('textarea').fill('保留草稿');
    time += 300_000;
    await sweep();
    await assert.rejects(desktop.windows(policy, { close: key, authorized: () => true }));
    await other.locator('textarea').fill('');
    running = true;
    time += 300_000;
    await sweep();
    running = false;
    await sweep();
    const leaveAgain = watch('phone2', b);
    time += 300_000;
    await sweep();
    leaveAgain();
    await sweep();
    time += 299_999;
    await sweep();
    assert.equal(context.pages().length, 3);
    time++;
    const closed = other.waitForEvent('close', { timeout: 3000 });
    assert.deepEqual(await sweep(), { closing: true });
    await closed;
    assert.deepEqual(context.pages(), [phone, web]);
    await Promise.all(context.pages().map(page => page.close()));
    opened.length = 0;
  });
  const first = await add(a);
  await first.locator('textarea').fill('项目 A 未提交的草稿');
  await Promise.all([desktop.open(b, options), desktop.open(a, options), desktop.open(b, options)]);
  assert.deepEqual(opened, [b]);
  assert.equal(await first.locator('textarea').inputValue(), '项目 A 未提交的草稿');
  const second = context.pages()[1];
  assert.ok((await desktop.snapshot(a)).canSend && (await desktop.snapshot(b)).canSend);
  await first.locator('textarea').fill('');
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const sending = desktop.send(a, { text: '项目 A' }, [], () => { started.resolve(); return resume.promise; });
  await Promise.race([started.promise, sending]);
  try {
    await assert.rejects(desktop.send(a, { text: '重复提交' }), { status: 429, beforeSend: true });
    assert.equal((await desktop.send(b, { text: '项目 B' })).text, '项目 B');
    assert.equal(await first.locator('textarea').inputValue(), '项目 A');
  } finally { resume.resolve(); }
  assert.equal((await sending).text, '项目 A');
  assert.deepEqual(await first.locator('[data-user-message-bubble]').allTextContents(), ['项目 A']);
  assert.deepEqual(await second.locator('[data-user-message-bubble]').allTextContents(), ['项目 B']);
  observed.delete(b);
  observed.add(c);
  await desktop.open(c, options);
  assert.deepEqual(opened, [b]);
  assert.ok((await desktop.snapshot(a)).canSend && (await desktop.snapshot(c)).canSend);
  assert.equal(await desktop.snapshot(b), undefined);
  await assert.rejects(desktop.send(b, { text: '旧窗口' }), { beforeSend: true });
  const duplicate = await add(c);
  await assert.rejects(desktop.open(c, options), { code: 'THREAD_WINDOW_AMBIGUOUS' });
  await assert.rejects(desktop.send(c, { text: '不确定目标' }), { beforeSend: true });
  await duplicate.locator('[data-codex-composer-root]').evaluate(node => { node.innerHTML = '<button>查看会话</button>'; });
  assert.equal((await desktop.send(c, { text: '项目 C' })).text, '项目 C');
  assert.equal(await duplicate.locator('[data-user-message-bubble]').count(), 0);
  await duplicate.close();
  await second.close();
  await first.evaluate(() => { delete window.electronBridge; });
  await assert.rejects(desktop.open(c, options), { code: 'THREAD_WINDOW_REQUIRED' });
  assert.ok((await desktop.snapshot(a)).canSend);
  await desktop.open(c, { ...options, stillCurrent: () => false });
  assert.deepEqual(opened, [b]);

  // Windows Codex 26.1218 opens Home via File → New Window. Only the
  // newly created window may navigate, even if the source has a draft.
  await first.locator('textarea').fill('保留在 A');
  await first.exposeFunction('openBlank', async () => {
    const blank = await add('');
    mockDesktopLocation(blank);
    await blank.evaluate(() => {
      const nav = document.querySelector('nav');
      const main = document.querySelector('main');
      main.hidden = true;
      nav.insertAdjacentHTML('afterbegin', '<button aria-label="切换模式，当前模式：ChatGPT">模式</button>');
      const toggle = nav.firstElementChild;
      const home = document.createElement('div');
      home.dataset.mergedComposerMode = 'work';
      home.innerHTML = '<form data-thread-find-composer><div data-composer-input><textarea></textarea></div></form>';
      document.body.append(home);
      toggle.onclick = () => {
        const item = document.createElement('button');
        item.role = 'menuitem';
        item.textContent = 'Codex';
        item.onclick = () => {
          toggle.setAttribute('aria-label', '切换模式，当前模式：Codex');
          item.remove();
          home.remove();
          main.hidden = false;
        };
        nav.append(item);
      };
      nav.__reactFiber$fixture = { memoizedProps: { value: {
        navigator: { push() {} }, basename: '/',
        router: {
          state: { location: { pathname: '/' }, navigation: { state: 'idle' } },
          navigate(path) {
            const id = path.slice('/local/'.length);
            nav.querySelector('[data-app-action-sidebar-thread-id="local:' + id + '"]').click();
            this.state.location.pathname = path;
          }
        }
      } } };
    });
  });
  await first.evaluate(() => {
    const bar = document.createElement('div');
    bar.setAttribute('role', 'menubar');
    bar.innerHTML = '<button aria-haspopup="menu" data-state="closed" aria-controls="file-menu">文件</button>';
    const button = bar.firstElementChild;
    button.onclick = () => {
      button.setAttribute('aria-expanded', 'true');
      const menu = document.createElement('div');
      menu.id = 'file-menu';
      menu.setAttribute('role', 'menu');
      menu.innerHTML = '<button role="menuitem">新建窗口</button>';
      menu.firstElementChild.onclick = () => {
        menu.remove();
        button.setAttribute('aria-expanded', 'false');
        void window.openBlank();
      };
      document.body.append(menu);
    };
    document.body.prepend(bar);
  });
  await desktop.open(c, { ...options, ensureNewCodex: createDesktopChatgpt(desktop).ensureNewCodex });
  assert.equal(context.pages().length, 2);
  assert.equal((await desktop.send(c, { text: '独立窗口 C' })).text, '独立窗口 C');
  assert.equal(await first.locator('textarea').inputValue(), '保留在 A');
  assert.deepEqual(await first.locator('[data-user-message-bubble]').allTextContents(), ['项目 A']);
  assert.deepEqual(opened, [b]);
  let boundWindow, moved;
  const binding = { onWindow: page => { boundWindow = page; }, onSwitch: id => { moved = id; } };
  await desktop.snapshot(a, binding);
  assert.equal(boundWindow, first);
  binding.boundWindow = boundWindow;
  await context.pages()[1].bringToFront();
  await desktop.snapshot(a, binding);
  assert.equal(moved, undefined);
  await first.locator('[data-app-action-sidebar-thread-id="local:' + b + '"]').click();
  assert.equal(await desktop.snapshot(a, binding), undefined);
  assert.equal(moved, b);
  moved = undefined;
  await first.locator('[data-app-action-sidebar-thread-id="local:' + c + '"]').click();
  await desktop.snapshot(a, binding);
  assert.equal(moved, undefined, '重复窗口不能自动跟随');
  await first.locator('[data-app-action-sidebar-thread-id="local:' + a + '"]').click();
  const dedicated = context.pages()[1];
  await desktop.snapshot(c, binding);
  binding.boundWindow = boundWindow;
  assert.equal(boundWindow, dedicated);
  await dedicated.locator('[data-app-action-sidebar-thread-id="local:' + b + '"]').click();
  await desktop.snapshot(c, binding);
  assert.equal(moved, b);
  await desktop.open(c, { ...options, separate: true, ensureNewCodex: createDesktopChatgpt(desktop).ensureNewCodex });
  assert.equal(context.pages().length, 3, '电脑接手的独立窗口不可再作为空闲窗口使用');
  assert.equal(await dedicated.locator('[data-above-composer-conversation-id]').getAttribute('data-above-composer-conversation-id'), b);
  assert.ok((await desktop.snapshot(c)).canSend);
});

test('CDP keeps local threads in their project and acts only on the matching conversation', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const first = '0195f850-dd81-7292-a814-d06f58eeab05';
  const second = '0195f850-dd81-7292-a814-d06f58eeab06';
  const remote = '0195f850-dd81-7292-a814-d06f58eeab07';
  const legacy = '0195f850-dd81-7292-a814-d06f58eeab08';
  const standalone = '0195f850-dd81-7292-a814-d06f58eeab09';
  const row = (id, title, selected, { host = 'local', pinned = false } = {}) => `
    <div data-app-action-sidebar-thread-row data-app-action-sidebar-thread-id="${host}:${id}"
      data-app-action-sidebar-thread-host-id="${host}" data-app-action-sidebar-thread-kind="local"
      data-app-action-sidebar-thread-selected="${selected}" data-app-action-sidebar-thread-pinned="${pinned}"
      data-app-action-sidebar-thread-title="${title}">
      <button data-interactive-row-button><span data-thread-title>${title}</span></button>
    </div>`;
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: null });
  const page = await context.newPage();
  const origin = 'https://morai.fixture';
  await page.route(origin + '/', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
    headers: { 'Content-Security-Policy': "connect-src 'self' blob:" }, body: `
    <button id="mode-switch" aria-label="切换模式，当前模式：Codex">Codex</button>
    <nav data-sidebar-navigation-root>
      <section data-sidebar-project-container-id="pinned">${row(first, 'First', false, { pinned: true })}</section>
      <section data-sidebar-project-container-id="project:score" data-sidebar-project-kind="local" aria-label="评分项目">
      ${row(first, 'First', true)}${row(remote, 'Remote', false, { host: 'remote' })}
      <a href="codex://threads/${legacy}"><span data-thread-title>Legacy link</span></a>
      </section>
      <section data-sidebar-project-container-id="project:other" data-sidebar-project-kind="local" aria-label="Other">
        ${row(second, 'Second', false)}
        <div data-sidebar-project-container-id="project:other" data-sidebar-project-drop-zone></div>
      </section>
      <section data-sidebar-project-container-id="project:collapsed" data-sidebar-project-kind="local" aria-label="Collapsed">
        <button aria-expanded="false">Collapsed</button>
      </section>
      <section data-sidebar-project-container-id="chats">${row(first, 'First', false)}${row(second, 'Second', false)}${row(standalone, 'Standalone', false)}</section>
    </nav>
    <div data-request-input-activity-root>
      <div data-above-composer-conversation-id="${first}" hidden></div>
      <div data-turn-key="turn"><div data-local-conversation-final-assistant>
        <h4 data-conversation-role="assistant">Codex</h4>
        <div data-markdown-text-style="assistant-message"><h3>Current reply</h3><ul><li>One</li><li>Two</li></ul><button>Copy</button>
          <span data-file-reference data-prompt-link-href="/Users/example/workspace/发布%20文件.zip"
            data-prompt-link-label="发布文件"><button aria-label="Open">发布文件</button></span></div>
      </div><div data-markdown-text-style="assistant-message">Unwrapped progress message</div></div>
      <div data-codex-composer-root>
        <div data-composer-input><div contenteditable="true" aria-label="Draft" style="min-height: 24px; white-space: pre-wrap"></div></div>
        <div data-composer-attachments>
          <div data-composer-attachments-scroll-container><div data-composer-attachments-row></div></div>
          <span aria-hidden="true">Attachment rail layout</span>
        </div>
        <button aria-label="Send">Send</button>
        <button data-composer-navigation-target="permissions" aria-controls="permissions-menu">Ask for approval</button>
      </div>
      <div data-codex-approval-surface>
        <pre>Read a fixture</pre><button>Allow once<kbd aria-hidden="true">Enter</kbd></button>
        <button>Allow this conversation</button><button>Always allow</button><button>Deny</button>
      </div>
    </div>
    <script>
      const rows = [...document.querySelectorAll('[data-app-action-sidebar-thread-row]')];
      const owner = document.querySelector('[data-above-composer-conversation-id]');
      for (const row of rows) row.querySelector('button').onclick = () => {
        rows.forEach(item => item.setAttribute('data-app-action-sidebar-thread-selected', String(item === row)));
        owner.setAttribute('data-above-composer-conversation-id', row.getAttribute('data-app-action-sidebar-thread-id').slice(6));
      };
      const draft = document.querySelector('[contenteditable]');
      const attachments = document.querySelector('[data-composer-attachments-row]');
      const nativeChips = '[plugin-mention-path], [skill-mention-path]';
      draft.pmViewDesc = {
        get node() {
          return {
            type: { schema: { nodes: { pluginMention: {}, skillMention: {} } } },
            content: { size: draft.textContent.length },
            textBetween() {
              const copy = draft.cloneNode(true);
              copy.querySelectorAll(nativeChips).forEach(chip => chip.remove());
              return copy.querySelector('p') ? [...copy.querySelectorAll('p')].map(p => p.textContent).join('\\n') : copy.textContent;
            },
            descendants(visit) {
              for (const node of draft.querySelectorAll(nativeChips)) {
                const kind = node.hasAttribute('plugin-mention-path') ? 'plugin' : 'skill';
                visit({ type: { name: kind + 'Mention', spec: { inlineMention: true } }, attrs: {
                  name: node.getAttribute(kind + '-mention-name'), path: node.getAttribute(kind + '-mention-path')
                } });
              }
            }
          };
        }
      };
      function addAttachment(name, imageUrl) {
        const tile = document.createElement('div');
        tile.className = 'composer-attachment-surface';
        if (imageUrl) {
          const image = document.createElement('img');
          image.alt = 'Preview';
          image.src = imageUrl;
          image.width = 10;
          image.height = 10;
          const surface = document.createElement('span');
          surface.className = 'composer-attachment-surface';
          surface.append(image);
          tile.append(surface);
        } else {
          tile.textContent = name;
        }
        const remove = document.createElement('button');
        remove.setAttribute('aria-label', draft.dataset.genericPreview ? 'Remove image' :
          draft.dataset.quotedRemoval ? '移除“' + name + '”' : 'Remove ' + name);
        remove.textContent = 'Remove';
        remove.onclick = () => tile.remove();
        tile.append(remove);
        attachments.append(tile);
      }
      function addFile(file) {
        if (!draft.dataset.inlinePreview) return addAttachment(file.name, URL.createObjectURL(file));
        const reader = new FileReader();
        reader.onload = () => addAttachment(file.name, reader.result);
        reader.readAsDataURL(file);
      }
      draft.addEventListener('paste', event => {
        const html = event.clipboardData.getData('text/html');
        if (html) {
          if (draft.dataset.stripReferences) draft.textContent = event.clipboardData.getData('text/plain');
          else draft.innerHTML = html;
          return;
        }
        if (draft.dataset.dropOnly) return;
        if (draft.dataset.requireFocus && document.activeElement !== draft) return;
        for (const file of event.clipboardData.files) addFile(file);
      });
      draft.addEventListener('drop', event => {
        event.preventDefault();
        for (const file of event.dataTransfer.files) addFile(file);
      });
      document.querySelector('button[aria-label="Send"]').onclick = () => {
        const message = document.createElement('div');
        message.setAttribute('data-local-conversation-user-anchor', '');
        const heading = document.createElement('h4');
        heading.dataset.conversationRole = 'user';
        heading.textContent = '我';
        const bubble = document.createElement('div');
        bubble.setAttribute('data-user-message-bubble', '');
        bubble.style.whiteSpace = 'pre-wrap';
        if (draft.querySelector(nativeChips)) bubble.append(...draft.cloneNode(true).childNodes);
        else {
          const value = draft.innerText;
          const slash = String.fromCharCode(92);
          bubble.textContent = draft.dataset.escapeAnswer ? value.replaceAll(slash, slash.repeat(4)).replaceAll('<', slash.repeat(3) + '<') : value;
        }
        message.append(heading, bubble);
        message.dataset.files = [...attachments.children].map(tile => tile.querySelector('button').ariaLabel).join(',');
        document.querySelector('[data-turn-key]').append(message);
        draft.innerText = '';
        attachments.replaceChildren();
      };
      document.querySelectorAll('[data-codex-approval-surface] button').forEach(button => {
        button.onclick = () => { document.body.dataset.decision = button.textContent; button.parentNode.remove(); };
      });
      const permissions = document.querySelector('[data-composer-navigation-target="permissions"]');
      function showPermission(title) {
        const hint = document.getElementById(permissions.getAttribute('aria-describedby'));
        if (hint) hint.textContent = title;
        else permissions.textContent = title;
      }
      permissions.onclick = () => {
        const menu = document.createElement('div');
        menu.id = 'permissions-menu';
        menu.setAttribute('role', 'menu');
        for (const title of ['Ask for approval', 'Approve for me', 'Full access', 'Custom (config.toml)']) {
          const item = document.createElement('button');
          item.setAttribute('role', 'menuitem');
          const heading = document.createElement('span');
          heading.textContent = title;
          item.append(heading, ' Native permission option');
          item.disabled = title.startsWith('Custom');
          item.onclick = () => {
            menu.remove();
            if (title !== 'Full access') {
              showPermission(title);
              return;
            }
            const confirm = document.createElement('div');
            confirm.setAttribute('role', 'dialog');
            confirm.innerHTML = '<h3>Turn on Full Access?</h3><button type="submit">Confirm</button>';
            confirm.querySelector('button').onclick = () => { showPermission(title); confirm.remove(); };
            document.body.append(confirm);
          };
          menu.append(item);
        }
        document.body.append(menu);
      };
      document.addEventListener('keydown', event => {
        if (event.key === 'Escape') document.getElementById('permissions-menu')?.remove();
      });
    </script>` }));
  await page.goto(origin + '/');

  let interruptCleanup = false;
  const renderer = new Proxy(page, { get(target, name) {
    if (name === 'evaluate') return (code, args) => {
      if (interruptCleanup && args?.action === 'cleanup-draft') throw new Error('CDP disconnected during cleanup');
      return target.evaluate(code, args);
    };
    const value = target[name];
    return typeof value === 'function' ? value.bind(target) : value;
  } });
  const connection = { contexts: () => [{ pages: () => [renderer] }], once: browser.once.bind(browser) };
  const desktop = createCdpDesktop('http://127.0.0.1:9222', { connect: async () => connection, isPage: url => url === origin + '/' });
  const { threads, workspaces, desktopThreadId } = await desktop.index();
  assert.equal(desktopThreadId, first);
  assert.equal(await desktop.activeThreadId(), first);
  assert.equal(threads.length, 4);
  assert.deepEqual(Object.fromEntries(threads.map(thread => [thread.id, thread.workspaceId])), {
    [first]: 'project:score', [second]: 'project:other', [legacy]: 'project:score', [standalone]: 'unassigned'
  });
  assert.equal(threads[0].pinned, true);
  assert.deepEqual(workspaces.map(({ name, count }) => [name, count]), [
    ['评分项目', 2], ['Other', 1], ['Collapsed', 0], ['无工作区', 1]
  ]);
  const [reply, intermediate] = (await desktop.snapshot(first)).items;
  const modeSwitch = page.locator('#mode-switch');
  await modeSwitch.evaluate(button => button.setAttribute('aria-label', '切换模式，当前模式：ChatGPT'));
  assert.equal((await desktop.index()).desktopThreadId, undefined);
  assert.equal(await desktop.snapshot(first), undefined);
  await assert.rejects(() => desktop.open(first), { code: 'DESKTOP_MODE_MISMATCH' });
  await modeSwitch.evaluate(button => button.setAttribute('aria-label', '切换模式，当前模式：Codex'));
  assert.ok(await desktop.snapshot(first));
  assert.match(reply.text, /^Current reply.*One.*Two/s);
  assert.match(reply.html, /<h3>Current reply<\/h3><ul>/);
  assert.match(reply.html, /<a href="\/Users\/example\/workspace\/发布%20文件\.zip" data-file-reference="">发布文件<\/a>/);
  assert.doesNotMatch(reply.text + reply.html, /Codex|Copy/);
  assert.equal(reply.phase, 'final_answer');
  assert.equal(intermediate.text, 'Unwrapped progress message');
  assert.equal(intermediate.phase, 'commentary');
  await page.evaluate(() => {
    const block = document.createElement('div');
    block.id = 'image-answer';
    block.dataset.markdownTextStyle = 'assistant-message';
    block.innerHTML = `<button><span data-file-reference data-prompt-link-href="/D:/project/截图.png">
      <img src="blob:desktop-only" alt="预览"></span>打开</button>
      <button><img src="./second.png" alt="第二张"></button><span hidden><img src="hidden.png"></span>`;
    document.querySelector('[data-turn-key="turn"]').append(block);
  });
  const photo = (await desktop.snapshot(first)).items.at(-1);
  assert.equal(photo.text, '');
  assert.match(photo.html, /<img src="\/D:\/project\/截图.png" alt="预览">/);
  assert.match(photo.html, /<img src=".\/second.png"/);
  assert.doesNotMatch(photo.html, /blob:|hidden.png|button|打开/);
  await page.locator('#image-answer').evaluate(node => node.remove());
  await page.evaluate(() => {
    const turn = document.createElement('div');
    turn.dataset.turnKey = 'same-native-turn';
    for (const id of ['first-send', 'first-send', 'second-send']) {
      const wrapper = document.createElement('div');
      wrapper.dataset.historyMessageId = id;
      const bubble = document.createElement('span');
      bubble.dataset.userMessageBubble = '';
      bubble.textContent = 'Same prompt';
      wrapper.append(bubble);
      turn.append(wrapper);
    }
    document.body.append(turn);
  });
  const visiblePrompts = (await desktop.snapshot(first)).items.filter(item => item.kind === 'userMessage');
  assert.deepEqual(visiblePrompts.map(item => [item.id, item.text]), [
    ['first-send', 'Same prompt'], ['second-send', 'Same prompt']
  ]);
  await page.locator('[data-turn-key="same-native-turn"]').evaluate(turn => turn.remove());
  await assert.rejects(desktop.send(second, { text: 'Wrong thread' }));

  await desktop.open(second);
  await page.evaluate(id => {
    document.body.insertAdjacentHTML('beforeend', `
      <aside id="side-chat" data-app-shell-focus-area="right-panel">
        <section data-request-input-activity-root>
          <div data-above-composer-conversation-id="${id}" hidden></div>
          <div data-turn-key="side-turn"><div data-user-message-bubble>Side chat message</div></div>
          <div data-codex-composer-root>
            <div data-composer-input><textarea aria-label="Side chat draft">Keep this draft</textarea></div>
            <button aria-label="Send" onclick="window.sideChatSent = true">Send</button>
          </div>
          <div data-thread-opening-skeleton>Loading side chat</div>
          <div data-codex-approval-surface>
            <pre>Side chat action</pre><button>Allow once</button><button>Deny</button>
          </div>
        </section>
        <a aria-current="page" href="codex://threads/${id}">Side chat link</a>
      </aside>`);
  }, first);
  const view = await desktop.snapshot(second);
  assert.equal(view.title, 'Second');
  assert.equal(view.canSend, true);
  assert.equal(view.items.some(item => item.text === 'Side chat message'), false);
  assert.equal(view.approvals.length, 1);
  assert.equal(await desktop.snapshot(first), undefined);
  await assert.rejects(desktop.permissionSettings(first));
  assert.deepEqual(await desktop.permissionSettings(second), { current: 'manual', modes: ['manual', 'auto-review', 'full-access'] });
  assert.equal(await page.getByRole('menu').count(), 0);
  await desktop.setPermissionMode(second, { permissionMode: 'auto-review' });
  assert.equal((await desktop.snapshot(second)).currentPermission, 'auto-review');
  assert.throws(() => desktop.setPermissionMode(second, { permissionMode: 'full-access' }), { status: 400 });
  await desktop.setPermissionMode(second, { permissionMode: 'full-access', confirmFullAccess: true });
  assert.equal((await desktop.snapshot(second)).currentPermission, 'full-access');

  const permission = page.locator('[data-composer-navigation-target="permissions"]');
  await permission.evaluate(button => {
    const hint = document.createElement('span');
    hint.id = 'permission-hint';
    hint.hidden = true;
    hint.textContent = button.textContent;
    button.setAttribute('aria-label', 'Change permissions');
    button.setAttribute('aria-describedby', hint.id);
    button.replaceChildren(document.createElementNS('http://www.w3.org/2000/svg', 'svg'));
    button.after(hint);
  });
  assert.equal(await permission.textContent(), '');
  assert.equal((await desktop.snapshot(second)).currentPermission, 'full-access');
  assert.equal((await desktop.permissionSettings(second)).current, 'full-access');
  await desktop.setPermissionMode(second, { permissionMode: 'manual' });
  assert.equal((await desktop.snapshot(second)).currentPermission, 'manual');
  const draft = page.getByLabel('Draft', { exact: true });
  await draft.evaluate(node => {
    node.innerHTML = '<span data-cumberbatch inert aria-hidden="true"><span class="cumberbatch-content">Continue reviewing<br>the result.</span><kbd>Press Tab to accept</kbd></span>';
  });
  assert.equal((await desktop.snapshot(second)).suggestedReply, 'Continue reviewing\nthe result.');
  assert.equal(await desktop.snapshot(first), undefined);
  await draft.evaluate(node => { node.append('My own draft'); });
  assert.equal((await desktop.snapshot(second)).suggestedReply, undefined);
  await draft.fill('Desktop draft');
  await page.evaluate(() => addAttachment('Existing document'));
  await assert.rejects(desktop.send(first, { text: 'Wrong thread again' }));
  assert.equal(await draft.innerText(), 'Desktop draft');
  assert.equal(await page.getByRole('button', { name: 'Remove Existing document' }).count(), 1);
  const mobileText = 'Reply from mobile\n  with indentation';
  const conflict = await desktop.draftConflict(second);
  assert.equal(conflict.text, 'Desktop draft');
  assert.equal(conflict.plain, false);
  await draft.fill('Changed after confirmation');
  await assert.rejects(desktop.send(second, { text: mobileText, draftCheck: { protect: true, token: conflict.token } }), /草稿已变化/);
  assert.equal(await draft.innerText(), 'Changed after confirmation');
  const replacement = await desktop.draftConflict(second);
  await page.getByRole('button', { name: 'Send', exact: true }).first().evaluate(button => {
    button.disabled = true;
    setTimeout(() => { button.disabled = false; }, 1300);
  });
  await desktop.send(second, { text: mobileText, draftCheck: { protect: true, token: replacement.token } });
  assert.equal(await page.getByLabel('Side chat draft').inputValue(), 'Keep this draft');
  assert.equal(await page.evaluate(() => Boolean(window.sideChatSent)), false);
  await page.locator('#side-chat').evaluate(node => node.remove());
  assert.equal((await desktop.snapshot(second)).items.at(-1).text, mobileText);
  assert.equal(await page.locator('[data-local-conversation-user-anchor]').last().getAttribute('data-files'), '');
  assert.equal(await page.getByRole('button', { name: 'Remove Existing document' }).count(), 0);
  await draft.evaluate(node => {
    node.innerHTML = '<span plugin-mention-name="test" plugin-mention-path="plugin://test@fixture">Test</span> 桌面原稿';
  });
  await page.evaluate(() => addAttachment('Keep me'));
  const staleAttachment = await desktop.draftConflict(second);
  await page.getByRole('button', { name: 'Remove Keep me' }).evaluate(node => node.setAttribute('aria-label', 'Remove Changed'));
  await assert.rejects(desktop.sendDraft(second, staleAttachment.token), /草稿已变化/);
  await page.getByRole('button', { name: 'Remove Changed' }).evaluate(node => node.setAttribute('aria-label', 'Remove Keep me'));
  const native = await desktop.draftConflict(second);
  await assert.rejects(desktop.sendDraft(second, 'wrong-token'), /草稿已变化/);
  const desktopOnly = await desktop.sendDraft(second, native.token);
  assert.equal(desktopOnly.text, '桌面原稿');
  assert.equal(desktopOnly.mentions[0].path, 'plugin://test@fixture');
  assert.equal(await page.locator('[data-local-conversation-user-anchor]').last().getAttribute('data-files'), 'Remove Keep me');
  await assert.rejects(desktop.sendDraft(second, native.token), /草稿已变化/);
  await draft.fill('不能误判为成功');
  const unrelated = await desktop.draftConflict(second);
  await page.getByRole('button', { name: 'Send', exact: true }).evaluate(button => {
    button.addEventListener('click', event => {
      event.stopImmediatePropagation();
      const bubble = document.createElement('div');
      bubble.setAttribute('data-user-message-bubble', '');
      bubble.textContent = '另一条消息';
      document.querySelector('[data-turn-key]').append(bubble);
    }, { once: true, capture: true });
  });
  await assert.rejects(desktop.sendDraft(second, unrelated.token), /尚未确认/);
  assert.equal(await draft.innerText(), '不能误判为成功');

  await draft.fill('恢复的草稿');
  const restored = await desktop.draftConflict(second);
  await draft.evaluate(node => node.addEventListener('input', () => { node.textContent = '恢复的草稿'; }, { once: true }));
  await desktop.send(second, { text: '替换内容', draftCheck: { protect: true, token: restored.token } });
  assert.equal((await desktop.snapshot(second)).items.at(-1).text, '替换内容');
  await draft.fill('已确认的草稿');
  const interrupted = await desktop.draftConflict(second);
  await draft.evaluate(node => node.addEventListener('input', () => { node.textContent = '刚刚在桌面输入'; }, { once: true }));
  await assert.rejects(desktop.send(second, { text: '不能覆盖新输入', draftCheck: { protect: true, token: interrupted.token } }),
    { beforeSend: true });
  assert.equal(await draft.innerText(), '刚刚在桌面输入');

  await draft.evaluate(dom => {
    const state = {
      doc: dom.pmViewDesc.node,
      schema: { nodes: { paragraph: { create: (_, line) => line ?? '' } }, text: line => line },
      tr: { replaceWith: (from, to, blocks) => ({ setMeta: () => ({ from, to, blocks }) }) }
    };
    const view = { dom, state, dispatch({ from, to, blocks }) {
      if (from !== 0 || to !== state.doc.content.size) throw new Error('Incomplete replacement');
      dom.innerText = blocks.join('\n');
      state.doc = { ...dom.pmViewDesc.node, textBetween: () => blocks.join('\n') };
      dom.dataset.nativeWrite = 'true';
    } };
    dom.closest('[data-composer-input]').__reactFiber$fixture = { memoizedProps: { composerController: { view } } };
  });
  const confirmed = await desktop.draftConflict(second);
  const mergedText = confirmed.text + '\n\n保留换行';
  await desktop.send(second, { text: mergedText, draftCheck: { protect: true, token: confirmed.token } });
  assert.equal(await draft.getAttribute('data-native-write'), 'true');
  assert.equal((await desktop.snapshot(second)).items.at(-1).text, mergedText);
  await draft.evaluate(dom => { delete dom.closest('[data-composer-input]').__reactFiber$fixture; });
  const answer = { question: '保留历史流水吗？', answer: '保留历史流水，拦截删除' };
  const answerRows = [{
    questionItemId: JSON.stringify(['request_user_input_async', 'fixture', 0]), ...answer
  }];
  await draft.evaluate(node => { node.dataset.escapeAnswer = 'true'; });
  await desktop.send(second, { text: '<send_user_message_question_reply>\n' + JSON.stringify(answerRows) + '\n</send_user_message_question_reply>' });
  const shownAnswer = (await desktop.snapshot(second)).items.at(-1);
  assert.deepEqual(shownAnswer.questionReplies, [answer]);
  assert.equal(shownAnswer.text, answer.question + '：' + answer.answer);
  await draft.evaluate(node => { delete node.dataset.escapeAnswer; });
  assert.deepEqual(view.approvals[0].choices, ['accept', 'acceptForSession', 'alwaysAllow', 'decline']);
  await desktop.approve(second, { id: view.approvals[0].id, decision: 'acceptForSession' });
  assert.equal(await page.locator('body').getAttribute('data-decision'), 'Allow this conversation');
  assert.deepEqual((await desktop.snapshot(second)).approvals, []);

  const folder = await mkdtemp(join(tmpdir(), 'morai-image-test-'));
  const path = join(folder, 'pixel.png');
  t.after(async () => { await unlink(path).catch(() => {}); await rmdir(folder); });
  await writeFile(path, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII=', 'base64'));
  const desktopSend = page.getByRole('button', { name: 'Send', exact: true });
  await desktopSend.evaluate(node => { node.disabled = true; });
  await assert.rejects(desktop.send(second, { text: 'Interrupted before submitting\nwith a second line' }, [{ path, name: 'staged.png', mime: 'image/png' }]),
    { beforeSend: true });
  assert.equal((await draft.innerText()).trim(), '');
  assert.equal(await page.getByRole('button', { name: 'Remove staged.png' }).count(), 0);
  assert.equal(await page.getByText('Interrupted before submitting').count(), 0);
  interruptCleanup = true;
  await assert.rejects(desktop.send(second, { text: 'Left behind when cleanup disconnected' }), { beforeSend: true });
  assert.equal(await draft.innerText(), 'Left behind when cleanup disconnected');
  interruptCleanup = false;
  await desktopSend.evaluate(node => { node.disabled = false; });
  await desktop.send(second, { text: 'Recovered after reconnect' });
  assert.equal(await page.locator('[data-local-conversation-user-anchor]').getByText('Left behind when cleanup disconnected', { exact: true }).count(), 0);
  assert.equal(await page.locator('[data-local-conversation-user-anchor]').getByText('Recovered after reconnect', { exact: true }).count(), 1);
  await draft.evaluate(node => node.addEventListener('input', () => { node.textContent = 'User took over'; }, { once: true }));
  await desktop.send(second, { text: 'Draft changed during staging' });
  assert.equal((await desktop.snapshot(second)).items.at(-1).text, 'Draft changed during staging');
  await page.evaluate(() => addAttachment('old.png', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXioAAAAASUVORK5CYII='));
  await desktop.send(second, { text: 'Two images' }, [{ path, name: 'one.png', mime: 'image/png' }, { path, name: 'two.png', mime: 'image/png' }]);
  assert.equal(await page.locator('[data-local-conversation-user-anchor]').last().getAttribute('data-files'), 'Remove one.png,Remove two.png');
  await draft.evaluate(node => { node.dataset.genericPreview = 'true'; node.dataset.requireFocus = 'true'; });
  await desktopSend.focus();
  await desktop.send(second, { text: 'Image with a generic preview label' }, [{ path, name: 'generic.png', mime: 'image/png' }]);
  assert.equal(await page.locator('[data-local-conversation-user-anchor]').last().getAttribute('data-files'), 'Remove image');
  await draft.evaluate(node => { node.dataset.inlinePreview = 'true'; });
  await desktop.send(second, { text: 'Inline preview with data URL fetch blocked' }, [{ path, name: 'inline.png', mime: 'image/png' }]);
  assert.equal(await page.locator('[data-local-conversation-user-anchor]').last().getAttribute('data-files'), 'Remove image');
  await draft.evaluate(node => { delete node.dataset.genericPreview; node.dataset.quotedRemoval = 'true'; });
  await desktop.send(second, {}, [{ path, name: '带中文的图片.png', mime: 'image/png' }]);
  assert.equal(await page.locator('[data-local-conversation-user-anchor]').last().getAttribute('data-files'), '移除“带中文的图片.png”');
  await draft.evaluate(node => { delete node.dataset.inlinePreview; delete node.dataset.quotedRemoval; node.dataset.genericPreview = 'true'; });
  await draft.evaluate(node => { node.dataset.dropOnly = 'true'; });
  await desktop.send(second, {}, [{ path, name: 'drop-only.png', mime: 'image/png' }]);
  assert.equal(await page.locator('[data-local-conversation-user-anchor]').last().getAttribute('data-files'), 'Remove image');
  await draft.evaluate(node => { delete node.dataset.genericPreview; delete node.dataset.requireFocus; delete node.dataset.dropOnly; });

  const references = [
    { kind: 'plugin', name: 'browser-tool', label: 'Browser Tool', path: 'plugin://browser-tool@fixture' },
    { kind: 'skill', name: 'parse', label: '解析能力', path: 'C:\\skills\\A & B\\SKILL.md' }
  ];
  await draft.evaluate(node => { node.innerHTML = '<span plugin-mention-name="old" plugin-mention-path="plugin://old@fixture">Old</span> Old text'; });
  await desktop.send(second, { text: 'Use <literal>& symbols', references }, [{ path, name: 'referenced.png', mime: 'image/png' }]);
  const latest = page.locator('[data-local-conversation-user-anchor]').last();
  assert.equal(await latest.locator('[plugin-mention-path]').getAttribute('plugin-mention-path'), references[0].path);
  assert.equal(await latest.locator('[skill-mention-path]').getAttribute('skill-mention-path'), references[1].path);
  assert.equal(await latest.getAttribute('data-files'), 'Remove referenced.png');
  assert.equal((await desktop.snapshot(second)).items.at(-1).text, 'Use <literal>& symbols');
  assert.deepEqual((await desktop.snapshot(second)).items.at(-1).references, references.map(({ kind, label }) => ({ kind, label })));
  await desktop.send(second, { text: '', references: [references[1]] });
  assert.equal((await desktop.snapshot(second)).items.at(-1).text, '');
  assert.deepEqual((await desktop.snapshot(second)).items.at(-1).references, [{ kind: 'skill', label: '解析能力' }]);
  await draft.evaluate(node => { node.dataset.stripReferences = 'true'; });
  await assert.rejects(desktop.send(second, { text: 'Do not send as plain text', references }), { beforeSend: true });
  assert.equal(await page.getByText('Do not send as plain text', { exact: true }).count(), 0);
  await draft.evaluate(node => { delete node.dataset.stripReferences; });

  const owner = {};
  await draft.scrollIntoViewIfNeeded();
  const frame = await desktop.remoteFrame(owner, second);
  assert.equal(frame.threadId, second);
  assert.equal(frame.image.subarray(0, 2).toString('hex'), 'ffd8');
  const field = await page.getByLabel('Draft').boundingBox();
  const { width, height } = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  assert.deepEqual([frame.width, frame.height], [width, height]);
  const tap = { frame: frame.id, kind: 'tap', x: (field.x + field.width / 2) / width, y: (field.y + field.height / 2) / height };
  assert.ok(frame.textTargets.some(([left, top, right, bottom]) =>
    tap.x * width >= left && tap.x * width < right && tap.y * height >= top && tap.y * height < bottom));
  await assert.rejects(desktop.remoteAction({}, tap), { status: 410 });
  const focus = await desktop.remoteAction(owner, tap);
  assert.equal(focus.tappedText, true);
  assert.ok(focus.textFocus);
  await assert.rejects(desktop.remoteAction(owner, tap), { status: 410 });
  const prompt = await desktop.remoteFrame(owner, second);
  assert.equal(prompt.textFocus, focus.textFocus);
  await desktop.remoteAction(owner, { frame: prompt.id, kind: 'text', text: 'Remote draft' });
  assert.equal(await page.getByLabel('Draft').innerText(), 'Remote draft');

  const scrollArea = await page.evaluateHandle(() => {
    const area = document.createElement('div');
    area.style.cssText = 'position:fixed; z-index:10; inset:0 auto auto 0; width:120px; height:100px; overflow:auto';
    area.append(document.createElement('div'));
    area.firstElementChild.style.height = '2000px';
    document.body.append(area);
    return area;
  });
  const scroll = { kind: 'scroll', x: 40 / width, y: 40 / height };
  let scrollFrame = await desktop.remoteFrame(owner, second);
  await assert.rejects(desktop.remoteAction(owner, {
    ...scroll, frame: scrollFrame.id, direction: 1, distance: height + 1
  }), { status: 400 });
  await desktop.remoteAction(owner, { ...scroll, frame: scrollFrame.id, direction: 1, distance: 140 });
  await page.waitForFunction(node => node.scrollTop === 140, scrollArea);
  scrollFrame = await desktop.remoteFrame(owner, second);
  await desktop.remoteAction(owner, { ...scroll, frame: scrollFrame.id, direction: -1, distance: 50 });
  await page.waitForFunction(node => node.scrollTop === 90, scrollArea);
  scrollFrame = await desktop.remoteFrame(owner, second);
  await desktop.remoteAction(owner, { ...scroll, frame: scrollFrame.id, direction: 1 });
  await page.waitForFunction(({ node, expected }) => Math.abs(node.scrollTop - expected) <= 1,
    { node: scrollArea, expected: 90 + Math.min(560, height * 0.75) });
  await scrollArea.evaluate(node => node.remove());
  await scrollArea.dispose();

  const stale = await desktop.remoteFrame(owner, second);
  await page.getByRole('button', { name: 'First', exact: true }).first().click();
  await assert.rejects(desktop.remoteAction(owner, { frame: stale.id, kind: 'key', key: 'Enter' }), { status: 410 });

  const dimensions = () => page.evaluate(() => [innerWidth, innerHeight]);
  const before = await dimensions();
  const baseline = await desktop.remoteFrame(owner, first);
  assert.equal(baseline.layout, 'desktop');
  await assert.rejects(desktop.remoteAction(owner, {
    frame: baseline.id, kind: 'viewport', layout: 'portrait', width: 1050, height: 480
  }), { status: 400 });
  await assert.rejects(desktop.remoteAction(owner, { frame: baseline.id, kind: 'viewport', layout: 'portrait' }, () => false), { status: 403 });
  assert.deepEqual(await dimensions(), before);
  const fresh = await desktop.remoteFrame(owner, first);
  await desktop.remoteAction(owner, { frame: fresh.id, kind: 'viewport', layout: 'portrait', width: 480, height: 1050 });
  assert.deepEqual(await dimensions(), [480, 1050]);
  const portrait = await desktop.remoteFrame(owner, first);
  assert.equal(portrait.layout, 'portrait');
  assert.deepEqual([portrait.width, portrait.height], [480, 1050]);
  await desktop.remoteAction(owner, { frame: portrait.id, kind: 'viewport', layout: 'landscape', width: 1080, height: 720 });
  assert.deepEqual(await dimensions(), [1080, 720]);
  const landscape = await desktop.remoteFrame(owner, first);
  assert.equal(landscape.layout, 'landscape');
  await desktop.remoteAction(owner, { frame: landscape.id, kind: 'viewport', layout: 'desktop' });
  assert.deepEqual(await dimensions(), before);
});

test('CDP negotiates a WebRTC video track and keeps screenshots available after closing it', {
  skip: !executablePath && 'Chromium unavailable', timeout: 20000
}, async t => {
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const receiver = await browser.newPage();
  await receiver.setContent('<video muted playsinline></video>');
  const source = await browser.newPage({ viewport: { width: 640, height: 480 } });
  const origin = 'https://morai-video.fixture';
  await source.route(origin + '/', route => route.fulfill({
    contentType: 'text/html',
    body: `<button aria-label="Codex">Codex</button><div data-codex-composer-root><div data-composer-input>
      <textarea></textarea></div></div><div id="wheel-target" data-app-action-timeline-scroll style="position:fixed;inset:0 auto auto 0;width:120px;height:100px;overflow:auto">
      <div class="animate-spin-slow" style="height:10px"></div><div style="height:2000px"></div></div><div id="motion"></div>
      <script>let count=0;window.motionTimer=setInterval(()=>document.querySelector('#motion').textContent=String(++count),80)</script>`
  }));
  await source.goto(origin + '/');
  const desktop = createCdpDesktop('fixture', { connect: async () => browser, isPage: url => url === origin + '/' });
  const createOffer = () => receiver.evaluate(async () => {
    window.remotePeer?.close();
    const peer = window.remotePeer = new RTCPeerConnection();
    window.scrollChannel = peer.createDataChannel('morai-scroll', { maxPacketLifeTime: 120 });
    const video = document.querySelector('video');
    peer.ontrack = event => {
      video.srcObject = event.streams[0];
      void video.play().catch(() => {});
    };
    peer.addTransceiver('video', { direction: 'recvonly' });
    await peer.setLocalDescription(await peer.createOffer());
    await new Promise(resolve => {
      const timer = setTimeout(resolve, 1600);
      function check() {
        if (peer.iceGatheringState === 'complete') { clearTimeout(timer); resolve(); }
      }
      peer.addEventListener('icegatheringstatechange', check);
      check();
    });
    return peer.localDescription.sdp;
  });
  const offer = await createOffer();
  const owner = {};
  await assert.rejects(desktop.openRemoteVideo(owner, { offer, fps: 75 }, () => true), { status: 400 });
  await assert.rejects(desktop.openRemoteVideo(owner, { offer }, () => false), { status: 403 });
  await assert.rejects(desktop.openRemoteVideo(owner, { offer, fps: 90, requireFps: true }, () => true), { status: 422 });
  const video = await desktop.openRemoteVideo(owner, { offer }, () => true);
  assert.equal(video.scrollPipeline, true);
  t.after(() => desktop.closeRemoteVideo(owner, video.id));
  await receiver.evaluate(answer => window.remotePeer.setRemoteDescription({ type: 'answer', sdp: answer }), video.answer);
  await receiver.waitForFunction(async () => [...(await window.remotePeer.getStats()).values()].some(
    report => report.type === 'inbound-rtp' && report.kind === 'video' && report.framesDecoded >= 2), null, { timeout: 9000 });
  const frame = await desktop.remoteFrame(owner, undefined, { videoId: video.id });
  assert.deepEqual([frame.width, frame.height], [640, 480]);
  assert.equal(frame.image, undefined);
  assert.equal(frame.targetFps, 60);
  assert.equal(frame.historyPending, true);
  await assert.rejects(desktop.remoteFrame({}, undefined, { videoId: video.id }), { status: 410 });
  const wheel = { frame: frame.id, kind: 'scroll', continuous: true, direction: 1, distance: 75, x: .1, y: .1 };
  await receiver.waitForFunction(() => window.scrollChannel.readyState === 'open');
  const sendWheel = (sequence, input) => receiver.evaluate(({ sequence, input }) => new Promise((resolve, reject) => {
    const channel = window.scrollChannel;
    const timer = setTimeout(() => reject(new Error('No WebRTC scroll acknowledgment')), 3000);
    channel.addEventListener('message', ({ data }) => {
      clearTimeout(timer);
      resolve(JSON.parse(data));
    }, { once: true });
    channel.send(JSON.stringify({ ...input, sequence }));
  }), { sequence, input });
  assert.deepEqual(await sendWheel(1, { ...wheel, frame: undefined }), { sequence: 1, status: 410 });
  assert.deepEqual(await sendWheel(2, wheel), { sequence: 2, status: 200 });
  await source.waitForFunction(() => document.getElementById('wheel-target').scrollTop === 75);
  await source.locator('#wheel-target').evaluate(timeline => {
    timeline.style.overscrollBehaviorY = 'contain';
    timeline.addEventListener('wheel', event => {
      if (!event.isTrusted || event.deltaY >= 0) return;
      if (event.deltaY === -75) {
        timeline.dataset.approachedWithWheel = 'true';
        return;
      }
      if (timeline.scrollTop > 1) return;
      timeline.querySelector('.animate-spin-slow')?.remove();
      const earlier = document.createElement('p');
      earlier.textContent = 'Earlier message';
      timeline.prepend(earlier);
    }, { passive: true });
  });
  assert.deepEqual(await sendWheel(3, { ...wheel, direction: -1 }), { sequence: 3, status: 200 });
  await source.locator('#wheel-target[data-approached-with-wheel="true"]').waitFor({ timeout: 3000 });
  await source.locator('#wheel-target').evaluate(timeline => { timeline.scrollTop = 0; });
  assert.deepEqual(await sendWheel(4, { ...wheel, direction: -1, distance: 24 }), { sequence: 4, status: 200 });
  await source.getByText('Earlier message', { exact: true }).waitFor({ timeout: 3000 });
  await source.locator('#wheel-target').evaluate(timeline => { timeline.scrollTop = 0; });
  const receipts = await receiver.evaluate(input => new Promise((resolve, reject) => {
    const channel = window.scrollChannel;
    const packets = [];
    const timeout = setTimeout(() => reject(new Error('Missing queued scroll acknowledgments')), 3000);
    channel.onmessage = ({ data }) => {
      packets.push(JSON.parse(data));
      if (packets.length === 3) { clearTimeout(timeout); resolve(packets); }
    };
    for (const sequence of [5, 6, 7]) channel.send(JSON.stringify({ ...input, distance: 20, sequence }));
  }), wheel);
  assert.deepEqual(receipts, [5, 6, 7].map(sequence => ({ sequence, status: 200 })));
  await source.waitForFunction(() => document.getElementById('wheel-target').scrollTop === 60);
  await source.evaluate(() => {
    const input = document.createElement('input');
    input.type = 'password';
    input.id = 'protected-wheel-target';
    input.style.cssText = 'position:fixed;inset:0 auto auto 0;width:120px;height:100px;z-index:1';
    input.addEventListener('wheel', () => { input.dataset.receivedWheel = 'true'; });
    document.body.append(input);
  });
  assert.deepEqual(await sendWheel(8, wheel), { sequence: 8, status: 409 });
  assert.equal(await source.locator('#protected-wheel-target').getAttribute('data-received-wheel'), null);
  await source.locator('#protected-wheel-target').evaluate(input => input.remove());
  await source.setViewportSize({ width: 639, height: 480 });
  assert.deepEqual(await sendWheel(9, wheel), { sequence: 9, status: 409 });
  await source.setViewportSize({ width: 640, height: 480 });
  const scaledDisplay = await source.context().newCDPSession(source);
  await scaledDisplay.send('Emulation.setDeviceMetricsOverride', { width: 640, height: 480, deviceScaleFactor: 1.75, mobile: false });
  try {
    await source.locator('#wheel-target').evaluate(timeline => { timeline.scrollTop = 0; });
    for (let sequence = 10; sequence < 22; sequence++) {
      assert.equal((await sendWheel(sequence, { ...wheel, distance: 3 })).status, 200);
      await source.waitForTimeout(19);
    }
    await source.waitForFunction(() => Math.abs(document.getElementById('wheel-target').scrollTop - 36) < 0.6);
  } finally {
    await scaledDisplay.send('Emulation.clearDeviceMetricsOverride');
    await scaledDisplay.detach();
    await source.setViewportSize({ width: 640, height: 480 });
  }
  await source.locator('#wheel-target').evaluate(timeline => { timeline.scrollTop = 75; });
  await receiver.evaluate(() => window.scrollChannel.close());
  const refreshed = await desktop.remoteFrame(owner, undefined, { videoId: video.id });
  const httpWheel = { ...wheel, frame: refreshed.id, x: 64 / refreshed.width, y: 48 / refreshed.height };
  await assert.rejects(desktop.remoteAction(owner, httpWheel, () => false), { status: 403 });
  await desktop.remoteAction(owner, httpWheel);
  await desktop.remoteAction(owner, httpWheel);
  await source.waitForFunction(() => document.getElementById('wheel-target').scrollTop === 225);
  assert.equal((await desktop.remoteFrame(owner, undefined, { videoId: video.id })).historyPending, false);
  await assert.rejects(desktop.remoteAction(owner, { frame: frame.id, kind: 'tap', x: .1, y: .1 }), { status: 410 });
  await desktop.closeRemoteVideo(owner, video.id);
  await assert.rejects(desktop.remoteAction(owner, wheel), { status: 410 });
  await assert.rejects(desktop.remoteFrame(owner, undefined, { videoId: video.id }), { status: 410 });
  assert.equal((await desktop.remoteFrame(owner)).image.subarray(0, 2).toString('hex'), 'ffd8');
  await source.evaluate(() => clearInterval(window.motionTimer));
  const reopened = await desktop.openRemoteVideo(owner, { offer: await createOffer(), fps: 120 }, () => true);
  t.after(() => desktop.closeRemoteVideo(owner, reopened.id));
  await receiver.evaluate(answer => window.remotePeer.setRemoteDescription({ type: 'answer', sdp: answer }), reopened.answer);
  await receiver.waitForFunction(async () => [...(await window.remotePeer.getStats()).values()].some(
    report => report.type === 'inbound-rtp' && report.kind === 'video' && report.framesDecoded >= 2), null, { timeout: 6500 });
  assert.equal((await desktop.remoteFrame(owner, undefined, { videoId: reopened.id })).targetFps, 60);
});


test('the remote viewer restores swipe settings and reconnects at the saved FPS', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const origin = 'https://morai-video-viewer.fixture';
  const offers = [];
  const offeredLayouts = [];
  const actions = [];
  let screenshotRequests = 0;
  let rejectOffers = false;
  let backgroundCapture = false;
  let pauseFrameRead;
  const allowFirstPreviewUpgrade = Promise.withResolvers();
  t.after(allowFirstPreviewUpgrade.resolve);
  const streams = new Map();
  const vendors = {
    '/vendor/marked.js': import.meta.resolve('marked'),
    '/vendor/dompurify.js': import.meta.resolve('dompurify')
  };
  await page.route(origin + '/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css">' +
        '<dialog id="sheet" class="sheet"><div class="sheet-content"></div></dialog>'
    });
    if (path === '/app.css') return route.fulfill({
      contentType: 'text/css', body: await readFile(new URL('../public/app.css', import.meta.url), 'utf8')
    });
    if (vendors[path] || /^\/[a-z0-9-]+\.js$/.test(path)) return route.fulfill({
      contentType: 'text/javascript',
      body: await readFile(new URL(vendors[path] ?? '../public' + path, import.meta.url), 'utf8')
    });
    if (!path.startsWith('/api/control/')) return route.fulfill({ status: 404 });
    const body = route.request().postDataJSON();
    if (path === '/api/control/video') {
      offers.push([body.fps, body.requireFps]);
      offeredLayouts.push(body.viewport);
      if (offers.length === 1 || rejectOffers) {
        return route.fulfill({ status: 409, json: { error: '这个桌面窗口已在推流。' } });
      }
      const id = 'video-' + offers.length;
      const capture = backgroundCapture ? 'background' : 'native';
      if (offers.length === 4) await allowFirstPreviewUpgrade.promise;
      streams.set(id, { fps: backgroundCapture ? 60 : body.fps, capture, ...body.viewport });
      return route.fulfill({ json: { id, answer: JSON.stringify(body.viewport), capture } });
    }
    if (path === '/api/control/video/close') {
      streams.delete(body.id);
      return route.fulfill({ json: { ok: true } });
    }
    if (path === '/api/control/frame' && !body.videoId) {
      screenshotRequests++;
      if (screenshotRequests === 1) return route.fulfill({ status: 503, json: { error: '截图保底' } });
      return route.fulfill({ contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="390" height="844"></svg>' });
    }
    if (path === '/api/control/action') {
      actions.push(body);
      return route.fulfill({ json: { ok: true, restartVideo: body.kind === 'viewport' } });
    }
    const stream = streams.get(body.videoId);
    if (pauseFrameRead) {
      const paused = pauseFrameRead;
      pauseFrameRead = undefined;
      await paused;
    }
    return route.fulfill({ json: {
      id: 'frame', width: stream.width, height: stream.height, layout: stream.layout,
      layoutWidth: stream.width, layoutHeight: stream.height, layoutCaptureSize: stream.captureSize,
      capture: stream.capture, targetFps: stream.fps,
      streamStats: { time: 500, encoded: 1 }
    } });
  });
  await page.goto(origin);
  await page.evaluate(async () => {
    window.RTCPeerConnection = class extends EventTarget {
      iceGatheringState = 'complete';
      addTransceiver() {}
      createOffer() { return { sdp: 'fixture' }; }
      setLocalDescription(description) { this.localDescription = description; }
      close() {}
      async setRemoteDescription({ sdp }) {
        const video = document.querySelector('video');
        const { width, height } = JSON.parse(sdp);
        Object.defineProperties(video, {
          videoWidth: { configurable: true, value: width },
          videoHeight: { configurable: true, value: height },
          getVideoPlaybackQuality: { configurable: true, value: () => ({ totalVideoFrames: 120, droppedVideoFrames: 6 }) }
        });
        video.hidden = false;
        video.dispatchEvent(new Event('loadeddata'));
      }
      async getStats() { return new Map(); }
    };
    const { showRemoteControl } = await import('/remote-control.js');
    window.openViewer = () => {
      const sheet = document.querySelector('dialog');
      const content = sheet.firstElementChild;
      content.replaceChildren();
      sheet.showModal();
      showRemoteControl({ content, sheet,
        buttonTransparency: Number(localStorage.getItem('button-transparency') ?? '25'),
        saveButtonTransparency: value => localStorage.setItem('button-transparency', value),
        preferredMode: localStorage.getItem('mode') ?? 'screenshots',
        saveMode: mode => localStorage.setItem('mode', mode),
        preferredOffscreen: localStorage.getItem('offscreen') === 'true',
        saveOffscreen: value => localStorage.setItem('offscreen', String(value)),
        preferredFps: Number(localStorage.getItem('fps')),
        saveFps: fps => localStorage.setItem('fps', fps),
        swipeSettings: {
          amplitude: Number(localStorage.getItem('swipe-amplitude') ?? undefined),
          inertia: Number(localStorage.getItem('swipe-inertia') ?? undefined)
        },
        saveSwipeSetting: (name, strength) => localStorage.setItem('swipe-' + name, strength) });
    };
    localStorage.setItem('swipe-amplitude', '110');
    localStorage.setItem('swipe-inertia', '200');
    window.openViewer();
  });
  const overscroll = () => page.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY);
  assert.equal(await overscroll(), 'none');
  assert.equal(await page.locator('.remote-viewport > img').evaluate(image => getComputedStyle(image).touchAction), 'pan-x');
  const toolbar = page.locator('.remote-toolbar');
  const edgeIcon = page.getByRole('button', { name: '展开远程菜单' });
  const openMenu = async () => {
    if (!await toolbar.isVisible()) await edgeIcon.click();
  };
  const click = async name => {
    if (name === '关闭远程画面') await openMenu();
    await page.getByRole('button', { name, exact: true }).evaluate(button => button.click());
  };
  const menuFits = () => page.locator('.remote-actions').evaluate(node =>
    node.clientHeight > 0 && node.scrollHeight - node.clientHeight <= 1 && node.scrollWidth - node.clientWidth <= 1);
  assert.equal(await edgeIcon.getAttribute('data-side'), 'right');
  assert.equal(await toolbar.isVisible(), false);
  await openMenu();
  assert.equal(await toolbar.evaluate(node => getComputedStyle(node).zoom), '0.8');
  const start = await toolbar.boundingBox();
  const grip = await page.getByRole('button', { name: '拖动操作菜单' }).boundingBox();
  const x = grip.x + grip.width / 2, y = grip.y + grip.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(14, y + 17);
  await page.mouse.up();
  const dragged = await toolbar.boundingBox();
  const overlay = await page.locator('.remote-overlays').boundingBox();
  assert(Math.abs(dragged.x - overlay.x) < 1 && Math.abs(dragged.y - start.y - 17) < 1);
  assert(await menuFits());
  const transparency = page.getByRole('slider', { name: '按钮透明度' });
  assert.equal(await transparency.inputValue(), '25');
  assert.equal(await page.locator('.remote-menu-settings > label:last-child > span:first-child').textContent(), '按钮透明度');
  await transparency.fill('40');
  assert.equal(await page.locator('.remote-control').evaluate(node => node.style.getPropertyValue('--remote-button-opacity')), '60%');
  await click('关闭菜单');
  assert.equal(await edgeIcon.getAttribute('data-side'), 'left');
  assert.equal(await toolbar.isVisible(), false);
  await openMenu();
  const menu = page.getByRole('button', { name: '关闭菜单', exact: true });
  assert.equal(await menu.getAttribute('aria-expanded'), 'true');
  await page.touchscreen.tap(45, 750);
  assert.equal(await edgeIcon.getAttribute('aria-expanded'), 'false');
  await openMenu();
  const amplitude = page.getByRole('slider', { name: '滑动幅度' });
  const inertia = page.getByRole('slider', { name: '松手惯性' });
  assert.equal(await amplitude.inputValue(), '100');
  assert.equal(await inertia.inputValue(), '100');
  await amplitude.press('End');
  assert.equal(await amplitude.inputValue(), '300');
  assert.equal(await page.evaluate(() => localStorage.getItem('swipe-amplitude')), '330');
  await amplitude.press('Home');
  await inertia.press('End');
  assert.equal(await amplitude.inputValue(), '0');
  assert.equal(await inertia.inputValue(), '300');
  assert.deepEqual(await page.evaluate(() => [
    localStorage.getItem('swipe-amplitude'), localStorage.getItem('swipe-inertia')
  ]), ['0', '600']);
  await amplitude.fill('160');
  await inertia.press('Home');
  assert.equal(await amplitude.getAttribute('aria-valuetext'), '160%');
  assert.equal(await inertia.getAttribute('aria-valuetext'), '0%');
  await page.getByText('截图保底', { exact: true }).waitFor();
  await click('90 FPS');
  await page.getByText('这个桌面窗口已在推流。 正在重连…', { exact: true }).first().waitFor({ timeout: 3000 });
  await page.waitForFunction(() => document.querySelector('.remote-frame-info summary').textContent.startsWith('WebRTC') &&
    document.querySelector('.remote-transport-detail').hidden);
  assert.equal(screenshotRequests, 1);
  assert.deepEqual(offers, [[90, true], [90, true]]);
  assert.equal(offeredLayouts.at(-1).captureSize, 1920);
  await click('120 FPS');
  await page.waitForFunction(() => document.querySelector('.remote-transport').textContent.includes('120 FPS') &&
    document.querySelector('.remote-transport-detail').hidden);
  assert.deepEqual([...streams.values()].map(stream => stream.fps), [120]);
  assert.equal(await page.locator('.remote-toolbar').evaluate(node => getComputedStyle(node).backdropFilter), 'none');
  const diagnosticToggle = page.locator('.remote-frame-info summary');
  await diagnosticToggle.click();
  await page.waitForFunction(() => {
    const rows = [...document.querySelectorAll('.remote-frame-details dt')];
    const value = name => rows.find(row => row.textContent === name)?.nextElementSibling.textContent;
    return /≈ \d+ Hz/.test(value('手机刷新率估算')) && value('视频播放丢帧') === '6 帧 · 0 帧/秒' &&
      /^\d+ × \d+$/.test(value('视频分辨率'));
  }, null, { timeout: 6000 });
  await diagnosticToggle.click();
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/control/video/close') && response.ok()),
    click('关闭远程画面')
  ]);
  assert.equal(await overscroll(), 'auto');
  await page.evaluate(() => window.openViewer());
  await page.setViewportSize({ width: 390, height: 740 });
  await page.waitForFunction(() => document.querySelector('.remote-control').clientHeight === 740);
  await page.setViewportSize({ width: 390, height: 844 });
  const preview = page.locator('.remote-viewport img');
  await preview.waitFor({ state: 'visible' });
  await page.getByText('截图预览 · 正在建立 WebRTC 连接…', { exact: true }).waitFor();
  allowFirstPreviewUpgrade.resolve();
  await openMenu();
  assert.equal(await transparency.inputValue(), '40');
  assert.equal(await amplitude.inputValue(), '160');
  assert.equal(await inertia.inputValue(), '0');
  await page.waitForFunction(() => document.querySelector('.remote-transport').textContent.includes('120 FPS') &&
    document.querySelector('.remote-transport-detail').hidden);
  assert.deepEqual(offers, [[90, true], [90, true], [120, true], [120, true]]);
  assert.deepEqual(offeredLayouts.at(-1), offeredLayouts.at(-2));
  assert.equal(screenshotRequests, 2);
  assert.equal(await preview.isVisible(), false);

  const video = page.locator('.remote-viewport > video');
  const beforeInput = await video.boundingBox();
  assert.deepEqual(beforeInput, { x: 0, y: 0, width: 390, height: 844 });
  await page.setViewportSize({ width: 390, height: 850 });
  await page.waitForFunction(() => document.querySelector('video').clientHeight === 850);
  await page.waitForTimeout(700);
  assert.equal(offers.length, 4);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => document.querySelector('video').clientHeight === 844);
  await page.touchscreen.tap(45, 750);
  assert.equal(await edgeIcon.getAttribute('aria-expanded'), 'false');
  assert.equal(actions.length, 0);
  assert.equal(await video.evaluate(surface => getComputedStyle(surface).webkitTapHighlightColor), 'rgba(0, 0, 0, 0)');
  const feedback = page.locator('.remote-tap-feedback');
  assert.equal(await feedback.evaluate(node => node.getAnimations().length), 0);
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/control/action') && response.ok()),
    page.touchscreen.tap(102, 520)
  ]);
  assert.equal(await feedback.evaluate(node => node.style.left), '102px');
  assert.equal(await feedback.evaluate(node => node.style.top), '520px');
  assert.equal(actions.at(-1)?.kind, 'tap');
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.remote-tap-feedback')).opacity === '0');
  await openMenu();
  await click('输入文字');
  await page.getByRole('textbox', { name: '远程输入文字' }).fill('第一行\n第二行\n第三行');
  assert.deepEqual(await video.boundingBox(), beforeInput);
  const inputBox = await page.locator('.remote-input').boundingBox();
  assert(inputBox.y + inputBox.height <= beforeInput.height && inputBox.y > beforeInput.height / 2);
  assert(inputBox.x + inputBox.width < beforeInput.width - 56);
  const inputGrip = await page.getByRole('button', { name: '拖动远程输入框' }).boundingBox();
  await page.mouse.move(inputGrip.x + inputGrip.width / 2, inputGrip.y + inputGrip.height / 2);
  await page.mouse.down();
  await page.mouse.move(inputGrip.x + inputGrip.width / 2 + 20, inputGrip.y + inputGrip.height / 2 - 68);
  await page.mouse.up();
  const movedInput = await page.locator('.remote-input').boundingBox();
  assert(Math.abs(movedInput.x - inputBox.x - 20) < 1 && Math.abs(movedInput.y - inputBox.y + 68) < 1);
  await page.getByRole('textbox', { name: '远程输入文字' }).blur();

  const firstLayout = offeredLayouts.at(-1);
  await page.setViewportSize({ width: 450, height: 974 });
  await page.waitForFunction(width => document.querySelector('video').videoWidth > width &&
    document.querySelector('.remote-transport-detail').hidden, firstLayout.width);
  const resized = offeredLayouts.at(-1);
  assert(resized.width > firstLayout.width && resized.height > firstLayout.height);
  assert.equal(resized.layout, 'portrait');
  assert.deepEqual(await video.boundingBox(), { x: 0, y: 0, width: 450, height: 974 });
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForFunction(() => document.querySelector('video').videoWidth > document.querySelector('video').videoHeight &&
    document.querySelector('.remote-transport-detail').hidden);
  assert.equal(offeredLayouts.at(-1).layout, 'landscape');
  assert.deepEqual(await video.boundingBox(), { x: 0, y: 0, width: 844, height: 390 });
  await openMenu();
  assert(await menuFits());

  await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/control/video/close') && response.ok()),
    click('关闭远程画面')
  ]);
  const successfulOfferCount = offers.length;
  rejectOffers = true;
  await page.evaluate(() => window.openViewer());
  await page.locator('.remote-status').filter({ hasText: '可在菜单中点「刷新画面」重试。' }).waitFor({ timeout: 6500 });
  assert.deepEqual(offers.slice(successfulOfferCount), [[120, true], [120, true], [120, true]]);
  assert.equal(screenshotRequests, 3);
  rejectOffers = false;
  await openMenu();
  await click('刷新画面');
  await page.waitForFunction(() => document.querySelector('.remote-transport-detail').hidden);
  assert.deepEqual(offers.at(-1), [120, true]);

  await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/control/video/close') && response.ok()),
    click('关闭远程画面')
  ]);
  backgroundCapture = true;
  await page.evaluate(() => window.openViewer());
  await openMenu();
  await page.getByText('WebRTC · 后台兼容', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: '120 FPS', exact: true }).getAttribute('aria-pressed'), 'true');
  const frameRequest = page.waitForRequest(request => request.url().endsWith('/api/control/frame') && request.postDataJSON()?.videoId, { timeout: 4000 });
  const holdFrame = Promise.withResolvers();
  pauseFrameRead = holdFrame.promise;
  try {
    await frameRequest;
    const count = actions.length;
    const up = page.getByRole('button', { name: '上滚', exact: true });
    assert(await up.isEnabled());
    await up.click();
    assert.equal(actions.length, count);
    const command = page.waitForResponse(response => response.url().endsWith('/api/control/action') && response.ok());
    holdFrame.resolve();
    await command;
    assert.equal(actions.at(-1).direction, -1);
  } finally { holdFrame.resolve(); }
  await page.waitForResponse(response => response.url().endsWith('/api/control/frame') && response.ok());
  await page.touchscreen.tap(520, 292);
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/control/action') && response.ok()),
    page.touchscreen.tap(520, 292)
  ]);
  assert.equal(actions.at(-1).kind, 'tap');

  backgroundCapture = false;
  const previews = screenshotRequests;
  await openMenu();
  await click('离屏竖屏');
  await page.waitForFunction(() => document.querySelector('.remote-transport').textContent === 'WebRTC · 离屏竖屏' &&
    document.querySelector('.remote-transport-detail').hidden);
  const offscreen = offeredLayouts.at(-1);
  assert.equal(offscreen.layout, 'offscreen');
  assert(offscreen.height > offscreen.width);
  assert.deepEqual(offers.at(-1), [120, true]);
  assert.equal(screenshotRequests, previews);
  assert.equal(await page.evaluate(() => localStorage.getItem('offscreen')), 'true');
  await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/control/video/close') && response.ok()),
    click('关闭远程画面')
  ]);
  await page.evaluate(() => window.openViewer());
  await page.waitForFunction(() => document.querySelector('.remote-transport').textContent === 'WebRTC · 离屏竖屏' &&
    document.querySelector('.remote-transport-detail').hidden);
  assert.equal(offeredLayouts.at(-1).layout, 'offscreen');
  assert.equal(screenshotRequests, previews);
});

test('CDP reads and runs the desktop slash menu while preserving existing drafts', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const id = '0195f850-dd81-7292-a814-d06f58eeab05';
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const origin = 'https://morai-slash.fixture';
  await page.route(origin + '/', route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: `
      <section data-request-input-activity-root>
        <div data-above-composer-conversation-id="${id}"></div>
        <div data-codex-composer-root>
          <div data-composer-input>
            <div id="editor" contenteditable="true" style="min-height:24px"></div>
          </div>
        </div>
      </section>
      <div id="menu" role="listbox" data-mention-list-scroll-area hidden></div>
      <div id="dialog" role="dialog" hidden>
        <h2>Command options</h2>
        <label>Command name<input id="command-value" type="text"></label>
        <button id="confirm-command" type="button">Confirm command</button>
        <button id="cancel-command" type="button">Cancel</button>
      </div>
      <div id="mcp" data-mention-list-scroll-area hidden>
        <div data-mention-section-id="mcp-servers">
          <div data-mention-section-items>
            <div aria-disabled="true">
              <div><div>Fixture MCP</div><span class="text-codex-description">Enabled</span></div>
              <div>Authenticated (OAuth)</div>
            </div>
          </div>
        </div>
      </div>
      <script>
        const editor = document.getElementById('editor');
        const menu = document.getElementById('menu');
        const mcp = document.getElementById('mcp');
        let handled = 0;
        let commandValue;
        document.getElementById('cancel-command').onclick = () => {
          document.getElementById('dialog').hidden = true;
        };
        document.getElementById('confirm-command').onclick = () => {
          commandValue = document.getElementById('command-value').value;
          document.getElementById('dialog').hidden = true;
        };
        function list() {
          menu.hidden = !['/', '/plan', '/mcp'].includes(editor.textContent);
          menu.replaceChildren();
          editor.removeAttribute('aria-controls');
          if (menu.hidden) return;

          editor.setAttribute('aria-controls', menu.id);
          const option = document.createElement('button');
          option.setAttribute('role', 'option');
          option.setAttribute('data-list-navigation-item', 'true');
          if (editor.textContent === '/mcp') {
            option.innerHTML = '<div>MCP</div><span class="text-codex-description">Show MCP status</span>';
            option.onclick = () => {
              editor.textContent = '/';
              menu.hidden = true;
              mcp.hidden = false;
            };
            menu.append(option);
            return;
          }
          option.innerHTML = '<div>计划模式</div><span class="text-codex-description">开启计划模式</span>';
          option.onclick = () => {
            handled++;
            editor.textContent = '/';
            menu.hidden = true;
            document.getElementById('dialog').hidden = false;
          };
          menu.append(option);
          const unsupported = document.createElement('button');
          unsupported.setAttribute('role', 'option');
          unsupported.setAttribute('data-list-navigation-item', 'true');
          unsupported.textContent = 'An unsupported desktop action';
          menu.append(unsupported);
        }
        editor.addEventListener('input', list);
        editor.addEventListener('keydown', event => { if (event.key === 'Escape') mcp.hidden = true; });
      </script>`
  }));
  await page.goto(origin + '/');
  const desktop = createCdpDesktop(origin, { connect: async () => browser, isPage: url => url.startsWith(origin) });
  const authorized = () => true;
  const command = { name: '计划模式', detail: '开启计划模式' };
  const editor = page.locator('#editor');
  assert.deepEqual(await desktop.slashCommands(id, { query: 'plan' }, authorized), { commands: [command] });
  assert.equal(await editor.textContent(), '');
  assert.equal(await page.evaluate(() => handled), 0);
  assert.deepEqual(await desktop.slashCommands(id, { query: 'unknown' }, authorized), { commands: [] });
  assert.equal(await editor.textContent(), '');
  await assert.rejects(desktop.slashCommands(id, { query: 'plan', ...command, detail: '旧说明' }, authorized), /已变化/);
  assert.equal(await page.evaluate(() => handled), 0);

  await editor.fill('Existing draft');
  await assert.rejects(desktop.slashCommands(id, { query: '' }, authorized), /草稿/);
  assert.equal(await editor.textContent(), 'Existing draft');
  await editor.fill('');
  await assert.rejects(desktop.slashCommands(id, { query: 'plan', ...command }, () => false), { status: 403 });
  assert.equal(await editor.textContent(), '');

  assert.deepEqual(await desktop.slashCommands(id, { query: 'mcp', name: 'MCP', detail: 'Show MCP status' }, authorized), {
    mcpStatus: { servers: [{ name: 'Fixture MCP', status: 'Enabled', auth: 'Authenticated (OAuth)' }] }
  });
  assert.equal(await page.locator('#mcp').isVisible(), false);
  assert.equal(await editor.textContent(), '');

  const { continuation, panels } = await desktop.slashCommands(id, { query: 'plan', ...command }, authorized);
  assert.equal(await page.evaluate(() => handled), 1);
  assert.equal(await page.locator('#dialog').isVisible(), true);
  assert.equal(panels[0].heading, 'Command options');
  const scope = { mode: 'command', token: continuation };
  assert.deepEqual(await desktop.nativePanels(id, { ...scope, token: 'invalid' }), []);
  const [filled] = await desktop.nativePanels(id, { ...scope, operation: 'fill', panel: panels[0].key,
    control: panels[0].fields[0].key, value: 'Phone input' });
  assert.deepEqual(await desktop.nativePanels(id, { ...scope, operation: 'click', panel: filled.key,
    control: filled.controls.find(control => control.title === 'Confirm command').key }), []);
  assert.equal(await page.evaluate(() => commandValue), 'Phone input');
  assert.equal(await editor.textContent(), '');

  const cancelled = await desktop.slashCommands(id, { query: 'plan', ...command }, authorized);
  assert.equal(await editor.textContent(), '/');
  assert.deepEqual(await desktop.nativePanels(id, { mode: 'command', token: cancelled.continuation, operation: 'cancel' }), []);
  assert.equal(await page.locator('#dialog').isVisible(), false);
  assert.equal(await editor.textContent(), '');

  const closedOnDesktop = await desktop.slashCommands(id, { query: 'plan', ...command }, authorized);
  await page.locator('#cancel-command').click();
  assert.deepEqual(await desktop.nativePanels(id, { mode: 'command', token: closedOnDesktop.continuation }), []);
  assert.equal(await editor.textContent(), '');

  const editedOnDesktop = await desktop.slashCommands(id, { query: 'plan', ...command }, authorized);
  await editor.fill('Draft changed on desktop');
  await desktop.nativePanels(id, { mode: 'command', token: editedOnDesktop.continuation, operation: 'cancel' });
  assert.equal(await editor.textContent(), 'Draft changed on desktop');
});

test('CDP confirms creation and question replies through the scoped desktop connection', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const id = '0195f850-dd81-7292-a814-d06f58eeab05';
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const origin = 'https://morai-native.fixture';
  await page.route(origin + '/', route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: `
      <section data-request-input-activity-root>
        <div data-above-composer-conversation-id="${id}"></div>
        <div data-codex-composer-root>
          <div data-composer-input><textarea></textarea></div>
        </div>
        <div data-codex-composer-request-navigation>
          <h2>Implement this plan?</h2>
          <button id="implement" type="button">Implement plan</button>
        </div>
      </section>
      <script>
        const emitted = [];
        const publish = data => window.postMessage({hostId:'local', ...data}, '*');
        let goal = null;
        const mode = {
          activeCollaborationMode: {mode:'default'},
          collaborationModes: [{mode:'default'},{mode:'plan'}],
          setSelectedCollaborationMode(value) { this.activeCollaborationMode = {mode:value}; }
        };
        document.querySelector('textarea').__reactFiber$fixture = { memoizedProps: mode };
        document.querySelector('#implement').onclick = event => event.target.parentElement.remove();
        window.electronBridge = { async sendMessageFromView(data) {
          emitted.push(data);
          if (data.type === 'mcp-request') {
            const { id, method, params } = data.request;
            if (method === 'thread/goal/set') goal = { ...goal, threadId:params.threadId, objective:params.objective ?? goal?.objective,
              status:params.status ?? goal?.status ?? 'active', tokensUsed:120, tokenBudget:1000, timeUsedSeconds:8 };
            if (method === 'thread/goal/clear') goal = null;
            publish({ type:'mcp-response', message: { id,
              result:method.startsWith('thread/goal/') ? {goal} : {project:{id:'created-project'}} } });
          }
          if (data.type === 'mcp-response') publish({ type:'mcp-notification', message: {
            method:'serverRequest/resolved', params:{ threadId:data.threadId, requestId:data.response.id } } });
        }};
      </script>`
  }));
  await page.goto(origin + '/');
  const desktop = createCdpDesktop(origin, { connect: async () => browser, isPage: url => url.startsWith(origin) });
  const request = await desktop.appRequester();
  assert.deepEqual(await request('project/create', { name: 'Fixture' }), { project: { id: 'created-project' } });
  await assert.rejects(request('unrelated/mutation', {}), { status: 400 });
  const turnId = '0195f850-dd81-7292-a814-d06f58eeab10';
  const input = [{ type: 'text', text: 'Steering prompt', text_elements: [] }];
  await desktop.snapshot(id);
  const notify = method => page.evaluate(({ method, id, turnId }) => publish({
    type: 'mcp-notification', message: { method, params: { threadId: id, turn: { id: turnId } } }
  }), { method, id, turnId });
  await notify('turn/started');
  await page.waitForFunction(thread => globalThis[Symbol.for('morai.cdp.turn-state')].get(thread)?.active, id);
  assert.equal(await desktop.steer(id, input, 'steer-fixture'), true);
  assert.deepEqual(await page.evaluate(() => emitted.find(event => event.request?.method === 'turn/steer')?.request.params),
    { threadId: id, expectedTurnId: turnId, input, clientUserMessageId: 'steer-fixture' });
  await notify('turn/completed');
  await page.waitForFunction(thread => !globalThis[Symbol.for('morai.cdp.turn-state')].get(thread)?.active, id);
  assert.equal(await desktop.steer(id, input, 'steer-fixture-2'), false);
  const slash = (query, choice) => desktop.slashCommands(id, { query, ...choice }, () => true);
  assert.equal((await desktop.snapshot(id)).collaborationMode, 'default');
  const { commands: plan } = await slash('plan');
  assert.deepEqual(plan, [{ name: '计划模式', detail: '开启计划模式' }]);
  assert.deepEqual(await slash('plan', plan[0]), { planMode: true });
  assert.equal((await desktop.snapshot(id)).collaborationMode, 'plan');
  const { commands: planEnabled } = await slash('plan');
  assert.equal(planEnabled[0].detail, '关闭计划模式');
  assert.deepEqual(await slash('plan', planEnabled[0]), { planMode: false });
  assert.equal((await desktop.snapshot(id)).collaborationMode, 'default');
  const { commands: goal } = await slash('goal');
  assert.equal(goal[0].name, '目标');
  assert.deepEqual(await slash('goal', goal[0]), { goal: null });
  assert.equal((await desktop.goal(id, { operation: 'save', objective: 'Finish the fixture' })).goal.objective, 'Finish the fixture');
  assert.deepEqual((await desktop.snapshot(id)).goal, {
    objective: 'Finish the fixture', status: 'active', tokensUsed: 120, tokenBudget: 1000, timeUsedSeconds: 8
  });
  assert.equal((await desktop.goal(id, { operation: 'pause' })).goal.status, 'paused');
  assert.equal((await desktop.goal(id, { operation: 'resume' })).goal.status, 'active');
  assert.deepEqual(await desktop.goal(id, { operation: 'clear' }), { goal: null });
  assert.equal((await desktop.snapshot(id)).goal, null);
  await page.evaluate(threadId => {
    goal = { threadId, objective: 'Changed on desktop', status: 'paused' };
    publish({ type: 'mcp-notification', message: { method: 'thread/goal/updated', params: { threadId, goal } } });
  }, id);
  let goalFromDesktop;
  for (let attempt = 0; attempt < 15 && goalFromDesktop?.status !== 'paused'; attempt++) {
    goalFromDesktop = (await desktop.snapshot(id)).goal;
    if (goalFromDesktop?.status !== 'paused') await new Promise(resolve => setTimeout(resolve, 40));
  }
  assert.equal(goalFromDesktop?.objective, 'Changed on desktop');
  await page.evaluate(threadId => {
    publish({ type: 'mcp-request', request: { id: 7, method: 'item/tool/requestUserInput', params: {
      threadId, turnId: 'a', itemId: 'b', questions: [{ id: 'name', question: 'Choose a name', isOther: true, options: [{ label: 'Blue' }] }]
    } } });
    publish({ type: 'mcp-request', request: { id: 8, method: 'item/tool/requestUserInput', params: {
      threadId: 'another', questions: [{ id: 'name', question: 'Another conversation' }]
    } } });
    publish({ type: 'mcp-request', request: { id: 9, method: 'item/commandExecution/requestApproval', params: {
      threadId: 'background', command: 'private command'
    } } });
  }, id);
  await page.waitForFunction(() => window[Symbol.for('morai.cdp.pending-input')].has(9));
  const { activity } = await desktop.index();
  assert.equal(activity.another.pending, 'question');
  assert.equal(activity.background.pending, 'approval');
  assert.equal(JSON.stringify(activity).includes('private command'), false);
  await page.evaluate(() => publish({ type: 'mcp-notification', message: {
    method: 'serverRequest/resolved', params: { threadId: 'background', requestId: 9 }
  } }));
  await page.waitForFunction(() => !window[Symbol.for('morai.cdp.pending-input')].has(9));
  assert.equal((await desktop.index()).activity.background?.pending, undefined);
  const { questions } = await desktop.snapshot(id);
  assert.equal(questions.length, 1);
  await desktop.answer(id, { key: questions[0].key, answers: { name: 'Green' } });
  const result = await page.evaluate(() => emitted.at(-1).response.result);
  assert.deepEqual(result, { answers: { name: { answers: ['Green'] } } });
  await assert.rejects(desktop.answer(id, { key: questions[0].key, answers: { name: 'Blue' } }), /已处理/);
  const [panel] = await desktop.nativePanels(id, { mode: 'request' });
  assert.equal(panel.heading, 'Implement this plan?');
  assert.deepEqual(await desktop.nativePanels(id, { mode: 'request', operation: 'click',
    panel: panel.key, control: panel.controls[0].key }), []);
});

test('CDP synchronizes selected and background running state from turn events', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const id = '0195f850-dd81-7292-a814-d06f58eeab05';
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const origin = 'https://morai-turn-state.fixture';
  await page.route(origin + '/', route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: `
      <section data-request-input-activity-root>
        <div data-above-composer-conversation-id="${id}"></div>
        <div data-codex-composer-root><div data-composer-input><textarea></textarea></div><button aria-label="停止"></button></div>
      </section>
      <script>window.electronBridge = { sendMessageFromView() {} };</script>`
  }));
  await page.goto(origin + '/');
  const desktop = createCdpDesktop(origin, { connect: async () => browser, isPage: url => url.startsWith(origin) });
  await page.evaluate(() => {
    window[Symbol.for('morai.cdp.pending-input')] = new Map();
    window[Symbol.for('morai.cdp.pending-input')].listening = true;
  });
  assert.equal((await desktop.snapshot(id)).active, true);
  const emit = (method, turnId) => page.evaluate(({ method, turnId }) => {
    window.postMessage({ hostId: 'local', type: 'mcp-notification',
      method, params: { threadId: '0195f850-dd81-7292-a814-d06f58eeab05', turn: { id: turnId } }
    }, '*');
  }, { method, turnId });
  await emit('turn/completed', 'old');
  assert.equal((await desktop.snapshot(id)).active, false);
  await emit('turn/started', 'new');
  assert.equal((await desktop.snapshot(id)).active, true);
  const error = (turnId, willRetry) => page.evaluate(({ threadId, turnId, willRetry }) => {
    window.postMessage({ hostId: 'local', type: 'mcp-notification', message: {
      method: 'error', params: { threadId, turnId, willRetry, error: { codexErrorInfo: 'usageLimitExceeded' } }
    } }, '*');
  }, { threadId: id, turnId, willRetry });
  await error('old', false);
  await error('new', true);
  assert.equal((await desktop.snapshot(id)).active, true);
  await error('new', false);
  const failed = await desktop.snapshot(id);
  assert.equal(failed.active, false);
  assert.equal(failed.turns.at(-1).id, 'new');
  assert.match(failed.turns.at(-1).error, /额度已用完/);
  await emit('turn/completed', 'new');
  assert.equal((await desktop.snapshot(id)).active, false);
  assert.match((await desktop.snapshot(id)).turns.at(-1).error, /额度已用完/);
  await page.evaluate(() => {
    document.querySelector('[data-above-composer-conversation-id]')
      .setAttribute('data-above-composer-conversation-id', '0195f850-dd81-7292-a814-d06f58eeab06');
  });
  await emit('turn/started', 'background');
  const running = await desktop.index();
  assert.equal(running.activity[id].active, true);
  assert.equal(running.threads.some(row => row.id === id), false);
  await emit('turn/completed', 'background');
  const idle = await desktop.index();
  assert.equal(idle.activity[id].active, false);
});

test('CDP exposes safety pause confirmations to the phone', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const id = '0195f850-dd81-7292-a814-d06f58eeab05';
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const origin = 'https://morai-safety.fixture';
  await page.route(origin + '/', route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: `
      <section data-request-input-activity-root>
        <div data-above-composer-conversation-id="${id}"></div>
        <div data-codex-composer-root><div data-composer-input><textarea></textarea></div></div>
        <dialog role="alertdialog" open>
          <h2>为安全起见，聊天已暂停</h2>
          <p>ChatGPT 无法确认智能体是否正确理解了你的说明。请复核操作，再决定是否继续。</p>
          <button id="continue" type="button">继续聊天</button>
          <button id="close" type="button">关闭对话框</button>
        </dialog>
      </section>
      <script>
        document.getElementById('continue').onclick = () => document.querySelector('dialog').remove();
      </script>`
  }));
  await page.goto(origin + '/');
  const desktop = createCdpDesktop(origin, { connect: async () => browser, isPage: url => url.startsWith(origin) });
  assert.equal((await desktop.snapshot(id)).otherRequests, 1);
  const [panel] = await desktop.nativePanels(id, { mode: 'request' });
  assert.equal(panel.heading, '为安全起见，聊天已暂停');
  assert.deepEqual(panel.controls.map(control => control.title), ['继续聊天', '关闭对话框']);
  assert.deepEqual(await desktop.nativePanels(id, { mode: 'request', operation: 'click',
    panel: panel.key, control: panel.controls[0].key }), []);
  assert.equal(await page.locator('dialog').count(), 0);
});

test('CDP reads a numbered request without duplicating the options and footer in the question', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const id = '0195f850-dd81-7292-a814-d06f58eeab05';
  const origin = 'https://morai-numbered-request.fixture';
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route(origin + '/', route => route.fulfill({
    contentType: 'text/html; charset=utf-8',
    body: `
      <section data-request-input-activity-root>
        <div data-above-composer-conversation-id="${id}"></div>
        <div data-codex-composer-root><div data-composer-input><textarea></textarea></div></div>
        <div id="request" data-codex-composer-request-navigation>
          <div style="display:contents"><p>检查完测试记录了吗？</p><p>有问题时请保留提示。</p></div>
          <div role="radiogroup">
            <button id="ready" role="radio" aria-checked="false" aria-label="已检查" aria-description="继续核对下一项">
              <div aria-hidden="true">1</div><div>已检查</div><div>继续核对下一项</div>
            </button>
            <button id="problem" role="radio" aria-checked="false">
              <div aria-hidden="true">2</div><div>有错误提示</div>
            </button>
          </div>
          <div data-request-input-other-row>
            <textarea aria-label="或自行撰写回复"></textarea>
            <button id="skip">跳过</button><button id="submit" disabled>发送<kbd>↵</kbd></button>
          </div>
        </div>
      </section>
      <script>
        const request = document.getElementById('request');
        const submit = document.getElementById('submit');
        const reply = request.querySelector('textarea');
        request.querySelectorAll('[role="radio"]').forEach(choice => choice.onclick = () => {
          request.querySelectorAll('[role="radio"]').forEach(node => node.setAttribute('aria-checked', String(node === choice)));
          submit.disabled = false;
          window.answer = choice.id;
        });
        reply.oninput = () => { submit.disabled = !reply.value; window.answer = reply.value; };
        submit.onclick = () => request.remove();
        document.getElementById('skip').onclick = () => { window.answer = 'skip'; request.remove(); };
      </script>`
  }));
  await page.goto(origin + '/');
  const desktop = createCdpDesktop(origin, { connect: async () => browser, isPage: url => url.startsWith(origin) });
  const read = async () => (await desktop.nativePanels(id, { mode: 'request' }))[0];
  const act = (panel, control, extra) => desktop.nativePanels(id, {
    mode: 'request', operation: 'click', panel: panel.key, control: control.key, ...extra
  });
  let panel = await read();
  assert.equal(panel.question, true);
  assert.equal(panel.multiple, false);
  assert.equal(panel.heading, '问题');
  assert.deepEqual(panel.text.split(/\n+/), ['检查完测试记录了吗？', '有问题时请保留提示。']);
  assert.deepEqual(panel.controls.filter(c => c.number).map(({ title, number, description, checked }) =>
    [title, number, description, checked]), [
    ['已检查', 1, '继续核对下一项', false], ['有错误提示', 2, undefined, false]
  ]);
  const send = panel.controls.find(c => c.title === '发送');
  assert.equal(send.disabled, true);
  await assert.rejects(act(panel, send), /请求或菜单已经变化/);
  [panel] = await act(panel, panel.controls[1]);
  assert.equal(panel.controls[1].checked, true);
  assert.equal(panel.controls.find(c => c.title === '发送').disabled, undefined);
  await page.click('#ready');
  await assert.rejects(act(panel, panel.controls.find(c => c.title === '发送')), /请求或菜单已经变化/);
  await page.click('#problem');
  panel = await read();
  assert.deepEqual(await act(panel, panel.controls.find(c => c.title === '发送')), []);
  assert.equal(await page.evaluate(() => window.answer), 'problem');

  await page.reload();
  panel = await read();
  [panel] = await act(panel, panel.fields[0], { operation: 'fill', value: '手动填写' });
  const submit = panel.controls.find(c => c.title === '发送');
  await page.fill('#request textarea', '桌面已修改');
  await assert.rejects(act(panel, submit, { value: '手动填写' }), /请求或菜单已经变化/);
  await page.fill('#request textarea', '手动填写');
  assert.deepEqual(await act(panel, submit, { value: '手动填写' }), []);
  assert.equal(await page.evaluate(() => window.answer), '手动填写');

  await page.reload();
  panel = await read();
  assert.deepEqual(await act(panel, panel.controls.find(c => c.title === '跳过')), []);
  assert.equal(await page.evaluate(() => window.answer), 'skip');

  await page.reload();
  await page.locator('#ready').evaluate(node => {
    node.setAttribute('role', 'checkbox');
    node.removeAttribute('aria-checked');
    node.setAttribute('data-state', 'checked');
  });
  panel = await read();
  assert.equal(panel.multiple, true);
  assert.equal(panel.controls[0].checked, true);
});

test('CDP uses native steering when legacy requests are unavailable and preserves existing drafts and queued items', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const id = '0195f850-dd81-7292-a814-d06f58eeab05';
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const origin = 'https://morai-native-steer.fixture';
  await page.route(origin + '/', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
    <section data-request-input-activity-root>
      <div data-above-composer-conversation-id="${id}"></div>
      <div id="turn" data-turn-key="current-turn"></div>
      <div id="queue"></div>
      <div data-codex-composer-root>
        <div data-composer-input><textarea></textarea></div>
        <button aria-label="Stop">Stop</button>
        <button id="submit" aria-label="Steer">Submit</button>
      </div>
    </section>
    <script>
      let unsupportedRequests = 0;
      window.electronBridge = { async sendMessageFromView() {
        unsupportedRequests++;
        throw new Error('"mcp-request" is not implemented in Electron.');
      }};
      const input = document.querySelector('textarea');
      const submit = document.getElementById('submit');
      function echo(text) {
        const node = document.createElement('div');
        node.setAttribute('data-local-conversation-user-anchor', '');
        node.textContent = text;
        document.getElementById('turn').append(node);
      }
      function enqueue(text) {
        const row = document.createElement('div');
        row.innerHTML = '<div role="group" aria-label="Queued message preview"></div>' +
          '<button data-markdown-copy="exclude" aria-label="Steer">Steer</button>';
        row.firstChild.textContent = text;
        row.lastChild.onclick = () => { row.remove(); echo(text); };
        document.getElementById('queue').append(row);
      }
      submit.onclick = () => {
        const text = input.value;
        input.value = '';
        if (submit.getAttribute('aria-label') === 'Queue') enqueue(text);
        else echo(text);
      };
    </script>`
  }));
  await page.goto(origin + '/');
  const desktop = createCdpDesktop(origin, { connect: async () => browser, isPage: url => url.startsWith(origin) });
  const text = 'Keep the duplicate already in the native queue';
  const input = [{ type: 'text', text, text_elements: [] }];
  assert.equal(await desktop.steer(id, input, 'fixture'), false);
  assert.equal(await desktop.steer(id, input, 'fixture'), false);
  assert.equal(await page.evaluate(() => unsupportedRequests), 1);

  await page.locator('textarea').fill('Unsent desktop draft');
  await assert.rejects(desktop.send(id, { text, immediate: true }), { beforeSend: true });
  assert.equal(await page.locator('textarea').inputValue(), 'Unsent desktop draft');
  await page.locator('textarea').fill('');
  assert.equal((await desktop.send(id, { text: 'Direct native steer', immediate: true })).text, 'Direct native steer');

  await page.evaluate(text => {
    enqueue(text);
    document.getElementById('submit').setAttribute('aria-label', 'Queue');
  }, text);
  assert.equal((await desktop.send(id, { text, immediate: true })).text, text);
  assert.equal(await page.locator('#queue [role="group"]').count(), 1);
  assert.equal(await page.locator('#queue [role="group"]').textContent(), text);
});
