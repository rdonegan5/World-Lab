// WorldSim — web front end. No framework; solvers are in worldsim_core.wasm (Rust).
'use strict';
(async () => {
const $ = id => document.getElementById(id);

// ---------------------------------------------------------------- data
// Thermal: near 300 K, Incropera Tables A.1–A.6 (k W/mK, rho kg/m³, c J/kgK).
// Mechanical: E Pa, nu, at = thermal expansion 1/K (handbook values). fluid: not a solid.
const MAT = {
  copper:    { name: 'Copper', k: 401, rho: 8933, c: 385, E: 117e9, nu: 0.34, at: 16.5e-6, col: '#b87333' },
  aluminium: { name: 'Aluminium', k: 237, rho: 2702, c: 903, E: 70e9, nu: 0.33, at: 23.1e-6, col: '#a8b2bd' },
  steel:     { name: 'Carbon steel', k: 63.9, rho: 7832, c: 434, E: 200e9, nu: 0.29, at: 12e-6, col: '#6d7781' },
  stainless: { name: 'Stainless steel 304', k: 14.9, rho: 7900, c: 477, E: 193e9, nu: 0.29, at: 17.3e-6, col: '#8d99a3' },
  glass:     { name: 'Glass (plate)', k: 1.4, rho: 2500, c: 750, E: 70e9, nu: 0.22, at: 9e-6, col: '#9fd3d9' },
  concrete:  { name: 'Concrete', k: 1.4, rho: 2300, c: 880, E: 30e9, nu: 0.2, at: 10e-6, col: '#a9a39a' },
  wood:      { name: 'Wood (oak)', k: 0.17, rho: 545, c: 2385, E: 11e9, nu: 0.35, at: 5e-6, col: '#a0703c' },
  water:     { name: 'Water (still)', k: 0.613, rho: 997, c: 4179, E: 0, nu: 0, at: 0, fluid: true, col: '#3d7fd1' },
  air:       { name: 'Air (still)', k: 0.0263, rho: 1.161, c: 1007, E: 0, nu: 0, at: 0, fluid: true, col: '#d6e6f2' },
};
const alphaOf = m => MAT[m].k / (MAT[m].rho * MAT[m].c);
// heat edge conditions
const HBC = [
  { name: 'Insulated', col: '#9c9c9c', def: () => ({ t: 0, a: 0, b: 0 }) },
  { name: 'Fixed temperature', col: '#338ced', p: [['a', 'T', '°C', 'Surface held at this temperature']], def: () => ({ t: 1, a: 20, b: 0 }) },
  { name: 'Heat flux', col: '#e76624', p: [['a', 'q', 'W/m²', 'Positive = heat flowing into the body']], def: () => ({ t: 2, a: 1000, b: 0 }) },
  { name: 'Convection', col: '#0aac23', p: [['a', 'h', 'W/m²K', 'Still air 5–25, moving air 10–200, water 500–10 000'], ['b', 'T∞', '°C', 'Temperature of the fluid']], def: () => ({ t: 3, a: 10, b: 20 }) },
];
// deformation edge conditions
const MBC = [
  { name: 'Free', col: '#9c9c9c', def: () => ({ t: 0, a: 0, b: 0 }) },
  { name: 'Fixed', col: '#e24d8b', def: () => ({ t: 1, a: 0, b: 0 }) },
  { name: 'Roller', col: '#d28e05', def: () => ({ t: 2, a: 0, b: 0 }) },
  { name: 'Pressure', col: '#e76624', p: [['a', 'p', 'Pa', 'Pushes into the part; negative pulls']], def: () => ({ t: 3, a: 1e6, b: 0 }) },
  { name: 'Force', col: '#338ced', p: [['a', 'Fx', 'N/m', 'Total force per metre of depth, spread evenly over the edge'], ['b', 'Fy', 'N/m', 'Total force per metre of depth']], def: () => ({ t: 4, a: 0, b: -1000 }) },
  { name: 'Moment', col: '#00a888', p: [['a', 'M', 'N·m/m', 'Bending moment per metre of depth, applied as a linear stress across the edge']], def: () => ({ t: 5, a: 100, b: 0 }) },
];
const SERIES = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23']; // dark-mode categorical order
const CHROME = { surface: '#191919', ink: '#efefef', ink2: '#9c9c9c', grid: '#303030', axis: '#474747' };

// ---------------------------------------------------------------- wasm
const wasmBytes = await (await fetch('worldsim_core.wasm')).arrayBuffer();
const W = (await WebAssembly.instantiate(wasmBytes, {})).instance.exports;
const f64 = (ptr, n) => new Float64Array(W.memory.buffer, ptr, n);
function withBufs(arrays, fn) { // copy JS arrays into fresh WASM buffers for one call
  const ptrs = arrays.map(a => { const p = W.ws_alloc(a.length); f64(p, a.length).set(a); return p; });
  try { return fn(...ptrs); } finally { ptrs.forEach((p, i) => W.ws_free(p, arrays[i].length)); }
}

// ---------------------------------------------------------------- state
const S = {
  physics: 'heat', W: 0.1, H: 0.1, N: 80, shapes: [], probes: [],
  tool: 'select', snap: true, sel: null, draft: null, running: false, brush: null,
  speed: 10, tol: 1e-3, view: 'field', smooth: false, fit: false, preset: '',
  solid: { view: 'vm', scale: 0.5, plane: 'stress', gravity: false, thermal: 'none', dT: 100, Tref: 20 },
  touched: { material: false, edges: false },
};
const newEdge = () => ({ t: 3, a: 10, b: 20, m: { t: 0, a: 0, b: 0 } });
const cloneEdge = e => ({ t: e.t, a: e.a, b: e.b, m: { ...e.m } });

// ---------------------------------------------------------------- geometry
function pip(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function segDist(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
  const t = L2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
const signedArea = pts => pts.reduce((a, [x1, y1], i) => { const [x2, y2] = pts[(i + 1) % pts.length]; return a + x1 * y2 - x2 * y1; }, 0) / 2;
function edgeGeom(sh, e) { // length, unit tangent, outward normal, midpoint
  const P = sh.pts[e], Q = sh.pts[(e + 1) % sh.pts.length], L = Math.hypot(Q[0] - P[0], Q[1] - P[1]) || 1e-30;
  const t = [(Q[0] - P[0]) / L, (Q[1] - P[1]) / L], ccw = signedArea(sh.pts) > 0;
  const n = ccw ? [t[1], -t[0]] : [-t[1], t[0]];
  return { L, t, n, mid: [(P[0] + Q[0]) / 2, (P[1] + Q[1]) / 2] };
}
function dims(N) {
  const nx = N, ny = Math.max(1, Math.round(N * S.H / S.W));
  return { nx, ny, dx: S.W / nx, dy: S.H / ny };
}

// Rasterise shapes onto an N-across grid: materials, and which polygon edge each
// exterior cell face belongs to (nearest edge), plus each edge's total staircase length.
function rasterize(N) {
  const g = dims(N), n = g.nx * g.ny;
  const A = { g, n, inside: new Float64Array(n), owner: new Int32Array(n).fill(-1), fs: new Int32Array(4 * n).fill(-1), fe: new Int32Array(4 * n).fill(-1), flen: {} };
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    const x = (i + 0.5) * g.dx, y = (j + 0.5) * g.dy, c = j * g.nx + i;
    for (let s = S.shapes.length - 1; s >= 0; s--) if (pip(x, y, S.shapes[s].pts)) { A.owner[c] = s; A.inside[c] = 1; break; }
  }
  const ins = (i, j) => i >= 0 && j >= 0 && i < g.nx && j < g.ny && A.inside[j * g.nx + i] > 0;
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    const c = j * g.nx + i;
    if (!A.inside[c]) continue;
    const x = (i + 0.5) * g.dx, y = (j + 0.5) * g.dy;
    const faces = [[i - 1, j, x - g.dx / 2, y, g.dy], [i + 1, j, x + g.dx / 2, y, g.dy], [i, j - 1, x, y - g.dy / 2, g.dx], [i, j + 1, x, y + g.dy / 2, g.dx]];
    faces.forEach(([ni, nj, mx, my, len], d) => {
      if (ins(ni, nj)) return;
      let best = 1e300, bs = -1, be = -1;
      S.shapes.forEach((sh, s) => { for (let e = 0; e < sh.pts.length; e++) { const dd = segDist(mx, my, sh.pts[e], sh.pts[(e + 1) % sh.pts.length]); if (dd < best) { best = dd; bs = s; be = e; } } });
      A.fs[4 * c + d] = bs; A.fe[4 * c + d] = be;
      const key = bs + ':' + be; A.flen[key] = (A.flen[key] || 0) + len;
    });
  }
  return A;
}
const faceMid = (A, c, d) => { const { nx, dx, dy } = A.g, x = (c % nx + 0.5) * dx, y = (Math.floor(c / nx) + 0.5) * dy; return [x + (d === 0 ? -dx / 2 : d === 1 ? dx / 2 : 0), y + (d === 2 ? -dy / 2 : d === 3 ? dy / 2 : 0)]; };
// Staircase faces add up to more than a slanted edge's length: scale so the edge's total is right.
const edgeScale = (A, s, e) => edgeGeom(S.shapes[s], e).L / (A.flen[s + ':' + e] || 1);

// Heat arrays for raster A
function heatArrays(A) {
  const n = A.n, H = { k: new Float64Array(n).fill(1), rhoc: new Float64Array(n).fill(1), src: new Float64Array(n), t0: new Float64Array(n),
    bct: new Float64Array(4 * n), bca: new Float64Array(4 * n), bcb: new Float64Array(4 * n) };
  for (let c = 0; c < n; c++) {
    if (!A.inside[c]) continue;
    const sh = S.shapes[A.owner[c]], m = MAT[sh.mat];
    H.k[c] = m.k; H.rhoc[c] = m.rho * m.c; H.t0[c] = sh.T0; H.src[c] = sh.q || 0;
    for (let d = 0; d < 4; d++) {
      const s = A.fs[4 * c + d]; if (s < 0) continue;
      const e = A.fe[4 * c + d], bc = S.shapes[s].edges[e], sc = Math.min(1, edgeScale(A, s, e)), i = 4 * c + d;
      H.bct[i] = bc.t; H.bca[i] = bc.a; H.bcb[i] = bc.b;
      if (bc.t === 2) H.bca[i] = bc.a * sc;
      if (bc.t === 3 && bc.a > 0 && sc < 1) { const r = (d < 2 ? A.g.dx : A.g.dy) / (2 * m.k); H.bca[i] = 1 / ((1 / bc.a + r) / sc - r); }
    }
  }
  return H;
}

// ---------------------------------------------------------------- heat simulation
let sim = 0, cur = null, P = { n: -1 }, field = new Float64Array(0);
function buffers(n) {
  if (P.n === n) return;
  if (P.n >= 0) for (const [key, len] of [['inside', 1], ['k', 1], ['rhoc', 1], ['src', 1], ['t0', 1], ['field', 1], ['bct', 4], ['bca', 4], ['bcb', 4]]) W.ws_free(P[key], len * P.n);
  P = { n };
  for (const key of ['inside', 'k', 'rhoc', 'src', 't0', 'field']) P[key] = W.ws_alloc(n);
  for (const key of ['bct', 'bca', 'bcb']) P[key] = W.ws_alloc(4 * n);
}
function makeSim(A, handle, keep) {
  if (!handle) handle = W.ws_sim_new(A.g.nx, A.g.ny, A.g.dx, A.g.dy);
  const H = heatArrays(A);
  buffers(A.n);
  f64(P.inside, A.n).set(A.inside);
  for (const key of ['k', 'rhoc', 'src', 't0']) f64(P[key], A.n).set(H[key]);
  for (const key of ['bct', 'bca', 'bcb']) f64(P[key], 4 * A.n).set(H[key]);
  A.nb = W.ws_sim_setup(handle, P.inside, P.k, P.rhoc, P.src, P.t0, P.bct, P.bca, P.bcb, keep ? 1 : 0);
  return handle;
}
function readField(handle, A) { W.ws_sim_field(handle, P.field); return Float64Array.from(f64(P.field, A.n)); }
const get = what => sim ? W.ws_sim_get(sim, what) : 0;

let hist = { t: [], probes: [], err: [] }, E0 = 0;
function resetHistory() { hist = { t: [], probes: S.probes.map(() => []), err: [] }; E0 = get(6); sample(true); }

// Apply the current setup. keep=true keeps temperatures/time (BC or material edits).
function apply(keep) {
  const A = rasterize(S.N);
  const same = cur && cur.g.nx === A.g.nx && cur.g.ny === A.g.ny;
  if (!same && sim) { W.ws_sim_free(sim); sim = 0; }
  const tBefore = sim ? get(0) : 0;
  sim = makeSim(A, sim, keep && same);
  W.ws_sim_set_tol(sim, S.tol, 3);
  cur = A;
  field = readField(sim, cur);
  caseInfo = detectHeatCase();
  const restarted = !(keep && same) || (tBefore > 0 && get(0) === 0);
  if (restarted) { steadied = false; study = null; $('studyBody').innerHTML = ''; resetHistory(); } else E0 = get(6) - get(7);
  solveSolid();
  updateRange();
  renderAll(); saveHash();
}

// ---------------------------------------------------------------- deformation
let solid = null; // { A, disp, stress, info, case, err, vmax }
function solidArrays(A, thermalField) {
  const n = A.n, inside = new Float64Array(n), E = new Float64Array(n), nu = new Float64Array(n), rho = new Float64Array(n), al = new Float64Array(n), dT = new Float64Array(n);
  const bct = new Float64Array(4 * n), bca = new Float64Array(4 * n), bcb = new Float64Array(4 * n);
  let supports = 0;
  for (let c = 0; c < n; c++) {
    if (!A.inside[c]) continue;
    const m = MAT[S.shapes[A.owner[c]].mat];
    if (m.fluid) continue;
    inside[c] = 1; E[c] = m.E; nu[c] = m.nu; rho[c] = m.rho; al[c] = m.at;
    dT[c] = S.solid.thermal === 'uniform' ? S.solid.dT : S.solid.thermal === 'heat' && thermalField ? thermalField[c] - S.solid.Tref : 0;
  }
  const { nx, ny } = A.g;
  for (let c = 0; c < n; c++) {
    if (!inside[c]) continue;
    const i = c % nx, j = Math.floor(c / nx);
    const nbIn = [i > 0 && inside[c - 1], i + 1 < nx && inside[c + 1], j > 0 && inside[c - nx], j + 1 < ny && inside[c + nx]];
    for (let d = 0; d < 4; d++) {
      if (nbIn[d]) continue;
      const s = A.fs[4 * c + d], e = A.fe[4 * c + d];
      if (s < 0) continue; // face against a fluid cell: free
      const bc = S.shapes[s].edges[e].m, k = 4 * c + d;
      if (bc.t === 1 || bc.t === 2) { bct[k] = bc.t; supports++; continue; }
      if (bc.t < 3) continue;
      const g = edgeGeom(S.shapes[s], e), sc = edgeScale(A, s, e);
      let tx = 0, ty = 0;
      if (bc.t === 3) { tx = -bc.a * g.n[0]; ty = -bc.a * g.n[1]; }
      else if (bc.t === 4) { tx = bc.a / g.L; ty = bc.b / g.L; }
      else if (bc.t === 5) { // linear normal stress M·s/I, s along the edge (upwards, or rightwards on horizontal edges)
        let tt = g.t; if (tt[1] < -1e-12 || (Math.abs(tt[1]) <= 1e-12 && tt[0] < 0)) tt = [-tt[0], -tt[1]];
        const [mx, my] = faceMid(A, c, d), sCoord = (mx - g.mid[0]) * tt[0] + (my - g.mid[1]) * tt[1];
        const sig = bc.a * sCoord / (g.L ** 3 / 12);
        tx = sig * g.n[0]; ty = sig * g.n[1];
      }
      bct[k] = 3; bca[k] = tx * sc; bcb[k] = ty * sc;
    }
  }
  return { inside, E, nu, rho, al, dT, bct, bca, bcb, supports };
}
function runSolid(A, thermalField) {
  const X = solidArrays(A, thermalField);
  const flags = (S.solid.plane === 'strain' ? 1 : 0) | (X.supports === 0 ? 2 : 0);
  const g = S.solid.gravity ? -9.81 : 0;
  const h = withBufs([X.inside, X.E, X.nu, X.rho, X.al, X.dT, X.bct, X.bca, X.bcb], (...p) => W.ws_solid_solve(A.g.nx, A.g.ny, A.g.dx, A.g.dy, ...p, 0, g, flags));
  const nn = (A.g.nx + 1) * (A.g.ny + 1);
  const disp = withBufs([new Float64Array(2 * nn)], p => { W.ws_solid_disp(h, p); return Float64Array.from(f64(p, 2 * nn)); });
  const stress = withBufs([new Float64Array(4 * A.n)], p => { W.ws_solid_stress(h, p); return Float64Array.from(f64(p, 4 * A.n)); });
  const info = Object.fromEntries(['ok', 'cg', 'res', 'rx', 'ry', 'fx', 'fy', 'energy', 'ndof', 'fixed'].map((k, i) => [k, W.ws_solid_get(h, i)]));
  W.ws_solid_free(h);
  info.freeBody = !!(flags & 2); info.supports = X.supports;
  let vmax = 0; for (let c = 0; c < A.n; c++) if (Number.isFinite(stress[4 * c + 3])) vmax = Math.max(vmax, stress[4 * c + 3]);
  return { A, X, disp, stress, info, vmax };
}
function solveSolid() {
  if (S.physics !== 'solid' || !cur) return;
  solid = runSolid(cur, field);
  solid.case = detectSolidCase();
  solid.err = solid.case ? solidError(solid.case, solid) : null;
  solidRange();
}
let srange = [0, 1], dmax = 0;
function solidRange() {
  if (!solid) return;
  let amax = 0; for (const x of solidValues()) if (Number.isFinite(x)) amax = Math.max(amax, Math.abs(x));
  amax ||= 1;
  srange = S.solid.view === 'vm' || S.solid.view === 'disp' ? [0, amax] : [-amax, amax];
  dmax = 0; for (let i = 0; i < solid.disp.length; i += 2) if (Number.isFinite(solid.disp[i])) dmax = Math.max(dmax, Math.hypot(solid.disp[i], solid.disp[i + 1]));
  $('defScaleTxt').textContent = dmax ? fmtE(defFactor()) : '';
}
function solidValues() { // per cell, for the selected view
  const { A, stress, disp } = solid, out = new Float64Array(A.n).fill(NaN), k = { sx: 0, sy: 1, txy: 2, vm: 3 }[S.solid.view];
  const { nx } = A.g;
  for (let c = 0; c < A.n; c++) {
    if (!Number.isFinite(stress[4 * c + 3])) continue;
    if (S.solid.view === 'disp') {
      const i = c % nx, j = Math.floor(c / nx), q = j * (nx + 1) + i;
      out[c] = [q, q + 1, q + nx + 2, q + nx + 1].reduce((s, p) => s + Math.hypot(disp[2 * p], disp[2 * p + 1]), 0) / 4;
    } else out[c] = stress[4 * c + k];
  }
  return out;
}
// drawing magnification: at the slider's middle the largest displacement is drawn as 8% of the domain
const defFactor = () => dmax > 0 ? S.solid.scale * 2 * 0.08 * Math.max(S.W, S.H) / dmax : 0;

// ---------------------------------------------------------------- analytic cases: heat
let caseInfo = null, study = null, studying = false, steadied = false;
const near = (a, b, tol) => Math.abs(a - b) <= tol;
function fullRect() {
  if (S.shapes.length !== 1) return null;
  const s = S.shapes[0], tol = 1e-9 * Math.max(S.W, S.H);
  const want = [[0, 0], [S.W, 0], [S.W, S.H], [0, S.H]];
  return s.pts.length === 4 && s.pts.every((p, i) => near(p[0], want[i][0], tol) && near(p[1], want[i][1], tol)) ? s : null;
}
function detectHeatCase() {
  const s = fullRect(); if (!s || s.q) return null;
  const m = MAT[s.mat], alpha = alphaOf(s.mat), T0 = s.T0;
  const [B, R, T, L] = s.edges;
  const ins = e => e.t === 0, fix = e => e.t === 1, conv = e => e.t === 3;
  const base = { alpha, T0, k: m.k };
  if ([B, R, T, L].every(fix) && [R, T, L].every(e => e.a === B.a))
    return { ...base, kind: 'plate', Ts: B.a, name: '2D plate, all edges at fixed T', formula: 'θ = θ₁(x/W, αt/W²)·θ₁(y/H, αt/H²), θ₁ = Σ 4/(nπ) sin(nπξ) e^(−n²π²Fo)' };
  const slab = (axis, a, b, o1, o2) => fix(a) && fix(b) && a.a === b.a && ins(o1) && ins(o2) &&
    { ...base, kind: 'slab', axis, Ts: a.a, name: `1D slab along ${axis}, both faces at ${a.a} °C`, formula: 'θ = Σ 4/(nπ) sin(nπξ) e^(−n²π²Fo)' };
  const wall = (axis, surf, centre, flip, o1, o2) => conv(surf) && ins(centre) && ins(o1) && ins(o2) && surf.a > 0 &&
    { ...base, kind: 'wall', axis, flip, h: surf.a, Tinf: surf.b, name: `Plane wall along ${axis}, convection on one face (other face = symmetry plane)`, formula: 'θ = Σ 4 sin λₙ/(2λₙ + sin 2λₙ) e^(−λₙ²Fo) cos(λₙξ), λₙ tan λₙ = Bi' };
  const semi = (axis, f, flip, o1, o2, o3) => fix(f) && ins(o1) && ins(o2) && ins(o3) &&
    { ...base, kind: 'semi', axis, flip, Ts: f.a, name: `Semi-infinite solid along ${axis}, surface suddenly at ${f.a} °C`, formula: 'T = Tₛ + (T₀ − Tₛ) erf(x / 2√(αt))' };
  return slab('x', L, R, B, T) || slab('y', B, T, L, R) ||
    wall('x', R, L, false, B, T) || wall('x', L, R, true, B, T) || wall('y', T, B, false, L, R) || wall('y', B, T, true, L, R) ||
    semi('x', L, false, R, B, T) || semi('x', R, true, L, B, T) || semi('y', B, false, T, L, R) || semi('y', T, true, B, L, R) || null;
}
function exactField(cs, A, t) {
  if (!cs || !(t > 0)) return null;
  const { nx, ny, dx, dy } = A.g, out = new Float64Array(A.n).fill(NaN);
  const xs = i => (i + 0.5) * dx, ys = j => (j + 0.5) * dy;
  let valid = true, note = '';
  if (cs.kind === 'plate') {
    const cx = Array.from({ length: nx }, (_, i) => W.ws_slab_theta(xs(i) / S.W, cs.alpha * t / S.W ** 2));
    const cy = Array.from({ length: ny }, (_, j) => W.ws_slab_theta(ys(j) / S.H, cs.alpha * t / S.H ** 2));
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) out[j * nx + i] = cs.Ts + (cs.T0 - cs.Ts) * cx[i] * cy[j];
    return { T: out, valid, note, dT: Math.abs(cs.T0 - cs.Ts), params: `Fo = ${(cs.alpha * t / Math.max(S.W, S.H) ** 2).toPrecision(3)}` };
  }
  const len = cs.axis === 'x' ? S.W : S.H, n1 = cs.axis === 'x' ? nx : ny, pos = cs.axis === 'x' ? xs : ys;
  const Fo = cs.alpha * t / len ** 2;
  let prof, dT = 1, params = '';
  if (cs.kind === 'slab') {
    prof = Array.from({ length: n1 }, (_, i) => cs.Ts + (cs.T0 - cs.Ts) * W.ws_slab_theta(pos(i) / len, Fo));
    dT = Math.abs(cs.T0 - cs.Ts); params = `Fo = αt/L² = ${Fo.toPrecision(3)}`;
  } else if (cs.kind === 'wall') {
    const Bi = cs.h * len / cs.k;
    prof = Array.from({ length: n1 }, (_, i) => { const xi = pos(i) / len; return cs.Tinf + (cs.T0 - cs.Tinf) * W.ws_wall_theta(cs.flip ? 1 - xi : xi, Bi, Fo); });
    dT = Math.abs(cs.T0 - cs.Tinf); params = `Bi = hL/k = ${Bi.toPrecision(3)}, Fo = ${Fo.toPrecision(3)}`;
  } else {
    const s = 2 * Math.sqrt(cs.alpha * t);
    prof = Array.from({ length: n1 }, (_, i) => { const d = cs.flip ? len - pos(i) : pos(i); return cs.Ts + (cs.T0 - cs.Ts) * W.ws_erf(d / s); });
    dT = Math.abs(cs.T0 - cs.Ts);
    valid = W.ws_erfc(len / s) < 1e-3;
    params = `penetration 2√(αt) = ${fmtLen(s)}`;
    if (!valid) note = 'Heat has reached the far edge, so the body is no longer "semi-infinite": the erf solution stops applying.';
  }
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) out[j * nx + i] = prof[cs.axis === 'x' ? i : j];
  return { T: out, valid, note, dT, params };
}
function errorsOf(T, ex, A) {
  let mx = 0, s2 = 0, n = 0;
  for (let c = 0; c < A.n; c++) if (A.inside[c]) { const e = Math.abs(T[c] - ex[c]); mx = Math.max(mx, e); s2 += e * e; n++; }
  return { max: mx, rms: Math.sqrt(s2 / Math.max(n, 1)) };
}

