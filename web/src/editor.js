// The editor itself: opening, saving, unsaved drafts, and following changes made on disk.
import { StandaloneServices, ModesRegistry, TokenizationRegistry, Color, URI, services, createModel, createEditor, noteLoaded } from './monaco.js';
import { StableEditorScrollState } from 'monaco-editor/editor/browser/stableEditorScroll.js';
import { useLanguage } from './language.js';

self.MonacoEnvironment = { getWorker: () => new Worker('/a/worker.js', { type: 'module' }) };

const root = document.documentElement;
const bar = document.getElementById('bar');
const headers = { 'X-Cmux-Code': '1' };

export const app = {
  editor: null, model: null, boot: null, disk: null, // disk: the tag of the version last read or saved
  options: null, tokenizer: null, saved: 0,
};
export const api = (route, params = {}, init = {}) =>
  fetch(`/api/${route}?${new URLSearchParams({ path: app.boot.path, ...params })}`, { ...init, headers: { ...headers, ...init.headers } });

const setting = (key, fallback) => app.boot.settings[key] ?? fallback;
export const dirty = () => app.model.getAlternativeVersionId() !== app.saved;
const text = () => app.model.getValue(undefined, true); // with its line endings and BOM
const key = () => 'draft:' + app.boot.path;

export function ask(message, ...buttons) {
  bar.replaceChildren(message, ...buttons.map(([label, run]) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.onclick = () => { bar.hidden = true; run(); app.editor.focus(); };
    return b;
  }));
  bar.hidden = false;
}

const paint = () => { document.title = (dirty() ? '● ' : '') + app.boot.name; };

