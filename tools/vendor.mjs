// Rebuilds third_party/ from a microsoft/vscode checkout and the tm-grammars package.
// Only needed to move to a newer VS Code release; the result is committed.
//   node tools/vendor.mjs <vscode checkout> <node_modules/tm-grammars>
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const [vscode, tm] = process.argv.slice(2);
const OUT = 'third_party';
const EXT = path.join(vscode, 'extensions');
const SKIP = /test|^(copilot|notebook-renderers|search-result|terminal-suggest|theme-(seti|modern-icons)|markdown-math)$/;

// JSON with comments and trailing commas, as VS Code writes it.
export function jsonc(text) {
  const out = text.replace(/"(?:[^"\\]|\\.)*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, m => (m[0] === '"' ? m : ' '))
    .replace(/"(?:[^"\\]|\\.)*"|,(?=\s*[}\]])/g, m => (m === ',' ? '' : m));
  return JSON.parse(out.replace(/^\uFEFF/, ''));
}
const read = f => {
  const text = fs.readFileSync(f, 'utf8');
  return text.startsWith('<?xml') ? JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', f])) : jsonc(text);
};
const write = (f, data) => {
  fs.mkdirSync(path.dirname(path.join(OUT, f)), { recursive: true });
  fs.writeFileSync(path.join(OUT, f), typeof data === 'string' ? data : JSON.stringify(data));
};
for (const d of ['grammars', 'config', 'themes']) fs.rmSync(path.join(OUT, d), { recursive: true, force: true });

// Languages VS Code has no built-in support for: [id, name, extensions, filenames, line comment, block comment, tm-grammars name]
const C = ['//', ['/*', '*/']], H = ['#', null], S = [';', null], D = ['--', null], X = [null, ['<!--', '-->']];
const EXTRA = `
terraform|Terraform|.tf .tfvars|| H
hcl|HCL|.hcl .nomad .tofu|.terraform.lock.hcl| H
toml|TOML|.toml|uv.lock poetry.lock Cargo.lock pdm.lock Pipfile .gitleaksignore| H
kotlin|Kotlin|.kt .kts|| C
scala|Scala|.scala .sc .sbt|| C
haskell|Haskell|.hs .lhs|| D
elixir|Elixir|.ex .exs|mix.lock| H
erlang|Erlang|.erl .hrl|rebar.config| P
elm|Elm|.elm|| D
zig|Zig|.zig .zon|| C
nim|Nim|.nim .nims .nimble|| H
ocaml|OCaml|.ml .mli|| O
vue|Vue|.vue|| X
svelte|Svelte|.svelte|| X
astro|Astro|.astro|| X
graphql|GraphQL|.graphql .gql .graphqls|| H
prisma|Prisma|.prisma|| C
proto|Protocol Buffers|.proto|| C
nix|Nix|.nix|| H
jinja|Jinja|.j2 .jinja .jinja2|| J
cmake|CMake|.cmake|CMakeLists.txt| H
csv|CSV|.csv|| N
tsv|TSV|.tsv|| N
sass|Sass|.sass|| C
stylus|Stylus|.styl|| C
solidity|Solidity|.sol|| C
gleam|Gleam|.gleam|| C
mdx|MDX|.mdx|| X
twig|Twig|.twig|| J
liquid|Liquid|.liquid|| X
awk|AWK|.awk|| H
viml|Vim Script|.vim|.vimrc vimrc .gvimrc| V
common-lisp|Common Lisp|.lisp .lsp .cl|| S
scheme|Scheme|.scm .ss|| S
crystal|Crystal|.cr|| H
d|D|.d .di|| C
pascal|Pascal|.pas .pp|| C
fortran-free-form|Fortran|.f90 .f95 .f03 .f08|| F
verilog|Verilog|.v .vh|| C
vhdl|VHDL|.vhd .vhdl|| D
system-verilog|SystemVerilog|.sv .svh|| C
asm|Assembly|.asm .s .nasm|| S
wgsl|WGSL|.wgsl|| C
apache|Apache Conf|.htaccess|httpd.conf apache2.conf| H
ssh-config|SSH Config||ssh_config sshd_config| H
systemd|systemd Unit|.service .timer .socket .mount .target|| H
bicep|Bicep|.bicep|| C
puppet|Puppet|.pp|| H
cue|CUE|.cue|| C
json5|JSON5|.json5|| C
jsonnet|Jsonnet|.jsonnet .libsonnet|| C
http|HTTP|.http .rest|| H
gherkin|Gherkin|.feature|| H
mermaid|Mermaid|.mmd .mermaid|| M
just|Just|.just|justfile Justfile .justfile| H
postcss|PostCSS|.pcss .postcss|| C
typst|Typst|.typ|| C
cypher|Cypher|.cypher .cql|| C
odin|Odin|.odin|| C
wasm|WebAssembly|.wat|| W
nushell|Nushell|.nu|| H
gdscript|GDScript|.gd|| H
asciidoc|AsciiDoc|.adoc .asciidoc|| C
codeowners|CODEOWNERS||CODEOWNERS| H
`.trim().split('\n').map(l => l.split('|'));
const COMMENTS = { C, H, S, D, X, P: ['%', null], O: [null, ['(*', '*)']], J: [null, ['{#', '#}']], V: ['"', null],
  F: ['!', null], M: ['%%', null], W: [';;', null], N: [null, null] };

