import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { managedVideoBinary, systemVideoTools } from './workspace-video-tools.mjs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const desktop = process.env.MORAI_DESKTOP_LAUNCHER === '1';
let binary, probe, toolSource, hardware;
let initialized, preparing = false, preparationFailed = false, stamp;
function toolStamp(file) {
  try {
    const st = statSync(file, { throwIfNoEntry: false });
    return st?.isFile() ? st.size + '-' + st.ctimeMs : undefined;
  } catch { return undefined; }
}

async function tryTool(file, system) {
  binary = file;
  hardware = undefined;
  toolSource = system ? '系统' : '独立';
  probe = process.env.MORAI_FFPROBE_PATH || (system && join(dirname(file), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'));
  const result = await smokeTest();
  stamp = toolStamp(file);
  return result;
}
async function selectTool() {
  for (const file of systemVideoTools()) {
    try {
      if ((await stat(file)).isFile()) return await tryTool(file, true);
    } catch { /* Missing filters or an unusable build. Try the next one. */ }
  }
  const file = await managedVideoBinary({ allowDownload: desktop && process.env.MORAI_VIDEO_DOWNLOAD !== '0' });
  return tryTool(file, false);
}

export function checkVideoTranscoding() {
  if (initialized && !preparing && !preparationFailed && (!stamp || toolStamp(binary) !== stamp)) initialized = undefined;
  if (initialized) return initialized;
  preparing = true;
  preparationFailed = false;
  if (desktop) console.log('视频自检 · 正在准备转码组件');
  initialized = selectTool().then(result => {
    if (desktop) console.log('视频自检 · ' + result);
    return result;
  }).catch(err => {
    if (desktop) console.log('视频自检 · 转码未就绪');
    preparationFailed = true;
    setTimeout(() => { initialized = undefined; }, 60000).unref();
    throw err;
  }).finally(() => { preparing = false; });
  return initialized;
}
const segmentSeconds = 2;
const profiles = [[360, 500], [480, 1000], [720, 2000], [1080, 4000]];
const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 24);
const failure = status => Object.assign(Error('视频流暂不可用。'), { status });
const cache = new Map(), jobs = new Map(), queue = [];
let used = 0, running = 0;
const budget = 96 * 1024 ** 2;

// Keep derived media in memory only, with one budget for all users. Authorization
// and file identity checks happen before every lookup, including cache hits.
function evict(key) {
  used -= cache.get(key).size;
  cache.delete(key);
}
setInterval(() => {
  for (const [key, entry] of cache) if (entry.until < Date.now()) evict(key);
}, 60_000).unref();

function pump() {
  while (running < 3 && queue.length) {
    const job = queue.shift();
    if (job.scope.signal.aborted) { job.reject(failure(499)); continue; }
    running++;
    job.run(job.scope.signal).then(result => {
      if (!job.scope.signal.aborted) {
        const size = (result.bytes?.length || 0) + 4096;
        while (used + size > budget) evict(cache.keys().next().value);
        cache.set(job.key, { result, size, until: Date.now() + 600_000 });
        used += size;
      }
      job.resolve(result);
    }, job.reject).finally(() => { running--; pump(); });
  }
}

async function work(key, res, run) {
  if (res.destroyed) throw failure(499);
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit.result;
  }
  let job = jobs.get(key);
  if (!job) {
    if (queue.length >= 24) throw failure(503);
    const { promise, resolve, reject } = Promise.withResolvers();
    job = { key, run, promise, resolve, reject, count: 0, scope: new AbortController() };
    jobs.set(key, job);
    queue.push(job);
    pump();
  }
  job.count++;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    if (--job.count === 0) {
      jobs.delete(key);
      job.scope.abort();
    }
  };
  res.once('close', release);
  try { return await job.promise; }
  finally { res.off('close', release); release(); }
}

const formats = { '.mp4': 'mov', '.m4v': 'mov', '.mov': 'mov', '.webm': 'matroska', '.mkv': 'matroska', '.ogv': 'ogg' };
const input = (url, format, local) => ['-protocol_whitelist', local ? 'file' : 'http,tcp', '-f', format, '-i', url];