// ---------------------------------------------------------------- analytic cases: deformation
function detectSolidCase() {
  const s = fullRect(); if (!s || S.solid.gravity || S.solid.thermal === 'heat') return null;
  const m = MAT[s.mat]; if (m.fluid) return null;
  const [B, R, T, L] = s.edges.map(e => e.m), dT = S.solid.thermal === 'uniform' ? S.solid.dT : 0;
  const strain = S.solid.plane === 'strain', E = m.E, nu = m.nu, at = m.at;
  if (L.t === 2 && B.t === 2 && T.t === 0 && (R.t === 0 || R.t === 3 || (R.t === 4 && R.b === 0))) {
    const s0 = R.t === 3 ? -R.a : R.t === 4 ? R.a / S.H : 0;
    if (s0 === 0 && dT === 0) return null;
    const ex = strain ? s0 * (1 - nu * nu) / E + (1 + nu) * at * dT : s0 / E + at * dT;
    const ey = strain ? -nu * (1 + nu) * s0 / E + (1 + nu) * at * dT : -nu * s0 / E + at * dT;
    return { kind: 'patch', badge: 'exact', name: s0 ? 'Bar in uniform tension (symmetry rollers on two sides)' : 'Free thermal expansion (symmetry rollers on two sides)',
      formula: `σx = ${fmtPa(s0)}, σy = τxy = 0; u = εx·x, v = εy·y with εx = ${fmtE(ex)}, εy = ${fmtE(ey)}`, s0, ex, ey };
  }
  if (B.t === 0 && T.t === 0 && L.t === 5 && R.t === 5 && L.a === R.a && dT === 0) {
    const I = S.H ** 3 / 12;
    return { kind: 'bending', badge: 'exact', name: 'Pure bending (equal end moments, free body)', formula: 'σx = M·(y − H/2)/I, I = H³/12, σy = τxy = 0', M: L.a, I };
  }
  if (L.t === 1 && R.t === 4 && R.a === 0 && R.b !== 0 && B.t === 0 && T.t === 0 && dT === 0) {
    const I = S.H ** 3 / 12, Ep = strain ? E / (1 - nu * nu) : E, G = E / (2 * (1 + nu));
    const beam = R.b * S.W ** 3 / (3 * Ep * I) + R.b * S.W / (5 / 6 * G * S.H);
    return { kind: 'cantilever', badge: 'ref', name: 'Cantilever with an end load vs Timoshenko beam theory', formula: 'δ = PL³/3EI + PL/κGA, κ = 5/6 (a fully clamped end differs by ≈1%)', beam };
  }
  return null;
}
function solidError(cs, R) {
  const { A, stress, disp } = R, { nx, ny, dx, dy } = A.g;
  if (cs.kind === 'patch') {
    let es = 0, eu = 0, umax = 0;
    for (let c = 0; c < A.n; c++) if (Number.isFinite(stress[4 * c])) es = Math.max(es, Math.abs(stress[4 * c] - cs.s0), Math.abs(stress[4 * c + 1]), Math.abs(stress[4 * c + 2]));
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
      const q = j * (nx + 1) + i; if (!Number.isFinite(disp[2 * q])) continue;
      const u = cs.ex * i * dx, v = cs.ey * j * dy; umax = Math.max(umax, Math.hypot(u, v));
      eu = Math.max(eu, Math.abs(disp[2 * q] - u), Math.abs(disp[2 * q + 1] - v));
    }
    return { main: eu / (umax || 1), label: 'max displacement error, relative', extra: `max stress error ${fmtPa(es)} · largest displacement ${fmtLen(umax)}` };
  }
  if (cs.kind === 'bending') {
    let e = 0; const smax = Math.abs(cs.M) * S.H / 2 / cs.I;
    for (let c = 0; c < A.n; c++) {
      const x = (c % nx + 0.5) * dx; if (!Number.isFinite(stress[4 * c]) || x < S.W / 4 || x > 3 * S.W / 4) continue; // away from the loaded ends (Saint-Venant)
      const y = (Math.floor(c / nx) + 0.5) * dy; e = Math.max(e, Math.abs(stress[4 * c] - cs.M * (y - S.H / 2) / cs.I));
    }
    return { main: e / smax, label: 'max σx error / peak stress, middle half', extra: `peak bending stress ${fmtPa(smax)}; near the ends the load is applied face by face, so stresses there differ (Saint-Venant)` };
  }
  let tip = 0, n = 0;
  for (let j = 0; j <= ny; j++) { const q = j * (nx + 1) + nx; if (Number.isFinite(disp[2 * q + 1])) { tip += disp[2 * q + 1]; n++; } }
  tip /= n || 1;
  return { main: Math.abs(tip - cs.beam) / Math.abs(cs.beam), label: 'tip deflection vs beam theory', extra: `simulation ${fmtLen(Math.abs(tip))} · beam theory ${fmtLen(Math.abs(cs.beam))}`, tip };
}

