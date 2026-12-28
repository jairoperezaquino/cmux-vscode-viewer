// Symbols and "go to definition" without a language server, by looking at the text. The colours
// tell code from comments and strings. Costs nothing until it is asked for.
import { ILanguageFeaturesService } from 'monaco-editor/editor/common/services/languageFeatures.js';
import { ICodeEditorService } from 'monaco-editor/editor/browser/services/codeEditorService.js';
import { app, api, go } from './editor.js';
import { open } from './quickopen.js';
import { get, URI } from './monaco.js';

const K = { module: 1, namespace: 2, class: 4, method: 5, property: 6, enum: 9, interface: 10, function: 11, variable: 12, constant: 13, string: 14, object: 18, key: 19, struct: 22, type: 25 };
const id = '[\\p{L}_$][\\p{L}\\p{N}_$]*';
const r = (kind, s, flags = 'u') => [kind, new RegExp(s.replaceAll('ID', `(?<n>${id})`), flags)];
const NOT = '(?!(?:if|for|while|switch|catch|return|else|do|with|function|new|throw|await|yield|super|typeof|in|of|using|lock|foreach|elif|except|match|case|when|unless|sizeof|defined)\\b)';

const js = [
  r('class', '^\\s*(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:abstract\\s+)?class\\s+ID'),
  r('interface', '^\\s*(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?interface\\s+ID'),
  r('enum', '^\\s*(?:export\\s+)?(?:declare\\s+)?(?:const\\s+)?enum\\s+ID'),
  r('type', '^\\s*(?:export\\s+)?(?:declare\\s+)?type\\s+ID\\s*(?:<.*>)?\\s*='),
  r('namespace', '^\\s*(?:export\\s+)?(?:declare\\s+)?(?:namespace|module)\\s+ID'),
  r('function', '^\\s*(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:async\\s+)?function\\s*\\*?\\s*ID'),
  r('function', '^\\s*(?:export\\s+)?(?:const|let|var)\\s+ID\\s*(?::[^=]+)?=\\s*(?:async\\s*)?(?:function\\b|\\([^)]*\\)\\s*(?::[^=]+)?=>|[\\w$]+\\s*=>|\\($)'),
  r('constant', '^(?:export\\s+)?(?:const|let|var)\\s+ID'),
  r('method', `^\\s+(?:(?:public|private|protected|static|async|override|readonly|abstract|get|set)\\s+)*\\*?#?${NOT}ID\\s*(?:<[^>]*>)?\\([^;]*\\)?\\s*(?::[^{;]+)?\\{\\s*(?:.*\\}\\s*,?)?$`),
];
const cLike = [
  r('class', '^\\s*(?:[\\w@()]+\\s+)*(?:class|record|object|actor)\\s+ID'), r('struct', '^\\s*(?:[\\w@]+\\s+)*(?:struct|union)\\s+ID\\s*(?:[:{<(]|$)'),
  r('interface', '^\\s*(?:[\\w@]+\\s+)*(?:interface|protocol|trait|extension)\\s+ID'), r('enum', '^\\s*(?:[\\w@]+\\s+)*enum\\s+(?:class\\s+)?ID'),
  r('namespace', '^\\s*namespace\\s+(?<n>[\\w.:\\\\]+)'), r('function', '^\\s*(?:[\\w@]+\\s+)*(?:func|fun|function)\\s+&?(?:<[^>]*>\\s*)?(?:[\\w.]+\\.)?ID'),
  r('constant', '^\\s*#\\s*define\\s+ID'), r('type', '^\\s*(?:typedef\\b.*?\\bID\\s*;|(?:type|typealias|using)\\s+(?<m>\\w+)\\s*=)'),
  r('method', `^\\s*${NOT}(?:[\\w:<>,\\[\\]&*?~@]+\\s+)+[*&]*(?:[\\w]+::)*~?${NOT}ID\\s*\\([^;]*$`),
];
const TABLE = {
  python: [r('class', '^\\s*class\\s+ID'), r('function', '^\\s*(?:async\\s+)?def\\s+ID'), r('constant', '^ID\\s*(?::[^=]+)?=(?!=)')],
  javascript: js, go: [r('function', '^func\\s+ID'), r('method', '^func\\s+\\([^)]*\\)\\s*ID'), r('type', '^type\\s+ID'), r('type', '^\\t(?<n>\\w+)\\s+(?:struct|interface)\\s*\\{'), r('constant', '^(?:var|const)\\s+ID')],
  rust: [r('function', '^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:(?:const|async|unsafe|extern(?:\\s+"[^"]*")?)\\s+)*fn\\s+ID'), r('struct', '^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:struct|union)\\s+ID'),
    r('enum', '^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?enum\\s+ID'), r('interface', '^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:unsafe\\s+)?trait\\s+ID'), r('class', '^\\s*impl\\b\\s*(?:<[^{]*?>\\s*)?(?<n>[^{]+?)\\s*(?:where.*)?\\{'),
    r('module', '^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?mod\\s+ID'), r('type', '^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?type\\s+ID'), r('constant', '^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:const|static)\\s+(?:mut\\s+)?ID\\s*:'), r('function', '^\\s*macro_rules!\\s*ID')],
  ruby: [r('class', '^\\s*class\\s+(?<n>[\\w:]+)'), r('module', '^\\s*module\\s+(?<n>[\\w:]+)'), r('method', '^\\s*def\\s+(?<n>(?:self\\.)?[\\w]+[?!=]?)')],
  shellscript: [r('function', '^\\s*function\\s+(?<n>[\\w:.-]+)'), r('function', '^\\s*(?<n>[\\w:.-]+)\\s*\\(\\)')],
  lua: [r('function', '^\\s*(?:local\\s+)?function\\s+(?<n>[\\w.:]+)'), r('function', '^\\s*(?:local\\s+)?(?<n>[\\w.]+)\\s*=\\s*function')],
  perl: [r('function', '^\\s*sub\\s+ID'), r('module', '^\\s*package\\s+(?<n>[\\w:]+)')],
  r: [r('function', '^\\s*(?<n>[\\w.]+)\\s*(?:<-|=)\\s*function')],
  elixir: [r('module', '^\\s*defmodule\\s+(?<n>[\\w.]+)'), r('function', '^\\s*defp?\\s+(?<n>\\w+[?!]?)')],
  sql: [r('object', '^\\s*create\\s+(?:or\\s+replace\\s+)?(?:temp(?:orary)?\\s+|unique\\s+|external\\s+)?(?:materialized\\s+)?(?:table|view|function|procedure|index|trigger|type|schema)\\s+(?:function\\s+)?(?:if\\s+not\\s+exists\\s+)?(?<n>[^\\s(]+)', 'iu'), r('object', '^\\s*(?:with\\s+|,\\s*)?(?<n>\\w+)\\s+as\\s*\\($', 'iu')],
  css: [r('class', '^\\s*(?<n>[^\\s{}/*;][^{};]*?)\\s*\\{')],
  json: [r('key', '^\\s*"(?<n>[^"]+)"\\s*:')], yaml: [r('key', '^\\s*(?:-\\s+)?(?<n>[\\w./$-]+|"[^"]+"|\'[^\']+\')\\s*:(?:\\s|$)')],
  toml: [r('module', '^\\s*\\[+(?<n>[^\\]]+)\\]+'), r('key', '^\\s*(?<n>[\\w."-]+)\\s*=')],
  makefile: [r('function', '^(?<n>[\\w./%-]+)\\s*:(?!=)')], dockerfile: [r('module', '^\\s*(?<n>FROM\\s+.*)$', 'iu')],
  terraform: [r('object', '^(?<n>(?:resource|data|module|variable|output|provider|locals|terraform)\\b[^{]*?)\\s*\\{')],
};
for (const [to, from] of Object.entries({ javascriptreact: 'javascript', typescript: 'javascript', typescriptreact: 'javascript', vue: 'javascript', svelte: 'javascript', astro: 'javascript', scss: 'css', less: 'css', jsonc: 'json', jsonl: 'json', dockercompose: 'yaml', ini: 'toml', properties: 'toml', hcl: 'terraform' })) TABLE[to] = TABLE[from];
for (const l of ['java', 'csharp', 'c', 'cpp', 'cuda-cpp', 'objective-c', 'objective-cpp', 'kotlin', 'swift', 'php', 'scala', 'dart', 'groovy', 'zig']) TABLE[l] = cLike;