// A standalone FFmpeg is enough when FFprobe is missing. Read one frame
// after autorotation, never use the human-readable stream description as a path.
async function inspectWithDecoder(source, signal) {
  const { stderr } = await execute(binary, [
    '-hide_banner', '-nostdin', '-loglevel', 'info', '-threads', '2', ...source,
    '-map', '0:v:0', '-an', '-frames:v', '1', '-vf', 'showinfo=checksum=0', '-f', 'null', '-'
  ], { signal, windowsHide: true, timeout: 8000, maxBuffer: 256 * 1024 });
  const time = /^  Duration: (\d+):(\d+):([\d.]+),[^\r\n]*?bitrate: (\d+|N\/A)/m.exec(stderr);
  const dimensions = /^\[Parsed_showinfo_\d+ @ [^\]]+\] n:\s*0\s[^\r\n]*?\bs:(\d+)x(\d+)\s/m.exec(stderr);
  const rate = /^\[Parsed_showinfo_\d+ @ [^\]]+\] config in [^\r\n]*frame_rate: (\d+\/\d+)/m.exec(stderr);
  if (!time || !dimensions) throw failure(422);
  const duration = Number(time[1]) * 3600 + Number(time[2]) * 60 + Number(time[3]);
  const codec = /^  Stream #[^\r\n]*?: Video: (\w+)/m.exec(stderr)?.[1] || '';
  return { format: { duration, bit_rate: Number(time[4]) * 1000 }, streams: [{
    codec_type: 'video', codec_name: codec, width: +dimensions[1], height: +dimensions[2],
    avg_frame_rate: rate?.[1] || '25/1'
  }] };
}

async function metadata(source, signal) {
  if (probe) {
    try {
      const { stdout } = await execute(probe, ['-v', 'error', '-show_entries',
        'format=duration,bit_rate:stream=codec_type,codec_name,width,height,avg_frame_rate:stream_side_data=rotation',
        '-of', 'json', ...source], { signal, windowsHide: true, timeout: 8000, maxBuffer: 128 * 1024 });
      const meta = JSON.parse(stdout);
      if (meta?.format && Array.isArray(meta.streams) && meta.streams.some(s => s.codec_type === 'video' && s.width && s.height)) return meta;
      if (preparing) probe = null;
    } catch (err) {
      signal.throwIfAborted();
      if (preparing || ['ENOENT', 'EACCES', 'ENOEXEC'].includes(err.code)) probe = null;
    }
  }
  return inspectWithDecoder(source, signal);
}

async function inspect(source, signal) {
  const { format, streams } = await metadata(source, signal);
  const video = streams.find(s => s.codec_type === 'video');
  const duration = Number(format.duration);
  if (!video?.width || !video.height || !(duration > 0 && duration <= 86400)) throw failure(422);
  let { width, height } = video;
  if (video.side_data_list?.some(s => Math.abs(s.rotation) === 90)) [width, height] = [height, width];
  const [num, den] = (video.avg_frame_rate || '25/1').split('/').map(Number);
  const fps = Math.max(1, Math.min(30, Math.round(num / den) || 25));
  const levels = [];
  for (const [quality, rate] of profiles) {
    const scale = Math.min(1, quality / Math.min(width, height), Math.ceil(quality * 16 / 9) / Math.max(width, height));
    const even = n => Math.max(2, Math.round(n * scale / 2) * 2);
    levels.push({ quality, rate, width: even(width), height: even(height) });
    if (scale === 1) break;
  }
  return { duration, fps, levels, bitrate: Number(format.bit_rate) || 0, codec: video.codec_name };
}

async function chooseEncoder() {
  if (process.env.MORAI_VIDEO_HW === '0') return;
  const candidates = process.platform === 'darwin' ? ['h264_videotoolbox'] :
    ['h264_nvenc', 'h264_qsv', 'h264_amf'];
  for (const codec of candidates) {
    try {
      await execute(binary, ['-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=size=640x360',
        '-frames:v', '1', '-c:v', codec, '-f', 'null', '-'], { windowsHide: true, timeout: 3500 });
      return codec;
    } catch {}
  }
}

