// Compare the visible tail at departure with the same conversation on return.
// Never parse claims in an assistant's prose as tool or test results.
// Compact identity and state checksums. No paths, commands or text go into a
// checkpoint, including on a LAN page without Web Crypto.
function checksum(value, seed) {
  let n = seed;
  for (let i = 0; i < value.length; i++) n = Math.imul(n ^ value.charCodeAt(i), 16777619);
  return (n >>> 0).toString(16).padStart(8, '0');
}
function identity(turn, id) {
  const key = JSON.stringify([turn, id]);
  return checksum(key, 2166136261) + checksum(key, 5381);
}
function stamp(item) {
  return identity(item.turnId, item.id) + checksum([item.status, item.phase,
    item.kind === 'agentMessage' ? item.text?.length : '', item.exitCode].join('/'), 2166136261);
}
export function reviewSnapshot(items) {
  return items.slice(-320).filter(i => i.id && i.turnId).map(stamp);
}

export const testCommand = /(?:^|[\s;&|])(?:npm (?:run )?test|(?:pnpm|yarn|bun) (?:run )?test|node(?:\.exe)? (?:--\S+ )*--test|(?:python\S* -m )?pytest|go test|cargo test|vitest|jest|dotnet test|gradlew?(?:\.bat)? test)(?:\s|$)/i;

