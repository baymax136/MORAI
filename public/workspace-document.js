import { element } from './message.js';
import { previewZoom } from './preview-zoom.js';
import { fetchWorkspaceDownload } from './workspace-download.js';

class PdfResources {
  async fetch({ filename }) {
    if (!/^[\w+-]+\.(bcmap|ttf|pfb|wasm)$/.test(filename)) throw Error('未知的 PDF 资源');
    const wasm = filename.endsWith('.wasm');
    const response = await fetch('/vendor/' + filename + (wasm ? '' : '.json'));
    if (!response.ok) throw Error('无法加载 PDF 资源');
    return wasm ? new Uint8Array(await response.arrayBuffer())
      : Uint8Array.from(atob(await response.json()), c => c.charCodeAt(0));
  }
}

async function pdfPreview(box, bytes, signal, remote) {
  const pdf = await import('/vendor/pdf.js');
  if (signal.aborted) return;
  pdf.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.js';
  let source = { data: bytes };
  if (remote) {
    const version = {};
    const range = new pdf.PDFDataRangeTransport(remote.size, new Uint8Array());
    range.requestDataRange = async (begin, end) => {
      try {
        const response = await fetchWorkspaceDownload(remote.url, signal, null, null,
          { start: begin, end: end - 1, size: remote.size, version });
        const data = new Uint8Array(await response.arrayBuffer());
        if (!signal.aborted) range.onDataRange(begin, data);
      } catch {
        if (!signal.aborted) {
          box.replaceChildren(element('p', '无法读取 PDF 分页，请重新打开或下载后查看。', 'subtext'));
          void task.destroy().catch(() => {});
        }
      }
    };
    source = { range, length: remote.size, disableStream: true, disableAutoFetch: true, rangeChunkSize: 256 * 1024 };
  }
  const task = pdf.getDocument({
    ...source, BinaryDataFactory: PdfResources, useWorkerFetch: false,
    wasmUrl: new URL('/vendor/', location.href).href, maxImageSize: 32000000
  });
  let rendering;
  signal.addEventListener('abort', () => {
    rendering?.cancel();
    void task.destroy().catch(() => {});
  }, { once: true });
  const doc = await task.promise;
  if (signal.aborted) return;
  const tools = element('div', '', 'pdf-controls');
  const status = element('span');
  status.setAttribute('aria-live', 'polite');
  const view = element('div', '', 'pdf-page');
  const canvas = element('canvas');
  view.append(canvas);
  let number = 1, busy = false, pending = false, lastDraw;
  function button(title, click) {
    const control = element('button', title, 'action-button');
    control.type = 'button';
    control.onclick = click;
    return control;
  }
  const previous = button('上一页', () => draw(number - 1));
  const next = button('下一页', () => draw(number + 1));
  tools.append(previous, status, next);
  box.append(tools, view);
  const zoom = previewZoom(view, canvas, tools, signal, () => draw(number));

  async function draw(pageNumber) {
    if (signal.aborted) return;
    if (busy) { pending = true; return; }
    const width = Math.max(1, view.clientWidth) * zoom();
    const key = pageNumber + '/' + width;
    if (key === lastDraw) return;
    busy = true;
    previous.disabled = next.disabled = true;
    if (pageNumber !== number || !lastDraw) status.textContent = '加载中…';
    try {
      const page = await doc.getPage(pageNumber);
      if (signal.aborted) return;
      const base = page.getViewport({ scale: 1 });
      const factor = Math.min(width * Math.min(devicePixelRatio, 2) / base.width,
        4096 / Math.max(base.width, base.height), Math.sqrt(8000000 / (base.width * base.height)));
      const viewport = page.getViewport({ scale: factor });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      canvas.setAttribute('aria-label', 'PDF 第 ' + pageNumber + ' 页');
      if (!canvas.isConnected) view.replaceChildren(canvas);
      if (pageNumber !== number) view.scrollTo(0, 0);
      rendering = page.render({ canvasContext: canvas.getContext('2d'), viewport });
      await rendering.promise;
      lastDraw = key;
      page.cleanup();
    } catch {
      lastDraw = undefined;
      if (!signal.aborted) view.replaceChildren(element('p', '本页无法显示，请尝试翻页或下载原文件。', 'subtext'));
    } finally {
      busy = false;
      number = pageNumber;
      previous.disabled = number <= 1;
      next.disabled = number >= doc.numPages;
      status.textContent = number + ' / ' + doc.numPages;
      if (pending) { pending = false; void draw(number); }
    }
  }
  await draw(1);
}

async function archivePreview(box, ext, bytes, signal) {
  const { unzipSync, strFromU8 } = await import('/vendor/fflate.js');
  if (signal.aborted) return;
  const names = [];
  let budget = 8 * 1024 ** 2;
  const files = unzipSync(bytes, { filter({ name, originalSize }) {
    if (names.length >= 10000 || name.length > 1024) throw Error();
    names.push(name);
    const read = ext === 'docx' ? name === 'word/document.xml'
      : ext === 'pptx' ? /^ppt\/slides\/slide\d+\.xml$/.test(name)
      : ext !== 'zip' && name === 'content.xml';
    if (read && (budget -= originalSize) < 0) throw Error();
    return read;
  } });
  if (ext === 'zip') {
    box.append(element('p', '压缩包共 ' + names.length + ' 项' + (names.length > 500 ? '，仅显示前 500 项' : ''), 'subtext'));
    for (const name of names.slice(0, 500)) box.append(element('div', name));
    return;
  }
  const output = element('div', '', 'document-text');
  const paths = Object.keys(files).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  let slide = 0;
  for (const path of paths) {
    const xml = strFromU8(files[path]);
    if (/<!DOCTYPE/i.test(xml)) throw Error();
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.querySelector('parsererror')) throw Error();
    const sections = ext === 'odp' ? doc.getElementsByTagNameNS('*', 'page') : [doc];
    for (const section of sections) {
      if (ext === 'pptx' || ext === 'odp') output.append(element('h4', '第 ' + (++slide) + ' 页'));
      const lines = [];
      for (const node of section.getElementsByTagNameNS('*', '*')) {
        if (node.localName !== 'p' && node.localName !== 'h') continue;
        const text = ext === 'docx' || ext === 'pptx'
          ? Array.from(node.getElementsByTagNameNS('*', 't'), run => run.textContent).join('')
          : node.textContent;
        if (text.trim()) lines.push(text);
      }
      if (lines.length) output.append(element('div', lines.join('\n')));
    }
  }
  if (!output.querySelector('div')) throw Error();
  box.append(element('p', '仅预览文字，图片和原始排版请下载查看。', 'subtext'), output);
}

export async function previewDocument(box, ext, blob, signal, remote) {
  const loading = element('p', '正在解析文档…', 'subtext');
  box.append(loading);
  try {
    const bytes = blob && new Uint8Array(await blob.arrayBuffer());
    if (signal.aborted) return;
    if (ext === 'pdf') await pdfPreview(box, bytes, signal, remote);
    else await archivePreview(box, ext, bytes, signal);
  } catch (error) {
    if (!signal.aborted) box.append(element('p', error.name === 'PasswordException'
      ? 'PDF 需要密码，请下载后打开。' : '无法读取此文件的内容，请下载后查看。', 'subtext'));
  } finally { loading.remove(); }
}
