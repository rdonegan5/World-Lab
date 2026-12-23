// Node test of the WASM build: validation cases, the live-simulation API used by the
// page, and (when the Heat Transfer project is present) a cross-check with its JS core.
// Run: node --test tests/   (after sh build.sh)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const wasm = new URL('../docs/worldsim_core.wasm', import.meta.url);
const { instance } = await WebAssembly.instantiate(readFileSync(wasm), {});
const W = instance.exports;
const f64 = (p, n) => new Float64Array(W.memory.buffer, p, n);

test('validation cases: errors match the native spike', () => {
  // [case id, N, tol, expected max error (native), relative slack]
  for (const [id, n, tol, want] of [[0, 160, 1e-10, 2.251e-5], [3, 320, 1e-10, 3.169e-5], [4, 160, 1e-10, 1.764e-6], [5, 160, 0, 4.741e-5]]) {
    const e = W.ws_case(id, n, 1, 3, tol, 0);
    assert.ok(Math.abs(e - want) / want < 2e-3, `case ${id}: ${e} vs ${want}`);
  }
});

test('analytic helpers', () => {
  assert.ok(Math.abs(W.ws_erf(1) - 0.8427007929497149) < 1e-14);
  assert.ok(Math.abs(W.ws_erfc(3) - 2.209049699858544e-5) < 1e-18);
  let ser = 0; for (let k = 1; k < 40; k += 2) ser += 4 / (k * Math.PI) * Math.sin(k * Math.PI / 2) * Math.exp(-((k * Math.PI) ** 2) * 0.1);
  assert.ok(Math.abs(W.ws_slab_theta(0.5, 0.1) - ser) < 1e-14, `${W.ws_slab_theta(0.5, 0.1)} vs ${ser}`);
  // Bi → 0: plane wall barely cools
  assert.ok(W.ws_wall_theta(0.5, 1e-6, 1) > 0.999);
});

// Build a rectangular body on an nx×ny grid through the same API the page uses.
function makeSim(nx, ny, L, H, { k, rhoc, t0, bc }) {
  const n = nx * ny, sim = W.ws_sim_new(nx, ny, L / nx, H / ny);
  const bufs = Object.fromEntries(['inside', 'k', 'rhoc', 'src', 't0'].map(key => [key, W.ws_alloc(n)]));
  for (const key of ['bct', 'bca', 'bcb', 'bcc']) bufs[key] = W.ws_alloc(4 * n);
  const setup = (keep) => {
    f64(bufs.inside, n).fill(1); f64(bufs.k, n).fill(k); f64(bufs.rhoc, n).fill(rhoc); f64(bufs.src, n).fill(0); f64(bufs.t0, n).fill(t0);
    const t = f64(bufs.bct, 4 * n), a = f64(bufs.bca, 4 * n), b = f64(bufs.bcb, 4 * n), cc = f64(bufs.bcc, 4 * n);
    t.fill(0); a.fill(0); b.fill(0); cc.fill(0);
    for (let c = 0; c < n; c++) for (let d = 0; d < 4; d++) { const s = bc[d]; if (s) { t[4 * c + d] = s[0]; a[4 * c + d] = s[1]; b[4 * c + d] = s[2] || 0; cc[4 * c + d] = s[3] || 0; } }
    return W.ws_sim_setup(sim, bufs.inside, bufs.k, bufs.rhoc, bufs.src, bufs.t0, bufs.bct, bufs.bca, bufs.bcb, bufs.bcc, keep ? 1 : 0);
  };
  const field = () => { const p = W.ws_alloc(n); W.ws_sim_field(sim, p); const f = Float64Array.from(f64(p, n)); W.ws_free(p, n); return f; };
  return { sim, setup, field, bc };
}

test('sim API: steady linear profile is exact', () => {
  // slab 0..0.1 m, left 100 °C, right 0 °C: steady T is linear, which FV reproduces exactly
  const s = makeSim(50, 1, 0.1, 0.01, { k: 50, rhoc: 3e6, t0: 20, bc: [[1, 100], [1, 0], null, null] });
  assert.equal(s.setup(false), 50);
  W.ws_sim_steady(s.sim);
  const f = s.field();
  for (let i = 0; i < 50; i++) assert.ok(Math.abs(f[i] - 100 * (1 - (i + 0.5) / 50)) < 1e-8, `cell ${i}: ${f[i]}`);
  W.ws_sim_free(s.sim);
});

