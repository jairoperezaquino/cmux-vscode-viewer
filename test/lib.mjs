// Shared by the tests: builds the program once, and runs it on its own port with its own home folder.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export const repo = path.resolve(import.meta.dirname, '..');
export const wait = ms => new Promise(r => setTimeout(r, ms));

export function binary() {
  if (process.env.CMUX_CODE_BIN) return process.env.CMUX_CODE_BIN;
  const bin = path.join(os.tmpdir(), 'cmux-code-test-' + process.getuid(), 'cmux-code');
  execFileSync('go', ['build', '-ldflags', '-X main.version=test', '-o', bin, '.'], { cwd: repo, stdio: 'inherit' });
  return bin;
}

const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });

export async function sandbox(bin = binary()) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cmux-code-')));
  const home = path.join(dir, 'home'), files = path.join(dir, 'files');
  fs.mkdirSync(home); fs.mkdirSync(files);
  const port = await freePort();
  const env = { HOME: home, PATH: process.env.PATH, TMPDIR: os.tmpdir(), CMUX_CODE_PORT: String(port) };
  const box = {
    dir, home, files, port, env, bin, base: `http://127.0.0.1:${port}/`, helper: null,
    async start() {
      box.helper = spawn(bin, ['serve'], { env, stdio: 'inherit' });
      for (let i = 0; i < 300; i++) {
        try { await fetch(box.base); break; } catch { await wait(10); }
      }
      box.token = fs.readFileSync(path.join(home, '.local/state/cmux-vscode-viewer/token'), 'utf8').trim();
    },
    async stopHelper() { box.helper.kill(); await new Promise(r => box.helper.once('exit', r)); },
    url: (file, extra = {}) => box.base + 'open?' + new URLSearchParams({ t: box.token, path: path.resolve(files, file), ...extra }),
    write(file, content, mode) {
      const p = path.resolve(files, file);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, content);
      if (mode) fs.chmodSync(p, mode);
      return p;
    },
    read: (file, enc = 'utf8') => fs.readFileSync(path.resolve(files, file), enc),
    close() { box.helper?.kill(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
  return box;
}

// An ordinary Python file of about 320 lines, for the measurements.
export function samplePython(classes = 16) {
  let out = '"""A small inventory, for measuring."""\nfrom __future__ import annotations\n\nimport json\nfrom dataclasses import dataclass, field\n\n';
  for (let i = 1; i <= classes; i++) out += `
@dataclass
class Shelf${i}:
    """Shelf number ${i}. Keeps what is on it and what it weighs."""
    name: str = "shelf-${i}"
    items: dict[str, float] = field(default_factory=dict)

    def add(self, item: str, weight: float = ${i}.5) -> None:
        if item in self.items:  # already here
            raise ValueError(f"{item!r} is already on {self.name}")
        self.items[item] = weight

    def total(self, *, factor=1.0):
        return sum(w * factor for w in self.items.values())

    def dump(self) -> str:
        return json.dumps({"name": self.name, "items": self.items}, indent=2)

`;
  return out;
}
