// Runs every test. The two suites do not depend on each other, so they run side by side.
import { spawn } from 'node:child_process';
import { binary, repo } from './lib.mjs';

process.chdir(repo);
const env = { ...process.env, CMUX_CODE_BIN: binary() };
const run = (...cmd) => new Promise(done => {
  const p = spawn(cmd[0], cmd.slice(1), { env });
  let out = '';
  p.stdout.on('data', d => (out += d)); p.stderr.on('data', d => (out += d));
  p.on('exit', code => { console.log(`\n== ${cmd.join(' ')}\n${out}`); done(code); });
});
const codes = await Promise.all([run('go', 'vet', '.').then(() => run('go', 'test', '-count=1', '.')), run('node', '--test', '--test-reporter=spec', 'test/page.test.mjs')]);
process.exit(codes.some(Boolean) ? 1 : 0);
