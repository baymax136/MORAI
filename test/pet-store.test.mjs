import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  classifyLive2dItem,
  createPetStore,
  extractLive2dReferencedFiles,
  loadL2dVendorAssets,
  normalizeSpriteConfig,
  sanitizeRelativeModelPath,
  sanitizeSvgMarkup,
  suggestLive2dMoodBindings
} from '../lib/pet-store.mjs';
import vm from 'node:vm';
import { buildCreatorSvg } from '../public/pet-studio.js';
import {
  BUILTIN_PETS,
  DEFAULT_PET_BEHAVIOR,
  composeLive2dForcedParams,
  computeContextGazePoint,
  computeNextRoamDelayMs,
  computePointerEdgeDistance,
  computeRoamDestination,
  computeRoamDurationMs,
  isPointerInTrackRadius,
  matchLive2dExpression,
  matchLive2dMotionFile,
  normalizePetBehavior,
  renderBuiltinPetSvg
} from '../public/pet.js';

const PNG_1X1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const PNG_BYTES = Buffer.from(PNG_1X1.split(',')[1], 'base64');
const GIF_1X1 = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

test('sanitizeSvgMarkup strips dangerous scripts, handlers, and external hrefs', () => {
  const dirty = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><a href="https://evil.test/x"><circle cx="10" cy="10" r="5" onclick="bad()"/></a><foreignObject><iframe src="x"></iframe></foreignObject></svg>';
  const clean = sanitizeSvgMarkup(dirty);
  assert.match(clean, /<svg\b/);
  assert.doesNotMatch(clean, /<script/i);
  assert.doesNotMatch(clean, /onload=/i);
  assert.doesNotMatch(clean, /onclick=/i);
  assert.doesNotMatch(clean, /<foreignObject/i);
  assert.doesNotMatch(clean, /<iframe/i);
  assert.doesNotMatch(clean, /https:\/\/evil\.test/i);
  assert.throws(() => sanitizeSvgMarkup('<div>not svg</div>'), /<svg>/);
});