async function encode(source, meta, level, index, signal) {
  const start = index * segmentSeconds;
  const { width, height, rate } = level;
  const audio = rate === 500 ? 48 : 96;
  const target = Math.floor(rate * 0.9) - audio;
  // Fixed timestamps and an IDR at each boundary let a player jump directly to
  // an unencoded position, or change rendition without re-encoding the prefix.
  async function render(codec) {
    const { stdout } = await execute(binary, [
      '-nostdin', '-loglevel', 'error', '-threads', '2', '-ss', String(start), ...source,
      '-t', String(Math.min(segmentSeconds, meta.duration - start)),
      '-map', '0:v:0', '-map', '0:a:0?', '-sn', '-dn', '-map_metadata', '-1',
      '-vf', 'scale=' + width + ':' + height + ':flags=fast_bilinear,setsar=1,fps=' + meta.fps + ',format=yuv420p',
      '-c:v', codec, ...(codec === 'libx264' ? ['-preset', 'veryfast', '-threads', '3'] :
        codec === 'h264_nvenc' ? ['-preset', 'p2'] : []),
      '-g', String(meta.fps * segmentSeconds), '-bf', '0', '-b:v', target + 'k',
      '-maxrate', target + 'k', '-bufsize', Math.floor(target * 0.75) + 'k',
      '-c:a', 'aac', '-ar', '48000', '-b:a', audio + 'k', '-ac', '2',
      '-output_ts_offset', String(start + 1), '-muxdelay', '0', '-f', 'mpegts', 'pipe:1'
    ], { signal, windowsHide: true, encoding: 'buffer', timeout: 20000, maxBuffer: 3 * 1024 ** 2 });
    if (!stdout.length) throw failure(422);
    return { bytes: stdout, encoder: codec };
  }
  const codec = await (hardware ??= chooseEncoder());
  signal.throwIfAborted();
  if (codec) {
    try { return await render(codec); }
    catch { signal.throwIfAborted(); hardware = Promise.resolve(); }
  }
  return render('libx264');
}

// Exercise the real probe, resize and transport stream encoder using only a
// short synthetic portrait clip. No workspace file or name enters the report.
async function smokeTest() {
  const root = await mkdtemp(join(tmpdir(), 'morai-video-check-'));
  try {
    const file = join(root, 'sample.mp4');
    const codec = await (hardware ??= chooseEncoder());
    const sample = encoder => execute(binary, ['-nostdin', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i',
      'color=size=720x1280:rate=24:duration=0.5', '-c:v', encoder, '-movflags', '+faststart', file],
    { timeout: 12000, windowsHide: true });
    if (codec) {
      try { await sample(codec); }
      catch { hardware = Promise.resolve(); await sample('libx264'); }
    } else await sample('libx264');
    const source = input(file, 'mov', true);
    const signal = AbortSignal.timeout(20000);
    const meta = await inspect(source, signal);
    if (meta.levels.length !== 3 || meta.levels[0].width !== 360) throw failure(422);
    const segment = await encode(source, meta, meta.levels[0], 0, signal);
    if (segment.bytes[0] !== 0x47 || segment.bytes.length % 188 !== 0) throw failure(422);
    const encoder = segment.encoder === 'h264_videotoolbox' ? 'Apple' : segment.encoder === 'libx264' ? 'CPU' : 'GPU';
    return toolSource + ' FFmpeg · ' + (probe ? 'FFprobe' : '单程序探测') + ' · ' + encoder + ' 切片通过';
  } finally { await rm(root, { force: true, recursive: true, maxRetries: 3 }); }
}

export function videoSelector(req) {
  return new URL(req.url, 'http://localhost').searchParams.get('__morai_hls');
}

function send(res, type, bytes) {
  if (res.destroyed) return;
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'private, no-store', 'Content-Length': Buffer.byteLength(bytes) });
  res.end(bytes);
}