test('sim API: adaptive run, energy balance, live BC change keeps state', () => {
  const s = makeSim(40, 40, 0.1, 0.1, { k: 237, rhoc: 2702 * 903, t0: 20, bc: [[3, 50, 20], [2, 5000], [3, 50, 20], [0]] });
  s.setup(false);
  W.ws_sim_set_tol(s.sim, 1e-4, 3);
  assert.equal(W.ws_sim_advance(s.sim, 60, 1e6), 1);
  assert.equal(W.ws_sim_get(s.sim, 0), 60);
  const stored = W.ws_sim_get(s.sim, 6) - 0.1 * 0.1 * 2702 * 903 * 20, inflow = W.ws_sim_get(s.sim, 7);
  assert.ok(Math.abs(stored - inflow) / Math.abs(inflow) < 1e-6, `stored ${stored} vs inflow ${inflow}`);
  const before = s.field();
  // switch the heated edge off without restarting
  s.bc[1] = [0]; s.setup(true);
  assert.equal(W.ws_sim_get(s.sim, 0), 60, 'time kept');
  assert.deepEqual(Array.from(s.field()), Array.from(before), 'temperatures kept');
  assert.equal(W.ws_sim_advance(s.sim, 120, 3), 2, 'step budget respected');
  W.ws_sim_free(s.sim);
});

test('sim API: radiation edge (code 4) matches the exact steady slab', () => {
  // 4 cm slab, k 50, left at 500 °C, right radiates (ε 0.8) and convects (h 10) to 20 °C: steady flux is uniform,
  // so the surface temperature solves k(T_L − Ts)/L = h(Ts − T∞) + εσ(Ts⁴ − T∞⁴) exactly
  const sg = 5.670374419e-8, K = 273.15, L = 0.04, k = 50;
  const s = makeSim(40, 1, L, 0.001, { k, rhoc: 3e6, t0: 20, bc: [[1, 500], [4, 0.8, 20, 10], null, null] });
  s.setup(false);
  W.ws_sim_steady(s.sim);
  const f = s.field();
  const g = Ts => k * (500 - Ts) / L - 10 * (Ts - 20) - 0.8 * sg * ((Ts + K) ** 4 - (20 + K) ** 4);
  let lo = 20, hi = 500; for (let i = 0; i < 200; i++) { const m = (lo + hi) / 2; if (g(m) > 0) lo = m; else hi = m; }
  const Ts = (lo + hi) / 2;
  let e = 0; for (let i = 0; i < 40; i++) e = Math.max(e, Math.abs(f[i] - (500 + (Ts - 500) * (i + 0.5) / 40)));
  assert.ok(e < 1e-6, `max error ${e} K (Ts ${Ts})`);
  W.ws_sim_free(s.sim);
});

test('sim API: conductivity slope (ws_sim_set_kt) gives the exact Kirchhoff slab', () => {
  // stainless k 14.9 at 300 K, β 1.1e-3/K, faces at 600 and 20 °C: Θ = (T − T₀) + β(T − T₀)²/2 is linear
  const nx = 80, L = 0.05, b = 1.1e-3, T0 = 26.85;
  const s = makeSim(nx, 1, L, 0.001, { k: 14.9, rhoc: 3.8e6, t0: 20, bc: [[1, 600], [1, 20], null, null] });
  const kt = W.ws_alloc(nx); f64(kt, nx).fill(b); W.ws_sim_set_kt(s.sim, kt); W.ws_free(kt, nx);
  s.setup(false); W.ws_sim_steady(s.sim);
  const f = s.field(), th = T => (T - T0) + 0.5 * b * (T - T0) ** 2, inv = q => T0 + (Math.sqrt(1 + 2 * b * q) - 1) / b;
  let e = 0; for (let i = 0; i < nx; i++) e = Math.max(e, Math.abs(f[i] - inv(th(600) + (th(20) - th(600)) * (i + 0.5) / nx)));
  assert.ok(e < 0.02, `max error ${e} K`);
  assert.ok(f[nx / 2] > 330, `bowed profile: ${f[nx / 2]}`);
  // null resets to constant k: the straight line again
  W.ws_sim_set_kt(s.sim, 0); s.setup(false); W.ws_sim_steady(s.sim);
  const g = s.field();
  for (let i = 0; i < nx; i++) assert.ok(Math.abs(g[i] - (600 - 580 * (i + 0.5) / nx)) < 1e-8);
  W.ws_sim_free(s.sim);
});

