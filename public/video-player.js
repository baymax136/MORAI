// This factory also runs in the opaque preview frame. Keep it self-contained:
// it receives a resource reader, never an API endpoint or pairing information.
export function videoEngine() {
  const buffer = video => {
    const ranges = video.buffered, now = video.currentTime;
    for (let i = 0; i < ranges.length; i++) {
      if (ranges.start(i) <= now + 0.15 && now <= ranges.end(i)) return ranges.end(i) - now;
    }
    return 0;
  };
  const query = (url, part) => url + (url.includes('?') ? '&' : '?') + '__morai_hls=' + part;
  const routes = { lan: '局域网直连', direct: '直接连接', p2p: 'WebRTC 直连', turn: 'TURN', relay: '加密中继', tunnel: '网页隧道' };
  const encoders = { h264_nvenc: 'NVIDIA', h264_qsv: 'Intel', h264_amf: 'AMD', h264_videotoolbox: 'VideoToolbox', libx264: 'CPU' };

  // The HLS demuxer only sees synthetic playlist URLs. Resolve every part
  // against the same authorized file, even if a playlist is malformed.
  function transport(Hls, options, state) {
    const { signal, read, url, route } = options;
    let ahead, relayUntil = 0;
    const reset = () => { ahead?.abort(); ahead = null; };
    signal.addEventListener('abort', reset, { once: true });
    options.video.addEventListener('seeking', reset, { signal });
    navigator.connection?.addEventListener('change', () => {
      relayUntil = 0;
      state.speed = 0;
      reset();
    }, { signal });

    async function request(part, scope, headersReceived) {
      const fragment = part.endsWith('.ts');
      const direct = () => ['p2p', 'turn'].includes(route());
      const started = performance.now();
      const relay = direct() && started < relayUntil;
      async function fetchPart(only, abort) {
        const response = await read(query(url, part), { signal: abort.signal, cache: 'no-store', relayOnly: only });
        if (!response.ok) {
          await response.body?.cancel();
          throw Object.assign(Error('HTTP ' + response.status), { code: response.status });
        }
        const first = performance.now();
        if (fragment) headersReceived?.();
        const data = fragment ? await response.arrayBuffer() : await response.text();
        abort.signal.throwIfAborted();
        const length = response.headers.get('content-length');
        if (fragment && (!data.byteLength || length && +length !== data.byteLength)) throw Error('视频片段不完整');
        return { data, first, started, end: performance.now(), encoder: response.headers.get('x-morai-encoder'), relay: only };
      }
      // A verified data channel can still carry bulk transfers very slowly.
      // Race one delayed, idempotent segment over WSS, never the entire video.
      if (relay || !fragment || !direct()) return fetchPart(relay, scope);
      const backup = new AbortController(), primary = new AbortController();
      const cancel = () => { backup.abort(); primary.abort(); };
      scope.signal.addEventListener('abort', cancel, { once: true });
      let timer;
      try {
        const winner = await Promise.any([fetchPart(false, primary), new Promise((resolve, reject) => {
          timer = setTimeout(() => resolve(fetchPart(true, backup)), 1800);
          backup.signal.addEventListener('abort', () => reject(backup.signal.reason), { once: true });
        })]);
        if (winner.relay) relayUntil = performance.now() + 30000;
        return winner;
      } finally {
        clearTimeout(timer);
        scope.signal.removeEventListener('abort', cancel);
        cancel();
      }
    }

    return class VideoLoader extends Hls.DefaultConfig.loader {
      abort() {
        if (!this.stats.loading.end) this.stats.aborted = true;
        this.scope?.abort();
      }
      destroy() { this.abort(); this.context = null; }
      load(context, config, callbacks) {
        this.context = context;
        const part = new URL(context.url).searchParams.get('__morai_hls');
        const stats = this.stats;
        stats.loading.start = performance.now();
        if (!part?.startsWith(state.meta.version + '-') || !/^[a-f0-9]{24}-(?:master\.m3u8|\d{3,4}(?:\.m3u8|-\d+\.ts))$/.test(part)) {
          return callbacks.onError({ code: 400, text: '无效的视频片段' }, context, null, stats);
        }
        const fragment = part.endsWith('.ts');
        const prefetched = ahead?.part === part ? ahead : null;
        if (fragment) {
          if (prefetched) ahead = null;
          else reset();
        }
        const scope = this.scope = prefetched?.scope || new AbortController();
        const abort = () => this.abort();
        signal.addEventListener('abort', abort, { once: true });
        const timer = setTimeout(() => {
          if (scope.signal.aborted) return;
          this.abort();
          callbacks.onTimeout(stats, context, null);
        }, fragment ? 14000 : 9000);
        const prefetch = () => {
          if (scope.signal.aborted || signal.aborted || ahead || state.speed < 2 || buffer(options.video) > 20) return;
          const seq = Number(/-(\d+)\.ts$/.exec(part)[1]) + 1;
          if (seq * 2 >= state.meta.duration) return;
          const next = part.replace(/-\d+\.ts$/, '-' + seq + '.ts');
          const controller = new AbortController();
          const promise = request(next, controller);
          promise.catch(() => {});
          ahead = { part: next, promise, scope: controller, abort: () => controller.abort() };
        };
        const result = prefetched?.promise || request(part, scope, prefetch);
        result.then(({ data, first, started, end, encoder, relay }) => {
          if (scope.signal.aborted) return;
          stats.loading.start = started;
          stats.loading.first = first;
          stats.loading.end = Math.max(first + 1, end);
          stats.loaded = stats.total = fragment ? data.byteLength : data.length;
          if (fragment) {
            state.encoder = encoders[encoder] || encoder;
            state.relay = relay;
            const rate = data.byteLength * 8 / Math.max(1, end - started) / 1000;
            state.speed = !state.speed || rate < state.speed ? rate : state.speed * 0.6 + rate * 0.4;
          }
          callbacks.onSuccess({ url: context.url, data, code: 200 }, stats, context, null);
        }, error => {
          if (!scope.signal.aborted) callbacks.onError({ code: error.code || 0, text: error.message }, context, null, stats);
        }).finally(() => { clearTimeout(timer); signal.removeEventListener('abort', abort); });
      }
    };
  }

  function controls(video, state, signal, change) {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;z-index:2147483640;width:max-content;max-width:90vw;pointer-events:none;display:none!important';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>section{display:flex;justify-content:end;gap:5px}select{min-width:0}button,select,output{font:13px/1.5 system-ui;color:white;background:#121b29db;border:1px solid #ffffff38;border-radius:9px;padding:6px 9px;pointer-events:auto}output{display:block;white-space:pre-line;overflow:auto;max-height:min(42vh,180px);margin-top:5px}output[hidden]{display:none}option{color:white;background:#121b29}</style>' +
      '<section><select aria-label="视频清晰度"><option value="auto">自动</option></select><button type="button" aria-label="播放信息" aria-controls="stats" aria-expanded="false">ⓘ</button></section><output id="stats" hidden></output>';
    const select = root.querySelector('select'), info = root.querySelector('output');
    const button = root.querySelector('button');
    let shown = false, timer, tick, press;
    function dismiss() {
      clearTimeout(timer);
      clearInterval(tick);
      shown = false;
      info.hidden = true;
      button.setAttribute('aria-expanded', 'false');
      host.style.setProperty('display', 'none', 'important');
    }
    function reveal() {
      if (!shown) tick = setInterval(update, 800);
      shown = true;
      clearTimeout(timer);
      timer = setTimeout(dismiss, info.hidden ? 3000 : 8000);
      update();
    }
    function toggle() {
      if (shown) dismiss();
      else reveal();
    }
    // Native mobile video controls can consume click. Observe a primary tap
    // without cancelling playback, scrubbing or the page's own gestures.
    video.addEventListener('pointerdown', event => {
      press = event.isPrimary && event.button === 0 ? event : null;
    }, { capture: true, signal });
    video.addEventListener('pointercancel', () => { press = null; }, { signal });
    video.addEventListener('pointerup', event => {
      const start = press;
      press = null;
      if (start?.pointerId === event.pointerId && event.button === 0 &&
          Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 10) toggle();
    }, { capture: true, signal });
    video.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') reveal();
    }, { signal });
    document.addEventListener('pointerdown', event => {
      if (shown && !event.composedPath().includes(host) && !event.composedPath().includes(video)) dismiss();
    }, { capture: true, signal });
    document.addEventListener('keydown', event => {
      if (shown && event.key === 'Escape') dismiss();
    }, { signal });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && shown) dismiss();
    }, { signal });
    select.onpointerdown = () => {
      // Cancelling the Android picker can leave the select focused with no change event.
      clearTimeout(timer);
      timer = setTimeout(dismiss, 15000);
    };
    select.onblur = () => { if (shown) reveal(); };
    select.onchange = () => {
      change(select.value);
      dismiss();
    };
    button.onclick = () => {
      if (!info.hidden) return dismiss();
      info.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      reveal();
    };
    (video.closest('dialog') || document.body).append(host);
    function place() {
      if (!shown) return;
      const rect = video.getBoundingClientRect();
      const width = Math.min(innerWidth, rect.right) - Math.max(0, rect.left);
      const hidden = !video.isConnected || !video.controls || width < 150 || rect.height < 95 ||
        rect.bottom < 0 || rect.top > innerHeight || getComputedStyle(video).visibility === 'hidden';
      if (hidden) return dismiss();
      host.style.setProperty('display', 'block', 'important');
      host.style.maxWidth = width - 16 + 'px';
      host.style.top = Math.max(0, rect.top + 8) + 'px';
      host.style.right = Math.max(0, innerWidth - rect.right + 8) + 'px';
    }
    function update() {
      if (!video.isConnected) return;
      if (state.meta && select.options.length === 1) {
        for (const level of state.meta.levels) select.add(new Option(level.quality + 'P', level.quality));
        if (state.original) select.add(new Option('原画', 'original'));
      }
      const current = state.raw ? '原画' : state.level ? state.level.quality + 'P' : '';
      select.disabled = !state.meta;
      select.options[0].textContent = state.raw && !state.meta ? '原画' : '自动' + (current ? ' · ' + current : '');
      if (!info.hidden) {
        const rate = state.raw ? state.meta?.bitrate / 1e6 : state.level?.rate / 1000;
        info.textContent = [
          '线路　' + (routes[state.relay ? 'relay' : state.route()] || '已配对连接'),
          '画质　' + (current || '加载中') + (rate ? ' · ' + rate.toFixed(1) + ' Mbps' : ''),
          '有效速度　' + (!state.raw && state.speed ? state.speed.toFixed(2) + ' Mbps' : '—'),
          '已缓冲　' + buffer(video).toFixed(1) + ' 秒',
          '编码　' + (state.raw ? '原始文件' : state.encoder || '自动'),
          ...(state.note ? ['转码　' + state.note] : []),
          '卡顿　' + state.stalls + ' 次'
        ].join('\n');
      }
      place();
    }
    const observer = new ResizeObserver(place);
    observer.observe(video);
    window.addEventListener('scroll', place, { capture: true, signal });
    window.addEventListener('resize', place, { signal });
    signal.addEventListener('abort', () => { observer.disconnect(); dismiss(); host.remove(); }, { once: true });
    update();
    return update;
  }

  async function mount(video, opts) {
    const { url, signal, local, original, native, load, error, read = fetch, route = () => local ? 'lan' : 'tunnel' } = opts;
    if (signal.aborted) return;
    let hls, retry, stall, library, lastStall = -Infinity, selection = 'auto', fallback = false, playing = false, retries = 0, generation = 0;
    const state = { original, route, stalls: 0, speed: 0, raw: false };
    const update = controls(video, state, signal, change);
    function reset() {
      clearTimeout(retry);
      clearTimeout(stall);
      hls?.destroy();
      hls = null;
    }
    signal.addEventListener('abort', reset, { once: true });
    function resume(position, play) {
      if (position > 0) video.currentTime = position;
      if (play) void video.play().catch(() => {});
    }
    async function raw(position, play, failed = false) {
      const id = ++generation;
      reset();
      if (!original || failed && fallback) return error?.();
      if (failed) {
        fallback = true;
        state.note = '切片播放失败，已回到原画';
      }
      try {
        const src = await original();
        if (id !== generation || signal.aborted) return;
        if (!src) return error?.();
        state.raw = true;
        state.relay = false;
        if (video.getAttribute('src') !== src) video.src = src;
        resume(position, play);
        update();
      } catch { if (!signal.aborted) error?.(); }
    }
    function change(value) {
      selection = value;
      if (value === 'original') return void raw(video.currentTime, !video.paused);
      if (hls) {
        hls.currentLevel = value === 'auto' ? -1 : state.meta.levels.findIndex(l => l.quality === +value);
      } else void adaptive(video.currentTime, !video.paused);
    }
    video.addEventListener('playing', () => { clearTimeout(stall); playing = true; retries = 0; }, { signal });
    video.addEventListener('waiting', () => {
      if (video.seeking || video.paused) return;
      clearTimeout(stall);
      stall = setTimeout(() => {
        if (video.paused || video.seeking || video.readyState >= 3) return;
        if (playing) state.stalls++;
        if (state.raw && !fallback && selection === 'auto' && state.meta) {
          const now = performance.now();
          // Frequent short freezes are as disruptive as one long stall.
          if (now - lastStall < 12000) void adaptive(video.currentTime, true);
          else stall = setTimeout(() => {
            if (!video.paused && !video.seeking && video.readyState < 3) void adaptive(video.currentTime, true);
          }, 900);
          lastStall = now;
        }
      }, 300);
    }, { signal });
    video.addEventListener('error', () => {
      if (!state.raw || signal.aborted) return;
      if (state.meta && !fallback && selection === 'auto') void adaptive(video.currentTime, playing || video.autoplay);
      else error?.();
    }, { signal });

    async function adaptive(position, play) {
      const id = ++generation;
      reset();
      state.raw = false;
      state.note = '';
      const meta = state.meta;
      const part = meta.version + '-' + (selection === 'auto' ? 'master' : selection) + '.m3u8';
      try {
        const { default: Hls } = await (library ??= load());
        if (signal.aborted || generation !== id) return;
        if (!Hls.isSupported()) {
          if (!native || !video.canPlayType('application/vnd.apple.mpegurl')) throw Error('无法播放 HLS');
          video.src = native(part);
          video.addEventListener('error', () => {
            if (generation === id) void raw(position, play, true);
          }, { once: true, signal });
          resume(position, play);
          return;
        }
        const scope = new AbortController();
        const stop = () => scope.abort();
        signal.addEventListener('abort', stop, { once: true });
        const slow = navigator.connection?.saveData || navigator.connection?.downlink < 1.5 || /^(slow-2g|2g|3g)$/.test(navigator.connection?.effectiveType);
        const startLevel = selection === 'auto' ? slow ? 0 : Math.min(1, meta.levels.length - 1) :
          meta.levels.findIndex(l => l.quality === +selection);
        // Prevent native autoplay from consuming the first fragment while
        // the next, possibly lower, rendition is still being requested.
        video.autoplay = false;
        let starting = play;
        const player = hls = new Hls({
          enableWorker: false, startLevel, startPosition: position, testBandwidth: false,
          maxBufferLength: 24, maxMaxBufferLength: 48, maxBufferSize: 0, backBufferLength: 12,
          abrEwmaFastVoD: 2, abrEwmaSlowVoD: 6, abrEwmaDefaultEstimate: 1350000,
          abrBandWidthFactor: 0.78, abrBandWidthUpFactor: 0.7,
          loader: transport(Hls, { signal: scope.signal, video, read, route, url }, state)
        });
        player.on(Hls.Events.DESTROYING, () => { stop(); signal.removeEventListener('abort', stop); });
        player.on(Hls.Events.FRAG_CHANGED, (_, { frag }) => {
          state.level = meta.levels[frag.level];
          update();
        });
        player.on(Hls.Events.FRAG_BUFFERED, () => {
          player.config.maxBufferLength = state.speed < 1.6 ? 40 : 24;
          // Include time spent waiting for the desktop encoder and relay in
          // addition to HLS's download-only estimate.
          if (state.speed && selection === 'auto') {
            const seconds = buffer(video);
            const cap = meta.levels.findLastIndex((l, i) => {
              // The measured rate includes per-segment encoder startup. With
              // four segments buffered, try one step up with 10% headroom.
              const keeping = player.loadLevel >= i && seconds > 4;
              const up = seconds >= 8 && i === player.loadLevel + 1;
              return l.rate <= state.speed * (keeping ? 940 : up ? 900 : 780);
            });
            player.autoLevelCapping = Math.max(0, cap);
            if (cap < player.loadLevel || seconds >= 8 && cap === player.loadLevel + 1) {
              player.nextAutoLevel = Math.max(0, cap);
            }
          }
          if (starting) {
            const target = state.speed < 1.04 ? 3.8 : 1.8;
            const ranges = video.buffered;
            if (!ranges.length || ranges.end(ranges.length - 1) - position < Math.min(target, meta.duration - position - 0.15)) return;
            starting = false;
            resume(position, true);
          }
        });
        player.on(Hls.Events.ERROR, (_, event) => {
          if (!event.fatal || generation !== id || signal.aborted) return;
          const at = video.currentTime || position, active = !video.paused || !playing && play;
          if (event.type === Hls.ErrorTypes.NETWORK_ERROR && retries++ < 2) {
            clearTimeout(retry);
            retry = setTimeout(() => {
              if (generation === id && !signal.aborted) void adaptive(at, active);
            }, 900 * retries);
          } else void raw(at, active, true);
        });
        player.on(Hls.Events.MANIFEST_PARSED, () => {
          if (selection !== 'auto') player.loadLevel = startLevel;
          if (!play) resume(position, false);
        });
        player.loadSource('https://morai-stream.invalid/stream?__morai_hls=' + meta.version + '-master.m3u8');
        player.attachMedia(video);
      } catch { if (!signal.aborted && generation === id) await raw(position, play, true); }
    }

    const play = video.autoplay || opts.play || !video.paused;
    if (local && original) await raw(video.currentTime, play);
    else {
      // Fetch the local player module in parallel with the desktop probe.
      library = load();
      library.catch(() => {});
    }
    let attempts = 0, preparationPolls = 0, poll;
    signal.addEventListener('abort', () => clearTimeout(poll), { once: true });
    async function probe() {
      let again = 0, note = '';
      try {
        const response = await read(query(url, 'info'), {
          cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(9000)])
        });
        if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
          await response.body?.cancel();
          note = response.status === 503 ? '电脑未能探测视频' : '视频探测失败 HTTP ' + response.status;
          if (response.status >= 500 && ++attempts <= 2) again = 3000;
        } else {
          const meta = await response.json();
          if (signal.aborted) return;
          if (meta.preparing) {
            note = '电脑正在准备转码组件';
            if (++preparationPolls <= 75) again = 3000;
          } else if (meta.unavailable) {
            if (++attempts <= 2) {
              note = '电脑转码暂未就绪，稍后重试';
              again = 61000;
            } else note = '电脑暂时无法转码';
          } else if (meta.levels?.length && /^[a-f0-9]{24}$/.test(meta.version)) {
            state.meta = meta;
            state.note = '';
            update();
            if (local && state.raw && !video.error && (video.paused || video.readyState >= 2 || !playing)) return;
            if (original && !local && !opts.sandbox && meta.codec === 'h264' && meta.bitrate > 0 && meta.bitrate < 450000) {
              if (!state.raw) await raw(0, play);
              return;
            }
            // After a background tool download switch at the current position.
            // A user pause during the download must survive the switch.
            fallback = false;
            await adaptive(video.currentTime, state.raw ? !video.paused : play);
            return;
          } else note = '电脑未提供清晰度列表';
        }
      } catch {
        note = '视频探测未完成';
        if (++attempts <= 2) again = 3000;
      }
      if (signal.aborted) return;
      state.note = note;
      update();
      if (again) poll = setTimeout(probe, again);
      if (!state.raw) await raw(video.currentTime, play);
    }
    await probe();
  }

  function observe(options) {
    const { origin = location.origin, resolve, read = fetch, local } = options;
    const active = new Map();
    function check(video) {
      if (!video.isConnected || video.srcObject || video.mediaKeys) return;
      const prev = active.get(video);
      const source = video.querySelector('source[src]');
      const value = video.getAttribute('src') || source?.getAttribute('src') || video.dataset.moraiVideo;
      if (!value || value.startsWith('blob:') || !URL.canParse(value, document.baseURI)) return;
      const target = new URL(value, document.baseURI);
      const supported = /\.(mp4|webm|m4v|mov|ogv|mkv)$/i.test(target.pathname) ||
        !/\.[^/]+$/.test(target.pathname) || /^video\/(?:mp4|webm|ogg)/i.test(source?.type || '');
      if (target.origin !== origin || !supported || target.searchParams.has('__morai_hls')) {
        if (prev && !target.searchParams.has('__morai_hls')) { prev.scope.abort(); active.delete(video); }
        return;
      }
      const url = target.pathname + target.search;
      if (prev?.url === url || resolve && !resolve(url)) return;
      prev?.scope.abort();
      const scope = new AbortController();
      const { signal } = scope;
      active.set(video, { scope, url });
      let started = false;
      const start = play => {
        if (started || signal.aborted) return;
        started = true;
        if (!local) {
          // Stop the element's speculative original-file Range before loading
          // a rendition. Otherwise the old request can fill the phone tunnel.
          video.dataset.moraiVideo = url;
          video.removeAttribute('src');
          for (const child of video.querySelectorAll('source[src]')) child.removeAttribute('src');
          video.load();
        }
        const original = options.original ? () => options.original(url, signal) : () => url;
        void mount(video, { ...options, url, original, signal, play, read,
          native: options.original ? null : part => query(url, part),
          error: () => { video.title = '无法加载此视频，请检查格式或电脑连接。'; } });
      };
      if (video.autoplay || !video.paused || local && video.hasAttribute('data-morai-video')) return start(!video.paused);
      if (!options.original) {
        if (video.preload !== 'none') video.preload = 'metadata';
        video.addEventListener('play', () => start(true), { signal, once: true });
        return;
      }
      // In a sandbox there is no browser-resolvable project URL. Keep the
      // poster and defer all media reads until a user or the page calls play.
      video.removeAttribute('src');
      if (source) source.removeAttribute('src');
      const play = video.play;
      const trigger = () => {
        cleanup();
        start(true);
        return Promise.resolve();
      };
      const cleanup = () => {
        if (video.play === trigger) video.play = play;
        video.removeEventListener('click', trigger);
        video.removeEventListener('keydown', key);
      };
      const key = e => { if (e.key === 'Enter' || e.key === ' ') void trigger(); };
      video.play = trigger;
      video.addEventListener('click', trigger);
      video.addEventListener('keydown', key);
      signal.addEventListener('abort', cleanup, { once: true });
    }
    const watch = new MutationObserver(records => {
      for (const [video, item] of active) if (!video.isConnected) { item.scope.abort(); active.delete(video); }
      for (const record of records) {
        const target = record.target;
        if (target instanceof HTMLVideoElement) check(target);
        if (target instanceof HTMLSourceElement && target.parentElement instanceof HTMLVideoElement) check(target.parentElement);
        for (const node of record.addedNodes) {
          if (node instanceof HTMLVideoElement) check(node);
          node.querySelectorAll?.('video').forEach(check);
        }
      }
    });
    watch.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
    document.querySelectorAll('video').forEach(check);
  }

  return { mount, observe };
}

