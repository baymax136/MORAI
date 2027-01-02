import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { BUILTIN_PETS } from '../public/pet.js';

const executablePath = [
  chromium.executablePath(),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium', '/usr/bin/google-chrome',
  ...[process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)
    .map(root => root + '/Google/Chrome/Application/chrome.exe')
].find(path => existsSync(path));

async function openPetPage(t) {
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const origin = 'https://morai-pet.fixture';
  await page.route('**/*', route => {
    const { origin: host, pathname } = new URL(route.request().url());
    if (host !== origin) return route.abort();
    if (pathname === '/') return route.fulfill({
      contentType: 'text/html',
      body: '<link rel="stylesheet" href="/app.css"><main></main>'
    });
    const dir = pathname.startsWith('/pet-overlay.') ? 'mobile' : pathname.endsWith('.mjs') ? 'lib' : 'public';
    const path = fileURLToPath(new URL(`../${dir}${pathname}`, import.meta.url));
    return route.fulfill({ path });
  });

  await page.goto(origin);
  return { page, origin, errors };
}

test('网页桌宠锁定手动拖动后仍能点击和自主移动，刷新保留锁定，解锁可重新拖动', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const { page, errors } = await openPetPage(t);
  page.setDefaultTimeout(5000);
  const pet = page.locator('.morai-pet');
  const avatar = pet.locator('.morai-pet-avatar');
  const menu = page.locator('.morai-pet-menu');
  const lock = menu.locator('[data-lock-for="pet-drag"]');
  const position = () => pet.evaluate(el => [el.style.left, el.style.top, localStorage.getItem('morai:pet-pos-v2')]);
  async function install() {
    await page.evaluate(async () => {
      const { installFloatingPet } = await import('/pet.js');
      window.pet = installFloatingPet();
    });
    await page.waitForFunction(() => document.querySelector('.morai-pet').style.left);
  }
  async function drag() {
    const { x, y, width, height } = await avatar.boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(x - 120, y - 80, { steps: 4 });
    await page.mouse.up();
  }
  await install();
  const initial = await position();
  await avatar.click({ button: 'right' });
  await lock.click();
  assert.equal(await lock.getAttribute('aria-pressed'), 'true');
  await menu.locator('.morai-pet-menu-close').click();
  await drag();
  assert.deepEqual(await position(), initial);
  assert.equal(await menu.isVisible(), false);

  await page.reload();
  await install();
  const touch = { pointerType: 'touch', pointerId: 3, clientX: 290, clientY: 440 };
  await avatar.dispatchEvent('pointerdown', touch);
  await avatar.dispatchEvent('pointermove', { ...touch, clientX: 100 });
  await avatar.dispatchEvent('pointerup', { ...touch, clientX: 100 });
  assert.deepEqual(await position(), initial);
  assert.equal(await menu.isVisible(), false);
  await avatar.click();
  assert.equal(await lock.getAttribute('aria-pressed'), 'true');
  await menu.getByRole('button', { name: '会话区' }).click();
  await menu.locator('.morai-pet-menu-close').click();
  await page.evaluate(() => window.pet.triggerRoamStep());
  await page.waitForFunction(y => document.querySelector('.morai-pet').style.top !== y, initial[1]);
  assert.equal(await pet.evaluate(el => el.classList.contains('is-roaming')), true);
  await avatar.dispatchEvent('contextmenu');
  await menu.getByRole('button', { name: '固定' }).click();
  await lock.click();
  assert.equal(await lock.getAttribute('aria-pressed'), 'false');
  await menu.locator('.morai-pet-menu-close').click();
  await drag();
  assert.ok((await position())[2]);
  assert.deepEqual(errors, []);
});

