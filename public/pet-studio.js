import {
  BUILTIN_PETS,
  DEFAULT_PET_BEHAVIOR,
  PET_CLICK_ACTIONS,
  PET_HOVER_ACTIONS,
  PET_ROAM_MODES,
  PET_TYPING_ACTIONS,
  PET_WORKING_ACTIONS,
  matchLive2dExpression,
  matchLive2dMotionFile,
  normalizePetBehavior,
  renderBuiltinPetSvg
} from './pet.js';
import { localizeError } from './error-text.js';

function element(tag, text = '', className = '') {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

const STATE_LABELS = [
  ['idle', '待机（默认主图）'],
  ['working', '干活中（敲代码）'],
  ['waiting', '等你确认（待审批）'],
  ['happy', '完成庆祝'],
  ['sleeping', '休眠打盹'],
  ['error', '报错提示']
];

const LIVE2D_RECOMMENDED_LINKS = [
  {
    name: '作者同款大肥鱼下载',
    note: '【大肥鱼！丨免费Live2d模型】· B站免费模型，下载解压后在下方「方式一」导入即可使用',
    url: 'https://www.bilibili.com/video/BV16yYi69EQT/?share_source=copy_web&vd_source=f5932a1f1768b222c0f7b6f0a6e33d1e',
    actionLabel: '前往下载 ↗'
  }
];

const LIVE2D_PRESETS = [
  {
    name: '小春 (Koharu)',
    note: 'Q 版双马尾少女 · Cubism 2',
    url: 'https://unpkg.com/live2d-widget-model-koharu@1.0.5/assets/koharu.model.json',
    scale: 1.0
  },
  {
    name: '雫 (Shizuku)',
    note: '经典水手服少女 · Cubism 2',
    url: 'https://unpkg.com/live2d-widget-model-shizuku@1.0.5/assets/shizuku.model.json',
    scale: 1.0
  },
  {
    name: '响 (Hibiki)',
    note: '活力学院少女 · Cubism 2',
    url: 'https://unpkg.com/live2d-widget-model-hibiki@1.0.5/assets/hibiki.model.json',
    scale: 1.0
  }
];

const CREATOR_SHAPES = [
  ['jelly', '水晶果冻'],
  ['cat', '猫耳团子'],
  ['bunny', '兔耳团子'],
  ['bear', '熊耳团子'],
  ['cloud', '软萌云团'],
  ['bot', '迷你机甲']
];

const CREATOR_PALETTES = [
  { name: '樱花粉', c1: '#fff1f2', c2: '#fda4af', accent: '#fb7185' },
  { name: '星璃银蓝', c1: '#f8fafc', c2: '#a5b4fc', accent: '#6366f1' },
  { name: '焦糖暖棕', c1: '#ffedd5', c2: '#e39a78', accent: '#b86b52' },
  { name: '奶糖橘', c1: '#fffbeb', c2: '#fcd34d', accent: '#f59e0b' },
  { name: '极光青', c1: '#ecfeff', c2: '#67e8f9', accent: '#0ea5e9' },
  { name: '芋泥紫', c1: '#f5f3ff', c2: '#c4b5fd', accent: '#8b5cf6' },
  { name: '薄荷绿', c1: '#ecfdf5', c2: '#6ee7b7', accent: '#10b981' },
  { name: '黑巧酷', c1: '#475569', c2: '#1e293b', accent: '#38bdf8' }
];

const CREATOR_EYES = [
  ['star', '星光大眼'],
  ['happy', '元气弯眼'],
  ['cyber', '赛博蓝眸'],
  ['dot', '呆萌豆豆']
];

const CREATOR_ACCESSORIES = [
  ['none', '无配饰'],
  ['glasses', '学院眼镜'],
  ['headphones', '音乐耳机'],
  ['crown', '金色小皇冠'],
  ['sprout', '嫩芽呆毛'],
  ['bow', '甜美蝴蝶结'],
  ['halo', '悬浮光环']
];

export function buildCreatorSvg(spec) {
  const s = {
    shape: spec?.shape || 'jelly',
    c1: /^#[0-9a-f]{6}$/i.test(spec?.c1 || '') ? spec.c1 : '#ecfeff',
    c2: /^#[0-9a-f]{6}$/i.test(spec?.c2 || '') ? spec.c2 : '#67e8f9',
    accent: /^#[0-9a-f]{6}$/i.test(spec?.accent || '') ? spec.accent : '#0ea5e9',
    eyes: spec?.eyes || 'star',
    accessory: spec?.accessory || 'sprout',
    blush: spec?.blush !== false
  };
  const darkBody = parseInt(s.c2.slice(1, 3), 16) * 0.299 + parseInt(s.c2.slice(3, 5), 16) * 0.587 + parseInt(s.c2.slice(5, 7), 16) * 0.114 < 110;
  const eyeInk = darkBody ? '#f8fafc' : '#1e293b';

  let backLayer = '';
  let body = '';
  const pawsMarkup = `
    <ellipse cx="32" cy="75" rx="7" ry="5" fill="${s.c1}" stroke="${s.accent}" stroke-width="1.5"/>
    <ellipse cx="64" cy="75" rx="7" ry="5" fill="${s.c1}" stroke="${s.accent}" stroke-width="1.5"/>`;

  if (s.shape === 'cat') {
    backLayer = `
      <path d="M23 41 L18 16 L39 27 Z" fill="${s.c2}" stroke="${s.accent}" stroke-width="1.6" stroke-linejoin="round"/>
      <path d="M25 36 L22 22 L35 28 Z" fill="#fecdd3"/>
      <path d="M73 41 L78 16 L57 27 Z" fill="${s.c2}" stroke="${s.accent}" stroke-width="1.6" stroke-linejoin="round"/>
      <path d="M71 36 L74 22 L61 28 Z" fill="#fecdd3"/>`;
    body = `<ellipse cx="48" cy="52" rx="29" ry="25" fill="url(#cBody)" stroke="${s.accent}" stroke-width="1.8"/>`;
  } else if (s.shape === 'bunny') {
    backLayer = `
      <ellipse cx="33" cy="21" rx="7" ry="16" transform="rotate(-12 33 21)" fill="${s.c1}" stroke="${s.accent}" stroke-width="1.6"/>
      <ellipse cx="33" cy="22" rx="3.4" ry="10.5" transform="rotate(-12 33 22)" fill="#fecdd3"/>
      <ellipse cx="63" cy="21" rx="7" ry="16" transform="rotate(12 63 21)" fill="${s.c1}" stroke="${s.accent}" stroke-width="1.6"/>
      <ellipse cx="63" cy="22" rx="3.4" ry="10.5" transform="rotate(12 63 22)" fill="#fecdd3"/>`;
    body = `<ellipse cx="48" cy="54" rx="28" ry="24" fill="url(#cBody)" stroke="${s.accent}" stroke-width="1.8"/>`;
  } else if (s.shape === 'bear') {
    backLayer = `
      <circle cx="25" cy="28" r="9.5" fill="${s.c2}" stroke="${s.accent}" stroke-width="1.6"/>
      <circle cx="25" cy="28" r="5" fill="#fecdd3"/>
      <circle cx="71" cy="28" r="9.5" fill="${s.c2}" stroke="${s.accent}" stroke-width="1.6"/>
      <circle cx="71" cy="28" r="5" fill="#fecdd3"/>`;
    body = `<ellipse cx="48" cy="52" rx="29" ry="25" fill="url(#cBody)" stroke="${s.accent}" stroke-width="1.8"/>`;
  } else if (s.shape === 'bot') {
    backLayer = `
      <rect x="13" y="42" width="7" height="16" rx="3.5" fill="${s.accent}"/>
      <rect x="76" y="42" width="7" height="16" rx="3.5" fill="${s.accent}"/>
      <line x1="48" y1="25" x2="48" y2="14" stroke="${s.accent}" stroke-width="2.6" stroke-linecap="round"/>
      <circle cx="48" cy="12.5" r="4" fill="${s.c2}" stroke="${s.accent}" stroke-width="1.4"/>`;
    body = `
      <rect x="19" y="25" width="58" height="50" rx="20" fill="url(#cBody)" stroke="${s.accent}" stroke-width="1.8"/>
      <rect x="26" y="34" width="44" height="29" rx="12" fill="#0f172a"/>`;
  } else if (s.shape === 'jelly') {
    body = `
      <path d="M18 62 C18 35 31 23 48 23 C65 23 78 35 78 62 C78 75 67 79 48 79 C29 79 18 75 18 62 Z" fill="url(#cBody)" stroke="#ffffff" stroke-width="2"/>
      <ellipse cx="34" cy="36" rx="8.5" ry="4" transform="rotate(-24 34 36)" fill="#ffffff" opacity="0.65"/>`;
  } else {
    body = `
      <path d="M22 61 C14 58 14 43 24 41 C24 27 36 22 48 25 C59 20 73 28 72 42 C82 44 82 59 73 62 C72 73 61 78 48 77 C34 78 23 73 22 61 Z" fill="url(#cBody)" stroke="${s.accent}" stroke-width="1.8"/>`;
  }

  const eyeColor = s.shape === 'bot' ? '#38bdf8' : eyeInk;
  let eyesMarkup = '';
  if (s.eyes === 'happy') {
    eyesMarkup = `
      <path d="M31 50 Q36.5 43.5 42 50" stroke="${eyeInk}" stroke-width="2.7" fill="none" stroke-linecap="round"/>
      <path d="M54 50 Q59.5 43.5 65 50" stroke="${eyeInk}" stroke-width="2.7" fill="none" stroke-linecap="round"/>`;
  } else if (s.eyes === 'cyber') {
    eyesMarkup = `
      <rect x="32.5" y="44" width="7.5" height="10" rx="3.7" fill="#38bdf8"/>
      <rect x="56" y="44" width="7.5" height="10" rx="3.7" fill="#38bdf8"/>
      <circle cx="35" cy="46.8" r="1.7" fill="#ffffff"/>
      <circle cx="58.5" cy="46.8" r="1.7" fill="#ffffff"/>`;
  } else if (s.eyes === 'dot') {
    eyesMarkup = `
      <circle cx="36.5" cy="49" r="3.6" fill="${eyeInk}"/>
      <circle cx="59.5" cy="49" r="3.6" fill="${eyeInk}"/>`;
  } else {
    eyesMarkup = `
      <ellipse cx="36.5" cy="49.2" rx="5" ry="5.8" fill="${eyeColor}"/>
      <ellipse cx="59.5" cy="49.2" rx="5" ry="5.8" fill="${eyeColor}"/>
      <circle cx="38.2" cy="46.8" r="2" fill="#ffffff"/>
      <circle cx="61.2" cy="46.8" r="2" fill="#ffffff"/>
      <circle cx="35" cy="51.2" r="1" fill="#ffffff"/>
      <circle cx="58" cy="51.2" r="1" fill="#ffffff"/>`;
  }

  const blushMarkup = s.blush
    ? `<ellipse cx="28.5" cy="55.5" rx="4.4" ry="2.2" fill="#fb7185" opacity="0.52"/><ellipse cx="67.5" cy="55.5" rx="4.4" ry="2.2" fill="#fb7185" opacity="0.52"/>`
    : '';
  const mouthMarkup = `<path d="M44 57 Q48 61 52 57" stroke="${s.shape === 'bot' ? '#93c5fd' : eyeInk}" stroke-width="2" fill="none" stroke-linecap="round"/>`;

  let acc = '';
  const accTopY = 24;
  if (s.accessory === 'glasses') {
    acc = `
      <circle cx="36.5" cy="49" r="8" fill="rgba(255,255,255,0.16)" stroke="#ca8a04" stroke-width="1.7"/>
      <circle cx="59.5" cy="49" r="8" fill="rgba(255,255,255,0.16)" stroke="#ca8a04" stroke-width="1.7"/>
      <line x1="44.5" y1="49" x2="51.5" y2="49" stroke="#ca8a04" stroke-width="1.7"/>`;
  } else if (s.accessory === 'headphones') {
    acc = `
      <path d="M18 46 C18 18 78 18 78 46" fill="none" stroke="#334155" stroke-width="3.6" stroke-linecap="round"/>
      <rect x="14" y="40" width="7" height="16" rx="3.5" fill="#3b82f6"/>
      <rect x="75" y="40" width="7" height="16" rx="3.5" fill="#3b82f6"/>`;
  } else if (s.accessory === 'crown') {
    acc = `<path d="M36 ${accTopY + 3} L39 ${accTopY - 10} L48 ${accTopY - 3} L57 ${accTopY - 10} L60 ${accTopY + 3} Z" fill="#facc15" stroke="#ca8a04" stroke-width="1.4" stroke-linejoin="round"/>`;
  } else if (s.accessory === 'sprout') {
    acc = `<path d="M48 ${accTopY + 2} Q48 ${accTopY - 8} 41 ${accTopY - 12} Q47 ${accTopY - 11} 50 ${accTopY - 6} Q54 ${accTopY - 12} 59 ${accTopY - 9} Q52 ${accTopY - 5} 48 ${accTopY + 2} Z" fill="#34d399" stroke="#059669" stroke-width="1.3"/>`;
  } else if (s.accessory === 'bow') {
    acc = `
      <path d="M48 ${accTopY} L37 ${accTopY - 7} L39 ${accTopY + 5} Z M48 ${accTopY} L59 ${accTopY - 7} L57 ${accTopY + 5} Z" fill="#f43f5e" stroke="#be123c" stroke-width="1.2" stroke-linejoin="round"/>
      <circle cx="48" cy="${accTopY}" r="3.2" fill="#fda4af"/>`;
  } else if (s.accessory === 'halo') {
    acc = `<ellipse cx="48" cy="10" rx="18" ry="3.8" fill="none" stroke="#facc15" stroke-width="2.4"/>`;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">
  <defs>
    <linearGradient id="cBody" x1="0" y1="0" x2="0.8" y2="1">
      <stop offset="0%" stop-color="${s.c1}"/>
      <stop offset="100%" stop-color="${s.c2}"/>
    </linearGradient>
  </defs>
  <ellipse cx="48" cy="86" rx="23" ry="4.4" fill="rgba(15,23,42,0.14)"/>
  ${backLayer}
  ${body}
  ${eyesMarkup}
  ${blushMarkup}
  ${mouthMarkup}
  ${pawsMarkup}
  ${acc}
</svg>`;
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片解码失败'));
    img.src = src;
  });
}

async function maybeOptimizeTextureBlob(file, maxDim = 2048) {
  if (!/\.(?:png|webp|jpg|jpeg)$/i.test(file.name) || file.size < 1024 * 1024) return file;
  const objUrl = URL.createObjectURL(file);
  try {
    const img = await loadImageElement(objUrl);
    const w = img.naturalWidth || 0;
    const h = img.naturalHeight || 0;
    if (w <= maxDim && h <= maxDim) return file;
    const scale = maxDim / Math.max(w, h);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    return blob && blob.size < file.size ? blob : file;
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(objUrl);
  }
}

async function stitchFramesToSpriteSheet(files) {
  const sorted = [...files].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
  ).slice(0, 32);
  const imgs = [];
  for (const file of sorted) {
    const url = await readFileAsDataUrl(file);
    imgs.push(await loadImageElement(url));
  }
  const maxDim = 256;
  const srcW = Math.max(...imgs.map(i => i.naturalWidth || 1));
  const srcH = Math.max(...imgs.map(i => i.naturalHeight || 1));
  const ratio = Math.min(1, maxDim / Math.max(srcW, srcH));
  const cellW = Math.max(16, Math.round(srcW * ratio));
  const cellH = Math.max(16, Math.round(srcH * ratio));
  const cols = Math.min(8, imgs.length);
  const rows = Math.ceil(imgs.length / cols);
  const canvas = document.createElement('canvas');
  canvas.width = cellW * cols;
  canvas.height = cellH * rows;
  const ctx = canvas.getContext('2d');
  imgs.forEach((img, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    const fit = Math.min(cellW / img.naturalWidth, cellH / img.naturalHeight);
    const dw = img.naturalWidth * fit;
    const dh = img.naturalHeight * fit;
    ctx.drawImage(img, col * cellW + (cellW - dw) / 2, row * cellH + (cellH - dh) / 2, dw, dh);
  });
  return {
    dataUrl: canvas.toDataURL('image/png'),
    cols,
    rows,
    frames: imgs.length
  };
}

function buildPetBehaviorSection({
  currentBehavior,
  isLive2d = false,
  exprItems = [],
  actionExpItems = [],
  playMotions = [],
  onBehaviorChange,
  onStatus
}) {
  let behavior = normalizePetBehavior(currentBehavior || DEFAULT_PET_BEHAVIOR);
  const frag = document.createDocumentFragment();

  // 1. Mouse tracking trigger radius
  const trackBox = element('div', '', 'pet-creator-group');
  trackBox.append(element('h3', '鼠标追踪触发范围', 'pet-studio-heading'));
  const formatRadius = r => (r === 0 ? '已关闭' : r < 0 ? '全屏范围' : `周围 ${r}px`);
  const trackRow = element('label', '感应半径：', 'pet-scale-row');
  const trackOut = element('span', formatRadius(behavior.trackRadius));
  const trackIn = element('input');
  trackIn.type = 'range';
  trackIn.min = '0';
  trackIn.max = '800';
  trackIn.step = '20';
  trackIn.value = String(behavior.trackRadius < 0 ? 800 : Math.min(800, behavior.trackRadius));

  const TRACK_PRESETS = [
    [0, '关闭'],
    [120, '120px'],
    [200, '200px'],
    [260, '260px'],
    [400, '400px'],
    [600, '600px'],
    [-1, '全屏']
  ];
  const trackPresetBtns = [];
  const syncTrackUI = () => {
    trackOut.textContent = formatRadius(behavior.trackRadius);
    trackIn.value = String(behavior.trackRadius < 0 ? 800 : Math.min(800, behavior.trackRadius));
    for (const item of trackPresetBtns) {
      item.btn.dataset.selected = String(behavior.trackRadius === item.val);
    }
  };
  const applyRadius = nextVal => {
    const normalized = nextVal > 0 && nextVal < 60 ? 60 : nextVal;
    behavior = normalizePetBehavior({ ...behavior, trackRadius: normalized });
    syncTrackUI();
    onBehaviorChange?.({ ...behavior }, { previewRing: true });
    onStatus?.(`鼠标追踪范围已设为：${formatRadius(behavior.trackRadius)}`);
  };
  trackIn.addEventListener('input', () => {
    const raw = Number(trackIn.value);
    applyRadius(raw === 0 ? 0 : Math.max(60, raw));
  });
  trackRow.append(trackOut, trackIn);

  const trackChips = element('div', '', 'pet-creator-chips');
  for (const [val, label] of TRACK_PRESETS) {
    const b = element('button', label, 'chip');
    b.type = 'button';
    b.addEventListener('click', () => applyRadius(val));
    trackPresetBtns.push({ val, btn: b });
    trackChips.append(b);
  }
  syncTrackUI();
  const gazeCtxBox = document.createElement('input');
  gazeCtxBox.type = 'checkbox';
  gazeCtxBox.checked = behavior.gazeFollowContext !== false;
  gazeCtxBox.addEventListener('change', () => {
    behavior = normalizePetBehavior({ ...behavior, gazeFollowContext: gazeCtxBox.checked });
    onBehaviorChange?.({ ...behavior });
    onStatus?.(behavior.gazeFollowContext ? '已开启：无鼠标或手机端时自动看向输入框 / 会话区。' : '已关闭情境视线自动跟随。');
  });
  const gazeCtxLabel = element('label', '鼠标未触发或手机端时：打字自动看向输入框，处理中看向会话回复区', 'pet-scale-row');
  gazeCtxLabel.prepend(gazeCtxBox);

  trackBox.append(
    trackRow,
    trackChips,
    gazeCtxLabel,
    element('p', '鼠标进入桌宠周围设定半径内时优先跟随鼠标；鼠标离开范围或手机无鼠标时，可自动看向输入框或会话区。', 'subtext')
  );
  frag.append(trackBox);

  // 2. Click & hover custom interactions
  const interBox = element('div', '', 'pet-creator-group');
  interBox.append(element('h3', '鼠标点击与悬停互动', 'pet-studio-heading'));
  const interList = element('div', '', 'pet-bind-list');

  const live2dOnlyActions = new Set(['panel', 'menu_and_expr', 'random_expr', 'random_action', 'random_interact', 'specific_expr', 'specific_action']);
  const filterOptions = opts => (isLive2d ? opts : opts.filter(([k]) => !live2dOnlyActions.has(k)));

  const buildTargetSelect = (modeKey, targetKey) => {
    const sel = document.createElement('select');
    const syncOptions = () => {
      const mode = behavior[modeKey];
      sel.replaceChildren();
      if (!isLive2d || (mode !== 'specific_expr' && mode !== 'specific_action')) {
        sel.hidden = true;
        return;
      }
      sel.hidden = false;
      if (mode === 'specific_expr') {
        if (!exprItems.length) {
          sel.append(new Option('当前模型暂无可用表情', ''));
        } else {
          for (const it of exprItems) sel.append(new Option(`表情：${it.label}`, it.id));
          if (!exprItems.some(it => it.id === behavior[targetKey])) {
            behavior = normalizePetBehavior({ ...behavior, [targetKey]: exprItems[0].id });
            onBehaviorChange?.({ ...behavior });
          }
          sel.value = behavior[targetKey];
        }
      } else {
        const allActs = [
          ...actionExpItems.map(it => ({ value: `exp:${it.id}`, label: it.label })),
          ...playMotions.map(m => ({ value: m.file, label: m.label }))
        ];
        if (!allActs.length) {
          sel.append(new Option('当前模型暂无可用动作', ''));
        } else {
          for (const act of allActs) sel.append(new Option(`动作：${act.label}`, act.value));
          if (!allActs.some(a => a.value === behavior[targetKey])) {
            behavior = normalizePetBehavior({ ...behavior, [targetKey]: allActs[0].value });
            onBehaviorChange?.({ ...behavior });
          }
          sel.value = behavior[targetKey];
        }
      }
    };
    sel.addEventListener('change', () => {
      behavior = normalizePetBehavior({ ...behavior, [targetKey]: sel.value });
      onBehaviorChange?.({ ...behavior });
      onStatus?.('已更新指定互动目标。');
    });
    syncOptions();
    return { sel, syncOptions };
  };

  // Click action row
  const clickRow = element('div', '', 'pet-bind-row');
  clickRow.append(element('strong', '左键点击桌宠'));
  const clickFields = element('div', '', 'pet-bind-fields');
  const clickSel = document.createElement('select');
  const clickOpts = filterOptions(PET_CLICK_ACTIONS);
  for (const [k, label] of clickOpts) clickSel.append(new Option(label, k));
  clickSel.value = clickOpts.some(([k]) => k === behavior.clickAction) ? behavior.clickAction : 'menu';
  const clickTargetCtrl = buildTargetSelect('clickAction', 'clickTarget');
  clickSel.addEventListener('change', () => {
    behavior = normalizePetBehavior({ ...behavior, clickAction: clickSel.value });
    clickTargetCtrl.syncOptions();
    onBehaviorChange?.({ ...behavior });
    onStatus?.('已更新左键点击行为（立即生效）。');
  });
  clickFields.append(clickSel, clickTargetCtrl.sel);
  clickRow.append(clickFields);

  // Hover action row
  const hoverRow = element('div', '', 'pet-bind-row');
  hoverRow.append(element('strong', '鼠标指上去（悬停）'));
  const hoverFields = element('div', '', 'pet-bind-fields');
  const hoverSel = document.createElement('select');
  const hoverOpts = filterOptions(PET_HOVER_ACTIONS);
  for (const [k, label] of hoverOpts) hoverSel.append(new Option(label, k));
  hoverSel.value = hoverOpts.some(([k]) => k === behavior.hoverAction) ? behavior.hoverAction : 'none';
  const hoverTargetCtrl = buildTargetSelect('hoverAction', 'hoverTarget');
  hoverSel.addEventListener('change', () => {
    behavior = normalizePetBehavior({ ...behavior, hoverAction: hoverSel.value });
    hoverTargetCtrl.syncOptions();
    onBehaviorChange?.({ ...behavior });
    onStatus?.('已更新鼠标悬停行为（立即生效）。');
  });
  hoverFields.append(hoverSel, hoverTargetCtrl.sel);
  hoverRow.append(hoverFields);

  // Typing action row
  const typingRow = element('div', '', 'pet-bind-row');
  typingRow.append(element('strong', '输入框打字时'));
  const typingFields = element('div', '', 'pet-bind-fields');
  const typingSel = document.createElement('select');
  const typingOpts = filterOptions(PET_TYPING_ACTIONS);
  for (const [k, label] of typingOpts) typingSel.append(new Option(label, k));
  typingSel.value = typingOpts.some(([k]) => k === behavior.typingAction) ? behavior.typingAction : 'none';
  const typingTargetCtrl = buildTargetSelect('typingAction', 'typingTarget');
  typingSel.addEventListener('change', () => {
    behavior = normalizePetBehavior({ ...behavior, typingAction: typingSel.value });
    typingTargetCtrl.syncOptions();
    onBehaviorChange?.({ ...behavior });
    onStatus?.('已更新输入文字时的桌宠互动（立即生效）。');
  });
  typingFields.append(typingSel, typingTargetCtrl.sel);
  typingRow.append(typingFields);

  // Working / sent message action row
  const workingRow = element('div', '', 'pet-bind-row');
  workingRow.append(element('strong', '发送消息 / 处理中'));
  const workingFields = element('div', '', 'pet-bind-fields');
  const workingSel = document.createElement('select');
  const workingOpts = filterOptions(PET_WORKING_ACTIONS);
  for (const [k, label] of workingOpts) workingSel.append(new Option(label, k));
  workingSel.value = workingOpts.some(([k]) => k === behavior.workingAction) ? behavior.workingAction : 'auto';
  const workingTargetCtrl = buildTargetSelect('workingAction', 'workingTarget');
  workingSel.addEventListener('change', () => {
    behavior = normalizePetBehavior({ ...behavior, workingAction: workingSel.value });
    workingTargetCtrl.syncOptions();
    onBehaviorChange?.({ ...behavior });
    onStatus?.('已更新会话处理中的桌宠互动（立即生效）。');
  });
  workingFields.append(workingSel, workingTargetCtrl.sel);
  workingRow.append(workingFields);

  interList.append(clickRow, hoverRow, typingRow, workingRow);
  interBox.append(
    interList,
    element('p', '提示：无论左键设为哪种互动，右键点击桌宠始终可以随时打开快捷菜单与设置。', 'subtext')
  );
  frag.append(interBox);

  // 3. Autonomous movement (roaming)
  const roamBox = element('div', '', 'pet-creator-group');
  roamBox.append(element('h3', '桌宠自主移动', 'pet-studio-heading'));
  const roamChips = element('div', '', 'pet-creator-chips');
  const roamChipBtns = [];
  const roamShortLabels = {
    off: '固定位置',
    composer: '沿输入框移动',
    transcript: '去会话回复区',
    smart: '智能跟随',
    random: '随机漫步'
  };
  const formatRoamRhythm = sec => {
    if (sec === 0) return '完全随机（5~22 秒）';
    const minS = Math.max(4, Math.round(sec * 0.55));
    const maxS = Math.max(minS + 2, Math.round(sec * 1.75));
    return `随机（约 ${minS}~${maxS} 秒）`;
  };
  const rhythmPresetsRow = element('div', '', 'pet-creator-chips');
  const freeRandBtn = element('button', '完全随机', 'chip');
  freeRandBtn.type = 'button';
  freeRandBtn.title = '每次停顿 5~22 秒自由随机漫步';
  const customRhythmBtn = element('button', '自定义节奏', 'chip');
  customRhythmBtn.type = 'button';
  rhythmPresetsRow.append(freeRandBtn, customRhythmBtn);

  const syncRoamUI = () => {
    for (const item of roamChipBtns) {
      item.btn.dataset.selected = String(behavior.roamMode === item.val);
    }
    const off = behavior.roamMode === 'off';
    const isFree = behavior.roamIntervalSec === 0;
    rhythmPresetsRow.hidden = off;
    intervalRow.hidden = off || isFree;
    freeRandBtn.dataset.selected = String(isFree);
    customRhythmBtn.dataset.selected = String(!isFree);
    intervalOut.textContent = formatRoamRhythm(behavior.roamIntervalSec);
    if (!isFree) intervalIn.value = String(behavior.roamIntervalSec);
  };
  for (const [val, fullLabel] of PET_ROAM_MODES) {
    const b = element('button', roamShortLabels[val] || fullLabel, 'chip');
    b.type = 'button';
    b.title = fullLabel;
    b.addEventListener('click', () => {
      behavior = normalizePetBehavior({ ...behavior, roamMode: val });
      syncRoamUI();
      onBehaviorChange?.({ ...behavior });
      onStatus?.(`自主移动已切换为：${fullLabel}`);
    });
    roamChipBtns.push({ val, btn: b });
    roamChips.append(b);
  }

  freeRandBtn.addEventListener('click', () => {
    behavior = normalizePetBehavior({ ...behavior, roamIntervalSec: 0 });
    syncRoamUI();
    onBehaviorChange?.({ ...behavior });
    onStatus?.('已切换为完全随机漫步节奏（5~22 秒随机停顿）');
  });
  customRhythmBtn.addEventListener('click', () => {
    const nextSec = behavior.roamIntervalSec > 0 ? behavior.roamIntervalSec : 8;
    behavior = normalizePetBehavior({ ...behavior, roamIntervalSec: nextSec });
    syncRoamUI();
    onBehaviorChange?.({ ...behavior });
  });

  const intervalRow = element('label', '移动节奏：', 'pet-scale-row');
  const intervalOut = element('span', formatRoamRhythm(behavior.roamIntervalSec));
  const intervalIn = element('input');
  intervalIn.type = 'range';
  intervalIn.min = '4';
  intervalIn.max = '30';
  intervalIn.step = '1';
  intervalIn.value = String(behavior.roamIntervalSec || 8);
  intervalIn.addEventListener('input', () => {
    const sec = Number(intervalIn.value) || 8;
    behavior = normalizePetBehavior({ ...behavior, roamIntervalSec: sec });
    intervalOut.textContent = formatRoamRhythm(behavior.roamIntervalSec);
    onBehaviorChange?.({ ...behavior });
  });
  intervalRow.append(intervalOut, intervalIn);
  syncRoamUI();
  roamBox.append(
    roamChips,
    rhythmPresetsRow,
    intervalRow,
    element('p', '桌宠会按距离悠闲慢走过去，每次停顿时间随机波动，并在出发、途中与到达时触发走路摆动、视线前看及随机表情动作。', 'subtext')
  );
  frag.append(roamBox);
  return frag;
}

export function openPetBehaviorSheet({
  showSheet,
  currentSize = 1,
  currentOpacity = 1,
  currentBehavior,
  onSizeChange,
  onOpacityChange,
  onBehaviorChange
}) {
  const content = showSheet('桌宠追踪范围与互动设置');
  const wrap = element('div', '', 'pet-studio pet-l2d-ctrl');
  const statusLine = element('p', '', 'subtext');

  let activeSize = Number.isFinite(Number(currentSize)) ? Number(currentSize) : 1;
  let activeOpacity = Number.isFinite(Number(currentOpacity)) ? Math.max(0.15, Math.min(1, Number(currentOpacity))) : 1;
  const sizeBox = element('div', '', 'pet-creator-group');
  sizeBox.append(element('h3', '桌宠显示大小与透明度', 'pet-studio-heading'));
  const sizeRow = element('label', '缩放比例：', 'pet-scale-row');
  const sizeOut = element('span', `${Math.round(activeSize * 100)}%`);
  const sizeIn = element('input');
  sizeIn.type = 'range';
  sizeIn.min = '30';
  sizeIn.max = '350';
  sizeIn.step = '5';
  sizeIn.value = String(Math.round(activeSize * 100));
  const applySz = v => {
    activeSize = v;
    sizeIn.value = String(Math.round(v * 100));
    sizeOut.textContent = `${Math.round(v * 100)}%`;
    onSizeChange?.(v);
  };
  sizeIn.addEventListener('input', () => applySz(Number(sizeIn.value) / 100));
  sizeRow.append(sizeOut, sizeIn);
  const szChips = element('div', '', 'pet-creator-chips');
  for (const pct of [50, 75, 100, 150, 200, 250, 300, 350]) {
    const b = element('button', `${pct}%`, 'chip');
    b.type = 'button';
    b.addEventListener('click', () => applySz(pct / 100));
    szChips.append(b);
  }
  sizeBox.append(sizeRow, szChips);

  const opRow = element('label', '透明度：', 'pet-scale-row');
  const opOut = element('span', `${Math.round(activeOpacity * 100)}%`);
  const opIn = element('input');
  opIn.type = 'range';
  opIn.min = '15';
  opIn.max = '100';
  opIn.step = '5';
  opIn.value = String(Math.round(activeOpacity * 100));
  const applyOp = v => {
    activeOpacity = Math.max(0.15, Math.min(1, v));
    opIn.value = String(Math.round(activeOpacity * 100));
    opOut.textContent = `${Math.round(activeOpacity * 100)}%`;
    onOpacityChange?.(activeOpacity);
  };
  opIn.addEventListener('input', () => applyOp(Number(opIn.value) / 100));
  opRow.append(opOut, opIn);
  const opChips = element('div', '', 'pet-creator-chips');
  for (const pct of [25, 50, 75, 90, 100]) {
    const b = element('button', `${pct}%`, 'chip');
    b.type = 'button';
    b.addEventListener('click', () => applyOp(pct / 100));
    opChips.append(b);
  }
  sizeBox.append(opRow, opChips);

  wrap.append(
    statusLine,
    sizeBox,
    buildPetBehaviorSection({
      currentBehavior,
      isLive2d: false,
      onBehaviorChange,
      onStatus: msg => { statusLine.textContent = msg; }
    })
  );
  content.append(wrap);
}

export function openLive2dControlSheet({
  showSheet,
  api,
  pet,
  initialTab = 'expr',
  currentSize = 1,
  currentOpacity = 1,
  currentBehavior,
  runtimeCatalog,
  liveState,
  onPetsUpdated,
  onSelectSkin,
  onSizeChange,
  onOpacityChange,
  onBehaviorChange,
  onTriggerExpression,
  onTriggerAction,
  onResetAction,
  onToggleItem,
  onClearCategory,
  onTriggerPreview
}) {
  const content = showSheet(`Live2D 互动与装扮 · ${pet.name}`);
  const wrap = element('div', '', 'pet-studio pet-l2d-ctrl');

  // Build unified categorized catalog from v2 manifest + runtime fallback
  const savedItems = Array.isArray(pet.live2dCatalog?.items) && pet.live2dCatalog.items.length
    ? pet.live2dCatalog.items
    : [...new Set([...(pet.live2dCatalog?.expressions || []), ...(runtimeCatalog?.expressions || [])])]
        .map(id => ({ id, label: id, file: '', category: 'expression', slot: '', params: [] }));
  const itemById = new Map(savedItems.map(it => [it.id, it]));

  const exprItems = savedItems.filter(it => it.category === 'expression');
  const accItems = savedItems.filter(it => it.category === 'accessory');
  const sceneItems = savedItems.filter(it => it.category === 'scene');
  const actionExpItems = savedItems.filter(it => it.category === 'action');

  const motionMap = new Map();
  for (const m of [...(pet.live2dCatalog?.motions || []), ...(runtimeCatalog?.motions || [])]) {
    if (m?.file && !motionMap.has(m.file)) motionMap.set(m.file, m);
  }
  const allMotions = [...motionMap.values()];
  const playMotions = allMotions.filter(m => !m.isIdle);
  const motionsByGroup = {};
  for (const m of allMotions) {
    const g = m.group || 'Default';
    if (!motionsByGroup[g]) motionsByGroup[g] = [];
    motionsByGroup[g].push(m.file);
  }

  let activeAcc = new Set(liveState?.accessories || pet.savedToggles?.accessories || []);
  let activeScene = new Set(liveState?.scenes || pet.savedToggles?.scenes || []);
  let activeExprId = liveState?.tempExpression || '';
  let activeSize = Number.isFinite(Number(currentSize)) ? Number(currentSize) : 1;
  let activeOpacity = Number.isFinite(Number(currentOpacity)) ? Math.max(0.15, Math.min(1, Number(currentOpacity))) : 1;

  const moodNames = {
    idle: '待机', working: '干活中', waiting: '等你确认', happy: '开心庆祝', sleeping: '打盹中', error: '遇到报错'
  };

  // 5-Tab Bar: 表情 / 装饰 / 场景 / 动作 / 设置
  const tabDefs = [
    ['expr', `表情${exprItems.length ? ` (${exprItems.length})` : ''}`],
    ['acc', `装饰${accItems.length ? ` (${accItems.length})` : ''}`],
    ['scene', `场景${sceneItems.length ? ` (${sceneItems.length})` : ''}`],
    ['action', `动作${actionExpItems.length + playMotions.length ? ` (${actionExpItems.length + playMotions.length})` : ''}`],
    ['settings', '设置']
  ];
  const tabsBar = element('div', '', 'pet-studio-tabs');
  const tabBtns = {};
  const panes = {};
  for (const [k, label] of tabDefs) {
    const b = element('button', label, 'action-button');
    b.type = 'button';
    tabBtns[k] = b;
    tabsBar.append(b);
    panes[k] = element('div', '', 'pet-studio-pane');
  }

  const liveBar = element('div', '', 'pet-l2d-status-bar');
  const statusLine = element('p', '', 'subtext');

  function refreshLiveBar() {
    const moodText = moodNames[liveState?.mood || 'idle'] || '待机';
    const exprLabel = activeExprId ? (itemById.get(activeExprId)?.label || activeExprId) : '平常脸';
    const worn = [...activeAcc, ...activeScene].map(id => itemById.get(id)?.label || id);
    liveBar.textContent = `${moodText} · 现在：${exprLabel}${worn.length ? ` · 常驻：${worn.join(' + ')}` : ' · 常驻：默认原装'}`;
  }

  let saveStateTimer = null;
  function persistToggles(nextState) {
    activeAcc = new Set(nextState?.accessories || []);
    activeScene = new Set(nextState?.scenes || []);
    refreshLiveBar();
    clearTimeout(saveStateTimer);
    saveStateTimer = setTimeout(async () => {
      try {
        const res = await api('/api/pets/update-state', {
          id: pet.id,
          accessories: [...activeAcc],
          scenes: [...activeScene]
        });
        onPetsUpdated?.(res.pets || []);
      } catch {}
    }, 250);
  }

  // ---- TAB 1: 表情 ----
  const exprChipButtons = new Map();
  function syncExprHighlight() {
    for (const [id, btn] of exprChipButtons.entries()) {
      btn.dataset.selected = String(id === activeExprId);
    }
  }
  function renderExprPane() {
    const pane = panes.expr;
    pane.replaceChildren();
    exprChipButtons.clear();
    const chips = element('div', '', 'pet-creator-chips');
    const normalBtn = element('button', '平常', 'chip');
    normalBtn.type = 'button';
    normalBtn.addEventListener('click', () => {
      onSelectSkin?.(pet.id);
      activeExprId = '';
      onTriggerExpression?.('', { durationMs: 0, withBubble: false });
      syncExprHighlight();
      refreshLiveBar();
      statusLine.textContent = '已恢复平常脸。';
    });
    exprChipButtons.set('', normalBtn);
    chips.append(normalBtn);

    for (const item of exprItems) {
      const btn = element('button', item.label, 'chip');
      btn.type = 'button';
      btn.addEventListener('click', () => {
        onSelectSkin?.(pet.id);
        activeExprId = item.id;
        onTriggerExpression?.(item.id, { durationMs: 3800, withBubble: true });
        syncExprHighlight();
        refreshLiveBar();
        statusLine.textContent = `已切到表情「${item.label}」（约 4 秒后自动回到平常脸）`;
      });
      exprChipButtons.set(item.id, btn);
      chips.append(btn);
    }
    pane.append(chips);
    pane.append(element('p', '点一下 = 换脸 + 气泡互动，约 4 秒后自动回到平常脸（不会顶掉已戴的装饰和场景）。', 'subtext'));
    syncExprHighlight();
  }

  // ---- TAB 2: 装饰 (Slot-grouped + free-stack) ----
  function renderAccPane() {
    const pane = panes.acc;
    pane.replaceChildren();
    if (!accItems.length) {
      pane.append(element('p', '该模型未检测到独立的装饰/穿戴开关。', 'subtext'));
      return;
    }

    const slotGroups = new Map();
    const freeItems = [];
    for (const item of accItems) {
      if (item.slot) {
        if (!slotGroups.has(item.slot)) slotGroups.set(item.slot, []);
        slotGroups.get(item.slot).push(item);
      } else {
        freeItems.push(item);
      }
    }

    for (const [slotName, groupItems] of slotGroups.entries()) {
      const grp = element('div', '', 'pet-slot-group');
      grp.append(element('span', slotName.replace(/^组:/, '分组 '), 'pet-creator-label'));
      const row = element('div', '', 'pet-creator-chips');
      const noneActive = !groupItems.some(it => activeAcc.has(it.id));
      const noneBtn = element('button', '无', 'chip');
      noneBtn.type = 'button';
      noneBtn.dataset.selected = String(noneActive);
      noneBtn.addEventListener('click', () => {
        onSelectSkin?.(pet.id);
        let state = { accessories: [...activeAcc], scenes: [...activeScene] };
        for (const it of groupItems) {
          if (activeAcc.has(it.id)) state = onToggleItem?.('accessory', it.id) || state;
        }
        persistToggles(state);
        renderAccPane();
      });
      row.append(noneBtn);

      for (const item of groupItems) {
        const b = element('button', item.label, 'chip');
        b.type = 'button';
        b.dataset.selected = String(activeAcc.has(item.id));
        b.addEventListener('click', () => {
          onSelectSkin?.(pet.id);
          const next = onToggleItem?.('accessory', item.id);
          persistToggles(next);
          renderAccPane();
        });
        row.append(b);
      }
      grp.append(row);
      pane.append(grp);
    }

    if (freeItems.length) {
      const grp = element('div', '', 'pet-slot-group');
      if (slotGroups.size) grp.append(element('span', '其他装扮（可同时叠加）', 'pet-creator-label'));
      const row = element('div', '', 'pet-creator-chips');
      for (const item of freeItems) {
        const b = element('button', item.label, 'chip');
        b.type = 'button';
        b.dataset.selected = String(activeAcc.has(item.id));
        b.addEventListener('click', () => {
          onSelectSkin?.(pet.id);
          const next = onToggleItem?.('accessory', item.id);
          persistToggles(next);
          renderAccPane();
        });
        row.append(b);
      }
      grp.append(row);
      pane.append(grp);
    }

    const bar = element('div', '', 'pet-creator-actions');
    const clearBtn = element('button', '全部摘掉', 'action-button');
    clearBtn.type = 'button';
    clearBtn.addEventListener('click', () => {
      onSelectSkin?.(pet.id);
      const next = onClearCategory?.('accessory');
      persistToggles(next);
      renderAccPane();
      statusLine.textContent = '已摘掉全部常驻装饰。';
    });
    bar.append(clearBtn);
    pane.append(bar);
    pane.append(element('p', '装饰是常驻叠加的：戴上后不会因换表情或做动作消失，同槽位（如眼镜/贴纸/体型）选新的会自动替换旧的。', 'subtext'));
  }

  // ---- TAB 3: 场景 ----
  function renderScenePane() {
    const pane = panes.scene;
    pane.replaceChildren();
    if (!sceneItems.length) {
      pane.append(element('p', '该模型未检测到桌面/场景摆设开关（若有相关道具可在「装饰」页查看）。', 'subtext'));
      return;
    }
    const row = element('div', '', 'pet-creator-chips');
    for (const item of sceneItems) {
      const b = element('button', item.label, 'chip');
      b.type = 'button';
      b.dataset.selected = String(activeScene.has(item.id));
      b.addEventListener('click', () => {
        onSelectSkin?.(pet.id);
        const next = onToggleItem?.('scene', item.id);
        persistToggles(next);
        renderScenePane();
      });
      row.append(b);
    }
    const bar = element('div', '', 'pet-creator-actions');
    const clearBtn = element('button', '全部摘掉', 'action-button');
    clearBtn.type = 'button';
    clearBtn.addEventListener('click', () => {
      onSelectSkin?.(pet.id);
      const next = onClearCategory?.('scene');
      persistToggles(next);
      renderScenePane();
      statusLine.textContent = '已收起全部场景摆设。';
    });
    bar.append(clearBtn);
    pane.append(row, bar);
    pane.append(element('p', '场景摆设也是「摆着不走」——桌布、摆设、饮品等会一直留着并自动保存，再点一下才收起。', 'subtext'));
  }

  // ---- TAB 4: 动作 (One-shot .exp3 actions + .motion3 motions) ----
  function renderActionPane() {
    const pane = panes.action;
    pane.replaceChildren();
    const totalActions = actionExpItems.length + playMotions.length;
    if (!totalActions) {
      pane.append(element('p', '该模型未包含额外的一次性动作文件。', 'subtext'));
      return;
    }
    const row = element('div', '', 'pet-creator-chips');
    for (const item of actionExpItems) {
      const b = element('button', item.label, 'chip');
      b.type = 'button';
      b.addEventListener('click', () => {
        onSelectSkin?.(pet.id);
        onTriggerAction?.({ type: 'exp', id: item.id, durationMs: 3600 });
        statusLine.textContent = `正在演出动作「${item.label}」（演完自动收回）`;
      });
      row.append(b);
    }
    for (const m of playMotions) {
      const b = element('button', m.label, 'chip');
      b.type = 'button';
      b.title = m.file;
      b.addEventListener('click', () => {
        onSelectSkin?.(pet.id);
        onTriggerAction?.({ type: 'motion', file: m.file, group: m.group });
        statusLine.textContent = `正在播放动作「${m.label}」（播完自动回待机）`;
      });
      row.append(b);
    }
    const bar = element('div', '', 'pet-creator-actions');
    const resetBtn = element('button', '停止动作 / 恢复待机', 'action-button');
    resetBtn.type = 'button';
    resetBtn.addEventListener('click', () => {
      onSelectSkin?.(pet.id);
      activeExprId = '';
      onResetAction?.();
      syncExprHighlight();
      refreshLiveBar();
      statusLine.textContent = '已停止当前动作并恢复待机常态（常驻装饰和场景保持不变）。';
    });
    bar.append(resetBtn);
    pane.append(row, bar);
    pane.append(element('p', '动作是一次性的：演一遍就自己消失回归待机，不会一直挂着，也不会顶掉「装饰」和「场景」两页的常驻装扮。', 'subtext'));
  }

  // ---- TAB 5: 设置 (缩放 + 6 状态 AI 自动触发配置) ----
  function renderSettingsPane() {
    const pane = panes.settings;
    pane.replaceChildren();

    const sizeBox = element('div', '', 'pet-creator-group');
    sizeBox.append(element('h3', '桌宠显示大小与透明度', 'pet-studio-heading'));
    const sizeRow = element('label', '缩放比例：', 'pet-scale-row');
    const sizeOut = element('span', `${Math.round(activeSize * 100)}%`);
    const sizeIn = element('input');
    sizeIn.type = 'range';
    sizeIn.min = '30';
    sizeIn.max = '350';
    sizeIn.step = '5';
    sizeIn.value = String(Math.round(activeSize * 100));
    const applySz = v => {
      activeSize = v;
      sizeIn.value = String(Math.round(v * 100));
      sizeOut.textContent = `${Math.round(v * 100)}%`;
      onSizeChange?.(v);
    };
    sizeIn.addEventListener('input', () => applySz(Number(sizeIn.value) / 100));
    sizeRow.append(sizeOut, sizeIn);
    const szChips = element('div', '', 'pet-creator-chips');
    for (const pct of [50, 75, 100, 150, 200, 250, 300, 350]) {
      const b = element('button', `${pct}%`, 'chip');
      b.type = 'button';
      b.addEventListener('click', () => applySz(pct / 100));
      szChips.append(b);
    }
    sizeBox.append(sizeRow, szChips);

    const opRow = element('label', '透明度：', 'pet-scale-row');
    const opOut = element('span', `${Math.round(activeOpacity * 100)}%`);
    const opIn = element('input');
    opIn.type = 'range';
    opIn.min = '15';
    opIn.max = '100';
    opIn.step = '5';
    opIn.value = String(Math.round(activeOpacity * 100));
    const applyOp = v => {
      activeOpacity = Math.max(0.15, Math.min(1, v));
      opIn.value = String(Math.round(activeOpacity * 100));
      opOut.textContent = `${Math.round(activeOpacity * 100)}%`;
      onOpacityChange?.(activeOpacity);
    };
    opIn.addEventListener('input', () => applyOp(Number(opIn.value) / 100));
    opRow.append(opOut, opIn);
    const opChips = element('div', '', 'pet-creator-chips');
    for (const pct of [25, 50, 75, 90, 100]) {
      const b = element('button', `${pct}%`, 'chip');
      b.type = 'button';
      b.addEventListener('click', () => applyOp(pct / 100));
      opChips.append(b);
    }
    sizeBox.append(opRow, opChips);

    pane.append(
      sizeBox,
      buildPetBehaviorSection({
        currentBehavior,
        isLive2d: true,
        exprItems,
        actionExpItems,
        playMotions,
        onBehaviorChange,
        onStatus: msg => { statusLine.textContent = msg; }
      })
    );

    const bindSec = element('div', '', 'pet-creator-group');
    bindSec.append(element('h3', 'AI 状态自动触发配置', 'pet-studio-heading'));
    const bindList = element('div', '', 'pet-bind-list');
    const draft = {};
    const selects = {};
    const exprIds = exprItems.map(it => it.id);

    for (const [stKey, stLabel] of STATE_LABELS) {
      const saved = pet.moodBindings?.[stKey] || { expression: '', motion: '' };
      draft[stKey] = { expression: saved.expression || '', motion: saved.motion || '' };
      const row = element('div', '', 'pet-bind-row');
      const head = element('div', '', 'pet-bind-head');
      head.append(element('strong', stLabel));
      const testBtn = element('button', '试演', 'action-button');
      testBtn.type = 'button';
      testBtn.addEventListener('click', () => {
        onSelectSkin?.(pet.id);
        const cur = draft[stKey];
        const exprToRun = cur.expression === '__NONE__' ? '' : (cur.expression || matchLive2dExpression(exprIds, stKey));
        const motionToRun = cur.motion === '__NONE__' ? '' : (cur.motion || matchLive2dMotionFile(motionsByGroup, stKey)?.file || '');
        onTriggerPreview?.(exprToRun, motionToRun);
        statusLine.textContent = `正在试演 ${stLabel}`;
      });
      head.append(testBtn);

      const fields = element('div', '', 'pet-bind-fields');
      const exprSel = document.createElement('select');
      exprSel.append(new Option('表情：自动智能匹配', ''), new Option('表情：不切换', '__NONE__'));
      for (const it of exprItems) exprSel.append(new Option(`表情：${it.label}`, it.id));
      exprSel.value = draft[stKey].expression;
      exprSel.addEventListener('change', () => { draft[stKey].expression = exprSel.value; });

      const motionSel = document.createElement('select');
      motionSel.append(new Option('动作：自动智能匹配', ''), new Option('动作：不播放', '__NONE__'));
      for (const it of actionExpItems) motionSel.append(new Option(`动作：${it.label}`, `exp:${it.id}`));
      for (const m of allMotions) motionSel.append(new Option(`动作：${m.label}`, m.file));
      motionSel.value = draft[stKey].motion;
      motionSel.addEventListener('change', () => { draft[stKey].motion = motionSel.value; });

      selects[stKey] = { exprSel, motionSel };
      fields.append(exprSel, motionSel);
      row.append(head, fields);
      bindList.append(row);
    }
    bindSec.append(bindList);

    const actions = element('div', '', 'pet-creator-actions');
    const autoFillBtn = element('button', '一键智能匹配', 'action-button');
    autoFillBtn.type = 'button';
    autoFillBtn.addEventListener('click', () => {
      for (const [stKey] of STATE_LABELS) {
        const expr = matchLive2dExpression(exprIds, stKey) || '';
        const motion = matchLive2dMotionFile(motionsByGroup, stKey)?.file || '';
        draft[stKey] = { expression: expr, motion };
        selects[stKey].exprSel.value = expr;
        selects[stKey].motionSel.value = motion;
      }
      statusLine.textContent = '已按中英文语义自动填充推荐配置，点「保存触发配置」生效。';
    });
    const resetAutoBtn = element('button', '全部设为自动', 'action-button');
    resetAutoBtn.type = 'button';
    resetAutoBtn.addEventListener('click', () => {
      for (const [stKey] of STATE_LABELS) {
        draft[stKey] = { expression: '', motion: '' };
        selects[stKey].exprSel.value = '';
        selects[stKey].motionSel.value = '';
      }
      statusLine.textContent = '已重置为自动智能匹配，点「保存触发配置」生效。';
    });
    const saveBtn = element('button', '保存触发配置', 'action-button primary');
    saveBtn.type = 'button';
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      statusLine.textContent = '正在保存触发配置…';
      try {
        const res = await api('/api/pets/update-bindings', { id: pet.id, moodBindings: draft });
        onPetsUpdated?.(res.pets || []);
        statusLine.textContent = `已保存「${pet.name}」的状态触发配置！`;
      } catch (err) {
        statusLine.textContent = localizeError(err, '保存触发配置失败。');
      } finally { saveBtn.disabled = false; }
    });
    actions.append(autoFillBtn, resetAutoBtn, saveBtn);
    pane.append(bindSec, actions);
  }

  let activeTab = 'expr';
  function setTab(next) {
    activeTab = next;
    for (const [k] of tabDefs) {
      tabBtns[k].classList.toggle('primary', activeTab === k);
      panes[k].hidden = activeTab !== k;
    }
    statusLine.textContent = '';
  }
  for (const [k] of tabDefs) {
    tabBtns[k].addEventListener('click', () => setTab(k));
  }

  renderExprPane();
  renderAccPane();
  renderScenePane();
  renderActionPane();
  renderSettingsPane();
  refreshLiveBar();
  setTab(tabBtns[initialTab] ? initialTab : 'expr');

  wrap.append(tabsBar, liveBar, statusLine, ...Object.values(panes));
  content.append(wrap);
}

export function openPetStudioSheet({
  showSheet,
  api,
  currentSkin,
  currentSize = 1,
  customPets = [],
  onPetsUpdated,
  onSelectSkin,
  onSizeChange,
  onOpenLive2dConfig,
  onOpenBehaviorSettings,
  onResetPosition
}) {
  const content = showSheet('桌宠工坊 · 形象 / Live2D / 精灵动画');
  const wrap = element('div', '', 'pet-studio');

  const tabs = element('div', '', 'pet-studio-tabs');
  const tabDefs = [
    ['gallery', '形象库'],
    ['live2d', 'Live2D'],
    ['sprite', '精灵动画'],
    ['import', '图片 / GIF'],
    ['create', '捏脸创作']
  ];
  const tabButtons = {};
  const panels = {};
  for (const [key, label] of tabDefs) {
    const b = element('button', label, 'action-button');
    b.type = 'button';
    tabButtons[key] = b;
    tabs.append(b);
    panels[key] = element('div', '', 'pet-studio-pane');
  }

  const statusLine = element('p', '', 'subtext');
  wrap.append(tabs, statusLine, ...Object.values(panels));
  content.append(wrap);

  let mode = 'gallery';
  let activeSkin = currentSkin;
  let activeSize = Number.isFinite(Number(currentSize)) ? Number(currentSize) : 1;
  let pets = [...customPets];
  let spritePreviewRaf = 0;

  function stopSpritePreview() {
    cancelAnimationFrame(spritePreviewRaf);
    spritePreviewRaf = 0;
  }

  function setMode(next) {
    mode = next;
    if (mode !== 'sprite') stopSpritePreview();
    for (const [key] of tabDefs) {
      tabButtons[key].classList.toggle('primary', mode === key);
      panels[key].hidden = mode !== key;
    }
    statusLine.textContent = '';
  }

  // ---- TAB 1: GALLERY ----
  function renderGallery() {
    const pane = panels.gallery;
    pane.replaceChildren();
    const topBar = element('div', '', 'pet-studio-bar');
    const sizeWrap = element('label', '桌宠大小：', 'pet-studio-size-ctrl');
    const sizePct = element('span', `${Math.round(activeSize * 100)}%`);
    const sizeRange = element('input');
    sizeRange.type = 'range';
    sizeRange.min = '30';
    sizeRange.max = '350';
    sizeRange.step = '5';
    sizeRange.value = String(Math.round(activeSize * 100));
    const applyStudioSize = nextVal => {
      activeSize = nextVal;
      const pct = Math.round(nextVal * 100);
      sizeRange.value = String(pct);
      sizePct.textContent = `${pct}%`;
      for (const p of studioPresetBtns) p.btn.dataset.selected = String(p.pct === pct);
      onSizeChange?.(activeSize);
    };
    sizeRange.addEventListener('input', () => applyStudioSize(Number(sizeRange.value) / 100));
    sizeWrap.append(sizePct, sizeRange);

    const snapBtn = element('button', '回到输入框右上角', 'action-button');
    snapBtn.type = 'button';
    snapBtn.addEventListener('click', () => {
      onResetPosition?.();
      statusLine.textContent = '已将桌宠停靠回输入框右上角。';
    });
    const behaviorBtn = element('button', '追踪与点击设置', 'action-button');
    behaviorBtn.type = 'button';
    behaviorBtn.addEventListener('click', () => {
      const activeLive2d = pets.find(p => p.id === activeSkin && p.kind === 'live2d');
      if (activeLive2d) onOpenLive2dConfig?.(activeLive2d, 'settings');
      else onOpenBehaviorSettings?.();
    });
    topBar.append(sizeWrap, behaviorBtn, snapBtn);

    const studioPresetRow = element('div', '', 'pet-creator-chips');
    const studioPresetBtns = [];
    for (const pct of [50, 75, 100, 150, 200, 250, 300, 350]) {
      const b = element('button', `${pct}%`, 'chip');
      b.type = 'button';
      b.dataset.selected = String(Math.round(activeSize * 100) === pct);
      b.addEventListener('click', () => applyStudioSize(pct / 100));
      studioPresetBtns.push({ pct, btn: b });
      studioPresetRow.append(b);
    }
    pane.append(topBar, studioPresetRow);

    const renderBuiltinGroup = (heading, items) => {
      pane.append(element('h3', heading, 'pet-studio-heading'));
      const grid = element('div', '', 'pet-gallery-grid');
      for (const item of items) {
        const card = element('button', '', 'pet-gallery-card');
        card.type = 'button';
        card.dataset.active = String(activeSkin === item.id);
        const thumb = element('div', '', 'pet-gallery-thumb');
        thumb.innerHTML = renderBuiltinPetSvg(item.id);
        card.append(thumb, element('strong', item.name), element('small', item.subtitle));
        card.addEventListener('click', () => {
          activeSkin = item.id;
          onSelectSkin?.(item.id);
          renderGallery();
          statusLine.textContent = `已切换为「${item.name}」`;
        });
        grid.append(card);
      }
      pane.append(grid);
    };

    renderBuiltinGroup('内置精选桌宠', BUILTIN_PETS);

    pane.append(element('h3', `我的自定义 / Live2D 桌宠（${pets.length}）`, 'pet-studio-heading'));
    if (!pets.length) {
      pane.append(element('p', '还没有自定义形象。点上方「Live2D」导入看板娘、「精灵动画」导入 VPet/Shimeji 序列帧，或去「捏脸创作」定制专属桌宠吧！', 'subtext'));
      return;
    }
    const customGrid = element('div', '', 'pet-gallery-grid');
    for (const pet of pets) {
      const card = element('div', '', 'pet-gallery-card custom');
      card.dataset.active = String(activeSkin === pet.id);
      const useBtn = element('button', '', 'pet-gallery-select');
      useBtn.type = 'button';
      const thumb = element('div', '', 'pet-gallery-thumb');
      const thumbUrl = pet.thumbnail || pet.assets?.idle || Object.values(pet.assets || {})[0] || '';
      if (thumbUrl) {
        const img = document.createElement('img');
        img.src = thumbUrl;
        img.alt = pet.name;
        thumb.append(img);
      } else {
        thumb.append(element('span', 'L2D', 'pet-thumb-badge'));
      }
      const kindLabel = pet.kind === 'live2d' ? 'Live2D 看板娘'
        : pet.kind === 'spritesheet' ? `精灵帧动画 (${pet.spriteConfig?.frames || '?'} 帧)`
        : pet.kind === 'creator' ? '工坊创作形象'
        : `${Object.keys(pet.assets || {}).length} 个状态图`;
      useBtn.append(thumb, element('strong', pet.name), element('small', kindLabel));
      useBtn.addEventListener('click', () => {
        activeSkin = pet.id;
        onSelectSkin?.(pet.id);
        renderGallery();
        statusLine.textContent = `已切换为「${pet.name}」`;
      });

      const ops = element('div', '', 'pet-gallery-ops');
      if (pet.kind === 'live2d') {
        const cfgBtn = element('button', '表情/触发', 'action-button');
        cfgBtn.type = 'button';
        cfgBtn.addEventListener('click', () => {
          onSelectSkin?.(pet.id);
          onOpenLive2dConfig?.(pet);
        });
        ops.append(cfgBtn);
      } else {
        const exportLink = element('a', '导出', 'action-button');
        exportLink.href = `/api/pets/export/${encodeURIComponent(pet.id)}`;
        exportLink.download = `${pet.name}.morai-pet.json`;
        ops.append(exportLink);
      }
      const delBtn = element('button', '删除', 'action-button');
      delBtn.type = 'button';
      delBtn.style.color = 'var(--danger)';
      delBtn.addEventListener('click', async () => {
        if (!window.confirm(`确定删除自定义桌宠「${pet.name}」吗？`)) return;
        delBtn.disabled = true;
        try {
          const res = await api('/api/pets/delete', { id: pet.id });
          pets = res.pets || [];
          onPetsUpdated?.(pets);
          if (activeSkin === pet.id) {
            activeSkin = 'slime';
            onSelectSkin?.('slime');
          }
          renderGallery();
          statusLine.textContent = `已删除「${pet.name}」`;
        } catch (err) {
          statusLine.textContent = localizeError(err, '删除失败。');
        } finally { delBtn.disabled = false; }
      });
      ops.append(delBtn);
      card.append(useBtn, ops);
      customGrid.append(card);
    }
    pane.append(customGrid);
  }

  // ---- TAB 2: LIVE2D IMPORTER (FOLDER + URL + ONE-CLICK OPEN SAMPLES) ----
  function renderLive2d() {
    const pane = panels.live2d;
    pane.replaceChildren();

    pane.append(element('p', '支持 Cubism 2（.model.json）和 Cubism 3/4/5（.model3.json）Live2D 看板娘。导入后全部资源保存在本地，手机和电脑均离线流畅运行。', 'subtext'));

    // One-click free official sample girls & recommended models
    pane.append(element('h3', '推荐 Live2D 模型 / 开源示例看板娘', 'pet-studio-heading'));
    const presetList = element('div', '', 'pet-l2d-presets');
    for (const item of LIVE2D_RECOMMENDED_LINKS) {
      const row = element('div', '', 'pet-l2d-preset-row');
      const meta = element('div', '', 'pet-l2d-preset-meta');
      meta.append(element('strong', item.name), element('small', item.note));
      const linkBtn = element('a', item.actionLabel || '前往下载 ↗', 'action-button primary');
      linkBtn.href = item.url;
      linkBtn.target = '_blank';
      linkBtn.rel = 'noopener noreferrer';
      linkBtn.style.textDecoration = 'none';
      row.append(meta, linkBtn);
      presetList.append(row);
    }
    for (const preset of LIVE2D_PRESETS) {
      const row = element('div', '', 'pet-l2d-preset-row');
      const meta = element('div', '', 'pet-l2d-preset-meta');
      meta.append(element('strong', preset.name), element('small', preset.note));
      const dlBtn = element('button', '下载并启用', 'action-button primary');
      dlBtn.type = 'button';
      dlBtn.addEventListener('click', async () => {
        dlBtn.disabled = true;
        statusLine.textContent = `正在从在线源下载「${preset.name}」到本地（首次约 3~10 秒）…`;
        try {
          const res = await api('/api/pets/import-live2d-url', {
            name: preset.name,
            url: preset.url,
            scale: preset.scale
          });
          pets = res.pets || [];
          onPetsUpdated?.(pets);
          activeSkin = res.pet.id;
          onSelectSkin?.(res.pet.id);
          renderGallery();
          setMode('gallery');
          statusLine.textContent = `已下载并启用 Live2D 看板娘「${res.pet.name}」！`;
        } catch (err) {
          statusLine.textContent = localizeError(err, '下载 Live2D 模型失败，请检查网络或改用本地文件夹导入。');
        } finally { dlBtn.disabled = false; }
      });
      row.append(meta, dlBtn);
      presetList.append(row);
    }
    pane.append(presetList);
    pane.append(element('small', '注：以上示例模型来自 Live2D 公开素材与开源包，仅供个人学习与非商用体验；商业使用请导入自购或原创模型。', 'subtext'));

    // Local folder upload
    pane.append(element('h3', '方式一：导入本地 Live2D 模型文件夹', 'pet-studio-heading'));
    const folderBox = element('div', '', 'pet-import-form');
    const l2dNameIn = element('input');
    l2dNameIn.type = 'text';
    l2dNameIn.maxLength = 32;
    l2dNameIn.placeholder = '模型名称（留空则自动读取文件名）';
    const folderInput = document.createElement('input');
    folderInput.type = 'file';
    folderInput.multiple = true;
    folderInput.setAttribute('webkitdirectory', '');
    folderInput.hidden = true;
    const pickFolderBtn = element('button', '选择 Live2D 模型文件夹', 'action-button');
    pickFolderBtn.type = 'button';
    const folderSummary = element('span', '支持从 Nizima / Booth / GitHub / B站下载解压后的模型文件夹（支持 4K 公皮与 VTube Studio 表情动作自动识别）', 'subtext');
    let selectedFolderFiles = [];
    let detectedEntry = '';

    const opt4kBox = document.createElement('input');
    opt4kBox.type = 'checkbox';
    opt4kBox.checked = true;
    const opt4kLabel = element('label', '自动优化 4K 贴图（缩至 2048px，省 75% 显存与加载时间，推荐）');
    opt4kLabel.className = 'pet-scale-row';
    opt4kLabel.prepend(opt4kBox);

    const l2dScaleIn = element('input');
    l2dScaleIn.type = 'range';
    l2dScaleIn.min = '60';
    l2dScaleIn.max = '180';
    l2dScaleIn.value = '100';
    const l2dScaleOut = element('span', '100%');
    l2dScaleIn.addEventListener('input', () => { l2dScaleOut.textContent = `${l2dScaleIn.value}%`; });
    const l2dScaleRow = element('label', '显示缩放：');
    l2dScaleRow.className = 'pet-scale-row';
    l2dScaleRow.append(l2dScaleOut, l2dScaleIn);

    pickFolderBtn.addEventListener('click', () => folderInput.click());
    folderInput.addEventListener('change', () => {
      const files = [...(folderInput.files || [])];
      folderInput.value = '';
      if (!files.length) return;
      const normalized = files.map(f => {
        const raw = (f.webkitRelativePath || f.name).replace(/\\/g, '/');
        const parts = raw.split('/').filter(Boolean);
        const rel = parts.length > 1 ? parts.slice(1).join('/') : parts[0];
        return { file: f, rel };
      });
      const entryObj = normalized.find(x => /\.model3?\.json$/i.test(x.rel)) || normalized.find(x => /model\.json$/i.test(x.rel));
      if (!entryObj) {
        statusLine.textContent = '该文件夹中未找到 .model.json 或 .model3.json 入口文件。';
        return;
      }
      const validFiles = normalized.filter(x => /\.(?:json|moc|moc3|mtn|png|jpg|jpeg|webp|wav|mp3|ogg|bin)$/i.test(x.rel));
      selectedFolderFiles = validFiles;
      detectedEntry = entryObj.rel;
      if (!l2dNameIn.value.trim()) {
        l2dNameIn.value = entryObj.rel.split('/').pop().replace(/\.model3?\.json$|\.json$/i, '').slice(0, 24);
      }
      const totalMb = (validFiles.reduce((sum, x) => sum + (x.file.size || 0), 0) / (1024 * 1024)).toFixed(1);
      folderSummary.textContent = `已选 ${validFiles.length} 个模型文件（约 ${totalMb} MB），入口：${detectedEntry}`;
      statusLine.textContent = '';
    });

    const uploadFolderBtn = element('button', '导入本地模型并启用', 'action-button primary');
    uploadFolderBtn.type = 'button';
    uploadFolderBtn.addEventListener('click', async () => {
      if (!selectedFolderFiles.length || !detectedEntry) {
        statusLine.textContent = '请先选择一个包含 .model.json 或 .model3.json 的模型文件夹。';
        return;
      }
      uploadFolderBtn.disabled = true;
      const modelName = (l2dNameIn.value.trim() || 'Live2D 看板娘').slice(0, 32);
      const modelScale = Number(l2dScaleIn.value) / 100;
      try {
        statusLine.textContent = '正在创建模型导入任务…';
        const started = await api('/api/pets/live2d/start', {
          name: modelName,
          entry: detectedEntry,
          scale: modelScale
        });
        const uploadId = started.uploadId;
        const total = selectedFolderFiles.length;
        for (let i = 0; i < total; i++) {
          const item = selectedFolderFiles[i];
          const shortName = item.rel.split('/').pop();
          statusLine.textContent = `正在导入 (${i + 1}/${total})：${shortName}…`;
          const bodyBlob = opt4kBox.checked
            ? await maybeOptimizeTextureBlob(item.file, 2048)
            : item.file;
          const upRes = await fetch(
            `/api/pets/live2d/file?uploadId=${encodeURIComponent(uploadId)}&path=${encodeURIComponent(item.rel)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/octet-stream' },
              body: bodyBlob
            }
          );
          if (!upRes.ok) {
            let msg = `上传 ${shortName} 失败（HTTP ${upRes.status}）`;
            try {
              const errBody = await upRes.json();
              if (errBody?.error) msg = errBody.error;
            } catch {}
            throw new Error(msg);
          }
        }
        statusLine.textContent = '正在完成模型注册与动作索引…';
        const res = await api('/api/pets/live2d/finish', {
          uploadId,
          name: modelName,
          entry: detectedEntry,
          scale: modelScale
        });
        pets = res.pets || [];
        onPetsUpdated?.(pets);
        activeSkin = res.pet.id;
        onSelectSkin?.(res.pet.id);
        renderGallery();
        setMode('gallery');
        const expN = res.pet.live2dCatalog?.expressions?.length || 0;
        const motN = res.pet.live2dCatalog?.motions?.length || 0;
        statusLine.textContent = `已导入并启用「${res.pet.name}」（自动匹配 ${expN} 个表情、${motN} 个动作，点卡片「表情/触发」可自由自定义）！`;
      } catch (err) {
        statusLine.textContent = localizeError(err, '上传本地 Live2D 模型失败。');
      } finally { uploadFolderBtn.disabled = false; }
    });
    folderBox.append(l2dNameIn, pickFolderBtn, folderInput, folderSummary, opt4kLabel, l2dScaleRow, uploadFolderBtn);
    pane.append(folderBox);

    // Custom URL import
    pane.append(element('h3', '方式二：输入任意在线 Live2D 配置文件链接', 'pet-studio-heading'));
    const urlForm = element('form', '', 'pet-import-form');
    const urlInput = element('input');
    urlInput.type = 'text';
    urlInput.placeholder = 'https://.../character.model3.json 或 .model.json';
    const urlNameInput = element('input');
    urlNameInput.type = 'text';
    urlNameInput.maxLength = 32;
    urlNameInput.placeholder = '显示名称（可选）';
    const urlSubmit = element('button', '拉取到本地并启用', 'action-button');
    urlSubmit.type = 'submit';
    urlForm.append(urlInput, urlNameInput, urlSubmit);
    urlForm.addEventListener('submit', async event => {
      event.preventDefault();
      if (!urlInput.value.trim()) {
        statusLine.textContent = '请输入以 .model.json 或 .model3.json 结尾的链接。';
        return;
      }
      urlSubmit.disabled = true;
      statusLine.textContent = '正在解析并下载模型资源到本地…';
      try {
        const res = await api('/api/pets/import-live2d-url', {
          name: urlNameInput.value.trim(),
          url: urlInput.value.trim(),
          scale: 1
        });
        pets = res.pets || [];
        onPetsUpdated?.(pets);
        activeSkin = res.pet.id;
        onSelectSkin?.(res.pet.id);
        renderGallery();
        setMode('gallery');
        statusLine.textContent = `已导入 Live2D「${res.pet.name}」！`;
      } catch (err) {
        statusLine.textContent = localizeError(err, '导入在线 Live2D 链接失败。');
      } finally { urlSubmit.disabled = false; }
    });
    pane.append(urlForm);
  }

  // ---- TAB 3: SPRITE SHEET & MULTI-FRAME (VPet / Shimeji / Codex-Pet) ----
  function renderSprite() {
    const pane = panels.sprite;
    pane.replaceChildren();
    pane.append(element('p', '适配开源社区常见的精灵图（Sprite Sheet）以及 VPet / Shimeji 多张 PNG 序列帧，上传后自动循环播放流畅动画。', 'subtext'));

    const form = element('form', '', 'pet-import-form');
    const nameInput = element('input');
    nameInput.type = 'text';
    nameInput.maxLength = 32;
    nameInput.required = true;
    nameInput.placeholder = '给精灵桌宠起个名字，如：像素魔女 / 萝莉斯';

    const previewBox = element('div', '', 'pet-import-preview');
    const canvas = document.createElement('canvas');
    canvas.width = 164;
    canvas.height = 164;
    canvas.style.width = '82px';
    canvas.style.height = '82px';
    const previewHint = element('span', '上传精灵图或多选 PNG 序列帧即可实时预览动画', 'subtext');
    previewBox.append(canvas, previewHint);

    let sheetDataUrl = '';
    let sheetImg = null;
    const cfg = { cols: 4, rows: 1, frames: 4, fps: 8 };

    function runPreview() {
      stopSpritePreview();
      if (!sheetImg) return;
      const ctx = canvas.getContext('2d');
      let frame = 0;
      let last = 0;
      const tick = now => {
        const frameMs = 1000 / Math.max(1, Math.min(30, cfg.fps));
        if (!last || now - last >= frameMs) {
          last = now;
          const fw = sheetImg.naturalWidth / Math.max(1, cfg.cols);
          const fh = sheetImg.naturalHeight / Math.max(1, cfg.rows);
          const col = frame % Math.max(1, cfg.cols);
          const row = Math.floor(frame / Math.max(1, cfg.cols));
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          if (fw > 0 && fh > 0) {
            const fit = Math.min(canvas.width / fw, canvas.height / fh) * (Number(scaleInput.value) / 100);
            const dw = fw * fit;
            const dh = fh * fit;
            ctx.drawImage(sheetImg, col * fw, row * fh, fw, fh, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);
          }
          frame = (frame + 1) % Math.max(1, Math.min(cfg.cols * cfg.rows, cfg.frames));
        }
        spritePreviewRaf = requestAnimationFrame(tick);
      };
      spritePreviewRaf = requestAnimationFrame(tick);
    }

    const pickRow = element('div', '', 'pet-creator-actions');
    const sheetFileIn = document.createElement('input');
    sheetFileIn.type = 'file';
    sheetFileIn.accept = 'image/png,image/webp,image/jpeg';
    sheetFileIn.hidden = true;
    const pickSheetBtn = element('button', '选择单张精灵图', 'action-button primary');
    pickSheetBtn.type = 'button';
    pickSheetBtn.addEventListener('click', () => sheetFileIn.click());

    const framesFileIn = document.createElement('input');
    framesFileIn.type = 'file';
    framesFileIn.accept = 'image/png,image/webp';
    framesFileIn.multiple = true;
    framesFileIn.hidden = true;
    const pickFramesBtn = element('button', '批量选择多张序列帧 (VPet/Shimeji)', 'action-button');
    pickFramesBtn.type = 'button';
    pickFramesBtn.addEventListener('click', () => framesFileIn.click());
    pickRow.append(pickSheetBtn, pickFramesBtn, sheetFileIn, framesFileIn);

    const numGrid = element('div', '', 'pet-sprite-params');
    const mkNum = (label, key, min, max) => {
      const wrapL = element('label', label);
      const inp = element('input');
      inp.type = 'number';
      inp.min = String(min);
      inp.max = String(max);
      inp.value = String(cfg[key]);
      inp.addEventListener('input', () => {
        cfg[key] = Math.max(min, Math.min(max, Math.round(Number(inp.value) || min)));
        if (key === 'cols' || key === 'rows') {
          cfg.frames = Math.min(cfg.frames, cfg.cols * cfg.rows);
          framesIn.value = String(cfg.frames);
        }
        runPreview();
      });
      wrapL.append(inp);
      return { wrapL, inp };
    };
    const { wrapL: colsL, inp: colsIn } = mkNum('列数', 'cols', 1, 32);
    const { wrapL: rowsL, inp: rowsIn } = mkNum('行数', 'rows', 1, 32);
    const { wrapL: framesL, inp: framesIn } = mkNum('总帧数', 'frames', 1, 128);
    const { wrapL: fpsL } = mkNum('帧率 FPS', 'fps', 1, 30);
    numGrid.append(colsL, rowsL, framesL, fpsL);

    const scaleInput = element('input');
    scaleInput.type = 'range';
    scaleInput.min = '70';
    scaleInput.max = '150';
    scaleInput.value = '100';
    const scaleOut = element('span', '100%');
    scaleInput.addEventListener('input', () => { scaleOut.textContent = `${scaleInput.value}%`; });
    const scaleRow = element('label', '显示缩放：');
    scaleRow.className = 'pet-scale-row';
    scaleRow.append(scaleOut, scaleInput);

    sheetFileIn.addEventListener('change', async () => {
      const file = sheetFileIn.files?.[0];
      sheetFileIn.value = '';
      if (!file) return;
      try {
        sheetDataUrl = await readFileAsDataUrl(file);
        sheetImg = await loadImageElement(sheetDataUrl);
        if (!nameInput.value.trim()) nameInput.value = file.name.replace(/\.[^.]+$/, '').slice(0, 24);
        // Heuristic: if wide horizontal strip, auto-guess cols
        if (sheetImg.naturalWidth > sheetImg.naturalHeight * 1.5) {
          const guess = Math.max(2, Math.min(16, Math.round(sheetImg.naturalWidth / sheetImg.naturalHeight)));
          cfg.cols = guess; cfg.rows = 1; cfg.frames = guess;
          colsIn.value = String(cfg.cols); rowsIn.value = '1'; framesIn.value = String(cfg.frames);
        }
        previewHint.textContent = `已加载精灵图：${file.name} (${sheetImg.naturalWidth}×${sheetImg.naturalHeight})`;
        runPreview();
      } catch (err) {
        statusLine.textContent = localizeError(err, '读取精灵图失败。');
      }
    });

    framesFileIn.addEventListener('change', async () => {
      const files = [...(framesFileIn.files || [])];
      framesFileIn.value = '';
      if (files.length < 2) {
        statusLine.textContent = '请至少同时选择 2 张 PNG 序列帧图片。';
        return;
      }
      statusLine.textContent = `正在将 ${Math.min(32, files.length)} 张帧图合成为透明精灵表…`;
      try {
        const stitched = await stitchFramesToSpriteSheet(files);
        sheetDataUrl = stitched.dataUrl;
        sheetImg = await loadImageElement(sheetDataUrl);
        cfg.cols = stitched.cols;
        cfg.rows = stitched.rows;
        cfg.frames = stitched.frames;
        colsIn.value = String(cfg.cols);
        rowsIn.value = String(cfg.rows);
        framesIn.value = String(cfg.frames);
        if (!nameInput.value.trim()) nameInput.value = files[0].name.replace(/[-_\d]+\.[^.]+$|\.[^.]+$/, '').slice(0, 24) || '序列帧少女';
        previewHint.textContent = `已合成 ${cfg.frames} 帧动画 (${cfg.cols}×${cfg.rows})`;
        statusLine.textContent = '';
        runPreview();
      } catch (err) {
        statusLine.textContent = localizeError(err, '合成序列帧失败。');
      }
    });

    const saveBtn = element('button', '保存精灵桌宠并启用', 'action-button primary');
    saveBtn.type = 'submit';

    form.append(nameInput, previewBox, pickRow, numGrid, scaleRow, saveBtn);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!sheetDataUrl) {
        statusLine.textContent = '请先选择精灵图或批量序列帧。';
        return;
      }
      saveBtn.disabled = true;
      statusLine.textContent = '正在保存精灵动画桌宠…';
      try {
        const res = await api('/api/pets/save', {
          name: nameInput.value.trim(),
          kind: 'spritesheet',
          scale: Number(scaleInput.value) / 100,
          spriteConfig: { ...cfg },
          assets: { idle: sheetDataUrl }
        });
        pets = res.pets || [];
        onPetsUpdated?.(pets);
        activeSkin = res.pet.id;
        onSelectSkin?.(res.pet.id);
        renderGallery();
        setMode('gallery');
        statusLine.textContent = `已启用精灵桌宠「${res.pet.name}」！`;
      } catch (err) {
        statusLine.textContent = localizeError(err, '保存精灵桌宠失败。');
      } finally { saveBtn.disabled = false; }
    });
    pane.append(form);
  }

  // ---- TAB 4: IMPORT SINGLE/MULTI-STATE IMAGE / GIF / PACK ----
  function renderImport() {
    const pane = panels.import;
    pane.replaceChildren();
    const form = element('form', '', 'pet-import-form');
    const pendingAssets = {};

    const packRow = element('div', '', 'pet-pack-import-row');
    const packInput = document.createElement('input');
    packInput.type = 'file';
    packInput.accept = '.json,.morai-pet.json,application/json';
    packInput.hidden = true;
    const packBtn = element('button', '导入 .morai-pet.json 形象包', 'action-button');
    packBtn.type = 'button';
    packBtn.addEventListener('click', () => packInput.click());
    packInput.addEventListener('change', async () => {
      const file = packInput.files?.[0];
      packInput.value = '';
      if (!file) return;
      statusLine.textContent = '正在导入形象包…';
      try {
        const parsed = JSON.parse(await file.text());
        if (parsed?.format !== 'morai-pet-pack' || !parsed?.assets) {
          throw new Error('这不是有效的 MORAI 桌宠形象包文件。');
        }
        const res = await api('/api/pets/save', {
          name: parsed.name || file.name.replace(/\.morai-pet\.json$|\.json$/i, ''),
          kind: parsed.kind || 'image',
          scale: parsed.scale || 1,
          spriteConfig: parsed.spriteConfig || null,
          creatorSpec: parsed.creatorSpec || null,
          assets: parsed.assets
        });
        pets = res.pets || [];
        onPetsUpdated?.(pets);
        activeSkin = res.pet.id;
        onSelectSkin?.(res.pet.id);
        renderGallery();
        setMode('gallery');
        statusLine.textContent = `已导入并启用「${res.pet.name}」`;
      } catch (err) {
        statusLine.textContent = localizeError(err, '导入形象包失败。');
      }
    });
    packRow.append(packBtn, packInput);

    const nameInput = element('input');
    nameInput.type = 'text';
    nameInput.maxLength = 32;
    nameInput.required = true;
    nameInput.placeholder = '给你的桌宠起个名字，如：小八 / 像素猫';
    const nameField = element('label', '桌宠名称');
    nameField.append(nameInput);

    const previewBox = element('div', '', 'pet-import-preview');
    const previewImg = document.createElement('img');
    previewImg.alt = '预览';
    previewImg.hidden = true;
    const previewHint = element('span', '支持透明底 PNG、动态 GIF、WebP、SVG（传 1 张图即可自动适配全部状态特效）', 'subtext');
    previewBox.append(previewImg, previewHint);

    const mainFileInput = document.createElement('input');
    mainFileInput.type = 'file';
    mainFileInput.accept = 'image/png,image/gif,image/webp,image/jpeg,image/svg+xml';
    mainFileInput.hidden = true;
    const pickMainBtn = element('button', '选择主形象图片 / GIF', 'action-button primary');
    pickMainBtn.type = 'button';
    pickMainBtn.addEventListener('click', () => mainFileInput.click());
    mainFileInput.addEventListener('change', async () => {
      const file = mainFileInput.files?.[0];
      mainFileInput.value = '';
      if (!file) return;
      try {
        const dataUrl = await readFileAsDataUrl(file);
        pendingAssets.idle = dataUrl;
        previewImg.src = dataUrl;
        previewImg.hidden = false;
        previewHint.textContent = `已选：${file.name}`;
        if (!nameInput.value.trim()) nameInput.value = file.name.replace(/\.[^.]+$/, '').slice(0, 24);
      } catch (err) {
        statusLine.textContent = localizeError(err, '读取图片失败。');
      }
    });

    const scaleInput = element('input');
    scaleInput.type = 'range';
    scaleInput.min = '75';
    scaleInput.max = '140';
    scaleInput.value = '100';
    const scaleOut = element('span', '100%');
    scaleInput.addEventListener('input', () => {
      scaleOut.textContent = `${scaleInput.value}%`;
      previewImg.style.transform = `scale(${Number(scaleInput.value) / 100})`;
    });
    const scaleRow = element('label', '显示缩放：');
    scaleRow.className = 'pet-scale-row';
    scaleRow.append(scaleOut, scaleInput);

    const advanced = element('details', '', 'pet-advanced-states');
    advanced.append(element('summary', '进阶：为不同状态分别上传图片 / GIF（可选）'));
    const statesGrid = element('div', '', 'pet-states-grid');
    for (const [stKey, stLabel] of STATE_LABELS.slice(1)) {
      const row = element('div', '', 'pet-state-upload-row');
      const fileIn = document.createElement('input');
      fileIn.type = 'file';
      fileIn.accept = 'image/png,image/gif,image/webp,image/jpeg,image/svg+xml';
      fileIn.hidden = true;
      const btn = element('button', '上传', 'action-button');
      btn.type = 'button';
      const info = element('small', '默认跟随主图', 'subtext');
      btn.addEventListener('click', () => fileIn.click());
      fileIn.addEventListener('change', async () => {
        const file = fileIn.files?.[0];
        fileIn.value = '';
        if (!file) return;
        try {
          pendingAssets[stKey] = await readFileAsDataUrl(file);
          info.textContent = `已选：${file.name}`;
        } catch {}
      });
      row.append(element('span', stLabel), info, btn, fileIn);
      statesGrid.append(row);
    }
    advanced.append(statesGrid);

    const submitBtn = element('button', '保存并立即使用', 'action-button primary');
    submitBtn.type = 'submit';

    form.append(packRow, nameField, previewBox, pickMainBtn, mainFileInput, scaleRow, advanced, submitBtn);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!pendingAssets.idle) {
        statusLine.textContent = '请先选择一张主形象图片或 GIF。';
        return;
      }
      submitBtn.disabled = true;
      statusLine.textContent = '正在保存自定义桌宠…';
      try {
        const res = await api('/api/pets/save', {
          name: nameInput.value.trim(),
          kind: 'image',
          scale: Number(scaleInput.value) / 100,
          assets: pendingAssets
        });
        pets = res.pets || [];
        onPetsUpdated?.(pets);
        activeSkin = res.pet.id;
        onSelectSkin?.(res.pet.id);
        renderGallery();
        setMode('gallery');
        statusLine.textContent = `已保存并启用「${res.pet.name}」！`;
      } catch (err) {
        statusLine.textContent = localizeError(err, '保存自定义桌宠失败。');
      } finally { submitBtn.disabled = false; }
    });
    pane.append(form);
  }

  // ---- TAB 5: LIVE SVG CHARACTER CREATOR (INCLUDING ANIME GIRLS) ----
  function renderCreator() {
    const pane = panels.create;
    pane.replaceChildren();
    const spec = {
      name: '我的小桌宠',
      shape: 'jelly',
      c1: '#ecfeff',
      c2: '#67e8f9',
      accent: '#0ea5e9',
      eyes: 'star',
      accessory: 'sprout',
      blush: true
    };
    let previewMood = 'idle';

    const stage = element('div', '', 'pet-creator-stage');
    const liveBox = element('div', '', 'pet-creator-preview');
    liveBox.dataset.state = previewMood;
    const moodBtns = element('div', '', 'pet-creator-moods');
    const moodBtnItems = [];
    for (const [m, label] of [['idle', '待机'], ['working', '干活'], ['waiting', '等确认'], ['happy', '庆祝'], ['sleeping', '休眠']]) {
      const b = element('button', label, 'chip');
      b.type = 'button';
      b.dataset.selected = String(previewMood === m);
      b.addEventListener('click', () => {
        previewMood = m;
        liveBox.dataset.state = m;
        for (const item of moodBtnItems) item.btn.dataset.selected = String(item.mood === m);
      });
      moodBtnItems.push({ mood: m, btn: b });
      moodBtns.append(b);
    }
    stage.append(liveBox, moodBtns);

    function syncPreview() {
      liveBox.innerHTML = buildCreatorSvg(spec);
    }

    const nameInput = element('input');
    nameInput.type = 'text';
    nameInput.maxLength = 32;
    nameInput.value = spec.name;
    nameInput.addEventListener('input', () => { spec.name = nameInput.value; });
    const nameRow = element('label', '给创作的桌宠起名');
    nameRow.append(nameInput);

    function chipSelector(title, options, key) {
      const box = element('div', '', 'pet-creator-group');
      box.append(element('span', title, 'pet-creator-label'));
      const row = element('div', '', 'pet-creator-chips');
      const btns = [];
      for (const [val, label] of options) {
        const b = element('button', label, 'chip');
        b.type = 'button';
        b.dataset.selected = String(spec[key] === val);
        b.addEventListener('click', () => {
          spec[key] = val;
          for (const item of btns) item.btn.dataset.selected = String(item.val === val);
          syncPreview();
        });
        btns.push({ val, btn: b });
        row.append(b);
      }
      box.append(row);
      return { box, refresh: () => { for (const item of btns) item.btn.dataset.selected = String(item.val === spec[key]); } };
    }

    const shapeSel = chipSelector('身体造型', CREATOR_SHAPES, 'shape');
    const eyesSel = chipSelector('眼睛表情', CREATOR_EYES, 'eyes');
    const accSel = chipSelector('头饰 / 配饰', CREATOR_ACCESSORIES, 'accessory');

    const colorGroup = element('div', '', 'pet-creator-group');
    colorGroup.append(element('span', '发色 / 主题配色', 'pet-creator-label'));
    const paletteRow = element('div', '', 'pet-creator-chips');
    const c1In = element('input'); c1In.type = 'color'; c1In.value = spec.c1;
    const c2In = element('input'); c2In.type = 'color'; c2In.value = spec.c2;
    const acIn = element('input'); acIn.type = 'color'; acIn.value = spec.accent;
    for (const [inp, field] of [[c1In, 'c1'], [c2In, 'c2'], [acIn, 'accent']]) {
      inp.addEventListener('input', () => { spec[field] = inp.value; syncPreview(); });
    }
    for (const pal of CREATOR_PALETTES) {
      const b = element('button', pal.name, 'chip pet-swatch');
      b.type = 'button';
      b.style.borderColor = pal.accent;
      b.addEventListener('click', () => {
        spec.c1 = pal.c1; spec.c2 = pal.c2; spec.accent = pal.accent;
        c1In.value = pal.c1; c2In.value = pal.c2; acIn.value = pal.accent;
        syncPreview();
      });
      paletteRow.append(b);
    }
    const customColors = element('div', '', 'pet-custom-colors');
    const l1 = element('label', '浅色'); l1.append(c1In);
    const l2 = element('label', '主色'); l2.append(c2In);
    const l3 = element('label', '瞳/描边'); l3.append(acIn);
    const blushBox = element('input'); blushBox.type = 'checkbox'; blushBox.checked = spec.blush;
    blushBox.addEventListener('change', () => { spec.blush = blushBox.checked; syncPreview(); });
    const l4 = element('label', '腮红'); l4.prepend(blushBox);
    customColors.append(l1, l2, l3, l4);
    colorGroup.append(paletteRow, customColors);

    const actions = element('div', '', 'pet-creator-actions');
    const randomBtn = element('button', '随机灵感', 'action-button');
    randomBtn.type = 'button';
    randomBtn.addEventListener('click', () => {
      const pick = arr => arr[Math.floor(Math.random() * arr.length)];
      spec.shape = pick(CREATOR_SHAPES)[0];
      spec.eyes = pick(CREATOR_EYES)[0];
      spec.accessory = pick(CREATOR_ACCESSORIES)[0];
      const pal = pick(CREATOR_PALETTES);
      spec.c1 = pal.c1; spec.c2 = pal.c2; spec.accent = pal.accent;
      c1In.value = pal.c1; c2In.value = pal.c2; acIn.value = pal.accent;
      shapeSel.refresh(); eyesSel.refresh(); accSel.refresh();
      syncPreview();
    });
    const saveBtn = element('button', '保存并立即使用', 'action-button primary');
    saveBtn.type = 'button';
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      statusLine.textContent = '正在保存你创作的专属桌宠…';
      try {
        const res = await api('/api/pets/save', {
          name: (spec.name || '专属小桌宠').trim(),
          kind: 'creator',
          scale: 1,
          creatorSpec: { ...spec },
          svg: buildCreatorSvg(spec)
        });
        pets = res.pets || [];
        onPetsUpdated?.(pets);
        activeSkin = res.pet.id;
        onSelectSkin?.(res.pet.id);
        renderGallery();
        setMode('gallery');
        statusLine.textContent = `专属桌宠「${res.pet.name}」已登场！`;
      } catch (err) {
        statusLine.textContent = localizeError(err, '保存创作形象失败。');
      } finally { saveBtn.disabled = false; }
    });
    actions.append(randomBtn, saveBtn);

    pane.append(stage, nameRow, shapeSel.box, colorGroup, eyesSel.box, accSel.box, actions);
    syncPreview();
  }

  for (const [key] of tabDefs) {
    tabButtons[key].addEventListener('click', () => {
      if (key === 'gallery') renderGallery();
      setMode(key);
    });
  }

  renderGallery();
  renderLive2d();
  renderSprite();
  renderImport();
  renderCreator();
  setMode('gallery');
}