// Only read runner summaries, never assistant prose, suite counts or command
// exit codes. Multiple invocations count runs, not distinct test names.
export function testSummary(command, output) {
  if (!testCommand.test(command || '') || !output) return;
  const tail = output.slice(-8192).replace(/\r/g, '');
  const values = (pass, fail, skip = 0) => {
    if ([pass, fail, skip].every(n => Number.isSafeInteger(n) && n >= 0)) return { pass, fail, skip };
  };
  const node = tail.match(/^[ℹ#]\s+pass\s+(\d+)\s*\n[ℹ#]\s+fail\s+(\d+)(?:\s*\n[ℹ#]\s+cancelled\s+(\d+))?(?:\s*\n[ℹ#]\s+skipped\s+(\d+))?(?:\s*\n[ℹ#]\s+todo\s+(\d+))?/m);
  if (node) return values(+node[1], +node[2], +(node[3] || 0) + +(node[4] || 0) + +(node[5] || 0));
  const rust = tail.match(/^test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored/m);
  if (rust) return values(+rust[1], +rust[2], +rust[3]);
  const line = tail.split('\n').findLast(line =>
    /^\s*Tests(?::|\s{2,})/.test(line) || /^\s*=*\s*\d+ (?:passed|failed|skipped|errors?).* in [\d.]+s/.test(line));
  if (!line || !/\d+ (?:passed|failed|skipped|errors?)\b/.test(line)) return;
  const count = name => Number(line.match(new RegExp('(\\d+) ' + name + '\\b'))?.[1] || 0);
  return values(count('passed'), count('failed') + count('errors?'), count('skipped') + count('todo'));
}

export function reviewChanges(before, items, pending = 0) {
  const tail = items;
  const seen = new Map(before?.map(mark => typeof mark === 'string' ? [mark.slice(0, 16), mark] :
    [identity(mark[0], mark[1]), mark]));
  let last = -1;
  const changes = [];
  for (const [i, item] of tail.entries()) {
    if (!item.id || !item.turnId) continue;
    const previous = seen.get(identity(item.turnId, item.id));
    if (!previous) continue;
    last = i;
    if (typeof previous === 'string' ? previous !== stamp(item) :
      previous[2] !== (item.status || '') || item.kind === 'agentMessage' && previous[3] !== item.text?.length) changes.push(item);
  }
  const rows = before ? [...changes, ...tail.slice(last + 1)] : [];
  const files = new Map(), commands = [], replies = [];
  const totals = { added: 0, removed: 0, diffs: 0, runs: 0, pass: 0, fail: 0, skip: 0 };
  for (const item of rows) {
    if (item.kind === 'fileChange' && ['completed', 'success', 'applied'].includes(item.status)) {
      for (const file of item.changes ?? []) if (file.path) {
        files.set(file.path, item);
        if (file.hasDiff !== false && Number.isInteger(file.added) && Number.isInteger(file.removed)) {
          totals.diffs++;
          totals.added += file.added;
          totals.removed += file.removed;
        }
      }
    } else if (item.kind === 'commandExecution' && ['completed', 'failed'].includes(item.status)) {
      commands.push(item);
      const summary = item.tests;
      if (summary && ['pass', 'fail', 'skip'].every(k => Number.isSafeInteger(summary[k]) && summary[k] >= 0)) {
        totals.runs++;
        for (const k of ['pass', 'fail', 'skip']) totals[k] += summary[k];
      }
    } else if (item.kind === 'agentMessage' && (!item.phase || item.phase === 'final_answer') && item.text?.trim()) replies.push(item);
  }
  const failed = commands.filter(item => item.status === 'failed' || Number(item.exitCode) > 0);
  const tests = commands.filter(item => item.tests || testCommand.test(item.text));
  const labels = [files.size && files.size + ' 个文件改动', commands.length && commands.length + ' 条命令',
    failed.length && failed.length + ' 条失败', pending && pending + ' 项待确认'].filter(Boolean);
  return { files, commands, replies, tests, pending, labels, totals, partial: Boolean(before?.length && last === -1) };
}

// Read marks contain identifiers only. Limit both history depth and the number
// of conversations. A page with unavailable storage still works in memory.
export function createReviewHistory(storage) {
  const key = 'morai:review-marks:v1';
  const read = () => {
    try { return new Map(JSON.parse(storage().getItem(key) || '[]')); }
    catch { return new Map(); }
  };
  const seen = read();
  return {
    get(id) { const mark = read().get(id) ?? seen.get(id); return Array.isArray(mark) ? mark : mark?.cursor; },
    time(id) { return (read().get(id) ?? seen.get(id))?.visited || 0; },
    save(id, items) {
      if (!id || !items?.length) return;
      const snapshot = reviewSnapshot(items);
      if (!snapshot.length) return;
      seen.delete(id);
      const mark = { cursor: snapshot, visited: Date.now() };
      seen.set(id, mark);
      if (seen.size > 24) seen.delete(seen.keys().next().value);
      try {
        const marks = read();
        marks.delete(id);
        marks.set(id, mark);
        storage().setItem(key, JSON.stringify([...marks].slice(-24)));
      } catch {}
    }
  };
}

// Opt-in, in-memory trace. Only allowlisted fields leave the queue.
export function createReceiptTrace() {
  const entries = [], tokens = new Map(), previous = new Map();
  const allowed = new Set(['queued', 'held', 'sending', 'uncertain', 'timedOut', 'failed', 'confirmed', 'cancelled',
    'request', 'history', 'desktop', 'anchored', 'duplicate', 'rebind', 'reconnect', 'deferred', 'dispatch', 'live', 'saved']);
  let serial = 0, enabled = false;
  return {
    enable(value) {
      enabled = Boolean(value);
      if (!enabled) { entries.length = serial = 0; tokens.clear(); previous.clear(); }
    },
    note(id, step) {
      if (!enabled || !id || !allowed.has(step) || previous.get(id) === step) return;
      if (!tokens.has(id)) tokens.set(id, ++serial);
      previous.set(id, step);
      entries.push({ at: new Date().toISOString(), ref: tokens.get(id), step });
      if (entries.length > 150) entries.shift();
      if (tokens.size > 150) {
        const oldest = tokens.keys().next().value;
        tokens.delete(oldest);
        previous.delete(oldest);
      }
    },
    entries: () => entries.slice()
  };
}

// Local timings measure what this tab actually observed. A prompt that
// vanishes (including on disconnect) is never counted as an answer.
export function createUsageSummary(clock = () => performance.now()) {
  const starts = new Map(), decisions = [], visits = [], sheets = [];
  let visit;
  const key = (thread, kind, id) => JSON.stringify([thread, kind, id]);
  const percentile = (numbers, fraction) => numbers.slice().sort((a, b) => a - b)[Math.ceil(numbers.length * fraction) - 1];
  return {
    begin(relay) {
      visit = { relay: Boolean(relay), at: clock() };
      visits.push(visit);
      if (visits.length > 64) visits.shift();
    },
    see(thread, state) {
      if (visit && state.items?.length) {
        visit.elapsed = clock() - visit.at;
        visit = undefined;
      }
      for (const [kind, cards] of [['approval', state.approvals], ['answer', state.questions]]) {
        for (const card of cards ?? []) {
          const id = key(thread, kind, kind === 'approval' ? card.id : card.key);
          if (!starts.has(id)) starts.set(id, clock());
          if (starts.size > 128) starts.delete(starts.keys().next().value);
        }
      }
    },
    handled(thread, kind, id) {
      const k = key(thread, kind, id);
      if (!starts.has(k)) return;
      decisions.push(clock() - starts.get(k));
      starts.delete(k);
      if (decisions.length > 128) decisions.shift();
    },
    painted(ms) {
      if (ms >= 0 && ms < 10000) sheets.push(ms);
      if (sheets.length > 80) sheets.shift();
    },
    lines() {
      const seconds = ms => (ms / 1000).toFixed(1) + ' 秒';
      const lines = [];
      if (sheets.length) lines.push('本页弹窗 ' + sheets.length + ' 次 · 点击到下一帧中位 ' +
        Math.round(percentile(sheets, .5)) + ' 毫秒 · 90% 在 ' + Math.round(percentile(sheets, .9)) + ' 毫秒内');
      for (const relay of [false, true]) {
        const scope = visits.filter(v => v.relay === relay);
        const times = scope.filter(v => v.elapsed != null).map(v => v.elapsed);
        if (scope.length) lines.push((relay ? '公网' : '直连') + '进入会话 ' + times.length + '/' + scope.length +
          (times.length ? ' · 中位用时 ' + seconds(percentile(times, .5)) : ''));
      }
      if (decisions.length) lines.push('本页已处理 ' + decisions.length + ' 次审批或回答 · 中位用时 ' +
        seconds(percentile(decisions, .5)) + ' · 90% 在 ' + seconds(percentile(decisions, .9)) + '内');
      return lines;
    }
  };
}

// Count active days, not users. No account identifiers or transcript fields.
export function createUsageDays(storage, clock = Date.now) {
  const key = 'morai:usage-days:v1';
  const allowed = ['open', 'direct', 'relay', 'read', 'handled', 'trial', 'plan', 'expired', 'ready'];
  const counts = ['tryDirect', 'tryRelay', 'readDirect', 'readRelay'];
  let pending;
  const today = () => {
    const d = new Date(clock());
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;
  };
  const read = () => {
    try {
      const raw = JSON.parse(storage().getItem(key) || 'null');
      if (!Array.isArray(raw)) return;
      const day = today();
      return raw.filter(r => Number.isInteger(r?.day) && r.day > day - 30 && r.day <= day)
        .map(r => Object.fromEntries([['day', r.day], ...allowed.filter(k => r[k] === true).map(k => [k, true]),
          ...counts.filter(k => Number.isSafeInteger(r[k]) && r[k] > 0 && r[k] < 1000000).map(k => [k, r[k]])]));
    } catch {}
  };
  let days = read();
  function note(event) {
    if (!days || !(allowed.includes(event) || counts.includes(event))) return;
    if (event === 'read' && pending) {
      if (pending.day === today()) note(pending.route);
      pending = undefined;
    }
    const day = today();
    if (days.at(-1)?.day === day && days.at(-1)[event] === true) return;
    days = read();
    if (!days) return;
    if (days.at(-1)?.day !== day) days.push({ day, open: true });
    days.at(-1)[event] = counts.includes(event) ? (days.at(-1)[event] || 0) + 1 : true;
    try { storage().setItem(key, JSON.stringify(days)); } catch { days = undefined; }
  }
  return {
    get enabled() { return Boolean(days); },
    enable(value) {
      pending = undefined;
      try {
        if (value) storage().setItem(key, '[]');
        else storage().removeItem(key);
        days = read();
        if (value) note('open');
      } catch { days = undefined; }
    },
    note,
    begin(relay) {
      if (!days) return;
      pending = { day: today(), route: relay ? 'readRelay' : 'readDirect' };
      note(relay ? 'tryRelay' : 'tryDirect');
    },
    entitlement(data) {
      if (data?.subscription?.ok === false) note('expired');
      if (data?.subscription?.ok !== true) return;
      if (data.user?.plan === 'trial') note('trial');
      if (['basic', 'pro', 'team'].includes(data.user?.plan)) note('plan');
    },
    lines(windowDays = 7) {
      if (!days) return [];
      const recent = (read() || []).filter(row => row.day > today() - windowDays);
      const count = fn => recent.filter(fn).length;
      const connected = count(r => r.direct || r.relay);
      const readDays = count(r => (r.direct || r.relay) && r.read);
      const trial = recent.find(row => row.trial);
      const sum = key => recent.reduce((n, row) => n + (row[key] || 0), 0);
      const attempts = ['Direct','Relay'].flatMap(channel => {
        const started = sum('try' + channel), viewed = sum('read' + channel);
        if (!started) return [];
        return [(channel === 'Relay' ? '公网' : '直连') + '连接后当天读到会话 ' + viewed + '/' + started +
          ' 次（' + (viewed / started * 100).toFixed(1) + '%）'];
      });
      return [
        '近 ' + windowDays + ' 天打开 ' + recent.length + ' 天，连接成功 ' + connected + ' 天，读到会话 ' + readDays + ' 天',
        '直连 ' + count(r => r.direct) + ' 天，公网 ' + count(r => r.relay) + ' 天，检查连接成功 ' + count(r => r.ready) + ' 天',
        ...attempts,
        '处理审批或回答 ' + count(r => r.handled) + ' 天',
        '核实体验权益 ' + count(r => r.trial) + ' 天，正式套餐 ' + count(r => r.plan) + ' 天，到期或受限 ' + count(r => r.expired) + ' 天',
        ...(trial && recent.some(r => r.day > trial.day && r.plan) ? ['本设备在体验后又检测到正式套餐。'] : [])
      ];
    }
  };
}
