// Marks lines that differ from git's staged version, with VS Code's colours and shapes.
import { registerColor, transparent } from 'monaco-editor/platform/theme/common/colorUtils.js';
import { LcsDiff } from 'monaco-editor/base/common/diff/diff.js';
import { app, api, go } from './editor.js';

const TYPES = ['added', 'modified', 'deleted'];
export function registerChangeColors() {
  const c = { added: ['#48985D', '#487E02'], modified: ['#2090D3', '#1B81A8'], deleted: ['#E51400', '#F14C4C'] };
  for (const t of TYPES) {
    const [light, dark] = c[t], id = registerColor(`editorGutter.${t}Background`, { light, dark, hcDark: dark, hcLight: light }, t);
    registerColor(`minimapGutter.${t}Background`, id, t);
    registerColor(`editorOverviewRuler.${t}Foreground`, transparent(id, 0.6), t);
  }
}

let base, marks, changes = [];

function compare(now) {
  let a = 0, b = 0;
  const max = Math.min(base.length, now.length);
  while (a < max && base[a] === now[a]) a++;
  while (b < max - a && base[base.length - 1 - b] === now[now.length - 1 - b]) b++;
  const from = base.slice(a, base.length - b), to = now.slice(a, now.length - b);
  if (!from.length && !to.length) return [];
  if (!from.length || !to.length) return [[a, from.length, a, to.length]];
  const until = performance.now() + 200;
  const list = new LcsDiff({ getElements: () => from }, { getElements: () => to }, () => performance.now() < until).ComputeDiff(false).changes;
  return list.map(c => [c.originalStart + a, c.originalLength, c.modifiedStart + a, c.modifiedLength]);
}

function draw() {
  const model = app.model, count = model.getLineCount();
  changes = compare(model.getLinesContent()).map(([, removed, start, added]) => {
    const type = !removed ? 'added' : !added ? 'deleted' : 'modified';
    return added ? { type, from: start + 1, to: start + added } : { type, from: Math.max(1, start), to: Math.max(1, start), top: !start };
  });
  const where = app.boot.settings['scm.diffDecorations'] ?? 'all', on = p => where === 'all' || where === p;
  marks.set(where === 'none' ? [] : changes.map(c => ({
    range: { startLineNumber: c.from, startColumn: 1, endLineNumber: Math.min(count, c.to), endColumn: 1 },
    options: { description: 'git', isWholeLine: true,
      linesDecorationsClassName: on('gutter') ? `change change-${c.type}${c.top ? ' change-top' : ''}` : null,
      overviewRuler: on('overview') ? { color: { id: `editorOverviewRuler.${c.type}Foreground` }, position: 1 } : null,
      minimap: on('minimap') ? { color: { id: `minimapGutter.${c.type}Background` }, position: 2 } : null },
  })));
}

export async function showChanges(editor) {
  marks = editor.createDecorationsCollection();
  let timer, asked = 0;
  const later = () => { clearTimeout(timer); timer = setTimeout(() => base && draw(), 200); };
  const load = async () => {
    if (document.hidden) return;
    const turn = ++asked;
    const r = await api('base').catch(() => null);
    if (turn !== asked) return;
    base = r?.status === 200 ? (await r.text()).replace(/^\uFEFF/, '').split(/\r\n|\r|\n/) : null;
    if (base) draw(); else { marks.clear(); changes = []; }
  };
  app.model.onDidChangeContent(later);
  addEventListener('focus', load); // a commit or a checkout may have happened elsewhere
  document.addEventListener('visibilitychange', load);
  (app.afterSave ??= []).push(load);
  await load();
  if (document.hidden) document.addEventListener('visibilitychange', load, { once: true });
}

export function nextChange(step) {
  if (!changes.length) return;
  const at = app.editor.getPosition().lineNumber;
  const c = step > 0 ? changes.find(x => x.from > at) ?? changes[0] : changes.findLast(x => x.to < at) ?? changes.at(-1);
  go(c.from, 1);
}
