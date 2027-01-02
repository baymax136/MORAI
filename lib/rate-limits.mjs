export function remainingQuota(result) {
  const snapshot = result?.rateLimits ?? result;
  if (!snapshot || snapshot.ordinaryUsageAllowed === false) return { percent: null };
  if (snapshot.credits?.unlimited) return { percent: 100, unlimited: true, planType: snapshot.planType };
  const windows = [snapshot.primary, snapshot.secondary].filter(window =>
    Number.isFinite(window?.usedPercent) && window.usedPercent >= 0);
  if (!windows.length) return { percent: null };
  const limiting = windows.reduce((current, window) => window.usedPercent > current.usedPercent ? window : current);
  return {
    percent: Math.round(Math.min(100, Math.max(0, 100 - limiting.usedPercent))),
    usedPercent: limiting.usedPercent,
    resetsAt: limiting.resetsAt,
    windowDurationMins: limiting.windowDurationMins,
    planType: snapshot.planType
  };
}
