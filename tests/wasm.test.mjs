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

// the page's background jobs (docs/jobs.js, run by docs/worker.js) on the same WASM build
await import('../docs/jobs.js');
const J = globalThis.WSJobs;
const boxJob = n => ({ g: { nx: n, ny: n, dx: 1 / n, dy: 1 / n }, solid: new Float64Array(n * n), st: Float64Array.from([0, 0, 0, 0]), sa: new Float64Array(4), nu: 0.71, implicit: 2,
  heat: { on: 1, alpha: 1, sideT: Float64Array.from([0.5, -0.5, NaN, NaN]), body: new Float64Array(n * n), t0: 0 }, cond: null, buoy: [1, 0.71 * 1e4, 0], force: [0, 0], tg: 0,
  run: { kind: 'steady', L: 1, U: 100, tspan: 1, directT: false, tMax: 5 }, nusseltCol: null });
test('jobs: grid error estimate of the heated box (Ra 1e4) covers the error vs de Vahl Davis', () => {
  let calls = 0;
  const nu = [12, 24, 48].map(n => { const r = J.flow(W, boxJob(n), () => calls++); assert.ok(r.steady, `${n}: ${r.note}`); return r.sideHeat[0]; });
  const g = J.gci(...nu), err = Math.abs(nu[1] - 2.243);
  assert.equal(g.kind, 'mono', JSON.stringify(g));
  assert.ok(g.err >= err && g.err < 4 * err, `band ${g.err} vs true error ${err} (${nu})`);
  assert.ok(Math.abs(g.ext - 2.243) < 0.25 * err, `limit ${g.ext}`);
  assert.ok(calls > 0, 'progress was reported');
});
test('jobs: heat and solid jobs equal the direct API; vortex street frequency from the shedding helper', () => {
  const n = 20, A = { nx: n, ny: n, dx: 0.005, dy: 0.005 }, ones = new Float64Array(n * n).fill(1), z = () => new Float64Array(4 * n * n);
  const bct = z(), bca = z(); for (let i = 0; i < n; i++) { bct[4 * i + 2] = 1; bca[4 * i + 2] = 100; bct[4 * ((n - 1) * n + i) + 3] = 1; }
  const r = J.heat(W, { g: A, inside: ones, k: new Float64Array(n * n).fill(50), rhoc: new Float64Array(n * n).fill(4e6), src: new Float64Array(n * n), t0: new Float64Array(n * n), kt: new Float64Array(n * n), bct, bca, bcb: z(), bcc: z(), steady: true }, () => {});
  for (let j = 0; j < n; j++) assert.ok(Math.abs(r.T[j * n + 3] - 100 * (1 - (j + 0.5) / n)) < 1e-6, `T row ${j}: ${r.T[j * n + 3]}`);
  const ts = Array.from({ length: 2000 }, (_, k) => k * 0.01), sh = J.shedding(ts, ts.map(t => 0.3 + Math.sin(2 * Math.PI * 1.7 * t)));
  assert.ok(Math.abs(sh.f - 1.7) < 2e-3 && sh.periods > 10, JSON.stringify(sh));
  const E = new Float64Array(n * n).fill(2e11), bt = z(); for (let j = 0; j < n; j++) bt[4 * (j * n) + 0] = 1; // left edge fixed
  const sj = { g: A, inside: ones, E, nu: new Float64Array(n * n).fill(0.3), rho: new Float64Array(n * n).fill(7800), al: new Float64Array(n * n).fill(1e-5), dT: new Float64Array(n * n).fill(100), bct: bt, bca: z(), bcb: z(), gx: 0, gy: -9.81, flags: 0 };
  const s = J.solid(W, sj, () => {});
  assert.equal(s.info[0], 1, 'solved');
  // the same solve through the API directly
  const keys = ['inside', 'E', 'nu', 'rho', 'al', 'dT', 'bct', 'bca', 'bcb'], ps = keys.map(k => { const p = W.ws_alloc(sj[k].length); f64(p, sj[k].length).set(sj[k]); return p; });
  const h = W.ws_solid_solve(n, n, A.dx, A.dy, ...ps, 0, -9.81, 0), nn = 2 * (n + 1) ** 2, d = W.ws_alloc(nn);
  W.ws_solid_disp(h, d);
  const diff = f64(d, nn).reduce((m, v, i) => Math.max(m, Math.abs(v - s.disp[i])), 0);
  W.ws_free(d, nn); W.ws_solid_free(h); ps.forEach((p, i) => W.ws_free(p, sj[keys[i]].length));
  assert.ok(diff === 0 && s.disp.some(v => v !== 0), `job vs API: ${diff}`);
});

