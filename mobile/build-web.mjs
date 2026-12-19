import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const path = name => fileURLToPath(new URL(name, import.meta.url));
execFileSync(process.execPath, [path('../relay-server/build-static.mjs'), '--android'], { stdio: 'inherit' });
const runtimePath = path('www/vendor/l2d.js');
const runtime = readFileSync(runtimePath, 'utf8');
// Keep the main Cubism canvas transparent without changing its mask framebuffer clears.
const opaqueCanvasClear = /(\.clearColor\(\s*0,\s*0,\s*0,\s*)1(\s*\),\s*\w+\.enable\(\w+\.DEPTH_TEST\))/g;
writeFileSync(runtimePath, runtime.replace(opaqueCanvasClear, (_match, before, after) => before + '0' + after));
for (const name of ['android-start.js', 'android.css', 'morai-signal.svg', 'android-direct-download.js', 'android-tts.js',
  'android-pull-refresh.js', 'android-pull-refresh.css', 'android-pet-visibility.css', 'pet-overlay.html', 'pet-overlay.js', 'pet-overlay.css']) {
  copyFileSync(path(name), path(`www/${name}`));
}
const icons = 'android/app/src/main/res/drawable-nodpi';
mkdirSync(path(icons), { recursive: true });
copyFileSync(path('../public/morai-icon-192.png'), path(`${icons}/morai_android_icon.png`));
const source = readFileSync(path('www/index.html'), 'utf8');
writeFileSync(path('www/index.html'), source.replace('</head>', `
  <link rel="stylesheet" href="/android.css">
  <link rel="stylesheet" id="morai-native-pet-styles" href="/android-pet-visibility.css">
  <script src="/android-start.js"></script>
  <script type="module" src="/android-tts.js"></script>
  <script type="module" src="/android-pull-refresh.js"></script>
</head>`).replace('<body>', `<body>
  <div id="android-launch" aria-hidden="true">
    <div class="android-orbit"><img src="/morai-signal.svg" alt=""></div>
    <strong>MORAI</strong>
    <div class="android-pulse"></div>
  </div>`));