test('createPetStore saves images, spritesheets, creator SVGs, and round-trips packs', () => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-pet-store-'));
  try {
    const store = createPetStore(dir);
    assert.deepEqual(store.list(), []);

    // Multi-state image pet
    const saved = store.save({
      name: '测试像素猫',
      kind: 'image',
      scale: 1.15,
      assets: { idle: PNG_1X1, working: GIF_1X1 }
    });
    assert.equal(saved.pet.name, '测试像素猫');
    assert.equal(saved.pet.scale, 1.15);
    assert.match(saved.pet.assets.idle, /^\/api\/pets\/assets\/pet-[a-f0-9]+\/idle-[a-z0-9]+\.png$/);
    assert.match(saved.pet.assets.working, /^\/api\/pets\/assets\/pet-[a-f0-9]+\/working-[a-z0-9]+\.gif$/);

    const idleFile = saved.pet.assets.idle.split('/').pop();
    const resolved = store.resolveAsset(saved.pet.id, idleFile);
    assert.ok(resolved && resolved.mime === 'image/png' && existsSync(resolved.path));
    assert.equal(store.resolveAsset(saved.pet.id, '../pets.json'), null);
    assert.equal(store.resolveAsset('../evil', idleFile), null);

    // Sprite sheet pet with config normalization + pack export/re-import
    const spritePet = store.save({
      name: '精灵少女',
      kind: 'spritesheet',
      scale: 1.05,
      spriteConfig: { cols: 4, rows: 2, frames: 7, fps: 10 },
      assets: { idle: PNG_1X1 }
    });
    assert.equal(spritePet.pet.kind, 'spritesheet');
    assert.deepEqual(spritePet.pet.spriteConfig, { cols: 4, rows: 2, frames: 7, fps: 10 });

    const pack = store.exportPack(spritePet.pet.id);
    assert.equal(pack.format, 'morai-pet-pack');
    assert.equal(pack.kind, 'spritesheet');
    assert.deepEqual(pack.spriteConfig, { cols: 4, rows: 2, frames: 7, fps: 10 });
    assert.ok(pack.assets.idle.startsWith('data:image/png;base64,'));

    // Creator SVG pet + sanitization
    const rawSvg = buildCreatorSvg({
      shape: 'jelly',
      c1: '#ecfeff',
      c2: '#67e8f9',
      accent: '#0ea5e9',
      eyes: 'star',
      accessory: 'sprout',
      blush: true
    });
    const creatorPet = store.save({
      name: '创作小果冻',
      kind: 'creator',
      svg: rawSvg.replace('</svg>', '<script>bad()</script></svg>'),
      creatorSpec: { shape: 'jelly' }
    });
    assert.equal(creatorPet.pet.kind, 'creator');
    const svgFile = creatorPet.pet.assets.idle.split('/').pop();
    const resolvedSvg = store.resolveAsset(creatorPet.pet.id, svgFile);
    assert.ok(resolvedSvg && resolvedSvg.isSvg);
    const svgText = readFileSync(resolvedSvg.path, 'utf8');
    assert.match(svgText, /<svg\b/);
    assert.doesNotMatch(svgText, /<script/i);

    assert.throws(() => store.save({
      name: '无效格式',
      assets: { idle: 'data:text/html;base64,PGgxPmg8L2gxPg==' }
    }), /仅支持/);

    const removed = store.remove(saved.pet.id);
    assert.equal(removed.ok, true);
    assert.equal(existsSync(join(dir, 'custom-pets', saved.pet.id)), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Live2D local folder save, nested asset serving, and remote URL import work safely', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'morai-pet-l2d-'));
  try {
    const store = createPetStore(dir);

    // Path safety checks
    assert.equal(sanitizeRelativeModelPath('textures/texture_00.png'), 'textures/texture_00.png');
    assert.equal(sanitizeRelativeModelPath('../secret.json'), null);
    assert.equal(sanitizeRelativeModelPath('.hidden/a.png'), null);
    assert.equal(sanitizeRelativeModelPath('evil.exe'), null);

    // Cubism 2 & Cubism 4 manifest reference extraction
    const c2Refs = extractLive2dReferencedFiles({
      model: 'koharu.moc',
      textures: ['textures/t0.png'],
      physics: 'koharu.physics.json',
      motions: { idle: [{ file: 'motions/idle.mtn' }] },
      expressions: [{ file: 'expressions/happy.exp.json' }]
    });
    assert.deepEqual(c2Refs.sort(), [
      'expressions/happy.exp.json',
      'koharu.moc',
      'koharu.physics.json',
      'motions/idle.mtn',
      'textures/t0.png'
    ]);

    const c4Refs = extractLive2dReferencedFiles({
      FileReferences: {
        Moc: 'haru.moc3',
        Textures: ['haru.2048/texture_00.png'],
        Physics: 'haru.physics3.json',
        Motions: { Idle: [{ File: 'motions/idle.motion3.json' }] },
        Expressions: [{ File: 'expressions/f01.exp3.json' }]
      }
    });
    assert.equal(c4Refs.length, 5);

    // Local saveLive2d
    const savedLocal = store.saveLive2d({
      name: '本地看板娘',
      entry: 'girl.model3.json',
      files: [
        { path: 'girl.model3.json', buffer: Buffer.from(JSON.stringify({ Version: 3, FileReferences: { Moc: 'girl.moc3', Textures: ['tex/t0.png'] } })) },
        { path: 'girl.moc3', buffer: Buffer.from('MOC3DUMMY') },
        { path: 'tex/t0.png', buffer: PNG_BYTES },
        { path: '../escape.json', buffer: Buffer.from('{}') }
      ]
    });
    assert.equal(savedLocal.pet.kind, 'live2d');
    assert.match(savedLocal.pet.live2dEntry, /^\/api\/pets\/assets\/l2d-[a-f0-9]+\/model\/girl\.model3\.json$/);
    assert.match(savedLocal.pet.thumbnail, /\/model\/tex\/t0\.png$/);

    const nestedAsset = store.resolveAsset(savedLocal.pet.id, 'model/tex/t0.png');
    assert.ok(nestedAsset && nestedAsset.mime === 'image/png' && existsSync(nestedAsset.path));
    assert.equal(store.resolveAsset(savedLocal.pet.id, 'model/../escape.json'), null);

    // SSRF guard blocks localhost/private IPs
    await assert.rejects(() => store.importLive2dUrl({ url: 'http://127.0.0.1:8080/a.model.json' }), /公网/);
    await assert.rejects(() => store.importLive2dUrl({ url: 'http://192.168.1.10/a.model.json' }), /公网/);

    // Remote URL import via mocked fetch
    const remoteMap = new Map([
      ['https://cdn.example.com/koharu/koharu.model.json', Buffer.from(JSON.stringify({
        model: 'koharu.moc',
        textures: ['textures/texture_00.png'],
        motions: { tap: [{ file: 'motions/tap.mtn' }] }
      }))],
      ['https://cdn.example.com/koharu/koharu.moc', Buffer.from('MOC2DATA')],
      ['https://cdn.example.com/koharu/textures/texture_00.png', PNG_BYTES],
      ['https://cdn.example.com/koharu/motions/tap.mtn', Buffer.from('# Live2D Motion')]
    ]);
    const mockFetch = async url => {
      const buf = remoteMap.get(url);
      if (!buf) return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
      return { ok: true, status: 200, arrayBuffer: async () => buf };
    };
    const imported = await store.importLive2dUrl({
      name: '小春测试',
      url: 'https://cdn.example.com/koharu/koharu.model.json'
    }, mockFetch);
    assert.equal(imported.pet.name, '小春测试');
    assert.equal(imported.pet.kind, 'live2d');
    assert.ok(store.resolveAsset(imported.pet.id, 'model/koharu.moc'));
    assert.ok(store.resolveAsset(imported.pet.id, 'model/textures/texture_00.png'));
    assert.ok(store.resolveAsset(imported.pet.id, 'model/motions/tap.mtn'));

    // Chunked binary upload (start -> append -> finish) + VTube Studio auto-enrichment + portrait thumbnail
    const started = store.startLive2dUpload({ name: '大肥鱼公皮', entry: '大肥鱼.model3.json', scale: 1.1 });
    assert.ok(started.uploadId);
    store.appendLive2dFile(started.uploadId, '大肥鱼.model3.json', Buffer.from(JSON.stringify({
      Version: 3,
      FileReferences: { Moc: '大肥鱼.moc3', Textures: ['大肥鱼.4096/texture_00.png'] }
    })));
    store.appendLive2dFile(started.uploadId, '大肥鱼.moc3', Buffer.from('MOC3DATA'));
    store.appendLive2dFile(started.uploadId, '大肥鱼.4096/texture_00.png', PNG_BYTES);
    store.appendLive2dFile(started.uploadId, '大肥鱼.png', PNG_BYTES);
    store.appendLive2dFile(started.uploadId, 'Exp3/脸红.exp3.json', Buffer.from('{"Type":"Live2D Expression"}'));
    store.appendLive2dFile(started.uploadId, 'Animation/IDLE.motion3.json', Buffer.from(JSON.stringify({
      Version: 3,
      Meta: { Duration: 4.5, Loop: true },
      Curves: [{ Target: 'Parameter', Id: 'ParamBreath', Segments: [0, 0, 1, 4.5, 1] }]
    })));
    store.appendLive2dFile(started.uploadId, 'Animation/举手.motion3.json', Buffer.from(JSON.stringify({
      Version: 3,
      Meta: { Duration: 0.8, Loop: true },
      Curves: [
        { Target: 'Parameter', Id: 'pengshui', Segments: [0, 0, 1, 0.8, 1] },
        { Target: 'Parameter', Id: 'phone', Segments: [0, 0, 1, 0.8, 1] }
      ]
    })));
    const skipped = store.appendLive2dFile(started.uploadId, 'AdvancedARKitSettings.vbridger', Buffer.from('ignored'));
    assert.equal(skipped.skipped, true);

    const finished = store.finishLive2dUpload({ uploadId: started.uploadId, name: '大肥鱼公皮', entry: '大肥鱼.model3.json', scale: 1.1 });
    assert.equal(finished.pet.kind, 'live2d');
    assert.match(finished.pet.thumbnail, /\/model\/%E5%A4%A7%E8%82%A5%E9%B1%BC\.png$/);
    const enrichedManifestAsset = store.resolveAsset(finished.pet.id, 'model/大肥鱼.model3.json');
    const enriched = JSON.parse(readFileSync(enrichedManifestAsset.path, 'utf8'));
    assert.equal(enriched.FileReferences.Expressions.length, 1);
    assert.equal(enriched.FileReferences.Expressions[0].File, 'Exp3/脸红.exp3.json');
    assert.equal(enriched.FileReferences.Motions.Idle.length, 1);
    assert.equal(enriched.FileReferences.Motions.Tap.length, 1);
    assert.equal(finished.pet.live2dCatalog.version, 3);
    assert.deepEqual(finished.pet.live2dCatalog.idleParamIds, ['ParamBreath']);
    const actionMotion = finished.pet.live2dCatalog.motions.find(m => m.file === 'Animation/举手.motion3.json');
    assert.ok(actionMotion);
    assert.equal(actionMotion.duration, 0.8);
    assert.equal(actionMotion.loop, true);
    assert.deepEqual(actionMotion.paramIds, ['pengshui', 'phone']);
    assert.equal(finished.pet.moodBindings.happy.expression, '脸红');
    assert.equal(finished.pet.moodBindings.idle.motion, 'Animation/IDLE.motion3.json');

    // User customizes mood bindings and persists across list()
    const updated = store.updateBindings(finished.pet.id, {
      idle: { expression: '__NONE__', motion: 'Animation/IDLE.motion3.json' },
      working: { expression: '脸红', motion: 'Animation/举手.motion3.json' },
      waiting: { expression: '', motion: '' },
      happy: { expression: '脸红', motion: '' },
      sleeping: { expression: '__NONE__', motion: '__NONE__' },
      error: { expression: '', motion: '' }
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.pet.moodBindings.idle.expression, '__NONE__');
    assert.equal(updated.pet.moodBindings.working.motion, 'Animation/举手.motion3.json');
    const reloaded = store.list().find(p => p.id === finished.pet.id);
    assert.equal(reloaded.moodBindings.working.expression, '脸红');

    // Persist active accessories & scenes state
    const stSaved = store.updateLive2dState(finished.pet.id, {
      accessories: ['圆眼镜', '猫猫贴纸', '圆眼镜'],
      scenes: ['深色桌布', '魔爪']
    });
    assert.deepEqual(stSaved.pet.savedToggles, {
      accessories: ['圆眼镜', '猫猫贴纸'],
      scenes: ['深色桌布', '魔爪']
    });
    const settings = store.backupSettings();
    store.updateLive2dState(finished.pet.id, {});
    const restored = store.planSettings([...settings, { id: 'missing' }]);
    assert.equal(restored.missing, 1);
    writeFileSync(restored.file, restored.text);
    assert.deepEqual(store.list(finished.pet.id)[0].savedToggles, stSaved.pet.savedToggles);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('normalizeSpriteConfig clamps invalid bounds safely', () => {
  assert.deepEqual(normalizeSpriteConfig({ cols: 999, rows: 0, frames: 9999, fps: 100 }), {
    cols: 64, rows: 1, frames: 64, fps: 30
  });
});

test('buildCreatorSvg produces valid SVG across all 6 mascot shapes', () => {
  for (const shape of ['jelly', 'cat', 'bunny', 'bear', 'cloud', 'bot']) {
    for (const accessory of ['none', 'glasses', 'headphones', 'crown', 'sprout', 'bow', 'halo']) {
      const svg = buildCreatorSvg({ shape, accessory, eyes: 'star' });
      assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 96 96">/);
      assert.match(svg, /<\/svg>$/);
    }
  }
});

test('loadL2dVendorAssets splits CSP-safe Cubism 2 runtime and ESM l2d module cleanly', () => {
  const { moduleBytes, cubism2Bytes } = loadL2dVendorAssets(join(process.cwd(), 'node_modules', 'l2d', 'dist', 'index.js'));
  const cubism2Text = cubism2Bytes.toString('utf8');
  const moduleText = moduleBytes.toString('utf8');
  assert.ok(cubism2Text.length > 50_000);
  assert.match(cubism2Text, /Live2DModelWebGL/);
  assert.doesNotThrow(() => new vm.Script(cubism2Text));
  assert.doesNotMatch(moduleText, /document\.createElement\("script"\)/);
  assert.match(moduleText, /export\s*\{[^}]*\bas\s+init\b/);
});

test('smart CN/EN Live2D mood matcher maps Chinese VTube Studio and English models', () => {
  const cnCatalog = {
    expressions: ['默认体型', '加载', '圈圈眼', '爱心眼', '脸红', '流冷汗', '黑脸'],
    motions: [
      { group: 'Idle', file: 'Animation/IDLE.motion3.json', label: 'IDLE' },
      { group: 'Tap', file: 'Animation/竖手指切出来动画.motion3.json', label: '竖手指切出来动画' },
      { group: 'Tap', file: 'Animation/默认手切举手.motion3.json', label: '默认手切举手' },
      { group: 'Tap', file: 'Animation/狗尾草切换出来.motion3.json', label: '狗尾草切换出来' },
      { group: 'Tap', file: 'Animation/脱捕.motion3.json', label: '脱捕' }
    ]
  };
  const suggested = suggestLive2dMoodBindings(cnCatalog);
  assert.equal(suggested.idle.expression, '默认体型');
  assert.equal(suggested.idle.motion, 'Animation/IDLE.motion3.json');
  assert.equal(suggested.working.expression, '加载');
  assert.equal(suggested.waiting.expression, '圈圈眼');
  assert.equal(suggested.happy.expression, '爱心眼');
  assert.equal(suggested.error.expression, '流冷汗');

  assert.equal(matchLive2dExpression(cnCatalog.expressions, 'working'), '加载');
  assert.equal(matchLive2dExpression(cnCatalog.expressions, 'error'), '流冷汗');
  assert.equal(matchLive2dExpression(['f01', 'f03', 'f05'], 'happy'), 'f01');
  assert.equal(matchLive2dExpression(['f01', 'f03', 'f05'], 'error'), 'f05');
  assert.equal(
    matchLive2dMotionFile({ Idle: ['Animation/IDLE.motion3.json'], Tap: ['Animation/默认手切举手.motion3.json'] }, 'waiting')?.file,
    'Animation/默认手切举手.motion3.json'
  );
});

test('classifyLive2dItem separates expressions, accessories, scenes, and one-shot actions', () => {
  assert.deepEqual(classifyLive2dItem('爱心眼'), { category: 'expression', slot: '' });
  assert.deepEqual(classifyLive2dItem('圆眼镜'), { category: 'accessory', slot: '眼镜' });
  assert.deepEqual(classifyLive2dItem('猫猫贴纸'), { category: 'accessory', slot: '贴纸' });
  assert.deepEqual(classifyLive2dItem('头箍'), { category: 'accessory', slot: '' });
  assert.deepEqual(classifyLive2dItem('深色桌布'), { category: 'scene', slot: '桌布' });
  assert.deepEqual(classifyLive2dItem('魔爪'), { category: 'scene', slot: '' });
  assert.deepEqual(classifyLive2dItem('鲸鱼放桌上'), { category: 'scene', slot: '' });
  assert.deepEqual(classifyLive2dItem('蛋包饭'), { category: 'action', slot: '' });
  assert.deepEqual(classifyLive2dItem('双手比耶'), { category: 'action', slot: '' });
  assert.deepEqual(classifyLive2dItem('MoeMoeQ~', '挤.exp3.json'), { category: 'action', slot: '' });
});

test('composeLive2dForcedParams stacks scenes, accessories, expressions, and actions cleanly', () => {
  const itemsById = new Map([
    ['深色桌布', { id: '深色桌布', params: [{ id: 'cc2', value: 1, blend: 'Add' }] }],
    ['圆眼镜', { id: '圆眼镜', params: [{ id: 'ParamCheek70', value: 1, blend: 'Add' }] }],
    ['爱心眼', { id: '爱心眼', params: [{ id: 'ParamEyeHeart', value: 1, blend: 'Add' }] }],
    ['蛋包饭', { id: '蛋包饭', params: [{ id: 'danbaofan', value: 1, blend: 'Add' }, { id: 'point', value: -1, blend: 'Add' }] }]
  ]);
  const paramMeta = new Map([
    ['cc2', { default: 0, min: 0, max: 1 }],
    ['ParamCheek70', { default: 0, min: 0, max: 1 }],
    ['ParamEyeHeart', { default: 0, min: 0, max: 1 }],
    ['danbaofan', { default: 0, min: 0, max: 1 }],
    ['point', { default: 1, min: 0, max: 1 }],
    ['pengshui', { default: 0, min: 0, max: 1 }],
    ['phone', { default: 0, min: 0, max: 1 }]
  ]);
  const composed = composeLive2dForcedParams({
    itemsById,
    paramMeta,
    stickyResets: ['pengshui', 'phone', 'cc2'],
    scenes: ['深色桌布'],
    accessories: ['圆眼镜'],
    tempExpression: '爱心眼',
    tempAction: '蛋包饭'
  });
  assert.deepEqual(composed, {
    pengshui: 0,
    phone: 0,
    cc2: 1,
    ParamCheek70: 1,
    ParamEyeHeart: 1,
    danbaofan: 1,
    point: 0
  });
});

test('built-in robot choices keep saved skin IDs and match the quick picker', () => {
  const skins = [['slime', '星环'], ['momo', '桃桃'], ['cat', '青芽'], ['shiba', '月兔']];
  assert.deepEqual(BUILTIN_PETS.map(({ id, name }) => [id, name]), skins);
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const buttons = [...html.matchAll(/data-pet-skin="([^"]+)">([^<]+)<\/button>/g)];
  assert.deepEqual(buttons.map(([, id, label]) => [id, label]), skins);
  for (const unknown of [undefined, 'unknown-skin', '__proto__', 'constructor']) {
    assert.match(renderBuiltinPetSvg(unknown), /data-crest="halo"/);
  }
});

test('each robot has its own silhouette and supports gaze, blinking and status changes', () => {
  const crests = { slime: 'halo', momo: 'ears', cat: 'leaves', shiba: 'bunny' };
  for (const { id } of BUILTIN_PETS) {
    const svg = renderBuiltinPetSvg(id);
    assert.ok(svg.includes(`data-crest="${crests[id]}"`));
    for (const part of ['body-group', 'iris', 'blink', 'eye-normal', 'eye-happy', 'eye-sleep',
      'hand-l', 'hand-r', 'core', 'fx-wait', 'fx-happy', 'fx-error', 'fx-sleep']) {
      assert.ok(svg.includes(`class="pet-${part}"`), `${id} missing ${part}`);
    }
  }
});

test('active robot and gallery SVGs only reference their own gradients', () => {
  const seen = new Set();
  for (const { id } of [...BUILTIN_PETS, ...BUILTIN_PETS]) {
    const svg = renderBuiltinPetSvg(id);
    const defs = [...svg.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
    assert.ok(defs.length);
    for (const key of defs) {
      assert.ok(!seen.has(key), `duplicate SVG ID: ${key}`);
      seen.add(key);
    }
    for (const [, key] of svg.matchAll(/url\(#([^)]+)\)/g)) {
      assert.ok(defs.includes(key), `unresolved paint: ${key}`);
    }
  }
});

test('normalizePetBehavior and track radius distance math enforce bounds cleanly', () => {
  assert.deepEqual(normalizePetBehavior(null), DEFAULT_PET_BEHAVIOR);
  assert.deepEqual(
    normalizePetBehavior({
      trackRadius: 15,
      clickAction: 'specific_expr',
      clickTarget: ' 爱心眼 ',
      hoverAction: 'bubble',
      hoverTarget: '',
      gazeFollowContext: false,
      typingAction: 'specific_action',
      typingTarget: 'exp:蛋包饭',
      workingAction: 'random_expr',
      workingTarget: '',
      roamMode: 'smart',
      roamIntervalSec: 2
    }),
    {
      trackRadius: 60,
      clickAction: 'specific_expr',
      clickTarget: '爱心眼',
      hoverAction: 'bubble',
      hoverTarget: '',
      gazeFollowContext: false,
      typingAction: 'specific_action',
      typingTarget: 'exp:蛋包饭',
      workingAction: 'random_expr',
      workingTarget: '',
      roamMode: 'smart',
      roamIntervalSec: 4
    }
  );
  assert.equal(normalizePetBehavior({ trackRadius: 0 }).trackRadius, 0);
  assert.equal(normalizePetBehavior({ trackRadius: -5 }).trackRadius, -1);
  assert.equal(normalizePetBehavior({ trackRadius: 9999 }).trackRadius, 1200);
  assert.equal(normalizePetBehavior({ clickAction: 'evil', hoverAction: 'bad' }).clickAction, 'menu');
  assert.equal(normalizePetBehavior({ clickAction: 'evil', hoverAction: 'bad' }).hoverAction, 'none');

  const rect = { left: 500, top: 400, right: 636, bottom: 568 };
  // Inside rect -> edge distance 0
  assert.equal(computePointerEdgeDistance(550, 450, rect), 0);
  // 100px left of left edge
  assert.equal(computePointerEdgeDistance(400, 450, rect), 100);
  // Corner (300, 400 - 150) -> hypot(200, 150) = 250
  assert.equal(computePointerEdgeDistance(300, 250, rect), 250);

  assert.equal(isPointerInTrackRadius(400, 450, rect, 0), false);
  assert.equal(isPointerInTrackRadius(550, 450, rect, 0), false);
  assert.equal(isPointerInTrackRadius(10, 10, rect, -1), true);
  assert.equal(isPointerInTrackRadius(400, 450, rect, 160), true);
  assert.equal(isPointerInTrackRadius(300, 250, rect, 200), false);
  assert.equal(isPointerInTrackRadius(300, 250, rect, 260), true);

  // Context gaze targets (composer when typing, transcript/last message when working)
  const composerRect = { left: 260, top: 680, right: 1020, bottom: 770, width: 760, height: 90 };
  const transcriptRect = { left: 260, top: 60, right: 1020, bottom: 660, width: 760, height: 600 };
  const lastMessageRect = { left: 280, top: 420, right: 980, bottom: 560, width: 700, height: 140 };

  const typingPt = computeContextGazePoint({ mode: 'typing', composerRect, transcriptRect, typingRatio: 0.3 });
  assert.ok(typingPt && typingPt.x >= composerRect.left && typingPt.x <= composerRect.right);
  assert.ok(typingPt.y >= composerRect.top && typingPt.y <= composerRect.bottom);

  const workingPt = computeContextGazePoint({ mode: 'working', composerRect, transcriptRect, lastMessageRect, viewportHeight: 800 });
  assert.ok(workingPt && workingPt.x >= lastMessageRect.left && workingPt.x <= lastMessageRect.right);
  assert.ok(workingPt.y >= lastMessageRect.top && workingPt.y <= lastMessageRect.bottom);
  assert.equal(computeContextGazePoint({ mode: 'idle', composerRect, transcriptRect }), null);

  // Autonomous roam destination across modes
  const viewport = { width: 1280, height: 800 };
  const petSize = { width: 136, height: 168 };
  assert.equal(computeRoamDestination({ roamMode: 'off', viewport, petSize, composerRect, transcriptRect }), null);

  const compDest = computeRoamDestination({
    roamMode: 'composer',
    viewport,
    petSize,
    composerRect,
    transcriptRect,
    currentPos: { x: 860, y: 526 },
    rand: () => 0.2
  });
  assert.ok(compDest.x >= composerRect.left && compDest.x <= composerRect.right - petSize.width);
  assert.equal(compDest.y, composerRect.top - petSize.height + 14);

  const transDest = computeRoamDestination({
    roamMode: 'transcript',
    viewport,
    petSize,
    composerRect,
    transcriptRect,
    rand: () => 0.5
  });
  assert.ok(transDest.y >= 60 && transDest.y <= composerRect.top - petSize.height - 12);

  const smartTyping = computeRoamDestination({
    roamMode: 'smart',
    contextState: 'typing',
    viewport,
    petSize,
    composerRect,
    transcriptRect,
    rand: () => 0.4
  });
  assert.equal(smartTyping.y, composerRect.top - petSize.height + 14);

  const smartWorking = computeRoamDestination({
    roamMode: 'smart',
    contextState: 'working',
    viewport,
    petSize,
    composerRect,
    transcriptRect,
    rand: () => 0.5
  });
  assert.ok(smartWorking.y <= composerRect.top - petSize.height - 12);

  // Free random roam interval (0) is preserved
  assert.equal(normalizePetBehavior({ roamIntervalSec: 0 }).roamIntervalSec, 0);

  // Slow distance-based walking duration scales smoothly within [1800, 9500]ms
  const shortWalk = computeRoamDurationMs(120, { rand: () => 0.5 });
  const midWalk = computeRoamDurationMs(450, { rand: () => 0.5 });
  const longWalk = computeRoamDurationMs(1200, { rand: () => 0.5 });
  assert.equal(shortWalk, 1800);
  assert.ok(midWalk > 4000 && midWalk < 6000);
  assert.equal(longWalk, 9500);

  // Randomized roam delays vary naturally instead of using a fixed interval
  const freeMin = computeNextRoamDelayMs(0, { rand: () => 0 });
  const freeMax = computeNextRoamDelayMs(0, { rand: () => 1 });
  assert.equal(freeMin, 5000);
  assert.equal(freeMax, 22000);

  const baseLow = computeNextRoamDelayMs(8, { rand: () => 0 });
  const baseHigh = computeNextRoamDelayMs(8, { rand: () => 1 });
  assert.ok(baseLow >= 3500 && baseLow < 8000);
  assert.ok(baseHigh > 8000 && baseHigh <= 14500);
});