test('developed inflow profile (ws_flow_profile): parabolic faces, same mean speed, flux in = out', () => {
  const nx = 40, ny = 10, n = nx * ny, h = W.ws_flow_new(nx, ny, 0.01, 0.01), U = 0.05;
  const put = a => { const p = W.ws_alloc(a.length); f64(p, a.length).set(a); return p; };
  const ps = put(new Float64Array(n)), pt = put([1, 2, 0, 0]), pa = put([U, 0, 0, 0]), pu = W.ws_alloc((nx + 1) * ny);
  W.ws_flow_profile(h, 1, 0, 0, 0);
  W.ws_flow_setup(h, ps, pt, pa, 1e-4, 0);
  W.ws_flow_field(h, 5, pu);
  const u = f64(pu, (nx + 1) * ny);
  for (let j = 0; j < ny; j++) { const s = (j + 0.5) / ny; assert.ok(Math.abs(u[j * (nx + 1)] - 6 * U * s * (1 - s)) < 1e-15, `face ${j}: ${u[j * (nx + 1)]}`); }
  assert.ok(Math.abs(W.ws_flow_get(h, 7) - 1.5 * U) < 1e-12, 'peak speed counts the profile');
  assert.equal(W.ws_flow_advance(h, 0.5, 1e6), 1);
  const qi = W.ws_flow_get(h, 8), qo = W.ws_flow_get(h, 9);
  assert.ok(Math.abs(qi - U * 0.1 * (1 + 1 / (2 * ny * ny))) < 1e-12 && Math.abs(qi - qo) < 1e-10 * qi, `in ${qi} out ${qo}`);
  [[ps, n], [pt, 4], [pa, 4], [pu, (nx + 1) * ny]].forEach(([p, len]) => W.ws_free(p, len)); W.ws_flow_free(h);
});

test('body force (ws_flow_body_force): Archimedes exact at rest; per-body masks add up; the steady cylinder job reports it', () => {
  const n = 32, d = 1 / n, h = W.ws_flow_new(n, n, d, d), cells = n * n;
  const solid = new Float64Array(cells), a = new Float64Array(cells), b = new Float64Array(cells);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const c = j * n + i, x = (i + 0.5) * d, y = (j + 0.5) * d;
    if (Math.hypot(x - 0.3, y - 0.5) < 0.12) { solid[c] = 1; a[c] = 1; }
    if (Math.hypot(x - 0.7, y - 0.4) < 0.1) { solid[c] = 1; b[c] = 1; }
  }
  const put = arr => { const p = W.ws_alloc(arr.length); f64(p, arr.length).set(arr); return p; };
  W.ws_flow_setup(h, put(solid), put([0, 0, 0, 0]), put([0, 0, 0, 0]), 1e-3, 0);
  W.ws_flow_force(h, 0, -9.81);
  W.ws_flow_advance(h, 0.02, 10000);
  const out = W.ws_alloc(2), F = m => { W.ws_flow_body_force(h, m, out); return Array.from(f64(out, 2)); };
  const area = arr => arr.reduce((s, v) => s + v, 0) * d * d;
  const [fa, fb, all] = [F(put(a)), F(put(b)), F(0)];
  assert.ok(Math.abs(fa[1] - 9.81 * area(a)) < 1e-9 && Math.abs(fb[1] - 9.81 * area(b)) < 1e-9, `${fa} ${fb}`);
  assert.ok(Math.abs(all[0] - fa[0] - fb[0]) < 1e-12 && Math.abs(all[1] - fa[1] - fb[1]) < 1e-12);
  W.ws_flow_free(h);
  // the background job (as the grid error estimate runs it) hands back the force: Schäfer–Turek 2D-1 on 110 × 21
  const k = 5, nx = 22 * k, ny = Math.round(4.1 * k), D = 0.1, nu = 1e-3, U = 0.2, dx = 2.2 / nx, dy = 0.41 / ny, sm = new Float64Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) sm[j * nx + i] = Math.hypot((i + 0.5) * dx - 0.2, (j + 0.5) * dy - 0.2) < D / 2 ? 1 : 0;
  const R = J.flow(W, { g: { nx, ny, dx, dy }, profile: [1, 0, 0, 0], solid: sm, st: Float64Array.from([1, 2, 0, 0]), sa: Float64Array.from([U, 0, 0, 0]), nu, implicit: 2, heat: null, cond: null,
    buoy: [0, 0, 0], force: [0, 0], tg: 0, run: { kind: 'steady', L: 2.2, U, tspan: 1, directT: false, tMax: 300 } }, () => {});
  const cd = R.forceEnd[0] / (0.5 * U * U * D);
  assert.ok(R.steady && Math.abs(cd / 5.8481 - 1) < 1e-3, `c_D ${cd} (native 5.8481 on this grid)`);
});

