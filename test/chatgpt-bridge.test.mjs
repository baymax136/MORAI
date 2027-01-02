import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { chatgptId, chatgptIdFromUrl, chatgptOrigin } from '../lib/chatgpt-page.mjs';
import { chatgptAssetIdPattern, createChatgptAssetStore, decodeDataUri } from '../lib/chatgpt-assets.mjs';
import { createChatgptBridge } from '../lib/chatgpt.mjs';
import { createDesktopChatgpt } from '../lib/chatgpt-desktop.mjs';

function makeLocator(spec = {}) {
  const api = {
    first: () => api,
    last: () => api,
    filter: opts => (typeof spec.filter === 'function' ? spec.filter(opts) : api),
    locator: sel => (typeof spec.locator === 'function' ? spec.locator(sel) : makeLocator()),
    getByRole: role => (typeof spec.getByRole === 'function' ? spec.getByRole(role) : makeLocator({ count: 0 })),
    or: other => spec.count === 0 ? other : api,
    count: async () => (typeof spec.count === 'function' ? spec.count() : (spec.count ?? 1)),
    isVisible: async () => (typeof spec.isVisible === 'function' ? spec.isVisible() : (spec.visible ?? true)),
    waitFor: async () => (typeof spec.waitFor === 'function' ? spec.waitFor() : undefined),
    click: async opts => (typeof spec.click === 'function' ? spec.click(opts) : undefined),
    fill: async value => (typeof spec.fill === 'function' ? spec.fill(value) : undefined),
    press: async key => (typeof spec.press === 'function' ? spec.press(key) : undefined),
    hover: async () => (typeof spec.hover === 'function' ? spec.hover() : undefined),
    innerText: async () => (typeof spec.innerText === 'function' ? spec.innerText() : (spec.text ?? '')),
    setInputFiles: async paths => (typeof spec.setInputFiles === 'function' ? spec.setInputFiles(paths) : undefined),
    getAttribute: async name => (typeof spec.getAttribute === 'function' ? spec.getAttribute(name) : spec.attrs?.[name] ?? null)
  };
  return api;
}

describe('chatgpt-page helpers', () => {
  it('validates ChatGPT conversation IDs and URLs', () => {
    const id = '6770a1b2-c3d4-4e5f-8a9b-0c1d2e3f4a5b';
    assert.equal(chatgptId.test(id), true);
    assert.equal(chatgptIdFromUrl(`${chatgptOrigin}/c/${id}`), id);
    assert.equal(chatgptIdFromUrl(`${chatgptOrigin}/g/g-abc/c/${id}`), id);
    assert.equal(chatgptIdFromUrl('https://example.com/c/' + id), undefined);
    assert.equal(chatgptIdFromUrl(`${chatgptOrigin}/c/not-a-uuid`), undefined);
  });
});

