import assert from 'node:assert/strict';
import test from 'node:test';
import { localizeError, localizeErrorMessage } from '../public/error-text.js';

test('localizeErrorMessage preserves already-Chinese messages unchanged', () => {
  assert.equal(localizeErrorMessage('请先连接这条会话。'), '请先连接这条会话。');
  assert.equal(localizeErrorMessage('AI 纠错账户余额不足（HTTP 402）。请充值。'), 'AI 纠错账户余额不足（HTTP 402）。请充值。');
});

test('localizeError translates browser fetch, abort, timeout, JSON, and media errors to Chinese', () => {
  assert.match(localizeError(new TypeError('Failed to fetch')), /网络连接失败/);
  assert.match(localizeError(new TypeError('Load failed')), /网络连接失败/);
  assert.match(localizeError(new Error('The operation was aborted.')), /请求已取消或超时/);
  assert.match(localizeError(new Error('signal timed out')), /请求超时/);
  assert.match(localizeError(new SyntaxError('Unexpected end of JSON input')), /数据格式异常/);
  assert.match(localizeError(Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' })), /未获得所需权限/);
  assert.match(localizeError(Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' })), /麦克风或设备/);
  assert.match(localizeError(Object.assign(new Error('Quota exceeded'), { name: 'QuotaExceededError' })), /存储空间不足/);
});

test('localizeError translates Node.js network, Playwright CDP, WebRTC, and upstream API errors to Chinese', () => {
  assert.match(localizeError(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:9222'), { code: 'ECONNREFUSED' })), /连接被拒绝/);
  assert.match(localizeError(new Error('locator.click: Timeout 3000ms exceeded.')), /请求超时/);
  assert.match(localizeError(new Error('Target page, context or browser has been closed')), /桌面窗口或调试连接已关闭/);
  assert.match(localizeError(new Error('Execution context was destroyed')), /桌面页面正在刷新或切换/);
  assert.match(localizeError(new Error('WebRTC renderer operation failed')), /远程视频连接异常/);
  assert.match(localizeError(new Error('Sorry, your account balance is insufficient')), /余额不足/);
  assert.match(localizeError(new Error('Incorrect API key provided')), /API Key 无效/);
  assert.match(localizeError(new Error('Rate limit exceeded')), /限流/);
  assert.match(localizeError(new Error('HTTP 502')), /服务响应异常（HTTP 502）/);
});

test('localizeError strips Electron IPC wrappers, translates embedded English causes, and falls back for unknown English', () => {
  assert.equal(
    localizeError(new Error("Error invoking remote method 'morai:start': Error: 端口已被占用")),
    '端口已被占用'
  );
  assert.match(
    localizeError(new Error("Error invoking remote method 'morai:start': Error: fetch failed")),
    /网络连接失败/
  );
  assert.equal(
    localizeErrorMessage('无法连接 AI 纠错服务：fetch failed'),
    '无法连接 AI 纠错服务：网络连接失败，请检查网络或确认服务正在运行。'
  );
  assert.equal(
    localizeErrorMessage('无法连接云端语音接口（The operation was aborted.），请检查网络。'),
    '无法连接云端语音接口（请求已取消或超时，请重试），请检查网络。'
  );
  assert.equal(
    localizeErrorMessage('AI 纠错接口返回异常：Something completely unexpected happened on remote server'),
    'AI 纠错接口返回异常。'
  );
  assert.equal(
    localizeError(new Error('Some totally unknown third-party English error'), '操作失败，请稍后重试。'),
    '操作失败，请稍后重试。'
  );
});
