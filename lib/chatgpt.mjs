import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { createChatgptAssetStore, fetchAssetFromPage } from './chatgpt-assets.mjs';
import { chatgptId, chatgptIdFromUrl, chatgptOrigin, inspectChatgpt, modelButtonSelector, promptSelector, regenerateSelector, sendSelector, stopSelector } from './chatgpt-page.mjs';

function browserExecutable() {
  if (process.env.MORAI_CHROMIUM_PATH) return process.env.MORAI_CHROMIUM_PATH;
  const candidates = process.platform === 'darwin'
    ? ['/Applications', join(homedir(), 'Applications')].flatMap(root =>
        ['Google Chrome', 'Microsoft Edge'].map(name => join(root, name + '.app', 'Contents', 'MacOS', name)))
    : [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
        .filter(Boolean).flatMap(root => [
          join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
          join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
        ]);
  return candidates.find(path => statSync(path, { throwIfNoEntry: false })?.isFile());
}

async function launchBrowser(profile) {
  const executablePath = browserExecutable();
  if (!executablePath) throw chatError('这个连接缺少可用的 Chrome 或 Edge，ChatGPT 登录和对话暂不可用。', 503);
  return chromium.launchPersistentContext(profile, { executablePath, headless: false, chromiumSandbox: true, timeout: 20_000 })
    .catch(() => { throw chatError('ChatGPT 浏览器连接未能启动，可能正在被已有的 MORAI 浏览器进程占用。', 503); });
}

function chatError(message, status = 409) {
  return Object.assign(new Error(message), { status });
}

async function navigate(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 })
    .catch(() => { throw chatError('电脑上的浏览器无法加载 ChatGPT，请检查网络后重试。', 503); });
}

function onChatgpt(page) {
  return URL.canParse(page.url()) && new URL(page.url()).origin === chatgptOrigin;
}

function inspect(page, listing = false) {
  if (!onChatgpt(page)) throw chatError('请使用 MORAI 的「手机登录 ChatGPT」重新连接。', 428);
  return page.evaluate(inspectChatgpt, { origin: chatgptOrigin, listing, promptSelector, stopSelector, modelButtonSelector, regenerateSelector });
}

async function waitForPrompt(page) {
  if (!onChatgpt(page)) throw chatError('请使用 MORAI 的「手机登录 ChatGPT」重新连接。', 428);
  await page.locator(promptSelector).first().waitFor({ state: 'visible', timeout: 8000 })
    .catch(() => { throw chatError('ChatGPT 输入框尚未准备好，请刷新对话或从手机重新登录。'); });
}

function requireChatLocation(page, id) {
  if (!onChatgpt(page) || new URL(page.url()).pathname.startsWith('/auth/')) {
    throw chatError('ChatGPT 需要重新登录。', 428);
  }
  if (chatgptIdFromUrl(page.url()) !== id) throw chatError('ChatGPT 未打开这条对话，请确认链接和登录账号。', 404);
}

async function inspectThread(page, id) {
  requireChatLocation(page, id);
  const view = await inspect(page);
  if (view.login) throw chatError('ChatGPT 需要重新登录。', 428);
  if (chatgptIdFromUrl(view.url) !== id) throw chatError('电脑浏览器中的 ChatGPT 对话已切换。', 404);
  return view;
}

function chatText(value, hasFiles = false) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if ((!clean && !hasFiles) || clean.length > 6000) throw chatError('请输入 1 至 6000 字的消息，或附带图片/文件。', 400);
  return clean;
}

async function attachFilesOnPage(page, files) {
  if (!Array.isArray(files) || !files.length) return;
  const input = page.locator('input[type="file"]').first();
  if (!await input.count()) throw chatError('当前 ChatGPT 页面未找到文件上传控件。');
  await input.setInputFiles(files.map(file => file.path), { timeout: 8000 })
    .catch(() => { throw chatError('无法将附件添加到 ChatGPT 输入框，请重试。'); });
  // Give ChatGPT a brief moment to start uploading/previewing attached files.
  await page.waitForTimeout(450).catch(() => {});
}

