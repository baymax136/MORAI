// 美术坐标为 480 × 600。手、衣袖、膝盖和鞋在同一张身体图上，垂坐时只让膝盖以下摆动。
const { sin, cos, exp } = Math;
const clamp = (x) => Math.min(1, Math.max(0, x)),
  bell = (x, b, w) => exp(-(((x - b) / w) ** 2));
export function makeParts(b, pics, C, Path) {
  function plate(index, contour, top = 0, bottom = 600) {
    let dst = C(480, bottom - top),
      p = dst.getContext('2d');
    p.translate(0, -top);
    p.imageSmoothingQuality = 'high';
    p.clip(new Path(contour));
    p.drawImage(pics[index], 0, 0, 480, 600);
    return { image: dst, top };
  }
  const crown = plate(
    1,
    b
      ? 'M0 0H480V246L336 256L308 256Q291 256 286 240Q256 259 213 259Q194 257 173 238H0Z'
      : 'M0 0H480V286H340L340 252L346 234Q309 263 266 260Q234 260 214 247Q204 260 184 259L168 289L158 332H0Z',
    0,
    335,
  );
  const crossed = plate(
    1,
    b
      ? 'M0 272L143 270L175 240L204 249L270 248L284 243Q308 253 314 262L343 269H480V610H0Z'
      : 'M0 354H168L183 305Q171 292 211 266Q220 257 240 256L266 254L298 255L335 264L336 300L358 337H480V610H0Z',
    228,
  );
  const dangling = plate(
    0,
    b
      ? 'M0 275L128 248L155 215L179 202L203 220L241 212L276 199L306 211L324 224L392 276H480V473H224V451H0Z'
      : 'M0 348L144 303L184 265L192 230L218 220L241 222L282 211L310 204L330 224L340 295H480V460H327Q299 478 265 455L251 443L244 452Q238 469 211 466H165L130 449H0Z',
    190,
    475,
  );
  const shins = [0, 1].map((i) =>
    plate(
      0,
      b
        ? i
          ? 'M234 459H360V604H234Z'
          : 'M80 440H226V604H80Z'
        : i
          ? 'M269 427H309L313 475L347 566V604H229L254 501L265 474Z'
          : 'M173 431Q200 415 218 431L210 477L212 604H73V470H159Z',
      415,
    ),
  );
  return { crown, crossed, dangling, shins };
}
function paintPart(g, part, x = 0, y = 0) {
  g.drawImage(part.image, x, y + part.top);
}
// 左右眼按原图的透视分别定位，在眼眶内裁剪瞳孔。
function eyes(g, b, time, m, blink, wink) {
  const anchors = b
    ? [
        [193.1, 157.8, 18.1, 17.5, 0.26],
        [262.7, 177, 23.8, 18.3, 0.302],
      ]
    : [
        [235.4, 183.7, 26.2, 18.4, -0.287],
        [307.5, 156, 17.3, 18.2, -0.4],
      ];
  const side = b ? -1 : 1;
  anchors.forEach(([x, y, w, h, tilt], i) => {
    g.save();
    g.translate(x, y);
    g.rotate(tilt);
    g.scale(w / 24, h / 18);
    const eyelid = Math.max(blink, i === b ? wink : 0);
    const gazeX =
      side * (m.x * 10.3 + 1.65 * sin(time * 2.12) + 0.83 * sin(time * 5.21)) + (i ? -0.72 : 0.72);
    const gazeY = 1.65 + 9.45 * m.y + 0.65 * sin(time * 1.4);
    const upper = -23 + 11.85 * m.y,
      base = 10 + 1.1 * m.y;
    const eye = (a, d) => {
      g.beginPath();
      g.moveTo(-24, 8);
      g.bezierCurveTo(-23, a, 20, a, 24, 8);
      g.bezierCurveTo(19, d, -20, d, -24, 8);
      g.closePath();
    };
    const grad = (a, z, stops) => {
      let c = g.createLinearGradient(0, a, 0, z);
      for (let [x, k] of stops) c.addColorStop(x, k);
      return c;
    };
    eye(-28, 17);
    g.fillStyle = grad(-18, 17, [
      [0, b ? '#b96843' : '#cc7855'],
      [0.52, b ? '#f69868' : '#ffb78b'],
      [1, b ? '#f3a073' : '#ffba95'],
    ]);
    g.fill();
    const u = upper + (base + 4 - upper) * eyelid,
      bot = 16 - (16 - base + 2.6) * eyelid;
    if (eyelid < 0.83) {
      g.save();
      eye(u, bot);
      g.clip();
      g.fillStyle = grad(-18, 18, [
        [0, '#926858'],
        [0.25, '#d0af9b'],
        [0.55, '#fff3e8'],
        [0.92, '#fff6ea'],
        [1, '#bd9383'],
      ]);
      g.fill();
      function dot(x, y, r, c) {
        g.beginPath();
        g.arc(x, y, r, 0, 6.29);
        g.fillStyle = c;
        g.fill();
      }
      let iris = g.createRadialGradient(gazeX - 2, gazeY - 3, 1, gazeX, gazeY, 15);
      [
        [0, '#080c0d'],
        [0.61, '#23130e'],
        [0.72, '#8a4a1d'],
        [0.85, '#ad6833'],
        [1, '#32160e'],
      ].forEach((k) => iris.addColorStop(...k));
      dot(gazeX, gazeY, 14.4, iris);
      dot(gazeX - 4, gazeY - 4.5, 3.28, '#fffdf7');
      dot(gazeX + 4, gazeY + 0.2, 1.38, '#ffe8c8');
      g.restore();
    }
    g.beginPath();
    g.moveTo(-25.5, 8.5);
    g.bezierCurveTo(-23, u, 21, u, 25.5, 8.5);
    g.lineWidth = b ? 2.9 : 3.35;
    g.lineCap = 'round';
    g.strokeStyle = '#341812';
    g.stroke();
    g.restore();
  });
}
export function renderActor(g, b, A, state) {
  const t = state.time,
    fold = !!state.seated,
    focus = state.gaze,
    face = state.face,
    rt = state.react;
  const axis = b ? -1 : 1,
    breath = sin(2.21 * t + b * 1.7) * 0.82 + 0.18 * sin(4.42 * t);
  const grin = bell(rt, 0.8, 0.6),
    nod = bell(rt, 0.24, 0.197) * 9 - bell(rt, 0.63, 0.22) * 5 + bell(rt, 0.98, 0.15) * 2.8;
  const switchPhase = state.swap || 0;
  const lift = sin(Math.PI * switchPhase) ** 2;
  const blink = Math.max(
    bell(switchPhase, 0.5, 0.159),
    bell((t + 1.71 * b) % 3.71, 1.13, 0.077),
    bell((t + 0.5 * b) % 7.9, 3.3, 0.081),
    bell(rt, 0.12, 0.067),
  );
  const wink = state.winks ? bell(rt, 0.93, 0.145) : 0;
  const seat = fold ? 592 : b ? 405 : 412,
    sc = fold ? 0.84 : 1;
  const px = b ? 237 : 246,
    neckX = fold ? (b ? 232 : 265) : b ? 242 : 263,
    neckY = fold ? (b ? 255 : 254) : b ? 215 : 223;
  const headX = b ? 230 : 265,
    headY = b ? 247 : 253;
  const lean = axis * (1.7 * sin(1.6 * t) + face.x * 2.2);
  const tilt =
    axis *
    (0.236 +
      0.273 * face.y -
      0.078 * grin +
      0.056 * sin(1.81 * t + b) +
      0.055 * face.x +
      0.03 * sin(t * 2.56));
  g.save();
  // 起跳时让垂坐的躯干升到盘坐的颈线，再在眨眼时换姿势。
  g.translate(0, -(fold ? 13 : 104) * lift + 6 * sin(Math.PI * switchPhase * 3));
  g.scale(sc, sc);
  g.translate(-px, -seat);
  if (!fold) {
    for (let i of [0, 1]) {
      const ph = t * (b ? 3.66 : 3.87) + i * 2.83 + b * 0.77 + 0.22 * sin(t * 1.5);
      const z = 0.32 * sin(ph) * (0.63 + 0.31 * sin(0.63 * t)) + 0.04;
      const [ax, ay] = b ? (i ? [287, 467] : [184, 450]) : i ? [289, 445] : [190, 441];
      g.save();
      g.translate(ax, ay);
      g.rotate(0.122 * sin(ph - 0.43));
      g.scale(1 + 0.06 * z, (cos(z) - 0.1 * sin(z)) * (1 - 0.36 * lift));
      paintPart(g, A.shins[i], -ax, -ay);
      g.restore();
    }
  }

  paintPart(g, fold ? A.crossed : A.dangling);
  const offset = fold ? 0 : -1;
  const neck = g.createLinearGradient(neckX - 27, 0, neckX + 26, 0);
  neck.addColorStop(0, '#a55435');
  neck.addColorStop(0.5, '#e38c5d');
  neck.addColorStop(1, '#aa593c');
  g.fillStyle = neck;
  g.beginPath();
  g.ellipse(neckX, neckY - 3, fold ? 26 : 23, fold ? 18 : 16, 0, 0, 6.29);
  g.fill();
  g.save();
  g.translate(neckX + lean, neckY + offset + 3 * breath + 8 * face.y + nod);
  g.rotate(tilt);
  g.scale(fold ? 1 : 0.891, (fold ? 1 : 0.891) * (1 - 0.069 * face.y));
  g.translate(-headX, -headY);
  paintPart(g, A.crown);
  eyes(g, b, t, focus, blink, wink);
  g.restore();
  g.restore();
}

