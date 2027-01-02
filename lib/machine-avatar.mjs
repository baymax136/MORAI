import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Every host has its own profile. Never accept a filename or remote URL.
const file = 'machine-avatar.json';
export const avatarLimit = 128 * 1024;

function profile({ color, image } = {}) {
  if (typeof color !== 'string' || !/^#[\da-f]{6}$/i.test(color)) throw Error('请选择有效的头像颜色。');
  if (typeof image !== 'string' || image.length > avatarLimit - 1024) throw Error('头像文件无效或过大。');
  if (image) {
    if (!/^data:image\/png;base64,[a-z\d+/]+=*$/i.test(image)) throw Error('头像格式无效。');
    const bytes = Buffer.from(image.slice(22), 'base64');
    // The editor draws a square 128px thumbnail before sending it.
    if (bytes.length < 45 || bytes.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452' ||
        bytes.readUInt32BE(16) !== 128 || bytes.readUInt32BE(20) !== 128 ||
        bytes.toString('hex', bytes.length - 12) !== '0000000049454e44ae426082') throw Error('头像图片无效。');
  }
  return { color, image };
}

export function machineAvatar(dir, machine, input) {
  const path = join(dir, file);
  let avatar;
  if (input !== undefined) {
    if (!machine.id || input?.id !== machine.id) throw Object.assign(Error('已切换电脑，请重新选择头像。'), { status: 409 });
    try { avatar = profile(input); }
    catch (error) { throw Object.assign(error, { status: 400 }); }
    mkdirSync(dir, { recursive: true });
    const tmp = path + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(tmp, JSON.stringify(avatar), { flag: 'wx', mode: 0o600 });
      renameSync(tmp, path);
    } finally { rmSync(tmp, { force: true }); }
  } else {
    try { avatar = profile(JSON.parse(readFileSync(path, 'utf8'))); }
    catch { avatar = { color: '', image: '' }; }
  }
  return { id: machine.id, name: machine.name, ...avatar };
}
