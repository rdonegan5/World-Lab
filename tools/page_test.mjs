// Runs the page self-test (docs/selftest.js) in headless Edge or Chrome and reports.
// Usage: node tools/page_test.mjs [browser path]
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const candidates = [process.argv[2], process.env.BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
const browser = candidates.find(p => existsSync(p));
if (!browser) { console.log('SKIP: no Chrome/Edge found'); process.exit(0); }

const port = 8790 + Math.floor(Math.random() * 100);
const profile = mkdtempSync(join(tmpdir(), 'worldsim-page-test-'));
const server = spawn(process.execPath, [fileURLToPath(new URL('serve.mjs', import.meta.url)), String(port)], { stdio: 'pipe' });
await new Promise(r => server.stdout.once('data', r));
try {
  const out = spawnSync(browser, ['--headless=new', '--no-sandbox', '--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--disable-dev-shm-usage', `--user-data-dir=${profile}`, '--window-size=1600,1000', '--virtual-time-budget=60000', '--dump-dom',
    `http://127.0.0.1:${port}/?preset=blank&selftest=1`], { encoding: 'utf8', timeout: 180000, maxBuffer: 64 << 20 });
  const m = (out.stdout || '').match(/<pre id="selftest">([\s\S]*?)<\/pre>/);
  if (!m) { console.error('FAIL: self-test did not report', (out.stdout || '').slice(0, 2000)); process.exitCode = 1; }
  else {
    const rep = JSON.parse(m[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&'));
    for (const r of rep.results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.info ? '  (' + r.info + ')' : ''}`);
    console.log(`\n${rep.passed} passed, ${rep.failed} failed`);
    if (rep.failed) process.exitCode = 1;
  }
} finally { server.kill(); rmSync(profile, { recursive: true, force: true }); }