describe('createChatgptBridge (Browser mode)', () => {
  it('supports list, create with text + attachments, attachment-only create, send, read, regenerate, models, rename, and delete', async () => {
    const profile = mkdtempSync(join(tmpdir(), 'morai-cgpt-test-'));
    mkdirSync(join(profile, 'Default'), { recursive: true });
    writeFileSync(join(profile, 'Default', 'Preferences'), '{}');

    try {
      const existingId = '11111111-2222-3333-4444-555555555555';
      const createdId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
      const createdAttachOnlyId = '99999999-8888-7777-6666-555555555555';

      const attachedFiles = [];
      const filledTexts = [];
      const actions = [];
      let currentModel = 'GPT-4o';
      let createCount = 0;

      const makePage = (initialUrl = chatgptOrigin + '/') => {
        const ee = new EventEmitter();
        let currentUrl = initialUrl;
        let closed = false;

        const page = {
          once: (ev, fn) => ee.once(ev, fn),
          url: () => currentUrl,
          isClosed: () => closed,
          close: async () => { closed = true; ee.emit('close'); },
          bringToFront: async () => {},
          goto: async url => { currentUrl = url; },
          reload: async () => {},
          waitForTimeout: async () => {},
          waitForFunction: async () => true,
          waitForURL: async predicate => {
            if (!predicate(currentUrl)) throw new Error('url did not change');
          },
          keyboard: { press: async key => { actions.push(`key:${key}`); } },
          evaluate: async (fn, arg) => {
            if (arg && typeof arg === 'object' && 'origin' in arg) {
              return {
                url: currentUrl,
                title: currentUrl.includes(existingId) ? '已有对话' : 'ChatGPT',
                login: false,
                composer: true,
                active: false,
                model: currentModel,
                canRegenerate: currentUrl.includes(existingId),
                links: arg.listing
                  ? [{ url: `${chatgptOrigin}/c/${existingId}`, title: '已有对话' }]
                  : [],
                messages: currentUrl.includes(existingId)
                  ? [
                      { id: 'u1', role: 'user', text: '你好' },
                      { id: 'a1', role: 'assistant', text: '你好！有什么可以帮你？' }
                    ]
                  : []
              };
            }
            // Model menu scrape in listModels()
            return [
              { id: 'GPT-4o', name: 'GPT-4o', description: '日常通用模型' },
              { id: 'o3', name: 'o3', description: '深度推理模型' }
            ];
          },
          locator: selector => {
            if (selector === 'input[type="file"]') {
              return makeLocator({
                count: 1,
                setInputFiles: async paths => { attachedFiles.push(paths); }
              });
            }
            if (selector.includes('prompt-textarea')) {
              return makeLocator({
                fill: async value => { filledTexts.push(value); }
              });
            }
            if (selector.includes('send-button')) {
              return makeLocator({
                click: async opts => {
                  if (opts?.trial) return;
                  actions.push('send');
                  if (currentUrl === chatgptOrigin + '/') {
                    createCount++;
                    currentUrl = `${chatgptOrigin}/c/${createCount === 1 ? createdId : createdAttachOnlyId}`;
                  }
                }
              });
            }
            if (selector.includes('stop-button')) {
              return makeLocator({ visible: false, waitFor: async () => { throw new Error('hidden'); } });
            }
            if (selector.includes('Regenerate') || selector.includes('重新生成')) {
              return makeLocator({
                visible: true,
                click: async () => { actions.push('regenerate'); }
              });
            }
            if (selector.includes('model-switcher')) {
              return makeLocator({
                visible: true,
                innerText: async () => currentModel,
                click: async () => { actions.push('model-trigger'); },
                filter: ({ hasText }) => makeLocator({
                  visible: true,
                  click: async () => {
                    actions.push(`select-model:${hasText}`);
                    currentModel = hasText;
                  }
                })
              });
            }
            if (selector.includes(`/c/${existingId}`)) {
              const row = makeLocator({
                locator: sub => {
                  if (sub === 'input') {
                    return makeLocator({
                      fill: async val => { actions.push(`rename-fill:${val}`); },
                      press: async key => { actions.push(`rename-press:${key}`); }
                    });
                  }
                  return makeLocator({
                    visible: true,
                    click: async () => { actions.push('row-options'); }
                  });
                }
              });
              return makeLocator({
                visible: true,
                locator: () => row
              });
            }
            if (selector === '[role="menuitem"]') {
              return makeLocator({
                filter: ({ hasText }) => makeLocator({
                  visible: true,
                  click: async () => { actions.push(`menu:${String(hasText)}`); }
                })
              });
            }
            if (selector.includes('delete-conversation-confirm-button')) {
              return makeLocator({
                visible: true,
                click: async () => { actions.push('confirm-delete'); }
              });
            }
            return makeLocator();
          }
        };
        return page;
      };

      const contextEmitter = new EventEmitter();
      const pages = [makePage(chatgptOrigin + '/')];
      const fakeContext = {
        once: (ev, fn) => contextEmitter.once(ev, fn),
        pages: () => pages,
        newPage: async () => {
          const p = makePage(chatgptOrigin + '/');
          pages.push(p);
          return p;
        },
        close: async () => { contextEmitter.emit('close'); }
      };

      const bridge = createChatgptBridge(profile, async () => fakeContext);

      // 1. list()
      const listed = await bridge.list();
      assert.equal(listed.state, 'ready');
      assert.deepEqual(listed.chats, [{ id: existingId, title: '已有对话' }]);

      // 2. create() validation rejects empty text + no files
      await assert.rejects(() => bridge.create('   ', []), err => err.status === 400);

      // 3. create() with text + file attachment
      const created = await bridge.create('分析这张图', [{ path: 'C:/tmp/a.png' }]);
      assert.equal(created.id, createdId);
      assert.deepEqual(attachedFiles[0], ['C:/tmp/a.png']);
      assert.equal(filledTexts[0], '分析这张图');

      // 4. create() attachment-only (empty text)
      const createdFileOnly = await bridge.create('', [{ path: 'C:/tmp/report.pdf' }]);
      assert.equal(createdFileOnly.id, createdAttachOnlyId);
      assert.deepEqual(attachedFiles[1], ['C:/tmp/report.pdf']);

      // 5. read() exposes model & canRegenerate
      const view = await bridge.read(existingId);
      assert.equal(view.model, 'GPT-4o');
      assert.equal(view.canRegenerate, true);
      assert.equal(view.messages.length, 2);

      // 6. send() with attachment
      await bridge.send(existingId, '继续看附件', [{ path: 'C:/tmp/b.csv' }]);
      assert.deepEqual(attachedFiles[2], ['C:/tmp/b.csv']);
      assert.equal(filledTexts[1], '继续看附件');

      // 7. regenerate()
      await bridge.regenerate(existingId);
      assert.ok(actions.includes('regenerate'));

      // 8. listModels() & selectModel()
      const models = await bridge.listModels();
      assert.equal(models.current, 'GPT-4o');
      assert.equal(models.models.length, 2);
      const switched = await bridge.selectModel(undefined, 'o3');
      assert.equal(switched.current, 'o3');

      // 9. renameChat()
      const renamed = await bridge.renameChat(existingId, '重命名后的标题');
      assert.deepEqual(renamed, { id: existingId, title: '重命名后的标题' });
      assert.ok(actions.includes('rename-fill:重命名后的标题'));
      assert.ok(actions.includes('rename-press:Enter'));

      // 10. deleteChat()
      const deleted = await bridge.deleteChat(existingId);
      assert.deepEqual(deleted, { deleted: existingId });
      assert.ok(actions.includes('confirm-delete'));

      await bridge.close();
    } finally {
      rmSync(profile, { recursive: true, force: true });
    }
  });
});