test('budgeted advance reaches the target over several calls', () => {
  const s = makeSim(30, 30, 0.1, 0.1, { k: 401, rhoc: 8933 * 385, t0: 100, bc: [[1, 0], [1, 0], [1, 0], [1, 0]] });
  s.setup(false);
  let calls = 0;
  while (W.ws_sim_advance(s.sim, 10, 5) === 2) calls++;
  assert.ok(calls > 0);
  assert.equal(W.ws_sim_get(s.sim, 0), 10);
  W.ws_sim_free(s.sim);
});

// Solid API: a bar on rollers (left, bottom), pulled on the right; then a cantilever.
function solid(nx, ny, L, H, faceBc, opts = {}) {
  const n = nx * ny, bufs = [];
  const buf = (len, fill = 0) => { const p = W.ws_alloc(len); f64(p, len).fill(fill); bufs.push([p, len]); return p; };
  const inside = buf(n, 1), E = buf(n, opts.E ?? 200e9), nu = buf(n, opts.nu ?? 0.3), rho = buf(n, 7800), al = buf(n, 12e-6), dT = buf(n, opts.dT ?? 0);
  const bct = buf(4 * n), bca = buf(4 * n), bcb = buf(4 * n);
  const T = f64(bct, 4 * n), A = f64(bca, 4 * n), B = f64(bcb, 4 * n);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const c = j * nx + i;
    for (const [d, edge] of [[0, i === 0], [1, i === nx - 1], [2, j === 0], [3, j === ny - 1]]) {
      if (!edge) continue;
      const bc = faceBc[d]; if (!bc) continue;
      T[4 * c + d] = bc[0]; A[4 * c + d] = bc[1] || 0; B[4 * c + d] = bc[2] || 0;
    }
  }
  const h = W.ws_solid_solve(nx, ny, L / nx, H / ny, inside, E, nu, rho, al, dT, bct, bca, bcb, 0, 0, opts.flags ?? 0);
  for (const [p, len] of bufs) W.ws_free(p, len);
  const nn = (nx + 1) * (ny + 1), pd = W.ws_alloc(2 * nn), ps = W.ws_alloc(4 * n);
  W.ws_solid_disp(h, pd); W.ws_solid_stress(h, ps);
  const out = { disp: Float64Array.from(f64(pd, 2 * nn)), stress: Float64Array.from(f64(ps, 4 * n)), get: k => W.ws_solid_get(h, k) };
  out.info = [0, 1, 2, 3, 4, 5, 6, 7, 8].map(k => W.ws_solid_get(h, k));
  W.ws_free(pd, 2 * nn); W.ws_free(ps, 4 * n); W.ws_solid_free(h);
  return out;
}
test('solid API: uniform tension is exact, reactions balance', () => {
  const s0 = 1e7, r = solid(20, 5, 0.2, 0.05, [[2], [3, s0, 0], [2], null]); // rollers left and bottom
  assert.equal(r.info[0], 1);
  for (let c = 0; c < 100; c++) assert.ok(Math.abs(r.stress[4 * c] - s0) < 1e-6 * s0 && Math.abs(r.stress[4 * c + 1]) < 1e-6 * s0);
  const uTip = r.disp[2 * 20]; // node (20, 0)
  assert.ok(Math.abs(uTip - s0 / 200e9 * 0.2) < 1e-9 * 0.2 * s0 / 200e9 * 1e3);
  assert.ok(Math.abs(r.info[3] + r.info[5]) < 1e-6 * Math.abs(r.info[5]));
});
test('solid API: cantilever matches beam theory within 1%', () => {
  const L = 1, H = 0.1, P = -1000, E = 200e9, nu = 0.3, nx = 100, ny = 10;
  const r = solid(nx, ny, L, H, [[1], [3, 0, P / H], null, null], { E, nu }); // faces: left, right, bottom, top
  const I = H ** 3 / 12, G = E / 2 / (1 + nu), beam = P * L ** 3 / (3 * E * I) + P * L / (5 / 6 * G * H);
  let tip = 0; for (let j = 0; j <= ny; j++) tip += r.disp[2 * (j * (nx + 1) + nx) + 1]; tip /= ny + 1;
  assert.ok(Math.abs(tip / beam - 1) < 0.01, `${tip} vs ${beam}`);
});