let cache;
export function symbols(model) {
  if (cache?.version === model.getVersionId()) return cache.list;
  const rules = TABLE[model.getLanguageId()], count = model.getLineCount(), flat = [];
  if (model.getLanguageId() === 'markdown') headings(model, flat);
  else if (rules && count <= 50000) {
    for (let n = 1; n <= count; n++) {
      const text = model.getLineContent(n);
      if (text.length > 1000 || !text.trim()) continue;
      for (const [kind, test] of rules) {
        const m = test.exec(text), name = m && (m.groups.n ?? m.groups.m);
        if (!name) continue;
        const at = text.indexOf(name, m.index);
        if (model.tokenization.hasAccurateTokensForLine(n)) {
          const t = model.tokenization.getLineTokens(n), type = t.getStandardTokenType(t.findTokenIndexAtOffset(at));
          if (type === 1 || type === 2 && !/^(json|yaml)/.test(model.getLanguageId())) break; // in a comment or a string
        }
        flat.push({ kind: K[kind], name: name.trim(), line: n, at: at + 1, depth: text.search(/\S/) });
        break;
      }
    }
  }
  // A symbol goes on until the next line that is not further in.
  const list = [], open = [];
  const close = line => { const s = open.pop(); s.range.endLineNumber = Math.max(s.range.startLineNumber, line); s.range.endColumn = model.getLineMaxColumn(s.range.endLineNumber); };
  let next = 0;
  for (let n = 1; n <= count && (open.length || next < flat.length); n++) {
    const first = model.getLineFirstNonWhitespaceColumn(n);
    if (!first) continue;
    const f = flat[next]?.line === n ? flat[next++] : null, depth = f?.depth ?? first - 1;
    while (open.length && (f ? depth <= open.at(-1).depth : depth < open.at(-1).depth || depth === open.at(-1).depth && !/^[\])}]|^end\b|^[{(]$/.test(model.getLineContent(n).trim()))) close(n - 1);
    if (!f) continue;
    const parent = open.at(-1);
    const kind = f.kind === K.function && parent && [K.class, K.interface, K.struct, K.enum].includes(parent.kind) ? K.method : f.kind;
    const s = { name: f.name, detail: '', kind, tags: [], children: [], depth,
      range: { startLineNumber: n, startColumn: 1, endLineNumber: n, endColumn: model.getLineMaxColumn(n) },
      selectionRange: { startLineNumber: n, startColumn: f.at, endLineNumber: n, endColumn: f.at + f.name.length } };
    if (parent && (parent.kind === K.function || parent.kind === K.method) && f.kind === K.constant) continue;
    (parent ? parent.children : list).push(s);
    open.push(s);
  }
  while (open.length) close(count);
  cache = { version: model.getVersionId(), list };
  return list;
}