// 输入只传位置和状态。眼睛先跟目标，头部跟随较慢，不让每次敲键都带动整个身体。
export function createSeatedMotion(boy) {
  let age = 0,
    elapsed = -10,
    lastMood = '',
    nextChange = boy ? 8 : 6;
  let seated = false,
    swap = -1;
  const gaze = { x: 0.32, y: 0.34 },
    face = { ...gaze };
  return (
    seconds,
    { typing = false, ratio = 0.5, mood = 'idle', reduced = false, pointer = null, follow = true } = {},
  ) => {
    const dt = clamp(seconds * 10) * 0.1;
    if (mood !== 'happy') elapsed = -10;
    else if (lastMood !== mood) elapsed = 0;
    else elapsed += dt;
    lastMood = mood;
    const celebrate = elapsed >= 0 && elapsed < 1.8;
    const read = typing && follow;
    if (reduced) {
      const fixed = { x: 0.25, y: celebrate ? 0.16 : read ? 0.97 : 0.34 };
      return {
        time: 0,
        seated: true,
        swap: 0,
        react: celebrate ? 0.64 : -10,
        gaze: fixed,
        face: fixed,
        winks: false,
      };
    }
    age += dt;
    // 安静时才换坐姿。起落中只画一套完整身体，避免交叉淡化产生双手、重影。
    if (swap < 0 && age >= nextChange && !typing && !celebrate) swap = 0;
    if (swap >= 0) {
      const previous = swap;
      swap += dt / 0.54;
      if (previous < 0.5 && swap >= 0.5) seated = !seated;
      if (swap >= 1) {
        swap = -1;
        nextChange = age + (seated ? 15 : 12);
      }
    }
    const working = follow && (mood === 'working' || mood === 'waiting');
    let x = 0.31 + 0.26 * sin(age * 1.14 + boy) + 0.13 * sin(age * 2.87);
    let y = 0.36 + 0.14 * sin(age * 1.53) + 0.08 * sin(age * 2.75);
    if (working) {
      x = 0.63 + 0.14 * sin(age * 2.53);
      y = 0.23 + 0.105 * sin(age * 1.64);
    }
    if (pointer) {
      x = pointer.x;
      y = pointer.y;
    }
    if (read) {
      x = 0.9 - clamp(ratio) * 1.16;
      y = 0.98 + 0.046 * sin(age * 2.38);
    }
    if (celebrate) {
      x = -0.15;
      y = 0.135;
    }
    for (const axis of ['x', 'y']) {
      const target = axis === 'x' ? x : y;
      face[axis] += (gaze[axis] - face[axis]) * (1 - exp(-dt * 7.1));
      gaze[axis] += (target - gaze[axis]) * (1 - exp(-dt * 18));
    }
    return {
      time: age,
      seated,
      swap: clamp(swap),
      react: elapsed,
      gaze: { ...gaze },
      face: { ...face },
      winks: true,
    };
  };
}