async function submit(page, text, id, files = []) {
  await waitForPrompt(page);
  const snapshot = id ? await inspectThread(page, id) : await inspect(page);
  if (snapshot.login) throw chatError('请使用 MORAI 的「手机登录 ChatGPT」重新连接。', 428);
  if (snapshot.active) throw chatError('ChatGPT 正在回复，完成后可继续发送。');
  if (files.length) await attachFilesOnPage(page, files);
  const prompt = page.locator(promptSelector).first();
  const send = page.locator(sendSelector).first();
  try {
    if (text) await prompt.fill(text, { timeout: 5000 });
    // Confirm the target and the enabled send control again after editing the prompt.
    if (id) requireChatLocation(page, id);
    else if (!onChatgpt(page) || chatgptIdFromUrl(page.url())) throw chatError('浏览器中的新对话已切换，请重试。');
    await send.click({ trial: true, timeout: files.length ? 12_000 : 5000 });
  } catch (error) {
    if (error.status) throw error;
    throw chatError('ChatGPT 的发送按钮暂不可用，请刷新手机上的对话后重试。');
  }
  if (id) requireChatLocation(page, id);
  else if (!onChatgpt(page) || chatgptIdFromUrl(page.url())) throw chatError('浏览器中的新对话已切换，请重试。');
  await send.click({ timeout: 3000 }).catch(() => {
    throw chatError('发送状态未能确认，请查看 ChatGPT 是否已收到消息。');
  });
  if (id) await page.waitForFunction(({ origin, stop, sent }) => location.origin === origin &&
    ([...document.querySelectorAll(stop)].some(node => node.getClientRects().length) ||
      [...document.querySelectorAll('[data-message-author-role="user"]')].filter(node => node.getClientRects().length).length > sent),
  { origin: chatgptOrigin, stop: stopSelector, sent: snapshot.messages.filter(message => message.role === 'user').length },
  { timeout: 6000 }).catch(() => {
    throw chatError('发送状态未能确认，请查看 ChatGPT 是否已收到消息。');
  });
}

function trackGeneration(page, slot) {
  const generation = Symbol();
  slot.generation = generation;
  slot.active = true;
  const stop = page.locator(stopSelector).first();
  void stop.waitFor({ state: 'visible', timeout: 5000 }).then(() =>
    stop.waitFor({ state: 'hidden', timeout: 300_000 })).catch(() => {}).finally(() => {
    if (slot.generation === generation) slot.active = false;
  });
}

