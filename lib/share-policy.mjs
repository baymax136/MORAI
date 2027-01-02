// Literal phrases only. A policy is public to the hosts it applies to.
export const defaultShareWords = ['代办假证', '出售银行卡四件套', '出售公民个人信息', '网络赌博开户'];
const fold = s => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const invalid = message => { throw Object.assign(Error(message), { status: 400 }); };

export function shareTitle(value, kind) {
  if (value == null || value === '') return ({ chat: '会话分享', site: '网站分享', html: '网页分享',
    video: '视频分享', audio: '音频分享' })[kind];
  if (typeof value !== 'string' || !value.trim() || value.length > 80 || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value)) {
    invalid('请填写不超过 80 个字符的单行分享标题。');
  }
  return value.trim();
}

export function sharePolicy(words = defaultShareWords) {
  if (!Array.isArray(words) || words.length > 256) invalid('最多设置 256 个敏感词。');
  const unique = new Map();
  for (const word of words) {
    if (typeof word !== 'string' || word.length > 64 || /[\r\n]/.test(word) || !fold(word)) {
      invalid('每行填写一个包含文字或数字的敏感词，最长 64 个字符。');
    }
    unique.set(fold(word), word.trim());
  }
  // fold removes every regex operator from both the list and the input.
  const pattern = unique.size && new RegExp([...unique.keys()].join('|'), 'u');
  function matches(text, markup = false) {
    if (!pattern) return false;
    if (pattern.test(fold(text))) return true;
    if (!markup) return false;
    const decoded = text.replace(/&#(x[\da-f]{1,6}|\d{1,7});?|\\u([\da-f]{4})/gi, (_, entity, escaped) => {
      const code = escaped ? parseInt(escaped, 16) : entity.toLowerCase().startsWith('x') ? parseInt(entity.slice(1), 16) : +entity;
      return code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
    });
    if (decoded !== text && pattern.test(fold(decoded))) return true;
    const visible = decoded.replace(/<[^<>]{0,2048}>|&[a-z]{2,24};/gi, ' ');
    return visible !== decoded && pattern.test(fold(visible));
  }
  return { words: [...unique.values()], matches };
}
