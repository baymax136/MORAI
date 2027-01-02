import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { strToU8, zipSync } from 'fflate';
import { moraiVersion } from '../../lib/version.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const files = {};
const name = path => relative(root, path).split(sep).join('/');
function include(path) {
  const key = name(path);
  if (Object.hasOwn(files, key)) return;
  if (key.startsWith('..')) throw Error('测试包路径越界。');
  const text = readFileSync(path, 'utf8');
  files[key] = strToU8(text);
  for (const [, specifier] of text.matchAll(/^(?:import|export)\s+[^;\n]*?from ['"]([^'"]+)['"]/gm)) {
    if (specifier.startsWith('.')) include(resolve(dirname(path), specifier));
    else if (!specifier.startsWith('node:') && specifier !== 'ws') throw Error('未打包依赖 ' + specifier);
  }
}
for (const file of ['tools/client-compat/check.mjs', 'test/cli-contracts.test.mjs', 'test/client-software.test.mjs', 'test/cli-local.test.mjs',
  'docs/客户端适配.md', 'LICENSE']) include(join(root, file));
const ws = join(root, 'node_modules', 'ws');
for (const entry of readdirSync(ws, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !/^(?:LICENSE|package\.json|.*\.[cm]?js)$/.test(entry.name)) continue;
  const path = join(entry.parentPath, entry.name);
  files[name(path)] = readFileSync(path);
}
files['package.json'] = strToU8(JSON.stringify({ private: true, type: 'module', version: moraiVersion }));
const test = 'node --test test/cli-contracts.test.mjs test/client-software.test.mjs test/cli-local.test.mjs';
const check = 'node tools/client-compat/check.mjs --report report.json';
files['check.cmd'] = strToU8(['@echo off', 'cd /d "%~dp0"', 'chcp 65001 >nul', test, 'set "rc=%errorlevel%"',
  check, 'if errorlevel 1 set "rc=1"', 'pause', 'exit /b %rc%', ''].join('\r\n'));
files['check.command'] = [strToU8(['#!/bin/sh', 'cd "$(dirname "$0")" || exit 1', 'rc=0', test + ' || rc=1',
  check + ' || rc=1', 'exit "$rc"', ''].join('\n')), { os: 3, attrs: 0o100755 << 16 }];
const target = join(root, 'release', 'MORAI-client-check-' + moraiVersion + '.zip');
mkdirSync(dirname(target), { recursive: true });
writeFileSync(target, zipSync(files));
console.log(target);
