import { bindPetSize, isFollowingSetting, isSettingLocked, lockControls, settingLock } from './setting-controls.js';

function element(tag, text = '', className = '') {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

// These IDs are saved in user preferences, including the Android overlay.
export const BUILTIN_PETS = [
  { id: 'slime', name: '星环', shortName: '星环', subtitle: '冰蓝光环 · 星光眼', group: 'mascot' },
  { id: 'momo', name: '桃桃', shortName: '桃桃', subtitle: '蜜桃猫耳 · 弯弯笑眼', group: 'mascot' },
  { id: 'cat', name: '青芽', shortName: '青芽', subtitle: '薄荷新芽 · 圆环眼', group: 'mascot' },
  { id: 'shiba', name: '月兔', shortName: '月兔', subtitle: '月金长耳 · 琥珀眼', group: 'mascot' }
];

export const SEATED_PETS = [
  { id: 'jiangxue', name: '绛雪', subtitle: '折纸信使 · 低头看输入，完成时眨眼' },
  { id: 'luxian', name: '陆弦', subtitle: '声音收藏家 · 跟随视线，完成时点头' }
];

const seatedSkin = id => SEATED_PETS.find(item => item.id === id);

const ROBOTS = {
  slime: { crest: 'halo', shell: '#dde6ff', shade: '#626ba5', led: '#4af6ff', light: '#c3ffff' },
  momo: { crest: 'ears', shell: '#ffaac3', shade: '#ae336b', led: '#ff6aa8', light: '#ffcfdf' },
  cat: { crest: 'leaves', shell: '#77edb4', shade: '#187977', led: '#67ffc1', light: '#ccffe9' },
  shiba: { crest: 'bunny', shell: '#ffcb70', shade: '#b6552c', led: '#ffca45', light: '#fff4af' }
};

function sharedFxOverlay() {
  return `
    <g class="pet-fx-work"></g>
    <g class="pet-fx-wait">
      <circle cx="78" cy="18" r="10.5" fill="#f59e0b" stroke="#ffffff" stroke-width="2"/>
      <text x="78" y="23" text-anchor="middle" fill="#ffffff" font-size="14" font-weight="800">!</text>
    </g>
    <g class="pet-fx-happy">
      <path d="M15 22 L18 15 L21 22 L28 25 L21 28 L18 35 L15 28 L8 25 Z" fill="#facc15" class="pet-star-1"/>
      <path d="M78 16 L80.2 11 L82.4 16 L87.4 18.2 L82.4 20.4 L80.2 25.4 L78 20.4 L73 18.2 Z" fill="#38bdf8" class="pet-star-2"/>
      <circle cx="85" cy="38" r="2.6" fill="#f472b6" class="pet-star-1"/>
    </g>
    <g class="pet-fx-sleep">
      <text x="70" y="27" fill="#94a3b8" font-size="12" font-weight="800" class="pet-z1">z</text>
      <text x="79" y="16" fill="#64748b" font-size="15" font-weight="800" class="pet-z2">Z</text>
    </g>
    <g class="pet-fx-error">
      <circle cx="78" cy="18" r="10.5" fill="#ef4444" stroke="#ffffff" stroke-width="2"/>
      <text x="78" y="23" text-anchor="middle" fill="#ffffff" font-size="14" font-weight="800">?</text>
      <path d="M20 28 Q18 34 20 36 Q22 34 20 28 Z" fill="#60a5fa"/>
    </g>
  `;
}

function robotCrest(crest, ref) {
  if (crest === 'halo') {
    return `<g class="pet-halo" fill="none" stroke="#39f5ff">
      <ellipse cx="48" cy="12.5" rx="15" ry="3.4" stroke-width="5" opacity=".21"/>
      <ellipse cx="48" cy="12.5" rx="15" ry="3.4" stroke-width="2"/>
      <ellipse cx="48" cy="12.5" rx="15" ry="3.4" stroke="#e1ffff" stroke-width=".7"/>
    </g>`;
  }
  if (crest === 'leaves') {
    return `<g class="pet-sprout">
      <path d="M48 23 Q49 16 47 12" fill="none" stroke="#18ad8b" stroke-width="3"/>
      <ellipse cx="40" cy="12" rx="10" ry="4.8" transform="rotate(26 40 12)" fill="${ref('leaf')}"/>
      <ellipse cx="55" cy="11" rx="9.5" ry="4.8" transform="rotate(-32 55 11)" fill="${ref('leaf')}"/>
      <path d="M35 10 L48 16 L60 8" fill="none" stroke="#e8ffbc" stroke-width=".8"/>
    </g>`;
  }
  return ['l', 'r'].map((side, i) => `
    <g transform="translate(${i * 96} 0) scale(${i ? -1 : 1} 1)">
      <g class="pet-ear-${side}">
        ${crest === 'bunny' ? `
          <g transform="translate(0 -3) rotate(-16 35 22)">
            <ellipse cx="35" cy="22" rx="7" ry="17.5" fill="${ref('shell')}" stroke="#fff2bf" stroke-width=".8"/>
            <ellipse cx="35" cy="22" rx="3.8" ry="14" fill="${ref('ear')}"/>
            <path d="M32 16 Q34 4 37 12" stroke="white" stroke-width="1" fill="none"/>
          </g>` : `
          <path d="M21 38 Q17 8 22 8 Q27 6 42 25Z" fill="${ref('shell')}" stroke="#ffe4ef" stroke-width="1"/>
          <path d="M24 31 Q21 13 23.5 13 Q25 12 35 24Z" fill="${ref('ear')}" stroke="#ffdae8"/>
        `}
      </g>
    </g>`).join('');
}

function robotEyes(crest) {
  if (crest === 'leaves') {
    return '<circle cx="39" cy="43" r="3.5" stroke-width="2.1"/><circle cx="57" cy="43" r="3.5" stroke-width="2.1"/>';
  }
  if (crest === 'ears') {
    return '<path d="M35 44 Q39 36 43 44 M53 44 Q57 36 61 44" stroke-width="2.6"/>';
  }
  return '<path d="M39 40 V46 M57 40 V46" stroke-width="4.4"/>';
}

// The active pet, picker and gallery can all render the same skin in one document.
let robotSequence = 0;
export function renderBuiltinPetSvg(skinId) {
  const id = Object.hasOwn(ROBOTS, skinId) ? skinId : BUILTIN_PETS[0].id;
  const { crest, shell, shade, led, light } = ROBOTS[id];
  const prefix = `morai-robot-${++robotSequence}-`;
  const ref = key => `url(#${prefix}${key})`;
  const sides = ['l', 'r'].map((side, i) => `
    <g transform="translate(${i * 96} 0) scale(${i ? -1 : 1} 1)">
      <g class="pet-hand-${side}">
        <ellipse cx="24" cy="70" rx="5.1" ry="10.4" transform="rotate(-32 24 70)"
          fill="${ref('shell')}" stroke="${light}" stroke-width=".7"/>
      </g>
      <ellipse cx="19" cy="43" rx="6.7" ry="11.5" fill="${ref('rim')}"/>
      <ellipse cx="17" cy="43" rx="4.8" ry="8.6" fill="${ref('lamp')}" stroke="${light}" stroke-width=".7"/>
    </g>`).join('');

  return `<svg viewBox="0 0 96 96" class="pet-svg pet-robot" data-crest="${crest}" aria-hidden="true" color="${led}">
    <defs>
      <radialGradient id="${prefix}shell" cx=".37" cy=".22" r=".78">
        <stop stop-color="#fff"/><stop offset=".29" stop-color="${shell}"/>
        <stop offset=".68" stop-color="${shade}"/><stop offset=".89" stop-color="#363351"/>
        <stop offset=".97" stop-color="${shell}"/><stop offset="1" stop-color="#f8fcff"/>
      </radialGradient>
      <linearGradient id="${prefix}rim" x2=".92" y2=".36">
        <stop stop-color="#e0faff"/><stop offset=".12" stop-color="#6f9adc"/>
        <stop offset=".36" stop-color="#e4ecff"/><stop offset=".67" stop-color="#52557d"/>
        <stop offset=".9" stop-color="#343350"/><stop offset="1" stop-color="#ffd49f"/>
      </linearGradient>
      <radialGradient id="${prefix}glass" cx=".5" cy=".53" r=".52">
        <stop stop-color="#07081a"/><stop offset=".65" stop-color="#171932"/>
        <stop offset=".87" stop-color="#303658"/><stop offset=".97" stop-color="#5a6488"/>
        <stop offset="1" stop-color="#101226"/>
      </radialGradient>
      <radialGradient id="${prefix}lamp" cx=".35" cy=".28" r=".74">
        <stop stop-color="white"/><stop offset=".35" stop-color="${led}"/>
        <stop offset=".83" stop-color="${shade}"/><stop offset="1" stop-color="#464666"/>
      </radialGradient>
      <radialGradient id="${prefix}glow">
        <stop stop-color="${led}" stop-opacity=".82"/><stop offset=".5" stop-color="${led}" stop-opacity=".24"/>
        <stop offset="1" stop-color="${led}" stop-opacity="0"/>
      </radialGradient>
      <radialGradient id="${prefix}ear">
        <stop stop-color="#ffdda9"/><stop offset=".62" stop-color="#ff8b79"/><stop offset="1" stop-color="#813a67"/>
      </radialGradient>
      <linearGradient id="${prefix}leaf" x2=".25" y2="1">
        <stop stop-color="#f8ffbb"/><stop offset=".44" stop-color="#a9fa41"/><stop offset="1" stop-color="#0b906a"/>
      </linearGradient>
      <radialGradient id="${prefix}cheek">
        <stop stop-color="#ff587c"/><stop offset="1" stop-color="#ff4770" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <g class="pet-body-group">
      ${sides}
      <ellipse cx="48" cy="67" rx="16" ry="17.7" fill="${ref('shell')}" stroke="${shade}" stroke-width=".6"/>
      <circle cx="48" cy="73" r="5.2" fill="${ref('glass')}" stroke="${ref('rim')}" stroke-width="1"/>
      <circle cx="48" cy="73" r="3" fill="${ref('lamp')}" class="pet-core"/>
      ${robotCrest(crest, ref)}
      <ellipse cx="48" cy="42.5" rx="30.5" ry="25.5" fill="${ref('shell')}" stroke="${shade}" stroke-width=".6"/>
      <path d="M22 33 C29 18 47 16 62 22 C47 18 33 23 22 33" fill="#fff" opacity=".85"/>
      <ellipse cx="48" cy="45" rx="26" ry="19" fill="${ref('glass')}" stroke="${ref('rim')}" stroke-width="1.6"/>
      <path d="M26 38 Q33 25 51 28 Q35 30 26 38" fill="#fff" opacity=".68"/>
      <ellipse cx="29" cy="45" rx="1.6" ry="5.6" fill="#bce9ff" opacity=".32" transform="rotate(14 29 45)"/>
      <ellipse cx="68" cy="46" rx="1.2" ry="5" fill="#ffcf93" opacity=".4"/>
      ${crest === 'ears' || crest === 'bunny' ? `
        <ellipse cx="32.5" cy="49.5" rx="5.2" ry="3.5" fill="${ref('cheek')}"/>
        <ellipse cx="63.5" cy="49.5" rx="5.2" ry="3.5" fill="${ref('cheek')}"/>` : ''}
      ${crest === 'ears' ? `
        <path d="M24 48 L15 46 M24 51 H14 M25 54 L16 56 M72 48 L81 46 M72 51 H82 M71 54 L80 56"
          fill="none" stroke="#ffba92" stroke-linecap="round" stroke-width="1.65"/>` : ''}
      <g class="pet-iris" stroke-linecap="round" fill="none">
        <g class="pet-blink">
          <ellipse cx="39" cy="43" rx="9" ry="11" fill="${ref('glow')}"/>
          <ellipse cx="57" cy="43" rx="9" ry="11" fill="${ref('glow')}"/>
          <g class="pet-eye-normal" stroke="currentColor">${robotEyes(crest)}</g>
          <path class="pet-eye-happy" stroke="#76ffff" stroke-width="2.8" d="M35 45 Q39 36 43 45 M53 45 Q57 36 61 45"/>
          <path class="pet-eye-sleep" stroke="${light}" stroke-width="1.7" d="M35 44 Q39 47 43 44 M53 44 Q57 47 61 44"/>
        </g>
        <path d="M44 51 Q48 56.5 52 51" stroke="currentColor" stroke-width="1.6"/>
      </g>
    </g>
    ${sharedFxOverlay()}
  </svg>`;
}

function customPetOverlaySvg() {
  return `<svg viewBox="0 0 96 96" class="pet-svg pet-custom-overlay" aria-hidden="true">${sharedFxOverlay()}</svg>`;
}

let l2dModulePromise = null;
let l2dImportAttempt = 0;
let l2dCubism2Promise = null;
function loadL2dCubism2Script() {
  if (typeof window !== 'undefined' && window.Live2D) return Promise.resolve();
  if (!l2dCubism2Promise) {
    l2dCubism2Promise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/vendor/l2d-cubism2.js';
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => {
        script.remove();
        l2dCubism2Promise = null;
        reject(new Error('Cubism 2 运行时脚本加载失败'));
      };
      document.head.append(script);
    });
  }
  return l2dCubism2Promise;
}

async function loadL2dModule() {
  await loadL2dCubism2Script();
  if (!l2dModulePromise) {
    // Browsers remember rejected module imports for the lifetime of a page.
    const path = '/vendor/l2d.js' + (l2dImportAttempt ? '?retry=' + l2dImportAttempt : '');
    l2dModulePromise = import(path).catch(err => {
      l2dImportAttempt++;
      l2dModulePromise = null;
      throw err;
    });
  }
  return l2dModulePromise;
}

const LIVE2D_EXPR_PATTERNS = {
  idle: [/默认|正常|还原|普通|default|normal|reset|neutral|f00/i],
  working: [/加载|思考|专注|工作|代码|单片眼镜|黑框眼镜|眼镜|work|think|load|focus|glasses/i],
  waiting: [/圈圈眼|竖食指开|竖食指|问号|疑惑|举手|前倾|惊讶|提示|surprise|wink|shy|wait|ask|f03/i],
  happy: [/爱心眼|爱心|脸红|开心|微笑|笑|星星|＞＜|><|happy|smile|joy|blush|love|f0[12]/i],
  sleeping: [/睡|打盹|闭眼|困|晚安|sleep|zzz|tired|close/i],
  error: [/流冷汗|冷汗|流泪|哭|黑脸|生气|委屈|屑屑眼|钢盆|sad|angry|cry|sweat|dark|shock|f0[456]/i]
};

const LIVE2D_MOTION_PATTERNS = {
  idle: [/idle|待机|呼吸|默认/i],
  working: [/竖手指切出|竖手指|思考|工作|打字|work|talk|tap|flick|body/i],
  waiting: [/举手|默认手切举手|前倾|问|提醒|head|tap|flick|shake|alert/i],
  happy: [/狗尾草切换出|狗尾草|开心|欢呼|举手|happy|joy|smile|tap|flick/i],
  sleeping: [/sleep|idle|睡|待机/i],
  error: [/脱捕|惊|抖|哭|sad|angry|shake|flick/i]
};

