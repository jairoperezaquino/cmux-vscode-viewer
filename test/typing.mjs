// Measures typing and scrolling: node test/typing.mjs [classes, 16 is about 320 lines]. BASE=<url with token> measures another build.
import { webkit } from 'playwright-core';
import { sandbox, samplePython, wait } from './lib.mjs';

const source = samplePython(+(process.argv[2] ?? 16));
const box = await sandbox();
if (!process.env.BASE) await box.start();
const file = box.write('typing.py', source);
const browser = await webkit.launch();
const page = await (await browser.newContext({ viewport: { width: 900, height: 700 } })).newPage();
await page.goto(process.env.BASE ? process.env.BASE + '&path=' + encodeURIComponent(file) + '&line=20' : box.url(file, { line: 20 }));
await page.waitForFunction(() => document.documentElement.dataset.ready);
await wait(1500);
const q = (list, p) => list.sort((a, b) => a - b)[Math.floor((list.length - 1) * p)].toFixed(1);
await page.evaluate(() => {
  window.took = [];
  addEventListener('keydown', () => { const t = performance.now(); const c = new MessageChannel(); c.port1.onmessage = () => took.push(performance.now() - t); requestAnimationFrame(() => c.port2.postMessage(0)); setTimeout(() => (window.busy ??= []).push(performance.now() - t)); }, true);
});
await page.keyboard.press('End'); await page.keyboard.press('Enter');
await page.evaluate(() => { took.length = busy.length = 0; });
for (const ch of 'value = compute(alpha, "text") + [1, 2]  ') { await page.keyboard.type(ch); await wait(25); }
const keys = await page.evaluate(() => busy.slice());
// Everything the page does in the second after one key, colouring the rest of the file again included.
const busy = [];
for (let i = 0; i < 5; i++) {
  await wait(1200);
  await page.evaluate(() => { window.total = 0; const c = new MessageChannel(); let last = 0; const end = performance.now() + 1100; c.port1.onmessage = () => { const n = performance.now(); if (last && n - last >= 2) total += n - last; last = n; if (n < end) c.port2.postMessage(0); }; c.port2.postMessage(0); });
  await page.keyboard.type('x');
  await wait(1150);
  busy.push(await page.evaluate(() => total));
}
await page.keyboard.press('Escape');
await page.mouse.move(400, 400);
await page.evaluate(() => { window.frames = []; let last = performance.now(); const f = t => { frames.push(performance.now() - last); last = performance.now(); if (frames.length < 400) requestAnimationFrame(f); }; requestAnimationFrame(f); });
for (let i = 0; i < 60; i++) { await page.mouse.wheel(0, 400); await wait(8); }
const frames = await page.evaluate(() => frames.slice(2));
console.log(`${source.split('\n').length} lines: work per key median ${q(keys, .5)} ms, 90% ${q(keys, .9)} ms, worst ${q(keys, 1)} ms; all work after a key ${q(busy, .5)} ms; scrolling: frame median ${q(frames, .5)} ms, 95% ${q(frames, .95)} ms, worst ${q(frames, 1)} ms`);
await browser.close();
box.close();