describe('createDesktopChatgpt (Desktop CDP mode)', () => {
  it('supports create, send with attachments, regenerate, rename and delete', async () => {
    const existingId = '11111111-2222-3333-4444-555555555555';
    const createdId = 'fedcba98-7654-3210-fedc-ba9876543210';

    let activeConversation = existingId;
    const chatList = [{ id: existingId, title: '桌面已有对话' }];
    const messages = [{ id: 't1-user', role: 'user', text: '旧问题' }, { id: 't1-assistant', role: 'assistant', text: '旧回答' }];
    const uploaded = [];
    const editorFilled = [];
    const desktopActions = [];
    let pendingTitle;

    const modeButton = makeLocator({
      count: 1,
      attrs: { 'aria-label': '切换模式 ChatGPT', 'aria-expanded': 'false' }
    });

    const fakePage = {
      getByRole: role => (role === 'button' ? modeButton : makeLocator()),
      keyboard: { press: async () => {} },
      locator: selector => {
        if (selector.includes('input[type="file"]')) {
          return makeLocator({
            count: 1,
            setInputFiles: async paths => { uploaded.push(paths); }
          });
        }
        if (selector.includes('aria-expanded="false"')) {
          return makeLocator({ count: 0 });
        }
        if (selector.includes(`data-sidebar-archive-chatgpt-id="${existingId}"`)) {
          return makeLocator({
            visible: true,
            click: async opts => { desktopActions.push(`row-click:${opts?.button || 'left'}`); },
            locator: selector => selector === 'input:visible' ? makeLocator({
              fill: async title => { pendingTitle = title; },
              press: async () => { chatList.find(item => item.id === existingId).title = pendingTitle; }
            }) : makeLocator({ count: 0 })
          });
        }
        if (selector === '[role="menuitem"]') {
          return makeLocator({
            filter: ({ hasText }) => makeLocator({
              visible: true,
              click: async () => { desktopActions.push(hasText.test('Rename') ? 'desktop-rename-menu' : 'desktop-delete-menu'); }
            })
          });
        }
        if (selector === '[role="dialog"] button') {
          return makeLocator({
            filter: () => makeLocator({
              visible: true,
              click: async () => { desktopActions.push('desktop-delete-confirm'); }
            })
          });
        }
        return makeLocator({ count: 0 });
      },
      evaluateHandle: async (_fn, arg) => {
        if (arg?.action === 'new-editor' || arg?.action === 'editor') {
          return {
            asElement: () => ({ fill: async text => { editorFilled.push(text); } }),
            dispose: async () => {}
          };
        }
        return { asElement: () => null, dispose: async () => {} };
      },
      evaluate: async (_fn, arg) => {
        if (!arg) return true; // document.hasFocus()
        if (arg.action === 'list') return [...chatList];
        if (arg.action === 'can-leave') return true;
        if (arg.action === 'new-chat') {
          desktopActions.push('new-chat');
          activeConversation = '';
          return true;
        }
        if (arg.action === 'new-submit') {
          desktopActions.push('new-submit');
          activeConversation = createdId;
          chatList.unshift({ id: createdId, title: '新建桌面对话' });
          return true;
        }
        if (arg.action === 'active-id') return activeConversation;
        if (arg.action === 'read') {
          return {
            id: arg.id,
            title: '桌面已有对话',
            ready: true,
            active: false,
            canRegenerate: true,
            work: false,
            messages: [...messages]
          };
        }
        if (arg.action === 'submit') {
          desktopActions.push('submit');
          messages.push({ id: 't2-user', role: 'user', text: arg.text || '[图片]' });
          return true;
        }
        if (arg.action === 'regenerate') {
          desktopActions.push('regenerate');
          return true;
        }
        return false;
      }
    };

    const desktopBridge = createDesktopChatgpt({ pages: async () => [fakePage] });
    const listed = await desktopBridge.list();
    assert.equal(listed.desktopThreadId, existingId);
    assert.deepEqual(listed.chats, chatList);

    // 1. validation rejects empty input
    await assert.rejects(() => desktopBridge.create('', []), err => err.status === 400);

    // 2. create() in desktop ChatGPT mode with file + text
    const created = await desktopBridge.create('帮我总结这份文档', [{ path: 'C:/tmp/doc.md' }]);
    assert.equal(created.id, createdId);
    assert.ok(desktopActions.includes('new-chat'));
    assert.ok(desktopActions.includes('new-submit'));
    assert.deepEqual(uploaded[0], ['C:/tmp/doc.md']);
    assert.equal(editorFilled[0], '帮我总结这份文档');

    // 3. send() in desktop ChatGPT mode with file + text
    await desktopBridge.send(existingId, '再看一下这个表格', [{ path: 'C:/tmp/table.csv' }]);
    assert.deepEqual(uploaded[1], ['C:/tmp/table.csv']);
    assert.equal(editorFilled[1], '再看一下这个表格');

    // 4. regenerate() in desktop ChatGPT mode
    await desktopBridge.regenerate(existingId);
    assert.ok(desktopActions.includes('regenerate'));

    assert.deepEqual(await desktopBridge.renameChat(existingId, '桌面新名称'), { id: existingId, title: '桌面新名称' });
    assert.ok(desktopActions.includes('desktop-rename-menu'));

    // 5. deleteChat() in desktop ChatGPT mode
    const deleted = await desktopBridge.deleteChat(existingId);
    assert.deepEqual(deleted, { deleted: existingId });
    assert.ok(desktopActions.includes('row-click:right'));
    assert.ok(desktopActions.includes('desktop-delete-menu'));
    assert.ok(desktopActions.includes('desktop-delete-confirm'));
  });
});

