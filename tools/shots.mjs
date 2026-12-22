// Screenshots of the page in headless Edge/Chrome into shots/.
// Usage: node tools/shots.mjs name=query [name=query ...]   e.g. cantilever="preset=cantilever"
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const browser = [process.env.BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find(p => existsSync(p));
if (!browser) { console.log('SKIP: no Chrome/Edge found'); process.exit(0); }
const jobs = process.argv.slice(2).map(a => { const i = a.indexOf('='); return [a.slice(0, i), a.slice(i + 1)]; });
const port = 8890 + Math.floor(Math.random() * 100);
const server = spawn(process.execPath, [fileURLToPath(new URL('serve.mjs', import.meta.url)), String(port)], { stdio: 'pipe' });
await new Promise(r => server.stdout.once('data', r));
// the browser can't always write into the project folder or paths with spaces: go via the temp folder
const tmp = join(tmpdir(), 'wsshots'); mkdirSync(tmp, { recursive: true });
const outDir = fileURLToPath(new URL('../shots/', import.meta.url)); mkdirSync(outDir, { recursive: true });
try {
  for (const [name, query] of jobs) {
    const file = join(tmp, name + '.png');
    spawnSync(browser, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--window-size=1600,1000', '--virtual-time-budget=8000',
      `--screenshot=${file}`, `http://127.0.0.1:${port}/?${query}`], { timeout: 120000 });
    if (existsSync(file)) { copyFileSync(file, join(outDir, name + '.png')); console.log('shot', name); } else console.log('FAILED', name);
  }
} finally { server.kill(); }
