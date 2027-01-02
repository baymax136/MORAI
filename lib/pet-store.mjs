import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { extname, join, posix, resolve, sep } from 'node:path';

export const PET_STATES = ['idle', 'working', 'waiting', 'happy', 'sleeping', 'error'];
const MAX_PETS = 24;
const MAX_ASSET_BYTES = 6 * 1024 * 1024;
const MAX_LIVE2D_FILE_BYTES = 80 * 1024 * 1024;
const MAX_LIVE2D_TOTAL_BYTES = 250 * 1024 * 1024;
const MAX_LIVE2D_FILES = 300;

const MIME_TO_EXT = {
  'image/png': '.png',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/jpeg': '.jpg',
  'image/svg+xml': '.svg'
};

const EXT_TO_MIME = {
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.moc': 'application/octet-stream',
  '.moc3': 'application/octet-stream',
  '.mtn': 'text/plain; charset=utf-8',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.bin': 'application/octet-stream'
};

const ALLOWED_LIVE2D_EXTS = new Set([
  '.json', '.moc', '.moc3', '.mtn', '.png', '.jpg', '.jpeg', '.webp', '.wav', '.mp3', '.ogg', '.bin'
]);

export function sanitizeSvgMarkup(raw) {
  let svg = String(raw || '').trim();
  if (!/<svg\b/i.test(svg)) {
    throw Object.assign(new Error('SVG 内容缺少有效的 <svg> 根元素。'), { status: 400 });
  }
  svg = svg
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<foreignObject\b[^>]*>[\s\S]*?<\/foreignObject>/gi, '')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/javascript\s*:/gi, '')
    .replace(/href\s*=\s*["']\s*https?:[^"']*["']/gi, '');
  return svg;
}

export function normalizeSpriteConfig(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const normOne = item => {
    if (!item || typeof item !== 'object') return null;
    const cols = Math.max(1, Math.min(64, Math.round(Number(item.cols) || 1)));
    const rows = Math.max(1, Math.min(64, Math.round(Number(item.rows) || 1)));
    const maxFrames = cols * rows;
    const frames = Math.max(1, Math.min(maxFrames, Math.round(Number(item.frames) || maxFrames)));
    const fps = Math.max(1, Math.min(30, Math.round(Number(item.fps) || 8)));
    return { cols, rows, frames, fps };
  };
  const base = normOne(raw) || { cols: 4, rows: 1, frames: 4, fps: 8 };
  const states = {};
  if (raw.states && typeof raw.states === 'object') {
    for (const st of PET_STATES) {
      const cfg = normOne(raw.states[st]);
      if (cfg) states[st] = cfg;
    }
  }
  return Object.keys(states).length ? { ...base, states } : base;
}

export function sanitizeRelativeModelPath(rawPath) {
  const normalized = posix.normalize(String(rawPath || '').replace(/\\/g, '/').replace(/^\/+/, ''));
  if (!normalized || normalized === '.' || normalized.startsWith('..') || normalized.includes('/../') || normalized.includes('\0')) {
    return null;
  }
  const segs = normalized.split('/');
  if (segs.some(seg => !seg || seg === '.' || seg === '..' || seg.startsWith('.'))) return null;
  const ext = extname(normalized).toLowerCase();
  if (!ALLOWED_LIVE2D_EXTS.has(ext)) return null;
  return normalized;
}

export function extractLive2dReferencedFiles(manifest) {
  const refs = new Set();
  const add = val => {
    if (typeof val !== 'string') return;
    const cleaned = val.trim().split('?')[0].split('#')[0];
    if (cleaned) refs.add(cleaned);
  };
  if (!manifest || typeof manifest !== 'object') return [];

  // Cubism 3 / 4 / 5 (.model3.json)
  const fr = manifest.FileReferences;
  if (fr && typeof fr === 'object') {
    add(fr.Moc);
    if (Array.isArray(fr.Textures)) fr.Textures.forEach(add);
    add(fr.Physics);
    add(fr.Pose);
    add(fr.DisplayInfo);
    add(fr.UserData);
    if (Array.isArray(fr.Expressions)) {
      for (const expr of fr.Expressions) add(expr?.File);
    }
    if (fr.Motions && typeof fr.Motions === 'object') {
      for (const group of Object.values(fr.Motions)) {
        if (!Array.isArray(group)) continue;
        for (const item of group) {
          add(item?.File);
          add(item?.Sound);
        }
      }
    }
  }

  // Cubism 2 (.model.json)
  add(manifest.model);
  if (Array.isArray(manifest.textures)) manifest.textures.forEach(add);
  add(manifest.physics);
  add(manifest.pose);
  if (Array.isArray(manifest.expressions)) {
    for (const expr of manifest.expressions) add(expr?.file);
  }
  if (manifest.motions && typeof manifest.motions === 'object') {
    for (const group of Object.values(manifest.motions)) {
      if (!Array.isArray(group)) continue;
      for (const item of group) {
        add(item?.file);
        add(item?.sound);
      }
    }
  }

  return [...refs];
}

function isBlockedHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true;
  if (h === '::1' || h === '0:0:0:0:0:0:0:1' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) return true;
  const ipv4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

function decodeDataUrl(dataUrl) {
  const match = /^data:(image\/(?:png|gif|webp|jpeg|svg\+xml))(?:;charset=[^;,]+)?;base64,([A-Za-z0-9+/=\s]+)$/i.exec(String(dataUrl || '').trim());
  if (!match) {
    throw Object.assign(new Error('仅支持 PNG、GIF、WebP、JPG 或 SVG 图片格式。'), { status: 400 });
  }
  const mime = match[1].toLowerCase();
  const ext = MIME_TO_EXT[mime];
  if (!ext) {
    throw Object.assign(new Error('不支持的图片格式。'), { status: 400 });
  }
  let buf = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  if (!buf.length || buf.length > MAX_ASSET_BYTES) {
    throw Object.assign(new Error('单个桌宠图片不能超过 6 MB。'), { status: 400 });
  }
  if (mime === 'image/svg+xml') {
    buf = Buffer.from(sanitizeSvgMarkup(buf.toString('utf8')), 'utf8');
  }
  return { mime, ext, buf };
}

