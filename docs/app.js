// WorldSim · Heat — web front end. No framework; the solver is worldsim_core.wasm (Rust).
'use strict';
(async () => {
const $ = id => document.getElementById(id);

// ---------------------------------------------------------------- data
// Near 300 K, Incropera Tables A.1–A.6. k W/mK, rho kg/m³, c J/kgK.
const MAT = {
  copper:    { name: 'Copper', k: 401, rho: 8933, c: 385, col: '#b87333' },
  aluminium: { name: 'Aluminium', k: 237, rho: 2702, c: 903, col: '#a8b2bd' },
  steel:     { name: 'Carbon steel', k: 63.9, rho: 7832, c: 434, col: '#6d7781' },
  stainless: { name: 'Stainless steel 304', k: 14.9, rho: 7900, c: 477, col: '#8d99a3' },
  glass:     { name: 'Glass (plate)', k: 1.4, rho: 2500, c: 750, col: '#9fd3d9' },
  concrete:  { name: 'Concrete', k: 1.4, rho: 2300, c: 880, col: '#a9a39a' },
  wood:      { name: 'Wood (oak, across grain)', k: 0.17, rho: 545, c: 2385, col: '#a0703c' },
  water:     { name: 'Water (still)', k: 0.613, rho: 997, c: 4179, col: '#3d7fd1' },
  air:       { name: 'Air (still)', k: 0.0263, rho: 1.161, c: 1007, col: '#d6e6f2' },
};
const alphaOf = m => MAT[m].k / (MAT[m].rho * MAT[m].c);
const BC_NAMES = ['Insulated', 'Fixed temperature', 'Heat flux', 'Convection'];
const BC_COL = ['#9c9c9c', '#338ced', '#e76624', '#0aac23'];
const SERIES = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23']; // dark-mode categorical order
const CHROME = { surface: '#191919', ink: '#efefef', ink2: '#9c9c9c', grid: '#303030', axis: '#474747' };

// ---------------------------------------------------------------- wasm
const wasmBytes = await (await fetch('worldsim_core.wasm')).arrayBuffer();
const W = (await WebAssembly.instantiate(wasmBytes, {})).instance.exports;
const f64 = (ptr, n) => new Float64Array(W.memory.buffer, ptr, n);

// ---------------------------------------------------------------- state
const S = {
  W: 0.1, H: 0.1, N: 80, shapes: [], probes: [],
  tool: 'select', snap: true, sel: null, draft: null, running: false,
  speed: 10, tol: 1e-3, view: 'temp', smooth: false, preset: '',
};
const defaultBC = () => ({ t: 3, a: 10, b: 20 });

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
function dims(N) {
  const nx = N, ny = Math.max(1, Math.round(N * S.H / S.W));
  return { nx, ny, dx: S.W / nx, dy: S.H / ny };
}

// Rasterise shapes onto an N-across grid: materials, initial temperatures, face BCs.
function rasterize(N) {
  const g = dims(N), n = g.nx * g.ny;
  const A = { g, n, inside: new Float64Array(n), k: new Float64Array(n).fill(1), rhoc: new Float64Array(n).fill(1),
    src: new Float64Array(n), t0: new Float64Array(n), owner: new Int32Array(n).fill(-1),
    bct: new Float64Array(4 * n), bca: new Float64Array(4 * n), bcb: new Float64Array(4 * n) };
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    const x = (i + 0.5) * g.dx, y = (j + 0.5) * g.dy, c = j * g.nx + i;
    for (let s = S.shapes.length - 1; s >= 0; s--) {
      if (pip(x, y, S.shapes[s].pts)) {
        const sh = S.shapes[s], m = MAT[sh.mat];
        A.owner[c] = s; A.inside[c] = 1; A.k[c] = m.k; A.rhoc[c] = m.rho * m.c; A.t0[c] = sh.T0; A.src[c] = sh.q || 0;
        break;
      }
    }
  }
  const ins = (i, j) => i >= 0 && j >= 0 && i < g.nx && j < g.ny && A.inside[j * g.nx + i] > 0;
  for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
    const c = j * g.nx + i;
    if (!A.inside[c]) continue;
    const x = (i + 0.5) * g.dx, y = (j + 0.5) * g.dy;
    const faces = [[i - 1, j, x - g.dx / 2, y], [i + 1, j, x + g.dx / 2, y], [i, j - 1, x, y - g.dy / 2], [i, j + 1, x, y + g.dy / 2]];
    faces.forEach(([ni, nj, mx, my], d) => {
      if (ins(ni, nj)) return;
      let best = 1e300, bc = null;
      for (const sh of S.shapes) for (let e = 0; e < sh.pts.length; e++) {
        const dd = segDist(mx, my, sh.pts[e], sh.pts[(e + 1) % sh.pts.length]);
        if (dd < best) { best = dd; bc = sh.edges[e]; }
      }
      if (bc) { A.bct[4 * c + d] = bc.t; A.bca[4 * c + d] = bc.a; A.bcb[4 * c + d] = bc.b; }
    });
  }
  return A;
}

// ---------------------------------------------------------------- simulation
let sim = 0, cur = null, P = { n: -1 }, field = new Float64Array(0);
function buffers(n) {
  if (P.n === n) return;
  if (P.n >= 0) for (const [key, len] of [['inside', 1], ['k', 1], ['rhoc', 1], ['src', 1], ['t0', 1], ['field', 1], ['bct', 4], ['bca', 4], ['bcb', 4]]) W.ws_free(P[key], len * P.n);
  P = { n };
  for (const key of ['inside', 'k', 'rhoc', 'src', 't0', 'field']) P[key] = W.ws_alloc(n);
  for (const key of ['bct', 'bca', 'bcb']) P[key] = W.ws_alloc(4 * n);
}
// Make a solver for raster A; returns the handle.
function makeSim(A, handle, keep) {
  if (!handle) handle = W.ws_sim_new(A.g.nx, A.g.ny, A.g.dx, A.g.dy);
  buffers(A.n);
  for (const key of ['inside', 'k', 'rhoc', 'src', 't0']) f64(P[key], A.n).set(A[key]);
  for (const key of ['bct', 'bca', 'bcb']) f64(P[key], 4 * A.n).set(A[key]);
  A.nb = W.ws_sim_setup(handle, P.inside, P.k, P.rhoc, P.src, P.t0, P.bct, P.bca, P.bcb, keep ? 1 : 0);
  return handle;
}
function readField(handle, A) {
  W.ws_sim_field(handle, P.field);
  return Float64Array.from(f64(P.field, A.n));
}
const get = what => W.ws_sim_get(sim, what);

let hist, E0;
function resetHistory() {
  hist = { t: [], probes: S.probes.map(() => []), err: [] };
  E0 = get(6);
  sample(true);
}

