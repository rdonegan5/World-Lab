// WorldSim solver jobs: plain data in, plain data out, so the same code runs in the Web Worker
// (worker.js) and, where workers are not available, on the page itself. Each job takes the
// WASM exports W, a job description, and progress(fraction 0..1, text) called between chunks.
// Used by the grid error estimate and the convergence study: long solves on finer grids.
(function (G) {
  'use strict';
  function mem(W) {
    const f64 = (p, n) => new Float64Array(W.memory.buffer, p, n), held = [];
    const put = a => { if (a == null) return 0; const p = W.ws_alloc(a.length); f64(p, a.length).set(a); held.push([p, a.length]); return p; };
    const take = (n, fill) => { const p = W.ws_alloc(n); try { fill(p); return Float64Array.from(f64(p, n)); } finally { W.ws_free(p, n); } };
    const release = () => { for (const [p, n] of held.splice(0)) W.ws_free(p, n); };
    return { put, take, release };
  }

  // Heat conduction on one grid: the steady state, or the state at time t (adaptive SDIRK3, tolerance tol).
  // J: { g: {nx, ny, dx, dy}, inside, k, rhoc, src, t0, kt, bct, bca, bcb, bcc, steady, t, tol }
  function heat(W, J, progress) {
    const { nx, ny, dx, dy } = J.g, n = nx * ny, M = mem(W), h = W.ws_sim_new(nx, ny, dx, dy);
    try {
      W.ws_sim_set_kt(h, M.put(J.kt));
      const nb = W.ws_sim_setup(h, M.put(J.inside), M.put(J.k), M.put(J.rhoc), M.put(J.src), M.put(J.t0), M.put(J.bct), M.put(J.bca), M.put(J.bcb), M.put(J.bcc), 0);
      M.release();
      if (J.steady) { progress(0, 'steady state'); W.ws_sim_steady(h); }
      else if (J.t > 0) {
        W.ws_sim_set_tol(h, J.tol, 3);
        while (W.ws_sim_advance(h, J.t, 40) === 2) progress(W.ws_sim_get(h, 0) / J.t);
      }
      return { T: M.take(n, p => W.ws_sim_field(h, p)), nb, steps: W.ws_sim_get(h, 2) };
    } finally { M.release(); W.ws_sim_free(h); }
  }

  // Deformation (plane stress / strain). J: { g, inside, E, nu, rho, al, dT, bct, bca, bcb, gx, gy, flags }
  function solid(W, J, progress) {
    const { nx, ny, dx, dy } = J.g, M = mem(W);
    progress(0, 'solving');
    const h = W.ws_solid_solve(nx, ny, dx, dy, ...['inside', 'E', 'nu', 'rho', 'al', 'dT', 'bct', 'bca', 'bcb'].map(k => M.put(J[k])), J.gx || 0, J.gy || 0, J.flags);
    M.release();
    try {
      const nn = (nx + 1) * (ny + 1);
      return { disp: M.take(2 * nn, p => W.ws_solid_disp(h, p)), stress: M.take(4 * nx * ny, p => W.ws_solid_stress(h, p)),
        info: Array.from({ length: 10 }, (_, i) => W.ws_solid_get(h, i)) };
    } finally { W.ws_solid_free(h); }
  }

  // Electrostatics (shared elliptic solver). J: { g, er, rho, cv, cid, wall, st, sa, nc, rz }: per-cell ε_r, free charge
  // density, conductor potential (NaN = dielectric) and number, wall fractions (4 per cell), the box sides, the number of conductors,
  // and rz = 1 for round (axisymmetric about the left side).
  function electro(W, J, progress) {
    const { nx, ny, dx, dy } = J.g, n = nx * ny, M = mem(W);
    progress(0, 'solving');
    const fl = J.fq && Array.prototype.some.call(J.fq, Number.isFinite); // floating conductors (fixed charge, potential found)
    const args = [nx, ny, dx, dy, ...['er', 'rho', 'cv', 'cid', 'wall', 'st', 'sa'].map(k => M.put(J[k])), J.rz ? 1 : 0];
    const h = fl ? W.ws_es_solve_f(...args, M.put(J.fq), J.fq.length) : W.ws_es_solve(...args);
    M.release();
    try {
      const fld = k => M.take(n, p => W.ws_es_field(h, k, p));
      return { phi: fld(0), ex: fld(1), ey: fld(2), emag: fld(3), info: Array.from({ length: 13 }, (_, i) => W.ws_es_get(h, i)), Q: Array.from({ length: J.nc }, (_, k) => W.ws_es_charge(h, k)), Vc: Array.from({ length: J.nc }, (_, k) => W.ws_es_potential(h, k)) };
    } finally { W.ws_es_free(h); }
  }

  // Magnetostatics (shared elliptic solver, vector potential A_z). J: { g, mur, jz, brx, bry, st, sa }: per-cell relative
  // permeability, current density (A/m²), magnet remanence (T), the box sides.
  function magneto(W, J, progress) {
    const { nx, ny, dx, dy } = J.g, n = nx * ny, M = mem(W);
    progress(0, 'solving');
    const h = W.ws_mg_solve(nx, ny, dx, dy, ...['mur', 'jz', 'brx', 'bry', 'st', 'sa'].map(k => M.put(J[k])), J.rz ? 1 : 0);
    M.release();
    try {
      const fld = k => M.take(n, p => W.ws_mg_field(h, k, p));
      return { A: fld(0), bx: fld(1), by: fld(2), bmag: fld(3), hx: fld(4), hy: fld(5), hmag: fld(6), info: Array.from({ length: 12 }, (_, i) => W.ws_mg_get(h, i)) };
    } finally { W.ws_mg_free(h); }
  }

  // Groundwater (shared elliptic solver): the steady head with the wells pumping and, when J.times has output times,
  // the transient run from the unpumped steady state. J: { g, tr, st, rch, hv, hid, wall, bt, ba, wells: [cell, Q, rw]…,
  // times, sub, nf: number of fixed-head bodies, nw: number of wells }. Heads per output time come back as one array.
  function groundwater(W, J, progress) {
    const { nx, ny, dx, dy } = J.g, n = nx * ny, M = mem(W), nt = J.times ? J.times.length : 0;
    progress(0, nt ? 'pumping test' : 'solving');
    const args = ['tr', 'st', 'rch', 'hv', 'hid', 'wall', 'bt', 'ba'].map(k => M.put(J[k]));
    const h = W.ws_gw_solve(nx, ny, dx, dy, ...args, J.nw, J.nw ? M.put(J.wells) : 0, nt, nt ? M.put(J.times) : 0, J.sub || 8);
    M.release();
    try {
      const fld = (k, t = 0) => M.take(n, p => W.ws_gw_field(h, k, t, p)), info = Array.from({ length: 19 }, (_, i) => W.ws_gw_get(h, i));
      const out = { head: fld(0), qx: fld(1), qy: fld(2), info, F: Array.from({ length: J.nf }, (_, k) => W.ws_gw_fixed(h, k)),
        wells: Array.from({ length: J.nw }, (_, w) => [W.ws_gw_well(h, w, 0, 0), W.ws_gw_well(h, w, 1, 0)]), h0: fld(3) };
      const K = info[16];
      if (K > 0) {
        out.th = new Float64Array(K * n); out.tqx = new Float64Array(K * n); out.tqy = new Float64Array(K * n);
        for (let k = 0; k < K; k++) { out.th.set(fld(4, k), k * n); out.tqx.set(fld(5, k), k * n); out.tqy.set(fld(6, k), k * n); }
        out.t = Array.from({ length: K }, (_, k) => W.ws_gw_tget(h, k, 0));
        out.tstored = out.t.map((_, k) => W.ws_gw_tget(h, k, 1));
        out.tside = out.t.map((_, k) => [2, 3, 4, 5].map(i => W.ws_gw_tget(h, k, i)));
        out.tF = out.t.map((_, k) => Array.from({ length: J.nf }, (_, g) => W.ws_gw_tget(h, k, 6 + g)));
        out.twells = out.t.map((_, k) => Array.from({ length: J.nw }, (_, w) => [W.ws_gw_well(h, w, 2, k), W.ws_gw_well(h, w, 3, k)]));
      }
      return out;
    } finally { W.ws_gw_free(h); }
  }

  // Air flow from rest on one grid, run to its steady state (J.run.kind 'steady') or for a fixed time
  // while sampling the cross-stream velocity at one point (J.run.kind 'time': a vortex street).
  // J: { g, profile: [4 × 0/1] (parabolic inflow), solid, st, sa, nu, implicit, heat: {on, alpha, sideT, body, t0} | null, cond: {kr, cr, src} | null,
  //      buoy: [g, beta, tref], force: [gx, gy], tg, run: {kind, L, U, tspan, directT, tMax, tEnd, probe: [x, y], dtSample},
  //      nusseltCol: [i, dh] | null }
  function flow(W, J, progress) {
    const { nx, ny, dx, dy } = J.g, n = nx * ny, M = mem(W), h = W.ws_flow_new(nx, ny, dx, dy), R = J.run;
    const get = k => W.ws_flow_get(h, k);
    try {
      W.ws_flow_implicit(h, J.implicit);
      if (J.profile) W.ws_flow_profile(h, ...J.profile);
      W.ws_flow_outline(h, J.outline ? M.put(J.outline) : 0);
      W.ws_flow_setup(h, M.put(J.solid), M.put(J.st), M.put(J.sa), J.nu, 0);
      const H = J.heat;
      W.ws_flow_heat(h, H && H.on ? 1 : 0, H ? H.alpha : 1, M.put(H ? H.sideT : [NaN, NaN, NaN, NaN]), M.put(H ? H.body : new Float64Array(n)), H ? H.t0 : 20, 0);
      if (J.cond) W.ws_flow_conduction(h, M.put(J.cond.kr), M.put(J.cond.cr), M.put(J.cond.src)); else W.ws_flow_conduction(h, 0, 0, 0);
      W.ws_flow_buoyancy(h, ...J.buoy);
      W.ws_flow_force(h, ...J.force);
      if (J.tg) W.ws_flow_taylor_green(h, J.tg);
      M.release();
      const out = { steady: false, note: '', wake: { t: [], v: [] }, force: { x: [], y: [] } };
      // force of the fluid on all obstacles, per metre of depth and per unit density (×ρ for N/m)
      // (smooth outlines: the ring force of each body, summed)
      const phibs = J.phibs ? J.phibs.map(p => { const q = W.ws_alloc(p.length); new Float64Array(W.memory.buffer, q, p.length).set(p); return [q, p.length]; }) : null;
      const fp = W.ws_alloc(2), force = () => {
        if (!phibs) { W.ws_flow_body_force(h, 0, fp); const f = new Float64Array(W.memory.buffer, fp, 2); return [f[0], f[1]]; }
        let fx = 0, fy = 0; for (const [q] of phibs) { W.ws_flow_outline_force(h, q, fp); const f = new Float64Array(W.memory.buffer, fp, 2); fx += f[0]; fy += f[1]; }
        return [fx, fy];
      };
      if (R.kind === 'time') {
        const [px, py] = R.probe, i = Math.min(nx - 1, Math.max(0, Math.floor(px / dx))), j = Math.min(ny, Math.max(0, Math.round(py / dy)));
        const nv = nx * (ny + 1), vp = W.ws_alloc(nv), vv = () => new Float64Array(W.memory.buffer, vp, nv);
        try {
          for (let t = R.dtSample, k = 0; t <= R.tEnd + 1e-12; t += R.dtSample, k++) {
            if (W.ws_flow_advance(h, t, 1e8) === 0) { out.note = 'blew up'; break; }
            W.ws_flow_field(h, 6, vp); out.wake.t.push(get(0)); out.wake.v.push(vv()[j * nx + i]);
            const F = force(); out.force.x.push(F[0]); out.force.y.push(F[1]);
            if (k % 20 === 0) progress(get(0) / R.tEnd);
          }
        } finally { W.ws_free(vp, nv); }
        out.steady = true;
      } else {
        // the page's Steady state criteria: velocity (and temperature) change rates below 1e-5 of their scales
        let r0 = NaN;
        for (;;) {
          if (W.ws_flow_advance(h, get(0) + 1e9, 40) === 0) { out.note = 'blew up'; break; }
          const rv = get(6) * R.L / (R.U * R.U), rt = H && H.on ? get(10) * R.L / R.U / R.tspan : 0;
          if (!(r0 > 0) && get(2) > 20) r0 = Math.max(rv, rt);
          if (R.directT && rv < 1e-5) { out.steady = W.ws_flow_steady_temp(h) >= 0; if (!out.steady) out.note = 'temperature solve did not converge'; break; }
          if (rv < 1e-5 && rt < 1e-5) { out.steady = true; break; }
          if (get(0) > R.tMax) { out.note = 'no steady state'; break; }
          const r = Math.max(rv, rt), f = r0 > 1e-5 && r > 0 ? Math.log(r0 / r) / Math.log(r0 / 1e-5) : 0;
          progress(Math.max(0, Math.min(0.99, Math.max(f, get(0) / R.tMax))));
        }
      }
      out.u = M.take((nx + 1) * ny, p => W.ws_flow_field(h, 5, p));
      out.v = M.take(nx * (ny + 1), p => W.ws_flow_field(h, 6, p));
      out.p = M.take(n, p => W.ws_flow_field(h, 2, p));
      out.speed = M.take(n, p => W.ws_flow_field(h, 4, p));
      out.T = H && H.on ? M.take(n, p => W.ws_flow_field(h, 7, p)) : null;
      out.gets = Array.from({ length: 16 }, (_, k) => get(k));
      out.forceEnd = force(); W.ws_free(fp, 2); if (phibs) phibs.forEach(([q, n]) => W.ws_free(q, n));
      out.sideHeat = [0, 1, 2, 3].map(s => W.ws_flow_side_heat(h, s));
      out.nusselt = J.nusseltCol && H && H.on ? W.ws_flow_nusselt(h, J.nusseltCol[0], J.nusseltCol[1]) : NaN;
      return out;
    } finally { M.release(); W.ws_flow_free(h); }
  }

  // Richardson extrapolation with Roache's grid convergence index (safety factor 1.25), Celik et al. (2008):
  // f3 on N/2, f2 on the user's grid N, f1 on 2N (refinement ratio 2).
  function gci(f3, f2, f1) {
    const r = 2, e32 = f3 - f2, e21 = f2 - f1, sc = Math.max(Math.abs(f1), Math.abs(f2), Math.abs(f3)) || 1;
    if (![f1, f2, f3].every(Number.isFinite)) return { kind: 'none' };
    if (Math.abs(e21) <= 1e-10 * sc) return { kind: 'exact', p: NaN, ext: f1, err: Math.abs(e21), errFine: 0 };
    const R = e21 / e32;
    if (!(R > 0)) return { kind: 'osc', err: 1.25 * Math.max(Math.abs(e21), Math.abs(e32)) }; // differences change sign
    const p = Math.log(1 / R) / Math.log(r);
    if (p < 0.3) return { kind: 'div', p }; // not shrinking (or too slowly to extrapolate)
    const ext = f1 - e21 / (r ** p - 1);
    return { kind: 'mono', p, ext, err: 1.25 * Math.abs(e21) * r ** p / (r ** p - 1), errFine: 1.25 * Math.abs(e21) / (r ** p - 1) };
  }

  // shedding frequency from a sampled signal: upward zero crossings of (v − mean) over the second half
  function shedding(ts, vs) {
    const n = ts.length, t0 = ts[n - 1] * 0.5, idx = [];
    for (let k = 0; k < n; k++) if (ts[k] >= t0 && Number.isFinite(vs[k])) idx.push(k);
    const mean = idx.reduce((s, k) => s + vs[k], 0) / Math.max(1, idx.length), amp = Math.max(0, ...idx.map(k => Math.abs(vs[k] - mean))), cross = [];
    for (let m = 1; m < idx.length; m++) { const a = vs[idx[m - 1]] - mean, b = vs[idx[m]] - mean; if (a < 0 && b >= 0) cross.push(ts[idx[m - 1]] + (ts[idx[m]] - ts[idx[m - 1]]) * (-a) / (b - a)); }
    return { f: cross.length >= 3 ? (cross.length - 1) / (cross[cross.length - 1] - cross[0]) : NaN, periods: cross.length - 1, amp, mean };
  }

  G.WSJobs = { heat, solid, electro, magneto, groundwater, flow, gci, shedding };
})(typeof self !== 'undefined' ? self : globalThis);
