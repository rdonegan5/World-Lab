// Runs the page self-test (docs/selftest.js) in headless Edge or Chrome and reports.
// Usage: node tools/page_test.mjs [browser path]
// The page runs in real time (not Chrome's virtual time): long solves go to a Web Worker, and
// virtual time would race ahead while the page waits for it. The result is read over the
// DevTools protocol once docs/selftest.js has written it into <pre id="selftest">.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const candidates = [process.argv[2], process.env.BROWSER,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
const browser = candidates.find(p => existsSync(p));
if (!browser) { console.log('SKIP: no Chrome/Edge found'); process.exit(0); }

const sleep = ms => new Promise(r => setTimeout(r, ms));
const port = 8790 + Math.floor(Math.random() * 100);
const profile = mkdtempSync(join(tmpdir(), 'worldsim-page-test-'));
const server = spawn(process.execPath, [fileURLToPath(new URL('serve.mjs', import.meta.url)), String(port)], { stdio: 'pipe' });
await new Promise(r => server.stdout.once('data', r));
let proc = null;
try {
  proc = spawn(browser, ['--headless=new', '--no-sandbox', '--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--disable-dev-shm-usage', `--user-data-dir=${profile}`,
    '--window-size=1600,1000', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', `http://127.0.0.1:${port}/?preset=blank&selftest=1`], { stdio: 'ignore' });
  // the browser writes its DevTools port into the profile folder
  const portFile = join(profile, 'DevToolsActivePort');
  let dt = 0;
  for (let k = 0; k < 200 && !dt; k++) { await sleep(100); if (existsSync(portFile)) dt = +readFileSync(portFile, 'utf8').split('\n')[0] || 0; }
  if (!dt) throw new Error('the browser did not open its DevTools port');
  let target = null;
  for (let k = 0; k < 100 && !target; k++) { await sleep(100); try { target = (await (await fetch(`http://127.0.0.1:${dt}/json/list`)).json()).find(t => t.type === 'page' && /selftest=1/.test(t.url)); } catch { /* not up yet */ } }
  if (!target) throw new Error('the self-test page did not open');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0; const waiting = new Map();
  ws.onmessage = e => { const m = JSON.parse(e.data); if (waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); } };
  const evaluate = expression => new Promise(res => { const id = ++seq; waiting.set(id, res); ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } })); });
  const t0 = Date.now(), limit = 600000;
  let text = '';
  while (!text && Date.now() - t0 < limit) {
    await sleep(500);
    const r = await evaluate(`(document.getElementById('selftest') || {}).textContent || (document.body && /WorldSim failed to start/.test(document.body.textContent) ? 'START:' + document.body.textContent.slice(0, 2000) : '')`);
    text = (r.result && r.result.result && r.result.result.value) || '';
  }
  ws.close();
  if (!text) { console.error(`FAIL: self-test did not report within ${limit / 1000} s`); process.exitCode = 1; }
  else if (text.startsWith('START:')) { console.error('FAIL: ' + text.slice(6)); process.exitCode = 1; }
  else {
    const rep = JSON.parse(text);
    for (const r of rep.results) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.info ? '  (' + r.info + ')' : ''}`);
    console.log(`\n${rep.passed} passed, ${rep.failed} failed (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
    if (rep.failed) process.exitCode = 1;
  }
} finally {
  if (proc) proc.kill();
  server.kill();
  await sleep(500);
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* the browser may still hold it briefly */ }
}