// Apply the current setup. keep=true: keep temperatures/time (BC or material edits).
function apply(keep) {
  const A = rasterize(S.N);
  const same = cur && cur.g.nx === A.g.nx && cur.g.ny === A.g.ny;
  if (!same && sim) { W.ws_sim_free(sim); sim = 0; }
  const tBefore = sim ? get(0) : 0;
  sim = makeSim(A, sim, keep && same);
  W.ws_sim_set_tol(sim, S.tol * tempScale(), 3);
  cur = A;
  field = readField(sim, cur);
  caseInfo = detectCase();
  const restarted = !(keep && same) || (tBefore > 0 && get(0) === 0);
  if (restarted) { steadied = false; study = null; $('studyBody').innerHTML = ''; resetHistory(); } else E0 = get(6) - get(7); // material change shifts stored heat
  updateRange();
  renderSel(); renderVal(); renderProbes(); saveHash();
}
// Tolerance is given in kelvin; the solver uses absolute K, so scale is 1.
const tempScale = () => 1;

// ---------------------------------------------------------------- analytic cases
let caseInfo = null, study = null, studying = false, steadied = false;
const near = (a, b, tol) => Math.abs(a - b) <= tol;
function detectCase() {
  if (S.shapes.length !== 1) return null;
  const s = S.shapes[0], tol = 1e-9 * Math.max(S.W, S.H);
  const want = [[0, 0], [S.W, 0], [S.W, S.H], [0, S.H]];
  if (s.pts.length !== 4 || !s.pts.every((p, i) => near(p[0], want[i][0], tol) && near(p[1], want[i][1], tol))) return null;
  if (s.q) return null;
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
// Exact field on raster A at time t (per cell, NaN outside), plus validity.
function exactField(cs, A, t) {
  if (!cs || !(t > 0)) return null;
  const { nx, ny, dx, dy } = A.g, out = new Float64Array(A.n).fill(NaN);
  const xs = i => (i + 0.5) * dx, ys = j => (j + 0.5) * dy;
  let valid = true, note = '';
  let fx, fy; // per-column / per-row factors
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
    const far = W.ws_erfc(len / s);
    valid = far < 1e-3;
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
const fmtLen = m => m < 0.01 ? (m * 1000).toPrecision(3) + ' mm' : m < 1 ? (m * 100).toPrecision(3) + ' cm' : m.toPrecision(3) + ' m';
const fmtT = v => (Math.abs(v) >= 1000 ? v.toFixed(0) : v.toPrecision(4)) + ' °C';
const fmtE = v => v === 0 ? '0' : Math.abs(v) < 1e-2 || Math.abs(v) >= 1e5 ? v.toExponential(2) : v.toPrecision(3);

// ---------------------------------------------------------------- view transform
const cv = $('stage'), ctx = cv.getContext('2d');
let view = { sc: 1, ox: 0, oy: 0, dpr: 1 };
function layout() {
  const r = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr);
  const m = 24, wAvail = r.width - 2 * m - 90, hAvail = r.height - 2 * m;
  const sc = Math.max(1, Math.min(wAvail / S.W, hAvail / S.H));
  view = { sc, ox: m + (wAvail - S.W * sc) / 2, oy: m + (hAvail - S.H * sc) / 2, dpr };
  const lb = $('legendBar'); lb.width = 18 * dpr; lb.height = lb.getBoundingClientRect().height * dpr;
}
const toPx = (x, y) => [view.ox + x * view.sc, view.oy + (S.H - y) * view.sc];
const fromPx = (px, py) => [(px - view.ox) / view.sc, S.H - (py - view.oy) / view.sc];

// ---------------------------------------------------------------- colour map (cold blue → neutral → hot red)
const STOPS = ['#0e3d7e', '#1b64be', '#338ced', '#84b9f3', '#d9d9d9', '#f5a493', '#eb6263', '#c42f30', '#7d1416'];
const LUT = (() => {
  const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const cs = STOPS.map(rgb), out = new Uint8ClampedArray(256 * 3);
  for (let i = 0; i < 256; i++) {
    const u = i / 255 * (cs.length - 1), k = Math.min(cs.length - 2, Math.floor(u)), f = u - k;
    for (let ch = 0; ch < 3; ch++) out[3 * i + ch] = cs[k][ch] + (cs[k + 1][ch] - cs[k][ch]) * f;
  }
  return out;
})();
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
function draw() {
  const d = view.dpr;
  ctx.setTransform(d, 0, 0, d, 0, 0);
  const r = cv.getBoundingClientRect();
  ctx.fillStyle = CHROME.surface; ctx.fillRect(0, 0, r.width, r.height);
  // domain
  const [x0, y0] = toPx(0, S.H), wpx = S.W * view.sc, hpx = S.H * view.sc;
  ctx.fillStyle = '#111'; ctx.fillRect(x0, y0, wpx, hpx);
  ctx.strokeStyle = CHROME.grid; ctx.lineWidth = 1;
  const step = niceStep(Math.max(S.W, S.H) / 10);
  ctx.beginPath();
  for (let x = 0; x <= S.W + 1e-12; x += step) { const [px] = toPx(x, 0); ctx.moveTo(px, y0); ctx.lineTo(px, y0 + hpx); }
  for (let y = 0; y <= S.H + 1e-12; y += step) { const [, py] = toPx(0, y); ctx.moveTo(x0, py); ctx.lineTo(x0 + wpx, py); }
  ctx.stroke();
  ctx.fillStyle = CHROME.ink2; ctx.font = '11px system-ui'; ctx.textAlign = 'left';
  ctx.fillText(`${fmtLen(S.W)} × ${fmtLen(S.H)} · grid lines every ${fmtLen(step)}`, x0, y0 - 6);

  if (cur && cur.nb > 0) {
    const { nx, ny } = cur.g;
    off.width = nx; off.height = ny;
    const img = offCtx.createImageData(nx, ny), px = img.data;
    const [lo, hi] = range, inv = 255 / (hi - lo);
    for (let r2 = 0; r2 < ny; r2++) {
      const j = ny - 1 - r2;
      for (let i = 0; i < nx; i++) {
        const c = j * nx + i, o = 4 * (r2 * nx + i);
        if (!cur.inside[c]) { px[o + 3] = 0; continue; }
        if (S.view === 'mat') {
          const col = MAT[S.shapes[cur.owner[c]].mat].col;
          px[o] = parseInt(col.slice(1, 3), 16); px[o + 1] = parseInt(col.slice(3, 5), 16); px[o + 2] = parseInt(col.slice(5, 7), 16);
        } else {
          const q = Math.max(0, Math.min(255, Math.round((field[c] - lo) * inv)));
          px[o] = LUT[3 * q]; px[o + 1] = LUT[3 * q + 1]; px[o + 2] = LUT[3 * q + 2];
        }
        px[o + 3] = 255;
      }
    }
    offCtx.putImageData(img, 0, 0);
    ctx.imageSmoothingEnabled = S.smooth;
    ctx.drawImage(off, x0, y0, wpx, hpx);
  }
  // shapes and edges
  S.shapes.forEach((sh, s) => {
    sh.pts.forEach((p, e) => {
      const q = sh.pts[(e + 1) % sh.pts.length], sel = S.sel && S.sel.s === s && S.sel.e === e;
      const [ax, ay] = toPx(...p), [bx, by] = toPx(...q);
      if (sel) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 7; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); }
      ctx.strokeStyle = BC_COL[sh.edges[e].t]; ctx.lineWidth = sel ? 4 : 2.5;
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
    });
    if (S.sel && S.sel.s === s && S.sel.e == null) {
      ctx.setLineDash([5, 4]); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5;
      ctx.beginPath(); sh.pts.forEach((p, i) => { const [x, y] = toPx(...p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.closePath(); ctx.stroke();
      ctx.setLineDash([]);
    }
  });
  // draft
  if (S.draft) {
    const pts = S.draft.preview || S.draft.pts;
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]);
    ctx.beginPath(); pts.forEach((p, i) => { const [x, y] = toPx(...p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    if (S.draft.kind !== 'poly') ctx.closePath();
    ctx.stroke(); ctx.setLineDash([]);
    for (const p of S.draft.pts) { const [x, y] = toPx(...p); ctx.fillStyle = '#fff'; ctx.fillRect(x - 3, y - 3, 6, 6); }
  }
  // probes
  S.probes.forEach((p, k) => {
    const [x, y] = toPx(p.x, p.y);
    ctx.fillStyle = SERIES[k]; ctx.strokeStyle = CHROME.surface; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x, y, 6, 0, 7); ctx.fill(); ctx.stroke();
    ctx.fillStyle = CHROME.ink; ctx.font = '600 11px system-ui'; ctx.textAlign = 'left';
    ctx.fillText(`P${k + 1}`, x + 9, y - 6);
  });
  drawLegend();
}
function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw)), f = raw / p;
  return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p;
}
function drawLegend() {
  const lb = $('legendBar'), c2 = lb.getContext('2d'), h = lb.height, w = lb.width;
  c2.clearRect(0, 0, w, h);
  if (S.view === 'mat') { // material key, top right of the stage
    const used = [...new Set(S.shapes.map(s => s.mat))], cr = cv.getBoundingClientRect();
    ctx.font = '12px system-ui'; ctx.textAlign = 'right';
    used.forEach((m, i) => {
      const y = 18 + i * 18, x = cr.width - 12;
      ctx.fillStyle = MAT[m].col; ctx.fillRect(x - 12, y - 9, 12, 12);
      ctx.fillStyle = CHROME.ink; ctx.fillText(MAT[m].name, x - 18, y + 1);
    });
    return;
  }
  for (let y = 0; y < h; y++) {
    const q = Math.round(255 * (1 - y / (h - 1)));
    c2.fillStyle = `rgb(${LUT[3 * q]},${LUT[3 * q + 1]},${LUT[3 * q + 2]})`; c2.fillRect(0, y, w, 1);
  }
  // labels on main canvas
  const r = lb.getBoundingClientRect(), cr = cv.getBoundingClientRect();
  ctx.fillStyle = CHROME.ink2; ctx.font = '11px system-ui'; ctx.textAlign = 'right';
  const lx = r.left - cr.left - 4;
  for (let k = 0; k <= 4; k++) {
    const v = range[1] - (range[1] - range[0]) * k / 4, y = r.top - cr.top + r.height * k / 4;
    ctx.fillText(v.toPrecision(4) + ' °C', lx, y + 4);
  }
}

