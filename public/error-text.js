const hasChinese = value => /[\u4e00-\u9fff]/.test(value);

export function microphonePermissionMessage() {
  if (window.__moraiAndroid || window.moraiNativeTts || window.moraiFileSaver) {
    return '麦克风未授权。请在手机「设置 → 应用 → MORAI → 权限 → 麦克风」中选择「使用应用时允许」，再重试。';
  }
  return '麦克风未授权，请在浏览器里允许麦克风访问后重试。';
}

const errorRules = [
  // Network & fetch errors (Chrome, Safari/iOS, Firefox, Node undici)
  [/\b(?:ECONNREFUSED|ERR_CONNECTION_REFUSED)\b/i, '连接被拒绝，请确认目标服务已启动且端口可用。'],
  [/\b(?:ECONNRESET|ERR_CONNECTION_RESET|socket hang up)\b/i, '网络连接被意外中断，请稍后重试。'],
  [/\b(?:ENOTFOUND|EAI_AGAIN|ERR_NAME_NOT_RESOLVED)\b/i, '无法解析服务器域名，请检查网络或接口地址。'],
  [/\b(?:EHOSTUNREACH|ENETUNREACH|ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED)\b/i, '当前网络不可达，请检查网络连接后重试。'],
  [/\b(?:ETIMEDOUT|ESOCKETTIMEDOUT|ERR_CONNECTION_TIMED_OUT|TimeoutError)\b|signal timed out|\btimeout\b.*\bexceeded\b|\btimed out\b/i, '请求超时，请检查网络连接后重试。'],
  [/\bEADDRINUSE\b/i, '端口已被其他程序占用，请更换端口或关闭占用进程。'],
  [/\bEPIPE\b|\bbroken pipe\b/i, '连接通道已断开，请重试。'],
  [/\b(?:ERR_CERT_[A-Z0-9_]+|UNABLE_TO_VERIFY_LEAF_SIGNATURE|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|CERT_HAS_EXPIRED|ERR_TLS_[A-Z0-9_]+)\b/i, '安全证书校验失败，请检查 HTTPS 证书或系统时间。'],
  [/^(?:Failed to fetch|Load failed|fetch failed|NetworkError when attempting to fetch resource\.?)$/i, '网络连接失败，请检查网络或确认服务正在运行。'],
  [/\b(?:Failed to fetch|Load failed|fetch failed|NetworkError|net::ERR_FAILED)\b/i, '网络连接失败，请检查网络或确认服务正在运行。'],
  [/\b(?:AbortError|The operation was aborted|The user aborted a request|signal is aborted|This operation was aborted)\b/i, '请求已取消或超时，请重试。'],

  // JSON & URL parsing
  [/\b(?:Unexpected token|Unexpected end of JSON input|is not valid JSON|JSON Parse error|JSON\.parse)\b/i, '服务返回的数据格式异常，请稍后重试。'],
  [/\b(?:Invalid URL|Failed to construct ['"]URL['"])\b/i, '网址格式无效，请检查后重试。'],

  // Browser media, clipboard, permissions, and storage
  [/\b(?:NotAllowedError|Permission denied|Permission dismissed|Write permission denied)\b/i, '未获得所需权限，请在浏览器或系统设置中允许访问。'],
  [/\b(?:NotFoundError|Requested device not found)\b/i, '未找到可用的麦克风或设备。'],
  [/\b(?:NotReadableError|Could not start audio source)\b/i, '设备正被其他应用占用，无法启动访问。'],
  [/\bOverconstrainedError\b/i, '当前设备不支持所请求的音视频参数。'],
  [/\bQuotaExceededError\b/i, '浏览器本地存储空间不足，请清理缓存后重试。'],
  [/\bDocument is not focused\b/i, '页面当前不在前台，无法访问剪贴板，请手动重试。'],

  // Playwright, Electron CDP, WebRTC, and WebSocket
  [/Target page, context or browser has been closed|\bTarget closed\b|\bBrowser has been closed\b|\bSession closed\b|\bConnection closed\b/i, '桌面窗口或调试连接已关闭，请确认桌面客户端仍在运行。'],
  [/Execution context was destroyed|Cannot find context with specified id/i, '桌面页面正在刷新或切换，请稍后重试。'],
  [/connectOverCDP|Failed to connect to CDP/i, '无法连接桌面客户端的 CDP 调试端口，请确认已开启 CDP 模式。'],
  [/strict mode violation|\blocator\.\w+|Element is not visible|Element is outside of the viewport|intercepts pointer events/i, '桌面界面元素暂不可操作（可能被弹窗遮挡或正在切换），请稍后重试。'],
  [/\b(?:WebRTC|RTCPeerConnection|ICE connection)\b/i, '远程视频连接异常，请重新打开远程画面。'],
  [/\bWebSocket\b/i, '实时连接已断开，请稍后重试。'],

  // Upstream AI / HTTP / Auth / Quota APIs
  [/\b5[- ]?hour(?:ly)? (?:usage limit|quota)\b/i, '5 小时额度已用完，请等额度重置后重试，或切换账号。'],
  [/\b(?:weekly(?: \(7-day\))?|7-day) (?:usage limit|quota)\b/i, '本周额度已用完，请等额度重置后重试，或切换账号。'],
  [/\bmonthly (?:usage limit|quota)\b/i, '本月额度已用完，请等额度重置后重试，或切换账号。'],
  [/\b(?:APIProviderQuotaExhaustedError|exceeded_current_quota_error|insufficient_quota|quota_exceeded|usage_limit_reached|usageLimitExceeded|(?:hit|reached|exceeded) (?:your |the )?usage limit|quota (?:is )?exhausted)\b/i, '当前账号额度已用完，请等额度恢复后重试，或切换账号。'],
  [/\b(?:balance is insufficient|insufficient balance|Payment Required)\b/i, '账户余额不足或额度已用尽（HTTP 402），请充值或切换免费模型。'],
  [/\b(?:invalid_api_key|Incorrect API key|Invalid API key|Invalid authentication|Authentication failed|Unauthorized)\b/i, 'API Key 无效或已过期，请检查密钥配置。'],
  [/\b(?:rate_limit(?:_exceeded|_reached_error|_error)?|APIProviderRateLimitError|rate limit|Too Many Requests)\b/i, '请求过于频繁，已触发限流，请稍后再试。'],
  [/\b(?:model_not_found|Model not found|model .* does not exist)\b/i, '指定的模型不存在或当前账号无权访问，请检查模型名称。'],
  [/\b(?:context_length_exceeded|maximum context length)\b/i, '内容超出模型上下文长度限制，请精简后重试。'],
  [/\bForbidden\b/i, '没有访问权限（HTTP 403），请检查账号或密钥权限。'],
  [/\b(?:Bad Gateway|Service Unavailable|Gateway Timeout|Internal Server Error)\b/i, '上游服务暂时不可用，请稍后重试。'],

  // Node.js filesystem & OS errors
  [/\bENOENT\b/i, '找不到指定的文件、目录或程序。'],
  [/\b(?:EACCES|EPERM)\b/i, '权限不足，无法访问目标文件或执行操作。'],
  [/\bEBUSY\b/i, '文件正被其他程序占用，请稍后重试。'],
  [/\bENOSPC\b/i, '磁盘空间不足，请清理磁盘后重试。'],
  [/\bEISDIR\b/i, '目标路径是文件夹而非文件。'],
  [/\bEMFILE\b/i, '系统打开的文件数已达上限，请稍后重试。']
];

export function modelRetryLabel({ attempt, waiting, maxAttempts, timeout }) {
  const reason = timeout ? '模型请求超时' : '模型请求失败';
  if (waiting && !maxAttempts) return `${reason}，等待状态更新`;
  const count = maxAttempts ? `${waiting ? attempt + 1 : attempt}/${maxAttempts}` : attempt;
  return `${reason}，${waiting ? '即将开始' : '正在进行'}第 ${count} 次尝试`;
}

function stripNoise(raw) {
  return String(raw ?? '')
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^(?:(?:Type|Range|Syntax|Reference|URI)?Error|DOMException|AbortError|TimeoutError):\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchEnglishRule(text) {
  for (const [pattern, zh] of errorRules) {
    if (pattern.test(text)) return zh;
  }
  const httpMatch = /^HTTP\s+(\d{3})$/i.exec(text.trim());
  if (httpMatch) return `服务响应异常（HTTP ${httpMatch[1]}）`;
  return '';
}

function translateEmbeddedEnglish(text) {
  // Handle Chinese messages that append a raw English cause after '：' or inside '（...）'.
  const parenMatch = /^([\s\S]*[\u4e00-\u9fff][\s\S]*?)（([^（）]+)）([\s\S]*)$/.exec(text);
  if (parenMatch && !hasChinese(parenMatch[2]) && !/^HTTP\s+\d{3}$/i.test(parenMatch[2].trim())) {
    const mapped = matchEnglishRule(parenMatch[2].trim());
    if (mapped) {
      const cleanMapped = mapped.replace(/[。！]$/, '');
      return `${parenMatch[1]}（${cleanMapped}）${parenMatch[3]}`;
    }
  }

  const colonIdx = text.indexOf('：');
  if (colonIdx > 0) {
    const prefix = text.slice(0, colonIdx);
    const suffix = text.slice(colonIdx + 1).trim();
    if (hasChinese(prefix) && suffix && !hasChinese(suffix)) {
      const mapped = matchEnglishRule(suffix);
      if (mapped) {
        // Avoid repeating HTTP 402/401 explanation if prefix already explained it.
        if ((/余额不足/.test(prefix) && /余额不足/.test(mapped)) ||
            (/API Key 无效/.test(prefix) && /API Key 无效/.test(mapped)) ||
            (/限流/.test(prefix) && /限流/.test(mapped))) {
          return prefix.endsWith('。') ? prefix : `${prefix}。`;
        }
        return `${prefix}：${mapped}`;
      }
      // If suffix is pure English sentences (e.g. raw upstream API error), drop raw English detail cleanly.
      if (/[A-Za-z]{3,}\s+[A-Za-z]{3,}/.test(suffix)) {
        return prefix.endsWith('。') ? prefix : `${prefix}。`;
      }
    }
  }
  return text;
}

export function localizeErrorMessage(input, fallback = '操作失败，请稍后重试。') {
  const cleaned = stripNoise(input);
  if (!cleaned) return fallback;
  if (hasChinese(cleaned)) return translateEmbeddedEnglish(cleaned);
  const matched = matchEnglishRule(cleaned);
  if (matched) return matched;
  return fallback;
}

export function localizeError(error, fallback = '操作失败，请稍后重试。') {
  if (!error) return fallback;
  if (typeof error === 'string') return localizeErrorMessage(error, fallback);
  const rawMessage = stripNoise(error.message);
  if (rawMessage && hasChinese(rawMessage)) {
    return translateEmbeddedEnglish(rawMessage);
  }
  const causeText = stripNoise(error.cause?.code || error.cause?.message || '');
  const codeText = stripNoise(error.code || '');
  const nameText = stripNoise(error.name || '');
  for (const candidate of [rawMessage, causeText, codeText, nameText]) {
    if (!candidate) continue;
    const matched = matchEnglishRule(candidate);
    if (matched) return matched;
  }
  return localizeErrorMessage(rawMessage, fallback);
}

// Only dismiss the message that created this button. A later update can reuse
// the same status element for an unrelated error or a progress report.
export function dismissibleError(status, onDismiss) {
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'composer-reconnect';
  close.textContent = '×';
  close.setAttribute('aria-label', '关闭错误提示');
  const dismiss = () => {
    clearTimeout(timer);
    window.removeEventListener('morai:relay-status', handleStatus);
    if (!status.contains(close)) return;
    if (onDismiss) onDismiss();
    else status.replaceChildren();
  };
  const handleStatus = event => { if (event.detail?.state === 'connected') dismiss(); };
  if (/中继|连接中断|正在重连/.test(status.textContent)) window.addEventListener('morai:relay-status', handleStatus);
  const timer = setTimeout(dismiss, 8000);
  close.onclick = dismiss;
  status.append(close);
}

// Only use provider errors here. A bare 429 can be a temporary rate limit,
// and a browser QuotaExceededError refers to local storage.
export function exhaustedQuotaMessage(error) {
  const info = error?.codexErrorInfo ?? error?.codex_error_info;
  const code = typeof info === 'string' ? info : info?.type ?? Object.keys(info ?? {})[0] ?? error?.code;
  const message = typeof error === 'string' ? error : error?.message ?? error?.error?.message ?? error?.error;
  const text = [code, message].filter(value => typeof value === 'string').join(' ');
  const quotaCode = /\b(?:usage[_ -]?limit[_ -]?(?:exceeded|reached)|insufficient_quota|quota[_ -]?(?:exceeded|exhausted)|exceeded_current_quota_error)\b/i;
  const quotaText = /\b(?:(?:exhausted|exceeded|reached|hit) (?:the |your |this model's )?(?:model )?(?:usage limit|quota)|out of credits)\b/i;
  const chineseQuota = /(?:额度|配额|用量)(?:已经|已)?(?:用完|用尽|耗尽|不足|超限|达到上限)|(?:超过|达到|已达)(?:了)?(?:当前)?(?:模型|账号)?(?:使用)?限额/;
  if (quotaCode.test(text) || quotaText.test(text) || chineseQuota.test(text)) {
    return /\bmodel\b|模型/i.test(text)
      ? '当前模型额度已用完，请等额度恢复后重试，或切换模型。'
      : '当前账号额度已用完，请等额度恢复后重试，或切换账号。';
  }
  return '';
}

export function localizeTurnError(error, fallback = '这一轮执行失败，请重试。') {
  const quota = exhaustedQuotaMessage(error);
  if (quota) return quota;
  const detail = error?.error ?? error;
  if (/\bRESOURCE_EXHAUSTED\b/i.test(detail?.message ?? detail)) return '服务额度不足或请求过于频繁，请检查额度后重试。';
  return localizeError(detail, fallback);
}
