// Run inside the unpacked Electron runtime. Do not fall back to the checkout.
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { resolve, join } = require('node:path');

const app = resolve(process.argv[2]);
const expected = process.argv[3];
assert.equal(process.arch, expected);
const modules = join(app, 'node_modules');
const platform = process.platform === 'win32' ? 'win' : process.platform;
const native = 'sherpa-onnx-' + platform + '-' + expected;
const speech = require(join(modules, 'sherpa-onnx-node'));
assert.equal(typeof speech.OnlineRecognizer, 'function');
assert.equal(typeof speech.OfflineRecognizer, 'function');
assert.ok(Object.keys(require.cache).some(key => key.startsWith(modules) &&
  key.endsWith(join(native, 'sherpa-onnx.node'))), '未从安装包加载语音原生组件');
for (const file of ['speech-strategy.js', 'voice-settings.js', 'offline-dictation.js'])
  assert.ok(existsSync(join(app, 'public', file)), file);
console.log('已验证语音组件', native);