test('electrostatics: layered capacitor exact, coax second order, charges balance (shared elliptic solver)', () => {
  // plates on the bottom (0 V) and top (100 V), insulating left/right, glass (ε_r 7) in the lower 4 of 10 mm
  const nx = 8, ny = 40, W0 = 0.02, H = 0.01, n = nx * ny, er = new Float64Array(n), z = new Float64Array(n), cv = new Float64Array(n).fill(NaN), cid = new Float64Array(n).fill(-1);
  for (let c = 0; c < n; c++) er[c] = (Math.floor(c / nx) + 0.5) * H / ny < 0.004 ? 7 : 1;
  const run = (g, X) => J.electro(W, { g, ...X }, () => {});
  const R = run({ nx, ny, dx: W0 / nx, dy: H / ny }, { er, rho: z, cv, cid, wall: new Float64Array(4 * n).fill(NaN), st: Float64Array.from([0, 0, 1, 1]), sa: Float64Array.from([0, 0, 0, 100]), nc: 0 });
  const eps0 = W.ws_eps0(), Cex = eps0 * W0 / (0.004 / 7 + 0.006);
  assert.equal(R.info[0], 1);
  assert.ok(Math.abs(-R.info[10] / 100 / Cex - 1) < 1e-10, `C ${-R.info[10] / 100} vs ${Cex}`);
  assert.ok(R.info[4] < 1e-10, `balance ${R.info[4]}`);
  for (let j = 0; j < ny; j++) { const y = (j + 0.5) * H / ny, D = 100 / (0.004 / 7 + 0.006), ex = y < 0.004 ? D * y / 7 : D * (0.004 / 7 + (y - 0.004));
    assert.ok(Math.abs(R.phi[j * nx + 2] - ex) < 1e-8, `φ(${y}) = ${R.phi[j * nx + 2]} vs ${ex}`); }
  // coax: core r < a at 100 V, everything beyond b grounded; staircase vs bisected true outlines
  const coax = (N, smooth) => {
    const L = 0.044, d = L / N, a = 0.005, b = 0.02, m = N * N, e = new Float64Array(m).fill(1), v = new Float64Array(m).fill(NaN), id = new Float64Array(m).fill(-1), wall = new Float64Array(4 * m).fill(NaN);
    const r = (i, j) => Math.hypot((i + 0.5) * d - L / 2, (j + 0.5) * d - L / 2), held = (x, y) => { const q = Math.hypot(x - L / 2, y - L / 2); return q < a || q > b; };
    for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { const c = j * N + i, q = r(i, j); if (q < a) { v[c] = 100; id[c] = 0; } else if (q > b) { v[c] = 0; id[c] = 1; } }
    if (smooth) for (let c = 0; c < m; c++) { if (Number.isFinite(v[c])) continue; const i = c % N, j = Math.floor(c / N);
      [[-1, 0], [1, 0], [0, -1], [0, 1]].forEach(([di, dj], k) => { const ni = i + di, nj = j + dj; if (ni < 0 || nj < 0 || ni >= N || nj >= N || !Number.isFinite(v[nj * N + ni])) return;
        let lo = 0, hi = 1; for (let it = 0; it < 40; it++) { const t = (lo + hi) / 2; if (held((i + 0.5 + t * di) * d, (j + 0.5 + t * dj) * d)) hi = t; else lo = t; } wall[4 * c + k] = (lo + hi) / 2; }); }
    const out = run({ nx: N, ny: N, dx: d, dy: d }, { er: e, rho: new Float64Array(m), cv: v, cid: id, wall, st: Float64Array.from([1, 1, 1, 1]), sa: new Float64Array(4), nc: 2 });
    assert.ok(Math.abs(out.Q[0] + out.Q[1]) < 1e-9 * out.Q[0] && out.info[4] < 1e-9);
    return Math.abs(out.Q[0] / 100 / (2 * Math.PI * eps0 / Math.log(b / a)) - 1);
  };
  const [e80, e160] = [coax(80, true), coax(160, true)];
  assert.ok(e80 < 3e-3 && e160 < 1e-3, `coax C errors ${e80} ${e160}`);
});