// ---------------------------------------------------------------- formatting
function fmtTime(s) {
  if (!(s > 0)) return '0 s';
  if (s < 1e-3) return (s * 1e6).toPrecision(3) + ' µs';
  if (s < 1) return (s * 1e3).toPrecision(3) + ' ms';
  if (s < 120) return s.toPrecision(3) + ' s';
  if (s < 7200) return (s / 60).toPrecision(3) + ' min';
  if (s < 172800) return (s / 3600).toPrecision(3) + ' h';
  return (s / 86400).toPrecision(3) + ' days';
}
function fmtLen(m) {
  const a = Math.abs(m);
  return a === 0 ? '0' : a < 1e-6 ? (m * 1e9).toPrecision(3) + ' nm' : a < 1e-3 ? (m * 1e6).toPrecision(3) + ' µm' : a < 0.01 ? (m * 1000).toPrecision(3) + ' mm' : a < 1 ? (m * 100).toPrecision(3) + ' cm' : m.toPrecision(3) + ' m';
}
function fmtPa(p) { const a = Math.abs(p); return a >= 1e9 ? (p / 1e9).toPrecision(3) + ' GPa' : a >= 1e6 ? (p / 1e6).toPrecision(3) + ' MPa' : a >= 1e3 ? (p / 1e3).toPrecision(3) + ' kPa' : p.toPrecision(3) + ' Pa'; }
const fmtT = v => (Math.abs(v) >= 1000 ? v.toFixed(0) : v.toPrecision(4)) + ' °C';
const fmtE = v => v === 0 ? '0' : Math.abs(v) < 1e-2 || Math.abs(v) >= 1e5 ? v.toExponential(2) : v.toPrecision(3);

// ---------------------------------------------------------------- view transform
const cv = $('stage'), ctx = cv.getContext('2d');
let view = { sc: 1, ox: 0, oy: 0, dpr: 1 };
function layout() {
  const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
  const m = 28, wAvail = r.width - 2 * m - 90, hAvail = r.height - 2 * m;
  const sc = Math.max(1, Math.min(wAvail / S.W, hAvail / S.H));
  view = { sc, ox: m + (wAvail - S.W * sc) / 2, oy: m + (hAvail - S.H * sc) / 2, dpr };
  const lb = $('legendBar'); lb.width = 18 * dpr; lb.height = lb.getBoundingClientRect().height * dpr;
}
const toPx = (x, y) => [view.ox + x * view.sc, view.oy + (S.H - y) * view.sc];
const fromPx = (px, py) => [(px - view.ox) / view.sc, S.H - (py - view.oy) / view.sc];

// ---------------------------------------------------------------- colour maps
const lut = stops => {
  const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const cs = stops.map(rgb), out = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const u = i / 255 * (cs.length - 1), k = Math.min(cs.length - 2, Math.floor(u)), f = u - k;
    for (let ch = 0; ch < 3; ch++) out[3 * i + ch] = cs[k][ch] + (cs[k + 1][ch] - cs[k][ch]) * f;
  }
  return out;
};
const DIVERGING = lut(['#0e3d7e', '#1b64be', '#338ced', '#84b9f3', '#d9d9d9', '#f5a493', '#eb6263', '#c42f30', '#7d1416']); // cold/negative ↔ hot/positive
const SEQUENTIAL = lut(['#2f2950', '#3b2f73', '#5a46b0', '#7f6be0', '#a99af0', '#d6cefa', '#f6f3ff']); // magnitudes (one hue, dark → light)
const curLut = () => S.physics === 'solid' && (S.solid.view === 'vm' || S.solid.view === 'disp') ? SEQUENTIAL : DIVERGING;
let range = [0, 1];
function updateRange() {
  let lo = Infinity, hi = -Infinity;
  const add = v => { if (isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); } };
  if (S.fit) {
    for (const v of field) add(v);
    if (hi - lo < 1e-6) { const m = isFinite(lo) ? (lo + hi) / 2 : 20; lo = m - 0.5; hi = m + 0.5; }
    range = [lo, hi]; return;
  }
  for (const s of S.shapes) { add(s.T0); for (const e of s.edges) { if (e.t === 1) add(e.a); if (e.t === 3) add(e.b); } }
  for (const v of field) add(v);
  if (!(hi > lo)) { lo = (isFinite(lo) ? lo : 20) - 1; hi = lo + 2; }
  range = [lo, hi];
}

