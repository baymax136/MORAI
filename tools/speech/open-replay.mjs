import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { acceptDictation, dictationPrompt, foregroundRanges, prepareDictation, jointPrompt, restoreAddress, supportedVersions } from '../../lib/speech-open.mjs';
import { normalizeSpokenNumbers } from '../../public/speech-text.js';
import { compareReplay } from './compare-replay.mjs';

const manifest = JSON.parse(readFileSync(new URL('./open-models.json', import.meta.url)));
const asrName = /^(?:(?:small|large|stream)-(?:modified|greedy)|(?:ctc|ow)-(?:zho|cmn))$/;

async function verifyModel(root, name) {
  const files = {};
  for (const [path, expected] of Object.entries(manifest[name].files)) {
    const filename = basename(path);
    const local = join(root, name, filename);
    const hash = createHash(expected.length === 40 ? 'sha1' : 'sha256');
    if (expected.length === 40) hash.update('blob ' + (await stat(local)).size + '\0');
    for await (const block of createReadStream(local)) hash.update(block);
    if (hash.digest('hex') !== expected) throw Error('模型文件校验失败 ' + filename);
    files[filename] = local;
  }
  return files;
}

function helper(python, script, args, header, pcm) {
  return new Promise((resolveRows, reject) => {
    const executable = fileURLToPath(new URL(script, import.meta.url));
    const child = spawn(python, ['-B', executable, ...args], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'],
      env: { ...process.env, PYTHONUTF8: '1', HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1' }
    });
    let data = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { data += chunk; });
    child.on('error', reject);
    child.stdin.on('error', error => { if (error.code !== 'EPIPE') reject(error); });
    child.on('close', status => {
      if (status !== 0) return reject(Error(script + ' 执行失败'));
      try {
        // ESPnet can print an optional Flash Attention notice to stdout.
        const prefix = 'MORAI_RESULT=';
        const records = data.split(/\r?\n/).filter(line => line.startsWith(prefix));
        if (!records.length) throw Error();
        resolveRows(records.map(line => JSON.parse(line.slice(prefix.length))));
      } catch {
        reject(Error(script + ' 返回格式错误'));
      }
    });
    child.stdin.write(JSON.stringify(header) + '\n');
    child.stdin.end(pcm);
  });
}

export function openGroups({pcm, segments}, names) {
  const groups = {};
  const duration = pcm.length / 32;
  for (const name of names) {
    if (name === 'near') groups.near = foregroundRanges(pcm);
    else if (name === 'phone') groups.phone = segments.map(row => [row.start, row.end]);
    else if (name === 'full') {
      groups.full = [];
      for (let at = 0; at < duration; at += 22000) groups.full.push([at, Math.min(at + 22000, duration)]);
    } else throw Error('分段可选 near、phone 或 full');
    if (!groups[name].length) throw Error('缺少可用的录音片段');
  }
  return groups;
}

// Limit each local request. Truncated output is never used to replace a draft.
export function editorBatches(parts) {
  const batches = [];
  for (const [i, part] of parts.entries()) {
    if (!part || part.length > 800) continue;
    const last = batches.at(-1);
    if (!last || last.start + last.parts.length !== i || last.size + part.length + 1 > 800) {
      batches.push({ start: i, parts: [part], size: part.length });
    } else {
      last.parts.push(part);
      last.size += part.length + 1;
    }
  }
  return batches;
}

// The domain vocabulary is taken from the two existing normalization
// modules. No recording, comparison target, app config or chat is read here.
function glossary() {
  const terms = new Set();
  for (const module of ['speech-tools.js','speech-format.js']) {
    const text = readFileSync(new URL('../../public/' + module, import.meta.url), 'utf8');
    const source = text.replace(/\/\/.*/g, '');
    for (const word of source.match(/(?<![A-Za-z])[A-Z][A-Za-z0-9]{1,18}(?![A-Za-z])/g) || [])
      terms.add(word);
  }
  return [...terms].sort().join(', ');
}

export function jointBatches(sources) {
  if (sources.length !== 3 || sources.some(parts => parts.length !== sources[0].length))
    throw Error('三路复核必须采用相同的录音片段');
  const batches = [];
  let start = 0;
  while (start < sources[0].length) {
    let end = start, size = 0;
    while (end < sources[0].length) {
      const extra = sources.reduce((sum, parts) => sum + parts[end].length + 1, 0);
      if (size + extra > 2100) break;
      size += extra;
      end++;
    }
    if (end === start) {
      batches.push({ sources: sources.map(parts => parts.slice(start, start + 1)) });
      start++;
      continue;
    }
    const pieces = sources.map(parts => parts.slice(start, end));
    const draft = pieces.map((parts, i) => 'ABC'[i] + ':\n' + parts.join('\n')).join('\n\n');
    batches.push({ sources: pieces, draft });
    start = end;
  }
  return batches;
}