test('air flow: channel with an obstacle keeps mass and stays divergence-free', () => {
  const nx = 60, ny = 12, H = 0.02, dx = H / ny, n = nx * ny, nu = 15.89e-6, U = 20 * nu / H;
  const h = W.ws_flow_new(nx, ny, dx, dx), solid = W.ws_alloc(n), st = W.ws_alloc(4), sa = W.ws_alloc(4);
  const s = f64(solid, n); s.fill(0);
  for (let j = 4; j < 8; j++) for (let i = 15; i < 19; i++) s[j * nx + i] = 1;
  f64(st, 4).set([1, 2, 0, 0]); f64(sa, 4).set([U, 0, 0, 0]);
  W.ws_flow_setup(h, solid, st, sa, nu, 0);
  assert.equal(W.ws_flow_advance(h, 0.5 * nx * dx / U, 100000), 1);
  const qin = W.ws_flow_get(h, 8), qout = W.ws_flow_get(h, 9);
  assert.ok(Math.abs(qin - U * H) / (U * H) < 1e-12, `in ${qin}`);
  assert.ok(Math.abs(qout - qin) / qin < 1e-8, `in ${qin} out ${qout}`);
  assert.ok(W.ws_flow_get(h, 5) < 1e-6 * U / dx, `div ${W.ws_flow_get(h, 5)}`);
  const sp = W.ws_alloc(n); W.ws_flow_field(h, 4, sp);
  assert.ok(Number.isNaN(f64(sp, n)[5 * nx + 16]) && f64(sp, n)[2 * nx + 16] > U, 'obstacle NaN, flow speeds up beside it');
  // heat: a hot obstacle in the stream warms the fluid; a uniform temperature stays uniform
  const tt = W.ws_alloc(4), body = W.ws_alloc(n), T = W.ws_alloc(n);
  f64(tt, 4).set([20, NaN, NaN, NaN]); f64(body, n).fill(20);
  W.ws_flow_heat(h, 1, 22.5e-6, tt, body, 20, 0);
  W.ws_flow_advance(h, W.ws_flow_get(h, 0) + 0.2, 100000); W.ws_flow_field(h, 7, T);
  assert.ok(f64(T, n).every(x => Math.abs(x - 20) < 1e-9), 'uniform temperature stays uniform');
  f64(body, n).fill(60); W.ws_flow_heat(h, 1, 22.5e-6, tt, body, 20, 1);
  W.ws_flow_advance(h, W.ws_flow_get(h, 0) + 0.5, 100000); W.ws_flow_field(h, 7, T);
  assert.ok(W.ws_flow_get(h, 11) > 0 && f64(T, n)[5 * nx + 16] === 60 && f64(T, n)[5 * nx + 25] > 20, 'heat flows from the body downstream');
  for (const [p, len] of [[solid, n], [st, 4], [sa, 4], [sp, n], [tt, 4], [body, n], [T, n]]) W.ws_free(p, len);
  W.ws_flow_free(h);
  // reference helpers: Ghia table ends, Williamson–Brown fit at Re 100
  assert.equal(W.ws_ghia(0, 0, 0), 1); assert.equal(W.ws_ghia(0, 0, 1), 1); assert.equal(W.ws_ghia(0, 16, 0), 0);
  assert.ok(Number.isNaN(W.ws_ghia(1, 17, 0)));
  assert.ok(Math.abs(W.ws_strouhal(100) - (0.2731 - 1.1129 / 10 + 0.004821)) < 1e-12);
});

test('periodic sides: Taylor–Green vortices decay as the exact solution (one periodic side makes the pair)', () => {
  const N = 32, n = N * N, nu = 0.01;
  const h = W.ws_flow_new(N, N, 1 / N, 1 / N), solid = W.ws_alloc(n), st = W.ws_alloc(4), sa = W.ws_alloc(4);
  f64(solid, n).fill(0); f64(st, 4).set([5, 0, 0, 5]); f64(sa, 4).fill(0); // left and top periodic: right and bottom follow
  W.ws_flow_setup(h, solid, st, sa, nu, 0);
  W.ws_flow_taylor_green(h, 1);
  assert.equal(W.ws_flow_advance(h, 1, 100000), 1);
  const e = W.ws_flow_tg_error(h, 1, 0), am = W.ws_flow_tg_error(h, 1, 1);
  assert.ok(Math.abs(am - Math.exp(-nu * 8 * Math.PI ** 2)) < 1e-12, `amplitude ${am}`);
  assert.ok(e < 6e-3, `max error ${e} of the amplitude`);
  assert.ok(W.ws_flow_get(h, 5) < 1e-8, `div ${W.ws_flow_get(h, 5)}`);
  assert.equal(W.ws_flow_get(h, 8), 0, 'nothing crosses periodic sides');
  for (const [p, len] of [[solid, n], [st, 4], [sa, 4]]) W.ws_free(p, len);
  W.ws_flow_free(h);
});

