import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright-core';

const executablePath = [chromium.executablePath(), 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(existsSync);

async function fixture(t, mockClient = '') {
  const browser = await chromium.launch({ executablePath, headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  await page.route('https://mobile.test/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<button id="voice"></button><textarea></textarea>' });
    if (path === '/relay-client.mjs' && mockClient) return route.fulfill({ contentType: 'text/javascript', body: mockClient });
    const dir = path.endsWith('.mjs') ? 'lib' : 'public';
    return route.fulfill({ path: fileURLToPath(new URL('../' + dir + path, import.meta.url)) });
  });
  await page.goto('https://mobile.test/');
  return page;
}

test('Android measures both nodes, prefers the faster relay, caches only model assets and defers offscreen images', { skip: !executablePath }, async t => {
  const page = await fixture(t, `
    export function createRelayClient({relays}) {
      const status = {state:'connected', transport:'relay', relays, activeRelayOrigin:relays[0]};
      return { connect: async () => {}, busy: () => false, status: () => status,
        switchRelay: async origin => { status.activeRelayOrigin = origin; },
        fetch: async path => { window.requests.push(path); return new Response('fixture'); } };
    }`);
  await page.evaluate(async () => {
    window.requests = [];
    const { BUILTIN_RELAY_ORIGINS: relays } = await import('/relay-origins.mjs');
    const { initRelayTransport } = await import('/relay-transport.js');
    const { generateIdentityKeyPair } = await import('/tunnel-crypto.mjs');
    const hostPublicKey = (await generateIdentityKeyPair()).publicKeyB64;
    localStorage.setItem('morai:relay:profiles:v1', JSON.stringify({ host: { hostId: 'host', relays, hostPublicKey } }));
    localStorage.setItem('morai:relay:active-host:v1', 'host');
    const delays = [[130, 90, 100], [10, 20, 500]];
    window.__moraiAndroid = { relayOrigin: relays[0], relayRequest: async () => ({}),
      loadIdentity: async () => null, saveIdentity: async () => {},
      measureRelay: async origin => delays[relays.indexOf(origin)].shift() };
    window.transport = await initRelayTransport();
    await transport.testLatency();
    window.asset = '/api/pets/assets/l2d-12345678/model/test.moc3';
    await (await fetch(asset)).text();
    window.pic = new Image();
    pic.loading = 'lazy';
    pic.style.cssText = 'position:absolute;top:5000px;width:80px;height:80px';
    pic.src = '/api/images/123';
    document.body.append(pic);
  });
  assert.deepEqual(await page.evaluate(() => [...transport.latencies.values()]), [100, 20]);
  assert.equal(await page.evaluate(() => transport.getStatus().activeRelayOrigin), 'https://morai2.huivos.com');
  await page.waitForFunction(async () => Boolean(await caches.match(asset)));
  assert.deepEqual(await page.evaluate(async () => {
    await fetch(asset);
    await fetch('/api/threads');
    await fetch('/api/threads');
    return requests;
  }), ['/api/pets/assets/l2d-12345678/model/test.moc3', '/api/threads', '/api/threads']);
  await page.evaluate(() => pic.scrollIntoView());
  await page.waitForFunction(() => requests.includes('/api/images/123'));
});

test('device speech stays off the desktop path, falls back on failure, and dictation inserts only text', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  const result = await page.evaluate(async () => {
    const { createTtsPlayer, voiceProfile } = await import('/tts-player.js');
    const { installVoice } = await import('/voice.js');
    const requests = [];
    const audio = new Blob(['audio']);
    window.Audio = class extends EventTarget {
      pause() {}
      async play() { this.dispatchEvent(new Event('ended')); }
    };
    const profile = voiceProfile({ mode: 'cloud', baseUrl: 'https://speech.test', model: 'demo' }, 'local-key');
    window.__moraiAndroid = {
      deviceVoice: async () => profile, dictate: async () => '本地识别',
      requestSpeech: async request => { requests.push(request.url); return audio; }
    };
    window.fetch = async path => { requests.push(path); return new Response(audio); };
    const player = createTtsPlayer({ getMachineId: () => 'example', getMode: () => 'cloud' });
    await player.enqueue('first', '你好');
    window.__moraiAndroid.requestSpeech = async () => { throw new Error(); };
    await player.enqueue('second', '第二次');
    const input = document.querySelector('textarea');
    installVoice(voice, input, () => {}, () => requests.push('upload'), { useDictation: () => true });
    voice.click();
    await new Promise(resolve => setTimeout(resolve, 0));
    return [requests, input.value];
  });
  assert.deepEqual(result, [['https://speech.test/v1/audio/speech', '/api/tts/speak'], '本地识别']);
});

test('web worker sends Azure SSML directly and escapes user text', { skip: !executablePath }, async t => {
  const page = await fixture(t);
  let body;
  await page.route('https://eastasia.tts.speech.microsoft.com/**', route => {
    body = route.request().postData();
    return route.fulfill({ contentType: 'audio/mpeg', body: 'mp3', headers: { 'access-control-allow-origin': '*' } });
  });
  assert.equal(await page.evaluate(async () => {
    const { directSpeech, voiceProfile } = await import('/tts-player.js');
    const profile = voiceProfile({ mode: 'azure', azureRegion: 'eastasia', azureVoice: 'zh-CN-XiaoxiaoNeural' }, 'test');
    return (await directSpeech(profile, 'A & <B>', 1.1)).size;
  }), 3);
  assert.match(body, /rate="\+10%">A &amp; &lt;B&gt;/);
});
