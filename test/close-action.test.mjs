import assert from 'node:assert/strict';
import test from 'node:test';
import { closeActionForDialog, validCloseAction } from '../desktop/close-action.mjs';

test('close prompt remembers tray or quit only when requested', () => {
  assert.equal(closeActionForDialog(0, true), 'tray');
  assert.equal(closeActionForDialog(1, true), 'quit');
  assert.equal(closeActionForDialog(0, false), undefined);
  assert.equal(closeActionForDialog(1, false), undefined);
});

test('saved close action falls back to asking when missing or invalid', () => {
  assert.equal(validCloseAction('tray'), 'tray');
  assert.equal(validCloseAction('quit'), 'quit');
  assert.equal(validCloseAction('ask'), 'ask');
  assert.equal(validCloseAction(undefined), 'ask');
  assert.equal(validCloseAction('unexpected'), 'ask');
});