// ---------------------------------------------------------------- drawing
const off = document.createElement('canvas'), offCtx = off.getContext('2d');
const rgbOf = (L, v, [lo, hi]) => { const q = Math.max(0, Math.min(255, Math.round((v - lo) / (hi - lo) * 255))); return `rgb(${L[3 * q]},${L[3 * q + 1]},${L[3 * q + 2]})`; };
const showSolidField = () => S.physics === 'solid' && solid && S.view === 'field';
function draw() {
  const d = view.dpr;
  ctx.setTransform(d, 0, 0, d, 0, 0);
  const r = cv.getBoundingClientRect();
  ctx.fillStyle = CHROME.surface; ctx.fillRect(0, 0, r.width, r.height);
  const [x0, y0] = toPx(0, S.H), wpx = S.W * view.sc, hpx = S.H * view.sc;
  ctx.fillStyle = '#111'; ctx.fillRect(x0, y0, wpx, hpx);
  ctx.strokeStyle = CHROME.grid; ctx.lineWidth = 1;
  const step = niceStep(Math.max(S.W, S.H) / 10);
  ctx.beginPath();
  for (let x = 0; x <= S.W + 1e-12; x += step) { const [px] = toPx(x, 0); ctx.moveTo(px, y0); ctx.lineTo(px, y0 + hpx); }
  for (let y = 0; y <= S.H + 1e-12; y += step) { const [, py] = toPx(0, y); ctx.moveTo(x0, py); ctx.lineTo(x0 + wpx, py); }
  ctx.stroke();
  ctx.fillStyle = CHROME.ink2; ctx.font = '11px system-ui'; ctx.textAlign = 'left';
  ctx.fillText(`${fmtLen(S.W)} × ${fmtLen(S.H)} · grid lines every ${fmtLen(step)}`, x0, y0 - 8);

  if (cur && cur.nb > 0) {
    if (showSolidField()) drawSolid();
    else {
      const { nx, ny } = cur.g;
      off.width = nx; off.height = ny;
      const img = offCtx.createImageData(nx, ny), px = img.data;
      const [lo, hi] = range, inv = 255 / (hi - lo), matView = S.view === 'mat' || S.physics !== 'heat';
      for (let r2 = 0; r2 < ny; r2++) {
        const j = ny - 1 - r2;
        for (let i = 0; i < nx; i++) {
          const c = j * nx + i, o = 4 * (r2 * nx + i);
          if (!cur.inside[c]) { px[o + 3] = 0; continue; }
          if (matView) {
            const col = MAT[S.shapes[cur.owner[c]].mat].col;
            px[o] = parseInt(col.slice(1, 3), 16); px[o + 1] = parseInt(col.slice(3, 5), 16); px[o + 2] = parseInt(col.slice(5, 7), 16);
          } else {
            const q = Math.max(0, Math.min(255, Math.round((field[c] - lo) * inv)));
            px[o] = DIVERGING[3 * q]; px[o + 1] = DIVERGING[3 * q + 1]; px[o + 2] = DIVERGING[3 * q + 2];
          }
          px[o + 3] = 255;
        }
      }
      offCtx.putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = S.smooth;
      ctx.drawImage(off, x0, y0, wpx, hpx);
    }
  }
  // edges, coloured by the condition of the current physics
  const COLS = S.physics === 'solid' ? MBC : HBC;
  S.shapes.forEach((sh, s) => {
    sh.pts.forEach((p, e) => {
      const q = sh.pts[(e + 1) % sh.pts.length], sel = S.sel && S.sel.s === s && S.sel.e === e;
      const [ax, ay] = toPx(...p), [bx, by] = toPx(...q);
      const bc = S.physics === 'solid' ? sh.edges[e].m : sh.edges[e];
      if (sel) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 7; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); }
      ctx.strokeStyle = COLS[bc.t].col; ctx.lineWidth = sel ? 4 : bc.t ? 3 : 1.5;
      if (showSolidField()) ctx.setLineDash([5, 4]); // undeformed outline
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
      ctx.setLineDash([]);
      if (S.physics === 'solid') drawMechGlyph(sh, e, bc);
    });
    if (S.sel && S.sel.s === s && S.sel.e == null) {
      ctx.setLineDash([5, 4]); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
      ctx.beginPath(); sh.pts.forEach((p, i) => { const [x, y] = toPx(...p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.closePath(); ctx.stroke();
      ctx.setLineDash([]);
    }
  });
  if (S.draft) {
    const pts = S.draft.preview || S.draft.pts;
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]);
    ctx.beginPath(); pts.forEach((p, i) => { const [x, y] = toPx(...p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    if (S.draft.kind !== 'poly') ctx.closePath();
    ctx.stroke(); ctx.setLineDash([]);
    for (const p of S.draft.pts) { const [x, y] = toPx(...p); ctx.fillStyle = '#fff'; ctx.fillRect(x - 3, y - 3, 6, 6); }
  }
  S.probes.forEach((p, k) => {
    const [x, y] = toPx(p.x, p.y);
    ctx.fillStyle = SERIES[k]; ctx.strokeStyle = CHROME.surface; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x, y, 6, 0, 7); ctx.fill(); ctx.stroke();
    ctx.fillStyle = CHROME.ink; ctx.font = '600 11px system-ui'; ctx.textAlign = 'left';
    ctx.fillText(`P${k + 1}`, x + 9, y - 6);
  });
  drawLegend();
}
// arrows for loads, hatching for supports, so the setup reads at a glance
function drawMechGlyph(sh, e, bc) {
  if (bc.t === 0) return;
  const g = edgeGeom(sh, e), col = MBC[bc.t].col, n = 5, P0 = sh.pts[e], Q0 = sh.pts[(e + 1) % sh.pts.length];
  ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1.5;
  const nx = g.n[0], ny = -g.n[1]; // screen y points down
  for (let k = 0; k < n; k++) {
    const f = (k + 0.5) / n, [px, py] = toPx(P0[0] + (Q0[0] - P0[0]) * f, P0[1] + (Q0[1] - P0[1]) * f);
    if (bc.t === 1 || bc.t === 2) {
      ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(px + 9 * nx - 5 * ny, py + 9 * ny + 5 * nx); ctx.stroke();
      if (bc.t === 2) { ctx.beginPath(); ctx.arc(px + 5 * nx, py + 5 * ny, 2.5, 0, 7); ctx.stroke(); }
      continue;
    }
    let dx, dy, len = 14, inward = true;
    if (bc.t === 3) { const sg = Math.sign(bc.a || 1); dx = -nx * sg; dy = -ny * sg; }
    else if (bc.t === 4) { const m = Math.hypot(bc.a, bc.b) || 1; dx = bc.a / m; dy = -bc.b / m; }
    else { const s = (f - 0.5) * 2, sg = Math.sign(bc.a || 1); dx = nx * Math.sign(s) * sg; dy = ny * Math.sign(s) * sg; len = 3 + 14 * Math.abs(s); inward = false; }
    // pushing arrows end on the edge; outward (pulling) arrows start on it
    const pull = inward && dx * nx + dy * ny > 0;
    const sx = inward && !pull ? px - dx * len : px, sy = inward && !pull ? py - dy * len : py;
    const ex = sx + dx * len, ey = sy + dy * len;
    ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(ex, ey); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(ex, ey); ctx.lineTo(ex - 5 * dx + 3 * dy, ey - 5 * dy - 3 * dx); ctx.lineTo(ex - 5 * dx - 3 * dy, ey - 5 * dy + 3 * dx); ctx.fill();
  }
}
function drawSolid() {
  const { A, disp } = solid, { nx, dx, dy } = A.g, vals = solidValues(), f = defFactor(), L = curLut();
  const pos = q => { const i = q % (nx + 1), j = Math.floor(q / (nx + 1)); return toPx(i * dx + f * disp[2 * q], j * dy + f * disp[2 * q + 1]); };
  ctx.lineWidth = 0.6;
  for (let c = 0; c < A.n; c++) {
    if (!Number.isFinite(vals[c])) continue;
    const i = c % nx, j = Math.floor(c / nx), q0 = j * (nx + 1) + i;
    const a = pos(q0), b = pos(q0 + 1), cc = pos(q0 + nx + 2), dd = pos(q0 + nx + 1);
    ctx.fillStyle = ctx.strokeStyle = rgbOf(L, vals[c], srange);
    ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.lineTo(...cc); ctx.lineTo(...dd); ctx.closePath(); ctx.fill(); ctx.stroke();
  }
}
function niceStep(raw) { const p = 10 ** Math.floor(Math.log10(raw)), f = raw / p; return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p; }
function drawLegend() {
  const lb = $('legendBar'), c2 = lb.getContext('2d'), h = lb.height, w = lb.width, cr = cv.getBoundingClientRect();
  c2.clearRect(0, 0, w, h);
  if (!S.shapes.length) return;
  const matLegend = S.view === 'mat' || (S.physics === 'solid' && !solid);
  if (matLegend) {
    const used = [...new Set(S.shapes.map(s => s.mat))];
    ctx.font = '12px system-ui'; ctx.textAlign = 'right';
    used.forEach((m, i) => { const y = 18 + i * 18, x = cr.width - 12; ctx.fillStyle = MAT[m].col; ctx.fillRect(x - 12, y - 9, 12, 12); ctx.fillStyle = CHROME.ink; ctx.fillText(MAT[m].name + (S.physics === 'solid' && MAT[m].fluid ? ' (not solid)' : ''), x - 18, y + 1); });
    return;
  }
  const L = curLut(), rg = S.physics === 'solid' ? srange : range;
  for (let y = 0; y < h; y++) { const q = Math.round(255 * (1 - y / (h - 1))); c2.fillStyle = `rgb(${L[3 * q]},${L[3 * q + 1]},${L[3 * q + 2]})`; c2.fillRect(0, y, w, 1); }
  const r = lb.getBoundingClientRect();
  ctx.fillStyle = CHROME.ink2; ctx.font = '11px system-ui'; ctx.textAlign = 'right';
  const lx = r.left - cr.left - 4;
  const fmt = S.physics === 'solid' ? (S.solid.view === 'disp' ? fmtLen : fmtPa) : v => v.toPrecision(4) + ' °C';
  for (let k = 0; k <= 4; k++) { const v = rg[1] - (rg[1] - rg[0]) * k / 4, y = r.top - cr.top + r.height * k / 4; ctx.fillText(fmt(v), lx, y + 4); }
  ctx.fillStyle = CHROME.ink;
  ctx.fillText(S.physics === 'solid' ? $('solidView').selectedOptions[0].text : 'temperature', cr.width - 10, 16);
}

// ---------------------------------------------------------------- charts
function drawChart(canvas, { series, ylabel, logY, hover, empty }) {
  const d = window.devicePixelRatio || 1, r = canvas.getBoundingClientRect();
  if (!r.width) return;
  canvas.width = Math.round(r.width * d); canvas.height = Math.round(r.height * d);
  const c = canvas.getContext('2d'); c.setTransform(d, 0, 0, d, 0, 0);
  c.fillStyle = CHROME.surface; c.fillRect(0, 0, r.width, r.height);
  const pts = series.flatMap(s => s.ys.map((y, i) => [s.xs[i], y])).filter(([x, y]) => isFinite(x) && isFinite(y) && (!logY || y > 0));
  c.font = '11px system-ui';
  if (pts.length < 2) { c.fillStyle = CHROME.ink2; c.textAlign = 'center'; c.fillText(empty || 'No data yet', r.width / 2, r.height / 2); return; }
  const tf = logY ? Math.log10 : v => v;
  let [x0, x1] = [Math.min(...pts.map(p => p[0])), Math.max(...pts.map(p => p[0]))];
  let [y0, y1] = [Math.min(...pts.map(p => tf(p[1]))), Math.max(...pts.map(p => tf(p[1])))];
  if (x1 <= x0) x1 = x0 + 1;
  if (y1 - y0 < 1e-9) { y0 -= 0.5; y1 += 0.5; }
  if (logY) { y0 = Math.floor(y0); y1 = Math.ceil(y1); } else { const pad = (y1 - y0) * 0.08; y0 -= pad; y1 += pad; }
  const L = 52, R = 54, T = 8, B = 28, pw = r.width - L - R, ph = r.height - T - B;
  const X = x => L + (x - x0) / (x1 - x0) * pw, Y = y => T + (1 - (tf(y) - y0) / (y1 - y0)) * ph;
  c.strokeStyle = CHROME.grid; c.lineWidth = 1; c.fillStyle = CHROME.ink2; c.textAlign = 'right';
  const yt = logY ? Array.from({ length: y1 - y0 + 1 }, (_, i) => 10 ** (y0 + i)) : ticks(y0, y1, 4);
  for (const v of yt) { const y = Y(v); c.beginPath(); c.moveTo(L, y); c.lineTo(L + pw, y); c.stroke(); c.fillText(logY ? '1e' + Math.round(Math.log10(v)) : fmtTick(v), L - 6, y + 4); }
  c.textAlign = 'center';
  for (const v of ticks(x0, x1, 4)) c.fillText(fmtTime(v), X(v), T + ph + 16);
  c.strokeStyle = CHROME.axis; c.beginPath(); c.moveTo(L, T + ph); c.lineTo(L + pw, T + ph); c.stroke();
  c.save(); c.translate(12, T + ph / 2); c.rotate(-Math.PI / 2); c.textAlign = 'center'; c.fillText(ylabel, 0, 0); c.restore();
  c.lineWidth = 2; c.lineJoin = 'round';
  for (const s of series) {
    c.strokeStyle = s.color; c.beginPath(); let on = false;
    s.xs.forEach((x, i) => { const y = s.ys[i]; if (!isFinite(y) || (logY && y <= 0)) { on = false; return; } on ? c.lineTo(X(x), Y(y)) : c.moveTo(X(x), Y(y)); on = true; });
    c.stroke();
  }
  if (series.length > 1 && series.length <= 4) {
    c.textAlign = 'left';
    const ends = series.map(s => { let i = s.ys.length - 1; while (i >= 0 && !isFinite(s.ys[i])) i--; return i >= 0 ? { s, y: Y(s.ys[i]) } : null; }).filter(Boolean).sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 12);
    for (const e of ends) { c.fillStyle = e.s.color; c.fillRect(L + pw + 4, e.y - 1, 8, 2); c.fillStyle = CHROME.ink; c.fillText(e.s.name, L + pw + 14, e.y + 4); }
  }
  if (hover != null && hover >= L && hover <= L + pw) {
    const xv = x0 + (hover - L) / pw * (x1 - x0), s0 = series[0];
    let bi = 0, bd = Infinity; s0.xs.forEach((x, i) => { const dd = Math.abs(x - xv); if (dd < bd) { bd = dd; bi = i; } });
    const hx = X(s0.xs[bi]);
    c.strokeStyle = CHROME.ink2; c.beginPath(); c.moveTo(hx, T); c.lineTo(hx, T + ph); c.stroke();
    for (const s of series) { const y = s.ys[bi]; if (isFinite(y) && (!logY || y > 0)) { c.fillStyle = s.color; c.strokeStyle = CHROME.surface; c.lineWidth = 2; c.beginPath(); c.arc(hx, Y(y), 4, 0, 7); c.fill(); c.stroke(); } }
    const lines = [fmtTime(s0.xs[bi]), ...series.map(s => `${s.name}: ${isFinite(s.ys[bi]) ? (logY ? s.ys[bi].toExponential(2) : s.ys[bi].toPrecision(5)) : '–'}`)];
    const tw = Math.max(...lines.map(l => c.measureText(l).width)) + 16, th = lines.length * 14 + 8;
    const tx = hx + tw + 10 > r.width ? hx - tw - 6 : hx + 6;
    c.fillStyle = 'rgba(11,11,11,0.92)'; c.fillRect(tx, T + 2, tw, th); c.strokeStyle = CHROME.axis; c.lineWidth = 1; c.strokeRect(tx, T + 2, tw, th);
    c.textAlign = 'left';
    lines.forEach((l, i) => { if (i > 0) { c.fillStyle = series[i - 1].color; c.fillRect(tx + 6, T + 2 + i * 14 + 2, 6, 6); } c.fillStyle = CHROME.ink; c.fillText(l, tx + (i ? 16 : 8), T + 2 + i * 14 + 10); });
  }
}
function ticks(a, b, n) { const st = niceStep((b - a) / n), out = []; for (let v = Math.ceil(a / st) * st; v <= b + 1e-9 * st; v += st) out.push(v); return out; }
const fmtTick = v => Math.abs(v) >= 1000 || (Math.abs(v) < 0.01 && v !== 0) ? v.toExponential(1) : +v.toPrecision(4) + '';
const chartHover = {};
for (const id of ['probeChart', 'errChart']) {
  const el = $(id);
  el.addEventListener('pointermove', e => { chartHover[id] = e.clientX - el.getBoundingClientRect().left; });
  el.addEventListener('pointerleave', () => { chartHover[id] = null; });
}
function drawCharts() {
  if (S.physics !== 'heat') return;
  drawChart($('probeChart'), { series: S.probes.map((p, k) => ({ name: `P${k + 1}`, color: SERIES[k], xs: hist.t, ys: hist.probes[k] || [] })), ylabel: 'T (°C)', hover: chartHover.probeChart, empty: 'Place a probe, then run' });
  drawChart($('errChart'), { series: [{ name: 'max error', color: SERIES[0], xs: hist.t, ys: hist.err }], ylabel: 'max error (K)', logY: true, hover: chartHover.errChart, empty: caseInfo ? 'Run to see the error over time' : 'No exact solution for this setup' });
}