// Native HLS cannot use a JS loader. Give the active tab an ephemeral URL
// whose worker asks that same tab to fetch each part over its existing tunnel.
function workerHls(url, read, signal) {
  const worker = navigator.serviceWorker;
  if (!worker?.controller || !crypto.randomUUID) return;
  const token = crypto.randomUUID();
  worker.addEventListener('message', async ({ source, data, ports }) => {
    if (source !== worker.controller || data?.type !== 'morai:hls' || data.token !== token || !ports[0]) return;
    const port = ports[0];
    try {
      if (!/^[a-f0-9]{24}-(?:master\.m3u8|\d{3,4}(?:\.m3u8|-\d+\.ts))$/.test(data.part)) throw Error();
      const response = await read(url + (url.includes('?') ? '&' : '?') + '__morai_hls=' + data.part, { signal });
      if (!response.ok) throw Error();
      const playlist = data.part.endsWith('.m3u8');
      const body = playlist ? (await response.text()).replace(/^\?[^\n]*__morai_hls=/gm, '?__morai_hls=') :
        await response.arrayBuffer();
      port.postMessage({ body, type: playlist ? 'application/vnd.apple.mpegurl' : 'video/mp2t' }, playlist ? [] : [body]);
    } catch { port.postMessage({ error: true }); }
    finally { port.close(); }
  }, { signal });
  return part => '/__morai-hls/' + token + '?__morai_hls=' + part;
}

export function playFileVideo(video, url, info, signal, { direct = false, read = fetch, relayVideoUrl, error }) {
  const relay = window.__moraiRelay;
  const local = direct && /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])/.test(location.hostname);
  let src;
  async function original() {
    if (direct) return url;
    src ||= relayVideoUrl(url, info, signal, read);
    if (!src && info.size <= 96 * 1024 ** 2) {
      const response = await read(url, { signal });
      if (!response.ok) throw Error();
      const blob = await response.blob();
      signal.throwIfAborted();
      src = URL.createObjectURL(blob.slice(0, blob.size, info.mime));
      signal.addEventListener('abort', () => URL.revokeObjectURL(src), { once: true });
    }
    return src;
  }
  return videoEngine().mount(video, {
    url, signal, original, read, local, error, load: () => import('/hls-light.js'),
    route: () => direct ? local ? 'lan' : 'direct' : relay?.getStatus?.().transport || 'relay',
    native: direct ? part => url + (url.includes('?') ? '&' : '?') + '__morai_hls=' + part : workerHls(url, read, signal)
  });
}