const grammars = {}, languages = [], byId = {}, notices = [];
const addGrammar = (scope, raw) => {
  delete raw.information_for_contributors;
  write(`grammars/${scope}.json`, raw);
  const deps = new Set();
  JSON.stringify(raw, (k, v) => {
    if (k === 'include' && typeof v === 'string' && !/^[#$]/.test(v)) deps.add(v.split('#')[0]);
    return v;
  });
  deps.delete(scope);
  grammars[scope] = { deps: [...deps] };
};

// --- built-in languages, grammars and themes
for (const dir of fs.readdirSync(EXT).sort()) {
  const file = path.join(EXT, dir, 'package.json');
  if (SKIP.test(dir) || !fs.existsSync(file)) continue;
  const { contributes: c = {} } = read(file);
  const nls = fs.existsSync(path.join(EXT, dir, 'package.nls.json')) ? read(path.join(EXT, dir, 'package.nls.json')) : {};
  for (const l of c.languages ?? []) {
    let e = byId[l.id];
    if (!e) languages.push(e = byId[l.id] = { id: l.id });
    e.name ??= l.aliases?.[0]?.startsWith('%') ? undefined : l.aliases?.[0];
    for (const [to, from] of [['aliases', 'aliases'], ['ext', 'extensions'], ['files', 'filenames'], ['patterns', 'filenamePatterns']]) {
      if (l[from]?.length) e[to] = [...new Set([...(e[to] ?? []), ...l[from].filter(x => !x.startsWith('%'))])];
    }
    e.firstLine ??= l.firstLine;
    if (l.configuration) { write(`config/${l.id}.json`, read(path.join(EXT, dir, l.configuration))); e.config = true; }
  }
  for (const [k, v] of Object.entries(c.configurationDefaults ?? {})) {
    const id = /^\[(.*)\]$/.exec(k)?.[1];
    const keep = id && Object.entries(v).filter(([s]) => /^(editor|files)\./.test(s));
    if (keep?.length) (byId[id] ?? (languages.push(byId[id] = { id }), byId[id])).defaults = { ...byId[id].defaults, ...Object.fromEntries(keep) };
  }
  for (const g of c.grammars ?? []) {
    const f = path.join(EXT, dir, g.path);
    addGrammar(g.scopeName, read(f));
    if (g.injectTo) grammars[g.scopeName].injectTo = g.injectTo;
    if (g.language) Object.assign(byId[g.language], { scope: g.scopeName, tokenTypes: g.tokenTypes,
      embedded: g.embeddedLanguages, balanced: g.balancedBracketScopes, unbalanced: g.unbalancedBracketScopes });
  }
  for (const t of c.themes ?? []) {
    const load = f => {
      const j = read(f), base = j.include ? load(path.join(path.dirname(f), j.include)) : { colors: {}, tokenColors: [] };
      return { colors: { ...base.colors, ...j.colors }, tokenColors: [...base.tokenColors, ...(j.tokenColors ?? [])] };
    };
    const label = t.label.replace(/^%(.*)%$/, (_, k) => nls[k]);
    const id = t.id ?? label;
    write(`themes/${id}.json`, { name: id, label, type: { vs: 'light', 'vs-dark': 'dark', 'hc-black': 'hcDark', 'hc-light': 'hcLight' }[t.uiTheme], ...load(path.join(EXT, dir, t.path)) });
  }
}

// --- everything else from tm-grammars
const { grammars: list } = await import(path.resolve(tm, 'index.js'));
const known = new Map(list.map(g => [g.name, g]));
const notice = fs.readFileSync(path.join(tm, 'NOTICE'), 'utf8').split(/\n={20,}\n/);
const used = new Set();
const pull = name => {
  const g = known.get(name);
  if (!g || used.has(name)) return;
  if (/GPL|GNU/.test(g.license ?? '')) throw new Error(`${name}: ${g.license}`);
  used.add(name);
  const raw = JSON.parse(fs.readFileSync(path.join(tm, 'grammars', name + '.json'), 'utf8'));
  if (!grammars[raw.scopeName]) addGrammar(raw.scopeName, raw), grammars[raw.scopeName].tm = name;
  return raw.scopeName;
};
for (const [id, name, ext, files, comment] of EXTRA) {
  if (byId[id]) throw new Error('VS Code has ' + id);
  const scope = pull(id);
  if (!scope) throw new Error('no grammar for ' + id);
  const [line, block] = COMMENTS[comment.trim()];
  const e = byId[id] = { id, name, aliases: [name], scope, config: true };
  if (ext) e.ext = ext.split(' ');
  if (files) e.files = files.split(' ');
  languages.push(e);
  const quotes = /^(asciidoc|csv|tsv|scheme|common-lisp|viml|ocaml|haskell)$/.test(id) ? ['"'] : ['"', "'", '`'];
  write(`config/${id}.json`, {
    comments: { ...(line && { lineComment: line }), ...(block && { blockComment: block }) },
    brackets: [['{', '}'], ['[', ']'], ['(', ')']],
    autoClosingPairs: [...'{} [] ()'.split(' ').map(p => ({ open: p[0], close: p[1] })),
      ...quotes.map(q => ({ open: q, close: q, notIn: ['string', 'comment'] }))],
    surroundingPairs: [['{', '}'], ['[', ']'], ['(', ')'], ...quotes.map(q => [q, q])],
  });
}
// grammars that others include
for (let again = true; again;) {
  again = false;
  for (const g of Object.values(grammars)) for (const dep of g.deps) {
    if (grammars[dep]) continue;
    const m = list.find(x => x.scopeName === dep && x.license && !/GPL|GNU/.test(x.license));
    if (m && pull(m.name)) again = true;
  }
}
for (const g of Object.values(grammars)) g.deps = g.deps.filter(d => grammars[d]);

// Files VS Code opens with a language its own table does not say (what this editor did before, and common in practice).
const also = (id, ext = [], files = []) => { const e = byId[id]; e.ext = [...(e.ext ?? []), ...ext]; e.files = [...(e.files ?? []), ...files]; };
also('jsonc', [], ['tsconfig.json', 'jsconfig.json', 'cmux.json', 'settings.json', 'keybindings.json', 'launch.json', 'tasks.json', 'devcontainer.json']);
also('ruby', [], ['Brewfile']);
also('ini', ['.cfg', '.conf', '.flake8', '.pylintrc'], ['.npmrc', '.editorconfig']);
also('xml', ['.plist', '.svg', '.entitlements']);

write('languages.json', { languages: languages.filter(l => l.id), grammars });
write('licenses/vscode.txt', fs.readFileSync(path.join(vscode, 'LICENSE.txt'), 'utf8'));
write('licenses/vscode-ThirdPartyNotices.txt', fs.readFileSync(path.join(vscode, 'ThirdPartyNotices.txt'), 'utf8'));

// --- notices for exactly what is included
const own = [];
for (const dir of fs.readdirSync(EXT).sort()) {
  const f = path.join(EXT, dir, 'cgmanifest.json');
  if (SKIP.test(dir) || !fs.existsSync(f) || !fs.existsSync(path.join(EXT, dir, 'syntaxes'))) continue;
  for (const r of read(f).registrations) {
    const g = r.component.git ?? r.component.other ?? {};
    const detail = [].concat(r.licenseDetail ?? []).join('\n').replace(/^[^\n]*,,[^\n]*$/m, ''); // one is mangled in VS Code's own list; its full text is in the file below
    own.push(`### ${g.name} (extensions/${dir})\n\n${g.repositoryUrl ?? g.downloadUrl ?? ''}\nLicence: ${r.license ?? 'see below'}\n${detail ? '\n' + detail + '\n' : ''}`);
  }
}
const fromTm = notice.filter(s => [...(s.match(/^Files:\s+(.*)$/m)?.[1] ?? '').matchAll(/([\w.+-]+)\.json/g)].some(m => used.has(m[1])));
const covered = new Set(fromTm.flatMap(s => [...s.match(/^Files:\s+(.*)$/m)[1].matchAll(/([\w.+-]+)\.json/g)].map(m => m[1])));
const rest = [...used].filter(n => !covered.has(n));
write('NOTICES-grammars.md', `## Grammars and language settings from microsoft/vscode

VS Code itself is MIT licensed (third_party/licenses/vscode.txt). These grammars were taken by VS Code from other projects.
The full text of their licences is in third_party/licenses/vscode-ThirdPartyNotices.txt:

${own.join('\n')}
## Grammars from tm-grammars

Collected by https://github.com/shikijs/textmate-grammars-themes (MIT, Pine Wu and Anthony Fu), used by Shiki.

${fromTm.join('\n\n---\n\n')}

### toml.json

https://github.com/textmate/toml.tmbundle

Permission to copy, use, modify, sell and distribute this software is granted. This software is provided "as is"
without express or implied warranty, and with no claim as to its suitability for any purpose.
`);
if (rest.join() !== 'toml') throw new Error('add notices for: ' + rest);
console.log(languages.length, 'languages', Object.keys(grammars).length, 'grammars');
