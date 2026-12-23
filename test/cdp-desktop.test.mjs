import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { createCdpDesktop, effortOrder } from '../lib/cdp-desktop.mjs';

const executablePath = [chromium.executablePath(),
  ...[process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean).flatMap(root => [
    join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
  ]),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium', '/usr/bin/google-chrome'
].find(path => existsSync(path));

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
  await page.evaluate(() => { newName.value = '新会话'; });
  assert.equal(await desktop.renameVisibleThread(id, '自动标题', name => name === '新会话'), true);
  assert.equal((await desktop.snapshot(id)).title, '自动标题');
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
