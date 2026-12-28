// Cmd+P for files and Cmd+Shift+F for text, in VS Code's quick pick. The prefixes work as in VS Code:
// ">" for commands, "@" for symbols, ":" for a line, "%" for text.
import { PickerQuickAccessProvider } from 'monaco-editor/platform/quickinput/browser/pickerQuickAccess.js';
import { Extensions } from 'monaco-editor/platform/quickinput/common/quickAccess.js';
import { IQuickInputService } from 'monaco-editor/platform/quickinput/common/quickInput.js';
import { Registry } from 'monaco-editor/platform/registry/common/platform.js';
import { prepareQuery, scoreFuzzy2 } from 'monaco-editor/base/common/fuzzyScorer.js';
import { app, api, ask, dirty, go } from './editor.js';
import { command, relative } from './commands.js';
import { get } from './monaco.js';

export function open(path, line, col) {
  if (path === app.boot.path) return go(line, col);
  if (dirty()) sessionStorage.setItem('left', app.boot.name);
  location.assign('/?' + new URLSearchParams({ path, ...(line && { line, col: col || 1 }) }));
}

const recent = () => JSON.parse(localStorage.getItem('recent') || '[]');
const base = f => f.slice(f.lastIndexOf('/') + 1), folder = f => f.slice(0, Math.max(0, f.lastIndexOf('/')));

let files; // asked for again each time the list opens, shown from here meanwhile
class Files extends PickerQuickAccessProvider {
  constructor() { super('', { canAcceptInBackground: false, noResultsPick: () => ({ label: 'No matching results' }) }); }
  provide(picker, token, options) {
    picker.placeholder = "Search files by name (append : to go to line or @ to go to symbol)";
    const before = files;
    files = api('files').then(r => r.json()).then(a => ({ root: a.root, list: a.files })).catch(() => before ?? { root: app.boot.root, list: [] });
    return super.provide(picker, token, options);
  }
  async _getPicks(filter) {
    const at = /^(.*?)(?::(\d+))?(?::(\d+))?:?$/.exec(filter), [, name, line, col] = at;
    const { root, list } = await files;
    const pick = (file, matches) => {
      const cut = file.length - base(file).length, full = file.startsWith('/') ? file : root + '/' + file;
      const label = matches?.filter(m => m.end > cut).map(m => ({ start: Math.max(0, m.start - cut), end: m.end - cut }));
      const description = matches?.filter(m => m.start < cut).map(m => ({ start: m.start, end: Math.min(cut - 1, m.end) }));
      return { label: base(file), description: folder(file), highlights: { label, description }, accept: () => open(full, +line, +col) };
    };
    if (!name.trim()) return recent().filter(p => p !== app.boot.path).slice(0, 50).map((p, i) => ({ ...pick(relative(p)), ...(!i && {}) }));
    const query = prepareQuery(name.trim().replace(/^\.\//, '')), wanted = query.normalizedLowercase, path = query.containsPathSeparator;
    const found = [];
    for (const file of list) {
      const low = file.toLowerCase();
      let i = 0; // quickly leave out what cannot match
      for (let k = 0; k < low.length && i < wanted.length; k++) if (low.charCodeAt(k) === wanted.charCodeAt(i)) i++;
      if (i < wanted.length && !query.values) continue;
      const cut = file.length - base(file).length;
      let [score, matches] = path ? [] : scoreFuzzy2(base(file), query);
      if (score) { score += 1 << 16; if (low.slice(cut) === wanted) score += 1 << 17; else if (low.startsWith(wanted, cut)) score += 1 << 16; matches = matches.map(m => ({ start: m.start + cut, end: m.end + cut })); }
      else [score, matches] = scoreFuzzy2(file, query);
      if (score) found.push({ file, score, matches });
    }
    found.sort((a, b) => b.score - a.score || a.file.length - b.file.length || (a.file < b.file ? -1 : 1));
    return found.slice(0, 200).map(f => pick(f.file, f.matches));
  }
}

const flags = { case: false, word: false, regex: false };
class Text extends PickerQuickAccessProvider {
  constructor() { super('%', { noResultsPick: q => ({ label: q ? 'No results found' : 'Type to search in ' + base(app.boot.root) }) }); }
  provide(picker, token, options) {
    picker.placeholder = 'Search for text in ' + base(app.boot.root);
    picker.matchOnLabel = picker.matchOnDescription = false;
    const button = (key, icon, tooltip) => ({ key, iconClass: 'codicon codicon-' + icon, tooltip, toggle: { checked: flags[key] }, location: 2, alwaysVisible: true });
    picker.buttons = [button('case', 'case-sensitive', 'Match Case'), button('word', 'whole-word', 'Match Whole Word'), button('regex', 'regex', 'Use Regular Expression')];
    const listener = picker.onDidTriggerButton(b => {
      if (!(b.key in flags)) return;
      flags[b.key] = !flags[b.key];
      const v = picker.value; picker.value = v + ' '; picker.value = v; // search again
    });
    const done = super.provide(picker, token, options);
    return { dispose() { listener.dispose(); done.dispose(); } };
  }
  async _getPicks(q, _, token) {
    if (!q) return [];
    await new Promise(r => setTimeout(r, 80)); // still typing?
    if (token.isCancellationRequested) return [];
    const stop = new AbortController();
    token.onCancellationRequested(() => stop.abort());
    const on = { ...flags, case: flags.case || app.boot.settings['search.smartCase'] && /\p{Lu}/u.test(q) };
    const r = await api('search', { q, ...Object.fromEntries(Object.entries(on).filter(([, v]) => v).map(([k]) => [k, 1])) }, { signal: stop.signal }).catch(() => null);
    if (!r || token.isCancellationRequested) return [];
    if (!r.ok) return [{ label: await r.text() }];
    const answer = await r.json(), items = [];
    let last;
    for (const m of answer.matches) {
      if (m.file !== last) items.push({ type: 'separator', label: last = m.file });
      items.push({ label: m.text, description: String(m.line), highlights: { label: [{ start: m.at, end: m.at + m.len }] }, accept: () => open(answer.root + '/' + m.file, m.line, m.col) });
    }
    if (answer.more) items.push({ type: 'separator', label: 'There are more results. Refine the search to see them.' });
    return items;
  }
}

export function registerQuickOpen(editor) {
  const access = Registry.as(Extensions.Quickaccess);
  access.registerQuickAccessProvider({ ctor: Files, prefix: '', helpEntries: [{ description: 'Go to File', commandId: 'workbench.action.quickOpen' }] });
  access.registerQuickAccessProvider({ ctor: Text, prefix: '%', helpEntries: [{ description: 'Search for Text', commandId: 'workbench.action.findInFiles' }] });
  const show = value => get(IQuickInputService).quickAccess.show(value);
  command('workbench.action.quickOpen', 'Go to File...', 'cmd+p', (_, value) => show(typeof value === 'string' ? value : ''));
  const text = e => { const s = e.getModel().getValueInRange(e.getSelection()); show('%' + (s && !s.includes('\n') ? s : '')); };
  command('workbench.action.findInFiles', 'Search: Find in Files', 'shift+cmd+f', text);
  command('workbench.action.quickTextSearch', null, null, text);

  localStorage.setItem('recent', JSON.stringify([app.boot.path, ...recent().filter(p => p !== app.boot.path)].slice(0, 50)));
  const left = sessionStorage.getItem('left');
  sessionStorage.removeItem('left');
  if (left && !dirty()) ask(`Your unsaved changes in ${left} are kept.`, ['Go back', () => history.back()], ['OK', () => {}]);
}
