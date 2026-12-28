// Connects a file's language to Monaco: colours from the TextMate tokenizer, and brackets, comments,
// auto-closing, indentation and folding markers from VS Code's language-configuration.json.
import { TokenizationRegistry, EncodedTokenizationResult, services } from './monaco.js';

const pattern = p => p && (typeof p === 'string' ? new RegExp(p) : new RegExp(p.pattern, p.flags));

export function configuration(raw) {
  const c = { ...raw };
  if (raw.wordPattern) c.wordPattern = pattern(typeof raw.wordPattern === 'string' ? { pattern: raw.wordPattern, flags: 'g' } : { flags: 'g', ...raw.wordPattern });
  if (raw.comments?.lineComment?.comment) c.comments = { ...raw.comments, lineComment: raw.comments.lineComment };
  if (raw.indentationRules) c.indentationRules = Object.fromEntries(Object.entries(raw.indentationRules).map(([k, v]) => [k, pattern(v)]));
  if (raw.folding?.markers) c.folding = { ...raw.folding, markers: { start: pattern(raw.folding.markers.start), end: pattern(raw.folding.markers.end) } };
  const pairs = list => list?.map(p => (Array.isArray(p) ? { open: p[0], close: p[1] } : p));
  c.autoClosingPairs = pairs(raw.autoClosingPairs);
  c.surroundingPairs = pairs(raw.surroundingPairs);
  c.onEnterRules = raw.onEnterRules?.map(r => ({
    beforeText: pattern(r.beforeText), afterText: pattern(r.afterText), previousLineText: pattern(r.previousLineText),
    action: { indentAction: { none: 0, indent: 1, indentOutdent: 2, outdent: 3 }[r.action.indent], appendText: r.action.appendText, removeText: r.action.removeText },
  }));
  return c;
}

let current;
export function useLanguage(boot, tokenizer) {
  current?.dispose();
  current = null;
  if (boot.config) {
    try { services.configuration().register(boot.lang.id, configuration(boot.config), 100); } catch (e) { console.error(e); }
  }
  if (!tokenizer) return;
  current = TokenizationRegistry.register(boot.lang.id, {
    getInitialState: tokenizer.initial,
    tokenizeEncoded(line, hasEOL, state) {
      const r = tokenizer.line(line, state);
      return new EncodedTokenizationResult(r.tokens, [], r.endState);
    },
    tokenize() { throw new Error('not used'); },
  });
}