export function createChatgptBridge(profile, launch = launchBrowser) {
  let current;
  let opening;
  let disconnected = false;
  let enabled = Boolean(statSync(join(profile, 'Default', 'Preferences'), { throwIfNoEntry: false }));
  const assetStore = createChatgptAssetStore();

  async function start(explicit = false) {
    if (current) return current;
    if (disconnected && !explicit) throw chatError('电脑上的 ChatGPT 窗口已关闭，请重新打开。', 503);
    opening ??= launch(profile).then(context => {
      const session = { context, tabs: new Map(), chats: new Map(), home: undefined };
      current = session;
      enabled = true;
      disconnected = false;
      context.once('close', () => {
        if (current !== session) return;
        current = undefined;
        disconnected = true;
      });
      return session;
    }).finally(() => { opening = undefined; });
    return opening;
  }

  async function home(session) {
    if (!session.home) {
      const openingHome = (async () => {
        const page = session.context.pages().find(page => page.url() === 'about:blank' ||
          (onChatgpt(page) && new URL(page.url()).pathname === '/')) ??
          await session.context.newPage();
        if (page.url() === 'about:blank') await navigate(page, chatgptOrigin + '/');
        page.once('close', () => { if (session.home === openingHome) session.home = undefined; });
        return page;
      })().catch(error => {
        if (session.home === openingHome) session.home = undefined;
        throw error;
      });
      session.home = openingHome;
    }
    return session.home;
  }

  function prune(session) {
    for (const [id, slot] of session.tabs) if (slot.page?.isClosed()) session.tabs.delete(id);
    if (session.tabs.size < 8) return;
    const oldest = [...session.tabs].find(([, slot]) => !slot.using && !slot.active);
    if (!oldest) throw chatError('电脑上的 ChatGPT 对话正在使用，请稍后再试。', 429);
    const [id, slot] = oldest;
    session.tabs.delete(id);
    void slot.page?.close().catch(() => {});
  }

  async function withTab(session, id, operation) {
    if (id && !chatgptId.test(id)) throw chatError('ChatGPT 对话链接无效。', 400);
    id = id?.toLowerCase();
    let slot = id && session.tabs.get(id);
    if (slot?.page?.isClosed()) {
      session.tabs.delete(id);
      slot = undefined;
    }
    const key = id || Symbol('new chat');
    if (!slot) {
      prune(session);
      const tab = { using: 0, active: false, sending: false };
      tab.ready = (async () => {
        tab.page = await session.context.newPage();
        await navigate(tab.page, id ? session.chats.get(id)?.url || chatgptOrigin + '/c/' + id : chatgptOrigin + '/');
        return tab.page;
      })().catch(async error => {
        session.tabs.delete(key);
        await tab.page?.close().catch(() => {});
        throw error;
      });
      slot = tab;
    }
    // Map order tracks tabs used most recently by MORAI.
    session.tabs.delete(key);
    session.tabs.set(key, slot);
    slot.using++;
    try { return await operation(await slot.ready, slot); }
    finally { slot.using--; }
  }

  async function list(refresh = false) {
    if (!enabled) return { state: 'setup', chats: [] };
    if (disconnected) return { state: 'disconnected', chats: [] };
    const session = await start();
    const page = await home(session);
    if (!onChatgpt(page)) return { state: 'login', chats: [] };
    let view = await inspect(page, true);
    if (refresh && !view.login && (view.composer || view.links.length)) {
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 20_000 })
        .catch(() => { throw chatError('ChatGPT 浏览器连接未能刷新，请从手机重新连接。', 503); });
      if (!onChatgpt(page)) return { state: 'login', chats: [] };
      view = await inspect(page, true);
    }
    if (view.login) return { state: 'login', chats: [] };
    const chats = [];
    const seen = new Set();
    for (const { url, title } of view.links) {
      const id = chatgptIdFromUrl(url);
      if (!id || !title || seen.has(id)) continue;
      const path = new URL(url).pathname;
      session.chats.set(id, { url: chatgptOrigin + path, title: title.slice(0, 300) });
      seen.add(id);
      chats.push({ id, title: title.slice(0, 300) });
    }
    const ready = view.composer || chats.length;
    return { state: ready ? 'ready' : 'waiting', chats };
  }

  async function signedIn() {
    const { state } = await list();
    if (state !== 'ready') throw chatError('请使用 MORAI 的「手机登录 ChatGPT」重新连接。', 428);
    return start();
  }

  return {
    list,
    async connect() {
      const page = await home(await start(true));
      await page.bringToFront();
    },
    async openPhoneLogin(viewport) {
      const session = await start(true);
      if (session.home && (await list().catch(() => null))?.state === 'ready') return;
      const page = await session.context.newPage();
      try {
        await page.setViewportSize(viewport);
        await page.bringToFront();
        await navigate(page, chatgptOrigin + '/auth/login');
        return page;
      } catch (error) {
        await page.close().catch(() => {});
        throw error;
      }
    },
    async acceptPhoneLogin(page, active) {
      const session = current;
      if (!session || page.context() !== session.context || !onChatgpt(page) ||
          new URL(page.url()).pathname.startsWith('/auth/')) return false;
      const view = await inspect(page, true);
      if (!active() || current !== session || !onChatgpt(page) || view.login ||
          (!view.composer && !view.links.length)) return false;
      const adopted = Promise.resolve(page);
      session.home = adopted;
      page.once('close', () => { if (session.home === adopted) session.home = undefined; });
      return true;
    },
    activity() {
      if (!current) return [];
      return [...current.tabs].flatMap(([id, slot]) => {
        if (typeof id !== 'string' || !slot.page || slot.page.isClosed() || chatgptIdFromUrl(slot.page.url()) !== id) return [];
        return [{ id, title: current.chats.get(id)?.title, running: Boolean(slot.active || slot.sending) }];
      });
    },
    async read(id, refresh = false) {
      if (!enabled) throw chatError('请使用 MORAI 的「手机登录 ChatGPT」建立连接。', 428);
      const session = await start();
      return withTab(session, id, async (page, slot) => {
        if (slot.refreshing) await slot.refreshing;
        let view = await inspectThread(page, id);
        if (refresh && slot.read && !slot.refreshing && !slot.sending && !view.active) {
          slot.refreshing = navigate(page, view.url).finally(() => { slot.refreshing = undefined; });
          await slot.refreshing;
          view = await inspectThread(page, id);
        }
        slot.read = true;
        slot.active = view.active;
        const title = view.title && view.title !== 'ChatGPT' ? view.title.slice(0, 300) : session.chats.get(id)?.title || 'ChatGPT 对话';
        const messages = assetStore.rewriteMessages(id, view.messages);
        return { id, title, model: view.model || '', canRegenerate: Boolean(view.canRegenerate),
          active: view.active || slot.sending,
          ready: Boolean(view.composer || messages.length), messages };
      });
    },
    async readAsset(assetId) {
      const cached = assetStore.getCached(assetId);
      if (cached) return cached;
      const record = assetStore.getRecord(assetId);
      if (!record) throw chatError('找不到该 ChatGPT 图片或文件，请刷新对话后重试。', 404);
      const session = await start();
      const slot = record.chatId ? session.tabs.get(record.chatId) : null;
      const page = (slot?.page && !slot.page.isClosed())
        ? slot.page
        : (await home(session));
      const fetched = await fetchAssetFromPage(page, record);
      assetStore.setCached(assetId, fetched);
      return fetched;
    },
    async send(id, value, files = []) {
      const text = chatText(value, files.length > 0);
      if (!enabled) throw chatError('请使用 MORAI 的「手机登录 ChatGPT」建立连接。', 428);
      return withTab(await start(), id, async (page, slot) => {
        if (slot.sending || slot.refreshing) throw chatError('对话正在更新，请稍候。', 429);
        slot.sending = true;
        try {
          await submit(page, text, id, files);
          trackGeneration(page, slot);
        } finally { slot.sending = false; }
      });
    },
    async create(value, files = []) {
      const text = chatText(value, files.length > 0);
      const session = await signedIn();
      return withTab(session, undefined, async (page, slot) => {
        try {
          await submit(page, text, undefined, files);
          slot.active = true;
          await page.waitForURL(url => Boolean(chatgptIdFromUrl(url)), { timeout: 25_000, waitUntil: 'commit' })
            .catch(() => { throw chatError('新对话尚未确认，请刷新手机的 ChatGPT 对话列表并核对消息。'); });
          const id = chatgptIdFromUrl(page.url());
          if (!id) throw chatError('ChatGPT 未返回新对话链接。');
          trackGeneration(page, slot);
          for (const [key, entry] of session.tabs) if (entry === slot) session.tabs.delete(key);
          session.tabs.set(id, slot);
          return { id };
        } catch (error) {
          if (!slot.active) await page.close().catch(() => {});
          throw error;
        }
      });
    },
    async stop(id) {
      if (!enabled) throw chatError('请使用 MORAI 的「手机登录 ChatGPT」建立连接。', 428);
      return withTab(await start(), id, async page => {
        requireChatLocation(page, id);
        const stop = page.locator(stopSelector).first();
        if (await stop.isVisible()) await stop.click({ timeout: 4000 });
      });
    },
    async regenerate(id) {
      if (!enabled) throw chatError('请使用 MORAI 的「手机登录 ChatGPT」建立连接。', 428);
      return withTab(await start(), id, async (page, slot) => {
        requireChatLocation(page, id);
        const btn = page.locator(regenerateSelector).last();
        if (!await btn.isVisible().catch(() => false)) throw chatError('当前回复暂不支持重新生成。');
        await btn.click({ timeout: 4000 });
        trackGeneration(page, slot);
      });
    },
    async listModels(id) {
      const session = await signedIn();
      const run = async page => {
        const trigger = page.locator(modelButtonSelector).first();
        if (!await trigger.isVisible().catch(() => false)) return { current: '', models: [] };
        const current = ((await trigger.innerText().catch(() => '')) || '').replace(/\s+/g, ' ').trim();
        await trigger.click({ timeout: 3000 }).catch(() => {});
        await page.waitForTimeout(220).catch(() => {});
        const models = await page.evaluate(() => {
          const items = [...document.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [data-testid^="model-switcher-"]')]
            .filter(node => node.getClientRects().length > 0 && !node.closest('[aria-hidden="true"]'));
          const seen = new Set();
          const out = [];
          for (const node of items) {
            const lines = (node.innerText || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
            const name = lines[0] || '';
            const description = lines.slice(1).join(' · ').slice(0, 120);
            if (!name || name.length > 60 || seen.has(name) || /^(?:More models|更多模型|Upgrade|升级)/i.test(name)) continue;
            seen.add(name);
            out.push({ id: name, name, description });
          }
          return out;
        }).catch(() => []);
        await page.keyboard.press('Escape').catch(() => {});
        return { current, models };
      };
      if (id && chatgptId.test(id)) return withTab(session, id, page => run(page));
      return run(await home(session));
    },
    async selectModel(id, modelName) {
      const target = typeof modelName === 'string' ? modelName.trim() : '';
      if (!target || target.length > 80) throw chatError('请选择有效的模型名称。', 400);
      const session = await signedIn();
      const run = async page => {
        const trigger = page.locator(modelButtonSelector).first();
        if (!await trigger.isVisible().catch(() => false)) throw chatError('当前 ChatGPT 页面未提供模型切换按钮。');
        await trigger.click({ timeout: 3000 });
        await page.waitForTimeout(220).catch(() => {});
        const item = page.locator('[role="menuitem"], [role="menuitemradio"], [data-testid^="model-switcher-"]')
          .filter({ hasText: target }).first();
        if (!await item.isVisible().catch(() => false)) {
          await page.keyboard.press('Escape').catch(() => {});
          throw chatError(`未找到模型「${target}」。`);
        }
        await item.click({ timeout: 3000 });
        await page.waitForTimeout(220).catch(() => {});
        const current = ((await trigger.innerText().catch(() => '')) || target).replace(/\s+/g, ' ').trim();
        return { current };
      };
      if (id && chatgptId.test(id)) return withTab(session, id, page => run(page));
      return run(await home(session));
    },
    async renameChat(id, title) {
      const cleanTitle = typeof title === 'string' ? title.trim().slice(0, 120) : '';
      if (!cleanTitle) throw chatError('请输入新的对话名称。', 400);
      if (!chatgptId.test(id)) throw chatError('ChatGPT 对话链接无效。', 400);
      const session = await signedIn();
      const page = await home(session);
      const link = page.locator(`nav a[href*="/c/${id}"], aside a[href*="/c/${id}"]`).first();
      if (!await link.isVisible().catch(() => false)) throw chatError('未在 ChatGPT 侧栏找到该对话，请先刷新列表。', 404);
      const row = link.locator('xpath=ancestor::li[1] | ancestor::div[1]').first();
      await row.hover({ timeout: 2500 }).catch(() => {});
      const moreBtn = row.locator('button[data-testid*="options"], button[aria-haspopup="menu"], button[aria-label*="Options" i], button[aria-label*="选项" i], button[aria-label*="更多" i]').first();
      if (!await moreBtn.isVisible().catch(() => false)) throw chatError('当前 ChatGPT 侧栏未找到对话选项菜单。');
      await moreBtn.click({ timeout: 2500 });
      const renameItem = page.locator('[role="menuitem"]').filter({ hasText: /^(?:Rename|重命名)$/i }).first();
      if (!await renameItem.isVisible({ timeout: 2500 }).catch(() => false)) {
        await page.keyboard.press('Escape').catch(() => {});
        throw chatError('未找到重命名选项。');
      }
      await renameItem.click({ timeout: 2500 });
      const input = row.locator('input').first();
      await input.waitFor({ state: 'visible', timeout: 2500 }).catch(() => {});
      await input.fill(cleanTitle, { timeout: 2500 });
      await input.press('Enter');
      await page.waitForTimeout(350).catch(() => {});
      const cached = session.chats.get(id);
      if (cached) cached.title = cleanTitle;
      return { id, title: cleanTitle };
    },
    async deleteChat(id) {
      if (!chatgptId.test(id)) throw chatError('ChatGPT 对话链接无效。', 400);
      const session = await signedIn();
      const page = await home(session);
      const link = page.locator(`nav a[href*="/c/${id}"], aside a[href*="/c/${id}"]`).first();
      if (!await link.isVisible().catch(() => false)) throw chatError('未在 ChatGPT 侧栏找到该对话，请先刷新列表。', 404);
      const row = link.locator('xpath=ancestor::li[1] | ancestor::div[1]').first();
      await row.hover({ timeout: 2500 }).catch(() => {});
      const moreBtn = row.locator('button[data-testid*="options"], button[aria-haspopup="menu"], button[aria-label*="Options" i], button[aria-label*="选项" i], button[aria-label*="更多" i]').first();
      if (!await moreBtn.isVisible().catch(() => false)) throw chatError('当前 ChatGPT 侧栏未找到对话选项菜单。');
      await moreBtn.click({ timeout: 2500 });
      const delItem = page.locator('[role="menuitem"]').filter({ hasText: /^(?:Delete|删除)$/i }).first();
      if (!await delItem.isVisible({ timeout: 2500 }).catch(() => false)) {
        await page.keyboard.press('Escape').catch(() => {});
        throw chatError('未找到删除选项。');
      }
      await delItem.click({ timeout: 2500 });
      const confirmBtn = page.locator('[role="dialog"] button, [data-testid="delete-conversation-confirm-button"]').filter({ hasText: /^(?:Delete|删除|确认删除)$/i }).last();
      if (await confirmBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
        await confirmBtn.click({ timeout: 3000 });
      }
      await page.waitForTimeout(450).catch(() => {});
      const tab = session.tabs.get(id);
      if (tab) {
        session.tabs.delete(id);
        await tab.page?.close().catch(() => {});
      }
      session.chats.delete(id);
      return { deleted: id };
    },
    async close() {
      const session = current ?? await opening?.catch(() => {});
      await session?.context.close().catch(() => {});
    }
  };
}
