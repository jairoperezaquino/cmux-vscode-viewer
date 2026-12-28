// Draws the visible lines the way Monaco will, without Monaco.

const escape = s => s.replace(/[&<]/g, c => (c === '&' ? '&amp;' : '&lt;'));
const FAR = 3000; // from here on, colouring everything above the visible part would take longer than waiting for Monaco

export function drawFirst(element, text, { boot, tokenizer, lineHeight, options }) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  const { clientWidth: width, clientHeight: height } = element;
  const colors = boot.theme.colors;
  const font = `${options.fontWeight ?? 'normal'} ${options.fontSize}px ${options.fontFamily}`;
  const canvas = document.createElement('canvas').getContext('2d');
  canvas.font = font;
  const digit = canvas.measureText('0').width;
  const digits = Math.max(String(lines.length).length, options.lineNumbersMinChars ?? 5);
  const numbers = options.lineNumbers === 'off' ? 0 : Math.round(digits * digit);
  const left = (options.glyphMargin ? lineHeight : 0) + numbers + (options.lineDecorationsWidth ?? 10) + (options.folding === false ? 0 : 16);
  const top = options.padding?.top ?? 0;

  const current = Math.min(boot.line || 1, lines.length);
  const total = lines.length * lineHeight + top;
  // Monaco puts the line in the middle, unless it and some lines around it can be seen without scrolling.
  const around = Math.min(height / lineHeight / 2, Math.max(options.cursorSurroundingLines ?? 0, options.stickyScroll?.enabled === false ? 0 : options.stickyScroll?.maxLineCount ?? 5));
  const start = top + (current - 1 - around) * lineHeight, end = top + (current + Math.max(0, around - 1)) * lineHeight;
  let scroll = boot.line && (start < 0 || end > height) ? Math.max(0, (start + end - height) / 2) : 0;
  if (options.scrollBeyondLastLine === false) scroll = Math.min(scroll, Math.max(0, total - height));
  scroll = Math.floor(scroll);
  const from = Math.max(0, Math.floor((scroll - top) / lineHeight));
  const to = Math.min(lines.length, from + Math.ceil(height / lineHeight) + 1);
  const wrap = /^(on|bounded)$/.test(options.wordWrap);

  let state = tokenizer?.initial();
  const colour = tokenizer && to <= FAR;
  const html = [];
  let y = top + from * lineHeight - scroll;
  if (colour) for (let i = 0; i < from; i++) state = tokenizer.line(lines[i], state, true).endState;
  const columns = Math.max(1, Math.floor((width - left - minimapWidth(options, width - left, digit) - 14 - 2) / digit));
  for (let i = from; i < to && y < height; i++) {
    let runs;
    if (colour) {
      const r = tokenizer.line(lines[i], state, true);
      state = r.endState;
      runs = r.tokens;
    } else runs = [0, 1 << 15];
    const spans = [];
    const line = lines[i].length > 1000 && !wrap ? lines[i].slice(0, 1000) : lines[i];
    for (let k = 0; k < runs.length; k += 2) {
      const piece = line.slice(runs[k], runs[k + 2] ?? line.length);
      if (!piece) continue;
      const m = runs[k + 1], style = m >>> 11 & 15;
      const css = `color:${tokenizer?.colors[m >>> 15 & 511] ?? 'inherit'}${style & 1 ? ';font-style:italic' : ''}${style & 2 ? ';font-weight:bold' : ''}${style & 4 ? ';text-decoration:underline' : ''}`;
      spans.push(`<span style="${css}">${escape(piece)}</span>`);
    }
    const active = i + 1 === current;
    if (active && options.renderLineHighlight !== 'none' && colors['editor.lineHighlightBorder']) {
      html.push(`<div style="top:${y}px;left:${left}px;right:0;height:${lineHeight}px;box-sizing:border-box;border:2px solid ${colors['editor.lineHighlightBorder']}"></div>`);
    }
    if (numbers) {
      html.push(`<i style="top:${y}px;left:${options.glyphMargin ? lineHeight : 0}px;width:${numbers}px;height:${lineHeight}px;color:${
        colors[active ? 'editorLineNumber.activeForeground' : 'editorLineNumber.foreground'] ?? '#858585'}">${i + 1}</i>`);
    }
    const rows = wrap ? Math.max(1, Math.ceil(line.length / columns)) : 1;
    html.push(`<div style="top:${y}px;left:${left}px;${wrap ? `width:${columns * digit}px;white-space:pre-wrap` : ''}">${spans.join('')}</div>`);
    y += rows * lineHeight;
  }
  element.style.cssText = `font:${font};line-height:${lineHeight}px;tab-size:${options.tabSize};letter-spacing:${options.letterSpacing || 0}px`;
  element.innerHTML = html.join('');
  return colour ? to : 0; // coloured up to here
}

// Monaco's formula for the default, proportional minimap.
function minimapWidth(options, available, digit) {
  if (options.minimap?.enabled === false) return 0;
  const scale = devicePixelRatio >= 2 ? 2 : 1;
  const char = scale / devicePixelRatio;
  return Math.min((options.minimap?.maxColumn ?? 120) * char, Math.floor((available - 14 - 2) * char / (digit + char)) + 8);
}
