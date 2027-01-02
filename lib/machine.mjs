import { randomUUID } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { dirname, join } from 'node:path';

export function machineIdentity(directory, name = hostname(), platform = process.platform) {
  const path = join(directory, 'machine.json');
  let id;
  try {
    ({ id } = JSON.parse(readFileSync(path, 'utf8')));
    if (typeof id !== 'string' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)) throw new Error('电脑标识文件无效。');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    mkdirSync(dirname(path), { recursive: true });
    id = randomUUID();
    const temporary = path + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temporary, JSON.stringify({ id }) + '\n', { flag: 'wx', mode: 0o600 });
      linkSync(temporary, path);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      return machineIdentity(directory, name, platform);
    } finally { rmSync(temporary, { force: true }); }
  }
  const label = typeof name === 'string' ? name.trim().replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 60) : '';
  return { id, name: label || hostname(), platform, capabilities: { serverTranscription: platform === 'win32' } };
}