// ---------------------------------------------------------------- charts (single y-axis, legend + direct labels, crosshair)
function drawChart(canvas, { series, xlabel, ylabel, logY, hover, empty }) {
  const d = window.devicePixelRatio || 1, r = canvas.getBoundingClientRect();
  canvas.width = Math.round(r.width * d); canvas.height = Math.round(r.height * d);
  const c = canvas.getContext('2d'); c.setTransform(d, 0, 0, d, 0, 0);
  c.fillStyle = CHROME.surface; c.fillRect(0, 0, r.width, r.height);
  const pts = series.flatMap(s => s.ys.map((y, i) => [s.xs[i], y])).filter(([x, y]) => isFinite(x) && isFinite(y) && (!logY || y > 0));
  c.font = '11px system-ui';
  if (pts.length < 2) { c.fillStyle = CHROME.ink2; c.textAlign = 'center'; c.fillText(empty || 'No data yet', r.width / 2, r.height / 2); return null; }
  const tf = logY ? Math.log10 : v => v;
  let [x0, x1] = [Math.min(...pts.map(p => p[0])), Math.max(...pts.map(p => p[0]))];
  let [y0, y1] = [Math.min(...pts.map(p => tf(p[1]))), Math.max(...pts.map(p => tf(p[1])))];
  if (x1 <= x0) x1 = x0 + 1;
  if (y1 - y0 < 1e-9) { y0 -= 0.5; y1 += 0.5; }
  if (logY) { y0 = Math.floor(y0); y1 = Math.ceil(y1); } else { const pad = (y1 - y0) * 0.08; y0 -= pad; y1 += pad; }
  const L = 52, R = 54, T = 8, B = 28, pw = r.width - L - R, ph = r.height - T - B;
  const X = x => L + (x - x0) / (x1 - x0) * pw, Y = y => T + (1 - (tf(y) - y0) / (y1 - y0)) * ph;
  // grid + ticks
  c.strokeStyle = CHROME.grid; c.lineWidth = 1; c.fillStyle = CHROME.ink2; c.textAlign = 'right';
  const yt = logY ? Array.from({ length: y1 - y0 + 1 }, (_, i) => 10 ** (y0 + i)) : ticks(y0, y1, 4);
  for (const v of yt) { const y = Y(v); c.beginPath(); c.moveTo(L, y); c.lineTo(L + pw, y); c.stroke(); c.fillText(logY ? '1e' + Math.round(Math.log10(v)) : fmtTick(v), L - 6, y + 4); }
  c.textAlign = 'center';
  for (const v of ticks(x0, x1, 4)) c.fillText(fmtTime(v), X(v), T + ph + 16);
  c.strokeStyle = CHROME.axis; c.beginPath(); c.moveTo(L, T + ph); c.lineTo(L + pw, T + ph); c.stroke();
  c.save(); c.translate(12, T + ph / 2); c.rotate(-Math.PI / 2); c.textAlign = 'center'; c.fillText(ylabel, 0, 0); c.restore();
  // lines
  c.lineWidth = 2; c.lineJoin = 'round';
  for (const s of series) {
    c.strokeStyle = s.color; c.beginPath(); let on = false;
    s.xs.forEach((x, i) => { const y = s.ys[i]; if (!isFinite(y) || (logY && y <= 0)) { on = false; return; } on ? c.lineTo(X(x), Y(y)) : c.moveTo(X(x), Y(y)); on = true; });
    c.stroke();
  }
  // direct labels at line ends (≤4 series)
  if (series.length > 1 && series.length <= 4) {
    c.textAlign = 'left'; c.fillStyle = CHROME.ink;
    const ends = series.map(s => { let i = s.ys.length - 1; while (i >= 0 && !isFinite(s.ys[i])) i--; return i >= 0 ? { s, y: Y(s.ys[i]) } : null; }).filter(Boolean).sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 12);
    for (const e of ends) { c.fillStyle = e.s.color; c.fillRect(L + pw + 4, e.y - 1, 8, 2); c.fillStyle = CHROME.ink; c.fillText(e.s.name, L + pw + 14, e.y + 4); }
  }
  // crosshair + tooltip
  if (hover != null && hover >= L && hover <= L + pw) {
    const xv = x0 + (hover - L) / pw * (x1 - x0), s0 = series[0];
    let bi = 0, bd = Infinity; s0.xs.forEach((x, i) => { const dd = Math.abs(x - xv); if (dd < bd) { bd = dd; bi = i; } });
    const hx = X(s0.xs[bi]);
    c.strokeStyle = CHROME.ink2; c.beginPath(); c.moveTo(hx, T); c.lineTo(hx, T + ph); c.stroke();
    const lines = [fmtTime(s0.xs[bi]), ...series.map(s => `${s.name}: ${isFinite(s.ys[bi]) ? (logY ? s.ys[bi].toExponential(2) : s.ys[bi].toPrecision(5)) : '–'}`)];
    const tw = Math.max(...lines.map(l => c.measureText(l).width)) + 16, th = lines.length * 14 + 8;
    const tx = hx + tw + 10 > r.width ? hx - tw - 6 : hx + 6;
    c.fillStyle = 'rgba(11,11,11,0.92)'; c.fillRect(tx, T + 2, tw, th); c.strokeStyle = CHROME.axis; c.strokeRect(tx, T + 2, tw, th);
    c.textAlign = 'left';
    lines.forEach((l, i) => {
      if (i > 0) { c.fillStyle = series[i - 1].color; c.fillRect(tx + 6, T + 2 + i * 14 + 2, 6, 6); }
      c.fillStyle = CHROME.ink; c.fillText(l, tx + (i ? 16 : 8), T + 2 + i * 14 + 10);
      for (const s of series) { const y = s.ys[bi]; if (isFinite(y) && (!logY || y > 0)) { c.fillStyle = s.color; c.strokeStyle = CHROME.surface; c.lineWidth = 2; c.beginPath(); c.arc(hx, Y(y), 4, 0, 7); c.fill(); c.stroke(); } }
    });
  }
  return true;
}
function ticks(a, b, n) {
  const st = niceStep((b - a) / n), out = [];
  for (let v = Math.ceil(a / st) * st; v <= b + 1e-9 * st; v += st) out.push(v);
  return out;
}
const fmtTick = v => Math.abs(v) >= 1000 || (Math.abs(v) < 0.01 && v !== 0) ? v.toExponential(1) : +v.toPrecision(4) + '';
const chartHover = {};
for (const id of ['probeChart', 'errChart']) {
  const el = $(id);
  el.addEventListener('pointermove', e => { chartHover[id] = e.clientX - el.getBoundingClientRect().left; drawCharts(); });
  el.addEventListener('pointerleave', () => { chartHover[id] = null; drawCharts(); });
}
function drawCharts() {
  drawChart($('probeChart'), {
    series: S.probes.map((p, k) => ({ name: `P${k + 1}`, color: SERIES[k], xs: hist.t, ys: hist.probes[k] || [] })),
    ylabel: 'T (°C)', hover: chartHover.probeChart, empty: 'Place a probe, then run',
  });
  drawChart($('errChart'), {
    series: [{ name: 'max error', color: SERIES[0], xs: hist.t, ys: hist.err }],
    ylabel: 'max error (K)', logY: true, hover: chartHover.errChart,
    empty: caseInfo ? 'Run to see the error over time' : 'No exact solution for this setup',
  });
}

