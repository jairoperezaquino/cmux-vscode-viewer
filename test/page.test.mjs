// Presses real keys in headless WebKit, the engine cmux uses. Run with: node --test test/page.test.mjs
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { webkit } from 'playwright-core';
import { sandbox, wait } from './lib.mjs';

let box, browser;
before(async () => {
  box = await sandbox();
  await box.start();
  browser = await webkit.launch();
});
after(async () => { await browser?.close(); box?.close(); });

// Each test has its own browser storage, so they can run side by side.
async function session() {
  const context = await browser.newContext({ viewport: { width: 900, height: 500 } });
  context.setDefaultTimeout(5000);
  const errors = [];
  const s = {
    context, errors, page: null,
    async open(file, where = {}) {
      const page = s.page = await context.newPage();
      page.on('pageerror', e => errors.push(String(e.stack ?? e)));
      page.on('console', m => m.type() === 'error' && !/status of 409/.test(m.text()) && errors.push(m.text()));
      await page.goto(box.url(file, where));
      await s.ready();
      return page;
    },
    async ready() {
      const { page } = s;
      try { await page.waitForFunction(() => document.documentElement.dataset.full || document.documentElement.dataset.ready === 'error', null, { timeout: 8000, polling: 20 }); }
      catch (e) {
        const state = await Promise.race([page.evaluate(() => JSON.stringify([document.readyState, { ...document.documentElement.dataset }, document.body?.innerText.slice(0, 200), performance.getEntriesByType('resource').map(r => [r.name.split('/').pop().slice(0, 30), Math.round(r.startTime), Math.round(r.responseEnd)])])), wait(1000).then(() => 'does not answer')]);
        assert.fail(`the page is not ready: ${state} ${errors.join('; ')}`);
      }
    },
    async press(...keys) { for (const k of keys) await s.page.keyboard.press(k); },
    type: t => s.page.keyboard.type(t),
    text: () => s.page.evaluate(() => [...document.querySelectorAll('#editor .view-lines .view-line')].sort((a, b) => parseInt(a.style.top) - parseInt(b.style.top)).map(e => e.innerText.replace(/\u00a0/g, ' ')).join('\n')),
    bar: () => s.page.evaluate(() => { const b = document.getElementById('bar'); return b.hidden ? '' : b.innerText; }),
    line: () => s.page.evaluate(() => +document.querySelector('.line-numbers.active-line-number')?.textContent),
    picks: () => s.page.evaluate(() => [...document.querySelectorAll('.quick-input-list .monaco-list-row')].map(r => r.getAttribute('aria-label') ?? r.innerText)),
    async close() { await context.close(); assert.deepEqual(errors, [], 'no errors on the page'); },
  };
  return s;
}
async function until(check, what, ms = 4000) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try { last = await check(); if (last) return last; } catch (e) { last = e; }
    if (Date.now() > end) assert.fail(`${what} (last: ${JSON.stringify(last instanceof Error ? last.message : last)})`);
    await wait(20);
  }
}
const disk = (file, want) => until(() => box.read(file, 'latin1') === want || (assert.equal(box.read(file, 'latin1'), want), 0), `${file} on disk`);
const it2 = (name, body) => it(name, async () => { const s = await session(); try { await body(s); } finally { await s.close(); } });

