// Circuits tab: a schematic editor that writes a SPICE netlist, runs it through the Rust core
// (ws_ckt_run: modified nodal analysis), plots node voltages and currents, checks textbook cases
// against their exact answers, and estimates the time-step error of a transient.
// The netlist is the only thing handed to the solver, so an imported .cir file can later take the
// same path (the parser lives in core/src/netlist.rs, on its own).
(function (G) {
  'use strict';
  const $ = id => document.getElementById(id);
  let W = null, host = {};

  // ------------------------------------------------------------------ parts
  const DIODES = {
    '1n4148': { name: '1N4148 (small signal)', is: 2.52e-9, n: 1.752, rs: 0.568 },
    '1n4007': { name: '1N4007 (rectifier)', is: 7.03e-9, n: 1.81, rs: 0.0341 },
    led: { name: 'Red LED', is: 1e-19, n: 2, rs: 5 },
    ideal: { name: 'Textbook (Is = 10 fA, n = 1)', is: 1e-14, n: 1, rs: 0 },
  };
  const WAVES = { dc: 'DC (constant)', step: 'Step', square: 'Square wave', sine: 'Sine' };
  const PARTS = {
    R: { name: 'Resistor', pre: 'R', key: 'r', def: () => ({ r: 1000 }) },
    C: { name: 'Capacitor', pre: 'C', key: 'c', def: () => ({ c: 1e-6, ic: null }) },
    L: { name: 'Inductor', pre: 'L', key: 'l', def: () => ({ l: 10e-3, ic: null }) },
    V: { name: 'Voltage source', pre: 'V', key: 'v', def: () => ({ wave: 'dc', v: 5, v1: 0, v2: 5, td: 0, pw: 1e-3, per: 2e-3, vo: 0, va: 5, freq: 50, ac: 1 }) },
    I: { name: 'Current source', pre: 'I', key: 'i', def: () => ({ wave: 'dc', v: 1e-3, v1: 0, v2: 1e-3, td: 0, pw: 1e-3, per: 2e-3, vo: 0, va: 1e-3, freq: 50, ac: 0 }) },
    D: { name: 'Diode', pre: 'D', key: 'd', def: () => ({ model: '1n4148' }) },
    S: { name: 'Switch', pre: 'S', key: 's', def: () => ({ ton: 1e-3, toff: Infinity, ron: 1e-3, roff: 1e9 }) },
    G: { name: 'Ground', pre: '', key: 'g', one: true, def: () => ({}) },
    N: { name: 'Net label', pre: '', key: 'n', one: true, def: () => ({ label: 'out' }) },
  };
  const UNIT = { R: 'Ω', C: 'F', L: 'H', V: 'V', I: 'A' };

  // SI numbers both ways (the same suffixes as SPICE, but "M" is mega here and "meg" too)
  const SUF = { f: -15, p: -12, n: -9, u: -6, 'µ': -6, m: -3, k: 3, K: 3, M: 6, meg: 6, G: 9, T: 12 };
  function parseSI(s) {
    s = String(s).trim().replace(/\s+/g, '').replace(/[ΩFHVAsz]+$/i, m => /^meg/i.test(m) ? m : '');
    if (/^[-+]?inf(inity)?$/i.test(s) || s === '∞') return s[0] === '-' ? -Infinity : Infinity;
    const m = s.match(/^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)(meg|[fpnuµmkKMGT])?$/i);
    if (!m) return NaN;
    const suf = m[2] ? (/^meg$/i.test(m[2]) ? 'meg' : m[2]) : '';
    return +m[1] * 10 ** (suf ? SUF[suf] ?? SUF[suf.toLowerCase()] : 0);
  }
  const ENG = [[-15, 'f'], [-12, 'p'], [-9, 'n'], [-6, 'µ'], [-3, 'm'], [0, ''], [3, 'k'], [6, 'M'], [9, 'G'], [12, 'T']];
  function fmtSI(v, unit = '', digits = 3) {
    if (v == null || Number.isNaN(v)) return '–';
    if (!Number.isFinite(v)) return (v < 0 ? '−' : '') + '∞' + (unit ? ' ' + unit : '');
    if (v === 0) return '0' + (unit ? ' ' + unit : '');
    const e = Math.max(-15, Math.min(12, Math.floor(Math.log10(Math.abs(v)) / 3) * 3)), s = ENG.find(q => q[0] === e)[1];
    return `${+(v / 10 ** e).toPrecision(digits)}`.replace('-', '−') + ' ' + s + unit;
  }
  // SPICE spelling (meg, u) with enough digits to round-trip
  function spiceNum(v) {
    if (!Number.isFinite(v)) return v > 0 ? '1e30' : '-1e30';
    if (v === 0) return '0';
    const map = { '-15': 'f', '-12': 'p', '-9': 'n', '-6': 'u', '-3': 'm', 0: '', 3: 'k', 6: 'meg', 9: 'g', 12: 't' };
    const e = Math.max(-15, Math.min(12, Math.floor(Math.log10(Math.abs(v)) / 3) * 3));
    return `${+(v / 10 ** e).toPrecision(12)}${map[e]}`;
  }

  // ------------------------------------------------------------------ state
  const defaultAn = () => ({ mode: 'tran', tstop: 5e-3, tstep: 10e-6, uic: false, method: 'trap', fstart: 10, fstop: 1e6, ppd: 50 });
  const C = { parts: [], wires: [], an: defaultAn(), plot: null, preset: null, title: '', dB: false };
  let sel = null, tool = 'select', drag = null, hover = null, view = { s: 22, ox: 0, oy: 0 }, res = null, cs = null, est = null, shown = false, stamp = 0, draft = null;

  const nextName = type => { const pre = PARTS[type].pre; if (!pre) return ''; let k = 1; while (C.parts.some(p => p.name === pre + k)) k++; return pre + k; };
  function addPart(type, x, y, rot = 0, val = {}, name) {
    const p = { id: Math.random().toString(36).slice(2, 9), type, x, y, rot, name: name || nextName(type), val: { ...PARTS[type].def(), ...val } };
    C.parts.push(p); return p;
  }
  // pins: two-terminal parts span 4 grid units centred on (x, y); one-pin parts sit on their pin
  function pins(p) {
    if (PARTS[p.type].one) return [[p.x, p.y]];
    const d = [[2, 0], [0, 2], [-2, 0], [0, -2]][p.rot & 3];
    return [[p.x - d[0], p.y - d[1]], [p.x + d[0], p.y + d[1]]];
  }

  // ------------------------------------------------------------------ nets
  const key = q => q[0] + ',' + q[1];
  const onSeg = (q, a, b) => { // q on segment ab (not at its ends), grid integers
    const cr = (b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]);
    if (cr !== 0) return false;
    const dot = (q[0] - a[0]) * (b[0] - a[0]) + (q[1] - a[1]) * (b[1] - a[1]), len = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
    return dot > 0 && dot < len;
  };
  function nets() {
    const par = new Map(), find = k => { if (!par.has(k)) par.set(k, k); let r = k; while (par.get(r) !== r) r = par.get(r); par.set(k, r); return r; }, uni = (a, b) => par.set(find(a), find(b));
    const pts = [];
    C.parts.forEach(p => pins(p).forEach(q => pts.push(q)));
    C.wires.forEach(w => { pts.push(w.a, w.b); uni(key(w.a), key(w.b)); });
    for (const q of pts) for (const w of C.wires) if (onSeg(q, w.a, w.b)) uni(key(q), key(w.a));
    // the same label on two places joins them; ground is "0"
    const labelOf = new Map(), warn = [];
    const byLabel = new Map();
    C.parts.forEach(p => {
      if (p.type === 'G' || p.type === 'N') {
        const nm = p.type === 'G' ? '0' : String(p.val.label || '').toLowerCase().replace(/[^a-z0-9_]/g, '') || 'net';
        const k = key(pins(p)[0]);
        if (byLabel.has(nm)) uni(k, byLabel.get(nm)); else byLabel.set(nm, k);
      }
    });
    C.parts.forEach(p => {
      if (p.type === 'G' || p.type === 'N') {
        const nm = p.type === 'G' ? '0' : String(p.val.label || '').toLowerCase().replace(/[^a-z0-9_]/g, '') || 'net';
        const r = find(key(pins(p)[0]));
        if (labelOf.has(r) && labelOf.get(r) !== nm) { if (labelOf.get(r) !== '0') { if (nm === '0') labelOf.set(r, '0'); else warn.push(`net labels "${labelOf.get(r)}" and "${nm}" are on the same wire: "${labelOf.get(r)}" is used`); } }
        else labelOf.set(r, nm);
      }
    });
    const name = new Map(); let n = 0;
    const netOf = q => { const r = find(key(q)); if (labelOf.has(r)) return labelOf.get(r); if (!name.has(r)) { do { n++; } while ([...labelOf.values()].includes('n' + n)); name.set(r, 'n' + n); } return name.get(r); };
    // pins with nothing else on them
    const count = new Map(); pts.forEach(q => { const r = find(key(q)); count.set(r, (count.get(r) || 0) + 1); });
    const elems = [];
    C.parts.forEach(p => {
      if (PARTS[p.type].one) return;
      const [a, b] = pins(p).map(netOf);
      elems.push({ p, type: p.type, name: p.name.toLowerCase(), a, b });
    });
    // an end is open when no other part (or ground) shares its node, even if a wire runs off it
    const terms = new Map(); elems.forEach(e => [e.a, e.b].forEach(n => terms.set(n, (terms.get(n) || 0) + 1)));
    const open = new Set();
    elems.forEach(e => [e.a, e.b].forEach((n, k) => { if (n !== '0' && terms.get(n) < 2) { open.add(key(pins(e.p)[k])); warn.push(`${e.p.name}: its ${k ? 'second' : 'first'} end is not connected to anything`); } }));
    const hasGround = C.parts.some(p => p.type === 'G');
    return { elems, netAt: q => (par.has(key(q)) ? netOf(q) : null), warn, hasGround, find, open };
  }

  // ------------------------------------------------------------------ netlist
  function waveText(v) {
    const f = spiceNum;
    switch (v.wave) {
      case 'step': return `PULSE(${f(v.v1)} ${f(v.v2)} ${f(v.td)} 0 0 1e30 1e30)`;
      case 'square': return `PULSE(${f(v.v1)} ${f(v.v2)} ${f(v.td)} 0 0 ${f(v.pw)} ${f(v.per)})`;
      case 'sine': return `SIN(${f(v.vo)} ${f(v.va)} ${f(v.freq)} ${f(v.td)} 0 0)`;
      default: return `DC ${f(v.v)}`;
    }
  }
  function netlist() {
    const N = nets(), L = [`WorldSim circuit${C.title ? ': ' + C.title : ''}`], models = new Map();
    for (const e of N.elems) {
      const v = e.p.val, nm = e.p.name;
      if (e.type === 'R') L.push(`${nm} ${e.a} ${e.b} ${spiceNum(v.r)}`);
      else if (e.type === 'C') L.push(`${nm} ${e.a} ${e.b} ${spiceNum(v.c)}${v.ic != null && Number.isFinite(v.ic) ? ' IC=' + spiceNum(v.ic) : ''}`);
      else if (e.type === 'L') L.push(`${nm} ${e.a} ${e.b} ${spiceNum(v.l)}${v.ic != null && Number.isFinite(v.ic) ? ' IC=' + spiceNum(v.ic) : ''}`);
      else if (e.type === 'V' || e.type === 'I') L.push(`${nm} ${e.a} ${e.b} ${waveText(v)}${v.ac ? ' AC ' + spiceNum(v.ac) : ''}`);
      else if (e.type === 'D') { const m = DIODES[v.model] || DIODES.ideal; models.set('d_' + (DIODES[v.model] ? v.model : 'ideal'), `D(IS=${spiceNum(m.is)} N=${m.n} RS=${spiceNum(m.rs)})`); L.push(`${nm} ${e.a} ${e.b} d_${DIODES[v.model] ? v.model : 'ideal'}`); }
      else if (e.type === 'S') {
        // a time-controlled switch: SPICE's voltage-controlled switch driven by a hidden source
        const c = `${nm.toLowerCase()}#ctl`, on = v.ton, off = v.toff;
        let w;
        if (!(on < Infinity)) w = 'DC 0';
        else if (on <= 0) w = Number.isFinite(off) ? `PULSE(1 0 ${spiceNum(off)} 0 0 1e30 1e30)` : 'DC 1';
        else w = `PULSE(0 1 ${spiceNum(on)} 0 0 ${Number.isFinite(off) && off > on ? spiceNum(off - on) : '1e30'} 1e30)`;
        L.push(`${nm} ${e.a} ${e.b} ${c} 0 sw_${nm.toLowerCase()}`);
        L.push(`V${c} ${c} 0 ${w}`);
        models.set('sw_' + nm.toLowerCase(), `SW(VT=0.5 VH=0 RON=${spiceNum(v.ron)} ROFF=${spiceNum(v.roff)})`);
      }
    }
    for (const [k, m] of models) L.push(`.model ${k} ${m}`);
    const a = C.an;
    if (a.mode === 'op') L.push('.op');
    else if (a.mode === 'ac') L.push(`.ac dec ${Math.max(1, Math.round(a.ppd))} ${spiceNum(a.fstart)} ${spiceNum(a.fstop)}`);
    else L.push(`.tran ${spiceNum(a.tstep)} ${spiceNum(a.tstop)}${a.uic ? ' UIC' : ''}`);
    L.push('.end');
    return { text: L.join('\n') + '\n', N };
  }

  // ------------------------------------------------------------------ run through the core
  const f64 = (p, n) => new Float64Array(W.memory.buffer, p, n);
  function cktText(h, what, k = 0) {
    let cap = 256, p = W.ws_alloc(cap / 8), n = W.ws_ckt_text(h, what, k, p, cap);
    if (n > cap) { W.ws_free(p, cap / 8); cap = Math.ceil(n / 8) * 8; p = W.ws_alloc(cap / 8); n = W.ws_ckt_text(h, what, k, p, cap); }
    const s = new TextDecoder().decode(new Uint8Array(W.memory.buffer, p, Math.min(n, cap)).slice());
    W.ws_free(p, cap / 8); return s;
  }
  // run a netlist: everything copied out of WASM memory, the handle freed
  function runNetlist(text, method = 'trap', hscale = 1) {
    const bytes = new TextEncoder().encode(text), n8 = Math.ceil(bytes.length / 8) + 1, p = W.ws_alloc(n8);
    new Uint8Array(W.memory.buffer, p, bytes.length).set(bytes);
    const h = W.ws_ckt_run(p, bytes.length, method === 'be' ? 1 : 0, hscale);
    W.ws_free(p, n8);
    try {
      const g = k => W.ws_ckt_get(h, k), ns = g(1), r = { ok: !!g(0), error: g(0) ? '' : cktText(h, 0), warnings: Array.from({ length: g(10) }, (_, k) => cktText(h, 2, k)), names: Array.from({ length: ns }, (_, k) => cktText(h, 1, k)),
        opIters: g(5), steps: g(6), halved: g(7), newton: g(11), h: g(12), nodes: g(8), nelem: g(9) };
      r.idx = Object.fromEntries(r.names.map((nm, k) => [nm, k]));
      r.op = g(4) ? r.names.map((_, k) => W.ws_ckt_op(h, k)) : null;
      const nt = g(2);
      if (nt) {
        const b = W.ws_alloc(nt); W.ws_ckt_times(h, b); r.t = Float64Array.from(f64(b, nt)); r.y = r.names.map((_, k) => { W.ws_ckt_tran(h, k, b); return Float64Array.from(f64(b, nt)); }); W.ws_free(b, nt);
      }
      const nf = g(3);
      if (nf) {
        const b = W.ws_alloc(nf); W.ws_ckt_freqs(h, b); r.f = Float64Array.from(f64(b, nf));
        r.re = r.names.map((_, k) => { W.ws_ckt_ac(h, k, 0, b); return Float64Array.from(f64(b, nf)); });
        r.im = r.names.map((_, k) => { W.ws_ckt_ac(h, k, 1, b); return Float64Array.from(f64(b, nf)); });
        r.mag = r.re.map((re, k) => re.map((x, j) => Math.hypot(x, r.im[k][j])));
        r.ph = r.re.map((re, k) => re.map((x, j) => Math.atan2(r.im[k][j], x) * 180 / Math.PI));
        W.ws_free(b, nf);
      }
      return r;
    } finally { W.ws_ckt_free(h); }
  }
  const exact = (k, ...a) => W.ws_ckt_exact(k, ...[...a, 0, 0, 0, 0, 0, 0].slice(0, 6));

  // ------------------------------------------------------------------ textbook cases
  // A single loop of two-terminal parts, walked from the source's + terminal: each part with the terminal
  // it is entered by. Returns null if the parts do not form exactly one loop.
  function loopOf(elems, start) {
    const deg = new Map(); elems.forEach(e => [e.a, e.b].forEach(n => deg.set(n, (deg.get(n) || 0) + 1)));
    if ([...deg.values()].some(d => d !== 2) || elems.some(e => e.a === e.b)) return null;
    const out = [], used = new Set(); let e = start, at = start.a;
    out.push({ e, entry: 'b' }); used.add(e); at = start.a;
    while (out.length < elems.length) {
      const nx = elems.find(x => !used.has(x) && (x.a === at || x.b === at)); if (!nx) return null;
      const entry = nx.a === at ? 'a' : 'b'; out.push({ e: nx, entry }); used.add(nx); at = entry === 'a' ? nx.b : nx.a;
    }
    return at === start.b ? out : null;
  }
  const isConst = v => v.wave === 'dc' || v.wave === 'step' || v.wave === 'square';
  const waveAt = (v, t) => { // as the core: an ideal corner keeps the value before it
    if (v.wave === 'dc') return v.v;
    if (v.wave === 'sine') return t <= v.td ? v.vo : v.vo + v.va * Math.sin(2 * Math.PI * v.freq * (t - v.td));
    if (t <= v.td) return v.v1;
    if (v.wave === 'step') return v.v2;
    let s = t - v.td; if (v.per > 0 && Number.isFinite(v.per)) { s -= Math.floor(s / v.per) * v.per; if (s === 0) return v.v1; }
    return s <= v.pw ? v.v2 : v.v1;
  };
  const corners = (v, tend) => { const c = []; if (v.wave === 'step' && v.td > 0) c.push(v.td); if (v.wave === 'square') for (let s = v.td; s <= tend && c.length < 1e5; s += v.per) { if (s > 0) c.push(s); if (s + v.pw > 0 && s + v.pw <= tend) c.push(s + v.pw); if (!(v.per > 0) || !Number.isFinite(v.per)) break; } return c.filter(t => t <= tend).sort((a, b) => a - b); };
  // first-order response x' = (k·src(t) − x)/τ from x0 for piecewise-constant sources, at sorted times
  function firstOrder(v, k, tau, x0, ts) {
    const cs = corners(v, ts[ts.length - 1]); let x = x0, tc = 0, ci = 0;
    return Array.from(ts, t => {
      while (ci < cs.length && cs[ci] < t) { const L = k * waveAt(v, (tc + cs[ci]) / 2 + 1e-300); x = L + (x - L) * Math.exp(-(cs[ci] - tc) / tau); tc = cs[ci]; ci++; }
      const L = k * waveAt(v, t > tc ? (tc + t) / 2 : t); return L + (x - L) * Math.exp(-(t - tc) / tau);
    });
  }
  const VT27 = () => exact(7);
  function detectCase(N, r) {
    const E = N.elems, by = t => E.filter(e => e.type === t), mode = C.an.mode;
    if (!r || !r.ok || !E.length) return null;
    const V = by('V'), types = E.map(e => e.type).sort().join('');
    const sigOf = (e, sig) => r.idx[`${sig}(${e.name})`];
    // node voltages at each end (numbers at a point, arrays over a run); ground as zeros of the same shape
    const vAcross = (e, arr) => {
      const va = e.a === '0' ? null : arr(r.idx[`v(${e.a})`]), vb = e.b === '0' ? null : arr(r.idx[`v(${e.b})`]), like = va ?? vb;
      const z = like == null || typeof like === 'number' ? 0 : new Float64Array(like.length);
      return [va ?? z, vb ?? z].map(x => typeof x === 'number' ? x : Array.from(x));
    };
    // resistive loop: a source and resistors in series (a divider)
    if (V.length === 1 && E.length >= 3 && by('R').length === E.length - 1 && V[0].p.val.wave === 'dc' && mode !== 'ac') {
      const lp = loopOf(E, V[0]); if (!lp) return null;
      const Rs = lp.slice(1), sum = Rs.reduce((s, q) => s + q.e.p.val.r, 0), Vs = V[0].p.val.v;
      const rows = Rs.map(q => { const want = Vs * q.e.p.val.r / sum * (q.entry === 'a' ? 1 : -1), [va, vb] = vAcross(q.e, k => r.op[k]); return { name: `voltage across ${q.e.p.name}`, got: va - vb, want, unit: 'V' }; });
      rows.push({ name: 'current', got: Math.abs(r.op[sigOf(V[0], 'i')]), want: Math.abs(Vs) / sum, unit: 'A' });
      return { id: 'divider', title: 'Resistors in series (voltage divider)', formula: `Each resistor takes its share of the source: V<sub>k</sub> = V·R<sub>k</sub>/ΣR, with I = V/ΣR (Ohm and Kirchhoff).`, rows, tol: 1e-9, kind: 'op' };
    }
    // source + R + C or source + R + L, in a loop, piecewise-constant source
    if (V.length === 1 && E.length === 3 && (types === 'CRV' || types === 'LRV') && isConst(V[0].p.val) && mode === 'tran' && r.t) {
      const lp = loopOf(E, V[0]); if (!lp) return null;
      const R = by('R')[0], X = E.find(e => e.type === 'C' || e.type === 'L'), q = lp.find(z => z.e === X), sgn = q.entry === 'a' ? 1 : -1, v = V[0].p.val;
      if (X.type === 'C') {
        const tau = R.p.val.r * X.p.val.c, x0 = C.an.uic ? (X.p.val.ic ?? 0) : sgn * waveAt(v, 0);
        const want = firstOrder(v, sgn, tau, x0, r.t), [va, vb] = vAcross(X, k => r.y[k]), got = va.map((a, j) => a - vb[j]);
        return { id: 'rc', title: 'RC charging', formula: `The capacitor voltage relaxes exponentially towards the source: v<sub>C</sub>(t) = V + (v<sub>0</sub> − V)·e<sup>−t/τ</sup>, τ = RC = ${fmtSI(tau, 's')}, restarted at every corner of the source.`, series: { t: r.t, got, want, name: `voltage across ${X.p.name}`, unit: 'V' }, tau, kind: 'tran', tol: 0.01 };
      }
      const tau = X.p.val.l / R.p.val.r, x0 = C.an.uic ? (X.p.val.ic ?? 0) : sgn * waveAt(v, 0) / R.p.val.r;
      const want = firstOrder(v, sgn / R.p.val.r, tau, x0, r.t), got = Array.from(r.y[sigOf(X, 'i')]);
      return { id: 'rl', title: 'RL current rise', formula: `The inductor current relaxes exponentially towards V/R: i<sub>L</sub>(t) = V/R + (i<sub>0</sub> − V/R)·e<sup>−t/τ</sup>, τ = L/R = ${fmtSI(tau, 's')}.`, series: { t: r.t, got, want, name: `current through ${X.p.name}`, unit: 'A' }, tau, kind: 'tran', tol: 0.01 };
    }
    // source-free series RLC (a charged capacitor rings down)
    if (types === 'CLR' && mode === 'tran' && r.t) {
      const lp = loopOf(E, E[0]); if (!lp) return null;
      const [Rp, Lp, Cp] = ['R', 'L', 'C'].map(t => by(t)[0]), R = Rp.p.val.r, L = Lp.p.val.l, Cc = Cp.p.val.c;
      if (!C.an.uic) return { id: 'rlc', hint: 'Tick "start from the initial values (UIC)" in the analysis bar: without it the circuit starts at its DC operating point, which is all zero, and nothing rings.', title: 'Series RLC ring-down' };
      if (Lp.p.val.ic) return null;
      const v0 = Cp.p.val.ic ?? 0, a = R / (2 * L), w0 = 1 / Math.sqrt(L * Cc), zeta = a / w0;
      const want = Array.from(r.t, t => exact(1, R, L, Cc, v0, 0, t)), [va, vb] = vAcross(Cp, k => r.y[k]), got = va.map((x, j) => x - vb[j]);
      const regime = zeta < 1 - 1e-9 ? `underdamped (ζ = ${zeta.toPrecision(3)}): it rings at f<sub>d</sub> = ${fmtSI(Math.sqrt(w0 * w0 - a * a) / (2 * Math.PI), 'Hz')} and decays as e<sup>−αt</sup>, α = R/2L = ${fmtSI(a, '/s')}` : zeta > 1 + 1e-9 ? `overdamped (ζ = ${zeta.toPrecision(3)}): no ringing, two exponentials` : 'critically damped (ζ = 1): the fastest return without overshoot';
      return { id: 'rlc', title: 'Series RLC ring-down', formula: `L·C·v'' + R·C·v' + v = 0 from v(0) = ${fmtSI(v0, 'V')}, i(0) = 0: ${regime}.`, series: { t: r.t, got, want, name: `voltage across ${Cp.p.name}`, unit: 'V' }, zeta, f0: w0 / (2 * Math.PI), kind: 'tran', tol: 0.01 };
    }
    // series RLC driven in AC, output across R
    if (V.length === 1 && types === 'CLRV' && mode === 'ac' && r.f && V[0].p.val.ac) {
      if (!loopOf(E, V[0])) return null;
      const [Rp, Lp, Cp] = ['R', 'L', 'C'].map(t => by(t)[0]), R = Rp.p.val.r, L = Lp.p.val.l, Cc = Cp.p.val.c, A = V[0].p.val.ac;
      const [re, im] = [r.re, r.im].map(arr => { const [a, b] = vAcross(Rp, k => arr[k]); return a.map((x, j) => x - b[j]); });
      const got = re.map((x, j) => Math.hypot(x, im[j]) / A), want = Array.from(r.f, f => exact(2, R, L, Cc, f));
      const f0 = exact(4, L, Cc), Q = Math.sqrt(L / Cc) / R;
      return { id: 'reso', title: 'Series RLC resonance', formula: `Across R: |H| = R/√(R² + (ωL − 1/ωC)²), peak 1 at f<sub>0</sub> = 1/(2π√LC) = ${fmtSI(f0, 'Hz')}, Q = √(L/C)/R = ${Q.toPrecision(3)}, bandwidth f<sub>0</sub>/Q = ${fmtSI(f0 / Q, 'Hz')}.`, series: { t: r.f, got, want, name: `|V across ${Rp.p.name}| / |V source|`, unit: '' }, f0, Q, kind: 'ac', tol: 1e-6 };
    }
    // DC source, resistor and diode in a loop (Shockley, solved exactly with Lambert W)
    if (V.length === 1 && types === 'DRV' && V[0].p.val.wave === 'dc' && mode !== 'ac') {
      const lp = loopOf(E, V[0]); if (!lp) return null;
      const R = by('R')[0], D = by('D')[0], m = DIODES[D.p.val.model] || DIODES.ideal, q = lp.find(z => z.e === D), Vf = (q.entry === 'a' ? 1 : -1) * V[0].p.val.v;
      const want = exact(5, Vf, R.p.val.r + m.rs, m.is, m.n * VT27()), got = r.op[sigOf(D, 'i')], [va, vb] = vAcross(D, k => r.op[k]);
      return { id: 'diode', title: 'Diode and resistor (Shockley)', formula: `I = I<sub>s</sub>(e<sup>V<sub>D</sub>/nV<sub>T</sub></sup> − 1) with V = IR + V<sub>D</sub>, solved exactly: I = (nV<sub>T</sub>/R)·W((I<sub>s</sub>R/nV<sub>T</sub>)·e<sup>(V + I<sub>s</sub>R)/nV<sub>T</sub></sup>) − I<sub>s</sub> (Lambert W), V<sub>T</sub> = kT/q = ${(VT27() * 1e3).toFixed(2)} mV at 27 °C.`,
        rows: [{ name: `current through ${D.p.name}`, got, want, unit: 'A' }, { name: `voltage across ${D.p.name}`, got: va - vb, want: Vf - want * R.p.val.r, unit: 'V' }], tol: 1e-6, kind: 'op' };
    }
    return null;
  }
  function caseError(c) {
    if (!c || c.hint) return null;
    if (c.rows) return Math.max(...c.rows.map(q => Math.abs(q.got - q.want) / Math.max(Math.abs(q.want), 1e-30)));
    const s = c.series, sc = Math.max(...s.want.map(Math.abs), 1e-30);
    let m = 0; for (let j = 0; j < s.want.length; j++) m = Math.max(m, Math.abs(s.got[j] - s.want[j]));
    return m / sc;
  }

  // ------------------------------------------------------------------ solve
  function solve() {
    const nl = netlist(); C.netlist = nl.text;
    if (!C.parts.some(p => !PARTS[p.type].one)) { res = null; cs = null; renderAll(); return; }
    if (!nl.N.hasGround) { res = { ok: false, error: 'add a ground: every voltage is measured from it', warnings: [], names: [], idx: {} }; cs = null; renderAll(); return; }
    res = runNetlist(nl.text, C.an.method); res.N = nl.N; res.warnings = [...nl.N.warn, ...res.warnings];
    cs = detectCase(nl.N, res); if (cs) cs.err = caseError(cs);
    est = null; stamp++;
    if (!C.plot || !C.plot.some(n => n in res.idx)) C.plot = defaultPlot(res);
    renderAll();
  }
  const visibleSig = n => !/#/.test(n);
  function defaultPlot(r) {
    const nodes = r.names.filter(n => /^v\(/.test(n) && visibleSig(n)), named = nodes.filter(n => !/^v\(n\d+\)$/.test(n));
    return (named.length ? named : nodes).slice(0, 4);
  }

  // ------------------------------------------------------------------ step-error estimate (transient)
  function estimate() {
    if (!res || !res.ok || C.an.mode !== 'tran') return null;
    const runs = [2, 1, 0.5].map(s => runNetlist(C.netlist, C.an.method, s)), sigs = (C.plot || []).filter(n => n in res.idx);
    if (runs.some(q => !q.ok)) return { error: runs.find(q => !q.ok).error };
    const gci = G.WSJobs && G.WSJobs.gci;
    const rows = [];
    for (const n of sigs) {
      const k = res.idx[n];
      const end = runs.map(q => q.y[k][q.y[k].length - 1]), peak = runs.map(q => q.y[k].reduce((m, x) => Math.abs(x) > Math.abs(m) ? x : m, 0));
      rows.push({ name: `${n} at the end`, f: end, g: gci(end[0], end[1], end[2]) }, { name: `${n} peak`, f: peak, g: gci(peak[0], peak[1], peak[2]) });
    }
    let order = null;
    if (cs && cs.series && cs.kind === 'tran') {
      // the exact case: max error on each step, and the observed order
      const errs = runs.map(q => { const qc = detectCase(res.N, q); return qc ? caseError(qc) : NaN; });
      order = { errs, p: Math.log2(errs[1] / errs[2]) };
    }
    est = { rows, h: runs.map(q => q.h), order, stamp, method: C.an.method };
    renderCheck(); renderRead();
    return est;
  }

  // ------------------------------------------------------------------ drawing the schematic
  let cv, ctx, pcv, pctx;
  const toPx = (x, y) => [x * view.s + view.ox, y * view.s + view.oy];
  const toGrid = (px, py) => [(px - view.ox) / view.s, (py - view.oy) / view.s];
  const COL = { wire: '#9bd18b', part: '#e6e6e6', sel: '#338ced', pin: '#d0d0d0', txt: '#bdbdbd', grid: '#262626', hover: '#ffd166' };
  function fitView() {
    if (!cv) return;
    const pts = []; C.parts.forEach(p => { pins(p).forEach(q => pts.push(q)); pts.push([p.x, p.y]); }); C.wires.forEach(w => pts.push(w.a, w.b));
    const r = cv.getBoundingClientRect();
    if (!pts.length || !r.width) { view = { s: 22, ox: r.width / 2, oy: r.height / 2 }; return; }
    const xs = pts.map(q => q[0]), ys = pts.map(q => q[1]), x0 = Math.min(...xs) - 3, x1 = Math.max(...xs) + 3, y0 = Math.min(...ys) - 3, y1 = Math.max(...ys) + 3;
    const s = Math.max(10, Math.min(36, Math.min(r.width / (x1 - x0), r.height / (y1 - y0))));
    view = { s, ox: r.width / 2 - s * (x0 + x1) / 2, oy: r.height / 2 - s * (y0 + y1) / 2 };
  }
  function layout() {
    if (!cv) return;
    const dpr = devicePixelRatio || 1;
    for (const c of [cv, pcv]) { const r = c.getBoundingClientRect(); if (r.width) { c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr); } }
    draw(); drawPlot();
  }
  function symbol(p, col) {
    const s = view.s, [cx, cy] = toPx(p.x, p.y);
    ctx.save(); ctx.translate(cx, cy); ctx.rotate((p.rot & 3) * Math.PI / 2); ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const line = (...q) => { ctx.beginPath(); ctx.moveTo(q[0] * s, q[1] * s); for (let k = 2; k < q.length; k += 2) ctx.lineTo(q[k] * s, q[k + 1] * s); ctx.stroke(); };
    const v = p.val;
    switch (p.type) {
      case 'R': line(-2, 0, -1.1, 0); { const q = [-1.1, 0]; for (let k = 0; k < 6; k++) q.push(-1.1 + (k + 0.5) * 2.2 / 6, k % 2 ? 0.45 : -0.45); q.push(1.1, 0); line(...q); } line(1.1, 0, 2, 0); break;
      case 'C': line(-2, 0, -0.25, 0); line(-0.25, -0.8, -0.25, 0.8); line(0.25, -0.8, 0.25, 0.8); line(0.25, 0, 2, 0); break;
      case 'L': line(-2, 0, -1.2, 0); ctx.beginPath(); for (let k = 0; k < 4; k++) ctx.arc((-0.9 + k * 0.6) * s, 0, 0.3 * s, Math.PI, 0, false); ctx.stroke(); line(1.2, 0, 2, 0); break;
      case 'V': case 'I': {
        line(-2, 0, -0.9, 0); line(0.9, 0, 2, 0); ctx.beginPath(); ctx.arc(0, 0, 0.9 * s, 0, 2 * Math.PI); ctx.stroke();
        if (p.type === 'V') {
          if (v.wave === 'sine') { ctx.beginPath(); for (let k = 0; k <= 20; k++) { const x = -0.5 + k / 20, y = -0.3 * Math.sin(2 * Math.PI * k / 20); k ? ctx.lineTo(x * s, y * s) : ctx.moveTo(x * s, y * s); } ctx.stroke(); }
          else if (v.wave === 'square' || v.wave === 'step') line(-0.5, 0.25, -0.15, 0.25, -0.15, -0.25, 0.25, -0.25, ...(v.wave === 'square' ? [0.25, 0.25, 0.5, 0.25] : [0.5, -0.25]));
          // + at the first pin (current enters + from the circuit)
          ctx.save(); ctx.rotate(-(p.rot & 3) * Math.PI / 2); ctx.restore();
          line(-0.62, -0.12, -0.62, 0.12); line(-0.74, 0, -0.5, 0); line(0.5, -0.12, 0.5, 0.12);
        } else { line(0.5, 0, -0.5, 0); line(-0.5, 0, -0.2, -0.22); line(-0.5, 0, -0.2, 0.22); }
        break;
      }
      case 'D': line(-2, 0, -0.5, 0); ctx.beginPath(); ctx.moveTo(-0.5 * s, -0.6 * s); ctx.lineTo(0.5 * s, 0); ctx.lineTo(-0.5 * s, 0.6 * s); ctx.closePath(); ctx.globalAlpha = 0.35; ctx.fill(); ctx.globalAlpha = 1; ctx.stroke(); line(0.5, -0.6, 0.5, 0.6); line(0.5, 0, 2, 0);
        if (v.model === 'led') { line(0.1, -0.8, 0.6, -1.3); line(0.5, -0.8, 1.0, -1.3); } break;
      case 'S': { const closed = switchClosedNow(p); line(-2, 0, -0.8, 0); line(0.8, 0, 2, 0); ctx.beginPath(); ctx.arc(-0.8 * s, 0, 3, 0, 7); ctx.arc(0.8 * s, 0, 3, 0, 7); ctx.fill(); line(-0.8, 0, closed ? 0.8 : 0.6, closed ? 0 : -0.7); break; }
      case 'G': line(0, 0, 0, 0.6); line(-0.7, 0.6, 0.7, 0.6); line(-0.45, 0.85, 0.45, 0.85); line(-0.2, 1.1, 0.2, 1.1); break;
      case 'N': line(0, 0, 0.4, -0.4, 1.8, -0.4, 1.8, 0.4, 0.4, 0.4, 0, 0); break;
    }
    ctx.restore();
  }
  // where the plot cursor or the end of the run puts the switch
  function switchClosedNow(p) { const t = res && res.t ? res.t[res.t.length - 1] : 0; return p.val.ton <= t && !(p.val.toff <= t); }
  function partLabel(p) {
    const v = p.val;
    switch (p.type) {
      case 'R': return fmtSI(v.r, 'Ω'); case 'C': return fmtSI(v.c, 'F') + (v.ic != null && Number.isFinite(v.ic) ? ` (${fmtSI(v.ic, 'V')} at 0)` : ''); case 'L': return fmtSI(v.l, 'H');
      case 'V': case 'I': { const u = UNIT[p.type]; if (v.wave === 'dc' && !v.v && v.ac) return `AC ${fmtSI(v.ac, u)}`; return v.wave === 'dc' ? fmtSI(v.v, u) : v.wave === 'sine' ? `${fmtSI(v.va, u)} ${fmtSI(v.freq, 'Hz')}` : v.wave === 'step' ? `${fmtSI(v.v1, u)}→${fmtSI(v.v2, u)}` : `${fmtSI(v.v1, u)}/${fmtSI(v.v2, u)} ${fmtSI(1 / v.per, 'Hz')}`; }
      case 'D': return (DIODES[v.model] || DIODES.ideal).name.split(' (')[0]; case 'S': return Number.isFinite(v.ton) ? `closes at ${fmtSI(v.ton, 's')}` : 'open';
      case 'N': return v.label; default: return '';
    }
  }
  function draw() {
    if (!cv || !shown) return;
    const dpr = devicePixelRatio || 1, Wd = cv.width / dpr, Hd = cv.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, Wd, Hd);
    // grid dots
    ctx.fillStyle = COL.grid; const [gx0, gy0] = toGrid(0, 0), [gx1, gy1] = toGrid(Wd, Hd);
    if (view.s >= 8) for (let x = Math.floor(gx0); x <= gx1; x++) for (let y = Math.floor(gy0); y <= gy1; y++) { const [px, py] = toPx(x, y); ctx.fillRect(px - 1, py - 1, 2, 2); }
    const N = res && res.N, vOf = net => !res || !res.op || net == null ? null : net === '0' ? 0 : res.op[res.idx[`v(${net})`]];
    // wires
    ctx.lineWidth = 2; ctx.lineCap = 'round';
    C.wires.forEach((w, k) => { const sl = sel && sel.wire === k, hv = hover && hover.wire === k; ctx.strokeStyle = sl ? COL.sel : hv ? COL.hover : COL.wire; ctx.beginPath(); ctx.moveTo(...toPx(...w.a)); ctx.lineTo(...toPx(...w.b)); ctx.stroke(); });
    if (draft) { ctx.strokeStyle = COL.sel; ctx.setLineDash([5, 4]); ctx.beginPath(); draft.forEach((q, k) => k ? ctx.lineTo(...toPx(...q)) : ctx.moveTo(...toPx(...q))); ctx.stroke(); ctx.setLineDash([]); }
    // junction dots where three or more meet
    const cnt = new Map(); C.parts.forEach(p => pins(p).forEach(q => cnt.set(key(q), (cnt.get(key(q)) || 0) + 1))); C.wires.forEach(w => [w.a, w.b].forEach(q => cnt.set(key(q), (cnt.get(key(q)) || 0) + 1)));
    for (const w of C.wires) for (const [k] of cnt) { const q = k.split(',').map(Number); if (onSeg(q, w.a, w.b)) cnt.set(k, cnt.get(k) + 2); }
    ctx.fillStyle = COL.wire; for (const [k, n] of cnt) if (n >= 3) { const [px, py] = toPx(...k.split(',').map(Number)); ctx.beginPath(); ctx.arc(px, py, 3.5, 0, 7); ctx.fill(); }
    // parts
    ctx.font = '12px system-ui, sans-serif';
    C.parts.forEach(p => {
      const sl = sel && sel.part === p.id, hv = hover && hover.part === p.id;
      symbol(p, sl ? COL.sel : hv ? COL.hover : COL.part);
      pins(p).forEach(q => { const [px, py] = toPx(...q), bad = !PARTS[p.type].one && ((cnt.get(key(q)) || 0) < 2 || (N && N.open.has(key(q)))); ctx.fillStyle = bad ? '#dc3c3d' : COL.pin; ctx.beginPath(); ctx.arc(px, py, bad ? 3.5 : 2, 0, 7); ctx.fill(); });
      const [cx, cy] = toPx(p.x, p.y), vert = p.rot & 1;
      ctx.fillStyle = sl ? COL.sel : COL.txt; ctx.textAlign = vert ? 'left' : 'center';
      if (p.type === 'N') { ctx.textAlign = 'left'; const o = [[0.55, 0.15], [-0.2, 1.4], [-1.6, 0.15], [-0.2, -1.1]][p.rot & 3]; ctx.fillText(p.val.label, cx + o[0] * view.s, cy + o[1] * view.s + 4); }
      else if (p.type !== 'G') {
        const ox = vert ? 1.3 * view.s : 0, oy = vert ? -2 : -1.15 * view.s;
        ctx.fillText(p.name, cx + ox, cy + oy - (vert ? 6 : 0)); ctx.fillStyle = COL.txt; ctx.fillText(partLabel(p), cx + ox, cy + oy + (vert ? 10 : 2.4 * view.s));
      }
    });
    // node voltages at rest (operating point), on hover
    if (hover && hover.net != null && N) {
      const v = vOf(hover.net), [px, py] = toPx(...hover.pt);
      const txt = `${hover.net === '0' ? 'ground (0 V)' : 'node ' + hover.net}${v != null && hover.net !== '0' ? ': ' + fmtSI(v, 'V') + (C.an.mode === 'tran' ? ' at t = 0' : '') : ''}`;
      ctx.font = '12px system-ui'; const w = ctx.measureText(txt).width + 12; ctx.fillStyle = 'rgba(11,11,11,.9)'; ctx.fillRect(px + 10, py - 26, w, 20); ctx.fillStyle = '#efefef'; ctx.textAlign = 'left'; ctx.fillText(txt, px + 16, py - 12);
    }
    if (!C.parts.length) { ctx.fillStyle = COL.txt; ctx.textAlign = 'center'; ctx.font = '14px system-ui'; ctx.fillText('Pick a part above and click to place it, or open an example.', Wd / 2, Hd / 2); }
  }

  // ------------------------------------------------------------------ hit testing and editing
  function pick(px, py) {
    const [gx, gy] = toGrid(px, py);
    for (let k = C.parts.length - 1; k >= 0; k--) {
      const p = C.parts[k], P = pins(p), one = PARTS[p.type].one;
      const box = one ? { x0: p.x - 0.8, x1: p.x + (p.type === 'N' ? 1.9 : 0.8), y0: p.y - 0.5, y1: p.y + 1.2 } : { x0: Math.min(P[0][0], P[1][0]) - 0.7, x1: Math.max(P[0][0], P[1][0]) + 0.7, y0: Math.min(P[0][1], P[1][1]) - 0.7, y1: Math.max(P[0][1], P[1][1]) + 0.7 };
      if (one && p.rot & 3) { const r = 1.6; box.x0 = p.x - r; box.x1 = p.x + r; box.y0 = p.y - r; box.y1 = p.y + r; }
      if (!one) { const near = P.some(q => Math.hypot(q[0] - gx, q[1] - gy) < 0.35); if (near) continue; }
      if (gx >= box.x0 && gx <= box.x1 && gy >= box.y0 && gy <= box.y1) return { part: p.id };
    }
    for (let k = C.wires.length - 1; k >= 0; k--) {
      const w = C.wires[k], [ax, ay] = toPx(...w.a), [bx, by] = toPx(...w.b), L2 = (bx - ax) ** 2 + (by - ay) ** 2, t = L2 ? Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / L2)) : 0;
      if (Math.hypot(px - (ax + t * (bx - ax)), py - (ay + t * (by - ay))) < 6) return { wire: k };
    }
    return null;
  }
  const snap = (px, py) => toGrid(px, py).map(Math.round);
  const partById = id => C.parts.find(p => p.id === id);
  function route(a, b) { return a[0] === b[0] || a[1] === b[1] ? [a, b] : [a, [b[0], a[1]], b]; }
  function addWire(a, b) {
    const pts = route(a, b);
    for (let k = 1; k < pts.length; k++) if (key(pts[k - 1]) !== key(pts[k]) && !C.wires.some(w => (key(w.a) === key(pts[k - 1]) && key(w.b) === key(pts[k])) || (key(w.b) === key(pts[k - 1]) && key(w.a) === key(pts[k])))) C.wires.push({ a: pts[k - 1].slice(), b: pts[k].slice() });
  }
  function removeSel() {
    if (!sel) return;
    if (sel.part) C.parts = C.parts.filter(p => p.id !== sel.part); else if (sel.wire != null) C.wires.splice(sel.wire, 1);
    sel = null; changed();
  }
  function rotateSel() {
    const p = sel && sel.part && partById(sel.part); if (!p) return;
    const before = pins(p); p.rot = (p.rot + 1) & 3; const after = pins(p);
    // wires that ended on the old pins follow them
    C.wires.forEach(w => before.forEach((q, k) => { if (key(w.a) === key(q)) w.a = after[k].slice(); if (key(w.b) === key(q)) w.b = after[k].slice(); }));
    changed();
  }
  function setTool(t) { tool = t; draft = null; document.querySelectorAll('#cTools [data-ct]').forEach(b => b.classList.toggle('on', b.dataset.ct === t)); cv && (cv.style.cursor = t === 'select' ? 'default' : 'crosshair'); renderGuide(); }
  function onDown(e) {
    if (e.button !== 0) return;
    const r = cv.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top, g = snap(px, py);
    cv.setPointerCapture && e.pointerId != null && cv.setPointerCapture(e.pointerId);
    if (tool === 'wire') { drag = { wire: g }; draft = [g, g]; draw(); return; }
    if (PARTS[tool]) {
      const p = addPart(tool, g[0], g[1], PARTS[tool].one ? 0 : (C.lastRot || 0));
      sel = { part: p.id }; if (!e.shiftKey) setTool('select'); changed(); return;
    }
    const h = pick(px, py);
    if (h && h.part) { sel = h; const p = partById(h.part); drag = { part: p, g0: g, x0: p.x, y0: p.y, pins0: pins(p).map(key) }; }
    else if (h) { sel = h; drag = null; }
    else { sel = null; drag = { pan: [px, py, view.ox, view.oy] }; }
    renderSel(); draw();
  }
  function onMove(e) {
    const r = cv.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top, g = snap(px, py);
    if (drag && drag.wire) { draft = route(drag.wire, g); draw(); return; }
    if (drag && drag.part) {
      const dx = g[0] - drag.g0[0], dy = g[1] - drag.g0[1], p = drag.part, nx = drag.x0 + dx, ny = drag.y0 + dy;
      if (nx !== p.x || ny !== p.y) {
        const before = pins(p).map(q => q.slice()); p.x = nx; p.y = ny; const after = pins(p);
        C.wires.forEach(w => before.forEach((q, k) => { if (key(w.a) === key(q)) w.a = after[k].slice(); if (key(w.b) === key(q)) w.b = after[k].slice(); }));
        drag.moved = true; draw();
      }
      return;
    }
    if (drag && drag.pan) { view.ox = drag.pan[2] + px - drag.pan[0]; view.oy = drag.pan[3] + py - drag.pan[1]; draw(); return; }
    const h = pick(px, py); let nh = h;
    if (!h || h.wire != null) { const N = res && res.N; const net = N && N.netAt(g); if (net != null) nh = { ...(h || {}), net, pt: g }; }
    if (JSON.stringify(nh) !== JSON.stringify(hover)) { hover = nh; draw(); }
  }
  function onUp(e) {
    const r = cv.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top, g = snap(px, py);
    if (drag && drag.wire) { if (key(drag.wire) !== key(g)) { addWire(drag.wire, g); changed(); } draft = null; drag = null; draw(); return; }
    if (drag && drag.part && drag.moved) { drag = null; changed(); return; }
    drag = null;
  }
  function onWheel(e) {
    e.preventDefault(); const r = cv.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top, f = Math.exp(-e.deltaY * 0.0015), s = Math.max(6, Math.min(60, view.s * f)), k = s / view.s;
    view.ox = px - (px - view.ox) * k; view.oy = py - (py - view.oy) * k; view.s = s; draw();
  }
  function onKey(e) {
    if (!shown || /INPUT|SELECT|TEXTAREA/.test(document.activeElement && document.activeElement.tagName)) return;
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); redo(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (k === 'delete' || k === 'backspace') { removeSel(); e.preventDefault(); e.stopImmediatePropagation(); }
    else if (k === 'escape') { setTool('select'); sel = null; renderSel(); draw(); }
    else if (k === 'r' && sel && sel.part) { rotateSel(); e.stopImmediatePropagation(); }
    else if (k === 'w') { setTool('wire'); e.stopImmediatePropagation(); }
    else if (k === 'f') { fitView(); draw(); }
    else { const t = Object.keys(PARTS).find(q => PARTS[q].key === k && q !== 'S' || (q === 'S' && k === 'x')); if (t) { setTool(t); e.stopImmediatePropagation(); } }
  }

  // ------------------------------------------------------------------ changes, history, link
  let solveTimer = null, flashTimer = null;
  function flash(msg) { const h = $('cHint'); if (!h) return; h.textContent = msg; clearTimeout(flashTimer); flashTimer = setTimeout(() => { h.textContent = ''; }, 5000); }
  const undoS = [], redoS = [];
  function record() { const st = JSON.stringify(state()); if (undoS[undoS.length - 1] !== st) { undoS.push(st); if (undoS.length > 200) undoS.shift(); redoS.length = 0; } }
  function undo() { if (undoS.length < 2) { flash('Nothing to undo.'); return; } redoS.push(undoS.pop()); load(JSON.parse(undoS[undoS.length - 1]), true); flash('Undone. Ctrl+Y redoes it.'); host.saveHash && host.saveHash(); }
  function redo() { if (!redoS.length) { flash('Nothing to redo.'); return; } const st = redoS.pop(); undoS.push(st); load(JSON.parse(st), true); host.saveHash && host.saveHash(); }
  function changed(now) {
    clearTimeout(solveTimer); record();
    if (now) solve(); else { renderSel(); draw(); solveTimer = setTimeout(solve, 60); }
    host.saveHash && host.saveHash();
  }
  function state() {
    return JSON.parse(JSON.stringify({ v: 1, parts: C.parts.map(p => ({ t: p.type, x: p.x, y: p.y, r: p.rot, n: p.name, v: Object.fromEntries(Object.entries(p.val).map(([k, x]) => [k, typeof x === 'number' && !Number.isFinite(x) ? (x > 0 ? 'inf' : '-inf') : x])) })),
      wires: C.wires.map(w => [...w.a, ...w.b]), an: C.an, plot: C.plot, preset: C.preset, title: C.title, dB: C.dB }));
  }
  function load(st, keepView) {
    if (!st || !Array.isArray(st.parts)) throw new Error('not a WorldSim circuit');
    C.parts = []; C.wires = [];
    st.parts.forEach(p => { if (PARTS[p.t]) addPart(p.t, +p.x, +p.y, +p.r || 0, Object.fromEntries(Object.entries(p.v || {}).map(([k, x]) => [k, x === 'inf' ? Infinity : x === '-inf' ? -Infinity : x])), p.n); });
    C.wires = (st.wires || []).filter(w => w.length === 4 && w.every(Number.isFinite)).map(w => ({ a: [w[0], w[1]], b: [w[2], w[3]] }));
    C.an = { ...defaultAn(), ...(st.an || {}) }; C.plot = st.plot || null; C.preset = st.preset || null; C.title = st.title || ''; C.dB = !!st.dB;
    sel = null; est = null; syncAn();
    if (!keepView) { requestAnimationFrame(() => { fitView(); draw(); }); fitView(); record(); }
    solve();
  }

  // ------------------------------------------------------------------ examples
  // positions on the grid; wires as [x0, y0, x1, y1]
  const EX = [
    { id: 'ckt-divider', badge: 'exact', title: 'Voltage divider', desc: 'A 12 V battery across 3 kΩ and 1 kΩ in series: the output takes a quarter of the voltage. Ohm and Kirchhoff, exact.',
      make: () => ({ title: 'Voltage divider', parts: [['V', 0, 4, 1, { v: 12 }], ['R', 4, 0, 0, { r: 3000 }], ['R', 8, 4, 1, { r: 1000 }], ['G', 0, 8], ['G', 8, 8], ['N', 8, 0, 0, { label: 'out' }]],
        wires: [[0, 2, 0, 0], [0, 0, 2, 0], [6, 0, 8, 0], [8, 0, 8, 2], [0, 6, 0, 8], [8, 6, 8, 8]], an: { mode: 'op' } }) },
    { id: 'ckt-rc', badge: 'exact', title: 'RC charging', desc: 'A 5 V step charges a 1 µF capacitor through 1 kΩ: τ = RC = 1 ms. The exponential is exact; the trapezoidal steps converge at second order.',
      make: () => ({ title: 'RC charging', parts: [['V', 0, 4, 1, { wave: 'step', v1: 0, v2: 5, td: 0 }], ['R', 4, 0, 0, { r: 1000 }], ['C', 8, 4, 1, { c: 1e-6 }], ['G', 0, 8], ['G', 8, 8], ['N', 8, 0, 0, { label: 'out' }]],
        wires: [[0, 2, 0, 0], [0, 0, 2, 0], [6, 0, 8, 0], [8, 0, 8, 2], [0, 6, 0, 8], [8, 6, 8, 8]], an: { mode: 'tran', tstop: 5e-3, tstep: 20e-6 }, plot: ['v(out)', 'i(c1)'] }) },
    { id: 'ckt-square', badge: 'exact', title: 'RC with a square wave', desc: 'A 1 kHz square wave through an RC low-pass with τ = 0.2 ms: the capacitor charges and discharges every half period, each time exactly exponential.',
      make: () => ({ title: 'RC with a square wave', parts: [['V', 0, 4, 1, { wave: 'square', v1: 0, v2: 1, td: 0, pw: 0.5e-3, per: 1e-3 }], ['R', 4, 0, 0, { r: 2000 }], ['C', 8, 4, 1, { c: 100e-9 }], ['G', 0, 8], ['G', 8, 8], ['N', 0, 0, 2, { label: 'in' }], ['N', 8, 0, 0, { label: 'out' }]],
        wires: [[0, 2, 0, 0], [0, 0, 2, 0], [6, 0, 8, 0], [8, 0, 8, 2], [0, 6, 0, 8], [8, 6, 8, 8]], an: { mode: 'tran', tstop: 4e-3, tstep: 5e-6 }, plot: ['v(in)', 'v(out)'] }) },
    { id: 'ckt-rl', badge: 'exact', title: 'RL current rise', desc: 'Switching 10 V onto a 100 mH coil with 100 Ω of resistance: the current climbs to 100 mA with τ = L/R = 1 ms, exactly exponential.',
      make: () => ({ title: 'RL current rise', parts: [['V', 0, 4, 1, { wave: 'step', v1: 0, v2: 10, td: 0.5e-3 }], ['R', 4, 0, 0, { r: 100 }], ['L', 8, 4, 1, { l: 0.1 }], ['G', 0, 8], ['G', 8, 8]],
        wires: [[0, 2, 0, 0], [0, 0, 2, 0], [6, 0, 8, 0], [8, 0, 8, 2], [0, 6, 0, 8], [8, 6, 8, 8]], an: { mode: 'tran', tstop: 6e-3, tstep: 20e-6 }, plot: ['i(l1)'] }) },
    { id: 'ckt-rlc', badge: 'exact', title: 'RLC ring-down', desc: 'A capacitor charged to 10 V discharges through a coil and a resistor: the voltage rings at about 1.6 kHz and decays. Exact for every damping; change R to see over- and critical damping.',
      make: () => ({ title: 'RLC ring-down', parts: [['C', 0, 4, 1, { c: 1e-6, ic: 10 }], ['L', 4, 0, 0, { l: 10e-3 }], ['R', 8, 4, 1, { r: 10 }], ['G', 0, 8], ['G', 8, 8], ['N', 0, 0, 2, { label: 'cap' }]],
        wires: [[0, 2, 0, 0], [0, 0, 2, 0], [6, 0, 8, 0], [8, 0, 8, 2], [0, 6, 0, 8], [8, 6, 8, 8]], an: { mode: 'tran', tstop: 5e-3, tstep: 5e-6, uic: true }, plot: ['v(cap)', 'i(l1)'] }) },
    { id: 'ckt-reso', badge: 'exact', title: 'Series RLC resonance', desc: 'An AC sweep of a series RLC band-pass from 10 Hz to 1 MHz: the response peaks at f₀ = 1/(2π√LC) ≈ 5.03 kHz with Q = 6.3, against the exact transfer function.',
      make: () => ({ title: 'Series RLC resonance', parts: [['V', 0, 4, 1, { wave: 'dc', v: 0, ac: 1 }], ['L', 4, 0, 0, { l: 10e-3 }], ['C', 10, 0, 0, { c: 100e-9 }], ['R', 14, 4, 1, { r: 50 }], ['G', 0, 8], ['G', 14, 8], ['N', 14, 0, 0, { label: 'out' }]],
        wires: [[0, 2, 0, 0], [0, 0, 2, 0], [6, 0, 8, 0], [12, 0, 14, 0], [14, 0, 14, 2], [0, 6, 0, 8], [14, 6, 14, 8]], an: { mode: 'ac', fstart: 10, fstop: 1e6, ppd: 50 }, plot: ['v(out)'], dB: true }) },
    { id: 'ckt-diode', badge: 'exact', title: 'Diode and resistor', desc: 'A 1N4148 diode in series with 1 kΩ across 5 V: how much current flows, and how much voltage is left across the diode? The Shockley equation solved exactly (Lambert W).',
      make: () => ({ title: 'Diode and resistor', parts: [['V', 0, 4, 1, { v: 5 }], ['R', 4, 0, 0, { r: 1000 }], ['D', 8, 4, 1, { model: '1n4148' }], ['G', 0, 8], ['G', 8, 8], ['N', 8, 0, 0, { label: 'a' }]],
        wires: [[0, 2, 0, 0], [0, 0, 2, 0], [6, 0, 8, 0], [8, 0, 8, 2], [0, 6, 0, 8], [8, 6, 8, 8]], an: { mode: 'op' } }) },
    { id: 'ckt-rect', badge: null, title: 'Half-wave rectifier', desc: 'A 10 V, 50 Hz sine through a 1N4007 into a 100 µF capacitor with a 1 kΩ load: the capacitor holds the peak between pulses, with a ripple of about I/(fC). No exact answer: estimate the step error.',
      make: () => ({ title: 'Half-wave rectifier', parts: [['V', 0, 4, 1, { wave: 'sine', vo: 0, va: 10, freq: 50 }], ['D', 4, 0, 0, { model: '1n4007' }], ['C', 8, 4, 1, { c: 100e-6 }], ['R', 12, 4, 1, { r: 1000 }], ['G', 0, 8], ['G', 8, 8], ['G', 12, 8], ['N', 0, 0, 2, { label: 'in' }], ['N', 12, 0, 0, { label: 'out' }]],
        wires: [[0, 2, 0, 0], [0, 0, 2, 0], [6, 0, 8, 0], [8, 0, 8, 2], [8, 0, 12, 0], [12, 0, 12, 2], [0, 6, 0, 8], [8, 6, 8, 8], [12, 6, 12, 8]], an: { mode: 'tran', tstop: 100e-3, tstep: 20e-6 }, plot: ['v(in)', 'v(out)', 'i(d1)'] }) },
    { id: 'ckt-bridge', badge: null, title: 'Bridge rectifier', desc: 'Four diodes turn both halves of a 12 V, 50 Hz sine into a 100 Hz ripple on 470 µF with a 220 Ω load, losing two diode drops. No exact answer: estimate the step error.',
      make: () => ({ title: 'Bridge rectifier', parts: [['V', 0, 6, 1, { wave: 'sine', vo: 0, va: 12, freq: 50 }], ['D', 6, 2, 3, { model: '1n4007' }], ['D', 10, 2, 3, { model: '1n4007' }], ['D', 6, 10, 3, { model: '1n4007' }], ['D', 10, 10, 3, { model: '1n4007' }],
        ['C', 16, 6, 1, { c: 470e-6 }], ['R', 20, 6, 1, { r: 220 }], ['G', 8, 12], ['G', 16, 10], ['G', 20, 10], ['N', 20, 0, 0, { label: 'out' }], ['N', 0, 4, 2, { label: 'a' }], ['N', 0, 8, 2, { label: 'b' }]],
        // D1, D3 in the left column around node a; D2, D4 in the right column around node b; the tops join at out, the bottoms at ground
        wires: [[0, 4, 3, 4], [3, 4, 3, 6], [3, 6, 6, 6], [6, 4, 6, 8], [10, 4, 10, 8], [0, 8, 0, 14], [0, 14, 12, 14], [12, 14, 12, 6], [12, 6, 10, 6],
          [6, 0, 10, 0], [10, 0, 16, 0], [16, 0, 16, 4], [16, 0, 20, 0], [20, 0, 20, 4], [6, 12, 10, 12], [16, 8, 16, 10], [20, 8, 20, 10]], an: { mode: 'tran', tstop: 100e-3, tstep: 20e-6 }, plot: ['v(out)'] }) },
    { id: 'ckt-switch', badge: null, title: 'Switched LC tank', desc: 'A switch connects a charged 10 µF capacitor to a 1 mH coil at 0.2 ms: the energy swings between them at 1.6 kHz, slowly lost in 0.5 Ω of wire. Estimate the step error; try backward Euler to see its numerical damping.',
      make: () => ({ title: 'Switched LC tank', parts: [['C', 0, 4, 1, { c: 10e-6, ic: 5 }], ['S', 4, 0, 0, { ton: 0.2e-3 }], ['L', 8, 4, 1, { l: 1e-3 }], ['R', 8, 8, 1, { r: 0.5 }], ['G', 0, 8], ['G', 8, 10], ['N', 0, 0, 2, { label: 'cap' }]],
        wires: [[0, 2, 0, 0], [0, 0, 2, 0], [6, 0, 8, 0], [8, 0, 8, 2], [0, 6, 0, 8]], an: { mode: 'tran', tstop: 5e-3, tstep: 5e-6, uic: true }, plot: ['v(cap)', 'i(l1)'] }) },
  ];
  function preset(id) {
    const ex = EX.find(e => e.id === id); if (!ex) return false;
    const m = ex.make();
    load({ parts: m.parts.map(([t, x, y, r = 0, v = {}]) => ({ t, x, y, r, v })), wires: m.wires, an: { ...defaultAn(), ...m.an }, plot: m.plot || null, preset: id, title: m.title, dB: !!m.dB });
    return true;
  }

  // ------------------------------------------------------------------ panels
  const esc = t => String(t).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  function syncAn() {
    if (!$('cMode')) return;
    const a = C.an;
    $('cMode').value = a.mode; $('cTstop').value = fmtIn(a.tstop); $('cTstep').value = fmtIn(a.tstep); $('cUic').checked = !!a.uic; $('cMethod').value = a.method;
    $('cFstart').value = fmtIn(a.fstart); $('cFstop').value = fmtIn(a.fstop); $('cPpd').value = a.ppd; $('cDb').checked = !!C.dB;
    document.querySelectorAll('#circMain .c-tran').forEach(e => e.style.display = a.mode === 'tran' ? '' : 'none');
    document.querySelectorAll('#circMain .c-ac').forEach(e => e.style.display = a.mode === 'ac' ? '' : 'none');
  }
  const fmtIn = v => fmtSI(v, '', 6).replace(/\s/g, '').replace('µ', 'u').replace('−', '-');
  function field(id, label, v, unit, title = '') { return `<label class="row" title="${esc(title)}">${label} <span><input id="${id}" value="${esc(v == null ? '' : fmtIn(v))}" style="width:90px"> ${unit}</span></label>`; }
  function renderSel() {
    const b = $('cSelBody'); if (!b) return;
    const p = sel && sel.part && partById(sel.part);
    if (sel && sel.wire != null) { b.innerHTML = `<div>A wire. Everything it touches is one node.</div><div style="margin-top:6px"><button id="cDel">Delete</button></div>`; $('cDel').onclick = removeSel; return; }
    if (!p) {
      b.innerHTML = `<div>Click a part to edit it. <kbd>R</kbd> rotates the selected part, <kbd>Delete</kbd> removes it, <kbd>W</kbd> draws wires, <kbd>F</kbd> fits the view; drag empty space to pan, the wheel zooms.</div>`
        + (res && res.N ? `<div style="margin-top:6px">${res.N.elems.length} parts on ${new Set(res.N.elems.flatMap(e => [e.a, e.b])).size} nodes.</div>` : ''); return;
    }
    const v = p.val, T = PARTS[p.type];
    let h = `<div><b>${esc(p.name || T.name)}</b> · ${T.name}</div>`;
    if (p.type === 'R') h += field('cv_r', 'resistance', v.r, 'Ω');
    if (p.type === 'C') h += field('cv_c', 'capacitance', v.c, 'F') + field('cv_ic', 'voltage at t = 0', v.ic, 'V', 'Used when the transient starts from the initial values (UIC); empty = 0');
    if (p.type === 'L') h += field('cv_l', 'inductance', v.l, 'H') + field('cv_ic', 'current at t = 0', v.ic, 'A', 'Used when the transient starts from the initial values (UIC); empty = 0');
    if (p.type === 'V' || p.type === 'I') {
      const u = UNIT[p.type];
      h += `<label class="row">waveform <select id="cv_wave">${Object.entries(WAVES).map(([k, n]) => `<option value="${k}" ${k === v.wave ? 'selected' : ''}>${n}</option>`).join('')}</select></label>`;
      if (v.wave === 'dc') h += field('cv_v', 'value', v.v, u);
      if (v.wave === 'step' || v.wave === 'square') h += field('cv_v1', 'from', v.v1, u) + field('cv_v2', 'to', v.v2, u) + field('cv_td', 'at', v.td, 's');
      if (v.wave === 'square') h += field('cv_pw', 'high for', v.pw, 's') + field('cv_per', 'period', v.per, 's');
      if (v.wave === 'sine') h += field('cv_vo', 'offset', v.vo, u) + field('cv_va', 'amplitude', v.va, u) + field('cv_freq', 'frequency', v.freq, 'Hz') + field('cv_td', 'starts at', v.td, 's');
      h += field('cv_ac', 'AC sweep amplitude', v.ac, u, 'The amplitude this source drives with in an AC sweep (0 = it does not drive)');
      h += `<div class="small muted">${p.type === 'V' ? 'The + end is the first pin (left when unrotated); a current into + counts positive, as in SPICE.' : 'Pushes its current from the first pin through itself to the second.'}</div>`;
    }
    if (p.type === 'D') h += `<label class="row">model <select id="cv_model">${Object.entries(DIODES).map(([k, d]) => `<option value="${k}" ${k === v.model ? 'selected' : ''}>${d.name}</option>`).join('')}</select></label><div class="small muted">Shockley with series resistance: I<sub>s</sub> = ${fmtSI((DIODES[v.model] || DIODES.ideal).is, 'A')}, n = ${(DIODES[v.model] || DIODES.ideal).n}, R<sub>s</sub> = ${fmtSI((DIODES[v.model] || DIODES.ideal).rs, 'Ω')}. Anode is the first pin (current flows with the triangle). No reverse breakdown.</div>`;
    if (p.type === 'S') h += field('cv_ton', 'closes at', v.ton, 's', '∞ = never') + field('cv_toff', 'opens again at', v.toff, 's', '∞ = stays closed') + field('cv_ron', 'closed resistance', v.ron, 'Ω') + field('cv_roff', 'open resistance', v.roff, 'Ω');
    if (p.type === 'N') h += `<label class="row">name <input id="cv_label" value="${esc(v.label)}" style="width:90px"></label><div class="small muted">Every wire with this label is the same node; plots call it v(${esc(String(v.label).toLowerCase())}).</div>`;
    if (p.type === 'G') h += '<div class="small muted">Node 0: the reference every voltage is measured from.</div>';
    if (res && res.op && !T.one) {
      const e = res.N && res.N.elems.find(q => q.p === p), i = e && res.op[res.idx[`i(${e.name})`]], vv = e && ((e.a === '0' ? 0 : res.op[res.idx[`v(${e.a})`]]) - (e.b === '0' ? 0 : res.op[res.idx[`v(${e.b})`]]));
      if (e && Number.isFinite(i)) h += `<div style="margin-top:6px">At ${C.an.mode === 'tran' ? 't = 0 (operating point)' : 'rest (operating point)'}: ${fmtSI(vv, 'V')} across, ${fmtSI(i, 'A')} through, ${fmtSI(vv * i, 'W')} ${vv * i < 0 ? 'delivered' : 'taken'}.</div>`;
    }
    h += `<div style="margin-top:6px"><button id="cRot">Rotate (R)</button> <button id="cDel">Delete</button></div>`;
    b.innerHTML = h;
    $('cRot').onclick = rotateSel; $('cDel').onclick = removeSel;
    b.querySelectorAll('input[id^=cv_], select[id^=cv_]').forEach(inp => inp.onchange = () => {
      const k = inp.id.slice(3);
      if (k === 'wave' || k === 'model') { v[k] = inp.value; changed(); renderSel(); return; }
      if (k === 'label') { v.label = inp.value.trim().toLowerCase().replace(/[^a-z0-9_]/g, '') || 'net'; changed(); renderSel(); return; }
      const x = inp.value.trim() === '' && k === 'ic' ? null : parseSI(inp.value);
      if (x !== null && !Number.isFinite(x) && !(k === 'ton' || k === 'toff') || ((k === 'r' || k === 'c' || k === 'l' || k === 'per' || k === 'ron' || k === 'roff' || k === 'freq') && !(x > 0))) { inp.style.borderColor = 'var(--crit)'; flash(`"${inp.value}" is not a valid value here.`); return; }
      v[k] = x; inp.style.borderColor = ''; changed();
    });
  }
  function renderStatus() {
    const s = $('cStatus'); if (!s) return;
    if (!res) { s.innerHTML = '<span>Place parts and wires: the circuit solves itself after every change.</span>'; return; }
    if (!res.ok) { s.innerHTML = `<span style="color:var(--crit)">Not solved: ${esc(res.error)}</span>`; return; }
    const L = [`<span><b>${res.N.elems.length}</b> parts, <b>${res.nodes - 1}</b> nodes + ground</span>`];
    if (res.op) {
      // Tellegen: Σ v·i over every element is zero
      let sum = 0, big = 0; for (const e of res.N.elems) { const i = res.op[res.idx[`i(${e.name})`]], va = e.a === '0' ? 0 : res.op[res.idx[`v(${e.a})`]], vb = e.b === '0' ? 0 : res.op[res.idx[`v(${e.b})`]]; sum += (va - vb) * i; big = Math.max(big, Math.abs((va - vb) * i)); }
      L.push(`<span>operating point in <b>${res.opIters}</b> Newton iteration${res.opIters === 1 ? '' : 's'}; power balance ${big ? (Math.abs(sum) / big).toExponential(1) : '0'} (Tellegen)</span>`);
    }
    if (res.t) L.push(`<span>transient: <b>${res.steps}</b> steps of ${fmtSI(res.h, 's')} (${C.an.method === 'be' ? 'backward Euler' : 'trapezoidal'})${res.halved ? `, ${res.halved} halved for Newton` : ''}, ${res.newton} Newton solves</span>`);
    if (res.f) L.push(`<span>AC: <b>${res.f.length}</b> frequencies</span>`);
    if (res.warnings.length) L.push(`<span style="color:var(--warn)">${res.warnings.map(esc).join(' · ')}</span>`);
    s.innerHTML = L.join('');
  }
  function renderCheck() {
    const b = $('cValBody'); if (!b) return;
    let h = '';
    if (!res || !res.ok) h = '<div class="small muted">Nothing solved yet.</div>';
    else if (cs && cs.hint) h = `<div><span class="badge warn">${esc(cs.title)}</span></div><p class="small">${cs.hint}</p>`;
    else if (cs) {
      const ok = cs.err < cs.tol;
      h = `<div><span class="badge ${ok ? 'ok' : 'warn'}">${cs.title}: exact solution</span></div><p class="small">${cs.formula}</p>`;
      if (cs.rows) h += `<table><tr><th></th><th>simulated</th><th>exact</th><th>error</th></tr>${cs.rows.map(q => `<tr><td>${q.name}</td><td>${fmtSI(q.got, q.unit, 6)}</td><td>${fmtSI(q.want, q.unit, 6)}</td><td>${(Math.abs(q.got - q.want) / Math.max(Math.abs(q.want), 1e-30)).toExponential(1)}</td></tr>`).join('')}</table>`;
      else h += `<div class="big">${(cs.err * 100).toPrecision(2)}%</div><div class="small muted">largest error of ${cs.series.name} over the ${cs.kind === 'ac' ? 'sweep' : 'run'}, relative to its largest value${cs.kind === 'tran' ? `; the step is ${fmtSI(res.h, 's')} = ${cs.tau ? 'τ/' + (cs.tau / res.h).toPrecision(3) : '1/' + ((1 / cs.f0) / res.h).toPrecision(3) + ' of the natural period'}` : ''}.</div>`;
      if (cs.kind === 'op' || cs.kind === 'ac') h += `<p class="small muted">${cs.kind === 'op' ? 'A DC operating point' : 'An AC sweep'} has no time step: the only errors are the Newton tolerance and round-off.</p>`;
    } else h = `<div><span class="badge ref">no textbook case</span></div><p class="small muted">Exact answers are checked for: resistors in series, RC and RL with a DC, step or square source, a source-free series RLC, a series RLC swept in AC, and a diode with a resistor.${C.an.mode === 'tran' ? ' This transient can still estimate its step error.' : ''}</p>`;
    if (res && res.ok && C.an.mode === 'tran') {
      h += `<div style="margin-top:8px"><button id="cEst" class="primary" title="Re-run with the step doubled and halved; Richardson extrapolation gives the observed order and an error band (GCI)">Estimate the step error</button></div>`;
      if (est && est.stamp === stamp) {
        if (est.error) h += `<p class="small" style="color:var(--crit)">${esc(est.error)}</p>`;
        else {
          h += `<p class="small" style="margin-top:6px"><b>Step error estimate</b> (steps ${est.h.map(x => fmtSI(x, 's')).join(', ')}; Richardson, GCI with safety 1.25):</p><table><tr><th></th><th>on ${fmtSI(est.h[1], 's')}</th><th>order</th><th>± band</th></tr>`
            + est.rows.map(q => `<tr><td>${q.name}</td><td>${fmtSI(q.f[1], /^i/.test(q.name) ? 'A' : 'V', 5)}</td><td>${q.g.kind === 'mono' ? q.g.p.toFixed(2) : q.g.kind === 'exact' ? '–' : q.g.kind}</td><td>${q.g.kind === 'mono' || q.g.kind === 'osc' ? fmtSI(q.g.err, /^i/.test(q.name) ? 'A' : 'V', 2) : q.g.kind === 'exact' ? 'none' : '?'}</td></tr>`).join('') + '</table>';
          if (est.order) h += `<p class="small">Against the exact answer: error ${est.order.errs.map(e => (e * 100).toPrecision(2) + '%').join(' → ')} as the step halves, order <b>${est.order.p.toFixed(2)}</b> (${est.method === 'be' ? 'backward Euler is first order' : 'trapezoidal is second order'}).</p>`;
        }
      }
    }
    b.innerHTML = h;
    if ($('cEst')) $('cEst').onclick = estimate;
  }
  // a few plain sentences about what the result says
  function renderRead() {
    const b = $('cReadBody'); if (!b) return;
    if (!res || !res.ok) { b.innerHTML = res ? `<p>The circuit could not be solved: ${esc(res.error)}.</p>` : '<p>Build a circuit or open an example.</p>'; return; }
    const L = [], N = res.N, op = res.op, vOf = (n, arr = op) => n === '0' ? 0 : arr[res.idx[`v(${n})`]];
    if (C.an.mode === 'op' && op) {
      const rows = N.elems.map(e => { const i = op[res.idx[`i(${e.name})`]], v = vOf(e.a) - vOf(e.b); return { e, i, v, p: v * i }; });
      const src = rows.filter(q => q.e.type === 'V' || q.e.type === 'I'), take = rows.filter(q => q.p > 0).sort((a, b) => b.p - a.p);
      const given = -src.reduce((s, q) => s + q.p, 0);
      if (src.length) L.push(`The source${src.length > 1 ? 's deliver' : ' delivers'} <b>${fmtSI(given, 'W')}</b>; it all ends up as heat${take.length ? `, most in ${take[0].e.p.name} (${fmtSI(take[0].p, 'W')})` : ''}.`);
      const maxI = rows.filter(q => q.e.type !== 'V').sort((a, b) => Math.abs(b.i) - Math.abs(a.i))[0];
      if (maxI) L.push(`The largest current, ${fmtSI(Math.abs(maxI.i), 'A')}, flows through ${maxI.e.p.name}.`);
      rows.filter(q => q.e.type === 'D').forEach(q => L.push(q.v > 0.3 ? `${q.e.p.name} conducts: ${fmtSI(q.v, 'V')} across it carries ${fmtSI(q.i, 'A')}. A diode's voltage barely moves with the current: ten times the current adds only n·V<sub>T</sub>·ln 10 ≈ ${fmtSI((DIODES[q.e.p.val.model] || DIODES.ideal).n * VT27() * Math.log(10), 'V')}.` : `${q.e.p.name} blocks: ${fmtSI(q.v, 'V')} across it, only ${fmtSI(q.i, 'A')} leaks through.`));
      rows.filter(q => q.e.type === 'R' && q.p > 0.25).forEach(q => L.push(`${q.e.p.name} takes ${fmtSI(q.p, 'W')}: more than an ordinary ¼ W resistor can shed; it would run hot.`));
      const nodes = res.names.filter(n => /^v\(/.test(n) && visibleSig(n)).slice(0, 6).map(n => `${n} = ${fmtSI(op[res.idx[n]], 'V')}`);
      if (nodes.length) L.push(`Node voltages: ${nodes.join(', ')}.`);
    }
    if (res.t) {
      const t = res.t, T = t[t.length - 1];
      for (const n of (C.plot || []).filter(q => q in res.idx).slice(0, 3)) {
        const y = res.y[res.idx[n]], u = /^i/.test(n) ? 'A' : 'V', y0 = y[0], y1 = y[y.length - 1];
        let pk = 0; for (let k = 1; k < y.length; k++) if (Math.abs(y[k]) > Math.abs(y[pk])) pk = k;
        let s = `<b>${n}</b> goes from ${fmtSI(y0, u)} to ${fmtSI(y1, u)}`;
        if (Math.abs(y[pk]) > 1.02 * Math.max(Math.abs(y0), Math.abs(y1))) s += `, peaking at ${fmtSI(y[pk], u)} at t = ${fmtSI(t[pk], 's')}`;
        // settling to within 2% of the final value (of the range)
        const span = Math.max(...Array.from(y, Math.abs)) || 1; let ks = y.length - 1; while (ks > 0 && Math.abs(y[ks - 1] - y1) < 0.02 * span) ks--;
        // oscillation: crossings of the final value in the second half
        let cr = []; for (let k = 1; k < y.length; k++) if ((y[k - 1] - y1) * (y[k] - y1) < 0 && Math.abs(y[k] - y1) + Math.abs(y[k - 1] - y1) > 0.02 * span) cr.push(t[k]);
        if (cr.length >= 4) s += `; it oscillates at about ${fmtSI((cr.length - 1) / 2 / (cr[cr.length - 1] - cr[0]), 'Hz')}`;
        else if (ks > 0 && ks < y.length - 1) s += `; it settles to within 2% by t = ${fmtSI(t[ks], 's')}`;
        L.push(s + '.');
      }
      if (cs && cs.tau) L.push(`The time constant is τ = ${fmtSI(cs.tau, 's')}: after one τ the change is 63% done, after 5τ (${fmtSI(5 * cs.tau, 's')}) more than 99%.`);
      if (cs && cs.id === 'rlc' && cs.zeta != null) L.push(`Damping ratio ζ = R/2·√(C/L) = ${cs.zeta.toPrecision(3)}${cs.zeta < 1 ? `: each swing keeps e<sup>−2πζ/√(1−ζ²)</sup> = ${(Math.exp(-2 * Math.PI * cs.zeta / Math.sqrt(1 - cs.zeta * cs.zeta)) * 100).toPrecision(3)}% of the one before` : ''}. Raise R to ${fmtSI(2 * Math.sqrt(N.elems.find(e => e.type === 'L').p.val.l / N.elems.find(e => e.type === 'C').p.val.c), 'Ω')} for critical damping.`);
      if (C.preset === 'ckt-rect' || C.preset === 'ckt-bridge') {
        const k = res.idx['v(out)']; if (k != null) { const y = res.y[k], tail = Array.from(y).filter((_, j) => t[j] > T / 2), vmax = Math.max(...tail), vmin = Math.min(...tail);
          L.push(`Over the second half the output sits between ${fmtSI(vmin, 'V')} and ${fmtSI(vmax, 'V')}: a ripple of ${fmtSI(vmax - vmin, 'V')}. A bigger capacitor or a lighter load (larger R) shrinks it, roughly as I/(f·C).`); }
      }
      if (C.an.method === 'be') L.push('Backward Euler damps every oscillation a little (numerical damping); switch to trapezoidal to compare.');
    }
    if (res.f) {
      for (const n of (C.plot || []).filter(q => q in res.idx && /^v/.test(q)).slice(0, 2)) {
        const m = res.mag[res.idx[n]], f = res.f; let pk = 0; for (let k = 1; k < m.length; k++) if (m[k] > m[pk]) pk = k;
        const half = m[pk] / Math.SQRT2, lo = (() => { for (let k = pk; k > 0; k--) if (m[k - 1] < half) return f[k - 1] + (f[k] - f[k - 1]) * (half - m[k - 1]) / (m[k] - m[k - 1]); return null; })(), hi = (() => { for (let k = pk; k < m.length - 1; k++) if (m[k + 1] < half) return f[k] + (f[k + 1] - f[k]) * (m[k] - half) / (m[k] - m[k + 1]); return null; })();
        let s = `<b>|${n}|</b> peaks at ${fmtSI(m[pk], 'V')} (${(Math.round(200 * Math.log10(m[pk] || 1e-300)) / 10 || 0).toFixed(1)} dB) at ${fmtSI(f[pk], 'Hz')}`;
        if (lo && hi) s += `; the −3 dB band runs from ${fmtSI(lo, 'Hz')} to ${fmtSI(hi, 'Hz')} (width ${fmtSI(hi - lo, 'Hz')}, Q ≈ ${(f[pk] / (hi - lo)).toPrecision(3)})`;
        L.push(s + '.');
      }
      L.push('An AC sweep is the circuit linearised at its operating point and driven by a small sine at each frequency: it answers "how much of each frequency gets through".');
    }
    L.push(`How far to trust the numbers: ${cs && !cs.hint ? 'the Check panel compares with the exact answer' : C.an.mode === 'tran' ? 'press <b>Estimate the step error</b> in Check' : 'there is no time step, so only round-off and the Newton tolerance'}. The parts are ideal: real resistors, capacitors and coils have tolerances (often ±5–20%), leakage and stray resistance.`);
    b.innerHTML = L.map(s => `<p>${s}</p>`).join('');
  }
  function renderGuide() {
    const st = guideState(), names = ['parts', 'wires', 'values', 'run', 'check'];
    document.querySelectorAll('#cSteps button').forEach((b, k) => { b.classList.toggle('done', st.done[k]); b.classList.toggle('cur', names[k] === st.cur); });
    if ($('cNextTxt')) $('cNextTxt').innerHTML = st.text;
  }
  function guideState() {
    const N = res && res.N, two = C.parts.filter(p => !PARTS[p.type].one).length, open = N ? N.warn.filter(w => /not connected/.test(w)).length : 0;
    const done = [two >= 2, two >= 2 && !open && C.wires.length > 0, !!(res && res.ok), !!(res && res.ok && (res.t || res.f || res.op)), !!(cs && !cs.hint) || !!(est && est.stamp === stamp)];
    let cur, text;
    if (!done[0]) { cur = 'parts'; text = 'Pick parts from the bar above the schematic (a source, a resistor...) and click to place them.'; }
    else if (!C.parts.some(p => p.type === 'G')) { cur = 'wires'; text = 'Add a <b>Ground</b>: every voltage is measured from it.'; }
    else if (!done[1]) { cur = 'wires'; text = open ? `${open} pin${open > 1 ? 's are' : ' is'} not connected (red dots): draw <b>Wires</b> from pin to pin.` : 'Draw <b>Wires</b> from pin to pin (drag from one end to the other).'; }
    else if (!done[2]) { cur = 'values'; text = `Fix the circuit: ${esc(res ? res.error : '')}.`; }
    else if (!done[4]) { cur = 'check'; text = C.an.mode === 'tran' ? 'Press <b>Estimate the step error</b> in Check to see how far to trust the curve.' : 'Change values in the Inspector and watch the plot; the result updates at once.'; }
    else { cur = 'check'; text = 'Done: try other values, another analysis, or another example.'; }
    return { done, cur, text };
  }
  function renderPlotSel() {
    const b = $('cPlotSel'); if (!b) return;
    if (!res || !res.ok) { b.innerHTML = ''; return; }
    const names = res.names.filter(visibleSig).filter(n => !(res.f && /^i\(/.test(n) && false));
    b.innerHTML = names.map(n => `<label class="small" style="margin-right:8px;white-space:nowrap"><input type="checkbox" data-sig="${esc(n)}" ${C.plot && C.plot.includes(n) ? 'checked' : ''}> ${esc(n)}</label>`).join('');
    b.querySelectorAll('[data-sig]').forEach(c => c.onchange = () => { const n = c.dataset.sig; C.plot = (C.plot || []).filter(q => q !== n); if (c.checked) C.plot.push(n); renderAll(); host.saveHash && host.saveHash(); });
  }
  function renderAll() { if (!shown) return; renderStatus(); renderSel(); renderCheck(); renderRead(); renderGuide(); renderPlotSel(); $('cNetlist') && ($('cNetlist').textContent = C.netlist || ''); draw(); drawPlot(); }

  // ------------------------------------------------------------------ plot
  const PAL = ['#4ea1ff', '#f28e2b', '#59c36a', '#e15759', '#b07aa1', '#edc948', '#76b7b2', '#ff9da7'];
  function niceTicks(lo, hi, n = 5) { const span = hi - lo || Math.abs(hi) || 1, st0 = span / n, mag = 10 ** Math.floor(Math.log10(st0)), st = [1, 2, 5, 10].map(m => m * mag).find(s => span / s <= n) || 10 * mag, t = []; for (let v = Math.ceil(lo / st) * st; v <= hi + st * 1e-9; v += st) t.push(Math.abs(v) < st * 1e-9 ? 0 : v); return t; }
  let plotHover = null;
  function plotData() {
    if (!res || !res.ok) return null;
    const sigs = (C.plot || []).filter(n => n in res.idx);
    if (res.t) return { x: res.t, xlab: 'time', xu: 's', log: false, series: sigs.map(n => ({ n, y: res.y[res.idx[n]], u: /^i/.test(n) ? 'A' : 'V' })) };
    if (res.f) return { x: res.f, xlab: 'frequency', xu: 'Hz', log: true, series: sigs.map(n => ({ n: `|${n}|`, y: C.dB ? res.mag[res.idx[n]].map(m => 20 * Math.log10(Math.max(m, 1e-300))) : res.mag[res.idx[n]], u: C.dB ? 'dB' : /^i/.test(n) ? 'A' : 'V' })) };
    return null;
  }
  function drawPlot() {
    if (!pcv || !shown) return;
    const dpr = devicePixelRatio || 1, Wd = pcv.width / dpr, Hd = pcv.height / dpr;
    pctx.setTransform(dpr, 0, 0, dpr, 0, 0); pctx.clearRect(0, 0, Wd, Hd); pctx.font = '11px system-ui'; pctx.fillStyle = '#9c9c9c';
    const d = plotData();
    if (!d || !d.series.length) { pctx.textAlign = 'center'; pctx.fillText(res && res.ok && C.an.mode === 'op' ? 'A DC operating point has no curve: the values are in the Inspector and in Reading the result.' : 'Tick signals below to plot them.', Wd / 2, Hd / 2); return; }
    // the exact answer, dashed, when a case is detected on a plotted quantity
    const m = { l: 58, r: 10, t: 10, b: 26 }, X0 = m.l, X1 = Wd - m.r, Y0 = m.t, Y1 = Hd - m.b;
    const xs = d.log ? Array.from(d.x, Math.log10) : d.x, xlo = xs[0], xhi = xs[xs.length - 1] || 1;
    // two y axes when volts and amps are both plotted
    const units = [...new Set(d.series.map(s => s.u))], ax = units.slice(0, 2).map(u => { let lo = Infinity, hi = -Infinity; d.series.filter(s => s.u === u).forEach(s => s.y.forEach(v => { if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); } })); if (cs && cs.series && !cs.hint && u === (cs.series.unit || 'V')) cs.series.want.forEach(v => { lo = Math.min(lo, v); hi = Math.max(hi, v); }); if (lo === hi) { lo -= 1; hi += 1; } const pad = (hi - lo) * 0.06; return { u, lo: lo - pad, hi: hi + pad }; });
    if (ax.length > 1) m.r = 58;
    const X1b = Wd - m.r, px = x => X0 + (x - xlo) / (xhi - xlo) * (X1b - X0), py = (y, a) => Y1 - (y - a.lo) / (a.hi - a.lo) * (Y1 - Y0);
    pctx.strokeStyle = '#303030'; pctx.lineWidth = 1;
    const a0 = ax[0];
    niceTicks(a0.lo, a0.hi).forEach(v => { const y = py(v, a0); pctx.beginPath(); pctx.moveTo(X0, y); pctx.lineTo(X1b, y); pctx.stroke(); pctx.textAlign = 'right'; pctx.fillText(d.series[0].u === 'dB' ? v.toFixed(0) + ' dB' : fmtSI(v, a0.u, 3), X0 - 4, y + 4); });
    if (ax[1]) niceTicks(ax[1].lo, ax[1].hi).forEach(v => { pctx.textAlign = 'left'; pctx.fillText(fmtSI(v, ax[1].u, 3), X1b + 4, py(v, ax[1]) + 4); });
    const xt = d.log ? (() => { const t = []; for (let e = Math.ceil(xlo); e <= Math.floor(xhi); e++) t.push(e); return t; })() : niceTicks(xlo, xhi, 6);
    xt.forEach(v => { const x = px(v); pctx.beginPath(); pctx.moveTo(x, Y0); pctx.lineTo(x, Y1); pctx.stroke(); pctx.textAlign = 'center'; pctx.fillText(d.log ? fmtSI(10 ** v, 'Hz', 2) : fmtSI(v, 's', 3), x, Y1 + 15); });
    pctx.strokeStyle = '#474747'; pctx.strokeRect(X0, Y0, X1b - X0, Y1 - Y0);
    // exact answer
    if (cs && cs.series && !cs.hint) {
      const s = cs.series, a = ax.find(q => q.u === (s.unit || 'V')) || ax[0], ex = d.log ? Array.from(s.t, Math.log10) : s.t;
      pctx.strokeStyle = '#ffffff'; pctx.globalAlpha = 0.55; pctx.setLineDash([5, 4]); pctx.lineWidth = 1.5; pctx.beginPath();
      const step = Math.max(1, Math.floor(ex.length / 1500)); for (let k = 0; k < ex.length; k += step) { const X = px(ex[k]), Y = py(s.want[k], a); k ? pctx.lineTo(X, Y) : pctx.moveTo(X, Y); } pctx.stroke(); pctx.setLineDash([]); pctx.globalAlpha = 1;
    }
    d.series.forEach((s, i) => {
      const a = ax.find(q => q.u === s.u) || ax[0]; pctx.strokeStyle = PAL[i % PAL.length]; pctx.lineWidth = 1.6; pctx.beginPath();
      const n = xs.length, step = Math.max(1, Math.floor(n / 3000));
      for (let k = 0; k < n; k += step) { const X = px(xs[k]), Y = py(s.y[k], a); k ? pctx.lineTo(X, Y) : pctx.moveTo(X, Y); }
      pctx.stroke();
    });
    // legend
    pctx.textAlign = 'left'; let lx = X0 + 8;
    d.series.forEach((s, i) => { pctx.fillStyle = PAL[i % PAL.length]; pctx.fillRect(lx, Y0 + 6, 14, 3); pctx.fillStyle = '#cfcfcf'; pctx.fillText(s.n + (ax.length > 1 ? ` (${s.u})` : ''), lx + 18, Y0 + 11); lx += pctx.measureText(s.n).width + 40 + (ax.length > 1 ? 24 : 0); });
    if (cs && cs.series && !cs.hint) { pctx.strokeStyle = '#fff'; pctx.setLineDash([5, 4]); pctx.beginPath(); pctx.moveTo(lx, Y0 + 7); pctx.lineTo(lx + 14, Y0 + 7); pctx.stroke(); pctx.setLineDash([]); pctx.fillStyle = '#cfcfcf'; pctx.fillText('exact', lx + 18, Y0 + 11); }
    // hover readout
    if (plotHover != null) {
      const x = plotHover; let k = 0, best = Infinity; for (let j = 0; j < xs.length; j++) { const dd = Math.abs(px(xs[j]) - x); if (dd < best) { best = dd; k = j; } }
      const X = px(xs[k]); pctx.strokeStyle = '#777'; pctx.beginPath(); pctx.moveTo(X, Y0); pctx.lineTo(X, Y1); pctx.stroke();
      const lines = [`${d.xlab} ${fmtSI(d.x[k], d.xu, 4)}`, ...d.series.map(s => `${s.n} ${s.u === 'dB' ? s.y[k].toFixed(2) + ' dB' : fmtSI(s.y[k], s.u, 4)}`)];
      const w = Math.max(...lines.map(l => pctx.measureText(l).width)) + 12, bx = X + w + 14 > X1b ? X - w - 8 : X + 8;
      pctx.fillStyle = 'rgba(11,11,11,.9)'; pctx.fillRect(bx, Y0 + 18, w, lines.length * 14 + 6); pctx.fillStyle = '#efefef'; lines.forEach((l, j) => pctx.fillText(l, bx + 6, Y0 + 32 + j * 14));
    }
  }
  function csv() {
    const d = plotData(); if (!d) return '';
    const head = [`${d.xlab}_${d.xu}`, ...d.series.map(s => `${s.n}_${s.u}`)], rows = [head.join(',')];
    for (let k = 0; k < d.x.length; k++) rows.push([d.x[k], ...d.series.map(s => s.y[k])].map(v => +(+v).toPrecision(10)).join(','));
    return rows.join('\n') + '\n';
  }

  // ------------------------------------------------------------------ DOM
  function build() {
    if ($('circMain')) return;
    const main = document.createElement('main'); main.id = 'circMain';
    const btn = (t, label, title) => `<button data-ct="${t}" class="tool" title="${esc(title)}">${label}</button>`;
    main.innerHTML = `
  <div id="cLeft">
    <div class="panel" id="cGuide"><div id="cSteps">
      <button data-cs="parts"><span class="n">1</span>Parts</button><button data-cs="wires"><span class="n">2</span>Wires</button><button data-cs="values"><span class="n">3</span>Values</button><button data-cs="run"><span class="n">4</span>Run</button><button data-cs="check"><span class="n">5</span>Check</button>
    </div><div id="cNext"><span class="lbl">Next</span><span class="txt" id="cNextTxt"></span></div></div>
    <div class="panel bar" id="cTools">
      ${btn('select', 'Select', 'Select and drag parts; drag empty space to pan (Esc)')}${btn('wire', 'Wire', 'Drag from one pin to another (W)')}<span class="sep"></span>
      ${btn('V', 'Voltage source', 'Click to place (V)')}${btn('I', 'Current source', 'Click to place (I)')}${btn('R', 'Resistor', 'Click to place (R... or the key shown)')}${btn('C', 'Capacitor', 'Click to place (C)')}${btn('L', 'Inductor', 'Click to place (L)')}${btn('D', 'Diode', 'Click to place (D)')}${btn('S', 'Switch', 'A switch that closes (and opens) at set times (X)')}${btn('G', 'Ground', 'The 0 V reference (G)')}${btn('N', 'Label', 'Names a node; equal labels connect (N)')}
      <span class="sep"></span><button id="cFit" title="Fit the schematic to the view (F)">Fit</button>
    </div>
    <div class="panel" id="cStageWrap"><canvas id="cCanvas"></canvas><div id="cHint"></div></div>
    <div class="panel">
      <div class="bar small">
        <label>analysis <select id="cMode"><option value="tran">transient (over time)</option><option value="op">DC operating point</option><option value="ac">AC sweep (frequency response)</option></select></label>
        <span class="c-tran"><label title="How long to simulate">until <input id="cTstop" style="width:70px"> s</label> <label title="The time step (fixed; cut to land on every corner of a source)">step <input id="cTstep" style="width:70px"> s</label>
          <label title="Trapezoidal: second order, can ring on sudden changes. Backward Euler: first order, damps everything a little"><select id="cMethod"><option value="trap">trapezoidal</option><option value="be">backward Euler</option></select></label>
          <label title="Start from the capacitor voltages and inductor currents set on the parts (SPICE's UIC) instead of the DC operating point"><input type="checkbox" id="cUic"> start from the initial values (UIC)</label></span>
        <span class="c-ac"><label>from <input id="cFstart" style="width:70px"> Hz</label> <label>to <input id="cFstop" style="width:70px"> Hz</label> <label><input id="cPpd" type="number" min="1" step="1" style="width:56px"> points a decade</label> <label><input type="checkbox" id="cDb"> dB</label></span>
      </div>
      <div id="cStatus" class="small" style="padding:4px 10px;color:var(--ink-2);display:flex;flex-wrap:wrap;gap:4px 16px"></div>
    </div>
  </div>
  <aside>
    <section class="panel"><h2>Inspector</h2><div id="cSelBody" class="small muted"></div></section>
    <section class="panel"><h2>Plot</h2><canvas id="cPlot" class="chart" style="height:220px"></canvas><div id="cPlotSel" style="margin-top:6px"></div>
      <div style="margin-top:6px"><button id="cCsv" class="small">Download the plotted data (CSV)</button></div></section>
    <section class="panel"><h2>Check</h2><div id="cValBody"></div></section>
    <section class="panel"><h2>Reading the result</h2><div id="cReadBody" class="small"></div></section>
    <section class="panel"><h2>Netlist</h2><pre id="cNetlist" class="small" style="white-space:pre-wrap;max-height:200px;overflow:auto;margin:0;background:var(--surface-2);padding:6px 8px;border-radius:6px"></pre>
      <div style="margin-top:6px"><button id="cCopyNet" class="small">Copy</button> <button id="cDownNet" class="small" title="The same circuit as a SPICE netlist (.cir), e.g. to run in ngspice">Download .cir</button></div>
      <p class="small muted">This SPICE netlist is exactly what the solver reads. The parser is a separate module, so importing .cir files from other tools can come later through the same path.</p></section>
    <section class="panel"><h2>How it works</h2>
      <details open><summary>What is being solved</summary><p>Modified nodal analysis, as in SPICE: one unknown voltage per node (ground is 0 V) plus one current per voltage source and inductor. Kirchhoff's current law at every node and each source's or coil's own equation make one linear system, solved exactly (LU with pivoting). Resistors give conductances, sources fixed voltages or currents.</p></details>
      <details><summary>Capacitors, coils and time steps</summary><p>Over a time step h a capacitor behaves like a conductance plus a current source (its companion model): backward Euler uses i = C(v − v<sub>old</sub>)/h, the trapezoidal rule averages the old and new currents, which makes it second order. Each step is one solve. The step is fixed, cut to land on every corner of a source; right after a corner one backward Euler step is taken, as SPICE does, so the trapezoidal rule does not ring on the jump. The operating point (capacitors open, coils shorted) is where a transient starts, unless "start from the initial values" is ticked.</p></details>
      <details><summary>Diodes and switches (Newton)</summary><p>A diode follows Shockley's law I = I<sub>s</sub>(e<sup>V/nV<sub>T</sub></sup> − 1), with a series resistance. Each solve linearises it around the present guess and repeats until nothing changes (Newton), with SPICE's limit on how far the junction voltage may jump between guesses so the exponential cannot overflow. If that fails at rest, a leak to ground on every node is added and removed step by step (gmin stepping), then the sources are ramped up from zero. In a transient, a step that does not converge is halved. Switches are SPICE's voltage-controlled switch, driven by a hidden source that steps at the set times.</p></details>
      <details><summary>AC sweep</summary><p>The circuit is linearised at its operating point (each diode becomes its small-signal conductance) and solved in complex numbers at each frequency: a capacitor has admittance jωC, a coil impedance jωL. The sweep's amplitudes are those set as "AC sweep amplitude" on the sources.</p></details>
      <details><summary>Validation</summary><p>Checked against exact answers: resistors in series, RC and RL with DC, step or square sources (piecewise exponentials), the source-free series RLC in all three dampings, the series RLC band-pass across frequency, and a diode with a resistor (Shockley solved with Lambert W). The core's tests also check the integrators' order (trapezoidal 2, backward Euler 1), energy conservation in the RLC, a switched RC and a rectifier's ripple. Anything else gets a step-error estimate: the run repeated with the step doubled and halved, Richardson extrapolation and Roache's GCI.</p></details>
    </section>
  </aside>`;
    const first = document.querySelector('body > main'); first.parentNode.insertBefore(main, first.nextSibling);
    cv = $('cCanvas'); ctx = cv.getContext('2d'); pcv = $('cPlot'); pctx = pcv.getContext('2d');
    cv.addEventListener('pointerdown', onDown); cv.addEventListener('pointermove', onMove); cv.addEventListener('pointerup', onUp); cv.addEventListener('wheel', onWheel, { passive: false });
    cv.addEventListener('pointerleave', () => { hover = null; draw(); });
    cv.addEventListener('dblclick', () => { const f = $('cSelBody').querySelector('input,select'); f && f.focus(); });
    pcv.addEventListener('pointermove', e => { plotHover = e.clientX - pcv.getBoundingClientRect().left; drawPlot(); });
    pcv.addEventListener('pointerleave', () => { plotHover = null; drawPlot(); });
    document.querySelectorAll('#cTools [data-ct]').forEach(b => b.onclick = () => setTool(b.dataset.ct));
    document.querySelectorAll('#cSteps button').forEach(b => b.onclick = () => { const s = b.dataset.cs; if (s === 'parts') setTool('R'); else if (s === 'wires') setTool('wire'); else if (s === 'values') { const p = C.parts.find(q => !PARTS[q.type].one); if (p) { sel = { part: p.id }; renderSel(); draw(); } } else if (s === 'run') $('cMode').focus(); else $('cValBody').scrollIntoView({ behavior: 'smooth' }); });
    $('cFit').onclick = () => { fitView(); draw(); };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', () => shown && layout());
    const anIn = (id, k, test) => $(id).onchange = () => { const v = parseSI($(id).value); if (!test(v)) { $(id).style.borderColor = 'var(--crit)'; return; } $(id).style.borderColor = ''; C.an[k] = v; changed(true); };
    anIn('cTstop', 'tstop', v => v > 0); anIn('cTstep', 'tstep', v => v > 0 && v <= C.an.tstop); anIn('cFstart', 'fstart', v => v > 0); anIn('cFstop', 'fstop', v => v > C.an.fstart);
    $('cPpd').onchange = () => { C.an.ppd = Math.max(1, Math.min(1000, Math.round(+$('cPpd').value) || 10)); changed(true); };
    $('cMode').onchange = () => { C.an.mode = $('cMode').value; C.plot = null; syncAn(); changed(true); };
    $('cMethod').onchange = () => { C.an.method = $('cMethod').value; changed(true); };
    $('cUic').onchange = () => { C.an.uic = $('cUic').checked; changed(true); };
    $('cDb').onchange = () => { C.dB = $('cDb').checked; drawPlot(); host.saveHash && host.saveHash(); };
    $('cCsv').onclick = () => download(csv(), `worldsim-circuit-${C.an.mode}.csv`, 'text/csv');
    $('cDownNet').onclick = () => download(C.netlist || '', (C.title || 'circuit').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() + '.cir', 'text/plain');
    $('cCopyNet').onclick = async () => { try { await navigator.clipboard.writeText(C.netlist || ''); flash('Netlist copied.'); } catch { flash('Select the netlist text and copy it.'); } };
    syncAn(); setTool('select');
  }
  function download(text, name, type) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }

  function show() { build(); shown = true; requestAnimationFrame(() => { layout(); if (!C.parts.length) { /* empty */ } }); layout(); if (!res && C.parts.length) solve(); renderAll(); }
  function hide() { shown = false; }

  G.WSCircuit = {
    init(w, h) { W = w; host = h || {}; },
    show, hide, preset, load, flash, undo, redo, state, solve, estimate, netlist: () => netlist().text, runNetlist, parseSI, fmtSI, spiceNum, csv,
    EXAMPLES: EX, PARTS, DIODES,
    get C() { return C; }, result: () => res, check: () => cs, est: () => est, sel: () => sel, setSel: s => { sel = s; renderSel(); draw(); },
    setTool, toPx: (x, y) => toPx(x, y), canvas: () => cv, addPart, addWire: (a, b) => { addWire(a, b); changed(true); }, changed, guide: guideState, fitView, rotateSel, removeSel,
    shown: () => shown,
  };
})(typeof self !== 'undefined' ? self : globalThis);
