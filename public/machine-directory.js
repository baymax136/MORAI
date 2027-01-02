const maxMachines = 24;
const machineId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

export function machineUrl(value) {
  let url;
  try { url = new URL(value.trim()); } catch { throw new Error('请输入电脑窗口显示的完整 http:// 或 https:// 地址。'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' ||
      [...url.searchParams].some(([key, value]) => !(key === 'view' && value === 'threads') &&
        !(key === 'review' && value === '1' && url.searchParams.get('activity') && url.searchParams.get('thread')) &&
        !['thread', 'agent', 'mode', 'chat', 'activity'].includes(key))) {
    throw new Error('请使用 MORAI 电脑入口地址或配对链接。');
  }
  return url;
}

export function cleanMachines(value) {
  if (!Array.isArray(value)) return [];
  const entries = new Map();
  for (const row of value.slice(0, maxMachines)) {
    if (!row || typeof row.origin !== 'string') continue;
    let url;
    try { url = machineUrl(row.origin); } catch { continue; }
    const text = value => typeof value === 'string' ? value.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 60) : '';
    entries.set(url.origin, {
      origin: url.origin,
      name: text(row.name) || url.host,
      ...(typeof row.id === 'string' && machineId.test(row.id) ? { id: row.id } : {}),
      ...(['win32', 'darwin'].includes(row.platform) ? { platform: row.platform } : {})
    });
  }
  return [...entries.values()];
}

export function mergeMachines(current, incoming) {
  return cleanMachines([...cleanMachines(incoming), ...cleanMachines(current)].slice(-maxMachines));
}

export function transferMachineUrl(destination, directory) {
  const url = machineUrl(destination);
  const hash = new URLSearchParams();
  const pair = new URLSearchParams(url.hash.slice(1)).get('pair');
  if (pair && /^[A-Za-z\d_-]{16,64}$/.test(pair)) hash.set('pair', pair);
  hash.set('machines', JSON.stringify(cleanMachines(directory)));
  url.hash = hash.toString();
  return url.href;
}