export function matchLive2dExpression(exprs, mood) {
  if (!Array.isArray(exprs) || !exprs.length) return '';
  const patterns = LIVE2D_EXPR_PATTERNS[mood] || [];
  for (const re of patterns) {
    const hit = exprs.find(name => re.test(String(name)));
    if (hit) return hit;
  }
  return '';
}

export function matchLive2dMotionFile(motionsMap, mood) {
  if (!motionsMap || typeof motionsMap !== 'object') return null;
  const entries = [];
  for (const [group, files] of Object.entries(motionsMap)) {
    if (!Array.isArray(files)) continue;
    for (const file of files) {
      entries.push({ group, file: String(file) });
    }
  }
  if (!entries.length) return null;
  const patterns = LIVE2D_MOTION_PATTERNS[mood] || [];
  for (const re of patterns) {
    const hit = entries.find(item => re.test(`${item.group} ${item.file}`));
    if (hit) return hit;
  }
  return null;
}

export function getLive2dMotionChoices(pet, runtime) {
  if (pet?.kind !== 'live2d') return [];
  const choices = new Map();
  for (const item of pet.live2dCatalog?.items || []) {
    if (item.category === 'action' && item.id) choices.set('exp:' + item.id, item.label || item.id);
  }
  for (const motion of [...(pet.live2dCatalog?.motions || []), ...(runtime?.motions || [])]) {
    if (motion.file && !choices.has(motion.file)) choices.set(motion.file, motion.label || motion.file);
  }
  return [...choices].map(([value, label]) => ({ value, label }));
}

function expressionBubbleLine(label) {
  const s = String(label || '');
  if (/爱心眼|爱心/.test(s)) return '好喜欢！心都要融化啦~';
  if (/星星眼|星星/.test(s)) return '哇，闪闪发光超厉害！';
  if (/开心|兴奋|微笑|＞＜|><|happy|smile/.test(s)) return '耶！今天状态满分！';
  if (/脸红|害羞|blush|shy/.test(s)) return '诶嘿嘿…别一直盯着我看啦';
  if (/调皮|吐舌|wink/.test(s)) return '略略略~ 被你发现啦';
  if (/悲伤|哭|流泪|委屈|sad|cry/.test(s)) return '呜呜…求抱抱安慰…';
  if (/生气|angry/.test(s)) return '哼！才没有生气呢！';
  if (/阴暗|黑脸|屑|吐魂/.test(s)) return '灵魂出窍中…';
  if (/流汗|冷汗|sweat/.test(s)) return '呃…有点紧张起来了…';
  if (/问号|圈圈眼|呆呆眼|晕晕/.test(s)) return '嗯？这是什么情况呀？';
  if (/感叹号|惊讶|surprise/.test(s)) return '发现新情况啦！';
  if (/闭眼|口水|睡|sleep/.test(s)) return '呼呼…有点困了…';
  if (/加载|思考/.test(s)) return '大脑飞速运转中…';
  return s ? `切到：${s}` : '';
}

const STANDARD_AUTO_PARAM_RE = /^(?:Param(?:Angle[XYZ]|BodyAngle[XYZ]|Eye[LR](?:Open|Smile)|EyeBall[XY]|Mouth(?:Form|OpenY)|Breath|Brow[LR](?:Y|X|Angle|Form)|Cheek)|PARAM_(?:ANGLE_[XYZ]|BODY_ANGLE_[XYZ]|EYE_[LR]_OPEN|EYE_BALL_[XY]|MOUTH_(?:FORM|OPEN_Y)|BREATH|BROW_[LR]_[XY]))$/;

export const DEFAULT_PET_BEHAVIOR = Object.freeze({
  trackRadius: 260,
  clickAction: 'menu',
  clickTarget: '',
  hoverAction: 'none',
  hoverTarget: '',
  gazeFollowContext: true,
  typingAction: 'none',
  typingTarget: '',
  workingAction: 'auto',
  workingTarget: '',
  roamMode: 'off',
  roamIntervalSec: 8
});

export const PET_CLICK_ACTIONS = [
  ['menu', '打开快捷菜单（推荐，不乱换装）'],
  ['panel', '打开表情 / 装饰 / 动作面板'],
  ['random_expr', '随机切换表情'],
  ['random_action', '随机播放动作'],
  ['random_interact', '随机互动（表情 + 动作）'],
  ['bubble', '冒泡打招呼'],
  ['specific_expr', '触发指定表情…'],
  ['specific_action', '播放指定动作…'],
  ['menu_and_expr', '打开菜单 + 随机表情'],
  ['none', '无操作（仅可拖动，右键开菜单）']
];

export const PET_HOVER_ACTIONS = [
  ['none', '无额外操作（仅鼠标追踪）'],
  ['bubble', '冒泡打招呼'],
  ['random_expr', '随机切换表情'],
  ['random_action', '随机播放动作'],
  ['random_interact', '随机互动（表情 + 动作）'],
  ['specific_expr', '触发指定表情…'],
  ['specific_action', '播放指定动作…'],
  ['show_menu', '自动展开快捷菜单']
];

export const PET_TYPING_ACTIONS = [
  ['none', '仅看向输入框（不额外做动作）'],
  ['bubble', '冒泡陪伴打气'],
  ['random_expr', '随机切换表情'],
  ['random_action', '随机播放动作'],
  ['random_interact', '随机互动（表情 + 动作）'],
  ['specific_expr', '触发指定表情…'],
  ['specific_action', '播放指定动作…']
];

export const PET_WORKING_ACTIONS = [
  ['auto', '跟随模型默认干活配置（推荐）'],
  ['none', '仅看向会话区（不额外做动作）'],
  ['bubble', '冒泡播报处理中'],
  ['random_expr', '随机切换表情'],
  ['random_action', '随机播放动作'],
  ['random_interact', '随机互动（表情 + 动作）'],
  ['specific_expr', '触发指定表情…'],
  ['specific_action', '播放指定动作…']
];

export const PET_ROAM_MODES = [
  ['off', '固定位置（不自主移动）'],
  ['composer', '沿着输入框巡游'],
  ['transcript', '在会话回复区旁活动'],
  ['smart', '智能跟随（打字去输入框 / 处理去会话区）'],
  ['random', '页面内随机漫步']
];

const VALID_CLICK_ACTIONS = new Set(PET_CLICK_ACTIONS.map(([k]) => k));
const VALID_HOVER_ACTIONS = new Set(PET_HOVER_ACTIONS.map(([k]) => k));
const VALID_TYPING_ACTIONS = new Set(PET_TYPING_ACTIONS.map(([k]) => k));
const VALID_WORKING_ACTIONS = new Set(PET_WORKING_ACTIONS.map(([k]) => k));
const VALID_ROAM_MODES = new Set(PET_ROAM_MODES.map(([k]) => k));
const GREETING_BUBBLES = [
  '在呢在呢~ 有什么可以帮你的？',
  '你好呀！今天也在认真干活吗？',
  '摸摸头~ 能量 +100！',
  '随时待命，叫我就好！',
  '加油加油，我在旁边陪着你~'
];
const TYPING_BUBBLES = [
  '在认真看你输入哦~',
  '写完发给我吧，我随时准备！',
  '嗯嗯，我在盯着输入框看呢~',
  '灵感来了吗？慢慢写不着急~'
];
const WORKING_BUBBLES = [
  '收到！我盯着回复区等你结果~',
  '正在全神贯注处理中…',
  '已就位，盯着会话进度啦！',
  '努力生成回复中，马上就好~'
];
const ROAM_START_BUBBLES = [
  '去那边溜达一下~',
  '哒哒哒，活动活动筋骨…',
  '换个角度看看这边~',
  '慢悠悠散步中…'
];
const ROAM_ARRIVE_BUBBLES = [
  '到这边啦~',
  '这里视野不错呢！',
  '哒哒，安全抵达~',
  '换个角落继续陪你~',
  '走累啦，先歇一会儿~'
];

export function normalizePetBehavior(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  let trackRadius = DEFAULT_PET_BEHAVIOR.trackRadius;
  if (src.trackRadius !== undefined && src.trackRadius !== null && src.trackRadius !== '') {
    const n = Number(src.trackRadius);
    if (Number.isFinite(n)) {
      if (n < 0) trackRadius = -1;
      else if (n === 0) trackRadius = 0;
      else trackRadius = Math.max(60, Math.min(1200, Math.round(n)));
    }
  }
  const clickAction = VALID_CLICK_ACTIONS.has(src.clickAction) ? src.clickAction : DEFAULT_PET_BEHAVIOR.clickAction;
  const hoverAction = VALID_HOVER_ACTIONS.has(src.hoverAction) ? src.hoverAction : DEFAULT_PET_BEHAVIOR.hoverAction;
  const typingAction = VALID_TYPING_ACTIONS.has(src.typingAction) ? src.typingAction : DEFAULT_PET_BEHAVIOR.typingAction;
  const workingAction = VALID_WORKING_ACTIONS.has(src.workingAction) ? src.workingAction : DEFAULT_PET_BEHAVIOR.workingAction;
  const roamMode = VALID_ROAM_MODES.has(src.roamMode) ? src.roamMode : DEFAULT_PET_BEHAVIOR.roamMode;
  const gazeFollowContext = src.gazeFollowContext !== false;
  const rawInterval = Number(src.roamIntervalSec);
  const roamIntervalSec = Number.isFinite(rawInterval) && rawInterval === 0
    ? 0
    : Number.isFinite(rawInterval) && rawInterval > 0
      ? Math.max(4, Math.min(30, Math.round(rawInterval)))
      : DEFAULT_PET_BEHAVIOR.roamIntervalSec;
  const cleanTarget = v => (typeof v === 'string' ? v.trim().slice(0, 160) : '');
  return {
    trackRadius,
    clickAction,
    clickTarget: cleanTarget(src.clickTarget),
    hoverAction,
    hoverTarget: cleanTarget(src.hoverTarget),
    gazeFollowContext,
    typingAction,
    typingTarget: cleanTarget(src.typingTarget),
    workingAction,
    workingTarget: cleanTarget(src.workingTarget),
    roamMode,
    roamIntervalSec
  };
}

export function computePointerEdgeDistance(px, py, rect) {
  if (!rect) return Infinity;
  const dx = px < rect.left ? rect.left - px : px > rect.right ? px - rect.right : 0;
  const dy = py < rect.top ? rect.top - py : py > rect.bottom ? py - rect.bottom : 0;
  return Math.hypot(dx, dy);
}

export function isPointerInTrackRadius(px, py, rect, trackRadius) {
  if (trackRadius === 0) return false;
  if (trackRadius < 0) return true;
  return computePointerEdgeDistance(px, py, rect) <= trackRadius;
}

export function computeContextGazePoint({
  mode,
  composerRect,
  transcriptRect,
  lastMessageRect,
  typingRatio = 0.5,
  viewportHeight = 800
} = {}) {
  const validRect = r => Boolean(r && r.width > 16 && r.height > 12);
  if (mode === 'typing' && validRect(composerRect)) {
    const ratio = Math.max(0.15, Math.min(0.85, Number(typingRatio) || 0.5));
    return {
      x: composerRect.left + composerRect.width * ratio,
      y: composerRect.top + composerRect.height * 0.45
    };
  }
  if (mode === 'working' || mode === 'waiting') {
    const visibleMsg = validRect(lastMessageRect) && lastMessageRect.bottom > 48 && lastMessageRect.top < viewportHeight - 40
      ? lastMessageRect
      : null;
    const target = visibleMsg || (validRect(transcriptRect) ? transcriptRect : null);
    if (!target) return null;
    const rawY = target.bottom - Math.min(84, target.height * 0.35);
    return {
      x: target.left + target.width * 0.48,
      y: Math.max(72, Math.min(viewportHeight - 96, rawY))
    };
  }
  return null;
}

export function computeRoamDestination({
  roamMode,
  contextState = 'idle',
  viewport = { width: 1280, height: 800 },
  petSize = { width: 136, height: 168 },
  composerRect = null,
  transcriptRect = null,
  currentPos = { x: 0, y: 0 },
  rand = Math.random
} = {}) {
  if (!roamMode || roamMode === 'off') return null;
  const vw = Math.max(240, Number(viewport?.width) || 1280);
  const vh = Math.max(240, Number(viewport?.height) || 800);
  const pw = Math.max(32, Number(petSize?.width) || 78);
  const ph = Math.max(32, Number(petSize?.height) || 78);
  const maxX = Math.max(8, vw - pw - 8);
  const maxY = Math.max(56, vh - ph - 8);
  const clamp = (x, y) => ({
    x: Math.round(Math.max(8, Math.min(maxX, x))),
    y: Math.round(Math.max(56, Math.min(maxY, y)))
  });
  const validRect = r => Boolean(r && r.width > 40 && r.height > 20 && r.bottom > 0);

  const pickComposerSpot = () => {
    if (!validRect(composerRect)) {
      return clamp(16 + rand() * Math.max(1, maxX - 24), Math.max(56, maxY - 120));
    }
    const minX = Math.max(8, composerRect.left + 8);
    const hiX = Math.max(minX, Math.min(maxX, composerRect.right - pw - 10));
    const span = hiX - minX;
    let x = minX + rand() * Math.max(0, span);
    if (span > 40 && Math.abs(x - (currentPos?.x || 0)) < span * 0.28) {
      x = (currentPos?.x || 0) < minX + span / 2
        ? minX + span * (0.62 + rand() * 0.36)
        : minX + span * (0.04 + rand() * 0.34);
    }
    const y = composerRect.top - ph + 14;
    return clamp(x, y);
  };

  const pickTranscriptSpot = () => {
    const tr = validRect(transcriptRect) ? transcriptRect : { left: 16, right: vw - 16, top: 64, bottom: vh - 160, width: vw - 32 };
    const topBound = Math.max(60, tr.top + 16);
    const composerCeiling = validRect(composerRect) ? composerRect.top - ph - 12 : maxY;
    const bottomBound = Math.max(topBound, Math.min(maxY, composerCeiling, tr.bottom - ph - 12));
    const y = topBound + rand() * Math.max(0, bottomBound - topBound);
    const canUseLeft = vw >= 900 && tr.width >= 520;
    const pickLeft = canUseLeft && rand() < 0.35;
    const x = pickLeft
      ? Math.max(12, tr.left + 8)
      : Math.min(maxX, Math.max(12, tr.right - pw - 8));
    return clamp(x, y);
  };

  if (roamMode === 'composer') return pickComposerSpot();
  if (roamMode === 'transcript') return pickTranscriptSpot();
  if (roamMode === 'smart') {
    if (contextState === 'typing') return pickComposerSpot();
    if (contextState === 'working' || contextState === 'waiting') return pickTranscriptSpot();
    return rand() < 0.6 ? pickComposerSpot() : pickTranscriptSpot();
  }
  if (roamMode === 'random') {
    const roll = rand();
    if (roll < 0.42) return pickComposerSpot();
    if (roll < 0.84) return pickTranscriptSpot();
    return clamp(8 + rand() * Math.max(0, maxX - 8), 60 + rand() * Math.max(0, maxY - 60));
  }
  return null;
}

