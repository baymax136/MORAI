import { readFileSync } from 'node:fs';
import { lstat, opendir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, parse, resolve } from 'node:path';

const technical = /^(?:[a-zA-Z][a-zA-Z0-9-]{1,23}(?:\.[a-zA-Z]{1,4})?|[\u3400-\u9fff]{2,10})$/;
const blocked = /(?:token|password|credential|secret|apikey|privatekey|^sk-|^gh[pousr]_|^[0-9a-f]{12,}|(?:\d.*){6})/i;

// Do not pass the message history, identifiers that look like credentials,
// paths, or arbitrary prompt text to the recognizer.
export function selectHotwords(values) {
  if (!Array.isArray(values)) return [];
  const words = new Map();
  let chars = 0;
  for (const word of values.slice(0, 128)) {
    if (typeof word !== 'string' || word.length > 24 || !technical.test(word) || blocked.test(word)) continue;
    if (words.has(word.toLowerCase())) continue;
    if (words.size >= 24 || chars + word.length > 200) break;
    words.set(word.toLowerCase(), word);
    chars += word.length;
  }
  return [...words.values()];
}

// The caller resolves cwd from a known thread, never from the request path.
// Inspect only package names and immediate source filenames, never file bodies.
export async function projectSpeechTerms(cwd) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) return [];
  const dir = resolve(cwd);
  if (dir === homedir() || dir === parse(dir).root) return [];
  const terms = [basename(dir)];
  try {
    const file = join(dir, 'package.json');
    const meta = await lstat(file);
    if (meta.isFile() && meta.size <= 256 * 1024) {
      const pkg = JSON.parse(await readFile(file, 'utf8'));
      for (const group of [pkg.dependencies, pkg.devDependencies, pkg.peerDependencies]) {
        if (!group || typeof group !== 'object') continue;
        for (const name of Object.keys(group).slice(0, 16)) terms.push(name.split('/').at(-1));
      }
    }
  } catch { /* A project need not have a Node manifest. */ }
  const files = [];
  for (const path of [dir, join(dir, 'src')]) {
    try {
      if (!(await lstat(path)).isDirectory()) continue;
      let count = 0;
      for await (const entry of await opendir(path)) {
        if (++count > 128) break;
        if (!entry.isFile()) continue;
        const match = entry.name.match(/^([a-zA-Z][\w-]{2,23})\.(?:[cm]?[jt]sx?|py|rs|go|java|kt|vue|swift|cs|cpp)$/i);
        if (match && !/^(index|app|main|config|test|server|setup)$/i.test(match[1])) files.push(match[1]);
      }
    } catch { /* Missing or inaccessible source directory. */ }
  }
  return selectHotwords([...terms.slice(0, 9), ...files.slice(0, 8), ...terms.slice(9), ...files.slice(8)]);
}

// This bilingual Zipformer accepts tokenized English word-start pieces
// and individual Han characters. Skip a word if any part is out of vocabulary.
export function zipformerBias(tokensPath, words) {
  if (!words.length) return '';
  const vocab = new Set(readFileSync(tokensPath, 'utf8').split(/\r?\n/).map(row => row.split(' ')[0]));
  const lines = [];
  for (const word of selectHotwords(words)) {
    if (/^[\u3400-\u9fff]+$/.test(word)) {
      if ([...word].every(c => vocab.has(c))) lines.push([...word].join(' '));
      continue;
    }
    const latin = word.toUpperCase().replace(/[.-]/g, '▁');
    let rest = '▁' + latin;
    const parts = [];
    while (rest) {
      let n = rest.length;
      while (n > 0 && !vocab.has(rest.slice(0, n))) n--;
      if (!n) break;
      parts.push(rest.slice(0, n));
      rest = rest.slice(n);
    }
    if (!rest) lines.push(parts.join(' '));
  }
  return lines.join('\n');
}
