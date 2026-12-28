// Builds web/dist, which the Go program carries inside itself.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';

const OUT = 'web/dist';
const ESM = 'node_modules/monaco-editor/esm/';
fs.rmSync(OUT, { recursive: true, force: true });

// Small changes to Monaco: what the first view does not need comes later (see late.js) or not at all,
// and extras.js can add services to an editor that is already running.
const LATE = path.resolve('web/src/late.js');
const late = (s, ...files) => files.reduce((s, f) => {
  const found = s.match(new RegExp(`^import (?:.* from )?'[^']*/${f}\\.js';$`, 'm'));
  if (!found) throw new Error('Monaco changed, no import of ' + f);
  return s.replace(found[0], found[0].includes(' from ') ? found[0].replace(/'[^']*'/, `'${LATE}'`) : '');
}, s);
const edits = {
  'vs/editor/standalone/browser/standaloneServices.js': s => {
    s = late(s, 'hoverService', 'markdownRenderer', 'contextMenuService', 'listService', 'standaloneQuickInputService');
    s = s.replace('import { ContextMenuService }', 'import { StandaloneContextMenuService }');
    s = s.replace(/^let StandaloneContextMenuService = [^]*?^\], StandaloneContextMenuService\);$/m, '');
    return replace(s, 'StandaloneServices.initialize = initialize;', `StandaloneServices.initialize = initialize;
    StandaloneServices.addLate = (list, standIns) => {
      for (const [id, d] of new Map(list)) if (!serviceCollection.get(id) || standIns.delete(id)) serviceCollection.set(id, d);
    };`);
  },
  'vs/editor/standalone/browser/standaloneCodeEditor.js': s => late(s, 'diffEditorWidget', 'editorMarkdownCodeBlockRenderer', 'markdownRenderer'),
  'vs/editor/browser/widget/codeEditor/codeEditorWidget.js': s => replace(s, "import '../../services/contribution.js';", ''), // the worker; extras.js loads it
  // Measuring the font takes 40 ms or more in a new tab, nearly all of it to find fonts for rare characters. VS Code keeps
  // the result between starts, and so does this, as long as common characters are still as wide as they were.
  'vs/editor/browser/config/fontMeasurements.js': s => replace(replace(s,
    'let readConfig = this._actualReadFontInfo(targetWindow, bareFontInfo);', 'let readConfig = readSavedFont(targetWindow, bareFontInfo) ?? saveFont(bareFontInfo, this._actualReadFontInfo(targetWindow, bareFontInfo));'),
    'class FontMeasurementsCache {', `const savedFonts = () => { try { return JSON.parse(localStorage.getItem('fonts')) ?? {}; } catch { return {}; } };
const commonWidths = (targetWindow, font) => { const all = [['n', 0], ['0', 0], ['W', 0], ['m', 1], ['m', 2]].map(([c, type]) => new CharWidthRequest(c, type)); readCharWidths(targetWindow, font, all); return all.map(r => r.width).join(); };
function readSavedFont(targetWindow, font) {
  const saved = savedFonts()[font.getId()];
  if (saved?.agent === navigator.userAgent && saved.widths === commonWidths(targetWindow, font)) return new FontInfo(saved.info, true);
}
function saveFont(font, info) {
  if (info.typicalHalfwidthCharacterWidth > 2) try {
    const others = Object.entries(savedFonts()).filter(([id]) => id !== font.getId()).slice(-7);
    localStorage.setItem('fonts', JSON.stringify(Object.fromEntries([...others, [font.getId(), { agent: navigator.userAgent, widths: commonWidths(window, font), info }]])));
  } catch {}
  return info;
}
class FontMeasurementsCache {`),
  // Someone who types on while the words are collected would be offered the half typed word itself, as the first choice.
  'vs/editor/browser/services/editorWorkerService.js': s => replace(s, 'suggestions: data.words.map(', 'suggestions: data.words.filter(w => w !== model.getWordAtPosition(position)?.word).map('),
  'vs/editor/browser/view.js': s => late(s, 'viewGpuContext', 'viewLinesGpu', 'rulersGpu', 'gpuMark', 'nativeEditContext'),
  'vs/editor/common/model/tokens/tokenizationTextModelPart.js': s => late(s, 'treeSitterSyntaxTokenBackend'),
  // Do not build styles for a theme that is never shown, leave icons for later, and do not recolour text when only other colours were added.
  'vs/editor/standalone/browser/standaloneThemeService.js': s => {
    s = replace(s, 'this.setTheme(VS_LIGHT_THEME_NAME);', 'this._theme = this._knownThemes.get(VS_LIGHT_THEME_NAME);');
    s = replace(s, 'this._codiconCSS = iconsStyleSheet.getCSS();\n        this._themeCSS', "this._icons = iconsStyleSheet;\n        this._codiconCSS = '';\n        this._themeCSS");
    return replace(s, 'TokenizationRegistry.setColorMap(colorMap);', 'if (colorMap !== TokenizationRegistry.getColorMap()) TokenizationRegistry.setColorMap(colorMap);');
  },
  'vs/base/common/observableInternal/index.js': s => late(s, 'devToolsLogger'),
};
const stubs = {};
function replace(s, from, to) {
  if (s.split(from).length !== 2) throw new Error('Monaco changed, cannot find: ' + from);
  return s.replace(from, () => to);
}
const seen = new Set();
const monaco = {
  name: 'monaco',
  setup(b) {
    b.onLoad({ filter: /monaco-editor\/esm\/.*\.js$/ }, args => {
      const name = args.path.split('/monaco-editor/esm/')[1];
      if (name in stubs) { seen.add(name); return { contents: stubs[name], loader: 'js' }; }
      if (name in edits) { seen.add(name); return { contents: edits[name](fs.readFileSync(args.path, 'utf8')), loader: 'js' }; }
    });
  },
};

