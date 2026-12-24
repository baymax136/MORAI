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
