import assert from 'node:assert/strict';
import test from 'node:test';
import { remainingQuota } from '../lib/rate-limits.mjs';
import { usageTone } from '../public/usage-circles.js';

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
