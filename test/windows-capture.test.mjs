import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchWindowsCapture, nativeWindowScale } from '../lib/windows-capture.mjs';

function rect(left, top, width, height) {
  return { Left: left, Top: top, Right: left + width, Bottom: top + height };
}

test('matches the visible frame of a maximized window with a 22px outer size difference', () => {
  const client = rect(0, 0, 1898, 1010);
  const window = { Bounds: rect(-11, -11, 1920, 1032), Frame: client, Client: client, Dpi: 96, Maximized: true };
  const surface = { x: 0, y: 0, outerWidth: 1898, outerHeight: 1010, width: 1898, height: 1010, scale: 1 };
  assert.equal(matchWindowsCapture([window], surface), window);
  assert.equal(matchWindowsCapture([window], { ...surface, x: -11, y: -11 }), window);
});

test('matches a borderless maximized window at 175% when Electron subtracts the resize frame', () => {
  const bounds = rect(0, 0, 3120, 1996);
  const window = {
    Bounds: bounds, Frame: bounds, Client: bounds, Dpi: 168, Maximized: true, ResizeBorderX: 12, ResizeBorderY: 12
  };
  const surface = { x: 7, y: 7, outerWidth: 1771, outerHeight: 1128, width: 1783, height: 1141, scale: 1.75 };
  assert.equal(matchWindowsCapture([window], surface), window);
  assert.equal(matchWindowsCapture([window], { ...surface, width: 1750 }), undefined);
  assert.equal(matchWindowsCapture([window], { ...surface, x: 30 }), undefined);
});

test('matches on a negative-origin mixed-DPI display and accounts for independent renderer zoom', () => {
  const bounds = rect(-2310, 120, 1600, 1200);
  const window = { Bounds: bounds, Frame: bounds, Client: bounds, Dpi: 192, WorkArea: rect(-2560, 0, 2560, 1400) };
  const surface = {
    x: -2075, y: 60, outerWidth: 800, outerHeight: 600, width: 640, height: 480, scale: 2.5,
    workArea: { x: -2200, y: 0, width: 1280, height: 700 }
  };
  assert.equal(matchWindowsCapture([window], surface), window);
  assert.equal(matchWindowsCapture([window], { ...surface, workArea: { ...surface.workArea, width: 1300 } }), undefined);
});

test('refuses hidden renderers and windows that cannot be identified by their frame and client', () => {
  const bounds = rect(40, 30, 900, 700);
  const window = { Handle: 1, Bounds: bounds, Frame: bounds, Client: bounds, Dpi: 96 };
  const other = { ...window, Handle: 2 };
  const surface = { x: 40, y: 30, outerWidth: 900, outerHeight: 700, width: 900, height: 700, scale: 1 };
  assert.equal(matchWindowsCapture([window], { ...surface, hidden: true }), undefined);
  assert.equal(matchWindowsCapture([window, other], surface), undefined);
  assert.equal(matchWindowsCapture([window, { ...other, Client: rect(41, 60, 898, 668) }], surface), window);
});

test('uses more source pixels at low desktop DPI and keeps the layout dimensions', () => {
  const size = { width: 480, height: 1000 };
  const request = { ...size, captureSize: 1920 };
  const scale = nativeWindowScale(request, 1);
  assert.equal(Math.round(size.width * scale), 922);
  assert.equal(Math.round(size.height * scale), 1920);
  assert.equal(nativeWindowScale(request, 2), 2);
  assert.equal(nativeWindowScale({ ...size, captureSize: 1024 }, 1), 1);
  assert.equal(nativeWindowScale(size, 1.75), 1.75);
});
