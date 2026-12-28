// Makes docs/screenshot.png from a made-up file: node test/screenshot.mjs
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { webkit } from 'playwright-core';
import { sandbox, repo, wait } from './lib.mjs';

const code = `import { readFile } from 'node:fs/promises';

/** A planet and the days it takes to go around its star. */
export interface Planet {
  name: string;
  period: number; // days
  moons?: string[];
}

const DAY = 24 * 60 * 60 * 1000;

export class Orbit {
  readonly #start = Date.UTC(2000, 0, 1);

  constructor(private planet: Planet) {
    if (planet.period <= 0) throw new RangeError(\`\${planet.name} has to move\`);
  }

  /** The angle in degrees, from 0 to 360. */
  angle(at = new Date()): number {
    const days = (at.getTime() - this.#start) / DAY;
    return ((days / this.planet.period) % 1) * 360;
  }
}

export async function load(file: string): Promise<Map<string, Orbit>> {
  const planets: Planet[] = JSON.parse(await readFile(file, 'utf8'));
  return new Map(planets.map(p => [p.name, new Orbit(p)]));
}
`;
const box = await sandbox();
await box.start();
const cwd = path.join(box.files, 'planets'), git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd });
box.write('planets/orbit.ts', code.replace("  moons?: string[];\n", '').replace('from 0 to 360', 'from the start').replace("at = new Date()", 'at: Date'));
git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'Start');
box.write('planets/orbit.ts', code);
const browser = await webkit.launch();
const page = await (await browser.newContext({ viewport: { width: 940, height: 616 }, deviceScaleFactor: 2 })).newPage();
await page.goto(box.url('planets/orbit.ts', { line: 20, col: 9 }));
await page.waitForSelector('.change-modified');
await wait(600);
await page.screenshot({ path: path.join(repo, 'docs/screenshot.png') });
await browser.close();
box.close();
