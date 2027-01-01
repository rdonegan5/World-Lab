// WorldSim — web front end. No framework; solvers are in worldsim_core.wasm (Rust).
'use strict';
(async () => {
const $ = id => document.getElementById(id);

// ---------------------------------------------------------------- data
// ---- material library. Every number has a source (SRC); the self-test checks the thermal data against the
// diffusivity the same table lists (alpha = k/(rho c) within 1.5%) and that a shape's material reaches each solver.
// Thermal near 300 K: k W/mK, rho kg/m³, c J/kgK; atab = the table's own thermal diffusivity, 10⁻⁶ m²/s.
// bk: conductivity slope 1/K, k(T) = k·(1 + bk·(T − 26.85 °C)), fitted to Incropera's k at 300 and 600 K
// (water and air: 300–350 / 300–400 K); 0 = no table data, kept constant.
// Mechanical (room temperature): E Pa, nu Poisson's ratio, at = thermal expansion 1/K, fy = typical yield strength Pa
// (for the stated condition; brittle = no yield, it fractures). fluid: not a solid. grp: how the picker groups them.
// Typical values: real grades, tempers and samples vary; check a supplier's datasheet for design work.
const SRC = {
  A1: 'Incropera, DeWitt, Bergman & Lavine, Fundamentals of Heat and Mass Transfer, 6th ed. (Wiley 2007), Table A.1: metallic solids at 300 K',
  A2: 'Incropera et al. (2007), Table A.2: nonmetallic solids at 300 K',
  A3: 'Incropera et al. (2007), Table A.3: common materials at 300 K',
  A4: 'Incropera et al. (2007), Table A.4: air at atmospheric pressure, 300 K',
  A5: 'Incropera et al. (2007), Table A.5: saturated liquids, 300 K',
  A6: 'Incropera et al. (2007), Table A.6: saturated water, 300 K',
  CB: 'Callister & Rethwisch, Materials Science and Engineering: An Introduction (Wiley), Appendix B: room-temperature E (B.2), Poisson ratio (B.3), yield strength (B.4), thermal expansion (B.6)',
  WH: 'Wood Handbook, USDA Forest Products Laboratory, FPL-GTR-190 (2010), ch. 5: along the grain, oak; an isotropic approximation of an anisotropic material',
  ER: 'Relative permittivity (static / low frequency, room temperature), typical values: CRC Handbook of Chemistry and Physics, "Permittivity (dielectric constant) of inorganic solids" and "of liquids" (silicon 11.7, alumina 9.8, water 78.4 at 25 °C, air 1.00059); Corning 7740 data sheet (Pyrex 4.6); soda-lime plate glass ≈ 7; dry concrete ≈ 4.5 and dry oak ≈ 2.5 rise steeply with moisture. Metals are treated as perfect conductors',
  MU: 'Relative permeability μ_r (low field, room temperature), typical values: the table in Wikipedia, "Permeability (electromagnetism)", compiled from handbooks (iron 99.8% pure 5000, carbon steel 100, austenitic stainless 1.003–1.05, nickel-free brass ≈ 1, copper 0.999994, aluminium 1.000022, water 0.999992, air 1.00000037, wood 1.00000043); non-magnetic solids are taken as 1. Iron and steel saturate near 1.5–2 T, above which their μ_r falls steeply',
  NB: 'Sintered NdFeB magnets, typical (grade N38): Arnold Magnetic Technologies, "Neodymium Iron Boron magnets" catalogue and physical-property sheet: B_r ≈ 1.2 T, recoil permeability ≈ 1.05, density 7.5 g/cm³, thermal conductivity ≈ 9 W/mK, specific heat ≈ 440 J/kgK, Young\'s modulus ≈ 160 GPa, expansion ≈ 5×10⁻⁶/K along the magnetisation; brittle',
  SI: 'Hopcroft, Nix & Kenny, "What is the Young\'s modulus of silicon?", J. MEMS 19 (2010) 229: 130–188 GPa by direction, isotropic average used; expansion: Okada & Tokumaru, J. Appl. Phys. 56 (1984) 314',
};
const MAT = {
  copper:    { name: 'Copper', grp: 'Metals', k: 401, bk: -1.83e-4, rho: 8933, c: 385, atab: 117, E: 115e9, nu: 0.34, at: 17.0e-6, fy: 69e6, fyNote: 'C11000, annealed', th: 'A1', me: 'CB', cond: true, es: 'ER', mu: 0.999994, ms: 'MU', col: '#b87333' },
  aluminium: { name: 'Aluminium', grp: 'Metals', k: 237, bk: -8.4e-5, rho: 2702, c: 903, atab: 97.1, E: 69e9, nu: 0.33, at: 23.6e-6, fy: 34e6, fyNote: 'pure, annealed (1100-O)', th: 'A1', me: 'CB', cond: true, es: 'ER', mu: 1.000022, ms: 'MU', col: '#a8b2bd' },
  al2024:    { name: 'Aluminium 2024-T6', grp: 'Metals', k: 177, bk: 1.7e-4, rho: 2770, c: 875, atab: 73.0, E: 72.4e9, nu: 0.33, at: 22.9e-6, fy: 345e6, fyNote: '2024-T3/T6, heat treated', th: 'A1', me: 'CB', cond: true, es: 'ER', mu: 1.000022, ms: 'MU', col: '#c2c9d1' },
  brass:     { name: 'Brass (70Cu-30Zn)', grp: 'Metals', k: 110, bk: 1.15e-3, rho: 8530, c: 380, atab: 33.9, E: 110e9, nu: 0.35, at: 19.9e-6, fy: 75e6, fyNote: 'cartridge brass C26000, annealed', th: 'A1', me: 'CB', cond: true, es: 'ER', mu: 1, ms: 'MU', col: '#c9a227' },
  steel:     { name: 'Carbon steel', grp: 'Metals', k: 63.9, bk: -7.9e-4, rho: 7832, c: 434, atab: 18.8, E: 207e9, nu: 0.30, at: 11.7e-6, fy: 210e6, fyNote: 'plain carbon steel 1020, hot rolled (thermal data: AISI 1010)', th: 'A1', me: 'CB', cond: true, es: 'ER', mu: 100, ms: 'MU', col: '#6d7781' },
  stainless: { name: 'Stainless steel 304', grp: 'Metals', k: 14.9, bk: 1.1e-3, rho: 7900, c: 477, atab: 3.95, E: 193e9, nu: 0.30, at: 17.2e-6, fy: 205e6, fyNote: '304, annealed', th: 'A1', me: 'CB', cond: true, es: 'ER', mu: 1.02, ms: 'MU', col: '#8d99a3' },
  ti64:      { name: 'Titanium Ti-6Al-4V', grp: 'Metals', k: 7.1, bk: 0, rho: 4420, c: 610, atab: 2.63, E: 114e9, nu: 0.34, at: 8.6e-6, fy: 830e6, fyNote: 'Ti-6Al-4V, annealed', th: 'A1', me: 'CB', cond: true, es: 'ER', mu: 1.00005, ms: 'MU', col: '#9a9fb5' },
  iron:      { name: 'Iron (pure, soft)', grp: 'Metals', k: 80.2, bk: -1.06e-3, rho: 7870, c: 447, atab: 23.1, E: 207e9, nu: 0.29, at: 11.8e-6, fy: 130e6, fyNote: 'commercially pure iron, annealed', th: 'A1', me: 'CB', cond: true, es: 'ER', mu: 5000, ms: 'MU', col: '#5a5f66' },
  ndfeb:     { name: 'NdFeB magnet (N38)', grp: 'Magnets', k: 9, bk: 0, rho: 7500, c: 440, atab: 2.73, E: 160e9, nu: 0.24, at: 5e-6, brittle: true, th: 'NB', me: 'NB', cond: true, es: 'ER', mu: 1.05, br: 1.2, ms: 'NB', col: '#7a4f9a' },
  silicon:   { name: 'Silicon', grp: 'Non-metals', k: 148, bk: -1.94e-3, rho: 2330, c: 712, atab: 89.2, E: 160e9, nu: 0.22, at: 2.6e-6, brittle: true, th: 'A1', me: 'SI', er: 11.7, es: 'ER', mu: 1, ms: 'MU', col: '#5b6b8c' },
  alumina:   { name: 'Alumina (Al₂O₃)', grp: 'Non-metals', k: 36.0, bk: 0, rho: 3970, c: 765, atab: 11.9, E: 380e9, nu: 0.22, at: 7.4e-6, brittle: true, th: 'A2', me: 'CB', er: 9.8, es: 'ER', mu: 1, ms: 'MU', col: '#e8e2d0' },
  glass:     { name: 'Glass (plate)', grp: 'Non-metals', k: 1.4, bk: 0, rho: 2500, c: 750, atab: 0.75, E: 69e9, nu: 0.23, at: 9.0e-6, brittle: true, th: 'A3', me: 'CB', er: 7.0, es: 'ER', mu: 1, ms: 'MU', col: '#9fd3d9' },
  pyrex:     { name: 'Borosilicate glass (Pyrex)', grp: 'Non-metals', k: 1.4, bk: 0, rho: 2225, c: 835, atab: 0.754, E: 70e9, nu: 0.20, at: 3.3e-6, brittle: true, th: 'A3', me: 'CB', er: 4.6, es: 'ER', mu: 1, ms: 'MU', col: '#b9e2e0' },
  concrete:  { name: 'Concrete', grp: 'Non-metals', k: 1.4, bk: 0, rho: 2300, c: 880, atab: 0.69, E: 30e9, nu: 0.2, at: 10e-6, brittle: true, th: 'A3', me: 'CB', er: 4.5, es: 'ER', mu: 1, ms: 'MU', col: '#a9a39a' },
  wood:      { name: 'Wood (oak)', grp: 'Non-metals', k: 0.17, bk: 0, rho: 545, c: 2385, atab: 0.13, E: 11e9, nu: 0.35, at: 5e-6, brittle: true, th: 'A3', me: 'WH', er: 2.5, es: 'ER', mu: 1.00000043, ms: 'MU', col: '#a0703c' },
  water:     { name: 'Water (still)', grp: 'Fluids (still: conduction only)', k: 0.613, bk: 1.8e-3, rho: 997, c: 4179, atab: 0.147, E: 0, nu: 0, at: 0, fluid: true, th: 'A6', er: 78.4, es: 'ER', mu: 0.999992, ms: 'MU', col: '#3d7fd1' },
  air:       { name: 'Air (still)', grp: 'Fluids (still: conduction only)', k: 0.0263, bk: 2.85e-3, rho: 1.161, c: 1007, atab: 22.5, E: 0, nu: 0, at: 0, fluid: true, th: 'A4', er: 1.00059, es: 'ER', mu: 1.00000037, ms: 'MU', col: '#d6e6f2' },
};
// <select> options grouped as in the library
const matOptions = sel => [...new Set(Object.values(MAT).map(m => m.grp))].map(g => `<optgroup label="${g}">${Object.entries(MAT).filter(([, m]) => m.grp === g).map(([k, m]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${m.name}</option>`).join('')}</optgroup>`).join('');
// one line per material: what it is, the numbers each physics uses, and where they come from
function matCard(k) {
  const m = MAT[k], a = m.k / (m.rho * m.c);
  const th = `heat: k ${m.k} W/mK, ρ ${m.rho} kg/m³, c ${m.c} J/kgK (α = ${(a * 1e6).toPrecision(3)}×10⁻⁶ m²/s)${m.bk ? `, k changes ${(m.bk * 100).toPrecision(2)}%/K` : ''}`;
  const me = m.fluid ? 'not a solid: left out of deformation; in air flow it is part of the fluid' : `deformation: E ${+(m.E / 1e9).toPrecision(4)} GPa, ν ${m.nu}, expansion ${+(m.at * 1e6).toPrecision(3)}×10⁻⁶/K, ${m.fy ? `yield ${m.fy / 1e6} MPa (${m.fyNote})` : 'brittle: no yield point'}`;
  const el = m.cond ? 'electric field: a conductor (metal), held at one potential' : `electric field: ε_r ${m.er}`;
  const mg = m.br ? `magnetism: a permanent magnet, B_r ${m.br} T, μ_r ${m.mu}` : `magnetism: μ_r ${m.mu ?? 1}${m.cond ? ', can carry a current' : ''}`;
  const src = [...new Set([m.th, m.me, m.es, m.ms].filter(Boolean))].map(k => SRC[k]).join('; ');
  return `<div class="small"><b>${m.name}</b> · ${th}; ${me}; ${el}; ${mg}.</div><div class="small muted">Sources: ${src}.</div>`;
}
const alphaOf = m => MAT[m].k / (MAT[m].rho * MAT[m].c);
const T_REF = 26.85; // °C at which k is quoted (300 K)
const kVaries = () => S.kT && S.shapes.some(s => MAT[s.mat].bk);
// heat edge conditions
const HBC = [
  { name: 'Insulated', col: '#9c9c9c', def: () => ({ t: 0, a: 0, b: 0 }) },
  { name: 'Fixed temperature', col: '#338ced', p: [['a', 'T', '°C', 'Surface held at this temperature']], def: () => ({ t: 1, a: 20, b: 0 }) },
  { name: 'Heat flux', col: '#e76624', p: [['a', 'q', 'W/m²', 'Positive = heat flowing into the body']], def: () => ({ t: 2, a: 1000, b: 0 }) },
  { name: 'Convection', col: '#0aac23', p: [['a', 'h', 'W/m²K', 'Still air 5–25, moving air 10–200, water 500–10 000'], ['b', 'T∞', '°C', 'Temperature of the fluid']], def: () => ({ t: 3, a: 10, b: 20 }) },
  { name: 'Radiation', col: '#e24d8b', p: [['a', 'ε', '', 'Emissivity 0–1: polished metal 0.03–0.1, oxidised metal 0.6–0.9, paint and skin 0.9+'], ['b', 'T_sur', '°C', 'Temperature of the large surroundings it sees'], ['c', 'h', 'W/m²K', 'Convection to the air at T_sur as well (0 = radiation only)']], def: () => ({ t: 4, a: 0.8, b: 20, c: 0 }) },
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
// air-flow conditions on the box sides (FFI codes 0..5)
const FBC = [
  { name: 'Wall', col: '#9c9c9c', def: () => ({ t: 0, a: 0 }) },
  { name: 'Inflow', col: '#338ced', p: [['a', 'U', 'm/s', 'Uniform speed into the box']], def: () => ({ t: 1, a: 0.05 }) },
  { name: 'Outflow', col: '#e76624', def: () => ({ t: 2, a: 0 }) },
  { name: 'Moving wall', col: '#00a888', p: [['a', 'U', 'm/s', 'Speed of the wall along itself: +x on the bottom and top, +y on the left and right']], def: () => ({ t: 3, a: 0.02 }) },
  { name: 'Slip', col: '#d28e05', def: () => ({ t: 4, a: 0 }) },
  { name: 'Periodic', col: '#e24d8b', p: [['a', 'Δp', 'Pa', 'Pressure drop along the box in this direction (+x for left/right, +y for bottom/top): it drives the flow round. 0 = none']], def: () => ({ t: 5, a: 0 }) },
];
// periodic sides come in pairs (left↔right, bottom↔top): setting one sets its partner, leaving one frees it
function pairPeriodic(k) {
  const s = S.flow.sides, o = k ^ 1;
  if (s[k].t === 5) s[o] = { t: 5, a: s[k].a || 0, T: null }; // the pair shares one pressure drop
  else if (s[o].t === 5) s[o] = { t: 0, a: 0, T: null };
}
const perX = () => S.flow.sides[0].t === 5, perY = () => S.flow.sides[2].t === 5;
// driving force per unit mass from a periodic pair's pressure drop: G = Δp/(ρL), m/s²
const driveG = () => [perX() ? (S.flow.sides[0].a || 0) / (fluidNow().rho * S.W) : 0, perY() ? (S.flow.sides[2].a || 0) / (fluidNow().rho * S.H) : 0];
// speed scale of a pressure-driven flow: the plane Poiseuille peak G·L²/(8ν) across the other direction
const driveSpeed = () => { const [gx, gy] = driveG(), nu = fluidNow().nu; return Math.max(Math.abs(gx) * S.H ** 2, Math.abs(gy) * S.W ** 2) / (8 * nu); };
// a point carried out through a periodic side comes back in on the other
const wrapXY = (x, y) => [perX() ? ((x % S.W) + S.W) % S.W : x, perY() ? ((y % S.H) + S.H) % S.H : y];
const tgOn = () => S.flow.init === 'tg' && S.flow.sides.every(sd => sd.t === 5) && !S.shapes.some(isObstacle);
// box fluids near 300 K: kinematic viscosity, density, thermal diffusivity, heat capacity, conductivity, thermal
// expansion coefficient β (1/K; air: ideal gas, β = 1/T); mu = dynamic viscosity as the table lists it (nu = mu/rho)
const FLUIDS = { air: { name: 'air', nu: 15.89e-6, mu: 184.6e-7, rho: 1.1614, alpha: 22.5e-6, cp: 1007, k: 0.0263, beta: null, src: 'A4' },
  water: { name: 'water', nu: 0.858e-6, mu: 855e-6, rho: 997, alpha: 0.147e-6, cp: 4179, k: 0.613, beta: 2.76e-4, src: 'A6' },
  glycol: { name: 'ethylene glycol', nu: 14.1e-6, mu: 1.57e-2, rho: 1114.4, alpha: 0.0936e-6, cp: 2415, k: 0.252, beta: 0.65e-3, src: 'A5' },
  oil: { name: 'engine oil', nu: 550e-6, mu: 0.486, rho: 884.1, alpha: 0.0859e-6, cp: 1909, k: 0.145, beta: 0.70e-3, src: 'A5' } };
const GRAV = 9.81;
const fmtNu = v => { const e = Math.floor(Math.log10(v)), m = v / 10 ** e; return `${+m.toPrecision(3)}×10${String(e).replace('-', '⁻').replace(/\d/g, d => '⁰¹²³⁴⁵⁶⁷⁸⁹'[d])}`; };
const SIGMA = 5.670374419e-8, KELVIN = 273.15; // Stefan–Boltzmann constant (W/m²K⁴), 0 °C in kelvin
const betaOf = (fl, Tc) => fl.beta ?? 1 / (Tc + 273.15);
const SIDE_NAMES = ['left', 'right', 'bottom', 'top']; // FFI order: XM, XP, YM, YP
const SERIES = ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23']; // dark-mode categorical order
const CHROME = { surface: '#191919', ink: '#efefef', ink2: '#9c9c9c', grid: '#303030', axis: '#474747' };

// ---------------------------------------------------------------- wasm
const wasmBytes = await (await fetch('worldsim_core.wasm')).arrayBuffer();
const W = (await WebAssembly.instantiate(wasmBytes, {})).instance.exports;
const f64 = (ptr, n) => new Float64Array(W.memory.buffer, ptr, n);
const q0 = new URLSearchParams(location.search);
// the Circuits tab (docs/circuit.js) has its own editor and state; the grid physics stay as they were while it is open
let circMode = false;
if (window.WSCircuit) WSCircuit.init(W, { saveHash: () => saveHash() });
// the Coupled tab (docs/coupled.js): the DC current → Joule heat → heat → stress chain, its own page too
let cplMode = false;
const ownPage = () => circMode || cplMode;
if (window.WSCoupled) WSCoupled.init(W, { saveHash: () => saveHash(), MAT });
function withBufs(arrays, fn) { // copy JS arrays into fresh WASM buffers for one call
  const ptrs = arrays.map(a => { const p = W.ws_alloc(a.length); f64(p, a.length).set(a); return p; });
  try { return fn(...ptrs); } finally { ptrs.forEach((p, i) => W.ws_free(p, arrays[i].length)); }
}

// ---------------------------------------------------------------- state
const S = {
  physics: 'heat', W: 0.1, H: 0.1, N: 80, shapes: [], probes: [], lines: [], plot: 'time',
  tool: 'select', snap: true, sel: null, draft: null, running: false, brush: null,
  speed: 10, tol: 1e-3, view: 'field', smooth: false, fit: false, iso: false, hflux: false, kT: false, preset: '',
  solid: { view: 'vm', scale: 0.5, plane: 'stress', gravity: false, thermal: 'none', dT: 100, Tref: 20 },
  flow: null,
  touched: { material: false, edges: false, fluid: false },
};
// side.T: inflow temperature, or a wall's fixed temperature (null = insulated); used when heat is on
const defaultFlow = () => ({ fluid: 'air', view: 'speed', tracers: true, heat: false, buoy: false, sides: [{ t: 1, a: 0.05, T: 20 }, { t: 2, a: 0 }, { t: 4, a: 0 }, { t: 4, a: 0 }] });
S.flow = defaultFlow();
// the physics whose domain is the whole box (its sides carry the conditions; shapes sit inside)
const boxPhys = () => S.physics === 'flow' || S.physics === 'elec' || S.physics === 'mag' || S.physics === 'gw';
const newEdge = () => ({ t: 3, a: 10, b: 20, c: 0, m: { t: 0, a: 0, b: 0 } });
const cloneEdge = e => ({ t: e.t, a: e.a, b: e.b, c: e.c || 0, m: { ...e.m } });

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
    bct: new Float64Array(4 * n), bca: new Float64Array(4 * n), bcb: new Float64Array(4 * n), bcc: new Float64Array(4 * n), kt: new Float64Array(n) };
  for (let c = 0; c < n; c++) {
    if (!A.inside[c]) continue;
    const sh = S.shapes[A.owner[c]], m = MAT[sh.mat];
    H.k[c] = m.k; H.rhoc[c] = m.rho * m.c; H.t0[c] = sh.T0; H.src[c] = sh.q || 0; H.kt[c] = S.kT ? m.bk || 0 : 0;
    for (let d = 0; d < 4; d++) {
      const s = A.fs[4 * c + d]; if (s < 0) continue;
      const e = A.fe[4 * c + d], bc = S.shapes[s].edges[e], sc = Math.min(1, edgeScale(A, s, e)), i = 4 * c + d;
      H.bct[i] = bc.t; H.bca[i] = bc.a; H.bcb[i] = bc.b; H.bcc[i] = bc.c || 0;
      if (bc.t === 4) { H.bca[i] = bc.a * sc; H.bcc[i] = (bc.c || 0) * sc; } // partial edge: scale ε and h with the covered fraction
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
  if (P.n >= 0) for (const [key, len] of [['inside', 1], ['k', 1], ['rhoc', 1], ['src', 1], ['t0', 1], ['field', 1], ['kt', 1], ['bct', 4], ['bca', 4], ['bcb', 4], ['bcc', 4]]) W.ws_free(P[key], len * P.n);
  P = { n };
  for (const key of ['inside', 'k', 'rhoc', 'src', 't0', 'field', 'kt']) P[key] = W.ws_alloc(n);
  for (const key of ['bct', 'bca', 'bcb', 'bcc']) P[key] = W.ws_alloc(4 * n);
}
function makeSim(A, handle, keep) {
  if (!handle) handle = W.ws_sim_new(A.g.nx, A.g.ny, A.g.dx, A.g.dy);
  const H = heatArrays(A);
  buffers(A.n);
  f64(P.inside, A.n).set(A.inside);
  for (const key of ['k', 'rhoc', 'src', 't0', 'kt']) f64(P[key], A.n).set(H[key]);
  W.ws_sim_set_kt(handle, P.kt);
  for (const key of ['bct', 'bca', 'bcb', 'bcc']) f64(P[key], 4 * A.n).set(H[key]);
  A.nb = W.ws_sim_setup(handle, P.inside, P.k, P.rhoc, P.src, P.t0, P.bct, P.bca, P.bcb, P.bcc, keep ? 1 : 0);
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
  if (restarted) { steadied = false; study = null; if (!jobBusy()) $('studyBody').innerHTML = ''; resetHistory(); } else E0 = get(6) - get(7);
  solveSolid(); solveElec(); solveMag(); solveGw();
  if (S.physics === 'flow') setupFlow(keep); else flowDirty = true;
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
  solid = runSolid(cur, field); solidStamp++;
  solid.case = detectSolidCase();
  solid.err = solid.case && solid.case.kind !== 'hint' ? solidError(solid.case, solid) : null;
  solidRange();
}
let srange = [0, 1], dmax = 0, solidStamp = 0;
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

// ---------------------------------------------------------------- air flow
let flow = 0, fA = null, flowDirty = true, FB = { n: -1 }, ffield = new Float64Array(0), fu = null, fv = null;
let frange = [0, 1], flowCase = null, fhist = { t: [], probes: [], wake: [], fd: [], fl: [] }, flowFF = false;
const fluidNow = () => FLUIDS[S.flow.fluid] || FLUIDS.air;
const fget = what => flow ? W.ws_flow_get(flow, what) : 0;
const isObstacle = s => !MAT[s.mat].fluid;
// inflow sides with the developed (parabolic) profile: mean speed a, peak 1.5·a
const profileOf = () => S.flow.sides.map(s => s.t === 1 && s.prof ? 1 : 0);
// a side's temperature for the solver: inflow (default 20 °C), fixed wall, else NaN (insulated / not applicable)
// an open (outflow) side: the temperature of air drawn in through it, i.e. the surroundings (default 20 °C)
const sideTemp = s => s.t === 1 || s.t === 2 ? (Number.isFinite(s.T) ? s.T : 20) : (s.t === 0 || s.t === 3) && Number.isFinite(s.T) ? s.T : NaN;
const setTemps = () => [...S.flow.sides.map(sideTemp).filter(Number.isFinite), ...S.shapes.filter(isObstacle).map(s => s.T0)];
// starting and reference temperature: the inflow's, else the surroundings' (an open side), else the middle of the set
// temperatures, else 20 °C. With open sides the reference must be the surroundings, or still outside air would be buoyant.
function flowT0() {
  const inl = S.flow.sides.find(s => s.t === 1) || S.flow.sides.find(s => s.t === 2); if (inl) return sideTemp(inl);
  const ts = setTemps(); return ts.length ? 0.5 * (Math.max(...ts) + Math.min(...ts)) : 20;
}
// spread of the set temperatures (sides and obstacles): the scale for "how fast is T still changing"
// (also the spread actually present: heat sources warm bodies above every set temperature)
let tObs = 0;
function tempSpan() {
  const ts = [flowT0(), ...setTemps()];
  return Math.max(Math.max(...ts) - Math.min(...ts), tObs, 1e-9);
}
// natural convection (Boussinesq): warm fluid gets an upward force g·β·(T − Tref) per unit mass
const buoyOn = () => !!(S.flow.heat && S.flow.buoy);
function rayleigh() { // Ra = g·β·ΔT·H³/(ν·α), ΔT = spread of the set temperatures, H = box height
  const fl = fluidNow(), ts = setTemps(); if (ts.length < 2) return 0;
  return GRAV * betaOf(fl, flowT0()) * (Math.max(...ts) - Math.min(...ts)) * S.H ** 3 / (fl.nu * fl.alpha);
}
const buoySpeed = () => buoyOn() ? fluidNow().alpha / S.H * Math.sqrt(Math.max(rayleigh(), 1)) : 0; // convective velocity scale α√Ra/H
// Churchill & Bernstein (1977) correlation for the mean Nusselt number of a cylinder in cross-flow
// natural convection from a horizontal cylinder (Churchill & Chu 1975), Ra_D up to 1e12
const churchillChuCyl = (Ra, Pr) => (0.6 + 0.387 * Ra ** (1 / 6) / (1 + (0.559 / Pr) ** (9 / 16)) ** (8 / 27)) ** 2;
const churchillBernstein = (Re, Pr) => 0.3 + 0.62 * Re ** 0.5 * Pr ** (1 / 3) / (1 + (0.4 / Pr) ** (2 / 3)) ** 0.25 * (1 + (Re / 282000) ** (5 / 8)) ** 0.8;
function forcedSpeed() { return Math.max(1e-9, tgOn() ? Math.abs(S.flow.tgA || 0) : 0, driveSpeed(), ...S.flow.sides.map(s => s.t === 1 || s.t === 3 ? Math.abs(s.a) : 0)); }
function driverSpeed() { return Math.max(forcedSpeed(), buoySpeed()); }
// Smooth outlines (cut cells): obstacles keep their true polygon outline instead of a staircase of cells. The solver gets
// a signed distance to the obstacles at the cell corners (negative inside), and forces come from the momentum the fluid
// loses on a ring round each body (core/src/fluid.rs: set_outline, outline_force). Off (staircase) when unticked, and
// when a fluid-material shape is drawn (it would carve the obstacles' cells but not their outline).
const smoothOn = () => S.flow.smooth !== false && !S.shapes.some(sh => !isObstacle(sh));
function outlineSDF(g) {
  const n1 = g.nx + 1, nn = n1 * (g.ny + 1), phi = new Float64Array(nn).fill(Infinity), per = [];
  S.shapes.forEach((sh, s) => {
    if (!isObstacle(sh)) return;
    const p = new Float64Array(nn), P = sh.pts, m = P.length;
    for (let j = 0; j <= g.ny; j++) for (let i = 0; i <= g.nx; i++) {
      const x = i * g.dx, y = j * g.dy, k = j * n1 + i; let d = Infinity;
      for (let e = 0; e < m; e++) d = Math.min(d, segDist(x, y, P[e], P[(e + 1) % m]));
      p[k] = pip(x, y, P) ? -d : d; if (p[k] < phi[k]) phi[k] = p[k];
    }
    per.push({ s, phi: p });
  });
  return per.length ? { phi, per } : null;
}
function setupFlow(keep) {
  const A = cur;
  const same = flow && fA && fA.g.nx === A.g.nx && fA.g.ny === A.g.ny;
  if (!same && flow) { W.ws_flow_free(flow); flow = 0; }
  if (!flow) flow = W.ws_flow_new(A.g.nx, A.g.ny, A.g.dx, A.g.dy);
  W.ws_flow_implicit(flow, q.get('explicit') === '1' ? 0 : 2); // implicit diffusion wherever diffusion would limit the step
  const solid = new Float64Array(A.n);
  for (let c = 0; c < A.n; c++) if (A.inside[c] && isObstacle(S.shapes[A.owner[c]])) solid[c] = 1;
  const st = Float64Array.from(S.flow.sides.map(s => s.t)), sa = Float64Array.from(S.flow.sides.map(s => s.a));
  W.ws_flow_profile(flow, ...profileOf());
  const out = smoothOn() ? outlineSDF(A.g) : null;
  if (out) withBufs([out.phi], pp => W.ws_flow_outline(flow, pp)); else W.ws_flow_outline(flow, 0);
  withBufs([solid, st, sa], (ps, pt, pa) => W.ws_flow_setup(flow, ps, pt, pa, fluidNow().nu, keep && same ? 1 : 0));
  fA = A; fA.solid = solid; fA.out = out; flowDirty = false;
  // conjugate heat: obstacles marked "conducts" carry heat through their material (before the heat setup, which
  // keeps a conducting body's evolving temperature on a live edit)
  setConduction(A, solid);
  // heat carried by the flow: obstacles hold their shape's temperature (conducting ones start at it)
  const body = new Float64Array(A.n);
  for (let c = 0; c < A.n; c++) if (solid[c]) body[c] = S.shapes[A.owner[c]].T0;
  withBufs([Float64Array.from(S.flow.sides.map(sideTemp)), body], (pt, pb) => W.ws_flow_heat(flow, S.flow.heat ? 1 : 0, fluidNow().alpha, pt, pb, flowT0(), keep && same ? 1 : 0));
  W.ws_flow_buoyancy(flow, buoyOn() ? GRAV : 0, betaOf(fluidNow(), flowT0()), flowT0());
  W.ws_flow_force(flow, ...driveG());
  if (!(keep && same) && tgOn()) W.ws_flow_taylor_green(flow, S.flow.tgA);
  flowCase = detectFlowCase();
  if (!(keep && same)) { fhist = { t: [], probes: S.probes.map(() => []), wake: [], fd: [], fl: [] }; initTracers(); flowFF = false; }
  readFlow(); sampleFlow(true);
}
// per cell: k/k_fluid, ρc/(ρc)_fluid and the heat source q'''/(ρc)_fluid. "Fast warm-up" sets the solids' heat
// capacity to the fluid's: the same steady state, reached in fluid time instead of the (often 1000× slower) solid's.
const conducting = sh => isObstacle(sh) && sh.cond;
// "Steady state" with real heat capacities: the run to steady uses the fluid's (same steady state), then switches back
let ffFast = false;
// without buoyancy the temperature doesn't move the fluid: once the velocity is steady, the steady temperature
// is one linear(ised) solve (defect correction, BiCGSTAB) instead of waiting for slow solids to warm up
const directT = () => !!(S.flow.heat && !buoyOn());
const shapeArea = sh => Math.abs(sh.pts.reduce((a, p, k) => { const q = sh.pts[(k + 1) % sh.pts.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
function setConduction(A, solid) {
  const fl = fluidNow(), on = S.flow.heat && S.shapes.some(conducting);
  if (!on) { W.ws_flow_conduction(flow, 0, 0, 0); return; }
  const kr = new Float64Array(A.n).fill(NaN), cr = new Float64Array(A.n).fill(1), src = new Float64Array(A.n), rcf = fl.rho * fl.cp;
  for (let c = 0; c < A.n; c++) {
    if (!solid[c]) continue;
    const sh = S.shapes[A.owner[c]], m = MAT[sh.mat]; if (!sh.cond) continue;
    kr[c] = m.k / fl.k; cr[c] = S.flow.fast !== false || ffFast ? 1 : m.rho * m.c / rcf; src[c] = (sh.q || 0) / rcf;
  }
  withBufs([kr, cr, src], (pk, pc, ps) => W.ws_flow_conduction(flow, pk, pc, ps));
}
function flowBufs(A) {
  const nu = (A.g.nx + 1) * A.g.ny, nv = A.g.nx * (A.g.ny + 1);
  if (FB.n === A.n && FB.nu === nu) return;
  if (FB.n >= 0) { W.ws_free(FB.pc, FB.n); W.ws_free(FB.pu, FB.nu); W.ws_free(FB.pv, FB.nv); }
  FB = { n: A.n, nu, nv, pc: W.ws_alloc(A.n), pu: W.ws_alloc(nu), pv: W.ws_alloc(nv) };
}
function readFlow() {
  if (!flow) return;
  flowBufs(fA);
  const code = { u: 0, v: 1, p: 2, vort: 3, speed: 4, temp: 7 }[S.flow.view];
  W.ws_flow_field(flow, code, FB.pc); ffield = Float64Array.from(f64(FB.pc, fA.n));
  if (code === 2) { const rho = fluidNow().rho; for (let c = 0; c < ffield.length; c++) ffield[c] *= rho; }
  W.ws_flow_field(flow, 5, FB.pu); fu = Float64Array.from(f64(FB.pu, FB.nu));
  W.ws_flow_field(flow, 6, FB.pv); fv = Float64Array.from(f64(FB.pv, FB.nv));
  tObs = 0;
  if (S.flow.heat) { let T = ffield; if (code !== 7) { W.ws_flow_field(flow, 7, FB.pc); T = f64(FB.pc, fA.n); }
    let lo = Infinity, hi = -Infinity; for (let c = 0; c < fA.n; c++) if (Number.isFinite(T[c])) { lo = Math.min(lo, T[c]); hi = Math.max(hi, T[c]); } if (hi > lo) tObs = hi - lo; }
  flowRange();
}
function percentileAbs(a, q) {
  const v = []; const step = Math.max(1, Math.floor(a.length / 4000));
  for (let i = 0; i < a.length; i += step) if (Number.isFinite(a[i])) v.push(Math.abs(a[i]));
  if (!v.length) return 0; v.sort((x, y) => x - y); return v[Math.min(v.length - 1, Math.floor(q * v.length))];
}
function flowRange() {
  if (S.flow.view === 'temp') {
    let lo = Infinity, hi = -Infinity; for (const x of ffield) if (Number.isFinite(x)) { if (x < lo) lo = x; if (x > hi) hi = x; }
    if (!(hi > lo + 1e-9)) { const m = Number.isFinite(lo) ? lo : 20; lo = m - 0.5; hi = m + 0.5; }
    frange = [lo, hi];
  } else if (S.flow.view === 'speed') frange = [0, Math.max(percentileAbs(ffield, 1), driverSpeed() * 1e-3, 1e-12)];
  else { const m = Math.max(percentileAbs(ffield, S.flow.view === 'vort' ? 0.98 : 0.995), 1e-12); frange = [-m, m]; }
}
// velocity at a point, bilinear on the staggered faces
const velAt = (x, y) => velAtG(fA.g, fu, fv, x, y);
function velAtG({ nx, ny, dx, dy }, fu, fv, x, y) {
  const bil = (arr, w, fx, fy, imax, jmax) => {
    const i = Math.max(0, Math.min(imax - 1, Math.floor(fx))), j = Math.max(0, Math.min(jmax - 1, Math.floor(fy)));
    const a = Math.max(0, Math.min(1, fx - i)), b = Math.max(0, Math.min(1, fy - j));
    return (1 - a) * (1 - b) * arr[j * w + i] + a * (1 - b) * arr[j * w + i + 1] + (1 - a) * b * arr[(j + 1) * w + i] + a * b * arr[(j + 1) * w + i + 1];
  };
  return [bil(fu, nx + 1, x / dx, y / dy - 0.5, nx, ny - 1), bil(fv, nx, x / dx - 0.5, y / dy, nx - 1, ny)];
}
const fluidAt = (x, y) => x > 0 && y > 0 && x < S.W && y < S.H && !fA.solid[cellAt(fA, x, y)];
// tracer particles
const NTR = 1600, TR_LIFE = 5;
let tr = null;
function spawn(k) {
  for (let n = 0; n < 30; n++) {
    const x = Math.random() * S.W, y = Math.random() * S.H;
    if (fluidAt(x, y)) { tr.x[k] = tr.px[k] = x; tr.y[k] = tr.py[k] = y; tr.age[k] = 0; return; }
  }
  tr.x[k] = tr.px[k] = -1;
}
function initTracers() {
  tr = { x: new Float64Array(NTR), y: new Float64Array(NTR), px: new Float64Array(NTR), py: new Float64Array(NTR), age: new Float64Array(NTR) };
  for (let k = 0; k < NTR; k++) { spawn(k); tr.age[k] = Math.random() * TR_LIFE; }
}
function moveTracers(dtSim, dtReal) {
  if (!tr || !fu) return;
  const um = Math.max(fget(7), 1e-12), h = Math.min(fA.g.dx, fA.g.dy);
  const n = Math.min(6, Math.max(1, Math.ceil(dtSim * um / h)));
  const d = dtSim / n;
  for (let k = 0; k < NTR; k++) {
    let x = tr.x[k], y = tr.y[k];
    tr.px[k] = x; tr.py[k] = y; tr.age[k] += dtReal;
    if (x < 0 || tr.age[k] > TR_LIFE) { spawn(k); continue; }
    for (let s = 0; s < n; s++) { const [u1, v1] = velAt(x, y), [u2, v2] = velAt(x + 0.5 * d * u1, y + 0.5 * d * v1); x += d * u2; y += d * v2; [x, y] = wrapXY(x, y); }
    if (!fluidAt(x, y)) { spawn(k); continue; }
    if (Math.abs(x - tr.px[k]) > S.W / 2 || Math.abs(y - tr.py[k]) > S.H / 2) { tr.px[k] = x; tr.py[k] = y; } // wrapped: no streak across the box
    tr.x[k] = x; tr.y[k] = y;
  }
}
function advanceFlow(dtReal) {
  if (!flow) return;
  if (ffFast && !flowFF) { ffFast = false; setConduction(fA, fA.solid); }
  const t = fget(0), s0 = fget(2), t0 = performance.now();
  const target = flowFF ? t + 1e9 : t + S.speed * dtReal;
  const st = W.ws_flow_advance(flow, target, Math.max(1, Math.floor(35 / msPerFlowStep)));
  const ms = performance.now() - t0, n = fget(2) - s0;
  if (n > 0) msPerFlowStep = 0.7 * msPerFlowStep + 0.3 * ms / n;
  lagging = st === 2; achieved = dtReal > 0 ? (fget(0) - t) / dtReal : 0;
  if (st === 0) { S.running = false; flowFF = false; setPlay(); flash('The flow solver became unstable and stopped.'); }
  readFlow(); moveTracers(fget(0) - t, dtReal); sampleFlow();
  if (flowFF) {
    // speed scale: the flow's, or for still fluid (pure conduction) the diffusion speed α/L
    const L = Math.max(S.W, S.H), U = Math.max(driverSpeed(), S.flow.heat ? fluidNow().alpha / L : 0);
    if (directT() && fget(6) * L / (U * U) < 1e-5) { // velocity settled: solve the temperature for it at once
      flowFF = false; S.running = false; setPlay();
      const it = W.ws_flow_steady_temp(flow); readFlow(); sampleFlow(true);
      flash(it < 0 ? 'The direct temperature solve did not converge: press Run to keep stepping instead.' : `Steady state: velocity settled, then temperature solved directly (${it} iteration${it === 1 ? '' : 's'}, heat capacities don't matter).`);
    }
    else if (fget(6) * L / (U * U) < 1e-5 && (!S.flow.heat || fget(10) * L / U / tempSpan() < 1e-5)) { flowFF = false; S.running = false; setPlay(); flash('Steady state: the flow no longer changes.'); }
    else if (fget(0) > Math.max(300 * L / U, buoyOn() ? 1.5 * S.H * S.H / fluidNow().alpha : 0)) { flowFF = false; S.running = false; setPlay(); flash('No steady state: this flow keeps changing (it is unsteady).'); }
  }
}
let msPerFlowStep = 2;
function sampleFlow(force) {
  const t = fget(0);
  if (!force && fhist.t.length && t === fhist.t[fhist.t.length - 1]) return;
  fhist.t.push(t);
  S.probes.forEach((p, k) => { const [u, v] = fluidAt(p.x, p.y) ? velAt(p.x, p.y) : [NaN, NaN]; (fhist.probes[k] ||= []).push(Math.hypot(u, v)); });
  { const fl = fluidNow(), [qw, qi, qo] = [12, 13, 14].map(fget); (fhist.carry ||= []).push(flowCase && flowCase.kind === 'balance' ? (qo - qi - qw) * fl.rho * fl.cp
    : flowCase && flowCase.kind === 'cylfree' ? fget(11) / (Math.PI * fl.alpha * flowCase.dT)
    : flowCase && flowCase.kind === 'tg' && fu ? fu.reduce((m, x) => Math.max(m, Math.abs(x)), 0) : NaN); }
  if (flowCase && flowCase.kind === 'cylinder') { const [, v] = velAt(Math.min(S.W * 0.999, flowCase.cx + 2 * flowCase.D), flowCase.cy); fhist.wake.push(v); } else fhist.wake.push(NaN);
  // drag and lift on each body (N per metre of depth), and the probes' other quantities for plots and CSV
  const fs = bodyForces() || [];
  fs.forEach((b, k) => { const n = fhist.t.length - 1; ((fhist.fd[k] ||= []))[n] = b.drag; ((fhist.fl[k] ||= []))[n] = b.lift; });
  (fhist.pq ||= []);
  if (S.probes.length) {
    const rho = fluidNow().rho, P = flowCells(2), T = S.flow.heat ? flowCells(7) : null, n = fhist.t.length - 1;
    S.probes.forEach((p, k) => { const ok = fluidAt(p.x, p.y), [u, v] = ok ? velAt(p.x, p.y) : [NaN, NaN], o = (fhist.pq[k] ||= { u: [], v: [], p: [], T: [] });
      o.u[n] = u; o.v[n] = v; o.p[n] = ok ? interpCells(fA, P, p.x, p.y, c => !fA.solid[c]) * rho : NaN; o.T[n] = T ? interpCells(fA, T, p.x, p.y, c => Number.isFinite(T[c])) : NaN; });
  }
  if (fhist.t.length > 6000) { const keep = (_, i) => i % 2 === 0 || i === fhist.t.length - 1; fhist.t = fhist.t.filter(keep); fhist.wake = fhist.wake.filter(keep); fhist.carry = (fhist.carry || []).filter(keep); fhist.probes = fhist.probes.map(a => a.filter(keep));
    fhist.fd = fhist.fd.map(a => a.filter(keep)); fhist.fl = fhist.fl.map(a => a.filter(keep)); fhist.pq = fhist.pq.map(o => o && { u: o.u.filter(keep), v: o.v.filter(keep), p: o.p.filter(keep), T: o.T.filter(keep) }); }
}
// ---------------------------------------------------------------- forces on bodies (drag and lift)
// The solver hands back the momentum each obstacle takes from the fluid per second (pressure on its faces plus the
// advective and viscous fluxes into it): the force per metre of depth. With smooth outlines it is read off a ring round
// the body (the momentum the fluid loses there; NaN when the body is too close to a side or another body for the ring). Drag is along the flow (from the inflow side,
// else along a periodic pair's push), lift across it (+90° from the flow). Coefficients c = 2F/(ρU²D) with U the
// mean inflow speed and D the body's size across the flow (validated: Schäfer–Turek, core/tests/forces.rs).
let forceMasks = null;
function obstacleMasks() {
  if (forceMasks && forceMasks.solid === fA.solid) return forceMasks.list;
  const list = [];
  S.shapes.forEach((sh, s) => { if (!isObstacle(sh)) return; const m = new Float64Array(fA.n); let any = 0;
    for (let c = 0; c < fA.n; c++) if (fA.solid[c] && fA.owner[c] === s) { m[c] = 1; any++; }
    if (any) list.push({ s, m }); });
  forceMasks = { solid: fA.solid, list }; return list;
}
function flowDir() {
  const k = S.flow.sides.findIndex(sd => sd.t === 1);
  if (k >= 0) return [[1, 0], [-1, 0], [0, 1], [0, -1]][k];
  const [gx, gy] = driveG(), g = Math.hypot(gx, gy); return g > 0 ? [gx / g, gy / g] : [1, 0];
}
// reference speed for coefficients: the mean inflow speed, else the flow's driving speed
const forceU = () => { const k = S.flow.sides.findIndex(sd => sd.t === 1); return k >= 0 ? Math.abs(S.flow.sides[k].a) : forcedSpeed(); };
// size of a shape across the flow (projected width seen by the oncoming flow)
function crossSize(sh) { const [dx, dy] = flowDir(), d = sh.pts.map(([x, y]) => -dy * x + dx * y); return Math.max(...d) - Math.min(...d); }
function bodyForces() {
  if (!flow || !fA || !fA.solid) return null;
  const list = obstacleMasks(); if (!list.length) return [];
  const rho = fluidNow().rho, [ex, ey] = flowDir(), U = forceU(), out = W.ws_alloc(2), res = [];
  try {
    for (const { s, m } of list) {
      const pb = fA.out && fA.out.per.find(o => o.s === s);
      if (pb) withBufs([pb.phi], pp => W.ws_flow_outline_force(flow, pp, out)); else withBufs([m], pm => W.ws_flow_body_force(flow, pm, out));
      const [fx, fy] = f64(out, 2), Fx = fx * rho, Fy = fy * rho, D = crossSize(S.shapes[s]), q = 0.5 * rho * U * U * D;
      const drag = Fx * ex + Fy * ey, lift = -Fx * ey + Fy * ex;
      res.push({ s, fx: Fx, fy: Fy, drag, lift, D, U, cd: q > 0 ? drag / q : NaN, cl: q > 0 ? lift / q : NaN });
    }
  } finally { W.ws_free(out, 2); }
  return res;
}
// a copy of a cell field of the live flow (2 kinematic pressure, 7 temperature, …)
function flowCells(what) { flowBufs(fA); W.ws_flow_field(flow, what, FB.pc); return Float64Array.from(f64(FB.pc, fA.n)); }
function detectFlowCase() {
  const obst = S.shapes.filter(isObstacle), [L, R, B, T] = S.flow.sides, nu = fluidNow().nu;
  const square = Math.abs(S.W - S.H) < 1e-9 * S.W;
  // Plane Couette flow: periodic in x, no-slip lower wall and upper wall moving in x.
  if (!obst.length && L.t === 5 && R.t === 5 && B.t === 0 && T.t === 3 && T.a !== 0 && !buoyOn() && !S.flow.heat) {
    return { kind: 'couette', badge: 'exact', U: T.a, name: 'Plane Couette flow (exact linear profile)',
      formula: 'steady Navier–Stokes solution between parallel plates: u(y) = U·y/H, v = 0; viscosity sets the transient time, not the steady profile' };
  }
  // channel driven by a pressure drop: periodic left↔right between two still walls (start-up and steady: exact)
  if (!obst.length && L.t === 5 && B.t === 0 && T.t === 0 && !buoyOn()) {
    const fl = fluidNow(), Ure = 100 * nu / S.H; // Re = U_max·H/ν = 100
    if (!L.a) return { kind: 'hint', name: 'Channel that repeats left to right', text: 'Nothing drives the flow round. Give the periodic sides a pressure drop Δp: the fluid starts from rest and settles into the Poiseuille parabola, with an exact solution for every moment in between.',
      fix: () => { const dp = +(fl.rho * S.W * 8 * nu * Ure / S.H ** 2).toPrecision(3); S.flow.sides[0].a = S.flow.sides[1].a = dp; setupFlow(false); renderAll(); saveHash(); }, fixLabel: 'Set Δp for Re = 100' };
    const G = L.a / (fl.rho * S.W), Um = G * S.H ** 2 / (8 * nu);
    return { kind: 'pchannel', badge: 'exact', G, Um, Re: Math.abs(Um) * S.H / nu, tau: S.H ** 2 / (Math.PI ** 2 * nu), name: 'Channel driven by a pressure drop (Re = U_max·H/ν)',
      formula: 'from rest: u = Σ_{n odd} 4GH²/(νn³π³)·sin(nπy/H)·(1 − e^(−νn²π²t/H²)), G = Δp/(ρW); steady: the Poiseuille parabola u = G·y(H − y)/(2ν)' };
  }
  // Taylor–Green vortices: an empty box periodic both ways, started from the exact field
  if (!obst.length && [L, R, B, T].every(sd => sd.t === 5)) {
    const start = () => { S.flow.init = 'tg'; S.flow.tgA = S.flow.tgA || +(100 * nu / S.W).toPrecision(3); setupFlow(false); renderAll(); saveHash(); };
    if (!tgOn()) return { kind: 'hint', name: 'Box periodic both ways', text: 'Nothing drives this flow. Start the Taylor–Green vortices: a grid of counter-rotating eddies that decays by viscosity, with an exact solution to compare against.', fix: start, fixLabel: 'Start Taylor–Green vortices' };
    const a = 2 * Math.PI / S.W, b = 2 * Math.PI / S.H, A = S.flow.tgA;
    return { kind: 'tg', badge: 'exact', A, Re: Math.abs(A) * S.W / nu, rate: nu * (a * a + b * b), name: `Taylor–Green vortices at Re = A·W/ν = ${(Math.abs(A) * S.W / nu).toPrecision(3)}`,
      formula: 'exact Navier–Stokes solution: u = A sin(2πx/W) cos(2πy/H), v = −A(H/W) cos(2πx/W) sin(2πy/H), both × e^(−ν(a² + b²)t): advection and pressure balance exactly, so viscosity alone decays the eddies' };
  }
  // natural convection in a square box: one side wall hot, the other cold, top and bottom insulated
  if (!obst.length && square && S.flow.heat && [L, R, B, T].every(s => s.t === 0) && Number.isFinite(L.T) && Number.isFinite(R.T) && L.T !== R.T && !Number.isFinite(B.T) && !Number.isFinite(T.T)) {
    const Ra = rayleigh(), k = Math.min(6, Math.max(3, Math.round(Math.log10(Math.max(Ra, 1)))));
    const fixRa = ra => () => { const fl = fluidNow(), Tm = 0.5 * (L.T + R.T), s = Math.sign(L.T - R.T);
      const dT = ra * fl.nu * fl.alpha / (GRAV * betaOf(fl, Tm) * S.H ** 3);
      L.T = Tm + s * dT / 2; R.T = Tm - s * dT / 2; S.flow.buoy = true; setupFlow(false); renderAll(); saveHash(); };
    if (!S.flow.buoy) return { kind: 'hint', name: 'Box heated from the side', text: 'Without buoyancy the fluid stays still and heat only conducts across (Nu = 1). Turn on buoyancy to let warm fluid rise: then it compares with the de Vahl Davis benchmark.', fix: fixRa(10 ** k), fixLabel: 'Turn on buoyancy' };
    if (Math.abs(Ra / 10 ** k - 1) <= 0.02) return { kind: 'heatcavity', badge: 'ref', Ra, k, hot: L.T > R.T ? 0 : 1, dT: Math.abs(L.T - R.T), name: `Natural convection in a heated box at Ra = 10${'³⁴⁵⁶'[k - 3]} vs de Vahl Davis (1983)`,
      formula: 'benchmark mean Nusselt number of the hot wall, Nu = h·H/k, and the peak velocities on the centrelines (Pr = 0.71; fine-grid solution); compare once steady' };
    const kk = Math.min(5, k);
    return { kind: 'hint', Ra, name: 'Box heated from the side', text: `Benchmark data exist for Ra = 10³, 10⁴, 10⁵ and 10⁶. Now Ra = gβΔT·H³/(να) = ${Ra.toPrecision(3)}: set the temperature difference to ${(10 ** kk * fluidNow().nu * fluidNow().alpha / (GRAV * betaOf(fluidNow(), 0.5 * (L.T + R.T)) * S.H ** 3)).toPrecision(3)} K for Ra = 10${'³⁴⁵'[kk - 3]}.`, fix: fixRa(10 ** kk) };
  }
  // a hot (or cold) cylinder in still air: one round obstacle holding its temperature, every side open
  if (obst.length === 1 && S.flow.heat && !obst[0].cond && [L, R, B, T].every(s => s.t === 2)) {
    const p = obst[0].pts, cx = p.reduce((s, q) => s + q[0], 0) / p.length, cy = p.reduce((s, q) => s + q[1], 0) / p.length;
    const r = p.map(q => Math.hypot(q[0] - cx, q[1] - cy)), rm = r.reduce((a, b) => a + b, 0) / r.length, amb = sideTemp(L);
    if (p.length >= 16 && r.every(x => Math.abs(x / rm - 1) < 0.03) && [R, B, T].every(s => sideTemp(s) === amb) && obst[0].T0 !== amb) {
      const fl = fluidNow(), D = 2 * rm, dT = Math.abs(obst[0].T0 - amb), name = `${obst[0].T0 > amb ? 'Hot' : 'Cold'} pipe in still ${fl.name}`;
      if (!S.flow.buoy) return { kind: 'hint', name, text: 'Without buoyancy the air stays still and heat only conducts away. Turn on buoyancy: a plume rises from the pipe (or sinks, if it is cold), and its heat loss compares with the Churchill–Chu correlation.', fix: () => { S.flow.buoy = true; setupFlow(false); renderAll(); saveHash(); }, fixLabel: 'Turn on buoyancy' };
      const Ra = GRAV * betaOf(fl, flowT0()) * dT * D ** 3 / (fl.nu * fl.alpha), Pr = fl.nu / fl.alpha;
      return { kind: 'cylfree', badge: 'ref', Ra, Pr, D, dT, cx, cy, ref: churchillChuCyl(Ra, Pr), name,
        formula: `mean Nusselt number Nu = h·D/k vs the Churchill–Chu correlation Nu = {0.60 + 0.387·Ra^(1/6)/[1 + (0.559/Pr)^(9/16)]^(8/27)}² = ${churchillChuCyl(Ra, Pr).toFixed(2)} (experiments on long cylinders in open air, scatter ±10–20%: information, not an exact check)` };
    }
  }
  // layered wall: still fluid and conducting slabs (full-height rectangles) between a hot and a cold side wall
  const rect = sh => { const xs = sh.pts.map(p => p[0]), ys = sh.pts.map(p => p[1]); const b = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    return sh.pts.length === 4 && sh.pts.every(([x, y]) => (Math.abs(x - b[0]) < 1e-12 || Math.abs(x - b[1]) < 1e-12) && (Math.abs(y - b[2]) < 1e-12 || Math.abs(y - b[3]) < 1e-12)) ? b : null; };
  if (obst.length && S.flow.heat && !buoyOn() && [L, R, B, T].every(s => s.t === 0) && Number.isFinite(L.T) && Number.isFinite(R.T) && L.T !== R.T && !Number.isFinite(B.T) && !Number.isFinite(T.T)
    && obst.every(sh => sh.cond && !sh.q) && obst.map(rect).every(b => b && b[2] <= 1e-9 * S.H && b[3] >= S.H * (1 - 1e-9))) {
    const fl = fluidNow(), slabs = obst.map(sh => { const b = rect(sh); return { x0: Math.max(0, b[0]), x1: Math.min(S.W, b[1]), k: MAT[sh.mat].k, name: MAT[sh.mat].name }; }).sort((a, b) => a.x0 - b.x0);
    if (slabs.every((sl, i) => i === 0 || sl.x0 >= slabs[i - 1].x1 - 1e-12)) {
      // layers across the box: fluid gaps between the slabs
      const layers = []; let x = 0;
      for (const sl of slabs) { if (sl.x0 > x + 1e-12) layers.push({ x0: x, x1: sl.x0, k: fl.k, name: fl.name }); layers.push(sl); x = sl.x1; }
      if (x < S.W - 1e-12) layers.push({ x0: x, x1: S.W, k: fl.k, name: fl.name });
      const Rt = layers.reduce((r, l) => r + (l.x1 - l.x0) / l.k, 0);
      return { kind: 'layers', badge: 'exact', layers, Rt, TL: L.T, TR: R.T, name: `Heat through a layered wall: ${layers.map(l => l.name).join(' | ')}`,
        formula: 'steady conduction through layers in series: the same heat flux q crosses every layer, q = ΔT/Σ(Lᵢ/kᵢ), and the temperature falls linearly in each layer by q·Lᵢ/kᵢ' };
    }
  }
  // a hot (or cold) vertical plate in open air: the left or right side a wall at a fixed temperature, the other three open
  const plate = [0, 1].find(k => { const o = [L, R, B, T].filter((_, m) => m !== k); return S.flow.sides[k].t === 0 && Number.isFinite(S.flow.sides[k].T) && o.every(s => s.t === 2); });
  if (!obst.length && S.flow.heat && plate !== undefined) {
    const amb = sideTemp(S.flow.sides[plate ^ 1]), Tw = S.flow.sides[plate].T, fl = fluidNow();
    if ([B, T].every(s => sideTemp(s) === amb) && Tw !== amb) {
      const name = `${Tw > amb ? 'Hot' : 'Cold'} vertical plate in open ${fl.name}`;
      if (!S.flow.buoy) return { kind: 'hint', name, text: 'Without buoyancy nothing moves the air and heat only conducts away. Turn on buoyancy: the air next to the plate rises (or sinks) in a thin boundary layer that compares with the similarity solution.', fix: () => { S.flow.buoy = true; setupFlow(false); renderAll(); saveHash(); }, fixLabel: 'Turn on buoyancy' };
      const dT = Math.abs(Tw - amb), Pr = fl.nu / fl.alpha, GrH = GRAV * betaOf(fl, flowT0()) * dT * S.H ** 3 / fl.nu ** 2;
      if (GrH * Pr < 1e9) return { kind: 'plate', badge: 'exact', plate, dT, Pr, GrH, gPr: 0.75 * Math.sqrt(Pr) / (0.609 + 1.221 * Math.sqrt(Pr) + 1.238 * Pr) ** 0.25, down: Tw < amb, name,
        formula: 'laminar boundary layer on an isothermal vertical plate (similarity solution, Ostrach 1953): Nu_x = h·x/k = (Gr_x/4)^¼·g(Pr), g(Pr) = 0.75√Pr/(0.609 + 1.221√Pr + 1.238Pr)^¼ (LeFevre), x from the leading edge' };
      return { kind: 'hint', name, text: `Ra = Gr·Pr = ${(GrH * Pr).toPrecision(3)} along the plate: above about 10⁹ the boundary layer turns turbulent and the laminar solution no longer applies. Use a shorter plate or a smaller temperature difference.` };
    }
  }
  if (!obst.length && square && L.t === 0 && R.t === 0 && B.t === 0 && T.t === 3 && T.a !== 0) {
    const Re = Math.abs(T.a) * S.W / nu, U100 = 100 * nu / S.W;
    if (Math.abs(Re / 100 - 1) <= 0.02) return { kind: 'cavity', badge: 'ref', Re, U: T.a, name: 'Lid-driven cavity at Re = 100 vs Ghia, Ghia & Shin (1982)', formula: 'benchmark centreline velocities (fine-grid multigrid solution); compare once the flow is steady' };
    return { kind: 'hint', Re, name: 'Lid-driven cavity', text: `Benchmark data exist for Re = 100. Now Re = ${Re.toPrecision(3)}: set the lid speed to ${fmtSpeed(U100)} to compare.`, fix: () => { S.flow.sides[3].a = Math.sign(T.a) * U100; setupFlow(false); renderAll(); saveHash(); } };
  }
  if (!obst.length && L.t === 1 && L.a > 0 && R.t === 2 && B.t === 0 && T.t === 0) {
    const Re = L.a * S.H / nu, Le = 0.05 * Re * S.H;
    if (S.flow.heat && !buoyOn() && Number.isFinite(B.T) && B.T === T.T && Math.abs(B.T - sideTemp(L)) > 1e-9) {
      const Pe = L.a * 2 * S.H / fluidNow().alpha, Lt = 0.0115 * Pe * 2 * S.H; // thermal entrance (Shah & London)
      return { kind: 'heatchannel', badge: 'exact', Re, U: L.a, Le, Lt, Pe, Tw: B.T, Tin: sideTemp(L), name: 'Heated channel: the developed Nusselt number',
        formula: 'both walls at one temperature, flow and temperature profile fully developed: Nu = h·2H/k = 7.541 (Shah & London 1978)' };
    }
    return { kind: 'channel', badge: 'exact', Re, U: L.a, Le, name: 'Channel flow: the plane Poiseuille profile', formula: 'fully developed: u = 6U·(y/H)(1 − y/H); compared one channel height before the outlet' };
  }
  if (obst.length === 1 && L.t === 1 && L.a > 0 && R.t === 2 && (B.t === 0 || B.t === 4) && (T.t === 0 || T.t === 4)) {
    const p = obst[0].pts, cx = p.reduce((s, q) => s + q[0], 0) / p.length, cy = p.reduce((s, q) => s + q[1], 0) / p.length;
    const r = p.map(q => Math.hypot(q[0] - cx, q[1] - cy)), rm = r.reduce((a, b) => a + b, 0) / r.length;
    if (p.length >= 16 && r.every(x => Math.abs(x / rm - 1) < 0.03)) {
      const D = 2 * rm, Re = L.a * D / nu;
      // Schäfer & Turek (1996) benchmark 2D-2: D at (2D, 2D) in a channel 4.1 D high with no-slip walls, developed inflow, Re = ŪD/ν = 100
      const turek = L.prof && B.t === 0 && T.t === 0 && Math.abs(S.H / D - 4.1) < 0.05 && Math.abs(cx / D - 2) < 0.05 && Math.abs(cy / D - 2) < 0.05 && S.W / D >= 15;
      if (turek) {
        // two benchmarks on this geometry: 2D-1 (Re 20, steady) and 2D-2 (Re 100, periodic); the hint goes to the nearer
        if (Math.abs(Re / 20 - 1) <= 0.02) return { kind: 'turek1', badge: 'ref', Re, U: L.a, D, cx, cy, cd: [5.57, 5.59], cl: [0.0104, 0.0110], name: 'Cylinder in a channel vs the Schäfer–Turek benchmark (2D-1, steady)',
          formula: 'drag and lift coefficients of the steady flow, c_D = 2F_D/(ρŪ²D) and c_L = 2F_L/(ρŪ²D) (Ū = mean inflow speed, developed inflow, no-slip walls 4.1 D apart, Re = 20), vs the benchmark ranges c_D 5.57–5.59 and c_L 0.0104–0.0110 (Schäfer & Turek 1996: the best solutions of the groups taking part)' };
        const near = Math.abs(Math.log(Re / 20)) < Math.abs(Math.log(Re / 100)) ? 20 : 100, Ure = near * nu / D;
        if (Math.abs(Re / 100 - 1) > 0.02) return { kind: 'hint', Re, name: 'Cylinder in a channel (Schäfer–Turek geometry)', text: `The benchmarks are at Re = ŪD/ν = 20 (steady: drag and lift) and 100 (vortex shedding: Strouhal number, peak drag and lift), Ū the mean inflow speed. Now Re = ${Re.toPrecision(3)}: set the inflow to ${fmtSpeed(Ure)}.`, fix: () => { S.flow.sides[0].a = Ure; setupFlow(false); renderAll(); saveHash(); }, fixLabel: `Set Re = ${near}` };
        return { kind: 'cylinder', turek: true, badge: 'ref', Re, U: L.a, D, cx, cy, St: 0.3, stLo: 0.295, stHi: 0.305, cdMax: [3.22, 3.24], clMax: [0.99, 1.01], name: 'Cylinder in a channel vs the Schäfer–Turek benchmark (2D-2)',
          formula: 'Strouhal number St = fD/Ū (Ū = mean inflow speed, developed inflow, no-slip walls 4.1 D apart, Re = 100) vs the benchmark range 0.2950–0.3050; also the peak drag and lift coefficients c_D,max 3.22–3.24 and c_L,max 0.99–1.01, c = 2F/(ρŪ²D) (Schäfer & Turek 1996: the best solutions of the groups taking part)' };
      }
      if (Re >= 47 && Re <= 180) return { kind: 'cylinder', badge: 'ref', Re, U: L.a, D, cx, cy, St: W.ws_strouhal(Re), name: 'Vortex street behind a cylinder', formula: `Strouhal number St = fD/U vs St = 0.2731 − 1.1129/√Re + 0.4821/Re (Williamson & Brown 1998, an unconfined cylinder) = ${W.ws_strouhal(Re).toFixed(3)}. Side walls raise St: in this example (blockage D/H = 0.1, slip walls) the grid study converges to 0.180, 8% above the unconfined fit, so this is information; "Cylinder in a channel" compares with a confined benchmark` };
      return { kind: 'hint', Re, name: 'Cylinder in a stream', text: `Vortex shedding starts near Re = 47; the reference covers 47–180. Now Re = UD/ν = ${Re.toPrecision(3)}.` };
    }
  }
  // bodies releasing heat into the flow: everything released must leave (energy balance, exact once steady)
  if (S.flow.heat && obst.some(sh => sh.cond && sh.q)) return { kind: 'balance', badge: 'exact', name: 'Heat released in the bodies = heat carried away',
    formula: 'energy conservation: at steady state the heat released inside the conducting bodies equals what leaves with the outflow minus what comes in, plus what the walls take' };
  return null;
}
// comparison for the detected flow case
function flowCheck() {
  const cs = flowCase; if (!cs || !fu || fget(0) <= 0) return null;
  const { nx, ny, dx, dy } = fA.g;
  if (cs.kind === 'couette') {
    let e = 0; const sim = [];
    for (let j = 0; j < ny; j++) {
      const y = (j + 0.5) * dy, ex = cs.U * y / S.H;
      for (let i = 0; i <= nx; i++) e = Math.max(e, Math.abs(fu[j * (nx + 1) + i] - ex));
      sim.push([y / S.H, fu[j * (nx + 1)] / cs.U]);
    }
    return { main: e / Math.abs(cs.U), label: 'max velocity error / plate speed', extra: `steady linear profile u/U = y/H; ${nx}×${ny} cells.`,
      chart: { xlabel: 'y/H', ylabel: 'u/U', series: [{ name: 'exact', color: SERIES[1], pts: [[0, 0], [1, 1]] }, { name: 'sim', color: SERIES[0], pts: sim, dots: true }] } };
  }
  if (cs.kind === 'pchannel') {
    const t = fget(0), H = S.H, nu = fluidNow().nu;
    const exact = y => { let u = 0; for (let n = 1; n < 400; n += 2) u += 4 * cs.G * H * H / (nu * n ** 3 * Math.PI ** 3) * Math.sin(n * Math.PI * y / H) * (1 - Math.exp(-nu * n * n * Math.PI * Math.PI * t / (H * H))); return u; };
    let e = 0; const sim = [];
    for (let j = 0; j < ny; j++) { const ex = exact((j + 0.5) * dy); for (let i = 0; i <= nx; i++) e = Math.max(e, Math.abs(fu[j * (nx + 1) + i] - ex)); sim.push([(j + 0.5) / ny, fu[j * (nx + 1)] / cs.Um]); }
    const ex = Array.from({ length: 41 }, (_, k) => [k / 40, exact(k / 40 * H) / cs.Um]);
    const frac = 1 - Math.exp(-t / cs.tau), q = fu.reduce((s, v, k) => s + (k % (nx + 1) === 0 ? v * dy : 0), 0);
    const notes = [`t = ${fmtTime(t)}: ${frac < 0.999 ? `starting up, the slowest part ${(100 * frac).toFixed(1)}% of the way (time scale H²/(π²ν) = ${fmtTime(cs.tau)})` : 'steady'}`,
      `flow rate ${fmtE(q)} m²/s (steady exact GH³/(12ν) = ${fmtE(cs.G * H ** 3 / (12 * nu))})`, `steady peak ${fmtSpeed(cs.Um)}`];
    return { main: e / Math.abs(cs.Um), label: 'max velocity error / steady peak speed', extra: `${notes.join('; ')}.`,
      chart: { xlabel: 'y/H', ylabel: 'u / steady peak speed', series: [{ name: 'exact now', color: SERIES[1], pts: ex }, { name: 'sim', color: SERIES[0], pts: sim, dots: true }] } };
  }
  if (cs.kind === 'tg') {
    const e = W.ws_flow_tg_error(flow, cs.A, 0), am = W.ws_flow_tg_error(flow, cs.A, 1), ts = fhist.t;
    // the largest exact u on the faces themselves (u sits on x = i·dx, y = (j + ½)·dy: just off the peak in y)
    let smax = 0; for (let i = 0; i <= nx; i++) smax = Math.max(smax, Math.abs(Math.sin(2 * Math.PI * i / nx)));
    const onFaces = smax * Math.cos(Math.PI / ny);
    const notes = [`amplitude now ${fmtSpeed(Math.abs(am))} (${(100 * Math.abs(am / cs.A)).toPrecision(3)}% of the start; it halves every ${fmtTime(Math.LN2 / cs.rate)})`,
      `${nx}×${ny} cells, ${(nx / 2).toFixed(0)} per eddy`, 'the error is over every face of the box, relative to the exact amplitude at this time'];
    return { main: e, label: 'max velocity error / current amplitude', extra: `${notes.join('; ')}.`,
      chart: { time: true, ylabel: 'peak u on the faces (m/s)', series: [{ name: 'exact', color: SERIES[1], xs: ts, ys: ts.map(x => onFaces * Math.abs(cs.A) * Math.exp(-cs.rate * x)) },
        { name: 'sim', color: SERIES[0], xs: ts, ys: fhist.carry || [] }] } };
  }
  // u on the vertical centreline (cell row j), v on the horizontal centreline (cell column i)
  const col = j => nx % 2 === 0 ? fu[j * (nx + 1) + nx / 2] : 0.5 * (fu[j * (nx + 1) + (nx - 1) / 2] + fu[j * (nx + 1) + (nx + 1) / 2]);
  const row = i => ny % 2 === 0 ? fv[(ny / 2) * nx + i] : 0.5 * (fv[((ny - 1) / 2) * nx + i] + fv[((ny + 1) / 2) * nx + i]);
  if (cs.kind === 'heatcavity') {
    const B = DVD[cs.k], s = cs.hot === 0 ? 1 : -1, sc = fluidNow().alpha / S.H; // velocities in units of α/H, mirrored so the hot wall is at x = 0
    const up = Array.from({ length: ny }, (_, j) => [(j + 0.5) / ny, s * col(j) / sc]);
    const vp = Array.from({ length: nx }, (_, i) => [s > 0 ? (i + 0.5) / nx : 1 - (i + 0.5) / nx, row(i) / sc]).sort((a, b) => a[0] - b[0]);
    const [yu, um] = peak(up), [xv, vm] = peak(vp);
    // Nu = (heat through the wall per unit depth)/(k·ΔT); side_heat is the wall-normal gradient summed over the wall (into the fluid > 0)
    const nuL = W.ws_flow_side_heat(flow, 0) / (S.flow.sides[0].T - S.flow.sides[1].T), nuR = -W.ws_flow_side_heat(flow, 1) / (S.flow.sides[0].T - S.flow.sides[1].T);
    const [nuH, nuC] = cs.hot === 0 ? [nuL, nuR] : [nuR, nuL];
    const warm = fget(10) * S.H / driverSpeed() / cs.dT, cells = Math.round(S.H / dy);
    const notes = [`cold wall Nu = ${nuC.toFixed(3)}`, `peak u on the vertical centreline ${um.toFixed(2)} at y/H = ${yu.toFixed(3)} (benchmark ${B.u} at ${B.yu})`,
      `peak v on the horizontal centreline ${vm.toFixed(2)} at x/H = ${xv.toFixed(3)} from the hot wall (benchmark ${B.v} at ${B.xv}), velocities in units of α/H = ${fmtSpeed(sc)}`,
      `${cells} cells across${cells < B.n ? `: the wall layers are thin at this Ra, use at least ${B.n} for ~1%` : ''}`,
      warm > 1e-3 ? 'still developing: compare once steady (Steady state button)' : 'steady'];
    return { main: Math.abs(nuH / B.nu - 1), label: 'Nusselt number difference', extra: `hot wall Nu = ${nuH.toFixed(3)} vs benchmark ${B.nu}; ${notes.join('; ')}.`,
      chart: { xlabel: 'position along the centreline (y/H for u, x/H from the hot wall for v)', ylabel: 'velocity / (α/H)', series: [
        { name: 'u(y) sim', color: SERIES[0], pts: up }, { name: 'u ref', color: SERIES[0], pts: [[B.yu, B.u]], dots: true },
        { name: 'v(x) sim', color: SERIES[1], pts: vp }, { name: 'v ref', color: SERIES[1], pts: [[B.xv, B.v]], dots: true }] } };
  }
  if (cs.kind === 'cylfree') {
    const fl = fluidNow(), Nu = fget(11) / (Math.PI * fl.alpha * cs.dT), cells = cs.D / dx;
    const room = Math.min(cs.cx, S.W - cs.cx, cs.cy) / cs.D, above = (S.H - cs.cy) / cs.D;
    const ts = fhist.t, ys = fhist.carry || [];
    const notes = [`Ra_D = gβΔT·D³/(να) = ${cs.Ra.toPrecision(3)}, Pr = ${cs.Pr.toFixed(2)}; ${Math.round(cells)} cells across the pipe${cells < 16 ? ' (the stepped outline adds surface: Nu comes out a little high)' : ''}`,
      `open sides ${room.toFixed(1)} D to the sides and below, ${above.toFixed(1)} D above: at this low Ra much of the heat still conducts outwards, so in 2D the result depends on how far away the surroundings are (wider boxes give a few % more)`,
      `${fmtE(fget(11) * fl.rho * fl.cp)} W per metre of pipe`,
      fget(0) < 4 * cs.D / Math.sqrt(GRAV * betaOf(fl, flowT0()) * cs.dT * cs.D) * 10 ? 'still developing' : 'settled'];
    return { main: Math.abs(Nu / cs.ref - 1), label: 'difference from the correlation (information)', extra: `simulated Nu = ${Nu.toFixed(2)} vs Churchill–Chu ${cs.ref.toFixed(2)}; ${notes.join('; ')}.`,
      chart: { time: true, ylabel: 'mean Nusselt number', series: [{ name: 'Churchill–Chu', color: SERIES[1], xs: [ts[0], ts[ts.length - 1]], ys: [cs.ref, cs.ref] },
        { name: 'sim', color: SERIES[0], xs: ts, ys: ys.map(v => v > 0 && v < 2 * cs.ref ? v : NaN) }] } };
  }
  if (cs.kind === 'layers') {
    W.ws_flow_field(flow, 7, FB.pc); const T = f64(FB.pc, fA.n), j = Math.floor(ny / 2), dT = cs.TL - cs.TR, q = dT / cs.Rt;
    const exact = x => { let t = cs.TL; for (const l of cs.layers) { if (x <= l.x1) return t - q * (x - l.x0) / l.k; t -= q * (l.x1 - l.x0) / l.k; } return t; };
    const sim = Array.from({ length: nx }, (_, i) => [(i + 0.5) * dx, T[j * nx + i]]);
    const ex = [[0, cs.TL]]; for (const l of cs.layers) ex.push([l.x1, exact(l.x1)]);
    const e = Math.max(...sim.map(([x, t]) => Math.abs(t - exact(x)))) / Math.abs(dT);
    // the simulated flux: across the middle of the widest fluid layer (k of the fluid between two cell centres)
    const gap = cs.layers.filter(l => l.k === fluidNow().k).sort((a, b) => (b.x1 - b.x0) - (a.x1 - a.x0))[0];
    let qs = NaN; if (gap) { const i = Math.min(nx - 2, Math.max(0, Math.floor((gap.x0 + gap.x1) / 2 / dx - 0.5))); qs = fluidNow().k * (T[j * nx + i] - T[j * nx + i + 1]) / dx; }
    const aligned = cs.layers.every(l => [l.x0, l.x1].every(x => Math.abs(x / dx - Math.round(x / dx)) < 1e-6));
    const warm = fget(10) * S.W ** 2 / fluidNow().alpha / Math.abs(dT);
    const notes = [`heat flux ${Number.isFinite(qs) ? qs.toPrecision(4) : '–'} W/m² vs exact ${q.toPrecision(4)} W/m²`,
      `U = q/ΔT = ${(q / Math.abs(dT)).toPrecision(3)} W/m²K (resistance ${cs.Rt.toPrecision(3)} m²K/W = ${cs.layers.map(l => `${l.name} ${((l.x1 - l.x0) / l.k).toPrecision(2)}`).join(' + ')})`,
      aligned ? 'every layer boundary on a cell face' : '<b>a layer boundary falls inside a cell</b>: the staircase costs accuracy; pick sizes that are whole cells',
      warm > 1e-3 ? 'still warming up: compare once steady (Steady state button)' : 'steady'];
    return { main: e, label: 'max temperature difference / ΔT', extra: `${notes.join('; ')}.`,
      chart: { xlabel: 'position across the wall (m)', ylabel: 'temperature (°C)', series: [{ name: 'exact', color: SERIES[1], pts: ex }, { name: 'sim', color: SERIES[0], pts: sim, dots: true }] } };
  }
  if (cs.kind === 'balance') {
    const fl = fluidNow(), rcf = fl.rho * fl.cp, [qb, qw, qi, qo] = [11, 12, 13, 14].map(fget);
    W.ws_flow_field(flow, 7, FB.pc); const T = f64(FB.pc, fA.n);
    let gen = 0, hot = -Infinity; for (let c = 0; c < fA.n; c++) if (fA.solid[c]) { const sh = S.shapes[fA.owner[c]]; if (sh.cond) { gen += (sh.q || 0) * dx * dy; hot = Math.max(hot, T[c]); } }
    const mis = Math.abs((qb + qw + qi - qo) * rcf) / Math.abs(gen), Tin = flowT0();
    const settled = fget(10) * S.W / driverSpeed() < 1e-5 * Math.max(1e-9, Math.abs(hot - Tin));
    const notes = [`released ${fmtE(gen)} W/m, carried away ${fmtE((qo - qi - qw) * rcf)} W/m (out with the flow ${fmtE(qo * rcf)}, in ${fmtE(qi * rcf)}, into the walls ${fmtE(-qw * rcf)})`,
      `hottest point in the bodies ${hot.toFixed(2)} °C, ${(hot - Tin).toFixed(2)} K above the incoming ${fl.name}`,
      S.flow.fast !== false ? "fast warm-up on (solids at the fluid's heat capacity: same steady state)" : 'real heat capacities',
      settled ? 'steady' : 'still warming up: the balance closes once steady (Steady state button)'];
    const ts = fhist.t, cy = fhist.carry || [];
    return { main: mis, label: 'energy balance mismatch', extra: `${notes.join('; ')}.`,
      chart: { time: true, ylabel: 'heat per metre (W/m)', series: [{ name: 'released', color: SERIES[1], xs: [ts[0], ts[ts.length - 1]], ys: [gen, gen] },
        // the start-up (inflow arriving before the outflow carries anything) is left out so the approach shows
        { name: 'carried away', color: SERIES[0], xs: ts, ys: cy.map(v => Math.abs(v - gen) <= 2 * Math.abs(gen) ? v : NaN) }] } };
  }
  if (cs.kind === 'plate') {
    W.ws_flow_side_grad(flow, cs.plate, FB.pc); const g = f64(FB.pc, ny), H = S.H;
    // local Nu along the plate, x from the leading edge (the bottom for a hot plate, the top for a cold one)
    const sim = [], ex = [];
    for (let j = 0; j < ny; j++) { const x = cs.down ? H - (j + 0.5) * dy : (j + 0.5) * dy, nu = Math.abs(g[j]) * x / cs.dT; if (Number.isFinite(nu)) sim.push([x / H, nu]); }
    sim.sort((a, b) => a[0] - b[0]);
    const nuEx = xi => (cs.GrH * xi ** 3 / 4) ** 0.25 * cs.gPr;
    for (let k = 1; k <= 50; k++) ex.push([k / 50, nuEx(k / 50)]);
    const win = sim.filter(([xi]) => xi >= 0.3 && xi <= 0.8), errs = win.map(([xi, nu]) => Math.abs(nu / nuEx(xi) - 1));
    const emax = Math.max(...errs), emean = errs.reduce((a, b) => a + b, 0) / errs.length;
    // mean Nu over the plate: Σ gradient·dy·H/(ΔT·H) vs the integrated similarity solution (4/3)·(Gr_H/4)^¼·g(Pr)
    const nuM = g.reduce((s, v) => s + (Number.isFinite(v) ? Math.abs(v) : 0), 0) * dy / cs.dT, nuMex = 4 / 3 * nuEx(1);
    const delta = 5 * H / (cs.GrH / 4) ** 0.25, cells = delta / dx, wide = S.W / delta;
    const notes = [`mean Nu over the plate ${nuM.toFixed(2)} vs ${nuMex.toFixed(2)} (includes the leading edge and the open top, where the boundary layer is not a similarity profile)`,
      `boundary layer ≈ ${fmtLen(delta)} thick at the top, ${cells.toFixed(0)} cells across it${cells < 8 ? ': refine the grid for a better match' : ''}`,
      wide < 2 ? 'the box is narrow compared with the boundary layer: open air is assumed, so widen it' : `Gr_H = ${cs.GrH.toPrecision(3)}, Pr = ${cs.Pr.toFixed(2)}`,
      fget(0) < 3 * H / driverSpeed() ? 'still developing: the layer settles after the air has risen the plate a few times' : 'settled'];
    return { main: emax, label: 'max difference in local Nu (0.3–0.8 of the plate)', extra: `mean difference ${(100 * emean).toFixed(2)}% over 0.3–0.8 of the plate; ${notes.join('; ')}.`,
      chart: { xlabel: 'distance from the leading edge x/H', ylabel: 'local Nusselt number h·x/k', series: [{ name: 'similarity', color: SERIES[1], pts: ex }, { name: 'sim', color: SERIES[0], pts: sim, dots: true }] } };
  }
  if (cs.kind === 'cavity') {
    const up = [[0, 0], ...Array.from({ length: ny }, (_, j) => [(j + 0.5) / ny, col(j) / cs.U]), [1, 1]];
    const vp = [[0, 0], ...Array.from({ length: nx }, (_, i) => [(i + 0.5) / nx, row(i) / cs.U]), [1, 0]];
    const gu = [], gv = [];
    for (let k = 0; k < 17; k++) { gu.push([W.ws_ghia(0, k, 0), W.ws_ghia(0, k, 1)]); gv.push([W.ws_ghia(1, k, 0), W.ws_ghia(1, k, 1)]); }
    const eu = Math.max(...gu.map(([y, g]) => Math.abs(interp(up, y) - g))), ev = Math.max(...gv.map(([x, g]) => Math.abs(interp(vp, x) - g)));
    return { main: Math.max(eu, ev), label: 'max deviation / lid speed', extra: `u on the vertical centreline ${eu.toFixed(4)}, v on the horizontal ${ev.toFixed(4)}`,
      chart: { xlabel: 'position along the centreline (y/H for u, x/W for v)', ylabel: 'velocity / lid speed', series: [
        { name: 'u(y) sim', color: SERIES[0], pts: up }, { name: 'u Ghia', color: SERIES[0], pts: gu, dots: true },
        { name: 'v(x) sim', color: SERIES[1], pts: vp }, { name: 'v Ghia', color: SERIES[1], pts: gv, dots: true }] } };
  }
  if (cs.kind === 'channel') {
    const i = Math.max(1, nx - Math.round(S.H / dx));
    const sim = Array.from({ length: ny }, (_, j) => [(j + 0.5) / ny, fu[j * (nx + 1) + i] / cs.U]);
    const ex = Array.from({ length: 41 }, (_, k) => { const e = k / 40; return [e, 6 * e * (1 - e)]; });
    const e = Math.max(...sim.map(([y, u]) => Math.abs(u - 6 * y * (1 - y)))) / 1.5;
    const short = S.W - S.H < cs.Le;
    return { main: e, label: 'max deviation / centreline speed', extra: `at x = ${fmtLen(i * dx)}; entrance length ≈ 0.05·Re·H = ${fmtLen(cs.Le)}${short ? ': the channel is too short to be fully developed' : ''}`,
      chart: { xlabel: 'y/H', ylabel: 'u / mean inflow speed', series: [{ name: 'exact', color: SERIES[1], pts: ex }, { name: 'sim', color: SERIES[0], pts: sim, dots: true }] } };
  }
  if (cs.kind === 'heatchannel') {
    const NU = 7.5407, H = S.H;
    const nus = []; for (let i = 1; i < nx - 1; i++) { const v = W.ws_flow_nusselt(flow, i, 2 * H); if (Number.isFinite(v)) nus.push([(i + 0.5) * dx / H, v]); }
    const im = Math.min(nx - 2, Math.round(Math.max(0.5 * S.W, S.W - 5 * H) / dx - 0.5)), xm = (im + 0.5) * dx;
    const nuM = W.ws_flow_nusselt(flow, im, 2 * H);
    // how close the fluid is to the wall temperature there: below ~1e-6 the difference is not resolvable
    W.ws_flow_field(flow, 7, FB.pc); const T = f64(FB.pc, fA.n);
    let ut = 0, us = 0; for (let j = 0; j < ny; j++) { const uc = 0.5 * (fu[j * (nx + 1) + im] + fu[j * (nx + 1) + im + 1]); ut += uc * T[j * nx + im]; us += uc; }
    const theta = Math.abs((cs.Tw - ut / us) / (cs.Tw - cs.Tin));
    const warm = fget(10) * S.W / cs.U / Math.abs(cs.Tw - cs.Tin), dev = cs.Le + cs.Lt;
    const notes = [`at x = ${fmtLen(xm)} (${(xm / H).toFixed(1)} H); Péclet number U·2H/α = ${cs.Pe.toPrecision(3)}`,
      xm < dev ? `<b>not yet developed there</b>: flow ≈ ${fmtLen(cs.Le)} + temperature ≈ ${fmtLen(cs.Lt)} to develop; use a longer channel` : `develops within ≈ ${fmtLen(dev)}`,
      theta < 1e-5 ? '<b>the fluid has already reached the wall temperature there</b>: make the flow faster or the channel shorter' : `bulk temperature still ${(100 * theta).toPrecision(2)}% of the way from the wall to the inflow`,
      warm > 1e-3 ? 'still warming up: compare once steady (Steady state button)' : 'steady'];
    return { main: Math.abs(nuM / NU - 1), label: 'Nusselt number difference', extra: `measured Nu = ${nuM.toFixed(3)} vs exact ${NU}; ${notes.join('; ')}.`,
      chart: { xlabel: 'distance along the channel x/H', ylabel: 'local Nusselt number h·2H/k', series: [{ name: 'exact', color: SERIES[1], pts: [[0, NU], [S.W / H, NU]] }, { name: 'sim', color: SERIES[0], pts: nus.filter(([, v]) => v < 3 * NU) }] } };
  }
  if (cs.kind === 'turek1') {
    const b = (bodyForces() || [])[0]; if (!b) return null;
    // steady: the velocity change rate below the page's criterion, or the drag unchanged (1e-6) over the last 2 D/U
    // (the rate is noisy right after a short final step, the drag is not)
    const L = Math.max(S.W, S.H), fd0 = fhist.fd[0] || [], nT = fhist.t.length - 1, tBack = fhist.t[nT] - 2 * cs.D / cs.U;
    let kb = nT; while (kb > 0 && fhist.t[kb] > tBack) kb--;
    const steady = fget(6) * L / (cs.U * cs.U) < 1e-5 || (kb < nT && fhist.t[kb] <= tBack && Math.abs(fd0[nT] - fd0[kb]) < 1e-6 * Math.abs(fd0[nT]));
    const q = 0.5 * fluidNow().rho * cs.U * cs.U * cs.D, chart = { time: true, ylabel: 'drag coefficient c_D', series: [{ name: 'c_D', color: SERIES[0], xs: fhist.t, ys: (fhist.fd[0] || []).map(x => x / q) }] };
    const rel = (v, [lo, hi]) => v < lo ? (v - lo) / lo : v > hi ? (v - hi) / hi : 0, e = rel(b.cd, cs.cd);
    const cells = Math.round(cs.D / fA.g.dx);
    if (!steady) return { main: NaN, label: '', cd: b.cd, cl: b.cl, extra: `c_D = ${b.cd.toFixed(4)}, c_L = ${b.cl.toFixed(4)} so far: the benchmark is the steady flow. Press <b>Steady state</b> (or run until it stops changing).`, chart };
    return { main: Math.abs(e), cd: b.cd, cl: b.cl, big: e === 0 ? `c_D ${b.cd.toFixed(4)}` : '', label: e === 0 ? 'drag inside the benchmark range' : 'drag outside the benchmark range by',
      extra: `steady drag c_D = ${b.cd.toFixed(4)} vs ${cs.cd[0]}–${cs.cd[1]}; lift c_L = ${b.cl.toFixed(4)} vs ${cs.cl[0]}–${cs.cl[1]} (the lift is 0.2% of the drag, from the cylinder sitting 0.05 D below the middle: very sensitive to the outline). Force on the cylinder ${fmtE(b.drag)} N/m along the flow, ${fmtE(b.lift)} N/m across. ${cells} cells across the cylinder, ${fA.out ? `a smooth outline (cut cells; the force is the momentum the fluid loses on a ring round the body): natively c_D ${TUREK1.smooth.cd.join(' / ')} and c_L ${TUREK1.smooth.cl.join(' / ')} on ${TUREK1.smooth.k.join(' / ')} cells. ${TUREK1.smooth.note}` : `a staircase outline (smooth outlines off): natively ${TUREK1.cd.join(' / ')} on 5 / 10 / 20 / 40 cells: within 0.5% of the benchmark from 20 cells on, then levelling off about 0.4% above its centre (the staircase's own bias at these sizes); the lift reaches 0.0116 on 40 cells.`} The grid error estimate below shows how far this grid is from its own converged value.`, chart };
  }
  if (cs.kind === 'cylinder') {
    const ts = fhist.t, vs = fhist.wake, n = ts.length;
    const t0 = ts[n - 1] * 0.5, idx = []; for (let k = 0; k < n; k++) if (ts[k] >= t0 && Number.isFinite(vs[k])) idx.push(k);
    const mean = idx.reduce((s, k) => s + vs[k], 0) / Math.max(1, idx.length);
    const amp = Math.max(0, ...idx.map(k => Math.abs(vs[k] - mean)));
    const cross = [];
    for (let m = 1; m < idx.length; m++) { const a = vs[idx[m - 1]] - mean, b = vs[idx[m]] - mean; if (a < 0 && b >= 0) cross.push(ts[idx[m - 1]] + (ts[idx[m]] - ts[idx[m - 1]]) * (-a) / (b - a)); }
    const chart = { time: true, ylabel: 'v behind the cylinder (m/s)', series: [{ name: 'v at 2D downstream', color: SERIES[0], xs: ts, ys: vs }] };
    if (cross.length < 3 || amp < 1e-3 * cs.U) return { main: NaN, label: '', extra: amp < 1e-3 * cs.U ? 'Waiting for the wake to start shedding vortices (it begins symmetric and takes a while to tip over)…' : 'Measuring the shedding period…', chart };
    const f = (cross.length - 1) / (cross[cross.length - 1] - cross[0]), St = f * cs.D / cs.U;
    if (cs.turek) {
      // peak drag and lift over the same second half of the run
      const q = 0.5 * fluidNow().rho * cs.U * cs.U * cs.D, fd = fhist.fd[0] || [], fl = fhist.fl[0] || [];
      let cdMax = -Infinity, clMax = -Infinity; for (const k of idx) { if (Number.isFinite(fd[k])) cdMax = Math.max(cdMax, fd[k] / q); if (Number.isFinite(fl[k])) clMax = Math.max(clMax, fl[k] / q); }
      const rel = (v, [lo, hi]) => v < lo ? (v - lo) / lo : v > hi ? (v - hi) / hi : 0, pct = x => x === 0 ? 'inside the range' : `${x > 0 ? '+' : ''}${(100 * x).toPrecision(2)}% from the range`;
      return { big: St >= cs.stLo && St <= cs.stHi ? `St ${St.toFixed(4)}` : '', main: St < cs.stLo ? (cs.stLo - St) / cs.stLo : St > cs.stHi ? (St - cs.stHi) / cs.stHi : 0, St, cdMax, clMax, label: St >= cs.stLo && St <= cs.stHi ? 'inside the benchmark range' : 'outside the benchmark range by',
      extra: `measured St = ${St.toFixed(4)} (f = ${f.toPrecision(3)} Hz over ${cross.length - 1} periods) vs the benchmark range ${cs.stLo.toFixed(4)}–${cs.stHi.toFixed(4)}. Peak drag c_D,max = ${cdMax.toFixed(3)} (benchmark ${cs.cdMax[0]}–${cs.cdMax[1]}: ${pct(rel(cdMax, cs.cdMax))}), peak lift c_L,max = ${clMax.toFixed(3)} (${cs.clMax[0]}–${cs.clMax[1]}: ${pct(rel(clMax, cs.clMax))}). ${Math.round(cs.D / fA.g.dx)} cells across the cylinder${fA.out ? `, a smooth outline (cut cells): natively c_D,max ${TUREK2.smooth.cd.join(' / ')}, c_L,max ${TUREK2.smooth.cl.join(' / ')} and St ${TUREK2.smooth.st.join(' / ')} on ${TUREK2.smooth.k.join(' / ')} cells. ${TUREK2.smooth.note}` : `: its outline is a staircase of cells (smooth outlines off), which makes the drag a little high and the lift low; natively c_D,max is 3.856 / 3.404 / ${TUREK2.cd20} on 5 / 10 / 20 cells (0.5% below the range on 20), while c_L,max (0.649 / 0.744 / ${TUREK2.cl20}) is still 12% low on 20 cells and rising (core/tests/forces.rs).`} The grid error estimate below shows how far this grid is from converged.`, chart };
    }
    return { main: Math.abs(St - cs.St) / cs.St, St, label: 'Strouhal number difference', extra: `measured St = ${St.toFixed(3)} (f = ${f.toPrecision(3)} Hz over ${cross.length - 1} periods) vs reference ${cs.St.toFixed(3)}. Walls ${fmtLen(S.H)} apart (blockage D/H = ${(cs.D / S.H).toFixed(2)}) raise St a little; ${Math.round(cs.D / fA.g.dx)} cells across the cylinder.${cylHeat(cs)}`, chart };
  }
  return null;
}
// heat from a hot (or cold) cylinder: mean Nusselt number vs the Churchill–Bernstein correlation (information only)
function cylHeat(cs) {
  if (!S.flow.heat) return '';
  const fl = fluidNow(), dT = S.shapes.find(isObstacle).T0 - sideTemp(S.flow.sides[0]);
  if (Math.abs(dT) < 1e-9) return '';
  const Nu = fget(11) / (Math.PI * fl.alpha * dT), ref = churchillBernstein(cs.Re, fl.nu / fl.alpha);
  return ` Heat: mean Nu = hD/k = ${Nu.toFixed(2)} (${fmtE(fget(11) * fl.rho * fl.cp)} W per metre of cylinder); the Churchill–Bernstein correlation gives ${ref.toFixed(2)} for an unconfined cylinder (correlations scatter ±20%, and the stepped surface on this grid adds error: information, not a validation).`;
}
// native grid studies of the Schäfer–Turek cylinder (core/tests/forces.rs, examples/forcebench.rs): quoted in the check text
const TUREK1 = { cd: [5.833, 5.665, 5.608, 5.603],
    smooth: { k: [10, 20, 40], cd: ['5.597', '5.576', '5.576'], cl: ['0.0096', '0.0103', '0.0105'], note: 'The drag is inside the benchmark range from 20 cells on (the staircase levels off 0.24% above it); the lift rises into its range, 1% below it on 20 cells and inside on 40 (the staircase\'s is 15% high on 20).' } },
  TUREK2 = { cd20: 3.204, cl20: 0.879, smooth: { k: [20, 40], cd: ['3.286', '3.231'], cl: ['1.002', '0.990'], st: ['0.3000', 'not measured'], note: 'On 40 cells both peaks are inside the benchmark ranges (the lift at the lower edge, 0.990), on 20 cells the lift is inside and the drag 1.4% high, St inside. One grid pair, no automated check yet: the oscillating force is shown as information.' } };
// de Vahl Davis (1983) benchmark, square cavity heated from the side, Pr = 0.71: mean Nusselt number, peak u on the vertical
// centreline (units α/H) and where, peak v on the horizontal centreline and where; n = cells across for about 1% in Nu here
const DVD = { 3: { nu: 1.118, u: 3.649, yu: 0.813, v: 3.697, xv: 0.178, n: 24 }, 4: { nu: 2.243, u: 16.178, yu: 0.823, v: 19.617, xv: 0.119, n: 40 },
  5: { nu: 4.519, u: 34.73, yu: 0.855, v: 68.59, xv: 0.066, n: 72 }, 6: { nu: 8.800, u: 64.63, yu: 0.850, v: 219.36, xv: 0.0379, n: 160 } };
// peak of a sampled profile [[x, y]…], refined by a parabola through the largest sample and its neighbours
function peak(tab) {
  let m = 0; for (let k = 1; k < tab.length; k++) if (tab[k][1] > tab[m][1]) m = k;
  if (m === 0 || m === tab.length - 1) return tab[m];
  const [[x0, a], [x1, b], [x2, c]] = [tab[m - 1], tab[m], tab[m + 1]], d = a - 2 * b + c, h = 0.5 * (x2 - x0);
  if (!(d < 0)) return tab[m];
  const t = 0.5 * (a - c) / d; return [x1 + t * h, b - 0.25 * (a - c) * t];
}
function interp(tab, x) {
  for (let k = 1; k < tab.length; k++) if (x <= tab[k][0]) { const [a, b] = [tab[k - 1], tab[k]]; return a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0] || 1); }
  return tab[tab.length - 1][1];
}
const fmtSpeed = v => { const a = Math.abs(v); return a === 0 ? '0 m/s' : a < 0.01 ? (v * 1000).toPrecision(3) + ' mm/s' : a < 1 ? (v * 100).toPrecision(3) + ' cm/s' : v.toPrecision(3) + ' m/s'; };

// ---------------------------------------------------------------- analytic cases: heat
let caseInfo = null, study = null, studying = false, steadied = false, estimate = null;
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
  if (kVaries()) { // only the steady slab has an exact answer once k depends on T (Kirchhoff transform)
    const ks = (axis, a, b, o1, o2) => fix(a) && fix(b) && a.a !== b.a && ins(o1) && ins(o2) &&
      { ...base, kind: 'kslab', steadyOnly: true, axis, T1: a.a, T2: b.a, bk: m.bk, name: `Slab along ${axis} with k(T), faces at ${a.a} and ${b.a} °C (steady)`,
        formula: 'k = k_ref(1 + β(T − T_ref)), T_ref = 300 K. Kirchhoff: Θ = ∫k dT / k_ref = (T − T_ref) + β(T − T_ref)²/2 is a straight line between the faces, so T = T_ref + (√(1 + 2βΘ) − 1)/β' };
    return ks('x', L, R, B, T) || ks('y', B, T, L, R) || null;
  }
  const rad = e => e.t === 4 && !e.c && e.a > 0 && e.a === B.a && e.b === B.b;
  if ([B, R, T, L].every(rad) && B.b !== T0) {
    const Ta = T0 + KELVIN, Ts = B.b + KELVIN, hr = B.a * SIGMA * (Ta * Ta + Ts * Ts) * (Ta + Ts), Lc = S.W * S.H / (2 * (S.W + S.H));
    return { ...base, kind: 'lumprad', model: true, eps: B.a, Tsur: B.b, Bi: hr * Lc / m.k, K: B.a * SIGMA / (m.rho * m.c * Lc),
      name: `Lumped body radiating to ${B.b} °C surroundings (ε = ${B.a})`, formula: 'ρcV dT/dt = −εσA(T⁴ − T_sur⁴), solved in closed form: F(T) = [ln|(T − Tₛ)/(T + Tₛ)| − 2 atan(T/Tₛ)]/(4Tₛ³) = F(T₀) − (εσA/ρcV)·t' };
  }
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
  if (cs && cs.kind === 'kslab') return kslabField(cs, A);
  if (!cs || !(t > 0)) return null;
  const { nx, ny, dx, dy } = A.g, out = new Float64Array(A.n).fill(NaN);
  const xs = i => (i + 0.5) * dx, ys = j => (j + 0.5) * dy;
  let valid = true, note = '';
  if (cs.kind === 'lumprad') {
    const T = lumpedRad(cs, t); out.fill(T);
    valid = cs.Bi < 0.1; if (!valid) note = `Biot number ${cs.Bi.toPrecision(2)} ≥ 0.1: the inside is not uniform enough for the lumped model.`;
    return { T: out, valid, note, dT: Math.abs(cs.T0 - cs.Tsur), params: `lumped T = ${T.toFixed(2)} °C · radiative Biot ${cs.Bi.toPrecision(2)}` };
  }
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
// steady slab with k = k₀(1 + β(T − T₀)): Θ(T) is linear between the faces
function kslabField(cs, A) {
  const { nx, ny, dx, dy } = A.g, out = new Float64Array(A.n).fill(NaN), b = cs.bk;
  const th = T => (T - T_REF) + 0.5 * b * (T - T_REF) ** 2, inv = q => T_REF + (Math.sqrt(1 + 2 * b * q) - 1) / b;
  const len = cs.axis === 'x' ? S.W : S.H, d = cs.axis === 'x' ? dx : dy, n1 = cs.axis === 'x' ? nx : ny;
  const prof = Array.from({ length: n1 }, (_, i) => inv(th(cs.T1) + (th(cs.T2) - th(cs.T1)) * (i + 0.5) * d / len));
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) out[j * nx + i] = prof[cs.axis === 'x' ? i : j];
  const mid = inv(0.5 * (th(cs.T1) + th(cs.T2))), q = cs.k * Math.abs(th(cs.T1) - th(cs.T2)) / len;
  return { T: out, valid: true, note: '', dT: Math.abs(cs.T1 - cs.T2),
    params: `midplane ${mid.toFixed(1)} °C (constant k would give ${(0.5 * (cs.T1 + cs.T2)).toFixed(1)}), heat flux ${fmtE(q)} W/m²` };
}
// lumped radiative cooling (or heating): invert F(T) = F(T₀) − K t by bisection (F is increasing in T)
function lumpedRad(cs, t) {
  const a = cs.Tsur + KELVIN, T0 = cs.T0 + KELVIN;
  const F = T => (Math.log(Math.abs((T - a) / (T + a))) - 2 * Math.atan(T / a)) / (4 * a ** 3), target = F(T0) - cs.K * t;
  let lo = Math.min(T0, a), hi = Math.max(T0, a);
  for (let i = 0; i < 200 && hi - lo > 1e-12 * hi; i++) { const mid = (lo + hi) / 2; if ((F(mid) < target) === (T0 > a)) lo = mid; else hi = mid; }
  return (lo + hi) / 2 - KELVIN;
}
function steadyErr() { const ex = exactField(caseInfo, cur, 0); return { ...errorsOf(field, ex.T, cur), ...ex }; }
function errorsOf(T, ex, A) {
  let mx = 0, s2 = 0, n = 0;
  for (let c = 0; c < A.n; c++) if (A.inside[c]) { const e = Math.abs(T[c] - ex[c]); mx = Math.max(mx, e); s2 += e * e; n++; }
  return { max: mx, rms: Math.sqrt(s2 / Math.max(n, 1)) };
}

// ---------------------------------------------------------------- analytic cases: deformation
// a shape that is exactly the box [x0, x1] × [y0, y1] (4 corners, any order)
function isBox(sh, x0, y0, x1, y1) {
  const tol = 1e-9 * Math.max(S.W, S.H);
  return sh.pts.length === 4 && [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].every(c => sh.pts.some(p => near(p[0], c[0], tol) && near(p[1], c[1], tol)));
}
const mechFree = sh => sh.edges.every(e => e.m.t === 0);
// Timoshenko (1925): bimetal strip, layer 1 below (t1, E1, α1), layer 2 above, heated by ΔT
function timoshenkoBimetal(t1, t2, E1, E2, a1, a2, dT) {
  const m = t1 / t2, n = E1 / E2, h = t1 + t2;
  return 6 * (a2 - a1) * dT * (1 + m) ** 2 / (h * (3 * (1 + m) ** 2 + (1 + m * n) * (m * m + 1 / (m * n))));
}
function detectSolidCase() {
  if (S.solid.gravity) return null;
  const strain = S.solid.plane === 'strain';
  // two full-width layers bonded along a horizontal line, free, heated uniformly: the bimetal strip
  if (S.shapes.length === 2 && S.solid.thermal === 'uniform' && S.solid.dT !== 0 && S.shapes.every(mechFree) && S.shapes.every(sh => !MAT[sh.mat].fluid)) {
    const ys = S.shapes.map(sh => Math.max(...sh.pts.map(p => p[1]))), lo = ys[0] < ys[1] ? 0 : 1, y1 = ys[lo];
    const a = S.shapes[lo], b = S.shapes[1 - lo];
    if (isBox(a, 0, 0, S.W, y1) && isBox(b, 0, y1, S.W, S.H)) {
      const p = sh => { const m = MAT[sh.mat]; return strain ? { E: m.E / (1 - m.nu ** 2), a: m.at * (1 + m.nu) } : { E: m.E, a: m.at }; };
      const pa = p(a), pb = p(b);
      if (pa.a !== pb.a) return { kind: 'bimetal', badge: 'exact', name: `Bimetal strip: ${MAT[a.mat].name} below, ${MAT[b.mat].name} above (Timoshenko 1925)`,
        formula: `κ = 6(α₂ − α₁)ΔT(1 + m)² / (h[3(1 + m)² + (1 + mn)(m² + 1/(mn))]), m = t₁/t₂, n = E₁/E₂${strain ? ', with E/(1 − ν²) and (1 + ν)α for plane strain' : ''}. Away from the free ends this beam solution is the exact plane-stress answer (σy = τxy = 0, σx linear in each layer)`,
        kappa: timoshenkoBimetal(y1, S.H - y1, pa.E, pb.E, pa.a, pb.a, S.solid.dT) };
    }
  }
  const s = fullRect(); if (!s) return null;
  const m = MAT[s.mat]; if (m.fluid) return null;
  if (S.solid.thermal === 'heat') return heatStripCase(s, m, strain);
  const [B, R, T, L] = s.edges.map(e => e.m), dT = S.solid.thermal === 'uniform' ? S.solid.dT : 0;
  const E = m.E, nu = m.nu, at = m.at;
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
// Thermal stress from the Heat result: a free strip held at T₁ below and T₂ above, insulated ends.
// The steady temperature is linear through the depth, its thermal strain is compatible, so the
// exact answer has no stress at all and bends at κ = α(T₂ − T₁)/H.
function heatStripCase(s, m, strain) {
  const [B, R, T, L] = s.edges;
  if (!mechFree(s) || s.q || kVaries() || B.t !== 1 || T.t !== 1 || R.t !== 0 || L.t !== 0 || B.a === T.a) return null;
  const dT = T.a - B.a, name = 'Free strip, hot on one face: thermal stress from the Heat result';
  let off = 0;
  if (cur && field) for (let c = 0; c < cur.n; c++) if (cur.inside[c]) off = Math.max(off, Math.abs(field[c] - (B.a + dT * (Math.floor(c / cur.g.nx) + 0.5) * cur.g.dy / S.H)));
  if (!field || off > 1e-6 * Math.abs(dT)) return { kind: 'hint', name, text: `The exact answer needs the settled temperature, which is linear through the depth. The Heat result is not settled yet (up to ${off.toPrecision(2)} K away from it).`,
    fix: () => { W.ws_sim_steady(sim); field = readField(sim, cur); steadied = true; updateRange(); solveSolid(); renderAll(); }, fixLabel: 'Solve the heat to its steady state' };
  return { kind: 'tstrip', badge: 'exact', name, sref: m.E * m.at * Math.abs(dT),
    formula: `T(y) = T₁ + (T₂ − T₁)·y/H gives a compatible thermal strain α·T(y): the exact answer has no stress and bends to κ = ${strain ? '(1 + ν)·' : ''}α·(T₂ − T₁)/H (radius 1/κ). The reference temperature only shifts the uniform expansion`,
    kappa: m.at * dT / S.H * (strain ? 1 + m.nu : 1) };
}
// bending curvature of a horizontal strip: least squares v = a + b·x + c·x² through the mid-height
// nodes of the middle half (away from the free ends), κ = −v'' = −2c
function stripCurvature(R) {
  const { nx, ny, dx, dy } = R.A.g, j = Math.round(S.H / 2 / dy), M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], r = [0, 0, 0];
  for (let i = 0; i <= nx; i++) {
    const x = i * dx, v = R.disp[2 * (j * (nx + 1) + i) + 1];
    if (x < S.W / 4 - 1e-12 || x > 3 * S.W / 4 + 1e-12 || !Number.isFinite(v)) continue;
    const ph = [1, x - S.W / 2, (x - S.W / 2) ** 2];
    for (let p = 0; p < 3; p++) { r[p] += ph[p] * v; for (let q = 0; q < 3; q++) M[p][q] += ph[p] * ph[q]; }
  }
  const det = a => a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
  const Mc = M.map((row, p) => [row[0], row[1], r[p]]);
  return -2 * det(Mc) / det(M);
}
function solidError(cs, R) {
  const { A, stress, disp } = R, { nx, ny, dx, dy } = A.g;
  if (cs.kind === 'bimetal' || cs.kind === 'tstrip') {
    const k = stripCurvature(R), fk = x => `${x.toPrecision(5)} 1/m`;
    let extra = `simulation κ = ${fk(k)} · exact ${fk(cs.kappa)} (bend radius ${fmtLen(1 / Math.abs(cs.kappa))})`;
    if (cs.kind === 'tstrip') {
      let smax = 0; for (let c = 0; c < A.n; c++) if (Number.isFinite(stress[4 * c])) smax = Math.max(smax, Math.abs(stress[4 * c]), Math.abs(stress[4 * c + 1]), Math.abs(stress[4 * c + 2]));
      extra += ` · largest in-plane stress ${fmtPa(smax)}, ${(100 * smax / cs.sref).toPrecision(2)}% of EαΔT (exact: none; one temperature per cell leaves a small staircase that shrinks with the grid)`;
      if (S.solid.plane === 'strain') extra += '. Plane strain holds the length along z, so σz = −Eα(T − Tref) is real and shows in von Mises';
    }
    return { main: Math.abs(k - cs.kappa) / Math.abs(cs.kappa), label: 'curvature error, relative (middle half)', extra, kappa: k };
  }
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
  return a === 0 ? '0' : a >= 1e4 ? (m / 1000).toPrecision(3) + ' km' : a < 1e-6 ? (m * 1e9).toPrecision(3) + ' nm' : a < 1e-3 ? (m * 1e6).toPrecision(3) + ' µm' : a < 0.01 ? (m * 1000).toPrecision(3) + ' mm' : a < 1 ? (m * 100).toPrecision(3) + ' cm' : m.toPrecision(3) + ' m';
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
  for (const s of S.shapes) { add(s.T0); for (const e of s.edges) { if (e.t === 1) add(e.a); if (e.t === 3 || e.t === 4) add(e.b); } }
  for (const v of field) add(v);
  if (!(hi > lo)) { lo = (isFinite(lo) ? lo : 20) - 1; hi = lo + 2; }
  range = [lo, hi];
}

// ---------------------------------------------------------------- electrostatics
// −∇·(ε₀ε_r∇φ) = ρ on the whole box (like air flow, the box is the domain): its medium fills whatever the shapes don't.
// Metal shapes are conductors held at a potential (their charge is the field flux leaving them); other shapes are
// dielectrics with the library's ε_r and may carry a free charge density. Solved by the core's shared elliptic solver.
// Geometry reaches the solver as plain per-cell arrays (elecArrays): ε_r, ρ, conductor potential and number, and where a
// conductor's true outline cuts between cell centres. Anything that can fill those arrays (an imported model later) can
// drive the same solve.
const EBC = [
  { name: 'Insulating', col: '#9c9c9c', def: () => ({ t: 0, a: 0 }) },
  { name: 'Fixed potential', col: '#d28e05', p: [['a', 'V', 'V', 'Potential of this side: a grounded metal wall is 0 V']], def: () => ({ t: 1, a: 0 }) },
  { name: 'Surface charge', col: '#e24d8b', p: [['a', 'σ', 'C/m²', 'Charge per square metre spread over this side (positive: the field points into the box)']], def: () => ({ t: 2, a: 1e-8 }) },
];
const MEDIA = { air: { name: 'air', er: 1.00059 }, vacuum: { name: 'vacuum', er: 1 } };
const defaultElec = () => ({ view: 'phi', medium: 'air', smooth: true, rz: false, sides: [0, 1, 2, 3].map(() => ({ t: 1, a: 0 })) });
S.elec = defaultElec();
// Round (axisymmetric, r-z) mode, shared by the Electric field and Magnetism tabs: the left side of the box is an axis and
// every shape is spun round it (x = r, y = z). The core then solves with ring volumes (electrostatics) or for the flux
// function rA_φ (magnetostatics), and charges, energies and inductances are for the whole object instead of per metre.
const elecRZ = () => S.physics === 'elec' ? !!S.elec.rz : false, magRZ = () => S.physics === 'mag' ? !!S.mag.rz : false;
const anyRZ = () => elecRZ() || magRZ();
// the units of totals: per metre of depth in a 2D slice, for the whole body when round
const elecU = () => elecRZ() ? { C: 'C', F: 'F', J: 'J', per: 'for the whole object' } : { C: 'C/m', F: 'F/m', J: 'J/m', per: 'per metre of depth' };
const GEOM_TXT = {
  '2d': '<b>2D slice</b>: everything runs on unchanged in and out of the page, like a long cable, strip or busbar. Results are per metre of that length.',
  rz: '<b>Round (axisymmetric)</b>: the left side of the box is an axis and every shape is spun round it, so a rectangle touching the axis becomes a disc or a rod, one away from it a ring or a tube, a half-circle on the axis a sphere. Results are for the whole object.' };
// a sphere centred on the axis: a half-circle polygon on the left side, or a whole circle centred on it (half outside the box)
function axisCircleOf(sh) {
  const c = circleOf(sh), tol = 1e-4 * Math.max(S.W, S.H);
  if (c) return Math.abs(c.cx) < tol ? { cy: c.cy, R: c.R, n: c.n } : null;
  if (sh.pts.length < 16) return null;
  const ys = sh.pts.map(p => p[1]), y0 = Math.min(...ys), y1 = Math.max(...ys), cy = 0.5 * (y0 + y1), R = 0.5 * (y1 - y0);
  if (Math.min(...sh.pts.map(p => p[0])) > tol) return null;
  return sh.pts.every(([x, y]) => x > -tol && Math.abs(Math.hypot(x, y - cy) - R) < 1e-4 * R) ? { cy, R, n: 2 * (sh.pts.length - 1) } : null;
}
// draw the axis on the left side in round mode (both tabs)
function drawAxisSide() {
  const [ax, ay] = toPx(0, 0), [bx, by] = toPx(0, S.H), sel = S.sel && S.sel.side === 0;
  if (sel) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 6; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); }
  ctx.strokeStyle = '#efefef'; ctx.lineWidth = 2; ctx.setLineDash([12, 4, 2, 4]);
  ctx.beginPath(); ctx.moveTo(ax, ay + 10); ctx.lineTo(bx, by - 10); ctx.stroke(); ctx.setLineDash([]);
  // the label outside the box, left of the axis, where it never sits on the field colours
  ctx.fillStyle = '#efefef'; ctx.font = '600 11px system-ui'; ctx.textAlign = 'right'; ctx.fillText('axis', bx - 6, by + 12); ctx.fillText('r = 0', bx - 6, by + 26);
}
const AXIS_SIDE_TXT = 'In round mode this side is the <b>axis</b>: every shape is spun round it. Nothing crosses it, so it has no condition to set. Switch the geometry to 2D slice to use it as an ordinary side.';
const EPS0 = W.ws_eps0();
const isCond = sh => !!MAT[sh.mat].cond;
const mediumNow = () => MEDIA[S.elec.medium] || MEDIA.air;
const BREAKDOWN_AIR = 3e6; // V/m: dry air at sea level sparks over at about 3 kV/mm in a uniform field
const fmtSI = (v, unit, digits = 3) => {
  if (!Number.isFinite(v)) return '–';
  const a = Math.abs(v); if (a === 0) return `0 ${unit}`;
  const P = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p'], [1e-15, 'f']];
  const [d, p] = P.find(([d]) => a >= d * 0.9995) || P[P.length - 1];
  return `${(v / d).toPrecision(digits)} ${p}${unit}`;
};
const fmtV = v => fmtSI(v, 'V'), fmtEf = v => fmtSI(v, 'V/m');
let elec = null, erange = [0, 1], prange = [0, 1], elecStamp = 0;
// topmost shape at a point (later shapes sit on top), −1 = the medium
function topAt(x, y) { for (let s = S.shapes.length - 1; s >= 0; s--) if (pip(x, y, S.shapes[s].pts)) return s; return -1; }
function elecArrays(A) {
  const { nx, ny, dx, dy } = A.g, n = A.n, er = new Float64Array(n), rho = new Float64Array(n), cv = new Float64Array(n).fill(NaN), cid = new Float64Array(n).fill(-1), wall = new Float64Array(4 * n).fill(NaN);
  const conds = [], cnum = new Map(), med = mediumNow().er;
  S.shapes.forEach((sh, s) => { if (isCond(sh)) { cnum.set(s, conds.length); conds.push({ s, V: sh.V || 0, fl: !!sh.fl, Q: sh.Qf || 0 }); } });
  for (let c = 0; c < n; c++) {
    const s = A.owner[c], sh = s >= 0 ? S.shapes[s] : null;
    if (sh && isCond(sh)) { cv[c] = sh.fl ? 0 : sh.V || 0; cid[c] = cnum.get(s); continue; }
    er[c] = sh ? MAT[sh.mat].er : med; rho[c] = sh ? sh.rq || 0 : 0;
  }
  // true conductor outlines: along the line between a free cell's centre and a conductor neighbour's, bisect for the
  // point where the topmost shape becomes a conductor (Shortley–Weller wall fraction)
  if (S.elec.smooth !== false && conds.length) {
    const condAt = (x, y) => { const s = topAt(x, y); return s >= 0 && isCond(S.shapes[s]); };
    for (let c = 0; c < n; c++) {
      if (Number.isFinite(cv[c])) continue;
      const i = c % nx, j = Math.floor(c / nx), px = (i + 0.5) * dx, py = (j + 0.5) * dy;
      [[-1, 0], [1, 0], [0, -1], [0, 1]].forEach(([di, dj], d) => {
        const ni = i + di, nj = j + dj; if (ni < 0 || nj < 0 || ni >= nx || nj >= ny || !Number.isFinite(cv[nj * nx + ni])) return;
        let lo = 0, hi = 1;
        for (let k = 0; k < 30; k++) { const t = 0.5 * (lo + hi); if (condAt(px + t * di * dx, py + t * dj * dy)) hi = t; else lo = t; }
        wall[4 * c + d] = 0.5 * (lo + hi);
      });
    }
  }
  // a fixed-potential side only counts as an electrode where it touches free cells
  const sideCells = k => k < 2 ? Array.from({ length: ny }, (_, j) => j * nx + (k === 0 ? 0 : nx - 1)) : Array.from({ length: nx }, (_, i) => (k === 2 ? 0 : ny - 1) * nx + i);
  const rz = elecRZ(), sideFree = [0, 1, 2, 3].map(k => !(rz && k === 0) && sideCells(k).some(c => !Number.isFinite(cv[c])));
  const st = Float64Array.from(S.elec.sides.map(s => s.t)), sa = Float64Array.from(S.elec.sides.map(s => s.a));
  if (rz) { st[0] = 0; sa[0] = 0; } // the axis
  // floating conductors: a fixed charge (C/m, or C in round mode), the potential found by the solve
  const fq = Float64Array.from(conds, k => k.fl ? k.Q : NaN);
  return { er, rho, cv, cid, wall, conds, sideFree, st, sa, rz, fq };
}
const elecJob = (A, X) => ({ g: A.g, er: X.er, rho: X.rho, cv: X.cv, cid: X.cid, wall: X.wall, st: X.st, sa: X.sa, nc: X.conds.length, rz: X.rz ? 1 : 0, fq: X.fq });
// the solve's output (jobs.js electro) with names
function elecResult(A, X, out) {
  const g = out.info, info = { ok: g[0] === 1, cg: g[1], res: g[2], energy: g[3], bal: g[4], nunk: g[5], anch: g[6] === 1, free: g[7], sideQ: g.slice(8, 12), nc: g[12] };
  const R = { A, X, phi: out.phi, ex: out.ex, ey: out.ey, emag: out.emag, Q: out.Q, Vc: out.Vc || X.conds.map(c => c.V), info };
  R.floats = X.conds.map((c, k) => c.fl ? { s: c.s, k, Q: c.Q, V: R.Vc[k] } : null).filter(Boolean);
  let em = 0, ec = -1; for (let c = 0; c < A.n; c++) if (R.emag[c] > em) { em = R.emag[c]; ec = c; }
  R.emax = em; R.emaxAt = ec; R.groups = elecGroups(R); R.cap = elecCap(R);
  return R;
}
function runElec(A) { const X = elecArrays(A); return elecResult(A, X, WSJobs.electro(W, elecJob(A, X), () => {})); }
async function elecSolveJob(A, onp) { const X = elecArrays(A); return elecResult(A, X, await runJob('electro', elecJob(A, X), onp)); }
// everything held at a fixed potential (conductors, and fixed-potential sides that touch the field), grouped by potential with its charge
function elecGroups(R) {
  const g = new Map(), add = (V, Q, what) => { const k = +V.toPrecision(12), e = g.get(k) || { V, Q: 0, items: [] }; e.Q += Q; e.items.push(what); g.set(k, e); };
  R.X.conds.forEach((c, k) => { if (!c.fl) add(c.V, R.Q[k], `shape ${c.s + 1}`); });
  S.elec.sides.forEach((sd, k) => { if (sd.t === 1 && R.X.sideFree[k]) add(sd.a, R.info.sideQ[k], `${SIDE_NAMES[k]} side`); });
  return [...g.values()].sort((a, b) => a.V - b.V);
}
// capacitance per metre of depth: defined when exactly two potentials face each other and no other charge is around
const freeCharge = () => S.shapes.some(sh => !isCond(sh) && sh.rq) || S.elec.sides.some((sd, k) => sd.t === 2 && sd.a && !(elecRZ() && k === 0));
function elecCap(R) {
  if (!R.info.ok || freeCharge()) return NaN;
  const charged = R.floats.filter(f => f.Q !== 0);
  // a charged floating conductor against one fixed potential: C = Q/(V − V₀)
  if (charged.length === 1 && R.floats.length === 1 && R.groups.length === 1) return charged[0].Q / (charged[0].V - R.groups[0].V);
  // two fixed potentials (uncharged floating conductors between them only change the field's path)
  if (charged.length || R.groups.length !== 2) return NaN;
  const [lo, hi] = R.groups; return hi.Q / (hi.V - lo.V);
}
function solveElec() {
  if (S.physics !== 'elec' || !cur) return;
  elec = runElec(cur); elecStamp++;
  elec.case = detectElecCase();
  elec.err = elec.case && elec.info.ok ? elecError(elec.case, elec) : null;
  elecRange();
}
const elecValues = (R = elec) => ({ phi: R.phi, emag: R.emag, ex: R.ex, ey: R.ey }[S.elec.view] || R.phi);
const SEQ_ELEC = lut(['#2a1d04', '#4d3407', '#7a520b', '#a8720f', '#d28e05', '#f0bd4f', '#fff1cf']); // |E| (one hue, dark → light)
const elecLut = () => S.elec.view === 'emag' ? SEQ_ELEC : DIVERGING;
function elecRange() {
  if (!elec) return;
  let lo = Infinity, hi = -Infinity;
  for (const v of elec.phi) if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  if (!(hi - lo > 1e-12 * Math.max(1, Math.abs(hi)))) { const m = Number.isFinite(lo) ? lo : 0; lo = m - 1; hi = m + 1; }
  prange = [lo, hi];
  if (S.elec.view === 'phi') erange = prange;
  else { // corners make the field infinite in theory: stretch the colours over 99% of the cells
    const a = percentileAbs(elecValues(), 0.99) || 1;
    erange = S.elec.view === 'emag' ? [0, a] : [-a, a];
  }
}
// is cell c within two cells of a corner of a (non-circular) conductor, away from the box sides? There the exact field is infinite
function nearCondCorner(A, c) {
  const g = A.g, x = (c % g.nx + 0.5) * g.dx, y = (Math.floor(c / g.nx) + 0.5) * g.dy, W = g.nx * g.dx, H = g.ny * g.dy, r = 2.5 * Math.max(g.dx, g.dy), e = 1e-9 * Math.max(W, H);
  return S.shapes.some(sh => isCond(sh) && !circleOf(sh) && sh.pts.some(([px, py]) => px > e && px < W - e && py > e && py < H - e && Math.hypot(px - x, py - y) < r));
}
// a polygon that is a circle (≥ 24 corners, all at one distance from their centre)
function circleOf(sh) {
  const n = sh.pts.length; if (n < 24) return null;
  const cx = sh.pts.reduce((a, p) => a + p[0], 0) / n, cy = sh.pts.reduce((a, p) => a + p[1], 0) / n, rs = sh.pts.map(p => Math.hypot(p[0] - cx, p[1] - cy)), R = rs.reduce((a, b) => a + b, 0) / n;
  return rs.every(r => Math.abs(r - R) < 1e-4 * R) ? { cx, cy, R, n } : null; // share links keep 6 digits
}
// Exact plane capacitor of layers across the gap (from the plate at v0, s = 0, to the plate at v1, s = L): in layer i,
// D' = ρ_i and φ' = −D/(ε₀ε_i), integrated exactly (piecewise quadratic); the same as core/src/electro.rs Layered.
function layered(edges, er, rho, v0, v1) {
  const at = (s, d0) => { let phi = v0, d = d0; for (let i = 0; i < er.length; i++) { const a = edges[i], b = edges[i + 1], e = Math.min(s, b) - a; if (e <= 0) break;
    phi -= (d * e + 0.5 * rho[i] * e * e) / (EPS0 * er[i]); d += rho[i] * (b - a); if (s <= b) break; } return phi; };
  const L = edges[edges.length - 1], f0 = at(L, 0), f1 = at(L, 1), d0 = (v1 - f0) / (f1 - f0);
  return { phi: s => at(s, d0), sigma0: d0, cap: 1 / er.reduce((a, e, i) => a + (edges[i + 1] - edges[i]) / (EPS0 * e), 0) };
}
function detectElecCase() {
  const sd = S.elec.sides, conds = S.shapes.filter(isCond), rz = elecRZ();
  if (conds.every(sh => sh.fl)) { // no conductors, or only floating metal bands between the plates
    // plates: one pair of opposite sides at fixed potentials, the other pair insulating, every shape a band right across
    // (round: only the bottom and top can be plates, the axis counts as insulating: a disc capacitor)
    for (const [p, q, ax] of [[2, 3, 'y'], [0, 1, 'x']]) {
      const o = ax === 'y' ? [0, 1] : [2, 3], L = ax === 'y' ? S.H : S.W, st = k => rz && k === 0 ? 0 : sd[k].t;
      if (rz && ax === 'x') continue;
      if (sd[p].t !== 1 || sd[q].t !== 1 || st(o[0]) !== 0 || st(o[1]) !== 0) continue;
      const bands = S.shapes.map(sh => { const xs = sh.pts.map(v => v[0]), ys = sh.pts.map(v => v[1]), [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
        return ax === 'y' ? (isBox(sh, 0, y0, S.W, y1) ? [y0, y1] : null) : (isBox(sh, x0, 0, x1, S.H) ? [x0, x1] : null); });
      if (bands.some(b => !b)) continue;
      const cuts = [...new Set([0, L, ...bands.flat()].map(v => Math.min(L, Math.max(0, v))))].sort((a, b) => a - b), layers = [];
      for (let k = 0; k + 1 < cuts.length; k++) {
        const a = cuts[k], b = cuts[k + 1]; if (b - a <= 1e-12 * L) continue;
        const m = 0.5 * (a + b); let s = -1; for (let i = bands.length - 1; i >= 0; i--) if (bands[i][0] < m && m < bands[i][1]) { s = i; break; }
        const metal = s >= 0 && isCond(S.shapes[s]), er = metal ? NaN : s >= 0 ? MAT[S.shapes[s].mat].er : mediumNow().er, rho = s >= 0 && !metal ? S.shapes[s].rq || 0 : 0, last = layers[layers.length - 1];
        if (last && last.metal === metal && (metal ? last.s === s : last.er === er && last.rho === rho)) last.b = b; else layers.push({ a, b, er, rho, metal, s, name: s >= 0 ? MAT[S.shapes[s].mat].name.toLowerCase() : mediumNow().name });
      }
      if (layers.some(l => l.metal)) { const fc = floatPlatesCase(layers, p, q, ax, L, rz); if (fc) return fc; continue; }
      const charged = layers.some(l => l.rho);
      if (sd[p].a === sd[q].a && !charged) continue; // no field at all
      const g = dims(S.N), h = ax === 'y' ? g.dy : g.dx, onFaces = layers.every(l => Math.abs(l.a / h - Math.round(l.a / h)) < 1e-6);
      const ex = layered([0, ...layers.map(l => l.b)], layers.map(l => l.er), layers.map(l => l.rho), sd[p].a, sd[q].a);
      if (rz) return { kind: 'plates', badge: 'exact', ax, p, q, L, layers, ex, charged, onFaces, width: Math.PI * S.W * S.W,
        name: `${layers.length > 1 ? 'Layered disc' : 'Disc'} capacitor${charged ? ' with charged layers' : ''}`,
        formula: `Round plates of radius R = ${fmtLen(S.W)} on the bottom (${fmtV(sd[p].a)}) and top (${fmtV(sd[q].a)}); the insulating rim means no field leaks out sideways (no fringing), so every ring sees the same straight field as wide plates. ${layers.length} layer${layers.length > 1 ? 's' : ''} across the gap (${layers.map(l => `${l.name}, ε_r ${l.er}${l.rho ? `, ρ ${fmtSI(l.rho, 'C/m³')}` : ''}`).join('; ')}). ${charged ? '' : 'C = ε₀πR²/Σ(t/ε_r) for the whole disc: this checks the ring areas and volumes of the round solve.'}` };
      return { kind: 'plates', badge: 'exact', ax, p, q, L, layers, ex, charged, onFaces, width: ax === 'y' ? S.W : S.H,
        name: `${layers.length > 1 ? 'Layered' : 'Parallel-plate'} capacitor${charged ? ' with charged layers' : ''}`,
        formula: `Plates on the ${SIDE_NAMES[p]} (${fmtV(sd[p].a)}) and ${SIDE_NAMES[q]} (${fmtV(sd[q].a)}) sides; the insulating sides are symmetry lines, so the plates act as infinitely wide. ${layers.length} layer${layers.length > 1 ? 's' : ''} across the gap (${layers.map(l => `${l.name}, ε_r ${l.er}${l.rho ? `, ρ ${fmtSI(l.rho, 'C/m³')}` : ''}`).join('; ')}): D is the same through every uncharged layer, φ is straight in each and its slope D/(ε₀ε_r) drops in the better dielectric${charged ? '; a charged layer bends it into a parabola' : ''}. ${charged ? '' : 'C = ε₀·width/Σ(t/ε_r) per metre of depth.'}` };
    }
    return null;
  }
  // round: a spherical capacitor, a metal box filling the domain (the outer sphere's metal), a dielectric sphere on it and a
  // metal sphere at its centre, both centred on the axis
  if (rz) {
    if (S.shapes.length !== 3) return null;
    const [o, d, i] = S.shapes, cd = axisCircleOf(d), ci = axisCircleOf(i), tol = 1e-5 * Math.max(S.W, S.H);
    if (!(isCond(o) && isBox(o, 0, 0, S.W, S.H) && !isCond(d) && !d.rq && isCond(i) && cd && ci && near(cd.cy, ci.cy, tol) && ci.R < cd.R
      && cd.cy - cd.R > -tol && cd.cy + cd.R < S.H + tol && cd.R < S.W + tol && !o.fl && (i.fl ? (i.Qf || 0) !== 0 : (i.V || 0) !== (o.V || 0)))) return null;
    const er = MAT[d.mat].er, a = ci.R, b = cd.R, Cex = 4 * Math.PI * EPS0 * er * a * b / (b - a);
    return { kind: 'sphere', badge: 'exact', a, b, cy: ci.cy, er, fl: !!i.fl, Va: i.fl ? (o.V || 0) + (i.Qf || 0) / Cex : i.V || 0, Vb: o.V || 0, inner: 2, outer: 0, Cex, Ciso: 4 * Math.PI * EPS0 * a,
      name: i.fl ? 'Charged floating sphere' : 'Spherical capacitor (a charged sphere)', formula: `${i.fl ? `An isolated metal sphere carrying ${fmtSI(i.Qf || 0, 'C')} rises to V_a = V_b + Q/C = ${fmtV((o.V || 0) + (i.Qf || 0) / Cex)}. ` : ''}A metal sphere of radius a = ${fmtLen(a)} at ${i.fl ? 'that potential' : fmtV(i.V || 0)} inside a grounded spherical shell of radius b = ${fmtLen(b)} at ${fmtV(o.V || 0)}, filled with ${MAT[d.mat].name.toLowerCase()} (ε_r ${er}), both centred on the axis: by Gauss, φ(ρ) = V_b + (V_a − V_b)(1/ρ − 1/b)/(1/a − 1/b) at distance ρ from the centre, and <b>C = 4πε₀ε_r·ab/(b − a)</b> for the whole sphere. As b grows this tends to the isolated sphere's 4πε₀a = ${fmtSI(4 * Math.PI * EPS0 * a, 'F')}. The circles are compared as true circles.` };
  }
  // coax: a metal box filling the domain, a dielectric disc on it, a metal disc at its centre
  if (S.shapes.length === 3) {
    const [o, d, i] = S.shapes, cd = circleOf(d), ci = circleOf(i), tol = 1e-5 * Math.max(S.W, S.H);
    if (isCond(o) && isBox(o, 0, 0, S.W, S.H) && !isCond(d) && !d.rq && isCond(i) && cd && ci && near(cd.cx, ci.cx, tol) && near(cd.cy, ci.cy, tol) && ci.R < cd.R
      && cd.cx - cd.R > -tol && cd.cy - cd.R > -tol && cd.cx + cd.R < S.W + tol && cd.cy + cd.R < S.H + tol && !o.fl && (i.fl ? (i.Qf || 0) !== 0 : (i.V || 0) !== (o.V || 0))) {
      const er = MAT[d.mat].er, a = ci.R, b = cd.R, Cex = 2 * Math.PI * EPS0 * er / Math.log(b / a);
      return { kind: 'coax', badge: 'exact', a, b, cx: ci.cx, cy: ci.cy, er, fl: !!i.fl, Va: i.fl ? (o.V || 0) + (i.Qf || 0) / Cex : i.V || 0, Vb: o.V || 0, inner: 2, outer: 0, Cex, M: Math.min(ci.n, cd.n),
        name: i.fl ? 'Charged floating core in a cable' : 'Coaxial capacitor (a cable)', formula: `${i.fl ? `An isolated core carrying ${fmtSI(i.Qf || 0, 'C/m')} rises to V_a = V_b + Q/C = ${fmtV((o.V || 0) + (i.Qf || 0) / Cex)}. ` : ''}Inner conductor radius a = ${fmtLen(a)} at ${fmtV(i.V || 0)}, outer radius b = ${fmtLen(b)} at ${fmtV(o.V || 0)}, filled with ${MAT[d.mat].name.toLowerCase()} (ε_r ${er}): φ(r) = V_b + (V_a − V_b)·ln(b/r)/ln(b/a), C = 2πε₀ε_r/ln(b/a) per metre. The circles are drawn as ${Math.min(ci.n, cd.n)}-sided polygons and compared as circles.` };
    }
  }
  return null;
}
// plates with floating metal slabs right across (each its own fixed charge) and uncharged dielectric layers between: the
// gaps are capacitors in a chain, C = 1/Σ(t/ε) per unit area, meeting at the slabs, so σ_k = C_k−1(V_k − V_k−1) + C_k(V_k − V_k+1)
// gives every slab's potential (a tridiagonal system), and φ is straight in each layer of each gap
function floatPlatesCase(layers, p, q, ax, L, rz) {
  const sd = S.elec.sides;
  if (layers[0].metal || layers[layers.length - 1].metal || layers.some(l => !l.metal && l.rho)) return null;
  const width = rz ? Math.PI * S.W * S.W : ax === 'y' ? S.W : S.H, regs = layers.filter(l => l.metal), m = regs.length;
  // elastance (1/C per unit area) of each gap between consecutive metal surfaces (plate, slabs, plate)
  const gaps = Array.from({ length: m + 1 }, () => 0); let g = 0;
  layers.forEach(l => { if (l.metal) g++; else gaps[g] += (l.b - l.a) / (EPS0 * l.er); });
  const sig = regs.map(r => (S.shapes[r.s].Qf || 0) / width), V0 = sd[p].a, V1 = sd[q].a;
  // Thomas algorithm on the slabs' equations
  const a = [], b = [], c = [], d = [];
  for (let k = 0; k < m; k++) { const cl = 1 / gaps[k], cr = 1 / gaps[k + 1]; a.push(-cl); b.push(cl + cr); c.push(-cr); d.push(sig[k] + (k === 0 ? cl * V0 : 0) + (k === m - 1 ? cr * V1 : 0)); }
  for (let k = 1; k < m; k++) { const w = a[k] / b[k - 1]; b[k] -= w * c[k - 1]; d[k] -= w * d[k - 1]; }
  const V = new Array(m); for (let k = m - 1; k >= 0; k--) V[k] = (d[k] - (k < m - 1 ? c[k] * V[k + 1] : 0)) / b[k];
  const nodes = [V0, ...V, V1];
  const phi = s => { let gi = 0, at = nodes[0];
    for (const l of layers) { if (l.metal) { gi++; at = nodes[gi]; if (s <= l.b) return at; continue; }
      const D = (nodes[gi] - nodes[gi + 1]) / gaps[gi], e = Math.min(s, l.b) - l.a; at -= D * e / (EPS0 * l.er); if (s <= l.b) return at; }
    return at; };
  const gd = dims(S.N), h = ax === 'y' ? gd.dy : gd.dx, onFaces = layers.every(l => Math.abs(l.a / h - Math.round(l.a / h)) < 1e-6);
  const names = regs.map(r => `shape ${r.s + 1}`);
  return { kind: 'fplates', badge: 'exact', ax, p, q, L, layers, regs, Vf: V, phi, onFaces, width,
    name: `Floating ${m > 1 ? `plates (${m})` : 'plate'} in a ${rz ? 'disc' : 'parallel-plate'} capacitor`,
    formula: `Plates on the ${SIDE_NAMES[p]} (${fmtV(V0)}) and ${SIDE_NAMES[q]} (${fmtV(V1)}) sides with ${m > 1 ? `${m} isolated metal slabs` : 'an isolated metal slab'} right across the gap (${names.map((n, k) => `${n}: charge ${fmtSI(S.shapes[regs[k].s].Qf || 0, elecU().C)}`).join('; ')}). The gaps are capacitors in a chain, C = ε₀/Σ(t/ε_r) per unit area each, meeting at the slabs: each slab's charge is what its two gaps hold, σ = C₁(V − V₁) + C₂(V − V₂), which fixes its potential (exact: ${V.map(v => fmtV(v)).join(', ')}). An uncharged slab just sits at the potential the field had there.` };
}
function elecError(cs, R) {
  const { nx, dx, dy } = R.A.g, free = c => Number.isFinite(R.ex[c]);
  if (cs.kind === 'fplates') {
    const V0 = S.elec.sides[cs.p].a, nodes = [V0, S.elec.sides[cs.q].a, ...cs.Vf], span = Math.max(...nodes) - Math.min(...nodes) || 1;
    let e = 0;
    for (let c = 0; c < R.A.n; c++) { if (!free(c)) continue; const s = cs.ax === 'y' ? (Math.floor(c / nx) + 0.5) * dy : (c % nx + 0.5) * dx; e = Math.max(e, Math.abs(R.phi[c] - cs.phi(s))); }
    const found = cs.regs.map(r => R.Vc[R.X.conds.findIndex(k => k.s === r.s)]), ev = Math.max(...found.map((v, k) => Math.abs(v - cs.Vf[k])));
    return { main: Math.max(e, ev) / span, label: 'max potential error (field and floating plates), of the largest potential difference', C: NaN, Cex: NaN,
      extra: `Floating potential${found.length > 1 ? 's' : ''} found ${found.map(v => fmtV(v)).join(', ')} vs exact ${cs.Vf.map(v => fmtV(v)).join(', ')}; the field within ${fmtV(e)} everywhere. Each slab's charge comes back as set (mismatch ${(Math.max(...cs.regs.map(r => Math.abs(R.Q[R.X.conds.findIndex(k => k.s === r.s)] - (S.shapes[r.s].Qf || 0)))) / (Math.max(...R.info.sideQ.map(Math.abs)) || 1)).toExponential(1)} of the plates' charge). ${cs.onFaces ? 'Every surface falls on a cell face, so the straight-line potential is reproduced exactly: what is left is round-off.' : '<span class="badge warn">off-grid layer</span> A surface cuts through cells: refine the grid or snap it to a cell face.'}` };
  }
  if (cs.kind === 'plates') {
    let e = 0, span = 0;
    for (let c = 0; c < R.A.n; c++) { if (!free(c)) continue; const s = cs.ax === 'y' ? (Math.floor(c / nx) + 0.5) * dy : (c % nx + 0.5) * dx, v = cs.ex.phi(s);
      e = Math.max(e, Math.abs(R.phi[c] - v)); span = Math.max(span, Math.abs(v - S.elec.sides[cs.p].a)); }
    const sideQ = R.info.sideQ[cs.p], Vp = S.elec.sides[cs.p].a, Vq = S.elec.sides[cs.q].a, u = elecU();
    const capTxt = cs.charged ? `plate charge ${fmtSI(sideQ, u.C)} vs exact ${fmtSI(cs.ex.sigma0 * cs.width, u.C)}` : `C = ${fmtSI(sideQ / (Vp - Vq), u.F)} (from the plate's charge) vs exact ${fmtSI(cs.ex.cap * cs.width, u.F)}, and 2W/ΔV² = ${fmtSI(2 * R.info.energy / (Vp - Vq) ** 2, u.F)}`;
    return { main: e / (span || 1), label: 'max potential error, of the largest potential difference', C: cs.charged ? NaN : sideQ / (Vp - Vq), Cex: cs.charged ? NaN : cs.ex.cap * cs.width,
      extra: `${fmtV(e)} at worst. ${capTxt}. ${cs.charged ? 'A charged layer gives a parabola, which the cells follow to second order.' : cs.onFaces ? 'Every layer boundary falls on a cell face, so the straight-line potential is reproduced exactly: what is left is round-off.' : '<span class="badge warn">off-grid layer</span> A layer boundary cuts through cells, which then mix the two materials: refine the grid or snap the layer to a cell face.'}` };
  }
  if (cs.kind === 'sphere') {
    let e = 0; const dV = cs.Va - cs.Vb, ex = r => cs.Vb + dV * (1 / r - 1 / cs.b) / (1 / cs.a - 1 / cs.b);
    for (let c = 0; c < R.A.n; c++) { if (!free(c)) continue; const r = Math.hypot((c % nx + 0.5) * dx, (Math.floor(c / nx) + 0.5) * dy - cs.cy); if (r > cs.a && r < cs.b) e = Math.max(e, Math.abs(R.phi[c] - ex(r))); }
    const ki = R.X.conds.findIndex(k => k.s === cs.inner), qi = R.Q[ki], qo = R.Q[R.X.conds.findIndex(k => k.s === cs.outer)], C = qi / (cs.fl ? R.Vc[ki] - cs.Vb : dV);
    return { main: Math.abs(C / cs.Cex - 1), label: 'capacitance error', C, Cex: cs.Cex,
      extra: `${cs.fl ? `Floating potential found ${fmtV(R.Vc[ki])} vs exact ${fmtV(cs.Va)}. ` : ''}C = ${fmtSI(C, 'F')} vs exact ${fmtSI(cs.Cex, 'F')} for the whole sphere (an isolated sphere of the same size would have ${fmtSI(cs.Ciso, 'F')}). Potential within ${(100 * e / Math.abs(dV)).toPrecision(2)}% of ΔV everywhere between the spheres. Charge ${fmtSI(qi, 'C')} on the inner sphere, ${fmtSI(qo, 'C')} on the shell (equal and opposite).${S.elec.smooth === false ? ' <span class="badge warn">staircase</span> The spheres are whole cells here: tick smooth conductors for their true outlines.' : ''}` };
  }
  let e = 0; const dV = cs.Va - cs.Vb;
  for (let c = 0; c < R.A.n; c++) { if (!free(c)) continue; const r = Math.hypot((c % nx + 0.5) * dx - cs.cx, (Math.floor(c / nx) + 0.5) * dy - cs.cy);
    if (r > cs.a && r < cs.b) e = Math.max(e, Math.abs(R.phi[c] - (cs.Vb + dV * Math.log(cs.b / r) / Math.log(cs.b / cs.a)))); }
  const ki = R.X.conds.findIndex(k => k.s === cs.inner), qi = R.Q[ki], qo = R.Q[R.X.conds.findIndex(k => k.s === cs.outer)], C = qi / (cs.fl ? R.Vc[ki] - cs.Vb : dV);
  return { main: Math.abs(C / cs.Cex - 1), label: 'capacitance error', C, Cex: cs.Cex,
    extra: `${cs.fl ? `Floating potential found ${fmtV(R.Vc[ki])} vs exact ${fmtV(cs.Va)}. ` : ''}C = ${fmtSI(C, 'F/m')} vs exact ${fmtSI(cs.Cex, 'F/m')} per metre of cable. Potential within ${(100 * e / Math.abs(dV)).toPrecision(2)}% of ΔV everywhere between the conductors. Charge ${fmtSI(qi, 'C/m')} on the inner conductor, ${fmtSI(qo, 'C/m')} on the outer (equal and opposite: every field line runs from one to the other).${S.elec.smooth === false ? ' <span class="badge warn">staircase</span> The conductors are whole cells here: tick smooth conductors for their true outlines.' : ''}` };
}
function drawElec(x0, y0, wpx, hpx) {
  const R = elec, { nx, ny, dx, dy } = R.A.g, vals = elecValues(), L = elecLut(), [lo, hi] = erange, inv = 255 / (hi - lo), mat = S.view === 'mat';
  off.width = nx; off.height = ny;
  const img = offCtx.createImageData(nx, ny), px = img.data;
  for (let r2 = 0; r2 < ny; r2++) {
    const j = ny - 1 - r2;
    for (let i = 0; i < nx; i++) {
      const c = j * nx + i, o = 4 * (r2 * nx + i), s = R.A.owner[c];
      if (mat || !Number.isFinite(vals[c])) {
        const col = s >= 0 ? MAT[S.shapes[s].mat].col : '#1a1a1a', k = mat ? 1 : 0.55;
        px[o] = parseInt(col.slice(1, 3), 16) * k; px[o + 1] = parseInt(col.slice(3, 5), 16) * k; px[o + 2] = parseInt(col.slice(5, 7), 16) * k; px[o + 3] = 255; continue;
      }
      const q = Math.max(0, Math.min(255, Math.round((vals[c] - lo) * inv)));
      px[o] = L[3 * q]; px[o + 1] = L[3 * q + 1]; px[o + 2] = L[3 * q + 2]; px[o + 3] = 255;
    }
  }
  offCtx.putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = S.smooth;
  ctx.drawImage(off, x0, y0, wpx, hpx);
  // equipotentials and arrows of E = −∇φ (in the dielectrics and the medium; conductors have no field inside)
  if (!mat && (S.iso || S.hflux)) drawIsoFlux(R.phi, nx, ny, dx, dy, c => Number.isFinite(R.ex[c]) ? 1 : 0, ...prange);
}
function drawElecSides() {
  ctx.font = '600 11px system-ui';
  for (let k = 0; k < 4; k++) {
    if (k === 0 && elecRZ()) { drawAxisSide(); ctx.font = '600 11px system-ui'; continue; }
    const [P0, Q0] = sideEnds(k), [ax, ay] = toPx(...P0), [bx, by] = toPx(...Q0), sd = S.elec.sides[k], col = EBC[sd.t].col, sel = S.sel && S.sel.side === k;
    if (sel) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 8; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); }
    ctx.strokeStyle = col; ctx.lineWidth = 4; ctx.setLineDash(sd.t === 0 ? [8, 5] : []);
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); ctx.setLineDash([]);
    if (sd.t === 0 || (elec && !elec.X.sideFree[k])) continue; // a metal shape covers the whole side: its label says enough
    const txt = sd.t === 1 ? fmtV(sd.a) : `σ ${fmtSI(sd.a, 'C/m²')}`, mx = (ax + bx) / 2, my = (ay + by) / 2, n = [[1, 0], [-1, 0], [0, -1], [0, 1]][k];
    ctx.fillStyle = col; ctx.textAlign = k === 0 ? 'left' : k === 1 ? 'right' : 'center';
    ctx.fillText(txt, mx + n[0] * 8, my + n[1] * 10 + (k === 3 ? 0 : k === 2 ? 4 : 4));
  }
}
function setElecSide(k, obj) { if (k === 0 && elecRZ()) { flash('In round mode the left side is the axis: it has no condition to set.'); return; } S.elec.sides[k] = obj; S.touched.edges = true; S.sel = { side: k }; solveElec(); renderAll(); saveHash(); }

// ---------------------------------------------------------------- magnetostatics
// −∇·(ν∇A) = J + ∇×(νB_r), ν = 1/(μ₀μ_r), for the z-component of the vector potential A (Wb/m); B = ∇×A lies in the
// slice and lines of constant A are field lines. Like the electric field, the box is the domain, filled with air or vacuum.
// Metal shapes can carry a current along z (spread evenly over the shape), iron and steel have a large μ_r, NdFeB shapes
// are permanent magnets with a remanence B_r in the direction set in the Inspector. Solved by the core's shared elliptic
// solver; geometry reaches it as plain per-cell arrays (magArrays), like electrostatics.
// Side codes on the page: 0 the field runs along the side (A held at a), 1 the field crosses at right angles (∂A/∂n = 0),
// 2 a uniform applied field B₀ along the side (A held at that field's value there).
const MGBC = [
  { name: 'Field along the side', col: '#c45ad6', p: [['a', 'A', 'Wb/m', 'Vector potential held on this side (0 on every such side keeps the field in the box). Two sides at different A let that much flux per metre through between them']], def: () => ({ t: 0, a: 0 }) },
  { name: 'Field crosses', col: '#9c9c9c', def: () => ({ t: 1, a: 0 }) },
  { name: 'Applied field', col: '#00a888', p: [['a', 'B₀', 'T', 'Uniform field along this side: up (+y) on the left and right sides, to the right (+x) on the bottom and top. Give the opposite side the same B₀']], def: () => ({ t: 2, a: 0.01 }) },
];
// shape outlines in the Magnetism tab: what each shape does to the field
const MAGEDGE = [{ name: 'no current', col: '#9c9c9c' }, { name: 'carries a current', col: '#e76624' }, { name: 'permanent magnet', col: '#c45ad6' }, { name: 'iron (guides the field)', col: '#8fb8d8' }];
const MAGMEDIA = { air: { name: 'air', mu: 1.00000037 }, vacuum: { name: 'vacuum', mu: 1 } };
const defaultMag = () => ({ view: 'bmag', medium: 'air', rz: false, sides: [0, 1, 2, 3].map(() => ({ t: 0, a: 0 })) });
// the side list as the Inspector shows it: round, "A" is the flux 2πrA_φ through the circle (Wb), and an applied field runs
// along the axis, set on the outer (right) side only
const mgbcList = () => !magRZ() ? MGBC : [
  { ...MGBC[0], p: [['a', 'Φ', 'Wb', 'Flux through the circle this side traces as it spins round the axis (0 keeps the field in the box). On the top and bottom sides keep it 0']] },
  MGBC[1],
  { ...MGBC[2], p: [['a', 'B₀', 'T', 'Uniform field along the axis (up, +z, for positive B₀), driven by a sheet of current round the outer side. Only on the right side; let the top and bottom cross']] }];
const magU = () => magRZ() ? { J: 'J', H: 'H', per: 'for the whole object' } : { J: 'J/m', H: 'H/m', per: 'per metre of length' };
S.mag = defaultMag();
const MU0 = W.ws_mu0();
const muOf = k => MAT[k].mu ?? 1;
const isMagnet = sh => !!MAT[sh.mat].br;
const carries = sh => !!MAT[sh.mat].cond && !isMagnet(sh); // metals can carry a current
const magMedium = () => MAGMEDIA[S.mag.medium] || MAGMEDIA.air;
const fmtB = v => fmtSI(v, 'T'), fmtA = v => fmtSI(v, magRZ() ? 'Wb' : 'Wb/m'), fmtI = v => fmtSI(v, 'A');
let mag = null, mrange = [0, 1], arange = [0, 1], magStamp = 0;
// A on side k of a uniform field B₀ running along it: left/right B₀ points +y, A = −B₀(x − W/2); bottom/top +x, A = B₀(y − H/2)
const appliedA = (k, b0) => [b0 * S.W / 2, -b0 * S.W / 2, -b0 * S.H / 2, b0 * S.H / 2][k];
function magSides() {
  const st = new Float64Array(4), sa = new Float64Array(4);
  if (magRZ()) {
    // round: ψ = rA_φ is held at Φ/2π; an applied axial field is the sheet current H_t = B₀/(μ₀μ_r) round the outer side
    S.mag.sides.forEach((sd, k) => {
      if (k === 0 || sd.t === 1) return;
      if (sd.t === 0) { st[k] = 1; sa[k] = (sd.a || 0) / (2 * Math.PI); }
      else if (k === 1) { st[k] = 2; sa[k] = (sd.a || 0) / (MU0 * magMedium().mu); }
    });
    st[0] = 1; sa[0] = 0; // the axis (the core holds ψ = 0 there whatever is sent)
    return { st, sa };
  }
  S.mag.sides.forEach((sd, k) => { if (sd.t === 1) return; st[k] = 1; sa[k] = sd.t === 0 ? sd.a || 0 : appliedA(k, sd.a || 0); });
  return { st, sa };
}
function magArrays(A) {
  const n = A.n, mur = new Float64Array(n), jz = new Float64Array(n), brx = new Float64Array(n), bry = new Float64Array(n), cnt = new Map(), area = A.g.dx * A.g.dy, med = magMedium().mu;
  for (let c = 0; c < n; c++) { const s = A.owner[c]; if (s >= 0) cnt.set(s, (cnt.get(s) || 0) + 1); }
  const coils = [], magnets = [];
  S.shapes.forEach((sh, s) => { if (carries(sh) && sh.I) coils.push({ s, I: sh.I, cells: cnt.get(s) || 0 }); if (isMagnet(sh)) magnets.push({ s, cells: cnt.get(s) || 0 }); });
  for (let c = 0; c < n; c++) {
    const s = A.owner[c], sh = s >= 0 ? S.shapes[s] : null;
    mur[c] = sh ? muOf(sh.mat) : med;
    if (sh && carries(sh) && sh.I) jz[c] = sh.I / (cnt.get(s) * area); // the whole current, however the grid cuts the shape
    if (sh && isMagnet(sh)) { const t = (sh.md ?? 90) * Math.PI / 180, br = MAT[sh.mat].br; brx[c] = br * Math.cos(t); bry[c] = br * Math.sin(t); }
  }
  return { mur, jz, brx, bry, coils, magnets, rz: magRZ(), ...magSides() };
}
const magJob = (A, X) => ({ g: A.g, mur: X.mur, jz: X.jz, brx: X.brx, bry: X.bry, st: X.st, sa: X.sa, rz: X.rz ? 1 : 0 });
function magResult(A, X, out) {
  const g = out.info, info = { ok: g[0] === 1, cg: g[1], res: g[2], energy: g[3], bal: g[4], nunk: g[5], anch: g[6] === 1, net: g[7], sideI: g.slice(8, 12) };
  const R = { A, X, Az: out.A, bx: out.bx, by: out.by, bmag: out.bmag, hx: out.hx, hy: out.hy, hmag: out.hmag, info };
  let bm = 0, bc = -1; for (let c = 0; c < A.n; c++) if (R.bmag[c] > bm) { bm = R.bmag[c]; bc = c; }
  R.bmax = bm; R.bmaxAt = bc; R.L = magInductance(R);
  return R;
}
function runMag(A) { const X = magArrays(A); return magResult(A, X, WSJobs.magneto(W, magJob(A, X), () => {})); }
async function magSolveJob(A, onp) { const X = magArrays(A); return magResult(A, X, await runJob('magneto', magJob(A, X), onp)); }
// inductance per metre of depth: one current I going out and coming back, no magnets, no applied field, every flux-line side at one A
function magInductance(R) {
  const cs = R.X.coils, up = cs.filter(c => c.I > 0).reduce((a, c) => a + c.I, 0), down = cs.filter(c => c.I < 0).reduce((a, c) => a + c.I, 0);
  const sd = S.mag.sides, along = new Set(sd.filter((s, k) => s.t === 0 && !(R.X.rz && k === 0)).map(s => s.a || 0));
  if (R.X.rz) { // round: one coil on its own; its current is ampere-turns NI, so this is L/N² (the inductance of one turn)
    if (!R.info.ok || cs.length !== 1 || R.X.magnets.length || sd.some((s, k) => k > 0 && s.t === 2 && s.a) || along.size > 1 || [...along][0]) return NaN;
    return 2 * R.info.energy / (cs[0].I * cs[0].I);
  }
  if (!R.info.ok || !(up > 0) || Math.abs(up + down) > 1e-9 * up || R.X.magnets.length || sd.some(s => s.t === 2 && s.a) || along.size > 1) return NaN;
  return 2 * R.info.energy / (up * up);
}
function solveMag() {
  if (S.physics !== 'mag' || !cur) return;
  mag = runMag(cur); magStamp++;
  mag.case = detectMagCase();
  mag.err = mag.case && mag.info.ok ? magError(mag.case, mag) : null;
  magRange();
}
const magValues = (R = mag) => ({ bmag: R.bmag, A: R.Az, bx: R.bx, by: R.by, hmag: R.hmag }[S.mag.view] || R.bmag);
const SEQ_MAG = lut(['#1a0a20', '#3a1347', '#5e1f72', '#87309a', '#ad48be', '#cc72d9', '#e8b0f0', '#fbeafd']); // |B|, |H| (one hue, dark → light)
const magLut = () => S.mag.view === 'bmag' || S.mag.view === 'hmag' ? SEQ_MAG : DIVERGING;
const magFmt = () => ({ A: fmtA, hmag: v => fmtSI(v, 'A/m') }[S.mag.view] || fmtB);
function magRange() {
  if (!mag) return;
  let lo = Infinity, hi = -Infinity;
  for (const v of mag.Az) if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  if (!(hi - lo > 1e-15 * Math.max(1e-12, Math.abs(hi)))) { const m = Number.isFinite(lo) ? lo : 0, d = Math.max(1e-12, Math.abs(m) * 1e-6); lo = m - d; hi = m + d; }
  arange = [lo, hi];
  if (S.mag.view === 'A') mrange = arange;
  else { // a sharp iron corner makes B infinite in theory: stretch the colours over 99% of the cells
    const a = percentileAbs(magValues(), 0.99) || 1e-12;
    mrange = S.mag.view === 'bmag' || S.mag.view === 'hmag' ? [0, a] : [-a, a];
  }
}
// where a shape's own cells are: the owned cell closest to their mean (for a ring: a cell on the ring)
function shapeSpot(A, s) {
  const { nx, dx, dy } = A.g; let sx = 0, sy = 0, k = 0;
  for (let c = 0; c < A.n; c++) if (A.owner[c] === s) { sx += (c % nx + 0.5) * dx; sy += (Math.floor(c / nx) + 0.5) * dy; k++; }
  if (!k) return null;
  const mx = sx / k, my = sy / k; let best = Infinity, at = null;
  for (let c = 0; c < A.n; c++) if (A.owner[c] === s) { const x = (c % nx + 0.5) * dx, y = (Math.floor(c / nx) + 0.5) * dy, d = Math.hypot(x - mx, y - my); if (d < best) { best = d; at = [x, y]; } }
  return at;
}
// exact |B| of a coax (or a toroid's cross-section): +I in r < a, −I back in b < r < c, uniform; the same as core/src/magneto.rs
function coaxB(r, a, b, c, I) { const k = MU0 * I / (2 * Math.PI); return r < a ? k * r / (a * a) : r < b ? k / r : r < c ? k / r * (c * c - r * r) / (c * c - b * b) : 0; }
const coaxL = (a, b, c) => { const c2 = c * c, b2 = b * b; return MU0 / (2 * Math.PI) * (0.25 + Math.log(b / a) + c2 * c2 * Math.log(c / b) / (c2 - b2) ** 2 - (3 * c2 - b2) / (4 * (c2 - b2))); };
const shieldFactor = (mu, a, b) => a > 0 ? 4 * mu * b * b / ((mu + 1) ** 2 * b * b - (mu - 1) ** 2 * a * a) : 2 * mu / (mu + 1);
const nonMag = sh => Math.abs(muOf(sh.mat) - 1) < 1e-3 && !isMagnet(sh);
// exact B_z on the axis of round coils of rectangular section (r1..r2, z1..z2, current density J round the axis); the same as
// core/src/magneto.rs coil_axis_b: the loop formula μ₀Ia²/2(a²+d²)^{3/2} integrated over the section
function coilAxisB(r1, r2, z1, z2, J, z) {
  const F = d => d === 0 ? 0 : d * Math.log((r2 + Math.hypot(r2, d)) / (r1 + Math.hypot(r1, d)));
  return 0.5 * MU0 * J * (F(z - z1) - F(z - z2));
}
// round mode: coils (rectangles away from or touching the axis, carrying a current) in empty space, far sides holding the field in
function detectMagRZ() {
  const sd = S.mag.sides, shapes = S.shapes, tol = 1e-9 * Math.max(S.W, S.H);
  if (!shapes.length || Math.abs(magMedium().mu - 1) > 1e-3 || sd.some((s, k) => k > 0 && (s.t === 2 || (s.t === 0 && s.a)))) return null;
  const coils = [];
  for (const sh of shapes) {
    if (!(carries(sh) && sh.I) || !nonMag(sh) || sh.pts.length !== 4) return null;
    const xs = sh.pts.map(p => p[0]), ys = sh.pts.map(p => p[1]), [r1, r2, z1, z2] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    if (!isBox(sh, r1, z1, r2, z2) || r1 < -tol || r2 > S.W - tol || z1 < tol || z2 > S.H - tol) return null;
    coils.push({ r1, r2, z1, z2, I: sh.I, J: sh.I / ((r2 - r1) * (z2 - z1)) });
  }
  const zlo = Math.min(...coils.map(c => c.z1)), zhi = Math.max(...coils.map(c => c.z2)), R = Math.max(...coils.map(c => c.r2));
  const d = Math.min(S.W, zlo, S.H - zhi), box = (R / d) ** 3;
  const g = dims(S.N), onFaces = coils.every(c => [c.r1 / g.dx, c.r2 / g.dx, c.z1 / g.dy, c.z2 / g.dy].every(v => Math.abs(v - Math.round(v)) < 1e-6));
  const c0 = coils[0], rm = c => 0.5 * (c.r1 + c.r2), zm = c => 0.5 * (c.z1 + c.z2);
  let name = 'Round coils on one axis';
  if (coils.length === 1) name = c0.z2 - c0.z1 > 2 * rm(c0) ? 'Finite solenoid' : 'Round coil (a current loop)';
  else if (coils.length === 2) { const [a, b] = coils; if (Math.abs(rm(a) - rm(b)) < 1e-6 * R && Math.abs(a.I - b.I) < 1e-9 * Math.abs(a.I) && Math.abs(Math.abs(zm(a) - zm(b)) - rm(a)) < 0.02 * rm(a)) name = 'Helmholtz pair'; }
  const zc = 0.5 * (zlo + zhi), Bc = coils.reduce((s, c) => s + coilAxisB(c.r1, c.r2, c.z1, c.z2, c.J, zc), 0);
  const helm = name === 'Helmholtz pair' ? `Two equal coils one radius apart: the field in the middle is the flattest two coils can make, close to (4/5)^{3/2}·μ₀NI/R = ${fmtB(0.8 ** 1.5 * MU0 * c0.I / rm(c0))} for thin coils.` : name === 'Finite solenoid' ? `A long solenoid would give μ₀nI = ${fmtB(MU0 * c0.I / (c0.z2 - c0.z1))} inside; the ends bring it down, to about half at each end.` : '';
  return { kind: 'axis', badge: 'exact', coils, zlo, zhi, R, Bc, zc, box, onFaces, name,
    formula: `${coils.length} round coil${coils.length > 1 ? 's' : ''} of rectangular section (${coils.map(c => `r ${fmtLen(c.r1)}–${fmtLen(c.r2)}, ${fmtI(c.I)}`).join('; ')}), compared along the axis: each thin loop gives B = μ₀Ia²/(2(a² + d²)^{3/2}), and over the coil's section that adds up exactly to <b>B = μ₀J/2·[F(z − z₁) − F(z − z₂)]</b>, F(d) = d·ln((r₂ + √(r₂²+d²))/(r₁ + √(r₁²+d²))). Here B = ${fmtB(Bc)} at the middle. ${helm} The box holds the field in (flux lines along its sides), which disturbs it by about (R/d)³ ≈ ${(100 * box).toPrecision(2)}%, d the distance from the coils to the nearest far side.` };
}
function detectMagCase() {
  if (magRZ()) return detectMagRZ();
  const sd = S.mag.sides, shapes = S.shapes, mags = shapes.filter(isMagnet), curs = shapes.filter(sh => carries(sh) && sh.I), tol = 1e-5 * Math.max(S.W, S.H);
  const sv = magSides(), applied = sd.filter(s => s.t === 2 && s.a);
  // bands right across the box, the two sides they touch letting the field cross: Ampère in 1D
  for (const ax of ['x', 'y']) {
    const across = ax === 'x' ? [2, 3] : [0, 1], ends = ax === 'x' ? [0, 1] : [2, 3], L = ax === 'x' ? S.W : S.H, span = ax === 'x' ? S.H : S.W;
    if (mags.length || sd[across[0]].t !== 1 || sd[across[1]].t !== 1 || (sd[ends[0]].t === 1 && sd[ends[1]].t === 1)) continue;
    const bands = shapes.map(sh => { const xs = sh.pts.map(v => v[0]), ys = sh.pts.map(v => v[1]), [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      return ax === 'x' ? (isBox(sh, x0, 0, x1, S.H) ? [x0, x1] : null) : (isBox(sh, 0, y0, S.W, y1) ? [y0, y1] : null); });
    if (bands.some(b => !b)) continue;
    const cuts = [...new Set([0, L, ...bands.flat()].map(v => Math.min(L, Math.max(0, v))))].sort((a, b) => a - b), layers = [];
    for (let k = 0; k + 1 < cuts.length; k++) {
      const a = cuts[k], b = cuts[k + 1]; if (b - a <= 1e-12 * L) continue;
      const m = 0.5 * (a + b); let s = -1; for (let i = bands.length - 1; i >= 0; i--) if (bands[i][0] < m && m < bands[i][1]) { s = i; break; }
      layers.push({ a, b, s, mu: s >= 0 ? muOf(shapes[s].mat) : magMedium().mu, name: s >= 0 ? MAT[shapes[s].mat].name.toLowerCase() : magMedium().name });
    }
    // each shape's current over the thickness it shows (later shapes sit on top)
    const thick = new Map(); layers.forEach(l => { if (l.s >= 0) thick.set(l.s, (thick.get(l.s) || 0) + l.b - l.a); });
    layers.forEach(l => { const sh = l.s >= 0 ? shapes[l.s] : null; l.J = sh && carries(sh) && sh.I ? sh.I / (thick.get(l.s) * span) : 0; });
    // H along the bands: H_t(s) = H0 + σK(s), K = ∫J ds, σ = +1 for vertical bands (B_y), −1 for horizontal ones (B_x)
    const sg = ax === 'x' ? 1 : -1; let K = 0, iM = 0, iMK = 0;
    layers.forEach(l => { const t = l.b - l.a; l.K0 = K; iM += MU0 * l.mu * t; iMK += MU0 * l.mu * (K * t + l.J * t * t / 2); K += l.J * t; });
    const A0 = sv.sa[ends[0]], A1 = sv.sa[ends[1]];
    const H0 = sd[ends[0]].t === 1 ? 0 : sd[ends[1]].t === 1 ? -sg * K : (-sg * (A1 - A0) - iMK) / iM;
    const Bt = s => { const l = layers.find(q => s >= q.a - 1e-15 && s <= q.b + 1e-15) || layers[layers.length - 1]; return MU0 * l.mu * (H0 + sg * (l.K0 + l.J * (s - l.a))); };
    const peak = Math.max(...layers.flatMap(l => [Math.abs(Bt(l.a + 1e-12 * L)), Math.abs(Bt(l.b - 1e-12 * L))]));
    if (!(peak > 0)) continue; // no field at all
    const g = dims(S.N), h = ax === 'x' ? g.dx : g.dy, onFaces = layers.every(l => Math.abs(l.a / h - Math.round(l.a / h)) < 1e-6);
    const sheets = curs.length > 0;
    return { kind: 'sheets', badge: 'exact', ax, layers, Bt, peak, onFaces, H0, comp: ax === 'x' ? 'B_y' : 'B_x',
      name: sheets ? 'Current sheets (a flat solenoid)' : 'Layers in a uniform field',
      formula: `Every shape is a band right across the box and the ${SIDE_NAMES[across[0]]} and ${SIDE_NAMES[across[1]]} sides let the field cross, so the bands act as infinitely long: Ampère's law in one dimension. ${layers.length} layer${layers.length > 1 ? 's' : ''} (${layers.map(l => `${l.name}, μ_r ${+l.mu.toPrecision(6)}${l.J ? `, J ${fmtSI(l.J, 'A/m²')}` : ''}`).join('; ')}): across a current sheet H along the bands changes by the current per unit length (H = nI, as in a long solenoid), between sheets it stays the same, and B = μ₀μ_r·H, so the field is μ_r times stronger in iron. ${sheets ? `Here B = ${fmtB(Math.max(...layers.filter(l => !l.J).map(l => Math.abs(Bt(0.5 * (l.a + l.b)))), 0))} at most between the sheets.` : ''}` };
  }
  if (mags.length > 1 || (mags.length && curs.length)) return null;
  // one round magnet, nothing else: uniform inside, B_r/(μ_r + 1)
  if (mags.length === 1 && shapes.length === 1 && !applied.length) {
    const sh = mags[0], ci = circleOf(sh), m = MAT[sh.mat];
    if (ci && ci.cx - ci.R > tol && ci.cy - ci.R > tol && ci.cx + ci.R < S.W - tol && ci.cy + ci.R < S.H - tol && new Set(sd.filter(s => s.t === 0).map(s => s.a || 0)).size <= 1) {
      const dmin = Math.min(ci.cx, ci.cy, S.W - ci.cx, S.H - ci.cy), Bin = m.br / (m.mu + 1), t = (sh.md ?? 90) * Math.PI / 180;
      return { kind: 'magnet', badge: 'exact', ci, Bin, dir: [Math.cos(t), Math.sin(t)], box: (ci.R / dmin) ** 2,
        name: 'Round permanent magnet', formula: `A long round ${m.name} magnet (radius ${fmtLen(ci.R)}, B_r = ${m.br} T, recoil μ_r = ${m.mu}) magnetised across its axis, at ${(sh.md ?? 90)}°: in empty space the field inside is uniform, along B_r, of size <b>B_r/(μ_r + 1) = ${fmtB(Bin)}</b>; H inside points the other way (the demagnetising field). Outside it is the field of a line dipole. The box sides disturb it by about (R/d)² = ${(100 * (ci.R / dmin) ** 2).toPrecision(2)}% (d the distance to the nearest side): sides the field runs along squeeze it, sides it crosses pull it out, and the two nearly cancel when one pair is of each kind.` };
    }
  }
  if (mags.length) return null;
  const along = sd.filter(s => s.t === 0), oneA = new Set(along.map(s => s.a || 0)).size <= 1;
  // a uniform applied field across an iron rod or tube
  const ap = [[0, 1, [0, 1]], [2, 3, [1, 0]]].find(([p, q]) => sd[p].t === 2 && sd[q].t === 2 && sd[p].a && sd[p].a === sd[q].a && sd[p ^ 2].t === 1 && sd[q ^ 2].t === 1);
  if (ap && !curs.length && (shapes.length === 1 || shapes.length === 2)) {
    const [p, , dir] = ap, B0 = sd[p].a, o = circleOf(shapes[0]), i = shapes[1] ? circleOf(shapes[1]) : null, mu = muOf(shapes[0].mat);
    if (o && mu > 1 + 1e-3 && (!shapes[1] || (i && nonMag(shapes[1]) && near(i.cx, o.cx, tol) && near(i.cy, o.cy, tol) && i.R < o.R)) && o.cx - o.R > tol && o.cy - o.R > tol && o.cx + o.R < S.W - tol && o.cy + o.R < S.H - tol) {
      const a = i ? i.R : 0, b = o.R, f = shieldFactor(mu, a, b), dmin = Math.min(o.cx, o.cy, S.W - o.cx, S.H - o.cy);
      return { kind: 'shield', badge: 'exact', cx: o.cx, cy: o.cy, a, b, mu, B0, dir, f, box: (b / dmin) ** 2, mat: MAT[shapes[0].mat].name.toLowerCase(),
        name: a ? 'Magnetic shield (an iron tube in a uniform field)' : 'Iron rod in a uniform field',
        formula: a ? `A long tube of ${MAT[shapes[0].mat].name.toLowerCase()} (μ_r ${mu}, radii ${fmtLen(a)} and ${fmtLen(b)}) across a uniform field B₀ = ${fmtB(B0)}: the iron carries the flux round the hole, and inside it the field is uniform and weaker, <b>B₀·4μ_r b²/((μ_r+1)²b² − (μ_r−1)²a²) = ${fmtB(f * B0)}</b> (a shielding factor of ${(1 / f).toPrecision(3)}). The box disturbs the applied field by about (b/d)² = ${(100 * (b / dmin) ** 2).toPrecision(2)}% at most.`
          : `A long rod of ${MAT[shapes[0].mat].name.toLowerCase()} (μ_r ${mu}, radius ${fmtLen(b)}) across a uniform field B₀ = ${fmtB(B0)}: the field inside is uniform and stronger, <b>B₀·2μ_r/(μ_r + 1) = ${fmtB(f * B0)}</b>: the rod gathers flux from around it. The box disturbs this by about (b/d)² = ${(100 * (b / dmin) ** 2).toPrecision(2)}% at most.` };
    }
  }
  if (applied.length || !oneA || shapes.some(sh => !nonMag(sh)) || Math.abs(magMedium().mu - 1) > 1e-3) return null;
  // a long straight wire in the middle of a box whose sides the field runs along
  if (shapes.length === 1 && curs.length === 1 && sd.every(s => s.t === 0)) {
    const ci = circleOf(shapes[0]);
    if (ci && ci.cx - ci.R > tol && ci.cy - ci.R > tol && ci.cx + ci.R < S.W - tol && ci.cy + ci.R < S.H - tol) {
      const I = shapes[0].I, dmin = Math.min(ci.cx, ci.cy, S.W - ci.cx, S.H - ci.cy), r0 = 2 * ci.R, r1 = 0.3 * dmin;
      if (r1 > r0) return { kind: 'wire', badge: 'exact', ci, I, r0, r1,
        name: 'Long straight wire', formula: `A ${MAT[shapes[0].mat].name.toLowerCase()} wire of radius ${fmtLen(ci.R)} carrying ${fmtI(I)} ${I > 0 ? 'out of' : 'into'} the page: by Ampère's law on a circle round it, <b>B = μ₀I/(2πr)</b>, circling ${I > 0 ? 'anticlockwise' : 'clockwise'} (right-hand rule). Compared from twice the radius (${fmtLen(r0)}) out to ${fmtLen(r1)}, 30% of the way to the nearest side: farther out the sides, where the field is held to run along them, bend it.` };
    }
  }
  // coax: an outer disc carrying −I, a disc with no current on it, an inner disc carrying +I, all centred
  if (shapes.length === 3 && curs.length === 2) {
    const [o, d, i] = shapes, co = circleOf(o), cd = circleOf(d), ci = circleOf(i);
    if (co && cd && ci && carries(o) && carries(i) && o.I && i.I === -o.I && !(carries(d) && d.I) && near(co.cx, ci.cx, tol) && near(co.cy, ci.cy, tol) && near(cd.cx, ci.cx, tol) && near(cd.cy, ci.cy, tol)
      && ci.R < cd.R && cd.R < co.R && co.cx - co.R > -tol && co.cy - co.R > -tol && co.cx + co.R < S.W + tol && co.cy + co.R < S.H + tol) {
      const a = ci.R, b = cd.R, c = co.R;
      return { kind: 'coax', badge: 'exact', a, b, c, cx: ci.cx, cy: ci.cy, I: i.I, Lex: coaxL(a, b, c),
        name: 'Coaxial cable (or a toroid in cross-section)', formula: `${fmtI(Math.abs(i.I))} ${i.I > 0 ? 'out of' : 'into'} the page in the core (r < a = ${fmtLen(a)}) and back in the sheath (b = ${fmtLen(b)} < r < c = ${fmtLen(c)}): Ampère on circles gives B = μ₀Ir/(2πa²) in the core, <b>μ₀I/(2πr)</b> in the gap (as inside a toroid with NI = I), falling to zero across the sheath, and nothing outside. The stored energy ½LI² gives the inductance per metre, L = μ₀/2π [¼ + ln(b/a) + c⁴ln(c/b)/(c²−b²)² − (3c²−b²)/(4(c²−b²))] = <b>${fmtSI(coaxL(a, b, c), 'H/m')}</b>.` };
    }
  }
  return null;
}
function magError(cs, R) {
  const { nx, dx, dy } = R.A.g, xy = c => [(c % nx + 0.5) * dx, (Math.floor(c / nx) + 0.5) * dy];
  if (cs.kind === 'axis') {
    // B_z in the cells next to the axis (r = dr/2, where B_z differs from its axis value by O(dr²)), over the coils and a radius either side
    const ny = R.A.g.ny, z0 = Math.max(0.3 * cs.zlo, cs.zlo - cs.R), z1 = Math.min(S.H - 0.3 * (S.H - cs.zhi), cs.zhi + cs.R);
    let e = 0, big = 0, bmid = NaN, best = Infinity;
    for (let j = 0; j < ny; j++) {
      const z = (j + 0.5) * dy; if (z < z0 || z > z1) continue;
      const ex = cs.coils.reduce((s, c) => s + coilAxisB(c.r1, c.r2, c.z1, c.z2, c.J, z), 0), b = R.by[j * nx];
      e = Math.max(e, Math.abs(b - ex)); big = Math.max(big, Math.abs(ex));
      if (Math.abs(z - cs.zc) < best) { best = Math.abs(z - cs.zc); bmid = b; }
    }
    return { main: e / (big || 1), label: 'max error in B on the axis, of the largest field', B: bmid, Bex: cs.Bc,
      extra: `B = ${fmtB(bmid)} at the middle vs exact ${fmtB(cs.Bc)}; compared from ${fmtLen(z0)} to ${fmtLen(z1)} up the axis. ${cs.onFaces ? 'Every coil edge falls on a cell face, so each coil carries its exact current over its exact section.' : '<span class="badge warn">off-grid coil</span> A coil edge cuts through cells: the cells inside carry the whole current, so its section is slightly off. Snap the coil to cell faces or refine.'} The far sides add their own ≈ ${(100 * cs.box).toPrecision(2)}%, which does not shrink with the grid.` };
  }
  if (cs.kind === 'sheets') {
    let e = 0, ex = 0;
    for (let c = 0; c < R.A.n; c++) { const [x, y] = xy(c), s = cs.ax === 'x' ? x : y, bt = cs.ax === 'x' ? R.by[c] : R.bx[c], bn = cs.ax === 'x' ? R.bx[c] : R.by[c];
      e = Math.max(e, Math.abs(bt - cs.Bt(s)), Math.abs(bn)); ex = Math.max(ex, Math.abs(cs.Bt(s))); }
    return { main: e / (ex || 1), label: `max error in ${cs.comp}, of the largest field`,
      extra: `${fmtB(e)} at worst, against ${fmtB(ex)} at most. ${cs.onFaces ? 'Every band edge falls on a cell face, so the straight-line H across each current sheet is reproduced exactly: what is left is round-off.' : '<span class="badge warn">off-grid band</span> A band edge cuts through cells, which then mix two materials or carry part of a sheet: refine the grid or snap the band to a cell face.'}` };
  }
  if (cs.kind === 'wire') {
    let e = 0, ring = 0, nr = 0; const rm = 0.5 * (cs.r0 + cs.r1), k = MU0 * cs.I / (2 * Math.PI);
    for (let c = 0; c < R.A.n; c++) { const [x, y] = xy(c), px = x - cs.ci.cx, py = y - cs.ci.cy, r = Math.hypot(px, py);
      if (r > cs.r0 && r < cs.r1) e = Math.max(e, Math.abs(R.bmag[c] / Math.abs(k / r) - 1));
      if (Math.abs(r - rm) < 0.5 * dx) { ring += (-R.bx[c] * py + R.by[c] * px) / r / (k / r); nr++; } }
    return { main: e, label: `max |B| error between ${fmtLen(cs.r0)} and ${fmtLen(cs.r1)} from the axis`,
      extra: `Ampère: the tangential field averaged round the circle r = ${fmtLen(rm)} is ${nr ? (100 * (ring / nr - 1)).toPrecision(2) : '–'}% off μ₀I/(2πr) (it does not depend on the box). B there is ${fmtB(Math.abs(k / rm))}. The wire's edge is a staircase of cells carrying the exact total current: it disturbs the field only within a cell or two of it.` };
  }
  if (cs.kind === 'coax') {
    let e = 0; const g0 = cs.a + 0.15 * (cs.b - cs.a), g1 = cs.b - 0.15 * (cs.b - cs.a);
    for (let c = 0; c < R.A.n; c++) { const [x, y] = xy(c), r = Math.hypot(x - cs.cx, y - cs.cy); if (r > g0 && r < g1) e = Math.max(e, Math.abs(R.bmag[c] / coaxB(r, cs.a, cs.b, cs.c, Math.abs(cs.I)) - 1)); }
    const L = 2 * R.info.energy / (cs.I * cs.I);
    return { main: Math.abs(L / cs.Lex - 1), label: 'inductance error', L, Lex: cs.Lex,
      extra: `L = 2W/I² = ${fmtSI(L, 'H/m')} vs exact ${fmtSI(cs.Lex, 'H/m')} per metre of cable. |B| in the gap (away from the conductors' staircase edges) within ${(100 * e).toPrecision(2)}% of μ₀I/(2πr). Net current ${fmtI(R.info.net)}: the field outside the sheath is zero.` };
  }
  // shield, rod, magnet: the mean field along the expected direction over the middle
  const cx = cs.kind === 'magnet' ? cs.ci.cx : cs.cx, cy = cs.kind === 'magnet' ? cs.ci.cy : cs.cy, rr = cs.kind === 'magnet' ? 0.5 * cs.ci.R : 0.5 * (cs.a || cs.b), dir = cs.dir;
  let s = 0, n = 0, sp = 0;
  for (let c = 0; c < R.A.n; c++) { const [x, y] = xy(c); if (Math.hypot(x - cx, y - cy) < rr) { const b = R.bx[c] * dir[0] + R.by[c] * dir[1]; s += b; sp = Math.max(sp, Math.abs(R.bx[c] * dir[1] - R.by[c] * dir[0])); n++; } }
  const Bex = cs.kind === 'magnet' ? cs.Bin : cs.f * cs.B0, Bm = n ? s / n : NaN;
  return { main: Math.abs(Bm / Bex - 1), label: `error in the field ${cs.kind === 'magnet' ? 'inside the magnet' : cs.a ? 'inside the shield' : 'inside the rod'}`,
    extra: `Mean ${fmtB(Bm)} vs exact ${fmtB(Bex)} over the middle (r < ${fmtLen(rr)}, ${n} cells); the part across it is at most ${fmtB(sp)}. The round outline is a staircase of cells, and the box adds its own (R/d)² ≈ ${(100 * cs.box).toPrecision(2)}%, which does not shrink with the grid.` };
}
function drawMag(x0, y0, wpx, hpx) {
  const R = mag, { nx, ny, dx, dy } = R.A.g, vals = magValues(), L = magLut(), [lo, hi] = mrange, inv = 255 / (hi - lo), mat = S.view === 'mat';
  off.width = nx; off.height = ny;
  const img = offCtx.createImageData(nx, ny), px = img.data;
  for (let r2 = 0; r2 < ny; r2++) {
    const j = ny - 1 - r2;
    for (let i = 0; i < nx; i++) {
      const c = j * nx + i, o = 4 * (r2 * nx + i), s = R.A.owner[c];
      if (mat || !Number.isFinite(vals[c])) {
        const col = s >= 0 ? MAT[S.shapes[s].mat].col : '#1a1a1a', k = mat ? 1 : 0.55;
        px[o] = parseInt(col.slice(1, 3), 16) * k; px[o + 1] = parseInt(col.slice(3, 5), 16) * k; px[o + 2] = parseInt(col.slice(5, 7), 16) * k; px[o + 3] = 255; continue;
      }
      const q = Math.max(0, Math.min(255, Math.round((vals[c] - lo) * inv)));
      px[o] = L[3 * q]; px[o + 1] = L[3 * q + 1]; px[o + 2] = L[3 * q + 2]; px[o + 3] = 255;
    }
  }
  offCtx.putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = S.smooth;
  ctx.drawImage(off, x0, y0, wpx, hpx);
  // field lines (contours of A, equal flux between neighbours) and arrows of B
  if (!mat && (S.iso || S.hflux)) drawIsoFlux(R.Az, nx, ny, dx, dy, () => 1, ...arange, c => [R.bx[c], R.by[c]]);
}
// the box sides, and on each shape what drives the field: ⊙ current out of the page, ⊗ into it, an arrow for a magnet
function drawMagSides() {
  ctx.font = '600 11px system-ui';
  const rz = magRZ();
  for (let k = 0; k < 4; k++) {
    if (k === 0 && rz) { drawAxisSide(); ctx.font = '600 11px system-ui'; continue; }
    const [P0, Q0] = sideEnds(k), [ax, ay] = toPx(...P0), [bx, by] = toPx(...Q0), sd = S.mag.sides[k], col = MGBC[sd.t].col, sel = S.sel && S.sel.side === k;
    if (sel) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 8; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); }
    ctx.strokeStyle = col; ctx.lineWidth = 4; ctx.setLineDash(sd.t === 1 ? [8, 5] : []);
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); ctx.setLineDash([]);
    const txt = sd.t === 0 ? (sd.a ? `${rz ? 'Φ' : 'A'} ${fmtA(sd.a)}` : '') : sd.t === 2 ? (rz && k !== 1 ? 'applied field: right side only' : `B₀ ${fmtB(sd.a)} ${k < 2 ? (sd.a >= 0 ? '↑' : '↓') : (sd.a >= 0 ? '→' : '←')}`) : '';
    if (!txt) continue;
    const mx = (ax + bx) / 2, my = (ay + by) / 2, n = [[1, 0], [-1, 0], [0, -1], [0, 1]][k];
    ctx.fillStyle = col; ctx.textAlign = k === 0 ? 'left' : k === 1 ? 'right' : 'center';
    ctx.fillText(txt, mx + n[0] * 8, my + n[1] * 10 + (k === 3 ? 0 : 4));
  }
  if (!mag) return;
  S.shapes.forEach((sh, s) => {
    const drive = carries(sh) && sh.I, mg = isMagnet(sh); if (!drive && !mg) return;
    const at = shapeSpot(mag.A, s); if (!at) return;
    const [x, y] = toPx(...at);
    ctx.lineWidth = 2; ctx.strokeStyle = '#111'; ctx.fillStyle = '#fff';
    if (drive) {
      ctx.beginPath(); ctx.arc(x, y, 7, 0, 7); ctx.fillStyle = 'rgba(0,0,0,0.55)'; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.6; ctx.stroke();
      ctx.beginPath();
      // + is out of the page in a slice; round, + runs anticlockwise seen from above, i.e. into the page right of the axis
      if (rz ? sh.I < 0 : sh.I > 0) { ctx.arc(x, y, 2, 0, 7); ctx.fillStyle = '#fff'; ctx.fill(); } else { ctx.moveTo(x - 4, y - 4); ctx.lineTo(x + 4, y + 4); ctx.moveTo(x + 4, y - 4); ctx.lineTo(x - 4, y + 4); ctx.stroke(); }
      ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.fillText(fmtI(sh.I), x + 10, y + 4);
    } else {
      const t = (sh.md ?? 90) * Math.PI / 180, ux = Math.cos(t), uy = -Math.sin(t), l = 14;
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.2; ctx.beginPath(); ctx.moveTo(x - l * ux, y - l * uy); ctx.lineTo(x + l * ux, y + l * uy);
      ctx.moveTo(x + l * ux - 6 * (ux - 0.6 * uy), y + l * uy - 6 * (uy + 0.6 * ux)); ctx.lineTo(x + l * ux, y + l * uy); ctx.lineTo(x + l * ux - 6 * (ux + 0.6 * uy), y + l * uy - 6 * (uy - 0.6 * ux)); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.fillText('N', x + (l + 8) * ux, y + (l + 8) * uy + 4);
    }
  });
}
function setMagSide(k, obj) { if (k === 0 && magRZ()) { flash('In round mode the left side is the axis: it has no condition to set.'); return; } S.mag.sides[k] = obj; S.touched.edges = true; S.sel = { side: k }; solveMag(); renderAll(); saveHash(); }

// ---------------------------------------------------------------- groundwater
// A confined aquifer seen from above: S ∂h/∂t = ∇·(T∇h) + R − ΣQ (Darcy's law with conservation of water), head h in m.
// Like the electric field, the box is the domain: it is filled with the soil chosen in the bar, b metres thick, so
// T = K·b and S = S_s·b. Shapes are zones of another soil, lakes or rivers held at a water level (fixed head, like
// conductors), or barriers (sheet piles, cut-off walls: no flow). Wells are points placed with the Well tool, each
// pumping Q from the cell that holds it. Steady flow is solved on every edit by the shared elliptic solver; a pumping
// test (the wells switched on at t = 0) runs on request in the background. Geometry reaches the solver as plain
// per-cell arrays (gwArrays), as for electrostatics.
SRC.GW = 'Hydraulic conductivity and porosity: Freeze & Cherry, Groundwater (Prentice-Hall 1979), Table 2.2 (ranges of K) and Table 2.4 (ranges of porosity); specific storage: Domenico & Mifflin, Water Resources Research 1 (1965) 563, ranges by material. One typical value inside each range: real sites vary over orders of magnitude, so measure K and S with a pumping test for design work';
const SOIL = {
  gravel:    { name: 'Gravel', K: 1e-2, Ss: 5e-5, n: 0.30, col: '#8f8063' },
  csand:     { name: 'Coarse sand', K: 1e-3, Ss: 1.5e-4, n: 0.35, col: '#d2ab62' },
  fsand:     { name: 'Fine sand', K: 1e-5, Ss: 5e-4, n: 0.40, col: '#e6cf98' },
  silt:      { name: 'Silt', K: 1e-7, Ss: 1e-3, n: 0.45, col: '#a08463' },
  clay:      { name: 'Clay', K: 1e-10, Ss: 2e-3, n: 0.50, col: '#7b6650' },
  sandstone: { name: 'Sandstone', K: 1e-7, Ss: 1e-5, n: 0.15, col: '#b5764a' },
  karst:     { name: 'Karst limestone', K: 1e-4, Ss: 1e-5, n: 0.10, col: '#c9c4b5' },
  barrier:   { name: 'Barrier (sheet pile, cut-off wall)', barrier: true, col: '#5c6670' },
  lake:      { name: 'Lake or river (fixed water level)', lake: true, col: '#3d7fd1' },
};
const soilOptions = sel => Object.entries(SOIL).map(([k, s]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${s.name}${s.K ? ` (K ${fmtK(s.K)})` : ''}</option>`).join('');
function fmtK(K) { const e = Math.floor(Math.log10(K) + 1e-9), m = K / 10 ** e; return `${+m.toPrecision(2) === 1 ? '' : +m.toPrecision(2) + '×'}10${String(e).replace('-', '⁻').replace(/\d/g, d => '⁰¹²³⁴⁵⁶⁷⁸⁹'[d])} m/s`; }
// sides of the box (FFI codes 0..2)
const GBC = [
  { name: 'No flow', col: '#9c9c9c', def: () => ({ t: 0, a: 0 }) },
  { name: 'Fixed head', col: '#338ced', p: [['a', 'h', 'm', 'Water level held along this side: a river, a lake shore, or a boundary far enough away that the pumping does not reach it']], def: () => ({ t: 1, a: 10 }) },
  { name: 'Inflow', col: '#00a888', p: [['a', 'q', 'm²/s', 'Water flowing in per metre of side (m³/s per m): regional flow from upstream. Negative flows out']], def: () => ({ t: 2, a: 1e-5 }) },
];
const MMYR = 1e-3 / (365.25 * 86400); // 1 mm/year of recharge in m/s
const DURATIONS = [[3600, '1 hour'], [6 * 3600, '6 hours'], [86400, '1 day'], [10 * 86400, '10 days'], [100 * 86400, '100 days'], [365.25 * 86400, '1 year']];
const defaultGw = () => ({ view: 'head', soil: 'csand', b: 20, rch: 0, mode: 'steady', tEnd: 86400, tk: -1, smooth: true, newSoil: 'gravel', sides: [0, 1, 2, 3].map(() => ({ t: 1, a: 10 })), wells: [] });
S.gw = defaultGw();
// a shape's role: its own soil, or from its material (water is a lake, anything solid a barrier)
const soilOf = sh => SOIL[sh.soil] ? sh.soil : sh.mat === 'water' ? 'lake' : 'barrier';
const isLake = sh => !!SOIL[soilOf(sh)].lake;
const fmtFlow = v => fmtSI(v * 1000, 'L/s'), fmtHead = v => Number.isFinite(v) ? `${v.toPrecision(4)} m` : '–';
const fmtVel = v => Number.isFinite(v) ? `${fmtE(v * 86400)} m/day` : '–';
const PEACEMAN = (dx, dy) => W.ws_peaceman(dx, dy);
let gw = null, gwTr = null, grange = [0, 1], gwStamp = 0, gwRunning = false;
const gwKey = () => JSON.stringify({ ...stateObj(), sp: 0, gw: { ...S.gw, view: 0, tk: 0 }, pr: 0, ln: 0 });
function gwArrays(A) {
  const { nx, ny, dx, dy } = A.g, n = A.n, b = S.gw.b;
  const tr = new Float64Array(n), st = new Float64Array(n), rch = new Float64Array(n), por = new Float64Array(n), hv = new Float64Array(n).fill(NaN), hid = new Float64Array(n).fill(-1), wall = new Float64Array(4 * n).fill(NaN);
  const lakes = [], lnum = new Map();
  S.shapes.forEach((sh, s) => { if (isLake(sh)) { lnum.set(s, lakes.length); lakes.push({ s, h: sh.hd ?? 10 }); } });
  for (let c = 0; c < n; c++) {
    const s = A.owner[c], sh = s >= 0 ? S.shapes[s] : null, so = SOIL[sh ? soilOf(sh) : S.gw.soil] || SOIL.csand;
    if (so.lake) { hv[c] = sh ? sh.hd ?? 10 : 10; hid[c] = sh ? lnum.get(s) : -1; continue; }
    if (so.barrier) continue;
    tr[c] = so.K * b; st[c] = so.Ss * b; por[c] = so.n;
    rch[c] = (sh && sh.rc != null ? sh.rc : S.gw.rch || 0) * MMYR;
  }
  // true lake outlines: bisect the line between a free cell's centre and a lake neighbour's (Shortley–Weller wall fraction)
  if (S.gw.smooth !== false && lakes.length) {
    const lakeAt = (x, y) => { const s = topAt(x, y); return s >= 0 && isLake(S.shapes[s]); };
    for (let c = 0; c < n; c++) {
      if (Number.isFinite(hv[c]) || !(tr[c] > 0)) continue;
      const i = c % nx, j = Math.floor(c / nx), px = (i + 0.5) * dx, py = (j + 0.5) * dy;
      [[-1, 0], [1, 0], [0, -1], [0, 1]].forEach(([di, dj], d) => {
        const ni = i + di, nj = j + dj; if (ni < 0 || nj < 0 || ni >= nx || nj >= ny || !Number.isFinite(hv[nj * nx + ni])) return;
        let lo = 0, hi = 1;
        for (let k = 0; k < 30; k++) { const t = 0.5 * (lo + hi); if (lakeAt(px + t * di * dx, py + t * dj * dy)) hi = t; else lo = t; }
        wall[4 * c + d] = 0.5 * (lo + hi);
      });
    }
  }
  const sideCells = k => k < 2 ? Array.from({ length: ny }, (_, j) => j * nx + (k === 0 ? 0 : nx - 1)) : Array.from({ length: nx }, (_, i) => (k === 2 ? 0 : ny - 1) * nx + i);
  const sideFree = [0, 1, 2, 3].map(k => sideCells(k).some(c => tr[c] > 0));
  const wells = S.gw.wells.map(w => ({ ...w, c: cellAt(A, w.x, w.y) }));
  const wl = new Float64Array(3 * Math.max(1, wells.length));
  wells.forEach((w, k) => { wl[3 * k] = w.c; wl[3 * k + 1] = (w.Q || 0) / 1000; wl[3 * k + 2] = w.rw || 0.15; });
  return { tr, st, rch, por, hv, hid, wall, lakes, sideFree, wells, wl, bt: Float64Array.from(S.gw.sides.map(s => s.t)), ba: Float64Array.from(S.gw.sides.map(s => s.a)) };
}
// output times of a pumping test: 10 per decade over four decades up to the duration
const gwTimes = () => Float64Array.from({ length: 41 }, (_, k) => S.gw.tEnd * 10 ** ((k - 40) / 10));
const gwJob = (A, X, transient) => ({ g: A.g, tr: X.tr, st: X.st, rch: X.rch, hv: X.hv, hid: X.hid, wall: X.wall, bt: X.bt, ba: X.ba, wells: X.wl, nw: X.wells.length, nf: X.lakes.length, times: transient ? gwTimes() : null, sub: 8 });
function gwResult(A, X, out) {
  const g = out.info, info = { ok: g[0] === 1, cg: g[1], res: g[2], bal: g[3], nunk: g[4], anch: g[5] === 1, src: g[6], pumped: g[7], sideQ: g.slice(8, 12), nf: g[12], tok: g[13] === 1, tsteps: g[14], tbal: g[15], nt: g[16], tcg: g[17] };
  const R = { A, X, head: out.head, qx: out.qx, qy: out.qy, h0: out.h0, F: out.F, wells: out.wells, info, rech: g[6] };
  const n = A.n, b = S.gw.b;
  R.speed = new Float64Array(n).fill(NaN); R.draw = new Float64Array(n).fill(NaN);
  let vm = 0, vc = -1;
  for (let c = 0; c < n; c++) {
    if (Number.isFinite(R.qx[c]) && X.por[c] > 0) { R.speed[c] = Math.hypot(R.qx[c], R.qy[c]) / (b * X.por[c]); if (R.speed[c] > vm) { vm = R.speed[c]; vc = c; } }
    if (R.h0 && Number.isFinite(R.head[c])) R.draw[c] = R.h0[c] - R.head[c];
  }
  R.vmax = vm; R.vmaxAt = vc;
  if (out.th) { // a pumping test: heads, drawdowns and speeds at each output time
    const K = out.t.length;
    R.tr = { t: out.t, th: out.th, tqx: out.tqx, tqy: out.tqy, stored: out.tstored, side: out.tside, F: out.tF, wells: out.twells, K };
  }
  return R;
}
function runGw(A) { const X = gwArrays(A); return gwResult(A, X, WSJobs.groundwater(W, gwJob(A, X, false), () => {})); }
async function gwSolveJob(A, onp, transient) { const X = gwArrays(A); return gwResult(A, X, await runJob('groundwater', gwJob(A, X, transient), onp)); }
function solveGw() {
  if (S.physics !== 'gw' || !cur) return;
  gw = runGw(cur); gwStamp++;
  if (gwTr && gwTr.key !== gwKey()) gwTr = null; // the setup changed: the pumping test is out of date
  gw.case = detectGwCase();
  gw.err = gw.case && gw.info.ok && !gw.case.transient ? gwError(gw.case, gw) : null;
  gwRange();
}
// the pumping test, in the background (or on the page without workers)
async function gwRunTest() {
  if (S.physics !== 'gw' || !cur || gwRunning || jobBusy()) return null;
  if (!S.gw.wells.length) { flash('Place a well first (Well tool): the pumping test switches the wells on at t = 0.'); return null; }
  S.gw.mode = 'pump'; syncGwControls();
  const key = gwKey(); gwRunning = true; renderStatus(); renderGuide();
  try {
    const R = await gwSolveJob(cur, f => { $('status').innerHTML = `<span>pumping test: ${(100 * f).toFixed(0)}%…</span>`; }, true);
    if (key !== gwKey()) { flash('The setup changed while the test ran: press Run test again.'); return null; }
    gwTr = { key, R }; S.gw.tk = -1;
    gw.case = detectGwCase(); gw.err = gw.case && gw.case.transient ? gwError(gw.case, gwTr.R) : gw.err;
    gwRange(); dirty3D = true; renderAll(); renderStatus();
    return gwTr;
  } catch (e) { if (!e.cancelled) flash('The pumping test failed: ' + e.message); return null; }
  finally { gwRunning = false; syncGwControls(); renderGuide(); }
}
// what is on screen: the steady state, or the pumping test at the chosen time
function gwShown() {
  const T = S.gw.mode === 'pump' && gwTr && gwTr.R.tr;
  if (!T) return gw ? { head: gw.head, qx: gw.qx, qy: gw.qy, draw: gw.draw, speed: gw.speed, t: null, k: -1 } : null;
  const n = gw.A.n, k = S.gw.tk >= 0 && S.gw.tk < T.K ? S.gw.tk : T.K - 1, R = gwTr.R;
  if (R.A.n !== n) return null;
  const sl = a => a.subarray(k * n, (k + 1) * n), head = sl(T.th), qx = sl(T.tqx), qy = sl(T.tqy), b = S.gw.b;
  const draw = new Float64Array(n), speed = new Float64Array(n).fill(NaN);
  for (let c = 0; c < n; c++) { draw[c] = R.h0[c] - head[c]; if (Number.isFinite(qx[c]) && R.X.por[c] > 0) speed[c] = Math.hypot(qx[c], qy[c]) / (b * R.X.por[c]); }
  return { head, qx, qy, draw, speed, t: T.t[k], k };
}
const gwValues = sh => sh && ({ head: sh.head, draw: sh.draw, speed: sh.speed }[S.gw.view] || sh.head);
const SEQ_GW = lut(['#061a2b', '#0b3550', '#11577c', '#1d7fa8', '#2fa4c7', '#7cc8de', '#d4eef5']); // head and speed: one hue, dark → light
const DRAW_GW = lut(['#1a1205', '#3e2b0a', '#6b4a0f', '#a06c12', '#d28e05', '#f0bd4f', '#fff1cf']); // drawdown: how far the water level fell
const gwLut = () => S.gw.view === 'draw' ? DRAW_GW : SEQ_GW;
function gwRange() {
  const sh = gwShown(); if (!sh) return;
  if (S.gw.view === 'speed') { grange = [0, percentileAbs(sh.speed, 0.99) || 1e-9]; return; }
  // head: over the steady and the test's states, so the colours do not jump while scrubbing through time
  let lo = Infinity, hi = -Infinity;
  const take = a => { for (const v of a) if (Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); } };
  // drawdown: the cone is logarithmic, so its top sits in the wells' own cells: stretch the colours up to the deepest
  // drawdown outside them (at the test's last moment, so the colours hold still while scrubbing)
  if (S.gw.view === 'draw') { const T = gwTr && S.gw.mode === 'pump' ? gwTr.R.tr : null, n = gw.A.n, last = T ? Float64Array.from({ length: n }, (_, c) => gwTr.R.h0[c] - T.th[(T.K - 1) * n + c]) : sh.draw;
    take(sh.draw); const { nx } = gw.A.g, near = gw.X.wells.map(w => [w.c % nx, Math.floor(w.c / nx)]); let top = 0;
    for (let c = 0; c < n; c++) if (Number.isFinite(last[c]) && !near.some(([i, j]) => Math.abs(c % nx - i) <= 1 && Math.abs(Math.floor(c / nx) - j) <= 1)) top = Math.max(top, last[c]);
    hi = top > 0 ? top : hi; lo = Math.min(lo, 0); }
  else { take(sh.head); if (gw.h0) take(gw.h0); }
  if (!(hi - lo > 1e-9 * Math.max(1, Math.abs(hi)))) { const m = Number.isFinite(lo) ? lo : 0; lo = m - 1; hi = m + 1; }
  grange = [lo, hi];
}
// ---- exact solutions
// Thiem for a well anywhere in a circular aquifer held at h_R on its rim (method of images: the image sits at R²/e
// beyond the rim): s = Q/(2πT)·ln(e·|x − x_i| / (R·|x − x_w|)), which is ln(R/r) for a well at the centre.
function thiemExact(cs, x, y, wx, wy) {
  const ex = wx - cs.cx, ey = wy - cs.cy, e = Math.hypot(ex, ey), r = Math.hypot(x - wx, y - wy);
  const ratio = e < 1e-9 * cs.R ? cs.R / r : (e * Math.hypot(x - (cs.cx + ex * cs.R * cs.R / (e * e)), y - (cs.cy + ey * cs.R * cs.R / (e * e)))) / (cs.R * r);
  return cs.hR - cs.Q / (2 * Math.PI * cs.T) * Math.log(ratio);
}
function detectGwCase() {
  const sd = S.gw.sides, wells = S.gw.wells, med = SOIL[S.gw.soil], b = S.gw.b, pump = S.gw.mode === 'pump', rch0 = !S.gw.rch && S.shapes.every(sh => !sh.rc);
  if (!med || med.lake || med.barrier) return null;
  // Thiem: a lake filling the box, a disc of one soil on it, one well in the disc (steady)
  if (!pump && wells.length === 1 && S.shapes.length === 2 && rch0) {
    const [o, d] = S.shapes, cd = circleOf(d), so = SOIL[soilOf(d)], w = wells[0];
    if (isLake(o) && isBox(o, 0, 0, S.W, S.H) && cd && !so.lake && !so.barrier && Math.hypot(w.x - cd.cx, w.y - cd.cy) < 0.5 * cd.R && w.Q
      && cd.cx - cd.R > -1e-6 * S.W && cd.cy - cd.R > -1e-6 * S.H && cd.cx + cd.R < S.W * (1 + 1e-6) && cd.cy + cd.R < S.H * (1 + 1e-6)) {
      const T = so.K * b;
      return { kind: 'thiem', badge: 'exact', cx: cd.cx, cy: cd.cy, R: cd.R, hR: o.hd ?? 10, Q: w.Q / 1000, T, rw: w.rw || 0.15, soil: so.name,
        name: 'Well in a circular aquifer (Thiem)', formula: `A disc of ${so.name.toLowerCase()} (T = K·b = ${fmtE(T)} m²/s) of radius R = ${fmtLen(cd.R)}, held at h_R = ${fmtHead(o.hd ?? 10)} all round its rim by the lake, with a well pumping Q = ${fmtFlow(w.Q / 1000)}: h(r) = h_R − Q/(2πT)·ln(R/r) (Thiem 1906; off-centre wells by an image well beyond the rim). The point well is compared from R/10 outwards; the bore by Peaceman's equivalent radius.` };
    }
  }
  // Theis: one well in a uniform aquifer at rest (no shapes, no recharge, every fixed side at one level), the test run
  const fixed = sd.filter(s => s.t === 1);
  if (pump && wells.length === 1 && !S.shapes.length && !S.gw.rch && sd.every(s => s.t !== 2 || !s.a) && new Set(fixed.map(s => s.a)).size <= 1 && wells[0].Q) {
    const w = wells[0], T = med.K * b, Sc = med.Ss * b;
    return { kind: 'theis', badge: 'exact', transient: true, T, S: Sc, Q: w.Q / 1000, rw: w.rw || 0.15, soil: med.name,
      name: 'Pumping test (Theis)', formula: `A well pumping Q = ${fmtFlow(w.Q / 1000)} since t = 0 from ${med.name.toLowerCase()} (T = ${fmtE(T)} m²/s, storativity S = S_s·b = ${fmtE(Sc)}), initially level: drawdown s(r, t) = Q/(4πT)·W(u), u = r²S/(4Tt), the Theis well function W = E₁ (Theis 1935). Exact for an endless aquifer, so each time counts only while the box sides are still too far to be felt (the nearest image well adds < 0.1%).` };
  }
  // layers between two fixed-head sides (no wells, no lakes): in series across the flow, side by side along it, or one soil with recharge
  if (!wells.length && S.shapes.every(sh => !isLake(sh) && !SOIL[soilOf(sh)].barrier)) {
    for (const [p, q, ax] of [[0, 1, 'x'], [2, 3, 'y']]) {
      const o = ax === 'x' ? [2, 3] : [0, 1], L = ax === 'x' ? S.W : S.H, Wd = ax === 'x' ? S.H : S.W;
      if (sd[p].t !== 1 || sd[q].t !== 1 || sd[o[0]].t !== 0 || sd[o[1]].t !== 0) continue;
      const rchs = new Set([S.gw.rch || 0, ...S.shapes.map(sh => sh.rc != null ? sh.rc : S.gw.rch || 0)]);
      const series = S.shapes.map(sh => { const xs = sh.pts.map(v => v[0]), ys = sh.pts.map(v => v[1]), [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
        return ax === 'x' ? (isBox(sh, x0, 0, x1, S.H) ? [x0, x1] : null) : (isBox(sh, 0, y0, S.W, y1) ? [y0, y1] : null); });
      const along = S.shapes.map(sh => { const xs = sh.pts.map(v => v[0]), ys = sh.pts.map(v => v[1]), [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
        return ax === 'x' ? (isBox(sh, 0, y0, S.W, y1) ? [y0, y1] : null) : (isBox(sh, x0, 0, x1, S.H) ? [x0, x1] : null); });
      const h1 = sd[p].a, h2 = sd[q].a;
      const layersOf = (bands, len) => { const cuts = [...new Set([0, len, ...bands.flat()].map(v => Math.min(len, Math.max(0, v))))].sort((a, c) => a - c), out = [];
        for (let k = 0; k + 1 < cuts.length; k++) { const a = cuts[k], c = cuts[k + 1]; if (c - a <= 1e-12 * len) continue; const m = 0.5 * (a + c); let s = -1;
          for (let i = bands.length - 1; i >= 0; i--) if (bands[i][0] < m && m < bands[i][1]) { s = i; break; }
          const so = s >= 0 ? SOIL[soilOf(S.shapes[s])] : med, last = out[out.length - 1];
          if (last && last.K === so.K) last.b = c; else out.push({ a, b: c, K: so.K, name: so.name.toLowerCase() }); }
        return out; };
      if (!S.shapes.length || (rchs.size === 1 && [...rchs][0] && S.shapes.every(sh => soilOf(sh) === S.gw.soil))) {
        const R = (S.gw.rch || 0) * MMYR, T = med.K * b;
        if (!R && h1 === h2) continue;
        return { kind: 'mound', badge: 'exact', p, q, ax, L, Wd, T, R, h1, h2, ex: s => h1 + (h2 - h1) * s / L + R * s * (L - s) / (2 * T),
          name: R ? 'Recharge between two rivers (groundwater mound)' : 'Uniform flow between two rivers', formula: `${med.name} (T = ${fmtE(T)} m²/s) between fixed heads ${fmtHead(h1)} (${SIDE_NAMES[p]}) and ${fmtHead(h2)} (${SIDE_NAMES[q]}), the other sides no-flow${R ? `, recharge ${fmtE(S.gw.rch)} mm/year` : ''}: h(s) = h₁ + (h₂ − h₁)·s/L${R ? ' + R·s(L − s)/(2T), a parabola: the water table bulges between the rivers and the recharge drains to both' : ', a straight line'} (Dupuit).` };
      }
      if (rchs.size !== 1 || [...rchs][0]) continue;
      if (series.every(Boolean)) {
        const layers = layersOf(series, L), res = layers.reduce((a, l) => a + (l.b - l.a) / (l.K * b), 0), qx = (h1 - h2) / res;
        if (h1 === h2) continue;
        const ex = s => { let h = h1; for (const l of layers) { const e = Math.min(s, l.b) - l.a; if (e <= 0) break; h -= qx * e / (l.K * b); if (s <= l.b) break; } return h; };
        const g = dims(S.N), hc = ax === 'x' ? g.dx : g.dy, onFaces = layers.every(l => Math.abs(l.a / hc - Math.round(l.a / hc)) < 1e-6);
        return { kind: 'series', badge: 'exact', p, q, ax, L, Wd, h1, h2, layers, ex, Qex: qx * Wd, onFaces,
          name: `${layers.length > 1 ? 'Layers in series' : 'Uniform flow'} between two rivers`, formula: `Fixed heads ${fmtHead(h1)} (${SIDE_NAMES[p]}) and ${fmtHead(h2)} (${SIDE_NAMES[q]}), the other sides no-flow, ${layers.length} layer${layers.length > 1 ? 's' : ''} across the flow (${layers.map(l => `${l.name}, ${fmtLen(l.b - l.a)}`).join('; ')}): the same flow q = Δh/Σ(Lᵢ/Tᵢ) crosses every layer, so the head falls most steeply in the poorest conductor (Darcy in series, like resistors). Total flow ${fmtFlow(qx * Wd)}.` };
      }
      if (along.every(Boolean)) {
        const layers = layersOf(along, Wd), Qex = layers.reduce((a, l) => a + l.K * b * (l.b - l.a), 0) * (h1 - h2) / L;
        if (h1 === h2) continue;
        return { kind: 'parallel', badge: 'exact', p, q, ax, L, Wd, h1, h2, layers, ex: s => h1 + (h2 - h1) * s / L, Qex,
          name: 'Layers side by side along the flow', formula: `Fixed heads ${fmtHead(h1)} and ${fmtHead(h2)} on the ${SIDE_NAMES[p]} and ${SIDE_NAMES[q]} sides, ${layers.length} strips along the flow (${layers.map(l => l.name).join(', ')}): the head falls in a straight line in all of them, and each carries q = K·b·Δh/L, so the coarse strips carry most of the water (in parallel, like resistors). Total flow ${fmtFlow(Qex)}.` };
      }
    }
  }
  return null;
}
// observation points of a Theis test: the probes ≥ 2 cells from the well, or one at a tenth of the way to the nearest side
function theisObs(cs, A) {
  const w = S.gw.wells[0], c0 = cellAt(A, w.x, w.y), { nx, dx, dy } = A.g, wx = (c0 % nx + 0.5) * dx, wy = (Math.floor(c0 / nx) + 0.5) * dy;
  let pts = S.probes.filter(p => Math.hypot(p.x - wx, p.y - wy) >= 2 * Math.max(dx, dy)).map((p, k) => ({ x: p.x, y: p.y, name: `P${S.probes.indexOf(p) + 1}` })).slice(0, 4);
  if (!pts.length) { const db = Math.min(wx, S.W - wx, wy, S.H - wy); pts = [{ x: Math.min(S.W, wx + Math.max(0.1 * db, 3 * dx)), y: wy, name: 'auto point' }]; }
  return { wx, wy, pts };
}
function gwError(cs, R) {
  const { nx, dx, dy } = R.A.g, n = R.A.n, xy = c => [(c % nx + 0.5) * dx, (Math.floor(c / nx) + 0.5) * dy];
  if (cs.kind === 'thiem') {
    const w = R.X.wells[0], [wx, wy] = xy(w.c), rmin = cs.R / 10, sref = cs.Q / (2 * Math.PI * cs.T) * Math.log(10);
    let e = 0;
    for (let c = 0; c < n; c++) { if (!Number.isFinite(R.head[c]) || Number.isFinite(R.X.hv[c])) continue; const [x, y] = xy(c);
      if (Math.hypot(x - cs.cx, y - cs.cy) >= cs.R || Math.hypot(x - wx, y - wy) < rmin) continue; e = Math.max(e, Math.abs(R.head[c] - thiemExact(cs, x, y, wx, wy))); }
    const bore = R.wells[0][1], bex = thiemExact(cs, wx + cs.rw, wy, wx, wy), sb = cs.hR - bex, eb = Math.abs(bore - bex) / sb;
    // the classic two-observation-well reading of a pumping test: T from the heads at R/10 and R/2
    const hAt = r => interpCells(R.A, R.head, wx + r, wy, c => Number.isFinite(R.head[c])), r1 = cs.R / 10, r2 = cs.R / 2, Test = cs.Q * Math.log(r2 / r1) / (2 * Math.PI * (hAt(r2) - hAt(r1)));
    const lakeQ = R.F[0];
    return { main: e / sref, label: 'max head error beyond R/10, of the drawdown there', bore: eb, Test,
      extra: `${fmtLen(e)} at worst, against a drawdown of ${fmtLen(sref)} at R/10. In the bore (r_w = ${fmtLen(cs.rw)}): ${fmtHead(bore)} vs Thiem's ${fmtHead(bex)} (<b>${(100 * eb).toPrecision(2)}%</b> of its ${fmtLen(sb)} drawdown): the well's cell averages over ${fmtLen(dx)}, so its head is lifted to the bore with Peaceman's equivalent radius r_eq = ${fmtLen(PEACEMAN(dx, dy))}. Thiem's two-well formula on the heads at R/10 and R/2 gives T = ${fmtE(Test)} m²/s vs ${fmtE(cs.T)} (${(100 * Math.abs(Test / cs.T - 1)).toPrecision(2)}%). All ${fmtFlow(cs.Q)} pumped comes in from the lake: ${fmtFlow(lakeQ)}.` };
  }
  if (cs.kind === 'theis') {
    const T = R.tr; if (!T) return null;
    const o = theisObs(cs, R.A), mirror = [[-o.wx, o.wy], [2 * S.W - o.wx, o.wy], [o.wx, -o.wy], [o.wx, 2 * S.H - o.wy]], pre = cs.Q / (4 * Math.PI * cs.T);
    let e = 0, smax = 0, used = 0, tLast = NaN; const curves = [];
    for (const p of o.pts) {
      const r = Math.hypot(p.x - o.wx, p.y - o.wy), rimg = Math.min(...mirror.map(([x, y]) => Math.hypot(p.x - x, p.y - y))), cv = { name: p.name, r, t: [], s: [], ex: [] };
      T.t.forEach((t, k) => {
        const u = r * r * cs.S / (4 * cs.T * t), ex = pre * W.ws_theis_w(u), img = pre * W.ws_theis_w(rimg * rimg * cs.S / (4 * cs.T * t));
        const s = R.h0 ? interpCells(R.A, R.h0, p.x, p.y, c => Number.isFinite(R.h0[c])) - interpCells(R.A, T.th.subarray(k * R.A.n, (k + 1) * R.A.n), p.x, p.y, c => Number.isFinite(R.h0[c])) : NaN;
        cv.t.push(t); cv.s.push(s); cv.ex.push(ex);
        if (img > 1e-3 * ex || !(ex > 0)) return;
        e = Math.max(e, Math.abs(s - ex)); smax = Math.max(smax, ex); used++; tLast = Number.isFinite(tLast) ? Math.max(tLast, t) : t;
      });
      curves.push(cv);
    }
    const bore = T.wells[T.K - 1][0][1], h0w = interpCells(R.A, R.h0, o.wx, o.wy, c => Number.isFinite(R.h0[c])), sb = h0w - bore, sbx = pre * W.ws_theis_w(cs.rw * cs.rw * cs.S / (4 * cs.T * T.t[T.K - 1]));
    if (!used) return { main: NaN, label: '', curves, extra: 'The box sides are felt before the drawdown reaches the observation point: make the box larger or the test shorter.' };
    return { main: e / smax, label: `max drawdown error, of the largest (${o.pts.map(p => p.name).join(', ')})`, curves, tLast,
      extra: `${fmtLen(e)} at worst over ${used} comparisons, against drawdowns up to ${fmtLen(smax)}; compared up to t = ${fmtTime(tLast)}${tLast < T.t[T.K - 1] * 0.999 ? ` (later the box sides start to be felt: the nearest image well would add more than 0.1%)` : ''}. In the bore at the end: ${fmtLen(sb)} vs Theis ${fmtLen(sbx)} (Peaceman).` };
  }
  // layers and mounds: along the flow axis
  let e = 0, span = 0;
  for (let c = 0; c < n; c++) { if (!Number.isFinite(R.head[c])) continue; const [x, y] = xy(c), s = cs.ax === 'x' ? x : y, v = cs.ex(s); e = Math.max(e, Math.abs(R.head[c] - v)); span = Math.max(span, Math.abs(v - cs.h1)); }
  if (cs.kind === 'mound') {
    const drained = -(R.info.sideQ[cs.p] + R.info.sideQ[cs.q]), rq = cs.R * cs.L * cs.Wd;
    return { main: e / (span || 1), label: 'max head error, of the largest head change', extra: `${fmtLen(e)} at worst. ${cs.R ? `Recharge ${fmtFlow(rq)} drains to the two rivers: ${fmtFlow(drained)} (the water balance closes to round-off). The parabola is followed to second order.` : 'A straight line is reproduced exactly: what is left is round-off.'}` };
  }
  const Q = R.info.sideQ[cs.p];
  return { main: e / (span || 1), label: 'max head error, of the head difference', Q, Qex: cs.Qex,
    extra: `${fmtLen(e)} at worst. Flow through the box ${fmtFlow(Q)} vs exact ${fmtFlow(cs.Qex)} (${Math.abs(Q / cs.Qex - 1).toExponential(1)}). ${cs.kind === 'parallel' ? 'Strips along the flow do not mix: every one has the same straight head line.' : cs.onFaces ? 'Every layer boundary falls on a cell face, and the face rates use the harmonic mean of the two soils, so the straight lines are reproduced exactly: what is left is round-off.' : '<span class="badge warn">off-grid layer</span> A layer boundary cuts through cells, which then take one soil or the other: refine the grid or snap the layer to a cell face.'}` };
}
function drawGw(x0, y0, wpx, hpx) {
  const R = gw, sh = gwShown(); if (!sh) return;
  const { nx, ny, dx, dy } = R.A.g, vals = gwValues(sh), L = gwLut(), [lo, hi] = grange, inv = 255 / (hi - lo), mat = S.view === 'mat';
  off.width = nx; off.height = ny;
  const img = offCtx.createImageData(nx, ny), px = img.data;
  for (let r2 = 0; r2 < ny; r2++) {
    const j = ny - 1 - r2;
    for (let i = 0; i < nx; i++) {
      const c = j * nx + i, o = 4 * (r2 * nx + i), s = R.A.owner[c];
      if (mat || !Number.isFinite(vals[c]) || Number.isFinite(R.X.hv[c])) {
        const col = SOIL[s >= 0 ? soilOf(S.shapes[s]) : S.gw.soil].col, k = mat ? 1 : Number.isFinite(R.X.hv[c]) ? 0.8 : 0.55;
        px[o] = parseInt(col.slice(1, 3), 16) * k; px[o + 1] = parseInt(col.slice(3, 5), 16) * k; px[o + 2] = parseInt(col.slice(5, 7), 16) * k; px[o + 3] = 255; continue;
      }
      const q = Math.max(0, Math.min(255, Math.round((vals[c] - lo) * inv)));
      px[o] = L[3 * q]; px[o + 1] = L[3 * q + 1]; px[o + 2] = L[3 * q + 2]; px[o + 3] = 255;
    }
  }
  offCtx.putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = S.smooth;
  ctx.drawImage(off, x0, y0, wpx, hpx);
  // head contours and arrows of the flow q = −T∇h (in the aquifer; lakes hold their level, barriers have none)
  if (!mat && (S.iso || S.hflux)) { let a = Infinity, z = -Infinity; for (const v of sh.head) if (Number.isFinite(v)) { a = Math.min(a, v); z = Math.max(z, v); } drawIsoFlux(sh.head, nx, ny, dx, dy, c => R.X.tr[c], a, z); }
}
function drawGwSides() {
  ctx.font = '600 11px system-ui';
  for (let k = 0; k < 4; k++) {
    const [P0, Q0] = sideEnds(k), [ax, ay] = toPx(...P0), [bx, by] = toPx(...Q0), sd = S.gw.sides[k], col = GBC[sd.t].col, sel = S.sel && S.sel.side === k;
    if (sel) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 8; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); }
    ctx.strokeStyle = col; ctx.lineWidth = 4; ctx.setLineDash(sd.t === 0 ? [8, 5] : []);
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); ctx.setLineDash([]);
    if (sd.t === 0 || (gw && !gw.X.sideFree[k])) continue;
    const txt = sd.t === 1 ? `h ${fmtHead(sd.a)}` : `q ${fmtE(sd.a)} m²/s`, mx = (ax + bx) / 2, my = (ay + by) / 2, n = [[1, 0], [-1, 0], [0, -1], [0, 1]][k];
    ctx.fillStyle = col; ctx.textAlign = k === 0 ? 'left' : k === 1 ? 'right' : 'center';
    ctx.fillText(txt, mx + n[0] * 8, my + n[1] * 10 + (k === 3 ? 0 : 4));
  }
}
function drawWells() {
  S.gw.wells.forEach((w, k) => {
    const [x, y] = toPx(w.x, w.y), sel = S.sel && S.sel.well === k, hot = S.hover && S.hover.well === k, inj = (w.Q || 0) < 0;
    ctx.lineWidth = sel ? 3 : 2; ctx.strokeStyle = sel ? '#fff' : CHROME.surface; ctx.fillStyle = inj ? '#00a888' : '#e24d8b';
    ctx.beginPath(); ctx.arc(x, y, hot || sel ? 8 : 7, 0, 7); ctx.fill(); ctx.stroke();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(x - 3.5, y); ctx.lineTo(x + 3.5, y); if (inj) { ctx.moveTo(x, y - 3.5); ctx.lineTo(x, y + 3.5); } ctx.stroke();
    ctx.fillStyle = CHROME.ink; ctx.font = '600 11px system-ui'; ctx.textAlign = 'left';
    ctx.fillText(`W${k + 1} ${fmtE(Math.abs(w.Q || 0))} L/s`, x + 10, y + 4);
  });
}
function setGwSide(k, obj) { S.gw.sides[k] = obj; S.touched.edges = true; S.sel = { side: k }; solveGw(); renderAll(); saveHash(); }
const wellAt = (px, py) => S.physics === 'gw' ? S.gw.wells.findIndex(w => { const [x, y] = toPx(w.x, w.y); return Math.hypot(x - px, y - py) < 9; }) : -1;
function addWell(x, y) {
  if (S.gw.wells.length >= 6) { flash('Up to 6 wells.'); return; }
  S.gw.wells.push({ x, y, Q: 5, rw: 0.15 }); S.sel = { well: S.gw.wells.length - 1 }; S.touched.edges = true;
  solveGw(); renderAll(); saveHash();
}
function removeWell(k) { S.gw.wells.splice(k, 1); S.sel = null; solveGw(); renderAll(); saveHash(); }
function setWell(k, obj) { Object.assign(S.gw.wells[k], obj); S.sel = { well: k }; solveGw(); renderAll(); saveHash(); }
function gwStatus() {
  if (!gw) { $('status').innerHTML = ''; return; }
  const i = gw.info;
  if (!i.anch) { $('status').innerHTML = '<span><b style="color:var(--crit)">not solved</b>: nothing fixes the water level. Set a side to a fixed head or draw a lake (a shape of "Lake or river"); a pocket cut off by barriers needs its own.</span>'; return; }
  const lk = gw.X.lakes.slice(0, 4).map((l, k) => `lake ${l.s + 1} (${fmtHead(l.h)}): <b>${gw.F[k] >= 0 ? 'feeds' : 'gains'} ${fmtFlow(Math.abs(gw.F[k]))}</b>`);
  const sq = S.gw.sides.map((sd, k) => sd.t !== 0 && gw.X.sideFree[k] ? `${SIDE_NAMES[k]} side: ${i.sideQ[k] >= 0 ? 'in' : 'out'} ${fmtFlow(Math.abs(i.sideQ[k]))}` : '').filter(Boolean);
  const T = S.gw.mode === 'pump' && gwTr && gwTr.R.tr, sh = gwShown();
  const tpart = S.gw.mode !== 'pump' ? [] : gwRunning ? ['<b>pumping test running…</b>'] : !T ? ['pumping test: <b>press Run test</b>'] : (() => { const k = sh.k, out = gwTr.R.tr, tot = out.stored[k] + out.side[k].reduce((a, b) => a + b, 0) + (out.F[k] || []).reduce((a, b) => a + b, 0);
    return [`t = <b>${fmtTime(sh.t)}</b> of ${fmtTime(out.t[out.K - 1])}`, `${gwTr.R.info.tsteps} steps (BDF2), ${(gwTr.R.info.tcg / Math.max(1, gwTr.R.info.tsteps)).toFixed(1)} CG it/step`, `from storage ${fmtFlow(out.stored[k])}${tot > 0 ? ` (${(100 * out.stored[k] / tot).toFixed(0)}% of the inflow)` : ''}`, `water balance mismatch ${gwTr.R.info.tbal.toExponential(1)} (worst step)`]; })();
  $('status').innerHTML = [i.ok ? `steady state: <b>${i.nunk}</b> unknowns, ${i.cg} CG iterations (residual ${i.res.toExponential(1)})` : '<b style="color:var(--crit)">the solve did not converge</b>', ...tpart,
    i.pumped ? `pumped ${fmtFlow(i.pumped)}` : '', gw.rech ? `recharge ${fmtFlow(gw.rech)}` : '', ...lk, ...sq,
    `water balance (steady) mismatch ${i.bal.toExponential(1)}`, gw.vmax ? `fastest groundwater ${fmtVel(gw.vmax)}` : ''].filter(Boolean).map(s => `<span>${s}</span>`).join('');
}
function gwGuide() {
  const sd = S.gw.sides, lakes = S.shapes.filter(isLake), wells = S.gw.wells;
  const levels = new Set([...lakes.map(s => s.hd ?? 10), ...sd.filter((s, k) => s.t === 1 && (!gw || gw.X.sideFree[k])).map(s => s.a)]);
  const anchored = !!(gw ? gw.info.anch : lakes.length || sd.some(s => s.t === 1)), driven = levels.size >= 2 || wells.some(w => w.Q) || !!S.gw.rch || S.shapes.some(sh => sh.rc) || sd.some(s => s.t === 2 && s.a);
  const pump = S.gw.mode === 'pump', ran = !!(gwTr && gwTr.R.tr);
  const st = { shape: true, material: S.touched.material, edges: anchored && driven, run: !!(gw && gw.info.ok && driven && (!pump || ran)), check: !!(gw && gw.case && gw.info.ok && (!gw.case.transient || ran)) };
  let next;
  if (!st.material) next = { step: 'material', txt: `The whole box is an aquifer of ${SOIL[S.gw.soil].name.toLowerCase()}, ${S.gw.b} m thick. Pick its soil in the bar below the canvas; shapes you draw become zones of another soil, lakes or barriers.`, act: [`Keep ${SOIL[S.gw.soil].name.toLowerCase()}`, () => { S.touched.material = true; renderGuide(); }] };
  else if (!anchored) next = { step: 'edges', txt: 'Fix the water level somewhere: pick Fixed head and click a side of the box, or draw a lake.', act: ['Fixed head', () => armBrush(1)] };
  else if (!driven) next = { step: 'edges', txt: 'Everything sits at one water level, so nothing flows: place a well with the Well tool, give a side another head, or add recharge.', act: ['Place a well', () => setTool('well')] };
  else if (!st.run) next = pump ? { step: 'run', txt: 'Press Run test: the wells switch on at t = 0 and the drawdown spreads out; scrub through time with the slider.', act: ['Run test', gwRunTest] }
    : { step: 'run', txt: 'The head could not be solved: check that some water level is fixed in every part of the aquifer.', act: null };
  else if (!gw.case) next = { step: 'check', txt: 'No textbook solution matches this setup: press Estimate the grid error in Check for an error band on the heads and flows, or open an example marked "exact".', act: ['Estimate the grid error', runEstimate] };
  else next = { step: 'check', txt: gw.case.transient ? 'Compare with Theis in Check: the drawdown at the observation point against the exact curve.' : 'Compare with the exact answer in Check, then run a convergence study as the grid refines.', act: gw.case.transient ? null : ['Convergence study', runStudy] };
  return { st, next };
}
function syncGwControls() {
  $('gwView').value = S.gw.view; $('gwSoil').value = S.gw.soil; $('gwB').value = S.gw.b; $('gwRch').value = S.gw.rch || 0; $('gwMode').value = S.gw.mode;
  $('gwDur').value = String(DURATIONS.reduce((b, d) => Math.abs(Math.log(d[0] / S.gw.tEnd)) < Math.abs(Math.log(b / S.gw.tEnd)) ? d[0] : b, DURATIONS[0][0]));
  $('smoothGw').checked = S.gw.smooth !== false; $('newSoil').value = S.gw.newSoil || 'gravel';
  const T = S.gw.mode === 'pump' && gwTr && gwTr.R.tr;
  $('gwPump').style.display = S.gw.mode === 'pump' ? '' : 'none';
  $('gwTime').max = T ? T.K - 1 : 0; $('gwTime').value = T ? (S.gw.tk >= 0 ? S.gw.tk : T.K - 1) : 0; $('gwTime').disabled = !T;
  $('gwTimeTxt').textContent = T ? `t = ${fmtTime(T.t[S.gw.tk >= 0 ? S.gw.tk : T.K - 1])}` : gwRunning ? 'running…' : 'not run yet';
  $('gwRun').disabled = gwRunning;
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
  ctx.fillText(`${fmtLen(S.W)} × ${fmtLen(S.H)} · grid lines every ${fmtLen(step)}${S.physics === 'flow' && buoyOn() ? ' · gravity ↓ (warm rises)' : ''}`, x0, y0 - 8);

  if (S.physics === 'elec') { if (elec) drawElec(x0, y0, wpx, hpx); }
  else if (S.physics === 'mag') { if (mag) drawMag(x0, y0, wpx, hpx); }
  else if (S.physics === 'gw') { if (gw) drawGw(x0, y0, wpx, hpx); }
  else if (S.physics === 'flow' && fA && fu) drawFlow(x0, y0, wpx, hpx);
  else if (cur && cur.nb > 0) {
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
      if (!matView && (S.iso || S.hflux)) drawIsoFlux(field, nx, ny, cur.g.dx, cur.g.dy, c => cur.inside[c] ? MAT[S.shapes[cur.owner[c]].mat].k : 0, ...range);
    }
  }
  // edges, coloured by the condition of the current physics (in air flow obstacle edges are walls)
  const COLS = S.physics === 'solid' ? MBC : S.physics === 'flow' ? FBC : S.physics === 'elec' ? EBC : S.physics === 'mag' ? MAGEDGE : S.physics === 'gw' ? GBC : HBC;
  S.shapes.forEach((sh, s) => {
    sh.pts.forEach((p, e) => {
      const q = sh.pts[(e + 1) % sh.pts.length], sel = S.sel && S.sel.s === s && S.sel.e === e;
      const [ax, ay] = toPx(...p), [bx, by] = toPx(...q);
      const bc = S.physics === 'solid' ? sh.edges[e].m : S.physics === 'flow' ? { t: 0 } : S.physics === 'elec' ? { t: isCond(sh) ? 1 : 0 } : S.physics === 'mag' ? { t: isMagnet(sh) ? 2 : carries(sh) && sh.I ? 1 : muOf(sh.mat) > 10 ? 3 : 0 } : S.physics === 'gw' ? { t: isLake(sh) ? 1 : 0 } : sh.edges[e];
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
  if (S.physics === 'flow') drawSides();
  if (S.physics === 'elec') drawElecSides();
  if (S.physics === 'mag') drawMagSides();
  if (S.physics === 'gw') { drawGwSides(); drawWells(); }
  drawHover();
  if (S.draft) {
    const pts = S.draft.preview || S.draft.pts;
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.setLineDash([4, 3]);
    ctx.beginPath(); pts.forEach((p, i) => { const [x, y] = toPx(...p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    if (S.draft.kind !== 'poly' && S.draft.kind !== 'line') ctx.closePath();
    ctx.stroke(); ctx.setLineDash([]);
    for (const p of S.draft.pts) { const [x, y] = toPx(...p); ctx.fillStyle = '#fff'; ctx.fillRect(x - 3, y - 3, 6, 6); }
  }
  (S.lines || []).forEach((l, k) => {
    const [x0, y0] = toPx(...l.a), [x1, y1] = toPx(...l.b), hot = S.hover && S.hover.line === k;
    ctx.strokeStyle = CHROME.surface; ctx.lineWidth = 5; ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
    ctx.strokeStyle = LINE_COL[k]; ctx.lineWidth = hot ? 3.5 : 2.5; ctx.setLineDash([8, 4]); ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke(); ctx.setLineDash([]);
    for (const [x, y] of [[x0, y0], [x1, y1]]) { ctx.fillStyle = LINE_COL[k]; ctx.fillRect(x - 3.5, y - 3.5, 7, 7); }
    ctx.fillStyle = CHROME.ink; ctx.font = '600 11px system-ui'; ctx.textAlign = 'left'; ctx.fillText(`L${k + 1}`, x1 + 7, y1 - 6);
  });
  S.probes.forEach((p, k) => {
    const [x, y] = toPx(p.x, p.y);
    ctx.fillStyle = SERIES[k]; ctx.strokeStyle = CHROME.surface; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x, y, 6, 0, 7); ctx.fill(); ctx.stroke();
    ctx.fillStyle = CHROME.ink; ctx.font = '600 11px system-ui'; ctx.textAlign = 'left';
    ctx.fillText(`P${k + 1}`, x + 9, y - 6);
  });
  drawLegend();
}
// ---------------------------------------------------------------- 3D view (extruded section)
let v3 = null, is3D = false, dirty3D = true, last3D = 0;
const hexRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const elecFmt = () => S.elec.view === 'phi' ? fmtV : fmtEf;
function legendInfo() {
  if (S.physics === 'gw') return gw && S.view === 'field' ? { lut: gwLut(), lo: grange[0], hi: grange[1], fmt: S.gw.view === 'speed' ? fmtVel : v => `${v.toPrecision(4)} m`, title: $('gwView').selectedOptions[0].text } : null;
  if (S.physics === 'elec') return elec && S.view === 'field' ? { lut: elecLut(), lo: erange[0], hi: erange[1], fmt: elecFmt(), title: $('elecView').selectedOptions[0].text } : null;
  if (S.physics === 'mag') return mag && S.view === 'field' ? { lut: magLut(), lo: mrange[0], hi: mrange[1], fmt: magFmt(), title: $('magView').selectedOptions[0].text } : null;
  if (S.physics === 'flow') return fA ? { lut: flowLut(), lo: frange[0], hi: frange[1], fmt: ({ p: fmtPa, vort: v => v.toPrecision(3) + ' 1/s', temp: v => v.toPrecision(4) + ' °C' }[S.flow.view] || fmtSpeed), title: $('flowView').selectedOptions[0].text } : null;
  if (S.physics === 'solid') return showSolidField() ? { lut: curLut(), lo: srange[0], hi: srange[1], fmt: S.solid.view === 'disp' ? fmtLen : fmtPa, title: $('solidView').selectedOptions[0].text } : null;
  return S.view === 'field' ? { lut: DIVERGING, lo: range[0], hi: range[1], fmt: v => v.toPrecision(4) + ' °C', title: 'temperature' } : null;
}
// what the depth means in each physics, and how deep to draw it
function depthInfo() {
  const big = Math.max(S.W, S.H);
  if (S.physics === 'solid' && S.solid.plane === 'stress') return { depth: 0.18 * Math.min(S.W, S.H), word: 'thin plate',
    text: '<b>Plane stress</b>: a <b>thin plate</b> loaded in its own plane (drawn thicker than it is, so you can see it). It is free to get a little thinner or thicker; the deformation is magnified like in 2D.' };
  if (S.physics === 'solid') return { depth: 1.8 * big, word: 'long, cannot stretch along z',
    text: '<b>Plane strain</b>: a <b>long body</b> held so it cannot stretch along its length (a dam, a tunnel lining, a long beam between walls). Every slice deforms the same way.' };
  if (anyRZ()) return { depth: 0.6 * big, word: 'round: spun about the left side',
    text: `<b>Round (axisymmetric)</b>: the slice is a half-plane through an object that is the same all the way round the axis (the left side of the box), like a sphere, a coil or a bobbin. The 3D view shows the slice drawn out sideways; the real object is that slice spun once round the axis. ${S.physics === 'elec' ? 'Charges, capacitances and energies are for the whole object.' : 'Currents run round the axis; energies and inductances are for the whole object.'}` };
  if (S.physics === 'elec') return { depth: 1.2 * big, word: 'long, every slice the same',
    text: '<b>2D electrostatics</b> is the same in every slice along z: <b>long</b> electrodes, cables, strips and plates. The coloured slice on the back wall is the result; the metal conductors run the full depth; charges and capacitances are per metre of length.' };
  if (S.physics === 'mag') return { depth: 1.2 * big, word: 'long, every slice the same',
    text: '<b>2D magnetostatics</b> is the same in every slice along z: <b>long</b> wires, cables, coils seen end-on, iron cores and bar magnets. Currents run along z; the field lies in the slice. Energies and inductances are per metre of length.' };
  if (S.physics === 'gw') return { depth: 0.08 * big, word: `aquifer ${S.gw.b} m thick (drawn thicker)`,
    text: `<b>Groundwater</b> in a confined aquifer seen from above: a layer of soil ${S.gw.b} m thick between impermeable beds, with the same head through its thickness (Dupuit). The coloured slice is the result; lakes and barriers run through the whole layer; wells are screened over all of it.` };
  if (S.physics === 'flow') return { depth: 0.7 * big, word: 'every slice the same',
    text: '<b>2D flow</b> is the same in every slice along z: the middle of a <b>long channel</b>, or flow past a <b>long pipe or wing</b>. The coloured slice on the back wall is the result; the particles drift with the flow at every depth; obstacles run the full depth; the glass walls are the sides of the box.' };
  return { depth: 1.8 * big, word: 'long, every slice the same',
    text: '<b>Heat</b> is solved on a <b>2D slice of a long body</b>: no heat flows along z, so every slice has the same temperatures. Each edge you set is a <b>face</b> running the full length.' };
}
function scene3D() {
  const di = depthInfo(), depth = di.depth, W3 = S.W, H3 = S.H;
  let mesh;
  if (S.physics === 'flow' && fA && ffield.length === fA.n) {
    const { nx, ny, dx, dy } = fA.g, L = flowLut(), [lo, hi] = frange, inv = 255 / (hi - lo);
    mesh = View3D.grid({ nx, ny, depth, face: -depth, node: (i, j) => [i * dx, j * dy], extrude: c => fA.solid[c] === 1,
      color: c => {
        if (fA.solid[c] && S.flow.view !== 'temp') return hexRgb(MAT[S.shapes[fA.owner[c]].mat].col).map(v => v * 0.7);
        const q = Math.max(0, Math.min(255, Math.round((ffield[c] - lo) * inv))); return [L[3 * q], L[3 * q + 1], L[3 * q + 2]];
      } });
  } else if (S.physics === 'elec' && elec) {
    const { nx, ny, dx, dy } = elec.A.g, vals = elecValues(), L = elecLut(), [lo, hi] = erange, inv = 255 / (hi - lo);
    mesh = View3D.grid({ nx, ny, depth, face: -depth, node: (i, j) => [i * dx, j * dy], extrude: c => !Number.isFinite(elec.ex[c]),
      color: c => {
        if (!Number.isFinite(vals[c]) || S.view === 'mat') { const s = elec.A.owner[c]; return s >= 0 ? hexRgb(MAT[S.shapes[s].mat].col).map(v => v * 0.7) : [26, 26, 26]; }
        const q = Math.max(0, Math.min(255, Math.round((vals[c] - lo) * inv))); return [L[3 * q], L[3 * q + 1], L[3 * q + 2]];
      } });
  } else if (S.physics === 'mag' && mag) {
    const { nx, ny, dx, dy } = mag.A.g, vals = magValues(), L = magLut(), [lo, hi] = mrange, inv = 255 / (hi - lo);
    mesh = View3D.grid({ nx, ny, depth, face: -depth, node: (i, j) => [i * dx, j * dy], extrude: c => mag.A.owner[c] >= 0 && !MAT[S.shapes[mag.A.owner[c]].mat].fluid,
      color: c => {
        if (!Number.isFinite(vals[c]) || S.view === 'mat') { const s = mag.A.owner[c]; return s >= 0 ? hexRgb(MAT[S.shapes[s].mat].col).map(v => v * 0.7) : [26, 26, 26]; }
        const q = Math.max(0, Math.min(255, Math.round((vals[c] - lo) * inv))); return [L[3 * q], L[3 * q + 1], L[3 * q + 2]];
      } });
  } else if (S.physics === 'gw' && gw && gwShown()) {
    const { nx, ny, dx, dy } = gw.A.g, vals = gwValues(gwShown()), L = gwLut(), [lo, hi] = grange, inv = 255 / (hi - lo);
    mesh = View3D.grid({ nx, ny, depth, face: -depth, node: (i, j) => [i * dx, j * dy], extrude: c => Number.isFinite(gw.X.hv[c]) || !(gw.X.tr[c] > 0),
      color: c => {
        if (!Number.isFinite(vals[c]) || Number.isFinite(gw.X.hv[c]) || S.view === 'mat') { const s = gw.A.owner[c]; return hexRgb(SOIL[s >= 0 ? soilOf(S.shapes[s]) : S.gw.soil].col).map(v => v * 0.7); }
        const q = Math.max(0, Math.min(255, Math.round((vals[c] - lo) * inv))); return [L[3 * q], L[3 * q + 1], L[3 * q + 2]];
      } });
  } else if (S.physics === 'solid' && showSolidField()) {
    const { A, disp } = solid, { nx, dx, dy } = A.g, vals = solidValues(), f = defFactor(), L = curLut(), [lo, hi] = srange;
    mesh = View3D.grid({ nx, ny: A.g.ny, depth, node: (i, j) => { const q = j * (nx + 1) + i; return [i * dx + f * disp[2 * q], j * dy + f * disp[2 * q + 1]]; },
      extrude: c => Number.isFinite(vals[c]),
      color: c => { if (!Number.isFinite(vals[c])) return null; const q = Math.max(0, Math.min(255, Math.round((vals[c] - lo) / (hi - lo) * 255))); return [L[3 * q], L[3 * q + 1], L[3 * q + 2]]; } });
  } else if (cur) {
    const { nx, ny, dx, dy } = cur.g, [lo, hi] = range, inv = 255 / (hi - lo), matView = S.view === 'mat' || S.physics !== 'heat';
    mesh = View3D.grid({ nx, ny, depth, node: (i, j) => [i * dx, j * dy], extrude: c => !!cur.inside[c] && !(S.physics === 'solid' && MAT[S.shapes[cur.owner[c]].mat].fluid),
      color: c => {
        if (!cur.inside[c]) return null;
        if (matView) return hexRgb(MAT[S.shapes[cur.owner[c]].mat].col);
        const q = Math.max(0, Math.min(255, Math.round((field[c] - lo) * inv))); return [DIVERGING[3 * q], DIVERGING[3 * q + 1], DIVERGING[3 * q + 2]];
      } });
  } else mesh = View3D.grid({ nx: 0, ny: 0, depth, node: () => [0, 0], color: () => null, extrude: () => false });
  // frame: the box edges; selection: white outlines front and back (a selected edge is a whole face in 3D)
  const lines = { pos: [], col: [] }, seg = (a, b, rgb) => { lines.pos.push(...a, ...b); lines.col.push(...rgb, ...rgb); };
  const grey = [0.33, 0.33, 0.33], white = [1, 1, 1], zf = depth * 0.004, zb = -depth * 1.004;
  for (const z of [0, -depth]) { seg([0, 0, z], [W3, 0, z], grey); seg([W3, 0, z], [W3, H3, z], grey); seg([W3, H3, z], [0, H3, z], grey); seg([0, H3, z], [0, 0, z], grey); }
  for (const [x, y] of [[0, 0], [W3, 0], [W3, H3], [0, H3]]) seg([x, y, 0], [x, y, -depth], grey);
  const glass = { pos: [], col: [], nrm: [] };
  const gquad = (a, b, c, d, n, rgb) => { for (const v of [a, b, c, a, c, d]) { glass.pos.push(...v); glass.col.push(...rgb); glass.nrm.push(...n); } };
  if (boxPhys()) {
    const corners = [[[0, 0], [0, H3]], [[W3, 0], [W3, H3]], [[0, 0], [W3, 0]], [[0, H3], [W3, H3]]], nn = [[-1, 0, 0], [1, 0, 0], [0, -1, 0], [0, 1, 0]], SL = S.physics === 'elec' ? EBC : S.physics === 'mag' ? MGBC : S.physics === 'gw' ? GBC : FBC;
    (S.physics === 'elec' ? S.elec.sides : S.physics === 'mag' ? S.mag.sides : S.physics === 'gw' ? S.gw.sides : S.flow.sides).forEach((sd, k) => {
      const [[ax, ay], [bx, by]] = corners[k], sel = S.sel && S.sel.side === k;
      gquad([ax, ay, 0], [bx, by, 0], [bx, by, -depth], [ax, ay, -depth], nn[k], sel ? [1, 1, 1] : hexRgb(SL[sd.t].col).map(v => v / 255));
      if (sel) { seg([ax, ay, zf], [bx, by, zf], white); seg([ax, ay, zb], [bx, by, zb], white); seg([ax, ay, 0], [ax, ay, -depth], white); seg([bx, by, 0], [bx, by, -depth], white); }
    });
  }
  if (S.physics === 'gw') S.gw.wells.forEach(w => { seg([w.x, w.y, zf], [w.x, w.y, zb], [0.89, 0.3, 0.55]); seg([w.x, w.y, zf], [w.x, w.y, depth * 0.6], [0.89, 0.3, 0.55]); });
  const sel = S.sel && S.sel.s != null && S.shapes[S.sel.s];
  if (sel) {
    const pts = sel.pts, n = pts.length;
    if (S.sel.e != null) {
      const P = pts[S.sel.e], Q = pts[(S.sel.e + 1) % n];
      seg([...P, zf], [...Q, zf], white); seg([...P, zb], [...Q, zb], white); seg([...P, zf], [...P, zb], white); seg([...Q, zf], [...Q, zb], white);
      const e = [Q[0] - P[0], Q[1] - P[1]], l = Math.hypot(...e) || 1;
      gquad([...P, zf], [...Q, zf], [...Q, zb], [...P, zb], [e[1] / l, -e[0] / l, 0], [1, 1, 1]);
    } else {
      for (let k = 0; k < n; k++) { const P = pts[k], Q = pts[(k + 1) % n]; seg([...P, zf], [...Q, zf], white); seg([...P, zb], [...Q, zb], white); }
      if (n <= 12) for (const P of pts) seg([...P, zf], [...P, zb], white);
    }
  }
  const labels = [
    { p: [W3 / 2, 0, 0], text: `width ${fmtLen(W3)}` }, { p: [0, H3 / 2, 0], text: `height ${fmtLen(H3)}` },
    { p: [W3, H3, -depth / 2], text: `depth z: ${di.word}`, color: '#7fd1c6' },
  ];
  if (S.physics === 'flow' && buoyOn()) { // which way is down: an arrow beside the box
    const x = W3 * 1.08, a = [x, H3 * 0.8, 0], b = [x, H3 * 0.3, 0], amber = [0.82, 0.56, 0.02], d = 0.04 * H3;
    seg(a, b, amber); seg(b, [x - d, b[1] + 1.5 * d, 0], amber); seg(b, [x + d, b[1] + 1.5 * d, 0], amber);
    labels.push({ p: [x, H3 * 0.86, 0], text: 'gravity', color: '#d28e05' });
  }
  if (sel) { const c = sel.pts.reduce((a, p) => [a[0] + p[0] / sel.pts.length, a[1] + p[1] / sel.pts.length], [0, 0]); labels.push({ p: [c[0], c[1], zf], text: describeHit(S.sel), color: '#ffffff' }); }
  if (boxPhys() && S.sel && S.sel.side != null) { const k = S.sel.side, c = [[0, H3 / 2], [W3, H3 / 2], [W3 / 2, 0], [W3 / 2, H3]][k]; labels.push({ p: [c[0], c[1], -depth / 2], text: describeHit(S.sel), color: '#ffffff' }); }
  return { bounds: { W: W3, H: H3, depth }, solid: mesh, glass: { pos: new Float32Array(glass.pos), col: new Float32Array(glass.col), nrm: new Float32Array(glass.nrm) }, lines, labels, legend: legendInfo(), caption: di.text };
}
// particles through the whole depth of the flow box: each keeps its own z and follows the current flow field (which is
// the same in every slice). They move even while the simulation is paused, as a picture of the flow; nearer ones look
// bigger and brighter, and their motion against the slice behind them shows the depth.
const NP3 = 900;
let p3 = null;
function initP3(depth) {
  p3 = { depth, fA, x: new Float64Array(NP3), y: new Float64Array(NP3), z: new Float64Array(NP3), age: new Float64Array(NP3), life: new Float64Array(NP3) };
  for (let k = 0; k < NP3; k++) { spawnP3(k); p3.age[k] = Math.random() * p3.life[k]; }
}
function spawnP3(k) {
  p3.z[k] = -Math.random() * p3.depth; p3.age[k] = 0; p3.life[k] = 2.5 + 3 * Math.random();
  for (let n = 0; n < 30; n++) { const x = Math.random() * S.W, y = Math.random() * S.H; if (fluidAt(x, y)) { p3.x[k] = x; p3.y[k] = y; return; } }
  p3.x[k] = -1;
}
function stepP3(dtReal) {
  if (!(S.physics === 'flow' && fA && fu && S.flow.tracers)) { if (p3) { p3 = null; v3.setParticles(null); } return false; }
  const depth = depthInfo().depth;
  if (!p3 || p3.depth !== depth || p3.fA !== fA) initP3(depth);
  const um = Math.max(fget(7), 1e-12), L = Math.max(S.W, S.H), k = 0.2 * L / um, dt = dtReal * k; // the fastest fluid crosses the box in ~5 s
  const tail = 0.1 * k, sp = [], sc = [], hp = [], hc = [];
  for (let n = 0; n < NP3; n++) {
    p3.age[n] += dtReal;
    if (p3.x[n] < 0 || p3.age[n] > p3.life[n]) { spawnP3(n); if (p3.x[n] < 0) continue; }
    let x = p3.x[n], y = p3.y[n];
    const [u1, v1] = velAt(x, y), [u2, v2] = velAt(x + 0.5 * dt * u1, y + 0.5 * dt * v1);
    x += dt * u2; y += dt * v2; [x, y] = wrapXY(x, y);
    if (!fluidAt(x, y)) { spawnP3(n); continue; }
    p3.x[n] = x; p3.y[n] = y;
    const a = p3.age[n], f = Math.min(1, a / 0.4, (p3.life[n] - a) / 0.6), z = p3.z[n], c = [0.86 * f, 0.9 * f, f];
    sp.push(x - tail * u2, y - tail * v2, z, x, y, z); sc.push(c[0] * 0.35, c[1] * 0.35, c[2] * 0.35, ...c);
    hp.push(x, y, z); hc.push(...c);
  }
  v3.setParticles({ streaks: { pos: new Float32Array(sp), col: new Float32Array(sc) }, heads: { pos: new Float32Array(hp), col: new Float32Array(hc) } });
  return true;
}
function setSwayBtn(on) { $('swayBtn').classList.toggle('on', on); }
function set3D(on) {
  if (on && !v3) {
    v3 = window.View3D && View3D.create($('gl3d'), $('ov3d'));
    if (!v3) { flash('The 3D view needs WebGL, which is turned off in this browser.'); on = false; }
    else { v3.onSway = setSwayBtn; if (q.get('sway') === '0') v3.setSway(false); setSwayBtn(v3.sway); }
  }
  is3D = on; document.body.classList.toggle('v3d', on);
  document.querySelectorAll('#viewToggle button[data-v]').forEach(b => b.classList.toggle('on', b.dataset.v === (on ? '3d' : '2d')));
  closeMenu();
  if (on) { update3D(true); flash('3D view: drag to turn · right-drag to pan · scroll to zoom · double-click resets. Switch to 2D to edit.'); }
  else setHint();
}
function update3D(force) {
  if (!is3D || !v3) return;
  const sc = scene3D(), first = force;
  $('cap3d').innerHTML = sc.caption + '<br><span class="muted">A 2D simulation is exact for this kind of object: it is not a cut through a 3D result.</span>';
  v3.setScene(sc, !first); if (first) v3.reset();
  dirty3D = false; last3D = performance.now();
}
document.querySelectorAll('#viewToggle button[data-v]').forEach(b => b.onclick = () => set3D(b.dataset.v === '3d'));
$('swayBtn').onclick = () => { if (v3) v3.setSway(!v3.sway); };
window.addEventListener('resize', () => { if (is3D && v3) v3.render(); });
// light highlight on what a click would act on
function drawHover() {
  const h = S.hover; if (!h || drag) return;
  ctx.save(); ctx.strokeStyle = 'rgba(255,255,255,0.45)'; ctx.lineCap = 'round';
  const seg = (P, Q) => { const [ax, ay] = toPx(...P), [bx, by] = toPx(...Q); ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); };
  if (h.side != null) { ctx.lineWidth = 12; seg(...sideEnds(h.side)); }
  else if (h.probe != null) { const p = S.probes[h.probe]; if (p) { const [x, y] = toPx(p.x, p.y); ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(x, y, 10, 0, 7); ctx.stroke(); } }
  else if (S.shapes[h.s]) {
    const pts = S.shapes[h.s].pts;
    if (h.e != null) { ctx.lineWidth = 10; seg(pts[h.e], pts[(h.e + 1) % pts.length]); }
    else { ctx.lineWidth = 4; ctx.beginPath(); pts.forEach((p, i) => { const [x, y] = toPx(...p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }); ctx.closePath(); ctx.stroke(); ctx.fillStyle = 'rgba(255,255,255,0.06)'; ctx.fill(); }
  }
  ctx.restore();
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
const SEQ_AIR = lut(['#123034', '#14505a', '#137a85', '#1fa6a8', '#5fcfc4', '#a8ecdf', '#effffb']); // speed (one hue, dark → light)
const flowLut = () => S.flow.view === 'speed' ? SEQ_AIR : DIVERGING; // temperature uses the Heat tab's cold ↔ hot colours
// Isotherms (marching squares through the cell centres, at round temperature steps) and conduction heat-flux
// arrows q = −k∇T on a coarse grid. T: cell temperatures; kOf(c): conductivity of cell c, or 0 where no heat
// is computed (outside the shapes, obstacles that hold their temperature).
// contour segments of T (marching squares between cell centres, in cell units) at nice levels strictly inside (lo, hi);
// cached on the array itself, the range and the cells that count, so an unchanged field is not traced again every frame
let isoCache = null;
function isoSegments(T, nx, ny, ok, lo, hi) {
  const n = nx * ny, mask = new Uint8Array(n);
  for (let c = 0; c < n; c++) mask[c] = ok(c) ? 1 : 0;
  const C = isoCache;
  if (C && C.T === T && C.lo === lo && C.hi === hi && C.nx === nx && C.ny === ny && C.mask.every((v, c) => v === mask[c])) return C;
  // levels strictly inside the range: one at exactly the lowest or highest set value only traces round-off
  const st = niceStep((hi - lo) / 10), eps = 1e-6 * (hi - lo), first = Math.ceil((lo + eps) / st) * st, out = [];
  const P = [[0, 0], [1, 0], [1, 1], [0, 1]], t = [0, 0, 0, 0];
  let levels = 0;
  for (let v = first; v < hi - eps; v += st) {
    levels++;
    for (let j = 0; j + 1 < ny; j++) for (let i = 0; i + 1 < nx; i++) {
      const c0 = j * nx + i, c = [c0, c0 + 1, c0 + nx + 1, c0 + nx];
      if (!(mask[c[0]] && mask[c[1]] && mask[c[2]] && mask[c[3]])) continue;
      let neg = 0; for (let e = 0; e < 4; e++) { t[e] = T[c[e]] - v; if (t[e] < 0) neg++; }
      if (neg === 0 || neg === 4) continue;
      // corners (i,j) (i+1,j) (i+1,j+1) (i,j+1); crossing points on the four sides of the square
      const pts = [];
      for (let e = 0; e < 4; e++) {
        const a = t[e], b = t[(e + 1) % 4];
        if ((a < 0) !== (b < 0)) { const f = a / (a - b), A = P[e], B = P[(e + 1) % 4]; pts.push(i + A[0] + f * (B[0] - A[0]), j + A[1] + f * (B[1] - A[1])); }
      }
      if (pts.length >= 4) out.push(pts[0], pts[1], pts[2], pts[3]);
      if (pts.length === 8) out.push(pts[4], pts[5], pts[6], pts[7]);
    }
  }
  isoCache = { T, lo, hi, nx, ny, mask, levels, seg: Float32Array.from(out) };
  return isoCache;
}
function drawIsoFlux(T, nx, ny, dx, dy, kOf, lo, hi, vecOf) { // vecOf(c): the arrow's vector instead of −k∇T (magnetism: B)
  if (!(hi > lo)) return { levels: 0, arrows: 0 };
  const ok = c => kOf(c) > 0 && Number.isFinite(T[c]);
  const X = i => toPx((i + 0.5) * dx, 0)[0], Y = j => toPx(0, (j + 0.5) * dy)[1];
  let levels = 0, arrows = 0;
  if (S.iso) {
    // the contour segments, in cell units, are traced once per field (the page redraws every frame) and only mapped to pixels here
    const iso = isoSegments(T, nx, ny, ok, lo, hi), x0 = X(0), sx = X(1) - x0, y0 = Y(0), sy = Y(1) - y0, sg = iso.seg;
    levels = iso.levels;
    ctx.lineWidth = 1; ctx.strokeStyle = 'rgba(10,10,10,0.55)';
    ctx.beginPath();
    for (let k = 0; k < sg.length; k += 4) { ctx.moveTo(x0 + sx * sg[k], y0 + sy * sg[k + 1]); ctx.lineTo(x0 + sx * sg[k + 2], y0 + sy * sg[k + 3]); }
    ctx.stroke();
  }
  if (S.hflux) {
    // sample every ~26 px; gradient by central differences inside, one-sided at the edge of the heat region
    const pxCell = Math.min(X(1) - X(0), Y(0) - Y(1)), every = Math.max(1, Math.round(26 / Math.max(pxCell, 1e-9)));
    const samp = [];
    for (let j = Math.floor(every / 2); j < ny; j += every) for (let i = Math.floor(every / 2); i < nx; i += every) {
      const c = j * nx + i; if (!ok(c)) continue;
      const g = (a, b, h) => ok(a) && ok(b) ? (T[b] - T[a]) / (2 * h) : ok(b) ? (T[b] - T[c]) / h : ok(a) ? (T[c] - T[a]) / h : 0;
      const gx = g(i > 0 ? c - 1 : -1, i + 1 < nx ? c + 1 : -1, dx), gy = g(j > 0 ? c - nx : -1, j + 1 < ny ? c + nx : -1, dy);
      if (vecOf) { const v = vecOf(c); samp.push([i, j, v[0], v[1]]); continue; }
      const k = kOf(c); samp.push([i, j, -k * gx, -k * gy]);
    }
    const mags = samp.map(([, , a, b]) => Math.hypot(a, b)).sort((a, b) => a - b), ref = mags[Math.floor(0.95 * (mags.length - 1))] || 0;
    if (ref > 0) {
      const len = 0.85 * every * pxCell;
      ctx.lineCap = 'round';
      for (const pass of [0, 1]) {
        ctx.strokeStyle = pass ? 'rgba(255,255,255,0.95)' : 'rgba(0,0,0,0.6)'; ctx.lineWidth = pass ? 1.4 : 3.2;
        ctx.beginPath();
        for (const [i, j, qx, qy] of samp) {
          const m = Math.hypot(qx, qy); if (m < 0.03 * ref) continue;
          const l = len * Math.min(1, m / ref), ux = qx / m, uy = -qy / m; // screen y points down
          const cx = X(i), cy = Y(j), ax = cx - 0.5 * l * ux, ay = cy - 0.5 * l * uy, bx = cx + 0.5 * l * ux, by = cy + 0.5 * l * uy, hd = Math.min(5, 0.35 * l);
          ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
          ctx.moveTo(bx - hd * (ux - 0.6 * uy), by - hd * (uy + 0.6 * ux)); ctx.lineTo(bx, by); ctx.lineTo(bx - hd * (ux + 0.6 * uy), by - hd * (uy - 0.6 * ux));
          if (!pass) arrows++;
        }
        ctx.stroke();
      }
      ctx.lineCap = 'butt';
    }
  }
  overlayStats = { levels, arrows };
  return overlayStats;
}
let overlayStats = { levels: 0, arrows: 0 };
function drawFlow(x0, y0, wpx, hpx) {
  const { nx, ny } = fA.g, L = flowLut(), [lo, hi] = frange, inv = 255 / (hi - lo);
  off.width = nx; off.height = ny;
  const img = offCtx.createImageData(nx, ny), px = img.data;
  for (let r2 = 0; r2 < ny; r2++) {
    const j = ny - 1 - r2;
    for (let i = 0; i < nx; i++) {
      const c = j * nx + i, o = 4 * (r2 * nx + i);
      if (fA.solid[c] && S.flow.view !== 'temp') { const col = MAT[S.shapes[fA.owner[c]].mat].col; px[o] = parseInt(col.slice(1, 3), 16) * 0.55; px[o + 1] = parseInt(col.slice(3, 5), 16) * 0.55; px[o + 2] = parseInt(col.slice(5, 7), 16) * 0.55; px[o + 3] = 255; continue; }
      const q = Math.max(0, Math.min(255, Math.round((ffield[c] - lo) * inv)));
      px[o] = L[3 * q]; px[o + 1] = L[3 * q + 1]; px[o + 2] = L[3 * q + 2]; px[o + 3] = 255;
    }
  }
  offCtx.putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = S.smooth;
  ctx.drawImage(off, x0, y0, wpx, hpx);
  if (S.flow.view === 'temp' && S.flow.heat && (S.iso || S.hflux)) {
    const fl = fluidNow(), { dx, dy } = fA.g;
    drawIsoFlux(ffield, nx, ny, dx, dy, c => !fA.solid[c] ? fl.k : S.shapes[fA.owner[c]].cond ? MAT[S.shapes[fA.owner[c]].mat].k : 0, lo, hi);
  }
  if (S.flow.tracers && tr) {
    ctx.strokeStyle = 'rgba(255,255,255,0.75)'; ctx.fillStyle = 'rgba(255,255,255,0.75)'; ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let k = 0; k < NTR; k++) {
      if (tr.x[k] < 0) continue;
      const [ax, ay] = toPx(tr.x[k], tr.y[k]), [bx, by] = toPx(tr.px[k], tr.py[k]);
      if (Math.abs(ax - bx) + Math.abs(ay - by) < 1.2) { ctx.rect(ax - 0.7, ay - 0.7, 1.4, 1.4); continue; }
      ctx.moveTo(bx, by); ctx.lineTo(ax, ay);
    }
    ctx.stroke(); ctx.fill();
  }
}
const sideEnds = k => [[[0, 0], [0, S.H]], [[S.W, 0], [S.W, S.H]], [[0, 0], [S.W, 0]], [[0, S.H], [S.W, S.H]]][k];
function drawSides() {
  for (let k = 0; k < 4; k++) {
    const [P0, Q0] = sideEnds(k), [ax, ay] = toPx(...P0), [bx, by] = toPx(...Q0), sd = S.flow.sides[k], col = FBC[sd.t].col;
    const sel = S.sel && S.sel.side === k;
    if (sel) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 8; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); }
    ctx.strokeStyle = col; ctx.lineWidth = 4; ctx.setLineDash(sd.t === 4 ? [8, 5] : sd.t === 5 ? [2, 6] : []);
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); ctx.setLineDash([]);
    // inward normal on screen (y down) and the side's direction
    const n = [[1, 0], [-1, 0], [0, -1], [0, 1]][k], tdir = k < 2 ? [0, -1] : [1, 0];
    ctx.fillStyle = col; ctx.strokeStyle = col; ctx.lineWidth = 1.6;
    for (let m = 0; m < 6; m++) {
      const f = (m + 0.5) / 6, x = ax + (bx - ax) * f, y = ay + (by - ay) * f;
      let d = null, sx = x, sy = y, len = 14;
      if (sd.t === 1) { d = n; sx = x - n[0] * 16; sy = y - n[1] * 16; }
      else if (sd.t === 2) { d = [-n[0], -n[1]]; sx = x + 2 * d[0]; sy = y + 2 * d[1]; }
      else if (sd.t === 3) { const sg = Math.sign(sd.a || 1); d = [tdir[0] * sg, tdir[1] * sg]; sx = x - d[0] * 7 - n[0] * 7; sy = y - d[1] * 7 - n[1] * 7; }
      else if (sd.t === 5) { if (m % 2 === 0) { ctx.beginPath(); ctx.arc(x - n[0] * 9, y - n[1] * 9, 4, 0, 2 * Math.PI); ctx.stroke(); } continue; }
      else if (sd.t === 0) { ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - 8 * n[0] + 5 * n[1], y - 8 * n[1] - 5 * n[0]); ctx.stroke(); continue; }
      if (!d) continue;
      const ex = sx + d[0] * len, ey = sy + d[1] * len;
      ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(ex, ey); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(ex, ey); ctx.lineTo(ex - 5 * d[0] + 3 * d[1], ey - 5 * d[1] - 3 * d[0]); ctx.lineTo(ex - 5 * d[0] - 3 * d[1], ey - 5 * d[1] + 3 * d[0]); ctx.fill();
    }
  }
}
function niceStep(raw) { const p = 10 ** Math.floor(Math.log10(raw)), f = raw / p; return (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * p; }
function drawLegend() {
  const lb = $('legendBar'), c2 = lb.getContext('2d'), h = lb.height, w = lb.width, cr = cv.getBoundingClientRect();
  c2.clearRect(0, 0, w, h);
  if (!S.shapes.length && !boxPhys()) return;
  if (S.physics === 'elec' && !elec) return;
  if (S.physics === 'mag' && !mag) return;
  if (S.physics === 'gw' && !gw) return;
  if (S.physics === 'gw' && S.view === 'mat') {
    const used = [...new Set([S.gw.soil, ...S.shapes.map(soilOf)])];
    ctx.font = '12px system-ui'; ctx.textAlign = 'right';
    used.forEach((m, i) => { const y = 18 + i * 18, x = cr.width - 12; ctx.fillStyle = SOIL[m].col; ctx.fillRect(x - 12, y - 9, 12, 12); ctx.fillStyle = CHROME.ink; ctx.fillText(SOIL[m].name, x - 18, y + 1); });
    return;
  }
  const matLegend = S.physics !== 'flow' && S.physics !== 'gw' && (S.view === 'mat' || (S.physics === 'solid' && !solid));
  if (matLegend) {
    const used = [...new Set(S.shapes.map(s => s.mat))];
    ctx.font = '12px system-ui'; ctx.textAlign = 'right';
    used.forEach((m, i) => { const y = 18 + i * 18, x = cr.width - 12; ctx.fillStyle = MAT[m].col; ctx.fillRect(x - 12, y - 9, 12, 12); ctx.fillStyle = CHROME.ink; ctx.fillText(MAT[m].name + (S.physics === 'solid' && MAT[m].fluid ? ' (not solid)' : ''), x - 18, y + 1); });
    return;
  }
  const fl = S.physics === 'flow', el = S.physics === 'elec', gwp = S.physics === 'gw', mg = S.physics === 'mag';
  const L = fl ? flowLut() : el ? elecLut() : mg ? magLut() : gwp ? gwLut() : curLut(), rg = fl ? frange : el ? erange : mg ? mrange : gwp ? grange : S.physics === 'solid' ? srange : range;
  for (let y = 0; y < h; y++) { const q = Math.round(255 * (1 - y / (h - 1))); c2.fillStyle = `rgb(${L[3 * q]},${L[3 * q + 1]},${L[3 * q + 2]})`; c2.fillRect(0, y, w, 1); }
  const r = lb.getBoundingClientRect();
  ctx.fillStyle = CHROME.ink2; ctx.font = '11px system-ui'; ctx.textAlign = 'right';
  const lx = r.left - cr.left - 4;
  const fmt = gwp ? (S.gw.view === 'speed' ? fmtVel : v => `${v.toPrecision(4)} m`) : el ? elecFmt() : mg ? magFmt() : fl ? ({ p: fmtPa, vort: v => v.toPrecision(3) + ' 1/s', temp: v => v.toPrecision(4) + ' °C' }[S.flow.view] || fmtSpeed)
    : S.physics === 'solid' ? (S.solid.view === 'disp' ? fmtLen : fmtPa) : v => v.toPrecision(4) + ' °C';
  for (let k = 0; k <= 4; k++) { const v = rg[1] - (rg[1] - rg[0]) * k / 4, y = r.top - cr.top + r.height * k / 4; ctx.fillText(fmt(v), lx, y + 4); }
  ctx.fillStyle = CHROME.ink;
  ctx.fillText(gwp ? $('gwView').selectedOptions[0].text : el ? $('elecView').selectedOptions[0].text : mg ? $('magView').selectedOptions[0].text : fl ? $('flowView').selectedOptions[0].text : S.physics === 'solid' ? $('solidView').selectedOptions[0].text : 'temperature', cr.width - 10, 16);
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
// profile chart: lines and reference dots against a position axis
function drawXY(canvas, { series, xlabel, ylabel }) {
  const d = window.devicePixelRatio || 1, r = canvas.getBoundingClientRect();
  if (!r.width) return;
  canvas.width = Math.round(r.width * d); canvas.height = Math.round(r.height * d);
  const c = canvas.getContext('2d'); c.setTransform(d, 0, 0, d, 0, 0);
  c.fillStyle = CHROME.surface; c.fillRect(0, 0, r.width, r.height);
  const all = series.flatMap(s => s.pts).filter(([x, y]) => isFinite(x) && isFinite(y));
  if (all.length < 2) return;
  let [x0, x1] = [Math.min(...all.map(p => p[0])), Math.max(...all.map(p => p[0]))];
  let [y0, y1] = [Math.min(...all.map(p => p[1])), Math.max(...all.map(p => p[1]))];
  if (x1 <= x0) x1 = x0 + 1; const pad = (y1 - y0 || 1) * 0.08; y0 -= pad; y1 += pad;
  const L = 46, R = 64, T = 8, B = 32, pw = r.width - L - R, ph = r.height - T - B;
  const X = x => L + (x - x0) / (x1 - x0) * pw, Y = y => T + (1 - (y - y0) / (y1 - y0)) * ph;
  c.font = '11px system-ui'; c.strokeStyle = CHROME.grid; c.fillStyle = CHROME.ink2; c.lineWidth = 1; c.textAlign = 'right';
  for (const v of ticks(y0, y1, 4)) { c.beginPath(); c.moveTo(L, Y(v)); c.lineTo(L + pw, Y(v)); c.stroke(); c.fillText(fmtTick(v), L - 6, Y(v) + 4); }
  c.textAlign = 'center';
  for (const v of ticks(x0, x1, 4)) c.fillText(fmtTick(v), X(v), T + ph + 14);
  c.fillText(xlabel, L + pw / 2, T + ph + 28);
  c.save(); c.translate(11, T + ph / 2); c.rotate(-Math.PI / 2); c.fillText(ylabel, 0, 0); c.restore();
  for (const s of series) {
    c.strokeStyle = c.fillStyle = s.color;
    if (s.dots) { for (const [x, y] of s.pts) { c.beginPath(); c.arc(X(x), Y(y), 4, 0, 7); c.lineWidth = 2; c.strokeStyle = CHROME.surface; c.fill(); c.stroke(); } }
    else { c.lineWidth = 2; c.beginPath(); s.pts.forEach(([x, y], i) => i ? c.lineTo(X(x), Y(y)) : c.moveTo(X(x), Y(y))); c.stroke(); }
  }
  // legend (identity never by colour alone: dots = reference, lines = simulation)
  c.textAlign = 'left';
  series.forEach((s, i) => {
    const y = T + 10 + i * 15; c.fillStyle = s.color;
    if (s.dots) { c.beginPath(); c.arc(L + pw + 10, y - 4, 4, 0, 7); c.fill(); } else c.fillRect(L + pw + 5, y - 5, 10, 2);
    c.fillStyle = CHROME.ink; c.fillText(s.name, L + pw + 18, y);
  });
}
let lastFlowCheck = null;
// the Probes and plots chart: probes over time, the result along a line, or the forces on bodies over time
function drawPlot() {
  const pl = plotNow(), el = $('probeChart');
  if (pl.startsWith('line:')) {
    const k = +pl.slice(5), d = lineData(k), key = viewKey();
    if (!d || !d.f[key]) { drawXY(el, { series: [], xlabel: '', ylabel: '' }); return; }
    drawXY(el, { series: [{ name: `L${k + 1}`, color: SERIES[k], pts: d.s.map((s, i) => [s, d.f[key][i]]).filter(([, y]) => Number.isFinite(y)) }], xlabel: `distance along L${k + 1} (m)`, ylabel: KEY_LABEL[key] || key });
    return;
  }
  if (pl === 'force') {
    const fs = bodyForces() || [], series = [];
    fs.slice(0, 3).forEach((b, k) => { const q = 0.5 * fluidNow().rho * b.U * b.U * b.D, nm = fs.length > 1 ? ` B${b.s + 1}` : '';
      series.push({ name: `c_D${nm}`, color: SERIES[2 * k], xs: fhist.t, ys: (fhist.fd[k] || []).map(x => x / q) }, { name: `c_L${nm}`, color: SERIES[2 * k + 1], xs: fhist.t, ys: (fhist.fl[k] || []).map(x => x / q) }); });
    drawChart(el, { series, ylabel: 'drag c_D, lift c_L', hover: chartHover.probeChart, empty: 'Run to see the forces' });
    return;
  }
  if (S.physics === 'gw' && S.gw.mode === 'pump' && gwTr && gwTr.R.tr) {
    const d = gwTimeSeries(), series = d.cols.map((cl, k) => ({ name: cl.name, color: cl.exact ? '#9c9c9c' : SERIES[k % SERIES.length], pts: d.t.map((t, i) => [Math.log10(t), cl.v[i]]).filter(([, y]) => Number.isFinite(y)) }));
    drawXY(el, { series, xlabel: 'log₁₀ time since pumping began (s)', ylabel: 'drawdown s (m)' });
    return;
  }
  if (S.physics === 'solid' || S.physics === 'elec' || S.physics === 'mag' || S.physics === 'gw') {
    const f = S.probes.length ? fieldsAt(S.probes.map(p => p.x), S.probes.map(p => p.y)) : null, key = viewKey();
    drawXY(el, { series: f ? [{ name: 'probes', color: SERIES[0], dots: true, pts: S.probes.map((p, k) => [k + 1, f[key][k]]).filter(([, y]) => Number.isFinite(y)) }] : [], xlabel: 'probe number', ylabel: KEY_LABEL[key] });
    return;
  }
  if (S.physics === 'flow') {
    const key = viewKey(), pick = { u_m_s: 'u', v_m_s: 'v', p_Pa: 'p', T_C: 'T' }[key];
    drawChart(el, { series: S.probes.map((p, k) => ({ name: `P${k + 1}`, color: SERIES[k], xs: fhist.t, ys: pick ? ((fhist.pq || [])[k] || {})[pick] || [] : fhist.probes[k] || [] })), ylabel: pick ? KEY_LABEL[key] : 'speed (m/s)', hover: chartHover.probeChart, empty: 'Place a probe or draw a line, then run' });
    return;
  }
  drawChart(el, { series: S.probes.map((p, k) => ({ name: `P${k + 1}`, color: SERIES[k], xs: hist.t, ys: hist.probes[k] || [] })), ylabel: 'T (°C)', hover: chartHover.probeChart, empty: 'Place a probe or draw a line, then run' });
}
function drawCharts() {
  drawPlot();
  if (S.physics === 'flow') {
    const ch = lastFlowCheck && lastFlowCheck.chart;
    if (ch && !ch.time) drawXY($('errChart'), ch);
    else drawChart($('errChart'), { series: ch ? ch.series : [], ylabel: ch ? ch.ylabel : '', hover: chartHover.errChart, empty: flowCase && flowCase.kind !== 'hint' ? 'Run to compare' : 'No reference solution for this setup' });
    return;
  }
  if (S.physics !== 'heat') return;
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
  if (caseInfo && caseInfo.steadyOnly) lastErr = steadied ? steadyErr() : { valid: false, note: 'The exact answer is for the steady state: press Steady state (or run until nothing changes).' };
  else if (caseInfo && t > 0 && !steadied) { const ex = exactField(caseInfo, cur, t); if (ex) lastErr = { ...errorsOf(field, ex.T, cur), ...ex }; }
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
  if (ownPage()) { requestAnimationFrame(frame); return; }
  if (S.running && S.physics === 'heat') { advance(dt); renderVal(); renderGuide(); }
  if (S.running && S.physics === 'flow') { advanceFlow(dt); renderVal(); renderGuide(); renderProbes(); }
  if (is3D && v3) {
    if (dirty3D || (S.running && now - last3D > 150)) update3D(false);
    const moving = stepP3(dt);
    if (!v3.tick(now) && moving) v3.render();
  } else draw();
  drawCharts(); renderStatus();
  requestAnimationFrame(frame);
}
// heat balance of the flow, per metre of depth: in from bodies and walls + carried in = carried out (once steady)
function heatStatus() {
  if (!S.flow.heat || !flow) return [];
  const fl = fluidNow(), k = fl.rho * fl.cp, qb = fget(11) * k, qw = fget(12) * k, hi = fget(13) * k, ho = fget(14) * k;
  // relative to the larger of the flows and the conduction scale k·ΔT (a closed box carries nothing out: walls in ≈ walls out)
  const gain = qb + qw + hi, mis = Math.abs(gain - ho) / Math.max(Math.abs(gain), Math.abs(ho), fl.k * tempSpan(), 1e-30);
  const rate = fget(10) * Math.max(S.W, S.H) / driverSpeed() / tempSpan();
  return [`heat in: bodies ${fmtE(qb)} W/m, walls ${fmtE(qw)} W/m, inflow ${fmtE(hi)} W/m · out with the flow ${fmtE(ho)} W/m${ho || gain ? ` (mismatch ${mis.toExponential(1)}, → 0 when steady)` : ''}`,
    `temperature change rate ${fmtE(rate)}`];
}
function renderStatus() {
  if (!cur) return;
  if (S.physics === 'flow') {
    if (!flow) { $('status').innerHTML = ''; return; }
    const qi = fget(8), qo = fget(9), mis = Math.abs(qi - qo) / Math.max(qi, qo, 1e-30);
    const U = driverSpeed(), L = Math.max(S.W, S.H), steady = fget(6) * L / (U * U);
    const rt = S.running ? (flowFF ? '<b>fast-forward to steady state</b>' : lagging ? `<b>${fmtE(achieved)}×</b> real time (asked ${fmtE(S.speed)}×)` : `${fmtE(S.speed)}× real time`) : 'paused';
    $('status').innerHTML = [`t = <b>${fmtTime(fget(0))}</b>`, rt, `step ${fmtTime(fget(1))}`, `steps ${fget(2)}`,
      `CG ${fget(4) ? (fget(3) / fget(4)).toFixed(1) : 0} it/solve`,
      fget(15) ? '<span title="Viscosity and heat conduction are solved implicitly, so the step is set by the flow speed only (the steady result is the same)">diffusion: implicit</span>' : '<span title="Diffusion is explicit: cheaper per step while the flow speed limits the step anyway">diffusion: explicit</span>',
      `max speed <b>${fmtSpeed(fget(7))}</b>`,
      `flow in ${fmtE(qi)} m²/s vs out ${fmtE(qo)} m²/s${qi + qo > 0 ? ` (mismatch ${mis.toExponential(1)})` : ''}`,
      `max divergence ${fmtE(fget(5))} 1/s`, `change rate ${fmtE(steady)} (→ 0 when steady)`, ...heatStatus()].map(s => `<span>${s}</span>`).join('');
    return;
  }
  if (S.physics === 'gw') { gwStatus(); return; }
  if (S.physics === 'elec') {
    if (!elec) { $('status').innerHTML = ''; return; }
    const i = elec.info;
    if (!i.anch) { $('status').innerHTML = '<span><b style="color:var(--crit)">not solved</b>: nothing fixes the potential. Set a side to a fixed potential or draw a metal shape (a conductor).</span>'; return; }
    const u = elecU();
    if (!i.ok && elec.floats.length && !elec.groups.length) { $('status').innerHTML = '<span><b style="color:var(--crit)">not solved</b>: a floating conductor needs something at a fixed potential near it (a side or another metal shape); alone its potential is undefined.</span>'; return; }
    const qs = elec.X.conds.slice(0, 4).map((c, k) => c.fl ? `shape ${c.s + 1} (floating, found at <b>${fmtV(elec.Vc[k])}</b>): ${fmtSI(c.Q, u.C)} (fixed)` : `shape ${c.s + 1} (${fmtV(c.V)}): <b>${fmtSI(elec.Q[k], u.C)}</b>`);
    const sq = S.elec.sides.map((sd, k) => sd.t === 1 && elec.X.sideFree[k] ? `${SIDE_NAMES[k]} side: ${fmtSI(i.sideQ[k], u.C)}` : '').filter(Boolean);
    $('status').innerHTML = [i.ok ? `solved${elec.X.rz ? ' (round)' : ''}: <b>${i.nunk}</b> unknowns, ${i.cg} CG iterations (residual ${i.res.toExponential(1)})` : '<b style="color:var(--crit)">the solve did not converge</b>',
      `charges ${elec.X.rz ? '(whole object)' : 'per metre'}: ${[...qs, ...sq].join(' · ') || 'none'}`, i.free ? `free charge ${fmtSI(i.free, u.C)}` : '',
      `charge balance (Gauss) mismatch ${i.bal.toExponential(1)}`, `field energy ${fmtSI(i.energy, u.J)}`,
      Number.isFinite(elec.cap) ? `C = <b>${fmtSI(elec.cap, u.F)}</b>` : '', `strongest field ${fmtEf(elec.emax)}`].filter(Boolean).map(s => `<span>${s}</span>`).join('');
    return;
  }
  if (S.physics === 'mag') {
    if (!mag) { $('status').innerHTML = ''; return; }
    const i = mag.info;
    if (!i.anch) { $('status').innerHTML = '<span><b style="color:var(--crit)">not solved</b>: nothing fixes A. Set a side to "Field along the side" (or an applied field).</span>'; return; }
    const cs = mag.X.coils.slice(0, 4).map(c => `shape ${c.s + 1}: <b>${fmtI(c.I)}</b>`);
    const u = magU(), rz = mag.X.rz;
    $('status').innerHTML = [i.ok ? `solved${rz ? ' (round)' : ''}: <b>${i.nunk}</b> unknowns, ${i.cg} CG iterations (residual ${i.res.toExponential(1)})` : '<b style="color:var(--crit)">the solve did not converge</b>',
      `currents (${rz ? 'ampere-turns, + anticlockwise seen from above' : '+ out of the page'}): ${cs.join(' · ') || 'none'}`, mag.X.coils.length && !rz ? `net ${fmtI(i.net)}` : '', mag.X.magnets.length ? `${mag.X.magnets.length} magnet${mag.X.magnets.length > 1 ? 's' : ''}` : '',
      `Ampère balance (currents vs H round the box) mismatch ${i.bal.toExponential(1)}`, `field energy ${fmtSI(i.energy, u.J)}`,
      Number.isFinite(mag.L) ? (rz ? `L/N² = <b>${fmtSI(mag.L, 'H')}</b> (×N² for N turns)` : `L = <b>${fmtSI(mag.L, 'H/m')}</b>`) : '', `strongest field ${fmtB(mag.bmax)}`].filter(Boolean).map(s => `<span>${s}</span>`).join('');
    return;
  }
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
function flash(msg) { if (circMode && window.WSCircuit) { WSCircuit.flash(msg); return; } if (cplMode && window.WSCoupled) { WSCoupled.flash(msg); return; } $('hint').textContent = msg; clearTimeout(flashTimer); flashTimer = setTimeout(setHint, 5000); }
function setHint() {
  $('hint').textContent = S.brush ? `Painting "${bcList()[S.brush.t].name}": click ${boxPhys() ? 'sides of the box' : 'edges'}. Esc or right-click stops.` : {
    select: `Click to select · drag a shape to move it · right-click anything for options · Ctrl+Z undoes.`, rect: 'Drag to draw a rectangle. Right-click or Esc cancels.',
    circle: 'Drag from the centre to draw a circle. Right-click or Esc cancels.', poly: 'Click corners; click the first corner, press Enter or right-click to close. Esc cancels.',
    probe: 'Click to place a probe (up to 6). Click a probe to remove it.',
    line: 'Drag a line to plot the result along it (up to 3 lines). Click a line to remove it.',
    well: 'Click to place a well (up to 6), or click a well to select it. Set its pumping rate in the Inspector.' }[S.tool];
}

// ---------------------------------------------------------------- guide (steps + next)
function flowGuide() {
  // something to compute: a moving fluid, buoyancy, or heat conducting through still fluid and bodies (a detected case)
  const sd = S.flow.sides, driven = sd.some(s => (s.t === 1 || s.t === 3 || s.t === 5) && s.a !== 0) || (buoyOn() && rayleigh() > 0) || !!(flowCase && (flowCase.kind === 'layers' || flowCase.kind === 'tg'));
  const inflow = sd.some(s => s.t === 1 && s.a !== 0), out = sd.some(s => s.t === 2);
  const chk = lastFlowCheck && Number.isFinite(lastFlowCheck.main);
  const st = { shape: true, material: S.touched.fluid, edges: driven && (!inflow || out), run: fget(0) > 0, check: !!(flowCase && flowCase.kind !== 'hint' && chk) };
  let next;
  if (!st.material) next = { step: 'material', txt: `The whole box is ${fluidNow().name}; shapes you draw become obstacles. Pick the fluid in the bar below the canvas, or keep ${fluidNow().name}.`, act: [`Keep ${fluidNow().name}`, () => { S.touched.fluid = true; renderGuide(); }] };
  else if (!driven) next = { step: 'edges', txt: 'Make the fluid move: pick Inflow (or Moving wall) below and click a side of the box, or heat one side and tick “warm rises”.', act: ['Inflow', () => armBrush(1)] };
  else if (inflow && !out) next = { step: 'edges', txt: 'Fluid coming in needs a way out: pick Outflow and click the opposite side.', act: ['Outflow', () => armBrush(2)] };
  else if (!st.run) next = { step: 'run', txt: 'Press Run and watch the tracer particles. Draw shapes to put obstacles in the flow.', act: ['Run', toggleRun] };
  else if (flowCase && flowCase.kind === 'hint') next = { step: 'check', txt: flowCase.text, act: flowCase.fix ? [flowCase.fixLabel || 'Set it', flowCase.fix] : null };
  else if (!flowCase) next = { step: 'check', txt: 'No reference solution matches this setup: the mass balance in the status bar is still checked. Examples marked "exact" or "reference" compare with known results.', act: ['Examples', openExamples] };
  else if (!st.check) next = { step: 'check', txt: flowCase.kind === 'cylinder' ? 'Keep running: once the wake sheds vortices the Strouhal number is measured.' : 'Keep running (or press Steady state): the comparison is meaningful once the flow has settled.', act: flowCase.kind === 'cylinder' ? null : ['Steady state', () => $('steadyBtn').click()] };
  else next = { step: 'check', txt: 'Compare with the reference in Check. Try a finer grid and watch the difference shrink.', act: null };
  return { st, next };
}
function elecGuide() {
  const sd = S.elec.sides, conds = S.shapes.filter(isCond);
  const levels = new Set([...conds.filter(s => !s.fl).map(s => s.V || 0), ...sd.filter((s, k) => s.t === 1 && (!elec || elec.X.sideFree[k])).map(s => s.a)]);
  const anchored = !!(elec ? elec.info.anch : conds.length || sd.some(s => s.t === 1)), driven = levels.size >= 2 || freeCharge() || conds.some(s => s.fl && s.Qf);
  const st = { shape: true, material: !S.shapes.length || S.touched.material, edges: anchored && driven, run: !!(elec && elec.info.ok && driven), check: !!(elec && elec.case && elec.info.ok) };
  let next;
  if (!st.material) next = { step: 'material', txt: 'Click a shape to choose its material: metals are conductors held at a potential, everything else is a dielectric with its own permittivity ε_r.', act: ['Choose material', () => { setTool('select'); S.sel = { s: 0 }; S.touched.material = true; renderAll(); }] };
  else if (!anchored) next = { step: 'edges', txt: 'Fix the potential somewhere: pick Fixed potential and click a side of the box, or draw a metal shape (a conductor).', act: ['Fixed potential', () => armBrush(1)] };
  else if (!driven) next = { step: 'edges', txt: conds.length ? 'Everything sits at one potential, so there is no field: select a metal shape and give it another potential (or set a side to one).' : 'Everything sits at one potential, so there is no field: give one side another potential, or a dielectric a charge density.',
    act: conds.length ? ['Select the conductor', () => { setTool('select'); S.sel = { s: S.shapes.indexOf(conds[conds.length - 1]) }; renderAll(); focusInspector('s_V'); }] : ['Fixed potential', () => { armBrush(1); S.brush.a = 100; renderBrush(); }] };
  else if (!st.run) next = { step: 'run', txt: 'The field could not be solved: check that some potential is fixed.', act: null };
  else if (!elec.case) next = { step: 'check', txt: 'No textbook solution matches this setup: press Estimate the grid error in Check for an error band on the capacitance, charges and fields, or open an example marked "exact".', act: ['Estimate the grid error', runEstimate] };
  else next = { step: 'check', txt: 'Compare with the exact answer in Check, then run a convergence study as the grid refines.', act: ['Convergence study', runStudy] };
  return { st, next };
}
function magGuide() {
  const sd = S.mag.sides, anchored = !!(mag ? mag.info.anch : sd.some(s => s.t !== 1)), metal = S.shapes.filter(carries);
  const driven = S.shapes.some(sh => (carries(sh) && sh.I) || isMagnet(sh)) || sd.some(s => s.t === 2 && s.a) || new Set(sd.filter(s => s.t === 0).map(s => s.a || 0)).size > 1;
  const st = { shape: true, material: !S.shapes.length || S.touched.material, edges: anchored && driven, run: !!(mag && mag.info.ok && driven), check: !!(mag && mag.case && mag.info.ok) };
  let next;
  if (!st.material) next = { step: 'material', txt: 'Click a shape to choose its material: metals can carry a current, iron and steel guide the field (high μ_r), NdFeB is a permanent magnet.', act: ['Choose material', () => { setTool('select'); S.sel = { s: 0 }; S.touched.material = true; renderAll(); }] };
  else if (!anchored) next = { step: 'edges', txt: 'Fix A somewhere: pick "Field along the side" and click a side of the box (with A = 0 there the field stays inside, like a boundary far away).', act: ['Field along the side', () => armBrush(0)] };
  else if (!driven) next = { step: 'edges', txt: metal.length ? 'Nothing makes a field yet: select a metal shape and give it a current (or draw an NdFeB magnet, or put an applied field on two opposite sides).' : 'Nothing makes a field yet: draw a metal shape and give it a current, draw an NdFeB magnet, or put a uniform applied field on two opposite sides.',
    act: metal.length ? ['Select the conductor', () => { setTool('select'); S.sel = { s: S.shapes.indexOf(metal[metal.length - 1]) }; renderAll(); focusInspector('s_I'); }] : ['Applied field', () => armBrush(2)] };
  else if (!st.run) next = { step: 'run', txt: 'The field could not be solved: check that some side fixes A.', act: null };
  else if (!mag.case) next = { step: 'check', txt: 'No textbook solution matches this setup: press Estimate the grid error in Check for an error band on the field, the energy and the inductance, or open an example marked "exact".', act: ['Estimate the grid error', runEstimate] };
  else next = { step: 'check', txt: 'Compare with the exact answer in Check, then run a convergence study as the grid refines.', act: ['Convergence study', runStudy] };
  return { st, next };
}
function guideState() {
  if (S.physics === 'flow') return flowGuide();
  if (S.physics === 'elec') return elecGuide();
  if (S.physics === 'mag') return magGuide();
  if (S.physics === 'gw') return gwGuide();
  const heat = S.physics === 'heat', hasShape = S.shapes.length > 0;
  const loaded = S.shapes.some(s => s.edges.some(e => e.m.t >= 3)) || S.solid.gravity || S.solid.thermal !== 'none';
  const supported = S.shapes.some(s => s.edges.some(e => e.m.t === 1 || e.m.t === 2));
  const st = {
    shape: hasShape, material: hasShape && S.touched.material,
    edges: hasShape && (heat ? S.touched.edges : loaded && (supported || S.touched.edges)),
    run: heat ? get(0) > 0 || steadied : !!(solid && solid.info.ok && loaded),
    check: heat ? !!caseInfo && get(0) > 0 : !!(solid && solid.case && solid.case.kind !== 'hint'),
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
  else if (heat && caseInfo && caseInfo.steadyOnly && !steadied) next = { step: 'check', txt: 'The exact answer for k(T) is the steady state: jump to it and compare in Check.', act: ['Steady state', () => $('steadyBtn').click()] };
  else if (heat && caseInfo && caseInfo.model) next = { step: 'check', txt: 'Compare with the lumped model in Check: the gap is the temperature spread inside the body. Try a lower-conductivity material and watch the Biot number grow.', act: null };
  else next = { step: 'check', txt: heat ? 'Compare with the exact solution in Check, then run a convergence study to watch the error shrink.' : 'Compare with the textbook answer in Check, then run a convergence study as the grid refines.', act: ['Convergence study', runStudy] };
  return { st, next };
}
function renderGuide() {
  const { st, next } = guideState();
  document.querySelectorAll('#steps button').forEach(b => { b.classList.toggle('done', !!st[b.dataset.step]); b.classList.toggle('cur', next.step === b.dataset.step); });
  $('runStepName').textContent = S.physics === 'solid' || S.physics === 'elec' || S.physics === 'mag' || (S.physics === 'gw' && S.gw.mode !== 'pump') ? 'Solve' : S.physics === 'gw' ? 'Run test' : 'Run';
  if ($('nextTxt').textContent !== next.txt) {
    $('nextTxt').textContent = next.txt;
    $('nextAct').innerHTML = '';
    if (next.act) { const b = document.createElement('button'); b.className = 'primary'; b.textContent = next.act[0]; b.onclick = next.act[1]; $('nextAct').appendChild(b); }
  }
  $('empty').style.display = S.shapes.length || boxPhys() ? 'none' : 'grid';
}
document.querySelectorAll('#steps button').forEach(b => b.onclick = () => {
  ({ shape: () => setTool('rect'), material: () => { setTool('select'); if (S.shapes.length) { S.sel = { s: 0 }; renderSel(); } }, edges: () => armBrush(1),
    run: () => { if (S.physics === 'gw') { if (S.gw.mode === 'pump') gwRunTest(); } else if (S.physics !== 'solid' && S.physics !== 'elec' && S.physics !== 'mag') toggleRun(); }, check: () => $('valBody').scrollIntoView({ behavior: 'smooth' }) })[b.dataset.step]();
});

// ---------------------------------------------------------------- brush (edge condition palette)
const bcList = () => S.physics === 'solid' ? MBC : S.physics === 'flow' ? FBC : S.physics === 'elec' ? EBC : S.physics === 'mag' ? MGBC : S.physics === 'gw' ? GBC : HBC;
function renderBrush() {
  const L = bcList();
  $('brush').firstElementChild.textContent = S.physics === 'flow' ? 'Box sides: pick a condition, then click a side of the box (obstacles are always walls)'
    : S.physics === 'elec' ? 'Box sides: pick a condition, then click a side of the box (metal shapes hold their own potential)'
    : S.physics === 'mag' ? 'Box sides: pick a condition, then click a side of the box (shapes carry their own currents and magnets)'
    : S.physics === 'gw' ? 'Box sides: pick a condition, then click a side of the box (lakes hold their own water level)' : 'Edge conditions: pick one, then click edges to apply it';
  $('brushChips').innerHTML = L.map((b, i) => `<button class="chip ${S.brush && S.brush.t === i ? 'on' : ''}" data-b="${i}" title="Paint: ${b.name}"><i style="background:${b.col}"></i>${b.name}</button>`).join(' ');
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
  else { if (is3D) set3D(false); setTool('select'); S.brush = bcList()[t].def(); }
  cv.classList.toggle('brush', !!S.brush);
  renderBrush(); setHint();
}
function paintSide(k) {
  if (S.physics === 'elec') { setElecSide(k, { t: S.brush.t, a: S.brush.a }); return; }
  if (S.physics === 'mag') { setMagSide(k, { t: S.brush.t, a: S.brush.a }); return; }
  if (S.physics === 'gw') { setGwSide(k, { t: S.brush.t, a: S.brush.a }); return; }
  const o = S.flow.sides[k], air = t => t === 1 || t === 2, same = air(o.t) === air(S.brush.t) && o.t !== 4 && S.brush.t !== 4;
  S.flow.sides[k] = { t: S.brush.t, a: S.brush.a, T: same ? o.T ?? (air(S.brush.t) ? 20 : null) : air(S.brush.t) ? 20 : null };
  pairPeriodic(k);
  S.touched.edges = true; S.sel = { side: k };
  setupFlow(true); renderAll(); saveHash();
}
function setFlowSide(k, obj) { S.flow.sides[k] = obj; pairPeriodic(k); S.touched.edges = true; setupFlow(true); renderAll(); saveHash(); }
function paintEdge(s, e) {
  const ed = S.shapes[s].edges[e];
  if (S.physics === 'solid') ed.m = { ...S.brush }; else Object.assign(ed, { t: S.brush.t, a: S.brush.a, b: S.brush.b, c: S.brush.c || 0 });
  S.touched.edges = true; S.sel = { s, e };
  apply(true);
}

// ---------------------------------------------------------------- panels
function renderAll() { renderSel(); renderVal(); renderProbes(); renderBrush(); renderGuide(); syncFlowControls(); syncGwControls(); dirty3D = true; }
function bcForm(list, e, idp) {
  const v = ([key, n, unit, title]) => `<label class="row">${n} <span><input type="number" step="any" id="${idp}${key}" value="${e[key]}" title="${title}"> ${unit}</span></label>`;
  return `<label class="row">${S.physics === 'solid' ? 'Support / load' : boxPhys() ? 'Side condition' : 'Heat condition'} <select id="${idp}t">${list.map((b, i) => `<option value="${i}" ${i === e.t ? 'selected' : ''}>${b.name}</option>`).join('')}</select></label>` + (list[e.t].p || []).map(v).join('');
}
// the Inspector in the groundwater tab: a side of the box, a well, or a shape (its soil, recharge, or a lake's level)
function renderGwSel(b, sel) {
  if (sel && sel.side != null) {
    const k = sel.side, sd = S.gw.sides[k], Lr = k < 2 ? S.H : S.W;
    b.className = 'small';
    b.innerHTML = `<div class="muted">The ${SIDE_NAMES[k]} side of the box, length ${fmtLen(Lr)}</div>` + bcForm(GBC, sd, 'g_') + `<div class="muted">${[
      'No flow: no water crosses it. Use it for a groundwater divide, a rock wall, or a symmetry line.',
      'Held at this water level: a river or lake along the side, or a boundary far enough away that pumping does not change it.',
      'A fixed inflow per metre of side (m³/s per m): regional groundwater arriving from upstream.'][sd.t]}${gw && sd.t !== 0 && gw.X.sideFree[k] ? ` Through it now: ${gw.info.sideQ[k] >= 0 ? 'in' : 'out'} ${fmtFlow(Math.abs(gw.info.sideQ[k]))}.` : ''}</div>`;
    $('g_t').onchange = () => { const t = +$('g_t').value; setGwSide(k, t === sd.t ? { ...sd } : GBC[t].def()); };
    if ($('g_a')) $('g_a').onchange = () => setGwSide(k, { ...sd, a: +$('g_a').value });
    return true;
  }
  if (sel && sel.well != null && S.gw.wells[sel.well]) {
    const k = sel.well, w = S.gw.wells[k], c = gw ? gw.X.wells[k] : null, wh = gw && gw.wells[k], req = gw ? PEACEMAN(gw.A.g.dx, gw.A.g.dy) : NaN;
    const dead = c && (Number.isFinite(gw.X.hv[c.c]) || !(gw.X.tr[c.c] > 0));
    b.className = 'small';
    b.innerHTML = `<div class="muted">Well W${k + 1} at (${fmtLen(w.x)}, ${fmtLen(w.y)})</div>
      <label class="row">Pumping rate <span><input type="number" step="any" id="w_Q" value="${w.Q || 0}"> L/s</span></label>
      <label class="row">Bore radius <span><input type="number" step="any" id="w_rw" value="${w.rw || 0.15}"> m</span></label>
      <label class="row">x <span><input type="number" step="any" id="w_x" value="${+w.x.toPrecision(6)}"> m</span></label>
      <label class="row">y <span><input type="number" step="any" id="w_y" value="${+w.y.toPrecision(6)}"> m</span></label>
      <div class="muted">${dead ? '<span class="badge warn">not pumping</span> It sits in a lake or a barrier, where there is no aquifer to pump from.' : `Positive takes water out, negative injects it. ${wh && Number.isFinite(wh[1]) ? `Steady head in the bore <b>${fmtHead(wh[1])}</b>${gw.h0 ? `, a drawdown of <b>${fmtLen(gw.h0[c.c] - wh[1])}</b>` : ''}; its cell (${fmtLen(gw.A.g.dx)} across) averages ${fmtHead(wh[0])}: the bore is found with Peaceman's equivalent radius r_eq = ${fmtLen(req)}.` : ''}`}</div>
      <div style="margin-top:6px"><button id="w_del">Remove the well</button></div>`;
    $('w_Q').onchange = () => setWell(k, { Q: +$('w_Q').value });
    $('w_rw').onchange = () => setWell(k, { rw: Math.max(0.01, +$('w_rw').value) });
    $('w_x').onchange = () => setWell(k, { x: Math.min(S.W, Math.max(0, +$('w_x').value)) });
    $('w_y').onchange = () => setWell(k, { y: Math.min(S.H, Math.max(0, +$('w_y').value)) });
    $('w_del').onclick = () => removeWell(k);
    return true;
  }
  if (!sel || sel.s == null || sel.e != null || !S.shapes[sel.s]) {
    if (!sel || !S.shapes[sel.s]) { b.className = 'small muted'; b.innerHTML = `Click a shape to set its soil, a side of the box for its condition, or a well for its pumping rate. The box is ${SOIL[S.gw.soil].name.toLowerCase()} (set in the bar below the canvas).`; return true; }
    S.sel = sel = { s: sel.s };
  }
  const sh = S.shapes[sel.s], key = soilOf(sh), so = SOIL[key], lakeIdx = gw ? gw.X.lakes.findIndex(l => l.s === sel.s) : -1;
  b.className = 'small';
  b.innerHTML = `<div class="muted">Shape ${sel.s + 1}: ${sh.pts.length} edges</div>
    <label class="row">Soil <select id="s_soil">${soilOptions(key)}</select></label>
    <div class="muted">${so.lake ? `A lake or river: its water level holds the head along its whole outline.${lakeIdx >= 0 && Number.isFinite(gw.F[lakeIdx]) ? ` It ${gw.F[lakeIdx] >= 0 ? '<b>feeds</b> the aquifer' : '<b>gains</b> from the aquifer'} ${fmtFlow(Math.abs(gw.F[lakeIdx]))} in the steady state.` : ''}`
      : so.barrier ? 'A barrier: no water passes through it (sheet piles, a slurry wall, a clay core).'
      : `K = ${fmtK(so.K)} (${fmtE(so.K * 86400)} m/day), so T = K·b = ${fmtE(so.K * S.gw.b)} m²/s; specific storage ${fmtE(so.Ss)} /m, porosity ${so.n}.`}</div>
    ${so.lake ? `<label class="row">Water level <span><input type="number" step="any" id="s_hd" value="${sh.hd ?? 10}"> m</span></label>`
      : so.barrier ? '' : `<label class="row">Recharge <span><input type="number" step="any" id="s_rc" value="${sh.rc ?? ''}" placeholder="${S.gw.rch || 0}"> mm/year</span></label><div class="muted">Rain that soaks through to the aquifer. Empty: the same as the box (${S.gw.rch || 0} mm/year).</div>`}
    <div class="small muted" style="margin-top:4px">Source: ${SRC.GW.split(';')[0]}.</div>
    <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap"><button id="s_front">Bring to front</button><button id="s_del">Delete shape</button></div>`;
  $('s_soil').onchange = () => { sh.soil = $('s_soil').value; S.touched.material = true; apply(true); };
  if ($('s_hd')) $('s_hd').onchange = () => { sh.hd = +$('s_hd').value; S.touched.edges = true; apply(true); };
  if ($('s_rc')) $('s_rc').onchange = () => { const v = $('s_rc').value.trim(); sh.rc = v === '' ? null : +v; apply(true); };
  $('s_del').onclick = () => { S.shapes.splice(sel.s, 1); S.sel = null; apply(false); };
  $('s_front').onclick = () => { S.shapes.push(...S.shapes.splice(sel.s, 1)); S.sel = { s: S.shapes.length - 1 }; apply(false); };
  return true;
}
function renderSel() {
  const b = $('selBody'), sel = S.sel;
  if (S.physics === 'gw' && renderGwSel(b, sel)) return;
  if (sel && sel.side === 0 && anyRZ()) {
    b.className = 'small';
    b.innerHTML = `<div class="muted">The left side of the box, length ${fmtLen(S.H)}</div><div class="muted">${AXIS_SIDE_TXT}</div>`;
    return;
  }
  if (sel && sel.side != null && S.physics === 'elec') {
    const k = sel.side, sd = S.elec.sides[k], Lr = k < 2 ? S.H : S.W;
    b.className = 'small';
    b.innerHTML = `<div class="muted">The ${SIDE_NAMES[k]} side of the box, length ${fmtLen(Lr)}</div>` + bcForm(EBC, sd, 'g_') + `<div class="muted">${[
      'Insulating: no field crosses it (the normal component of D is zero). Use it for a symmetry line, or for a side far from everything.',
      'Held at this potential, like a metal wall or an electrode right along the side. A grounded wall is 0 V.',
      'A fixed charge per square metre spread over the side: by Gauss, the field just inside is σ/ε (into the box for positive σ).'][sd.t]}${elec && sd.t === 1 && elec.X.sideFree[k] ? ` It carries ${fmtSI(elec.info.sideQ[k], elecU().C)} ${elecU().per}.` : ''}</div>`;
    $('g_t').onchange = () => { const t = +$('g_t').value; setElecSide(k, t === sd.t ? { ...sd } : EBC[t].def()); };
    if ($('g_a')) $('g_a').onchange = () => setElecSide(k, { ...sd, a: +$('g_a').value });
    return;
  }
  if (sel && sel.side != null && S.physics === 'mag') {
    const k = sel.side, sd = S.mag.sides[k], Lr = k < 2 ? S.H : S.W;
    b.className = 'small';
    b.innerHTML = `<div class="muted">The ${SIDE_NAMES[k]} side of the box, length ${fmtLen(Lr)}</div>` + bcForm(mgbcList(), sd, 'g_') + `<div class="muted">${(magRZ() ? [
      'The field runs along this side: the flux Φ through the circle it traces round the axis is held, so no flux crosses it (it is a field line). With Φ = 0 on every such side the field stays in the box, like a boundary far away.',
      'The field crosses this side at right angles (nothing runs along it): a symmetry plane, such as the middle plane between two equal coils, or the face of ideal iron.',
      k === 1 ? 'A uniform field B₀ along the axis (up for positive B₀), as if the box sat inside a long solenoid: a sheet of current round this side drives it. Let the top and bottom cross. The box then holds a uniform field, changed only by what is in it.'
        : 'Round, a uniform applied field can only run along the axis, so it is set on the right side; here this side acts as "field crosses". Choose another type.'] : [
      'The field runs along this side: A is held here, so no flux crosses it (it is a field line). With A = 0 on every such side the field stays in the box, like a boundary far away or a superconducting wall; two sides at different A let that difference of flux per metre through between them.',
      'The field crosses this side at right angles (nothing runs along it): a symmetry plane, or the face of ideal iron. Another side must fix A.',
      `A uniform field B₀ runs along this side (${k < 2 ? 'up, +y,' : 'to the right, +x,'} for positive B₀; A is held at the uniform field's value here). Give the opposite side the same B₀ and let the other two sides cross: the box then holds a uniform field, changed only by what is in it.`])[sd.t]}</div>`;
    $('g_t').onchange = () => { const t = +$('g_t').value; setMagSide(k, t === sd.t ? { ...sd } : MGBC[t].def()); };
    if ($('g_a')) $('g_a').onchange = () => setMagSide(k, { ...sd, a: +$('g_a').value });
    return;
  }
  if (sel && sel.side != null && S.physics === 'flow') {
    const k = sel.side, sd = S.flow.sides[k];
    const U = sd.t === 1 || sd.t === 3 ? Math.abs(sd.a) : 0, Lr = k < 2 ? S.H : S.W;
    b.className = 'small';
    const profRow = sd.t !== 1 ? '' : `<label class="row">Profile <select id="f_prof"><option value="0" ${sd.prof ? '' : 'selected'}>uniform</option><option value="1" ${sd.prof ? 'selected' : ''}>developed (parabolic)</option></select></label>
      <div class="muted">${sd.prof ? 'Developed channel flow coming in: u = 6U·s(1 − s) across the side, U the mean speed (peak 1.5·U).' : 'The same speed across the whole side.'}</div>`;
    const heatRow = !S.flow.heat ? ''
      : sd.t === 1 ? `<label class="row">Temperature of the incoming ${fluidNow().name} <span><input type="number" step="any" id="f_T" value="${sideTemp(sd)}"> °C</span></label>`
      : sd.t === 0 || sd.t === 3 ? `<label class="row">Wall temperature <span><input type="number" step="any" id="f_T" value="${Number.isFinite(sd.T) ? sd.T : ''}" placeholder="insulated"> °C</span></label><div class="muted">Leave empty for an insulated wall (no heat crosses it).</div>`
      : sd.t === 2 ? `<label class="row">Temperature of the surroundings <span><input type="number" step="any" id="f_T" value="${sideTemp(sd)}"> °C</span></label><div class="muted">Heat leaves with the outgoing flow; ${fluidNow().name} drawn in through this open side comes in at this temperature.</div>`
      : sd.t === 5 ? `<div class="muted">Heat leaving here comes back in on the ${SIDE_NAMES[k ^ 1]} side.</div>`
      : `<div class="muted">No heat crosses a slip side (symmetry).</div>`;
    b.innerHTML = `<div class="muted">The ${SIDE_NAMES[k]} side of the box, length ${fmtLen(Lr)}</div>` + bcForm(FBC, sd, 'f_') + profRow + heatRow +
      (sd.t === 5 ? `<div class="muted">Periodic: whatever leaves through this side comes back in through the ${SIDE_NAMES[k ^ 1]} side (also periodic), as if the box repeated forever. Used for flows that repeat in space.</div>` : '') +
      (U ? `<div class="muted">Re = U·L/ν = ${(U * Lr / fluidNow().nu).toPrecision(3)} with L = this side's length (${fluidNow().name})</div>` : '');
    // the temperature carries over between inflow and open sides (an air temperature) and between walls (a wall's)
    const airT = t => t === 1 || t === 2, wallT = t => t === 0 || t === 3;
    $('f_t').onchange = () => { const t = +$('f_t').value, same = (airT(t) && airT(sd.t)) || (wallT(t) && wallT(sd.t));
      setFlowSide(k, { ...FBC[t].def(), T: same ? sd.T ?? null : airT(t) ? 20 : null }); };
    if ($('f_a')) $('f_a').onchange = () => setFlowSide(k, { ...sd, a: +$('f_a').value });
    if ($('f_prof')) $('f_prof').onchange = () => setFlowSide(k, { ...sd, prof: $('f_prof').value === '1' });
    if ($('f_T')) $('f_T').onchange = () => { const v = $('f_T').value.trim(); setFlowSide(k, { ...sd, T: v === '' ? null : +v }); };
    return;
  }
  if (!sel || !S.shapes[sel.s]) { b.className = 'small muted'; b.innerHTML = S.shapes.length ? 'Click a shape to edit its material, or an edge to edit its condition.' : 'Nothing yet: draw a shape or open an example.'; return; }
  b.className = 'small';
  const sh = S.shapes[sel.s];
  if (sel.e != null) {
    const ed = sh.edges[sel.e], solidMode = S.physics === 'solid', list = solidMode ? MBC : HBC, e = solidMode ? ed.m : ed, idp = solidMode ? 'm_' : 'e_';
    b.innerHTML = `<div class="muted">Shape ${sel.s + 1} (${MAT[sh.mat].name}), edge ${sel.e + 1} of ${sh.pts.length}, length ${fmtLen(edgeGeom(sh, sel.e).L)}</div>` + bcForm(list, e, idp) +
      `<div style="margin-top:6px"><button id="bcAll">Apply to all edges of this shape</button></div>`;
    const set = obj => { if (solidMode) ed.m = obj; else Object.assign(ed, obj); S.touched.edges = true; apply(true); };
    $(idp + 't').onchange = () => set(list[+$(idp + 't').value].def());
    for (const k of ['a', 'b', 'c']) if ($(idp + k)) $(idp + k).onchange = () => set({ t: e.t, a: e.a, b: e.b, ...(solidMode ? {} : { c: e.c || 0 }), [k]: +$(idp + k).value });
    $('bcAll').onclick = () => { sh.edges = sh.edges.map(old => solidMode ? { ...old, m: { ...ed.m } } : { ...cloneEdge(ed), m: { ...old.m } }); S.touched.edges = true; apply(true); };
  } else {
    const m = MAT[sh.mat];
    const props = S.physics === 'elec' ? (m.cond ? `Conductor: charge moves freely in the metal, so the whole shape sits at one potential and its charge gathers on the surface.${elec && elec.info.ok ? ` It carries <b>${fmtSI(elec.Q[elec.X.conds.findIndex(c => c.s === sel.s)], elecU().C)}</b> ${elecU().per}.` : ''}`
        : `Dielectric: ε_r = ${m.er}. Its molecules line up against the field (polarisation), so the field inside is weaker for the same charge.`)
      : S.physics === 'mag' ? (isMagnet(sh) ? `Permanent magnet: remanence B_r = ${m.br} T (the field it keeps on its own), recoil μ_r = ${m.mu}. Its magnetisation acts like a sheet of current round its outline.`
        : `μ_r = ${muOf(sh.mat)}${muOf(sh.mat) > 10 ? ': iron-like, it pulls field lines into itself and guides them (it saturates near 1.5–2 T, which this linear model leaves out).' : ': (almost) non-magnetic, the field passes through as if it were air.'}${carries(sh) ? ' A metal: it can carry a current.' : ''}`)
      : S.physics === 'flow' ? (m.fluid ? 'Fluid: flows like the rest of the box.' : 'Obstacle: the fluid flows around it and sticks to its surface (no-slip).') : S.physics === 'solid' ? (m.fluid ? 'A fluid: it is left out of the deformation solve.' : `E = ${fmtPa(m.E)}, ν = ${m.nu}, thermal expansion ${(m.at * 1e6).toFixed(1)}×10⁻⁶/K, ρ = ${m.rho} kg/m³`)
      : `k = ${m.k} W/mK at 300 K${m.bk ? ` (${m.bk > 0 ? 'rises' : 'falls'} ${(100 * Math.abs(m.bk)).toPrecision(2)}% per K${S.kT ? ', used' : ': tick “k varies with T” to use it'})` : ' (no data on how it changes with T: kept constant)'}, ρ = ${m.rho} kg/m³, c = ${m.c} J/kgK, α = ${alphaOf(sh.mat).toExponential(2)} m²/s`;
    b.innerHTML = `<div class="muted">Shape ${sel.s + 1}: ${sh.pts.length} edges</div>
      <label class="row">Material <select id="s_mat">${matOptions(sh.mat)}</select></label><div id="s_matCard" style="margin:2px 0 6px">${matCard(sh.mat)}</div>
      <div class="muted">${props}</div>
      ${S.physics === 'elec' ? (m.cond ? `<label class="row"><span><input type="checkbox" id="s_fl" ${sh.fl ? 'checked' : ''}> floating (isolated metal)</span></label>` + (sh.fl
          ? `<label class="row">Charge <span><input type="number" step="any" id="s_Qf" value="${sh.Qf || 0}"> ${elecU().C}</span></label><div class="muted">An isolated piece of metal keeps its charge (0 = uncharged) and takes whatever potential that charge gives it${elec && elec.floats ? (f => f && Number.isFinite(f.V) ? `: here <b>${fmtV(f.V)}</b>` : '')(elec.floats.find(f => f.s === S.shapes.indexOf(sh))) : ''}. ${elecRZ() ? 'The whole object\'s charge, in coulombs.' : 'Charge per metre of depth.'}</div>`
          : `<label class="row">Potential <span><input type="number" step="any" id="s_V" value="${sh.V || 0}"> V</span></label>`)
        : `<label class="row">Free charge density <span><input type="number" step="any" id="s_rq" value="${sh.rq || 0}"> C/m³</span></label><div class="muted">Charge fixed in the material (trapped ions, a space charge). 0 for an ordinary insulator.</div>`) : ''}
      ${S.physics === 'mag' ? (isMagnet(sh) ? `<label class="row">Magnetised towards <span><input type="number" step="any" id="s_md" value="${sh.md ?? 90}"> °</span></label><div class="muted">The direction of its north pole: 0° = +x (right), 90° = +y (up).</div>`
        : carries(sh) ? `<label class="row">Current <span><input type="number" step="any" id="s_I" value="${sh.I || 0}"> A</span></label><div class="muted">${magRZ() ? 'The ampere-turns round the axis (turns × current): + runs anticlockwise seen from above (into the page on this side of the axis), spread evenly over the coil\'s section.' : 'The total current through the shape along z: + comes out of the page, − goes into it, spread evenly over the shape. For a coil side, the number of turns × the current.'}</div>` : '') : ''}
      <div class="only-heat"><label class="row">Initial temperature <span><input type="number" step="any" id="s_T0" value="${sh.T0}"> °C</span></label>
      <label class="row">Heat source <span><input type="number" step="any" id="s_q" value="${sh.q || 0}"> W/m³</span></label></div>
      ${S.physics === 'flow' && S.flow.heat && !m.fluid ? `<label class="row">Inside <select id="s_cond"><option value="0" ${sh.cond ? '' : 'selected'}>holds its temperature</option><option value="1" ${sh.cond ? 'selected' : ''}>conducts heat (${m.name})</option></select></label>` +
        (sh.cond ? `<label class="row">Starting temperature <span><input type="number" step="any" id="s_Ts" value="${sh.T0}"> °C</span></label>
          <label class="row">Heat released <span><input type="number" step="any" id="s_qf" value="${sh.q || 0}"> W/m³</span></label>
          <div class="muted">Heat flows through it with k = ${m.k} W/mK (${(m.k / fluidNow().k).toPrecision(3)}× the ${fluidNow().name}'s) and crosses its surface continuously (conjugate heat transfer).${sh.q ? ` It releases ${fmtE((sh.q || 0) * shapeArea(sh))} W per metre of length.` : ''}</div>
          <label class="row"><span><input type="checkbox" id="s_fast" ${S.flow.fast !== false ? 'checked' : ''}> fast warm-up</span></label>
          <div class="muted">${S.flow.fast !== false ? `Solids warm up as fast as the ${fluidNow().name} would (heat capacity set to the ${fluidNow().name}'s): the steady state is the same, the warm-up is not real time.` : `Real heat capacity: ${m.name} stores ${(m.rho * m.c / (fluidNow().rho * fluidNow().cp)).toPrecision(3)}× as much heat per volume as the ${fluidNow().name}, so it takes far longer to settle.`}</div>`
        : `<label class="row">Surface temperature <span><input type="number" step="any" id="s_Ts" value="${sh.T0}"> °C</span></label><div class="muted">Held fixed: the flow carries heat away from (or to) it.</div>`) : ''}
      <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap"><button id="s_front">Bring to front</button><button id="s_del">Delete shape</button></div>`;
    $('s_mat').onchange = () => { sh.mat = $('s_mat').value; S.touched.material = true; apply(true); };
    $('s_q').onchange = () => { sh.q = +$('s_q').value; apply(true); };
    if ($('s_V')) $('s_V').onchange = () => { sh.V = +$('s_V').value; S.touched.edges = true; apply(true); };
    if ($('s_fl')) $('s_fl').onchange = () => { sh.fl = $('s_fl').checked; if (sh.fl && sh.Qf == null) sh.Qf = 0; S.touched.edges = true; apply(true); };
    if ($('s_Qf')) $('s_Qf').onchange = () => { sh.Qf = +$('s_Qf').value; S.touched.edges = true; apply(true); };
    if ($('s_rq')) $('s_rq').onchange = () => { sh.rq = +$('s_rq').value; apply(true); };
    if ($('s_I')) $('s_I').onchange = () => { sh.I = +$('s_I').value; S.touched.edges = true; apply(true); };
    if ($('s_md')) $('s_md').onchange = () => { sh.md = +$('s_md').value; S.touched.edges = true; apply(true); };
    $('s_T0').onchange = () => { sh.T0 = +$('s_T0').value; apply(false); };
    if ($('s_Ts')) $('s_Ts').onchange = () => { sh.T0 = +$('s_Ts').value; apply(!sh.cond); saveHash(); };
    if ($('s_cond')) $('s_cond').onchange = () => { sh.cond = $('s_cond').value === '1'; apply(false); saveHash(); };
    if ($('s_qf')) $('s_qf').onchange = () => { sh.q = +$('s_qf').value; apply(true); saveHash(); };
    if ($('s_fast')) $('s_fast').onchange = () => { S.flow.fast = $('s_fast').checked; apply(true); saveHash(); };
    $('s_del').onclick = () => { S.shapes.splice(sel.s, 1); S.sel = null; apply(false); };
    $('s_front').onclick = () => { S.shapes.push(...S.shapes.splice(sel.s, 1)); S.sel = { s: S.shapes.length - 1 }; apply(false); };
  }
}
function renderVal() { renderCheck(); try { renderRead(); } catch (e) { console.warn('reading the result:', e); } }
// ---------------------------------------------------------------- reading the result (learn)
const VIEW_TXT = {
  vm: 'Colours show the <b>von Mises stress</b>: one number for how hard the material is loaded, combining pulls, squeezes and shear. A metal starts to yield (bend for good) where it reaches the yield strength.',
  sx: 'Colours show <b>σx</b>, the stress along x: positive = pulled (tension), negative = squeezed (compression).',
  sy: 'Colours show <b>σy</b>, the stress along y: positive = pulled (tension), negative = squeezed (compression).',
  txy: 'Colours show the <b>shear stress τxy</b>: how hard neighbouring layers try to slide past each other.',
  disp: 'Colours show <b>how far each point moved</b>. The outline is drawn magnified so the shape change is visible.',
  speed: 'Colours show the <b>air speed</b>. It is zero on every wall (the air sticks) and highest where the passage narrows.',
  vort: 'Colours show the <b>vorticity</b>, how fast the air spins: one sign anticlockwise, the other clockwise. It marks eddies and the thin shear layers next to walls.',
  p: 'Colours show the <b>pressure</b>, relative to its level at the outlet: high where air is pushed against a body, low where it speeds up or swirls (Bernoulli).',
  u: 'Colours show <b>u</b>, the velocity along x: negative where the air flows backwards, as in a recirculation bubble.',
  v: 'Colours show <b>v</b>, the velocity along y.',
  temp: 'Colours show the <b>air temperature</b>: heat is carried with the flow and conducts across it.',
  e_phi: 'Colours show the <b>electric potential φ</b> (volts). Each conductor has one colour throughout; the field points downhill, from high potential to low, across the equipotentials (tick them to see the lines).',
  e_emag: 'Colours show the <b>field strength |E|</b>, how steeply the potential falls (V/m): strong where conductors are close together or sharp, weak inside a good dielectric.',
  e_ex: 'Colours show <b>Ex</b>, the field along x: positive pushes a positive charge to the right.',
  e_ey: 'Colours show <b>Ey</b>, the field along y: positive pushes a positive charge upwards.',
  m_bmag: 'Colours show the <b>flux density |B|</b> (tesla): strong inside coils, iron and magnets and where field lines crowd. Tick <b>field lines</b> to see where the field goes: equal flux runs between neighbouring lines.',
  m_A: 'Colours show the <b>vector potential A</b> (Wb/m, along z). Its contours are the field lines, and the difference of A between two points is the flux per metre crossing any line joining them.',
  m_bx: 'Colours show <b>Bx</b>, the flux density along x: positive points to the right.',
  m_by: 'Colours show <b>By</b>, the flux density along y: positive points up.',
  re_ex: 'Colours show <b>E_r</b>, the field pointing away from the axis: positive pushes a positive charge outwards.',
  re_ey: 'Colours show <b>E_z</b>, the field along the axis: positive pushes a positive charge upwards.',
  rm_A: 'Colours show the <b>flux Φ = 2πrA_φ</b> (Wb) through the circle round the axis at each point. Its contours are the field lines, and the difference of Φ between two points is the flux crossing the ring-shaped surface between their circles.',
  rm_bx: 'Colours show <b>B_r</b>, the flux density pointing away from the axis: positive points outwards.',
  rm_by: 'Colours show <b>B_z</b>, the flux density along the axis: positive points up.',
  m_hmag: 'Colours show the <b>field strength |H|</b> (A/m), H = B/(μ₀μ_r): small inside iron, which needs little H to carry a lot of flux, large in air gaps; in a magnet it points against B.',
  g_head: 'Colours show the <b>head h</b>: the level water would rise to in a pipe pushed down into the aquifer (metres). Groundwater flows downhill in head, across the head contours (tick them to see the lines), fastest where they crowd.',
  g_draw: 'Colours show the <b>drawdown</b>: how far the wells have lowered the head below where it stood without them. The cone of depression is deepest at the wells and fades with distance.',
  g_speed: 'Colours show the <b>seepage speed</b>: how fast the water itself moves through the pores, v = q/n, the Darcy flux over the porosity. Even in gravel it is metres per day, not per second.',
};
function renderRead() {
  const b = $('readBody'); if (!b) return;
  const L = [];
  const at = (A, c) => `(${fmtLen((c % A.g.nx + 0.5) * A.g.dx)}, ${fmtLen((Math.floor(c / A.g.nx) + 0.5) * A.g.dy)})`;
  if (S.physics === 'heat') {
    if (!cur || !cur.nb || !field) { b.innerHTML = '<span class="muted">Draw a part (or open an example) to see what its result means.</span>'; return; }
    let lo = Infinity, hi = -Infinity, cl = 0, ch = 0;
    for (let c = 0; c < cur.n; c++) if (cur.inside[c]) { if (field[c] < lo) { lo = field[c]; cl = c; } if (field[c] > hi) { hi = field[c]; ch = c; } }
    L.push(`Colours show the <b>temperature</b>. Hottest <b>${fmtT(hi)}</b> at ${at(cur, ch)}, coolest <b>${fmtT(lo)}</b> at ${at(cur, cl)}. Heat flows from hot to cold, fastest where the colours change quickly${S.hflux ? ' (the arrows)' : ' (tick heat-flux arrows to see it)'}.`);
    const t = get(0), sh = S.shapes.find(x => !MAT[x.mat].fluid) || S.shapes[0];
    if (steadied) L.push('This is the <b>steady state</b>: nothing changes any more, so the heat flowing in through the edges equals the heat flowing out (the energy balance in the status bar).');
    else if (t > 0 && sh) {
      const xs = sh.pts.map(p => p[0]), ys = sh.pts.map(p => p[1]), Lc = Math.min(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)), a = alphaOf(sh.mat), Fo = a * t / Lc ** 2, d = Math.sqrt(a * t);
      L.push(`After ${fmtTime(t)} heat has spread about √(αt) = <b>${fmtLen(d)}</b> into the ${MAT[sh.mat].name.toLowerCase()} (α = ${fmtE(a)} m²/s). Fourier number αt/L² = <b>${Fo.toPrecision(2)}</b> for its ${fmtLen(Lc)} size: ${Fo < 0.05 ? 'only a thin layer by the edges has felt the change yet' : Fo < 1 ? 'the inside is still catching up' : 'close to settled (press Steady state to jump there)'}.`);
    } else L.push('Press <b>Run</b> to watch the temperatures change, or <b>Steady state</b> to see where they settle.');
  } else if (S.physics === 'solid') {
    if (!solid || !solid.info.ok) { b.innerHTML = '<span class="muted">Add supports and loads to see what the result means.</span>'; return; }
    L.push(VIEW_TXT[S.solid.view] || '');
    const { A, stress } = solid; let cm = -1, vm = 0;
    for (let c = 0; c < A.n; c++) if (stress[4 * c + 3] > vm) { vm = stress[4 * c + 3]; cm = c; }
    if (cm >= 0) {
      const mk = S.shapes[A.owner[cm]].mat, y = MAT[mk].fy ? [MAT[mk].fy, MAT[mk].fyNote] : null;
      L.push(`Peak von Mises <b>${fmtPa(vm)}</b> at ${at(A, cm)}, in ${MAT[mk].name.toLowerCase()}.`);
      if (y) { const fs = y[0] / vm;
        L.push(`Typical yield strength ${fmtPa(y[0])} (${y[1]}; ${MAT[mk].me === 'CB' ? 'Callister, Appendix B' : 'see the material library'}): factor of safety ≈ <b>${fs >= 100 ? '> 100' : fs.toPrecision(2)}</b>. ${fs < 1 ? '<span class="badge warn">would yield</span> Above the yield strength the metal bends for good, and this linear model no longer applies.' : fs < 2 ? 'A thin margin: real parts are usually designed for 1.5–3.' : 'Comfortable: the part stays elastic and springs back when unloaded.'}`); }
      else L.push(`${MAT[mk].name} is brittle: it has no yield point and breaks when the largest tensile (positive) σx or σy reaches its tensile strength, which varies widely between samples. Switch the view to σx or σy to see the tension.`);
      const pk = estimate && estimate.key === estKey() && estimate.rows.find(r => r.peak);
      if (pk && pk.g.kind === 'div') L.push('The grid error estimate shows this peak <b>keeps growing</b> as the grid refines: it sits at a sharp inside corner or a point load, where the exact stress is infinite. Real corners are slightly rounded; read stresses a little away from it.');
    }
    L.push(`Largest displacement <b>${fmtLen(dmax)}</b>${dmax ? `, drawn ×${fmtE(defFactor())} so it is visible` : ''}: small next to the part, as linear elasticity assumes.`);
  } else if (S.physics === 'gw') {
    if (!gw || !gw.info.ok) { b.innerHTML = '<span class="muted">Fix a water level (a side of the box or a lake) and add a well, recharge or a second level to see what the flow means.</span>'; return; }
    const sh = gwShown(), A = gw.A, b0 = S.gw.b, T = S.gw.mode === 'pump' && gwTr && gwTr.R.tr;
    L.push(VIEW_TXT['g_' + S.gw.view] || '');
    if (S.gw.mode === 'pump') L.push(T ? `This is the pumping test at <b>t = ${fmtTime(sh.t)}</b> after the wells switched on (drag the time slider). Before that the aquifer stood at its unpumped steady state.` : 'Press <b>Run test</b> to switch the wells on at t = 0 and watch the drawdown spread. Until then this is the steady state the test would end in (t → ∞).');
    gw.X.wells.slice(0, 3).forEach((w, k) => {
      const Q = (S.gw.wells[k].Q || 0) / 1000; if (!Q || !(gw.X.tr[w.c] > 0) || Number.isFinite(gw.X.hv[w.c])) return;
      const bore = T ? T.wells[sh.k][k][1] : gw.wells[k][1], h0 = gw.h0 ? gw.h0[w.c] : NaN, s0 = h0 - bore;
      L.push(`Well W${k + 1} ${Q > 0 ? 'pumps' : 'injects'} <b>${fmtFlow(Math.abs(Q))}</b>: the water in its bore stands at ${fmtHead(bore)}, a ${Q > 0 ? 'drawdown' : 'rise'} of <b>${fmtLen(Math.abs(s0))}</b>${Number.isFinite(s0) && Math.abs(s0) > b0 ? ` <span class="badge warn">more than the aquifer is thick</span> A real confined aquifer would start to drain (become unconfined) long before: this model does not do that.` : ''}. Its cell is ${fmtLen(A.g.dx)} across, far wider than the ${fmtLen(S.gw.wells[k].rw || 0.15)} bore, so the bore head comes from the cell's with Peaceman's equivalent radius.`);
    });
    if (T) {
      const k = sh.k, w0 = gw.X.wells[0], so = SOIL[w0 && gw.A.owner[w0.c] >= 0 ? soilOf(S.shapes[gw.A.owner[w0.c]]) : S.gw.soil];
      if (so && so.K) { const Tm = so.K * b0, Sc = so.Ss * b0, R = 1.5 * Math.sqrt(Tm * sh.t / Sc);
        L.push(`The cone of depression has spread about <b>${fmtLen(R)}</b> (Cooper–Jacob radius of influence 1.5√(Tt/S), T = ${fmtE(Tm)} m²/s, S = ${fmtE(Sc)}): it keeps growing until it reaches enough water (a lake, a river, a fixed-head side) to supply the wells.`); }
      const out = gwTr.R.tr, tot = out.stored[k] + out.side[k].reduce((a, c) => a + c, 0) + (out.F[k] || []).reduce((a, c) => a + c, 0);
      if (tot > 0) L.push(`Where the pumped water comes from now: <b>${(100 * out.stored[k] / tot).toFixed(0)}%</b> out of storage (the aquifer's water decompressing as the head falls), the rest from the sides${out.F[k] && out.F[k].length ? ' and lakes' : ''}. Early on it is nearly all storage; in the steady state none.`);
    } else {
      const inLake = gw.F.reduce((a, f) => a + Math.max(0, f), 0), pumped = gw.info.pumped;
      if (pumped > 0 && inLake > 0) L.push(`Of the ${fmtFlow(pumped)} pumped, <b>${fmtFlow(inLake)}</b> is drawn in from lakes and rivers (induced infiltration): in the long run a well mostly captures water that would otherwise have reached a river, or pulls it out of one.`);
      if (gw.rech) L.push(`Recharge adds ${fmtFlow(gw.rech)} over the aquifer (${fmtE(S.gw.rch || 0)} mm/year on the box); in the steady state it all leaves again through the sides, lakes and wells.`);
    }
    const sp = T ? sh.speed : gw.speed; let vm = 0, vc = -1; for (let c = 0; c < A.n; c++) if (sp[c] > vm) { vm = sp[c]; vc = c; }
    if (vc >= 0) L.push(`Fastest groundwater <b>${fmtVel(vm)}</b> at ${at(A, vc)}${S.gw.wells.length ? ', next to a well, where all the flow converges' : ''}: a tracer would take about ${fmtTime(Math.max(S.W, S.H) / 4 / Math.max(vm, 1e-30))} to cover a quarter of the box at that speed.`);
  } else if (S.physics === 'elec') {
    if (!elec || !elec.info.ok) { b.innerHTML = '<span class="muted">Fix a potential (a side of the box or a metal shape) and give something another potential to see what the field means.</span>'; return; }
    L.push((elecRZ() && VIEW_TXT['re_' + S.elec.view]) || VIEW_TXT['e_' + S.elec.view] || '');
    if (elec.emaxAt >= 0) {
      const s = elec.A.owner[elec.emaxAt], where = s >= 0 ? MAT[S.shapes[s].mat].name.toLowerCase() : mediumNow().name, r = elec.emax / BREAKDOWN_AIR;
      L.push(`Strongest field <b>${fmtEf(elec.emax)}</b> at ${at(elec.A, elec.emaxAt)}, in the ${where}. ${where === 'air' ? (r < 0.3 ? 'Far below the ≈ 3 MV/m (3 kV/mm) at which dry air breaks down and sparks.' : r < 1 ? `${(100 * r).toPrecision(2)}% of the ≈ 3 MV/m at which dry air sparks: a thin margin.` : '<span class="badge warn">would spark</span> Above the ≈ 3 MV/m at which dry air breaks down: a real gap this size would arc over.') : ''}${nearCondCorner(elec.A, elec.emaxAt) ? ' The field crowds at sharp corners and edges of conductors, where the exact field is infinite: read values a little away from them.' : ''}`);
    }
    const pk = estimate && estimate.key === estKey() && estimate.rows.find(r => r.peak);
    if (pk && pk.g.kind === 'div') L.push('The grid error estimate shows the peak field <b>keeps growing</b> as the grid refines: it sits at a sharp corner, where the exact field is infinite. Capacitances and charges still converge.');
    if (Number.isFinite(elec.cap) && elec.groups.length === 1) { const f = elec.floats[0], dV = f.V - elec.groups[0].V;
      L.push(`Capacitance <b>C = Q/ΔV = ${fmtSI(elec.cap, elecU().F)}</b> ${elecU().per}: the floating shape ${f.s + 1} carries ${fmtSI(f.Q, elecU().C)} and rose to ${fmtV(f.V)}, ${fmtV(dV)} above the ${fmtV(elec.groups[0].V)} around it. The field stores ½QΔV = ${fmtSI(0.5 * f.Q * dV, elecU().J)}.`); }
    else if (Number.isFinite(elec.cap)) { const [lo, hi] = elec.groups, dV = hi.V - lo.V;
      L.push(`Capacitance <b>C = Q/ΔV = ${fmtSI(elec.cap, elecU().F)}</b> ${elecU().per}: ${fmtSI(hi.Q, elecU().C)} sits on the ${fmtV(hi.V)} side (${hi.items.join(', ')}) and the same, negative, on the ${fmtV(lo.V)} side. The field stores ½CΔV² = ${fmtSI(0.5 * elec.cap * dV * dV, elecU().J)}.`); }
    if (elec.floats.length) L.push(`${elec.floats.length === 1 ? 'One conductor floats' : `${elec.floats.length} conductors float`}: isolated metal keeps a fixed charge and settles at whatever potential makes the field round it carry exactly that charge (${elec.floats.map(f => `shape ${f.s + 1}: ${fmtSI(f.Q, elecU().C)} → <b>${fmtV(f.V)}</b>`).join('; ')}). Inside, the metal is all at that one potential, so no field lines cross it: an uncharged plate between two electrodes just takes the potential the field had there.`);
    if (!Number.isFinite(elec.cap) && elec.groups.length > 2) L.push(`${elec.groups.length} different potentials: each conductor's charge is in the status bar (a capacitance needs exactly two).`);
    const diel = S.shapes.filter(sh => !isCond(sh) && MAT[sh.mat].er > 1.5);
    if (diel.length) { const m = MAT[diel[0].mat]; L.push(`In the ${m.name.toLowerCase()} (ε_r = ${m.er}) the field is weaker: its molecules line up against the field, so the same charge makes less field, and a capacitor filled with it holds ${m.er}× the charge.`); }
  } else if (S.physics === 'mag') {
    if (!mag || !mag.info.ok) { b.innerHTML = '<span class="muted">Fix A on a side of the box and give a metal shape a current (or draw a magnet, or apply a field) to see what the field means.</span>'; return; }
    L.push((magRZ() && VIEW_TXT['rm_' + S.mag.view]) || VIEW_TXT['m_' + S.mag.view] || '');
    if (mag.bmaxAt >= 0) {
      const s = mag.A.owner[mag.bmaxAt], sh = s >= 0 ? S.shapes[s] : null, where = sh ? MAT[sh.mat].name.replace(/^[A-Z](?=[a-z])/, m => m.toLowerCase()) : magMedium().name, iron = sh && muOf(sh.mat) > 10;
      L.push(`Strongest field <b>${fmtB(mag.bmax)}</b> at ${at(mag.A, mag.bmaxAt)}, in the ${where}. ${iron ? (mag.bmax > 1.5 ? '<span class="badge warn">saturates</span> Real iron and steel saturate above roughly 1.5–2 T: their μ_r falls steeply, so the true field here is lower than this linear model shows.' : 'Well below the 1.5–2 T at which iron saturates, so its constant μ_r is a fair model.') : mag.bmax < 1e-4 ? `About ${(mag.bmax / 5e-5).toPrecision(2)}× the Earth's field (≈ 50 µT).` : ''}`);
    }
    if (mag.X.coils.length && mag.X.rz) L.push(`Coils round the axis: ${mag.X.coils.slice(0, 4).map(c => `${fmtI(c.I)} (ampere-turns) in shape ${c.s + 1}`).join(', ')}. Each is a ring of current; seen from above, + runs anticlockwise and makes the field point up through it (right-hand rule). The field lines are the contours of the flux Φ = 2πrA_φ through circles round the axis.`);
    else if (mag.X.coils.length) {
      const up = mag.X.coils.filter(c => c.I > 0).reduce((a, c) => a + c.I, 0);
      L.push(`Currents: ${mag.X.coils.slice(0, 4).map(c => `${fmtI(c.I)} in shape ${c.s + 1}`).join(', ')}${Math.abs(mag.info.net) > 1e-9 * up ? `; net ${fmtI(mag.info.net)} through the box, so the field has to close round the outside: the sides where it runs along hold it in` : '; they go out and come back, so the field is mostly between them'}. The field circles each current by the right-hand rule: anticlockwise round current coming out of the page.`);
    }
    if (Number.isFinite(mag.L) && mag.X.rz) { const NI = mag.X.coils[0].I;
      L.push(`Inductance of the coil: the field stores W = ${fmtSI(mag.info.energy, 'J')} for NI = ${fmtI(NI)}, so <b>L/N² = 2W/(NI)² = ${fmtSI(mag.L, 'H')}</b>: a coil of N turns wound in that section has L = N² × this (${fmtSI(mag.L * 100 * 100, 'H')} for 100 turns).`); }
    else if (Number.isFinite(mag.L)) { const up = mag.X.coils.filter(c => c.I > 0).reduce((a, c) => a + c.I, 0);
      L.push(`Inductance <b>L = 2W/I² = ${fmtSI(mag.L, 'H/m')}</b> per metre of length: the field stores W = ${fmtSI(mag.info.energy, 'J/m')} for I = ${fmtI(up)}, and the circuit's flux linkage is LI = ${fmtA(mag.L * up)}.`); }
    const iron = S.shapes.find(sh => muOf(sh.mat) > 10);
    if (iron) L.push(`The ${MAT[iron.mat].name.toLowerCase()} has μ_r = ${muOf(iron.mat)}: it needs ${muOf(iron.mat)}× less H than air to carry the same flux, so field lines crowd into it and run along it, and leave its surface almost at right angles. An air gap in an iron path takes most of the H (the "magnetic circuit").`);
    const mg = S.shapes.find(isMagnet);
    if (mg) { const c = mag.X.magnets.length && shapeSpot(mag.A, S.shapes.indexOf(mg)), k = c ? cellAt(mag.A, ...c) : -1;
      L.push(`The ${MAT[mg.mat].name} keeps B_r = ${MAT[mg.mat].br} T on its own${k >= 0 ? `; inside it the field is ${fmtB(mag.bmag[k])} and H points ${mag.hx[k] * mag.bx[k] + mag.hy[k] * mag.by[k] < 0 ? '<b>against</b> B (the demagnetising field of its own poles)' : 'along B'}` : ''}. Field lines leave its north face and come back into the south face.`); }
    if (S.probes.length >= 2) { const v = S.probes.slice(0, 2).map(p => interpCells(mag.A, mag.Az, p.x, p.y, () => true));
      L.push(Math.abs(v[0] - v[1]) < 1e-9 * (arange[1] - arange[0]) ? 'No flux crosses between P1 and P2: they lie on the same field line (A is the same at both).'
        : mag.X.rz ? `Between the circles round the axis through P1 and P2, <b>${fmtA(Math.abs(v[0] - v[1]))}</b> of flux crosses (the difference of Φ = 2πrA_φ): the same through any surface joining them.`
        : `Between P1 and P2, <b>${fmtA(Math.abs(v[0] - v[1]))}</b> of flux crosses per metre of depth (the difference of A): the same along any line joining them.`); }
  } else {
    if (!flow) { b.innerHTML = '<span class="muted">Set an inflow or a moving wall to see what the flow means.</span>'; return; }
    L.push(VIEW_TXT[S.flow.view] || '');
    const cyl = flowCase && (flowCase.kind === 'cylinder' || flowCase.kind === 'turek1'), U = forcedSpeed(), Lr = cyl ? flowCase.D : Math.min(S.W, S.H), Re = U * Lr / fluidNow().nu;
    const bodies = S.shapes.some(x => !MAT[x.mat].fluid);
    if (U > 1e-9) L.push(`Reynolds number ≈ <b>${Re.toPrecision(3)}</b>, inertia against viscosity: ${Re < 1 ? 'creeping flow, viscosity wins and the flow looks the same run backwards' : !bodies ? (Re < 2000 ? 'laminar: the air moves in smooth layers and eddies, which this solver resolves directly' : 'real flow at this Re is usually turbulent; this laminar 2D solver does not model turbulence, so treat it as qualitative') : Re < 40 ? 'steady flow; eddies can sit behind bodies and steps' : Re < 200 ? 'behind a blunt body the wake starts to shed vortices in turn (a vortex street), which 2D models well' : Re < 2000 ? 'real wakes become three-dimensional here: this 2D result shows the pattern, not the exact numbers' : 'real flow at this Re is usually turbulent; this laminar 2D solver does not model turbulence, so treat it as qualitative'}.`);
    if (buoyOn()) L.push(`Rayleigh number ≈ <b>${rayleigh().toPrecision(3)}</b>: warm air rises, ${rayleigh() < 1700 ? 'but too weakly to beat viscosity much: heat mostly conducts' : rayleigh() < 1e8 ? 'in smooth laminar plumes and boundary layers' : 'and above about 10⁸–10⁹ real plumes turn turbulent'}.`);
    const bf = fget(0) > 0 ? bodyForces() || [] : [];
    bf.slice(0, 4).forEach(f => { const nm = bf.length > 1 ? `Body ${f.s + 1}` : 'The body';
      L.push(`${nm} feels <b>${fmtE(f.drag)} N/m</b> of drag (along the flow) and <b>${fmtE(f.lift)} N/m</b> of lift (across it), per metre of depth: pressure on its faces plus the viscous pull. As coefficients, c_D = 2F/(ρU²D) = <b>${f.cd.toPrecision(3)}</b> and c_L = <b>${f.cl.toPrecision(3)}</b>, with U = ${fmtSpeed(f.U)} and D = ${fmtLen(f.D)} across the flow. Its outline is a staircase of cells: forces converge at first to second order as the cells shrink.`); });
    L.push(`Fastest air <b>${fmtSpeed(fget(7))}</b>; ${fget(6) * Math.max(S.W, S.H) / driverSpeed() ** 2 < 1e-4 ? 'the flow has settled' : 'still changing: run on (or press Steady state) for the settled flow'}.`);
  }
  L.push(estimate && estimate.key === estKey() ? 'How far to trust the numbers: see the grid error estimate in Check.'
    : S.physics === 'elec' ? `How far to trust the numbers: ${elec.case ? 'the Check panel compares with the exact answer' : 'press <b>Estimate the grid error</b> in Check'}; the status bar checks that the charges add up to zero (Gauss's law).`
    : S.physics === 'mag' ? `How far to trust the numbers: ${mag.case ? 'the Check panel compares with the exact answer' : 'press <b>Estimate the grid error</b> in Check'}; the status bar checks Ampère's law round the box (the currents inside against H along the sides). The permeabilities are low-field values held constant: iron near saturation, and the hysteresis of real magnets, are left out.`
    : S.physics === 'gw' ? `How far to trust the numbers: ${gw.case ? 'the Check panel compares with the exact answer' : 'press <b>Estimate the grid error</b> in Check'}; the status bar checks that the water in equals the water out. The soils are typical values: real aquifers vary over orders of magnitude, so the pattern is more trustworthy than the exact metres.`
    : S.physics !== 'flow' ? ((S.physics === 'heat' ? caseInfo : solid && solid.case && solid.case.kind !== 'hint') ? 'How far to trust the numbers: the Check panel compares with the exact answer.' : 'How far to trust the numbers: press <b>Estimate the grid error</b> in Check.')
    : `How far to trust the numbers: ${flowCase && flowCase.kind !== 'hint' ? 'the Check panel compares with reference results' : 'press <b>Estimate the grid error</b> in Check'}; the status bar checks that air in equals air out.`);
  b.innerHTML = L.filter(Boolean).map(x => `<p style="margin:4px 0">${x}</p>`).join('');
}
function renderCheck() {
  const b = $('valBody');
  if (S.physics === 'gw') {
    const cs = gw && gw.case;
    if (!gw || !gw.info.ok) { if (!jobBusy()) $('studyBody').innerHTML = ''; b.innerHTML = '<div class="small muted">Nothing solved yet: fix a water level somewhere (a side or a lake).</div>'; return; }
    if (!cs) { b.innerHTML = '<div class="small muted">No exact solution matches this setup. The water balance (wells, recharge, lakes and sides add up to zero) is still checked in the status bar, and the grid error can still be estimated below. Examples marked <span class="badge ok">exact</span> compare with textbook answers (Thiem, Theis).</div>'; estimateButton(); return; }
    const e = cs.transient ? (gwTr && gwTr.R.tr ? gwError(cs, gwTr.R) : null) : gw.err;
    b.innerHTML = `<div class="small"><span class="badge ok">exact solution</span> ${cs.name}</div><div class="small muted" style="margin:4px 0">${cs.formula}</div>` +
      (!e ? '<div class="small muted">Press <b>Run test</b> to compare the drawdown with Theis.</div>'
        : `<div class="big">${!Number.isFinite(e.main) ? '–' : e.main < 1e-6 ? e.main.toExponential(1) : (100 * e.main).toPrecision(2) + '%'} <span class="small muted">${e.label}</span></div><div class="small">${e.extra}</div>`);
    if (cs.transient) { if (e) estimateButton(); } else studyButton();
    return;
  }
  if (S.physics === 'elec') {
    const cs = elec && elec.case, e = elec && elec.err;
    if (!elec || !elec.info.ok) { if (!jobBusy()) $('studyBody').innerHTML = ''; b.innerHTML = '<div class="small muted">Nothing solved yet: fix a potential somewhere (a side or a metal shape).</div>'; return; }
    if (!cs) { b.innerHTML = '<div class="small muted">No exact solution matches this setup. The charge balance (Gauss\'s law: conductors, sides and free charge add up to zero) is still checked in the status bar, and the grid error can still be estimated below. Examples marked <span class="badge ok">exact</span> compare with textbook answers.</div>'; estimateButton(); return; }
    b.innerHTML = `<div class="small"><span class="badge ok">exact solution</span> ${cs.name}</div><div class="small muted" style="margin:4px 0">${cs.formula}</div>
      <div class="big">${e.main < 1e-6 ? e.main.toExponential(1) : (100 * e.main).toPrecision(2) + '%'} <span class="small muted">${e.label}</span></div><div class="small">${e.extra}</div>`;
    studyButton(); return;
  }
  if (S.physics === 'mag') {
    const cs = mag && mag.case, e = mag && mag.err;
    if (!mag || !mag.info.ok) { if (!jobBusy()) $('studyBody').innerHTML = ''; b.innerHTML = '<div class="small muted">Nothing solved yet: fix A on a side of the box ("Field along the side").</div>'; return; }
    if (!cs) { b.innerHTML = '<div class="small muted">No exact solution matches this setup. Ampère\'s law round the box (the currents inside against H along the sides) is still checked in the status bar, and the grid error can still be estimated below. Examples marked <span class="badge ok">exact</span> compare with textbook answers.</div>'; estimateButton(); return; }
    b.innerHTML = `<div class="small"><span class="badge ok">exact solution</span> ${cs.name}</div><div class="small muted" style="margin:4px 0">${cs.formula}</div>
      <div class="big">${e.main < 1e-6 ? e.main.toExponential(1) : (100 * e.main).toPrecision(2) + '%'} <span class="small muted">${e.label}</span></div><div class="small">${e.extra}</div>`;
    studyButton(); return;
  }
  if (S.physics === 'flow') {
    const cs = flowCase;
    if (cs && (cs.kind === 'hint' || cs.kind === 'tg' || cs.kind === 'pchannel')) { if (!jobBusy()) $('studyBody').innerHTML = ''; } // time-dependent exact cases: compared live
    if (!cs) { lastFlowCheck = null; b.innerHTML = `<div class="small muted">No reference solution matches this setup. The mass balance (flow in vs out) and the divergence are still checked in the status bar, and the grid error can still be estimated below. Examples marked <span class="badge ok">exact</span> or <span class="badge ref">reference</span> compare with known results.</div>`; estimateButton(); return; }
    else if (cs.kind !== 'hint' && cs.kind !== 'tg' && cs.kind !== 'pchannel') estimateButton();
    if (cs.kind === 'hint') { lastFlowCheck = null; b.innerHTML = `<div class="small"><span class="badge warn">almost</span> ${cs.name}</div><div class="small" style="margin-top:4px">${cs.text}</div>` + (cs.fix ? `<div style="margin-top:6px"><button id="hintFix" class="primary">${cs.fixLabel || 'Set it'}</button></div>` : ''); if (cs.fix) $('hintFix').onclick = cs.fix; return; }
    const e = lastFlowCheck = flowCheck();
    const steady = fget(6) * Math.max(S.W, S.H) / driverSpeed() ** 2;
    const val = !e ? '<span class="muted small">Press Run to compare.</span>' : !Number.isFinite(e.main) ? `<div class="small">${e.extra}</div>` :
      `<div class="big">${e.big || (e.main < 1e-3 ? e.main.toExponential(1) : (100 * e.main).toPrecision(2) + '%')} <span class="small muted">${e.label}</span></div><div class="small">${e.extra}</div>` +
      // open-air plate: the far field keeps drifting slowly (entrainment), so its own settling note applies instead
      (!['cylinder', 'turek1', 'plate', 'cylfree', 'tg', 'pchannel'].includes(cs.kind) && steady > 1e-4 ? `<div class="small"><span class="badge warn">not steady yet</span> change rate ${fmtE(steady)}: the comparison is for the settled flow</div>` : '');
    b.innerHTML = `<div class="small"><span class="badge ${cs.badge === 'exact' ? 'ok' : 'ref'}">${cs.badge === 'exact' ? 'exact solution' : 'reference data'}</span> ${cs.name} ${cs.Re != null ? `(Re = ${cs.Re.toPrecision(3)})` : cs.Ra || cs.GrH ? `(Ra = ${(cs.Ra ?? cs.GrH * cs.Pr).toPrecision(3)})` : ''}</div>
      <div class="small muted" style="margin:4px 0">${cs.formula}</div>${val}`;
    return;
  }
  if (S.physics === 'solid') {
    const cs = solid && solid.case, e = solid && solid.err;
    if (!cs) { b.innerHTML = `<div class="small muted">No textbook solution matches this setup. Equilibrium (loads vs reactions) is still checked in the status bar, and the grid error can still be estimated below. Open an example marked <span class="badge ok">exact</span> or <span class="badge ref">reference</span> to compare.</div>`; estimateButton(); return; }
    if (cs.kind === 'hint') { if (!jobBusy()) $('studyBody').innerHTML = ''; b.innerHTML = `<div class="small"><span class="badge warn">almost</span> ${cs.name}</div><div class="small" style="margin-top:4px">${cs.text}</div>` + (cs.fix ? `<div style="margin-top:6px"><button id="hintFix" class="primary">${cs.fixLabel || 'Set it'}</button></div>` : ''); if (cs.fix) $('hintFix').onclick = cs.fix; return; }
    b.innerHTML = `<div class="small"><span class="badge ${cs.badge === 'exact' ? 'ok' : 'ref'}">${cs.badge === 'exact' ? 'exact solution' : 'reference formula'}</span> ${cs.name}</div>
      <div class="small muted" style="margin:4px 0">${cs.formula}</div>
      <div class="big">${e.main < 1e-6 ? e.main.toExponential(1) : (100 * e.main).toPrecision(2) + '%'} <span class="small muted">${e.label}</span></div><div class="small">${e.extra}</div>`;
    studyButton(); return;
  }
  if (!caseInfo) { b.innerHTML = `<div class="small muted">No exact solution matches this setup. The energy balance in the status bar is still checked, and the grid error can still be estimated below. Open an example marked <span class="badge ok">exact</span> to see the error live.</div>`; estimateButton(); return; }
  const e = lastErr;
  const errTxt = !e ? '<span class="muted small">Press Run to compare.</span>' : !e.valid ? `<span class="badge warn">comparison stopped</span> <span class="small">${e.note}</span>` :
    `<div class="big">${e.max.toExponential(2)} K <span class="small muted">max error</span></div>
     <div class="small">${(100 * e.max / (e.dT || 1)).toPrecision(2)}% of ΔT = ${e.dT.toPrecision(4)} K · RMS ${e.rms.toExponential(2)} K · ${e.params}</div>`;
  b.innerHTML = `<div class="small">${caseInfo.model ? '<span class="badge ref">reference model</span>' : '<span class="badge ok">exact solution</span>'} ${caseInfo.name}</div><div class="small muted" style="margin:4px 0">${caseInfo.formula}</div>${errTxt}` +
    (caseInfo.model ? '<div class="small muted" style="margin-top:4px">The lumped model treats the body as one temperature, so what is left is mostly the real temperature spread inside it (about Bi × ΔT), not solver error: a finer grid will not shrink it.</div>' : '');
  if (caseInfo.model) estimateButton(); else studyButton();
}
function studyButton() {
  if (!study && !$('studyBtn') && !jobBusy()) {
    $('studyBody').innerHTML = `<div style="margin-top:6px"><button id="studyBtn">Convergence study (N/2, N, 2N)</button> <span class="small muted">re-solves on coarser and finer grids</span></div>`;
    $('studyBtn').onclick = runStudy;
  }
}
// ---------------------------------------------------------------- background jobs (Web Worker)
// Long solves (convergence study, grid error estimate) run in worker.js on its own copy of the WASM
// core, so the page stays responsive; Cancel terminates the worker. Without workers (or if it
// fails to start) the same jobs (jobs.js) run on the page.
let wk = null, wkSeq = 0, wkBroken = typeof Worker === 'undefined' || q0.get('worker') === '0';
const wkPend = new Map();
let jobStat = { worker: 0, local: 0, cancelled: 0 };
const jobBusy = () => wkPend.size > 0 || jobLocal;
let jobLocal = false;
function runLocal(type, job, onp) { jobStat.local++; return WSJobs[type](W, job, onp || (() => {})); }
function spawnWorker() {
  wk = new Worker('worker.js');
  wk.onmessage = e => {
    const m = e.data, p = wkPend.get(m.id); if (!p) return;
    if (m.progress != null) { p.onp && p.onp(m.progress, m.msg); return; }
    wkPend.delete(m.id);
    if (m.error) p.rej(new Error(m.error)); else { jobStat.worker++; p.res(m.out); }
  };
  wk.onerror = e => { // the worker could not start (or crashed): run what was waiting on the page instead
    e.preventDefault(); console.warn('worker failed, solving on the page:', e.message);
    wkBroken = true; if (wk) wk.terminate(); wk = null;
    const waiting = [...wkPend.values()]; wkPend.clear();
    for (const p of waiting) { try { p.res(runLocal(p.type, p.job, p.onp)); } catch (err) { p.rej(err); } }
  };
}
async function runJob(type, job, onp) {
  if (wkBroken) {
    jobLocal = true; await new Promise(r => setTimeout(r, 30)); // let the progress text show
    try { return runLocal(type, job, onp); } finally { jobLocal = false; }
  }
  if (!wk) spawnWorker();
  return new Promise((res, rej) => { const id = ++wkSeq; wkPend.set(id, { res, rej, onp, type, job }); wk.postMessage({ id, type, job }); });
}
function cancelJob() {
  if (!wkPend.size) return;
  if (wk) { wk.terminate(); wk = null; }
  jobStat.cancelled++;
  const waiting = [...wkPend.values()]; wkPend.clear();
  for (const p of waiting) p.rej(Object.assign(new Error('cancelled'), { cancelled: true }));
}
// progress line with a bar and a Cancel button, in the study/estimate box
function jobUi(title) {
  const box = $('studyBody');
  box.innerHTML = `<div class="small" style="margin-top:6px"><span id="jobMsg">${title}</span><div style="display:flex;gap:6px;align-items:center;margin-top:4px">
    <progress id="jobBar" max="1" value="0" style="flex:1"></progress><button id="jobCancel">Cancel</button></div><div id="jobPart" class="muted"></div></div>`;
  $('jobCancel').onclick = cancelJob;
  const t0 = performance.now();
  return {
    set(f, text) { // f: fraction of the whole job done
      const bar = $('jobBar'); if (!bar || !Number.isFinite(f)) return;
      bar.value = f; const s = (performance.now() - t0) / 1000;
      $('jobPart').textContent = `${text || ''}${s > 2 ? ` · ${s.toFixed(0)} s${f > 0.05 ? `, about ${Math.max(1, (s / f - s)).toFixed(0)} s left` : ''}` : ''}`;
    },
  };
}
// the share of the work each grid takes: a grid twice as fine has 4× the cells (and, for flow, ~2× the steps)
const gridWeights = (Ns, pw) => { const w = Ns.map(N => N ** pw), s = w.reduce((a, b) => a + b, 0); return w.map(x => x / s); };
function stageOf(ws, k, f) { return ws.slice(0, k).reduce((a, b) => a + b, 0) + ws[k] * Math.max(0, Math.min(1, f || 0)); }

// job descriptions (plain data) for grid A
function heatJob(A, steady, t, tol) {
  const H = heatArrays(A);
  return { g: A.g, inside: Float64Array.from(A.inside), ...H, steady: !!steady, t: t || 0, tol };
}
function solidJob(A, thermalField) {
  const X = solidArrays(A, thermalField);
  return { job: { g: A.g, ...X, gx: 0, gy: S.solid.gravity ? -9.81 : 0, flags: (S.solid.plane === 'strain' ? 1 : 0) | (X.supports === 0 ? 2 : 0) }, X };
}
// the deformation result of a job, in the shape runSolid returns
function solidResult(A, X, J, out) {
  const info = Object.fromEntries(['ok', 'cg', 'res', 'rx', 'ry', 'fx', 'fy', 'energy', 'ndof', 'fixed'].map((k, i) => [k, out.info[i]]));
  info.freeBody = !!(J.flags & 2); info.supports = X.supports;
  let vmax = 0; for (let c = 0; c < A.n; c++) if (Number.isFinite(out.stress[4 * c + 3])) vmax = Math.max(vmax, out.stress[4 * c + 3]);
  return { A, X, disp: out.disp, stress: out.stress, info, vmax };
}
async function solveSolidJob(A, thermalField, onp) { const { job, X } = solidJob(A, thermalField); return solidResult(A, X, job, await runJob('solid', job, onp)); }
// air flow from rest on grid A, as the page sets it up (setupFlow), run to its steady state or, for a vortex street, for a fixed time
function flowJob(A, cs) {
  const fl = fluidNow(), n = A.n, solidM = new Float64Array(n), body = new Float64Array(n);
  for (let c = 0; c < n; c++) if (A.inside[c] && isObstacle(S.shapes[A.owner[c]])) { solidM[c] = 1; body[c] = S.shapes[A.owner[c]].T0; }
  const time = cs && cs.kind === 'cylinder';
  let cond = null;
  if (S.flow.heat && S.shapes.some(conducting)) {
    const kr = new Float64Array(n).fill(NaN), cr = new Float64Array(n).fill(1), src = new Float64Array(n), rcf = fl.rho * fl.cp;
    for (let c = 0; c < n; c++) {
      if (!solidM[c]) continue;
      const sh = S.shapes[A.owner[c]], m = MAT[sh.mat]; if (!sh.cond) continue;
      // a steady state doesn't depend on the solids' heat capacity: use the fluid's (fast warm-up) unless time matters
      kr[c] = m.k / fl.k; cr[c] = !time || S.flow.fast !== false ? 1 : m.rho * m.c / rcf; src[c] = (sh.q || 0) / rcf;
    }
    cond = { kr, cr, src };
  }
  const L = Math.max(S.W, S.H), U = Math.max(driverSpeed(), S.flow.heat ? fl.alpha / L : 0);
  const run = time ? { kind: 'time', tEnd: 240 * cs.D / cs.U, dtSample: cs.D / cs.U / 16, probe: [Math.min(S.W * 0.999, cs.cx + 2 * cs.D), cs.cy] }
    : { kind: 'steady', L, U, tspan: tempSpan(), directT: directT(), tMax: Math.max(300 * L / U, buoyOn() ? 1.5 * S.H * S.H / fl.alpha : 0) };
  const nusseltCol = cs && cs.kind === 'heatchannel' ? [Math.min(A.g.nx - 2, Math.round(Math.max(0.5 * S.W, S.W - 5 * S.H) / A.g.dx - 0.5)), 2 * S.H] : null;
  const out = smoothOn() ? outlineSDF(A.g) : null;
  return { g: A.g, profile: profileOf(), solid: solidM, outline: out ? out.phi : null, phibs: out ? out.per.map(o => o.phi) : null, st: Float64Array.from(S.flow.sides.map(s => s.t)), sa: Float64Array.from(S.flow.sides.map(s => s.a)), nu: fl.nu,
    implicit: q0.get('explicit') === '1' ? 0 : 2, heat: S.flow.heat ? { on: 1, alpha: fl.alpha, sideT: Float64Array.from(S.flow.sides.map(sideTemp)), body, t0: flowT0() } : null,
    cond, buoy: [buoyOn() ? GRAV : 0, betaOf(fl, flowT0()), flowT0()], force: driveG(), tg: tgOn() ? S.flow.tgA : 0, run, nusseltCol };
}

async function runStudy() {
  const heat = S.physics === 'heat', el = S.physics === 'elec', gwp = S.physics === 'gw', mg = S.physics === 'mag';
  if (jobBusy()) return;
  if (heat ? !caseInfo || caseInfo.model : el ? !(elec && elec.case && elec.info.ok) : mg ? !(mag && mag.case && mag.info.ok) : gwp ? !(gw && gw.case && !gw.case.transient && gw.info.ok) : !(solid && solid.case && solid.case.kind !== 'hint')) return;
  S.running = false; setPlay(); studying = true;
  const t = heat ? (get(0) > 0 ? get(0) : 0.02 * Math.min(S.W, S.H) ** 2 / caseInfo.alpha) : 0;
  const Ns = [Math.max(4, Math.round(S.N / 2)), S.N, 2 * S.N].filter(N => { const g = dims(N); return g.nx * g.ny <= 90000; });
  const st = { t, rows: [], heat }, ws = gridWeights(Ns, 2.5);
  const table = () => {
    const head = heat ? '<th>max error K</th><th>order</th><th>RMS K</th><th>order</th>' : '<th>error</th><th>order</th>';
    return `<div class="small" style="margin-top:6px">${heat ? caseInfo.steadyOnly ? 'Convergence of the steady state' : `Convergence at t = ${fmtTime(t)} (time tolerance 1e-7·ΔT)` : 'Convergence as the grid refines'}</div>
      <table><tr><th>cells across</th><th>${heat ? 'cells' : 'unknowns'}</th>${head}</tr>
      ${st.rows.map((r, i) => `<tr><td>${r.N}</td><td>${r.n}</td><td>${r.max.toExponential(2)}</td><td>${i ? Math.log2(st.rows[i - 1].max / r.max).toFixed(2) : ''}</td>${heat ? `<td>${r.rms.toExponential(2)}</td><td>${i ? Math.log2(st.rows[i - 1].rms / r.rms).toFixed(2) : ''}</td>` : ''}</tr>`).join('')}</table>`;
  };
  const ui = jobUi('Convergence study');
  try {
    for (let k = 0; k < Ns.length; k++) {
      const N = Ns[k], A = rasterize(N), onp = f => ui.set(stageOf(ws, k, f), `solving N = ${N} (${k + 1} of ${Ns.length})`);
      onp(0);
      if (heat) {
        const ex = exactField(caseInfo, A, t);
        const r = await runJob('heat', heatJob(A, caseInfo.steadyOnly, caseInfo.steadyOnly ? 0 : t, 1e-7 * (ex.dT || 1)), onp);
        st.rows.push({ N, n: r.nb, ...errorsOf(r.T, ex.T, A) });
      } else if (el) {
        const R = await elecSolveJob(A, onp), e = elecError(elec.case, R);
        st.rows.push({ N, n: R.info.nunk, max: e.main });
      } else if (mg) {
        const R = await magSolveJob(A, onp), e = magError(mag.case, R);
        st.rows.push({ N, n: R.info.nunk, max: e.main });
      } else if (gwp) {
        const R = await gwSolveJob(A, onp, false), e = gwError(gw.case, R);
        st.rows.push({ N, n: R.info.nunk, max: e.main, bore: e.bore });
      } else {
        let Tf = null;
        if (solid.case.kind === 'tstrip') Tf = (await runJob('heat', heatJob(A, true), onp)).T;
        const R = await solveSolidJob(A, Tf, onp), e = solidError(solid.case, R);
        st.rows.push({ N, n: R.info.ndof, max: e.main });
      }
    }
  } catch (err) {
    studying = false;
    $('studyBody').innerHTML = `<div class="small muted" style="margin-top:6px">${err.cancelled ? 'Convergence study cancelled.' : 'The convergence study failed: ' + err.message}</div>`;
    const keep = $('studyBody').innerHTML; studyButton(); $('studyBody').innerHTML = keep + $('studyBody').innerHTML; if ($('studyBtn')) $('studyBtn').onclick = runStudy;
    return null;
  }
  studying = false; study = st;
  const k = el ? elec.case.kind : mg ? 'm_' + mag.case.kind : gwp ? gw.case.kind : solid && solid.case && solid.case.kind;
  $('studyBody').innerHTML = table() + `<div class="small muted">${heat ? 'Order ≈ 2: the error drops about 4× each time the cells halve in size (second-order finite volumes).'
    : k === 'plates' ? (elec.case.charged ? 'Order ≈ 2: a charged layer bends the potential into a parabola, which the cells follow to second order.' : 'Exact on every grid (layer boundaries on cell faces): in each layer the potential is a straight line, which finite volumes reproduce exactly. What is left is round-off.')
    : k === 'sphere' ? 'About second order: the spheres\' true outlines are used where they cut between cell centres (Shortley–Weller), and the round solve weights every cell as the ring it is. The order wobbles a little because every grid cuts the circles differently.'
    : k === 'm_axis' ? 'The error falls as the cells shrink until it meets the part from the box sides (they hold the field in, about (R/d)³), which does not shrink with the cells: then the order drops towards zero. A bigger box lowers that floor.'
    : k === 'coax' ? (S.elec.smooth === false ? 'Staircase conductors: the error shrinks only slowly and unevenly, because each grid cuts the circles into different steps. Tick smooth conductors for second order.' : 'About second order: the conductors\' true outlines are used where they cut between cell centres (Shortley–Weller), not a staircase. The order wobbles a little because every grid cuts the circles differently.')
    : k === 'm_sheets' ? 'Exact on every grid (band edges on cell faces): across each current sheet H changes in a straight line, between sheets it is constant, and the face rates use the harmonic mean of ν, so the cells reproduce it exactly. What is left is round-off.'
    : k === 'm_wire' || k === 'm_coax' ? 'The error falls as the cells shrink, though not at a steady rate: the round conductors are staircases of cells (each carrying the exact total current), and every grid cuts the circles differently. The inductance, from the energy of the whole field, converges best.'
    : k === 'm_shield' || k === 'm_magnet' ? 'The round outline is a staircase of cells, so the error wobbles as each grid cuts it differently, and the box sides add a small part, about (R/d)², that does not shrink with the cells.'
    : k === 'thiem' ? `Order ≈ 2 in the head beyond R/10: the point well's near field shrinks with the cells, and the lake's round rim is placed where it cuts between cell centres (Shortley–Weller). The bore head, through Peaceman's radius, stays within ${st.rows.map(r => (100 * r.bore).toPrecision(2) + '%').join(', ')} of Thiem's.`
    : k === 'series' || k === 'parallel' ? 'Exact on every grid (layer boundaries on cell faces): in each soil the head is a straight line, and the face rates use the harmonic mean of the two soils. What is left is round-off.'
    : k === 'mound' ? (gw.case.R ? 'Order ≈ 2: the recharge bends the head into a parabola, which the cells follow to second order.' : 'Exact on every grid: a straight head line is reproduced exactly.')
    : k === 'patch' ? 'Uniform stress is reproduced exactly on every grid (the "patch test"): what is left is round-off.'
    : k === 'bending' ? 'Order ≈ 2: the elements bend exactly; the small error comes from applying the smooth end moment face by face.'
    : k === 'bimetal' ? 'Exact on every grid: away from the free ends the bimetal formula is the exact plane-stress solution and the elements bend exactly, so what is left is the solver tolerance.'
    : k === 'tstrip' ? 'Order 2: with one temperature per cell, n cells through the depth carry (1 − 1/n²) of the true thermal bending moment, and the elements bend that exactly.'
    : 'The simulation settles about 1% from beam theory: the formula does not model how the clamped end is held, the simulation does.'}</div>`;
  return study;
}
// ---------------------------------------------------------------- grid error estimate (any setup)
// Richardson extrapolation with Roache's grid convergence index (GCI, safety factor 1.25), the
// procedure of Celik et al. (2008, J. Fluids Eng. 130 078001): solve on N/2, N and 2N cells across,
// measure the order p from the three values, extrapolate to zero cell size, and report the error
// band of the user's grid (N). Validated in the self-test and core/tests/grid_estimate.rs on cases
// whose answer is known (copper plate, L-bracket corner; heated box, heated channel, cavity).
const gci = WSJobs.gci;
const estKey = () => JSON.stringify(stateObj()) + '|' + (S.physics === 'flow' || S.physics === 'elec' || S.physics === 'mag' ? '' : S.physics === 'gw' ? !!(S.gw.mode === 'pump' && gwTr) : get(0) + '|' + steadied);
const flowEstimable = () => !(flowCase && ['hint', 'tg', 'pchannel'].includes(flowCase.kind));
function estimateButton(append) {
  if (estimate && estimate.key !== estKey()) estimate = null;
  if (jobBusy()) return;
  if (estimate) { if (!$('estOut')) $('studyBody').innerHTML = estimateHtml(estimate); return; }
  if ($('estBtn')) return;
  if (S.physics === 'flow' && !flowEstimable()) return;
  const box = $('studyBody'), keep = append ? box.innerHTML : '';
  const note = S.physics === 'flow' ? 'solves the flow from rest on half and twice as fine grids (the fine one costs about 8× yours) in the background; the page stays usable'
    : 're-solves on coarser and finer grids, extrapolates to zero cell size';
  box.innerHTML = keep + `<div style="margin-top:6px"><button id="estBtn">Estimate the grid error (N/2, N, 2N)</button> <span class="small muted">${note}</span></div>`;
  $('estBtn').onclick = runEstimate;
}
// bilinear interpolation between cell centres, over the cells where ok(c) holds
function interpCells(A, F, x, y, ok) {
  const { nx, ny, dx, dy } = A.g, fx = x / dx - 0.5, fy = y / dy - 0.5, i0 = Math.floor(fx), j0 = Math.floor(fy), tx = fx - i0, ty = fy - j0;
  let s = 0, w = 0;
  for (const [di, dj, wt] of [[0, 0, (1 - tx) * (1 - ty)], [1, 0, tx * (1 - ty)], [0, 1, (1 - tx) * ty], [1, 1, tx * ty]]) {
    const i = i0 + di, j = j0 + dj; if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
    const c = j * nx + i; if (!ok(c) || !Number.isFinite(F[c])) continue; s += wt * F[c]; w += wt;
  }
  return w > 1e-9 ? s / w : NaN;
}
function heatTempSpan() {
  const T = S.shapes.map(sh => sh.T0);
  for (const sh of S.shapes) for (const e of sh.edges) { if (e.t === 1) T.push(e.a); if (e.t === 3 || e.t === 4) T.push(e.b); }
  return Math.max(...T) - Math.min(...T) || 1;
}
// the heat result on grid A at the current moment (or the steady state)
async function heatOn(A, onp) { return (await runJob('heat', heatJob(A, steadied, steadied ? 0 : get(0), 1e-7 * heatTempSpan()), onp)).T; }
async function estimateQuantities(A, onp, cs) {
  const q = [];
  if (S.physics === 'heat') {
    const T = await heatOn(A, onp), ins = c => !!A.inside[c];
    S.probes.forEach((p, k) => q.push({ name: `temperature at P${k + 1}`, unit: 'K', v: interpCells(A, T, p.x, p.y, ins) }));
    let sa = 0, sw = 0, hi = -Infinity; for (let c = 0; c < A.n; c++) if (A.inside[c]) { sa += T[c]; sw++; hi = Math.max(hi, T[c]); }
    q.push({ name: 'mean temperature of the parts', unit: 'K', v: sa / sw }, { name: 'highest temperature', unit: 'K', v: hi, peak: true });
  } else if (S.physics === 'solid') {
    const Tf = S.solid.thermal === 'heat' ? await heatOn(A, f => onp(0.5 * f)) : null;
    const R = await solveSolidJob(A, Tf, f => onp(Tf ? 0.5 + 0.5 * f : f)), st = R.stress, vm = new Float64Array(A.n);
    for (let c = 0; c < A.n; c++) vm[c] = st[4 * c + 3];
    let dm = 0; for (let i = 0; i < R.disp.length; i += 2) if (Number.isFinite(R.disp[i])) dm = Math.max(dm, Math.hypot(R.disp[i], R.disp[i + 1]));
    q.push({ name: 'largest displacement', unit: 'm', v: dm });
    S.probes.forEach((p, k) => q.push({ name: `von Mises stress at P${k + 1}`, unit: 'Pa', v: interpCells(A, vm, p.x, p.y, c => Number.isFinite(vm[c])) }));
    q.push({ name: 'peak von Mises stress', unit: 'Pa', v: R.vmax, peak: true });
  } else if (S.physics === 'gw') {
    const pump = S.gw.mode === 'pump' && !!gwTr, R = await gwSolveJob(A, onp, pump);
    if (!R.info.ok) { q.failed = 'the water level is not fixed anywhere'; return q; }
    const any = c => Number.isFinite(R.head[c]), last = pump && R.tr ? R.tr.K - 1 : -1;
    R.X.wells.slice(0, 3).forEach((w, k) => { if (!(R.X.tr[w.c] > 0)) return; const bore = last >= 0 ? R.tr.wells[last][k][1] : R.wells[k][1];
      q.push({ name: `drawdown in the bore of W${k + 1}${last >= 0 ? ' at the end of the test' : ''}`, unit: 'm', v: R.h0[w.c] - bore }); });
    S.probes.forEach((p, k) => {
      if (last >= 0) { const h = R.tr.th.subarray(last * A.n, (last + 1) * A.n); q.push({ name: `drawdown at P${k + 1} at the end of the test`, unit: 'm', v: interpCells(A, R.h0, p.x, p.y, any) - interpCells(A, h, p.x, p.y, any) }); }
      else q.push({ name: `head at P${k + 1}`, unit: 'm', v: interpCells(A, R.head, p.x, p.y, any) });
    });
    R.X.lakes.slice(0, 3).forEach((l, k) => q.push({ name: `flow from lake ${l.s + 1} into the aquifer`, unit: 'L/s', v: R.F[k] * 1000 }));
    const sides = R.info.sideQ.reduce((a, v, k) => a + (S.gw.sides[k].t === 1 ? v : 0), 0);
    if (S.gw.sides.some(s => s.t === 1)) q.push({ name: 'flow in through the fixed-head sides', unit: 'L/s', v: sides * 1000 });
    q.push({ name: 'fastest seepage speed (cell centres)', unit: 'm/day', v: R.vmax * 86400, peak: true });
    return q;
  } else if (S.physics === 'mag') {
    const R = await magSolveJob(A, onp);
    if (!R.info.ok) { q.failed = 'A is not fixed on any side'; return q; }
    if (Number.isFinite(R.L)) q.push(R.X.rz ? { name: 'inductance per turn² (L/N²)', unit: 'H', v: R.L } : { name: 'inductance per metre of depth', unit: 'H/m', v: R.L });
    S.probes.forEach((p, k) => q.push({ name: `flux density |B| at P${k + 1}`, unit: 'T', v: interpCells(A, R.bmag, p.x, p.y, () => true) }));
    if (S.probes.length >= 2) { const [a, b] = S.probes; q.push({ name: R.X.rz ? 'flux between the circles through P1 and P2' : 'flux between P1 and P2, per metre', unit: R.X.rz ? 'Wb' : 'Wb/m', v: interpCells(A, R.Az, a.x, a.y, () => true) - interpCells(A, R.Az, b.x, b.y, () => true) }); }
    q.push({ name: 'field energy', unit: R.X.rz ? 'J' : 'J/m', v: R.info.energy }, { name: 'strongest flux density (cell centres)', unit: 'T', v: R.bmax, peak: true });
    return q;
  } else if (S.physics === 'elec') {
    const R = await elecSolveJob(A, onp);
    if (!R.info.ok) { q.failed = 'the potential is not fixed anywhere'; return q; }
    const free = c => Number.isFinite(R.ex[c]), any = c => Number.isFinite(R.phi[c]);
    if (Number.isFinite(R.cap)) q.push(R.X.rz ? { name: 'capacitance', unit: 'F', v: R.cap } : { name: 'capacitance per metre of depth', unit: 'F/m', v: R.cap });
    R.X.conds.slice(0, 3).forEach((c, k) => q.push(c.fl ? { name: `potential of floating shape ${c.s + 1}`, unit: 'V', v: R.Vc[k] } : { name: `charge on shape ${c.s + 1} (${fmtV(c.V)})`, unit: R.X.rz ? 'C' : 'C/m', v: R.Q[k] }));
    S.probes.forEach((p, k) => { const c = cellAt(A, p.x, p.y);
      q.push({ name: `potential at P${k + 1}`, unit: 'V', v: interpCells(A, R.phi, p.x, p.y, any) }, { name: `field strength at P${k + 1}`, unit: 'V/m', v: free(c) ? interpCells(A, R.emag, p.x, p.y, free) : NaN, why: 'inside a conductor' }); });
    q.push({ name: 'field energy', unit: R.X.rz ? 'J' : 'J/m', v: R.info.energy }, { name: 'strongest field (cell centres)', unit: 'V/m', v: R.emax, peak: true });
    return q;
  } else return flowQuantities(A, await runJob('flow', flowJob(A, cs), onp), cs);
  return q;
}
// the quantities of a flow result R on grid A (steady flows; St for a vortex street)
function flowQuantities(A, R, cs) {
  const fl = fluidNow(), { nx, ny, dx, dy } = A.g, q = [];
  if (!R.steady) { q.failed = R.note || 'no steady state'; return q; }
  if (cs && cs.kind === 'cylinder') {
    const sh = WSJobs.shedding(R.wake.t, R.wake.v), ok = sh.amp > 1e-3 * cs.U && sh.periods >= 3;
    q.push({ name: 'Strouhal number St = fD/U (vortex shedding)', unit: '', v: ok ? sh.f * cs.D / cs.U : NaN, why: ok ? '' : 'no regular shedding on this grid' });
    if (cs.turek && R.force) { // peak drag and lift coefficients over the second half of the run
      const qd = 0.5 * cs.U * cs.U * cs.D, t0 = R.wake.t[R.wake.t.length - 1] * 0.5; let cd = -Infinity, cl = -Infinity;
      R.wake.t.forEach((t, k) => { if (t >= t0) { cd = Math.max(cd, R.force.x[k] / qd); cl = Math.max(cl, R.force.y[k] / qd); } });
      q.push({ name: 'peak drag coefficient c_D,max', unit: '', v: ok ? cd : NaN, peak: true }, { name: 'peak lift coefficient c_L,max', unit: '', v: ok ? cl : NaN, peak: true });
    }
    if (S.flow.heat) q.push({ name: 'heat from the cylinder (at the end of the run)', unit: 'W/m', v: R.gets[11] * fl.rho * fl.cp });
    return q;
  }
  const isFluid = c => !A.inside[c] || !isObstacle(S.shapes[A.owner[c]]);
  S.probes.forEach((p, k) => {
    const [u, v] = velAtG(A.g, R.u, R.v, p.x, p.y);
    q.push({ name: `speed at P${k + 1}`, unit: 'm/s', v: isFluid(cellAt(A, p.x, p.y)) ? Math.hypot(u, v) : NaN });
    if (R.T) q.push({ name: `temperature at P${k + 1}`, unit: 'K', v: interpCells(A, R.T, p.x, p.y, c => Number.isFinite(R.T[c])) });
  });
  let vm = 0; for (const s of R.speed) if (Number.isFinite(s)) vm = Math.max(vm, s);
  q.push({ name: 'highest speed (cell centres)', unit: 'm/s', v: vm, peak: true });
  const obs = S.shapes.filter(isObstacle);
  if (obs.length && R.forceEnd) { // drag and lift on the bodies (all of them together)
    const [ex, ey] = flowDir(), [fx, fy] = R.forceEnd, drag = (fx * ex + fy * ey) * fl.rho, lift = (-fx * ey + fy * ex) * fl.rho;
    if (obs.length === 1) { const qd = 0.5 * fl.rho * forceU() ** 2 * crossSize(obs[0]);
      q.push({ name: 'drag coefficient c_D', unit: '', v: drag / qd }, { name: 'lift coefficient c_L', unit: '', v: lift / qd }); }
    else q.push({ name: 'drag on the bodies (along the flow)', unit: 'N/m', v: drag }, { name: 'lift on the bodies (across the flow)', unit: 'N/m', v: lift });
  }
  if (cs && cs.kind === 'cavity') { // the minimum of u on the vertical centreline (parabola through the lowest samples)
    const col = j => nx % 2 === 0 ? R.u[j * (nx + 1) + nx / 2] : 0.5 * (R.u[j * (nx + 1) + (nx - 1) / 2] + R.u[j * (nx + 1) + (nx + 1) / 2]);
    let m = 1; for (let j = 1; j < ny - 1; j++) if (col(j) < col(m)) m = j;
    const [a, b, c] = [col(m - 1), col(m), col(m + 1)];
    q.push({ name: 'lowest u on the vertical centreline', unit: 'm/s', v: b - (a - c) ** 2 / (8 * (a - 2 * b + c)) });
  }
  // pressure drop from the inflow side to the outflow side (fluid cells next to each, averaged)
  const kin = S.flow.sides.findIndex(s => s.t === 1), kout = S.flow.sides.findIndex(s => s.t === 2);
  if (kin >= 0 && kout >= 0 && S.flow.sides.filter(s => s.t === 1).length === 1) {
    const sideMean = k => { let s = 0, w = 0; const cells = k < 2 ? Array.from({ length: ny }, (_, j) => j * nx + (k === 0 ? 0 : nx - 1)) : Array.from({ length: nx }, (_, i) => (k === 2 ? 0 : ny - 1) * nx + i);
      for (const c of cells) if (Number.isFinite(R.p[c])) { s += R.p[c]; w++; } return w ? s / w : NaN; };
    q.push({ name: `pressure drop, ${SIDE_NAMES[kin]} (inflow) to ${SIDE_NAMES[kout]} (outflow)`, unit: 'Pa', v: (sideMean(kin) - sideMean(kout)) * fl.rho });
  }
  if (R.T) {
    if (cs && cs.kind === 'heatcavity') {
      const d = S.flow.sides[0].T - S.flow.sides[1].T, nuH = cs.hot === 0 ? R.sideHeat[0] / d : -R.sideHeat[1] / d;
      q.push({ name: 'hot-wall Nusselt number', unit: '', v: nuH });
    } else S.flow.sides.forEach((s, k) => { if (s.t === 0 && Number.isFinite(s.T)) q.push({ name: `heat into the air through the ${SIDE_NAMES[k]} wall`, unit: 'W/m', v: R.sideHeat[k] * fl.k }); });
    if (cs && cs.kind === 'heatchannel') q.push({ name: 'Nusselt number h·2H/k in the developed part', unit: '', v: R.nusselt });
    if (S.shapes.some(isObstacle) && !(cs && cs.kind === 'balance')) q.push({ name: 'heat from the bodies into the air', unit: 'W/m', v: R.gets[11] * fl.rho * fl.cp });
    if (S.shapes.some(conducting)) { let hi = -Infinity; for (let c = 0; c < A.n; c++) if (A.inside[c] && conducting(S.shapes[A.owner[c]])) hi = Math.max(hi, R.T[c]); q.push({ name: 'hottest point in the conducting bodies', unit: 'K', v: hi, peak: true }); }
  }
  return q;
}
function fmtQ(v, unit, digits = 6) {
  if (!Number.isFinite(v)) return '–';
  if (unit === 'K') return v.toPrecision(digits) + ' °C';
  const a = Math.abs(v);
  if (unit === '') return v.toPrecision(digits);
  if (unit === 'W/m') return v.toPrecision(digits) + ' W/m';
  if (['V', 'V/m', 'F/m', 'C/m', 'J/m', 'L/s', 'T', 'Wb/m', 'H/m', 'A/m', 'F', 'C', 'J', 'H', 'Wb'].includes(unit)) return fmtSI(v, unit, digits);
  if (unit === 'm/day') return v.toPrecision(digits) + ' m/day';
  if (unit === 'm/s') { const [d, u] = a >= 1 ? [1, 'm/s'] : a >= 0.01 ? [0.01, 'cm/s'] : [1e-3, 'mm/s']; return (v / d).toPrecision(digits) + ' ' + u; }
  if (unit === 'Pa') { const [d, u] = a >= 1e9 ? [1e9, 'GPa'] : a >= 1e6 ? [1e6, 'MPa'] : a >= 1e3 ? [1e3, 'kPa'] : a >= 1 || a === 0 ? [1, 'Pa'] : [1e-3, 'mPa']; return (v / d).toPrecision(digits) + ' ' + u; }
  const [d, u] = a >= 1 ? [1, 'm'] : a >= 1e-3 ? [1e-3, 'mm'] : a >= 1e-6 ? [1e-6, 'µm'] : [1e-9, 'nm']; return (v / d).toPrecision(digits) + ' ' + u;
}
const fmtDq = (e, unit) => unit === 'K' ? e.toPrecision(2) + ' K' : fmtQ(e, unit, 2);
function estimateHtml(es) {
  if (!es.rows) return `<div class="small muted" style="margin-top:6px">${es.msg}</div>`;
  const verdict = (r, g) => {
    if (g.kind === 'mono') return `<b>${fmtQ(r.f[1], r.unit, 5)} ± ${fmtDq(g.err, r.unit)}</b> <span class="muted">· order ${g.p.toFixed(2)} · zero-cell limit ${fmtQ(g.ext, r.unit, 5)}</span>`;
    if (g.kind === 'exact') return `<b>${fmtQ(r.f[1], r.unit, 5)}</b> <span class="muted">· the same on every grid</span>`;
    if (g.kind === 'osc') return `<b>${fmtQ(r.f[1], r.unit, 5)} ± ${fmtDq(g.err, r.unit)}</b> <span class="muted">· wobbles with the grid (an off-grid or slanted edge shifts its staircase${es.phys === 'flow' ? ', or the coarse grid is too coarse to resolve the flow' : ''}): band from the spread</span>`;
    if (g.kind === 'div') return `<b>${fmtQ(r.f[1], r.unit, 5)}</b> <span class="badge warn">not converging</span>${r.peak && r.unit === 'Pa' ? ' <span class="muted">likely a sharp inside corner, where the exact stress is infinite</span>' : ''}`;
    return `<b>${fmtQ(r.f[1], r.unit, 5)}</b> <span class="muted">· ${r.why || 'missing on one of the grids'}</span>`;
  };
  const flowNote = es.phys === 'flow' ? (es.time ? ' Each grid ran the vortex street from rest for 240 D/U (the frequency is measured over the second half); time steps shrink with the cells, so the band covers time-stepping error too.' + (es.coarseD < 5 ? ` <b>The coarse grid has only ${es.coarseD.toFixed(1)} cells across the cylinder</b>: too few to shed like the real wake, so the values may not converge; use at least ${Math.ceil(es.Ns[0] / es.coarseD) * 10} cells across the box for a meaningful estimate.` : '')
    : ' Each grid solved the flow from rest to its steady state (velocity and temperature change rates below 1e-5 of their scales); the band covers that grid\'s discretisation, not the settling tolerance.') : '';
  return `<div id="estOut" class="small" style="margin-top:6px"><b>Grid error estimate</b> <span class="muted">for your grid, N = ${es.Ns[1]} cells across${es.phys === 'heat' ? es.steady ? ', steady state' : `, at t = ${fmtTime(es.t)}` : es.phys === 'flow' ? (es.time ? ', vortex street' : ', steady flow') : ''}${es.secs ? ` · ${es.secs.toFixed(0)} s${es.where === 'worker' ? ' in the background' : ''}` : ''}</span>
    ${es.rows.map(r => `<div style="margin-top:6px;padding-top:4px;border-top:1px solid var(--ring)">${r.name}<br>${verdict(r, r.g)}<br><span class="muted">N = ${es.Ns.map((N, k) => `${N}: ${fmtQ(r.f[k], r.unit)}`).join(' · ')}</span></div>`).join('')}
    <div class="muted" style="margin-top:6px">What this means: each value is solved again on a grid half and twice as fine. How fast the values settle gives the order p (2 = halving the cells quarters the error);
    extrapolating to zero cell size estimates the answer the equations would give exactly, and the ± band is Roache's grid convergence index (1.25 × the extrapolated error). It covers the grid only, not whether the model
    (materials, edge conditions, 2D${es.phys === 'flow' ? ', laminar flow' : ''}) is right. A value that does not converge usually sits at a sharp inside corner or a point load: read it a little away from there.${flowNote}</div></div>`;
}
async function runEstimate() {
  if (jobBusy()) return;
  if (S.physics === 'flow' ? !flow || !flowEstimable() : S.physics === 'elec' ? !(elec && elec.info.ok) : S.physics === 'mag' ? !(mag && mag.info.ok) : S.physics === 'gw' ? !(gw && gw.info.ok) : !cur || !cur.nb) return;
  if (S.physics === 'heat' && !steadied && !(get(0) > 0)) { flash('Run first (or press Steady state): the estimate is for the moment shown.'); return; }
  const Ns = [Math.max(4, Math.round(S.N / 2)), S.N, 2 * S.N];
  if (Ns.some(N => { const g = dims(N); return g.nx * g.ny > (S.physics === 'flow' ? 160000 : 90000); })) { flash('The finer grid would be too large: pick a coarser grid first.'); return; }
  const wasRunning = S.running; S.running = false; flowFF = false; setPlay(); studying = true;
  const key = estKey(), vals = [], cs = S.physics === 'flow' ? flowCase : null, t = get(0), t0 = performance.now(), before = { ...jobStat };
  const ws = gridWeights(Ns, S.physics === 'flow' ? 3 : 2.5), ui = jobUi('Estimating the grid error');
  try {
    for (let k = 0; k < Ns.length; k++) {
      const N = Ns[k], onp = f => ui.set(stageOf(ws, k, f), `solving N = ${N} (${k + 1} of 3)${S.physics === 'flow' ? cs && cs.kind === 'cylinder' ? ': running the vortex street' : ': running to steady' : ''}`);
      onp(0);
      const v = await estimateQuantities(rasterize(N), onp, cs);
      if (v.failed) throw Object.assign(new Error(v.failed === 'no steady state' ? `On N = ${N} the flow did not settle (it keeps changing): the estimate needs a steady flow, or a vortex street behind a cylinder.` : `On N = ${N} the solve stopped: ${v.failed}.`), { shown: true });
      vals.push(v);
    }
  } catch (err) {
    studying = false;
    const msg = err.cancelled ? 'Grid error estimate cancelled.' : err.shown ? err.message : 'The estimate failed: ' + err.message;
    estimate = null; $('studyBody').innerHTML = `<div class="small muted" style="margin-top:6px">${msg}</div>`; estimateButton(true);
    if (wasRunning && !err.cancelled) { S.running = true; setPlay(); }
    return { msg };
  }
  studying = false;
  const rows = vals[1].map((qq, k) => { const f = vals.map(v => v[k] ? v[k].v : NaN); return { name: qq.name, unit: qq.unit, peak: qq.peak, why: qq.why, f, g: gci(f[0], f[1], f[2]) }; });
  estimate = { key, Ns, rows, phys: S.physics, time: !!(cs && cs.kind === 'cylinder'), coarseD: cs && cs.kind === 'cylinder' ? cs.D / dims(Ns[0]).dx : NaN, steady: steadied, t, secs: (performance.now() - t0) / 1000, where: jobStat.worker > before.worker ? 'worker' : 'page' };
  if (key !== estKey()) { estimate = null; $('studyBody').innerHTML = '<div class="small muted" style="margin-top:6px">The setup changed while the estimate ran: press Estimate again for the new one.</div>'; estimateButton(true); return { msg: 'setup changed' }; }
  $('studyBody').innerHTML = estimateHtml(estimate); renderRead();
  if (wasRunning) { S.running = true; setPlay(); }
  return estimate;
}
function renderProbes() {
  const solidMode = S.physics === 'solid';
  $('probeList').innerHTML = S.probes.length ? S.probes.map((p, k) => {
    let val = '';
    if (solidMode && solid) { const c = cellAt(solid.A, p.x, p.y), s = solid.stress; val = Number.isFinite(s[4 * c]) ? `: von Mises ${fmtPa(s[4 * c + 3])}, σx ${fmtPa(s[4 * c])}, σy ${fmtPa(s[4 * c + 1])}` : ': outside the solid'; }
    if (S.physics === 'gw' && gw) { const sh = gwShown(), c = cellAt(gw.A, p.x, p.y); val = Number.isFinite(sh.head[c]) ? `: head ${fmtHead(sh.head[c])}${Number.isFinite(sh.draw[c]) && S.gw.wells.length ? `, drawdown ${fmtLen(sh.draw[c])}` : ''}` : ' (in a barrier)'; }
    if (S.physics === 'mag' && mag) { const c = cellAt(mag.A, p.x, p.y); val = `: |B| ${fmtB(mag.bmag[c])} (Bx ${fmtB(mag.bx[c])}, By ${fmtB(mag.by[c])}), A ${fmtA(mag.Az[c])}`; }
    if (S.physics === 'elec' && elec) { const c = cellAt(elec.A, p.x, p.y); val = `: φ ${fmtV(elec.phi[c])}${Number.isFinite(elec.emag[c]) ? `, |E| ${fmtEf(elec.emag[c])}` : ' (inside a conductor)'}`; }
    if (S.physics === 'flow' && fu) { const [u, v] = fluidAt(p.x, p.y) ? velAt(p.x, p.y) : [NaN, NaN]; val = Number.isFinite(u) ? `: speed ${fmtSpeed(Math.hypot(u, v))} (u ${fmtSpeed(u)}, v ${fmtSpeed(v)})` : ': inside an obstacle'; }
    return `<div class="probe-row"><span class="dot" style="background:${SERIES[k]}"></span><span>P${k + 1} at (${fmtLen(p.x)}, ${fmtLen(p.y)})${val}</span><button data-rm="${k}" style="margin-left:auto">remove</button></div>`;
  }).join('') : 'Use the Probe tool to place up to 6 probes.';
  $('probeList').innerHTML += (S.lines || []).map((l, k) => { const len = Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]);
    return `<div class="probe-row"><span class="dot" style="background:${LINE_COL[k]};border-radius:1px"></span><span>L${k + 1} from (${fmtLen(l.a[0])}, ${fmtLen(l.a[1])}) to (${fmtLen(l.b[0])}, ${fmtLen(l.b[1])}), ${fmtLen(len)} long</span><button data-rml="${k}" style="margin-left:auto">remove</button></div>`; }).join('')
    + (S.lines && S.lines.length ? '' : '<div class="small muted">Use the Line tool to plot the result along a line (up to 3).</div>');
  $('probeList').querySelectorAll('[data-rm]').forEach(bt => bt.onclick = () => removeProbe(+bt.dataset.rm));
  $('probeList').querySelectorAll('[data-rml]').forEach(bt => bt.onclick = () => removeLine(+bt.dataset.rml));
  // rebuilt only when the choices change (this runs every frame while the flow runs, and would close an open menu)
  const ch = plotChoices(), pl = plotNow(), sig = JSON.stringify([ch, pl]);
  if ($('plotSel').dataset.sig !== sig) {
    $('plotSel').innerHTML = ch.length ? ch.map(([v, t]) => `<option value="${v}" ${v === pl ? 'selected' : ''}>${t}</option>`).join('') : '<option value="time">nothing to plot yet</option>';
    $('plotSel').disabled = !ch.length; $('plotSel').dataset.sig = sig;
  }
}
// ---------------------------------------------------------------- line probes, plots and CSV
const LINE_COL = ['#f0f0f0', '#ffd34d', '#7fe0ff'];
const lineAt = (px, py) => (S.lines || []).findIndex(l => segDist(px, py, toPx(...l.a), toPx(...l.b)) < 7);
function addLine(a, b) {
  const [x0, y0] = toPx(...a), [x1, y1] = toPx(...b);
  if (Math.hypot(x1 - x0, y1 - y0) < 6) { flash('Drag to draw a line: the result is plotted along it.'); return; }
  S.lines.push({ a, b }); S.plot = `line:${S.lines.length - 1}`; renderProbes(); saveHash();
}
function removeLine(k) { S.lines.splice(k, 1); if (/^line:/.test(S.plot)) S.plot = S.lines.length ? 'line:0' : 'time'; renderProbes(); saveHash(); }
// the current result's quantities at a point list: { key: values } with units in the keys (CSV headers)
function fieldsAt(xs, ys) {
  const n = xs.length, out = {}, col = key => (out[key] = new Array(n).fill(NaN));
  if (S.physics === 'heat') {
    if (!cur || !field) return null;
    const T = col('T_C'); for (let i = 0; i < n; i++) T[i] = interpCells(cur, field, xs[i], ys[i], c => !!cur.inside[c]);
  } else if (S.physics === 'solid') {
    if (!solid) return null;
    const A = solid.A, st = solid.stress, { nx } = A.g, comp = k => Float64Array.from({ length: A.n }, (_, c) => st[4 * c + k]);
    const disp = Float64Array.from({ length: A.n }, (_, c) => { const i = c % nx, j = Math.floor(c / nx), d = solid.disp, nd = (a, b) => 2 * (b * (nx + 1) + a);
      let ux = 0, uy = 0; for (const [a, b] of [[i, j], [i + 1, j], [i, j + 1], [i + 1, j + 1]]) { ux += d[nd(a, b)] / 4; uy += d[nd(a, b) + 1] / 4; } return Math.hypot(ux, uy); });
    const F = { sigma_x_Pa: comp(0), sigma_y_Pa: comp(1), tau_xy_Pa: comp(2), von_Mises_Pa: comp(3), displacement_m: disp };
    for (const [key, a] of Object.entries(F)) { const o = col(key); for (let i = 0; i < n; i++) o[i] = interpCells(A, a, xs[i], ys[i], c => Number.isFinite(st[4 * c])); }
  } else if (S.physics === 'gw') {
    if (!gw) return null;
    const sh = gwShown(), A = gw.A, b0 = S.gw.b, any = c => Number.isFinite(sh.head[c]), free = c => Number.isFinite(sh.qx[c]);
    const spd = Float64Array.from(sh.speed, v => v * 86400), qx = Float64Array.from(sh.qx, v => v / b0), qy = Float64Array.from(sh.qy, v => v / b0);
    for (const [key, a, ok] of [['h_m', sh.head, any], ['s_m', sh.draw, any], ['v_m_day', spd, free], ['qx_m_s', qx, free], ['qy_m_s', qy, free]]) {
      const o = col(key); for (let i = 0; i < n; i++) o[i] = ok(cellAt(A, xs[i], ys[i])) ? interpCells(A, a, xs[i], ys[i], ok) : NaN;
    }
  } else if (S.physics === 'elec') {
    if (!elec) return null;
    const R = elec, A = R.A, any = c => Number.isFinite(R.phi[c]), free = c => Number.isFinite(R.ex[c]);
    for (const [key, a, ok] of [['phi_V', R.phi, any], ['E_V_m', R.emag, free], ['Ex_V_m', R.ex, free], ['Ey_V_m', R.ey, free]]) {
      const o = col(key); for (let i = 0; i < n; i++) o[i] = ok(cellAt(A, xs[i], ys[i])) || key === 'phi_V' ? interpCells(A, a, xs[i], ys[i], ok) : NaN;
    }
  } else if (S.physics === 'mag') {
    if (!mag) return null;
    const R = mag, A = R.A, all = () => true;
    for (const [key, a] of [['B_T', R.bmag], ['Bx_T', R.bx], ['By_T', R.by], ['A_Wb_m', R.Az], ['H_A_m', R.hmag]]) { const o = col(key); for (let i = 0; i < n; i++) o[i] = interpCells(A, a, xs[i], ys[i], all); }
  } else {
    if (!flow || !fu) return null;
    const rho = fluidNow().rho, P = flowCells(2), Wz = flowCells(3), T = S.flow.heat ? flowCells(7) : null, fluid = c => !fA.solid[c];
    const [sp, u, v, p, w] = ['speed_m_s', 'u_m_s', 'v_m_s', 'p_Pa', 'vorticity_1_s'].map(col), t = T ? col('T_C') : null;
    for (let i = 0; i < n; i++) {
      if (!fluidAt(xs[i], ys[i])) continue;
      const [a, b] = velAt(xs[i], ys[i]); u[i] = a; v[i] = b; sp[i] = Math.hypot(a, b);
      p[i] = interpCells(fA, P, xs[i], ys[i], fluid) * rho; w[i] = interpCells(fA, Wz, xs[i], ys[i], fluid);
      if (t) t[i] = interpCells(fA, T, xs[i], ys[i], c => Number.isFinite(T[c]));
    }
  }
  return out;
}
// samples along line k: distance s from its start, the point, and every quantity
let lineMemo = null;
// changes whenever the result on screen does
const resultStamp = () => S.physics === 'heat' ? `h${get(0)}|${steadied}|${field && field.length}` : S.physics === 'elec' ? `e${elecStamp}` : S.physics === 'mag' ? `m${magStamp}` : S.physics === 'gw' ? `g${gwStamp}|${gwTr ? 1 : 0}|${S.gw.tk}|${S.gw.mode}` : S.physics === 'flow' ? `f${fget(0)}|${fget(2)}|${flow}` : `s${solidStamp}`;
function lineData(k, n = 101) {
  const l = S.lines[k]; if (!l) return null;
  const key = JSON.stringify([k, l, n, S.physics, resultStamp(), S.flow.heat]);
  if (lineMemo && lineMemo.key === key) return lineMemo.d;
  const d = lineSample(l, n); lineMemo = { key, d }; return d;
}
function lineSample(l, n) {
  const len = Math.hypot(l.b[0] - l.a[0], l.b[1] - l.a[1]), s = [], xs = [], ys = [];
  for (let i = 0; i < n; i++) { const t = i / (n - 1); s.push(t * len); xs.push(l.a[0] + t * (l.b[0] - l.a[0])); ys.push(l.a[1] + t * (l.b[1] - l.a[1])); }
  const f = fieldsAt(xs, ys); return f && { s, xs, ys, f, len };
}
// the key of the quantity on screen (what a line plot shows)
function viewKey() {
  if (S.physics === 'heat') return 'T_C';
  if (S.physics === 'elec') return { phi: 'phi_V', emag: 'E_V_m', ex: 'Ex_V_m', ey: 'Ey_V_m' }[S.elec.view] || 'phi_V';
  if (S.physics === 'gw') return { head: 'h_m', draw: 's_m', speed: 'v_m_day' }[S.gw.view] || 'h_m';
  if (S.physics === 'mag') return { bmag: 'B_T', A: 'A_Wb_m', bx: 'Bx_T', by: 'By_T', hmag: 'H_A_m' }[S.mag.view] || 'B_T';
  if (S.physics === 'solid') return { vm: 'von_Mises_Pa', sx: 'sigma_x_Pa', sy: 'sigma_y_Pa', txy: 'tau_xy_Pa', disp: 'displacement_m' }[S.solid.view] || 'von_Mises_Pa';
  return { speed: 'speed_m_s', u: 'u_m_s', v: 'v_m_s', p: 'p_Pa', vort: 'vorticity_1_s', temp: 'T_C' }[S.flow.view] || 'speed_m_s';
}
const KEY_LABEL = { T_C: 'T (°C)', von_Mises_Pa: 'von Mises (Pa)', sigma_x_Pa: 'σx (Pa)', sigma_y_Pa: 'σy (Pa)', tau_xy_Pa: 'τxy (Pa)', displacement_m: 'displacement (m)',
  h_m: 'head h (m)', s_m: 'drawdown s (m)', v_m_day: 'seepage speed (m/day)', qx_m_s: 'Darcy flux qx (m/s)', qy_m_s: 'Darcy flux qy (m/s)', s_theis_m: 'Theis drawdown (m)',
  phi_V: 'potential φ (V)', E_V_m: '|E| (V/m)', Ex_V_m: 'Ex (V/m)', Ey_V_m: 'Ey (V/m)',
  B_T: '|B| (T)', Bx_T: 'Bx (T)', By_T: 'By (T)', A_Wb_m: 'A (Wb/m)', H_A_m: '|H| (A/m)',
  speed_m_s: 'speed (m/s)', u_m_s: 'u (m/s)', v_m_s: 'v (m/s)', p_Pa: 'pressure (Pa)', vorticity_1_s: 'vorticity (1/s)' };
// what the plot menu offers in this physics
function plotChoices() {
  const c = [];
  const gwT = S.physics === 'gw' && S.gw.mode === 'pump' && gwTr && gwTr.R.tr, stat = S.physics === 'solid' || S.physics === 'elec' || S.physics === 'mag' || (S.physics === 'gw' && !gwT);
  if (gwT && (S.probes.length || S.gw.wells.length)) c.push(['time', 'drawdown over time (log time)']);
  else if (!stat && S.probes.length) c.push(['time', 'probes over time']);
  if (stat && S.probes.length) c.push(['time', 'probe values']);
  (S.lines || []).forEach((_, k) => c.push([`line:${k}`, `along line L${k + 1}`]));
  if (S.physics === 'flow' && S.shapes.some(isObstacle)) c.push(['force', 'drag and lift over time']);
  return c;
}
function plotNow() { const c = plotChoices(); return c.some(([v]) => v === S.plot) ? S.plot : c.length ? c[0][0] : 'time'; }
// the pumping test over time: drawdown at each probe and in each well's bore, and Theis where it applies
function gwTimeSeries() {
  const R = gwTr.R, T = R.tr, A = R.A, n = A.n, any = c => Number.isFinite(R.h0[c]), cols = [];
  S.probes.forEach((p, k) => { const h0 = interpCells(A, R.h0, p.x, p.y, any);
    cols.push({ name: `P${k + 1}`, key: `P${k + 1}_drawdown_m`, v: T.t.map((_, i) => h0 - interpCells(A, T.th.subarray(i * n, (i + 1) * n), p.x, p.y, any)) }); });
  R.X.wells.slice(0, 3).forEach((w, k) => cols.push({ name: `W${k + 1} bore`, key: `W${k + 1}_bore_drawdown_m`, v: T.t.map((_, i) => R.h0[w.c] - T.wells[i][k][1]) }));
  const cs = gw && gw.case && gw.case.kind === 'theis' ? gw.case : null, e = cs && gwError(cs, R);
  if (e && e.curves) e.curves.slice(0, 2).forEach(cv => cols.push({ name: `Theis ${cv.name}`, key: `${cv.name.replace(' ', '_')}_theis_m`, exact: true, v: cv.ex }));
  return { t: T.t, cols };
}
// rows of the plotted data, first row the header
function csvRows() {
  const pl = plotNow(), rows = [];
  if (pl.startsWith('line:')) {
    const d = lineData(+pl.slice(5)); if (!d) return null;
    const keys = Object.keys(d.f); rows.push(['s_m', 'x_m', 'y_m', ...keys]);
    d.s.forEach((s, i) => rows.push([s, d.xs[i], d.ys[i], ...keys.map(k => d.f[k][i])]));
  } else if (pl === 'force') {
    const fs = bodyForces() || []; if (!fs.length) return null;
    rows.push(['t_s', ...fs.flatMap(b => [`body${b.s + 1}_drag_N_m`, `body${b.s + 1}_lift_N_m`, `body${b.s + 1}_cD`, `body${b.s + 1}_cL`])]);
    const qs = fs.map(b => 0.5 * fluidNow().rho * b.U * b.U * b.D);
    fhist.t.forEach((t, i) => rows.push([t, ...fs.flatMap((b, k) => { const d = (fhist.fd[k] || [])[i], l = (fhist.fl[k] || [])[i]; return [d, l, d / qs[k], l / qs[k]]; })]));
  } else if (S.physics === 'gw' && S.gw.mode === 'pump' && gwTr && gwTr.R.tr) {
    const d = gwTimeSeries(); rows.push(['t_s', ...d.cols.map(cl => cl.key)]);
    d.t.forEach((t, i) => rows.push([t, ...d.cols.map(cl => cl.v[i])]));
  } else if (S.physics === 'solid' || S.physics === 'elec' || S.physics === 'mag' || S.physics === 'gw') {
    const f = fieldsAt(S.probes.map(p => p.x), S.probes.map(p => p.y)); if (!f) return null;
    const keys = Object.keys(f); rows.push(['probe', 'x_m', 'y_m', ...keys]);
    S.probes.forEach((p, k) => rows.push([`P${k + 1}`, p.x, p.y, ...keys.map(key => f[key][k])]));
  } else if (S.physics === 'flow') {
    rows.push(['t_s', ...S.probes.flatMap((_, k) => [`P${k + 1}_speed_m_s`, `P${k + 1}_u_m_s`, `P${k + 1}_v_m_s`, `P${k + 1}_p_Pa`, ...(S.flow.heat ? [`P${k + 1}_T_C`] : [])]), 'wake_v_m_s']);
    fhist.t.forEach((t, i) => rows.push([t, ...S.probes.flatMap((_, k) => { const o = (fhist.pq || [])[k] || { u: [], v: [], p: [], T: [] };
      return [fhist.probes[k][i], o.u[i], o.v[i], o.p[i], ...(S.flow.heat ? [o.T[i]] : [])]; }), fhist.wake[i]]));
  } else {
    rows.push(['t_s', ...S.probes.map((_, k) => `P${k + 1}_C`), 'max_error_K']);
    hist.t.forEach((t, i) => rows.push([t, ...S.probes.map((_, k) => hist.probes[k][i]), hist.err[i]]));
  }
  return rows;
}
const csvText = () => { const r = csvRows(); return r && r.map(row => row.map(v => typeof v === 'number' ? (Number.isFinite(v) ? v : '') : v ?? '').join(',')).join('\n'); };
function removeProbe(k) { S.probes.splice(k, 1); hist.probes.splice(k, 1); fhist.probes.splice(k, 1); if (fhist.pq) fhist.pq.splice(k, 1); renderProbes(); saveHash(); }
{ // the material library: every number with its source
  const refs = Object.keys(SRC), n = k => refs.indexOf(k) + 1;
  $('matTable').innerHTML = `<table><tr><th>material</th><th>k W/mK</th><th>ρ kg/m³</th><th>c J/kgK</th><th>E GPa</th><th>ν</th><th>α 10⁻⁶/K</th><th>yield MPa</th><th>ε_r</th><th>μ_r</th><th>src</th></tr>${Object.keys(MAT).map(k => { const m = MAT[k];
    return `<tr><td>${m.name}</td><td>${m.k}</td><td>${m.rho}</td><td>${m.c}</td><td>${m.fluid ? '–' : +(m.E / 1e9).toPrecision(4)}</td><td>${m.fluid ? '–' : m.nu}</td><td>${m.fluid ? '–' : +(m.at * 1e6).toPrecision(3)}</td><td>${m.fy ? m.fy / 1e6 : m.fluid ? '–' : 'brittle'}</td><td>${m.cond ? 'metal' : m.er}</td><td>${m.br ? `${m.mu} (magnet, B_r ${m.br} T)` : m.mu ?? 1}</td><td>${[...new Set([m.th, m.me, m.es, m.ms].filter(Boolean))].map(r => `[${n(r)}]`).join('')}</td></tr>`; }).join('')}</table>
    <p class="small" style="margin-top:6px">Box fluids for air flow (300 K):</p><table><tr><th>fluid</th><th>ν m²/s</th><th>ρ kg/m³</th><th>k W/mK</th><th>c_p J/kgK</th><th>α m²/s</th><th>β 1/K</th><th>src</th></tr>${Object.values(FLUIDS).map(f => `<tr><td>${f.name}</td><td>${f.nu.toExponential(3)}</td><td>${f.rho}</td><td>${f.k}</td><td>${f.cp}</td><td>${f.alpha.toExponential(3)}</td><td>${f.beta ? f.beta.toExponential(2) : '1/T'}</td><td>[${n(f.src)}]</td></tr>`).join('')}</table>
    <p class="small" style="margin-top:6px">Soils for groundwater [${n('GW')}] (the Groundwater tab gives each shape a soil of its own):</p><table><tr><th>soil</th><th>K m/s</th><th>K m/day</th><th>S_s 1/m</th><th>porosity</th></tr>${Object.values(SOIL).filter(so => so.K).map(so => `<tr><td>${so.name}</td><td>${so.K.toExponential(0)}</td><td>${+(so.K * 86400).toPrecision(2)}</td><td>${so.Ss.toExponential(1)}</td><td>${so.n}</td></tr>`).join('')}</table>
    <ol class="small muted" style="padding-left:18px;margin-top:6px">${refs.map(k => `<li>${SRC[k]}</li>`).join('')}</ol>`;
  $('fluid').innerHTML = Object.entries(FLUIDS).map(([k, f]) => `<option value="${k}">${f.name} (ν = ${fmtNu(f.nu)} m²/s)</option>`).join('');
}
$('newMat').innerHTML = matOptions('steel');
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
  S.shapes.push({ pts, mat: $('newMat').value, T0: +$('newT0').value, q: 0, V: 0, rq: 0, edges: pts.map(newEdge), ...(S.physics === 'gw' ? { soil: S.gw.newSoil || 'gravel', ...(S.gw.newSoil === 'lake' ? { hd: 10 } : {}) } : {}) });
  S.sel = { s: S.shapes.length - 1 };
  apply(false);
}
function finishPoly() { if (S.draft && S.draft.kind === 'poly' && S.draft.pts.length >= 3) addShape(S.draft.pts); S.draft = null; }
function pick(px, py) {
  let best = 9, hit = null;
  if (S.physics === 'gw') { const k = wellAt(px, py); if (k >= 0) return { well: k }; }
  if (boxPhys()) { // box sides first; obstacle edges select their shape
    for (let k = 0; k < 4; k++) { const [P0, Q0] = sideEnds(k), d = segDist(px, py, toPx(...P0), toPx(...Q0)); if (d < best) { best = d; hit = { side: k }; } }
    if (hit) return hit;
    const [x, y] = fromPx(px, py);
    for (let s = S.shapes.length - 1; s >= 0; s--) {
      const sh = S.shapes[s];
      if (pip(x, y, sh.pts) || sh.pts.some((p, e) => segDist(px, py, toPx(...p), toPx(...sh.pts[(e + 1) % sh.pts.length])) < 9)) return { s };
    }
    return null;
  }
  S.shapes.forEach((sh, s) => sh.pts.forEach((p, e) => { const d = segDist(px, py, toPx(...p), toPx(...sh.pts[(e + 1) % sh.pts.length])); if (d < best) { best = d; hit = { s, e }; } }));
  if (hit) return hit;
  const [x, y] = fromPx(px, py);
  for (let s = S.shapes.length - 1; s >= 0; s--) if (pip(x, y, S.shapes[s].pts)) return { s };
  return null;
}
const probeAt = (px, py) => S.probes.findIndex(q => { const [qx, qy] = toPx(q.x, q.y); return Math.hypot(qx - px, qy - py) < 8; });
// shape drag (select tool): moves on release; a click without moving just selects
let drag = null;
cv.addEventListener('pointerdown', e => {
  if (e.button !== 0) return; // right button: context menu; middle: nothing
  closeMenu();
  const { px, py } = evtPt(e), w = fromPx(px, py), p = snapPt(w);
  if (S.tool === 'select') {
    const hit = pick(px, py);
    if (S.brush && hit && hit.side != null) { paintSide(hit.side); return; }
    if (S.brush && S.physics === 'flow' && hit) flash('Obstacle edges are always walls: paint the sides of the box.');
    if (S.brush && S.physics === 'elec' && hit) flash('Shapes set their own potential (metals) or permittivity: paint the sides of the box.');
    if (S.brush && S.physics === 'mag' && hit && hit.side == null) flash('Shapes set their own current, magnetisation or permeability (in the Inspector): paint the sides of the box.');
    if (S.brush && S.physics === 'gw' && hit && hit.side == null) flash('Shapes set their own soil or water level: paint the sides of the box.');
    if (hit && hit.well != null) { S.sel = hit; renderSel(); renderGuide(); return; }
    if (S.brush && hit && hit.e != null) { paintEdge(hit.s, hit.e); return; }
    S.sel = hit; if (hit && hit.e == null) S.touched.material = true;
    if (!S.brush && hit && hit.s != null) {
      drag = { s: hit.s, start: w, px, py, orig: S.shapes[hit.s].pts.map(q => [...q]), moved: false };
      try { cv.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
    }
    renderSel(); renderGuide(); return;
  }
  if (S.tool === 'probe') {
    const k = probeAt(px, py);
    if (k >= 0) { removeProbe(k); return; }
    if (S.probes.length >= 6) { flash('Up to 6 probes.'); return; }
    const [x, y] = clampPt(w);
    S.probes.push({ x, y }); hist.probes.push(hist.t.map(() => NaN)); fhist.probes.push(fhist.t.map(() => NaN)); if (hist.t.length) hist.probes[S.probes.length - 1][hist.t.length - 1] = probeValue({ x, y });
    renderProbes(); saveHash(); return;
  }
  if (S.tool === 'well') {
    const k = wellAt(px, py);
    if (k >= 0) { S.sel = { well: k }; renderSel(); return; }
    const [x, y] = clampPt(S.snap ? p : w); addWell(x, y); return;
  }
  if (S.tool === 'line') {
    const k = lineAt(px, py);
    if (k >= 0) { removeLine(k); return; }
    if (S.lines.length >= 3) { flash('Up to 3 lines.'); return; }
    try { cv.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
    const a = clampPt(p); S.draft = { kind: 'line', pts: [a, a], start: a }; return;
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
  if (drag) { moveDrag(px, py, w); hv.style.display = 'none'; return; }
  // what a click would act on: highlighted, named in the tooltip, and the cursor says what dragging does
  const before = JSON.stringify(S.hover);
  S.hover = S.tool === 'select' ? (probeAt(px, py) >= 0 ? { probe: probeAt(px, py) } : pick(px, py)) : null;
  cv.style.cursor = !S.hover || S.brush ? '' : S.hover.s != null && S.hover.e == null ? 'move' : 'pointer';
  void before;
  if (cur && w[0] >= 0 && w[1] >= 0 && w[0] <= S.W && w[1] <= S.H) {
    const c = cellAt(cur, w[0], w[1]), own = cur.owner[c];
    let val = '';
    if (own >= 0) {
      if (S.physics === 'solid' && solid) { const s = solid.stress; val = Number.isFinite(s[4 * c]) ? `von Mises ${fmtPa(s[4 * c + 3])} · σx ${fmtPa(s[4 * c])} · σy ${fmtPa(s[4 * c + 1])} · ` : ''; }
      else if (S.physics !== 'flow' && S.physics !== 'elec' && S.physics !== 'mag') val = fmtT(field[c]) + ' · ';
    }
    if (S.physics === 'gw' && gw) { const sh = gwShown(), cg = cellAt(gw.A, w[0], w[1]); val = Number.isFinite(sh.head[cg]) ? `h ${fmtHead(sh.head[cg])}${S.gw.wells.length && Number.isFinite(sh.draw[cg]) ? ` · drawdown ${fmtLen(sh.draw[cg])}` : ''}${Number.isFinite(sh.speed[cg]) ? ` · ${fmtVel(sh.speed[cg])}` : ''} · ` : ''; }
    if (S.physics === 'mag' && mag) { const cm = cellAt(mag.A, w[0], w[1]); val = `|B| ${fmtB(mag.bmag[cm])} · A ${fmtA(mag.Az[cm])} · `; }
    if (S.physics === 'elec' && elec) { const ce = cellAt(elec.A, w[0], w[1]); val = `φ ${fmtV(elec.phi[ce])}${Number.isFinite(elec.emag[ce]) ? ` · |E| ${fmtEf(elec.emag[ce])}` : ' (conductor)'} · `; }
    if (S.physics === 'flow' && fu && fluidAt(w[0], w[1])) {
      const [u, v] = velAt(w[0], w[1]), pc = cellAt(fA, w[0], w[1]);
      val = (S.flow.view === 'temp' ? fmtT(ffield[pc]) + ' · ' : '') + `speed ${fmtSpeed(Math.hypot(u, v))} · (${fmtSpeed(u)}, ${fmtSpeed(v)}) · `;
      void pc;
    }
    hv.style.display = 'block'; hv.style.left = (px + 14) + 'px'; hv.style.top = (py + 14) + 'px';
    const line = S.physics === 'gw' ? `${val}${SOIL[own >= 0 ? soilOf(S.shapes[own]) : S.gw.soil].name} · (${fmtLen(w[0])}, ${fmtLen(w[1])})` : S.physics === 'elec' ? `${val}${own >= 0 ? MAT[S.shapes[own].mat].name : mediumNow().name} · (${fmtLen(w[0])}, ${fmtLen(w[1])})` : S.physics === 'mag' ? `${val}${own >= 0 ? MAT[S.shapes[own].mat].name : magMedium().name} · (${fmtLen(w[0])}, ${fmtLen(w[1])})` : S.physics === 'flow' ? `${val}${own >= 0 ? MAT[S.shapes[own].mat].name : fluidNow().name} · (${fmtLen(w[0])}, ${fmtLen(w[1])})` : own >= 0 ? `${val}${MAT[S.shapes[own].mat].name} · (${fmtLen(w[0])}, ${fmtLen(w[1])})` : `outside the body · (${fmtLen(w[0])}, ${fmtLen(w[1])})`;
    const name = S.hover ? describeHit(S.hover) : '';
    hv.innerHTML = (name ? `<b>${name}</b><br><span class="muted">${hoverHelp(S.hover)}</span><br>` : '') + line;
  } else {
    hv.style.display = S.hover ? 'block' : 'none';
    if (S.hover) { hv.style.left = (px + 14) + 'px'; hv.style.top = (py + 14) + 'px'; hv.innerHTML = `<b>${describeHit(S.hover)}</b><br><span class="muted">${hoverHelp(S.hover)}</span>`; }
  }
  if (!S.draft) return;
  if (S.draft.kind === 'poly') { S.draft.preview = [...S.draft.pts, p]; return; }
  if (S.draft.kind === 'line') { S.draft.pts = [S.draft.start, clampPt(p)]; return; }
  if (S.draft.kind === 'rect') {
    const [x0, y0] = S.draft.start, [x1, y1] = p, [a, b, c2, d2] = [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)];
    S.draft.pts = [[a, b], [c2, b], [c2, d2], [a, d2]];
  } else if (S.draft.kind === 'circle') {
    const [cx, cy] = S.draft.start, R = Math.hypot(w[0] - cx, w[1] - cy);
    S.draft.pts = Array.from({ length: 48 }, (_, k) => clampPt([cx + R * Math.cos(2 * Math.PI * k / 48), cy + R * Math.sin(2 * Math.PI * k / 48)]));
  }
});
cv.addEventListener('pointerleave', () => { $('hover').style.display = 'none'; if (!drag) S.hover = null; });
cv.addEventListener('pointerup', e => {
  if (e.button !== 0) return;
  if (drag) { const d = drag; drag = null; if (d.moved) { apply(false); flash('Moved. Ctrl+Z undoes it.'); } return; }
  if (!S.draft || S.draft.kind === 'poly') return; const pts = S.draft.pts, kind = S.draft.kind; S.draft = null;
  if (kind === 'line') { addLine(pts[0], pts[1]); return; }
  if (pts.length >= 3) addShape(pts);
});
cv.addEventListener('dblclick', () => finishPoly());
// move the dragged shape by the pointer offset (snapped), kept inside the domain
function moveDrag(px, py, w) {
  if (!drag.moved && Math.hypot(px - drag.px, py - drag.py) < 4) return;
  drag.moved = true;
  let dx = w[0] - drag.start[0], dy = w[1] - drag.start[1];
  if (S.snap) { const st = niceStep(Math.max(S.W, S.H) / 40); dx = Math.round(dx / st) * st; dy = Math.round(dy / st) * st; }
  const xs = drag.orig.map(q => q[0]), ys = drag.orig.map(q => q[1]);
  dx = Math.min(S.W - Math.max(...xs), Math.max(-Math.min(...xs), dx)); dy = Math.min(S.H - Math.max(...ys), Math.max(-Math.min(...ys), dy));
  S.shapes[drag.s].pts = drag.orig.map(([x, y]) => [x + dx, y + dy]);
}
function nudge(s, dx, dy) {
  const pts = S.shapes[s].pts, xs = pts.map(q => q[0]), ys = pts.map(q => q[1]);
  dx = Math.min(S.W - Math.max(...xs), Math.max(-Math.min(...xs), dx)); dy = Math.min(S.H - Math.max(...ys), Math.max(-Math.min(...ys), dy));
  S.shapes[s].pts = pts.map(([x, y]) => [x + dx, y + dy]); apply(false);
}
function duplicateShape(s) {
  const sh = S.shapes[s], st = niceStep(Math.max(S.W, S.H) / 40);
  const copy = { ...sh, pts: sh.pts.map(q => [...q]), edges: sh.edges.map(cloneEdge) };
  S.shapes.push(copy); S.sel = { s: S.shapes.length - 1 }; nudge(S.shapes.length - 1, st, -st);
}
function deleteShape(s) { S.shapes.splice(s, 1); S.sel = null; apply(false); flash('Deleted. Ctrl+Z brings it back.'); }
window.addEventListener('keydown', e => {
  if (ownPage()) return;
  if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
  const mod = e.ctrlKey || e.metaKey, selShape = S.sel && S.sel.s != null && S.sel.e == null && S.shapes[S.sel.s];
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
  if (mod && e.key.toLowerCase() === 'd' && selShape) { e.preventDefault(); duplicateShape(S.sel.s); return; }
  if (mod) return;
  if (e.key === 'Escape') { S.draft = null; closeMenu(); if (S.brush) armBrush(null); }
  else if (e.key === 'Enter') finishPoly();
  else if ((e.key === 'Delete' || e.key === 'Backspace') && selShape) deleteShape(S.sel.s);
  else if ((e.key === 'Delete' || e.key === 'Backspace') && S.sel && S.sel.well != null && S.physics === 'gw') removeWell(S.sel.well);
  else if (e.key.startsWith('Arrow') && selShape) {
    e.preventDefault();
    const st = niceStep(Math.max(S.W, S.H) / 40) / (e.shiftKey ? 10 : 1), d = { ArrowLeft: [-st, 0], ArrowRight: [st, 0], ArrowUp: [0, st], ArrowDown: [0, -st] }[e.key];
    nudge(S.sel.s, ...d);
  }
  else if (e.key === ' ') { e.preventDefault(); toggleRun(); }
  else if (e.key.toLowerCase() === 'v') set3D(!is3D);
  else { const t ={ s: 'select', r: 'rect', c: 'circle', p: 'poly', t: 'probe', l: 'line', ...(S.physics === 'gw' ? { w: 'well' } : {}) }[e.key.toLowerCase()]; if (t) setTool(t); }
});

// ---------------------------------------------------------------- right-click menu
function describeHit(h) {
  if (!h) return '';
  if (h.probe != null) return `Probe P${h.probe + 1}`;
  if (h.well != null) { const w = S.gw.wells[h.well]; return w ? `Well W${h.well + 1} · ${(w.Q || 0) < 0 ? 'injects' : 'pumps'} ${fmtE(Math.abs(w.Q || 0))} L/s` : ''; }
  if (h.side != null && S.physics === 'gw') { const sd = S.gw.sides[h.side]; return `${SIDE_NAMES[h.side][0].toUpperCase() + SIDE_NAMES[h.side].slice(1)} side of the box · ${GBC[sd.t].name}${sd.t === 1 ? ' ' + fmtHead(sd.a) : ''}`; }
  if (h.side === 0 && anyRZ()) return 'Left side of the box · the axis (round mode): every shape is spun round it';
  if (h.side != null && S.physics === 'mag') { const sd = S.mag.sides[h.side]; return `${SIDE_NAMES[h.side][0].toUpperCase() + SIDE_NAMES[h.side].slice(1)} side of the box · ${MGBC[sd.t].name}${sd.t === 0 ? ' ' + fmtA(sd.a || 0) : sd.t === 2 ? ' ' + fmtB(sd.a || 0) : ''}`; }
  if (h.side != null && S.physics === 'elec') { const sd = S.elec.sides[h.side]; return `${SIDE_NAMES[h.side][0].toUpperCase() + SIDE_NAMES[h.side].slice(1)} side of the box · ${EBC[sd.t].name}${sd.t === 1 ? ' ' + fmtV(sd.a) : ''}`; }
  if (h.side != null) return `${SIDE_NAMES[h.side][0].toUpperCase() + SIDE_NAMES[h.side].slice(1)} side of the box · ${FBC[S.flow.sides[h.side].t].name}`;
  const sh = S.shapes[h.s]; if (!sh) return '';
  if (h.e != null) { const list = S.physics === 'solid' ? MBC : HBC, bc = S.physics === 'solid' ? sh.edges[h.e].m : sh.edges[h.e]; return `Edge ${h.e + 1} of shape ${h.s + 1} · ${list[bc.t].name}`; }
  if (S.physics === 'gw') return `Shape ${h.s + 1} · ${SOIL[soilOf(sh)].name}${isLake(sh) ? ` (${fmtHead(sh.hd ?? 10)})` : ''}`;
  return `Shape ${h.s + 1} · ${MAT[sh.mat].name}${S.physics === 'flow' ? (isObstacle(sh) ? ' (obstacle)' : ' (fluid)') : S.physics === 'elec' ? (isCond(sh) ? (sh.fl ? ` (floating conductor, charge ${fmtSI(sh.Qf || 0, elecU().C)})` : ` (conductor, ${fmtV(sh.V || 0)})`) : ` (dielectric, ε_r ${MAT[sh.mat].er})`) : S.physics === 'mag' ? (isMagnet(sh) ? ` (magnet, B_r ${MAT[sh.mat].br} T)` : carries(sh) && sh.I ? ` (current ${fmtI(sh.I)})` : ` (μ_r ${muOf(sh.mat)})`) : ''}`;
}
function hoverHelp(h) {
  if (!h) return '';
  if (h.probe != null) return 'right-click to remove';
  if (h.well != null) return 'click to select · right-click to remove';
  if (h.s != null && h.e == null) return S.brush ? 'the brush paints edges, not shapes' : 'click to select · drag to move · right-click for options';
  return S.brush ? 'click to paint this condition' : 'click to select · right-click to change its condition';
}
function closeMenu() { const m = $('ctx'); if (m) m.style.display = 'none'; }
// items: {label, act, sw (colour), cur, key, sub: [items]} | {head} | 'sep'
function showMenu(px, py, items) {
  const m = $('ctx');
  const render = (list, back) => {
    m.innerHTML = '';
    if (back) { const b = document.createElement('button'); b.innerHTML = '‹ back'; b.className = 'back'; b.onclick = ev => { ev.stopPropagation(); render(items); }; m.appendChild(b); }
    for (const it of list) {
      if (it === 'sep') { m.appendChild(document.createElement('hr')); continue; }
      if (it.head) { const h = document.createElement('div'); h.className = 'h'; h.textContent = it.head; m.appendChild(h); continue; }
      const b = document.createElement('button');
      b.innerHTML = `${it.sw ? `<i class="sw" style="background:${it.sw}"></i>` : ''}<span>${it.label}</span>${it.cur ? '<span class="k">✓</span>' : it.sub ? '<span class="k">›</span>' : it.key ? `<span class="k">${it.key}</span>` : ''}`;
      if (it.danger) b.classList.add('danger');
      b.onclick = ev => { ev.stopPropagation(); if (it.sub) { render(it.sub, true); return; } closeMenu(); it.act(); };
      m.appendChild(b);
    }
  };
  render(items);
  m.style.display = 'block';
  const wr = $('stageWrap').getBoundingClientRect(), mr = m.getBoundingClientRect();
  m.style.left = Math.max(4, Math.min(px, wr.width - mr.width - 4)) + 'px';
  m.style.top = Math.max(4, Math.min(py, wr.height - mr.height - 4)) + 'px';
}
function focusInspector(id) { renderSel(); const el = $(id); if (el) { el.scrollIntoView({ block: 'center' }); el.focus(); el.select && el.select(); } }
function menuFor(hit, px, py) {
  const w = fromPx(px, py), items = [];
  if (hit && hit.probe != null) {
    items.push({ head: describeHit(hit) }, { label: 'Remove this probe', act: () => removeProbe(hit.probe), danger: true });
  } else if (hit && hit.well != null) {
    items.push({ head: describeHit(hit) }, { label: 'Pumping rate…', act: () => { S.sel = { well: hit.well }; focusInspector('w_Q'); } }, { label: 'Remove this well', act: () => removeWell(hit.well), danger: true });
  } else if (hit && hit.side != null && S.physics === 'gw') {
    const k = hit.side, sd = S.gw.sides[k];
    items.push({ head: describeHit(hit) }, ...GBC.map((b, i) => ({ label: b.name, sw: b.col, cur: sd.t === i, act: () => setGwSide(k, sd.t === i ? { ...sd } : b.def()) })),
      'sep', { label: 'Edit its values in the Inspector…', act: () => focusInspector(GBC[sd.t].p ? 'g_a' : 'g_t') });
  } else if (hit && hit.s != null && S.physics === 'gw') {
    const s = hit.s, sh = S.shapes[s];
    items.push({ head: describeHit(hit) },
      { label: 'Soil', sub: Object.entries(SOIL).map(([k, so]) => ({ label: so.name, sw: so.col, cur: soilOf(sh) === k, act: () => { sh.soil = k; if (so.lake && sh.hd == null) sh.hd = 10; S.touched.material = true; S.sel = { s }; apply(true); } })) },
      ...(isLake(sh) ? [{ label: 'Water level…', act: () => focusInspector('s_hd') }] : SOIL[soilOf(sh)].barrier ? [] : [{ label: 'Recharge…', act: () => focusInspector('s_rc') }]), 'sep',
      { label: 'Duplicate', key: 'Ctrl+D', act: () => duplicateShape(s) },
      { label: 'Bring to front', act: () => { S.shapes.push(...S.shapes.splice(s, 1)); S.sel = { s: S.shapes.length - 1 }; apply(false); } },
      { label: 'Send to back', act: () => { S.shapes.unshift(...S.shapes.splice(s, 1)); S.sel = { s: 0 }; apply(false); } }, 'sep',
      { label: 'Delete shape', key: 'Del', danger: true, act: () => deleteShape(s) });
  } else if (hit && hit.side != null && S.physics === 'mag') {
    const k = hit.side, sd = S.mag.sides[k];
    items.push({ head: describeHit(hit) }, ...MGBC.map((b, i) => ({ label: b.name, sw: b.col, cur: sd.t === i, act: () => setMagSide(k, sd.t === i ? { ...sd } : b.def()) })),
      'sep', { label: 'Edit its values in the Inspector…', act: () => focusInspector(MGBC[sd.t].p ? 'g_a' : 'g_t') });
  } else if (hit && hit.side != null && S.physics === 'elec') {
    const k = hit.side, sd = S.elec.sides[k];
    items.push({ head: describeHit(hit) }, ...EBC.map((b, i) => ({ label: b.name, sw: b.col, cur: sd.t === i, act: () => setElecSide(k, sd.t === i ? { ...sd } : b.def()) })),
      'sep', { label: 'Edit its values in the Inspector…', act: () => focusInspector(EBC[sd.t].p ? 'g_a' : 'g_t') });
  } else if (hit && hit.side != null) {
    const k = hit.side, sd = S.flow.sides[k];
    items.push({ head: describeHit(hit) }, ...FBC.map((b, i) => ({ label: b.name, sw: b.col, cur: sd.t === i, act: () => setFlowSide(k, { ...b.def(), T: sd.T ?? (i === 1 ? 20 : null) }) })),
      'sep', { label: 'Edit its values in the Inspector…', act: () => focusInspector(FBC[sd.t].p ? 'f_a' : 'f_t') });
  } else if (hit && hit.e != null) {
    const sh = S.shapes[hit.s], ed = sh.edges[hit.e], solidMode = S.physics === 'solid', list = solidMode ? MBC : HBC, bc = solidMode ? ed.m : ed;
    const set = obj => { if (solidMode) ed.m = obj; else Object.assign(ed, obj); S.touched.edges = true; S.sel = { s: hit.s, e: hit.e }; apply(true); };
    items.push({ head: describeHit(hit) }, ...list.map((b, i) => ({ label: b.name, sw: b.col, cur: bc.t === i, act: () => set(bc.t === i ? { ...bc } : b.def()) })), 'sep',
      { label: 'Use this condition on every edge of the shape', act: () => { sh.edges = sh.edges.map(old => solidMode ? { ...old, m: { ...ed.m } } : { ...cloneEdge(ed), m: { ...old.m } }); S.touched.edges = true; apply(true); } },
      ...(list[bc.t].p ? [{ label: 'Edit its values in the Inspector…', act: () => focusInspector(solidMode ? 'm_a' : 'e_a') }] : []),
      { label: 'Select the whole shape', act: () => { S.sel = { s: hit.s }; renderSel(); } });
  } else if (hit && hit.s != null) {
    const s = hit.s, sh = S.shapes[s];
    const tempItem = S.physics === 'heat' ? [{ label: 'Initial temperature…', act: () => focusInspector('s_T0') }]
      : S.physics === 'flow' && S.flow.heat && isObstacle(sh) ? [{ label: 'Surface temperature…', act: () => focusInspector('s_Ts') }]
      : S.physics === 'elec' ? [isCond(sh) ? { label: 'Potential…', act: () => focusInspector('s_V') } : { label: 'Free charge density…', act: () => focusInspector('s_rq') }]
      : S.physics === 'mag' ? (isMagnet(sh) ? [{ label: 'Magnet direction…', act: () => focusInspector('s_md') }] : carries(sh) ? [{ label: 'Current…', act: () => focusInspector('s_I') }] : []) : [];
    items.push({ head: describeHit(hit) },
      { label: 'Material', sub: Object.entries(MAT).map(([k, m]) => ({ label: m.name, sw: m.col, cur: sh.mat === k, act: () => { sh.mat = k; S.touched.material = true; S.sel = { s }; apply(true); } })) },
      ...tempItem, 'sep',
      { label: 'Duplicate', key: 'Ctrl+D', act: () => duplicateShape(s) },
      { label: 'Bring to front', act: () => { S.shapes.push(...S.shapes.splice(s, 1)); S.sel = { s: S.shapes.length - 1 }; apply(false); } },
      { label: 'Send to back', act: () => { S.shapes.unshift(...S.shapes.splice(s, 1)); S.sel = { s: 0 }; apply(false); } }, 'sep',
      { label: 'Delete shape', key: 'Del', danger: true, act: () => deleteShape(s) });
  } else {
    const inside = w[0] >= 0 && w[1] >= 0 && w[0] <= S.W && w[1] <= S.H;
    items.push({ head: inside ? `Here: (${fmtLen(w[0])}, ${fmtLen(w[1])})` : 'WorldSim' },
      ...(inside && S.physics === 'gw' ? [{ label: 'Put a well here', act: () => addWell(w[0], w[1]) }] : []),
      ...(inside ? [{ label: 'Add a probe here', act: () => { if (S.probes.length >= 6) { flash('Up to 6 probes.'); return; } S.probes.push({ x: w[0], y: w[1] }); hist.probes.push(hist.t.map(() => NaN)); fhist.probes.push(fhist.t.map(() => NaN)); renderProbes(); saveHash(); } }] : []),
      { label: 'Draw a rectangle', key: 'R', act: () => setTool('rect') }, { label: 'Draw a circle', key: 'C', act: () => setTool('circle') }, { label: 'Draw a polygon', key: 'P', act: () => setTool('poly') },
      'sep', { label: 'Examples…', act: openExamples });
  }
  if (undoStack.length > 1) items.push('sep', { label: 'Undo', key: 'Ctrl+Z', act: undo });
  showMenu(px, py, items);
}
cv.addEventListener('contextmenu', e => {
  e.preventDefault();
  const { px, py } = evtPt(e);
  if (S.draft && S.draft.kind === 'poly') { finishPoly(); return; } // right-click closes a polygon
  if (S.draft) { S.draft = null; return; }
  if (S.brush) { armBrush(null); flash('Brush off.'); return; }
  const k = probeAt(px, py), hit = k >= 0 ? { probe: k } : pick(px, py);
  if (hit && hit.probe == null) { S.sel = hit; renderSel(); renderGuide(); }
  menuFor(hit, px, py);
});
document.addEventListener('pointerdown', e => { if (!e.target.closest || !e.target.closest('#ctx')) closeMenu(); });

// ---------------------------------------------------------------- undo / redo (whole setups, as in share links)
let undoStack = [], redoStack = [], restoring = false;
// what counts as an edit: not the tab, speed or view choices
const editKey = st => JSON.stringify({ ...st, ph: 0, sp: 0, so: { ...st.so, view: 0, scale: 0 }, fl: { ...st.fl, view: 0, tracers: 0 }, el: { ...st.el, view: 0 }, mg: { ...st.mg, view: 0 }, gw: { ...st.gw, view: 0, tk: 0 } });
function recordUndo(st) {
  if (restoring) return;
  const top = undoStack[undoStack.length - 1];
  if (top && editKey(top) === editKey(st)) { undoStack[undoStack.length - 1] = st; return; }
  undoStack.push(st); redoStack = [];
  if (undoStack.length > 100) undoStack.shift();
}
function restore(st) { restoring = true; try { loadState({ ...st, ph: S.physics }); S.sel = null; renderAll(); } finally { restoring = false; } }
function undo() { if (undoStack.length < 2) { flash('Nothing to undo.'); return; } redoStack.push(undoStack.pop()); restore(undoStack[undoStack.length - 1]); flash('Undone. Ctrl+Y redoes it.'); }
function redo() { if (!redoStack.length) { flash('Nothing to redo.'); return; } const st = redoStack.pop(); undoStack.push(st); restore(st); flash('Redone.'); }
function setTool(t) {
  if (is3D && t !== 'select') set3D(false); // drawing happens in 2D
  S.tool = t; S.draft = null;
  if (t !== 'select' && S.brush) { S.brush = null; cv.classList.remove('brush'); renderBrush(); }
  document.querySelectorAll('.tool').forEach(b => b.classList.toggle('on', b.dataset.tool === t));
  setHint();
}
document.querySelectorAll('.tool').forEach(b => b.onclick = () => setTool(b.dataset.tool));
$('snap').onchange = () => { S.snap = $('snap').checked; };
$('smooth').onchange = () => { S.smooth = $('smooth').checked; };
$('isoChk').onchange = () => { S.iso = $('isoChk').checked; saveHash(); };
$('ktChk').onchange = () => { S.kT = $('ktChk').checked; apply(true); };
$('fluxChk').onchange = () => { S.hflux = $('fluxChk').checked; saveHash(); };
function setFit(on) { S.fit = on; $('fitRange').checked = on; updateRange(); }
$('fitRange').onchange = () => setFit($('fitRange').checked);
document.querySelectorAll('input[name=view]').forEach(r => r.onchange = () => { S.view = r.value; });

// ---------------------------------------------------------------- physics switch
function setTabs() {
  document.body.className = circMode ? 'circ' : cplMode ? 'cpl' : S.physics;
  $('isoTxt').textContent = S.physics === 'elec' ? 'equipotentials' : S.physics === 'mag' ? 'field lines' : S.physics === 'gw' ? 'head contours' : 'isotherms';
  $('fluxTxt').textContent = S.physics === 'elec' ? 'field arrows' : S.physics === 'mag' ? 'B arrows' : S.physics === 'gw' ? 'flow arrows' : 'heat flux';
  if (S.physics !== 'gw' && S.tool === 'well') setTool('select');
  document.querySelectorAll('#physTabs button[data-phys]').forEach(b => b.classList.toggle('on', circMode ? b.dataset.phys === 'circ' : cplMode ? b.dataset.phys === 'cpl' : b.dataset.phys === S.physics));
}
// open or leave the Coupled tab
function setCpl(on) {
  if (on === cplMode) return;
  if (on) setCirc(false);
  cplMode = on;
  if (on) { S.running = false; flowFF = false; setPlay(); cancelJob(); if (is3D) set3D(false); }
  setTabs();
  if (on) WSCoupled.show(); else { WSCoupled.hide(); requestAnimationFrame(layout); }
}
// open or leave the Circuits tab
function setCirc(on) {
  if (on === circMode) return;
  if (on) setCpl(false);
  circMode = on;
  if (on) { S.running = false; flowFF = false; setPlay(); cancelJob(); if (is3D) set3D(false); }
  setTabs();
  if (on) WSCircuit.show(); else { WSCircuit.hide(); requestAnimationFrame(layout); }
}
function setPhysics(p) {
  if (p === 'circ') { setCirc(true); saveHash(); return; }
  if (p === 'cpl') { setCpl(true); saveHash(); return; }
  const wasC = ownPage(); setCirc(false); setCpl(false);
  const was = wasC ? null : S.physics;
  S.physics = p; setTabs();
  if (p !== was) { S.running = false; flowFF = false; setPlay(); }
  if (p !== was) cancelJob();
  S.brush = null; cv.classList.remove('brush'); study = null; $('studyBody').innerHTML = '';
  if (S.sel && S.sel.side != null && p !== was) S.sel = null;
  if (p === 'flow' && (flowDirty || !flow)) setupFlow(false);
  if (p === 'flow' && was !== 'flow') autoSpeed(S.preset);
  if (S.sel && S.sel.well != null && p !== 'gw') S.sel = null;
  solveSolid(); solveElec(); solveMag(); solveGw(); syncFlowControls(); syncElecControls(); syncMagControls(); syncGwControls(); renderAll(); setHint(); saveHash();
  requestAnimationFrame(layout);
}
document.querySelectorAll('#physTabs button[data-phys]').forEach(b => b.onclick = () => setPhysics(b.dataset.phys));

// ---------------------------------------------------------------- run controls (heat)
function setPlay() { $('playBtn').textContent = S.running ? 'Pause' : 'Run'; }
function toggleRun() { if (S.physics === 'gw') { if (S.gw.mode === 'pump') gwRunTest(); return; } if (studying || S.physics === 'solid' || S.physics === 'elec' || S.physics === 'mag') return; S.running = !S.running; if (!S.running) flowFF = false; lastFrame = performance.now(); setPlay(); }
$('playBtn').onclick = toggleRun;
$('stepBtn').onclick = () => { if (studying) return; if (S.physics === 'flow') advanceFlow(0.1); else advance(0.1); renderVal(); renderGuide(); };
$('resetBtn').onclick = () => { S.running = false; flowFF = false; setPlay(); apply(false); };
$('steadyBtn').onclick = () => {
  if (S.physics === 'flow') {
    const driven = S.flow.sides.some(s => (s.t === 1 || s.t === 3 || s.t === 5) && s.a !== 0) || (buoyOn() && rayleigh() > 0) || (S.flow.heat && S.shapes.some(conducting));
    if (!driven) { flash('Nothing drives the flow: add an inflow or a moving wall, or heat with "warm rises" on.'); return; }
    flowFF = true; S.running = true; lastFrame = performance.now(); setPlay();
    if (directT()) { flash('Running until the velocity stops changing, then solving the temperature directly…'); return; }
    if (S.flow.heat && S.flow.fast === false && S.shapes.some(conducting)) { ffFast = true; setConduction(fA, fA.solid);
      flash('Running to the steady state with fast warm-up (same steady state; real heat capacities again afterwards)…'); return; }
    flash('Running as fast as possible until the flow stops changing…'); return;
  }
  if (!cur || cur.nb === 0) return;
  if (!S.shapes.some(s => s.edges.some(e => e.t === 1 || (e.t === 3 && e.a > 0) || (e.t === 4 && (e.a > 0 || e.c > 0))))) { flash('No steady state: with only insulated or flux edges the temperature never settles.'); return; }
  W.ws_sim_steady(sim); field = readField(sim, cur); updateRange();
  steadied = true; lastErr = caseInfo && caseInfo.steadyOnly ? steadyErr() : null; renderVal(); renderGuide();
  flash('Steady state (t → ∞): temperatures no longer change; time and history are kept.');
};
function setSpeed(v) { S.speed = v; $('speed').value = Math.log10(v); $('speedTxt').textContent = `1 s = ${fmtTime(v)} simulated`; }
$('speed').oninput = () => setSpeed(10 ** +$('speed').value);
$('res').onchange = () => { S.N = +$('res').value; apply(false); };
$('tol').onchange = () => { S.tol = +$('tol').value; W.ws_sim_set_tol(sim, S.tol, 3); };
// air-flow controls
function syncFlowControls() {
  $('fluid').value = S.flow.fluid; $('flowView').value = S.flow.view; $('tracers').checked = S.flow.tracers; $('smoothOut').checked = S.flow.smooth !== false; $('smoothOut').disabled = S.shapes.some(sh => !isObstacle(sh)); $('flowHeat').checked = !!S.flow.heat;
  $('flowBuoy').checked = buoyOn(); $('flowBuoy').disabled = !S.flow.heat;
  const cyl = flowCase && (flowCase.kind === 'cylinder' || flowCase.kind === 'turek1'), U = forcedSpeed(), L = cyl ? flowCase.D : Math.min(S.W, S.H), nu = fluidNow().nu;
  const re = U > 1e-9 ? `Re = U·${cyl ? 'D' : 'L'}/ν ≈ <b>${(U * L / nu).toPrecision(3)}</b> <span class="muted">(U = ${fmtSpeed(U)}, ${cyl ? 'D = cylinder diameter' : 'L'} = ${fmtLen(L)})</span>` : '';
  const ra = buoyOn() ? `Ra = gβΔT·H³/(να) ≈ <b>${rayleigh().toPrecision(3)}</b> <span class="muted">(ΔT = spread of the set temperatures, H = ${fmtLen(S.H)})</span>` : '';
  $('reTxt').innerHTML = [re, ra].filter(Boolean).join('<br>') || '<span class="muted">nothing drives the flow yet</span>';
}
function setFlowBuoy(on) { S.flow.buoy = on; if (on && !S.flow.heat) { setFlowHeat(true); return; } setupFlow(true); renderAll(); saveHash(); }
$('flowBuoy').onchange = () => setFlowBuoy($('flowBuoy').checked);
$('fluid').onchange = () => { S.flow.fluid = $('fluid').value; S.touched.fluid = true; setupFlow(true); syncFlowControls(); renderAll(); saveHash(); };
function setFlowHeat(on) {
  S.flow.heat = on;
  if (on && S.flow.view !== 'temp') S.flow.view = 'temp';
  if (!on && S.flow.view === 'temp') S.flow.view = 'speed';
  setupFlow(true); renderAll(); saveHash();
}
$('flowView').onchange = () => { if ($('flowView').value === 'temp' && !S.flow.heat) { setFlowHeat(true); return; } S.flow.view = $('flowView').value; readFlow(); saveHash(); };
$('flowHeat').onchange = () => setFlowHeat($('flowHeat').checked);
$('tracers').onchange = () => { S.flow.tracers = $('tracers').checked; };
$('smoothOut').onchange = () => { S.flow.smooth = $('smoothOut').checked; setupFlow(false); renderAll(); saveHash(); };
$('csvBtn').onclick = () => {
  const txt = csvText(); if (!txt) { flash('Nothing to export yet: place a probe or a line and run.'); return; }
  const pl = plotNow(), name = pl.startsWith('line:') ? `worldsim-line-L${+pl.slice(5) + 1}` : pl === 'force' ? 'worldsim-forces' : S.physics === 'flow' ? 'worldsim-flow-probes' : S.physics === 'solid' ? 'worldsim-stress-probes' : S.physics === 'elec' ? 'worldsim-field-probes' : S.physics === 'mag' ? 'worldsim-magnetic-probes' : S.physics === 'gw' ? 'worldsim-groundwater' : 'worldsim-probes';
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([txt], { type: 'text/csv' })); a.download = name + '.csv'; a.click();
};
// electric field controls
// the 2D / round switch: its plain-words explanation, and the field components' names (x, y become r, z)
function syncGeom(kind) {
  const rz = kind === 'elec' ? !!S.elec.rz : !!S.mag.rz;
  $(kind === 'elec' ? 'elecGeom' : 'magGeom').value = rz ? 'rz' : '2d';
  $(kind === 'elec' ? 'elecGeomTxt' : 'magGeomTxt').innerHTML = GEOM_TXT[rz ? 'rz' : '2d'];
  const opt = (sel, v, t) => { const o = $(sel).querySelector(`option[value="${v}"]`); if (o) o.textContent = t; };
  if (kind === 'elec') { opt('elecView', 'ex', rz ? 'E_r (field away from the axis)' : 'Ex (field along x)'); opt('elecView', 'ey', rz ? 'E_z (field along the axis)' : 'Ey (field along y)'); }
  else { opt('magView', 'A', rz ? 'flux 2πrA_φ (field lines)' : 'vector potential A (field lines)'); opt('magView', 'bx', rz ? 'B_r (field away from the axis)' : 'Bx (field along x)'); opt('magView', 'by', rz ? 'B_z (field along the axis)' : 'By (field along y)'); }
}
function setGeom(kind, rz) {
  (kind === 'elec' ? S.elec : S.mag).rz = rz;
  if (S.sel && S.sel.side === 0) S.sel = null;
  syncGeom(kind); apply(true);
  flash(rz ? 'Round: the left side is now the axis, and every shape is spun round it.' : '2D slice: every shape now runs on unchanged in and out of the page.');
}
function syncElecControls() { $('elecView').value = S.elec.view; $('medium').value = S.elec.medium; $('smoothEl').checked = S.elec.smooth !== false; syncGeom('elec'); }
$('elecGeom').onchange = () => setGeom('elec', $('elecGeom').value === 'rz');
$('magGeom').onchange = () => setGeom('mag', $('magGeom').value === 'rz');
$('elecView').onchange = () => { S.elec.view = $('elecView').value; elecRange(); dirty3D = true; renderVal(); saveHash(); };
$('medium').onchange = () => { S.elec.medium = $('medium').value; apply(true); };
$('smoothEl').onchange = () => { S.elec.smooth = $('smoothEl').checked; apply(true); };
// magnetism controls
function syncMagControls() { $('magView').value = S.mag.view; $('magMedium').value = S.mag.medium; syncGeom('mag'); }
$('magView').onchange = () => { S.mag.view = $('magView').value; magRange(); dirty3D = true; renderVal(); renderProbes(); saveHash(); };
$('magMedium').onchange = () => { S.mag.medium = $('magMedium').value; apply(true); };
// groundwater controls
$('gwSoil').innerHTML = soilOptions('csand').replace(/<option value="(barrier|lake)"[^<]*<\/option>/g, '');
$('newSoil').innerHTML = soilOptions('gravel');
$('gwDur').innerHTML = DURATIONS.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
$('gwView').onchange = () => { S.gw.view = $('gwView').value; gwRange(); dirty3D = true; renderVal(); renderProbes(); saveHash(); };
$('gwSoil').onchange = () => { S.gw.soil = $('gwSoil').value; S.touched.material = true; apply(true); };
$('gwB').onchange = () => { S.gw.b = Math.max(0.01, +$('gwB').value || 1); apply(true); };
$('gwRch').onchange = () => { S.gw.rch = +$('gwRch').value || 0; apply(true); };
$('gwMode').onchange = () => { S.gw.mode = $('gwMode').value; syncGwControls(); apply(true); };
$('gwDur').onchange = () => { S.gw.tEnd = +$('gwDur').value; gwTr = null; syncGwControls(); apply(true); };
$('gwRun').onclick = () => gwRunTest();
$('gwTime').oninput = () => { S.gw.tk = +$('gwTime').value; gwRange(); syncGwControls(); dirty3D = true; renderVal(); renderProbes(); renderStatus(); };
$('smoothGw').onchange = () => { S.gw.smooth = $('smoothGw').checked; apply(true); };
$('newSoil').onchange = () => { S.gw.newSoil = $('newSoil').value; S.touched.material = true; renderGuide(); };
// deformation controls
const solidChanged = () => { solveSolid(); renderAll(); saveHash(); };
$('solidView').onchange = () => { S.solid.view = $('solidView').value; solidRange(); saveHash(); };
$('plotSel').onchange = () => { S.plot = $('plotSel').value; renderProbes(); };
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
const circPts = (cx, cy, R, n) => Array.from({ length: n }, (_, k) => [cx + R * Math.cos(2 * Math.PI * k / n), cy + R * Math.sin(2 * Math.PI * k / n)]);
const E = (t, a = 0, b = 0, m = [0, 0, 0], c = 0) => ({ t, a, b, c, m: { t: m[0], a: m[1], b: m[2] } });
const Mx = (t, a = 0, b = 0) => E(0, 0, 0, [t, a, b]); // edge with only a mechanical condition
// a round coil's section in round mode: radii r1..r2, heights z1..z2, NI ampere-turns
const coilRZ = (r1, r2, z1, z2, I) => ({ pts: [[r1, z1], [r2, z1], [r2, z2], [r1, z2]], mat: 'copper', T0: 20, I, edges: [E(0), E(0), E(0), E(0)] });
const EXAMPLES = [
  { id: 'plate', phys: 'heat', badge: 'exact', title: 'Copper plate cooling', desc: 'Edges held at 0 °C, starts at 100 °C. Compared with the 2D series solution.',
    make: () => ({ W: 0.1, H: 0.1, shapes: [{ pts: rect(0.1, 0.1), mat: 'copper', T0: 100, edges: [E(1), E(1), E(1), E(1)] }], probes: [{ x: 0.05, y: 0.05 }, { x: 0.025, y: 0.05 }, { x: 0.0125, y: 0.0125 }] }) },
  { id: 'slab', phys: 'heat', badge: 'exact', title: 'Steel slab, faces at 20 °C', desc: 'A hot slab cooled from both faces: the 1D series solution.',
    make: () => ({ W: 0.05, H: 0.0125, shapes: [{ pts: rect(0.05, 0.0125), mat: 'steel', T0: 200, edges: [E(0), E(1, 20), E(0), E(1, 20)] }], probes: [{ x: 0.025, y: 0.006 }, { x: 0.005, y: 0.006 }] }) },
  { id: 'wall', phys: 'heat', badge: 'exact', title: 'Wall quenched in water', desc: 'Aluminium cooled by convection on one face (Biot number ≈ 0.8).',
    make: () => ({ W: 0.1, H: 0.02, shapes: [{ pts: rect(0.1, 0.02), mat: 'aluminium', T0: 300, edges: [E(0), E(3, 2000, 20), E(0), E(0)] }], probes: [{ x: 0.001, y: 0.01 }, { x: 0.099, y: 0.01 }] }) },
  { id: 'semi', phys: 'heat', badge: 'exact', title: 'Wood surface heated', desc: 'Surface suddenly at 100 °C: the erf solution for a semi-infinite solid.',
    make: () => ({ W: 0.02, H: 0.005, shapes: [{ pts: rect(0.02, 0.005), mat: 'wood', T0: 20, edges: [E(0), E(0), E(0), E(1, 100)] }], probes: [{ x: 0.001, y: 0.0025 }, { x: 0.004, y: 0.0025 }] }) },
  { id: 'glow', phys: 'heat', badge: 'ref', title: 'Red-hot copper cooling by radiation', desc: 'A 2 cm copper bar at 800 °C losing heat only by radiation (ε 0.8): compared with the lumped T⁴ cooling law.',
    make: () => ({ W: 0.02, H: 0.02, N: 40, fit: true, shapes: [{ pts: rect(0.02, 0.02), mat: 'copper', T0: 800, edges: [E(4, 0.8, 20), E(4, 0.8, 20), E(4, 0.8, 20), E(4, 0.8, 20)] }], probes: [{ x: 0.01, y: 0.01 }, { x: 0.001, y: 0.001 }] }) },
  { id: 'kwall', phys: 'heat', badge: 'exact', title: 'Furnace wall: k changes with T', desc: 'Stainless steel, 600 °C inside, 20 °C outside. It conducts better hot, so the profile bows: exact by the Kirchhoff transform.',
    make: () => ({ W: 0.05, H: 0.0125, kT: true, shapes: [{ pts: rect(0.05, 0.0125), mat: 'stainless', T0: 20, edges: [E(0), E(1, 20), E(0), E(1, 600)] }], probes: [{ x: 0.025, y: 0.006 }, { x: 0.0125, y: 0.006 }] }) },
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
  { id: 'bimetal', phys: 'solid', badge: 'exact', title: 'Bimetal strip heated', desc: 'Copper bonded to steel, 100 K warmer: copper expands more, so the strip curls, as in a thermostat. Curvature vs Timoshenko\'s bimetal formula.',
    make: () => ({ W: 0.2, H: 0.02, N: 160, solid: { thermal: 'uniform', dT: 100 }, shapes: [{ pts: [[0, 0], [0.2, 0], [0.2, 0.01], [0, 0.01]], mat: 'steel', T0: 20, edges: [Mx(0), Mx(0), Mx(0), Mx(0)] },
      { pts: [[0, 0.01], [0.2, 0.01], [0.2, 0.02], [0, 0.02]], mat: 'copper', T0: 20, edges: [Mx(0), Mx(0), Mx(0), Mx(0)] }], probes: [] }) },
  { id: 'hotstrip', phys: 'solid', badge: 'exact', title: 'Strip heated on one face', desc: 'A free steel strip, 120 °C on top and 20 °C below: the Heat result is passed to Deformation. The hot side grows, so the strip bends, with no stress at all.',
    make: () => ({ W: 0.2, H: 0.02, N: 160, steady: true, solid: { thermal: 'heat', Tref: 20, view: 'disp' }, shapes: [{ pts: rect(0.2, 0.02), mat: 'steel', T0: 20, edges: [E(1, 20), E(0), E(1, 120), E(0)] }], probes: [{ x: 0.1, y: 0.01 }] }) },
  { id: 'cavity', phys: 'flow', badge: 'ref', title: 'Lid-driven cavity', desc: 'A box of air whose lid slides at Re = 100: one big eddy. Compared with the Ghia et al. benchmark.',
    make: () => ({ W: 0.1, H: 0.1, shapes: [], probes: [{ x: 0.05, y: 0.05 }, { x: 0.05, y: 0.09 }], flow: { sides: [{ t: 0, a: 0 }, { t: 0, a: 0 }, { t: 0, a: 0 }, { t: 3, a: 100 * FLUIDS.air.nu / 0.1 }] } }) },
  { id: 'channel', phys: 'flow', badge: 'exact', title: 'Flow into a channel', desc: 'Uniform inflow between two walls develops the parabolic Poiseuille profile, compared with the exact solution.',
    make: () => ({ W: 0.2, H: 0.02, N: 160, shapes: [], probes: [{ x: 0.18, y: 0.01 }, { x: 0.01, y: 0.01 }], flow: { sides: [{ t: 1, a: 20 * FLUIDS.air.nu / 0.02 }, { t: 2, a: 0 }, { t: 0, a: 0 }, { t: 0, a: 0 }] } }) },
  { id: 'cylinder', phys: 'flow', badge: 'ref', title: 'Vortex street', desc: 'Air past a cylinder at Re = 100 sheds vortices alternately: the shedding frequency vs experiments (Strouhal number).',
    make: () => { const D = 0.01, cx = 0.05, cy = 0.0503, pts = Array.from({ length: 48 }, (_, k) => [cx + D / 2 * Math.cos(2 * Math.PI * k / 48), cy + D / 2 * Math.sin(2 * Math.PI * k / 48)]);
      return { W: 0.2, H: 0.1, N: 120, shapes: [{ pts, mat: 'aluminium', T0: 20, edges: pts.map(() => E(0)) }], probes: [{ x: 0.07, y: 0.05 }], flow: { sides: [{ t: 1, a: 100 * FLUIDS.air.nu / D }, { t: 2, a: 0 }, { t: 4, a: 0 }, { t: 4, a: 0 }] } }; } },
  { id: 'turek', phys: 'flow', badge: 'ref', title: 'Cylinder in a channel', desc: 'The Schäfer–Turek benchmark (2D-2): a cylinder slightly below the middle of a channel, developed inflow at Re = 100. Its vortex shedding frequency vs the benchmark range, St = 0.295–0.305.',
    make: () => { const D = 0.1, cx = 0.2, cy = 0.2, pts = Array.from({ length: 64 }, (_, k) => [cx + D / 2 * Math.cos(2 * Math.PI * k / 64), cy + D / 2 * Math.sin(2 * Math.PI * k / 64)]);
      return { W: 2.2, H: 0.41, N: 220, shapes: [{ pts, mat: 'aluminium', T0: 20, edges: pts.map(() => E(0)) }], probes: [{ x: 0.4, y: 0.2 }], flow: { view: 'vort', sides: [{ t: 1, a: 100 * FLUIDS.air.nu / D, T: 20, prof: true }, { t: 2, a: 0 }, { t: 0, a: 0 }, { t: 0, a: 0 }] } }; } },
  { id: 'turek1', phys: 'flow', badge: 'ref', title: 'Drag on a cylinder (steady)', desc: 'The Schäfer–Turek benchmark 2D-1: the same channel and cylinder at Re = 20, where the flow settles. Its drag and lift coefficients vs the benchmark, c_D = 5.57–5.59.',
    make: () => { const D = 0.1, cx = 0.2, cy = 0.2, pts = Array.from({ length: 64 }, (_, k) => [cx + D / 2 * Math.cos(2 * Math.PI * k / 64), cy + D / 2 * Math.sin(2 * Math.PI * k / 64)]);
      return { W: 2.2, H: 0.41, N: 220, shapes: [{ pts, mat: 'aluminium', T0: 20, edges: pts.map(() => E(0)) }], probes: [{ x: 0.15, y: 0.2 }, { x: 0.25, y: 0.2 }], flow: { view: 'p', sides: [{ t: 1, a: 20 * FLUIDS.air.nu / D, T: 20, prof: true }, { t: 2, a: 0 }, { t: 0, a: 0 }, { t: 0, a: 0 }] } }; } },
  { id: 'heatchannel', phys: 'flow', badge: 'exact', title: 'Heated channel', desc: 'Cool air enters between two hot walls and warms up. Once developed, the heat transfer matches the exact Nusselt number 7.54.',
    make: () => { const H = 0.02, U = 50 * FLUIDS.air.nu / H;
      return { W: 0.3, H, N: 240, shapes: [], probes: [{ x: 0.2, y: 0.01 }, { x: 0.05, y: 0.01 }], flow: { view: 'temp', heat: true, sides: [{ t: 1, a: U, T: 20 }, { t: 2, a: 0 }, { t: 0, a: 0, T: 60 }, { t: 0, a: 0, T: 60 }] } }; } },
  { id: 'heatbox', phys: 'flow', badge: 'ref', title: 'Warm air rises', desc: 'A 5 cm box of air, one side about 4 °C above 20 °C and the other about 4 °C below: warm air rises, cool air sinks (natural convection at Ra = 10⁵). Heat transfer vs the de Vahl Davis benchmark.',
    make: () => { const H = 0.05, Tm = 20, dT = 1e5 * FLUIDS.air.nu * FLUIDS.air.alpha / (GRAV * betaOf(FLUIDS.air, Tm) * H ** 3);
      return { W: H, H, N: 60, shapes: [], probes: [{ x: 0.005, y: 0.025 }, { x: 0.025, y: 0.025 }], flow: { view: 'temp', heat: true, buoy: true, sides: [{ t: 0, a: 0, T: Tm + dT / 2 }, { t: 0, a: 0, T: Tm - dT / 2 }, { t: 0, a: 0 }, { t: 0, a: 0 }] } }; } },
  { id: 'hotplate', phys: 'flow', badge: 'exact', title: 'Hot plate in still air', desc: 'A 10 cm plate at 40 °C stands in 20 °C air, open above, below and to the side: air is drawn in, warms and rises in a thin boundary layer. Local heat transfer vs the similarity solution.',
    make: () => ({ W: 0.05, H: 0.1, N: 60, shapes: [], probes: [{ x: 0.002, y: 0.08 }, { x: 0.02, y: 0.05 }], flow: { view: 'temp', heat: true, buoy: true, sides: [{ t: 0, a: 0, T: 40 }, { t: 2, a: 0, T: 20 }, { t: 2, a: 0, T: 20 }, { t: 2, a: 0, T: 20 }] } }) },
  { id: 'glazing', phys: 'flow', badge: 'exact', title: 'Double glazing', desc: 'Two 4 mm glass panes with a 12 mm air gap between a 20 °C room and 0 °C outside. Heat conducts through glass and still air in series: the temperature profile and the heat loss vs the exact solution.',
    make: () => { const R = (x0, x1) => ({ pts: [[x0, 0], [x1, 0], [x1, 0.01], [x0, 0.01]], mat: 'glass', T0: 10, cond: true, edges: [E(0), E(0), E(0), E(0)] });
      return { W: 0.02, H: 0.01, N: 40, shapes: [R(0, 0.004), R(0.016, 0.02)], probes: [{ x: 0.01, y: 0.005 }], flow: { view: 'temp', heat: true, buoy: false, sides: [{ t: 0, a: 0, T: 20 }, { t: 0, a: 0, T: 0 }, { t: 0, a: 0, T: null }, { t: 0, a: 0, T: null }] } }; } },
  { id: 'chip', phys: 'flow', badge: 'exact', title: 'Cooling a warm chip', desc: 'A 10 × 5 mm aluminium block on the floor of a duct releases 3 W per metre; a 10 cm/s air stream carries it away. Heat conducts through the block into the air: the energy balance and the block temperature.',
    make: () => ({ W: 0.1, H: 0.03, N: 80, shapes: [{ pts: [[0.02, 0], [0.03, 0], [0.03, 0.005], [0.02, 0.005]], mat: 'aluminium', T0: 20, cond: true, q: 3 / (0.01 * 0.005), edges: [E(0), E(0), E(0), E(0)] }],
      probes: [{ x: 0.025, y: 0.006 }, { x: 0.06, y: 0.004 }], flow: { view: 'temp', heat: true, sides: [{ t: 1, a: 0.1, T: 20 }, { t: 2, a: 0, T: 20 }, { t: 0, a: 0, T: null }, { t: 4, a: 0 }] } }) },
  { id: 'freepipe', phys: 'flow', badge: 'ref', title: 'Hot pipe in still air', desc: 'A 1 cm pipe at 40 °C in 20 °C air, open on every side: a warm plume rises from it. Heat loss vs the Churchill–Chu correlation (information: correlations scatter ±10–20%).',
    make: () => { const D = 0.01, cx = 0.03, cy = 0.03, pts = Array.from({ length: 48 }, (_, k) => [cx + D / 2 * Math.cos(2 * Math.PI * k / 48), cy + D / 2 * Math.sin(2 * Math.PI * k / 48)]);
      return { W: 0.06, H: 0.1, N: 60, shapes: [{ pts, mat: 'copper', T0: 40, edges: pts.map(() => E(0)) }], probes: [{ x: 0.03, y: 0.06 }], flow: { view: 'temp', heat: true, buoy: true, sides: [{ t: 2, a: 0, T: 20 }, { t: 2, a: 0, T: 20 }, { t: 2, a: 0, T: 20 }, { t: 2, a: 0, T: 20 }] } }; } },
  { id: 'hotpipe', phys: 'flow', badge: null, title: 'Cooling a hot pipe', desc: 'A pipe at 80 °C in a 20 °C air stream (Re = 100): the wake carries the heat away in pulses. Heat loss vs the Churchill–Bernstein correlation.',
    make: () => { const D = 0.01, cx = 0.05, cy = 0.0503, pts = Array.from({ length: 48 }, (_, k) => [cx + D / 2 * Math.cos(2 * Math.PI * k / 48), cy + D / 2 * Math.sin(2 * Math.PI * k / 48)]);
      return { W: 0.2, H: 0.1, N: 120, shapes: [{ pts, mat: 'copper', T0: 80, edges: pts.map(() => E(0)) }], probes: [{ x: 0.08, y: 0.05 }], flow: { view: 'temp', heat: true, sides: [{ t: 1, a: 100 * FLUIDS.air.nu / D, T: 20 }, { t: 2, a: 0 }, { t: 4, a: 0 }, { t: 4, a: 0 }] } }; } },
  { id: 'wing', phys: 'flow', badge: null, title: 'Wing section', desc: 'A NACA 0012 profile at 8° in a slow air stream (Re ≈ 300): watch the flow turn and the pressure differ above and below.',
    make: () => {
      const c = 0.08, a = -8 * Math.PI / 180, x0 = 0.06, y0 = 0.05, up = [], lo = [];
      for (let k = 0; k <= 24; k++) { const x = (1 - Math.cos(Math.PI * k / 24)) / 2, t = 0.6 * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4); up.push([x, t]); lo.push([x, -t]); }
      const raw = [...lo, ...up.reverse().slice(1, -1)].map(([x, y]) => [x - 0.25, y]);
      const pts = raw.map(([x, y]) => [x0 + c * (x * Math.cos(a) - y * Math.sin(a)), y0 + c * (x * Math.sin(a) + y * Math.cos(a))]);
      return { W: 0.3, H: 0.1, N: 160, shapes: [{ pts, mat: 'aluminium', T0: 20, edges: pts.map(() => E(0)) }], probes: [{ x: 0.06, y: 0.065 }, { x: 0.06, y: 0.035 }], flow: { view: 'p', sides: [{ t: 1, a: 0.06 }, { t: 2, a: 0 }, { t: 4, a: 0 }, { t: 4, a: 0 }] } };
    } },
  { id: 'pchannel', phys: 'flow', badge: 'exact', title: 'Channel driven by a pressure drop', desc: 'Air between two plates that repeats left to right, pushed by a small pressure drop: it starts from rest and settles into the Poiseuille parabola, exact at every moment.',
    make: () => ({ W: 0.04, H: 0.01, N: 80, shapes: [], probes: [{ x: 0.02, y: 0.005 }], flow: { view: 'u', sides: [{ t: 5, a: +(FLUIDS.air.rho * 0.04 * 8 * FLUIDS.air.nu * (100 * FLUIDS.air.nu / 0.01) / 1e-4).toPrecision(3) },
      { t: 5, a: +(FLUIDS.air.rho * 0.04 * 8 * FLUIDS.air.nu * (100 * FLUIDS.air.nu / 0.01) / 1e-4).toPrecision(3) }, { t: 0, a: 0 }, { t: 0, a: 0 }] } }) },
  { id: 'couette', phys: 'flow', badge: 'exact', title: 'Moving plate (Couette flow)', desc: 'A plate slides over still air between two walls. Once settled, the exact velocity profile is a straight line.',
    make: () => ({ W: 0.004, H: 0.001, N: 40, shapes: [], probes: [{ x: 0.002, y: 0.0005 }], flow: { view: 'u', sides: [{ t: 5, a: 0 }, { t: 5, a: 0 }, { t: 0, a: 0 }, { t: 3, a: 0.01 }] } }) },
  { id: 'taylorgreen', phys: 'flow', badge: 'exact', title: 'Taylor–Green vortices', desc: 'A box of air that repeats forever (all sides periodic), started as a grid of eddies. Viscosity decays them exactly as the Navier–Stokes solution says.',
    make: () => ({ W: 0.1, H: 0.1, N: 40, shapes: [], probes: [{ x: 0.025, y: 0.05 }], flow: { view: 'vort', init: 'tg', tgA: +(100 * FLUIDS.air.nu / 0.1).toPrecision(3), sides: [{ t: 5, a: 0 }, { t: 5, a: 0 }, { t: 5, a: 0 }, { t: 5, a: 0 }] } }) },
  { id: 'plates', phys: 'elec', badge: 'exact', title: 'Parallel-plate capacitor with glass', desc: 'Plates 1 cm apart at 0 and 100 V, the lower 4 mm filled with glass: the field jumps 7× across the interface. Potential and capacitance vs the exact layered solution.',
    make: () => ({ W: 0.02, H: 0.01, N: 80, shapes: [{ pts: rect(0.02, 0.004), mat: 'glass', T0: 20, edges: [E(0), E(0), E(0), E(0)] }], probes: [{ x: 0.01, y: 0.002 }, { x: 0.01, y: 0.007 }], elec: { view: 'phi', sides: [{ t: 0, a: 0 }, { t: 0, a: 0 }, { t: 1, a: 0 }, { t: 1, a: 100 }] } }) },
  { id: 'coax', phys: 'elec', badge: 'exact', title: 'Coaxial cable', desc: 'A copper core at 100 V inside a grounded copper sheath, insulated with borosilicate glass: capacitance per metre and the logarithmic potential vs the exact solution.',
    make: () => { const c = 0.025, circ = (R, n) => Array.from({ length: n }, (_, k) => [c + R * Math.cos(2 * Math.PI * k / n), c + R * Math.sin(2 * Math.PI * k / n)]), sh = (pts, mat, V) => ({ pts, mat, T0: 20, V, edges: pts.map(() => E(0)) });
      return { W: 0.05, H: 0.05, N: 80, shapes: [sh(rect(0.05, 0.05), 'copper', 0), sh(circ(0.02, 240), 'pyrex', 0), sh(circ(0.005, 120), 'copper', 100)], probes: [{ x: 0.035, y: 0.025 }], elec: { view: 'phi' } }; } },
  { id: 'sphere', phys: 'elec', badge: 'exact', title: 'Charged sphere (round)', desc: 'A copper sphere at 100 V inside a grounded copper shell, glass between, in round (axisymmetric) mode: the half-plane through the axis is solved and spun round it. Capacitance 4πε·ab/(b − a) and the 1/r potential vs the exact solution.',
    make: () => { const half = (R, n) => Array.from({ length: n + 1 }, (_, k) => { const t = -Math.PI / 2 + Math.PI * k / n; return [Math.max(0, R * Math.cos(t)), 0.05 + R * Math.sin(t)]; }), sh = (pts, mat, V) => ({ pts, mat, T0: 20, V, edges: pts.map(() => E(0)) });
      return { W: 0.05, H: 0.1, N: 100, shapes: [sh(rect(0.05, 0.1), 'copper', 0), sh(half(0.04, 480), 'pyrex', 0), sh(half(0.01, 240), 'copper', 100)], probes: [{ x: 0.02, y: 0.05 }, { x: 0.001, y: 0.07 }], elec: { view: 'phi', rz: true } }; } },
  { id: 'floatplate', phys: 'elec', badge: 'exact', title: 'Floating plate between electrodes', desc: 'An isolated copper plate, uncharged, between plates at 0 and 100 V: it takes the potential the field had there (37.5 V), and the field outside it is unchanged. Give it a charge in the Inspector and watch it rise. Exact vs a chain of capacitors.',
    make: () => ({ W: 0.02, H: 0.01, N: 80, shapes: [{ pts: [[0, 0.003], [0.02, 0.003], [0.02, 0.005], [0, 0.005]], mat: 'copper', T0: 20, fl: true, Qf: 0, edges: [E(0), E(0), E(0), E(0)] }], probes: [{ x: 0.01, y: 0.0015 }, { x: 0.01, y: 0.007 }], elec: { view: 'phi', sides: [{ t: 0, a: 0 }, { t: 0, a: 0 }, { t: 1, a: 0 }, { t: 1, a: 100 }] } }) },
  { id: 'floatsphere', phys: 'elec', badge: 'exact', title: 'Charged floating sphere (round)', desc: 'An isolated copper sphere carrying 0.1 nC inside a grounded shell, glass between, in round mode: its potential is not set but found, V = Q/C, vs the exact 4πε·ab/(b − a).',
    make: () => { const half = (R, n) => Array.from({ length: n + 1 }, (_, k) => { const t = -Math.PI / 2 + Math.PI * k / n; return [Math.max(0, R * Math.cos(t)), 0.05 + R * Math.sin(t)]; }), sh = (pts, mat, V) => ({ pts, mat, T0: 20, V, edges: pts.map(() => E(0)) });
      return { W: 0.05, H: 0.1, N: 100, shapes: [sh(rect(0.05, 0.1), 'copper', 0), sh(half(0.04, 480), 'pyrex', 0), { ...sh(half(0.01, 240), 'copper', 0), fl: true, Qf: 1e-10 }], probes: [{ x: 0.02, y: 0.05 }], elec: { view: 'phi', rz: true } }; } },
  { id: 'microstrip', phys: 'elec', badge: null, title: 'Microstrip line', desc: 'A copper strip on an alumina circuit board over a ground plane: the field crowds under the strip and at its corners. No exact answer: estimate the grid error of its capacitance.',
    make: () => ({ W: 0.03, H: 0.015, N: 120, shapes: [{ pts: rect(0.03, 0.003), mat: 'alumina', T0: 20, edges: [E(0), E(0), E(0), E(0)] }, { pts: [[0.0135, 0.003], [0.0165, 0.003], [0.0165, 0.0035], [0.0135, 0.0035]], mat: 'copper', T0: 20, V: 1, edges: [E(0), E(0), E(0), E(0)] }],
      probes: [{ x: 0.015, y: 0.0015 }, { x: 0.015, y: 0.006 }], elec: { view: 'emag', sides: [{ t: 0, a: 0 }, { t: 0, a: 0 }, { t: 1, a: 0 }, { t: 0, a: 0 }] } }) },
  { id: 'solenoid', phys: 'mag', badge: 'exact', title: 'Flat solenoid with a steel core', desc: 'Two copper current sheets, 20 A out of the page and back, with a steel band between them: B = μ₀μ_r·nI inside, nothing outside, exactly (Ampère in one dimension).',
    make: () => { const band = (x0, x1, mat, I) => ({ pts: [[x0, 0], [x1, 0], [x1, 0.01], [x0, 0.01]], mat, T0: 20, I, edges: [E(0), E(0), E(0), E(0)] });
      return { W: 0.04, H: 0.01, N: 160, shapes: [band(0.008, 0.01, 'copper', 20), band(0.01, 0.03, 'steel', 0), band(0.03, 0.032, 'copper', -20)], probes: [{ x: 0.02, y: 0.005 }, { x: 0.004, y: 0.005 }],
        mag: { view: 'by', sides: [{ t: 0, a: 0 }, { t: 1, a: 0 }, { t: 1, a: 0 }, { t: 1, a: 0 }] } }; } },
  { id: 'wire', phys: 'mag', badge: 'exact', title: 'Long straight wire', desc: 'A copper wire carrying 10 A out of the page: field lines are circles and B = μ₀I/(2πr), by Ampère\'s law on a circle round it.',
    make: () => ({ W: 0.1, H: 0.1, N: 120, shapes: [{ pts: circPts(0.05, 0.05, 0.005, 120), mat: 'copper', T0: 20, I: 10, edges: Array.from({ length: 120 }, () => E(0)) }], probes: [{ x: 0.0625, y: 0.05 }, { x: 0.05, y: 0.065 }], mag: { view: 'bmag' } }) },
  { id: 'mcoax', phys: 'mag', badge: 'exact', title: 'Coaxial cable: field and inductance', desc: '10 A out along the copper core and back along the sheath: B = μ₀I/(2πr) in the gap, zero outside, and the inductance per metre from the stored energy vs the exact formula.',
    make: () => { const c = 0.02, sh = (R, mat, I) => ({ pts: circPts(c, c, R, 180), mat, T0: 20, I, edges: Array.from({ length: 180 }, () => E(0)) });
      return { W: 0.04, H: 0.04, N: 120, shapes: [sh(0.015, 'copper', -10), sh(0.012, 'air', 0), sh(0.004, 'copper', 10)], probes: [{ x: 0.028, y: 0.02 }, { x: 0.02, y: 0.02 }], mag: { view: 'bmag' } }; } },
  { id: 'shield', phys: 'mag', badge: 'exact', title: 'Magnetic shield', desc: 'A steel tube (μ_r 100) across a uniform 10 mT field: the steel carries the flux round the hole, leaving a field inside about 13× weaker, vs the exact formula.',
    make: () => { const sh = (R, mat) => ({ pts: circPts(0.05, 0.05, R, 180), mat, T0: 20, edges: Array.from({ length: 180 }, () => E(0)) });
      return { W: 0.1, H: 0.1, N: 150, shapes: [sh(0.01, 'steel'), sh(0.007, 'air')], probes: [{ x: 0.05, y: 0.05 }, { x: 0.05, y: 0.08 }], mag: { view: 'bmag', sides: [{ t: 2, a: 0.01 }, { t: 2, a: 0.01 }, { t: 1, a: 0 }, { t: 1, a: 0 }] } }; } },
  { id: 'magnet', phys: 'mag', badge: 'exact', title: 'Round permanent magnet', desc: 'A long NdFeB rod magnetised upwards: uniform inside at B_r/(μ_r + 1), with H pointing back against it, and a dipole field outside.',
    make: () => ({ W: 0.1, H: 0.1, N: 120, shapes: [{ pts: circPts(0.05, 0.05, 0.01, 120), mat: 'ndfeb', T0: 20, md: 90, edges: Array.from({ length: 120 }, () => E(0)) }], probes: [{ x: 0.05, y: 0.05 }, { x: 0.05, y: 0.07 }],
      mag: { view: 'bmag', sides: [{ t: 1, a: 0 }, { t: 1, a: 0 }, { t: 0, a: 0 }, { t: 0, a: 0 }] } }) },
  { id: 'loop', phys: 'mag', badge: 'exact', title: 'Round current loop (round)', desc: 'A ring coil of 1000 ampere-turns, radius 5 cm, in round (axisymmetric) mode: the field on its axis vs the exact loop formula integrated over the coil\'s section.',
    make: () => ({ W: 0.4, H: 0.8, N: 160, shapes: [coilRZ(0.045, 0.055, 0.395, 0.405, 1000)], probes: [{ x: 0.001, y: 0.4 }, { x: 0.001, y: 0.45 }], mag: { view: 'bmag', rz: true } }) },
  { id: 'helmholtz', phys: 'mag', badge: 'exact', title: 'Helmholtz pair (round)', desc: 'Two equal coils of 500 ampere-turns, radius 5 cm, one radius apart: the flattest field two coils can make in the middle, (4/5)^{3/2}·μ₀NI/R. On-axis field vs the exact formula.',
    make: () => ({ W: 0.4, H: 0.8, N: 160, shapes: [coilRZ(0.0475, 0.0525, 0.3725, 0.3775, 500), coilRZ(0.0475, 0.0525, 0.4225, 0.4275, 500)], probes: [{ x: 0.001, y: 0.4 }, { x: 0.001, y: 0.42 }], mag: { view: 'by', rz: true } }) },
  { id: 'rsolenoid', phys: 'mag', badge: 'exact', title: 'Finite solenoid (round)', desc: 'A 10 cm long solenoid of radius 2 cm, 2000 ampere-turns: nearly μ₀nI in the middle, falling to about half at the ends. On-axis field vs the exact finite-solenoid formula.',
    make: () => ({ W: 0.2, H: 0.4, N: 200, shapes: [coilRZ(0.02, 0.022, 0.15, 0.25, 2000)], probes: [{ x: 0.001, y: 0.2 }, { x: 0.001, y: 0.25 }], mag: { view: 'by', rz: true } }) },
  { id: 'gapmagnet', phys: 'mag', badge: null, title: 'Electromagnet with an air gap', desc: 'An iron C-core driven by a 500-turn-equivalent coil, with a 6 mm gap: nearly all the H sits in the gap (B ≈ μ₀NI/g), and the field bulges out at its edges (fringing). No exact answer: estimate the grid error.',
    make: () => { const r = (x0, y0, x1, y1, mat, I = 0) => ({ pts: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], mat, T0: 20, I, edges: [E(0), E(0), E(0), E(0)] });
      return { W: 0.12, H: 0.1, N: 120, shapes: [r(0.02, 0.02, 0.1, 0.08, 'iron'), r(0.04, 0.04, 0.08, 0.06, 'air'), r(0.08, 0.047, 0.1, 0.053, 'air'), r(0.042, 0.042, 0.05, 0.058, 'copper', 500), r(0.008, 0.042, 0.016, 0.058, 'copper', -500)],
        probes: [{ x: 0.09, y: 0.05 }, { x: 0.03, y: 0.05 }], mag: { view: 'bmag' } }; } },
  { id: 'thiem', phys: 'gw', badge: 'exact', title: 'Well on an island (Thiem)', desc: 'A well pumps 10 L/s from a round island of coarse sand in a lake: the steady cone of depression against Thiem\'s logarithm, and the water level in the bore through Peaceman\'s radius.',
    make: () => { const c = 500, circ = (R, n) => Array.from({ length: n }, (_, k) => [c + R * Math.cos(2 * Math.PI * k / n), c + R * Math.sin(2 * Math.PI * k / n)]), sh = (pts, mat, x) => ({ pts, mat, T0: 20, edges: pts.map(() => E(0)), ...x });
      return { W: 1000, H: 1000, N: 80, shapes: [sh(rect(1000, 1000), 'water', { soil: 'lake', hd: 20 }), sh(circ(450, 240), 'concrete', { soil: 'csand' })], probes: [{ x: 600, y: 500 }, { x: 800, y: 500 }],
        gw: { view: 'draw', soil: 'csand', b: 20, sides: [0, 1, 2, 3].map(() => ({ t: 1, a: 20 })), wells: [{ x: 500, y: 500, Q: 10, rw: 0.15 }] } }; } },
  { id: 'theis', phys: 'gw', badge: 'exact', title: 'Pumping test (Theis)', desc: 'A well switched on in a sand aquifer at rest: the drawdown spreads out over six hours. Drawdown against time at two observation wells vs the Theis solution, while the box sides are still too far to matter.',
    make: () => ({ W: 3000, H: 3000, N: 120, shapes: [], probes: [{ x: 1600, y: 1500 }, { x: 1800, y: 1500 }],
      gw: { view: 'draw', soil: 'csand', b: 10, mode: 'pump', tEnd: 6 * 3600, sides: [0, 1, 2, 3].map(() => ({ t: 1, a: 10 })), wells: [{ x: 1500, y: 1500, Q: 5, rw: 0.15 }] } }) },
  { id: 'gwlayers', phys: 'gw', badge: 'exact', title: 'Soil layers between two rivers', desc: 'Groundwater flows from a river at 12 m to one at 8 m through coarse sand, a band of fine sand and gravel: the head drops most in the fine sand (Darcy in series), exactly.',
    make: () => ({ W: 1000, H: 200, N: 80, shapes: [{ pts: [[400, 0], [550, 0], [550, 200], [400, 200]], mat: 'concrete', T0: 20, soil: 'fsand', edges: [E(0), E(0), E(0), E(0)] }, { pts: [[550, 0], [1000, 0], [1000, 200], [550, 200]], mat: 'concrete', T0: 20, soil: 'gravel', edges: [E(0), E(0), E(0), E(0)] }],
      probes: [{ x: 475, y: 100 }], gw: { view: 'head', soil: 'csand', b: 20, sides: [{ t: 1, a: 12 }, { t: 1, a: 8 }, { t: 0, a: 0 }, { t: 0, a: 0 }] } }) },
  { id: 'mound', phys: 'gw', badge: 'exact', title: 'Groundwater mound from rain', desc: 'Rain soaking into fine sand between two rivers (300 mm a year) piles the water table into a mound: the parabola of Dupuit, and all the recharge draining to the rivers.',
    make: () => ({ W: 1000, H: 200, N: 80, shapes: [], probes: [{ x: 500, y: 100 }], gw: { view: 'head', soil: 'fsand', b: 20, rch: 300, sides: [{ t: 1, a: 10 }, { t: 1, a: 10 }, { t: 0, a: 0 }, { t: 0, a: 0 }] } }) },
  { id: 'riverwell', phys: 'gw', badge: null, title: 'Well beside a river', desc: 'A well pumps 15 L/s from gravel next to a river, with regional groundwater arriving from the right and a clay lens in between: how much of the water is pulled out of the river? No exact answer: estimate the grid error.',
    make: () => ({ W: 1000, H: 800, N: 100, shapes: [{ pts: [[0, 0], [60, 0], [60, 800], [0, 800]], mat: 'water', T0: 20, soil: 'lake', hd: 10, edges: [E(0), E(0), E(0), E(0)] },
      { pts: [[420, 250], [560, 300], [600, 430], [470, 470], [400, 360]], mat: 'concrete', T0: 20, soil: 'clay', edges: [E(0), E(0), E(0), E(0), E(0)] }],
      probes: [{ x: 150, y: 400 }, { x: 700, y: 400 }], gw: { view: 'head', soil: 'gravel', b: 15, sides: [{ t: 1, a: 10 }, { t: 2, a: 1e-5 }, { t: 0, a: 0 }, { t: 0, a: 0 }], wells: [{ x: 250, y: 400, Q: 15, rw: 0.2 }] } }) },
  { id: 'step', phys: 'flow', badge: null, title: 'Backward-facing step', desc: 'Flow over a sudden step separates and forms a recirculation bubble behind it; its length grows with Re.',
    make: () => ({ W: 0.3, H: 0.04, N: 240, shapes: [{ pts: [[0, 0], [0.05, 0], [0.05, 0.02], [0, 0.02]], mat: 'steel', T0: 20, edges: [E(0), E(0), E(0), E(0)] }], probes: [{ x: 0.08, y: 0.005 }], flow: { view: 'u', sides: [{ t: 1, a: 0.03 }, { t: 2, a: 0 }, { t: 0, a: 0 }, { t: 0, a: 0 }] } }) },
];
function preset(id) {
  if (window.WSCircuit && WSCircuit.EXAMPLES.some(e => e.id === id)) { setCirc(true); WSCircuit.preset(id); saveHash(); return; }
  if (window.WSCoupled && WSCoupled.EXAMPLES.some(e => e.id === id)) { setCpl(true); WSCoupled.preset(id); saveHash(); return; }
  if (circMode) setCirc(false);
  if (cplMode) setCpl(false);
  const ex = EXAMPLES.find(e => e.id === id) || (id === 'blank' ? { id, phys: S.physics, make: () => ({ W: 0.1, H: 0.1, shapes: [], probes: [] }) } : null);
  if (!ex) return;
  const p = ex.make();
  p.shapes.forEach(s => { s.q = s.q || 0; });
  Object.assign(S, { W: p.W, H: p.H, N: p.N || 80, shapes: p.shapes, probes: p.probes, lines: p.lines || [], plot: p.plot || 'time', sel: null, draft: null, running: false, preset: id, brush: null, physics: ex.phys });
  S.solid = { view: 'vm', scale: 0.5, plane: 'stress', gravity: false, thermal: 'none', dT: 100, Tref: 20, ...(p.solid || {}) };
  S.flow = { ...defaultFlow(), ...(p.flow || {}) };
  S.elec = { ...defaultElec(), ...(p.elec || {}) };
  S.mag = { ...defaultMag(), ...(p.mag || {}) };
  if (ex.phys === 'mag') { S.iso = true; $('isoChk').checked = true; } // the field lines are the picture
  S.gw = { ...defaultGw(), ...(p.gw || {}) }; gwTr = null;
  S.touched = { material: id !== 'blank', edges: id !== 'blank', fluid: id !== 'blank' };
  S.fit = !!p.fit; $('fitRange').checked = S.fit;
  S.kT = !!p.kT; $('ktChk').checked = S.kT;
  flowFF = false;
  syncRes(); setPlay(); setTabs(); layout(); syncSolidControls(); syncFlowControls(); syncElecControls(); syncMagControls(); syncGwControls();
  cv.classList.remove('brush');
  apply(false);
  if (p.steady) { W.ws_sim_steady(sim); field = readField(sim, cur); steadied = true; updateRange(); solveSolid(); renderAll(); }
  autoSpeed(id);
}
function autoSpeed(name) {
  if (name === 'taylorgreen') { setSpeed(1); return; }
  if (name === 'pchannel') { setSpeed(0.1); return; } // start-up time scale H²/(π²ν) ≈ 0.6 s // the eddies decay by e every ~8 s
  if (S.physics === 'flow') { setSpeed(Math.max(1e-3, +(S.W / driverSpeed() / 3).toPrecision(1))); return; }
  if (!S.shapes.length) { setSpeed(10); return; }
  if (name === 'glow') { setSpeed(10); return; }
  const a = alphaOf(S.shapes[0].mat);
  const L = { semi: S.W / 4, sink: 0.2, slab: S.W, kwall: S.W, wall: S.W, insert: S.W }[name] || Math.min(S.W, S.H);
  setSpeed(Math.max(0.01, +(L * L / a / 40).toPrecision(1)));
}
function openExamples() {
  const card = e => `<button class="ex" data-ex="${e.id}"><b>${e.title}</b><span class="small muted">${e.desc}</span>
    <span class="tags"><span class="tag ${e.phys}">${physName(e.phys)}</span>${e.badge ? `<span class="badge ${e.badge === 'exact' ? 'ok' : 'ref'}">${e.badge === 'exact' ? 'exact solution' : e.phys === 'flow' ? 'reference data' : 'reference formula'}</span>` : `<span class="tag">${e.phys === 'circ' ? 'step-error estimate' : e.phys === 'cpl' ? 'energy balance' : 'explore'}</span>`}</span></button>`;
  const cex = window.WSCircuit ? WSCircuit.EXAMPLES.map(e => ({ ...e, phys: 'circ' })) : [];
  const kex = window.WSCoupled ? WSCoupled.EXAMPLES.map(e => ({ ...e, phys: 'cpl' })) : [];
  $('exGrid').innerHTML = EXAMPLES.map(card).join('') + cex.map(card).join('') + kex.map(card).join('') + `<button class="ex" data-ex="blank"><b>Empty canvas</b><span class="small muted">Draw your own part.</span></button>`;
  $('exGrid').querySelectorAll('[data-ex]').forEach(b => b.onclick = () => { $('exDlg').close(); preset(b.dataset.ex); });
  if (!$('exDlg').open) $('exDlg').showModal();
}
$('exBtn').onclick = openExamples; $('emptyEx').onclick = openExamples; $('emptyRect').onclick = () => setTool('rect');
$('exClose').onclick = () => $('exDlg').close();

// ---------------------------------------------------------------- share link
// the whole setup as plain data (share links and undo)
// the grid menu: add the current size when an example or a link uses one that isn't listed (e.g. 220 or 110)
function syncRes() {
  const r = $('res');
  if (![...r.options].some(o => o.value === String(S.N))) { const o = new Option(String(S.N), String(S.N)), after = [...r.options].find(x => +x.value > S.N); r.add(o, after || null); }
  r.value = String(S.N);
}
function stateObj() {
  if (circMode) return { v: 3, ph: 'circ', circ: WSCircuit.state() };
  if (cplMode) return { v: 3, ph: 'cpl', cpl: WSCoupled.state() };
  return JSON.parse(JSON.stringify({ v: 3, ph: S.physics, W: S.W, H: S.H, N: S.N, sp: S.speed, so: S.solid, ov: [S.iso ? 1 : 0, S.hflux ? 1 : 0], kT: S.kT ? 1 : 0, fl: S.flow, el: S.elec, mg: S.mag, gw: S.gw,
    sh: S.shapes.map(s => ({ p: s.pts.map(q => q.map(v => +v.toPrecision(6))), m: s.mat, T: s.T0, q: s.q || 0, c: s.cond ? 1 : 0, ...(s.V ? { V: s.V } : {}), ...(s.fl ? { fl: 1, Qf: s.Qf || 0 } : {}), ...(s.rq ? { r: s.rq } : {}), ...(s.I ? { I: s.I } : {}), ...(s.md != null && s.md !== 90 ? { md: s.md } : {}),
      ...(s.soil ? { g: s.soil } : {}), ...(s.hd != null ? { hd: s.hd } : {}), ...(s.rc != null ? { rc: s.rc } : {}), e: s.edges.map(e => e.c ? [e.t, e.a, e.b, e.m.t, e.m.a, e.m.b, e.c] : [e.t, e.a, e.b, e.m.t, e.m.a, e.m.b]) })), pr: S.probes.map(p => [p.x, p.y]), ln: (S.lines || []).map(l => [...l.a, ...l.b].map(v => +v.toPrecision(6))) }));
}
function saveHash() {
  const st = stateObj();
  if (!ownPage()) recordUndo(st);
  history.replaceState(null, '', location.search + '#s=' + btoa(unescape(encodeURIComponent(JSON.stringify(st)))));
}
function loadHash() {
  const m = location.hash.match(/#s=(.+)/); if (!m) return false;
  try { loadState(JSON.parse(decodeURIComponent(escape(atob(m[1]))))); return true; } catch { return false; }
}
function loadState(st) {
  if (st && st.ph === 'circ') { setCirc(true); WSCircuit.load(st.circ); return; }
  if (st && st.ph === 'cpl') { setCpl(true); WSCoupled.load(st.cpl); return; }
  if (circMode) setCirc(false);
  if (cplMode) setCpl(false);
  {
    S.kT = !!st.kT; $('ktChk').checked = S.kT;
    if (st.ov) { S.iso = !!st.ov[0]; S.hflux = !!st.ov[1]; $('isoChk').checked = S.iso; $('fluxChk').checked = S.hflux; }
    Object.assign(S, { W: st.W, H: st.H, N: st.N, shapes: st.sh.map(s => ({ pts: s.p, mat: MAT[s.m] ? s.m : 'steel', T0: s.T, q: s.q, cond: !!s.c, V: s.V || 0, ...(s.fl ? { fl: true, Qf: s.Qf || 0 } : {}), rq: s.r || 0, I: s.I || 0, ...(s.md != null ? { md: s.md } : {}), ...(SOIL[s.g] ? { soil: s.g } : {}), ...(s.hd != null ? { hd: s.hd } : {}), ...(s.rc != null ? { rc: s.rc } : {}), edges: s.e.map(([t, a, b, mt = 0, ma = 0, mb = 0, c = 0]) => ({ t, a, b, c, m: { t: mt, a: ma, b: mb } })) })), probes: st.pr.map(([x, y]) => ({ x, y })), lines: (st.ln || []).map(([ax, ay, bx, by]) => ({ a: [ax, ay], b: [bx, by] })) });
    if (st.so) S.solid = { ...S.solid, ...st.so };
    S.flow = { ...defaultFlow(), ...(st.fl || {}) };
    S.elec = { ...defaultElec(), ...(st.el || {}) };
    S.mag = { ...defaultMag(), ...(st.mg || {}) };
    S.gw = { ...defaultGw(), ...(st.gw || {}) }; S.gw.wells = (S.gw.wells || []).filter(w => Number.isFinite(w.x) && Number.isFinite(w.y)); gwTr = null;
    S.touched = { material: true, edges: true, fluid: true };
    S.physics = ['solid', 'flow', 'elec', 'mag', 'gw'].includes(st.ph) ? st.ph : 'heat'; setTabs();
    syncRes(); layout(); syncSolidControls(); syncFlowControls(); syncElecControls(); syncMagControls(); syncGwControls(); apply(false); setSpeed(st.sp || 10);
  }
}
// ---------------------------------------------------------------- saved projects
// named setups in localStorage (this browser), and the same setup as a downloadable file
const PROJ_KEY = 'worldsim.projects.v1';
function listProjects() { try { const a = JSON.parse(localStorage.getItem(PROJ_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } }
function storeProjects(a) { try { localStorage.setItem(PROJ_KEY, JSON.stringify(a)); return true; } catch { flash('Could not save: the browser storage is full or turned off. Download a file instead.'); return false; } }
const physName = ph => ({ heat: 'Heat', solid: 'Deformation', flow: 'Air flow', elec: 'Electric field', mag: 'Magnetism', gw: 'Groundwater', circ: 'Circuits', cpl: 'Coupled' }[ph] || ph);
function defaultProjName() { if (circMode) return WSCircuit.C.title || 'Circuit'; if (cplMode) return WSCoupled.K.title || 'Coupled chain'; const ex = EXAMPLES.find(e => e.id === S.preset); return ex ? ex.title : `${physName(S.physics)} setup`; }
function saveProject(name) {
  name = (name || '').trim() || defaultProjName();
  const a = listProjects().filter(p => p.name !== name);
  a.unshift({ name, date: new Date().toISOString(), st: stateObj() });
  if (storeProjects(a)) flash(`Saved "${name}" in this browser.`);
  renderProjects(); return name;
}
function openProject(name) {
  const p = listProjects().find(q => q.name === name); if (!p) return false;
  S.preset = null; loadState(p.st); saveHash(); flash(`Opened "${name}".`); return true;
}
function deleteProject(name) { storeProjects(listProjects().filter(p => p.name !== name)); renderProjects(); }
function projectFile(name) { return JSON.stringify({ app: 'WorldSim', format: 1, name: name || defaultProjName(), saved: new Date().toISOString(), setup: stateObj() }, null, 1); }
function readProjectFile(text) {
  const j = JSON.parse(text), st = j && j.app === 'WorldSim' ? j.setup : j;
  if (!st || (st.ph === 'circ' ? !(st.circ && Array.isArray(st.circ.parts)) : (!Array.isArray(st.sh) || !(st.W > 0) || !(st.H > 0)))) throw new Error('not a WorldSim setup');
  S.preset = null; loadState(st); saveHash();
  return j.name || 'file';
}
function renderProjects() {
  const a = listProjects(), esc = t => String(t).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  $('projList').innerHTML = a.length ? a.map((p, k) => `<div class="proj"><span class="tag ${p.st.ph || 'heat'}">${physName(p.st.ph || 'heat')}</span><b title="${esc(p.name)}">${esc(p.name)}</b>
    <span class="small muted">${new Date(p.date).toLocaleString()}</span><button data-open="${k}" class="primary">Open</button><button data-del="${k}">Delete</button></div>`).join('')
    : '<div class="small muted">Nothing saved yet. Name the current setup above and press Save.</div>';
  $('projList').querySelectorAll('[data-open]').forEach(b => b.onclick = () => { if (openProject(a[+b.dataset.open].name)) $('projDlg').close(); });
  $('projList').querySelectorAll('[data-del]').forEach(b => b.onclick = () => { const n = a[+b.dataset.del].name; if (confirm(`Delete "${n}"?`)) deleteProject(n); });
}
$('projBtn').onclick = () => { $('projName').value = defaultProjName(); renderProjects(); $('projDlg').showModal(); };
$('projClose').onclick = () => $('projDlg').close();
$('projSave').onclick = () => saveProject($('projName').value);
$('projName').onkeydown = e => { if (e.key === 'Enter') saveProject($('projName').value); };
$('projDown').onclick = () => {
  const name = $('projName').value.trim() || defaultProjName();
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([projectFile(name)], { type: 'application/json' }));
  a.download = name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() + '.worldsim.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
$('projUp').onclick = () => $('projFile').click();
$('projFile').onchange = async () => {
  const f = $('projFile').files[0]; if (!f) return; $('projFile').value = '';
  try { const n = readProjectFile(await f.text()); $('projDlg').close(); flash(`Opened "${n}".`); } catch (e) { flash(`That file is not a WorldSim setup (${e.message}).`); }
};
$('shareBtn').onclick = async () => { saveHash(); try { await navigator.clipboard.writeText(location.href); flash('Link copied: it reopens this exact setup.'); } catch { flash('Copy the address bar: it holds this setup.'); } };

// ---------------------------------------------------------------- start
// advance the flow synchronously (URL ?t=, self-test), sampling along the way
function flowAdvanceTo(t, slices = 400) {
  const t0 = fget(0);
  for (let k = 1; k <= slices; k++) {
    const tk = t0 + (t - t0) * k / slices, before = fget(0);
    W.ws_flow_advance(flow, tk, 1e8); readFlow(); moveTracers(fget(0) - before, 0); sampleFlow();
  }
  renderAll();
}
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
if (['solid', 'flow', 'elec', 'mag', 'gw'].includes(q.get('phys')) && S.physics !== q.get('phys')) setPhysics(q.get('phys'));
if (q.get('phys') === 'circ' && !circMode) { setCirc(true); if (!WSCircuit.C.parts.length) WSCircuit.preset('ckt-rc'); }
if (q.get('phys') === 'cpl' && !cplMode) { setCpl(true); if (!WSCoupled.K.preset) WSCoupled.preset('cpl-busbar'); }
if (q.get('gwrun') && S.physics === 'gw') await gwRunTest();
if (q.get('line')) { const v = q.get('line').split(',').map(Number); if (v.length === 4 && v.every(Number.isFinite)) S.lines = [{ a: [v[0], v[1]], b: [v[2], v[3]] }]; }
if (q.get('plot')) S.plot = q.get('plot');
if (+q.get('t') > 0 && S.physics === 'flow') flowAdvanceTo(+q.get('t'));
renderProbes();
if (q.get('examples')) openExamples();
if (q.get('study')) await runStudy();
if (q.get('estimate')) await runEstimate();
if (q.get('run')) { S.running = true; setPlay(); }
if (q.get('iso') === '1') { S.iso = true; $('isoChk').checked = true; }
if (q.get('flux') === '1') { S.hflux = true; $('fluxChk').checked = true; }
if (q.get('sel')) { S.sel = { s: +q.get('sel') }; renderSel(); }
if (q.get('v3d')) set3D(true);
if (q.get('ctx')) { const [x, y] = q.get('ctx').split(',').map(Number), [px, py] = toPx(x, y), k = probeAt(px, py), hit = k >= 0 ? { probe: k } : pick(px, py); if (hit && hit.probe == null) S.sel = hit; S.hover = hit; renderSel(); menuFor(hit, px, py); }
renderAll();
requestAnimationFrame(frame);
window.WorldSim = {
  circ: () => window.WSCircuit, circMode: () => circMode, setCirc,
  cpl: () => window.WSCoupled, cplMode: () => cplMode, setCpl,
  S, W, get, apply, preset, setTool, importSvg, saveHash, loadHash, toPx, runStudy, runEstimate, gci, cancelJob, jobBusy, jobStat: () => ({ ...jobStat }), saveProject, openProject, deleteProject, listProjects, projectFile, readProjectFile, setPhysics, armBrush, openExamples, paintEdge, paintSide, setFlowSide, flowAdvanceTo,
  lineData, csvText, csvRows, bodyForces, plotChoices, plotNow, addLine, removeLine, MAT, FLUIDS, SRC, flowCheck: () => flowCheck(),
  undo, redo, set3D, scene3D, renderStatus, view3D: () => ({ on: is3D, gl: !!v3, tris: v3 ? v3.stats.tris : 0, floor: v3 ? v3.stats.floor : 0, particles: v3 ? v3.stats.particles : 0, sway: !!(v3 && v3.sway) }), stepP3,
  overlay: () => ({ ...overlayStats }), draw, ffFast: () => ffFast, advanceFlow,
  elec: () => elec, solveElec, setElecSide, EBC, EPS0, elecArrays: () => cur && elecArrays(cur),
  mag: () => mag, solveMag, setMagSide, MGBC, MU0, magArrays: () => cur && magArrays(cur), coaxL,
  gw: () => gw, gwTr: () => gwTr, gwShown, solveGw, setGwSide, gwRunTest, addWell, removeWell, setWell, GBC, SOIL, MMYR, gwArrays: () => cur && gwArrays(cur), gwTimeSeries: () => gwTr && gwTimeSeries(), theisW: u => W.ws_theis_w(u), thiemExact,
  flowField: what => { if (!flow) return null; flowBufs(fA); W.ws_flow_field(flow, what, FB.pc); return Array.from(f64(FB.pc, fA.n)); },
  flowState: () => {
    let tspan = NaN;
    if (flow && S.flow.heat) { flowBufs(fA); W.ws_flow_field(flow, 7, FB.pc); const T = f64(FB.pc, fA.n); let lo = Infinity, hi = -Infinity; for (let c = 0; c < fA.n; c++) if (!fA.solid[c]) { lo = Math.min(lo, T[c]); hi = Math.max(hi, T[c]); } tspan = hi - lo; }
    return { t: fget(0), case: flowCase, check: flowCheck(), qin: fget(8), qout: fget(9), div: fget(5), resid: fget(6), steps: fget(2), heat: [11, 12, 13, 14].map(fget), tspan, implicit: fget(15),
      vmax: fu ? Math.max(...[fu, fv].map(a => a.reduce((m, x) => Math.max(m, Math.abs(x)), 0))) : NaN };
  },
  state: () => ({ t: get(0), err: lastErr, caseInfo, field, cells: cur ? cur.nb : 0, study, estimate, range, sel: S.sel, solid, guide: guideState() }),
  advanceTo(t) { W.ws_sim_advance(sim, t, 1e7); field = readField(sim, cur); updateRange(); sample(); renderVal(); renderGuide(); },
};
if (q.get('selftest')) { const s = document.createElement('script'); s.src = 'selftest.js'; document.body.appendChild(s); }
})().catch(err => { document.body.insertAdjacentHTML('afterbegin', `<pre style="color:#f66;padding:12px">WorldSim failed to start: ${err && err.stack || err}</pre>`); });
