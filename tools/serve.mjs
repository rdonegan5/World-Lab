// Minimal static server for docs/ (the page fetches the .wasm, so file:// won't do).
// Usage: node tools/serve.mjs [port] [--open]
//   --open: also open WorldSim in an Edge/Chrome app window (default browser otherwise).
//           If WorldSim is already being served on that port, just open another window.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../docs/', import.meta.url));
const args = process.argv.slice(2);
const open = args.includes('--open');
const port = +(args.find(a => /^\d+$/.test(a)) || 8080);
const url = `http://127.0.0.1:${port}/`;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

function openWindow() {
  const pf = process.env.PROGRAMFILES || 'C:/Program Files', pf86 = process.env['PROGRAMFILES(X86)'] || 'C:/Program Files (x86)', local = process.env.LOCALAPPDATA || '';
  const app = [join(pf86, 'Microsoft/Edge/Application/msedge.exe'), join(pf, 'Microsoft/Edge/Application/msedge.exe'),
    join(pf, 'Google/Chrome/Application/chrome.exe'), join(pf86, 'Google/Chrome/Application/chrome.exe'), join(local, 'Google/Chrome/Application/chrome.exe')].find(p => existsSync(p));
  const [cmd, argv] = app ? [app, [`--app=${url}`, '--window-size=1600,1000']]
    : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]];
  spawn(cmd, argv, { detached: true, stdio: 'ignore' }).unref();
}

const server = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^([/\\])+/, '');
  const file = join(root, path || 'index.html');
  if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
  try {
    const body = await readFile(file.endsWith('\\') || file.endsWith('/') ? join(file, 'index.html') : file);
    // no-cache: a rebuilt .wasm or edited page shows on the next reload
    res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' }).end(body);
  } catch { res.writeHead(404).end('not found'); }
});
server.on('error', async e => {
  if (e.code !== 'EADDRINUSE') throw e;
  // something already listens there: if it is WorldSim, reuse it
  const ok = await fetch(url).then(r => r.text()).then(t => t.includes('WorldSim'), () => false);
  if (ok && open) { console.log(`WorldSim is already running at ${url}: opening a window.`); openWindow(); process.exit(0); }
  console.error(ok ? `WorldSim is already running at ${url}` : `Port ${port} is taken by another program. Try: node tools/serve.mjs <other port> --open`);
  process.exit(ok ? 0 : 1);
});
server.listen(port, '127.0.0.1', () => {
  console.log(url);
  if (open) { console.log('WorldSim is open in its own window. Keep this window open while you use it; close it to stop WorldSim.'); openWindow(); }
});