export async function mountSeatedPet(canvas, id, read) {
  const boy = Number(id === 'luxian');
  const imgs = await Promise.all(
    [0, 1].map(async (i) => {
      const im = new Image();
      im.src = new URL('./pet-' + id + '-' + i + '.webp', import.meta.url).href;
      await im.decode();
      return im;
    }),
  );
  if (!canvas.isConnected) return;
  const makeCanvas = (width, height) => Object.assign(document.createElement('canvas'), { width, height });
  const atlas = makeParts(boy, imgs, makeCanvas, Path2D);
  const ctx = canvas.getContext('2d'),
    advance = createSeatedMotion(boy);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let raf = 0,
    prev = 0,
    stopped = false;
  function frame(now) {
    raf = 0;
    if (stopped || !canvas.isConnected || !canvas.getClientRects().length || document.hidden) {
      prev = 0;
      return;
    }
    const delta = prev ? (now - prev) / 1000 : 0;
    if (!prev || delta >= 0.032) {
      prev = now;
      const info = read();
      const state = advance(delta, { ...info, reduced: reduced.matches });
      const width = Math.min(
        640,
        Math.max(144, Math.round(canvas.clientWidth * Math.min(window.devicePixelRatio || 1, 3))),
      );
      if (canvas.width !== width || canvas.height !== width) {
        canvas.width = width;
        canvas.height = width;
      }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, width, width);
      ctx.setTransform(width / 800, 0, 0, width / 800, width / 2, width * 0.715);
      // 输入框伙伴默认坐在右侧，面朝输入区域。镜像整个角色，不单独翻转手臂。
      if (Boolean(boy) !== (info.right !== false)) ctx.scale(-1, 1);
      renderActor(ctx, boy, atlas, state);
      const action =
        info.mood === 'happy' && state.react < 2.75 ? 'greeting' : info.typing ? 'reading' : info.mood;
      if (canvas.dataset.action !== action) canvas.dataset.action = action;
      const pose = state.seated ? 'crossed' : 'dangling';
      if (canvas.dataset.pose !== pose) canvas.dataset.pose = pose;
    }
    if (!reduced.matches) wake();
  }
  function wake() {
    if (!stopped && !raf) raf = requestAnimationFrame(frame);
  }
  function refresh() {
    if (reduced.matches || !raf) prev = 0;
    wake();
  }
  document.addEventListener('visibilitychange', refresh);
  reduced.addEventListener('change', refresh);
  const resize = new ResizeObserver(refresh);
  resize.observe(canvas);
  wake();
  return {
    refresh,
    stop() {
      stopped = true;
      cancelAnimationFrame(raf);
      resize.disconnect();
      document.removeEventListener('visibilitychange', refresh);
      reduced.removeEventListener('change', refresh);
    },
  };
}