// ---------------------------------------------------------------- sampling (heat)
let lastErr = null;
const cellAt = (A, x, y) => { const { nx, ny, dx, dy } = A.g; return Math.min(ny - 1, Math.max(0, Math.floor(y / dy))) * nx + Math.min(nx - 1, Math.max(0, Math.floor(x / dx))); };
const probeValue = p => cur ? field[cellAt(cur, p.x, p.y)] : NaN;
function sample(force) {
  const t = get(0);
  if (!force && hist.t.length && t === hist.t[hist.t.length - 1]) return;
  hist.t.push(t);
  S.probes.forEach((p, k) => { (hist.probes[k] ||= []).push(probeValue(p)); });
  lastErr = null;
  if (caseInfo && t > 0 && !steadied) { const ex = exactField(caseInfo, cur, t); if (ex) lastErr = { ...errorsOf(field, ex.T, cur), ...ex }; }
  hist.err.push(lastErr && lastErr.valid ? lastErr.max : NaN);
  if (hist.t.length > 3000) { const keep = (_, i) => i % 2 === 0 || i === hist.t.length - 1; hist.t = hist.t.filter(keep); hist.err = hist.err.filter(keep); hist.probes = hist.probes.map(a => a.filter(keep)); }
}

// ---------------------------------------------------------------- run loop
let lastFrame = performance.now(), msPerStep = 2, achieved = 0, lagging = false;
function advance(dtReal) {
  if (!cur || cur.nb === 0) return;
  const t = get(0), target = t + S.speed * dtReal, s0 = get(2) + get(3);
  const t0 = performance.now();
  const st = W.ws_sim_advance(sim, target, Math.max(1, Math.floor(35 / msPerStep)));
  const ms = performance.now() - t0, n = get(2) + get(3) - s0;
  if (n > 0) msPerStep = 0.7 * msPerStep + 0.3 * ms / n;
  lagging = st === 2; achieved = dtReal > 0 ? (get(0) - t) / dtReal : 0;
  if (st === 0) { S.running = false; setPlay(); flash('The solver could not continue (step size collapsed).'); }
  field = readField(sim, cur); updateRange(); sample();
}
function frame() {
  const now = performance.now(), dt = Math.min(0.1, (now - lastFrame) / 1000); lastFrame = now;
  if (S.running && S.physics === 'heat') { advance(dt); renderVal(); renderGuide(); }
  draw(); drawCharts(); renderStatus();
  requestAnimationFrame(frame);
}
function renderStatus() {
  if (!cur) return;
  if (S.physics === 'solid') {
    if (!solid) { $('status').innerHTML = ''; return; }
    const i = solid.info, F = Math.hypot(i.fx, i.fy), bal = Math.hypot(i.rx + i.fx, i.ry + i.fy) / Math.max(F, 1e-30);
    $('status').innerHTML = [
      i.ok ? `solved: <b>${i.ndof}</b> unknowns, ${i.cg} CG iterations` : '<b style="color:var(--crit)">not solved</b>: the part is not held, add supports',
      i.freeBody ? 'free body (no supports): rigid motion removed' : `${i.supports} supported cell faces`,
      `largest displacement <b>${fmtLen(dmax)}</b>`, `peak von Mises <b>${fmtPa(solid.vmax)}</b>`,
      i.freeBody ? `net load ${fmtE(Math.hypot(i.fx, i.fy))} N/m (should be ≈ 0 for a free body)` : `loads (${fmtE(i.fx)}, ${fmtE(i.fy)}) N/m vs reactions (${fmtE(i.rx)}, ${fmtE(i.ry)}) N/m${F > 0 ? `, balance ${bal.toExponential(1)}` : ''}`,
      `strain energy ${fmtE(i.energy)} J/m`,
    ].map(s => `<span>${s}</span>`).join('');
    return;
  }
  const steps = get(2), solves = get(5), cg = get(4);
  const dE = get(6) - E0, qin = get(7), mis = Math.abs(dE - qin) / Math.max(Math.abs(dE), Math.abs(qin), 1e-30);
  const rt = S.running ? (lagging ? `<b>${fmtE(achieved)}×</b> real time (asked ${fmtE(S.speed)}×)` : `${fmtE(S.speed)}× real time`) : 'paused';
  $('status').innerHTML = [`t = <b>${fmtTime(get(0))}</b>`, rt, `step h = ${fmtTime(get(1))}`, `steps ${steps} (${get(3)} rejected)`,
    `CG ${solves ? (cg / solves).toFixed(1) : 0} it/solve`, `${cur.nb} cells`, `heat in now ${fmtE(get(8))} W/m`,
    `energy: stored ${fmtE(dE)} J/m vs in ${fmtE(qin)} J/m (mismatch ${qin || dE ? mis.toExponential(1) : '0'})`].map(s => `<span>${s}</span>`).join('');
}
let flashTimer;
function flash(msg) { $('hint').textContent = msg; clearTimeout(flashTimer); flashTimer = setTimeout(setHint, 5000); }
function setHint() {
  $('hint').textContent = S.brush ? `Painting "${(S.physics === 'solid' ? MBC : HBC)[S.brush.t].name}": click edges. Esc stops.` : {
    select: 'Click an edge to set its condition, or inside a shape to set its material.', rect: 'Drag to draw a rectangle.',
    circle: 'Drag from the centre to draw a circle.', poly: 'Click corners; click the first corner or press Enter to close. Esc cancels.',
    probe: 'Click to place a probe (up to 6). Click a probe to remove it.' }[S.tool];
}

// ---------------------------------------------------------------- guide (steps + next)
function guideState() {
  const heat = S.physics === 'heat', hasShape = S.shapes.length > 0;
  const loaded = S.shapes.some(s => s.edges.some(e => e.m.t >= 3)) || S.solid.gravity || S.solid.thermal !== 'none';
  const supported = S.shapes.some(s => s.edges.some(e => e.m.t === 1 || e.m.t === 2));
  const st = {
    shape: hasShape, material: hasShape && S.touched.material,
    edges: hasShape && (heat ? S.touched.edges : loaded && (supported || S.touched.edges)),
    run: heat ? get(0) > 0 || steadied : !!(solid && solid.info.ok && loaded),
    check: heat ? !!caseInfo && get(0) > 0 : !!(solid && solid.case),
  };
  let next;
  if (!st.shape) next = { step: 'shape', txt: 'Draw a part with Rectangle, Circle or Polygon, or open an example.', act: ['Open examples', openExamples] };
  else if (!st.material) next = { step: 'material', txt: `Click inside the shape to choose its material (now ${MAT[S.shapes[0].mat].name}).`, act: ['Choose material', () => { setTool('select'); S.sel = { s: 0 }; S.touched.material = true; renderAll(); }] };
  else if (!st.edges) next = heat
    ? { step: 'edges', txt: 'Say how each edge exchanges heat: pick a condition chip below, then click edges to paint it.', act: ['Fixed temperature', () => armBrush(1)] }
    : !loaded ? { step: 'edges', txt: 'Load the part: pick Pressure, Force or Moment below and click an edge (or turn on gravity or a thermal load).', act: ['Force', () => armBrush(4)] }
      : { step: 'edges', txt: 'Hold the part: pick Fixed (or Roller) and click the edges it is attached by. With no supports it is solved as a free body.', act: ['Fixed', () => armBrush(1)] };
  else if (!st.run) next = heat ? { step: 'run', txt: 'Press Run and watch the heat spread. Place probes to plot temperatures over time.', act: ['Run', toggleRun] }
    : { step: 'run', txt: 'The part could not be solved: it is not held. Add a Fixed edge, or Rollers in two directions.', act: ['Fixed', () => armBrush(1)] };
  else if (!st.check) next = { step: 'check', txt: 'This setup has no textbook solution to compare with: keep exploring, or open an example marked "exact" to see the error.', act: ['Examples', openExamples] };
  else next = { step: 'check', txt: heat ? 'Compare with the exact solution in Check, then run a convergence study to watch the error shrink.' : 'Compare with the textbook answer in Check, then run a convergence study as the grid refines.', act: ['Convergence study', runStudy] };
  return { st, next };
}
function renderGuide() {
  const { st, next } = guideState();
  document.querySelectorAll('#steps button').forEach(b => { b.classList.toggle('done', !!st[b.dataset.step]); b.classList.toggle('cur', next.step === b.dataset.step); });
  $('runStepName').textContent = S.physics === 'heat' ? 'Run' : 'Solve';
  if ($('nextTxt').textContent !== next.txt) {
    $('nextTxt').textContent = next.txt;
    $('nextAct').innerHTML = '';
    if (next.act) { const b = document.createElement('button'); b.className = 'primary'; b.textContent = next.act[0]; b.onclick = next.act[1]; $('nextAct').appendChild(b); }
  }
  $('empty').style.display = S.shapes.length ? 'none' : 'grid';
}
document.querySelectorAll('#steps button').forEach(b => b.onclick = () => {
  ({ shape: () => setTool('rect'), material: () => { setTool('select'); if (S.shapes.length) { S.sel = { s: 0 }; renderSel(); } }, edges: () => armBrush(1),
    run: () => { if (S.physics === 'heat') toggleRun(); }, check: () => $('valBody').scrollIntoView({ behavior: 'smooth' }) })[b.dataset.step]();
});

// ---------------------------------------------------------------- brush (edge condition palette)
function renderBrush() {
  const L = S.physics === 'solid' ? MBC : HBC;
  $('brushChips').innerHTML = L.map((b, i) => `<button class="chip ${S.brush && S.brush.t === i ? 'on' : ''}" data-b="${i}" title="Paint edges: ${b.name}"><i style="background:${b.col}"></i>${b.name}</button>`).join(' ');
  $('brushChips').querySelectorAll('[data-b]').forEach(el => el.onclick = () => armBrush(+el.dataset.b));
  const p = $('brushParams');
  if (!S.brush) { p.innerHTML = ''; return; }
  const spec = L[S.brush.t].p || [];
  p.innerHTML = spec.map(([k, n, u, title]) => `<label title="${title}">${n} <input type="number" step="any" data-k="${k}" value="${S.brush[k]}"> ${u}</label>`).join(' ') + ' <button id="brushOff">Done</button>';
  p.querySelectorAll('input').forEach(inp => inp.onchange = () => { S.brush[inp.dataset.k] = +inp.value; });
  $('brushOff').onclick = () => armBrush(null);
}
function armBrush(t) {
  if (t == null || (S.brush && S.brush.t === t)) S.brush = null;
  else { setTool('select'); S.brush = (S.physics === 'solid' ? MBC : HBC)[t].def(); }
  cv.classList.toggle('brush', !!S.brush);
  renderBrush(); setHint();
}
function paintEdge(s, e) {
  const ed = S.shapes[s].edges[e];
  if (S.physics === 'solid') ed.m = { ...S.brush }; else Object.assign(ed, { t: S.brush.t, a: S.brush.a, b: S.brush.b });
  S.touched.edges = true; S.sel = { s, e };
  apply(true);
}

