// VS Code commands that Monaco does not have, with VS Code's names and default keys.
import { CommandsRegistry } from 'monaco-editor/platform/commands/common/commands.js';
import { KeybindingsRegistry } from 'monaco-editor/platform/keybinding/common/keybindingsRegistry.js';
import { ContextKeyExpr } from 'monaco-editor/platform/contextkey/common/contextkey.js';
import { registerEditorAction, EditorAction } from 'monaco-editor/editor/browser/editorExtensions.js';
import { app, reload, save } from './editor.js';
import { parseKeys } from './keys.js';
import { nextChange } from './changes.js';

let order = 0;
// With a label the command is also in the F1 list.
export function command(id, label, keys, run, when) {
  const keybindings = [].concat(keys ?? []).map(parseKeys);
  if (label) {
    registerEditorAction(class extends EditorAction {
      constructor() { super({ id, label, alias: label, precondition: undefined }); }
      run(accessor, editor, args) { return run(editor, args); }
    });
  } else if (!CommandsRegistry.getCommand(id)) CommandsRegistry.registerCommand(id, (_, args) => run(app.editor, args));
  for (const keybinding of keybindings) {
    KeybindingsRegistry._coreKeybindings.push({ keybinding, command: id, commandArgs: undefined, when: when && ContextKeyExpr.deserialize(when),
      weight1: 200, weight2: order++, extensionId: null, isBuiltinExtension: false });
    KeybindingsRegistry._cachedMergedKeybindings = null;
  }
}

export const run = (id, args) => app.editor._commandService.executeCommand(id, ...(args === undefined ? [] : [args]));

const toggle = (option, on, off) => editor => {
  const now = editor.getRawOptions()[option];
  editor.updateOptions({ [option]: JSON.stringify(now) === JSON.stringify(on) ? off : on });
};

export function registerCommands(editor) {
  command('workbench.action.files.save', 'File: Save', 'cmd+s', () => save());
  command('workbench.action.files.saveWithoutFormatting', 'File: Save without Formatting', 'cmd+k cmd+shift+s', () => save({ plain: true }));
  command('workbench.action.files.revert', 'File: Revert File', null, () => reload());
  command('workbench.action.files.copyPathOfActiveFile', 'File: Copy Path of Active File', 'cmd+k p', () => navigator.clipboard.writeText(app.boot.path));
  command('copyFilePath', null, 'alt+cmd+c', () => navigator.clipboard.writeText(app.boot.path));
  command('copyRelativeFilePath', 'File: Copy Relative Path of Active File', 'shift+alt+cmd+c', () => navigator.clipboard.writeText(relative(app.boot.path)));
  command('workbench.action.navigateBack', 'Go Back', 'ctrl+-', () => history.back());
  command('workbench.action.navigateForward', 'Go Forward', 'ctrl+shift+-', () => history.forward());
  command('workbench.action.editor.nextChange', 'Go to Next Change', 'alt+f5', () => nextChange(1));
  command('workbench.action.editor.previousChange', 'Go to Previous Change', 'shift+alt+f5', () => nextChange(-1));
  command('editor.action.toggleWordWrap', 'View: Toggle Word Wrap', 'alt+z', e => e.updateOptions({ wordWrapOverride2: e.getOption(169).isViewportWrapping ? 'off' : 'on' }));
  command('editor.action.toggleMinimap', 'View: Toggle Minimap', null, e => e.updateOptions({ minimap: { enabled: !e.getOption(82).enabled } }));
  command('editor.action.toggleRenderWhitespace', 'View: Toggle Render Whitespace', null, toggle('renderWhitespace', 'all', 'selection'));
  command('editor.action.toggleRenderControlCharacter', 'View: Toggle Render Control Characters', null, toggle('renderControlCharacters', false, true));
  // the same thing under the name keybindings.json uses
  command('workbench.action.gotoLine', null, null, () => run('editor.action.gotoLine'));
  command('workbench.action.gotoSymbol', null, null, () => run('editor.action.quickOutline'));
  command('workbench.action.showCommands', null, 'shift+cmd+p', () => run('editor.action.quickCommand'));
  command('runCommands', null, null, async (_, args) => {
    for (const c of args?.commands ?? []) await (typeof c === 'string' ? run(c) : run(c.command, c.args));
  });
}

export const relative = p => (p.startsWith(app.boot.root + '/') ? p.slice(app.boot.root.length + 1) : p);
