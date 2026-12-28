// keybindings.json, as VS Code reads it.
import { KeyCodeUtils } from 'monaco-editor/base/common/keyCodes.js';
import { Keybinding, KeyCodeChord } from 'monaco-editor/base/common/keybindings.js';
import { CommandsRegistry } from 'monaco-editor/platform/commands/common/commands.js';
import { ContextKeyExpr, IContextKeyService } from 'monaco-editor/platform/contextkey/common/contextkey.js';
import { app } from './editor.js';
import { get, services } from './monaco.js';

const SCAN = { Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'", Backquote: '`', Comma: ',', Period: '.', Slash: '/',
  ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };

function chord(text) {
  const has = {};
  let rest = text.trim().toLowerCase(), m;
  while ((m = /^(ctrl|shift|alt|option|meta|cmd|win)(\+|-)(?=.)/.exec(rest))) {
    has[{ option: 'alt', cmd: 'meta', win: 'meta' }[m[1]] ?? m[1]] = true;
    rest = rest.slice(m[0].length);
  }
  const scan = /\[(\w+)\]$/.exec(text);
  if (scan) rest = SCAN[scan[1]] ?? scan[1].replace(/^(Key|Digit)/, '').toLowerCase();
  const code = KeyCodeUtils.fromUserSettings(rest);
  if (!code) return null;
  return new KeyCodeChord(!!has.ctrl, !!has.shift, !!has.alt, !!has.meta, code);
}

export function parseKeys(text) {
  const chords = text.trim().split(/\s+/).map(chord);
  return chords.length && chords.every(Boolean) ? new Keybinding(chords) : null;
}

export function applyKeybindings(editor) {
  const { boot, model } = app;
  const context = get(IContextKeyService);
  const set = (k, v) => context.createKey(k, v);
  set('resourceLangId', boot.lang.id);
  set('resourceFilename', boot.name);
  set('resourceExtname', /.\.[^.]*$/.test(boot.name) ? boot.name.slice(boot.name.lastIndexOf('.')) : '');
  set('resourcePath', boot.path);
  set('resourceScheme', 'file');
  set('resourceSet', true);
  set('isFileSystemResource', true);
  set('editorIsOpen', true);
  set('activeEditor', 'workbench.editors.files.textFileEditor');
  const known = id => CommandsRegistry.getCommand(id) || editor.getAction(id);
  const rules = [];
  for (const k of boot.keys ?? []) {
    if (typeof k?.command !== 'string') continue;
    const removal = k.command.startsWith('-');
    const keybinding = k.key ? parseKeys(k.key) : null;
    if (!removal && (!keybinding || k.command && !known(k.command))) continue;
    rules.push({ keybinding, command: k.command, commandArgs: k.args, when: k.when ? ContextKeyExpr.deserialize(k.when) : undefined,
      weight1: 1000, weight2: 0, extensionId: null, isBuiltinExtension: false });
  }
  services.keys()._dynamicKeybindings.push(...rules);
  services.keys().updateResolver();
}