// ---------------------------------------------------------------- panels
function renderAll() { renderSel(); renderVal(); renderProbes(); renderBrush(); renderGuide(); }
function bcForm(list, e, idp) {
  const v = ([key, n, unit, title]) => `<label class="row">${n} <span><input type="number" step="any" id="${idp}${key}" value="${e[key]}" title="${title}"> ${unit}</span></label>`;
  return `<label class="row">${S.physics === 'solid' ? 'Support / load' : 'Heat condition'} <select id="${idp}t">${list.map((b, i) => `<option value="${i}" ${i === e.t ? 'selected' : ''}>${b.name}</option>`).join('')}</select></label>` + (list[e.t].p || []).map(v).join('');
}
function renderSel() {
  const b = $('selBody'), sel = S.sel;
  if (!sel || !S.shapes[sel.s]) { b.className = 'small muted'; b.innerHTML = S.shapes.length ? 'Click a shape to edit its material, or an edge to edit its condition.' : 'Nothing yet: draw a shape or open an example.'; return; }
  b.className = 'small';
  const sh = S.shapes[sel.s];
  if (sel.e != null) {
    const ed = sh.edges[sel.e], solidMode = S.physics === 'solid', list = solidMode ? MBC : HBC, e = solidMode ? ed.m : ed, idp = solidMode ? 'm_' : 'e_';
    b.innerHTML = `<div class="muted">Shape ${sel.s + 1} (${MAT[sh.mat].name}), edge ${sel.e + 1} of ${sh.pts.length}, length ${fmtLen(edgeGeom(sh, sel.e).L)}</div>` + bcForm(list, e, idp) +
      `<div style="margin-top:6px"><button id="bcAll">Apply to all edges of this shape</button></div>`;
    const set = obj => { if (solidMode) ed.m = obj; else Object.assign(ed, obj); S.touched.edges = true; apply(true); };
    $(idp + 't').onchange = () => set(list[+$(idp + 't').value].def());
    for (const k of ['a', 'b']) if ($(idp + k)) $(idp + k).onchange = () => set({ t: e.t, a: e.a, b: e.b, [k]: +$(idp + k).value });
    $('bcAll').onclick = () => { sh.edges = sh.edges.map(old => solidMode ? { ...old, m: { ...ed.m } } : { ...cloneEdge(ed), m: { ...old.m } }); S.touched.edges = true; apply(true); };
  } else {
    const m = MAT[sh.mat];
    const props = S.physics === 'solid' ? (m.fluid ? 'A fluid: it is left out of the deformation solve.' : `E = ${fmtPa(m.E)}, ν = ${m.nu}, thermal expansion ${(m.at * 1e6).toFixed(1)}×10⁻⁶/K, ρ = ${m.rho} kg/m³`)
      : `k = ${m.k} W/mK, ρ = ${m.rho} kg/m³, c = ${m.c} J/kgK, α = ${alphaOf(sh.mat).toExponential(2)} m²/s`;
    b.innerHTML = `<div class="muted">Shape ${sel.s + 1}: ${sh.pts.length} edges</div>
      <label class="row">Material <select id="s_mat">${Object.entries(MAT).map(([k, mm]) => `<option value="${k}" ${k === sh.mat ? 'selected' : ''}>${mm.name}</option>`).join('')}</select></label>
      <div class="muted">${props}</div>
      <div class="only-heat"><label class="row">Initial temperature <span><input type="number" step="any" id="s_T0" value="${sh.T0}"> °C</span></label>
      <label class="row">Heat source <span><input type="number" step="any" id="s_q" value="${sh.q || 0}"> W/m³</span></label></div>
      <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap"><button id="s_front">Bring to front</button><button id="s_del">Delete shape</button></div>`;
    $('s_mat').onchange = () => { sh.mat = $('s_mat').value; S.touched.material = true; apply(true); };
    $('s_q').onchange = () => { sh.q = +$('s_q').value; apply(true); };
    $('s_T0').onchange = () => { sh.T0 = +$('s_T0').value; apply(false); };
    $('s_del').onclick = () => { S.shapes.splice(sel.s, 1); S.sel = null; apply(false); };
    $('s_front').onclick = () => { S.shapes.push(...S.shapes.splice(sel.s, 1)); S.sel = { s: S.shapes.length - 1 }; apply(false); };
  }
}
function renderVal() {
  const b = $('valBody');
  if (S.physics === 'solid') {
    const cs = solid && solid.case, e = solid && solid.err;
    if (!cs) { b.innerHTML = `<div class="small muted">No textbook solution matches this setup. Equilibrium (loads vs reactions) is still checked in the status bar. Open an example marked <span class="badge ok">exact</span> or <span class="badge ref">reference</span> to compare.</div>`; $('studyBody').innerHTML = ''; return; }
    b.innerHTML = `<div class="small"><span class="badge ${cs.badge === 'exact' ? 'ok' : 'ref'}">${cs.badge === 'exact' ? 'exact solution' : 'reference formula'}</span> ${cs.name}</div>
      <div class="small muted" style="margin:4px 0">${cs.formula}</div>
      <div class="big">${e.main < 1e-6 ? e.main.toExponential(1) : (100 * e.main).toPrecision(2) + '%'} <span class="small muted">${e.label}</span></div><div class="small">${e.extra}</div>`;
    studyButton(); return;
  }
  if (!caseInfo) { b.innerHTML = `<div class="small muted">No exact solution matches this setup. The energy balance in the status bar is still checked. Open an example marked <span class="badge ok">exact</span> to see the error live.</div>`; $('studyBody').innerHTML = ''; return; }
  const e = lastErr;
  const errTxt = !e ? '<span class="muted small">Press Run to compare.</span>' : !e.valid ? `<span class="badge warn">comparison stopped</span> <span class="small">${e.note}</span>` :
    `<div class="big">${e.max.toExponential(2)} K <span class="small muted">max error</span></div>
     <div class="small">${(100 * e.max / (e.dT || 1)).toPrecision(2)}% of ΔT = ${e.dT.toPrecision(4)} K · RMS ${e.rms.toExponential(2)} K · ${e.params}</div>`;
  b.innerHTML = `<div class="small"><span class="badge ok">exact solution</span> ${caseInfo.name}</div><div class="small muted" style="margin:4px 0">${caseInfo.formula}</div>${errTxt}`;
  studyButton();
}
function studyButton() {
  if (!study && !$('studyBtn')) {
    $('studyBody').innerHTML = `<div style="margin-top:6px"><button id="studyBtn">Convergence study (N/2, N, 2N)</button> <span class="small muted">re-solves on coarser and finer grids</span></div>`;
    $('studyBtn').onclick = runStudy;
  }
}
async function runStudy() {
  const heat = S.physics === 'heat';
  if (heat ? !caseInfo : !(solid && solid.case)) return;
  S.running = false; setPlay(); studying = true;
  const t = heat ? (get(0) > 0 ? get(0) : 0.02 * Math.min(S.W, S.H) ** 2 / caseInfo.alpha) : 0;
  const Ns = [Math.max(4, Math.round(S.N / 2)), S.N, 2 * S.N].filter(N => { const g = dims(N); return g.nx * g.ny <= 90000; });
  study = { t, rows: [], heat };
  const box = $('studyBody');
  const show = msg => {
    const head = heat ? '<th>max error K</th><th>order</th><th>RMS K</th><th>order</th>' : '<th>error</th><th>order</th>';
    box.innerHTML = `<div class="small" style="margin-top:6px">${heat ? `Convergence at t = ${fmtTime(t)} (time tolerance 1e-7·ΔT)` : 'Convergence as the grid refines'}</div>
      <table><tr><th>cells across</th><th>${heat ? 'cells' : 'unknowns'}</th>${head}</tr>
      ${study.rows.map((r, i) => `<tr><td>${r.N}</td><td>${r.n}</td><td>${heat ? r.max.toExponential(2) : r.max.toExponential(2)}</td><td>${i ? Math.log2(study.rows[i - 1].max / r.max).toFixed(2) : ''}</td>${heat ? `<td>${r.rms.toExponential(2)}</td><td>${i ? Math.log2(study.rows[i - 1].rms / r.rms).toFixed(2) : ''}</td>` : ''}</tr>`).join('')}</table>
      <div class="small muted">${msg}</div>`;
  };
  for (const N of Ns) {
    show(`running N = ${N}…`);
    await new Promise(r => setTimeout(r, 30));
    const A = rasterize(N);
    if (heat) {
      const h = makeSim(A, 0, false), ex = exactField(caseInfo, A, t);
      W.ws_sim_set_tol(h, 1e-7 * (ex.dT || 1), 3); W.ws_sim_advance(h, t, 1e9);
      const T = readField(h, A); W.ws_sim_free(h);
      study.rows.push({ N, n: A.nb, ...errorsOf(T, ex.T, A) });
    } else {
      const R = runSolid(A, null), e = solidError(solid.case, R);
      study.rows.push({ N, n: R.info.ndof, max: e.main });
    }
  }
  if (heat) buffers(cur.n);
  studying = false;
  const k = solid && solid.case && solid.case.kind;
  show(heat ? 'Order ≈ 2: the error drops about 4× each time the cells halve in size (second-order finite volumes).'
    : k === 'patch' ? 'Uniform stress is reproduced exactly on every grid (the "patch test"): what is left is round-off.'
    : k === 'bending' ? 'Order ≈ 2: the elements bend exactly; the small error comes from applying the smooth end moment face by face.'
    : 'The simulation settles about 1% from beam theory: the formula does not model how the clamped end is held, the simulation does.');
}
function renderProbes() {
  const solidMode = S.physics === 'solid';
  $('probeList').innerHTML = S.probes.length ? S.probes.map((p, k) => {
    let val = '';
    if (solidMode && solid) { const c = cellAt(solid.A, p.x, p.y), s = solid.stress; val = Number.isFinite(s[4 * c]) ? `: von Mises ${fmtPa(s[4 * c + 3])}, σx ${fmtPa(s[4 * c])}, σy ${fmtPa(s[4 * c + 1])}` : ': outside the solid'; }
    return `<div class="probe-row"><span class="dot" style="background:${SERIES[k]}"></span><span>P${k + 1} at (${fmtLen(p.x)}, ${fmtLen(p.y)})${val}</span><button data-rm="${k}" style="margin-left:auto">remove</button></div>`;
  }).join('') : 'Use the Probe tool to place up to 6 probes.';
  $('probeList').querySelectorAll('[data-rm]').forEach(bt => bt.onclick = () => removeProbe(+bt.dataset.rm));
}
function removeProbe(k) { S.probes.splice(k, 1); hist.probes.splice(k, 1); renderProbes(); saveHash(); }
$('matTable').innerHTML = `<table><tr><th>material</th><th>k</th><th>ρ</th><th>c</th><th>E GPa</th><th>ν</th><th>α 10⁻⁶/K</th></tr>${Object.keys(MAT).map(k => { const m = MAT[k]; return `<tr><td>${m.name}</td><td>${m.k}</td><td>${m.rho}</td><td>${m.c}</td><td>${m.fluid ? '–' : m.E / 1e9}</td><td>${m.fluid ? '–' : m.nu}</td><td>${m.fluid ? '–' : (m.at * 1e6).toFixed(1)}</td></tr>`; }).join('')}</table>`;
$('newMat').innerHTML = Object.entries(MAT).map(([k, m]) => `<option value="${k}">${m.name}</option>`).join('');
$('newMat').value = 'steel';
$('newMat').onchange = () => { S.touched.material = true; renderGuide(); };