test('magnetostatics: flat solenoid exact, wire by Ampère, coax inductance, Ampère balance (shared elliptic solver)', () => {
  const mu0 = W.ws_mu0();
  assert.ok(Math.abs(mu0 / (4e-7 * Math.PI) - 1) < 1e-9);
  const run = (g, X) => J.magneto(W, { g, ...X }, () => {});
  // current slabs ±J (4 cells thick) with an iron core (μ_r 500) between: B = μ₀μ_r·J·t exactly
  const nx = 40, ny = 4, dx = 0.001, n = nx * ny, mur = new Float64Array(n).fill(1), jz = new Float64Array(n), z = new Float64Array(n);
  for (let c = 0; c < n; c++) { const i = c % nx; if (i >= 8 && i < 12) jz[c] = 2e6; else if (i >= 28 && i < 32) jz[c] = -2e6; else if (i >= 12 && i < 28) mur[c] = 500; }
  const R = run({ nx, ny, dx, dy: dx }, { mur, jz, brx: z, bry: z, st: Float64Array.from([1, 0, 0, 0]), sa: new Float64Array(4) });
  assert.equal(R.info[0], 1);
  assert.ok(Math.abs(R.by[nx + 20] / (mu0 * 500 * 2e6 * 0.004) - 1) < 1e-10, `B ${R.by[nx + 20]}`);
  assert.ok(Math.abs(R.hy[nx + 20] / 8000 - 1) < 1e-9 && Math.abs(R.by[nx + 3]) < 1e-12 && R.info[4] < 1e-10);
  // coax: +100 A in r < 4 mm, −100 A in 12 mm < r < 15 mm (uniform over the cells each covers)
  const N = 120, L = 0.0345, d = L / N, m = N * N, mu = new Float64Array(m).fill(1), jj = new Float64Array(m), zz = new Float64Array(m);
  const r = c => Math.hypot((c % N + 0.5) * d - L / 2, (Math.floor(c / N) + 0.5) * d - L / 2);
  const inner = [], outer = []; for (let c = 0; c < m; c++) { const q = r(c); if (q < 0.004) inner.push(c); else if (q >= 0.012 && q < 0.015) outer.push(c); }
  inner.forEach(c => jj[c] = 100 / (inner.length * d * d)); outer.forEach(c => jj[c] = -100 / (outer.length * d * d));
  const C = run({ nx: N, ny: N, dx: d, dy: d }, { mur: mu, jz: jj, brx: zz, bry: zz, st: Float64Array.from([1, 1, 1, 1]), sa: new Float64Array(4) });
  assert.ok(C.info[0] === 1 && C.info[4] < 1e-9 && Math.abs(C.info[7]) < 1e-9);
  let e = 0; for (let c = 0; c < m; c++) { const q = r(c); if (q > 0.0052 && q < 0.0108) e = Math.max(e, Math.abs(C.bmag[c] * 2 * Math.PI * q / (mu0 * 100) - 1)); }
  assert.ok(e < 0.02, `coax B error ${e}`);
  const [a, b, c] = [0.004, 0.012, 0.015], Lex = mu0 / (2 * Math.PI) * (0.25 + Math.log(b / a) + c ** 4 * Math.log(c / b) / (c * c - b * b) ** 2 - (3 * c * c - b * b) / (4 * (c * c - b * b)));
  assert.ok(Math.abs(2 * C.info[3] / 1e4 / Lex - 1) < 0.01, `L ${2 * C.info[3] / 1e4} vs ${Lex}`);
});