export function computeRoamDurationMs(distancePx, { speedPxPerSec = null, rand = Math.random } = {}) {
  const dist = Math.max(0, Number(distancePx) || 0);
  if (dist <= 1) return 1800;
  // Leisurely walking speed (~72-108 px/s) so the pet visibly strolls across the screen
  const speed = Number.isFinite(speedPxPerSec) && speedPxPerSec > 0
    ? speedPxPerSec
    : (72 + rand() * 36);
  const rawMs = (dist / speed) * 1000;
  return Math.round(Math.max(1800, Math.min(9500, rawMs)));
}

export function computeNextRoamDelayMs(roamIntervalSec = 8, { rand = Math.random } = {}) {
  const sec = Number(roamIntervalSec);
  // 0 = completely free random rhythm (5s ~ 22s, gently varied like a living companion)
  if (Number.isFinite(sec) && sec === 0) {
    const u = Math.max(0, Math.min(1, rand()));
    return Math.round(5000 + u * 17_000);
  }
  const baseSec = Number.isFinite(sec) && sec > 0 ? Math.max(4, Math.min(30, sec)) : 8;
  const minMs = Math.max(3500, Math.round(baseSec * 1000 * 0.55));
  const maxMs = Math.max(minMs + 1500, Math.round(baseSec * 1000 * 1.75));
  const u = Math.max(0, Math.min(1, rand()));
  return Math.round(minMs + u * (maxMs - minMs));
}

export function composeLive2dForcedParams({
  itemsById,
  paramMeta,
  scenes = [],
  accessories = [],
  tempExpression = '',
  tempAction = '',
  stickyResets = []
}) {
  const forced = {};
  for (const id of stickyResets) {
    const meta = paramMeta.get(id);
    forced[id] = meta ? meta.default : 0;
  }
  const orderedIds = [...scenes, ...accessories, tempExpression, tempAction].filter(Boolean);
  for (const id of orderedIds) {
    const item = itemsById.get(id);
    if (!item || !Array.isArray(item.params) || !item.params.length) continue;
    for (const p of item.params) {
      const meta = paramMeta.get(p.id);
      const base = meta ? meta.default : 0;
      const min = meta ? meta.min : -100;
      const max = meta ? meta.max : 100;
      const cur = Object.prototype.hasOwnProperty.call(forced, p.id) ? forced[p.id] : base;
      const next = p.blend === 'Multiply' ? cur * p.value
        : p.blend === 'Overwrite' ? p.value
        : cur + p.value;
      forced[p.id] = Math.max(min, Math.min(max, next));
    }
  }
  return forced;
}

export const PET_OVERLAY_COMMANDS = [
  'playLive2dExpression', 'playLive2dMotion', 'triggerLive2dAction', 'resetLive2dAction',
  'toggleLive2dItem', 'clearLive2dCategory', 'triggerLive2dPreview', 'notifyTyping', 'notifyUserSend'
];

