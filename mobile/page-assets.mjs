import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The APK and every signed update use the same pair of entry points. Direct
// mode keeps the desktop origin and never receives the Capacitor identity API.
export function pageAssets(root = fileURLToPath(new URL('../', import.meta.url)), source) {
  const read = path => readFileSync(join(root, path));
  const files = new Map();
  const html = read('public/index.html').toString();
  const version = html.match(/<meta name="morai-web" content="([\d.]+-\d{8})">/)?.[1];
  if (!version) throw Error('缺少安卓页面版本');
  files.set('page-version.txt', Buffer.from(version));
  files.set('direct.html', Buffer.from(html.replace('</head>', `
  <script src="/android-direct-voice.js"></script>
  <link rel="stylesheet" href="/android-pet-visibility.css" id="morai-native-pet-styles">
  <script type="module" src="/android-direct-download.js"></script>
</head>`)));
  files.set('index.html', Buffer.from(html.replace('</head>', `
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
  </div>`)));
  const runtime = readFileSync(join(source, 'vendor/l2d.js'), 'utf8');
  // Leave Cubism's offscreen mask buffers alone.
  files.set('vendor/l2d.js', Buffer.from(runtime.replace(/(\.clearColor\(\s*0,\s*0,\s*0,\s*)1(\s*\),\s*\w+\.enable\(\w+\.DEPTH_TEST\))/g, (_match, before, after) => before + '0' + after)));
  files.set('notifications.js', read('public/notifications.js'));
  files.set('task-complete.mp3', read('assets/酱酱.mp3'));
  for (const file of ['android-start.js', 'android.css', 'morai-signal.svg', 'android-direct-voice.js', 'android-direct-download.js', 'android-download.js', 'android-tts.js',
    'android-pull-refresh.js', 'android-pull-refresh.css', 'android-pet-visibility.css', 'pet-overlay.html', 'pet-overlay.js', 'pet-overlay.css']) {
    files.set(file, read('mobile/' + file));
  }
  return files;
}