test('网页恢复 Live2D 时等待可见画布，加载停滞和 WebGL 丢失后自动重建，切换形象取消重试', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const { page, errors } = await openPetPage(t);
  page.setDefaultTimeout(5000);
  await page.clock.install();
  await page.route('**/vendor/l2d.js', route => route.fulfill({
    contentType: 'text/javascript',
    body: `export function init(canvas) {
      const events = {};
      window.sizes.push([canvas.clientWidth, canvas.clientHeight]);
      return {
        on(name, fn) { events[name] = fn; },
        load() {
          if (sizes.length === 1) {
            window.late = events.loaded;
            events.loadprogress(1, 3, 'model');
            return new Promise(() => {});
          }
          events.loaded();
        },
        destroy() { window.disposed++; }
      };
    }`
  }));
  await page.evaluate(async () => {
    window.Live2D = {};
    window.sizes = [];
    window.ready = window.disposed = 0;
    window.enabled = false;
    const { installFloatingPet } = await import('/pet.js');
    const model = { id: 'l2d-test', kind: 'live2d', live2dEntry: '/test.model3.json' };
    window.pet = installFloatingPet({
      getSkin: () => model.id, getEnabled: () => enabled, getCustomPets: () => [model],
      onLive2dReady: () => { window.ready++; }
    });
  });
  await page.clock.runFor(150);
  assert.deepEqual(await page.evaluate(() => sizes), []);
  await page.evaluate(() => { window.enabled = true; pet.syncVisibility(); });
  await page.waitForFunction(() => window.late);
  await page.clock.fastForward(20100);
  await page.clock.fastForward(900);
  await page.waitForFunction(() => ready === 1);
  const canvas = page.locator('.pet-live2d-canvas');
  await page.evaluate(() => { late(); pet.syncVisibility(); pet.updateFromState({ active: true }); });
  await canvas.dispatchEvent('webglcontextlost');
  await page.clock.fastForward(900);
  await page.waitForFunction(() => ready === 2);
  assert.equal(await page.locator('.pet-live2d-loading').count(), 0);
  await canvas.dispatchEvent('webglcontextlost');
  await page.evaluate(() => pet.setSkin('slime'));
  await page.clock.fastForward(25000);
  assert.deepEqual(await page.evaluate(() => [sizes, disposed, ready, pet.getSkin()]),
    [[[136, 168], [136, 168], [136, 168]], 3, 2, 'slime']);
  assert.equal(await canvas.count(), 0);
  assert.deepEqual(errors, []);
});

test('Live2D gaze waits for the canvas to recover after a hidden chat becomes active', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const { page, errors } = await openPetPage(t);
  await page.route('**/vendor/l2d.js', route => route.fulfill({
    contentType: 'text/javascript',
    body: `export function init(canvas) {
      let loaded;
      return {
        on(name, fn) { if (name === 'loaded') loaded = fn; },
        load() { loaded(); },
        _state: { l2d6Model: {
          onMouseMove({ clientX, clientY }) {
            const rect = canvas.getBoundingClientRect();
            window.gaze.push([canvas.width, canvas.height, rect.width, rect.height, clientX, clientY]);
          }
        } }
      };
    }`
  }));
  await page.evaluate(async () => {
    window.Live2D = {};
    window.gaze = [];
    const { installFloatingPet } = await import('/pet.js');
    const model = { id: 'l2d-test', kind: 'live2d', live2dEntry: '/test.model3.json' };
    document.body.insertAdjacentHTML('beforeend', '<section id="transcript" style="width:500px;height:400px"></section>');
    window.pet = installFloatingPet({
      getSkin: () => model.id, getCustomPets: () => [model], onLive2dReady: () => { window.ready = true; }
    });
  });
  await page.waitForFunction(() => window.ready, undefined, { timeout: 5000 });
  const gaze = await page.evaluate(async () => {
    const frame = () => new Promise(requestAnimationFrame);
    const canvas = document.querySelector('.pet-live2d-canvas');
    const { width, height } = canvas;
    pet.updateFromState({}, { visible: false });
    // l2d's resize observer restores the drawing buffer after CSS layout.
    canvas.width = canvas.height = 0;
    pet.updateFromState({ active: true });
    await frame();
    canvas.width = width;
    canvas.height = height;
    await frame();
    await frame();
    return window.gaze;
  });
  assert.ok(gaze.length > 0, 'tracking should resume without another pointer event');
  for (const [w, h, cssW, cssH, x, y] of gaze) {
    assert.ok(w > 0 && h > 0 && cssW > 0 && cssH > 0, 'zero-size canvas would corrupt Cubism gaze');
    assert.ok(Number.isFinite(x) && Number.isFinite(y));
  }
  // A reset must also cancel a pending look when only the CSS box is hidden.
  assert.deepEqual(await page.evaluate(async () => {
    window.gaze = [];
    const canvas = document.querySelector('.pet-live2d-canvas');
    canvas.hidden = true;
    pet.updateFromState({ approvals: [{}] });
    pet.resetMood();
    canvas.hidden = false;
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    return window.gaze;
  }), []);
  assert.deepEqual(errors, []);
});