const common = { bundle: true, format: 'esm', minify: !process.env.DEBUG, target: 'safari17', logLevel: 'error', plugins: [monaco], publicPath: '/a/',
  loader: { '.ttf': 'file', '.wasm': 'file' }, assetNames: '[name]-[hash]', legalComments: 'none', outdir: OUT };
const result = await build({ ...common, entryPoints: { boot: 'web/src/boot.js' }, splitting: true, metafile: true, entryNames: '[name]-[hash]', chunkNames: '[name]-[hash]' });
await build({ ...common, entryPoints: { worker: 'web/src/worker.js' } });
for (const name of [...Object.keys(edits), ...Object.keys(stubs)]) if (!seen.has(name)) throw new Error('unused edit: ' + name);

const outputs = result.metafile.outputs;
const file = test => Object.keys(outputs).find(test);
const boot = file(f => outputs[f].entryPoint === 'web/src/boot.js');
const editor = file(f => outputs[f].entryPoint === 'web/src/editor.js');
const wasm = file(f => f.endsWith('.wasm'));
const url = f => '/a/' + path.basename(f);
const editorParts = [editor, ...outputs[editor].imports.filter(i => i.kind === 'import-statement').map(i => i.path)];
const assets = [
  `<link rel="modulepreload" href="${url(boot)}">`,
  `<link rel="preload" as="fetch" href="${url(wasm)}">`,
  `<link rel="preload" as="style" id="css" href="${url(outputs[editor].cssBundle)}">`,
  ...editorParts.map(f => `<link rel="modulepreload" href="${url(f)}">`),
];
let html = fs.readFileSync('web/index.html', 'utf8');
html = replace(html, '{{assets}}', assets.join('\n'));
html = replace(html, '{{script}}', `<script type="module" src="${url(boot)}"></script>`);
fs.writeFileSync(`${OUT}/index.html`, html);
fs.writeFileSync(process.env.META ?? '/dev/null', JSON.stringify(result.metafile));
for (const [f, o] of Object.entries(outputs)) if (o.bytes > 20000) console.log(path.basename(f).padEnd(40), (o.bytes / 1024).toFixed(0) + ' kB');
for (const f of fs.readdirSync(OUT)) if (/^(boot|extras)-.*\.css$/.test(f)) fs.rmSync(path.join(OUT, f)); // editor.css has it all