// ---------------------------------------------------------------- editor input
function snapPt([x, y]) {
  if (!S.snap) return [x, y];
  const st = niceStep(Math.max(S.W, S.H) / 40);
  return [Math.min(S.W, Math.max(0, Math.round(x / st) * st)), Math.min(S.H, Math.max(0, Math.round(y / st) * st))];
}
const clampPt = ([x, y]) => [Math.min(S.W, Math.max(0, x)), Math.min(S.H, Math.max(0, y))];
function evtPt(e) { const r = cv.getBoundingClientRect(); return { px: e.clientX - r.left, py: e.clientY - r.top }; }
function addShape(pts) {
  if (pts.length < 3 || Math.abs(signedArea(pts)) < 1e-12) return;
  S.shapes.push({ pts, mat: $('newMat').value, T0: +$('newT0').value, q: 0, edges: pts.map(newEdge) });
  S.sel = { s: S.shapes.length - 1 };
  apply(false);
}
function finishPoly() { if (S.draft && S.draft.kind === 'poly' && S.draft.pts.length >= 3) addShape(S.draft.pts); S.draft = null; }
function pick(px, py) {
  let best = 9, hit = null;
  S.shapes.forEach((sh, s) => sh.pts.forEach((p, e) => { const d = segDist(px, py, toPx(...p), toPx(...sh.pts[(e + 1) % sh.pts.length])); if (d < best) { best = d; hit = { s, e }; } }));
  if (hit) return hit;
  const [x, y] = fromPx(px, py);
  for (let s = S.shapes.length - 1; s >= 0; s--) if (pip(x, y, S.shapes[s].pts)) return { s };
  return null;
}
cv.addEventListener('pointerdown', e => {
  const { px, py } = evtPt(e), w = fromPx(px, py), p = snapPt(w);
  if (S.tool === 'select') {
    const hit = pick(px, py);
    if (S.brush && hit && hit.e != null) { paintEdge(hit.s, hit.e); return; }
    S.sel = hit; if (hit && hit.e == null) S.touched.material = true;
    renderSel(); renderGuide(); return;
  }
  if (S.tool === 'probe') {
    const k = S.probes.findIndex(q => { const [qx, qy] = toPx(q.x, q.y); return Math.hypot(qx - px, qy - py) < 8; });
    if (k >= 0) { removeProbe(k); return; }
    if (S.probes.length >= 6) { flash('Up to 6 probes.'); return; }
    const [x, y] = clampPt(w);
    S.probes.push({ x, y }); hist.probes.push(hist.t.map(() => NaN)); if (hist.t.length) hist.probes[S.probes.length - 1][hist.t.length - 1] = probeValue({ x, y });
    renderProbes(); saveHash(); return;
  }
  if (S.tool === 'poly') {
    if (!S.draft) S.draft = { kind: 'poly', pts: [p] };
    else { const [fx, fy] = toPx(...S.draft.pts[0]); if (S.draft.pts.length >= 3 && Math.hypot(px - fx, py - fy) < 10) finishPoly(); else S.draft.pts.push(p); }
    return;
  }
  try { cv.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
  S.draft = { kind: S.tool, pts: [p], start: p };
});
cv.addEventListener('pointermove', e => {
  const { px, py } = evtPt(e), w = fromPx(px, py), p = snapPt(w), hv = $('hover');
  if (cur && w[0] >= 0 && w[1] >= 0 && w[0] <= S.W && w[1] <= S.H) {
    const c = cellAt(cur, w[0], w[1]), own = cur.owner[c];
    let val = '';
    if (own >= 0) {
      if (S.physics === 'solid' && solid) { const s = solid.stress; val = Number.isFinite(s[4 * c]) ? `von Mises ${fmtPa(s[4 * c + 3])} · σx ${fmtPa(s[4 * c])} · σy ${fmtPa(s[4 * c + 1])} · ` : ''; }
      else val = fmtT(field[c]) + ' · ';
    }
    hv.style.display = 'block'; hv.style.left = (px + 14) + 'px'; hv.style.top = (py + 14) + 'px';
    hv.textContent = own >= 0 ? `${val}${MAT[S.shapes[own].mat].name} · (${fmtLen(w[0])}, ${fmtLen(w[1])})` : `outside the body · (${fmtLen(w[0])}, ${fmtLen(w[1])})`;
  } else hv.style.display = 'none';
  if (!S.draft) return;
  if (S.draft.kind === 'poly') { S.draft.preview = [...S.draft.pts, p]; return; }
  if (S.draft.kind === 'rect') {
    const [x0, y0] = S.draft.start, [x1, y1] = p, [a, b, c2, d2] = [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
    S.draft.pts = [[a, b], [c2, b], [c2, d2], [a, d2]];
  } else if (S.draft.kind === 'circle') {
    const [cx, cy] = S.draft.start, R = Math.hypot(w[0] - cx, w[1] - cy);
    S.draft.pts = Array.from({ length: 48 }, (_, k) => clampPt([cx + R * Math.cos(2 * Math.PI * k / 48), cy + R * Math.sin(2 * Math.PI * k / 48)]));
  }
});
cv.addEventListener('pointerleave', () => { $('hover').style.display = 'none'; });
cv.addEventListener('pointerup', () => { if (!S.draft || S.draft.kind === 'poly') return; const pts = S.draft.pts; S.draft = null; if (pts.length >= 3) addShape(pts); });
cv.addEventListener('dblclick', () => finishPoly());
window.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.key === 'Escape') { S.draft = null; if (S.brush) armBrush(null); }
  else if (e.key === 'Enter') finishPoly();
  else if ((e.key === 'Delete' || e.key === 'Backspace') && S.sel && S.sel.e == null) { S.shapes.splice(S.sel.s, 1); S.sel = null; apply(false); }
  else if (e.key === ' ') { e.preventDefault(); toggleRun(); }
  else { const t = { s: 'select', r: 'rect', c: 'circle', p: 'poly', t: 'probe' }[e.key.toLowerCase()]; if (t) setTool(t); }
});
function setTool(t) {
  S.tool = t; S.draft = null;
  if (t !== 'select' && S.brush) { S.brush = null; cv.classList.remove('brush'); renderBrush(); }
  document.querySelectorAll('.tool').forEach(b => b.classList.toggle('on', b.dataset.tool === t));
  setHint();
}
document.querySelectorAll('.tool').forEach(b => b.onclick = () => setTool(b.dataset.tool));
$('snap').onchange = () => { S.snap = $('snap').checked; };
$('smooth').onchange = () => { S.smooth = $('smooth').checked; };
function setFit(on) { S.fit = on; $('fitRange').checked = on; updateRange(); }
$('fitRange').onchange = () => setFit($('fitRange').checked);
document.querySelectorAll('input[name=view]').forEach(r => r.onchange = () => { S.view = r.value; });

// ---------------------------------------------------------------- physics switch
function setTabs() {
  document.body.className = S.physics;
  document.querySelectorAll('#physTabs button[data-phys]').forEach(b => b.classList.toggle('on', b.dataset.phys === S.physics));
}
function setPhysics(p) {
  S.physics = p; setTabs();
  if (p === 'solid') { S.running = false; setPlay(); }
  S.brush = null; cv.classList.remove('brush'); study = null; $('studyBody').innerHTML = '';
  solveSolid(); renderAll(); setHint(); saveHash();
  requestAnimationFrame(layout);
}
document.querySelectorAll('#physTabs button[data-phys]').forEach(b => b.onclick = () => setPhysics(b.dataset.phys));

// ---------------------------------------------------------------- run controls (heat)
function setPlay() { $('playBtn').textContent = S.running ? 'Pause' : 'Run'; }
function toggleRun() { if (studying || S.physics !== 'heat') return; S.running = !S.running; lastFrame = performance.now(); setPlay(); }
$('playBtn').onclick = toggleRun;
$('stepBtn').onclick = () => { if (!studying) { advance(0.1); renderVal(); renderGuide(); } };
$('resetBtn').onclick = () => { S.running = false; setPlay(); apply(false); };
$('steadyBtn').onclick = () => {
  if (!cur || cur.nb === 0) return;
  if (!S.shapes.some(s => s.edges.some(e => e.t === 1 || (e.t === 3 && e.a > 0)))) { flash('No steady state: with only insulated or flux edges the temperature never settles.'); return; }
  W.ws_sim_steady(sim); field = readField(sim, cur); updateRange();
  steadied = true; lastErr = null; renderVal(); renderGuide();
  flash('Steady state (t → ∞): temperatures no longer change; time and history are kept.');
};
function setSpeed(v) { S.speed = v; $('speed').value = Math.log10(v); $('speedTxt').textContent = `1 s = ${fmtTime(v)} simulated`; }
$('speed').oninput = () => setSpeed(10 ** +$('speed').value);
$('res').onchange = () => { S.N = +$('res').value; apply(false); };
$('tol').onchange = () => { S.tol = +$('tol').value; W.ws_sim_set_tol(sim, S.tol, 3); };
$('csvBtn').onclick = () => {
  const rows = [['t_s', ...S.probes.map((_, k) => `P${k + 1}_C`), 'max_error_K'].join(',')];
  hist.t.forEach((t, i) => rows.push([t, ...S.probes.map((_, k) => hist.probes[k][i]), hist.err[i]].join(',')));
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([rows.join('\n')], { type: 'text/csv' })); a.download = 'worldsim-probes.csv'; a.click();
};
// deformation controls
const solidChanged = () => { solveSolid(); renderAll(); saveHash(); };
$('solidView').onchange = () => { S.solid.view = $('solidView').value; solidRange(); saveHash(); };
$('defScale').oninput = () => { S.solid.scale = +$('defScale').value; $('defScaleTxt').textContent = dmax ? fmtE(defFactor()) : ''; };
$('plane').onchange = () => { S.solid.plane = $('plane').value; solidChanged(); };
$('gravity').onchange = () => { S.solid.gravity = $('gravity').checked; solidChanged(); };
function renderThermalParam() {
  const t = S.solid.thermal, p = $('thermalParam');
  p.innerHTML = t === 'uniform' ? `ΔT <input type="number" step="any" id="dTin" value="${S.solid.dT}"> K` : t === 'heat' ? `stress-free at <input type="number" step="any" id="Trefin" value="${S.solid.Tref}"> °C <span class="muted">(uses the Heat tab's current temperatures)</span>` : '';
  if ($('dTin')) $('dTin').onchange = () => { S.solid.dT = +$('dTin').value; solidChanged(); };
  if ($('Trefin')) $('Trefin').onchange = () => { S.solid.Tref = +$('Trefin').value; solidChanged(); };
}
$('thermal').onchange = () => { S.solid.thermal = $('thermal').value; renderThermalParam(); solidChanged(); };
function syncSolidControls() {
  $('solidView').value = S.solid.view; $('defScale').value = S.solid.scale; $('plane').value = S.solid.plane;
  $('gravity').checked = S.solid.gravity; $('thermal').value = S.solid.thermal; renderThermalParam();
}

// ---------------------------------------------------------------- SVG import
$('svgBtn').onclick = () => $('svgFile').click();
$('svgFile').onchange = async () => { const f = $('svgFile').files[0]; if (!f) return; importSvg(await f.text()); $('svgFile').value = ''; };
function importSvg(text) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const polys = [];
  const num = s => (s.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) || []).map(Number);
  doc.querySelectorAll('polygon,polyline').forEach(el => { const v = num(el.getAttribute('points') || ''); const pts = []; for (let i = 0; i + 1 < v.length; i += 2) pts.push([v[i], v[i + 1]]); polys.push(pts); });
  doc.querySelectorAll('rect').forEach(el => { const [x, y, w, h] = ['x', 'y', 'width', 'height'].map(a => +(el.getAttribute(a) || 0)); polys.push([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]); });
  doc.querySelectorAll('circle,ellipse').forEach(el => {
    const cx = +(el.getAttribute('cx') || 0), cy = +(el.getAttribute('cy') || 0), rx = +(el.getAttribute('r') || el.getAttribute('rx') || 0), ry = +(el.getAttribute('r') || el.getAttribute('ry') || 0);
    polys.push(Array.from({ length: 48 }, (_, k) => [cx + rx * Math.cos(2 * Math.PI * k / 48), cy + ry * Math.sin(2 * Math.PI * k / 48)]));
  });
  doc.querySelectorAll('path').forEach(el => {
    const toks = (el.getAttribute('d') || '').match(/[a-zA-Z]|-?\d*\.?\d+(?:e[-+]?\d+)?/gi) || [];
    let i = 0, cmd = 'M', x = 0, y = 0, pts = [];
    const nArgs = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
    while (i < toks.length) {
      if (/[a-zA-Z]/.test(toks[i])) { cmd = toks[i++]; if (cmd.toUpperCase() === 'Z') { if (pts.length > 2) polys.push(pts); pts = []; continue; } }
      const U = cmd.toUpperCase(), rel = cmd !== U, n = nArgs[U]; if (!n) { i++; continue; }
      const a = toks.slice(i, i + n).map(Number); i += n;
      if (U === 'H') x = rel ? x + a[0] : a[0]; else if (U === 'V') y = rel ? y + a[0] : a[0]; else { x = rel ? x + a[n - 2] : a[n - 2]; y = rel ? y + a[n - 1] : a[n - 1]; }
      if (U === 'M' && pts.length > 2) { polys.push(pts); pts = []; }
      if (U === 'M') pts = [];
      pts.push([x, y]);
      if (U === 'M') cmd = rel ? 'l' : 'L';
    }
    if (pts.length > 2) polys.push(pts);
  });
  if (!polys.length) { flash('No polygons, rects, circles or paths found in that SVG.'); return 0; }
  const all = polys.flat(), xs = all.map(p => p[0]), ys = all.map(p => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const sc = 0.9 * Math.min(S.W / (x1 - x0 || 1), S.H / (y1 - y0 || 1)), ox = (S.W - (x1 - x0) * sc) / 2, oy = (S.H - (y1 - y0) * sc) / 2;
  for (const pts of polys) { const mapped = pts.map(([x, y]) => [ox + (x - x0) * sc, oy + (y1 - y) * sc]); S.shapes.push({ pts: mapped, mat: $('newMat').value, T0: +$('newT0').value, q: 0, edges: mapped.map(newEdge) }); }
  S.sel = null; apply(false);
  flash(`Imported ${polys.length} shape(s). Transforms in the SVG are ignored; curves keep only their end points.`);
  return polys.length;
}