// ---------------------------------------------------------------- sampling
let lastErr = null;
function probeValue(p) {
  if (!cur) return NaN;
  const { nx, ny, dx, dy } = cur.g;
  const i = Math.min(nx - 1, Math.max(0, Math.floor(p.x / dx))), j = Math.min(ny - 1, Math.max(0, Math.floor(p.y / dy)));
  return field[j * nx + i];
}
function sample(force) {
  const t = get(0);
  if (!force && hist.t.length && t === hist.t[hist.t.length - 1]) return;
  hist.t.push(t);
  S.probes.forEach((p, k) => { (hist.probes[k] ||= []).push(probeValue(p)); });
  lastErr = null;
  if (caseInfo && t > 0 && !steadied) {
    const ex = exactField(caseInfo, cur, t);
    if (ex) { const e = errorsOf(field, ex.T, cur); lastErr = { ...e, ...ex }; }
  }
  hist.err.push(lastErr && lastErr.valid ? lastErr.max : NaN);
  if (hist.t.length > 3000) { // thin out
    const keep = (_, i) => i % 2 === 0 || i === hist.t.length - 1;
    hist.t = hist.t.filter(keep); hist.err = hist.err.filter(keep); hist.probes = hist.probes.map(a => a.filter(keep));
  }
}

// ---------------------------------------------------------------- run loop
let lastFrame = performance.now(), msPerStep = 2, achieved = 0, lagging = false;
function advance(dtReal) {
  if (!cur || cur.nb === 0) return;
  const t = get(0), target = t + S.speed * dtReal, s0 = get(2) + get(3);
  const budget = Math.max(1, Math.floor(35 / msPerStep));
  const t0 = performance.now();
  const st = W.ws_sim_advance(sim, target, budget);
  const ms = performance.now() - t0, n = get(2) + get(3) - s0;
  if (n > 0) msPerStep = 0.7 * msPerStep + 0.3 * ms / n;
  lagging = st === 2;
  achieved = dtReal > 0 ? (get(0) - t) / dtReal : 0;
  if (st === 0) { S.running = false; setPlay(); flash('The solver could not continue (step size collapsed).'); }
  field = readField(sim, cur);
  updateRange();
  sample();
}
function frame() {
  const now = performance.now();
  const dt = Math.min(0.1, (now - lastFrame) / 1000); lastFrame = now;
  if (S.running) { advance(dt); renderVal(); }
  draw(); drawCharts(); renderStatus();
  requestAnimationFrame(frame);
}
function renderStatus() {
  if (!cur) return;
  const steps = get(2), solves = get(5), cg = get(4);
  const dE = get(6) - E0, qin = get(7), mis = Math.abs(dE - qin) / Math.max(Math.abs(dE), Math.abs(qin), 1e-30);
  const rt = S.running ? (lagging ? `<b>${fmtE(achieved)}×</b> real time (asked ${fmtE(S.speed)}×; grid too fine for that speed)` : `${fmtE(S.speed)}× real time`) : 'paused';
  $('status').innerHTML = [
    `t = <b>${fmtTime(get(0))}</b>`, rt,
    `step h = ${fmtTime(get(1))}`, `steps ${steps} (${get(3)} rejected)`,
    `CG ${solves ? (cg / solves).toFixed(1) : 0} it/solve`, `${cur.nb} cells`,
    `heat in now ${fmtE(get(8))} W/m`,
    `energy balance: stored ${fmtE(dE)} J/m vs in ${fmtE(qin)} J/m (mismatch ${qin || dE ? mis.toExponential(1) : '0'})`,
  ].map(s => `<span>${s}</span>`).join('');
}
let flashTimer;
function flash(msg) { $('hint').textContent = msg; clearTimeout(flashTimer); flashTimer = setTimeout(setHint, 5000); }
function setHint() {
  $('hint').textContent = {
    select: 'Click an edge to set its boundary condition, or inside a shape to set its material.',
    rect: 'Drag to draw a rectangle.', circle: 'Drag from the centre to draw a circle.',
    poly: 'Click corners; click the first corner or press Enter to close. Esc cancels.',
    probe: 'Click to place a probe (up to 6). Click a probe to remove it.',
  }[S.tool];
}