function decodeBase64Payload(entry) {
  const raw = typeof entry?.dataUrl === 'string' ? entry.dataUrl
    : typeof entry?.base64 === 'string' ? entry.base64
    : '';
  const b64 = raw.includes(';base64,') ? raw.slice(raw.indexOf(';base64,') + 8) : raw;
  const buf = Buffer.from(b64.replace(/\s+/g, ''), 'base64');
  if (!buf.length || buf.length > MAX_LIVE2D_FILE_BYTES) {
    throw Object.assign(new Error(`模型文件 ${entry?.path || ''} 体积无效或超过 12 MB 上限。`), { status: 400 });
  }
  return buf;
}

function atomicWrite(filePath, content) {
  mkdirSync(join(filePath, '..'), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, content);
  renameSync(tmp, filePath);
}

function encodeAssetPath(id, relPath) {
  const segs = String(relPath).split('/').map(s => encodeURIComponent(s)).join('/');
  return `/api/pets/assets/${encodeURIComponent(id)}/${segs}`;
}

function decodeJsStringLiteral(lit) {
  let out = '';
  for (let i = 1; i < lit.length - 1; i++) {
    const ch = lit[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = lit[++i];
    if (next === 'n') out += '\n';
    else if (next === 'r') out += '\r';
    else if (next === 't') out += '\t';
    else if (next === 'b') out += '\b';
    else if (next === 'f') out += '\f';
    else if (next === 'v') out += '\v';
    else if (next === '0') out += '\0';
    else if (next === 'x' && i + 2 < lit.length - 1) {
      out += String.fromCharCode(parseInt(lit.slice(i + 1, i + 3), 16));
      i += 2;
    } else if (next === 'u' && i + 4 < lit.length - 1) {
      out += String.fromCharCode(parseInt(lit.slice(i + 1, i + 5), 16));
      i += 4;
    } else if (next !== undefined) {
      out += next;
    }
  }
  return out;
}

export function loadL2dVendorAssets(l2dIndexPath) {
  const source = readFileSync(l2dIndexPath, 'utf8');
  const scriptDecl = ', t = document.createElement("script");';
  const appendHead = 'document.head.append(t), t.append(';
  const declPos = source.indexOf(scriptDecl);
  const appendPos = declPos >= 0 ? source.indexOf(appendHead, declPos) : -1;
  if (declPos < 0 || appendPos < 0) {
    return {
      moduleBytes: Buffer.from(source, 'utf8'),
      cubism2Bytes: Buffer.from('/* cubism2 runtime inline */\n', 'utf8')
    };
  }
  const lineEnd = source.indexOf('\n', appendPos);
  const stmtEnd = lineEnd >= 0 ? lineEnd : source.length;
  const appendLine = source.slice(appendPos, stmtEnd).trimEnd();
  if (!appendLine.startsWith(appendHead) || !appendLine.endsWith(');')) {
    return {
      moduleBytes: Buffer.from(source, 'utf8'),
      cubism2Bytes: Buffer.from('/* cubism2 runtime inline */\n', 'utf8')
    };
  }
  const literal = appendLine.slice(appendHead.length, -2);
  const cubism2Code = decodeJsStringLiteral(literal);
  const patchedModule = source.slice(0, declPos) + ';\n' + source.slice(stmtEnd + (lineEnd >= 0 ? 1 : 0));
  return {
    moduleBytes: Buffer.from(patchedModule, 'utf8'),
    cubism2Bytes: Buffer.from(cubism2Code + '\n', 'utf8')
  };
}

function pickLive2dThumbnail(relPaths) {
  const imgs = relPaths.filter(p => /\.(?:png|webp|jpg|jpeg)$/i.test(p));
  if (!imgs.length) return null;
  // Prefer a root-level preview portrait (e.g. VTube Studio "model.png") over texture atlases.
  const rootPortrait = imgs.find(p => !p.includes('/') && !/^texture_/i.test(p));
  if (rootPortrait) return rootPortrait;
  const nonAtlas = imgs.find(p => !/texture_\d+/i.test(p));
  return nonAtlas || imgs[0];
}

function enrichModel3Manifest(modelRoot, entryRel, relPaths) {
  if (!/\.model3\.json$/i.test(entryRel)) return;
  const entryPath = resolve(modelRoot, ...entryRel.split('/'));
  if (!existsSync(entryPath)) return;
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(entryPath, 'utf8'));
  } catch { return; }
  if (!manifest || typeof manifest !== 'object' || !manifest.FileReferences) return;
  let changed = false;
  const fr = manifest.FileReferences;
  const entryDir = posix.dirname(entryRel);
  const toRelative = rel => (entryDir && entryDir !== '.' ? posix.relative(entryDir, rel) : rel);

  if (!Array.isArray(fr.Expressions) || !fr.Expressions.length) {
    const exps = relPaths.filter(p => /\.exp3\.json$/i.test(p)).sort();
    if (exps.length) {
      fr.Expressions = exps.map(p => ({
        Name: posix.basename(p).replace(/\.exp3\.json$/i, ''),
        File: toRelative(p)
      }));
      changed = true;
    }
  }
  if (!fr.Motions || !Object.keys(fr.Motions).length) {
    const motions = relPaths.filter(p => /\.motion3\.json$/i.test(p)).sort();
    if (motions.length) {
      const idleMotions = motions.filter(p => /idle/i.test(p));
      const tapMotions = motions.filter(p => !/idle/i.test(p));
      fr.Motions = {};
      if (idleMotions.length) fr.Motions.Idle = idleMotions.map(p => ({ File: toRelative(p) }));
      if (tapMotions.length) fr.Motions.Tap = tapMotions.map(p => ({ File: toRelative(p) }));
      changed = true;
    }
  }
  if (changed) {
    atomicWrite(entryPath, JSON.stringify(manifest, null, 2) + '\n');
  }
}

function readVtubeHotkeys(entryDirAbs) {
  const nameByBase = new Map();
  if (!existsSync(entryDirAbs)) return nameByBase;
  try {
    const entries = readdirSync(entryDirAbs, { withFileTypes: true });
    for (const ent of entries) {
      if (!ent.isFile() || !/\.vtube\.json$/i.test(ent.name)) continue;
      const raw = JSON.parse(readFileSync(join(entryDirAbs, ent.name), 'utf8'));
      const hotkeys = Array.isArray(raw?.Hotkeys) ? raw.Hotkeys : [];
      for (const hk of hotkeys) {
        const file = typeof hk?.File === 'string' ? hk.File.trim() : '';
        const name = typeof hk?.Name === 'string' ? hk.Name.trim() : '';
        if (file && name) nameByBase.set(posix.basename(file.replace(/\\/g, '/')).toLowerCase(), name);
      }
    }
  } catch {}
  return nameByBase;
}

