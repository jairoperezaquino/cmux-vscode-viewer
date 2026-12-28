# cmux-vscode-viewer

A VS Code style editor for [cmux](https://cmux.com). Cmd+click a path in the terminal, or double-click a file in the
Files sidebar, and it opens in its own cmux tab: VS Code's editor, theme, colours and shortcuts, without a sidebar,
activity bar or status bar.

![The editor in Dark Modern, with git markers](docs/screenshot.png)

- **Fast.** About 0.2 s from click to coloured text and 0.3 s until it can be edited, most of it cmux opening the tab.
  What you type before that is kept.
- **Yours.** Follows your VS Code or Cursor settings, theme and keybindings, the repo's `.vscode/settings.json` and
  `.editorconfig`.
- **Light.** One 40 MB program. No web server from VS Code, no extensions host, nothing downloaded later.
- **Stays in cmux.** It never opens another editor. Images, PDFs, files over 5 MB and files that are not UTF-8 go to
  cmux's own viewer, and so does everything else if something goes wrong.

## Install

Needs macOS 14 or later and cmux (made for 0.65).

```sh
brew tap jairoperezaquino/cmux-vscode-viewer https://github.com/jairoperezaquino/cmux-vscode-viewer
brew install jairoperezaquino/cmux-vscode-viewer/cmux-vscode-viewer
cmux-code setup
```

Use the full name: Homebrew does not load formulas from other people's taps until you trust them, and naming one in full
does that.

`setup` backs up `~/.config/cmux/cmux.json`, points cmux at the editor, checks the result with `cmux config validate`
and reloads it. Your comments and other settings stay. To go back:

```sh
cmux-code undo
brew uninstall cmux-vscode-viewer
```

`undo` only takes back what `setup` changed, so later edits of your own stay too.

## Shortcuts

VS Code's defaults for macOS work: Cmd+D, Option+Up/Down, Cmd+/, Cmd+F, Option+Cmd+F, Ctrl+G, Shift+Option+F and so on.
F1 opens the command palette.

| Keys | |
| --- | --- |
| Cmd+P | open a file of the repo; add `:12` for a line, or start with `@`, `>`, `%` or `:` |
| Cmd+Shift+F | search the repo |
| Cmd+Shift+O | symbols in this file |
| F12, Cmd+click | go to definition |
| Ctrl+-, Ctrl+Shift+- | back, forward |
| Option+F5, Shift+Option+F5 | next, previous git change |
| Option+Z | word wrap |
| Cmd+W | closes the tab, as everywhere in cmux |

cmux keeps some of these for itself unless told otherwise, and it can only give them up for *every* browser tab, not just
for this editor. In browser tabs that means Cmd+P no longer switches workspace, Cmd+Shift+F no longer finds in the
directory and Cmd+Shift+O no longer reopens the previous session. To leave those three with cmux:

```sh
cmux-code setup --keep-shortcuts
```

The same commands are then still in the F1 palette. Cmd+Shift+P stays cmux's own palette either way.

## Settings

By default the editor follows VS Code's user settings, or Cursor's if there are none. Pick with
`cmux-code setup --settings code|cursor|none|<folder>`. For things only this editor should do, put a `settings.json` or
`keybindings.json` in `~/.config/cmux-vscode-viewer/`. They are read each time a file opens.

What applies:

- `editor.*`, as far as the Monaco editor has the setting, also in `"[language]"` blocks
- `workbench.colorTheme` and the light and dark pair of `window.autoDetectColorScheme`: the themes that come with
  VS Code, and those of extensions installed in VS Code or Cursor; `workbench.colorCustomizations` and
  `editor.tokenColorCustomizations`
- `files.associations`, `files.eol`, `files.trimTrailingWhitespace`, `files.insertFinalNewline`,
  `files.trimFinalNewlines`, `files.autoSave`, `files.exclude`, `search.exclude`, `search.smartCase`,
  `scm.diffDecorations`
- `editor.formatOnSave`, for JSON
- keybindings with `when`, `args`, chords and `-command`, for commands that exist here

## Not here

There is no extension host, so nothing that comes from an extension: no language servers (errors, types, rename, real
completions), linters, formatters other than JSON, snippets, Emmet, Copilot or debugging. Completions are words from the
file. Symbols and go to definition work on the text with the languages' keywords, so they can miss things or offer more than
one place. There is no diff view, no find *and replace* across files, no find all references, and Cmd+P replaces the file in the tab
(unsaved changes are kept, Ctrl+- goes back). `window.zoomLevel` is not applied; use `editor.fontSize`.

## How fast

Median times from the click, in ms, for a Python file of 320 lines on an Apple silicon Mac. "Before" is the editor this one
replaced: the same Monaco with a Python launcher and helper.

| | Before | Now |
| --- | --- | --- |
| Visible tab: coloured text | 448 | 216 |
| Visible tab: can be edited | 448 | 291 |
| Hidden tab: can be edited | 345 | 182 |
| Work after each key, in 4,800 lines | 17 | 7 |

A visible tab takes cmux about 0.17 s to open before the page can start.

## How it works

`cmux-code` is one Go program. Run by cmux, it asks cmux for its tabs over cmux's socket, focuses or opens the right one and
exits. The page comes from a small helper, the same program, that starts on demand and listens on 127.0.0.1 only.
Files can be reached only with a random token that sits in a file only you can read, which the page swaps for a strict
cookie, plus a header other sites cannot send. The page's security policy allows its own scripts and nothing else.

The first screen is coloured with VS Code's TextMate engine and drawn before the editor itself has loaded; Monaco takes over in
the same place, and find, suggestions and the rest join after that. Edits save in place, so permissions, line endings and a BOM stay.
A file that changed on disk is never overwritten without asking. Unsaved changes survive closing the tab.

Files it keeps: `~/.local/state/cmux-vscode-viewer/` (token, logs, what `undo` needs). `cmux-code stop` stops the helper.

## Build and test

```sh
npm ci && npm run build && go build -o cmux-code .
npx playwright-core install webkit
npm test                  # real key presses in WebKit, the launcher against a stand-in for cmux, setup and undo
node test/timing.mjs      # opening a file
node test/typing.mjs 240  # typing and scrolling in about 4,800 lines
```

Needs Go 1.24 and Node 22 or later. `third_party/` is made by `tools/vendor.mjs` from microsoft/vscode.

## Licence

MIT, see [LICENSE](LICENSE). It contains Monaco, VS Code's themes and grammars, grammars collected for Shiki and more; see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Not affiliated with Microsoft or cmux.
