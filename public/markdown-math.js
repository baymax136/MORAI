export const mathExtensions = [
  {
    name: 'displayMath', level: 'block',
    tokenizer(source) {
      const match = /^\$\$[ \t]*\n([\s\S]{1,1800}?)\n\$\$[ \t]*(?:\n|$)/.exec(source);
      if (match) return { type: 'displayMath', raw: match[0], formula: match[1] };
    },
    renderer(token) { return placeholder(token.formula, true); }
  },
  {
    name: 'inlineMath', level: 'inline',
    start(source) {
      const index = source.search(/\$|\\[([]/);
      if (index >= 0) return index;
    },
    tokenizer(source) {
      const display = /^\$\$(\S[\s\S]{0,1798}?)\$\$|^\\\[([\s\S]{1,1800}?)\\\]/.exec(source);
      const inline = display ?? /^\\\((.{1,1800}?)\\\)|^\$(?![\s$])((?:\\.|[^$\n\\]){1,1800}?)(?<!\s)\$(?!\d)/.exec(source);
      if (inline) return {
        type: 'inlineMath', raw: inline[0], formula: inline[1] ?? inline[2], display: Boolean(display)
      };
    },
    renderer(token) { return placeholder(token.formula, token.display); }
  }
];

function placeholder(formula, display) {
  const escaped = formula.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  return '<span data-morai-math="' + (display ? 'display' : 'inline') + '">' + escaped + '</span>';
}

let renderer;
export function renderFormulas(fragment) {
  const formulas = [...fragment.querySelectorAll('[data-morai-math]')];
  if (!formulas.length) return;
  renderer ??= import('/vendor/katex/katex.mjs').then(module => {
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = '/vendor/katex/katex.css';
    return new Promise(resolve => {
      css.onload = css.onerror = () => resolve(module.default);
      document.head.append(css);
    });
  });
  return renderer.then(katex => {
    for (const node of formulas) {
      if (!node.isConnected || node.textContent.length > 1800) continue;
      const displayMode = node.dataset.moraiMath === 'display';
      try {
        katex.render(node.textContent, node, { displayMode, throwOnError: true, trust: false, maxExpand: 300, maxSize: 12 });
      } catch { /* Keep the original formula when it cannot be rendered. */ }
    }
  }).catch(() => {});
}