describe('ChatGPT rich media assets proxy', () => {
  it('rewrites inline images and attachments into proxied URLs and serves binary assets via readAsset', async () => {
    const store = createChatgptAssetStore();
    const chatId = '11111111-2222-3333-4444-555555555555';
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const rewritten = store.rewriteMessages(chatId, [
      {
        id: 'u1',
        role: 'user',
        text: '请分析图片和表格',
        attachments: [
          { kind: 'image', name: 'chart.png', src: `data:image/png;base64,${pngBase64}`, width: 1, height: 1 },
          { kind: 'file', name: 'report.pdf', src: 'https://files.oaiusercontent.com/file-123', meta: 'PDF' }
        ]
      },
      {
        id: 'a1',
        role: 'assistant',
        text: '结果如下：\n\n![生成图](__MORAI_CGPT_ASSET_0__)\n\n| 项目 | 数值 |\n| --- | ---: |\n| A | 42 |',
        inlineAssets: [
          { placeholder: '__MORAI_CGPT_ASSET_0__', src: 'https://files.oaiusercontent.com/gen-img.png', kind: 'image', name: '生成图' }
        ]
      }
    ]);

    assert.equal(rewritten[0].attachments.length, 2);
    assert.match(rewritten[0].attachments[0].url, /^\/api\/chatgpt\/assets\/[a-f0-9]{20}$/);
    assert.match(rewritten[0].attachments[1].url, /^\/api\/chatgpt\/assets\/[a-f0-9]{20}$/);
    assert.equal(rewritten[0].attachments[1].meta, 'PDF');

    const inlineMatch = rewritten[1].text.match(/!\[生成图\]\(\/api\/chatgpt\/assets\/([a-f0-9]{20})\)/);
    assert.ok(inlineMatch);
    assert.equal(chatgptAssetIdPattern.test(inlineMatch[1]), true);
    assert.equal(rewritten[1].inlineAssets, undefined);

    const decoded = decodeDataUri(`data:image/png;base64,${pngBase64}`);
    assert.equal(decoded.contentType, 'image/png');
    assert.ok(decoded.buffer.length > 20);

    // Desktop bridge end-to-end read + readAsset with context.request.get
    const fakePdfBytes = Buffer.from('%PDF-1.4 mock');
    let requestGets = 0;
    const fakePage = {
      getByRole: () => makeLocator({ count: 1, attrs: { 'aria-label': '切换模式 ChatGPT' } }),
      context: () => ({
        request: {
          get: async () => {
            requestGets++;
            return {
              ok: () => true,
              body: async () => fakePdfBytes,
              headers: () => ({ 'content-type': 'application/pdf' })
            };
          }
        }
      }),
      evaluate: async (_fn, arg) => {
        if (!arg) return true;
        if (arg.action === 'read') {
          return {
            id: chatId,
            title: '富媒体测试',
            ready: true,
            active: false,
            canRegenerate: true,
            work: false,
            messages: [
              {
                id: 't1-assistant',
                role: 'assistant',
                text: '已生成报告',
                attachments: [{ kind: 'file', name: 'summary.pdf', src: 'https://files.oaiusercontent.com/summary.pdf' }]
              }
            ]
          };
        }
        return false;
      }
    };
    const desktopBridge = createDesktopChatgpt({ pages: async () => [fakePage] });
    const view = await desktopBridge.read(chatId);
    const assetUrl = view.messages[0].attachments[0].url;
    const assetId = assetUrl.split('/').pop();
    const firstRead = await desktopBridge.readAsset(assetId);
    assert.equal(firstRead.contentType, 'application/pdf');
    assert.equal(firstRead.name, 'summary.pdf');
    assert.deepEqual(firstRead.buffer, fakePdfBytes);
    assert.equal(requestGets, 1);

    // Second read should hit in-memory LRU cache without fetching again
    const secondRead = await desktopBridge.readAsset(assetId);
    assert.deepEqual(secondRead.buffer, fakePdfBytes);
    assert.equal(requestGets, 1);
  });
});
