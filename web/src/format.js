// Formatting for JSON, laid out as VS Code's own JSON formatter does it. Other languages need an extension in VS Code too.
import { FormattingConflicts } from 'monaco-editor/editor/contrib/format/browser/format.js';
import { ILanguageFeaturesService } from 'monaco-editor/editor/common/services/languageFeatures.js';
import { app } from './editor.js';
import { run } from './commands.js';
import { get } from './monaco.js';

const TOKEN = /([^\S\r\n]+)|(\r\n|\r|\n)|(\/\/[^\r\n]*)|(\/\*[^]*?\*\/)|("(?:[^"\\\r\n]|\\.)*"|true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([{}[\],:])/y;

export function formatJSON(text, { tabSize, insertSpaces }, eol) {
  const unit = insertSpaces ? ' '.repeat(tabSize) : '\t';
  let out = '', depth = 0, broke = false, last = ''; // last: '//' and '/*' for comments, 'v' for a value, or the mark itself
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    const m = TOKEN.exec(text);
    if (!m) return null; // not valid JSON: leave it alone
    if (m[1]) continue;
    if (m[2]) { broke = true; continue; }
    const now = m[3] ? '//' : m[4] ? '/*' : m[5] ? 'v' : m[6], comment = now[0] === '/', closing = now === '}' || now === ']', opened = last === '{' || last === '[';
    if (closing) depth = Math.max(0, depth - 1);
    const line = last && (last === '//' || (comment || last === '/*' ? broke : closing ? !opened : opened || last === ','));
    if (line) out += eol + unit.repeat(depth);
    else if (last === ':' || last && comment || last === '/*' && !/[,:]/.test(now)) out += ' ';
    out += m[0].trimEnd();
    if (now === '{' || now === '[') depth++;
    last = now; broke = false;
  }
  return out + (/\n\s*$/.test(text) ? eol : '');
}

export function registerFormatters() {
  FormattingConflicts.setFormatterSelector(formatters => formatters[0]);
  if (/^jsonc?$/.test(app.boot.lang.id)) {
    get(ILanguageFeaturesService).documentFormattingEditProvider.register('*', { displayName: 'JSON', provideDocumentFormattingEdits(model, options) {
      const text = formatJSON(model.getValue(), options, model.getEOL());
      return text === null || text === model.getValue() ? [] : [{ range: model.getFullModelRange(), text }];
    } });
  }
  (app.beforeSave ??= []).push(() => app.boot.settings['editor.formatOnSave'] === true && get(ILanguageFeaturesService).documentFormattingEditProvider.has(app.model) && run('editor.action.formatDocument'));
}
