// Run on the relay host, never in a request handler.
import { closeSync, openSync, writeFileSync } from 'node:fs';
import { openSubscriptionStore } from './server.mjs';

const args = process.argv.slice(2);
const recover = args.includes('--recover');
const output = args.find(arg => arg.startsWith('--out='))?.slice(6);
if (args.some(arg => arg !== '--recover' && !arg.startsWith('--out='))) throw Error('用法 node admin-setup.mjs [--recover] [--out=文件路径]');
const store = await openSubscriptionStore();
if (!store) throw Error('请先配置订阅数据库。');
let fd;
try {
  const origin = new URL(process.env.RELAY_PUBLIC_ORIGIN);
  if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && ['localhost','127.0.0.1'].includes(origin.hostname))) {
    throw Error('请配置 HTTPS 的 RELAY_PUBLIC_ORIGIN。');
  }
  if (output) fd = openSync(output, 'wx', 0o600);
  const { ticket, until } = await store.admin.issueSetup(recover);
  const url = origin.origin + '/admin#setup=' + ticket;
  if (output) {
    writeFileSync(fd, '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="referrer" content="no-referrer">' +
      '<title>MORAI 管理员设置</title><body><p>此入口仅供管理员本人使用，设置后请删除本文件。</p>' +
      '<a rel="noreferrer" href="' + url + '">设置 MORAI 管理员账号和密码</a>' +
      '<script>location.replace(document.querySelector("a").href)</script></body></html>');
  } else {
    console.log('请在可信浏览器中打开以下一次性地址，切勿转发。');
    console.log(url);
  }
  console.log('有效期至 ' + new Date(until).toISOString());
} finally {
  if (fd !== undefined) closeSync(fd);
  await store.close();
}
