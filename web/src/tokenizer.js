// VS Code's own TextMate engine (the WebAssembly build), used directly: Monaco reads its output as it is.
import { loadWASM } from 'vscode-textmate/wasm';
import wasm from 'vscode-textmate/release/wasm/vscode-textmate.wasm';

const NO_COLOR = 2 << 24 | 1 << 15 | 2; // default background and foreground, the file's own language

export class State {
  constructor(stack) { this.stack = stack; }
  clone() { return this; }
  equals(other) { return other instanceof State && (other === this || this.stack.equals(other.stack)); }
}

// WebKit only uses what <link rel=preload> fetched for a request of this kind.
const PRELOADED = { mode: 'no-cors' };

let engine;
const loadEngine = () => engine ??= fetch(wasm, PRELOADED).then(data => loadWASM({ data }));

const fetchGrammar = (scope, version) => fetch(`/g/${scope}.json?${version}`, PRELOADED).then(r => (r.ok ? r.text() : null));

// boot.grammars lists what may be loaded, the file's own grammar first. Languages get the numbers
// Monaco will give them: 2 for the file's own, then the embedded ones in order.
export async function createTokenizer(boot, theme) {
  const { lang } = boot;
  const allowed = new Set(boot.grammars);
  const texts = new Map(boot.grammars.map(s => [s, fetchGrammar(s, boot.version)]));
  const tm = await loadEngine();
  let registry, shown;
  const self = {
    languages: [lang.id, ...new Set(Object.values(lang.embedded ?? {}))].filter((x, i, all) => all.indexOf(x) === i),
    colors: [], memo: [], limit: boot.settings['editor.maxTokenizationLineLength'] ?? 20000,
    setTheme(t) {
      shown = t;
      registry.setTheme({ settings: [{ settings: { foreground: t.colors['editor.foreground'], background: t.colors['editor.background'] } }, ...t.tokenColors] });
      self.colors = registry.getColorMap();
      self.memo = [];
    },
    initial: () => new State(tm.INITIAL),
    // One line. The result is kept while the first screen is prepared, since Monaco asks for the same lines again.
    line(text, state, keep) {
      if (self.memo.length && !keep) {
        const m = self.memo.shift();
        if (m.text === text && m.from.equals(state)) return m;
        self.memo = [];
      }
      if (text.length >= self.limit) return { tokens: new Uint32Array([0, NO_COLOR]), endState: state };
      const r = self.grammar.tokenizeLine2(text, state.stack, 500);
      const out = { text, from: state, tokens: r.tokens, endState: new State(r.ruleStack) };
      if (keep) self.memo.push(out);
      return out;
    },
    scopes(text, state) { // for symbols: the names instead of the colours
      const r = self.grammar.tokenizeLine(text, state.stack);
      return { tokens: r.tokens, endState: new State(r.ruleStack) };
    },
    // Markdown started using another language: load its grammar too.
    async extend(scopes) {
      for (const s of scopes) allowed.add(s);
      await load();
    },
  };
  // The engine keeps what it resolved, so a wider set of grammars needs a new registry.
  async function load() {
    registry = new tm.Registry({
      async loadGrammar(scope) {
        if (!allowed.has(scope)) return null;
        if (!texts.has(scope)) texts.set(scope, fetchGrammar(scope, boot.version));
        const text = await texts.get(scope);
        return text && tm.parseRawGrammar(text, 'x.json');
      },
      getInjections: scope => boot.inject?.[scope],
    });
    self.setTheme(shown);
    const embedded = {};
    for (const [scope, id] of Object.entries(lang.embedded ?? {})) embedded[scope] = 2 + self.languages.indexOf(id);
    const types = {};
    for (const [selector, type] of Object.entries(lang.tokenTypes ?? {})) types[selector] = { comment: 1, string: 2, regex: 3 }[type] ?? 0;
    self.grammar = await registry.loadGrammarWithConfiguration(lang.scope, 2, { embeddedLanguages: embedded, tokenTypes: types,
      balancedBracketSelectors: lang.balanced ?? ['*'], unbalancedBracketSelectors: lang.unbalanced ?? [] });
  }
  shown = theme;
  await load();
  if (!self.grammar) throw new Error('no grammar for ' + lang.scope);
  return self;
}
