// Step-1 spike, WASM side: same workloads as the native spike, plus a cross-check
// of the Rust solver and Rust analytic series against the Heat Transfer JS core.
// Usage: node tools/wasm_check.mjs <path to worldsim_core.wasm> [path to Heat Transfer physics.js]
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';

const wasmPath = process.argv[2] ?? 'core/target/wasm32-unknown-unknown/release/worldsim_core.wasm';
const physPath = process.argv[3];
const { instance } = await WebAssembly.instantiate(readFileSync(wasmPath), {});
const w = instance.exports;
const f64 = (ptr, n) => new Float64Array(w.memory.buffer, ptr, n);

const out = [];
const log = s => { out.push(s); console.log(s); };

log('# WorldSim spike results (WASM in Node ' + process.version + ')\n');

// ---- cross-check with the Heat Transfer JS core ----
if (physPath) {
  const PH = createRequire(import.meta.url)(physPath).PH;
  log('### Cross-check vs Heat Transfer JS core (physics.js)\n');
  log('| check | max abs difference |');
  log('|---|---|');
  let d = 0;
  for (let x = -3; x <= 3; x += 0.01) d = Math.max(d, Math.abs(w.ws_erf(x) - PH.erf(x)));
  log(`| erf, Rust port vs PH.erf on [-3,3] | ${d.toExponential(2)} |`);
  for (const bi of [0.5, 1, 10]) {
    const ls = PH.lambdas('wall', bi, 12);
    let ds = 0;
    for (let xi = 0; xi <= 1; xi += 0.05) ds = Math.max(ds, Math.abs(w.ws_wall_series(xi, bi, 0.2) - PH.thetaSeries('wall', bi, 0.2, xi, ls)));
    // Rust FV solver (WASM) vs JS exact series at the cell centres
    const n = 160, p = w.ws_alloc(n);
    w.ws_case(4, n, bi, 3, 1e-10, p);
    const y = f64(p, n);
    let dn = 0;
    for (let i = 0; i < n; i++) dn = Math.max(dn, Math.abs(y[i] - PH.thetaSeries('wall', bi, 0.2, (i + 0.5) / n, ls)));
    w.ws_free(p, n);
    log(`| plane wall Bi=${bi}, Fo=0.2: Rust series vs PH.thetaSeries | ${ds.toExponential(2)} |`);
    log(`| plane wall Bi=${bi}, Fo=0.2: WASM solver N=160 vs PH.thetaSeries | ${dn.toExponential(2)} |`);
  }
  log('');
}

// ---- validation cases in WASM (same numbers as native expected) ----
log('### Validation cases in WASM (SDIRK3 adaptive)\n');
log('| case | N | tol | max error | steps |');
log('|---|---|---|---|---|');
const names = ['1D slab fixed', '1D slab sine', '2D plate', 'semi-infinite', 'wall conv Bi=1', '2D steady sine'];
for (const [id, n, tol] of [[0, 160, 1e-10], [2, 40, 1e-8], [3, 320, 1e-10], [4, 160, 1e-10], [5, 160, 0]]) {
  const e = w.ws_case(id, n, 1, 3, tol, 0);
  log(`| ${names[id]} | ${n} | ${tol} | ${e.toExponential(3)} | ${w.ws_last(0)} |`);
}

// ---- timing ----
log('\n### Timing (WASM)\n');
log('| workload | ms | steps | CG iters | checksum |');
log('|---|---|---|---|---|');
for (const [n, tol] of [[128, 1e-6], [256, 1e-6]]) {
  const t0 = performance.now(); const s = w.ws_bench_adaptive(n, tol); const ms = performance.now() - t0;
  log(`| plate ${n}² SDIRK3 adaptive tol ${tol} | ${ms.toFixed(1)} | ${w.ws_last(0)} | ${w.ws_last(2)} | ${s.toFixed(6)} |`);
}
{
  const t0 = performance.now(); const s = w.ws_bench_fixed(256, 100); const ms = performance.now() - t0;
  log(`| plate 256² BE 100 fixed steps | ${ms.toFixed(1)} | ${w.ws_last(0)} | ${w.ws_last(2)} | ${s.toFixed(6)} |`);
}
