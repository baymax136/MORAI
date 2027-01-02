// All watchdog deadlines use elapsed time. After sleep or a long scheduling
// pause, give the peer a full interval to answer before considering it hung.
export function heartbeat({ timeout = 90000, now = () => performance.now() } = {}) {
  let last = now(), checked = last;
  return {
    beat() { last = now(); },
    expired() {
      const time = now();
      if (time - checked > 30000) last = time;
      checked = time;
      return time - last >= timeout;
    }
  };
}

export function recoveryHistory(history, now = Date.now()) {
  const recent = String(history || '').split(',').map(Number)
    .filter(time => time > 0 && time <= now && now - time < 600000);
  return recent.length < 3 ? [...recent, now].join(',') : null;
}