test('round (r-z) mode: disc capacitor exact, uniform axial field exact, loop on its axis (rz flag of ws_es_solve / ws_mg_solve)', () => {
  const eps0 = W.ws_eps0(), mu0 = W.ws_mu0();
  // disc capacitor radius 3 cm, gap 1 cm of air, insulating rim: C = ε₀πR²/h for the whole disc
  const nx = 12, ny = 20, n = nx * ny, R0 = 0.03, h = 0.01, nan = new Float64Array(n).fill(NaN);
  const D = J.electro(W, { g: { nx, ny, dx: R0 / nx, dy: h / ny }, er: new Float64Array(n).fill(1), rho: new Float64Array(n), cv: nan, cid: new Float64Array(n).fill(-1), wall: null,
    st: Float64Array.from([1, 0, 1, 1]), sa: Float64Array.from([55, 0, 0, 100]), nc: 0, rz: 1 }, () => {});
  const Cd = eps0 * Math.PI * R0 * R0 / h;
  assert.ok(D.info[0] === 1 && Math.abs(-D.info[10] / 100 / Cd - 1) < 1e-10 && D.info[4] < 1e-10, `C ${-D.info[10] / 100} vs ${Cd}`);
  // the same arrays without the flag are a slab per metre (a different answer: the flag is read)
  const P = J.electro(W, { g: { nx, ny, dx: R0 / nx, dy: h / ny }, er: new Float64Array(n).fill(1), rho: new Float64Array(n), cv: nan, cid: new Float64Array(n).fill(-1), wall: null,
    st: Float64Array.from([0, 0, 1, 1]), sa: Float64Array.from([0, 0, 0, 100]), nc: 0 }, () => {});
  assert.ok(Math.abs(-P.info[10] / 100 / (eps0 * R0 / h) - 1) < 1e-10);
  // uniform axial field B₀ from a sheet current round the outer side: B exact, the potential is the flux πr²B₀
  const b0 = 0.2, mn = 10 * 8, z = new Float64Array(mn);
  const U = J.magneto(W, { g: { nx: 10, ny: 8, dx: 0.005, dy: 0.005 }, mur: new Float64Array(mn).fill(1), jz: z, brx: z, bry: z, st: Float64Array.from([1, 2, 0, 0]), sa: Float64Array.from([0, b0 / mu0, 0, 0]), rz: 1 }, () => {});
  for (let c = 0; c < mn; c++) { const r = (c % 10 + 0.5) * 0.005; assert.ok(Math.abs(U.by[c] / b0 - 1) < 1e-9 && Math.abs(U.bx[c]) < 1e-9 * b0 && Math.abs(U.A[c] / (Math.PI * r * r * b0) - 1) < 1e-8, `cell ${c}: ${U.by[c]} ${U.A[c]}`); }
  // a ring coil (r 4.5–5.5 cm, 1 cm tall, 1000 A-turns) in a 0.4 × 0.8 m box: B at its centre vs the exact section integral
  const N = 160, M = 2 * N, d = 0.0025, m = N * M, jj = new Float64Array(m), zz = new Float64Array(m);
  for (let c = 0; c < m; c++) { const r = (c % N + 0.5) * d, y = (Math.floor(c / N) + 0.5) * d; if (r > 0.045 && r < 0.055 && y > 0.395 && y < 0.405) jj[c] = 1000 / 1e-4; }
  const L = J.magneto(W, { g: { nx: N, ny: M, dx: d, dy: d }, mur: new Float64Array(m).fill(1), jz: jj, brx: zz, bry: zz, st: Float64Array.from([1, 1, 1, 1]), sa: new Float64Array(4), rz: 1 }, () => {});
  const F = (dd, r1, r2) => dd === 0 ? 0 : dd * Math.log((r2 + Math.hypot(r2, dd)) / (r1 + Math.hypot(r1, dd)));
  const Bex = 0.5 * mu0 * 1e7 * (F(0.00125 + 0.005, 0.045, 0.055) - F(0.00125 - 0.005, 0.045, 0.055)); // the cell centre just above the middle
  const bc = L.by[160 * N]; // row 160: y = 0.40125
  assert.ok(L.info[0] === 1 && L.info[4] < 1e-9 && Math.abs(bc / Bex - 1) < 5e-3, `loop B ${bc} vs ${Bex}`);
});