// ---------------------------------------------------------------- panels
function renderSel() {
  const b = $('selBody'), sel = S.sel;
  if (!sel || !S.shapes[sel.s]) { b.className = 'small muted'; b.innerHTML = 'Click a shape or one of its edges with the Select tool.'; return; }
  b.className = 'small';
  const sh = S.shapes[sel.s];
  const matOpts = Object.entries(MAT).map(([k, m]) => `<option value="${k}" ${k === sh.mat ? 'selected' : ''}>${m.name}</option>`).join('');
  const bcForm = (e, idp) => {
    const v = (f, unit, key, title) => `<label class="row">${f} <span><input type="number" step="any" id="${idp}${key}" value="${e[key]}" title="${title}"> ${unit}</span></label>`;
    return `<label class="row">Boundary condition <select id="${idp}t">${BC_NAMES.map((n, i) => `<option value="${i}" ${i === e.t ? 'selected' : ''}>${n}</option>`).join('')}</select></label>` +
      (e.t === 1 ? v('Temperature', '°C', 'a', 'Surface held at this temperature') : '') +
      (e.t === 2 ? v('Heat flux in', 'W/m²', 'a', 'Positive = heat flowing into the body') : '') +
      (e.t === 3 ? v('h', 'W/m²K', 'a', 'Convection coefficient: ~5–25 still air, 10–200 moving air, 500–10 000 water') + v('Fluid T∞', '°C', 'b', 'Temperature of the surrounding fluid') : '');
  };
  if (sel.e != null) {
    const e = sh.edges[sel.e], L = Math.hypot(sh.pts[(sel.e + 1) % sh.pts.length][0] - sh.pts[sel.e][0], sh.pts[(sel.e + 1) % sh.pts.length][1] - sh.pts[sel.e][1]);
    b.innerHTML = `<div class="muted">Shape ${sel.s + 1} (${MAT[sh.mat].name}), edge ${sel.e + 1} of ${sh.pts.length}, length ${fmtLen(L)}</div>` + bcForm(e, 'e_') +
      `<div style="margin-top:6px"><button id="bcAll">Apply to all edges of this shape</button></div>`;
    const upd = () => { e.t = +$('e_t').value; if ($('e_a')) e.a = +$('e_a').value; if ($('e_b')) e.b = +$('e_b').value; apply(true); };
    $('e_t').onchange = () => { const t = +$('e_t').value; Object.assign(e, t === 1 ? { t, a: 20, b: 0 } : t === 2 ? { t, a: 1000, b: 0 } : t === 3 ? { t, a: 10, b: 20 } : { t, a: 0, b: 0 }); apply(true); };
    for (const k of ['a', 'b']) if ($('e_' + k)) $('e_' + k).onchange = upd;
    $('bcAll').onclick = () => { sh.edges = sh.edges.map(() => ({ ...e })); apply(true); };
  } else {
    const m = MAT[sh.mat];
    b.innerHTML = `<div class="muted">Shape ${sel.s + 1}: ${sh.pts.length} edges</div>
      <label class="row">Material <select id="s_mat">${matOpts}</select></label>
      <div class="muted">k = ${m.k} W/mK, ρ = ${m.rho} kg/m³, c = ${m.c} J/kgK, α = ${alphaOf(sh.mat).toExponential(2)} m²/s</div>
      <label class="row">Initial temperature <span><input type="number" step="any" id="s_T0" value="${sh.T0}"> °C</span></label>
      <label class="row">Heat source <span><input type="number" step="any" id="s_q" value="${sh.q || 0}"> W/m³</span></label>
      <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap"><button id="s_front">Bring to front</button><button id="s_del">Delete shape</button></div>
      <div class="muted" style="margin-top:4px">Changing the initial temperature restarts from t = 0.</div>`;
    $('s_mat').onchange = () => { sh.mat = $('s_mat').value; apply(true); };
    $('s_q').onchange = () => { sh.q = +$('s_q').value; apply(true); };
    $('s_T0').onchange = () => { sh.T0 = +$('s_T0').value; apply(false); };
    $('s_del').onclick = () => { S.shapes.splice(sel.s, 1); S.sel = null; apply(false); };
    $('s_front').onclick = () => { S.shapes.push(...S.shapes.splice(sel.s, 1)); S.sel = { s: S.shapes.length - 1 }; apply(false); };
  }
}
function renderVal() {
  const b = $('valBody');
  if (!caseInfo) {
    b.innerHTML = `<div class="small muted">No exact solution matches this setup, so there is nothing to compare with. The energy balance in the status bar is still checked. Load a <b>Validated</b> setup to see the error live.</div>`;
    $('studyBody').innerHTML = '';
    return;
  }
  const e = lastErr;
  const errTxt = !e ? '<span class="muted">Run to compare.</span>' : !e.valid ? `<span class="badge warn">comparison stopped</span> <span class="small">${e.note}</span>` :
    `<div class="big">${e.max.toExponential(2)} K <span class="small muted">max error</span></div>
     <div class="small">${(100 * e.max / (e.dT || 1)).toPrecision(2)}% of the temperature difference ΔT = ${e.dT.toPrecision(4)} K · RMS ${e.rms.toExponential(2)} K · ${e.params}</div>`;
  b.innerHTML = `<div class="small"><span class="badge ok">exact solution</span> ${caseInfo.name}</div>
    <div class="small muted" style="margin:4px 0">${caseInfo.formula}</div>${errTxt}`;
  if (!study && !$('studyBtn')) {
    $('studyBody').innerHTML = `<div style="margin-top:6px"><button id="studyBtn">Convergence study (N/2, N, 2N)</button> <span class="small muted">re-runs to the current time with a tight tolerance</span></div>`;
    $('studyBtn').onclick = runStudy;
  }
}
async function runStudy() {
  S.running = false; setPlay(); // the study borrows the shared WASM buffers
  studying = true;
  const t = get(0) > 0 ? get(0) : 0.02 * Math.min(S.W, S.H) ** 2 / caseInfo.alpha;
  const Ns = [Math.max(4, Math.round(S.N / 2)), S.N, 2 * S.N].filter(N => { const g = dims(N); return g.nx * g.ny <= 90000; });
  study = { t, rows: [] };
  const box = $('studyBody');
  const show = msg => {
    box.innerHTML = `<div class="small" style="margin-top:6px">Convergence at t = ${fmtTime(t)} (time tolerance 1e-7·ΔT)</div>
      <table><tr><th>cells across</th><th>cells</th><th>max error K</th><th>order</th><th>RMS K</th><th>order</th></tr>
      ${study.rows.map((r, i) => `<tr><td>${r.N}</td><td>${r.n}</td><td>${r.max.toExponential(2)}</td><td>${i ? Math.log2(study.rows[i - 1].max / r.max).toFixed(2) : ''}</td><td>${r.rms.toExponential(2)}</td><td>${i ? Math.log2(study.rows[i - 1].rms / r.rms).toFixed(2) : ''}</td></tr>`).join('')}</table>
      <div class="small muted">${msg}</div>`;
  };
  for (const N of Ns) {
    show(`running N = ${N}…`);
    await new Promise(r => setTimeout(r, 30));
    const A = rasterize(N), h = makeSim(A, 0, false);
    const ex = exactField(caseInfo, A, t);
    W.ws_sim_set_tol(h, 1e-7 * (ex ? ex.dT || 1 : 1), 3);
    W.ws_sim_advance(h, t, 1e9);
    const T = readField(h, A);
    W.ws_sim_free(h);
    const e = errorsOf(T, ex.T, A);
    study.rows.push({ N, n: A.nb, ...e });
  }
  buffers(cur.n); // restore buffer size for the live sim
  studying = false;
  show('Order ≈ 2 means the space error drops ~4× each time the cells halve in size: the finite-volume method is second order.');
}
function renderProbes() {
  $('probeList').innerHTML = S.probes.length ? S.probes.map((p, k) => `<div class="probe-row"><span class="dot" style="background:${SERIES[k]}"></span>P${k + 1} at (${fmtLen(p.x)}, ${fmtLen(p.y)}) <button data-rm="${k}" class="small" style="margin-left:auto">remove</button></div>`).join('') : 'Use the Probe tool to place up to 6 probes.';
  $('probeList').querySelectorAll('[data-rm]').forEach(bt => bt.onclick = () => removeProbe(+bt.dataset.rm));
}
function removeProbe(k) { S.probes.splice(k, 1); hist.probes.splice(k, 1); renderProbes(); saveHash(); }
$('matTable').innerHTML = `<table><tr><th>material</th><th>k W/mK</th><th>ρ kg/m³</th><th>c J/kgK</th><th>α m²/s</th></tr>${Object.keys(MAT).map(k => `<tr><td>${MAT[k].name}</td><td>${MAT[k].k}</td><td>${MAT[k].rho}</td><td>${MAT[k].c}</td><td>${alphaOf(k).toExponential(2)}</td></tr>`).join('')}</table>`;
$('newMat').innerHTML = Object.entries(MAT).map(([k, m]) => `<option value="${k}">${m.name}</option>`).join('');

