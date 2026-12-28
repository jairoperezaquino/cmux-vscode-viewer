// Everything that can wait until the file is on screen and editable.
import './features.js';
import './extras.css';
import { StandaloneServices, adopt, get } from './monaco.js';
import { connect, standIns } from './late.js';
import { EditorMarkdownCodeBlockRenderer } from 'monaco-editor/editor/browser/widget/markdownRenderer/browser/editorMarkdownCodeBlockRenderer.js';
import { IMarkdownRendererService } from 'monaco-editor/platform/markdown/browser/markdownRenderer.js';
import { IContextMenuService } from 'monaco-editor/platform/contextview/browser/contextView.js';
import { IEditorWorkerService } from 'monaco-editor/editor/common/services/editorWorker.js';
import { registerCommands } from './commands.js';
import { registerSymbols } from './symbols.js';
import { registerQuickOpen } from './quickopen.js';
import { registerFormatters } from './format.js';
import { registerChangeColors, showChanges } from './changes.js';
import { applyKeybindings } from './keys.js';

export async function start(editor) {
  registerCommands(editor);
  registerQuickOpen(editor);
  registerChangeColors();
  const waiting = adopt(editor, standIns);
  connect(StandaloneServices.get);
  get(IContextMenuService).configure({ blockMouse: false });
  get(IMarkdownRendererService).setDefaultCodeBlockRenderer(StandaloneServices.initialize({}).createInstance(EditorMarkdownCodeBlockRenderer));
  registerSymbols(editor);
  registerFormatters(editor);
  applyKeybindings(editor);
  // In slices, so that typing stays smooth meanwhile.
  let from = performance.now();
  for (const run of waiting) {
    run();
    if (performance.now() - from > 8) { await new Promise(r => setTimeout(r)); from = performance.now(); }
  }
  // Start the worker now. If it starts with the first suggestion, that comes late and offers the half typed word itself.
  get(IEditorWorkerService)._workerWithResources([editor.getModel().uri]).catch(() => {});
  document.documentElement.dataset.full = Math.round(performance.now());
  showChanges(editor);
}