test('floating conductor: an uncharged then a charged slab between plates, potential found exactly (ws_es_solve_f, ws_es_potential)', () => {
  const eps0 = W.ws_eps0(), nx = 4, ny = 50, n = nx * ny, h = 0.01, w = 0.02, dy = h / ny;
  const cv = new Float64Array(n).fill(NaN), cid = new Float64Array(n).fill(-1);
  for (let c = 0; c < n; c++) { const y = (Math.floor(c / nx) + 0.5) * dy; if (y > 0.003 && y < 0.005) { cv[c] = 0; cid[c] = 0; } }
  const job = q => J.electro(W, { g: { nx, ny, dx: w / nx, dy }, er: new Float64Array(n).fill(1), rho: new Float64Array(n), cv, cid, wall: null,
    st: Float64Array.from([0, 0, 1, 1]), sa: Float64Array.from([0, 0, 0, 100]), nc: 1, fq: Float64Array.from([q]) }, () => {});
  const U = job(0);
  assert.ok(U.info[0] === 1 && Math.abs(U.Vc[0] - 37.5) < 1e-8 && Math.abs(U.Q[0]) < 1e-15, `V ${U.Vc[0]} Q ${U.Q[0]}`);
  const q = 1e-9, C = job(q), Vex = (q / w + eps0 * 100 / 0.005) / (eps0 / 0.003 + eps0 / 0.005);
  assert.ok(C.info[0] === 1 && Math.abs(C.Vc[0] / Vex - 1) < 1e-9 && Math.abs(C.Q[0] / q - 1) < 1e-9 && C.info[4] < 1e-9, `V ${C.Vc[0]} vs ${Vex}`);
  // held (no fq): the slab stays at 0 V and the potentials come back as set
  const H = J.electro(W, { g: { nx, ny, dx: w / nx, dy }, er: new Float64Array(n).fill(1), rho: new Float64Array(n), cv, cid, wall: null,
    st: Float64Array.from([0, 0, 1, 1]), sa: Float64Array.from([0, 0, 0, 100]), nc: 1 }, () => {});
  assert.ok(H.info[0] === 1 && H.Vc[0] === 0 && H.Q[0] < 0);
});

test('groundwater: Thiem steady well, Theis drawdown, layers in series, water balance (shared elliptic solver)', () => {
  const run = (g, X) => J.groundwater(W, { g, ...X }, () => {});
  // layers in series between two fixed heads: exact
  { const nx = 30, ny = 2, d = 10, n = nx * ny, tr = new Float64Array(n), z = new Float64Array(n);
    for (let c = 0; c < n; c++) tr[c] = (c % nx) < 10 ? 1e-3 : (c % nx) < 20 ? 1e-5 : 3e-4;
    const R = run({ nx, ny, dx: d, dy: d }, { tr, st: z.map(() => 1e-4), rch: z, hv: z.map(() => NaN), hid: z.map(() => -1), wall: new Float64Array(4 * n).fill(NaN), bt: Float64Array.from([1, 1, 0, 0]), ba: Float64Array.from([10, 4, 0, 0]), nw: 0, wells: null, nf: 0 });
    const q = 6 / (100 / 1e-3 + 100 / 1e-5 + 100 / 3e-4);
    assert.equal(R.info[0], 1);
    assert.ok(Math.abs(R.info[8] / (q * ny * d) - 1) < 1e-9, `inflow ${R.info[8]} vs ${q * ny * d}`);
    assert.ok(Math.abs(R.qx[15] / q - 1) < 1e-9 && R.info[3] < 1e-10); }
  // Theis: a well at the centre of a 2 km box, sides at 0 m, T 1e-3 m²/s, S 1e-3, Q 5 L/s; drawdown 100 m away
  { const N = 101, d = 2000 / N, n = N * N, T = 1e-3, Sc = 1e-3, Q = 0.005, c0 = 50 * N + 50, z = new Float64Array(n);
    const times = Float64Array.from({ length: 24 }, (_, k) => 100 * 10 ** (k / 10));
    const R = run({ nx: N, ny: N, dx: d, dy: d }, { tr: z.map(() => T), st: z.map(() => Sc), rch: z, hv: z.map(() => NaN), hid: z.map(() => -1), wall: null, bt: Float64Array.from([1, 1, 1, 1]), ba: new Float64Array(4),
      nw: 1, wells: Float64Array.from([c0, Q, 0.1]), nf: 0, times, sub: 8 });
    assert.equal(R.info[13], 1); assert.ok(R.info[15] < 1e-9, `balance ${R.info[15]}`);
    const k = 50 + Math.round(100 / d), r = (k - 50) * d; let e = 0;
    R.t.forEach((t, i) => { const u = r * r * Sc / (4 * T * t); if (u < 1) e = Math.max(e, Math.abs(-R.th[i * n + 50 * N + k] - Q / (4 * Math.PI * T) * W.ws_theis_w(u))); });
    const sEnd = Q / (4 * Math.PI * T) * W.ws_theis_w(r * r * Sc / (4 * T * R.t[R.t.length - 1]));
    assert.ok(e / sEnd < 5e-3, `Theis error ${e / sEnd}`);
    assert.ok(Math.abs(R.tstored[R.t.length - 1] / Q - 1) < 1e-4, `storage ${R.tstored[R.t.length - 1]}`); }
  assert.ok(Math.abs(W.ws_theis_w(1) - 0.2193839343955203) < 1e-14 && Math.abs(W.ws_peaceman(1, 1) - 0.14 * Math.SQRT2) < 1e-15);
});

