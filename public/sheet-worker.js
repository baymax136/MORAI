// Keep workbook parsing off the UI thread. Only plain display values cross back.
importScripts('/vendor/xlsx.js');
const maxRows = 300;
const maxCols = 50;
let book;
self.onmessage = ({ data }) => {
  try {
    if (data.buffer || data.text !== undefined) {
      const csv = data.text !== undefined;
      book = XLSX.read(csv ? data.text : data.buffer, {
        type: csv ? 'string' : 'array', raw: true, sheetRows: maxRows + 1,
        cellFormula: false, cellHTML: false, cellStyles: false, dense: true,
        ...(csv ? { FS: data.tsv ? '\t' : ',' } : {})
      });
    }
    const name = book.SheetNames[data.index || 0];
    const sheet = book.Sheets[name];
    const rows = [];
    let clipped = false;
    if (sheet?.['!ref']) {
      const range = XLSX.utils.decode_range(sheet['!ref']);
      const end = { r: Math.min(range.e.r, range.s.r + maxRows - 1), c: Math.min(range.e.c, range.s.c + maxCols - 1) };
      clipped = end.r < range.e.r || end.c < range.e.c || Boolean(sheet['!fullref']);
      let remaining = 1000000;
      for (let r = range.s.r; r <= end.r; r++) {
        const row = [];
        for (let c = range.s.c; c <= end.c; c++) {
          const cell = sheet['!data']?.[r]?.[c];
          const value = cell ? XLSX.utils.format_cell(cell) : '';
          const display = value.slice(0, Math.min(2000, remaining));
          if (display.length < value.length) clipped = true;
          row.push(display);
          remaining -= display.length;
        }
        rows.push(row);
        if (!remaining) { clipped = true; break; }
      }
    }
    self.postMessage({ names: book.SheetNames, rows, clipped });
  } catch {
    self.postMessage({ error: '无法读取此表格，文件可能已加密或格式不受支持。' });
  }
};
