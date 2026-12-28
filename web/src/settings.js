// Turns VS Code settings into Monaco options.

const FONT = "Menlo, Monaco, 'Courier New', monospace";

export function editorOptions({ settings, theme }) {
  const options = {
    fontFamily: FONT, fontSize: 13, tabSize: 4, padding: { top: 6 },
    unicodeHighlight: { ambiguousCharacters: false }, wordBasedSuggestions: 'currentDocument',
    bracketPairColorization: { enabled: true }, stickyScroll: { enabled: true },
    fixedOverflowWidgets: true, automaticLayout: true,
  };
  for (const [key, value] of Object.entries(settings)) {
    if (!key.startsWith('editor.') || value === null) continue;
    // editor.minimap.enabled -> { minimap: { enabled } }
    const path = key.slice(7).split('.');
    let at = options;
    for (const p of path.slice(0, -1)) at = at[p] = typeof at[p] === 'object' ? { ...at[p] } : {};
    at[path.at(-1)] = value;
  }
  if (!options.fontFamily) options.fontFamily = FONT;
  if (options.fontFamily !== FONT && !/monospace/.test(options.fontFamily)) options.fontFamily += ', ' + FONT;
  options.theme = theme.name;
  return options;
}

export function metrics(o) {
  let line = o.lineHeight || 0;            // the same rules as Monaco's BareFontInfo
  if (line === 0) line = 1.5 * o.fontSize;
  else if (line < 8) line *= o.fontSize;
  return { lineHeight: Math.max(8, Math.round(line)) };
}