describe('page', { concurrency: 6 }, () => {
  it2('several cursors, dirty mark, saving in place with permissions kept', async s => {
    const p = box.write('t.py', 'foo = 1\nbar = foo\nbaz = foo\n', 0o640), inode = fs.statSync(p).ino;
    const page = await s.open('t.py', { line: 1 });
    assert.equal(await page.title(), 't.py');
    await s.press('Meta+d', 'Meta+d', 'Meta+d');
    await s.type('qux');
    assert.equal(await page.title(), '● t.py');
    await s.press('Meta+s');
    await disk('t.py', 'qux = 1\nbar = qux\nbaz = qux\n');
    assert.equal(fs.statSync(p).mode & 0o777, 0o640);
    assert.equal(fs.statSync(p).ino, inode);
    await until(async () => await page.title() === 't.py', 'clean title');
    await s.press('Escape', 'Escape', 'Meta+/', 'Meta+s'); // the first may only close the suggestions
    await disk('t.py', '# qux = 1\nbar = qux\nbaz = qux\n');
  });

  it2('moving, copying and deleting lines', async s => {
    box.write('lines.txt', 'a\nb\nc\n');
    await s.open('lines.txt', { line: 1 });
    await s.press('Alt+ArrowDown', 'Shift+Alt+ArrowDown', 'Meta+s');
    await disk('lines.txt', 'b\na\na\nc\n');
    await s.press('Meta+Shift+k', 'Meta+s');
    await disk('lines.txt', 'b\na\nc\n');
  });

  it2('CRLF, BOM and a missing last newline are kept', async s => {
    box.write('crlf.txt', 'a\r\nb\r\n'); box.write('bom.yaml', '\ufeffx: 1\n'); box.write('open.txt', 'a\nb');
    await s.open('crlf.txt', { line: 1 }); await s.type('z\n'); await s.press('Meta+s'); await disk('crlf.txt', 'z\r\na\r\nb\r\n');
    await s.open('bom.yaml', { line: 1 }); await s.press('End'); await s.type('2'); await s.press('Meta+s'); await disk('bom.yaml', '\xef\xbb\xbfx: 12\n');
    await s.open('open.txt', { line: 1 }); await s.type('z'); await s.press('Meta+s'); await disk('open.txt', 'za\nb');
  });

  it2('changes on disk show up, with undo and the cursor kept', async s => {
    box.write('live.txt', 'one\ntwo\nthree\n');
    await s.open('live.txt', { line: 3 });
    box.write('live.txt', 'zero\none\ntwo\nthree\n');
    await until(async () => (await s.text()).startsWith('zero\none'), 'the new text');
    assert.equal(await s.line(), 4);
    assert.equal(await s.page.title(), 'live.txt');
  });

  it2('a conflicting change is not overwritten without asking', async s => {
    box.write('c.txt', 'mine\n');
    await s.open('c.txt', { line: 1 });
    await s.type('my ');
    box.write('c.txt', 'theirs\n');
    await s.press('Meta+s');
    await until(async () => (await s.bar()).includes('changed on disk'), 'the question');
    assert.equal(box.read('c.txt'), 'theirs\n');
    await s.page.click('text=Overwrite');
    await disk('c.txt', 'my mine\n');
    await s.type('2');
    box.write('c.txt', 'theirs again\n');
    await s.press('Meta+s');
    await s.page.click('text=Use version on disk');
    await until(async () => (await s.text()).startsWith('theirs again'), 'the version on disk');
    assert.equal(await s.page.title(), 'c.txt');
  });

  it2('unsaved changes come back after the tab is closed', async s => {
    box.write('d.txt', 'text\n');
    let page = await s.open('d.txt', { line: 1 });
    await s.type('draft ');
    await page.close({ runBeforeUnload: false });
    page = await s.open('d.txt');
    assert.match(await s.text(), /^draft text/);
    assert.equal(await page.title(), '● d.txt');
    assert.equal(await s.bar(), '');
    await s.press('Meta+s');
    await disk('d.txt', 'draft text\n');
    await s.type('more ');
    await wait(400);
    await page.close();
    box.write('d.txt', 'changed meanwhile\n');
    page = await s.open('d.txt');
    assert.match(await s.bar(), /Restored unsaved changes/);
    await s.press('Meta+s');
    await until(async () => (await s.bar()).includes('changed on disk'), 'the question');
    assert.equal(box.read('d.txt'), 'changed meanwhile\n');
  });

  it2('jumping to a line, on opening and later', async s => {
    box.write('long.txt', Array.from({ length: 500 }, (_, i) => 'line ' + (i + 1)).join('\n'));
    const page = await s.open('long.txt', { line: 300, col: 3 });
    assert.equal(await s.line(), 300);
    await page.evaluate(() => { document.documentElement.dataset.go = '42:2'; });
    await until(async () => await s.line() === 42, 'line 42');
    await s.type('X'); await s.press('Meta+s');
    await until(() => box.read('long.txt').split('\n')[41] === 'lXine 42', 'the edit at 42:2');
  });

  it2('files that are not text say so', async s => {
    box.write('latin.txt', Buffer.from('caf\xe9\n', 'latin1'));
    await s.open('latin.txt');
    assert.match(await s.page.innerText('body'), /not UTF-8/i);
    s.errors.length = 0;
  });

  it2('the first coloured view lines up with the editor', async s => {
    for (const line of [3, 24, 25, 200]) {
    box.write('first.py', 'def f(a, b):\n    """doc"""\n    return a + b  # sum\n\n\nclass A:\n\tx = 1\n' + '    y = "z"  # w\n'.repeat(300));
    await s.context.unrouteAll();
    let release;
    const held = new Promise(r => (release = r));
    await s.context.route('**/a/editor-*.js', async r => { await held; r.continue(); });
    const page = await s.context.newPage(); s.page = page;
    await page.goto(box.url('first.py', { line }), { waitUntil: 'commit' });
    await page.waitForFunction(() => document.documentElement.dataset.first, null, { polling: 20 });
    const spots = sel => page.evaluate(sel => [...document.querySelectorAll(sel)].flatMap(l => {
      const w = document.createTreeWalker(l, 4), out = [];
      while (w.nextNode()) { const t = w.currentNode, r = document.createRange(); r.selectNodeContents(t); const b = r.getBoundingClientRect();
        for (const word of t.data.matchAll(/\w+/g)) { r.setStart(t, word.index); r.setEnd(t, word.index + word[0].length); const b = r.getBoundingClientRect(); out.push([word[0], Math.round(b.left * 2) / 2, Math.round(b.top), getComputedStyle(t.parentElement).color]); } }
      return out;
    }).filter(w => w[2] > 60 && w[2] < 440).sort((a, b) => a[2] - b[2] || a[1] - b[1]), sel);
    const early = await spots('#first');
    release();
    await s.ready();
    const late = await spots('#editor .view-line, #editor .line-numbers');
    assert.ok(early.length > 10);
    assert.deepEqual(early.map(x => [x[0], x[3]]), late.map(x => [x[0], x[3]]));
    early.forEach((e, i) => assert.ok(Math.abs(e[1] - late[i][1]) <= 1 && Math.abs(e[2] - late[i][2]) <= 1, `${e} and ${late[i]}`));
    await page.close();
    }
  });

  it2('saved font widths are used, and measured again when the font has changed', async s => {
    box.write('font.txt', 'x'.repeat(50) + '\n');
    const x = async change => {
      const page = await s.open('font.txt', { line: 1 });
      await s.press('End');
      const at = await page.evaluate(() => document.querySelector('.cursors-layer .cursor').getBoundingClientRect().left - document.querySelector('.view-line').getBoundingClientRect().left);
      await page.evaluate(change => { const all = JSON.parse(localStorage.getItem('fonts')); for (const f of Object.values(all)) { f.info.spaceWidth = f.info.typicalHalfwidthCharacterWidth = 30; if (change === 'other') f.widths = '1,1,1,1,1'; } if (change) localStorage.setItem('fonts', JSON.stringify(all)); }, change);
      const saved = await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('fonts')))[0].info.spaceWidth);
      await page.close();
      return [Math.round(at), Math.round(saved)];
    };
    const [at] = await x('other'); // first opening: measured, then spoiled as if the font were another one
    assert.ok(at > 300 && at < 500, `${at}`);
    const [again, saved] = await x('');
    assert.equal(again, at); assert.ok(saved < 20, 'measured again'); // not the 30 from above
    await x('same');
    assert.equal((await x(''))[1], 30, 'used without measuring');
  });

  it2('everything loads even if no frame is drawn', async s => {
    await s.context.addInitScript(() => { window.requestAnimationFrame = () => 0; });
    box.write('noframe.txt', 'a\n');
    await s.open('noframe.txt');
  });

  it2('keys typed before the editor is there are not lost', async s => {
    box.write('early.txt', 'end\n');
    await s.context.route('**/a/editor-*.js', async r => { await wait(400); r.continue(); });
    const page = await s.context.newPage(); s.page = page;
    await page.goto(box.url('early.txt', { line: 1 }), { waitUntil: 'commit' });
    await page.waitForFunction(() => document.documentElement.dataset.first, null, { polling: 20 });
    await s.type('ab'); await s.press('Backspace'); await s.type('c\nd ');
    await s.ready();
    await s.press('Meta+s');
    await disk('early.txt', 'ac\nd end\n');
  });

  it2('find, replace, palette, symbols and lines', async s => {
    box.write('sym.py', 'import os\n\nclass Shape:\n    """class Fake:"""\n    def area(self):\n        pass\n\ndef main():\n    pass\n');
    const page = await s.open('sym.py', { line: 1 });
    await s.press('Meta+f'); await page.waitForSelector('.find-widget.visible'); await s.type('def'); await until(async () => await s.line() === 5, 'the first match'); await s.press('Escape');
    await s.press('Meta+Shift+o');
    const list = await until(async () => { const l = await s.picks(); return l.length > 2 && l; }, 'symbols');
    assert.deepEqual(list.map(x => /Shape|area|main|Fake/.exec(x)?.[0]).filter(Boolean), ['Shape', 'area', 'main']);
    await s.type('main'); await until(async () => (await s.picks())[0]?.includes('main'), 'main first'); await s.press('Enter');
    await until(async () => await s.line() === 8, 'line 8');
    await s.press('Control+g'); await page.waitForSelector('.quick-input-widget:not([style*="display: none"])'); await s.type('3'); await until(async () => (await s.picks())[0]?.includes('3'), 'line 3 offered'); await s.press('Enter');
    await until(async () => await s.line() === 3, 'line 3');
    await s.press('F1'); await s.type('toggle word wrap'); await until(async () => (await s.picks())[0]?.includes('Word Wrap'), 'the command');
    await s.press('Escape');
  });

  it2('word suggestions and bracket closing', async s => {
    box.write('w.js', 'const elephant = 1;\n\n');
    const page = await s.open('w.js', { line: 2 });
    await s.type('ele'); await page.waitForSelector('.suggest-widget.visible .monaco-list-row.focused'); await s.press('Tab');
    await s.type('.map(['); await s.press('Meta+s');
    await disk('w.js', 'const elephant = 1;\nelephant.map([])\n');
  });

  it2('colours match the theme, also inside other languages and after edits', async s => {
    box.write('m.md', '# Title\n\n```js\nconst a = 1;\n```\n\n');
    const page = await s.open('m.md', { line: 7 });
    const colour = word => page.evaluate(w => { const e = [...document.querySelectorAll('#editor .view-line span span')].find(x => x.textContent.trim() === w); return e && getComputedStyle(e).color; }, word);
    assert.equal(await colour('const'), 'rgb(86, 156, 214)');
    await s.type('```python\nreturn\n');
    await until(async () => await colour('return') === 'rgb(197, 134, 192)', 'Python colours in a new block');
  });

  it2('JSON is formatted and JSONC has no false errors', async s => {
    box.write('a.jsonc', '{"a":1,// one\n"b":[1,2,{}],\n/* two */\n"c":{"d":[]},}\n');
    await s.open('a.jsonc', { line: 1 });
    await s.press('Shift+Alt+f');
    await until(async () => (await s.text()).split('\n').length > 10, 'the new layout');
    await s.press('Meta+s');
    await disk('a.jsonc', '{\n    "a": 1, // one\n    "b": [\n        1,\n        2,\n        {}\n    ],\n    /* two */\n    "c": {\n        "d": []\n    },\n}\n');
    assert.equal(await s.page.locator('.squiggly-error').count(), 0);
  });
});