const physics = new URL('../../Heat%20Transfer/src/physics.js', import.meta.url);
test('circuits: a netlist through ws_ckt_run, RC exact, RLC resonance, diode by Lambert W, parse errors reported', () => {
  const run = (text, method = 0, hs = 1) => {
    const b = new TextEncoder().encode(text), n8 = Math.ceil(b.length / 8) + 1, p = W.ws_alloc(n8);
    new Uint8Array(W.memory.buffer, p, b.length).set(b);
    const h = W.ws_ckt_run(p, b.length, method, hs); W.ws_free(p, n8); return h;
  };
  const text = (h, what, k = 0) => { const p = W.ws_alloc(64), n = W.ws_ckt_text(h, what, k, p, 512); const s = new TextDecoder().decode(new Uint8Array(W.memory.buffer, p, Math.min(n, 512)).slice()); W.ws_free(p, 64); return s; };
  const names = h => Array.from({ length: W.ws_ckt_get(h, 1) }, (_, k) => text(h, 1, k));
  // RC charging: max error, second order
  const rc = 'rc\nV1 in 0 DC 5\nR1 in out 1k\nC1 out 0 1u IC=0\n.tran 20u 5m UIC\n';
  const errs = [1, 0.5, 0.25].map(hs => {
    const h = run(rc, 0, hs); assert.equal(W.ws_ckt_get(h, 0), 1, text(h, 0));
    const n = W.ws_ckt_get(h, 2), k = names(h).indexOf('v(out)'), bt = W.ws_alloc(n), by = W.ws_alloc(n);
    W.ws_ckt_times(h, bt); W.ws_ckt_tran(h, k, by);
    const t = f64(bt, n), y = f64(by, n); let e = 0; for (let j = 0; j < n; j++) e = Math.max(e, Math.abs(y[j] - W.ws_ckt_exact(0, 5, 1e3, 1e-6, 0, t[j], 0)));
    W.ws_free(bt, n); W.ws_free(by, n); W.ws_ckt_free(h); return e;
  });
  assert.ok(errs[0] < 0.01, `${errs}`);
  assert.ok(Math.abs(Math.log2(errs[1] / errs[2]) - 2) < 0.15, `order ${Math.log2(errs[1] / errs[2])}`);
  // AC band-pass against the exact |H|
  let h = run('bp\nV1 in 0 AC 1\nL1 in a 10m\nC1 a out 100n\nR1 out 0 50\n.ac dec 20 100 100k\n');
  const nf = W.ws_ckt_get(h, 3), k = names(h).indexOf('v(out)'), bf = W.ws_alloc(nf), bm = W.ws_alloc(nf);
  W.ws_ckt_freqs(h, bf); W.ws_ckt_ac(h, k, 2, bm);
  let worst = 0; for (let j = 0; j < nf; j++) worst = Math.max(worst, Math.abs(f64(bm, nf)[j] - W.ws_ckt_exact(2, 50, 10e-3, 100e-9, f64(bf, nf)[j], 0, 0)));
  W.ws_free(bf, nf); W.ws_free(bm, nf); W.ws_ckt_free(h);
  assert.ok(nf === 61 && worst < 1e-9, `${nf} ${worst}`);
  // diode: the operating point equals Lambert W
  h = run('d\nV1 a 0 5\nR1 a b 1k\nD1 b 0 dm\n.model dm D(IS=1e-14 N=1)\n.op\n');
  const want = W.ws_ckt_exact(5, 5, 1e3, 1e-14, W.ws_ckt_exact(7, 0, 0, 0, 0, 0, 0), 0, 0), got = W.ws_ckt_op(h, names(h).indexOf('i(d1)'));
  assert.ok(Math.abs(got / want - 1) < 1e-8, `${got} vs ${want}`);
  assert.equal(W.ws_ckt_elem(h, 2, 0), 5); W.ws_ckt_free(h);
  // errors come back as text with the line
  h = run('bad\nR1 a 0 1k\nQ1 c b e npn\n');
  assert.equal(W.ws_ckt_get(h, 0), 0); assert.match(text(h, 0), /line 3.*bipolar/); W.ws_ckt_free(h);
});