function readExpressionParams(absPath) {
  if (!existsSync(absPath)) return [];
  try {
    const raw = JSON.parse(readFileSync(absPath, 'utf8'));
    const list = Array.isArray(raw?.Parameters) ? raw.Parameters
      : Array.isArray(raw?.params) ? raw.params
      : [];
    const out = [];
    for (const p of list) {
      const id = String(p?.Id || p?.id || '').trim();
      const value = Number(p?.Value ?? p?.val);
      if (!id || !Number.isFinite(value)) continue;
      const blendRaw = String(p?.Blend || p?.calc || 'Add').trim().toLowerCase();
      const blend = blendRaw === 'multiply' || blendRaw === 'mult' ? 'Multiply'
        : blendRaw === 'overwrite' || blendRaw === 'set' ? 'Overwrite'
        : 'Add';
      out.push({ id, value, blend });
    }
    return out;
  } catch {
    return [];
  }
}

export function classifyLive2dItem(label, file = '') {
  const text = `${label} ${file}`;
  // 1. One-shot action triggers implemented as .exp3.json (VTube Studio animation triggers)
  if (/动画|摆手|比耶|冒爱心|心跳|moemoe|挤|撤回|橡皮|蛋包饭|点菜按下|画笔|情绪花花|自拍|喷水|重锤|泡泡糖|竖食指开|竖食指关|招手|挥手|拍手|动作|action|anim|wave|clap/i.test(text)) {
    return { category: 'action', slot: '' };
  }
  // 2. Scene / desk props / backgrounds (persistent toggleable items)
  if (/桌布|桌上|桌面|巴菲|魔爪|手机|背景|场景|摆设|抱枕|饮料|咖啡|奶茶|点菜板|画板|电脑|键盘|台灯|玩偶|放桌上|头顶鲸|头顶|鲸鱼|钢盆|前倾|猫窝|沙发|table|desk|scene|prop|phone|drink|cloth|parfait|monster/i.test(text)) {
    let slot = '';
    if (/桌布|cloth/i.test(text)) slot = '桌布';
    else if (/背景|bg/i.test(text)) slot = '背景';
    return { category: 'scene', slot };
  }
  // 3. Facial expressions (temporary ~4s face swaps)
  if (/平常|默认脸|星星眼|爱心眼|圈圈眼|屑屑眼|呆呆眼|晕晕|屑|开心|兴奋|微笑|脸红|调皮|悲伤|哭|流泪|生气|阴暗|黑脸|流汗|流冷汗|冷汗|问号|感叹号|闭眼|口水|吐舌|吐魂|＞＜|><|加载|委屈|惊讶|害羞|happy|sad|angry|cry|blush|smile|wink|shy|surprise|f0\d/i.test(text)) {
    return { category: 'expression', slot: '' };
  }
  // 4. Accessories / outfit / body toggles (persistent wearable items)
  if (/眼镜|墨镜|单片|贴纸|猫猫|兔兔|头箍|发箍|发饰|发卡|马尾|耳朵|猫耳|兔耳|兔牙|帽|皇冠|蝴蝶结|裙|衣|鞋|袜|尾巴|体型|头饰|项链|围巾|披风|开关|切换|摘掉|戴|穿|脱|glasses|hat|bow|tail|clothes|dress|hair|ear|sticker|body/i.test(text)) {
    let slot = '';
    if (/眼镜|墨镜|单片|glasses/i.test(text)) slot = '眼镜';
    else if (/贴纸|sticker/i.test(text)) slot = '贴纸';
    else if (/体型|body/i.test(text)) slot = '体型';
    return { category: 'accessory', slot };
  }
  return { category: 'expression', slot: '' };
}

function readMotionMeta(absPath) {
  if (!existsSync(absPath)) return { duration: 0, loop: false, paramIds: [] };
  try {
    const raw = JSON.parse(readFileSync(absPath, 'utf8'));
    const duration = Number(raw?.Meta?.Duration) || 0;
    const loop = Boolean(raw?.Meta?.Loop);
    const paramIds = [];
    const seen = new Set();
    for (const c of Array.isArray(raw?.Curves) ? raw.Curves : []) {
      if (c?.Target === 'Parameter' && typeof c?.Id === 'string' && c.Id && !seen.has(c.Id)) {
        seen.add(c.Id);
        paramIds.push(c.Id);
      }
    }
    return { duration, loop, paramIds };
  } catch {
    return { duration: 0, loop: false, paramIds: [] };
  }
}