describe('VS Code compatibility', { concurrency: 6 }, () => {
  before(() => {
    const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: path.join(box.files, 'repo') });
    box.write('repo/src/app.py', 'from util import helper\n\nhelper(1)\none\ntwo\nthree\n'); box.write('repo/src/util.py', '# helper is here\n\ndef helper(x):\n    return x\n');
    box.write('repo/docs/readme.md', '# Needle\n'); box.write('repo/ignored/x.py', 'needle\n'); box.write('repo/.gitignore', 'ignored\n');
    git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'x');
  });

  it2('Cmd+P opens a file of the repo in the same tab, and Ctrl+- goes back', async s => {
    const page = await s.open('repo/src/app.py', { line: 3 });
    await s.type('x');
    await s.press('Meta+p');
    await s.type('util:3');
    await until(async () => (await s.picks())[0]?.startsWith('util.py'), 'util.py first');
    await s.press('Enter');
    await until(async () => await page.title() === 'util.py', 'the other file');
    await s.ready();
    assert.equal(await s.line(), 3);
    assert.match(await s.bar(), /unsaved changes in app\.py are kept/);
    await s.press('Control+-');
    await until(async () => await page.title() === '● app.py', 'back again');
    await s.ready();
    assert.equal(await s.line(), 3);
    await s.press('Meta+z');
    await s.press('Meta+p'); // the list starts with recent files
    await until(async () => (await s.picks())[0]?.startsWith('util.py'), 'recent files');
    await s.type('needle'); await wait(200);
    assert.deepEqual((await s.picks()).filter(x => x.includes('ignored')), []);
  });

  it2('Cmd+Shift+F searches the repo without ignored files', async s => {
    const page = await s.open('repo/src/app.py');
    await s.press('Meta+Shift+f'); await s.type('needle');
    await until(async () => (await s.picks()).some(x => x.includes('Needle')), 'a result');
    assert.equal((await s.picks()).filter(x => /needle/i.test(x)).length, 1);
    await s.press('Enter');
    await until(async () => await page.title() === 'readme.md', 'the file');
  });

  it2('F12 finds a definition in this file and in another one', async s => {
    const page = await s.open('repo/src/app.py', { line: 3, col: 2 });
    await s.press('F12');
    await until(async () => await page.title() === 'util.py', 'the other file');
    await s.ready();
    assert.equal(await s.line(), 3);
  });

  it2('git markers in the gutter', async s => {
    box.write('repo/src/marks.txt', 'one\ntwo\nthree\nfour\n');
    execFileSync('git', ['add', 'src/marks.txt'], { cwd: path.join(box.files, 'repo') });
    const page = await s.open('repo/src/marks.txt', { line: 2 });
    await s.press('End'); await s.type('!\nnew');
    await page.waitForSelector('.change-modified');
    await s.press('Meta+ArrowDown'); await s.type('added\n');
    await page.waitForSelector('.change-added');
    await s.press('Meta+s');
    await until(async () => await page.locator('.change').count() === 3, 'markers after saving');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.change-added')).borderLeftColor), 'rgb(46, 160, 67)');
  });

  it2('.editorconfig and .vscode/settings.json apply', async s => {
    fs.mkdirSync(path.join(box.files, 'other/.git'), { recursive: true });
    box.write('other/.editorconfig', 'root = true\n[*.txt]\nindent_style = tab\ntrim_trailing_whitespace = true\ninsert_final_newline = true\n');
    box.write('other/.vscode/settings.json', '{ "editor.lineNumbers": "off", /* yes */ "[plaintext]": { "editor.rulers": [40] }, }');
    box.write('other/ec.txt', 'a  \nb');
    const page = await s.open('other/ec.txt', { line: 1 });
    assert.equal(await page.locator('.view-ruler, .view-rulers > div').count(), 1);
    assert.equal(await page.locator('.line-numbers').count(), 0);
    await s.press('Tab', 'Meta+s');
    await disk('other/ec.txt', '\ta\nb\n');
  });
});

