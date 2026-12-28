// Runs first and shows the visible part of the file, in colour, before Monaco has even been parsed.
// Then Monaco takes over in the same place.
import { createTokenizer } from './tokenizer.js';
import { editorOptions, metrics } from './settings.js';
import { drawFirst } from './first.js';

const boot = JSON.parse(document.getElementById('boot').textContent);
const root = document.documentElement;

// Keys pressed before the editor is there are not lost.
const early = [];
const hold = e => {
  if (e.metaKey || e.ctrlKey || e.key.length > 1 && !['Enter', 'Tab', 'Backspace'].includes(e.key)) return;
  early.push(e.key);
  e.preventDefault();
};

if (boot.error) {
  const p = document.createElement('p');
  p.className = 'message';
  p.textContent = boot.error;
  document.body.replaceChildren(p);
  root.dataset.ready = 'error';
} else {
  addEventListener('keydown', hold);
  if (boot.light && matchMedia('(prefers-color-scheme: light)').matches) boot.theme = boot.light;
  if (boot.light) {
    root.style.setProperty('--bg', boot.theme.colors['editor.background']);
    root.style.setProperty('--fg', boot.theme.colors['editor.foreground']);
  }
  // An unsaved draft is what the user will see, so it is also what to show first.
  const draft = JSON.parse(localStorage.getItem('draft:' + boot.path) || 'null');
  const options = editorOptions(boot);
  const tokenizer = boot.lang.scope ? await createTokenizer(boot, boot.theme).catch(e => (console.error(e), null)) : null;
  const shown = drawFirst(document.getElementById('first'), draft?.text ?? boot.text, { boot, tokenizer, ...metrics(options), options });
  root.dataset.first = Math.round(performance.now());
  await painted();
  const [{ start }] = await Promise.all([import('./editor.js'), stylesheet(document.getElementById('css').href)]);
  start({ boot, draft, shown, tokenizer, options, early: () => (removeEventListener('keydown', hold), early.splice(0)) });
}

function stylesheet(href) {
  return new Promise(done => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.onload = link.onerror = done;
    link.href = href;
    document.head.append(link);
  });
}

// After the browser has drawn a frame. Hidden tabs never draw, so do not wait for long.
function painted() {
  if (document.hidden) return;
  return new Promise(done => {
    requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = done; c.port2.postMessage(0); });
    setTimeout(done, 50);
  });
}
