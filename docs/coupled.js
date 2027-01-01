// Coupled tab: the first chain of domains through the field registry (coupling level 1, one way).
// A metal bar with a voltage across it: DC current flow (−∇·σ∇φ = 0) leaves Joule heat σ|∇φ|², which
// is the heat source of heat conduction, whose temperature rise is the thermal strain of the elastic
// solve. One Rust call runs the chain (ws_chain_run: core/src/couple.rs); the page shows the four
// fields one under the other, checks the textbook cases against their closed forms, and walks a
// learner through the chain step by step.
(function (G) {
  'use strict';
  const $ = id => document.getElementById(id);
  let W = null, host = {}, shown = false, cv = null, ctx = null, pcv = null, pctx = null;

  // ------------------------------------------------------------------ data
  // Electrical conductivity at 20 °C, S/m = 1/resistivity: CRC Handbook of Chemistry and Physics,
  // "Electrical resistivity of pure metals" (copper 1.68×10⁻⁸ Ω·m, aluminium 2.65×10⁻⁸) and typical
  // alloy values from ASM / supplier sheets (cartridge brass C26000 6.2×10⁻⁸, AISI 1010 steel
  // 1.43×10⁻⁷, 304 stainless 7.2×10⁻⁷). Thermal and mechanical data come from the page's own table.
  const SIGMA_SRC = 'CRC Handbook of Chemistry and Physics, electrical resistivity of pure metals at 20 °C; alloys: typical values (ASM Handbook, supplier data sheets)';
  const SIGMA = { copper: 1 / 1.68e-8, aluminium: 1 / 2.65e-8, brass: 1 / 6.2e-8, steel: 1 / 1.43e-7, stainless: 1 / 7.2e-7 };
  const THERMAL = { insulated: 'insulated all round (heats up, never settles)', ends: 'ends held at the start temperature (the electrodes sink the heat)', air: 'cooled by air on every face' };
  const MECH = { free: 'free to grow (held by nothing)', walls: 'between two rigid walls, on a smooth floor' };
  const defaultK = () => ({ L: 0.1, H: 0.01, b: 0.01, mat: 'copper', V: 0.01, thermal: 'insulated', h: 10, tEnd: 60, mech: 'free', neck: false, nw: 0.2, nd: 0.6, N: 100, T0: 20, preset: null, title: '', guide: 0 });
  let K = defaultK(), res = null, cs = null, hover = null;

  // ------------------------------------------------------------------ formatting
  const ENG = [[-15, 'f'], [-12, 'p'], [-9, 'n'], [-6, 'µ'], [-3, 'm'], [0, ''], [3, 'k'], [6, 'M'], [9, 'G'], [12, 'T']];
  function fmtSI(v, unit = '', digits = 3) {
    if (v == null || Number.isNaN(v)) return '–';
    if (!Number.isFinite(v)) return (v < 0 ? '−' : '') + '∞' + (unit ? ' ' + unit : '');
    if (v === 0) return '0' + (unit ? ' ' + unit : '');
    const e = Math.max(-15, Math.min(12, Math.floor(Math.log10(Math.abs(v)) / 3) * 3)), s = ENG.find(q => q[0] === e)[1];
    return `${+(v / 10 ** e).toPrecision(digits)}`.replace('-', '−') + ' ' + s + unit;
  }
  const fmtK = v => `${+v.toPrecision(3)}`.replace('-', '−') + ' K';
  const fmtC = v => `${+v.toPrecision(4)}`.replace('-', '−') + ' °C';
  const fmtErr = e => !Number.isFinite(e) ? '–' : e < 1e-9 ? '<10⁻⁹' : e < 1e-3 ? e.toExponential(1) : (100 * e).toPrecision(2) + '%';
  const esc = t => String(t).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const mat = () => { const m = host.MAT[K.mat]; return { ...m, sigma: SIGMA[K.mat], rhoc: m.rho * m.c }; };

  // ------------------------------------------------------------------ the run
  function grid() {
    const nx = Math.max(20, Math.min(400, Math.round(K.N))), dx = K.L / nx;
    const ny = Math.max(K.neck ? 10 : 4, Math.round(K.H / dx));
    return { nx, ny, dx, dy: K.H / ny };
  }
  function inside(g) {
    const a = new Float64Array(g.nx * g.ny).fill(1);
    if (!K.neck) return a;
    const x0 = K.L * (0.5 - K.nw / 2), x1 = K.L * (0.5 + K.nw / 2), y0 = K.H * (1 - K.nd);
    for (let c = 0; c < a.length; c++) {
      const x = (c % g.nx + 0.5) * g.dx, y = (Math.floor(c / g.nx) + 0.5) * g.dy;
      if (x > x0 && x < x1 && y > y0) a[c] = 0;
    }
    return a;
  }
  // the cfg array of ws_chain_run (see core/src/ffi.rs)
  function config() {
    const c = new Float64Array(28);
    c.set([K.V, 0, NaN, NaN], 0);
    const side = K.thermal === 'ends' ? [1, 1, 0, 0] : K.thermal === 'air' ? [3, 3, 3, 3] : [0, 0, 0, 0];
    c.set(side, 4);
    c.set(side.map(t => t === 1 ? K.T0 : t === 3 ? K.h : 0), 8);
    c.set(side.map(t => t === 3 ? K.T0 : 0), 12);
    c.set(K.thermal === 'air' ? [3, K.h, K.T0] : [0, 0, 0], 16);
    c.set(K.mech === 'walls' ? [2, 2, 2, 0] : [0, 0, 0, 0], 20);
    c[24] = K.mech === 'free' ? 2 : 0;
    c[25] = K.T0;
    c[26] = K.thermal === 'insulated' ? K.tEnd : 0;
    c[27] = 30;
    return c;
  }
  function withBufs(arrays, fn) {
    const ptrs = arrays.map(a => { const p = W.ws_alloc(a.length); new Float64Array(W.memory.buffer, p, a.length).set(a); return [p, a.length]; });
    try { return fn(...ptrs.map(p => p[0])); } finally { ptrs.forEach(([p, n]) => W.ws_free(p, n)); }
  }
  function solve() {
    const g = grid(), n = g.nx * g.ny, m = mat(), ins = inside(g);
    const fill = v => new Float64Array(n).fill(v);
    const t0 = performance.now();
    const h = withBufs([ins, fill(m.sigma), fill(m.k), fill(m.rhoc), fill(m.E), fill(m.nu), fill(m.at), config()],
      (pi, ps, pk, pr, pe, pn, pa, pc) => W.ws_chain_run(g.nx, g.ny, g.dx, g.dy, pi, ps, pk, pr, pe, pn, pa, pc));
    const nn = (g.nx + 1) * (g.ny + 1), buf = W.ws_alloc(nn);
    const field = k => { const len = W.ws_chain_field(h, k, buf); return Float64Array.from(new Float64Array(W.memory.buffer, buf, len)); };
    const F = { phi: field(0), jx: field(1), jy: field(2), q: field(3), T: field(4), sx: field(5), sy: field(6), txy: field(7), vm: field(8), ux: field(9), uy: field(10) };
    W.ws_free(buf, nn);
    const nf = W.ws_chain_hist(h, 0, 0), hb = W.ws_alloc(Math.max(1, nf));
    const hist = [0, 1, 2, 3, 4].map(k => { W.ws_chain_hist(h, k, hb); return Array.from(new Float64Array(W.memory.buffer, hb, nf)); });
    W.ws_free(hb, Math.max(1, nf));
    const get = k => W.ws_chain_get(h, k);
    res = { g, ins, F, hist: { t: hist[0], tmax: hist[1], tmean: hist[2], vm: hist[3], tmin: hist[4] }, ok: get(0) === 1, P: get(1), I: [2, 3, 4, 5].map(get), t: get(6), steady: get(11) === 1,
      work: { dc: get(8), heat: get(9), solid: get(10) }, ms: performance.now() - t0, m };
    W.ws_chain_free(h);
    cs = check(res);
    renderAll();
    return res;
  }

  // ------------------------------------------------------------------ closed forms
  const finite = a => Array.from(a).filter(Number.isFinite);
  const mean = a => { const f = finite(a); return f.reduce((s, v) => s + v, 0) / Math.max(1, f.length); };
  const maxAbs = a => finite(a).reduce((s, v) => Math.max(s, Math.abs(v)), 0);
  function check(R) {
    const { g, F, m } = R, L = K.L, H = K.H, b = K.b;
    const q = m.sigma * (K.V / L) ** 2; // W/m³
    const rows = [], ex = (name, sim, exact, fmt, kind = 'exact', tol = 1e-6) => rows.push({ name, sim, exact, fmt, kind, err: Math.abs(sim - exact) / Math.max(Math.abs(exact), 1e-300), tol });
    const Iin = R.I[0];
    rows.push({ name: 'power = V·I (energy balance)', sim: R.P * b, exact: K.V * Iin * b, fmt: v => fmtSI(v, 'W'), kind: 'exact', err: Math.abs(R.P - K.V * Iin) / Math.abs(K.V * Iin), tol: 1e-8 });
    let id = 'neck';
    if (!K.neck) {
      ex('current I = σ·V·A/L', Iin * b, m.sigma * K.V * H * b / L, v => fmtSI(v, 'A'), 'exact', 1e-8);
      ex('Joule heat q = σ(V/L)², every cell', mean(F.q), q, v => fmtSI(v, 'W/m³'), 'exact', 1e-8);
      const nx = g.nx, ny = g.ny, ux = F.ux, uy = F.uy;
      const grow = mean(Array.from({ length: ny + 1 }, (_, j) => ux[j * (nx + 1) + nx] - ux[j * (nx + 1)]));
      if (K.thermal === 'insulated') {
        id = 'adiabatic-' + K.mech;
        const dT = q * R.t / m.rhoc;
        ex('temperature rise ΔT = q·t/(ρc)', mean(F.T) - K.T0, dT, fmtK, 'exact', 1e-8);
        if (K.mech === 'free') {
          ex('growth ΔL = α·ΔT·L', grow, m.at * dT * L, v => fmtSI(v, 'm'), 'exact', 1e-6);
          rows.push({ name: 'stress (none: nothing holds it)', sim: maxAbs(F.vm), exact: 0, fmt: v => fmtSI(v, 'Pa'), kind: 'exact', err: maxAbs(F.vm) / (m.E * m.at * Math.max(dT, 1e-300)), tol: 1e-6 });
        } else {
          ex('stress σx = −E·α·ΔT', mean(F.sx), -m.E * m.at * dT, v => fmtSI(v, 'Pa'), 'exact', 1e-6);
          ex('rise of the top (1 + ν)·α·ΔT·H', mean(Array.from({ length: nx + 1 }, (_, i) => uy[ny * (nx + 1) + i])), (1 + m.nu) * m.at * dT * H, v => fmtSI(v, 'm'), 'exact', 1e-6);
        }
      } else if (K.thermal === 'ends') {
        id = 'ends-' + K.mech;
        const peak = q * L * L / (8 * m.k), avg = q * L * L / (12 * m.k);
        ex('peak rise qL²/(8k), mid-bar', Math.max(...finite(F.T)) - K.T0, peak, fmtK, 'grid', 4 / (g.nx * g.nx) + 1e-6);
        if (K.mech === 'free') ex('growth α·qL³/(12k) (thin bar)', grow, m.at * avg * L, v => fmtSI(v, 'm'), 'ref', 0.02);
        else ex('mean σx = −E·α·qL²/(12k) (thin bar)', mean(F.sx), -m.E * m.at * avg, v => fmtSI(v, 'Pa'), 'ref', 0.05);
      } else {
        id = 'air-' + K.mech;
        const bi = K.h * H / (2 * m.k);
        ex(`rise q·LH/(2h(L+H)) (lumped, Bi = ${bi.toPrecision(2)})`, mean(F.T) - K.T0, q * L * H / (2 * K.h * (L + H)), fmtK, 'ref', 0.02 + 10 * bi);
        if (K.mech === 'walls') ex('mean σx = −E·α·ΔT (uniform ΔT)', mean(F.sx), -m.E * m.at * (mean(F.T) - K.T0), v => fmtSI(v, 'Pa'), 'ref', 0.02);
        else ex('growth α·ΔT·L (uniform ΔT)', grow, m.at * (mean(F.T) - K.T0) * L, v => fmtSI(v, 'm'), 'ref', 0.02);
      }
    }
    const exact = rows.filter(r => r.kind !== 'ref'), worst = exact.reduce((s, r) => Math.max(s, r.err), 0);
    return { id, rows, worst, pass: rows.every(r => r.err <= r.tol) };
  }

  // ------------------------------------------------------------------ drawing
  const lut = stops => {
    const rgb = stops.map(h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16))), out = new Uint8Array(768);
    for (let k = 0; k < 256; k++) { const f = k / 255 * (rgb.length - 1), i = Math.min(rgb.length - 2, Math.floor(f)), u = f - i; for (let c = 0; c < 3; c++) out[3 * k + c] = Math.round(rgb[i][c] * (1 - u) + rgb[i + 1][c] * u); }
    return out;
  };
  const SEQ_V = lut(['#2a1d04', '#4d3407', '#7a520b', '#a8720f', '#d28e05', '#f0bd4f', '#fff1cf']);
  const SEQ_Q = lut(['#1d0f09', '#4a1d0b', '#7d2e0c', '#b5440f', '#e76624', '#f5a06c', '#fde3cf']);
  const SEQ_T = lut(['#2f2950', '#3b2f73', '#7a3f8f', '#c2476b', '#e76624', '#f5b04a', '#fdf0c0']);
  const DIV = lut(['#0e3d7e', '#1b64be', '#338ced', '#84b9f3', '#d9d9d9', '#f5a493', '#eb6263', '#c42f30', '#7d1416']);
  const PANELS = [
    { key: 'phi', title: 'Current flow: potential φ', lut: SEQ_V, unit: 'V', fmt: v => fmtSI(v, 'V'), arrow: 'J = −σ∇φ  →  q = J·E = σ|∇φ|²' },
    { key: 'q', title: 'Joule heat q', lut: SEQ_Q, unit: 'W/m³', fmt: v => fmtSI(v, 'W/m³'), arrow: 'dc/joule → heat/source' },
    { key: 'T', title: 'Temperature T', lut: SEQ_T, unit: '°C', fmt: fmtC, arrow: 'heat/temperature − T₀ → solid/dtemp' },
    { key: 'sx', title: 'Thermal stress σx (outline: displacement, exaggerated)', lut: DIV, unit: 'Pa', fmt: v => fmtSI(v, 'Pa'), div: true },
  ];
  let geo = null;
  function layout() {
    if (!cv) return;
    const dpr = devicePixelRatio || 1;
    for (const c of [cv, pcv]) { const r = c.getBoundingClientRect(); if (r.width) { c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); } }
    draw(); drawPlot();
  }
  function rangeOf(a, div) {
    const f = finite(a); if (!f.length) return [0, 1];
    let lo = Math.min(...f), hi = Math.max(...f);
    if (div) { const m = Math.max(Math.abs(lo), Math.abs(hi)) || 1; return [-m, m]; }
    if (hi - lo <= 1e-9 * Math.max(Math.abs(hi), 1e-300)) { const m = Math.abs(hi) || 1; lo -= 0.05 * m; hi += 0.05 * m; }
    return [lo, hi];
  }
  function draw() {
    if (!cv || !shown) return;
    const dpr = devicePixelRatio || 1, Wd = cv.width / dpr, Ht = cv.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#191919'; ctx.fillRect(0, 0, Wd, Ht);
    if (!res) return;
    const { g, F, ins } = res, pad = 14, legendW = 86, gap = 30;
    const pw = Wd - 2 * pad - legendW, ph = Math.max(14, Math.min((Ht - 2 * pad - 4 * 18 - 3 * gap) / 4, pw * K.H / K.L * 1.0 + 1e-9, 90));
    const sc = Math.min(pw / K.L, ph / K.H), bw = K.L * sc, bh = K.H * sc;
    geo = { panels: [] };
    let y = pad;
    const off = document.createElement('canvas'); off.width = g.nx; off.height = g.ny; const octx = off.getContext('2d'), img = octx.createImageData(g.nx, g.ny);
    PANELS.forEach((P, k) => {
      const hl = K.guide - 1 === k;
      ctx.fillStyle = hl ? '#efefef' : '#9c9c9c'; ctx.font = `${hl ? 600 : 400} 12px system-ui, sans-serif`; ctx.textBaseline = 'top';
      ctx.fillText(`${k + 1}. ${P.title}`, pad, y);
      y += 18;
      const x0 = pad, y0 = y, f = finite(F[P.key]);
      // a uniform field (or stress at round-off level: nothing holds the bar) is shown as one value, not a stretched range
      const fmin = Math.min(...f), fmax = Math.max(...f), dTmax = maxAbs(finite(F.T).map(t => t - K.T0));
      const zero = P.div && maxAbs(f) <= 1e-6 * res.m.E * res.m.at * Math.max(dTmax, 1e-300);
      const flat = zero || fmax - fmin <= 1e-9 * Math.max(Math.abs(fmax), Math.abs(fmin), 1e-300);
      const vals = zero ? F[P.key].map(v => Number.isFinite(v) ? 0 : v) : F[P.key];
      const [lo, hi] = flat ? (P.div ? [-1, 1] : [fmin - 1, fmin + 1]) : rangeOf(vals, P.div);
      for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
        const c = j * g.nx + i, o = 4 * ((g.ny - 1 - j) * g.nx + i), v = vals[c];
        if (!ins[c] || !Number.isFinite(v)) { img.data[o + 3] = 0; continue; }
        const qk = Math.max(0, Math.min(255, Math.round((v - lo) / (hi - lo) * 255)));
        img.data[o] = P.lut[3 * qk]; img.data[o + 1] = P.lut[3 * qk + 1]; img.data[o + 2] = P.lut[3 * qk + 2]; img.data[o + 3] = 255;
      }
      octx.putImageData(img, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(off, x0, y0, bw, bh);
      if (hl) { ctx.strokeStyle = '#338ced'; ctx.lineWidth = 2; ctx.strokeRect(x0 - 3, y0 - 3, bw + 6, bh + 6); }
      // electrodes on the ends
      if (k === 0) { ctx.fillStyle = '#d28e05'; ctx.fillRect(x0 - 5, y0, 4, bh); ctx.fillStyle = '#6d7781'; ctx.fillRect(x0 + bw + 1, y0, 4, bh); }
      if (k === 3) drawDeformed(x0, y0, sc);
      // legend
      const lx = x0 + bw + 14, lh = Math.max(bh, 30);
      const grad = ctx.createLinearGradient(0, y0 + lh, 0, y0);
      for (let s = 0; s <= 8; s++) { const qk = Math.round(s / 8 * 255); grad.addColorStop(s / 8, `rgb(${P.lut[3 * qk]},${P.lut[3 * qk + 1]},${P.lut[3 * qk + 2]})`); }
      ctx.fillStyle = '#9c9c9c'; ctx.font = '11px system-ui, sans-serif';
      if (flat) { ctx.textBaseline = 'middle'; ctx.fillText(zero ? 'none (0)' : 'uniform', lx, y0 + lh / 2 - 8); ctx.fillText(zero ? '' : P.fmt(fmin), lx, y0 + lh / 2 + 8); }
      else {
        ctx.fillStyle = grad; ctx.fillRect(lx, y0, 8, lh);
        ctx.fillStyle = '#9c9c9c'; ctx.textBaseline = 'top'; ctx.fillText(P.fmt(hi), lx + 12, y0);
        ctx.textBaseline = 'bottom'; ctx.fillText(P.fmt(lo), lx + 12, y0 + lh);
      }
      geo.panels.push({ x0, y0, bw, bh, key: P.key, k });
      y = y0 + Math.max(bh, 30);
      if (P.arrow) {
        ctx.fillStyle = '#338ced'; ctx.font = '11px system-ui, sans-serif'; ctx.textBaseline = 'middle';
        const ay = y + gap / 2; ctx.fillText('↓  ' + P.arrow, x0 + 8, ay);
      }
      y += gap;
    });
    if (hover) {
      const { k, c, px, py } = hover, P = PANELS[k], v = F[P.key][c];
      const txt = `${P.title.split(' (')[0]}: ${Number.isFinite(v) ? P.fmt(v) : 'outside'}  ·  x = ${fmtSI((c % g.nx + 0.5) * g.dx, 'm')}`;
      ctx.font = '12px system-ui, sans-serif'; const tw = ctx.measureText(txt).width;
      ctx.fillStyle = 'rgba(0,0,0,.8)'; ctx.fillRect(Math.min(px + 10, Wd - tw - 16), py - 26, tw + 12, 20);
      ctx.fillStyle = '#efefef'; ctx.textBaseline = 'middle'; ctx.fillText(txt, Math.min(px + 16, Wd - tw - 10), py - 16);
    }
  }
  function drawDeformed(x0, y0, sc) {
    const { g, F, ins } = res, ux = F.ux, uy = F.uy, umax = Math.max(maxAbs(ux), maxAbs(uy));
    if (!(umax > 0)) return;
    const amp = Math.min(0.06 * K.L, 0.25 * K.H) / umax; // the largest movement drawn as 6% of the length, at most a quarter of the height
    const P = (i, j) => { const n = j * (g.nx + 1) + i; return [x0 + (i * g.dx + amp * ux[n]) * sc, y0 + (K.H - j * g.dy - amp * uy[n]) * sc]; };
    ctx.strokeStyle = '#efefef'; ctx.lineWidth = 1.2; ctx.beginPath();
    // every cell edge that borders the outside
    const inC = (i, j) => i >= 0 && j >= 0 && i < g.nx && j < g.ny && ins[j * g.nx + i] > 0;
    for (let j = 0; j < g.ny; j++) for (let i = 0; i < g.nx; i++) {
      if (!inC(i, j)) continue;
      const seg = (a, b) => { ctx.moveTo(...P(...a)); ctx.lineTo(...P(...b)); };
      if (!inC(i - 1, j)) seg([i, j], [i, j + 1]);
      if (!inC(i + 1, j)) seg([i + 1, j], [i + 1, j + 1]);
      if (!inC(i, j - 1)) seg([i, j], [i + 1, j]);
      if (!inC(i, j + 1)) seg([i, j + 1], [i + 1, j + 1]);
    }
    ctx.stroke();
    ctx.fillStyle = '#9c9c9c'; ctx.font = '11px system-ui, sans-serif'; ctx.textBaseline = 'top';
    ctx.fillText(`outline ×${fmtSI(amp, '', 2).trim()}`, x0 + 4, y0 + K.H * sc + 3);
    if (K.mech === 'walls') { ctx.fillStyle = '#6d7781'; ctx.fillRect(x0 - 6, y0 - 4, 3, K.H * sc + 8); ctx.fillRect(x0 + K.L * sc + 3, y0 - 4, 3, K.H * sc + 8); }
  }
  function onMove(e) {
    if (!geo || !res) return;
    const r = cv.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
    const p = geo.panels.find(q => px >= q.x0 && px < q.x0 + q.bw && py >= q.y0 && py < q.y0 + q.bh);
    if (!p) { if (hover) { hover = null; draw(); } return; }
    const i = Math.min(res.g.nx - 1, Math.floor((px - p.x0) / p.bw * res.g.nx)), j = Math.min(res.g.ny - 1, Math.floor((1 - (py - p.y0) / p.bh) * res.g.ny));
    hover = { k: p.k, c: j * res.g.nx + i, px, py }; draw();
  }

  // ------------------------------------------------------------------ plot
  function drawPlot() {
    if (!pcv || !res || !shown) return;
    const dpr = devicePixelRatio || 1, Wd = pcv.width / dpr, Ht = pcv.height / dpr;
    pctx.setTransform(dpr, 0, 0, dpr, 0, 0); pctx.fillStyle = '#191919'; pctx.fillRect(0, 0, Wd, Ht);
    const m = res.m, q = m.sigma * (K.V / K.L) ** 2;
    let series, xl, yl;
    if (!res.steady) {
      const t = res.hist.t;
      series = [{ name: 'T mean', col: '#e76624', x: t, y: res.hist.tmean }, { name: 'T₀ + q·t/(ρc)', col: '#efefef', dash: true, x: [0, res.t], y: [K.T0, K.T0 + q * res.t / m.rhoc] }];
      xl = 'time (s)'; yl = 'T (°C)';
    } else {
      const { g, F } = res, j = K.neck ? 1 : Math.floor(g.ny / 2), xs = Array.from({ length: g.nx }, (_, i) => (i + 0.5) * g.dx);
      series = [{ name: 'T along the bar', col: '#e76624', x: xs, y: xs.map((_, i) => F.T[j * g.nx + i]) }];
      if (K.thermal === 'ends' && !K.neck) series.push({ name: 'T₀ + q·x(L−x)/(2k)', col: '#efefef', dash: true, x: xs, y: xs.map(x => K.T0 + q * x * (K.L - x) / (2 * m.k)) });
      xl = 'x (m)'; yl = 'T (°C)';
    }
    const all = series.flatMap(s => s.y.filter(Number.isFinite)), xa = series.flatMap(s => s.x);
    let y0 = Math.min(...all), y1 = Math.max(...all); if (y1 - y0 < 1e-9) { y0 -= 0.5; y1 += 0.5; }
    const x0 = Math.min(...xa), x1 = Math.max(...xa) || 1, L = 46, R = 10, T = 10, B = 30;
    const X = x => L + (x - x0) / (x1 - x0) * (Wd - L - R), Y = v => Ht - B - (v - y0) / (y1 - y0) * (Ht - T - B);
    pctx.strokeStyle = '#474747'; pctx.lineWidth = 1; pctx.beginPath(); pctx.moveTo(L, T); pctx.lineTo(L, Ht - B); pctx.lineTo(Wd - R, Ht - B); pctx.stroke();
    pctx.fillStyle = '#9c9c9c'; pctx.font = '11px system-ui, sans-serif';
    pctx.textBaseline = 'middle'; pctx.textAlign = 'right'; [y0, (y0 + y1) / 2, y1].forEach(v => pctx.fillText(+v.toPrecision(4) + '', L - 4, Y(v)));
    pctx.textAlign = 'center'; pctx.textBaseline = 'top'; [x0, (x0 + x1) / 2, x1].forEach(v => pctx.fillText(+v.toPrecision(3) + '', X(v), Ht - B + 4));
    pctx.fillText(xl, (L + Wd - R) / 2, Ht - 14); pctx.textAlign = 'left';
    series.forEach((s, k) => {
      pctx.strokeStyle = s.col; pctx.lineWidth = s.dash ? 1 : 2; pctx.setLineDash(s.dash ? [4, 3] : []); pctx.beginPath();
      s.x.forEach((x, i) => { if (Number.isFinite(s.y[i])) (i ? pctx.lineTo : pctx.moveTo).call(pctx, X(x), Y(s.y[i])); }); pctx.stroke(); pctx.setLineDash([]);
      pctx.fillStyle = s.col; pctx.textBaseline = 'top'; pctx.fillText(s.name, L + 8, T + 2 + 14 * k);
    });
    pctx.save(); pctx.translate(10, (T + Ht - B) / 2); pctx.rotate(-Math.PI / 2); pctx.textAlign = 'center'; pctx.fillStyle = '#9c9c9c'; pctx.fillText(yl, 0, 0); pctx.restore();
  }

  // ------------------------------------------------------------------ panels
  const GUIDE = [
    { t: 'Start', txt: 'A metal bar with a voltage across its ends. Four solvers run one after the other, each handing a field to the next. Press <b>Next</b> to follow it.' },
    { t: 'Current', txt: 'The current solve: −∇·(σ∇φ) = 0 with the left end at V and the right end at 0 V. In a plain bar φ falls in a straight line, so the field E = V/L and the current density J = σE are the same everywhere.' },
    { t: 'Heat source', txt: 'Every bit of metal the current crosses turns electrical energy into heat at q = J·E = σ|∇φ|² (Joule, I²R). This field is written as <code>dc/joule</code> and copied into <code>heat/source</code>: that copy is the whole coupling.' },
    { t: 'Temperature', txt: 'Heat conduction with that source. Insulated all round, every cell heats at the same rate q/(ρc), so the bar warms evenly and never settles. With cooled ends the heat has to flow out through them: the middle runs hottest, in a parabola.' },
    { t: 'Stress', txt: '<code>heat/temperature − T₀</code> becomes the thermal strain α·ΔT of the elastic solve. A free bar just grows by α·ΔT·L with no stress; held between walls it cannot grow, and pushes on them with σx = −E·α·ΔT.' },
    { t: 'Check', txt: 'The Check panel compares each link of the chain with its closed form. Try the walls, the cooled ends or the necked fuse from the examples, or change the voltage: q grows with V², so doubling V makes everything downstream four times larger.' },
  ];
  function renderGuide() {
    const k = Math.max(0, Math.min(GUIDE.length - 1, K.guide | 0));
    $('kSteps').innerHTML = GUIDE.map((s, i) => `<button data-kg="${i}" class="${i === k ? 'cur' : i < k ? 'done' : ''}"><span class="n">${i + 1}</span>${s.t}</button>`).join('');
    $('kSteps').querySelectorAll('[data-kg]').forEach(b => b.onclick = () => { K.guide = +b.dataset.kg; renderGuide(); draw(); });
    $('kNextTxt').innerHTML = GUIDE[k].txt;
    $('kNextBtn').textContent = k < GUIDE.length - 1 ? 'Next' : 'Start over';
  }
  function num(id, k, scale = 1, test = v => v > 0) {
    const el = $(id); if (!el) return;
    el.value = +(K[k] / scale).toPrecision(6);
    el.onchange = () => { const v = +el.value * scale; if (!Number.isFinite(v) || !test(v)) { el.style.borderColor = 'var(--crit)'; return; } el.style.borderColor = ''; K[k] = v; K.preset = null; changed(); };
  }
  function renderSetup() {
    const opt = (o, sel) => Object.entries(o).map(([k, v]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${v}</option>`).join('');
    const mats = Object.keys(SIGMA).map(k => [k, host.MAT[k].name]);
    $('kSetup').innerHTML = `<div class="small" style="display:grid;grid-template-columns:auto 1fr;gap:6px 10px;align-items:center">
      <span>length</span><span><input id="kL" style="width:70px"> mm</span>
      <span>height</span><span><input id="kH" style="width:70px"> mm</span>
      <span title="The bar is solved as a 2D slice; totals (current, power) are for this depth">depth</span><span><input id="kB" style="width:70px"> mm</span>
      <span>material</span><span><select id="kMat">${mats.map(([k, n]) => `<option value="${k}" ${k === K.mat ? 'selected' : ''}>${n}</option>`).join('')}</select></span>
      <span>voltage</span><span><input id="kV" style="width:70px"> mV across the ends</span>
      <span>heat</span><span><select id="kTh">${opt(THERMAL, K.thermal)}</select></span>
      ${K.thermal === 'air' ? `<span>air h</span><span><input id="kh" style="width:70px"> W/m²K</span>` : ''}
      ${K.thermal === 'insulated' ? `<span>run for</span><span><input id="kT" style="width:70px"> s</span>` : ''}
      <span>held</span><span><select id="kMe">${opt(MECH, K.mech)}</select></span>
      <span>neck</span><span><label><input type="checkbox" id="kNeck" ${K.neck ? 'checked' : ''}> a notch from the top in the middle</label></span>
      ${K.neck ? `<span></span><span><input id="kNw" style="width:50px">% of the length wide, <input id="kNd" style="width:50px">% of the height deep</span>` : ''}
      <span>grid</span><span><input id="kN" style="width:60px" type="number" min="20" max="400" step="10"> cells along the bar</span>
    </div>
    <p class="small muted" style="margin:8px 0 0">${esc(host.MAT[K.mat].name)}: σ ${fmtSI(SIGMA[K.mat], 'S/m')}, k ${host.MAT[K.mat].k} W/mK, ρc ${fmtSI(host.MAT[K.mat].rho * host.MAT[K.mat].c, 'J/m³K')}, E ${fmtSI(host.MAT[K.mat].E, 'Pa')}, ν ${host.MAT[K.mat].nu}, α ${fmtSI(host.MAT[K.mat].at, '/K')}. <span title="${esc(SIGMA_SRC)}">Sources</span>: σ from the CRC Handbook; the rest from the page's material table.</p>`;
    num('kL', 'L', 1e-3); num('kH', 'H', 1e-3); num('kB', 'b', 1e-3); num('kV', 'V', 1e-3, v => v !== 0 && Math.abs(v) < 1e4); num('kh', 'h'); num('kT', 'tEnd');
    num('kN', 'N', 1, v => v >= 20 && v <= 400);
    if (K.neck) { num('kNw', 'nw', 0.01, v => v > 0 && v < 1); num('kNd', 'nd', 0.01, v => v > 0 && v < 0.95); }
    $('kMat').onchange = () => { K.mat = $('kMat').value; K.preset = null; changed(); };
    $('kTh').onchange = () => { K.thermal = $('kTh').value; K.preset = null; changed(); };
    $('kMe').onchange = () => { K.mech = $('kMe').value; K.preset = null; changed(); };
    $('kNeck').onchange = () => { K.neck = $('kNeck').checked; K.preset = null; changed(); };
  }
  function renderCheck() {
    if (!cs) { $('kCheck').innerHTML = ''; return; }
    const badge = r => r.kind === 'ref' ? '<span class="badge ref">formula</span>' : r.err <= r.tol ? '<span class="badge ok">exact</span>' : '<span class="badge warn">off</span>';
    $('kCheck').innerHTML = `<table><tr><th style="text-align:left">quantity</th><th>simulated</th><th>closed form</th><th>error</th><th></th></tr>${cs.rows.map(r => `<tr><td style="text-align:left">${esc(r.name)}</td><td>${r.fmt(r.sim)}</td><td>${r.fmt(r.exact)}</td><td style="white-space:nowrap">${r.kind === 'grid' ? fmtErr(r.err) + ' <span class="muted" title="cell-centred finite volumes: the error falls 4× when the grid is doubled">(grid)</span>' : fmtErr(r.err)}</td><td>${badge(r)}</td></tr>`).join('')}</table>
      <p class="small muted" style="margin:6px 0 0">${K.neck ? 'A necked bar has no closed form: the energy balance is the check, and a finer grid shows how far the hot spot is resolved.' : cs.rows.some(r => r.kind === 'ref') ? '<b>formula</b> rows are engineering approximations (thin bar, lumped body), not exact: expect a small gap.' : 'Every link of the chain matches its textbook value to round-off.'}</p>
      <p class="small muted" style="margin:4px 0 0">${res.ok ? '' : '<b style="color:var(--crit)">A solver did not converge.</b> '}${res.g.nx}×${res.g.ny} cells · current ${res.work.dc} CG iterations · heat ${res.steady ? 'steady solve' : res.work.heat + ' time steps'} · stress ${res.work.solid} CG iterations · ${res.ms.toFixed(0)} ms</p>`;
  }
  function renderRead() {
    if (!res) { $('kRead').innerHTML = ''; return; }
    const m = res.m, q = m.sigma * (K.V / K.L) ** 2, I = res.I[0] * K.b, P = res.P * K.b, R = K.V / (res.I[0] * K.b);
    const Tmax = Math.max(...finite(res.F.T)), dT = Tmax - K.T0, vm = maxAbs(res.F.vm), fy = m.fy;
    const parts = [];
    parts.push(`<p><b>Current.</b> ${fmtSI(K.V, 'V')} across ${fmtSI(R, 'Ω')} drives <b>${fmtSI(I, 'A')}</b> (a bus bar's worth: the resistance of a short thick metal bar is tiny). The power it leaves as heat is V·I = <b>${fmtSI(P, 'W')}</b>${K.neck ? '' : `, ${fmtSI(q, 'W/m³')} in every cubic metre`}.</p>`);
    if (K.neck) parts.push(`<p><b>The neck.</b> All the current has to squeeze through the narrow part, so J is higher there and the heat, which goes as J², is higher still: the hottest spot sits in the neck. That is how a fuse works: the neck melts first.</p>`);
    if (K.thermal === 'insulated') parts.push(`<p><b>Temperature.</b> Insulated, the heat has nowhere to go: after ${fmtSI(res.t, 's')} the bar is <b>${fmtK(dT)}</b> warmer and still climbing at ${fmtSI(q / m.rhoc, 'K/s')}${K.neck ? ' in the shoulders, faster in the neck' : ' (q/ρc), evenly'}. A real bar would lose heat to the air, so this is the short-time answer.</p>`);
    else if (K.thermal === 'ends') parts.push(`<p><b>Temperature.</b> The heat flows out through the cold ends, so the middle runs hottest: <b>${fmtK(dT)}</b> above the ends. ${K.neck ? '' : `The steady profile is the parabola q·x(L−x)/(2k): doubling the length makes it 4× hotter.`}</p>`);
    else parts.push(`<p><b>Temperature.</b> Air carries the heat off every face; in the steady state the bar settles <b>${fmtK(dT)}</b> above the air. Metal conducts so well that it is nearly even inside (the Biot number hH/2k is ${(K.h * K.H / (2 * m.k)).toPrecision(2)}).</p>`);
    if (K.mech === 'free') parts.push(`<p><b>Stress.</b> Free, it simply grows: by ${fmtSI(res.F.ux[res.g.nx] - res.F.ux[0], 'm')}. ${K.neck || K.thermal !== 'insulated' ? `An uneven temperature still leaves a little stress (peak von Mises ${fmtSI(vm, 'Pa')}), because hot and cold parts pull on each other.` : 'Even heating and no supports leave no stress at all.'}</p>`);
    else parts.push(`<p><b>Stress.</b> The walls stop it growing, so it is squeezed instead: σx ≈ ${fmtSI(-m.E * m.at * Math.max(mean(res.F.T) - K.T0, 0), 'Pa')} (−E·α·ΔT). Peak von Mises is ${fmtSI(vm, 'Pa')}${fy ? `, ${(100 * vm / fy).toPrecision(2)}% of the yield strength (${fmtSI(fy, 'Pa')}, ${esc(m.fyNote || '')})` : ''}${fy && vm > fy ? ': it would yield, and the linear answer no longer holds' : ''}.</p>`);
    parts.push(`<p class="muted">The coupling runs one way only: the warming does not change σ, so the current is the cold-metal one. Copper's resistance rises about 0.4% per kelvin, so for a large ΔT the real current is lower (two-way coupling, a later stage).</p>`);
    $('kRead').innerHTML = parts.join('');
  }
  function renderAll() { if (!shown) return; renderSetup(); renderGuide(); renderCheck(); renderRead(); draw(); drawPlot(); }

  // ------------------------------------------------------------------ examples, state
  const EX = [
    { id: 'cpl-busbar', badge: 'exact', title: 'I²R-heated bus bar (guided)', desc: 'Copper bar, 10 mV across 100 mm, insulated: current → Joule heat → temperature → growth. Every link against its closed form, step by step.',
      make: () => ({ title: 'I²R-heated bus bar', guide: 1 }) },
    { id: 'cpl-walls', badge: 'exact', title: 'Heated bar between walls', desc: 'The same bar held between rigid walls: it cannot grow, so it is squeezed with σx = −E·α·ΔT, exactly.',
      make: () => ({ title: 'Heated bar between walls', mech: 'walls' }) },
    { id: 'cpl-ends', badge: 'exact', title: 'Bus bar with cooled ends', desc: 'The electrodes sink the heat: steady parabolic temperature, peak qL²/(8k), converging at second order.',
      make: () => ({ title: 'Bus bar with cooled ends', thermal: 'ends', V: 0.02 }) },
    { id: 'cpl-fuse', title: 'Fuse link with a neck', desc: 'A notched copper strip cooled by air: the current crowds into the neck, which runs hottest. Energy balance checked; explore the neck size.',
      make: () => ({ title: 'Fuse link with a neck', thermal: 'air', h: 25, V: 0.005, neck: true, nw: 0.2, nd: 0.6, H: 0.01, N: 120 }) },
  ];
  function state() { return JSON.parse(JSON.stringify({ v: 1, ...K })); }
  function load(st) { K = { ...defaultK(), ...(st || {}) }; if (!SIGMA[K.mat]) K.mat = 'copper'; if (!THERMAL[K.thermal]) K.thermal = 'insulated'; if (!MECH[K.mech]) K.mech = 'free'; delete K.v; solve(); }
  function preset(id) { const ex = EX.find(e => e.id === id); if (!ex) return false; load({ ...ex.make(), preset: id }); host.saveHash && host.saveHash(); return true; }
  let solveTimer = 0;
  function changed() { clearTimeout(solveTimer); solveTimer = setTimeout(() => { solve(); host.saveHash && host.saveHash(); }, 30); }
  function flash(msg) { const h = $('kHint'); if (!h) return; h.textContent = msg; setTimeout(() => { h.textContent = ''; }, 5000); }

  function build() {
    if ($('cplMain')) return;
    const main = document.createElement('main'); main.id = 'cplMain';
    main.innerHTML = `
  <div id="kLeft">
    <div class="panel" id="kGuide"><div id="kSteps"></div><div id="kNext"><span class="lbl">Guide</span><span class="txt" id="kNextTxt"></span><button id="kNextBtn" class="primary">Next</button></div></div>
    <div class="panel" id="kStageWrap"><canvas id="kCanvas"></canvas><div id="kHint"></div></div>
  </div>
  <aside>
    <section class="panel"><h2>Setup</h2><div id="kSetup"></div></section>
    <section class="panel"><h2>Check</h2><div id="kCheck"></div></section>
    <section class="panel"><h2>Plot</h2><canvas id="kPlot" class="chart" style="height:190px"></canvas></section>
    <section class="panel"><h2>Reading the result</h2><div id="kRead" class="small"></div></section>
    <section class="panel"><h2>How it works</h2>
      <details open><summary>One-way coupling through the field registry</summary><p>Each solver is a <i>domain</i> that writes named fields (<code>dc/potential</code>, <code>dc/joule</code>, <code>heat/temperature</code>, <code>solid/sx</code>, ...) into one registry on a shared grid, and reads the fields it needs from it. A <i>link</i> copies one field into another, scaled and shifted: <code>dc/joule → heat/source</code>, and <code>heat/temperature − T₀ → solid/dtemp</code>. The domains run in order each step, so each sees what the one before it just wrote. Nothing flows back (that would be level 2: σ falling as the metal warms).</p></details>
      <details><summary>The current solve</summary><p>Steady current flow, −∇·(σ∇φ) = 0, on the same cell-centred finite volumes as the electric-field tab (multigrid-preconditioned conjugate gradients). The ends are electrodes held at V and 0 V; the other faces let no current out. The heat in each cell is the drop across each of its faces times the current through it, g·Δφ², half to each side of the face; so the heat adds up exactly to V·I, and in a plain bar it is σ(V/L)² in every cell.</p></details>
      <details><summary>Heat and stress</summary><p>Heat conduction with that source: insulated, it is stepped in time (SDIRK3, adaptive); with cooled ends or air it jumps to the steady state. The temperature rise drives thermal strain α·ΔT in the plane-stress elastic solve (bilinear elements with incompatible modes, so a uniform strain and bending are exact).</p></details>
      <details><summary>Validation</summary><p>Exact: the Joule heat σ(V/L)², the current σVA/L, the insulated temperature rise q·t/(ρc), a free bar's growth α·ΔT·L with no stress, and σx = −E·α·ΔT between walls, all to round-off; the cooled-ends parabola (peak qL²/(8k)) converges at second order. Approximate: the thin-bar growth α·qL³/(12k) and the lumped air-cooled rise. A necked bar is checked by its energy balance, P = V·I.</p></details>
    </section>
  </aside>`;
    const first = document.querySelector('body > main'); first.parentNode.insertBefore(main, first.nextSibling);
    cv = $('kCanvas'); ctx = cv.getContext('2d'); pcv = $('kPlot'); pctx = pcv.getContext('2d');
    cv.addEventListener('pointermove', onMove); cv.addEventListener('pointerleave', () => { hover = null; draw(); });
    $('kNextBtn').onclick = () => { K.guide = K.guide < GUIDE.length - 1 ? K.guide + 1 : 0; renderGuide(); draw(); host.saveHash && host.saveHash(); };
    window.addEventListener('resize', () => shown && layout());
  }
  function show() { build(); shown = true; layout(); if (!res) solve(); else renderAll(); requestAnimationFrame(layout); }
  function hide() { shown = false; }

  G.WSCoupled = {
    init(w, h) { W = w; host = h || {}; },
    show, hide, preset, load, state, solve, flash, check: () => cs, result: () => res, shown: () => shown,
    EXAMPLES: EX, SIGMA, get K() { return K; }, set: o => { Object.assign(K, o); return solve(); },
  };
})(typeof self !== 'undefined' ? self : globalThis);
