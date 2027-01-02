// A pool routes each conversation to one account. Percentages from different
// subscriptions cannot be added or averaged into a meaningful quota.
export function displayQuota(result, accountId) {
  if (!Array.isArray(result?.pool)) return result;
  const member = accountId ? result.pool.find(row => row.id === accountId) : result.pool.find(row => row.available);
  if (member?.blockedUntil > Date.now()) {
    return { group: member.label, percent: 0, resetsAt: member.blockedUntil / 1000 };
  }
  if (!member?.available || !Number.isFinite(member.percent)) return result;
  return { ...member, group: member.label };
}

export function usageTone(percent, remaining = false) {
  const health = remaining ? percent : 100 - percent;
  return health >= 50 ? 'green' : health >= 20 ? 'yellow' : 'red';
}

function parseResetTextDurationSec(resetText) {
  const raw = String(resetText || '').trim();
  if (!raw) return null;
  const match = raw.match(/Resets?\s+in\s+(.+)/i);
  const body = match ? match[1] : raw;
  let total = 0;
  let matched = false;
  for (const [pattern, factor] of [
    [/(\d+)\s*(?:d|天)/i, 86400],
    [/(\d+)\s*(?:h|小时)/i, 3600],
    [/(\d+)\s*(?:m|分钟|分)/i, 60],
    [/(\d+)\s*(?:s|秒)/i, 1]
  ]) {
    const m = pattern.exec(body);
    if (m) {
      total += Number(m[1]) * factor;
      matched = true;
    }
  }
  return matched ? total : null;
}

export function resolveQuotaResetSec(entry, updatedAtMs, nowMs = Date.now()) {
  if (Number.isFinite(entry?.resetsAt) && entry.resetsAt > 0) {
    return entry.resetsAt > 1e12 ? Math.floor(entry.resetsAt / 1000) : Math.floor(entry.resetsAt);
  }
  const durSec = parseResetTextDurationSec(entry?.resetText);
  if (durSec !== null) {
    const baseMs = Number.isFinite(updatedAtMs) && updatedAtMs > 0 ? updatedAtMs : nowMs;
    return Math.floor(baseMs / 1000) + durSec;
  }
  return 0;
}

export function formatQuotaCountdown(resetsAtSec, { prefix = '', nowMs = Date.now(), fallbackText = '' } = {}) {
  let body = '';
  if (Number.isFinite(resetsAtSec) && resetsAtSec > 0) {
    const diffSec = Math.floor(resetsAtSec - nowMs / 1000);
    if (diffSec <= 0) body = '即将刷新';
    else if (diffSec < 60) body = `${diffSec}秒后刷新`;
    else if (diffSec < 3600) {
      const mins = Math.floor(diffSec / 60);
      const secs = String(diffSec % 60).padStart(2, '0');
      body = `${mins}分${secs}秒后刷新`;
    } else if (diffSec < 86400) {
      const hours = Math.floor(diffSec / 3600);
      const mins = Math.floor((diffSec % 3600) / 60);
      body = mins > 0 ? `${hours}小时${mins}分后刷新` : `${hours}小时后刷新`;
    } else {
      const days = Math.floor(diffSec / 86400);
      const hours = Math.floor((diffSec % 86400) / 3600);
      body = hours > 0 ? `${days}天${hours}小时后刷新` : `${days}天后刷新`;
    }
  } else if (fallbackText) {
    body = fallbackText;
  } else {
    body = '额度已用完';
  }
  return prefix ? `${prefix} · ${body}` : body;
}

export function exhaustedQuotaInfo(result, nowMs = Date.now()) {
  if (!result || typeof result !== 'object') return null;
  const windows = Array.isArray(result.windows) ? result.windows.filter(win => Number.isFinite(win?.percent)) : [];
  if (windows.length) {
    const exhausted = windows.filter(win => win.percent <= 0);
    if (!exhausted.length) return null;
    // If multiple windows are exhausted, show the latest reset (when the account actually becomes usable again).
    const chosen = exhausted
      .map(win => ({ win, resetsAt: resolveQuotaResetSec(win, result.updatedAt, nowMs) }))
      .sort((a, b) => b.resetsAt - a.resetsAt)[0];
    const prefix = chosen.win.shortLabel || (chosen.win.id === '5h' ? '5h' : chosen.win.id === 'weekly' ? '周' : '');
    const text = formatQuotaCountdown(chosen.resetsAt, { prefix, nowMs });
    const label = chosen.win.label || prefix || '额度';
    return {
      exhausted: true,
      prefix,
      resetsAt: chosen.resetsAt,
      text,
      title: `${label}已用完，${formatQuotaCountdown(chosen.resetsAt, { nowMs })}`
    };
  }
  if (Number.isFinite(result.percent) && result.percent <= 0) {
    const resetsAt = resolveQuotaResetSec(result, result.updatedAt, nowMs);
    const text = formatQuotaCountdown(resetsAt, { nowMs });
    return {
      exhausted: true,
      prefix: '',
      resetsAt,
      text,
      title: `额度已用完，${text}`
    };
  }
  return null;
}

export function createUsageCircle(percent, label, { remaining = false, tone: preferredTone } = {}) {
  const value = Math.min(100, Math.max(0, Math.round(percent)));
  const tone = preferredTone || usageTone(value, remaining);
  const wrapper = document.createElement('span');
  wrapper.className = `usage-circle tone-${tone}`;
  wrapper.setAttribute('role', 'img');
  wrapper.setAttribute('aria-label', `${label} ${value}%`);
  wrapper.title = `${label} ${value}%`;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 44 44');
  svg.setAttribute('aria-hidden', 'true');
  for (const className of ['usage-track', 'usage-value']) {
    const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    circle.setAttribute('cx', '22');
    circle.setAttribute('cy', '22');
    circle.setAttribute('r', '17');
    circle.setAttribute('class', className);
    if (className === 'usage-value') {
      circle.setAttribute('stroke-dasharray', `${value * 106.814 / 100} 106.814`);
      circle.setAttribute('transform', 'rotate(-90 22 22)');
    }
    svg.append(circle);
  }
  const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
  text.setAttribute('x', '22');
  text.setAttribute('y', '25');
  text.setAttribute('text-anchor', 'middle');
  text.textContent = `${value}%`;
  svg.append(text);
  wrapper.append(svg);
  return wrapper;
}