export function installFloatingPet({
  anchorEl,
  getComposerEl,
  getTranscriptEl,
  getEnabled,
  getSkin,
  getSize,
  getOpacity,
  getBehavior,
  getCustomPets,
  getLive2dMotion,
  onLive2dReady,
  onSkinChange,
  onSizeChange,
  onOpacityChange,
  onBehaviorChange,
  onPositionChange,
  onHide,
  onOpenStudio,
  onOpenLive2dPanel,
  onOpenBehaviorSettings,
  onJumpApproval,
  onOpenOverview,
  onOpenFiles,
  onOpenTerminal
} = {}) {
  const host = element('div', '', 'morai-pet');
  host.setAttribute('aria-live', 'polite');
  host.dataset.state = 'idle';

  const radiusRing = element('div', '', 'morai-pet-radius-ring');
  radiusRing.hidden = true;

  const bubble = element('div', '', 'morai-pet-bubble');
  bubble.hidden = true;

  const menuBackdrop = element('div', '', 'morai-pet-menu-backdrop');
  menuBackdrop.hidden = true;

  const menu = element('div', '', 'morai-pet-menu');
  menu.hidden = true;

  const avatar = element('button', '', 'morai-pet-avatar');
  avatar.type = 'button';

  host.append(radiusRing, bubble, avatar);
  document.body.append(host, menuBackdrop, menu);

  const clampPetSize = val => Math.max(0.3, Math.min(3.5, Math.round((Number(val) || 1) * 100) / 100));
  const clampPetOpacity = val => {
    const n = Number(val);
    if (!Number.isFinite(n)) return 1;
    return Math.max(0.15, Math.min(1, Math.round(n * 100) / 100));
  };
  let currentSkin = getSkin?.() || 'slime';
  let currentSize = clampPetSize(getSize?.());
  let syncMenuSize;
  let currentOpacity = clampPetOpacity(getOpacity?.());
  let currentBehavior = normalizePetBehavior(getBehavior?.());
  let currentMood = 'idle';
  let happyTimer;
  let sleepTimer;
  let bubbleTimer;
  let ringTimer;
  let prevActive = false;
  let customPets = Array.isArray(getCustomPets?.()) ? getCustomPets() : [];
  let customImgEl = null;
  let seatedRunner = null;
  let seatedPointer = null;
  let seatedComposer = null;
  let spriteRunner = null;
  let live2dController = null;
  let renderSeq = 0;

  function flashTrackRadiusRing(radius) {
    clearTimeout(ringTimer);
    if (host.hidden || radius <= 0) {
      radiusRing.hidden = true;
      return;
    }
    radiusRing.style.inset = (-radius) + 'px';
    radiusRing.style.borderRadius = (radius + 22) + 'px';
    radiusRing.hidden = false;
    ringTimer = setTimeout(() => { radiusRing.hidden = true; }, 1800);
  }

  function findCustomPet(skinId) {
    return customPets.find(p => p.id === skinId) || null;
  }

  host.addEventListener('morai:read-overlay-motions', event => {
    if (typeof event.detail !== 'function') return;
    const pet = findCustomPet(currentSkin);
    const name = pet?.name || seatedSkin(currentSkin)?.name || BUILTIN_PETS.find(item => item.id === currentSkin)?.name || '';
    event.detail({ skin: currentSkin, name,
      choices: getLive2dMotionChoices(pet, live2dController?.getRuntimeCatalog?.()) });
  });

  function resolveCustomAssetUrl(pet, mood) {
    if (!pet?.assets) return '';
    return pet.assets[mood] || pet.assets.idle || Object.values(pet.assets)[0] || '';
  }

  function getPetDimensions() {
    if (host.classList.contains('is-live2d')) {
      return {
        width: Math.round(136 * currentSize),
        height: Math.round(168 * currentSize)
      };
    }
    const side = Math.round(78 * currentSize);
    return { width: side, height: side };
  }

  function applyOpacityStyles() {
    host.style.setProperty('--pet-opacity', String(currentOpacity));
    avatar.style.opacity = String(currentOpacity);
  }

  function applySizeStyles() {
    const { width, height } = getPetDimensions();
    host.style.setProperty('--pet-w', width + 'px');
    host.style.setProperty('--pet-h', height + 'px');
    host.style.width = width + 'px';
    host.style.height = height + 'px';
    avatar.style.width = width + 'px';
    avatar.style.height = height + 'px';
    applyOpacityStyles();
    live2dController?.resize?.(width, height);
    spriteRunner?.resize?.(width);
    positionPet();
    if (!menu.hidden) requestAnimationFrame(positionMenu);
  }

  function teardownDynamicRenderers() {
    seatedRunner?.stop();
    seatedPointer = null;
    seatedRunner = null;
    if (spriteRunner) {
      spriteRunner.stop();
      spriteRunner = null;
    }
    if (live2dController) {
      live2dController.destroy();
      live2dController = null;
    }
    customImgEl = null;
  }

  function startSpriteSheet(canvas, url, cfg, scale = 1) {
    let rafId = 0;
    let stopped = false;
    const ctx = canvas.getContext('2d');
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    let size = getPetDimensions().width;
    const syncCanvasSize = nextSize => {
      size = Math.max(32, Math.round(nextSize || 78));
      canvas.style.width = size + 'px';
      canvas.style.height = size + 'px';
      canvas.width = Math.round(size * dpr);
      canvas.height = Math.round(size * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    syncCanvasSize(size);

    const cols = Math.max(1, cfg?.cols || 4);
    const rows = Math.max(1, cfg?.rows || 1);
    const totalFrames = Math.max(1, Math.min(cols * rows, cfg?.frames || cols * rows));
    const frameMs = 1000 / Math.max(1, Math.min(30, cfg?.fps || 8));
    let frame = 0;
    let lastTick = 0;

    function drawFrame(now) {
      if (stopped) return;
      if (!lastTick || now - lastTick >= frameMs) {
        lastTick = now;
        const fw = img.naturalWidth / cols;
        const fh = img.naturalHeight / rows;
        const col = frame % cols;
        const row = Math.floor(frame / cols);
        ctx.clearRect(0, 0, size, size);
        if (fw > 0 && fh > 0) {
          const fit = Math.min(size / fw, size / fh) * (scale || 1);
          const dw = fw * fit;
          const dh = fh * fit;
          ctx.drawImage(img, col * fw, row * fh, fw, fh, (size - dw) / 2, (size - dh) / 2, dw, dh);
        }
        frame = (frame + 1) % totalFrames;
      }
      rafId = requestAnimationFrame(drawFrame);
    }

    img.onload = () => {
      if (!stopped) rafId = requestAnimationFrame(drawFrame);
    };
    img.src = url;
    return {
      url,
      resize: syncCanvasSize,
      stop() {
        stopped = true;
        cancelAnimationFrame(rafId);
      }
    };
  }

  function mountLive2d(pet, seq, attempt) {
    avatar.replaceChildren();
    const stage = element('div', '', 'pet-live2d-stage');
    const canvas = document.createElement('canvas');
    canvas.className = 'pet-live2d-canvas';
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const dims = getPetDimensions();
    canvas.style.width = dims.width + 'px';
    canvas.style.height = dims.height + 'px';
    canvas.width = Math.round(dims.width * dpr);
    canvas.height = Math.round(dims.height * dpr);
    const loadingBadge = element('span', '加载 Live2D…', 'pet-live2d-loading');
    stage.append(canvas, loadingBadge);
    avatar.append(stage);

    let instance = null;
    let destroyed = false;
    let started = false;
    let didLoad = false;
    let loadTimer;
    let retryTimer;
    let resizeObserver;
    let paramMeta = new Map();
    let prevForcedIds = new Set();
    let pendingReleaseIds = new Set();
    let stickyMotionResets = new Set();
    let activeMotion = null;
    let motionEndTimer = null;
    let activeAccessories = new Set(pet.savedToggles?.accessories || []);
    let activeScenes = new Set(pet.savedToggles?.scenes || []);
    let tempExpression = '';
    let tempAction = '';
    let tempExprTimer = null;
    let tempActionTimer = null;
    let releaseRaf1 = 0;
    let releaseRaf2 = 0;
    let pendingGazeRaf = 0;

    function latestPet() {
      return findCustomPet(pet.id) || pet;
    }

    function getIdleParamSet() {
      return new Set(latestPet()?.live2dCatalog?.idleParamIds || []);
    }

    function findMotionMeta(file) {
      if (!file) return null;
      const list = latestPet()?.live2dCatalog?.motions || [];
      return list.find(m => m.file === file) || null;
    }

    function buildItemMap() {
      const curPet = latestPet();
      const map = new Map();
      for (const it of curPet?.live2dCatalog?.items || []) {
        map.set(it.id, it);
      }
      return map;
    }

    function currentForcedMap() {
      const activeMotionParams = new Set(activeMotion?.paramIds || []);
      const activeResets = [...stickyMotionResets].filter(id => !activeMotionParams.has(id));
      return composeLive2dForcedParams({
        itemsById: buildItemMap(),
        paramMeta,
        scenes: [...activeScenes],
        accessories: [...activeAccessories],
        tempExpression,
        tempAction,
        stickyResets: activeResets
      });
    }

    function applyCompositeParams() {
      if (!instance || destroyed) return;
      cancelAnimationFrame(releaseRaf1);
      cancelAnimationFrame(releaseRaf2);
      const forced = currentForcedMap();
      const nextIds = new Set(Object.keys(forced));
      for (const id of prevForcedIds) {
        if (!nextIds.has(id)) pendingReleaseIds.add(id);
      }
      for (const id of nextIds) pendingReleaseIds.delete(id);
      prevForcedIds = nextIds;

      try {
        if (pendingReleaseIds.size) {
          const resetPass = { ...forced };
          for (const id of pendingReleaseIds) {
            const meta = paramMeta.get(id);
            resetPass[id] = meta ? meta.default : 0;
          }
          instance.setParams?.(resetPass);
          // After 2 rendered frames, drop temporary released parameters so Idle/blink/physics can animate them freely.
          releaseRaf1 = requestAnimationFrame(() => {
            if (destroyed || !instance) return;
            releaseRaf2 = requestAnimationFrame(() => {
              if (destroyed || !instance) return;
              pendingReleaseIds.clear();
              instance.setParams?.(currentForcedMap());
            });
          });
        } else {
          instance.setParams?.(forced);
        }
      } catch {}
    }

    function setTempExpression(id, { durationMs = 3800, withBubble = false } = {}) {
      clearTimeout(tempExprTimer);
      tempExprTimer = null;
      const cleanId = id && id !== '__NONE__' ? String(id) : '';
      const item = cleanId ? buildItemMap().get(cleanId) : null;
      tempExpression = cleanId;

      if (item && item.params?.length) {
        applyCompositeParams();
      } else if (cleanId) {
        applyCompositeParams();
        try { instance?.setExpression?.(cleanId); } catch {}
      } else {
        applyCompositeParams();
      }

      if (withBubble && cleanId) {
        const line = expressionBubbleLine(item?.label || cleanId);
        if (line) showBubble(line, Math.max(2400, durationMs || 3500));
      }
      if (cleanId && durationMs > 0) {
        tempExprTimer = setTimeout(() => {
          tempExprTimer = null;
          if (tempExpression === cleanId) {
            tempExpression = '';
            applyCompositeParams();
          }
        }, durationMs);
      }
      return true;
    }

    function playIdleFallback(priority = 3) {
      if (!instance || destroyed) return;
      try {
        const motions = instance.getMotions?.() || {};
        const idleGroup = Object.keys(motions).find(g => /^idle$/i.test(g));
        if (idleGroup) instance.playMotion?.(idleGroup, undefined, priority);
      } catch {}
    }

    function markMotionParamsDirty(paramIds) {
      const idleSet = getIdleParamSet();
      for (const pid of paramIds || []) {
        if (pid && !idleSet.has(pid) && !STANDARD_AUTO_PARAM_RE.test(pid)) {
          stickyMotionResets.add(pid);
        }
      }
    }

    function finishActiveMotion(forceIdle = true) {
      clearTimeout(motionEndTimer);
      motionEndTimer = null;
      if (activeMotion) {
        markMotionParamsDirty(activeMotion.paramIds);
        activeMotion = null;
      }
      if (forceIdle) playRestingMotion();
      applyCompositeParams();
    }

    function playRestingMotion() {
      const selection = getLive2dMotion?.(currentMood);
      if (selection && !selection.startsWith('exp:')) {
        triggerAction({ type: 'motion', file: selection, repeat: true });
      } else playIdleFallback(3);
    }

    function resetToIdle() {
      clearTimeout(tempActionTimer);
      tempActionTimer = null;
      tempAction = '';
      clearTimeout(tempExprTimer);
      tempExprTimer = null;
      tempExpression = '';
      clearTimeout(motionEndTimer);
      motionEndTimer = null;
      if (activeMotion) {
        markMotionParamsDirty(activeMotion.paramIds);
        activeMotion = null;
      }
      for (const m of latestPet()?.live2dCatalog?.motions || []) {
        if (!m.isIdle) markMotionParamsDirty(m.paramIds);
      }
      playRestingMotion();
      applyCompositeParams();
      return true;
    }

    function triggerAction(spec) {
      if (!instance || destroyed || !spec) return false;
      if (spec.type === 'exp' || (!spec.file && spec.id)) {
        const id = String(spec.id || '');
        const item = buildItemMap().get(id);
        if (!item) return false;
        if (activeMotion) finishActiveMotion(!getLive2dMotion);
        clearTimeout(tempActionTimer);
        tempAction = id;
        applyCompositeParams();
        const duration = Math.max(1500, Number(spec.durationMs) || 3600);
        tempActionTimer = setTimeout(() => {
          tempActionTimer = null;
          if (tempAction === id) {
            tempAction = '';
            if (getLive2dMotion) playRestingMotion();
            applyCompositeParams();
          }
        }, duration);
        return true;
      }
      try {
        clearTimeout(tempActionTimer);
        tempActionTimer = null;
        tempAction = '';
        if (activeMotion) {
          markMotionParamsDirty(activeMotion.paramIds);
          clearTimeout(motionEndTimer);
          motionEndTimer = null;
        }
        const meta = findMotionMeta(spec.file);
        const paramIds = meta?.paramIds || [];
        activeMotion = { file: spec.file || '', group: spec.group || '', paramIds, repeat: Boolean(spec.repeat) };
        applyCompositeParams();

        let started = false;
        if (spec.file) {
          instance.playMotionByFile?.(spec.file, 3);
          started = true;
        } else if (spec.group) {
          instance.playMotion?.(spec.group, undefined, 3);
          started = true;
        }
        if (started && (spec.repeat || !meta?.isIdle)) {
          const durationMs = meta?.duration > 0
            ? Math.min(spec.repeat ? 180000 : 7000, Math.max(1200, Math.round(meta.duration * 1000) + 250))
            : 4200;
          const startedMotion = activeMotion;
          motionEndTimer = setTimeout(() => {
            if (activeMotion === startedMotion) finishActiveMotion(true);
          }, durationMs);
        }
        return started;
      } catch {}
      return false;
    }

    function toggleItem(category, id) {
      const itemsById = buildItemMap();
      const item = itemsById.get(id);
      if (!item) return { accessories: [...activeAccessories], scenes: [...activeScenes] };
      const targetSet = category === 'scene' ? activeScenes : activeAccessories;
      if (targetSet.has(id)) {
        targetSet.delete(id);
      } else {
        if (item.slot) {
          for (const existingId of [...targetSet]) {
            const existing = itemsById.get(existingId);
            if (existing?.slot && existing.slot === item.slot) targetSet.delete(existingId);
          }
        }
        targetSet.add(id);
      }
      applyCompositeParams();
      return { accessories: [...activeAccessories], scenes: [...activeScenes] };
    }

    function clearCategory(category) {
      if (category === 'scene') activeScenes.clear();
      else if (category === 'accessory') activeAccessories.clear();
      else {
        activeScenes.clear();
        activeAccessories.clear();
      }
      applyCompositeParams();
      return { accessories: [...activeAccessories], scenes: [...activeScenes] };
    }

    function applyMood(mood) {
      if (!instance || destroyed) return;
      const curPet = latestPet();
      const binding = curPet?.moodBindings?.[mood] || null;
      const items = curPet?.live2dCatalog?.items || [];
      const exprPool = items.filter(it => it.category === 'expression');
      const exprIds = exprPool.length ? exprPool.map(it => it.id) : (instance.getExpressions?.() || []);
      const motions = instance.getMotions?.() || {};

      // 1. Expression (idle clears back to normal face; happy auto-clears after 5s; other active states hold until state changes)
      if (mood === 'working' && currentBehavior.workingAction !== 'auto') {
        return;
      }
      const boundExpr = binding?.expression || '';
      if (boundExpr === '__NONE__') {
        setTempExpression('', { durationMs: 0 });
      } else if (boundExpr) {
        setTempExpression(boundExpr, { durationMs: mood === 'happy' ? 5000 : 0 });
      } else if (mood === 'idle') {
        setTempExpression('', { durationMs: 0 });
      } else {
        const autoExpr = matchLive2dExpression(exprIds, mood);
        setTempExpression(autoExpr, { durationMs: mood === 'happy' ? 5000 : 0 });
      }

      // 2. Motion / one-shot action
      const selectedMotion = getLive2dMotion?.(mood);
      const boundMotion = selectedMotion || binding?.motion || '';
      if (boundMotion === '__NONE__') {
        // Explicitly disabled
      } else if (boundMotion.startsWith('exp:')) {
        triggerAction({ type: 'exp', id: boundMotion.slice(4), durationMs: 3600 });
      } else if (boundMotion) {
        triggerAction({ type: 'motion', file: boundMotion, repeat: Boolean(selectedMotion) });
      } else if (mood !== 'idle') {
        const matched = matchLive2dMotionFile(motions, mood);
        if (matched?.file) triggerAction({ type: 'motion', file: matched.file });
      } else if (activeMotion) {
        finishActiveMotion(true);
      }
    }

    function detachNativePointerListeners() {
      const st = instance?._state;
      if (!st) return;
      if (st.l2d6Model) {
        try { st.l2d6Model.releaseEventListener?.(); } catch {}
      }
      if (st.l2d2Model && st.l2d2Model._boundMouseEvent) {
        const m = st.l2d2Model;
        try {
          document.removeEventListener('mousemove', m._boundMouseEvent, false);
          document.removeEventListener('mouseout', m._boundMouseEvent, false);
          m.canvas?.removeEventListener('click', m._boundMouseEvent, false);
          m.canvas?.removeEventListener('contextmenu', m._boundMouseEvent, false);
        } catch {}
      }
    }

    function updatePointerTracking(clientX, clientY, retries = 2) {
      cancelAnimationFrame(pendingGazeRaf);
      pendingGazeRaf = 0;
      if (!instance || destroyed || host.hidden || !Number.isFinite(clientX) || !Number.isFinite(clientY)) return;
      const st = instance._state;
      if (!st) return;
      // After display:none, l2d restores the drawing buffer one frame after
      // ResizeObserver. A zero dimension leaves Cubism's gaze stuck at NaN.
      const target = instance.getCanvas?.() || canvas;
      const rect = target.getBoundingClientRect();
      if (!target.width || !target.height || !rect.width || !rect.height) {
        if (retries > 0) {
          pendingGazeRaf = requestAnimationFrame(() => updatePointerTracking(clientX, clientY, retries - 1));
        }
        return;
      }
      const fakeEvt = { clientX, clientY };
      if (st.l2d6Model) {
        try { st.l2d6Model.onMouseMove?.(fakeEvt); } catch {}
      } else if (st.l2d2Model) {
        try { st.l2d2Model.followPointer?.(fakeEvt); } catch {}
      }
    }

    function resetPointerTracking() {
      cancelAnimationFrame(pendingGazeRaf);
      pendingGazeRaf = 0;
      if (!instance || destroyed) return;
      const st = instance._state;
      if (!st) return;
      if (st.l2d6Model) {
        try { st.l2d6Model.onMouseEnd?.(); } catch {}
      } else if (st.l2d2Model) {
        try { st.l2d2Model.lookFront?.(); } catch {}
      }
    }

    function pickRandomExpression(withBubble = true) {
      const curPet = latestPet();
      const items = curPet?.live2dCatalog?.items || [];
      const exprs = items.filter(it => it.category === 'expression');
      if (!exprs.length) return '';
      const hit = exprs[Math.floor(Math.random() * exprs.length)];
      setTempExpression(hit.id, { durationMs: 3800, withBubble });
      return hit.label || hit.id;
    }

    function pickRandomAction() {
      if (!instance) return '';
      try {
        const curPet = latestPet();
        const items = curPet?.live2dCatalog?.items || [];
        const actionItems = items.filter(it => it.category === 'action');
        const motionsMap = instance.getMotions?.() || {};
        const nonIdleMotions = Object.entries(motionsMap)
          .filter(([g]) => !/^idle$/i.test(g))
          .flatMap(([, files]) => files);
        if (actionItems.length && (!nonIdleMotions.length || Math.random() < 0.5)) {
          const act = actionItems[Math.floor(Math.random() * actionItems.length)];
          triggerAction({ type: 'exp', id: act.id, durationMs: 3600 });
          return act.label || act.id;
        }
        if (nonIdleMotions.length) {
          const mf = nonIdleMotions[Math.floor(Math.random() * nonIdleMotions.length)];
          triggerAction({ type: 'motion', file: mf });
          return mf.split('/').pop().replace(/\.motion3\.json$|\.mtn$/i, '');
        }
      } catch {}
      return '';
    }

    function visible() {
      return !destroyed && seq === renderSeq && !host.hidden && !document.hidden &&
        canvas.clientWidth > 0 && canvas.clientHeight > 0;
    }

    function failed(message) {
      if (destroyed || seq !== renderSeq || ctrl.failed) return;
      clearTimeout(loadTimer);
      ctrl.failed = true;
      loadingBadge.textContent = attempt < 2 ? '正在重新加载 Live2D…' : message;
      if (!loadingBadge.isConnected) stage.append(loadingBadge);
      resume();
    }

    function watchLoad() {
      clearTimeout(loadTimer);
      if (!destroyed && !didLoad && !ctrl.failed) {
        // A missing texture may leave load() pending forever. Allow slow
        // downloads as long as Cubism still reports progress.
        loadTimer = setTimeout(() => failed('Live2D 加载超时'), 20000);
      }
    }

    function resume() {
      if (!visible()) return;
      if (ctrl.failed) {
        if (attempt < 2 && !retryTimer) {
          retryTimer = setTimeout(() => {
            retryTimer = undefined;
            if (visible() && ctrl.failed) renderAvatar(attempt + 1);
          }, attempt ? 3000 : 800);
        }
      } else if (!started) {
        started = true;
        watchLoad();
        void start().catch(error => failed(error?.message ? 'Live2D：' + error.message.slice(0, 18) : 'Live2D 加载失败'));
      } else if (didLoad && (!canvas.width || !canvas.height)) {
        const { width, height } = getPetDimensions();
        ctrl.resize(width, height);
      }
    }

    const ctrl = {
      resume,
      petId: pet.id,
      entry: pet.live2dEntry,
      scale: pet.scale || 1,
      triggerMood: mood => { if (didLoad) applyMood(mood); },
      tap: () => pickRandomExpression(false),
      randomExpression: (withBubble = true) => pickRandomExpression(withBubble),
      randomAction: () => pickRandomAction(),
      updatePointerTracking,
      resetPointerTracking,
      setExpression: (id, opts) => setTempExpression(id, opts || { durationMs: 3800, withBubble: true }),
      playMotion: (file, group) => triggerAction({ type: 'motion', file, group }),
      triggerAction,
      resetToIdle,
      toggleItem,
      clearCategory,
      getLiveState: () => ({
        mood: currentMood,
        tempExpression,
        tempAction,
        accessories: [...activeAccessories],
        scenes: [...activeScenes]
      }),
      syncSavedToggles: saved => {
        if (!saved) return;
        activeAccessories = new Set(saved.accessories || []);
        activeScenes = new Set(saved.scenes || []);
        applyCompositeParams();
      },
      randomInteract: () => {
        if (!instance) return null;
        try {
          const exprLabel = pickRandomExpression(true);
          const actLabel = pickRandomAction();
          return { expression: exprLabel, motion: actLabel };
        } catch { return null; }
      },
      getRuntimeCatalog: () => {
        if (!instance) return null;
        try {
          const expressions = instance.getExpressions?.() || [];
          const motionsMap = instance.getMotions?.() || {};
          const motions = [];
          for (const [group, files] of Object.entries(motionsMap)) {
            if (!Array.isArray(files)) continue;
            for (const file of files) {
              const clean = String(file);
              const label = clean.split('/').pop().replace(/\.motion3\.json$|\.mtn$/i, '') || clean;
              motions.push({ group, file: clean, label, isIdle: /^idle$/i.test(group) || /^idle/i.test(label) });
            }
          }
          return { expressions, motions };
        } catch { return null; }
      },
      resize: (w, h) => {
        if (destroyed) return;
        const c = instance?.getCanvas?.() || canvas;
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        c.style.width = w + 'px';
        c.style.height = h + 'px';
        // Assigning an unchanged drawing-buffer size still clears WebGL.
        const width = Math.round(w * ratio), height = Math.round(h * ratio);
        if (c.width !== width) c.width = width;
        if (c.height !== height) c.height = height;
        if (didLoad && visible()) {
          try { instance?.resize?.(); } catch {}
        }
      },
      destroy() {
        destroyed = true;
        clearTimeout(loadTimer);
        clearTimeout(retryTimer);
        resizeObserver?.disconnect();
        clearTimeout(tempExprTimer);
        clearTimeout(tempActionTimer);
        clearTimeout(motionEndTimer);
        cancelAnimationFrame(releaseRaf1);
        cancelAnimationFrame(releaseRaf2);
        cancelAnimationFrame(pendingGazeRaf);
        try { instance?.destroy?.(); } catch {}
        instance = null;
      }
    };
    live2dController = ctrl;
    canvas.addEventListener('webglcontextlost', () => failed('Live2D 画布已失效'));
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(resume);
      resizeObserver.observe(canvas);
    }
    requestAnimationFrame(resume);

    async function start() {
      const mod = await loadL2dModule();
      if (destroyed || seq !== renderSeq) return;
      const initFn = mod.init || mod.default?.init;
      if (typeof initFn !== 'function') throw new Error('Live2D 运行时初始化失败');
      await new Promise(resolve => requestAnimationFrame(resolve));
      if (!visible() || ctrl.failed) {
        clearTimeout(loadTimer);
        started = false;
        return;
      }
      instance = initFn(canvas);
      if (!instance) throw new Error('Live2D 画布初始化失败');
      instance.on?.('loadstart', detachNativePointerListeners);
      instance.on?.('loadprogress', watchLoad);
      instance.on?.('motionend', group => {
        if (!destroyed && activeMotion && group && (activeMotion.repeat || !/^idle$/i.test(group))) {
          finishActiveMotion(true);
        }
      });
      instance.on?.('loaded', () => {
        if (destroyed || seq !== renderSeq || didLoad) return;
        clearTimeout(loadTimer);
        clearTimeout(retryTimer);
        retryTimer = undefined;
        didLoad = true;
        attempt = 0;
        ctrl.failed = false;
        resume();
        loadingBadge.remove();
        detachNativePointerListeners();
        paramMeta = new Map((instance.getParams?.() || []).map(p => [p.id, { default: p.default, min: p.min, max: p.max }]));
        applyCompositeParams();
        applyMood(currentMood);
        resetPointerTracking();
        onLive2dReady?.(pet.id);
      });
      const entryUrl = new URL(pet.live2dEntry, location.origin).href;
      await instance.load({
        path: entryUrl,
        scale: pet.scale || 1,
        position: [0, 0],
        volume: 0,
        logLevel: 'warn'
      });
      if (!destroyed && seq === renderSeq) {
        detachNativePointerListeners();
        if (!didLoad) failed('Live2D 模型解析失败');
      }
    }
  }

  function renderAvatar(attempt = 0) {
    const seq = ++renderSeq;
    teardownDynamicRenderers();
    const custom = findCustomPet(currentSkin);
    const isLive2d = Boolean(custom && custom.kind === 'live2d' && custom.live2dEntry);
    const isSprite = Boolean(custom && custom.kind === 'spritesheet');
    host.classList.toggle('is-custom', Boolean(custom && !isLive2d));
    host.classList.toggle('is-live2d', isLive2d);
    const { width, height } = getPetDimensions();
    host.style.setProperty('--pet-w', width + 'px');
    host.style.setProperty('--pet-h', height + 'px');
    host.style.width = width + 'px';
    host.style.height = height + 'px';
    avatar.style.width = width + 'px';
    avatar.style.height = height + 'px';

    const actor = seatedSkin(currentSkin);
    host.classList.toggle('is-seated', Boolean(actor));
    if (actor) {
      const canvas = element('canvas', '', 'pet-seated-canvas');
      canvas.setAttribute('aria-label', actor.name);
      avatar.replaceChildren(canvas);
      import('./pet-seated.js').then(async ({ mountSeatedPet }) => {
        if (renderSeq !== seq) return;
        const handle = await mountSeatedPet(canvas, actor.id, () => {
          const right = host.dataset.side !== 'left';
          const tracking = pointerInsideRadius && Date.now() - lastMouseInsideAt < 3500;
          return {
            typing: typingActive, ratio: right ? typingRatio : 1 - typingRatio, mood: currentMood,
            right, follow: currentBehavior.gazeFollowContext,
            pointer: tracking ? seatedPointer : null
          };
        });
        if (seq === renderSeq) seatedRunner = handle;
        else handle?.stop();
      }).catch(() => {
        if (seq !== renderSeq) return;
        const still = element('img', '', 'pet-custom-img');
        still.src = './pet-' + actor.id + '-1.webp';
        still.alt = actor.name;
        avatar.replaceChildren(still);
      });
    } else if (isLive2d) {
      mountLive2d(custom, seq, attempt);
    } else if (isSprite) {
      const url = resolveCustomAssetUrl(custom, currentMood);
      const cfg = custom.spriteConfig?.states?.[currentMood] || custom.spriteConfig || { cols: 4, rows: 1, frames: 4, fps: 8 };
      avatar.replaceChildren();
      const stage = element('div', '', 'pet-custom-stage');
      const canvas = document.createElement('canvas');
      canvas.className = 'pet-sprite-canvas';
      stage.append(canvas);
      const fx = document.createElement('div');
      fx.className = 'pet-custom-fx';
      fx.innerHTML = customPetOverlaySvg();
      avatar.append(stage, fx);
      if (url) spriteRunner = startSpriteSheet(canvas, url, cfg, custom.scale || 1);
    } else if (custom) {
      const url = resolveCustomAssetUrl(custom, currentMood);
      avatar.replaceChildren();
      const stage = element('div', '', 'pet-custom-stage');
      const img = document.createElement('img');
      img.className = 'pet-custom-img';
      img.alt = custom.name || '自定义桌宠';
      img.draggable = false;
      img.src = url;
      if (custom.scale && custom.scale !== 1) {
        img.style.transform = `scale(${custom.scale})`;
      }
      customImgEl = img;
      stage.append(img);
      const fx = document.createElement('div');
      fx.className = 'pet-custom-fx';
      fx.innerHTML = customPetOverlaySvg();
      avatar.append(stage, fx);
    } else {
      avatar.innerHTML = renderBuiltinPetSvg(currentSkin);
    }
    requestAnimationFrame(positionPet);
  }

  function showBubble(text, ms = 3500) {
    clearTimeout(bubbleTimer);
    if (!text) {
      bubble.hidden = true;
      return;
    }
    bubble.textContent = text;
    bubble.hidden = false;
    if (ms > 0) {
      bubbleTimer = setTimeout(() => { bubble.hidden = true; }, ms);
    }
  }

  function scheduleSleep() {
    clearTimeout(sleepTimer);
    if (currentMood === 'idle') {
      sleepTimer = setTimeout(() => {
        if (currentMood === 'idle') {
          currentMood = 'sleeping';
          host.dataset.state = 'sleeping';
          syncCustomMoodVisual();
        }
      }, 45_000);
    }
  }

  function syncCustomMoodVisual() {
    seatedRunner?.refresh();
    const custom = findCustomPet(currentSkin);
    if (!custom) return;
    if (custom.kind === 'live2d') {
      live2dController?.triggerMood(currentMood);
      return;
    }
    if (custom.kind === 'spritesheet') {
      const nextUrl = resolveCustomAssetUrl(custom, currentMood);
      if (nextUrl && spriteRunner?.url !== nextUrl) {
        const canvas = avatar.querySelector('.pet-sprite-canvas');
        if (canvas) {
          spriteRunner?.stop();
          const cfg = custom.spriteConfig?.states?.[currentMood] || custom.spriteConfig;
          spriteRunner = startSpriteSheet(canvas, nextUrl, cfg, custom.scale || 1);
        }
      }
      return;
    }
    if (customImgEl) {
      const nextUrl = resolveCustomAssetUrl(custom, currentMood);
      if (nextUrl && customImgEl.getAttribute('src') !== nextUrl) {
        customImgEl.src = nextUrl;
      }
    }
  }

  function setMood(mood, caption = '') {
    clearTimeout(happyTimer);
    clearTimeout(sleepTimer);
    const prevMood = currentMood;
    currentMood = mood;
    host.dataset.state = mood;
    syncCustomMoodVisual();
    if (mood === 'working' && prevMood !== 'working' && currentBehavior.workingAction !== 'auto') {
      const now = Date.now();
      if (now - lastWorkingTriggerAt > 2500) {
        lastWorkingTriggerAt = now;
        runInteractionAction(currentBehavior.workingAction, currentBehavior.workingTarget, 'working');
      }
    }
    if (caption) showBubble(caption, mood === 'waiting' ? 0 : 4000);
    else if (mood === 'idle' || mood === 'sleeping') bubble.hidden = true;
    if (mood === 'happy') {
      happyTimer = setTimeout(() => {
        if (currentMood === 'happy') setMood('idle');
      }, 5500);
    } else if (mood === 'idle') {
      scheduleSleep();
    }
    refreshContextGaze();
    if ((mood === 'working' || mood === 'waiting') && currentBehavior.roamMode === 'smart') {
      stepRoam(mood);
    }
  }

  // Radius-limited mouse tracking + context-aware gaze (composer when typing, transcript when working)
  let gazeRaf = 0;
  let lastPtr = null;
  let l2dTrackingActive = false;
  let pointerInsideRadius = false;
  let lastMouseInsideAt = 0;
  let typingActive = false;
  let typingRatio = 0.5;
  let typingClearTimer = null;
  let lastTypingTriggerAt = 0;
  let lastWorkingTriggerAt = 0;

  function activeComposerEl() {
    return (typeof getComposerEl === 'function' ? getComposerEl() : null) || anchorEl || document.getElementById('composer');
  }

  function activeTranscriptEl() {
    return (typeof getTranscriptEl === 'function' ? getTranscriptEl() : null) || document.getElementById('transcript');
  }

  function lastMessageRectOf(transcriptEl) {
    if (!transcriptEl) return null;
    const container = transcriptEl.querySelector('#messages, #chatgpt-messages') || transcriptEl;
    const children = container.children;
    for (let i = children.length - 1; i >= 0; i--) {
      const r = children[i]?.getBoundingClientRect?.();
      if (r && r.width > 16 && r.height > 12) return r;
    }
    return null;
  }

  function applyGazeToPoint(tx, ty) {
    if (host.hidden) return;
    if (host.classList.contains('is-live2d')) {
      live2dController?.updatePointerTracking?.(tx, ty);
      l2dTrackingActive = true;
      return;
    }
    if (host.classList.contains('is-custom')) return;
    const rect = host.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = tx - cx;
    const dy = ty - cy;
    const dist = Math.hypot(dx, dy) || 1;
    const strength = Math.min(1, dist / 160);
    const lx = ((dx / dist) * 1.9 * strength).toFixed(2);
    const ly = ((dy / dist) * 1.5 * strength).toFixed(2);
    host.style.setProperty('--pet-look-x', lx + 'px');
    host.style.setProperty('--pet-look-y', ly + 'px');
  }

  function resetAllGaze() {
    host.style.setProperty('--pet-look-x', '0px');
    host.style.setProperty('--pet-look-y', '0px');
    if (l2dTrackingActive || live2dController) {
      live2dController?.resetPointerTracking?.();
      l2dTrackingActive = false;
    }
  }

  function currentContextState() {
    if (typingActive) return 'typing';
    if (currentMood === 'working') return 'working';
    if (currentMood === 'waiting') return 'waiting';
    return 'idle';
  }

  function refreshContextGaze(forcedMode = '') {
    if (host.hidden) return;
    const mouseOwnsGaze = pointerInsideRadius && (Date.now() - lastMouseInsideAt < 3500);
    if (mouseOwnsGaze) return;
    if (!currentBehavior.gazeFollowContext) {
      resetAllGaze();
      return;
    }
    const mode = forcedMode || currentContextState();
    if (mode !== 'typing' && mode !== 'working' && mode !== 'waiting') {
      resetAllGaze();
      return;
    }
    const compEl = mode === 'typing' ? activeComposerEl() : null;
    const transEl = mode === 'typing' ? null : activeTranscriptEl();
    const pt = computeContextGazePoint({
      mode,
      composerRect: compEl?.getBoundingClientRect?.() || null,
      transcriptRect: transEl?.getBoundingClientRect?.() || null,
      lastMessageRect: lastMessageRectOf(transEl),
      typingRatio,
      viewportHeight: window.innerHeight || 800
    });
    if (pt) applyGazeToPoint(pt.x, pt.y);
    else resetAllGaze();
  }

  window.addEventListener('pointermove', event => {
    if (host.hidden || event.pointerType === 'touch') return;
    lastPtr = { x: event.clientX, y: event.clientY };
    if (gazeRaf) return;
    gazeRaf = requestAnimationFrame(() => {
      gazeRaf = 0;
      if (!lastPtr || host.hidden) return;
      const radius = currentBehavior.trackRadius;
      const rect = host.getBoundingClientRect();
      const inside = isPointerInTrackRadius(lastPtr.x, lastPtr.y, rect, radius);
      if (inside) {
        pointerInsideRadius = true;
        lastMouseInsideAt = Date.now();
        if (seatedRunner) {
          const direction = host.dataset.side === 'left' ? 1 : -1;
          const x = (lastPtr.x - rect.left - rect.width / 2) / Math.max(rect.width, 1);
          const y = (lastPtr.y - rect.top) / Math.max(rect.height, 1);
          seatedPointer = { x: Math.tanh(x * direction), y: .42 + .47 * Math.tanh(y - .32) };
          seatedRunner.refresh();
        }
        applyGazeToPoint(lastPtr.x, lastPtr.y);
      } else {
        const wasInside = pointerInsideRadius;
        pointerInsideRadius = false;
        if (wasInside || l2dTrackingActive) {
          refreshContextGaze();
        }
      }
    });
  }, { passive: true });
  document.addEventListener('mouseleave', () => {
    pointerInsideRadius = false;
    refreshContextGaze();
  });
  window.addEventListener('blur', () => {
    pointerInsideRadius = false;
    resetAllGaze();
  });

  // Docking to composer top-right by default, with full free drag, keyboard tracking & autonomous roaming support.
  let customPos = null;
  try {
    const saved = JSON.parse(localStorage.getItem('morai:pet-pos-v2') || 'null');
    if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) customPos = saved;
  } catch {}
  let pos = { x: 0, y: 0 };
  let roamAnchorPos = null;
  let roamTimer = null;
  let roamSettleTimer = null;
  let roamMidTimer = null;
  let roamArriveTimer = null;
  let roamRaf = 0;
  let roamAnimating = false;
  let roamPausedUntil = 0;
  let layoutSyncRaf = 0;
  let layoutSettleTimers = [];

  function getViewportMetrics() {
    const vv = window.visualViewport;
    return {
      width: Math.round(vv?.width || window.innerWidth || 390),
      height: Math.round(vv?.height || window.innerHeight || 800),
      offsetTop: Math.round(vv?.offsetTop || 0),
      offsetLeft: Math.round(vv?.offsetLeft || 0)
    };
  }

  function snapshotAnchoredPosition(x, y) {
    const { width, height } = getPetDimensions();
    const vp = getViewportMetrics();
    const compRect = activeComposerEl()?.getBoundingClientRect?.();
    const hasComp = Boolean(compRect && compRect.width > 40 && compRect.height > 16 && compRect.bottom > 0);
    const composerDy = hasComp ? Math.round(y - compRect.top) : null;
    const fromBottom = Math.round(vp.offsetTop + vp.height - y - height);
    const fromRight = Math.round(vp.offsetLeft + vp.width - x - width);
    const alignRight = x + width / 2 >= vp.offsetLeft + vp.width / 2;
    let anchor = 'top';
    if (composerDy !== null && y + height >= compRect.top - 110) {
      anchor = 'composer';
    } else if (y + height / 2 >= vp.offsetTop + vp.height * 0.5) {
      anchor = 'bottom';
    }
    return { x: Math.round(x), y: Math.round(y), anchor, composerDy, fromBottom, fromRight, alignRight };
  }

  function resolveAnchoredPosition(saved) {
    const { width, height } = getPetDimensions();
    const vp = getViewportMetrics();
    const compRect = activeComposerEl()?.getBoundingClientRect?.();
    const hasComp = Boolean(compRect && compRect.width > 40 && compRect.height > 16 && compRect.bottom > 0);
    const x = saved.alignRight && Number.isFinite(saved.fromRight)
      ? vp.offsetLeft + vp.width - width - saved.fromRight
      : saved.x;
    let y = saved.y;
    if (saved.anchor === 'composer' && hasComp && Number.isFinite(saved.composerDy)) {
      y = compRect.top + saved.composerDy;
    } else if ((saved.anchor === 'bottom' || saved.anchor === 'composer') && Number.isFinite(saved.fromBottom)) {
      y = vp.offsetTop + vp.height - height - saved.fromBottom;
    }
    return { x, y };
  }

  function reserveSeat(target = null, height = 0) {
    if (seatedComposer !== target) {
      seatedComposer?.classList.remove('has-seated-pet');
      seatedComposer?.style.removeProperty('--pet-seat-gap');
      seatedComposer?.closest('.dock-inner')?.style.removeProperty('--pet-tools-gap');
      seatedComposer = target;
    }
    if (!target) return;
    // Leave room for swinging shoes above the first line, even on compact keyboards.
    const gap = Math.max(0, Math.ceil(height * .25) - 8) + 'px';
    const dock = target.closest('.dock-inner');
    // The toolbar follows page zoom, while the floating canvas uses viewport pixels.
    const zoom = dock?.offsetWidth ? dock.getBoundingClientRect().width / dock.offsetWidth : 1;
    const toolsGap = Math.ceil((height + 7) / (zoom || 1)) + 'px';
    if (dock && dock.style.getPropertyValue('--pet-tools-gap') !== toolsGap) {
      dock.style.setProperty('--pet-tools-gap', toolsGap);
    }
    if (target.style.getPropertyValue('--pet-seat-gap') !== gap) {
      target.style.setProperty('--pet-seat-gap', gap);
      target.classList.add('has-seated-pet');
    }
  }

  function applyClamped(x, y, seat = null) {
    const { width, height } = getPetDimensions();
    reserveSeat(host.hidden ? null : seat, height);
    const vp = getViewportMetrics();
    const minX = vp.offsetLeft + 8;
    const maxX = Math.max(minX, vp.offsetLeft + vp.width - width - 8);
    const minY = vp.offsetTop + 52;
    const maxY = Math.max(minY, vp.offsetTop + vp.height - height - 8);
    const cx = Math.max(minX, Math.min(maxX, x));
    const cy = Math.max(minY, Math.min(maxY, y));
    pos = { x: cx, y: cy };
    host.style.left = cx + 'px';
    host.style.top = cy + 'px';
    host.dataset.side = cx + width / 2 < vp.offsetLeft + vp.width / 2 ? 'left' : 'right';
    host.dataset.vside = cy - vp.offsetTop < 185 ? 'top' : 'bottom';
  }

  function placeAboveComposer(target, rect, width, height) {
    if (seatedSkin(currentSkin)) {
      applyClamped(rect.right - width - 7, rect.top - height * 0.715, target);
      return;
    }
    const tools = target.closest('.dock-inner')?.querySelector('.quick-tools')?.getBoundingClientRect();
    const bottom = tools?.height ? tools.top - 4 : rect.top + 14;
    applyClamped(rect.right - width - 10, bottom - height);
  }

  function positionPet() {
    if (dragging || roamAnimating) return;
    if (currentBehavior.roamMode !== 'off') {
      if (roamAnchorPos) {
        const pt = resolveAnchoredPosition(roamAnchorPos);
        applyClamped(pt.x, pt.y);
        return;
      }
      const { width, height } = getPetDimensions();
      const vp = getViewportMetrics();
      const target = activeComposerEl();
      const rect = target?.getBoundingClientRect?.();
      if (rect && rect.width > 40 && rect.height > 20 && rect.bottom > 0) {
        placeAboveComposer(target, rect, width, height);
      } else {
        applyClamped(vp.offsetLeft + vp.width - width - 18, Math.max(vp.offsetTop + 80, vp.offsetTop + vp.height - height - 150));
      }
      return;
    }
    if (customPos) {
      // Upgrade legacy { x, y } saved positions on the fly if positioned near bottom/composer
      if (!customPos.anchor) {
        customPos = snapshotAnchoredPosition(customPos.x, customPos.y);
        try { localStorage.setItem('morai:pet-pos-v2', JSON.stringify(customPos)); } catch {}
      }
      const pt = resolveAnchoredPosition(customPos);
      applyClamped(pt.x, pt.y);
      return;
    }
    const { width, height } = getPetDimensions();
    const vp = getViewportMetrics();
    const target = activeComposerEl();
    const rect = target?.getBoundingClientRect?.();
    if (rect && rect.width > 40 && rect.height > 20 && rect.bottom > 0) {
      placeAboveComposer(target, rect, width, height);
    } else {
      applyClamped(vp.offsetLeft + vp.width - width - 18, Math.max(vp.offsetTop + 80, vp.offsetTop + vp.height - height - 150));
    }
  }

  function scheduleLayoutSync({ settle = false } = {}) {
    if (layoutSyncRaf) cancelAnimationFrame(layoutSyncRaf);
    layoutSyncRaf = requestAnimationFrame(() => {
      layoutSyncRaf = 0;
      if (host.hidden || dragging) return;
      positionPet();
      live2dController?.resume();
      refreshContextGaze();
      if (!menu.hidden) positionMenu();
    });
    if (settle) {
      for (const tid of layoutSettleTimers) clearTimeout(tid);
      layoutSettleTimers = [100, 260, 460].map(delayMs => setTimeout(() => {
        if (host.hidden || dragging) return;
        positionPet();
        refreshContextGaze();
        if (!menu.hidden) positionMenu();
      }, delayMs));
    }
  }

  function resetRoamVisualVars() {
    host.classList.remove('is-roaming');
    delete host.dataset.roamDir;
    delete host.dataset.roamExpr;
    host.style.setProperty('--pet-walk-y', '0px');
    host.style.setProperty('--pet-walk-tilt', '0deg');
  }

  function cancelRoamWalk() {
    if (roamRaf) {
      cancelAnimationFrame(roamRaf);
      roamRaf = 0;
    }
    clearTimeout(roamMidTimer);
    roamMidTimer = null;
    clearTimeout(roamSettleTimer);
    roamSettleTimer = null;
    clearTimeout(roamArriveTimer);
    roamArriveTimer = null;
    host.classList.remove('is-roam-arrived');
    if (roamAnimating) {
      roamAnimating = false;
      roamAnchorPos = snapshotAnchoredPosition(pos.x, pos.y);
    }
    resetRoamVisualVars();
  }

  function canShowRoamBubble() {
    if (host.hidden || !menu.hidden) return false;
    if (currentMood === 'waiting' || currentMood === 'error') return false;
    return bubble.hidden;
  }

  function triggerRoamFlair(phase, { durationMs = 3000, bubbledAlready = false } = {}) {
    if (host.hidden || dragging || !menu.hidden) return false;
    const isLive2d = host.classList.contains('is-live2d');
    let showedBubble = false;

    if (phase === 'start') {
      if (isLive2d) {
        const roll = Math.random();
        if (roll < 0.45) {
          live2dController?.randomExpression?.(false);
        } else if (roll < 0.78) {
          live2dController?.randomAction?.();
        } else {
          live2dController?.randomExpression?.(false);
          live2dController?.randomAction?.();
        }
      } else {
        const exprs = ['happy', 'curious', 'breezy'];
        host.dataset.roamExpr = exprs[Math.floor(Math.random() * exprs.length)];
      }
      if (!bubbledAlready && canShowRoamBubble() && Math.random() < 0.24) {
        const line = ROAM_START_BUBBLES[Math.floor(Math.random() * ROAM_START_BUBBLES.length)];
        showBubble(line, Math.min(2800, Math.max(1800, durationMs - 200)));
        showedBubble = true;
      }
    } else if (phase === 'mid') {
      if (isLive2d) {
        if (Math.random() < 0.5) live2dController?.randomExpression?.(false);
        else live2dController?.randomAction?.();
      } else {
        host.dataset.roamExpr = host.dataset.roamExpr === 'happy' ? 'curious' : 'happy';
      }
    } else if (phase === 'arrive') {
      if (isLive2d && Math.random() < 0.36) {
        if (Math.random() < 0.6) live2dController?.randomExpression?.(false);
        else live2dController?.randomAction?.();
      }
      if (!bubbledAlready && canShowRoamBubble() && Math.random() < 0.28) {
        const line = ROAM_ARRIVE_BUBBLES[Math.floor(Math.random() * ROAM_ARRIVE_BUBBLES.length)];
        showBubble(line, 2400);
        showedBubble = true;
      }
    }
    return showedBubble;
  }

  function startRoamWalk(dest) {
    cancelRoamWalk();
    const startX = pos.x;
    const startY = pos.y;
    const dx = dest.x - startX;
    const dy = dest.y - startY;
    const dist = Math.hypot(dx, dy);
    if (dist < 18) {
      roamAnchorPos = snapshotAnchoredPosition(pos.x, pos.y);
      scheduleRoam(false);
      return;
    }

    const durationMs = computeRoamDurationMs(dist);
    const dir = dx < -6 ? 'left' : dx > 6 ? 'right' : (host.dataset.side === 'left' ? 'right' : 'left');
    const { width, height } = getPetDimensions();
    const destCenterX = dest.x + width / 2;
    const destCenterY = dest.y + height * 0.45;
    const arcAmp = Math.min(18, Math.max(4, dist * 0.035));
    const stepFreq = 4.6 + Math.random() * 1.4; // gentle footsteps per second
    const bobAmp = host.classList.contains('is-live2d') ? 4.2 : 5.6;
    const tiltBase = host.classList.contains('is-live2d') ? 2.4 : 3.8;

    roamAnimating = true;
    host.classList.add('is-roaming');
    host.dataset.roamDir = dir;
    applyGazeToPoint(destCenterX, destCenterY);

    let bubbled = triggerRoamFlair('start', { durationMs, bubbledAlready: false });
    if (durationMs >= 3800 && Math.random() < 0.48) {
      roamMidTimer = setTimeout(() => {
        roamMidTimer = null;
        if (roamAnimating) triggerRoamFlair('mid', { durationMs, bubbledAlready: bubbled });
      }, Math.round(durationMs * (0.42 + Math.random() * 0.16)));
    }

    const startedAt = performance.now();
    let lastGazeAt = startedAt;

    const tick = now => {
      if (!roamAnimating || host.hidden || dragging || !menu.hidden || currentBehavior.roamMode === 'off') {
        cancelRoamWalk();
        if (currentBehavior.roamMode !== 'off') scheduleRoam(false);
        return;
      }
      const elapsed = Math.max(0, now - startedAt);
      const t = Math.min(1, elapsed / durationMs);
      // Smooth easeInOutSine: gentle start -> steady leisurely stroll -> gentle stop
      const ease = 0.5 - 0.5 * Math.cos(Math.PI * t);
      const envelope = Math.sin(Math.PI * t);
      const elapsedSec = elapsed / 1000;

      const curX = startX + dx * ease;
      const curY = startY + dy * ease - envelope * arcAmp;
      applyClamped(curX, curY);

      const bobY = -Math.abs(Math.sin(elapsedSec * stepFreq)) * bobAmp * envelope;
      const sway = Math.sin(elapsedSec * stepFreq) * 1.8;
      const tilt = ((dir === 'left' ? -1 : 1) * tiltBase + sway) * envelope;
      host.style.setProperty('--pet-walk-y', bobY.toFixed(2) + 'px');
      host.style.setProperty('--pet-walk-tilt', tilt.toFixed(2) + 'deg');

      if (now - lastGazeAt >= 180) {
        lastGazeAt = now;
        if (!pointerInsideRadius) applyGazeToPoint(destCenterX, destCenterY);
      }

      if (t < 1) {
        roamRaf = requestAnimationFrame(tick);
        return;
      }

      // Arrived cleanly
      roamRaf = 0;
      roamAnimating = false;
      clearTimeout(roamMidTimer);
      roamMidTimer = null;
      applyClamped(dest.x, dest.y);
      roamAnchorPos = snapshotAnchoredPosition(pos.x, pos.y);
      resetRoamVisualVars();

      host.classList.add('is-roam-arrived');
      clearTimeout(roamArriveTimer);
      roamArriveTimer = setTimeout(() => {
        roamArriveTimer = null;
        host.classList.remove('is-roam-arrived');
      }, 480);

      triggerRoamFlair('arrive', { durationMs, bubbledAlready: bubbled });
      refreshContextGaze();
      scheduleRoam(false);
    };

    roamRaf = requestAnimationFrame(tick);
  }

  function stepRoam(forcedContext = '') {
    clearTimeout(roamTimer);
    roamTimer = null;
    if (currentBehavior.roamMode === 'off') {
      cancelRoamWalk();
      return;
    }
    if (roamAnimating) return;
    const canMove = !host.hidden && !dragging && menu.hidden && Date.now() >= roamPausedUntil;
    if (canMove) {
      const compEl = activeComposerEl();
      const transEl = activeTranscriptEl();
      const dest = computeRoamDestination({
        roamMode: currentBehavior.roamMode,
        contextState: forcedContext || currentContextState(),
        viewport: { width: window.innerWidth || 1280, height: window.innerHeight || 800 },
        petSize: getPetDimensions(),
        composerRect: compEl?.getBoundingClientRect?.() || null,
        transcriptRect: transEl?.getBoundingClientRect?.() || null,
        currentPos: pos
      });
      if (dest) {
        startRoamWalk(dest);
        return;
      }
    }
    scheduleRoam(false);
  }

  function scheduleRoam(immediate = false) {
    clearTimeout(roamTimer);
    roamTimer = null;
    if (currentBehavior.roamMode === 'off') {
      cancelRoamWalk();
      return;
    }
    const waitMs = immediate
      ? Math.round(280 + Math.random() * 420)
      : computeNextRoamDelayMs(currentBehavior.roamIntervalSec);
    roamTimer = setTimeout(() => stepRoam(), waitMs);
  }

  renderAvatar();
  applyOpacityStyles();
  document.addEventListener('visibilitychange', () => live2dController?.resume());
  window.addEventListener('resize', () => scheduleLayoutSync({ settle: true }));
  window.addEventListener('orientationchange', () => scheduleLayoutSync({ settle: true }));
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', () => scheduleLayoutSync({ settle: true }));
    window.visualViewport.addEventListener('scroll', () => scheduleLayoutSync({ settle: false }));
  }
  const onFieldFocusChange = event => {
    const tag = event.target?.tagName;
    if (tag === 'TEXTAREA' || tag === 'INPUT' || event.target?.isContentEditable) {
      scheduleLayoutSync({ settle: true });
    }
  };
  document.addEventListener('focusin', onFieldFocusChange, true);
  document.addEventListener('focusout', onFieldFocusChange, true);
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => {
      scheduleLayoutSync({ settle: false });
    });
    const observed = [
      document.querySelector('.shell'),
      document.getElementById('viewport'),
      document.getElementById('dock'),
      document.getElementById('chatgpt-dock'),
      anchorEl || document.getElementById('composer'),
      document.getElementById('chatgpt-composer')
    ];
    for (const el of new Set(observed.filter(Boolean))) ro.observe(el);
  }
  if (currentBehavior.roamMode !== 'off') scheduleRoam(false);

  function setPetSizeInternal(nextSize, notify = true) {
    if (notify && isSettingLocked('pet-size')) return currentSize;
    const clamped = clampPetSize(nextSize);
    currentSize = clamped;
    applySizeStyles();
    if (!menu.hidden) syncMenuSize?.(currentSize);
    if (notify) onSizeChange?.(clamped);
    return clamped;
  }

  function setPetOpacityInternal(nextOpacity, notify = true) {
    if (notify && isSettingLocked('pet-opacity')) return currentOpacity;
    const clamped = clampPetOpacity(nextOpacity);
    currentOpacity = clamped;
    applyOpacityStyles();
    if (notify) onOpacityChange?.(clamped);
    return clamped;
  }

  function setPetBehaviorInternal(next, { notify = true, previewRing = false } = {}) {
    const prevRadius = currentBehavior.trackRadius;
    const prevRoam = currentBehavior.roamMode;
    currentBehavior = normalizePetBehavior({ ...currentBehavior, ...(next || {}) });
    if (currentBehavior.trackRadius === 0) {
      pointerInsideRadius = false;
      refreshContextGaze();
    }
    if (!currentBehavior.gazeFollowContext && !pointerInsideRadius) {
      resetAllGaze();
    } else if (currentBehavior.gazeFollowContext && !pointerInsideRadius) {
      refreshContextGaze();
    }
    if (previewRing || (next && Object.prototype.hasOwnProperty.call(next, 'trackRadius') && currentBehavior.trackRadius !== prevRadius)) {
      if (currentBehavior.trackRadius > 0) {
        flashTrackRadiusRing(currentBehavior.trackRadius);
      } else {
        flashTrackRadiusRing(0);
      }
    }
    if (currentBehavior.roamMode !== prevRoam || (next && Object.prototype.hasOwnProperty.call(next, 'roamIntervalSec'))) {
      if (currentBehavior.roamMode === 'off') {
        clearTimeout(roamTimer);
        roamTimer = null;
        cancelRoamWalk();
      } else {
        roamPausedUntil = 0;
        if (!roamAnimating) scheduleRoam(currentBehavior.roamMode !== prevRoam);
      }
    }
    if (notify) onBehaviorChange?.({ ...currentBehavior });
    return { ...currentBehavior };
  }

  function closeMenu() {
    if (!menu.hidden && !host.hidden && !roamTimer && currentBehavior.roamMode !== 'off') scheduleRoam();
    menu.hidden = true;
    menuBackdrop.hidden = true;
  }

  function positionMenu() {
    if (menu.hidden) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const isMobile = vw <= 640;
    menu.classList.toggle('is-mobile-sheet', isMobile);
    menuBackdrop.hidden = !isMobile;

    if (isMobile) {
      menu.style.left = '';
      menu.style.right = '';
      menu.style.top = '';
      menu.style.bottom = '';
      menu.style.maxHeight = '';
      return;
    }

    menu.style.right = 'auto';
    menu.style.bottom = 'auto';
    menu.style.maxHeight = `${Math.max(200, vh - 24)}px`;

    const rect = host.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const mw = Math.max(196, menuRect.width || 224);
    const mh = menuRect.height || 360;
    const gap = 8;
    const pad = 12;

    let left = rect.right - mw;
    if (left < pad) left = Math.min(vw - mw - pad, Math.max(pad, rect.left));
    left = Math.max(pad, Math.min(vw - mw - pad, left));

    const spaceAbove = rect.top - gap - pad;
    const spaceBelow = vh - rect.bottom - gap - pad;
    let top;
    let maxH;
    if (spaceAbove >= mh || (spaceAbove >= spaceBelow && spaceAbove >= 220)) {
      maxH = Math.max(180, Math.min(vh - pad * 2, spaceAbove));
      const actualH = Math.min(mh, maxH);
      top = Math.max(pad, rect.top - gap - actualH);
    } else if (spaceBelow >= 220) {
      maxH = Math.max(180, Math.min(vh - pad * 2, spaceBelow));
      top = Math.min(vh - pad - Math.min(mh, maxH), rect.bottom + gap);
    } else {
      // Pet itself is huge (e.g. 300% Live2D) — place neatly beside the pet inside viewport
      maxH = Math.max(200, vh - pad * 2);
      const actualH = Math.min(mh, maxH);
      top = Math.max(pad, Math.min(vh - pad - actualH, rect.top));
      const leftBeside = rect.left - mw - gap;
      const rightBeside = rect.right + gap;
      if (leftBeside >= pad) left = leftBeside;
      else if (rightBeside + mw <= vw - pad) left = rightBeside;
    }

    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
    menu.style.maxHeight = `${Math.round(maxH)}px`;
  }

  function openQuickMenu(forceOpen = false) {
    const shouldOpen = forceOpen ? true : menu.hidden;
    if (!shouldOpen) {
      closeMenu();
      return;
    }
    cancelRoamWalk();
    buildMenu();
    menu.hidden = false;
    positionMenu();
    requestAnimationFrame(positionMenu);
  }

  function runInteractionAction(action, target, source = 'click') {
    const activeCustom = findCustomPet(currentSkin);
    const isActiveLive2d = Boolean(activeCustom && activeCustom.kind === 'live2d');
    if (action === 'none' || action === 'auto') return;
    if (action === 'menu') {
      openQuickMenu(false);
      return;
    }
    if (action === 'show_menu') {
      openQuickMenu(true);
      return;
    }
    if (action === 'menu_and_expr') {
      if (isActiveLive2d) live2dController?.randomExpression?.(false);
      openQuickMenu(false);
      return;
    }
    if (action === 'panel') {
      closeMenu();
      if (isActiveLive2d) onOpenLive2dPanel?.(activeCustom, 'expr');
      else onOpenStudio?.();
      return;
    }
    if (action === 'bubble') {
      const pool = source === 'typing' ? TYPING_BUBBLES
        : source === 'working' ? WORKING_BUBBLES
        : GREETING_BUBBLES;
      const line = pool[Math.floor(Math.random() * pool.length)];
      showBubble(line, 2600);
      return;
    }
    if (action === 'random_expr') {
      if (isActiveLive2d) {
        const lbl = live2dController?.randomExpression?.(true);
        if (!lbl && source === 'click') showBubble('摸摸头~', 2200);
      } else if (source !== 'working') {
        const pool = source === 'typing' ? TYPING_BUBBLES : GREETING_BUBBLES;
        showBubble(pool[Math.floor(Math.random() * pool.length)], 2400);
      }
      return;
    }
    if (action === 'random_action') {
      if (isActiveLive2d) {
        const lbl = live2dController?.randomAction?.();
        if (lbl && source === 'click') showBubble(`动作：${lbl}`, 2200);
        else if (!lbl && source === 'click') showBubble('摸摸头~', 2000);
      } else if (source !== 'working') {
        const pool = source === 'typing' ? TYPING_BUBBLES : GREETING_BUBBLES;
        showBubble(pool[Math.floor(Math.random() * pool.length)], 2400);
      }
      return;
    }
    if (action === 'random_interact') {
      if (isActiveLive2d) {
        const hit = live2dController?.randomInteract?.();
        if (!hit?.expression && hit?.motion && source === 'click') showBubble(`动作：${hit.motion}`, 2200);
        else if (!hit?.expression && source === 'click') showBubble('摸摸头~', 2200);
      } else if (source !== 'working') {
        const pool = source === 'typing' ? TYPING_BUBBLES : GREETING_BUBBLES;
        showBubble(pool[Math.floor(Math.random() * pool.length)], 2400);
      }
      return;
    }
    if (action === 'specific_expr') {
      if (isActiveLive2d && target) {
        live2dController?.setExpression?.(target, { durationMs: source === 'working' ? 4500 : 3800, withBubble: source === 'click' });
      } else if (source === 'click') {
        showBubble('请在设置中为当前桌宠选择指定表情', 2400);
      }
      return;
    }
    if (action === 'specific_action') {
      if (isActiveLive2d && target) {
        if (target.startsWith('exp:')) {
          live2dController?.triggerAction?.({ type: 'exp', id: target.slice(4), durationMs: 3600 });
        } else {
          live2dController?.triggerAction?.({ type: 'motion', file: target });
        }
      } else if (source === 'click') {
        showBubble('请在设置中为当前桌宠选择指定动作', 2400);
      }
    }
  }

  function buildMenu() {
    menu.replaceChildren();
    const header = element('div', '', 'morai-pet-menu-header');
    header.append(element('span', '桌宠快捷菜单', 'morai-pet-menu-title'));
    const closeBtn = element('button', '✕', 'morai-pet-menu-close');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', '关闭桌宠菜单');
    closeBtn.addEventListener('click', closeMenu);
    const dragLabel = element('label', '手动拖动', 'morai-pet-drag-lock');
    const dragLock = settingLock('pet-drag', '手动拖动');
    dragLock.addEventListener('click', syncDragLock);
    dragLabel.append(dragLock);
    header.append(dragLabel, closeBtn);
    menu.append(header);
    const shared = isFollowingSetting('pet-skin');
    if (shared) {
      dragLabel.remove();
      menu.append(element('p', '已经随主机更新', 'primary-source'));
    }

    const sizeBar = element('div', '', 'morai-pet-size-bar');
    const stepper = element('fieldset', '', 'pet-size-stepper');
    stepper.setAttribute('aria-label', '桌宠显示大小');
    const presetGrid = element('div', '', 'morai-pet-size-presets');
    syncMenuSize = bindPetSize(stepper, presetGrid, currentSize, setPetSizeInternal, 10);
    sizeBar.append(stepper, settingLock('pet-size', '桌宠大小', stepper, ...presetGrid.children));

    // Quick opacity strip right on the pet menu
    const opacityWrap = element('div', '', 'morai-pet-track-bar');
    const opacityHead = element('div', '', 'morai-pet-opacity-head');
    const opacityTitle = element('span', '透明度', 'morai-pet-track-label');
    const opacityValEl = element('span', `${Math.round(currentOpacity * 100)}%`, 'morai-pet-opacity-val');
    opacityHead.append(opacityTitle, opacityValEl);
    const opacitySliderRow = element('div', '', 'morai-pet-opacity-slider-row');
    const opacityRange = element('input', '', 'morai-pet-opacity-range');
    opacityRange.type = 'range';
    opacityRange.min = '15';
    opacityRange.max = '100';
    opacityRange.step = '5';
    opacityRange.value = String(Math.round(currentOpacity * 100));
    opacityRange.setAttribute('aria-label', '桌宠透明度');
    opacitySliderRow.append(opacityRange);
    const opacityGrid = element('div', '', 'morai-pet-track-presets');
    const OPACITY_PRESETS = [0.25, 0.5, 0.75, 0.9, 1];
    const opacityBtns = [];
    const refreshOpacity = () => {
      const pct = Math.round(currentOpacity * 100);
      opacityValEl.textContent = `${pct}%`;
      opacityRange.value = String(pct);
      for (const item of opacityBtns) {
        item.btn.dataset.active = String(Math.round(item.val * 100) === pct);
      }
    };
    opacityRange.addEventListener('input', () => {
      setPetOpacityInternal(Number(opacityRange.value) / 100, true);
      refreshOpacity();
    });
    for (const val of OPACITY_PRESETS) {
      const ob = element('button', `${Math.round(val * 100)}%`, 'morai-pet-size-preset');
      ob.type = 'button';
      ob.addEventListener('click', () => {
        setPetOpacityInternal(val, true);
        refreshOpacity();
      });
      opacityBtns.push({ val, btn: ob });
      opacityGrid.append(ob);
    }
    refreshOpacity();
    opacityHead.append(settingLock('pet-opacity', '桌宠透明度', opacityRange, ...opacityGrid.children));
    opacityWrap.append(opacityHead, opacitySliderRow, opacityGrid);

    // Quick mouse-tracking radius strip right on the pet menu
    const trackWrap = element('div', '', 'morai-pet-track-bar');
    const trackTitle = element('span', '鼠标追踪', 'morai-pet-track-label');
    const trackGrid = element('div', '', 'morai-pet-track-presets');
    const TRACK_PRESETS = [
      [0, '关'],
      [160, '160'],
      [260, '260'],
      [420, '420'],
      [-1, '全屏']
    ];
    const trackBtns = [];
    const refreshTrack = () => {
      for (const item of trackBtns) {
        item.btn.dataset.active = String(currentBehavior.trackRadius === item.val);
      }
    };
    for (const [val, label] of TRACK_PRESETS) {
      const tb = element('button', label, 'morai-pet-size-preset');
      tb.type = 'button';
      tb.title = val === 0 ? '关闭鼠标追踪' : val < 0 ? '全屏追踪鼠标' : `周围 ${val}px 半径内追踪鼠标`;
      tb.addEventListener('click', () => {
        setPetBehaviorInternal({ trackRadius: val }, { notify: true, previewRing: true });
        refreshTrack();
        showBubble(val === 0 ? '已关闭鼠标追踪' : val < 0 ? '鼠标追踪：全屏' : `鼠标追踪半径：${val}px`, 1600);
      });
      trackBtns.push({ val, btn: tb });
      trackGrid.append(tb);
    }
    refreshTrack();
    trackWrap.append(trackTitle, trackGrid);

    // Quick autonomous movement strip right on the pet menu
    const roamWrap = element('div', '', 'morai-pet-track-bar');
    const roamTitle = element('span', '自主移动', 'morai-pet-track-label');
    const roamGrid = element('div', '', 'morai-pet-track-presets');
    const ROAM_PRESETS = [
      ['off', '固定'],
      ['composer', '输入框'],
      ['transcript', '会话区'],
      ['smart', '智能'],
      ['random', '随机']
    ];
    const roamBtns = [];
    const refreshRoam = () => {
      for (const item of roamBtns) {
        item.btn.dataset.active = String(currentBehavior.roamMode === item.val);
      }
    };
    for (const [val, label] of ROAM_PRESETS) {
      const rb = element('button', label, 'morai-pet-size-preset');
      rb.type = 'button';
      rb.title = PET_ROAM_MODES.find(([k]) => k === val)?.[1] || label;
      rb.addEventListener('click', () => {
        setPetBehaviorInternal({ roamMode: val }, { notify: true });
        refreshRoam();
        showBubble(val === 'off' ? '已固定当前位置' : `自主移动：${label}`, 1600);
      });
      roamBtns.push({ val, btn: rb });
      roamGrid.append(rb);
    }
    refreshRoam();
    roamWrap.append(roamTitle, roamGrid);

    if (!shared) menu.append(sizeBar, presetGrid, opacityWrap, trackWrap, roamWrap);

    const activeCustom = findCustomPet(currentSkin);
    const isActiveLive2d = Boolean(activeCustom && activeCustom.kind === 'live2d');
    const actions = [
      ...(isActiveLive2d ? [
        ['随机互动 ✨', () => {
          const hit = live2dController?.randomInteract?.();
          const label = hit?.expression || (hit?.motion ? hit.motion.split('/').pop().replace(/\.motion3\.json$|\.mtn$/i, '') : '');
          showBubble(label ? `切到：${label}` : '摸摸头~', 2200);
          closeMenu();
        }],
        ['表情 / 装饰 / 场景 / 动作', () => {
          closeMenu();
          onOpenLive2dPanel?.(activeCustom, 'expr');
        }]
      ] : []),
      ['追踪范围 / 点击悬停设置', () => {
        closeMenu();
        if (isActiveLive2d) onOpenLive2dPanel?.(activeCustom, 'settings');
        else onOpenBehaviorSettings?.();
      }],
      ['桌宠工坊 / 切换形象', () => { closeMenu(); onOpenStudio?.(); }],
      ...(customPos ? [['回到输入框右上角', () => {
        customPos = null;
        try { localStorage.removeItem('morai:pet-pos-v2'); } catch {}
        onPositionChange?.(null);
        positionPet();
        showBubble('回到输入框右上角啦~', 2200);
        closeMenu();
      }]] : []),
      ['对话详情', () => { closeMenu(); onOpenOverview?.(); }],
      ['工作区文件', () => { closeMenu(); onOpenFiles?.(); }],
      ['打开终端', () => { closeMenu(); onOpenTerminal?.(); }],
      ['隐藏桌宠', () => { closeMenu(); onHide?.(); }, 'show-pet']
    ];
    for (const [label, fn, key] of actions) {
      if (shared && !['随机互动 ✨', '对话详情', '工作区文件', '打开终端'].includes(label)) continue;
      const btn = element('button', label, 'morai-pet-menu-item');
      btn.type = 'button';
      if (key) lockControls(key, btn);
      btn.addEventListener('click', fn);
      menu.append(btn);
    }
  }

  avatar.addEventListener('wheel', event => {
    if (!event.ctrlKey && !event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    if (isSettingLocked('pet-size') || !event.deltaY) return;
    const delta = event.deltaY < 0 ? 0.1 : -0.1;
    const next = setPetSizeInternal(currentSize + delta, true);
    showBubble(`桌宠大小：${Math.round(next * 100)}%`, 1500);
  }, { passive: false });

  let dragging = false;
  let press = null;
  let hoverTimer = null;
  let lastHoverTriggerAt = 0;

  avatar.addEventListener('pointerenter', event => {
    if (event.pointerType === 'touch' || dragging || host.hidden) return;
    if (currentBehavior.hoverAction === 'none') return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      if (dragging || host.hidden) return;
      const now = Date.now();
      if (currentBehavior.hoverAction !== 'show_menu' && now - lastHoverTriggerAt < 2500) return;
      lastHoverTriggerAt = now;
      runInteractionAction(currentBehavior.hoverAction, currentBehavior.hoverTarget, 'hover');
    }, 180);
  });

  avatar.addEventListener('pointerleave', () => {
    clearTimeout(hoverTimer);
    hoverTimer = null;
  });

  avatar.addEventListener('contextmenu', event => {
    event.preventDefault();
    event.stopPropagation();
    clearTimeout(hoverTimer);
    cancelDrag();
    openQuickMenu(false);
  });

  avatar.addEventListener('pointerdown', event => {
    if (press || (event.button !== 0 && event.pointerType === 'mouse')) return;
    clearTimeout(hoverTimer);
    press = { id: event.pointerId, x: event.clientX, y: event.clientY, origin: pos, moved: false };
    try { avatar.setPointerCapture?.(event.pointerId); } catch {}
    // A locked swipe must not turn into a tap or interrupt a walk.
    if (isSettingLocked('pet-drag')) return;
    cancelRoamWalk();
    dragging = true;
    host.classList.add('dragging');
  });

  avatar.addEventListener('pointermove', event => {
    if (!press || press.id !== event.pointerId) return;
    const dx = event.clientX - press.x;
    const dy = event.clientY - press.y;
    if (Math.abs(dx) > 5 || Math.abs(dy) > 5) press.moved = true;
    if (press.moved && dragging) {
      closeMenu();
      applyClamped(press.origin.x + dx, press.origin.y + dy);
    }
  });

  function cancelDrag() {
    press = null;
    dragging = false;
    host.classList.remove('dragging');
  }

  function syncDragLock() {
    const locked = isSettingLocked('pet-drag');
    if (avatar.dataset.dragLocked === String(locked)) return;
    avatar.dataset.dragLocked = String(locked);
    if (locked && dragging) {
      cancelDrag();
      scheduleLayoutSync();
    }
    avatar.setAttribute('aria-label', locked
      ? 'MORAI 悬浮桌宠（手动拖动已锁定，右键打开快捷菜单）'
      : 'MORAI 悬浮桌宠（左键按自定义交互触发，右键打开快捷菜单，拖动可移动位置）');
  }
  syncDragLock();
  window.addEventListener('storage', syncDragLock);
  window.addEventListener('morai-following', () => { closeMenu(); syncDragLock(); });
  window.addEventListener('morai-preferences', syncDragLock);

  avatar.addEventListener('pointerup', event => {
    if (!press || press.id !== event.pointerId) return;
    const { moved } = press;
    const wasDragging = dragging;
    cancelDrag();
    if (moved) {
      if (!wasDragging) return;
      if (currentBehavior.roamMode !== 'off') {
        roamPausedUntil = Date.now() + 12_000;
        roamAnchorPos = snapshotAnchoredPosition(pos.x, pos.y);
      } else {
        customPos = snapshotAnchoredPosition(pos.x, pos.y);
        try { localStorage.setItem('morai:pet-pos-v2', JSON.stringify(customPos)); } catch {}
        onPositionChange?.(customPos);
      }
    } else if (currentBehavior.clickAction !== 'none') {
      const eyes = avatar.querySelector('.pet-robot .pet-blink');
      if (eyes && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        eyes.animate?.({ transform: ['scaleY(1)', 'scaleY(.07)', 'scaleY(1)'] }, 230);
      }
      if (currentMood === 'waiting') {
        closeMenu();
        onJumpApproval?.();
      } else {
        runInteractionAction(currentBehavior.clickAction, currentBehavior.clickTarget, 'click');
      }
    }
  });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    avatar.addEventListener(type, event => {
      if (press?.id === event.pointerId) cancelDrag();
    });
  }
  menuBackdrop.addEventListener('click', closeMenu);
  document.addEventListener('pointerdown', event => {
    if (!menu.hidden && !host.contains(event.target) && !menu.contains(event.target)) closeMenu();
  });

  function syncVisibility() {
    const visible = getEnabled ? getEnabled() : true;
    host.hidden = !visible;
    if (!visible) {
      reserveSeat();
      cancelRoamWalk();
      closeMenu();
    } else scheduleLayoutSync({ settle: false });
  }
  syncVisibility();

  const controls = {
    syncVisibility,
    retryFailedModel() {
      if (live2dController?.failed && !host.hidden) renderAvatar();
    },
    reposition() {
      scheduleLayoutSync({ settle: false });
    },
    resetDockPosition() {
      customPos = null;
      try { localStorage.removeItem('morai:pet-pos-v2'); } catch {}
      onPositionChange?.(null);
      requestAnimationFrame(positionPet);
    },
    reloadPosition() {
      customPos = null;
      try {
        const saved = JSON.parse(localStorage.getItem('morai:pet-pos-v2') || 'null');
        if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) customPos = saved;
      } catch {}
      scheduleLayoutSync({ settle: false });
    },
    setCustomPets(list) {
      customPets = Array.isArray(list) ? list : [];
      if (seatedRunner) return;
      const cur = findCustomPet(currentSkin);
      if (cur && cur.kind === 'live2d' && live2dController?.petId === cur.id && !live2dController.failed && live2dController.entry === cur.live2dEntry && live2dController.scale === (cur.scale || 1)) {
        return;
      }
      renderAvatar();
    },
    playLive2dExpression(id, opts) {
      return Boolean(live2dController?.setExpression?.(id, opts));
    },
    syncLive2dToggles(saved) {
      live2dController?.syncSavedToggles?.(saved);
    },
    interact() {
      const action = currentBehavior.clickAction;
      const gesture = ['menu', 'panel', 'show_menu'].includes(action) ? 'random_interact'
        : action === 'menu_and_expr' ? 'random_expr' : action;
      runInteractionAction(gesture, currentBehavior.clickTarget, 'click');
    },
    playLive2dMotion(file, group) {
      return Boolean(live2dController?.playMotion?.(file, group));
    },
    triggerLive2dAction(spec) {
      return Boolean(live2dController?.triggerAction?.(spec));
    },
    resetLive2dAction() {
      return Boolean(live2dController?.resetToIdle?.());
    },
    toggleLive2dItem(category, id) {
      return live2dController?.toggleItem?.(category, id) || { accessories: [], scenes: [] };
    },
    clearLive2dCategory(category) {
      return live2dController?.clearCategory?.(category) || { accessories: [], scenes: [] };
    },
    getLive2dLiveState() {
      return live2dController?.getLiveState?.() || { mood: currentMood, tempExpression: '', tempAction: '', accessories: [], scenes: [] };
    },
    triggerLive2dPreview(expression, motion) {
      if (expression && expression !== '__NONE__') live2dController?.setExpression?.(expression, { durationMs: 3800, withBubble: true });
      if (motion && motion !== '__NONE__') {
        if (motion.startsWith('exp:')) live2dController?.triggerAction?.({ type: 'exp', id: motion.slice(4), durationMs: 3600 });
        else live2dController?.playMotion?.(motion);
      }
    },
    getLive2dRuntimeCatalog() {
      return live2dController?.getRuntimeCatalog?.() || null;
    },
    setSkin(nextSkin) {
      if (!nextSkin || (nextSkin === currentSkin && seatedRunner) || (nextSkin === currentSkin && live2dController && !live2dController.failed)) return;
      currentSkin = nextSkin;
      renderAvatar();
      scheduleLayoutSync({ settle: true });
      onSkinChange?.(nextSkin);
    },
    getSkin() {
      return currentSkin;
    },
    setSize(nextSize) {
      return setPetSizeInternal(nextSize, false);
    },
    getSize() {
      return currentSize;
    },
    setOpacity(nextOpacity) {
      return setPetOpacityInternal(nextOpacity, false);
    },
    getOpacity() {
      return currentOpacity;
    },
    setBehavior(next, opts) {
      return setPetBehaviorInternal(next, { notify: false, ...(opts || {}) });
    },
    getBehavior() {
      return { ...currentBehavior };
    },
    previewTrackRadius(radius) {
      flashTrackRadiusRing(radius);
    },
    notifyTyping({ active = true, textLength = 0 } = {}) {
      if (host.hidden) return;
      clearTimeout(typingClearTimer);
      typingClearTimer = null;
      if (!active) {
        typingActive = false;
        seatedRunner?.refresh();
        refreshContextGaze();
        return;
      }
      const wasTyping = typingActive;
      typingActive = true;
      typingRatio = Math.min(0.85, 0.2 + ((Number(textLength) || 0) % 60) / 85);
      seatedRunner?.refresh();
      refreshContextGaze('typing');
      const now = Date.now();
      if ((!wasTyping || now - lastTypingTriggerAt >= 6000) && currentBehavior.typingAction !== 'none') {
        lastTypingTriggerAt = now;
        runInteractionAction(currentBehavior.typingAction, currentBehavior.typingTarget, 'typing');
      }
      if (!wasTyping && currentBehavior.roamMode === 'smart') {
        stepRoam('typing');
      }
      typingClearTimer = setTimeout(() => {
        typingClearTimer = null;
        typingActive = false;
        seatedRunner?.refresh();
        refreshContextGaze();
      }, 2800);
    },
    notifyUserSend() {
      if (host.hidden) return;
      clearTimeout(typingClearTimer);
      typingClearTimer = null;
      typingActive = false;
      seatedRunner?.refresh();
      const now = Date.now();
      if (currentBehavior.workingAction !== 'auto' && currentBehavior.workingAction !== 'none' && now - lastWorkingTriggerAt > 2500) {
        lastWorkingTriggerAt = now;
        runInteractionAction(currentBehavior.workingAction, currentBehavior.workingTarget, 'working');
      }
      refreshContextGaze('working');
      scheduleLayoutSync({ settle: true });
      if (currentBehavior.roamMode === 'smart') {
        stepRoam('working');
      }
    },
    triggerRoamStep(contextOverride = '') {
      stepRoam(contextOverride);
    },
    resetMood() {
      prevActive = false;
      live2dController?.resetToIdle?.();
      setMood('idle');
    },
    updateFromState(next, { visible = true } = {}) {
      const enabled = (getEnabled ? getEnabled() : true) && visible;
      host.hidden = !enabled;
      if (!enabled) {
        reserveSeat();
        return;
      }
      scheduleLayoutSync({ settle: false });

      const waiting = Boolean((next?.approvals?.length || 0) + (next?.questions?.length || 0));
      const active = Boolean(next?.active);
      const lastTurn = Array.isArray(next?.turns) ? next.turns.at(-1) : null;
      const hasError = Boolean(lastTurn?.status === 'failed' || lastTurn?.error);

      if (waiting) {
        if (currentMood !== 'waiting') setMood('waiting', '等你确认！点我处理');
      } else if (active) {
        if (currentMood !== 'working') setMood('working', '努力干活中…');
      } else if (prevActive && !active) {
        if (hasError) setMood('error', '遇到报错了，快看看');
        else if (['canceled', 'cancelled', 'interrupted', 'aborted', 'stopped'].includes(lastTurn?.status)) setMood('idle');
        else setMood('happy', '搞定啦！');
      } else if (currentMood === 'working' || currentMood === 'waiting') {
        setMood('idle');
      }
      prevActive = active;
    }
  };
  // The Android overlay runs in a second WebView. Keep local return values for
  // the control sheet, and mirror transient events separately from saved state.
  const bridge = window.moraiPetControl;
  if (bridge) {
    let lastTyping = 0;
    let frame;
    window.moraiPetSettings = () => {
      const pet = findCustomPet(currentSkin);
      return {
        skin: currentSkin, size: currentSize, opacity: currentOpacity, behavior: currentBehavior,
        liveSettings: pet?.kind === 'live2d'
          ? { id: pet.id, moodBindings: pet.moodBindings, savedToggles: pet.savedToggles } : null
      };
    };
    for (const key of ['setCustomPets', 'setSkin', 'setBehavior', 'setSize', 'setOpacity']) {
      const apply = controls[key];
      controls[key] = (...args) => {
        const result = apply(...args);
        frame ||= requestAnimationFrame(() => {
          frame = 0;
          bridge.postMessage('sync');
        });
        return result;
      };
    }
    for (const type of PET_OVERLAY_COMMANDS) {
      const apply = controls[type];
      controls[type] = (...args) => {
        const typing = type === 'notifyTyping' && args[0]?.active;
        const now = Date.now();
        if (!typing || now - lastTyping >= 800) {
          if (type === 'notifyTyping') lastTyping = typing ? now : 0;
          bridge.postMessage(JSON.stringify({ skin: currentSkin, type, args }));
        }
        return apply(...args);
      };
    }
  }
  return controls;
}
