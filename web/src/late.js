// Stand-ins for the parts of Monaco that arrive after the editor is already usable: lists, menus,
// hovers, the quick pick and Markdown. tools/build.mjs points Monaco's first part here.
// Each stand-in passes everything on once the real one is loaded, and does nothing before that.
import { registerSingleton } from 'monaco-editor/platform/instantiation/common/extensions.js';
import { createDecorator } from 'monaco-editor/platform/instantiation/common/instantiation.js';
import { IHoverService } from 'monaco-editor/platform/hover/browser/hover.js';

let get;
export const connect = g => { get = g; };
const nothing = () => ({ dispose() {} });
export const standIns = new Set();

function late(id) {
  standIns.add(id);
  return class {
    constructor() {
      return new Proxy({}, {
        get(_, key) {
          const it = get?.(id);
          if (!it) return typeof key === 'symbol' || key === 'then' || key === 'dispose' ? undefined : nothing;
          const v = it[key];
          return typeof v === 'function' ? v.bind(it) : v;
        },
        set(_, key, v) { const it = get?.(id); if (it) it[key] = v; return true; },
      });
    }
  };
}

export const IListService = createDecorator('listService');
export const ListService = late(IListService);
export const StandaloneContextMenuService = late(createDecorator('contextMenuService'));
export const StandaloneQuickInputService = late(createDecorator('quickInputService'));
export const IMarkdownRendererService = createDecorator('markdownRendererService');
registerSingleton(IMarkdownRendererService, late(IMarkdownRendererService), 0);
registerSingleton(IHoverService, late(IHoverService), 0);

export const renderAsPlaintext = m => (typeof m === 'string' ? m : m.value);

// Parts that are never used: the diff editor, drawing with the GPU, tree-sitter, and the EditContext input that WebKit lacks.
class Unused {}
export { Unused as DiffEditorWidget, Unused as EditorMarkdownCodeBlockRenderer, Unused as ViewGpuContext, Unused as ViewLinesGpu, Unused as RulersGpu,
  Unused as GpuMarkOverlay, Unused as NativeEditContext, Unused as TreeSitterSyntaxTokenBackend, Unused as DevToolsLogger };