// ---------------------------------------------------------------- examples
const rect = (W, H) => [[0, 0], [W, 0], [W, H], [0, H]];
const E = (t, a = 0, b = 0, m = [0, 0, 0]) => ({ t, a, b, m: { t: m[0], a: m[1], b: m[2] } });
const Mx = (t, a = 0, b = 0) => E(0, 0, 0, [t, a, b]); // edge with only a mechanical condition
const EXAMPLES = [
  { id: 'plate', phys: 'heat', badge: 'exact', title: 'Copper plate cooling', desc: 'Edges held at 0 °C, starts at 100 °C. Compared with the 2D series solution.',
    make: () => ({ W: 0.1, H: 0.1, shapes: [{ pts: rect(0.1, 0.1), mat: 'copper', T0: 100, edges: [E(1), E(1), E(1), E(1)] }], probes: [{ x: 0.05, y: 0.05 }, { x: 0.025, y: 0.05 }, { x: 0.0125, y: 0.0125 }] }) },
  { id: 'slab', phys: 'heat', badge: 'exact', title: 'Steel slab, faces at 20 °C', desc: 'A hot slab cooled from both faces: the 1D series solution.',
    make: () => ({ W: 0.05, H: 0.0125, shapes: [{ pts: rect(0.05, 0.0125), mat: 'steel', T0: 200, edges: [E(0), E(1, 20), E(0), E(1, 20)] }], probes: [{ x: 0.025, y: 0.006 }, { x: 0.005, y: 0.006 }] }) },
  { id: 'wall', phys: 'heat', badge: 'exact', title: 'Wall quenched in water', desc: 'Aluminium cooled by convection on one face (Biot number ≈ 0.8).',
    make: () => ({ W: 0.1, H: 0.02, shapes: [{ pts: rect(0.1, 0.02), mat: 'aluminium', T0: 300, edges: [E(0), E(3, 2000, 20), E(0), E(0)] }], probes: [{ x: 0.001, y: 0.01 }, { x: 0.099, y: 0.01 }] }) },
  { id: 'semi', phys: 'heat', badge: 'exact', title: 'Wood surface heated', desc: 'Surface suddenly at 100 °C: the erf solution for a semi-infinite solid.',
    make: () => ({ W: 0.02, H: 0.005, shapes: [{ pts: rect(0.02, 0.005), mat: 'wood', T0: 20, edges: [E(0), E(0), E(0), E(1, 100)] }], probes: [{ x: 0.001, y: 0.0025 }, { x: 0.004, y: 0.0025 }] }) },
  { id: 'sink', phys: 'heat', badge: null, title: 'Aluminium heat sink', desc: 'Base held at 80 °C, fins cooled by air. "Fit colours" shows the small gradients.',
    make: () => { const pts = [[0, 0], [0.1, 0], [0.1, 0.015], [0.09, 0.015], [0.09, 0.07], [0.08, 0.07], [0.08, 0.015], [0.055, 0.015], [0.055, 0.07], [0.045, 0.07], [0.045, 0.015], [0.02, 0.015], [0.02, 0.07], [0.01, 0.07], [0.01, 0.015], [0, 0.015]];
      return { W: 0.1, H: 0.08, fit: true, shapes: [{ pts, mat: 'aluminium', T0: 20, edges: pts.map((_, i) => i === 0 ? E(1, 80, 0, [1, 0, 0]) : E(3, 25, 20)) }], probes: [{ x: 0.05, y: 0.005 }, { x: 0.015, y: 0.065 }] }; } },
  { id: 'insert', phys: 'heat', badge: null, title: 'Copper insert in stainless', desc: 'Hot left, cold right: the copper short-circuits the heat. Switch to Deformation to see the thermal stress it causes.',
    make: () => ({ W: 0.1, H: 0.1, solid: { thermal: 'heat', Tref: 20 }, shapes: [{ pts: rect(0.1, 0.1), mat: 'stainless', T0: 20, edges: [E(0, 0, 0, [2]), E(1, 0), E(0), E(1, 100, 0, [2])] },
      { pts: [[0.02, 0.04], [0.08, 0.04], [0.08, 0.06], [0.02, 0.06]], mat: 'copper', T0: 20, edges: [E(0), E(0), E(0), E(0)] }], probes: [{ x: 0.075, y: 0.05 }, { x: 0.075, y: 0.02 }] }) },
  { id: 'tension', phys: 'solid', badge: 'exact', title: 'Steel bar pulled', desc: '50 MPa of tension, rollers on the symmetry lines: uniform stress, reproduced exactly (the patch test).',
    make: () => ({ W: 0.2, H: 0.04, shapes: [{ pts: rect(0.2, 0.04), mat: 'steel', T0: 20, edges: [Mx(2), Mx(3, -50e6), Mx(0), Mx(2)] }], probes: [{ x: 0.1, y: 0.02 }] }) },
  { id: 'bending', phys: 'solid', badge: 'exact', title: 'Aluminium beam in pure bending', desc: 'Equal end moments on a free body: σx varies linearly through the depth, zero on the neutral axis.',
    make: () => ({ W: 0.2, H: 0.04, shapes: [{ pts: rect(0.2, 0.04), mat: 'aluminium', T0: 20, edges: [Mx(0), Mx(5, 5000), Mx(0), Mx(5, 5000)] }], probes: [{ x: 0.1, y: 0.038 }, { x: 0.1, y: 0.002 }] }) },
  { id: 'cantilever', phys: 'solid', badge: 'ref', title: 'Steel cantilever', desc: 'Clamped on the left, 1 kN/m down at the tip. Compared with Timoshenko beam theory.',
    make: () => ({ W: 0.2, H: 0.02, N: 120, shapes: [{ pts: rect(0.2, 0.02), mat: 'steel', T0: 20, edges: [Mx(0), Mx(4, 0, -1000), Mx(0), Mx(1)] }], probes: [{ x: 0.005, y: 0.019 }] }) },
  { id: 'bracket', phys: 'solid', badge: null, title: 'L-bracket', desc: 'Bolted to a wall, loaded at the tip. The inside corner concentrates stress: refine the grid and the peak keeps growing.',
    make: () => { const pts = [[0, 0], [0.03, 0], [0.03, 0.07], [0.12, 0.07], [0.12, 0.1], [0, 0.1]];
      return { W: 0.12, H: 0.1, shapes: [{ pts, mat: 'aluminium', T0: 20, edges: [Mx(0), Mx(0), Mx(0), Mx(4, 0, -20000), Mx(0), Mx(1)] }], probes: [{ x: 0.032, y: 0.072 }] }; } },
  { id: 'bimetal', phys: 'solid', badge: null, title: 'Bimetal strip heated', desc: 'Copper bonded to steel, 100 K warmer: copper expands more, so the strip curls, as in a thermostat.',
    make: () => ({ W: 0.2, H: 0.02, N: 160, solid: { thermal: 'uniform', dT: 100 }, shapes: [{ pts: [[0, 0], [0.2, 0], [0.2, 0.01], [0, 0.01]], mat: 'steel', T0: 20, edges: [Mx(0), Mx(0), Mx(0), Mx(0)] },
      { pts: [[0, 0.01], [0.2, 0.01], [0.2, 0.02], [0, 0.02]], mat: 'copper', T0: 20, edges: [Mx(0), Mx(0), Mx(0), Mx(0)] }], probes: [] }) },
];
function preset(id) {
  const ex = EXAMPLES.find(e => e.id === id) || (id === 'blank' ? { id, phys: S.physics, make: () => ({ W: 0.1, H: 0.1, shapes: [], probes: [] }) } : null);
  if (!ex) return;
  const p = ex.make();
  p.shapes.forEach(s => { s.q = s.q || 0; });
  Object.assign(S, { W: p.W, H: p.H, N: p.N || 80, shapes: p.shapes, probes: p.probes, sel: null, draft: null, running: false, preset: id, brush: null, physics: ex.phys });
  S.solid = { view: 'vm', scale: 0.5, plane: 'stress', gravity: false, thermal: 'none', dT: 100, Tref: 20, ...(p.solid || {}) };
  S.touched = { material: id !== 'blank', edges: id !== 'blank' };
  S.fit = !!p.fit; $('fitRange').checked = S.fit;
  $('res').value = String(S.N); setPlay(); setTabs(); layout(); syncSolidControls();
  cv.classList.remove('brush');
  apply(false);
  autoSpeed(id);
}
function autoSpeed(name) {
  if (!S.shapes.length) { setSpeed(10); return; }
  const a = alphaOf(S.shapes[0].mat);
  const L = { semi: S.W / 4, sink: 0.2, slab: S.W, wall: S.W, insert: S.W }[name] || Math.min(S.W, S.H);
  setSpeed(Math.max(0.01, +(L * L / a / 40).toPrecision(1)));
}
function openExamples() {
  const card = e => `<button class="ex" data-ex="${e.id}"><b>${e.title}</b><span class="small muted">${e.desc}</span>
    <span class="tags"><span class="tag ${e.phys}">${e.phys === 'heat' ? 'Heat' : 'Deformation'}</span>${e.badge ? `<span class="badge ${e.badge === 'exact' ? 'ok' : 'ref'}">${e.badge === 'exact' ? 'exact solution' : 'reference formula'}</span>` : '<span class="tag">explore</span>'}</span></button>`;
  $('exGrid').innerHTML = EXAMPLES.map(card).join('') + `<button class="ex" data-ex="blank"><b>Empty canvas</b><span class="small muted">Draw your own part.</span></button>`;
  $('exGrid').querySelectorAll('[data-ex]').forEach(b => b.onclick = () => { $('exDlg').close(); preset(b.dataset.ex); });
  if (!$('exDlg').open) $('exDlg').showModal();
}
$('exBtn').onclick = openExamples; $('emptyEx').onclick = openExamples; $('emptyRect').onclick = () => setTool('rect');
$('exClose').onclick = () => $('exDlg').close();

// ---------------------------------------------------------------- share link
function saveHash() {
  const st = { v: 2, ph: S.physics, W: S.W, H: S.H, N: S.N, sp: S.speed, so: S.solid,
    sh: S.shapes.map(s => ({ p: s.pts.map(q => q.map(v => +v.toPrecision(6))), m: s.mat, T: s.T0, q: s.q || 0, e: s.edges.map(e => [e.t, e.a, e.b, e.m.t, e.m.a, e.m.b]) })), pr: S.probes.map(p => [p.x, p.y]) };
  history.replaceState(null, '', location.search + '#s=' + btoa(unescape(encodeURIComponent(JSON.stringify(st)))));
}
function loadHash() {
  const m = location.hash.match(/#s=(.+)/); if (!m) return false;
  try {
    const st = JSON.parse(decodeURIComponent(escape(atob(m[1]))));
    Object.assign(S, { W: st.W, H: st.H, N: st.N, shapes: st.sh.map(s => ({ pts: s.p, mat: MAT[s.m] ? s.m : 'steel', T0: s.T, q: s.q, edges: s.e.map(([t, a, b, mt = 0, ma = 0, mb = 0]) => ({ t, a, b, m: { t: mt, a: ma, b: mb } })) })), probes: st.pr.map(([x, y]) => ({ x, y })) });
    if (st.so) S.solid = { ...S.solid, ...st.so };
    S.touched = { material: true, edges: true };
    S.physics = st.ph === 'solid' ? 'solid' : 'heat'; setTabs();
    $('res').value = String(S.N); layout(); syncSolidControls(); apply(false); setSpeed(st.sp || 10);
    return true;
  } catch { return false; }
}
$('shareBtn').onclick = async () => { saveHash(); try { await navigator.clipboard.writeText(location.href); flash('Link copied: it reopens this exact setup.'); } catch { flash('Copy the address bar: it holds this setup.'); } };

// ---------------------------------------------------------------- start
window.addEventListener('resize', layout);
layout(); setTool('select');
const q = new URLSearchParams(location.search);
if (q.get('preset')) preset(q.get('preset'));
else if (!loadHash()) preset('plate');
if (q.get('view') === 'mat') { S.view = 'mat'; document.querySelector('input[name=view][value=mat]').checked = true; }
if (+q.get('t') > 0 && cur && cur.nb && S.physics === 'heat') {
  for (const f of [0.25, 0.5, 0.75, 1]) { W.ws_sim_advance(sim, f * +q.get('t'), 1e7); field = readField(sim, cur); sample(); }
  updateRange(); renderVal(); renderGuide();
}
if (q.get('phys') === 'solid' && S.physics !== 'solid') setPhysics('solid');
if (q.get('examples')) openExamples();
if (q.get('study')) await runStudy();
if (q.get('run')) { S.running = true; setPlay(); }
renderAll();
requestAnimationFrame(frame);
window.WorldSim = {
  S, W, get, apply, preset, setTool, importSvg, saveHash, loadHash, toPx, runStudy, setPhysics, armBrush, openExamples, paintEdge,
  state: () => ({ t: get(0), err: lastErr, caseInfo, field, cells: cur ? cur.nb : 0, study, range, sel: S.sel, solid, guide: guideState() }),
  advanceTo(t) { W.ws_sim_advance(sim, t, 1e7); field = readField(sim, cur); updateRange(); sample(); renderVal(); renderGuide(); },
};
if (q.get('selftest')) { const s = document.createElement('script'); s.src = 'selftest.js'; document.body.appendChild(s); }
})().catch(err => { document.body.insertAdjacentHTML('afterbegin', `<pre style="color:#f66;padding:12px">WorldSim failed to start: ${err && err.stack || err}</pre>`); });
