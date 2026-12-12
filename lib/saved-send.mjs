import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { readDocumentInput } from './attachments.mjs';

const normalize = text => text.trim().replaceAll('\r\n', '\n');
export const cdpSendUnconfirmed = 'Codex 尚未确认收到消息。MORAI 会继续检查会话记录。';
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const savedSendFingerprint = (text, images) => sha256(JSON.stringify([normalize(text), images]));

function savedInput(content) {
  const texts = [];
  const images = [];
  for (const [index, part] of content.entries()) {
    if (part?.type === 'input_text' && typeof part.text === 'string') {
      if (content[index + 1]?.type === 'input_image' && /^<image\b[^>]*>$/.test(part.text)) continue;
      if (content[index - 1]?.type === 'input_image' && part.text.trim() === '</image>') continue;
      texts.push(part.text);
    } else if (part?.type === 'input_image') {
      const data = /^data:image\/[\w.+-]+;base64,([a-z\d+/=]+)$/i.exec(part.image_url);
      if (!data) return;
      images.push(sha256(Buffer.from(data[1], 'base64')));
    } else return;
  }
  return { text: texts.join('\n'), images };
}

export async function savedSendRecorded(path, { submitted, updatedAt, fingerprint }) {
  if (!path) return false;
  try {
    const { size } = await stat(path);
    if (!size || submitted?.path === path && size <= submitted.offset) return false;
    const offset = submitted?.path === path ? submitted.offset : 0;
    const start = Math.max(offset, size - (submitted?.images ? 64 : 4) * 1024 * 1024);
    const input = createReadStream(path, { start, end: size - 1, encoding: 'utf8' });
    const lines = createInterface({ input, crlfDelay: Infinity });
    const after = submitted?.at ?? updatedAt - 4200;
    const before = submitted ? submitted.at + 30_000 : updatedAt - 2100;
    try {
      for await (const line of lines) {
        if (!/"role"\s*:\s*"user"/.test(line)) continue;
        let record;
        try { record = JSON.parse(line); } catch { continue; }
        if (record.type !== 'response_item' || record.payload?.type !== 'message' || record.payload.role !== 'user' ||
            !Array.isArray(record.payload.content)) continue;
        const time = Date.parse(record.timestamp);
        if (!(time >= after && time <= before)) continue;
        const saved = savedInput(record.payload.content);
        if (!saved) continue;
        const { text, images } = saved;
        if (!submitted) {
          if (text.trim() && !images.length && sha256(JSON.stringify({ text: text.trim(), attachments: [], references: [] })) === fingerprint) return true;
          continue;
        }
        if (images.length !== submitted.images) continue;
        if (savedSendFingerprint(text, images) === submitted.fingerprint) return true;
        const wrapper = images.length && readDocumentInput(text);
        if (wrapper && savedSendFingerprint(wrapper.text, images) === submitted.fingerprint) return true;
      }
    } finally {
      lines.close();
      input.destroy();
    }
  } catch { /* History may be unavailable while Codex is writing or rotating the rollout. */ }
  return false;
}