async function jointReplay(rows, editor, python, server, modelPath) {
  const batches = [];
  for (const layout of new Set(rows.map(row => row.type))) {
    const inputs = rows.filter(row => row.type === layout).map(row => row.base);
    for (const item of jointBatches(inputs)) batches.push({ layout, ...item });
  }
  const drafts = batches.filter(item => item.draft).map(item => item.draft);
  const answers = drafts.length ? await helper(python, 'open_editor.py', [server, modelPath],
    { prompt: jointPrompt + glossary(), drafts }) : [];
  if (answers.length !== drafts.length) throw Error('三路复核结果数量不一致');
  const lanes = [];
  for (const layout of new Set(batches.map(b => b.layout))) {
    const suggestions = [], accepted = [];
    let seconds = 0, skipped = 0;
    for (const {sources, draft} of batches.filter(b => b.layout === layout)) {
      const base = supportedVersions(...sources);
      const reply = draft && answers.shift();
      seconds += reply?.seconds || 0;
      if (reply?.stop !== 'stop' || !reply.output.trim() || reply.output.length > 6000) {
        skipped++;
        suggestions.push(...base);
        accepted.push(...base);
        continue;
      }
      const preview = restoreAddress(reply.output, sources);
      suggestions.push(preview);
      accepted.push(...acceptDictation(base, preview).parts);
    }
    const label = 'joint/' + layout + '/' + editor;
    console.log(label, '整理 ' + seconds.toFixed(2) + ' 秒，跳过 ' + skipped + ' 批');
    lanes.push([label + '/待人工核对', suggestions.join('\n')], [label + '/校验后', accepted.join('')]);
  }
  return lanes;
}

export async function openReplay(sample, args) {
  const { values: options } = parseArgs({ args, options: {
    root: {type:'string'}, python: {type:'string',default:'python'},
    asr: {type:'string'}, layouts: {type:'string',default:'near'}, joint: {type:'boolean'},
    editors: {type:'string'}, server: {type:'string'}, reference: {type:'string'}, text: {type:'boolean'}
  } });
  if (!options.root) throw Error('需用 --root 指定已下载并校验的模型目录');
  const jointDefaults = options.layouts === 'near' ? 'large-modified,ctc-cmn,ow-zho' : 'large-modified,ctc-zho,ow-cmn';
  const defaults = options.joint ? jointDefaults : 'large-modified';
  const models = (options.asr || defaults).split(',');
  const editors = options.editors?.split(',') || (options.joint ? ['apertus'] : []);
  if (options.joint && (models.length !== 3 || !models[0].startsWith('large-') ||
      !models[1].startsWith('ctc-') || !models[2].startsWith('ow-')))
    throw Error('三路复核需要依次指定 large、ctc 和 ow');
  if (models.some(id => !asrName.test(id)) || editors.some(id => !['apertus','olmo'].includes(id)))
    throw Error('请选择清单中的开源识别或整理模型');
  if (editors.length && !options.server) throw Error('需用 --server 指定本机 llama-server 程序路径');
  const root = resolve(options.root);
  const files = {};
  for (const name of new Set([...models.map(s => s.split('-')[0]), ...editors]))
    files[name] = await verifyModel(root, name);
  const groups = openGroups(sample, options.layouts.split(','));
  const started = performance.now();
  const rows = await helper(options.python, 'open_asr.py', [root], { models, groups }, sample.pcm);
  const expected = models.flatMap(name => Object.keys(groups).map(layout => [name, layout]));
  if (rows.length !== expected.length || rows.some((row, i) => row.model !== expected[i][0] ||
      row.type !== expected[i][1] || row.segments.length !== groups[row.type].length))
    throw Error('识别结果与录音片段不一致');
  const lanes = [], batches = [];
  for (const row of rows) {
    const label = row.model + '/' + row.type;
    row.base = prepareDictation(row.segments);
    lanes.push([label + '/原始', row.segments.join('')], [label + '/规则', row.base.join('')]);
    console.log(label, row.segments.length + ' 段，识别 ' + row.seconds.toFixed(2) + ' 秒');
    for (const batch of editorBatches(row.base)) batches.push({row, ...batch});
  }
  for (const editor of editors) {
    const modelPath = Object.values(files[editor])[0];
    if (options.joint) {
      lanes.push(...await jointReplay(rows, editor, options.python, resolve(options.server), modelPath));
      continue;
    }
    if (!batches.length) continue;
    const answers = await helper(options.python, 'open_editor.py', [resolve(options.server), modelPath], {
      prompt: dictationPrompt, drafts: batches.map(b => b.parts.join('\n'))
    });
    if (answers.length !== batches.length) throw Error('整理结果数量不一致');
    for (const row of rows) {
      const parts = row.base.slice();
      let changed = 0, rejected = 0, seconds = 0;
      for (const [i, batch] of batches.entries()) {
        if (batch.row !== row) continue;
        const reply = answers[i];
        const safe = acceptDictation(batch.parts, reply.stop === 'stop' ? reply.output : '');
        parts.splice(batch.start, batch.parts.length, ...safe.parts);
        changed += safe.changed;
        rejected += safe.rejected;
        seconds += reply.seconds;
      }
      const label = [row.model,row.type,editor].join('/');
      console.log(label, '整理 ' + seconds.toFixed(2) + ' 秒，修改 ' + changed + ' 段，拒绝 ' + rejected + ' 段');
      lanes.push([label, parts.join('')]);
    }
  }
  console.log('本地复测用时 ' + ((performance.now() - started) / 1000).toFixed(2) + ' 秒，含模型启动，不含文件校验');
  // The comparison target is deliberately not read until all subprocesses exited.
  if (options.reference) {
    const goal = readFileSync(options.reference === '-' ? 0 : options.reference, 'utf8');
    const candidates = lanes.map(([k,text]) => [k,{text:normalizeSpokenNumbers(text.normalize('NFKC'))}]);
    console.table(compareReplay(goal, {segments:[]}, candidates).slice(1));
  }
  if (options.text) for (const [label, text] of lanes) console.log(label, text.replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, ''));
}