// ---------------------------------------------------------------- editor input
function snapPt([x, y]) {
  if (!S.snap) return [x, y];
  const st = niceStep(Math.max(S.W, S.H) / 40);
  const sx = Math.round(x / st) * st, sy = Math.round(y / st) * st;
  return [Math.min(S.W, Math.max(0, sx)), Math.min(S.H, Math.max(0, sy))];
}
const clampPt = ([x, y]) => [Math.min(S.W, Math.max(0, x)), Math.min(S.H, Math.max(0, y))];
function evtPt(e) { const r = cv.getBoundingClientRect(); return { px: e.clientX - r.left, py: e.clientY - r.top }; }
function addShape(pts) {
  if (pts.length < 3) return;
  let a = 0; for (let i = 0; i < pts.length; i++) { const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % pts.length]; a += x1 * y2 - x2 * y1; }
  if (Math.abs(a) < 1e-12) return;
  S.shapes.push({ pts, mat: $('newMat').value, T0: +$('newT0').value, q: 0, edges: pts.map(defaultBC) });
  S.sel = { s: S.shapes.length - 1 };
  apply(false);
}
function finishPoly() { if (S.draft && S.draft.kind === 'poly' && S.draft.pts.length >= 3) addShape(S.draft.pts); S.draft = null; }
function pick(px, py) {
  let best = 9, hit = null;
  S.shapes.forEach((sh, s) => sh.pts.forEach((p, e) => {
    const [ax, ay] = toPx(...p), [bx, by] = toPx(...sh.pts[(e + 1) % sh.pts.length]);
    const d = segDist(px, py, [ax, ay], [bx, by]);
    if (d < best) { best = d; hit = { s, e }; }
  }));
  if (hit) return hit;
  const [x, y] = fromPx(px, py);
  for (let s = S.shapes.length - 1; s >= 0; s--) if (pip(x, y, S.shapes[s].pts)) return { s };
  return null;
}
cv.addEventListener('pointerdown', e => {
  const { px, py } = evtPt(e), w = fromPx(px, py), p = snapPt(w);
  if (S.tool === 'select') { S.sel = pick(px, py); renderSel(); return; }
  if (S.tool === 'probe') {
    const k = S.probes.findIndex(q => Math.hypot(...toPx(q.x, q.y).map((v, i) => v - [px, py][i])) < 8);
    if (k >= 0) { removeProbe(k); return; }
    if (S.probes.length >= 6) { flash('Up to 6 probes.'); return; }
    const [x, y] = clampPt(w);
    S.probes.push({ x, y }); hist.probes.push(hist.t.map(() => NaN)); hist.probes[S.probes.length - 1][hist.t.length - 1] = probeValue({ x, y });
    renderProbes(); saveHash(); return;
  }
  if (S.tool === 'poly') {
    if (!S.draft) S.draft = { kind: 'poly', pts: [p] };
    else {
      const [fx, fy] = toPx(...S.draft.pts[0]);
      if (S.draft.pts.length >= 3 && Math.hypot(px - fx, py - fy) < 10) finishPoly();
      else S.draft.pts.push(p);
    }
    return;
  }
  try { cv.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
  S.draft = { kind: S.tool, pts: [p], start: p };
});
cv.addEventListener('pointermove', e => {
  const { px, py } = evtPt(e), w = fromPx(px, py), p = snapPt(w);
  // hover readout
  const hv = $('hover');
  if (cur && w[0] >= 0 && w[1] >= 0 && w[0] <= S.W && w[1] <= S.H) {
    const { nx, ny, dx, dy } = cur.g, i = Math.min(nx - 1, Math.floor(w[0] / dx)), j = Math.min(ny - 1, Math.floor(w[1] / dy)), c = j * nx + i;
    const own = cur.owner[c];
    hv.style.display = 'block'; hv.style.left = (px + 14) + 'px'; hv.style.top = (py + 14) + 'px';
    hv.textContent = own >= 0 ? `${fmtT(field[c])} · ${MAT[S.shapes[own].mat].name} · (${fmtLen(w[0])}, ${fmtLen(w[1])})` : `outside the body · (${fmtLen(w[0])}, ${fmtLen(w[1])})`;
  } else hv.style.display = 'none';
  if (!S.draft) return;
  if (S.draft.kind === 'poly') { S.draft.preview = [...S.draft.pts, p]; return; }
  if (S.draft.kind === 'rect') {
    const [x0, y0] = S.draft.start, [x1, y1] = p;
    const [a, b, c2, d2] = [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
    S.draft.pts = [[a, b], [c2, b], [c2, d2], [a, d2]];
  } else if (S.draft.kind === 'circle') {
    const [cx, cy] = S.draft.start, R = Math.hypot(w[0] - cx, w[1] - cy);
    S.draft.pts = Array.from({ length: 48 }, (_, k) => clampPt([cx + R * Math.cos(2 * Math.PI * k / 48), cy + R * Math.sin(2 * Math.PI * k / 48)]));
  }
});
cv.addEventListener('pointerleave', () => { $('hover').style.display = 'none'; });
cv.addEventListener('pointerup', () => {
  if (!S.draft || S.draft.kind === 'poly') return;
  const pts = S.draft.pts; S.draft = null;
  if (pts.length >= 3) addShape(pts);
});
cv.addEventListener('dblclick', () => finishPoly());
window.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  if (e.key === 'Escape') S.draft = null;
  else if (e.key === 'Enter') finishPoly();
  else if ((e.key === 'Delete' || e.key === 'Backspace') && S.sel && S.sel.e == null) { S.shapes.splice(S.sel.s, 1); S.sel = null; apply(false); }
  else if (e.key === ' ') { e.preventDefault(); toggleRun(); }
  else { const t = { s: 'select', r: 'rect', c: 'circle', p: 'poly', t: 'probe' }[e.key.toLowerCase()]; if (t) setTool(t); }
});
function setTool(t) {
  S.tool = t; S.draft = null;
  document.querySelectorAll('.tool').forEach(b => b.classList.toggle('on', b.dataset.tool === t));
  setHint();
}
document.querySelectorAll('.tool').forEach(b => b.onclick = () => setTool(b.dataset.tool));
$('snap').onchange = () => { S.snap = $('snap').checked; };
$('smooth').onchange = () => { S.smooth = $('smooth').checked; };
function setFit(on) { S.fit = on; $('fitRange').checked = on; updateRange(); }
$('fitRange').onchange = () => setFit($('fitRange').checked);
document.querySelectorAll('input[name=view]').forEach(r => r.onchange = () => { S.view = r.value; });