export function readLive2dCatalog(modelRoot, entryRel) {
  const empty = { version: 3, expressions: [], items: [], motions: [], idleParamIds: [] };
  if (!modelRoot || !entryRel) return empty;
  const entryPath = resolve(modelRoot, ...entryRel.split('/'));
  if (!existsSync(entryPath)) return empty;
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(entryPath, 'utf8'));
  } catch { return empty; }
  if (!manifest || typeof manifest !== 'object') return empty;

  const entryDirRel = posix.dirname(entryRel);
  const entryDirAbs = entryDirRel && entryDirRel !== '.'
    ? resolve(modelRoot, ...entryDirRel.split('/'))
    : resolve(modelRoot);
  const hotkeyNames = readVtubeHotkeys(entryDirAbs);

  const items = [];
  const seenItem = new Set();
  const addExpItem = (rawId, rawFile) => {
    const cleanFile = String(rawFile || '').trim().replace(/\\/g, '/');
    const base = cleanFile ? posix.basename(cleanFile) : '';
    const fallbackName = base ? base.replace(/\.exp3?\.json$/i, '') : '';
    const id = String(rawId || fallbackName).trim();
    if (!id || seenItem.has(id)) return;
    seenItem.add(id);
    const label = (base && hotkeyNames.get(base.toLowerCase())) || id;
    const absFile = cleanFile ? resolve(entryDirAbs, ...cleanFile.split('/')) : '';
    const params = absFile && absFile.startsWith(resolve(modelRoot) + sep) ? readExpressionParams(absFile) : [];
    const { category, slot } = classifyLive2dItem(label, cleanFile);
    items.push({ id, label, file: cleanFile, category, slot, params });
  };

  const motions = [];
  const seenMotion = new Set();
  const addMotion = (group, file) => {
    const cleanFile = String(file || '').trim().replace(/\\/g, '/');
    if (!cleanFile || seenMotion.has(cleanFile)) return;
    seenMotion.add(cleanFile);
    const base = posix.basename(cleanFile);
    const fallbackLabel = base.replace(/\.motion3\.json$|\.mtn$/i, '') || cleanFile;
    const label = hotkeyNames.get(base.toLowerCase()) || fallbackLabel;
    const isIdle = /^idle$/i.test(String(group || '')) || /^idle/i.test(fallbackLabel);
    const absFile = resolve(entryDirAbs, ...cleanFile.split('/'));
    const meta = absFile.startsWith(resolve(modelRoot) + sep) && /\.motion3\.json$/i.test(cleanFile)
      ? readMotionMeta(absFile)
      : { duration: 0, loop: false, paramIds: [] };
    motions.push({
      group: String(group || ''),
      file: cleanFile,
      label,
      isIdle,
      duration: meta.duration,
      loop: meta.loop,
      paramIds: meta.paramIds
    });
  };

  // Cubism 3 / 4 / 5
  const fr = manifest.FileReferences;
  if (fr && typeof fr === 'object') {
    if (Array.isArray(fr.Expressions)) {
      for (const exp of fr.Expressions) addExpItem(exp?.Name, exp?.File);
    }
    if (fr.Motions && typeof fr.Motions === 'object') {
      for (const [group, list] of Object.entries(fr.Motions)) {
        if (!Array.isArray(list)) continue;
        for (const item of list) addMotion(group, item?.File);
      }
    }
  }

  // Cubism 2
  if (Array.isArray(manifest.expressions)) {
    for (const exp of manifest.expressions) addExpItem(exp?.name, exp?.file);
  }
  if (manifest.motions && typeof manifest.motions === 'object') {
    for (const [group, list] of Object.entries(manifest.motions)) {
      if (!Array.isArray(list)) continue;
      for (const item of list) addMotion(group, item?.file);
    }
  }

  // Also discover any sibling/subfolder .exp3.json & .motion3.json (VTube Studio convention)
  const walkDiscover = (absDir, relPrefix = '') => {
    let entries;
    try { entries = readdirSync(absDir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      const nextRel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      const nextAbs = join(absDir, ent.name);
      if (ent.isDirectory()) {
        walkDiscover(nextAbs, nextRel);
      } else if (ent.isFile()) {
        if (/\.exp3?\.json$/i.test(ent.name)) addExpItem('', nextRel);
        else if (/\.motion3\.json$|\.mtn$/i.test(ent.name)) {
          const grp = /idle/i.test(ent.name) ? 'Idle' : 'Tap';
          addMotion(grp, nextRel);
        }
      }
    }
  };
  walkDiscover(entryDirAbs);

  // Auto-detect mutually exclusive slots for items sharing the exact same single primary Parameter ID.
  const paramOwners = new Map();
  for (const item of items) {
    if (item.category === 'expression' || item.slot) continue;
    const activeParams = item.params.filter(p => p.value !== 0);
    const primary = activeParams.length === 1 ? activeParams[0].id : (item.params.length === 1 ? item.params[0].id : '');
    if (!primary) continue;
    if (!paramOwners.has(primary)) paramOwners.set(primary, []);
    paramOwners.get(primary).push(item);
  }
  for (const [paramId, owners] of paramOwners.entries()) {
    if (owners.length >= 2) {
      for (const item of owners) item.slot = `组:${paramId}`;
    }
  }

  const idleParamSet = new Set();
  for (const m of motions) {
    if (m.isIdle && Array.isArray(m.paramIds)) {
      for (const pid of m.paramIds) idleParamSet.add(pid);
    }
  }
  const expressions = items.map(it => it.id);
  return { version: 3, expressions, items, motions, idleParamIds: [...idleParamSet] };
}

const EXPR_MATCH_RULES = {
  idle: [/平常|默认脸|默认|正常|还原|普通|default|normal|reset|neutral|f00/i],
  working: [/加载|思考|专注|工作|代码|单片眼镜|黑框眼镜|眼镜|work|think|load|focus|glasses/i],
  waiting: [/圈圈眼|问号|感叹号|竖食指开|竖食指|疑惑|举手|前倾|惊讶|提示|surprise|wink|shy|wait|ask|f03/i],
  happy: [/爱心眼|星星眼|开心|兴奋|爱心|脸红|微笑|笑|＞＜|><|happy|smile|joy|blush|love|f0[12]/i],
  sleeping: [/闭眼口水|闭眼|睡|打盹|困|晚安|sleep|zzz|tired|close/i],
  error: [/流冷汗|流汗|冷汗|流泪|哭|悲伤|阴暗|黑脸|生气|吐魂|委屈|屑屑眼|屑|sad|angry|cry|sweat|dark|shock|f0[456]/i]
};

const MOTION_MATCH_RULES = {
  idle: [/idle|待机|呼吸|默认/i],
  working: [/竖手指打开|竖手指切出|竖手指|思考|工作|打字|work|talk|tap|flick|body/i],
  waiting: [/抚胸手打开|举手|默认手切举手|前倾|问|提醒|head|tap|flick|shake|alert/i],
  happy: [/狗尾巴草打开|狗尾草切换出|狗尾草|猫爪摆手|双手比耶|冒爱心|开心|欢呼|happy|joy|smile|tap|flick/i],
  sleeping: [/sleep|idle|睡|待机/i],
  error: [/脱捕|惊|抖|哭|sad|angry|shake|flick/i]
};

export function suggestLive2dMoodBindings(catalog) {
  const items = Array.isArray(catalog?.items) ? catalog.items : [];
  const exprItems = items.filter(it => it.category === 'expression');
  const exprPool = exprItems.length ? exprItems : items;
  const fallbackIds = Array.isArray(catalog?.expressions) ? catalog.expressions : [];
  const motions = Array.isArray(catalog?.motions) ? catalog.motions : [];
  const result = {};

  const pickByPatterns = (list, getText, patterns) => {
    for (const re of patterns) {
      const hit = list.find(item => re.test(getText(item)));
      if (hit) return hit;
    }
    return null;
  };

  for (const st of PET_STATES) {
    let exprHit = '';
    if (exprPool.length) {
      const found = pickByPatterns(exprPool, it => `${it.id} ${it.label}`, EXPR_MATCH_RULES[st] || []);
      if (found) exprHit = found.id;
    } else if (fallbackIds.length) {
      exprHit = pickByPatterns(fallbackIds, e => e, EXPR_MATCH_RULES[st] || []) || '';
    }
    const motionHit = pickByPatterns(motions, m => `${m.group} ${m.label} ${m.file}`, MOTION_MATCH_RULES[st] || []);
    result[st] = {
      expression: exprHit,
      motion: motionHit?.file || ''
    };
  }
  return result;
}