test('安卓悬浮窗按可见轮廓贴边，缩放后仍贴边，移开恢复居中', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const { page, origin, errors } = await openPetPage(t);
  await page.setViewportSize({ width: 78, height: 78 });
  await page.goto(origin + '/pet-overlay.html');
  await page.addStyleTag({ content: '.morai-pet-avatar { transition: none !important; }' });
  const bounds = () => page.locator('.pet-body-group').evaluate(el => el.getBoundingClientRect().toJSON());
  for (const { id } of BUILTIN_PETS) {
    await page.evaluate(skin => window.moraiSetOverlaySettings({ skin, opacity: 1 }), id);
    await page.evaluate(() => window.moraiSetOverlayEdges(-1, 0));
    const left = await bounds();
    assert.ok(Math.abs(left.x) < 1, JSON.stringify(left));
    await page.evaluate(() => window.moraiSetOverlayEdges(1, 1));
    const right = await bounds();
    assert.ok(Math.abs(right.x + right.width - 78) < 1, JSON.stringify(right));
    assert.ok(Math.abs(right.y + right.height - 78) < 1, JSON.stringify(right));
  }
  await page.setViewportSize({ width: 39, height: 39 });
  await page.waitForFunction(() => document.querySelector('.morai-pet-avatar').offsetWidth === 39);
  const small = await bounds();
  assert.ok(Math.abs(small.x + small.width - 39) < 1, JSON.stringify(small));
  await page.evaluate(() => window.moraiSetOverlayEdges(0, 0));
  const center = await bounds();
  assert.ok(Math.abs(center.x * 2 + center.width - 39) < 1, JSON.stringify(center));
  assert.deepEqual(errors, []);
});

