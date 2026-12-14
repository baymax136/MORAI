import { readFileSync, readdirSync } from 'node:fs';

// Keep PDF resources local. Encode individual font and CMap files as JSON so
// static deployments can serve them on demand without new MIME mappings.
export function* previewAssets() {
  const root = new URL('../node_modules/pdfjs-dist/', import.meta.url);
  const file = path => readFileSync(new URL(path, root));
  for (const [name, path] of [
    ['pdf.js', 'legacy/build/pdf.min.mjs'],
    ['pdf.worker.js', 'legacy/build/pdf.worker.min.mjs'],
    ['fflate.js', '../fflate/esm/browser.js']
  ]) yield ['/vendor/' + name, file(path), 'text/javascript; charset=utf-8'];

  const licenses = { pdfjs: file('LICENSE').toString(), fflate: file('../fflate/LICENSE').toString() };
  for (const folder of ['cmaps', 'standard_fonts', 'wasm']) {
    for (const name of readdirSync(new URL(folder + '/', root))) {
      const path = folder + '/' + name;
      if (name.startsWith('LICENSE')) licenses[path] = file(path).toString();
      else if (/\.(bcmap|ttf|pfb)$/.test(name)) {
        yield ['/vendor/' + name + '.json', Buffer.from(JSON.stringify(file(path).toString('base64'))), 'application/json'];
      } else if (/^(jbig2|openjpeg|qcms_bg)\.wasm$/.test(name)) {
        yield ['/vendor/' + name, file(path), 'application/wasm'];
      }
    }
  }
  yield ['/vendor/preview-licenses.json', Buffer.from(JSON.stringify(licenses)), 'application/json'];
}