test('driving force: periodic channel settles into the Poiseuille parabola', () => {
  const nx = 4, ny = 20, n = nx * ny, nu = 1, G = 8, d = 1 / ny; // steady peak G/(8ν) = 1
  const h = W.ws_flow_new(nx, ny, d, d), solid = W.ws_alloc(n), st = W.ws_alloc(4), sa = W.ws_alloc(4);
  f64(solid, n).fill(0); f64(st, 4).set([5, 5, 0, 0]); f64(sa, 4).fill(0);
  W.ws_flow_setup(h, solid, st, sa, nu, 0); W.ws_flow_force(h, G, 0);
  assert.equal(W.ws_flow_advance(h, 3, 1000000), 1);
  const u = W.ws_alloc((nx + 1) * ny); W.ws_flow_field(h, 5, u); const uu = f64(u, (nx + 1) * ny);
  let e = 0; for (let j = 0; j < ny; j++) { const y = (j + 0.5) * d; e = Math.max(e, Math.abs(uu[j * (nx + 1)] - G * y * (1 - y) / (2 * nu))); }
  assert.ok(e < 3e-3, `max error ${e}`);
  for (const [p, len] of [[solid, n], [st, 4], [sa, 4], [u, (nx + 1) * ny]]) W.ws_free(p, len);
  W.ws_flow_free(h);
});

test('direct steady temperature: a heated channel lands where long time stepping goes', () => {
  const nx = 40, ny = 8, n = nx * ny, d = 1 / ny, nu = 0.2, alpha = nu / 0.71; // velocity settles in ~H²/ν, heat in ~L/U
  const run = (t, direct) => {
    const h = W.ws_flow_new(nx, ny, d, d), solid = W.ws_alloc(n), st = W.ws_alloc(4), sa = W.ws_alloc(4), tt = W.ws_alloc(4), body = W.ws_alloc(n);
    f64(solid, n).fill(0); f64(st, 4).set([1, 2, 0, 0]); f64(sa, 4).set([1, 0, 0, 0]); f64(tt, 4).set([0, NaN, 1, 1]); f64(body, n).fill(0);
    W.ws_flow_setup(h, solid, st, sa, nu, 0);
    W.ws_flow_heat(h, 1, alpha, tt, body, 0, 0);
    assert.equal(W.ws_flow_advance(h, t, 1000000), 1);
    const it = direct ? W.ws_flow_steady_temp(h) : 0;
    const q = [W.ws_flow_side_heat(h, 2), W.ws_flow_side_heat(h, 3)], warm = W.ws_flow_get(h, 10);
    for (const [p, len] of [[solid, n], [st, 4], [sa, 4], [tt, 4], [body, n]]) W.ws_free(p, len);
    W.ws_flow_free(h);
    return { it, q, warm };
  };
  const long = run(40, false), quick = run(4, true);
  assert.ok(quick.it > 0, `outer iterations ${quick.it}`);
  assert.equal(quick.warm, 0, 'settled: no temperature change left');
  for (const k of [0, 1]) assert.ok(Math.abs(quick.q[k] / long.q[k] - 1) < 1e-6, `${quick.q[k]} vs ${long.q[k]}`);
});

test('natural convection: heated box at Ra = 1e3 vs de Vahl Davis (Nu 1.118)', () => {
  const N = 20, n = N * N, alpha = 1, nu = 0.71, Ra = 1e3; // dimensionless: H = 1
  const h = W.ws_flow_new(N, N, 1 / N, 1 / N), solid = W.ws_alloc(n), st = W.ws_alloc(4), sa = W.ws_alloc(4), tt = W.ws_alloc(4), body = W.ws_alloc(n);
  f64(solid, n).fill(0); f64(st, 4).set([0, 0, 0, 0]); f64(sa, 4).fill(0); f64(tt, 4).set([0.5, -0.5, NaN, NaN]); f64(body, n).fill(0);
  W.ws_flow_setup(h, solid, st, sa, nu, 0);
  W.ws_flow_heat(h, 1, alpha, tt, body, 0, 0);
  W.ws_flow_buoyancy(h, 1, nu * Ra, 0); // g·β with ΔT = H = α = 1 gives Ra = gβ/ν
  assert.equal(W.ws_flow_advance(h, 0.5, 1000000), 1);
  const hot = W.ws_flow_side_heat(h, 0), cold = -W.ws_flow_side_heat(h, 1);
  assert.ok(Math.abs(hot / 1.118 - 1) < 0.02, `Nu ${hot}`);
  assert.ok(Math.abs(hot - cold) < 1e-3 * hot, `hot ${hot} cold ${cold}`);
  assert.ok(Number.isNaN(W.ws_flow_side_heat(h, 2)), 'insulated side: NaN');
  for (const [p, len] of [[solid, n], [st, 4], [sa, 4], [tt, 4], [body, n]]) W.ws_free(p, len);
  W.ws_flow_free(h);
});

