// MORAI 品牌资源生成脚本
// 1. 以 assets/brand/morai-icon.svg 为母版，生成字标、社交预览图和 README 横幅 SVG；
// 2. 用本机 Chrome / Edge 渲染 PNG（含桌面应用和网页主屏幕图标）。
// 用法：node scripts/render-brand.mjs
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderBuiltinPetSvg } from '../public/pet.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const brand = join(root, 'assets', 'brand');
const iconSvg = readFileSync(join(brand, 'morai-icon.svg'), 'utf8');

// 取出母版内部内容，并给 id 加前缀，避免嵌入多个副本时冲突
function iconInner(prefix) {
  const inner = iconSvg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').replace(/<title>.*?<\/title>/, '');
  return inner
    .replace(/id="([^"]+)"/g, `id="${prefix}$1"`)
    .replace(/url\(#([^)]+)\)/g, `url(#${prefix}$1)`);
}

const FONT_CJK = "'PingFang SC','Microsoft YaHei UI','Microsoft YaHei','Noto Sans SC','Source Han Sans SC',sans-serif";
const FONT_LATIN = "'Inter','SF Pro Display','Segoe UI Variable Display','Segoe UI',system-ui,sans-serif";

// 几何笔画字标「MORAI」，高 100，单位与线宽一致，适合任意尺寸
function letters({ color, accentId, strokeWidth = 15 }) {
  return `
    <g stroke-linecap="round" stroke-linejoin="round" stroke-width="${strokeWidth}" fill="none">
      <g stroke="${color}">
        <path d="M0 100V0L42 58L84 0V100"/>
        <ellipse cx="168" cy="50" rx="48" ry="50"/>
        <path d="M252 100V0H288A30 30 0 0 1 288 60H252M284 60L320 100"/>
      </g>
      <g stroke="url(#${accentId})">
        <path d="M354 100L392 0L430 100M368 66H416"/>
        <path d="M466 0V100"/>
      </g>
    </g>`;
}

const accentGradient = id => `
    <linearGradient id="${id}" x1="354" y1="0" x2="470" y2="100" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#A78BFA"/>
      <stop offset="0.55" stop-color="#38BDF8"/>
      <stop offset="1" stop-color="#2DD4BF"/>
    </linearGradient>`;

function wordmark(theme) {
  const color = theme === 'dark' ? '#F8FAFC' : '#0F172A';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="760" height="200" viewBox="0 0 760 200" fill="none">
  <title>MORAI</title>
  <defs>${accentGradient('wmAccent')}</defs>
  <g transform="translate(20 20) scale(0.3125)">${iconInner('wm')}</g>
  <g transform="translate(232 50)">${letters({ color, accentId: 'wmAccent' })}</g>
</svg>
`;
}

function socialPreview() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="640" viewBox="0 0 1280 640" fill="none">
  <title>MORAI · 把桌面 AI 编程助手装进口袋</title>
  <defs>
    <linearGradient id="spBg" x1="0" y1="0" x2="1280" y2="640" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#0E1330"/>
      <stop offset="0.6" stop-color="#080B1A"/>
      <stop offset="1" stop-color="#04060D"/>
    </linearGradient>
    <radialGradient id="spA" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(260 120) scale(560 420)">
      <stop offset="0" stop-color="#7C3AED" stop-opacity="0.45"/>
      <stop offset="1" stop-color="#7C3AED" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="spB" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(1120 600) scale(620 420)">
      <stop offset="0" stop-color="#0891B2" stop-opacity="0.40"/>
      <stop offset="1" stop-color="#0891B2" stop-opacity="0"/>
    </radialGradient>
    <pattern id="spGrid" width="40" height="40" patternUnits="userSpaceOnUse">
      <path d="M40 0H0V40" stroke="#94A3B8" stroke-opacity="0.06" stroke-width="1"/>
    </pattern>
    ${accentGradient('spAccent')}
  </defs>
  <rect width="1280" height="640" fill="url(#spBg)"/>
  <rect width="1280" height="640" fill="url(#spGrid)"/>
  <rect width="1280" height="640" fill="url(#spA)"/>
  <rect width="1280" height="640" fill="url(#spB)"/>
  <g transform="translate(96 150) scale(0.664)">${iconInner('sp')}</g>
  <g transform="translate(490 168) scale(0.92)">${letters({ color: '#F8FAFC', accentId: 'spAccent', strokeWidth: 16 })}</g>
  <text x="490" y="338" fill="#E2E8F0" font-family="${FONT_CJK}" font-size="46" font-weight="700" letter-spacing="2">把桌面 AI 编程助手装进口袋</text>
  <text x="492" y="392" fill="#94A3B8" font-family="${FONT_CJK}" font-size="24">手机远程接管 Codex · Antigravity · Kimi · ChatGPT</text>
  <g font-family="${FONT_CJK}" font-size="20" font-weight="600">
    <rect x="490" y="430" width="128" height="40" rx="20" fill="#A78BFA" fill-opacity="0.14" stroke="#A78BFA" stroke-opacity="0.5"/>
    <text x="554" y="456" fill="#DDD6FE" text-anchor="middle">开源 MIT</text>
    <rect x="632" y="430" width="186" height="40" rx="20" fill="#38BDF8" fill-opacity="0.14" stroke="#38BDF8" stroke-opacity="0.5"/>
    <text x="725" y="456" fill="#BAE6FD" text-anchor="middle">公网中继 E2EE</text>
    <rect x="832" y="430" width="184" height="40" rx="20" fill="#2DD4BF" fill-opacity="0.14" stroke="#2DD4BF" stroke-opacity="0.5"/>
    <text x="924" y="456" fill="#99F6E4" text-anchor="middle">局域网直连免费</text>
  </g>
  <text x="96" y="584" fill="#64748B" font-family="${FONT_LATIN}" font-size="20" letter-spacing="1">Windows · macOS · 任意手机浏览器</text>
</svg>
`;
}

// README 顶部动态横幅：手机 ⇄ MORAI ⇄ 电脑，加密数据包往返流动（SVG 内置 CSS 动画，GitHub 可直接播放）
function banner() {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="420" viewBox="0 0 1280 420" fill="none">
  <title>MORAI · 把桌面 AI 编程助手装进口袋</title>
  <style>
    .pulse{transform-origin:640px 168px;animation:pulse 3.2s ease-out infinite}
    .pulse.d2{animation-delay:1.6s}
    @keyframes pulse{0%{transform:scale(.55);opacity:.7}100%{transform:scale(1.6);opacity:0}}
    .flow{stroke-dasharray:6 14;animation:flow 1.4s linear infinite}
    .flow.rev{animation-direction:reverse}
    @keyframes flow{to{stroke-dashoffset:-40}}
    .pkt{offset-rotate:0deg;animation:pkt 2.8s cubic-bezier(.6,0,.4,1) infinite}
    .pkt.l{offset-path:path('M300 168C420 168 470 168 556 168')}
    .pkt.r{offset-path:path('M980 168C860 168 810 168 724 168');animation-delay:1.4s}
    @keyframes pkt{0%{offset-distance:0%;opacity:0}12%{opacity:1}88%{opacity:1}100%{offset-distance:100%;opacity:0}}
    .blink{animation:blink 1.1s steps(2) infinite}
    @keyframes blink{50%{opacity:0}}
    .type{animation:type 5.6s steps(1) infinite}
    @keyframes type{0%{opacity:0}20%{opacity:1}100%{opacity:1}}
    .float{animation:float 6s ease-in-out infinite}
    @keyframes float{0%,100%{transform:translateY(0)}50%{transform:translateY(-6px)}}
    @media(prefers-reduced-motion:reduce){
      .pulse,.flow,.pkt,.blink,.type,.float{animation:none}
      .pulse,.pkt,.blink{display:none}
    }
  </style>
  <defs>
    <linearGradient id="bnBg" x1="0" y1="0" x2="1280" y2="420" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#0E1330"/>
      <stop offset="0.6" stop-color="#080B1A"/>
      <stop offset="1" stop-color="#05070F"/>
    </linearGradient>
    <radialGradient id="bnA" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(420 40) scale(520 300)">
      <stop offset="0" stop-color="#7C3AED" stop-opacity="0.42"/>
      <stop offset="1" stop-color="#7C3AED" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="bnB" cx="0" cy="0" r="1" gradientUnits="userSpaceOnUse" gradientTransform="translate(960 420) scale(560 300)">
      <stop offset="0" stop-color="#0891B2" stop-opacity="0.36"/>
      <stop offset="1" stop-color="#0891B2" stop-opacity="0"/>
    </radialGradient>
    <pattern id="bnGrid" width="32" height="32" patternUnits="userSpaceOnUse">
      <path d="M32 0H0V32" stroke="#94A3B8" stroke-opacity="0.05"/>
    </pattern>
    <linearGradient id="bnLine" x1="300" y1="0" x2="980" y2="0" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="#A78BFA"/>
      <stop offset="0.5" stop-color="#38BDF8"/>
      <stop offset="1" stop-color="#2DD4BF"/>
    </linearGradient>
    <clipPath id="bnClip"><rect width="1280" height="420" rx="28"/></clipPath>
  </defs>
  <g clip-path="url(#bnClip)">
    <rect width="1280" height="420" fill="url(#bnBg)"/>
    <rect width="1280" height="420" fill="url(#bnGrid)"/>
    <rect width="1280" height="420" fill="url(#bnA)"/>
    <rect width="1280" height="420" fill="url(#bnB)"/>

    <!-- 连接线 -->
    <path class="flow" d="M300 168H556" stroke="url(#bnLine)" stroke-width="3" stroke-linecap="round"/>
    <path class="flow rev" d="M724 168H980" stroke="url(#bnLine)" stroke-width="3" stroke-linecap="round"/>
    <circle class="pkt l" r="7" fill="#C4B5FD"/>
    <circle class="pkt r" r="7" fill="#5EEAD4"/>

    <!-- 手机 -->
    <g class="float">
      <rect x="196" y="74" width="104" height="188" rx="20" fill="#0F172A" stroke="#A78BFA" stroke-opacity="0.7" stroke-width="2.5"/>
      <rect x="230" y="84" width="36" height="8" rx="4" fill="#1E293B"/>
      <rect x="210" y="108" width="62" height="14" rx="7" fill="#334155"/>
      <rect x="224" y="130" width="62" height="14" rx="7" fill="#7C3AED" fill-opacity="0.7"/>
      <rect x="210" y="152" width="70" height="10" rx="5" fill="#334155"/>
      <rect x="210" y="168" width="52" height="10" rx="5" fill="#334155"/>
      <rect x="210" y="226" width="76" height="22" rx="11" fill="#1E293B" stroke="#475569"/>
      <rect class="blink" x="220" y="232" width="2" height="10" fill="#A78BFA"/>
    </g>

    <!-- 电脑 -->
    <g class="float" style="animation-delay:-3s">
      <rect x="980" y="88" width="188" height="124" rx="12" fill="#0F172A" stroke="#2DD4BF" stroke-opacity="0.7" stroke-width="2.5"/>
      <rect x="958" y="216" width="232" height="14" rx="7" fill="#1E293B" stroke="#2DD4BF" stroke-opacity="0.4"/>
      <g font-family="'JetBrains Mono','Cascadia Code',Consolas,monospace" font-size="12">
        <text x="996" y="116" fill="#5EEAD4">$ codex</text>
        <text class="type" x="996" y="138" fill="#94A3B8">› 正在修改 server.mjs</text>
        <text class="type" x="996" y="160" fill="#94A3B8" style="animation-delay:.9s">› 运行测试 ✓ 128</text>
        <text class="type" x="996" y="182" fill="#A78BFA" style="animation-delay:1.8s">› 等待你批准…</text>
      </g>
    </g>

    <!-- 中心 Logo 与脉冲 -->
    <circle class="pulse" cx="640" cy="168" r="96" stroke="#67E8F9" stroke-opacity="0.5" stroke-width="2"/>
    <circle class="pulse d2" cx="640" cy="168" r="96" stroke="#A78BFA" stroke-opacity="0.5" stroke-width="2"/>
    <g transform="translate(560 88) scale(0.3125)">${iconInner('bn')}</g>

    <!-- 标题 -->
    <text x="640" y="320" text-anchor="middle" fill="#F8FAFC" font-family="${FONT_CJK}" font-size="40" font-weight="700" letter-spacing="2">把桌面 AI 编程助手装进口袋</text>
    <text x="640" y="362" text-anchor="middle" fill="#94A3B8" font-family="${FONT_CJK}" font-size="19">手机远程接管 Codex · Antigravity · Kimi ｜ MIT 开源 · 公网中继 E2EE · 局域网直连免费</text>
  </g>
</svg>
`;
}

writeFileSync(join(root, 'build', 'icon.svg'), iconSvg);
writeFileSync(join(root, 'public', 'morai-icon.svg'), iconSvg);
writeFileSync(join(brand, 'morai-wordmark-dark.svg'), wordmark('dark'));
writeFileSync(join(brand, 'morai-wordmark-light.svg'), wordmark('light'));
writeFileSync(join(brand, 'morai-social-preview.svg'), socialPreview());
writeFileSync(join(brand, 'morai-banner.svg'), banner());
const promoPet = renderBuiltinPetSvg('slime')
  .replace('<svg ', '<svg xmlns="http://www.w3.org/2000/svg" ')
  .replace('<defs>', '<style>[class^="pet-fx-"],.pet-eye-happy,.pet-eye-sleep{display:none}</style><defs>');
writeFileSync(join(root, 'docs', 'promo', 'morai-promo-pet.svg'), promoPet.trim().replace(/^[ \t]+$/gm, '') + '\n');
console.log('已生成派生 SVG');

if (process.argv.includes('--svg-only')) process.exit(0);

const { chromium } = await import('playwright-core');
const candidates = [
  process.env.MORAI_CHROMIUM_PATH,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
].filter(Boolean);
const executablePath = candidates.find(p => existsSync(p));
if (!executablePath) throw new Error('未找到 Chrome 或 Edge，可通过 MORAI_CHROMIUM_PATH 指定。');

const jobs = [
  { svg: 'morai-icon.svg', out: join(root, 'build', 'icon.png'), w: 512, h: 512 },
  { svg: 'morai-icon.svg', out: join(root, 'public', 'morai-icon-192.png'), w: 192, h: 192 },
  { svg: 'morai-icon.svg', out: join(brand, 'morai-icon-1024.png'), w: 1024, h: 1024 },
  { svg: 'morai-wordmark-dark.svg', out: join(brand, 'morai-wordmark-dark.png'), w: 1520, h: 400 },
  { svg: 'morai-wordmark-light.svg', out: join(brand, 'morai-wordmark-light.png'), w: 1520, h: 400 },
  { svg: 'morai-social-preview.svg', out: join(brand, 'morai-social-preview.png'), w: 1280, h: 640 },
  { svg: 'morai-banner.svg', out: join(brand, 'morai-banner.png'), w: 1280, h: 420, delay: 2200 }
];

const browser = await chromium.launch({ executablePath });
try {
  for (const job of jobs) {
    const page = await browser.newPage({ viewport: { width: job.w, height: job.h } });
    // 内联 SVG（而非 <img>），以便使用系统字体并播放动画
    const svg = readFileSync(join(brand, job.svg), 'utf8').replace(/<svg([^>]*?)width="\d+" height="\d+"/, `<svg$1width="${job.w}" height="${job.h}"`);
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>
      html,body{margin:0;width:${job.w}px;height:${job.h}px;background:transparent;overflow:hidden}
      svg{display:block}
    </style></head><body>${svg}</body></html>`);
    await page.waitForTimeout(job.delay || 300);
    await page.screenshot({ path: job.out, omitBackground: true });
    await page.close();
    console.log('已生成', job.out);
  }
} finally {
  await browser.close();
}
copyFileSync(join(root, 'build', 'icon.png'), join(root, 'public', 'morai-icon-512.png'));