test('coupled chain: I²R-heated bar, current → heat → stress against the closed forms', () => {
  const [L, H, V, sig, k, rc, E, nu, al, T0] = [0.1, 0.01, 0.01, 5.96e7, 401, 8933 * 385, 115e9, 0.34, 17e-6, 20];
  const nx = 40, ny = 4, n = nx * ny, q = sig * (V / L) ** 2;
  const buf = a => { const p = W.ws_alloc(a.length); f64(p, a.length).set(a); return p; };
  const fill = v => new Float64Array(n).fill(v);
  const run = (mech, tEnd) => {
    const cfg = new Float64Array(28); cfg.set([V, 0, NaN, NaN], 0); cfg.set(mech, 20); cfg[24] = mech[0] === 2 ? 0 : 2; cfg[25] = T0; cfg[26] = tEnd; cfg[27] = 5;
    const ps = [fill(1), fill(sig), fill(k), fill(rc), fill(E), fill(nu), fill(al), cfg].map(buf);
    const h = W.ws_chain_run(nx, ny, L / nx, H / ny, ...ps);
    const out = W.ws_alloc((nx + 1) * (ny + 1)), field = w => Array.from(f64(out, W.ws_chain_field(h, w, out)));
    const r = { ok: W.ws_chain_get(h, 0), P: W.ws_chain_get(h, 1), I: W.ws_chain_get(h, 2), t: W.ws_chain_get(h, 6), frames: W.ws_chain_hist(h, 0, 0), q: field(3), T: field(4), sx: field(5), ux: field(9) };
    W.ws_free(out, (nx + 1) * (ny + 1)); W.ws_chain_free(h);
    return r;
  };
  const near = (a, b, tol) => Math.abs(a - b) <= tol * Math.abs(b);
  const free = run([0, 0, 0, 0], 10), dT = q * 10 / rc;
  assert.equal(free.ok, 1);
  assert.ok(near(free.I, sig * V * H / L, 1e-9) && near(free.P, V * free.I, 1e-9), `I ${free.I}`);
  assert.ok(free.q.every(v => near(v, q, 1e-9)) && free.T.every(t => near(t - T0, dT, 1e-9)), `ΔT ${free.T[0] - T0} vs ${dT}`);
  assert.ok(near(free.ux[nx] - free.ux[0], al * dT * L, 1e-6) && free.frames === 6 && near(free.t, 10, 1e-12));
  const walls = run([2, 2, 2, 0], 10);
  assert.ok(walls.sx.every(s => near(s, -E * al * dT, 1e-6)), `σx ${walls.sx[0]} vs ${-E * al * dT}`);
});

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
