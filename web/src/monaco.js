// The part of Monaco that has to be there before the file can be edited. Everything else, find and
// suggestions for example, is in extras.js and joins the running editor a moment later.
import 'monaco-editor/editor/browser/coreCommands.js';
import { StandaloneServices } from 'monaco-editor/editor/standalone/browser/standaloneServices.js';
import { StandaloneEditor, createTextModel } from 'monaco-editor/editor/standalone/browser/standaloneCodeEditor.js';
import { EditorExtensionsRegistry } from 'monaco-editor/editor/browser/editorExtensions.js';
import { InternalEditorAction } from 'monaco-editor/editor/common/editorAction.js';
import { EditorOptions } from 'monaco-editor/editor/common/config/editorOptions.js';
import { ModesRegistry } from 'monaco-editor/editor/common/languages/modesRegistry.js';
import { ILanguageService } from 'monaco-editor/editor/common/languages/language.js';
import { ILanguageConfigurationService } from 'monaco-editor/editor/common/languages/languageConfigurationRegistry.js';
import { TokenizationRegistry, EncodedTokenizationResult } from 'monaco-editor/editor/common/languages.js';
import { IModelService } from 'monaco-editor/editor/common/services/model.js';
import { IStandaloneThemeService } from 'monaco-editor/editor/standalone/common/standaloneTheme.js';
import { IKeybindingService } from 'monaco-editor/platform/keybinding/common/keybinding.js';
import { getSingletonServiceDescriptors } from 'monaco-editor/platform/instantiation/common/extensions.js';
import { getEditorFeatures } from 'monaco-editor/editor/common/editorFeatures.js';
import { Color } from 'monaco-editor/base/common/color.js';
import { URI } from 'monaco-editor/base/common/uri.js';

// What VS Code uses where Monaco on its own differs.
EditorOptions.wrappingIndent.defaultValue = 1; // same
EditorOptions.autoIndent.defaultValue = 4;     // full
EditorOptions.glyphMargin.defaultValue = false; // only for breakpoints, which this editor does not have

export { StandaloneServices, EditorOptions, ModesRegistry, TokenizationRegistry, EncodedTokenizationResult, Color, URI };
export const get = id => StandaloneServices.get(id);
export const services = { model: () => get(IModelService), language: () => get(ILanguageService),
  configuration: () => get(ILanguageConfigurationService), theme: () => get(IStandaloneThemeService), keys: () => get(IKeybindingService) };
export const createModel = (text, language, uri) => createTextModel(services.model(), services.language(), text, language, uri);
export const createEditor = (element, options) => StandaloneServices.initialize({}).createInstance(StandaloneEditor, element, options);

const known = { contributions: new Set(), actions: new Set(), features: new Set() };
const fresh = (set, list, key = x => x) => list.filter(x => !set.has(key(x)) && set.add(key(x)));
export function noteLoaded() {
  fresh(known.contributions, EditorExtensionsRegistry.getEditorContributions(), c => c.id);
  fresh(known.features, getEditorFeatures());
}

// Gives a running editor the contributions, actions, services and shortcuts that were loaded after it was made.
export function adopt(editor, standIns) {
  StandaloneServices.addLate(getSingletonServiceDescriptors(), standIns);
  for (const feature of fresh(known.features, getEditorFeatures())) StandaloneServices.initialize({}).createInstance(feature);
  for (const action of EditorExtensionsRegistry.getEditorActions()) {
    if (editor._actions.has(action.id)) continue;
    editor._actions.set(action.id, new InternalEditorAction(action.id, action.label, action.alias, action.metadata, action.precondition ?? undefined,
      args => editor._instantiationService.invokeFunction(accessor => Promise.resolve(action.runEditorCommand(accessor, editor, args))), editor._contextKeyService));
  }
  const all = editor._contributions;
  const added = fresh(known.contributions, EditorExtensionsRegistry.getEditorContributions(), c => c.id);
  for (const c of added) all._pending.set(c.id, c);
  services.keys().updateResolver();
  const theme = services.theme();
  theme._codiconCSS = theme._icons.getCSS();
  theme._updateThemeOrColorMap(); // colours registered since
  const LAZY = 4;
  return added.filter(c => c.instantiation !== LAZY).map(c => () => all._instantiateById(c.id));
}