export function defineTheme(theme) {
  const base = { light: 'vs', hcDark: 'hc-black', hcLight: 'hc-light' }[theme.type] ?? 'vs-dark';
  const colors = Object.fromEntries(Object.entries(theme.colors).filter(([, v]) => /^#[0-9a-f]{3,8}$/i.test(v)));
  services.theme().defineTheme('current', { base, inherit: false, rules: [], colors });
}

export function applyTheme() {
  if (app.tokenizer) {
    services.theme()._colorMapOverride = app.tokenizer.colors.map((c, i) => (i ? Color.fromHex(c) : null));
  }
  services.theme().setTheme('current');
}

export function start({ boot, draft, tokenizer, options, early, shown }) {
  Object.assign(app, { boot, tokenizer, options, disk: boot.tag });
  if (tokenizer) for (const id of tokenizer.languages) ModesRegistry.registerLanguage({ id });
  else if (boot.lang.id !== 'plaintext') ModesRegistry.registerLanguage({ id: boot.lang.id });
  StandaloneServices.initialize({});
  defineTheme(boot.theme);
  applyTheme();
  useLanguage(boot, tokenizer);

  const model = app.model = createModel(boot.text, boot.lang.id, URI.file(boot.path));
  indentation(model);
  if (shown && !draft) model.tokenization.forceTokenization(Math.min(shown, model.getLineCount())); // already worked out by first.js
  const editor = app.editor = createEditor(document.getElementById('editor'), { ...options, model, theme: 'current' });
  noteLoaded();
  app.saved = model.getAlternativeVersionId();

  if (draft && draft.text !== boot.text) {
    edit(draft.text);
    if (draft.tag !== boot.tag) {
      app.disk = draft.tag; // so saving warns before overwriting
      ask('Restored unsaved changes, but the file has changed on disk since.', ['Use version on disk', reload]);
    }
  }
  listen(model);
  if (!boot.line && history.state?.view) editor.restoreViewState(history.state.view); // back to where this page was left
  go(boot.line, boot.col);
  editor.render(true); // now, not at the next frame: hidden tabs do not get one
  document.getElementById('first').remove();
  for (const k of early()) editor.trigger('keyboard', k === 'Enter' || k.length === 1 ? 'type' : k === 'Tab' ? 'tab' : 'deleteLeft', { text: k === 'Enter' ? '\n' : k });
  paint();
  root.dataset.ready = Math.round(performance.now());

  addEventListener('pagehide', () => { stash(); history.replaceState({ view: editor.saveViewState() }, ''); });
  addEventListener('blur', () => { if (setting('files.autoSave') === 'onWindowChange' || setting('files.autoSave') === 'onFocusChange') if (dirty()) save({ auto: true }); });
  // Cmd+S has to work from the first moment. Everything else about keys is in extras.js.
  addEventListener('keydown', e => {
    if (!root.dataset.full && e.metaKey && !e.shiftKey && !e.altKey && !e.ctrlKey && e.key === 's') { e.preventDefault(); save(); }
    else if (e.target === document.body) editor.focus();
  }, true);
  document.addEventListener('visibilitychange', () => (document.hidden ? stash() : follow()));
  addEventListener('focus', follow);
  setInterval(follow, 1000);
  watchJumps();
  later(async () => (await import('./extras.js')).start(editor));
}

// Once the frame with the editor has been drawn. A tab that is covered may not draw one for a long time, so do not wait for ever.
function later(run) {
  let done = false;
  const once = () => { if (!done) { done = true; run(); } };
  if (!document.hidden) requestAnimationFrame(() => setTimeout(once, 0));
  setTimeout(once, document.hidden ? 0 : 100);
}

export function indentation(model) {
  const size = setting('editor.tabSize', 4), spaces = setting('editor.insertSpaces', true);
  if (setting('editor.detectIndentation', true)) model.detectIndentation(spaces, +size || 4);
  else model.updateOptions({ tabSize: +size || 4, insertSpaces: spaces !== false, indentSize: setting('editor.indentSize', 'tabSize') });
  const eol = setting('files.eol', 'auto');
  if (eol !== 'auto' && (model.getLineCount() === 1 || setting('cmuxCode.convertEol')) && model.getEOL() !== eol) model.setEOL(eol === '\r\n' ? 1 : 0);
}

// Replaces the text but keeps undo, cursor and scroll position. Only what differs is touched.
function edit(next) {
  next = next.replace(/^\uFEFF/, '');
  const { model, editor } = app;
  const eol = model.getEOL(), now = model.getValue();
  next = next.replace(/\r\n|\r|\n/g, eol);
  let a = 0;
  const max = Math.min(now.length, next.length);
  while (a < max && now.charCodeAt(a) === next.charCodeAt(a)) a++;
  let b = 0;
  while (b < max - a && now.charCodeAt(now.length - 1 - b) === next.charCodeAt(next.length - 1 - b)) b++;
  // not in the middle of a line ending or a surrogate pair
  while (a > 0 && /[\r\ud800-\udbff]/.test(now[a - 1])) a--;
  while (b > 0 && /[\n\udc00-\udfff]/.test(now[now.length - b])) b--;
  if (a === now.length && a === next.length) return;
  const from = model.getPositionAt(a), to = model.getPositionAt(now.length - b);
  const view = StableEditorScrollState.capture(editor);
  model.pushStackElement();
  model.pushEditOperations([], [{ range: { startLineNumber: from.lineNumber, startColumn: from.column, endLineNumber: to.lineNumber, endColumn: to.column }, text: next.slice(a, next.length - b) }], () => null);
  model.pushStackElement();
  view.restore(editor);
}

// Markdown began using another language: load its colours too.
let growing = Promise.resolve();
function moreGrammars() {
  const { more } = app.boot, found = {};
  for (const m of app.model.getValue().matchAll(/^\s*(?:```+|~~~+)\s*\{?\.?([\w+#-]+)/gm)) if (more[m[1].toLowerCase()]) found[m[1].toLowerCase()] = more[m[1].toLowerCase()];
  if (!Object.keys(found).length) return;
  for (const [word, scope] of Object.entries(more)) if (Object.values(found).includes(scope)) delete more[word];
  growing = growing.then(() => app.tokenizer.extend(new Set(Object.values(found)))).then(() => TokenizationRegistry.handleChange([app.boot.lang.id])).catch(console.error);
}

// --- unsaved changes survive closing the tab
let timer;
function stash() {
  clearTimeout(timer);
  timer = 0;
  try {
    if (dirty()) localStorage.setItem(key(), JSON.stringify({ text: text(), tag: app.disk }));
    else localStorage.removeItem(key());
  } catch {} // storage is full
}

function listen(model) {
  let was = dirty();
  model.onDidChangeContent(() => {
    if (dirty() !== was) { was = !was; paint(); }
    clearTimeout(timer);
    timer = setTimeout(() => { stash(); if (app.boot.more && app.tokenizer) moreGrammars(); if (setting('files.autoSave') === 'afterDelay' && dirty()) save({ auto: true }); }, 250 + (setting('files.autoSave') === 'afterDelay' ? setting('files.autoSaveDelay', 1000) : 0));
  });
}

// --- saving
let saving = false;
function tidy(auto) {
  const { model, editor } = app;
  const edits = [], cursors = new Set((editor.getSelections() ?? []).map(s => s.positionLineNumber));
  const last = model.getLineCount();
  if (setting('files.trimTrailingWhitespace')) {
    for (let n = 1; n <= last; n++) {
      const end = model.getLineMaxColumn(n), keep = model.getLineLastNonWhitespaceColumn(n) || 1;
      if (keep < end && !(auto && cursors.has(n))) edits.push({ range: { startLineNumber: n, startColumn: keep, endLineNumber: n, endColumn: end }, text: '' });
    }
  }
  if (setting('files.trimFinalNewlines')) {
    let n = last;
    while (n > 1 && !/\S/.test(model.getLineContent(n))) n--;
    if (last - n > 1) edits.push({ range: { startLineNumber: n + 1, startColumn: 1, endLineNumber: last, endColumn: 1 }, text: '' });
  }
  if (setting('files.insertFinalNewline') && model.getLineMaxColumn(last) > 1 && /\S/.test(model.getLineContent(last))) {
    const c = model.getLineMaxColumn(last);
    edits.push({ range: { startLineNumber: last, startColumn: c, endLineNumber: last, endColumn: c }, text: model.getEOL(), forceMoveMarkers: false });
  }
  if (edits.length) { editor.pushUndoStop(); editor.executeEdits('save', edits, editor.getSelections()); editor.pushUndoStop(); }
}

export async function save({ force, plain, auto } = {}) {
  if (saving) return;
  saving = true;
  try {
    if (!plain && !auto) for (const run of app.beforeSave ?? []) await run();
    if (!plain) tidy(auto);
    const version = app.model.getAlternativeVersionId(), body = text(), { path } = app.boot;
    const r = await api('file', {}, { method: 'PUT', body, headers: force ? {} : { 'If-Match': app.disk } });
    if (app.boot.path !== path) return;
    if (r.status === 409) ask('This file has changed on disk.', ['Overwrite', () => save({ force: true })], ['Use version on disk', reload]);
    else if (!r.ok) ask('Not saved: ' + await r.text());
    else {
      app.disk = await r.text();
      app.saved = version;
      bar.hidden = true;
      stash();
      paint();
      for (const run of app.afterSave ?? []) run();
    }
  } catch (e) {
    stash();
    if (!(e instanceof TypeError)) console.error(e);
    ask('Not saved: the helper is not running. Cmd+click any file to restart it, then save again. Your changes are kept.');
  } finally { saving = false; }
}

// --- following the file on disk
export async function reload() {
  const r = await api('file');
  if (!r.ok) return;
  const next = await r.json();
  edit(next.text);
  app.disk = next.tag;
  app.saved = app.model.getAlternativeVersionId();
  localStorage.removeItem(key());
  paint();
  for (const run of app.afterSave ?? []) run();
}

let checking = false;
async function follow() {
  if (document.hidden || checking || saving || dirty()) return;
  checking = true;
  const { boot } = app;
  try {
    const r = await api('tag');
    if (r.ok && await r.text() !== app.disk && app.boot === boot && !dirty() && !saving) await reload();
  } catch {} finally { checking = false; }
}

// --- the launcher jumps to a line by setting <html data-go="line:col">
export function go(line, col) {
  if (line) { app.editor.setPosition({ lineNumber: line, column: col || 1 }); app.editor.revealLineInCenterIfOutsideViewport(line, 1); }
  app.editor.focus();
}
function watchJumps() {
  const jump = () => {
    if (!root.dataset.go) return;
    go(...root.dataset.go.split(':').map(Number));
    delete root.dataset.go;
  };
  new MutationObserver(jump).observe(root, { attributeFilter: ['data-go'] });
  jump();
}
