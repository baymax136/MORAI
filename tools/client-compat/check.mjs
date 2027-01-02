import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { moraiVersion } from '../../lib/version.mjs';
import { cliContracts } from '../../lib/providers/cli/protocol.mjs';
import { conversation } from '../../lib/software/live-conversation.mjs';
import { inspectSoftware } from '../../lib/software/probes.mjs';
import { latestPackage, newerVersion, softwareCatalog } from '../../lib/software/packages.mjs';

const { values } = parseArgs({ options: {
  only: { type: 'string' }, online: { type: 'boolean' }, json: { type: 'boolean' },
  report: { type: 'string' }, strict: { type: 'boolean' }, live: { type: 'boolean' }, help: { type: 'boolean' }
} });
if (values.help) {
  console.log('node tools/client-compat/check.mjs [--only ID] [--online] [--json] [--report report.json] [--strict]');
  console.log('默认只读。显式指定 --live --only CLI编号 会调用当前账号发两条测试消息，可能消耗额度并保留原生会话。');
  console.table(softwareCatalog.map(({ id, label }) => ({ id, label })));
  process.exit(0);
}
const entries = softwareCatalog.filter(entry => !values.only || entry.id === values.only);
if (!entries.length || (values.live && !Object.hasOwn(cliContracts, values.only))) {
  console.error('请用 --help 查看可选编号。真实对话必须用 --only 指定单个受支持的 CLI。');
  process.exit(2);
}

const clients = await inspectSoftware(entries, { test: true, archive: process.env.MORAI_CODEX_ARCHIVE });
for (const row of clients) {
  row.label = entries.find(entry => entry.id === row.id).label;
  if (values.online) {
    try {
      const release = await latestPackage(row.id);
      Object.assign(row, release, { update: release.store ? release.update : newerVersion(release.latest, row.version) });
    } catch { row.checkError = '更新源查询失败'; }
  }
  if (values.live && row.test.status === 'pass') row.live = await conversation(row.id);
}
const output = JSON.stringify({ moraiVersion, platform: process.platform, arch: process.arch, time: new Date(), clients }, null, 2);
if (values.report) await writeFile(values.report, output + '\n', { mode: 0o600 });
if (values.json) console.log(output);
else {
  console.log('MORAI ' + moraiVersion + ' · 客户端适配检查 · ' + process.platform + ' ' + process.arch);
  for (const row of clients) {
    console.log([row.label, row.version || (row.installed ? '版本未知' : '未安装'), row.test.status, row.test.detail,
      row.latest && '安装源 ' + row.latest, row.update && '可更新', row.checkError, row.live?.detail].filter(Boolean).join(' · '));
  }
}
if (clients.some(row => row.test.status === 'fail' || row.live?.status === 'fail' || row.checkError ||
    (values.strict || values.live) && row.test.status !== 'pass')) process.exitCode = 1;