test('conjugate heat: fluid | slab (k ratio 10) | fluid between 100 °C and 0 °C is exact; hot plate gradient export', () => {
  const nx = 30, ny = 3, n = nx * ny, hh = 1e-3;
  const h = W.ws_flow_new(nx, ny, hh, hh), solid = W.ws_alloc(n), st = W.ws_alloc(4), sa = W.ws_alloc(4), tt = W.ws_alloc(4), body = W.ws_alloc(n);
  const kr = W.ws_alloc(n), cr = W.ws_alloc(n), src = W.ws_alloc(n), T = W.ws_alloc(n), g = W.ws_alloc(ny);
  f64(solid, n).forEach((_, c, a) => { a[c] = c % nx >= 10 && c % nx < 20 ? 1 : 0; });
  f64(st, 4).fill(0); f64(sa, 4).fill(0); f64(tt, 4).set([100, 0, NaN, NaN]); f64(body, n).fill(50);
  f64(kr, n).fill(10); f64(cr, n).fill(1); f64(src, n).fill(0);
  W.ws_flow_setup(h, solid, st, sa, 1e-5, 0);
  W.ws_flow_conduction(h, kr, cr, src);
  W.ws_flow_heat(h, 1, 1e-5, tt, body, 50, 0);
  W.ws_flow_implicit(h, 2);
  assert.equal(W.ws_flow_advance(h, 200, 10000000), 1);
  W.ws_flow_field(h, 7, T);
  const l = 10 * hh, q = 100 / (l + l / 10 + l);
  const exact = x => x < l ? 100 - q * x : x < 2 * l ? 100 - q * l - q * (x - l) / 10 : 100 - q * l - q * l / 10 - q * (x - 2 * l);
  const e = Math.max(...Array.from(f64(T, n), (t, c) => Math.abs(t - exact((c % nx + 0.5) * hh))));
  assert.ok(e < 1e-6, `max error ${e}`);
  W.ws_flow_side_grad(h, 0, g);
  assert.ok(f64(g, ny).every(v => Math.abs(v - q) < 1e-6 * q), `wall gradient ${f64(g, ny)} vs ${q}`);
  W.ws_flow_conduction(h, 0, 0, 0); // back to obstacles holding their temperature
  for (const [p, len] of [[solid, n], [st, 4], [sa, 4], [tt, 4], [body, n], [kr, n], [cr, n], [src, n], [T, n], [g, ny]]) W.ws_free(p, len);
  W.ws_flow_free(h);
});

const physics = new URL('../../Heat%20Transfer/src/physics.js', import.meta.url);
test('cross-check with the Heat Transfer JS core', { skip: !existsSync(physics) && 'Heat Transfer project not found' }, () => {
  const { PH } = createRequire(import.meta.url)(physics.pathname.replace(/^\/([A-Za-z]:)/, '$1').replace(/%20/g, ' '));
  for (let x = -3; x <= 3; x += 0.05) assert.ok(Math.abs(W.ws_erf(x) - PH.erf(x)) < 1e-15);
  for (const bi of [0.5, 1, 10]) {
    const ls = PH.lambdas('wall', bi, 12), n = 160, p = W.ws_alloc(n);
    for (let xi = 0; xi <= 1; xi += 0.1) assert.ok(Math.abs(W.ws_wall_theta(xi, bi, 0.2) - PH.thetaSeries('wall', bi, 0.2, xi, ls)) < 1e-12);
    W.ws_case(4, n, bi, 3, 1e-10, p);
    const y = f64(p, n);
    for (let i = 0; i < n; i++) assert.ok(Math.abs(y[i] - PH.thetaSeries('wall', bi, 0.2, (i + 0.5) / n, ls)) < 1e-5);
    W.ws_free(p, n);
  }
});