test('robot selection and task feedback work in the gallery and Android overlay', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const { page, origin, errors } = await openPetPage(t);
  await page.evaluate(async () => {
    const { installFloatingPet } = await import('/pet.js');
    const { openPetStudioSheet } = await import('/pet-studio.js');
    window.bridgeMessages = [];
    window.moraiPetControl = { postMessage: raw => bridgeMessages.push(raw) };
    window.pet = installFloatingPet();
    openPetStudioSheet({
      showSheet: () => document.querySelector('main'),
      currentSkin: window.pet.getSkin(),
      onSelectSkin: skin => window.pet.setSkin(skin)
    });
  });
  const robot = page.locator('.morai-pet-avatar .pet-robot');
  const crests = new Map();
  for (const { id, name } of BUILTIN_PETS) {
    const card = page.locator('.pet-gallery-card').filter({ hasText: name });
    await card.click();
    assert.equal(await card.getAttribute('data-active'), 'true');
    assert.equal(await page.evaluate(() => window.pet.getSkin()), id);
    const crest = await robot.getAttribute('data-crest');
    assert.equal(await card.locator('.pet-robot').getAttribute('data-crest'), crest);
    crests.set(id, crest);
    for (const [state, part] of [
      [{ approvals: [{}] }, '.pet-fx-wait'],
      [{ active: true }, '.pet-eye-normal'],
      [{}, '.pet-eye-happy'],
      [{ active: true }, '.pet-eye-normal'],
      [{ turns: [{ status: 'failed' }] }, '.pet-fx-error']
    ]) {
      await page.evaluate(input => window.pet.updateFromState(input), state);
      assert.ok(await robot.locator(part).isVisible(), name + ' ' + part);
    }
    await page.evaluate(() => window.pet.resetMood());
  }

  const bridge = await page.evaluate(async () => {
    window.pet.setSize(1.25);
    window.pet.setOpacity(0.65);
    window.pet.setBehavior({ clickAction: 'specific_expr', clickTarget: 'smile' });
    await new Promise(requestAnimationFrame);
    window.pet.playLive2dExpression('smile');
    window.pet.triggerLive2dPreview('wink', 'dance.motion3.json');
    return { settings: window.moraiPetSettings(), messages: window.bridgeMessages };
  });
  assert.equal(bridge.settings.size, 1.25);
  assert.equal(bridge.settings.opacity, 0.65);
  assert.equal(bridge.settings.behavior.clickTarget, 'smile');
  assert.equal(bridge.messages.at(-3), 'sync');
  assert.equal(JSON.parse(bridge.messages.at(-2)).type, 'playLive2dExpression');
  assert.deepEqual(JSON.parse(bridge.messages.at(-1)).args, ['wink','dance.motion3.json']);
  await page.setViewportSize({ width: 170, height: 196 });
  await page.goto(origin + '/pet-overlay.html');
  for (const [skin, crest] of crests) {
    await page.evaluate(skin => window.moraiSetOverlaySettings({ skin, opacity: 1 }), skin);
    assert.ok(await robot.isVisible());
    assert.equal(await robot.getAttribute('data-crest'), crest);
  }
  await page.setViewportSize({ width: 136, height: 168 });
  await page.route('**/vendor/l2d.js', route => route.fulfill({
    contentType: 'text/javascript',
    body: `export function init(canvas) {
      let loaded;
      return {
        on(name, fn) { if (name === 'loaded') loaded = fn; },
        load() {
          window.loads++;
          loaded();
          requestAnimationFrame(() => canvas.getContext('2d').fillRect(17, 42, 85, 84));
        },
        setExpression(id) { window.effects.push('face:' + id); },
        playMotionByFile(file) { window.effects.push('motion:' + file); }
      };
    }`
  }));
  await page.evaluate(() => {
    window.Live2D = {};
    window.loads = 0;
    window.effects = [];
    window.overlay = { skin: 'l2d-aabbccdd', opacity: 1, directOrigin: 'https://desktop-a.test' };
    localStorage.setItem('morai:overlay-live2d', JSON.stringify({
      id: overlay.skin, kind: 'live2d', live2dEntry: '/api/pets/assets/l2d-aabbccdd/model/test.model3.json'
    }));
    window.moraiSetOverlayEdges(1, 0);
    window.moraiSetOverlaySettings(overlay);
    window.moraiPetCommand({ skin: overlay.skin, type: 'playLive2dExpression', args: ['smile'] });
  });
  await page.waitForFunction(() => window.loads === 1, undefined, { timeout: 5000 });
  // A Live2D model can have different transparent margins on the two sides.
  await page.waitForFunction(() => Math.abs(document.querySelector('.pet-live2d-canvas').getBoundingClientRect().x - 34) < 1,
    undefined, { timeout: 3000 });
  await page.evaluate(() => window.moraiSetOverlayEdges(-1, 0));
  await page.waitForFunction(() => Math.abs(document.querySelector('.pet-live2d-canvas').getBoundingClientRect().x + 17) < 1,
    undefined, { timeout: 3000 });
  assert.deepEqual(await page.evaluate(() => window.effects), ['face:smile']);
  await page.evaluate(() => {
    overlay.behavior = { clickAction: 'specific_action', clickTarget: 'tap.motion3.json' };
    overlay.liveSettings = { id: overlay.skin, moodBindings: { idle: { expression: 'happy' } } };
    window.moraiSetOverlaySettings(overlay);
    window.moraiTapPet();
    window.moraiPetCommand({ skin: overlay.skin, type: 'triggerLive2dPreview', args: ['wink', 'dance.motion3.json'] });
    window.moraiPetCommand({ skin: 'l2d-other', type: 'playLive2dExpression', args: ['wrong'] });
    window.moraiSetOverlaySettings(overlay);
  });
  assert.deepEqual(await page.evaluate(() => window.effects), [
    'face:smile', 'face:happy', 'motion:tap.motion3.json', 'face:wink', 'motion:dance.motion3.json'
  ]);
  const canvas = await page.locator('.pet-live2d-canvas').elementHandle();
  await page.evaluate(() => {
    window.moraiSetOverlaySettings({ ...overlay, directOrigin: 'https://desktop-b.test' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  assert.ok(await canvas.evaluate(node => node.isConnected && window.loads === 1));
  assert.deepEqual(errors, []);
});

test('手机和平板的输入框伙伴预览完整显示并与名字留出间距', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const { page, errors } = await openPetPage(t);
  await page.evaluate(async () => {
    const { openPetStudioSheet } = await import('/pet-studio.js');
    openPetStudioSheet({ showSheet: () => document.querySelector('main') });
  });
  for (const width of [390, 1180]) {
    await page.setViewportSize({ width, height: 820 });
    for (const name of ['绛雪', '陆弦']) {
      const card = page.locator('.pet-gallery-card').filter({ hasText: name });
      const gap = await card.evaluate(async el => {
        const image = el.querySelector('.pet-gallery-thumb img');
        await image.decode();
        return el.querySelector('strong').getBoundingClientRect().top - image.getBoundingClientRect().bottom;
      });
      assert.ok(gap >= 4, `${width}px 下${name}的预览图与名字间距为 ${gap}px`);
    }
  }
  assert.deepEqual(errors, []);
});

test('手机长文首行避开垂脚，缩放、隐藏和换回普通桌宠后恢复间距', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const { page, errors } = await openPetPage(t);
  await page.setViewportSize({ width: 390, height: 650 });
  const original = await page.evaluate(async () => {
    const { installFloatingPet } = await import('/pet.js');
    document.body.insertAdjacentHTML('beforeend', '<div class="dock-inner" style="position:fixed;bottom:10px;left:8px;right:8px"><div class="quick-tools"><button>详情</button></div><form id="composer" class="composer"><textarea></textarea></form></div>');
    const form = document.getElementById('composer');
    form.querySelector('textarea').value = '做个有天气预报和昼夜切换的露营网站，我想看山顶那片星空。';
    const h = form.offsetHeight;
    window.pet = installFloatingPet({ anchorEl: form, getSkin: () => 'jiangxue' });
    return h;
  });
  await page.locator('.pet-seated-canvas[data-action="idle"]').waitFor({ timeout: 4500 });
  for (const size of [1, 1.5]) {
    await page.evaluate(n => pet.setSize(n), size);
    await page.waitForFunction(() => {
      const c = document.querySelector('.pet-seated-canvas').getBoundingClientRect();
      const form = document.getElementById('composer');
      const input = form.querySelector('textarea');
      const line = input.getBoundingClientRect().top + parseFloat(getComputedStyle(input).paddingTop);
      return Math.abs(c.top + c.height * .715 - form.getBoundingClientRect().top) < 2 &&
        c.top + c.height * .965 <= line &&
        document.querySelector('.quick-tools').getBoundingClientRect().right <= c.left + 1;
    }, undefined, { timeout: 3500 });
  }
  await page.evaluate(() => pet.updateFromState({}, { visible: false }));
  const height = () => page.locator('#composer').evaluate(f => f.offsetHeight);
  assert.equal(await height(), original);
  await page.evaluate(() => pet.updateFromState({}));
  await page.locator('#composer.has-seated-pet').waitFor({ timeout: 3000 });
  await page.evaluate(() => pet.setSkin('slime'));
  await page.locator('#composer.has-seated-pet').waitFor({ state: 'detached', timeout: 3000 });
  assert.equal(await height(), original);
  assert.equal(await page.locator('.quick-tools').evaluate(el => getComputedStyle(el).marginRight), '0px');
  assert.deepEqual(errors, []);
});

test('完整坐姿只在空闲起落时切换，输入看字，完成时先转眼再抬头', async () => {
  const { createSeatedMotion } = await import('../public/pet-seated.js');
  for (const boy of [0, 1]) {
    const step = createSeatedMotion(boy);
    function run(frames, options) {
      let result;
      for (let i = 0; i < frames; i++) result = step(.05, options);
      return result;
    }
    const rest = step(0);
    const glance = run(20, { pointer: { x: -.6, y: .44 } });
    assert.ok(glance.gaze.x < -.55 && glance.face.x < -.5);
    const start = run(160, { typing: true, ratio: .15 });
    assert.equal(start.seated, false);
    assert.equal(start.swap, 0);
    assert.ok(start.gaze.y > .9 && start.face.y > .9);
    const end = run(15, { typing: true, ratio: .84 });
    assert.ok(end.gaze.x < start.gaze.x - .6);
    const up = step(.05, { mood: 'happy' });
    assert.ok(up.gaze.y < up.face.y && up.face.y > .8);
    const smile = run(19, { mood: 'happy' });
    assert.ok(smile.react > .9 && smile.face.y < .16);
    assert.equal(smile.seated, rest.seated);
    assert.equal(step(.05, { mood: 'error' }).react, -10);
    const sit = run(15);
    assert.equal(sit.seated, true);
    assert.equal(sit.swap, 0);
    assert.equal(run(14, { typing: true }).seated, true);
    assert.ok(run(15, { typing: true, follow: false }).face.y < .65);
    assert.equal(run(310).seated, false);
    assert.deepEqual(step(.05, { reduced: true }), step(.05, { reduced: true }));
  }
});

test('绛雪和陆弦的盘腿、手臂和袖口在打字、点头、眨眼时不移位，垂坐时能晃腿', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const { page, errors } = await openPetPage(t);
  const reports = await page.evaluate(async () => {
    const { makeParts, renderActor, createSeatedMotion } = await import('/pet-seated.js');
    const create = (width, height) => Object.assign(document.createElement('canvas'), { width, height });
    const g = create(800, 800).getContext('2d', { willReadFrequently: true });
    const reports = [];
    for (const [boy, id] of ['jiangxue', 'luxian'].entries()) {
      const pictures = await Promise.all([0, 1].map(async i => {
        const image = new Image();
        image.src = '/pet-' + id + '-' + i + '.webp';
        await image.decode();
        return image;
      }));
      const parts = makeParts(boy, pictures, create, Path2D);
      const advance = createSeatedMotion(boy);
      for (const seated of [false, true]) {
        let base, stable = true, moves = false, visible = false;
        for (let i = 0; i < 72; i++) {
          const state = advance(.05, { typing: i < 30, mood: i >= 40 ? 'happy' : 'idle' });
          g.setTransform(1, 0, 0, 1, 400, 572);
          g.clearRect(-400, -572, 800, 800);
          renderActor(g, boy, parts, { ...state, seated, swap: 0 });
          // 盘坐覆盖前臂、双手、交叠的小腿和鞋。垂坐只固定到膝盖，脚应自由摆动。
          const contact = g.getImageData(185, seated ? 411 : 490, 430, seated ? 170 : 100).data;
          // 垂腿时，座面以下的两条小腿会摆动。两边支撑在座面上的手指仍需固定。
          if (!seated) {
            for (let y = 82; y < 100; y++) contact.fill(0, 4 * (430 * y + 115), 4 * (430 * y + 315));
          }
          const motion = g.getImageData(230, seated ? 110 : 685, 340, 100).data;
          if (!base) {
            base = { contact, motion };
            visible = contact.filter((v, k) => k % 4 === 3 && v > 180).length > 12000;
          } else {
            stable &&= contact.every((v, k) => v === base.contact[k]);
            moves ||= motion.some((v, k) => v !== base.motion[k]);
          }
        }
        reports.push({ id, seated, visible, stable, moves });
      }
    }
    return reports;
  });
  for (const row of reports) assert.ok(row.visible && row.stable && row.moves, JSON.stringify(row));
  assert.equal(reports.length, 4);
  assert.deepEqual(errors, []);
});


