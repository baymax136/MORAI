import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadL2dVendorAssets } from '../lib/pet-store.mjs';
import { highlightAssets } from '../lib/highlight-assets.mjs';
import { previewAssets } from '../lib/preview-assets.mjs';

const HERE = resolve(fileURLToPath(new URL('.', import.meta.url)));
const REPO_ROOT = resolve(HERE, '..');
const android = process.argv.includes('--android');
const OUT_DIR = android ? join(REPO_ROOT, 'mobile', 'www') : join(HERE, 'static');

rmSync(OUT_DIR, { recursive: true, force: true });
mkdirSync(join(OUT_DIR, 'vendor', 'katex', 'fonts'), { recursive: true });

// 1. Copy public/ static frontend files
cpSync(join(REPO_ROOT, 'public'), OUT_DIR, { recursive: true });
// JSON is supported by both the static site and signed Android page bundles.
const notices = ['LICENSING.md', 'LICENSE', 'LEGACY-MIT.txt'].map(name =>
  [name, readFileSync(join(REPO_ROOT, name), 'utf8')]);
writeFileSync(join(OUT_DIR, 'morai-licenses.json'), JSON.stringify(Object.fromEntries(notices)));
const sound = join(REPO_ROOT, 'assets', '酱酱.mp3');
if (android) {
  cpSync(sound, join(OUT_DIR, 'task-complete.mp3'));
} else {
  // Only the public website has a cold landing page. Direct hosts and
  // Android need their file and connection handlers at document load.
  const page = join(OUT_DIR, 'index.html');
  const html = readFileSync(page, 'utf8');
  const boot = html.replace('src="/app.js?', 'src="/entry.js?');
  if (boot === html) throw Error('官网缺少首次访问入口。');
  writeFileSync(page, boot);
  // 中继静态包只接收网页资源，完成音随通知模块发布。
  const modulePath = join(OUT_DIR, 'notifications.js');
  const source = readFileSync(modulePath, 'utf8');
  const marker = 'const bundledCompletionSound = null;';
  if (!source.includes(marker)) throw Error('找不到完成提示音的打包位置');
  writeFileSync(modulePath, source.replace(marker,
    'const bundledCompletionSound = ' + JSON.stringify(readFileSync(sound, 'base64')) + ';'));
}

// 2. Copy isomorphic shared modules used by browser
cpSync(join(REPO_ROOT, 'lib', 'chatgpt-page.mjs'), join(OUT_DIR, 'chatgpt-page.js'));
cpSync(join(REPO_ROOT, 'lib', 'tunnel-crypto.mjs'), join(OUT_DIR, 'tunnel-crypto.mjs'));
cpSync(join(REPO_ROOT, 'lib', 'tunnel-mux.mjs'), join(OUT_DIR, 'tunnel-mux.mjs'));
cpSync(join(REPO_ROOT, 'lib', 'relay-origins.mjs'), join(OUT_DIR, 'relay-origins.mjs'));
cpSync(join(REPO_ROOT, 'lib', 'relay-client.mjs'), join(OUT_DIR, 'relay-client.mjs'));

// 3. Copy browser vendor dependencies
for (const [route, body] of previewAssets()) writeFileSync(join(OUT_DIR, route), body);
const vendorFiles = [
  [join(REPO_ROOT, 'node_modules', '@e965', 'xlsx', 'dist', 'xlsx.full.min.js'), join(OUT_DIR, 'vendor', 'xlsx.js')],
  [join(REPO_ROOT, 'node_modules', 'marked', 'lib', 'marked.esm.js'), join(OUT_DIR, 'vendor', 'marked.js')],
  [join(REPO_ROOT, 'node_modules', 'dompurify', 'dist', 'purify.es.mjs'), join(OUT_DIR, 'vendor', 'dompurify.js')],
  [join(REPO_ROOT, 'node_modules', 'html2canvas-pro', 'dist', 'html2canvas-pro.esm.js'), join(OUT_DIR, 'vendor', 'html2canvas-pro.js')],
  [join(REPO_ROOT, 'node_modules', 'jsqr', 'dist', 'jsQR.js'), join(OUT_DIR, 'vendor', 'jsqr.js')],
  [join(REPO_ROOT, 'node_modules', '@highlightjs', 'cdn-assets', 'es', 'highlight.min.js'), join(OUT_DIR, 'vendor', 'highlight.js')],
  ...highlightAssets.map(([route, file]) => [join(REPO_ROOT, file), join(OUT_DIR, route)]),
  [join(REPO_ROOT, 'node_modules', 'katex', 'dist', 'katex.mjs'), join(OUT_DIR, 'vendor', 'katex', 'katex.mjs')],
  [join(REPO_ROOT, 'node_modules', 'katex', 'dist', 'katex.min.css'), join(OUT_DIR, 'vendor', 'katex', 'katex.css')]
];

for (const [src, dst] of vendorFiles) {
  if (existsSync(src)) cpSync(src, dst);
}

const katexFontsDir = join(REPO_ROOT, 'node_modules', 'katex', 'dist', 'fonts');
if (existsSync(katexFontsDir)) {
  for (const name of readdirSync(katexFontsDir)) {
    if (name.endsWith('.woff2')) {
      cpSync(join(katexFontsDir, name), join(OUT_DIR, 'vendor', 'katex', 'fonts', name));
    }
  }
}

const l2dEntry = new URL('../node_modules/l2d/dist/index.js', import.meta.url);
if (existsSync(fileURLToPath(l2dEntry))) {
  const l2dAssets = loadL2dVendorAssets(l2dEntry);
  writeFileSync(join(OUT_DIR, 'vendor', 'l2d.js'), l2dAssets.moduleBytes);
  writeFileSync(join(OUT_DIR, 'vendor', 'l2d-cubism2.js'), l2dAssets.cubism2Bytes);
}

// 4. Copy shared modules into relay-server/lib for standalone Docker image builds
if (!android) {
  // Private release tooling is intentionally absent from public source builds.
  if (existsSync(join(REPO_ROOT, 'tools/release/android-pages.mjs'))) {
    const { buildAndroidPages } = await import('../tools/release/android-pages.mjs');
    buildAndroidPages(REPO_ROOT, OUT_DIR);
  }
  mkdirSync(join(HERE, 'lib'), { recursive: true });
  cpSync(join(REPO_ROOT, 'lib', 'tunnel-crypto.mjs'), join(HERE, 'lib', 'tunnel-crypto.mjs'));
  cpSync(join(REPO_ROOT, 'lib', 'highlight-assets.mjs'), join(HERE, 'lib', 'highlight-assets.mjs'));
  cpSync(join(REPO_ROOT, 'lib', 'preview-assets.mjs'), join(HERE, 'lib', 'preview-assets.mjs'));
  cpSync(join(REPO_ROOT, 'lib', 'share-policy.mjs'), join(HERE, 'lib', 'share-policy.mjs'));
}

console.log(`已构建${android ? '安卓版' : '公网中继'}静态资源：${OUT_DIR}`);
