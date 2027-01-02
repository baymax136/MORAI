import assert from 'node:assert/strict';
import test from 'node:test';
import { remainingQuota } from '../lib/rate-limits.mjs';
import { displayQuota, usageTone } from '../public/usage-circles.js';

test('聚合优先显示当前账号的各时段额度，尚未分配时显示首个可用账号', () => {
  const windows = [{ id: '5h', percent: 27 }, { id: 'weekly', percent: 60 }];
  const result = { pool: [
    { id: 'a', percent: 90, available: false, blockedUntil: Date.now() + 10000 },
    { id: 'b', percent: 65, available: true },
    { id: 'c', percent: 27, available: true, windows },
    { id: 'd', available: true }
  ] };
  assert.equal(displayQuota(result).percent, 65);
  assert.equal(displayQuota(result, 'a').percent, 0);
  assert.deepEqual(displayQuota(result, 'c').windows, windows);
  assert.equal(displayQuota(result, 'd'), result);
  assert.equal(displayQuota(result, 'missing'), result);
});

test('remaining quota uses the most restrictive rate-limit window', () => {
  assert.deepEqual(remainingQuota({ rateLimits: {
    primary: { usedPercent: 25, resetsAt: 100, windowDurationMins: 60 },
    secondary: { usedPercent: 78, resetsAt: 200, windowDurationMins: 10080 }, planType: 'pro'
  } }), { percent: 22, usedPercent: 78, resetsAt: 200, windowDurationMins: 10080, planType: 'pro' });
  assert.equal(remainingQuota({ rateLimits: { credits: { unlimited: true } } }).percent, 100);
  assert.equal(remainingQuota({ rateLimits: { primary: null, secondary: null } }).percent, null);
});

test('usage circles use green, yellow and red by remaining health', () => {
  assert.equal(usageTone(80, true), 'green');
  assert.equal(usageTone(49, true), 'yellow');
  assert.equal(usageTone(19, true), 'red');
  assert.equal(usageTone(20, false), 'green');
  assert.equal(usageTone(70, false), 'yellow');
  assert.equal(usageTone(90, false), 'red');
});