function headings(model, flat) {
  let fence = '';
  for (let n = 1; n <= model.getLineCount(); n++) {
    const text = model.getLineContent(n), f = /^\s*(```+|~~~+)/.exec(text)?.[1];
    if (f) { if (!fence) fence = f; else if (f.startsWith(fence)) fence = ''; continue; }
    const m = !fence && /^(#{1,6})\s+(.*?)\s*#*$/.exec(text);
    if (m) flat.push({ kind: K.string, name: text.trim(), line: n, at: 1, depth: m[1].length - 7 });
  }
}

const every = function* (list) { for (const s of list) { yield s; yield* every(s.children); } };

const FAMILY = [['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.svelte'], ['.c', '.h', '.cc', '.cpp', '.cxx', '.hpp', '.hh', '.m', '.mm'], ['.java', '.kt', '.scala', '.groovy'], ['.css', '.scss', '.less']];
async function inRepo(word, token) {
  const ext = /\.[^.]+$/.exec(app.boot.name)?.[0], family = FAMILY.find(f => f.includes(ext)) ?? [ext];
  const w = word.replace(/\$/g, '\\$');
  const words = 'class|interface|enum|type|typedef|struct|union|trait|protocol|record|object|namespace|module|mod|function|func|fun|fn|def|defp|defmodule|sub|const|let|var|static|val|define|macro_rules!';
  const q = `(^|[ \\t(])(${words})[ \\t]+(\\([^)\\n]*\\)[ \\t]*|mut[ \\t]+|\\*[ \\t]*|self\\.)*${w}\\b|^${w}[ \\t]*(:[^=\\n]+)?=[^=]`;
  const stop = new AbortController();
  token.onCancellationRequested(() => stop.abort());
  const answer = await api('search', { q, regex: 1, case: 1 }, { signal: stop.signal }).then(x => x.json()).catch(() => null);
  return (answer?.matches ?? []).filter(m => family.some(e => e && m.file.endsWith(e))).map(m => {
    const at = m.text.indexOf(word, m.text.slice(m.at).search(/\S/) + m.at), col = m.col + (at - m.at);
    return { uri: URI.file(answer.root + '/' + m.file), range: { startLineNumber: m.line, startColumn: col, endLineNumber: m.line, endColumn: col + word.length } };
  });
}

export function registerSymbols(editor) {
  const features = get(ILanguageFeaturesService);
  if (TABLE[app.boot.lang.id] || app.boot.lang.id === 'markdown') features.documentSymbolProvider.register('*', { displayName: 'Symbols', provideDocumentSymbols: symbols });
  features.definitionProvider.register('*', {
    async provideDefinition(model, position, token) {
      const word = model.getWordAtPosition(position)?.word;
      if (!word || !new RegExp(`^${id}$`, 'u').test(word) || !TABLE[model.getLanguageId()]) return null;
      const line = model.tokenization.getLineTokens(position.lineNumber), type = line.getStandardTokenType(line.findTokenIndexAtOffset(position.column - 1));
      if (type === 1) return null;
      const here = [...every(symbols(model))].filter(s => s.name === word || s.name.endsWith('.' + word)).map(s => ({ uri: model.uri, range: s.selectionRange }));
      return here.length ? here : inRepo(word, token);
    },
  });
  // Definitions in other files open in this tab. Go back with Ctrl+-.
  get(ICodeEditorService).registerCodeEditorOpenHandler(async (input, source) => {
    const at = input.options?.selection;
    if (input.resource.scheme !== 'file') return null;
    if (input.resource.path === app.boot.path) go(at?.startLineNumber, at?.startColumn);
    else open(input.resource.path, at?.startLineNumber, at?.startColumn);
    return source;
  });
}