test('工坊伙伴跟随输入和任务状态，失败、取消、待确认不庆祝，快速切换可恢复', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
  const { page, errors } = await openPetPage(t);
  await page.evaluate(async () => {
    const { installFloatingPet } = await import('/pet.js');
    const { openPetStudioSheet } = await import('/pet-studio.js');
    document.body.insertAdjacentHTML('beforeend', '<form id="composer" style="position:fixed;right:30px;bottom:40px;width:385px;height:130px"></form>');
    window.pet = installFloatingPet({ anchorEl: document.getElementById('composer') });
    openPetStudioSheet({
      showSheet: () => document.querySelector('main'),
      currentSkin: pet.getSkin(), onSelectSkin: id => pet.setSkin(id)
    });
  });
  const action = name => page.locator('.pet-seated-canvas[data-action="' + name + '"]').waitFor({ timeout: 4500 });
  const update = value => page.evaluate(data => pet.updateFromState(data), value);
  for (const name of ['绛雪', '陆弦']) {
    await page.locator('.pet-gallery-card').filter({ hasText: name }).click();
    await action('idle');
    assert.equal(await page.locator('.pet-seated-canvas').getAttribute('aria-label'), name);
    assert.ok(await page.evaluate(() => {
      const canvas = document.querySelector('.pet-seated-canvas');
      const box = canvas.getBoundingClientRect();
      const top = document.getElementById('composer').getBoundingClientRect().top;
      return Math.abs(box.top + box.height * .715 - top) < 2 &&
        canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some(v => v > 20);
    }));
    await page.evaluate(() => pet.notifyTyping({ textLength: 8 }));
    await action('reading');
    await page.evaluate(() => pet.notifyUserSend());
    await update({ active: true });
    await action('working');
    await update({ active: true, approvals: [{}] });
    await action('waiting');
    await update({ turns: [{ status: 'failed' }] });
    await action('error');
    await update({ active: true });
    await update({ turns: [{ status: 'interrupted' }] });
    await action('idle');
    await update({ active: true });
    await update({ turns: [{ status: 'completed' }] });
    await action('greeting');
    await page.evaluate(() => pet.resetMood());
  }
  await page.evaluate(() => { pet.setSkin('jiangxue'); pet.setSkin('luxian'); pet.setSkin('slime'); });
  await page.locator('.morai-pet-avatar .pet-robot').waitFor();
  assert.equal(await page.locator('.pet-seated-canvas').count(), 0);
  assert.deepEqual(errors, []);
});