export function normalizeMoodBindings(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const st of PET_STATES) {
    const entry = raw[st];
    if (!entry || typeof entry !== 'object') {
      out[st] = { expression: '', motion: '' };
      continue;
    }
    const expr = typeof entry.expression === 'string' ? entry.expression.trim().slice(0, 120) : '';
    const motion = typeof entry.motion === 'string' ? entry.motion.trim().slice(0, 200) : '';
    out[st] = { expression: expr, motion };
  }
  return out;
}

export const petAssetMime = file => EXT_TO_MIME[extname(file).toLowerCase()] || 'application/octet-stream';

export function createPetStore(moraiData) {
  const rootDir = join(moraiData, 'custom-pets');
  const indexPath = join(rootDir, 'pets.json');
  const stagingSessions = new Map();

  function loadRaw() {
    if (!existsSync(indexPath)) return [];
    try {
      const parsed = JSON.parse(readFileSync(indexPath, 'utf8'));
      return Array.isArray(parsed?.pets) ? parsed.pets : [];
    } catch {
      return [];
    }
  }

  function saveRaw(pets) {
    mkdirSync(rootDir, { recursive: true });
    atomicWrite(indexPath, JSON.stringify({ version: 1, pets }, null, 2) + '\n');
  }

  function toPublic(pet) {
    const assets = {};
    for (const st of PET_STATES) {
      const file = pet.files?.[st];
      if (file) assets[st] = encodeAssetPath(pet.id, file);
    }
    let live2dCatalog = pet.live2dCatalog || null;
    if (pet.kind === 'live2d' && pet.live2dEntry && (!live2dCatalog || live2dCatalog.version !== 3)) {
      const entryRel = pet.live2dEntry.replace(/^model\//, '');
      live2dCatalog = readLive2dCatalog(join(rootDir, pet.id, 'model'), entryRel);
    }
    const moodBindings = pet.kind === 'live2d'
      ? (pet.moodBindings || (live2dCatalog ? suggestLive2dMoodBindings(live2dCatalog) : null))
      : null;
    const savedToggles = pet.kind === 'live2d'
      ? {
          accessories: Array.isArray(pet.savedToggles?.accessories) ? pet.savedToggles.accessories : [],
          scenes: Array.isArray(pet.savedToggles?.scenes) ? pet.savedToggles.scenes : []
        }
      : null;
    const pub = {
      id: pet.id,
      name: pet.name,
      kind: pet.kind || 'image',
      scale: Number.isFinite(pet.scale) ? pet.scale : 1,
      assets,
      spriteConfig: pet.spriteConfig || null,
      live2dEntry: pet.live2dEntry ? encodeAssetPath(pet.id, pet.live2dEntry) : null,
      live2dCatalog,
      moodBindings,
      savedToggles,
      thumbnail: pet.thumbnail ? encodeAssetPath(pet.id, pet.thumbnail) : (assets.idle || null),
      sourceUrl: pet.sourceUrl || null,
      creatorSpec: pet.creatorSpec || null,
      createdAt: pet.createdAt || 0,
      updatedAt: pet.updatedAt || 0
    };
    return pub;
  }

  function list(id) {
    const pets = loadRaw();
    return (id ? pets.filter(pet => pet.id === id) : pets).map(toPublic);
  }

  function save(body) {
    const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 32) : '';
    if (!name) throw Object.assign(new Error('请填写桌宠名称（最多 32 字）。'), { status: 400 });
    const pets = loadRaw();
    const existingId = typeof body?.id === 'string' && /^[a-z0-9_-]{6,40}$/i.test(body.id) ? body.id : '';
    const existingIdx = existingId ? pets.findIndex(p => p.id === existingId) : -1;
    if (existingIdx < 0 && pets.length >= MAX_PETS) {
      throw Object.assign(new Error(`最多保存 ${MAX_PETS} 个自定义桌宠，请先删除不需要的形象。`), { status: 400 });
    }

    const id = existingIdx >= 0 ? pets[existingIdx].id : `pet-${randomBytes(4).toString('hex')}`;
    const petDir = join(rootDir, id);
    mkdirSync(petDir, { recursive: true });

    const prevFiles = existingIdx >= 0 ? { ...(pets[existingIdx].files || {}) } : {};
    const nextFiles = { ...prevFiles };
    const assetsInput = body?.assets && typeof body.assets === 'object' ? body.assets : {};
    const svgRaw = typeof body?.svg === 'string' ? body.svg.trim() : '';

    if (svgRaw) {
      const cleanSvg = sanitizeSvgMarkup(svgRaw);
      const filename = `idle-${Date.now().toString(36)}.svg`;
      atomicWrite(join(petDir, filename), cleanSvg);
      nextFiles.idle = filename;
    }

    for (const st of PET_STATES) {
      const val = assetsInput[st];
      if (val === null || val === '__CLEAR__') {
        delete nextFiles[st];
        continue;
      }
      if (typeof val !== 'string' || !val.startsWith('data:')) continue;
      const decoded = decodeDataUrl(val);
      const filename = `${st}-${Date.now().toString(36)}${decoded.ext}`;
      atomicWrite(join(petDir, filename), decoded.buf);
      nextFiles[st] = filename;
    }

    if (!nextFiles.idle) {
      const firstAvail = PET_STATES.find(st => nextFiles[st]);
      if (firstAvail) nextFiles.idle = nextFiles[firstAvail];
    }
    if (!nextFiles.idle) {
      throw Object.assign(new Error('请至少上传一张默认形象图片（或使用创作工坊生成形象）。'), { status: 400 });
    }

    const keepSet = new Set(Object.values(nextFiles));
    for (const oldFile of Object.values(prevFiles)) {
      if (oldFile && !keepSet.has(oldFile)) {
        try { rmSync(join(petDir, oldFile), { force: true }); } catch {}
      }
    }

    const scaleNum = Number(body?.scale);
    const scale = Number.isFinite(scaleNum) ? Math.max(0.5, Math.min(1.8, Math.round(scaleNum * 100) / 100)) : 1;
    const spriteConfig = body?.kind === 'spritesheet' || body?.spriteConfig
      ? normalizeSpriteConfig(body.spriteConfig)
      : null;
    const kind = svgRaw ? 'creator'
      : spriteConfig ? 'spritesheet'
      : (body?.kind === 'creator' ? 'creator' : 'image');

    const now = Date.now();
    const record = {
      id,
      name,
      kind,
      scale,
      files: nextFiles,
      spriteConfig,
      creatorSpec: body?.creatorSpec && typeof body.creatorSpec === 'object' ? body.creatorSpec : (existingIdx >= 0 ? pets[existingIdx].creatorSpec : null),
      createdAt: existingIdx >= 0 ? (pets[existingIdx].createdAt || now) : now,
      updatedAt: now
    };

    if (existingIdx >= 0) pets[existingIdx] = record;
    else pets.unshift(record);
    saveRaw(pets);
    return { pet: toPublic(record), pets: pets.map(toPublic) };
  }

  function saveLive2d(body) {
    const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 32) : '';
    if (!name) throw Object.assign(new Error('请填写 Live2D 模型名称（最多 32 字）。'), { status: 400 });
    const rawFiles = Array.isArray(body?.files) ? body.files : [];
    if (!rawFiles.length) {
      throw Object.assign(new Error('请选择包含 .model.json 或 .model3.json 的模型文件。'), { status: 400 });
    }
    if (rawFiles.length > MAX_LIVE2D_FILES) {
      throw Object.assign(new Error(`单个 Live2D 模型文件数不能超过 ${MAX_LIVE2D_FILES} 个。`), { status: 400 });
    }

    const pets = loadRaw();
    if (pets.length >= MAX_PETS) {
      throw Object.assign(new Error(`最多保存 ${MAX_PETS} 个自定义桌宠，请先删除不需要的形象。`), { status: 400 });
    }

    const cleaned = [];
    let totalBytes = 0;
    for (const item of rawFiles) {
      const rel = sanitizeRelativeModelPath(item?.path);
      if (!rel) continue;
      const buf = Buffer.isBuffer(item.buffer) ? item.buffer : decodeBase64Payload(item);
      totalBytes += buf.length;
      if (totalBytes > MAX_LIVE2D_TOTAL_BYTES) {
        throw Object.assign(new Error('Live2D 模型总大小不能超过 45 MB。'), { status: 400 });
      }
      cleaned.push({ rel, buf });
    }

    let entryRel = body?.entry ? sanitizeRelativeModelPath(body.entry) : null;
    if (!entryRel || !cleaned.some(f => f.rel === entryRel)) {
      const found = cleaned.find(f => /\.model3?\.json$/i.test(f.rel)) || cleaned.find(f => /model\.json$/i.test(f.rel));
      entryRel = found?.rel || null;
    }
    if (!entryRel) {
      throw Object.assign(new Error('未找到 Live2D 入口配置（.model.json 或 .model3.json）。'), { status: 400 });
    }

    const id = `l2d-${randomBytes(4).toString('hex')}`;
    const modelRoot = join(rootDir, id, 'model');
    mkdirSync(modelRoot, { recursive: true });
    for (const file of cleaned) {
      const target = resolve(modelRoot, ...file.rel.split('/'));
      if (!target.startsWith(resolve(modelRoot) + sep)) continue;
      atomicWrite(target, file.buf);
    }

    const thumbRel = pickLive2dThumbnail(cleaned.map(f => f.rel));
    enrichModel3Manifest(modelRoot, entryRel, cleaned.map(f => f.rel));
    const live2dCatalog = readLive2dCatalog(modelRoot, entryRel);
    const moodBindings = suggestLive2dMoodBindings(live2dCatalog);
    const scaleNum = Number(body?.scale);
    const scale = Number.isFinite(scaleNum) ? Math.max(0.4, Math.min(2.2, Math.round(scaleNum * 100) / 100)) : 1;
    const now = Date.now();
    const record = {
      id,
      name,
      kind: 'live2d',
      scale,
      files: {},
      live2dEntry: `model/${entryRel}`,
      live2dCatalog,
      moodBindings,
      thumbnail: thumbRel ? `model/${thumbRel}` : null,
      sourceUrl: typeof body?.sourceUrl === 'string' ? body.sourceUrl.slice(0, 400) : null,
      createdAt: now,
      updatedAt: now
    };
    pets.unshift(record);
    saveRaw(pets);
    return { pet: toPublic(record), pets: pets.map(toPublic) };
  }

  function startLive2dUpload(body) {
    const pets = loadRaw();
    if (pets.length >= MAX_PETS) {
      throw Object.assign(new Error(`最多保存 ${MAX_PETS} 个自定义桌宠，请先删除不需要的形象。`), { status: 400 });
    }
    // Prune stale staging sessions older than 30 minutes.
    const cutoff = Date.now() - 30 * 60_000;
    for (const [sid, session] of stagingSessions.entries()) {
      if (session.createdAt < cutoff) {
        try { rmSync(session.stageDir, { recursive: true, force: true }); } catch {}
        stagingSessions.delete(sid);
      }
    }
    const uploadId = `up-${randomBytes(6).toString('hex')}`;
    const stageDir = join(rootDir, `.staging-${uploadId}`);
    mkdirSync(join(stageDir, 'model'), { recursive: true });
    stagingSessions.set(uploadId, {
      uploadId,
      stageDir,
      name: typeof body?.name === 'string' ? body.name.trim().slice(0, 32) : '',
      entry: typeof body?.entry === 'string' ? sanitizeRelativeModelPath(body.entry) : null,
      scale: Number(body?.scale) || 1,
      files: [],
      totalBytes: 0,
      createdAt: Date.now()
    });
    return { uploadId };
  }

  function appendLive2dFile(uploadId, relPath, buffer) {
    const session = stagingSessions.get(uploadId);
    if (!session) throw Object.assign(new Error('上传会话已过期或不存在，请重新选择文件夹。'), { status: 404 });
    const rel = sanitizeRelativeModelPath(relPath);
    if (!rel) return { skipped: true };
    if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > MAX_LIVE2D_FILE_BYTES) {
      throw Object.assign(new Error(`文件 ${rel} 体积无效或超过 80 MB 上限。`), { status: 400 });
    }
    if (session.files.length >= MAX_LIVE2D_FILES) {
      throw Object.assign(new Error(`单个 Live2D 模型文件数不能超过 ${MAX_LIVE2D_FILES} 个。`), { status: 400 });
    }
    if (session.totalBytes + buffer.length > MAX_LIVE2D_TOTAL_BYTES) {
      throw Object.assign(new Error('Live2D 模型总大小不能超过 250 MB。'), { status: 400 });
    }
    const modelRoot = resolve(session.stageDir, 'model');
    const target = resolve(modelRoot, ...rel.split('/'));
    if (!target.startsWith(modelRoot + sep)) {
      throw Object.assign(new Error('非法模型文件路径。'), { status: 400 });
    }
    atomicWrite(target, buffer);
    session.files.push(rel);
    session.totalBytes += buffer.length;
    return { ok: true, path: rel, bytes: buffer.length };
  }

  function finishLive2dUpload(body) {
    const uploadId = String(body?.uploadId || '');
    const session = stagingSessions.get(uploadId);
    if (!session) throw Object.assign(new Error('上传会话已过期或不存在，请重新选择文件夹。'), { status: 404 });
    stagingSessions.delete(uploadId);

    const cleanup = () => {
      try { rmSync(session.stageDir, { recursive: true, force: true }); } catch {}
    };

    try {
      const name = (typeof body?.name === 'string' ? body.name.trim() : session.name || '').slice(0, 32);
      if (!name) throw Object.assign(new Error('请填写 Live2D 模型名称（最多 32 字）。'), { status: 400 });
      if (!session.files.length) throw Object.assign(new Error('未上传任何有效的 Live2D 模型文件。'), { status: 400 });

      let entryRel = (typeof body?.entry === 'string' ? sanitizeRelativeModelPath(body.entry) : null) || session.entry;
      if (!entryRel || !session.files.includes(entryRel)) {
        entryRel = session.files.find(f => /\.model3?\.json$/i.test(f)) || session.files.find(f => /model\.json$/i.test(f)) || null;
      }
      if (!entryRel) throw Object.assign(new Error('未找到 Live2D 入口配置（.model.json 或 .model3.json）。'), { status: 400 });

      const id = `l2d-${randomBytes(4).toString('hex')}`;
      const finalDir = join(rootDir, id);
      renameSync(session.stageDir, finalDir);
      const modelRoot = join(finalDir, 'model');
      enrichModel3Manifest(modelRoot, entryRel, session.files);
      const live2dCatalog = readLive2dCatalog(modelRoot, entryRel);
      const moodBindings = suggestLive2dMoodBindings(live2dCatalog);
      const thumbRel = pickLive2dThumbnail(session.files);

      const scaleNum = Number(body?.scale ?? session.scale);
      const scale = Number.isFinite(scaleNum) ? Math.max(0.4, Math.min(2.2, Math.round(scaleNum * 100) / 100)) : 1;
      const now = Date.now();
      const record = {
        id,
        name,
        kind: 'live2d',
        scale,
        files: {},
        live2dEntry: `model/${entryRel}`,
        live2dCatalog,
        moodBindings,
        thumbnail: thumbRel ? `model/${thumbRel}` : null,
        sourceUrl: null,
        createdAt: now,
        updatedAt: now
      };
      const pets = loadRaw();
      pets.unshift(record);
      saveRaw(pets);
      return { pet: toPublic(record), pets: pets.map(toPublic) };
    } catch (err) {
      cleanup();
      throw err;
    }
  }

  async function importLive2dUrl(body, fetchImpl = globalThis.fetch) {
    const rawUrl = String(body?.url || '').trim();
    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      throw Object.assign(new Error('请输入有效的 Live2D 模型链接（以 .model.json 或 .model3.json 结尾）。'), { status: 400 });
    }
    if (!['https:', 'http:'].includes(parsedUrl.protocol) || isBlockedHost(parsedUrl.hostname)) {
      throw Object.assign(new Error('仅支持从公网 HTTP/HTTPS 地址导入 Live2D 模型。'), { status: 400 });
    }
    if (!/\.json$/i.test(parsedUrl.pathname)) {
      throw Object.assign(new Error('链接需要指向 .model.json 或 .model3.json 配置文件。'), { status: 400 });
    }

    const fetchWithTimeout = async url => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 20_000);
      try {
        const res = await fetchImpl(url, { signal: ctrl.signal, redirect: 'follow' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return Buffer.from(await res.arrayBuffer());
      } finally {
        clearTimeout(timer);
      }
    };

    const manifestBuf = await fetchWithTimeout(parsedUrl.toString()).catch(err => {
      throw Object.assign(new Error(`拉取 Live2D 配置文件失败：${err.message}`), { status: 502 });
    });
    let manifest;
    try {
      manifest = JSON.parse(manifestBuf.toString('utf8'));
    } catch {
      throw Object.assign(new Error('Live2D 配置文件不是有效的 JSON。'), { status: 400 });
    }

    const entryName = sanitizeRelativeModelPath(posix.basename(parsedUrl.pathname)) || 'model.json';
    const refs = extractLive2dReferencedFiles(manifest);
    const downloaded = [{ path: entryName, buffer: manifestBuf }];

    let idx = 0;
    const concurrency = 6;
    const failedCore = [];
    const worker = async () => {
      while (idx < refs.length) {
        const relRaw = refs[idx++];
        const cleanRel = sanitizeRelativeModelPath(relRaw);
        if (!cleanRel) continue;
        let targetUrl;
        try {
          targetUrl = new URL(relRaw, parsedUrl);
        } catch { continue; }
        if (!['https:', 'http:'].includes(targetUrl.protocol) || isBlockedHost(targetUrl.hostname)) continue;
        try {
          const buf = await fetchWithTimeout(targetUrl.toString());
          if (buf.length > MAX_LIVE2D_FILE_BYTES) continue;
          downloaded.push({ path: cleanRel, buffer: buf });
        } catch {
          if (/\.(?:moc3?|png|webp|jpg|jpeg)$/i.test(cleanRel)) failedCore.push(cleanRel);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, refs.length) }, worker));

    const hasMoc = downloaded.some(f => /\.moc3?$/i.test(f.path));
    const hasTexture = downloaded.some(f => /\.(?:png|webp|jpg|jpeg)$/i.test(f.path));
    if (!hasMoc || !hasTexture) {
      throw Object.assign(
        new Error(`Live2D 核心资源下载不完整（缺少模型网格或贴图${failedCore.length ? '：' + failedCore[0] : ''}）。`),
        { status: 502 }
      );
    }

    const derivedName = (body?.name || '').trim() || entryName.replace(/\.model3?\.json$|\.json$/i, '') || 'Live2D 看板娘';
    return saveLive2d({
      name: derivedName.slice(0, 32),
      scale: body?.scale || 1,
      entry: entryName,
      sourceUrl: parsedUrl.toString(),
      files: downloaded
    });
  }

  function updateBindings(id, rawBindings) {
    if (!id || !/^[a-z0-9_-]{6,40}$/i.test(id)) {
      throw Object.assign(new Error('桌宠编号无效。'), { status: 400 });
    }
    const pets = loadRaw();
    const idx = pets.findIndex(p => p.id === id);
    if (idx < 0) throw Object.assign(new Error('找不到该自定义桌宠。'), { status: 404 });
    const normalized = normalizeMoodBindings(rawBindings);
    if (!normalized) throw Object.assign(new Error('触发配置格式无效。'), { status: 400 });
    pets[idx] = { ...pets[idx], moodBindings: normalized, updatedAt: Date.now() };
    saveRaw(pets);
    return { ok: true, pet: toPublic(pets[idx]), pets: pets.map(toPublic) };
  }

  function normalizeToggles(body) {
    const list = arr => Array.isArray(arr)
      ? [...new Set(arr.filter(v => typeof v === 'string' && v.trim()).map(v => v.trim().slice(0, 120)))].slice(0, 40)
      : [];
    return { accessories: list(body?.accessories), scenes: list(body?.scenes) };
  }

  function backupSettings() {
    return loadRaw().filter(pet => pet.kind === 'live2d').map(({ id, moodBindings, savedToggles }) =>
      ({ id, moodBindings, savedToggles }));
  }

  function planSettings(settings) {
    if (!Array.isArray(settings)) throw Error('备份中的桌宠设置无效。');
    const entries = new Map(settings.map(item => [item?.id, item]));
    const pets = loadRaw();
    for (const pet of pets) {
      if (pet.kind !== 'live2d' || !entries.has(pet.id)) continue;
      const item = entries.get(pet.id);
      pet.moodBindings = normalizeMoodBindings(item.moodBindings);
      pet.savedToggles = normalizeToggles(item.savedToggles);
      pet.updatedAt = Date.now();
      entries.delete(pet.id);
    }
    return { file: indexPath, text: entries.size < settings.length ? JSON.stringify({ version: 1, pets }, null, 2) : null,
      missing: entries.size };
  }

  function updateLive2dState(id, body) {
    if (!id || !/^[a-z0-9_-]{6,40}$/i.test(id)) {
      throw Object.assign(new Error('桌宠编号无效。'), { status: 400 });
    }
    const pets = loadRaw();
    const idx = pets.findIndex(p => p.id === id);
    if (idx < 0) throw Object.assign(new Error('找不到该自定义桌宠。'), { status: 404 });
    const savedToggles = normalizeToggles(body);
    pets[idx] = { ...pets[idx], savedToggles, updatedAt: Date.now() };
    saveRaw(pets);
    return { ok: true, pet: toPublic(pets[idx]), pets: pets.map(toPublic) };
  }

  function remove(id) {
    if (!id || !/^[a-z0-9_-]{6,40}$/i.test(id)) {
      throw Object.assign(new Error('桌宠编号无效。'), { status: 400 });
    }
    const pets = loadRaw();
    const idx = pets.findIndex(p => p.id === id);
    if (idx < 0) throw Object.assign(new Error('找不到该自定义桌宠。'), { status: 404 });
    pets.splice(idx, 1);
    saveRaw(pets);
    try { rmSync(join(rootDir, id), { recursive: true, force: true }); } catch {}
    return { ok: true, pets: pets.map(toPublic) };
  }

  function resolveAsset(id, relPath) {
    if (!/^[a-z0-9_-]{6,40}$/i.test(id || '')) return null;
    const cleanRel = sanitizeRelativeModelPath(relPath) || (/^[a-z0-9_-]+\.(?:png|gif|webp|jpg|jpeg|svg)$/i.test(relPath || '') ? relPath : null);
    if (!cleanRel) return null;
    const petRoot = resolve(rootDir, id);
    const filePath = resolve(petRoot, ...cleanRel.split('/'));
    if (!filePath.startsWith(petRoot + sep) || !existsSync(filePath)) return null;
    const ext = extname(cleanRel).toLowerCase();
    return { path: filePath, mime: petAssetMime(cleanRel), isSvg: ext === '.svg' };
  }

  function exportPack(id) {
    const pets = loadRaw();
    const pet = pets.find(p => p.id === id);
    if (!pet) throw Object.assign(new Error('找不到该自定义桌宠。'), { status: 404 });
    if (pet.kind === 'live2d') {
      throw Object.assign(new Error('Live2D 模型包含多层级资源目录，暂不支持导出为单文件形象包。'), { status: 400 });
    }
    const assets = {};
    for (const st of PET_STATES) {
      const filename = pet.files?.[st];
      if (!filename) continue;
      const resolved = resolveAsset(pet.id, filename);
      if (!resolved) continue;
      const mime = resolved.mime.split(';')[0];
      assets[st] = `data:${mime};base64,${readFileSync(resolved.path).toString('base64')}`;
    }
    return {
      format: 'morai-pet-pack',
      version: 1,
      name: pet.name,
      kind: pet.kind || 'image',
      scale: pet.scale || 1,
      spriteConfig: pet.spriteConfig || null,
      creatorSpec: pet.creatorSpec || null,
      assets
    };
  }

  return {
    list,
    versions: () => loadRaw().map(({ id, updatedAt }) => [id, updatedAt]),
    backupSettings,
    planSettings,
    save,
    saveLive2d,
    startLive2dUpload,
    appendLive2dFile,
    finishLive2dUpload,
    importLive2dUrl,
    updateBindings,
    updateLive2dState,
    remove,
    resolveAsset,
    exportPack
  };
}