// ---------------------------------------------------------------- run controls
function setPlay() { $('playBtn').textContent = S.running ? 'Pause' : 'Run'; }
function toggleRun() { if (studying) return; S.running = !S.running; lastFrame = performance.now(); setPlay(); }
$('playBtn').onclick = toggleRun;
$('stepBtn').onclick = () => { if (!studying) { advance(0.1); renderVal(); } };
$('resetBtn').onclick = () => { S.running = false; setPlay(); apply(false); };
$('steadyBtn').onclick = () => {
  if (!cur || cur.nb === 0) return;
  const anchored = S.shapes.some(s => s.edges.some(e => e.t === 1 || (e.t === 3 && e.a > 0)));
  if (!anchored) { flash('No steady state: with only insulated or flux edges the temperature never settles (or drifts forever).'); return; }
  W.ws_sim_steady(sim); field = readField(sim, cur); updateRange();
  steadied = true; lastErr = null; renderVal();
  flash('Steady state (t → ∞): the temperatures no longer change; time and history are kept.');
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

// ---------------------------------------------------------------- SVG import
$('svgBtn').onclick = () => $('svgFile').click();
$('svgFile').onchange = async () => {
  const f = $('svgFile').files[0]; if (!f) return;
  importSvg(await f.text());
  $('svgFile').value = '';
};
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
    // M/L/H/V/Z and curves (curves keep only their end points)
    const toks = (el.getAttribute('d') || '').match(/[a-zA-Z]|-?\d*\.?\d+(?:e[-+]?\d+)?/gi) || [];
    let i = 0, cmd = 'M', x = 0, y = 0, pts = [];
    const nArgs = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
    while (i < toks.length) {
      if (/[a-zA-Z]/.test(toks[i])) { cmd = toks[i++]; if (cmd.toUpperCase() === 'Z') { if (pts.length > 2) polys.push(pts); pts = []; continue; } }
      const U = cmd.toUpperCase(), rel = cmd !== U, n = nArgs[U]; if (!n) { i++; continue; }
      const a = toks.slice(i, i + n).map(Number); i += n;
      if (U === 'H') x = rel ? x + a[0] : a[0];
      else if (U === 'V') y = rel ? y + a[0] : a[0];
      else { x = rel ? x + a[n - 2] : a[n - 2]; y = rel ? y + a[n - 1] : a[n - 1]; }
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
  const sc = 0.9 * Math.min(S.W / (x1 - x0 || 1), S.H / (y1 - y0 || 1));
  const ox = (S.W - (x1 - x0) * sc) / 2, oy = (S.H - (y1 - y0) * sc) / 2;
  for (const pts of polys) {
    const mapped = pts.map(([x, y]) => [ox + (x - x0) * sc, oy + (y1 - y) * sc]); // SVG y points down
    S.shapes.push({ pts: mapped, mat: $('newMat').value, T0: +$('newT0').value, q: 0, edges: mapped.map(defaultBC) });
  }
  S.sel = null; apply(false);
  flash(`Imported ${polys.length} shape(s). Transforms in the SVG are ignored; curves keep only their end points.`);
  return polys.length;
}

// ---------------------------------------------------------------- presets
const rect = (W, H) => [[0, 0], [W, 0], [W, H], [0, H]];
const E = (t, a = 0, b = 0) => ({ t, a, b });
function preset(name) {
  const P0 = {
    plate: () => ({ W: 0.1, H: 0.1, N: 80, shapes: [{ pts: rect(0.1, 0.1), mat: 'copper', T0: 100, q: 0, edges: [E(1), E(1), E(1), E(1)] }],
      probes: [{ x: 0.05, y: 0.05 }, { x: 0.025, y: 0.05 }, { x: 0.0125, y: 0.0125 }] }),
    slab: () => ({ W: 0.05, H: 0.0125, N: 80, shapes: [{ pts: rect(0.05, 0.0125), mat: 'steel', T0: 200, q: 0, edges: [E(0), E(1, 20), E(0), E(1, 20)] }],
      probes: [{ x: 0.025, y: 0.006 }, { x: 0.005, y: 0.006 }] }),
    wall: () => ({ W: 0.1, H: 0.02, N: 80, shapes: [{ pts: rect(0.1, 0.02), mat: 'aluminium', T0: 300, q: 0, edges: [E(0), E(3, 2000, 20), E(0), E(0)] }],
      probes: [{ x: 0.001, y: 0.01 }, { x: 0.099, y: 0.01 }] }),
    semi: () => ({ W: 0.02, H: 0.005, N: 80, shapes: [{ pts: rect(0.02, 0.005), mat: 'wood', T0: 20, q: 0, edges: [E(0), E(0), E(0), E(1, 100)] }],
      probes: [{ x: 0.001, y: 0.0025 }, { x: 0.004, y: 0.0025 }] }),
    sink: () => ({ W: 0.1, H: 0.08, N: 80, shapes: [{
      pts: [[0, 0], [0.1, 0], [0.1, 0.015], [0.09, 0.015], [0.09, 0.07], [0.08, 0.07], [0.08, 0.015], [0.055, 0.015], [0.055, 0.07], [0.045, 0.07], [0.045, 0.015], [0.02, 0.015], [0.02, 0.07], [0.01, 0.07], [0.01, 0.015], [0, 0.015]],
      mat: 'aluminium', T0: 20, q: 0, edges: null }], probes: [{ x: 0.05, y: 0.005 }, { x: 0.015, y: 0.065 }] }),
    insert: () => ({ W: 0.1, H: 0.1, N: 80, shapes: [
      { pts: rect(0.1, 0.1), mat: 'stainless', T0: 20, q: 0, edges: [E(0), E(1, 0), E(0), E(1, 100)] },
      { pts: [[0.02, 0.04], [0.08, 0.04], [0.08, 0.06], [0.02, 0.06]], mat: 'copper', T0: 20, q: 0, edges: [E(0), E(0), E(0), E(0)] }],
      probes: [{ x: 0.075, y: 0.05 }, { x: 0.075, y: 0.02 }] }),
    blank: () => ({ W: 0.1, H: 0.1, N: 80, shapes: [], probes: [] }),
  }[name];
  if (!P0) return;
  const p = P0();
  if (name === 'sink') p.shapes[0].edges = p.shapes[0].pts.map((_, i) => i === 0 ? E(1, 80) : E(3, 25, 20));
  Object.assign(S, { W: p.W, H: p.H, N: p.N, shapes: p.shapes, probes: p.probes, sel: null, draft: null, running: false, preset: name });
  $('res').value = String(S.N); setPlay(); layout();
  S.fit = name === 'sink'; $('fitRange').checked = S.fit;
  apply(false);
  autoSpeed(name);
}
function autoSpeed(name) {
  if (!S.shapes.length) { setSpeed(10); return; }
  const a = alphaOf(S.shapes[0].mat);
  // length over which the interesting part happens (semi-infinite: before the far edge feels it)
  const L = { semi: S.W / 4, sink: 0.2, slab: S.W, wall: S.W, insert: S.W }[name] || Math.min(S.W, S.H);
  const tau = L * L / a; // diffusion time
  setSpeed(Math.max(0.01, +(tau / 40).toPrecision(1)));
}
$('preset').onchange = () => { preset($('preset').value); $('preset').value = ''; };

// ---------------------------------------------------------------- share link
function saveHash() {
  const st = { W: S.W, H: S.H, N: S.N, sp: S.speed, sh: S.shapes.map(s => ({ p: s.pts.map(q => q.map(v => +v.toPrecision(6))), m: s.mat, T: s.T0, q: s.q || 0, e: s.edges.map(e => [e.t, e.a, e.b]) })), pr: S.probes.map(p => [p.x, p.y]) };
  history.replaceState(null, '', '#s=' + btoa(unescape(encodeURIComponent(JSON.stringify(st)))));
}
function loadHash() {
  const m = location.hash.match(/#s=(.+)/); if (!m) return false;
  try {
    const st = JSON.parse(decodeURIComponent(escape(atob(m[1]))));
    Object.assign(S, { W: st.W, H: st.H, N: st.N, shapes: st.sh.map(s => ({ pts: s.p, mat: MAT[s.m] ? s.m : 'steel', T0: s.T, q: s.q, edges: s.e.map(([t, a, b]) => ({ t, a, b })) })), probes: st.pr.map(([x, y]) => ({ x, y })) });
    $('res').value = String(S.N); layout(); apply(false); setSpeed(st.sp || 10);
    return true;
  } catch { return false; }
}
$('shareBtn').onclick = async () => { saveHash(); try { await navigator.clipboard.writeText(location.href); flash('Link copied: it reopens this exact setup.'); } catch { flash('Copy the address bar: it holds this setup.'); } };

// ---------------------------------------------------------------- start
window.addEventListener('resize', () => { layout(); });
layout(); setTool('select');
const q = new URLSearchParams(location.search);
if (q.get('preset')) preset(q.get('preset'));
else if (!loadHash()) preset('plate');
if (q.get('view') === 'mat') { S.view = 'mat'; document.querySelector('input[name=view][value=mat]').checked = true; }
if (+q.get('t') > 0 && cur && cur.nb) { // open already advanced to time t (s)
  for (const f of [0.25, 0.5, 0.75, 1]) { W.ws_sim_advance(sim, f * +q.get('t'), 1e7); field = readField(sim, cur); sample(); }
  updateRange(); renderVal();
}
if (q.get('study')) await runStudy();
if (q.get('run')) { S.running = true; setPlay(); }
requestAnimationFrame(frame);
// for tests / console
window.WorldSim = {
  S, W, get, apply, preset, setTool, importSvg, saveHash, loadHash, toPx, runStudy,
  state: () => ({ t: get(0), err: lastErr, caseInfo, field, cells: cur ? cur.nb : 0, study, range, sel: S.sel }),
  advanceTo(t) { W.ws_sim_advance(sim, t, 1e7); field = readField(sim, cur); updateRange(); sample(); renderVal(); },
};
if (q.get('selftest')) { const s = document.createElement('script'); s.src = 'selftest.js'; document.body.appendChild(s); }
})().catch(err => { document.body.insertAdjacentHTML('afterbegin', `<pre style="color:#f66;padding:12px">WorldSim failed to start: ${err && err.stack || err}</pre>`); });
