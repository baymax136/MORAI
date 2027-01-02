const MB = 1024 * 1024;
export const maxAttachments = 10;
export const maxImageBytes = 12 * MB;
export const maxDocumentBytes = 100 * MB;
export const maxAttachmentBytes = 200 * MB;

export const attachmentLimitsText = `每条消息最多 ${maxAttachments} 个附件，合计 ${maxAttachmentBytes / MB} MB。单张图片最多 ${maxImageBytes / MB} MB，其他文件每个最多 ${maxDocumentBytes / MB} MB。`;
export const attachmentTotalError = `附件合计最多 ${maxAttachmentBytes / MB} MB。`;

const images = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' };
const imageSignatures = [
  ['png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ['jpg', [0xff, 0xd8, 0xff]],
  ['gif', [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]],
  ['gif', [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]]
];

export function imageFormat(bytes) {
  const startsAt = (signature, offset = 0) => signature.every((byte, index) => bytes[offset + index] === byte);
  const extension = imageSignatures.find(([, signature]) => startsAt(signature))?.[0] ??
    (startsAt([0x52, 0x49, 0x46, 0x46]) && startsAt([0x57, 0x45, 0x42, 0x50], 8) ? 'webp' : undefined);
  if (extension) return { extension, mime: images[extension] };
}

export function imageFilename(name, { extension, mime }) {
  if (attachmentType(name)?.mime === mime) return name;
  return (name.replace(/\.[^./\\]+$/, '') || '图片') + '.' + extension;
}

export function attachmentType(name) {
  if (typeof name !== 'string' || !name.trim() || name === '.' || name === '..') return null;
  const dot = name.lastIndexOf('.');
  const extension = dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
  if (Object.hasOwn(images, extension)) return { kind: 'image', mime: images[extension], maxBytes: maxImageBytes };
  // Only verified raster images are served inline. All other files are opaque downloads.
  return { kind: 'document', mime: 'application/octet-stream', maxBytes: maxDocumentBytes };
}