async function stream(req, res, version, openSource, details) {
  const part = videoSelector(req);
  if (req.method !== 'GET' || !/^(?:info|[a-f0-9]{24}-(?:master\.m3u8|\d{3,4}(?:\.m3u8|-\d{1,5}\.ts)))$/.test(part)) throw failure(400);
  if (part !== 'info' && !part.startsWith(version + '-')) throw failure(412);
  const setup = checkVideoTranscoding();
  if (desktop && part === 'info' && (preparing || preparationFailed)) {
    setup.catch(() => {});
    return send(res, 'application/json', JSON.stringify({ preparing, unavailable: preparationFailed }));
  }
  await setup;
  const meta = await work(version, res, signal => openSource(signal, source => inspect(source, signal)));
  if (part === 'info') return send(res, 'application/json', JSON.stringify({ version, ...meta, ...details }));
  // Each playlist stays on the same authorized resource. Preserve its original
  // query (including a project's signed asset URL) byte-for-byte.
  const prefix = '?' + req.url.slice(req.url.indexOf('?') + 1).replace(/(?:^|&)__morai_hls=[^&]*$/, '');
  const ref = prefix + (prefix === '?' ? '' : '&') + '__morai_hls=' + version + '-';
  if (/[\r\n#]/.test(ref) || !req.url.endsWith('__morai_hls=' + part)) throw failure(400);
  const playlist = lines => send(res, 'application/vnd.apple.mpegurl', '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-INDEPENDENT-SEGMENTS\n' + lines.join('\n') + '\n');
  if (part.endsWith('-master.m3u8')) {
    return playlist(meta.levels.flatMap(l => [
      '#EXT-X-STREAM-INF:BANDWIDTH=' + l.rate * 1000 + ',RESOLUTION=' + l.width + 'x' + l.height, ref + l.quality + '.m3u8'
    ]));
  }
  const [, height, seq] = part.split('.')[0].split('-');
  const level = meta.levels.find(l => l.quality === Number(height));
  if (!level) throw failure(404);
  const count = Math.ceil(meta.duration / segmentSeconds);
  if (!seq) {
    if (count * (ref.length + 40) > 6 * 1024 ** 2) throw failure(413);
    const lines = ['#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-TARGETDURATION:' + segmentSeconds, '#EXT-X-MEDIA-SEQUENCE:0'];
    for (let i = 0; i < count; i++) {
      lines.push('#EXTINF:' + Math.min(segmentSeconds, meta.duration - i * segmentSeconds).toFixed(5) + ',', ref + height + '-' + i + '.ts');
    }
    lines.push('#EXT-X-ENDLIST');
    return playlist(lines);
  }
  if (+seq >= count) throw failure(416);
  const segment = await work(version + ':' + height + ':' + Number(seq), res, signal =>
    openSource(signal, source => encode(source, meta, level, +seq, signal)));
  res.setHeader('X-Morai-Encoder', segment.encoder);
  send(res, 'video/mp2t', segment.bytes);
}

export async function serveFileVideo(req, res, info) {
  if (info.kind !== 'video' || !Object.hasOwn(formats, info.ext)) throw failure(404);
  const st = await stat(info.fullPath, { bigint: true });
  const version = hash([info.fullPath, st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':'));
  try {
    await stream(req, res, version, (_, run) => run(input(info.fullPath, formats[info.ext], true)),
      { size: info.size, mime: info.mime });
  } catch (err) { throw failure(err.status || 503); }
}

// FFmpeg never sees an arbitrary URL or the project's credentials. This one-use
// loopback listener can only read the exact resource through the visitor's jar.
export async function serveProjectVideo(req, res, { format, request, identity }) {
  // Revalidate even a cached segment. An upstream session can expire, or a
  // project may replace a resource at the same URL without changing cookies.
  const validator = await new Promise((resolve, reject) => {
    const check = request('bytes=0-0', reply => {
      const headers = reply.headers;
      reply.destroy();
      if (![200, 206].includes(reply.statusCode) || !/^video\//i.test(headers['content-type'])) {
        return reject(failure(403));
      }
      const mime = headers['content-type'].split(';')[0].toLowerCase();
      format = new Map([['video/mp4', '.mp4'], ['video/quicktime', '.mov'], ['video/webm', '.webm'],
        ['video/x-matroska', '.mkv'], ['video/ogg', '.ogv']]).get(mime) || format;
      if (!Object.hasOwn(formats, format)) return reject(failure(415));
      resolve([format, headers.etag, headers['last-modified'], headers['content-range'] || headers['content-length']]);
    });
    const cancel = () => check.destroy();
    res.once('close', cancel);
    check.once('close', () => {
      res.off('close', cancel);
      if (res.destroyed) reject(failure(499));
    });
    check.on('error', () => reject(failure(502)));
    check.setTimeout(5000, cancel);
    check.end();
  });
  const openSource = async (signal, run) => {
    const token = '/' + randomBytes(24).toString('hex');
    const server = createServer((local, reply) => {
      if (local.url !== token || local.method !== 'GET') return reply.writeHead(403).end();
      const upstream = request(local.headers.range, response => {
        if (![200, 206].includes(response.statusCode) || !/^video\//i.test(response.headers['content-type'])) {
          response.destroy();
          return reply.writeHead(415).end();
        }
        const headers = {};
        for (const key of ['content-type', 'content-range', 'content-length', 'accept-ranges']) {
          if (response.headers[key]) headers[key] = response.headers[key];
        }
        reply.writeHead(response.statusCode, headers);
        response.on('error', () => reply.destroy());
        response.pipe(reply);
      });
      upstream.on('error', () => reply.destroy());
      reply.on('close', () => upstream.destroy());
      upstream.end();
    });
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    try {
      signal.throwIfAborted();
      return await run(input('http://127.0.0.1:' + server.address().port + token, formats[format], false));
    } finally { server.close(); server.closeAllConnections(); }
  };
  try { await stream(req, res, hash(JSON.stringify([identity, validator])), openSource, {}); }
  catch (err) { throw failure(err.status || 503); }
}