describe('the user\'s own VS Code settings', () => {
  it2('theme, settings and keybindings', async s => {
    const user = path.join(box.home, 'Library/Application Support/Code/User');
    fs.mkdirSync(user, { recursive: true });
    fs.writeFileSync(path.join(user, 'settings.json'), '{ "workbench.colorTheme": "Light Modern", "editor.fontSize": 16, "editor.minimap.enabled": false, "files.autoSave": "afterDelay", "files.autoSaveDelay": 100 }');
    fs.writeFileSync(path.join(user, 'keybindings.json'), `[ // mine
      { "key": "cmd+k cmd+d", "command": "editor.action.deleteLines", "when": "editorTextFocus" },
      { "key": "ctrl+alt+u", "command": "editor.action.transformToUppercase" },
      { "key": "cmd+d", "command": "-editor.action.addSelectionToNextFindMatch" },
      { "key": "cmd+d", "command": "editor.action.copyLinesDownAction", "when": "resourceLangId == python" },
      { "key": "cmd+l", "command": "not.a.command" },
      { "key": "alt+x", "command": "runCommands", "args": { "commands": ["cursorHome", { "command": "type", "args": { "text": "> " } }] } } ]`);
    try {
      box.write('k.txt', 'abc\nabc\nlast\n');
      const page = await s.open('k.txt', { line: 1 });
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.monaco-editor-background')).backgroundColor), 'rgb(255, 255, 255)');
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.view-lines')).fontSize), '16px');
      assert.equal(await page.locator('.minimap canvas').first().isVisible().catch(() => false), false);
      await s.press('Shift+End', 'Control+Alt+u');
      await disk('k.txt', 'ABC\nabc\nlast\n'); // saved by itself
      await s.press('Meta+k', 'Meta+d', 'Meta+d', 'Alt+x');
      await disk('k.txt', '> abc\nlast\n');
    } finally { fs.rmSync(user, { recursive: true }); }
  });
});
