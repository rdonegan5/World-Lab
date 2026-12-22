// Cylinder wake through the WASM build: speed (steps/s, CG iterations per solve) and the
// Strouhal number vs the Williamson fit. Usage: node tools/flowbench.mjs [N=200] [t=10] [Re=100]
import { readFileSync } from 'node:fs';
const { instance } = await WebAssembly.instantiate(readFileSync(new URL('../docs/worldsim_core.wasm', import.meta.url)), {});
const W = instance.exports;
const f64 = (p, n) => new Float64Array(W.memory.buffer, p, n);
const [N = 200, T = 10, Re = 100] = process.argv.slice(2).map(Number);
const Wd = 0.2, H = 0.1, D = 0.01, cx = 0.05, cy = 0.0503, nu = 15.89e-6, U = Re * nu / D;
const nx = N, ny = Math.round(N * H / Wd), dx = Wd / nx, dy = H / ny, n = nx * ny;
const h = W.ws_flow_new(nx, ny, dx, dy);
const solid = W.ws_alloc(n), st = W.ws_alloc(4), sa = W.ws_alloc(4);
const s = f64(solid, n);
for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) s[j * nx + i] = Math.hypot((i + 0.5) * dx - cx, (j + 0.5) * dy - cy) < D / 2 ? 1 : 0;
f64(st, 4).set([1, 2, 4, 4]); f64(sa, 4).set([U, 0, 0, 0]);
W.ws_flow_setup(h, solid, st, sa, nu, 0);
const vbuf = W.ws_alloc(n), pi = Math.floor((cx + 2 * D) / dx), pj = Math.floor(cy / dy);
const hist = [], t0 = performance.now();
for (let t = 0.02; t <= T + 1e-9; t += 0.02) {
  if (W.ws_flow_advance(h, t, 1e6) !== 1) { console.log('blew up at', t); break; }
  W.ws_flow_field(h, 1, vbuf); hist.push([W.ws_flow_get(h, 0), f64(vbuf, n)[pj * nx + pi]]);
}
const sec = (performance.now() - t0) / 1000, steps = W.ws_flow_get(h, 2);
const ups = []; const half = hist.slice(hist.length >> 1);
for (let k = 1; k < half.length; k++) { const [ta, va] = half[k - 1], [tb, vb] = half[k]; if (va < 0 && vb >= 0) ups.push(ta + (tb - ta) * (-va) / (vb - va)); }
const f = ups.length > 1 ? (ups.length - 1) / (ups.at(-1) - ups[0]) : NaN, St = f * D / U, ref = W.ws_strouhal(Re);
console.log(`grid ${nx}x${ny}, t=${T}s: ${steps} steps in ${sec.toFixed(1)} s (${(steps / sec).toFixed(0)} steps/s), CG ${(W.ws_flow_get(h, 3) / W.ws_flow_get(h, 4)).toFixed(1)} it/solve, dt ${W.ws_flow_get(h, 1).toExponential(2)}`);
console.log(`wake v amplitude ${Math.max(...half.map(x => Math.abs(x[1]))).toExponential(2)} m/s, ${ups.length} crossings, St ${St.toFixed(4)} vs ${ref.toFixed(4)} (${((St / ref - 1) * 100).toFixed(1)}%)`);
