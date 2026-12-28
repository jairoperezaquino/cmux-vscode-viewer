// Measures opening a file in headless WebKit: node test/timing.mjs [file] [runs]
import { webkit } from 'playwright-core';
import path from 'node:path';
import { sandbox, samplePython } from './lib.mjs';

const n = +(process.argv[3] ?? 14);
const box = await sandbox();
const file = process.argv[2] ? path.resolve(process.argv[2]) : box.write('sample.py', samplePython());
await box.start();
const browser = await webkit.launch();
const context = await browser.newContext({ viewport: { width: 900, height: 700 } });
const runs = [];
for (let i = 0; i < n; i++) {
  const page = await context.newPage();
  page.on('pageerror', e => console.log('pageerror', String(e.stack ?? e).slice(0, 600)));
  page.on('console', m => /error/.test(m.type()) && console.log('console', m.text().slice(0, 600)));
  await page.goto(box.url(file));
  await page.waitForFunction(() => document.documentElement.dataset.full, null, { timeout: 5000 }).catch(() => {});
  runs.push(await page.evaluate(() => {
    const d = document.documentElement.dataset, at = n => performance.getEntriesByName(n)[0]?.startTime;
    return { html: performance.getEntriesByType('navigation')[0].responseEnd, 'first lines': +d.first, 'first paint': at('first-contentful-paint'), editable: +d.ready, everything: +d.full };
  }));
  if (process.env.SHOT && i === n - 1) await page.screenshot({ path: process.env.SHOT });
  await page.close();
}
const median = k => runs.slice(3).map(r => r[k]).sort((a, b) => a - b)[(runs.length - 3) >> 1];
console.log(path.basename(file), 'median of', runs.length - 3, 'in ms after navigation:', Object.keys(runs[0]).map(k => `${k} ${Math.round(median(k))}`).join(', '));
await browser.close();
box.close();
