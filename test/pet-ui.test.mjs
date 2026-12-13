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

test('robot selection and task feedback work in the gallery and Android overlay', {
  skip: !executablePath && 'Chromium unavailable'
}, async t => {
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
  await page.evaluate(async () => {
    const { installFloatingPet } = await import('/pet.js');
    const { openPetStudioSheet } = await import('/pet-studio.js');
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

  await page.setViewportSize({ width: 170, height: 196 });
  await page.goto(origin + '/pet-overlay.html');
  for (const [skin, crest] of crests) {
    await page.evaluate(skin => window.moraiSetOverlaySettings({ skin, opacity: 1 }), skin);
    assert.ok(await robot.isVisible());
    assert.equal(await robot.getAttribute('data-crest'), crest);
  }
  await page.route('**/vendor/l2d.js', route => route.fulfill({
    contentType: 'text/javascript',
    body: `export function init() {
      let loaded;
      return {
        on(name, fn) { if (name === 'loaded') loaded = fn; },
        load() { window.loads++; loaded(); }
      };
    }`
  }));
  await page.evaluate(() => {
    window.Live2D = {};
    window.loads = 0;
    window.overlay = { skin: 'l2d-aabbccdd', opacity: 1, directOrigin: 'https://desktop-a.test' };
    localStorage.setItem('morai:overlay-live2d', JSON.stringify({
      id: overlay.skin, kind: 'live2d', live2dEntry: '/api/pets/assets/l2d-aabbccdd/model/test.model3.json'
    }));
    window.moraiSetOverlaySettings(overlay);
  });
  await page.waitForFunction(() => window.loads === 1, undefined, { timeout: 5000 });
  const canvas = await page.locator('.pet-live2d-canvas').elementHandle();
  await page.evaluate(() => {
    window.moraiSetOverlaySettings({ ...overlay, directOrigin: 'https://desktop-b.test' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  assert.ok(await canvas.evaluate(node => node.isConnected && window.loads === 1));
  assert.deepEqual(errors, []);
});
