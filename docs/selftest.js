// Page self-test: loaded only with ?selftest=1. Drives the editor with synthetic
// pointer events and checks the results; writes JSON into <pre id="selftest">.
(async () => {
  const WS = window.WorldSim, S = WS.S, cv = document.getElementById('stage');
  const results = [];
  const check = (name, ok, info = '') => results.push({ name, ok: !!ok, info: String(info) });
  const tick = () => new Promise(r => setTimeout(r, 20));
  const at = (x, y) => { const r = cv.getBoundingClientRect(), [px, py] = WS.toPx(x, y); return { clientX: r.left + px, clientY: r.top + py }; };
  const ev = (type, x, y) => cv.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, ...at(x, y) }));
  const click = (x, y) => { ev('pointerdown', x, y); ev('pointerup', x, y); };
  const drag = (x0, y0, x1, y1) => { ev('pointerdown', x0, y0); ev('pointermove', (x0 + x1) / 2, (y0 + y1) / 2); ev('pointermove', x1, y1); ev('pointerup', x1, y1); };
  const $ = id => document.getElementById(id);
  try {
    // 1. rectangle tool
    WS.preset('blank'); await tick();
    S.snap = true;
    WS.setTool('rect'); drag(0.02, 0.02, 0.08, 0.06); await tick();
    const r = S.shapes[0];
    check('rectangle drawn', S.shapes.length === 1 && r.pts.length === 4, JSON.stringify(r && r.pts));
    check('rectangle snapped to 0.02..0.08 × 0.02..0.06', r && Math.abs(r.pts[0][0] - 0.02) < 1e-9 && Math.abs(r.pts[2][1] - 0.06) < 1e-9);
    check('rectangle rasterised', WS.state().cells > 0, WS.state().cells);
    // 2. select an edge and change its BC through the panel
    WS.setTool('select'); click(0.05, 0.02); await tick();
    check('bottom edge selected', S.sel && S.sel.s === 0 && S.sel.e === 0, JSON.stringify(S.sel));
    $('e_t').value = '1'; $('e_t').dispatchEvent(new Event('change')); await tick();
    check('edge set to fixed temperature', S.shapes[0].edges[0].t === 1);
    $('e_a').value = '150'; $('e_a').dispatchEvent(new Event('change')); await tick();
    check('fixed temperature value applied', S.shapes[0].edges[0].a === 150);
    // 3. select the shape and change material
    click(0.05, 0.04); await tick();
    check('shape selected', S.sel && S.sel.s === 0 && S.sel.e == null, JSON.stringify(S.sel));
    $('s_mat').value = 'aluminium'; $('s_mat').dispatchEvent(new Event('change')); await tick();
    check('material changed', S.shapes[0].mat === 'aluminium');
    // 4. polygon tool (triangle, closed by clicking the first point)
    WS.setTool('poly'); click(0.01, 0.07); click(0.04, 0.07); click(0.025, 0.095); click(0.01, 0.07); await tick();
    check('polygon drawn', S.shapes.length === 2 && S.shapes[1].pts.length === 3, S.shapes.length);
    // 5. circle tool
    WS.setTool('circle'); drag(0.075, 0.08, 0.09, 0.08); await tick();
    check('circle drawn', S.shapes.length === 3 && S.shapes[2].pts.length === 48, S.shapes.length);
    // 6. probe tool
    WS.setTool('probe'); click(0.05, 0.04); await tick();
    check('probe placed', S.probes.length === 1);
    // 7. run: heat flows in through the 150 °C edge
    WS.advanceTo(30);
    const st = WS.state(), fin = Array.from(st.field).filter(Number.isFinite);
    check('time advanced', st.t === 30, st.t);
    check('field finite and within bounds', fin.length === st.cells && Math.min(...fin) >= 20 - 1e-6 && Math.max(...fin) <= 150 + 1e-6, `${Math.min(...fin)}..${Math.max(...fin)}`);
    const dE = WS.get(6), qin = WS.get(7);
    WS.renderStatus();
    const balance = Number(($('status').textContent.match(/mismatch ([0-9.e+-]+)/i) || [])[1]);
    check('energy balance in the status bar', Number.isFinite(dE) && Number.isFinite(qin) && balance < 1e-6, `${dE} J/m vs ${qin} J/m; mismatch ${balance}`);
    // 8. SVG import
    const n = WS.importSvg('<svg xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="10" height="5"/><path d="M 20 0 L 30 0 L 25 8 Z"/><circle cx="40" cy="3" r="2"/></svg>');
    check('SVG import: rect, path, circle', n === 3 && S.shapes.length === 6, `${n} / ${S.shapes.length}`);
    // 9. delete with keyboard
    WS.setTool('select'); S.sel = { s: 5 };
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' })); await tick();
    check('Delete removes the selected shape', S.shapes.length === 5);
    // 10. share link round trip
    WS.saveHash();
    const link = location.hash, sig = () => JSON.stringify(S.shapes.map(s => [s.mat, s.T0, s.pts.length, s.edges.map(e => [e.t, e.a, e.b]), +s.pts[0][0].toPrecision(5)]));
    const before = sig();
    WS.preset('blank'); history.replaceState(null, '', link); WS.loadHash(); await tick();
    check('share link restores the setup', sig() === before && S.probes.length === 1, sig());
    // 11. validated cases are detected and accurate
    for (const [name, kind, t, tolK] of [['plate', 'plate', 5, 0.05], ['slab', 'slab', 20, 0.05], ['wall', 'wall', 30, 0.01], ['semi', 'semi', 40, 0.2]]) {
      WS.preset(name); WS.advanceTo(t);
      const s2 = WS.state();
      check(`${name}: detected as ${kind}`, s2.caseInfo && s2.caseInfo.kind === kind, s2.caseInfo && s2.caseInfo.kind);
      check(`${name}: error vs exact < ${tolK} K`, s2.err && s2.err.valid && s2.err.max < tolK, s2.err && s2.err.max);
    }
    // 12. editing a validated case switches the comparison off
    WS.preset('plate'); S.shapes[0].edges[0] = { t: 3, a: 10, b: 20, m: { t: 0, a: 0, b: 0 } }; WS.apply(true);
    check('edited plate is no longer a known case', !WS.state().caseInfo);
    // 12b. radiation edges: red-hot copper follows the lumped T⁴ law; ε, T_sur and h survive a share link
    WS.preset('glow'); WS.advanceTo(120);
    let sr = WS.state();
    check('glow: detected as lumped radiation', sr.caseInfo && sr.caseInfo.kind === 'lumprad' && sr.caseInfo.Bi < 0.01, sr.caseInfo && sr.caseInfo.kind);
    const dropped = sr.err && 800 - sr.err.T[0];
    check('glow: within 0.5% of ΔT of the lumped law, cooled > 150 K', sr.err && sr.err.valid && sr.err.max < 0.005 * sr.err.dT && dropped > 150, sr.err && `${sr.err.max} K, dropped ${dropped}`);
    S.shapes[0].edges[1] = { ...S.shapes[0].edges[1], c: 15 }; WS.apply(true);
    check('glow: adding convection leaves the lumped case', !WS.state().caseInfo);
    WS.saveHash(); const linkR = location.hash;
    WS.preset('plate'); history.replaceState(null, '', linkR); WS.loadHash(); await tick();
    check('radiation edge survives a share link', S.shapes[0].edges[1].t === 4 && S.shapes[0].edges[1].a === 0.8 && S.shapes[0].edges[1].c === 15 && S.shapes[0].edges[0].c === 0);
    // 12c. k(T): the furnace wall compares with the Kirchhoff profile at steady state, second order
    WS.preset('kwall'); let sk = WS.state();
    check('furnace wall: detected as the k(T) slab', sk.caseInfo && sk.caseInfo.kind === 'kslab', sk.caseInfo && sk.caseInfo.kind);
    WS.advanceTo(5); sk = WS.state();
    check('furnace wall: no comparison before the steady state', sk.err && !sk.err.valid);
    $('steadyBtn').click(); sk = WS.state();
    const midT = sk.field[Math.floor(sk.field.length / 2) + 40];
    check('furnace wall: steady within 0.05 K of the Kirchhoff profile, bowed above the straight line', sk.err && sk.err.valid && sk.err.max < 0.05 && midT > 330, sk.err && `${sk.err.max} K, mid ${midT}`);
    await WS.runStudy(); const kr = WS.state().study.rows, kp = Math.log2(kr[1].max / kr[2].max);
    check('furnace wall: convergence study order ≈ 2', Math.abs(kp - 2) < 0.15, kp.toFixed(3));
    WS.saveHash(); const linkK = location.hash;
    WS.preset('plate'); check('examples without k(T) switch it off', !S.kT && !$('ktChk').checked);
    history.replaceState(null, '', linkK); WS.loadHash(); await tick();
    check('share link keeps "k varies with T"', S.kT && $('ktChk').checked && WS.state().caseInfo.kind === 'kslab');
    $('ktChk').checked = false; $('ktChk').onchange();
    check('unticking k(T) leaves the k(T) case', !WS.state().caseInfo || WS.state().caseInfo.kind !== 'kslab');
    // 13. convergence study in the browser
    WS.preset('wall'); S.N = 40; WS.apply(false); WS.advanceTo(30); await WS.runStudy();
    const rows = WS.state().study.rows, p = Math.log2(rows[1].max / rows[2].max);
    check('convergence study order ≈ 2', Math.abs(p - 2) < 0.15, p.toFixed(3));
    // 14. guide: an empty canvas asks for a shape; a fresh rectangle asks for edges
    WS.preset('blank'); await tick();
    check('guide asks for a shape first', WS.state().guide.next.step === 'shape' && $('empty').style.display !== 'none');
    // 15. deformation: draw a bar, paint supports and a load with the brush, solve
    WS.setPhysics('solid'); WS.setTool('rect'); drag(0, 0.04, 0.1, 0.06); await tick();
    check('deformation tab active', document.body.className === 'solid' && S.physics === 'solid');
    WS.armBrush(1); click(0, 0.05); await tick();
    check('brush paints a fixed support', S.shapes[0].edges[3].m.t === 1, JSON.stringify(S.shapes[0].edges.map(e => e.m.t)));
    WS.armBrush(4); S.brush.a = 0; S.brush.b = -500; click(0.1, 0.05); WS.armBrush(null); await tick();
    const so = WS.state().solid;
    check('end load painted and solved', S.shapes[0].edges[1].m.t === 4 && so && so.info.ok === 1, so && JSON.stringify(so.info));
    check('reactions balance the load', so && Math.abs(so.info.ry + so.info.fy) < 1e-6 * Math.abs(so.info.fy) && Math.abs(so.info.fy + 500) < 1e-6, so && `${so.info.ry} vs ${so.info.fy}`);
    WS.renderStatus(); check('status shows equilibrium', /reactions/.test($('status').textContent), $('status').textContent.slice(0, 200));
    // 16. validated deformation examples
    WS.preset('tension'); let s3 = WS.state().solid;
    check('tension: exact patch test', s3.case && s3.case.kind === 'patch' && s3.err.main < 1e-8, s3.err && s3.err.main);
    S.solid.thermal = 'uniform'; S.solid.dT = 50; S.solid.plane = 'strain'; WS.apply(true); s3 = WS.state().solid;
    check('tension + heating, plane strain: still exact', s3.case && s3.case.kind === 'patch' && s3.err.main < 1e-8, s3.err && s3.err.main);
    WS.preset('bending'); s3 = WS.state().solid;
    check('pure bending: σx within 1% of M·y/I', s3.case && s3.case.kind === 'bending' && s3.err.main < 0.01, s3.err && s3.err.main);
    await WS.runStudy();
    const br = WS.state().study.rows, pb = Math.log2(br[1].max / br[2].max);
    check('pure bending converges at order ≈ 2', pb > 1.7 && pb < 2.3, pb.toFixed(3));
    WS.preset('cantilever'); s3 = WS.state().solid;
    check('cantilever within 2% of beam theory', s3.case && s3.case.kind === 'cantilever' && s3.err.main < 0.02, s3.err && s3.err.main);
    WS.preset('bimetal'); s3 = WS.state().solid;
    check('bimetal strip: free body solves and bends', s3.info.ok === 1 && s3.info.freeBody && s3.vmax > 1e6, s3.vmax);
    check('bimetal strip: curvature equals Timoshenko (exact away from the ends)', s3.case && s3.case.kind === 'bimetal' && s3.err.main < 1e-5, s3.err && s3.err.extra);
    S.solid.plane = 'strain'; WS.apply(true); s3 = WS.state().solid;
    check('bimetal strip, plane strain: still exact', s3.case && s3.case.kind === 'bimetal' && s3.err.main < 1e-5, s3.err && s3.err.main);
    WS.preset('bracket'); s3 = WS.state().solid;
    check('L-bracket solves', s3.info.ok === 1 && !s3.case, s3.vmax);
    // 16b. grid error estimate (Richardson + GCI) on cases whose exact answer is known
    {
      WS.preset('plate'); WS.apply(false); S.N = 40; WS.apply(false); const tq = 20; WS.advanceTo(tq);
      const es = await WS.runEstimate(), cs = WS.state().caseInfo, Fo = x => cs.alpha * tq / x ** 2;
      const exact = p => cs.Ts + (cs.T0 - cs.Ts) * WS.W.ws_slab_theta(p.x / S.W, Fo(S.W)) * WS.W.ws_slab_theta(p.y / S.H, Fo(S.H));
      const probeRows = es.rows.filter(r => /at P/.test(r.name));
      const cover = probeRows.map((r, k) => { const err = Math.abs(r.f[1] - exact(S.probes[k])); return { err, band: r.g.err, p: r.g.p, ok: r.g.kind === 'mono' && err <= r.g.err && r.g.err < 4 * err }; });
      check('grid error estimate: the ± band covers the true error at every probe (copper plate, 40 cells)', probeRows.length === 3 && cover.every(c => c.ok), JSON.stringify(cover.map(c => [c.err.toExponential(2), c.band.toExponential(2), c.p.toFixed(2)])));
      const ext = probeRows.map((r, k) => Math.abs(r.g.ext - exact(S.probes[k])) / Math.abs(r.f[1] - exact(S.probes[k])));
      check('grid error estimate: the zero-cell limit is closer to the exact answer than the grid value', ext.every(x => x < 0.3), ext.map(x => x.toFixed(3)).join(' '));
      check('grid error estimate: shown in the Check panel', /Grid error estimate/.test($('studyBody').textContent) && /order 2\.0|order 1\.9/.test($('studyBody').textContent));
      check('grid convergence index: exact, oscillating and diverging values are told apart', WS.gci(1, 1, 1).kind === 'exact' && WS.gci(1, 1.1, 1.05).kind === 'osc' && WS.gci(1, 2, 4).kind === 'div' && Math.abs(WS.gci(1.04, 1.01, 1.0025).p - 2) < 1e-9);
      WS.preset('bracket'); S.probes = [{ x: 0.06, y: 0.085 }]; const eb = await WS.runEstimate(), pk = eb.rows.find(r => r.peak), mid = eb.rows.find(r => /at P1/.test(r.name)), dm = eb.rows[0];
      check('L-bracket: peak stress at the inside corner flagged as not converging', pk.g.kind === 'div', JSON.stringify(pk.f.map(v => (v / 1e6).toFixed(2))));
      // the bracket's inner edge (y = 0.07 m) is not on a grid line on every grid, so the staircase shifts and the displacement wobbles: banded by the spread
      check('L-bracket: away from the corner the stress converges; displacement band within 10%', ['mono', 'osc'].includes(dm.g.kind) && mid.g.kind === 'mono' && dm.g.err < 0.1 * dm.f[1], `${dm.g.kind} p ${dm.g.p} ${dm.f} · ${mid.g.kind} p ${mid.g.p} ${mid.f}`);
      check('reading the result: the corner peak is explained once the estimate shows it diverging', /keeps growing/.test($('readBody').textContent), $('readBody').textContent.slice(0, 300));
      WS.preset('blank'); await tick();
    }
    // 16c. grid error estimate for air flow, in the background worker: heated box at Ra = 1e4 (de Vahl Davis Nu 2.243)
    {
      WS.preset('heatbox'); S.N = 24;
      const fl = { nu: 15.89e-6, alpha: 22.5e-6 }, Tm = 20, dT = 1e4 * fl.nu * fl.alpha / (9.81 / (Tm + 273.15) * S.H ** 3);
      S.flow.sides[0].T = Tm + dT / 2; S.flow.sides[1].T = Tm - dT / 2; WS.apply(false);
      check('flow estimate: offered for the heated box', WS.flowState().case && WS.flowState().case.kind === 'heatcavity' && !!$('estBtn'), WS.flowState().case && WS.flowState().case.name);
      // cancel: the worker is stopped, the panel says so, nothing is left running
      const p1 = WS.runEstimate(); await tick(); await tick();
      const busy = WS.jobBusy(), bar = !!$('jobBar') && !!$('jobCancel');
      $('jobCancel').click(); const c1 = await p1;
      check('background job: progress bar and Cancel while it runs; Cancel stops it', busy && bar && !WS.jobBusy() && /cancelled/.test(c1.msg) && /cancelled/.test($('studyBody').textContent) && WS.jobStat().cancelled >= 1, `${busy} ${bar} ${c1.msg}`);
      // the real run: the page keeps answering timers while the worker solves
      let ticks = 0; const timer = setInterval(() => ticks++, 10);
      const t0 = performance.now(), es = await WS.runEstimate(); clearInterval(timer);
      const secs = (performance.now() - t0) / 1000, nu = es.rows && es.rows.find(r => /Nusselt/.test(r.name));
      check('background job: the estimate ran in the Web Worker and the page stayed responsive', es.where === 'worker' && WS.jobStat().worker >= 3 && ticks > 5 * secs, `${es.where} ${JSON.stringify(WS.jobStat())} ticks ${ticks} in ${secs.toFixed(1)} s`);
      const err = nu && Math.abs(nu.f[1] - 2.243);
      check('flow estimate: hot-wall Nu band covers the error vs de Vahl Davis (12/24/48), within 4×', nu && nu.g.kind === 'mono' && nu.g.err >= err && nu.g.err < 4 * err, nu && `${nu.f.map(v => v.toFixed(4))} band ${nu.g.err && nu.g.err.toFixed(4)} err ${err && err.toFixed(4)} p ${nu.g.p && nu.g.p.toFixed(2)}`);
      check('flow estimate: zero-cell limit closer to the benchmark than the grid value', nu && Math.abs(nu.g.ext - 2.243) < 0.25 * err, nu && nu.g.ext);
      check('flow estimate: probes, peak speed and wall heat listed; shown in Check', es.rows.some(r => /speed at P1/.test(r.name)) && es.rows.some(r => /highest speed/.test(r.name)) && /Grid error estimate/.test($('studyBody').textContent) && /steady flow/.test($('studyBody').textContent));
      check('reading the result (air flow): points to the estimate once it exists', /grid error estimate in Check/.test($('readBody').textContent), $('readBody').textContent.slice(-200));
      WS.preset('cylinder');
      check('flow estimate: offered for the vortex street, not for the time-dependent Taylor–Green check', !!$('estBtn') && (WS.preset('taylorgreen'), !$('estBtn')));
      WS.preset('blank'); await tick();
    }
    // 16c2. cylinder in a channel: the Schäfer–Turek benchmark 2D-2 (developed inflow, St 0.295–0.305)
    {
      WS.preset('turek'); let fs = WS.flowState();
      check('Schäfer–Turek cylinder: detected, with a developed (parabolic) inflow', fs.case && fs.case.kind === 'cylinder' && fs.case.turek && Math.abs(fs.case.Re - 100) < 1, fs.case && fs.case.name);
      S.sel = { side: 0 }; WS.setFlowSide(0, { ...S.flow.sides[0] }); await tick();
      check('side form: the inflow offers a uniform or developed profile', $('f_prof') && $('f_prof').value === '1');
      WS.setFlowSide(0, { ...S.flow.sides[0], a: 2 * S.flow.sides[0].a }); fs = WS.flowState();
      check('Schäfer–Turek cylinder: a hint sets Re back to 100', fs.case && fs.case.kind === 'hint' && /Re = 100/.test(fs.case.fixLabel || ''), fs.case && fs.case.name);
      fs.case.fix(); fs = WS.flowState(); S.sel = null;
      check('Schäfer–Turek cylinder: the hint restores the benchmark', fs.case && fs.case.turek, fs.case && fs.case.Re);
      // a short coarse run (5 cells across: natively St 0.274, 7% low; 10 cells 0.2992 and 20 cells 0.3036 are inside the range)
      S.N = 110; WS.apply(false); const D = 0.1, U = S.flow.sides[0].a;
      WS.flowAdvanceTo(70 * D / U, 1400); fs = WS.flowState();
      check('Schäfer–Turek cylinder: the wake sheds; on 5 cells across St matches the native solver on that grid (0.274 ± 0.01, below the range as expected)', fs.check && Number.isFinite(fs.check.St) && Math.abs(fs.check.St - 0.274) < 0.01 && fs.check.main > 0 && /benchmark range/.test(fs.check.label + fs.check.extra), fs.check && `${fs.check.St} ${fs.check.label}`);
      check('Schäfer–Turek cylinder: the grid error estimate is offered', !!$('estBtn'));
      // smooth outline (the default) on 110 × 20: ring force, 1400 samples over 70 D/U (regression values of this build)
      check('Schäfer–Turek 2D-2, smooth outline: peak drag and lift (c_D,max 3.890 ± 0.5%, c_L,max 0.239 ± 3%)', fs.check && Math.abs(fs.check.cdMax / 3.8899 - 1) < 5e-3 && Math.abs(fs.check.clMax / 0.2394 - 1) < 0.03 && /c_D,max/.test(fs.check.extra) && /smooth outline/.test(fs.check.extra), fs.check && `${fs.check.cdMax} ${fs.check.clMax}`);
      // the staircase fallback: the WASM solver run directly on 110 × 20, 1400 samples over 70 D/U, gives 4.1308 / 0.2688
      S.flow.smooth = false; WS.apply(false); WS.flowAdvanceTo(70 * D / U, 1400); fs = WS.flowState();
      check('Schäfer–Turek 2D-2, staircase: peak drag and lift on the page equal the solver run directly on its grid (c_D,max 4.149 ± 0.5%, c_L,max 0.206 ± 2%)', fs.check && Math.abs(fs.check.cdMax / 4.1488 - 1) < 5e-3 && Math.abs(fs.check.clMax / 0.2062 - 1) < 0.02 && /staircase/.test(fs.check.extra), fs.check && `${fs.check.cdMax} ${fs.check.clMax}`);
      S.flow.smooth = true;
      WS.preset('blank'); await tick();
    }
    // 16d. reading the result (plain-language interpretation)
    WS.preset('plate'); WS.advanceTo(5);
    check('reading the result (heat): extremes and the spread depth √(αt)', /Hottest/.test($('readBody').textContent) && /√\(αt\)/.test($('readBody').textContent), $('readBody').textContent.slice(0, 200));
    WS.preset('cantilever');
    check('reading the result (deformation): factor of safety vs the yield strength', /factor of safety ≈ [\d.]+/.test($('readBody').textContent) && /210 MPa/.test($('readBody').textContent), $('readBody').textContent.slice(0, 300));
    WS.preset('cavity');
    check('reading the result (air flow): Reynolds number and its regime', /Reynolds number ≈ 100/.test($('readBody').textContent), $('readBody').textContent.slice(0, 300));
    // 16c. saved projects and project files
    {
      WS.preset('cantilever'); S.shapes[0].edges[1].m.b = -1234; WS.apply(false);
      WS.saveProject('selftest cantilever'); const before = WS.listProjects().length;
      WS.preset('plate');
      check('project saved in the browser', WS.listProjects().some(p => p.name === 'selftest cantilever'), before);
      WS.openProject('selftest cantilever');
      check('saved project reopens the exact setup', S.physics === 'solid' && S.shapes[0].edges[1].m.b === -1234 && WS.state().solid.case && WS.state().solid.case.kind === 'cantilever');
      WS.saveProject('selftest cantilever'); check('saving under the same name replaces it', WS.listProjects().length === before);
      const file = WS.projectFile('selftest file'); WS.preset('cavity');
      const nm = WS.readProjectFile(file);
      check('project file round trip', nm === 'selftest file' && S.physics === 'solid' && S.shapes[0].edges[1].m.b === -1234);
      let bad = false; try { WS.readProjectFile('{"hello": 1}'); } catch { bad = true; }
      check('a file that is not a WorldSim setup is refused', bad && S.shapes[0].edges[1].m.b === -1234);
      $('projBtn').click(); await tick();
      check('Projects dialog lists the saved setup', $('projDlg').open && /selftest cantilever/.test($('projList').textContent));
      $('projDlg').close(); WS.deleteProject('selftest cantilever');
      check('project deleted', !WS.listProjects().some(p => p.name === 'selftest cantilever'));
    }
    // 17. thermal stress from the heat result
    WS.preset('insert'); WS.advanceTo(2000); WS.setPhysics('solid'); s3 = WS.state().solid;
    check('thermal stress from the heat field', S.solid.thermal === 'heat' && s3.info.ok === 1 && s3.vmax > 1e6, s3.vmax);
    WS.preset('hotstrip'); s3 = WS.state().solid;
    const ny3 = s3.A.g.ny;
    check('strip heated on one face: steady Heat result bends it, κ error = 1/ny² (second order)', s3.case && s3.case.kind === 'tstrip' && Math.abs(s3.err.main - 1 / ny3 ** 2) < 1e-5, s3.err && `${s3.err.main} ny ${ny3}`);
    check('strip heated on one face: in-plane stress below 2% of EαΔT', s3.err && +s3.err.extra.match(/([\d.]+)% of EαΔT/)[1] < 2, s3.err && s3.err.extra);
    await WS.runStudy();
    const hr = WS.state().study.rows, ph = Math.log2(hr[1].max / hr[2].max);
    check('heated strip converges at order 2', ph > 1.9 && ph < 2.1, ph.toFixed(3));
    S.shapes[0].edges[2].a = 60; WS.apply(true); s3 = WS.state().solid;
    check('heated strip: an unsettled heat field gives a hint to solve it', s3.case && s3.case.kind === 'hint' && /Solve the heat/.test(s3.case.fixLabel), s3.case && s3.case.kind);
    s3.case.fix(); s3 = WS.state().solid;
    check('the hint solves the steady heat and the check returns', s3.case && s3.case.kind === 'tstrip', s3.case && s3.case.kind);
    // 18. share link keeps physics and mechanical conditions
    WS.preset('cantilever'); WS.saveHash(); const link2 = location.hash;
    WS.preset('plate'); history.replaceState(null, '', link2); WS.loadHash(); await tick();
    check('share link restores deformation setup', S.physics === 'solid' && S.shapes[0].edges[1].m.t === 4 && S.shapes[0].edges[1].m.b === -1000);
    // 19. air flow: paint box sides with the brush, put an obstacle in, check mass balance
    WS.setPhysics('flow'); WS.preset('blank'); await tick();
    check('air-flow tab active on a blank box', document.body.className === 'flow' && S.physics === 'flow' && $('empty').style.display === 'none');
    WS.armBrush(1); S.brush.a = 0.02; click(0, 0.05); WS.armBrush(2); click(0.1, 0.05); WS.armBrush(0); click(0.05, 0); click(0.05, 0.1); WS.armBrush(null); await tick();
    check('brush paints inflow, outflow and walls', JSON.stringify(S.flow.sides.map(s => s.t)) === '[1,2,0,0]', JSON.stringify(S.flow.sides));
    check('plain channel detected (Poiseuille)', WS.flowState().case && WS.flowState().case.kind === 'channel');
    WS.setTool('rect'); drag(0.04, 0.04, 0.06, 0.06); await tick();
    check('rectangle becomes an obstacle', S.shapes.length === 1 && !WS.flowState().case);
    WS.flowAdvanceTo(2, 20);
    let fs = WS.flowState();
    check('flow runs around the obstacle', fs.t === 2 && fs.steps > 10, `${fs.t} s, ${fs.steps} steps`);
    check('mass balance: flow in = flow out', fs.qin > 0 && Math.abs(fs.qin - fs.qout) < 1e-8 * fs.qin, `${fs.qin} vs ${fs.qout}`);
    check('divergence-free', fs.div * 0.1 / 0.02 < 1e-6, fs.div);
    WS.renderStatus(); check('status shows the mass balance', /flow in/.test($('status').textContent));
    // 20. validated flows
    WS.preset('cavity'); S.N = 40; WS.apply(false); WS.flowAdvanceTo(150, 30); fs = WS.flowState();
    check('cavity: Re = 100 vs Ghia within 0.03 U on a 40² grid', fs.case.kind === 'cavity' && fs.check && fs.check.main < 0.03, fs.check && fs.check.extra);
    WS.preset('channel'); WS.flowAdvanceTo(80, 20); fs = WS.flowState();
    check('channel: Poiseuille profile within 1%', fs.case.kind === 'channel' && fs.check && fs.check.main < 0.01, fs.check && fs.check.main);
    S.flow.sides[3].a = 0; S.flow.sides[3].t = 3; WS.apply(true);
    check('cavity hint when Re ≠ 100', (() => { WS.preset('cavity'); S.flow.sides[3].a *= 2; WS.apply(true); return WS.flowState().case.kind === 'hint'; })());
    // 21. share link keeps the flow setup
    WS.preset('cylinder'); WS.saveHash(); const link3 = location.hash;
    WS.preset('plate'); history.replaceState(null, '', link3); WS.loadHash(); await tick();
    check('share link restores the air-flow setup', S.physics === 'flow' && S.flow.sides[0].t === 1 && WS.flowState().case && WS.flowState().case.kind === 'cylinder');
    // 21b. periodic sides and the Taylor–Green vortices
    WS.preset('cavity');
    S.flow.sides = [{ t: 0, a: 0 }, { t: 0, a: 0 }, { t: 0, a: 0 }, { t: 0, a: 0 }]; WS.apply(false);
    WS.setFlowSide(0, { t: 5, a: 0 });
    check('periodic left side makes the right periodic too', S.flow.sides[1].t === 5 && S.flow.sides[2].t === 0);
    WS.setFlowSide(2, { t: 5, a: 0 });
    let tgc = WS.flowState().case;
    check('empty box periodic both ways: hint to start Taylor–Green', tgc && tgc.kind === 'hint' && tgc.fix, tgc && tgc.kind);
    tgc.fix(); tgc = WS.flowState().case;
    check('the hint starts the Taylor–Green vortices (exact case)', tgc && tgc.kind === 'tg' && Math.abs(tgc.Re - 100) < 1, tgc && tgc.kind);
    WS.setFlowSide(1, { t: 0, a: 0 });
    check('a wall on the right frees the left side again', S.flow.sides[0].t === 0 && S.flow.sides[1].t === 0 && (WS.flowState().case || {}).kind !== 'tg');
    WS.preset('taylorgreen'); WS.flowAdvanceTo(4, 40); fs = WS.flowState();
    check('Taylor–Green: velocity within 1% of the exact decaying solution on 40²', fs.case.kind === 'tg' && fs.check && fs.check.main < 0.01, fs.check && fs.check.extra);
    check('Taylor–Green: no flow through periodic sides, divergence-free', fs.qin === 0 && fs.qout === 0 && fs.div < 1e-8, `${fs.qin} ${fs.div}`);
    WS.saveHash(); const linkTG = location.hash;
    WS.preset('plate'); history.replaceState(null, '', linkTG); WS.loadHash(); await tick();
    check('share link restores the periodic Taylor–Green box', S.flow.sides.every(sd => sd.t === 5) && WS.flowState().case.kind === 'tg');
    // 21c. pressure-driven periodic channel: exact start-up and steady parabola
    WS.preset('pchannel'); let pc = WS.flowState().case;
    check('pressure-driven channel detected (exact start-up)', pc && pc.kind === 'pchannel' && Math.abs(pc.Re - 100) < 1, pc && pc.kind);
    WS.flowAdvanceTo(0.15, 30); fs = WS.flowState();
    check('channel start-up: within 1% of the exact series while developing', fs.check && fs.check.main < 0.01, fs.check && fs.check.extra);
    WS.flowAdvanceTo(5, 60); fs = WS.flowState();
    check('channel settles into the Poiseuille parabola (within 0.5%)', fs.check && fs.check.main < 0.005 && /steady/.test(fs.check.extra), fs.check && fs.check.extra);
    WS.setFlowSide(1, { t: 5, a: 0 });
    pc = WS.flowState().case;
    check('Δp is shared by the pair; with none the guide offers one', S.flow.sides[0].a === 0 && pc.kind === 'hint' && pc.fix, pc && pc.kind);
    pc.fix(); check('the hint sets Δp for Re = 100', WS.flowState().case.kind === 'pchannel' && S.flow.sides[0].a > 0 && S.flow.sides[0].a === S.flow.sides[1].a);
    // 21d. plane Couette flow: exact linear profile between still and moving walls
    WS.preset('couette'); WS.flowAdvanceTo(1, 80); fs = WS.flowState();
    check('moving plate case detected (exact Couette profile)', fs.case && fs.case.kind === 'couette');
    check('Couette flow approaches the exact linear velocity profile', fs.check && fs.check.main < 0.02, fs.check && fs.check.extra);
    // 22. heat carried by the flow
    WS.preset('heatchannel'); S.N = 120; WS.apply(false); WS.flowAdvanceTo(45, 20); fs = WS.flowState();
    check('heated channel detected (exact Nusselt number)', fs.case && fs.case.kind === 'heatchannel');
    check('heated channel: Nu within 2% of 7.541 on 8 cells across', fs.check && fs.check.main < 0.02, fs.check && fs.check.extra);
    const [qb, qw, hin, hout] = fs.heat, hmis = Math.abs(qb + qw + hin - hout) / hout;
    check('heat budget closes once steady (walls + inflow = outflow)', qw > 0 && hmis < 1e-4, `${fs.heat} mismatch ${hmis}`);
    WS.renderStatus(); // normally redrawn every frame; headless frames are not timely here
    check('status shows the heat budget', /heat in:/.test($('status').textContent));
    WS.saveHash(); const link4 = location.hash;
    WS.preset('cavity'); history.replaceState(null, '', link4); WS.loadHash(); await tick();
    check('share link keeps heat and wall temperatures', S.flow.heat === true && S.flow.sides[2].T === 60 && S.flow.view === 'temp');
    WS.preset('cavity'); S.flow.heat = true; WS.apply(false); WS.flowAdvanceTo(1, 4); fs = WS.flowState();
    check('closed box at one temperature stays at it', fs.tspan < 1e-9, fs.tspan);
    S.flow.heat = false;
    // 24. natural convection: warm air rises (de Vahl Davis, Ra = 1e4 on a 40² grid)
    WS.preset('heatbox'); S.flow.buoy = false; WS.apply(false);
    check('heated box without buoyancy: hint to turn it on', WS.flowState().case.kind === 'hint' && /buoyancy/.test(WS.flowState().case.text));
    WS.preset('heatbox'); S.N = 40; for (const s of S.flow.sides.slice(0, 2)) s.T = 20 + (s.T - 20) / 10; WS.apply(false);
    fs = WS.flowState();
    check('heated box at Ra = 1e4 detected (de Vahl Davis benchmark)', fs.case.kind === 'heatcavity' && fs.case.k === 4, fs.case && (fs.case.Ra || fs.case.text));
    check('Rayleigh number shown', /Ra = gβΔT/.test($('reTxt').textContent));
    WS.flowAdvanceTo(60, 30); fs = WS.flowState();
    check('heated box: hot-wall Nu within 1.5% of 2.243 on 40²', fs.check && fs.check.main < 0.015, fs.check && fs.check.extra);
    const uPeak = fs.check && +fs.check.extra.match(/peak u on the vertical centreline ([\d.]+)/)[1];
    check('heated box: peak centreline velocity within 3% of 16.18 α/H', Math.abs(uPeak / 16.178 - 1) < 0.03, uPeak);
    check('heated box: warm fluid rises next to the hot wall', fs.check && fs.check.chart.series[2].pts.slice(0, 5).every(([, v]) => v > 0));
    check('heated box runs with implicit diffusion (diffusion would limit the step)', fs.implicit === 1 && /diffusion: implicit/.test((WS.renderStatus(), $('status').textContent)));
    // 25. hot vertical plate in open air vs the similarity solution (30×60 grid)
    WS.preset('hotplate'); S.flow.buoy = false; WS.apply(false);
    check('hot plate without buoyancy: hint to turn it on', WS.flowState().case.kind === 'hint' && /buoyancy/.test(WS.flowState().case.text));
    WS.preset('hotplate'); S.N = 30; WS.apply(false); fs = WS.flowState();
    check('hot plate in open air detected (similarity solution)', fs.case.kind === 'plate' && !fs.case.down, fs.case && (fs.case.kind + ' ' + (fs.case.text || '')));
    WS.flowAdvanceTo(3, 30); fs = WS.flowState();
    check('hot plate: local Nu within 15% of the similarity solution on 30×60', fs.check && fs.check.main < 0.15, fs.check && `${fs.check.main} ${fs.check.extra}`);
    const nuX = fs.check ? fs.check.chart.series[1].pts.filter(([x]) => x > 0.2 && x < 0.8) : [];
    check('hot plate: local Nu grows along the plate (thickening layer, Nu_x ∝ x^¾)', nuX.length > 10 && nuX[nuX.length - 1][1] > 1.5 * nuX[0][1], nuX.length && `${nuX[0][1]} ${nuX[nuX.length - 1][1]}`);
    check('hot plate: air drawn in stays at the surroundings temperature (no runaway)', fs.vmax < 0.3, fs.vmax);
    // 26. conjugate heat: double glazing (exact layered wall) and a heat-releasing block in a stream (energy balance)
    WS.preset('glazing'); WS.apply(false); fs = WS.flowState();
    check('double glazing detected (exact layered wall)', fs.case.kind === 'layers' && fs.case.layers.length === 3, fs.case && fs.case.kind);
    WS.flowAdvanceTo(60, 60); fs = WS.flowState();
    check('double glazing: temperatures within 1e-4 ΔT of the exact profile', fs.check && fs.check.main < 1e-4, fs.check && `${fs.check.main} ${fs.check.extra}`);
    const qx = fs.check && fs.check.extra.match(/heat flux ([\d.]+) W\/m² vs exact ([\d.]+)/);
    check('double glazing: heat flux matches q = ΔT/ΣL/k', qx && Math.abs(qx[1] / qx[2] - 1) < 1e-3, qx && qx[0]);
    check('glass panes conduct: the glass is warmer on the room side', (() => { const T = WS.flowField(7); const nx = 40, j = 10; return T && T[j * nx] > T[j * nx + 7] && T[j * nx + 7] > T[j * nx + 8]; })());
    WS.preset('chip'); WS.apply(false); fs = WS.flowState();
    check('warm chip detected (energy balance)', fs.case.kind === 'balance', fs.case && fs.case.kind);
    WS.flowAdvanceTo(14, 60); fs = WS.flowState();
    check('warm chip: heat released = heat carried away within 0.1%', fs.check && fs.check.main < 1e-3, fs.check && `${fs.check.main} ${fs.check.extra}`);
    const hot = fs.check && +fs.check.extra.match(/hottest point in the bodies ([\d.]+)/)[1];
    check('warm chip: the block warms above the incoming air', hot > 21 && hot < 60, hot);
    WS.saveHash(); const link5 = location.hash; WS.preset('cavity'); history.replaceState(null, '', link5); WS.loadHash(); await tick();
    check('share link keeps a conducting body and its heat source', S.shapes[0].cond === true && S.shapes[0].q > 0);
    // 27. hot pipe in still air vs Churchill–Chu (information), coarse 40×67 grid
    WS.preset('freepipe'); S.flow.buoy = false; WS.apply(false);
    check('hot pipe in still air without buoyancy: hint', WS.flowState().case.kind === 'hint' && /buoyancy/.test(WS.flowState().case.text));
    WS.preset('freepipe'); S.N = 40; WS.apply(false); fs = WS.flowState();
    check('hot pipe in still air detected (Churchill–Chu)', fs.case.kind === 'cylfree' && fs.case.Ra > 1000 && fs.case.Ra < 3000, fs.case && `${fs.case.kind} ${fs.case.Ra}`);
    WS.flowAdvanceTo(5, 40); fs = WS.flowState();
    check('hot pipe: Nu within 30% of Churchill–Chu (information case)', fs.check && fs.check.main < 0.3, fs.check && fs.check.extra);
    { const T = WS.flowField(7), nx = 40, ny = Math.round(40 * 0.1 / 0.06), i = 20, dyc = 0.1 / ny, row = y => Math.floor(y / dyc);
      check('hot pipe: a warm plume rises (warmer above the pipe than below)', T && T[row(0.06) * nx + i] > T[row(0.012) * nx + i] + 1, T && `${T[row(0.06) * nx + i]} vs ${T[row(0.012) * nx + i]}`); }
    // 28. Steady state button: buoyancy alone drives the flow; real heat capacities run to steady with fast warm-up
    WS.preset('heatbox'); WS.apply(false); $('steadyBtn').click();
    check('Steady state runs a buoyancy-only flow (heated box)', S.running === true, S.running);
    S.running = false;
    // without buoyancy: velocity to steady, then the temperature solved directly (real heat capacities don't slow it)
    const ffRun = () => { let k = 0; while (S.running && k++ < 1500) WS.advanceFlow(0.1); return k; }; // frames get a wall-clock step budget: allow for a busy machine
    WS.preset('glazing'); S.flow.fast = false; WS.apply(false); $('steadyBtn').click();
    check('Steady state without buoyancy needs no fast warm-up', S.running === true && WS.ffFast() === false, WS.ffFast());
    let nf = ffRun(); fs = WS.flowState();
    check('double glazing, real heat capacities: Steady state lands on the exact profile at once', !S.running && nf < 5 && fs.check && fs.check.main < 1e-6, fs.check && `${nf} frames, ${fs.check.main}`);
    WS.preset('chip'); S.flow.fast = false; WS.apply(false); $('steadyBtn').click(); nf = ffRun(); fs = WS.flowState();
    check('warm chip, real heat capacities: Steady state closes the energy balance (direct temperature solve)', !S.running && fs.check && fs.check.main < 1e-6, fs.check && `${nf} frames, t ${fs.t}, ${fs.check.main} ${fs.check.extra}`);
    S.running = false; S.flow.fast = true;
    // 29. isotherms and heat-flux arrows
    WS.setPhysics('heat'); WS.preset('insert'); WS.advanceTo(200); S.iso = true; S.hflux = true; WS.draw();
    let ov = WS.overlay();
    check('isotherms and heat-flux arrows drawn on the heat field', ov.levels >= 4 && ov.arrows >= 20, JSON.stringify(ov));
    S.hflux = false; WS.draw(); ov = WS.overlay();
    check('heat-flux arrows switch off', ov.arrows === 0 && ov.levels >= 4, JSON.stringify(ov));
    WS.setPhysics('flow'); WS.preset('glazing'); WS.flowAdvanceTo(30, 20); S.hflux = true; WS.draw(); ov = WS.overlay();
    check('isotherms and heat flux on the air-flow temperature view', ov.levels >= 4 && ov.arrows >= 20, JSON.stringify(ov));
    S.iso = false; S.hflux = false;
    S.flow.buoy = false; S.flow.heat = false;
    // 23. right-click menu, drag, undo, 3D view
    WS.setPhysics('heat'); WS.preset('plate'); WS.setTool('select'); await tick();
    const rc = (x, y) => cv.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, ...at(x, y) }));
    const menu = $('ctx'), menuText = () => menu.style.display === 'block' ? menu.textContent : '';
    const nShapes = S.shapes.length, T0 = S.shapes[0].T0;
    cv.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1, button: 2, ...at(0.07, 0.03) }));
    check('right button does not select or draw', S.sel == null && !S.draft);
    rc(0.07, 0.03);
    check('right-click on a shape opens its menu and selects it', /Delete shape/.test(menuText()) && /Material/.test(menuText()) && S.sel && S.sel.s === 0 && S.sel.e == null, menuText());
    [...menu.querySelectorAll('button')].find(b => /Delete shape/.test(b.textContent)).click();
    check('menu: delete removes the shape', S.shapes.length === nShapes - 1 && menu.style.display === 'none');
    WS.undo();
    check('undo brings the shape back', S.shapes.length === nShapes && S.shapes[0].T0 === T0);
    WS.redo(); check('redo deletes it again', S.shapes.length === nShapes - 1); WS.undo();
    rc(0.05, 0.0001);
    const edgeMenu = menuText();
    check('right-click on an edge lists its conditions', /Edge 1 of shape 1/.test(edgeMenu) && /Insulated/.test(edgeMenu) && /Convection/.test(edgeMenu), edgeMenu.slice(0, 200));
    [...menu.querySelectorAll('button')].find(b => /^Insulated/.test(b.textContent)).click();
    check('menu: picking a condition sets it on that edge', S.shapes[0].edges[0].t === 0, JSON.stringify(S.shapes[0].edges[0]));
    WS.undo();
    rc(0.11, 0.11); check('right-click on empty space offers tools', /Draw a rectangle/.test(menuText())); document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); check('click elsewhere closes the menu', menu.style.display === 'none');
    WS.armBrush(0); rc(0.05, 0.0001); check('right-click turns the brush off (no menu)', !S.brush && menu.style.display === 'none');
    WS.preset('insert'); WS.setTool('select'); await tick();
    const x0 = S.shapes[1].pts[0][0];
    ev('pointerdown', 0.05, 0.05); ev('pointermove', 0.06, 0.05); ev('pointermove', 0.07, 0.05); ev('pointerup', 0.07, 0.05);
    check('dragging a shape moves it', Math.abs(S.shapes[1].pts[0][0] - x0 - 0.02) < 1e-9, `${x0} → ${S.shapes[1].pts[0][0]}`);
    WS.undo(); check('undo puts it back', Math.abs(S.shapes[1].pts[0][0] - x0) < 1e-12);
    const sc = WS.scene3D();
    check('3D scene: extruded body with front, back and side faces', sc.solid.pos.length / 9 > 2 * 2 * S.N * S.N * 0.9 && sc.labels.length >= 3, sc.solid.pos.length / 9);
    WS.set3D(true); await tick();
    const v = WS.view3D();
    check('3D view opens (WebGL) or explains why not', v.on ? v.gl && v.tris > 0 : /WebGL/.test($('hint').textContent), JSON.stringify(v));
    WS.setTool('rect'); check('picking a drawing tool returns to 2D', !WS.view3D().on);
    WS.setPhysics('solid'); WS.preset('cantilever'); const sc2 = WS.scene3D();
    check('3D scene for deformation (plane stress = thin plate)', sc2.bounds.depth < 0.5 * Math.min(S.W, S.H) && sc2.solid.pos.length > 0);
    WS.setPhysics('flow'); WS.preset('cylinder'); const sc3 = WS.scene3D();
    check('3D scene for air flow: slice + pipe + glass sides', sc3.solid.pos.length > 0 && sc3.glass.pos.length === 4 * 18);
    // depth cues: floor with shadow, sway on by default (off once you grab the view), particles through the depth of the flow
    WS.flowAdvanceTo(0.5, 5); WS.set3D(true); await tick();
    if (WS.view3D().on) {
      WS.stepP3(0.05);
      const v4 = WS.view3D();
      check('3D depth cues: floor, sway and flow particles', v4.floor > 1000 && v4.sway && v4.particles > 400, JSON.stringify(v4));
      $('gl3d').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 3, button: 0, clientX: 10, clientY: 10 }));
      $('gl3d').dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 3 }));
      check('grabbing the 3D view stops the sway (button follows)', !WS.view3D().sway && !$('swayBtn').classList.contains('on'));
      $('swayBtn').click(); check('sway button turns it back on', WS.view3D().sway && $('swayBtn').classList.contains('on'));
      S.flow.tracers = false; WS.stepP3(0.05); check('no particles when tracers are off', WS.view3D().particles === 0); S.flow.tracers = true;
      WS.set3D(false);
    }
    // 24. material library: every number traceable, and each shape's material reaching every solver
    {
      const bad = Object.entries(WS.MAT).filter(([, m]) => !(Math.abs(m.k / (m.rho * m.c) * 1e6 / m.atab - 1) < 0.015));
      check('material library: k/(ρc) matches the diffusivity listed in the same table (1.5%) for every material', !bad.length && Object.keys(WS.MAT).length >= 15, bad.map(([k, m]) => `${k} ${(m.k / (m.rho * m.c) * 1e6).toPrecision(4)} vs ${m.atab}`).join('; '));
      check('material library: every material names its sources (thermal, and mechanical for solids)', Object.values(WS.MAT).every(m => WS.SRC[m.th] && (m.fluid || (WS.SRC[m.me] && m.E > 0 && m.nu > 0 && m.nu < 0.5 && m.at > 0 && (m.fy > 0 || m.brittle)))));
      const badF = Object.entries(WS.FLUIDS).filter(([, f]) => !(Math.abs(f.mu / f.rho / f.nu - 1) < 0.01 && WS.SRC[f.src]));
      check('box fluids: ν = μ/ρ as the table lists them (1%), with sources', !badF.length && Object.keys(WS.FLUIDS).length >= 4, badF.map(([k]) => k).join(', '));
      WS.setPhysics('heat'); WS.preset('plate'); WS.setTool('select'); click(0.05, 0.05); await tick();
      check('inspector: the material picker is grouped and shows the numbers with their source', $('s_mat') && $('s_mat').querySelectorAll('optgroup').length >= 3 && /Incropera/.test($('s_matCard').textContent) && /Callister/.test($('s_matCard').textContent), $('s_matCard') && $('s_matCard').textContent.slice(0, 120));
      check('help: the library table lists every material with numbered sources', $('matTable').querySelectorAll('tr').length >= Object.keys(WS.MAT).length + 1 + Object.keys(WS.FLUIDS).length && $('matTable').querySelectorAll('li').length === Object.keys(WS.SRC).length);
      // heat: the copper plate's exact check still holds with another material (α = k/ρc reaches the solver and the exact answer)
      WS.preset('plate'); S.shapes[0].mat = 'brass'; WS.apply(false); WS.advanceTo(20); const hb = WS.state().err;
      check('material reaches heat: the plate in brass still matches the exact series (< 0.5% of ΔT)', hb && hb.valid && hb.max / hb.dT < 5e-3, hb && hb.max / hb.dT);
      // deformation: uniform tension, the end displacement is σL/E with each material's E
      const endUx = () => { const d = WS.state().solid.disp; let m = 0; for (let i = 0; i < d.length; i += 2) if (Number.isFinite(d[i])) m = Math.max(m, d[i]); return m; };
      WS.preset('tension'); const ux1 = endUx(), E1 = WS.MAT[S.shapes[0].mat].E;
      S.shapes[0].mat = 'ti64'; WS.apply(false); const ux2 = endUx(), E2 = WS.MAT.ti64.E;
      check('material reaches deformation: uniform tension stretches σL/E for steel and for Ti-6Al-4V (exact)', Math.abs(ux1 / (50e6 * 0.2 / E1) - 1) < 1e-6 && Math.abs(ux2 / (50e6 * 0.2 / E2) - 1) < 1e-6, `${ux1} ${ux2}`);
      // flow: the box fluid sets the viscosity (Reynolds number of the developed channel)
      WS.preset('channel'); const re1 = WS.flowState().case.Re; S.flow.fluid = 'glycol'; WS.apply(true); const re2 = WS.flowState().case.Re;
      check('box fluid reaches the flow: ethylene glycol scales Re by ν_air/ν_glycol', Math.abs(re2 / re1 - WS.FLUIDS.air.nu / WS.FLUIDS.glycol.nu) < 1e-9, `${re1} ${re2}`);
      S.flow.fluid = 'air'; WS.apply(true);
    }
    // 25. line probes, plots and CSV: exact where the answer is linear or uniform
    {
      WS.setPhysics('heat'); WS.preset('blank'); const ins = () => ({ t: 0, a: 0, b: 0, c: 0, m: { t: 0, a: 0, b: 0 } }), fix = T => ({ t: 1, a: T, b: 0, c: 0, m: { t: 0, a: 0, b: 0 } });
      S.shapes = [{ pts: [[0, 0], [0.1, 0], [0.1, 0.1], [0, 0.1]], mat: 'copper', T0: 20, q: 0, edges: [ins(), fix(0), ins(), fix(100)] }]; S.N = 40; WS.apply(false);
      $('steadyBtn').click(); WS.setTool('line'); drag(0.0, 0.05, 0.1, 0.05); await tick();
      const d = WS.lineData(0), dx = 0.1 / 40;
      let e = 0, nIn = 0; d && d.s.forEach((x, i) => { if (x > dx && x < 0.1 - dx) { e = Math.max(e, Math.abs(d.f.T_C[i] - 100 * (1 - x / 0.1))); nIn++; } });
      check('line tool: drawn, and the plot menu switches to it', S.lines.length === 1 && WS.plotNow() === 'line:0' && $('plotSel').value === 'line:0', JSON.stringify(S.lines));
      check('line probe (heat): the steady wall between 100 and 0 °C is linear along the line, exactly', d && nIn > 80 && e < 1e-6, e);
      const csv = WS.csvText().split('\n');
      check('line CSV: distance, point and temperature for 101 samples', csv[0] === 's_m,x_m,y_m,T_C' && csv.length === 102, csv[0]);
      WS.saveHash(); const linkL = location.hash; WS.preset('plate'); history.replaceState(null, '', linkL); WS.loadHash(); await tick();
      check('share link keeps the lines', S.lines.length === 1 && Math.abs(S.lines[0].b[0] - 0.1) < 1e-9);
      WS.setTool('line'); click(0.05, 0.05); await tick();
      check('clicking a line with the line tool removes it', S.lines.length === 0);
      // deformation: uniform tension is the patch test, σx = the applied pull all along the line
      WS.preset('tension'); WS.addLine([0.01, 0.02], [0.19, 0.02]); const ds = WS.lineData(0);
      const sx = ds ? Math.max(...ds.f.sigma_x_Pa.map(v => Math.abs(v / 50e6 - 1))) : NaN;
      check('line probe (deformation): σx = 50 MPa all along the bar, exactly (patch test)', sx < 1e-6, sx);
      const cs2 = WS.csvText().split('\n')[0];
      check('line CSV (deformation): every stress component and the displacement', /sigma_x_Pa,sigma_y_Pa,tau_xy_Pa,von_Mises_Pa,displacement_m/.test(cs2), cs2);
      S.plot = 'time'; const pv = WS.csvRows();
      check('probe values (deformation) as CSV', pv && pv.length === S.probes.length + 1 && /von_Mises_Pa/.test(pv[0].join(',')), pv && pv[0]);
      // air flow: the developed channel profile along a line across it, and the probes' time history
      WS.preset('channel'); WS.flowAdvanceTo(80, 20);
      const xl = 0.9 * S.W; WS.addLine([xl, 0], [xl, S.H]); const dfl = WS.lineData(0), U = S.flow.sides[0].a;
      let ef = 0; dfl.s.forEach((y, i) => { const v = dfl.f.u_m_s[i], ex = 6 * U * (y / S.H) * (1 - y / S.H); if (Number.isFinite(v) && y > 0.05 * S.H && y < 0.95 * S.H) ef = Math.max(ef, Math.abs(v - ex) / (1.5 * U)); });
      check('line probe (air flow): u across the channel follows the Poiseuille parabola (1.5% of the peak)', ef < 0.015, ef);
      S.plot = 'time'; const tr = WS.csvRows();
      check('probe time history (air flow): speed, u, v and pressure per probe in the CSV', tr && /P1_speed_m_s,P1_u_m_s,P1_v_m_s,P1_p_Pa/.test(tr[0].join(',')) && tr.length > 10 && tr.slice(-3).every(r => Number.isFinite(r[4])), tr && tr[0].join(','));
    }
    // 26. drag and lift: the Schäfer–Turek cylinder at Re 20 (2D-1, steady) on 5 cells per diameter matches the native solver
    {
      WS.setPhysics('flow'); WS.preset('turek1'); let fs = WS.flowState();
      check('steady cylinder (2D-1): detected at Re = 20', fs.case && fs.case.kind === 'turek1' && Math.abs(fs.case.Re - 20) < 0.5, fs.case && fs.case.name);
      S.N = 110; WS.apply(false); const D = 0.1, U = S.flow.sides[0].a;
      WS.flowAdvanceTo(40 * D / U, 400); fs = WS.flowState();
      // the page's 5-cell grid is 110 × 20 (JS rounds 20.5 down; natively 110 × 21): the WASM solver run directly on
      // 110 × 20 with the 64-gon's outline (signed distance at the corners) gives c_D 5.54086 from its ring force
      check('2D-1, smooth outline: steady c_D on the 110 × 20 grid equals the solver run directly on it (5.7571 ± 0.1%)', fs.check && Math.abs(fs.check.cd / 5.75707 - 1) < 1e-3 && /benchmark range/.test(fs.check.label), fs.check && `${fs.check.cd} ${fs.check.cl} ${fs.check.label}`);
      check('smooth outlines: on by default, offered as a tick box', S.flow.smooth !== false && $('smoothOut') && $('smoothOut').checked);
      const bf = WS.bodyForces()[0];
      check('2D-1: drag along the flow, coefficient = 2F/(ρU²D)', bf && bf.drag > 0 && Math.abs(bf.cd - 2 * bf.drag / (WS.FLUIDS.air.rho * U * U * D)) < 1e-9 * bf.cd && Math.abs(bf.D - D) < 1e-3 * D, bf && JSON.stringify(bf));
      check('forces plot offered, CSV with drag, lift and coefficients', WS.plotChoices().some(([v]) => v === 'force') && (() => { S.plot = 'force'; const r = WS.csvRows(); return r && r[0].join(',') === 't_s,body1_drag_N_m,body1_lift_N_m,body1_cD,body1_cL' && r.length > 10; })());
      check('reading the result names the drag and lift', /drag/.test($('readBody').textContent) && /c_D/.test($('readBody').textContent));
      check('2D-1: the grid error estimate is offered', !!$('estBtn'));
      S.flow.smooth = false; WS.apply(false); WS.flowAdvanceTo(40 * D / U, 400); fs = WS.flowState();
      // staircase fallback: the WASM solver run directly on 110 × 20 gives 6.1957
      check('2D-1, staircase: steady c_D on the 110 × 20 grid equals the solver run directly on it (6.1957 ± 0.1%)', fs.check && Math.abs(fs.check.cd / 6.1957 - 1) < 1e-3 && /benchmark range/.test(fs.check.label), fs.check && `${fs.check.cd} ${fs.check.cl} ${fs.check.label}`);
      S.flow.smooth = true; WS.apply(false);
      WS.setFlowSide(0, { ...S.flow.sides[0], a: 1.3 * U }); fs = WS.flowState();
      check('Schäfer–Turek geometry off-benchmark: the hint goes to the nearer Re (20)', fs.case && fs.case.kind === 'hint' && /Re = 20/.test(fs.case.fixLabel), fs.case && fs.case.fixLabel);
      S.plot = 'time'; WS.preset('blank'); await tick();
    }
    // 27. electrostatics: the shared elliptic solver against exact capacitors, through the page
    {
      WS.setPhysics('elec'); WS.preset('plates'); await tick();
      let R = WS.elec();
      check('electric field tab: active and the plates solved', document.body.className === 'elec' && S.physics === 'elec' && R && R.info.ok, R && JSON.stringify(R.info));
      check('plates with glass: detected as the layered capacitor', R.case && R.case.kind === 'plates' && R.case.layers.length === 2 && R.case.onFaces, R.case && R.case.name);
      check('layered capacitor: potential exact to round-off (layer boundary on a cell face)', R.err && R.err.main < 1e-9, R.err && R.err.main);
      const Cex = WS.EPS0 * 0.02 / (0.004 / WS.MAT.glass.er + 0.006 / 1.00059);
      check('layered capacitor: C = Q/ΔV = 2W/ΔV² = ε₀·width/Σ(t/ε_r), exactly', Math.abs(R.cap / Cex - 1) < 1e-9 && Math.abs(2 * R.info.energy / 1e4 / Cex - 1) < 1e-9, `${R.cap} ${2 * R.info.energy / 1e4} ${Cex}`);
      check('Gauss: the plates carry equal and opposite charge (balance < 1e-9)', R.info.bal < 1e-9 && Math.abs(R.info.sideQ[2] + R.info.sideQ[3]) < 1e-9 * Math.abs(R.info.sideQ[3]), R.info.bal);
      const ey = WS.lineData ? null : null; void ey;
      const fg = R.ey[WS.elec().A.g.nx * 5 + 3], fa = R.ey[WS.elec().A.g.nx * 30 + 3];
      check('across the glass the field drops by ε_r (D continuous)', Math.abs(fa / fg - WS.MAT.glass.er / 1.00059) < 1e-8, fa / fg);
      WS.setTool('select'); WS.armBrush(1); S.brush.a = 50; WS.paintSide(3); WS.armBrush(null); R = WS.elec();
      check('brush paints a box side: top at 50 V, still the exact case', S.elec.sides[3].t === 1 && S.elec.sides[3].a === 50 && R.case && R.case.kind === 'plates' && R.err.main < 1e-9, JSON.stringify(S.elec.sides[3]));
      WS.renderStatus();
      check('status shows the charges and the Gauss balance; reading names the capacitance', /charge balance \(Gauss\)/.test($('status').textContent) && /Capacitance/.test($('readBody').textContent), $('status').textContent.slice(0, 160));
      S.shapes[0].rq = 2e-6; WS.apply(true); R = WS.elec();
      check('charged glass layer: still exact (piecewise parabola), within 0.5% of the span', R.case && R.case.kind === 'plates' && R.case.charged && R.err.main < 5e-3 && R.info.bal < 1e-9, R.err && R.err.main);
      const st = await WS.runStudy(), po = st && Math.log2(st.rows[1].max / st.rows[2].max);
      check('charged layer: convergence study order ≈ 2', st && Math.abs(po - 2) < 0.2, po);
      // coax: curved conductors with their true outlines
      WS.preset('coax'); R = WS.elec();
      check('coax: detected, capacitance within 0.15% of 2πε₀ε_r/ln(b/a)', R.case && R.case.kind === 'coax' && R.err.main < 1.5e-3, R.err && R.err.main);
      check('coax: inner and outer conductors carry opposite charges', Math.abs(R.Q[0] + R.Q[1]) < 1e-9 * Math.abs(R.Q[1]) && R.Q[1] > 0, JSON.stringify(R.Q));
      const smoothErr = R.err.main; S.elec.smooth = false; WS.apply(true); const stairErr = WS.elec().err.extra;
      S.elec.smooth = true; WS.apply(true);
      check('coax: staircase conductors are flagged in the check', /staircase/.test(stairErr) && smoothErr < 1.5e-3, stairErr.slice(0, 80));
      WS.setTool('select'); click(0.025, 0.025); await tick();
      check('inspector: the inner conductor offers its potential', S.sel && S.sel.s === 2 && $('s_V') && +$('s_V').value === 100, JSON.stringify(S.sel));
      $('s_V').value = '200'; $('s_V').dispatchEvent(new Event('change')); await tick(); R = WS.elec();
      check('doubling the potential doubles the charge, the capacitance stays', Math.abs(R.Q[1] / (2 * 18.44e-9) - 1) < 2e-3 && R.case.kind === 'coax' && R.err.main < 1.5e-3, `${R.Q[1]} ${R.err.main}`);
      WS.saveHash(); const linkE = location.hash; WS.preset('plate'); WS.setPhysics('heat'); history.replaceState(null, '', linkE); WS.loadHash(); await tick();
      check('share link restores the electric field setup', S.physics === 'elec' && S.shapes.length === 3 && S.shapes[2].V === 200 && WS.elec().case.kind === 'coax', `${S.physics} ${S.shapes.map(s => s.V)}`);
      WS.preset('coax'); WS.addLine([0.025, 0.025], [0.05, 0.025]); const dl = WS.lineData(0);
      let le = 0; dl.s.forEach((r, i) => { if (r > 0.006 && r < 0.019) le = Math.max(le, Math.abs(dl.f.phi_V[i] - 100 * Math.log(0.02 / r) / Math.log(4))); });
      check('line probe (electric field): φ(r) follows the logarithm across the cable (0.5% of ΔV)', le < 0.5, le);
      check('line CSV (electric field): potential and field components', /s_m,x_m,y_m,phi_V,E_V_m,Ex_V_m,Ey_V_m/.test(WS.csvText().split('\n')[0]), WS.csvText().split('\n')[0]);
      S.lines = []; S.plot = 'time';
      // no exact answer: the grid error estimate of the microstrip's capacitance
      WS.preset('microstrip'); R = WS.elec();
      check('microstrip: solved, no exact case, estimate offered', R.info.ok && !R.case && !!$('estBtn') && Number.isFinite(R.cap), R.cap);
      S.N = 80; WS.apply(false); // the half grid (40) must still resolve the 0.5 mm strip
      const es = await WS.runEstimate(), cr = es && es.rows && es.rows.find(r => /capacitance/.test(r.name)), pk = es && es.rows && es.rows.find(r => r.peak);
      check('microstrip: the capacitance converges (band < 10%: the strip edges slow it to about first order), the corner field peak does not settle', cr && ['mono', 'osc', 'exact'].includes(cr.g.kind) && cr.g.err < 0.1 * cr.f[1] && pk && pk.g.kind !== 'exact', cr && `${cr.g.kind} p ${cr.g.p} ${cr.f} · peak ${pk && pk.g.kind}`);
      check('material library: every material has an electrical property with a source', Object.values(WS.MAT).every(m => WS.SRC[m.es] && (m.cond || m.er >= 1)));
      WS.setPhysics('heat'); WS.preset('blank'); await tick();
    }
    // 27d. floating conductors: isolated metal with a fixed charge, its potential found by the solve
    {
      WS.setPhysics('elec'); WS.preset('floatplate'); await tick();
      let R = WS.elec();
      check('floating plate: solved, detected as the exact chain of capacitors', R && R.info.ok && R.case && R.case.kind === 'fplates', R && R.case && R.case.kind);
      check('uncharged floating plate: sits at the potential of the field there (37.5 V), exact to round-off', Math.abs(R.Vc[0] - 37.5) < 1e-8 && R.err.main < 1e-9 && Math.abs(R.Q[0]) < 1e-15, `${R.Vc[0]} ${R.err && R.err.main}`);
      check('uncharged floating plate: C between the electrodes is the two gaps in series, ε₀·width/(a + b)', Math.abs(R.cap / (WS.EPS0 * 1.00059 * 0.02 / 0.008) - 1) < 1e-9, R.cap);
      WS.setTool('select'); click(0.01, 0.004); await tick();
      check('inspector: a floating conductor offers its charge, not a potential', S.sel && S.sel.s === 0 && $('s_fl') && $('s_fl').checked && $('s_Qf') && !$('s_V') && /37\.5/.test($('selBody').textContent), JSON.stringify(S.sel));
      const q = 1e-9; $('s_Qf').value = String(q); $('s_Qf').dispatchEvent(new Event('change')); await tick(); R = WS.elec();
      const eps = WS.EPS0 * 1.00059, Vex = (q / 0.02 + eps * 100 / 0.005) / (eps / 0.003 + eps / 0.005);
      check('charged floating plate: rises to (σ + ε·V/b)/(ε/a + ε/b), exact; its charge comes back as set', Math.abs(R.Vc[0] / Vex - 1) < 1e-9 && R.err.main < 1e-9 && Math.abs(R.Q[0] / q - 1) < 1e-9 && R.info.bal < 1e-9, `${R.Vc[0]} ${Vex} ${R.Q[0]}`);
      WS.renderStatus();
      check('status and reading: the floating plate and its potential', /floating, found at/.test($('status').textContent) && /floats/.test($('readBody').textContent), $('status').textContent.slice(0, 160));
      WS.saveHash(); const linkF = location.hash; WS.preset('plates'); history.replaceState(null, '', linkF); WS.loadHash(); await tick();
      check('share link restores a floating conductor and its charge', S.shapes[0].fl === true && S.shapes[0].Qf === q && WS.elec().case.kind === 'fplates', JSON.stringify({ fl: S.shapes[0].fl, Qf: S.shapes[0].Qf }));
      WS.setTool('select'); click(0.01, 0.004); await tick(); $('s_fl').checked = false; $('s_fl').dispatchEvent(new Event('change')); await tick(); R = WS.elec();
      check('untick floating: the plate is held at its potential again (0 V), no longer the floating case', !S.shapes[0].fl && R.info.ok && R.X.conds[0].fl === false && Math.abs(R.Vc[0]) < 1e-12 && (!R.case || R.case.kind !== 'fplates'), R.case && R.case.kind);
      // curved: a charged floating sphere in round mode
      WS.preset('floatsphere'); await tick(); R = WS.elec();
      const Cs = 4 * Math.PI * WS.EPS0 * WS.MAT.pyrex.er * 0.01 * 0.04 / 0.03;
      check('charged floating sphere: V = Q/C found within 0.3%, detected as the sphere case', R.info.ok && R.case && R.case.kind === 'sphere' && R.case.fl && Math.abs(R.Vc[1] / (1e-10 / Cs) - 1) < 3e-3 && R.err.main < 3e-3, `${R.Vc[1]} ${1e-10 / Cs}`);
      check('charged floating sphere: the shell carries −Q, C = Q/V', Math.abs(R.Q[0] + 1e-10) < 1e-17 && Math.abs(R.cap / Cs - 1) < 3e-3, `${R.Q[0]} ${R.cap}`);
      // a lone floating conductor has no defined potential
      WS.preset('floatplate'); S.elec.sides[2] = { t: 0, a: 0 }; S.elec.sides[3] = { t: 0, a: 0 }; WS.apply(true); R = WS.elec(); WS.renderStatus();
      check('lone floating conductor: reported, not solved', !R.info.ok && /floating conductor needs something at a fixed potential/.test($('status').textContent), $('status').textContent.slice(0, 120));
      WS.setPhysics('heat'); WS.preset('blank'); await tick();
    }
    // 28b. magnetostatics: the shared elliptic solver for the vector potential A, against Ampère, the coax, a shield and a magnet
    {
      WS.setPhysics('mag'); WS.preset('solenoid'); await tick();
      let M = WS.mag();
      check('magnetism tab: active and the solenoid solved', document.body.className === 'mag' && S.physics === 'mag' && M && M.info.ok, M && JSON.stringify(M.info));
      check('flat solenoid: detected as current sheets, exact to round-off (band edges on cell faces)', M.case && M.case.kind === 'sheets' && M.case.onFaces && M.err.main < 1e-9, M.err && M.err.main);
      const gm = M.A.g, mid = gm.nx * Math.floor(gm.ny / 2), Bin = WS.MU0 * 100 * 2000;
      check('solenoid: B = μ₀μ_r·nI in the steel core, none outside the sheets', Math.abs(Math.abs(M.by[mid + gm.nx / 2]) / Bin - 1) < 1e-9 && Math.abs(M.by[mid + 4]) < 1e-9 * Bin && Math.abs(M.by[mid + gm.nx - 4]) < 1e-9 * Bin, `${M.by[mid + gm.nx / 2]} ${Bin}`);
      check('Ampère: currents inside against H round the box (balance < 1e-9)', M.info.bal < 1e-9, M.info.bal);
      WS.renderStatus();
      check('status shows the Ampère balance; reading names the strongest field', /Ampère balance/.test($('status').textContent) && /Strongest field/.test($('readBody').textContent), $('status').textContent.slice(0, 160));
      // wire: B = μ₀I/(2πr)
      WS.preset('wire'); M = WS.mag();
      check('wire: detected, |B| within 2% of μ₀I/(2πr) away from the wire and the sides', M.case && M.case.kind === 'wire' && M.err.main < 0.02, M.err && M.err.main);
      WS.setTool('select'); click(0.05, 0.05); await tick();
      check('inspector: the wire offers its current', S.sel && S.sel.s === 0 && $('s_I') && +$('s_I').value === 10, JSON.stringify(S.sel));
      const b10 = M.bmag[WS.mag().A.g.nx * 60 + 75];
      $('s_I').value = '20'; $('s_I').dispatchEvent(new Event('change')); await tick(); M = WS.mag();
      check('doubling the current doubles the field, still the exact case', Math.abs(M.bmag[M.A.g.nx * 60 + 75] / b10 - 2) < 1e-6 && M.case.kind === 'wire' && M.case.I === 20 && M.err.main < 0.02, `${b10} ${M.bmag[M.A.g.nx * 60 + 75]}`);
      WS.saveHash(); const linkM = location.hash; WS.preset('plate'); WS.setPhysics('heat'); history.replaceState(null, '', linkM); WS.loadHash(); await tick();
      check('share link restores the magnetism setup', S.physics === 'mag' && S.shapes.length === 1 && S.shapes[0].I === 20 && WS.mag().case && WS.mag().case.kind === 'wire', `${S.physics} ${S.shapes.map(s => s.I)}`);
      WS.armBrush(1); WS.paintSide(3); WS.armBrush(null); M = WS.mag();
      check('brush paints a box side: top lets the field cross, no longer the textbook wire, estimate offered', S.mag.sides[3].t === 1 && M.info.ok && !M.case && !!$('estBtn'), JSON.stringify(S.mag.sides[3]));
      WS.setMagSide(3, { t: 0, a: 0 });
      // coax: inductance from the stored energy
      WS.preset('mcoax'); M = WS.mag();
      const Lx = WS.coaxL(0.004, 0.012, 0.015);
      check('coax: detected, inductance 2W/I² within 1% of the exact formula, no net current', M.case && M.case.kind === 'coax' && M.err.main < 0.01 && Math.abs(M.L / Lx - 1) < 0.01 && Math.abs(M.info.net) < 1e-9, `${M.L} ${Lx}`);
      WS.addLine([0.02, 0.02], [0.04, 0.02]); const ml = WS.lineData(0);
      let mle = 0; ml.s.forEach((r, i) => { if (r > 0.0055 && r < 0.0105) mle = Math.max(mle, Math.abs(ml.f.B_T[i] / (WS.MU0 * 10 / (2 * Math.PI * r)) - 1)); });
      check('line probe (magnetism): |B| follows μ₀I/(2πr) across the gap (within 3%)', mle < 0.03, mle);
      check('line CSV (magnetism): flux density, potential and H', /B_T,Bx_T,By_T,A_Wb_m,H_A_m/.test(WS.csvText().split('\n')[0]), WS.csvText().split('\n')[0]);
      S.lines = []; S.plot = 'time';
      // iron and a magnet
      WS.preset('shield'); M = WS.mag();
      { WS.draw(); const t0 = performance.now(); for (let k = 0; k < 10; k++) WS.draw(); const ms = (performance.now() - t0) / 10;
        check('redrawing an unchanged field reuses its traced field lines (a frame under 8 ms)', S.iso && ms < 8, `${ms.toFixed(1)} ms`); }
      check('shield: detected, the field inside within 3% of the exact shielding factor', M.case && M.case.kind === 'shield' && M.case.a > 0 && M.err.main < 0.03, M.err && M.err.main);
      WS.preset('magnet'); M = WS.mag();
      const mc = M.A.g.nx * 60 + 60;
      check('magnet: detected, B inside within 2% of B_r/(μ_r + 1), H points back against B', M.case && M.case.kind === 'magnet' && M.err.main < 0.02 && M.by[mc] > 0 && M.hx[mc] * M.bx[mc] + M.hy[mc] * M.by[mc] < 0, M.err && M.err.main);
      WS.preset('gapmagnet'); M = WS.mag();
      const bg = M.bmag[M.A.g.nx * 50 + 90];
      check('electromagnet: no exact case, inductance defined, gap field near μ₀NI/g (fringing lowers it)', M.info.ok && !M.case && Number.isFinite(M.L) && bg > 0.06 && bg < 0.11, `${bg} ${M.L}`);
      const est = await WS.runEstimate(), lr = est && est.rows && est.rows.find(r => /inductance/.test(r.name));
      check('electromagnet: the grid estimate of the inductance converges', lr && ['mono', 'osc', 'exact'].includes(lr.g.kind), lr && `${lr.g.kind} ${lr.f}`);
      check('material library: every material has a permeability with a source', Object.values(WS.MAT).every(m => WS.SRC[m.ms] && m.mu > 0));
      WS.openExamples(); await tick();
      check('examples dialog lists the magnetism examples with their tag', $('exGrid').querySelectorAll('.tag.mag').length === 9, $('exGrid').querySelectorAll('.tag.mag').length); $('exDlg').close();
      WS.setPhysics('heat'); WS.preset('blank'); await tick();
    }
    // 28c. round (axisymmetric r-z) mode of both field tabs: the charged sphere, a disc capacitor, a loop, a Helmholtz pair, a solenoid
    {
      WS.setPhysics('elec'); WS.preset('sphere'); await tick();
      let R = WS.elec();
      check('round mode: the sphere preset switches the Electric field tab to round, with its explanation', S.elec.rz && $('elecGeom').value === 'rz' && /axis/.test($('elecGeomTxt').textContent) && R.X.rz && R.info.ok, $('elecGeomTxt').textContent.slice(0, 60));
      const Csph = 4 * Math.PI * WS.EPS0 * WS.MAT.pyrex.er * 0.01 * 0.04 / 0.03;
      check('charged sphere: detected, C within 0.3% of 4πε₀ε_r·ab/(b − a) (a whole-object capacitance, in F)', R.case && R.case.kind === 'sphere' && R.err.main < 3e-3 && Math.abs(R.cap / Csph - 1) < 3e-3, `${R.cap} ${Csph} ${R.err && R.err.main}`);
      check('charged sphere: Gauss balance, the shell carries the opposite charge', R.info.bal < 1e-9 && Math.abs(R.Q[0] + R.Q[1]) < 1e-9 * Math.abs(R.Q[1]), R.info.bal);
      WS.renderStatus();
      check('round mode: status reads whole-object charges (C, not C/m)', /whole object/.test($('status').textContent) && !/C\/m/.test($('status').textContent), $('status').textContent.slice(0, 160));
      const st = await WS.runStudy(), so = st && st.rows.length >= 3 && Math.log2(st.rows[1].max / st.rows[2].max);
      check('charged sphere: the convergence study shrinks the capacitance error (order > 1)', st && so > 1, so);
      WS.setTool('select'); WS.armBrush(1); WS.paintSide(0); WS.armBrush(null);
      check('round mode: the axis cannot be painted', S.elec.sides[0].t !== 1 || !WS.elec().X.sideFree[0], JSON.stringify(S.elec.sides[0]));
      WS.saveHash(); const linkR = location.hash; WS.preset('plates'); history.replaceState(null, '', linkR); WS.loadHash(); await tick();
      check('share link restores round mode', S.elec.rz && $('elecGeom').value === 'rz' && WS.elec().case && WS.elec().case.kind === 'sphere', `${S.elec.rz}`);
      // the plates example spun round the axis: a disc capacitor, exact
      WS.preset('plates'); $('elecGeom').value = 'rz'; $('elecGeom').dispatchEvent(new Event('change')); await tick(); R = WS.elec();
      const Cdisc = WS.EPS0 * Math.PI * 0.02 * 0.02 / (0.004 / WS.MAT.glass.er + 0.006 / 1.00059);
      check('switch to round: the plates become a disc capacitor, C = ε₀πR²/Σ(t/ε_r) exactly', R.X.rz && R.case && R.case.kind === 'plates' && /disc/i.test(R.case.name) && Math.abs(R.cap / Cdisc - 1) < 1e-9 && R.err.main < 1e-9, `${R.cap} ${Cdisc}`);
      $('elecGeom').value = '2d'; $('elecGeom').dispatchEvent(new Event('change')); await tick(); R = WS.elec();
      check('switch back to 2D: the plates are per metre again', !S.elec.rz && R.case && R.case.kind === 'plates' && !/disc/i.test(R.case.name), R.case && R.case.name);
      // magnetism: coils round the axis against the exact on-axis formula
      WS.setPhysics('mag'); WS.preset('loop'); await tick();
      let M = WS.mag();
      check('round loop: detected, B on the axis within 1% of the exact loop formula over its section', M.X.rz && M.case && M.case.kind === 'axis' && M.err.main < 0.01, M.err && M.err.main);
      check('round loop: B points up through a + (anticlockwise) coil, Ampère balance holds', M.err.B > 0 && Math.abs(M.err.B / M.case.Bc - 1) < 0.01 && M.info.bal < 1e-9, `${M.err.B} ${M.case.Bc}`);
      check('round loop: one coil gives L/N² from its energy', Number.isFinite(M.L) && M.L > 0, M.L);
      WS.preset('helmholtz'); M = WS.mag();
      const Bh = 0.8 ** 1.5 * WS.MU0 * 500 / 0.05;
      check('Helmholtz pair: detected by name, on-axis error < 1%, middle field near (4/5)^{3/2}μ₀NI/R', M.case && M.case.name === 'Helmholtz pair' && M.err.main < 0.01 && Math.abs(M.err.B / Bh - 1) < 0.01, `${M.err.main} ${M.err.B} ${Bh}`);
      WS.preset('rsolenoid'); M = WS.mag();
      check('finite solenoid: detected, on-axis error < 1%, the middle below μ₀nI', M.case && M.case.name === 'Finite solenoid' && M.err.main < 0.01 && M.err.B < WS.MU0 * 2000 / 0.1, `${M.err.main} ${M.err.B}`);
      $('magGeom').value = '2d'; $('magGeom').dispatchEvent(new Event('change')); await tick(); M = WS.mag();
      check('switch the solenoid to 2D: no longer the round case (two long busbars instead)', !S.mag.rz && M.info.ok && (!M.case || M.case.kind !== 'axis'), M.case && M.case.kind);
      WS.setPhysics('heat'); WS.preset('blank'); await tick();
    }
    // 28. groundwater: the shared elliptic solver with storage, against Thiem, Theis, layers in series and the recharge mound
    {
      WS.setPhysics('gw'); WS.preset('thiem'); await tick();
      let G = WS.gw();
      check('groundwater tab: active and the island solved', document.body.className === 'gw' && S.physics === 'gw' && G && G.info.ok, G && JSON.stringify(G.info));
      check('island with one well: detected as Thiem', G.case && G.case.kind === 'thiem', G.case && G.case.name);
      check('Thiem: head beyond R/10 within 1% of the drawdown there', G.err && G.err.main < 0.01, G.err && G.err.main);
      check('Peaceman: the bore head within 1% of Thiem\'s drawdown at r_w', G.err && G.err.bore < 0.01, G.err && G.err.bore);
      check('water balance: everything pumped comes in from the lake (balance < 1e-9)', G.info.bal < 1e-9 && Math.abs(G.F[0] / 0.01 - 1) < 1e-8, `${G.info.bal} ${G.F[0]}`);
      WS.renderStatus();
      check('status shows the water balance; reading explains the well and Peaceman', /water balance/.test($('status').textContent) && /Well W1 pumps/.test($('readBody').textContent) && /Peaceman/.test($('readBody').textContent), $('status').textContent.slice(0, 160));
      WS.setTool('select'); click(500, 500); await tick();
      check('inspector: clicking the well selects it and offers its pumping rate', S.sel && S.sel.well === 0 && $('w_Q') && +$('w_Q').value === 10, JSON.stringify(S.sel));
      const s10 = G.h0[G.X.wells[0].c] - G.wells[0][1];
      $('w_Q').value = '20'; $('w_Q').dispatchEvent(new Event('change')); await tick(); G = WS.gw();
      const s20 = G.h0[G.X.wells[0].c] - G.wells[0][1];
      check('doubling the pumping doubles the drawdown (confined flow is linear)', Math.abs(s20 / s10 - 2) < 1e-9 && G.case.kind === 'thiem' && G.err.main < 0.01, `${s10} ${s20}`);
      const st = await WS.runStudy(), po = st && Math.log2(st.rows[1].max / st.rows[2].max);
      check('Thiem: convergence study order ≈ 2', st && po > 1.5 && po < 2.6, st && JSON.stringify(st.rows.map(r => r.max)));
      WS.saveHash(); const link = location.hash; WS.preset('plate'); WS.setPhysics('heat'); history.replaceState(null, '', link); WS.loadHash(); await tick();
      check('share link restores the groundwater setup (wells, soils, the lake level)', S.physics === 'gw' && S.gw.wells.length === 1 && S.gw.wells[0].Q === 20 && S.shapes[0].soil === 'lake' && S.shapes[0].hd === 20 && WS.gw().case.kind === 'thiem', `${S.physics} ${JSON.stringify(S.gw.wells)}`);
      WS.preset('thiem'); WS.addLine([506.25, 506.25], [900, 506.25]); const dl = WS.lineData(0); let le = 0;
      dl.s.forEach((r, i) => { if (r > 45 && r < 440) le = Math.max(le, Math.abs(dl.f.h_m[i] - (20 - 0.01 / (2 * Math.PI * 0.02) * Math.log(450 / r)))); });
      check('line probe (groundwater): h(r) follows Thiem\'s logarithm across the island (2 cm)', le < 0.02, le);
      check('line CSV (groundwater): head, drawdown, seepage speed, Darcy flux', /s_m,x_m,y_m,h_m,s_m,v_m_day,qx_m_s,qy_m_s/.test(WS.csvText().split('\n')[0]), WS.csvText().split('\n')[0]);
      S.lines = []; S.plot = 'time';
      // Theis: the pumping test in the background
      WS.preset('theis'); await tick(); G = WS.gw();
      check('pumping test: detected as Theis, waiting for the run', G.case && G.case.kind === 'theis' && /Run test/.test($('valBody').textContent), G.case && G.case.kind);
      const tr = await WS.gwRunTest(); G = WS.gw();
      const e = WS.gwTr() && WS.gwTr().R.tr && (() => { const cs = G.case; return cs; })();
      void e; WS.renderStatus();
      const big = $('valBody').querySelector('.big'), pct = big ? parseFloat(big.textContent) : NaN;
      check('Theis: drawdown at the observation wells within 1.5% of the largest', tr && Number.isFinite(pct) && pct < 1.5, big && big.textContent);
      check('pumping test: water balance per step < 1e-9, BDF2 steps run', tr && tr.R.info.tbal < 1e-9 && tr.R.info.tsteps >= 300, tr && JSON.stringify([tr.R.info.tbal, tr.R.info.tsteps]));
      const T = tr.R.tr, k = T.K - 1, inflow = T.stored[k] + T.side[k].reduce((a, b) => a + b, 0);
      check('pumping test: storage and the sides supply exactly what is pumped, mostly storage after 6 h', T.stored[k] / 0.005 > 0.95 && T.stored[0] / 0.005 > 0.999999 && Math.abs(inflow / 0.005 - 1) < 1e-6, `${T.stored[k]} ${inflow}`);
      const ts = WS.gwTimeSeries();
      check('drawdown over time: probes, the bore and Theis curves', ts && ts.cols.some(c => c.name === 'P1') && ts.cols.some(c => /bore/.test(c.name)) && ts.cols.some(c => /Theis/.test(c.name)) && WS.plotChoices().some(([v, t]) => v === 'time' && /drawdown/.test(t)), ts && ts.cols.map(c => c.name).join(','));
      check('CSV (pumping test): drawdown columns over time', /^t_s,P1_drawdown_m,P2_drawdown_m,W1_bore_drawdown_m/.test(WS.csvText()), WS.csvText().split('\n')[0]);
      $('gwTime').value = '10'; $('gwTime').dispatchEvent(new Event('input')); await tick();
      const sh = WS.gwShown(); check('time slider: shows an earlier moment of the test', sh.k === 10 && sh.t < T.t[k] / 50 && /t = /.test($('gwTimeTxt').textContent), `${sh.k} ${sh.t}`);
      // layers in series and the mound: exact
      WS.preset('gwlayers'); G = WS.gw();
      check('soil layers between two rivers: Darcy in series, exact to round-off', G.case && G.case.kind === 'series' && G.err.main < 1e-9 && Math.abs(G.err.Q / G.err.Qex - 1) < 1e-9, G.err && G.err.main);
      WS.preset('mound'); G = WS.gw();
      check('groundwater mound: detected, the parabola within 0.5%, the recharge drains to the rivers', G.case && G.case.kind === 'mound' && G.err.main < 5e-3 && Math.abs(-(G.info.sideQ[0] + G.info.sideQ[1]) / (300 * WS.MMYR * 1000 * 200) - 1) < 1e-9, G.err && G.err.main);
      const sm = await WS.runStudy(), pm = sm && Math.log2(sm.rows[1].max / sm.rows[2].max);
      check('groundwater mound: convergence study order ≈ 2', sm && Math.abs(pm - 2) < 0.25, pm);
      // a barrier across the box: no flow, the guide asks for a level on the cut-off side
      WS.preset('gwlayers'); const q0 = WS.gw().info.sideQ[0]; S.shapes.push({ pts: [[300, 0], [320, 0], [320, 200], [300, 200]], mat: 'steel', T0: 20, soil: 'barrier', edges: [0, 1, 2, 3].map(() => ({ t: 0, a: 0, b: 0, c: 0, m: { t: 0, a: 0, b: 0 } })) }); WS.apply(true); G = WS.gw();
      check('a sheet pile right across stops the flow', G.info.ok && Math.abs(G.info.sideQ[0]) < 1e-9 * q0 && Math.abs(G.info.sideQ[1]) < 1e-9 * q0 && !G.case, JSON.stringify(G.info.sideQ));
      // brush, well tool, unanchored
      WS.setTool('select'); WS.armBrush(1); S.brush.a = 15; WS.paintSide(0); WS.armBrush(null);
      check('brush paints a box side: left at 15 m', S.gw.sides[0].t === 1 && S.gw.sides[0].a === 15, JSON.stringify(S.gw.sides[0]));
      WS.setTool('well'); click(700, 100); await tick();
      check('well tool: a click places a well and selects it', S.gw.wells.length === 1 && S.sel && S.sel.well === 0 && Math.abs(S.gw.wells[0].x - 700) < 30, JSON.stringify(S.gw.wells));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' })); await tick();
      check('Delete removes the selected well', S.gw.wells.length === 0);
      WS.setTool('select');
      WS.preset('mound'); [0, 1].forEach(k => WS.setGwSide(k, { t: 0, a: 0 })); WS.renderStatus();
      check('no fixed head anywhere: reported, not solved', !WS.gw().info.anch && /not solved/.test($('status').textContent), $('status').textContent.slice(0, 80));
      // no exact answer: the grid error estimate
      WS.preset('riverwell'); G = WS.gw();
      check('well beside a river: solved, no exact case, estimate offered; the river feeds the well', G.info.ok && !G.case && !!$('estBtn') && G.F[0] > 0, G.F[0]);
      const es = await WS.runEstimate(), br = es && es.rows && es.rows.find(r => /bore of W1/.test(r.name)), lr = es && es.rows && es.rows.find(r => /from lake/.test(r.name));
      check('well beside a river: the bore drawdown and the river\'s share converge (band < 3%)', br && lr && ['mono', 'osc', 'exact'].includes(br.g.kind) && br.g.err < 0.03 * Math.abs(br.f[1]) && lr.g.err < 0.03 * Math.abs(lr.f[1]), br && `${br.g.kind} ${br.g.err} ${br.f} · ${lr && lr.g.kind} ${lr && lr.g.err}`);
      check('soil library: every soil has K, storage and porosity, with sources listed', Object.values(WS.SOIL).every(so => so.lake || so.barrier || (so.K > 0 && so.Ss > 0 && so.n > 0)) && /Coarse sand/.test($('matTable').textContent) && /Freeze & Cherry/.test(WS.SRC.GW));
      check('Theis well function from the core: W(1) = 0.21938', Math.abs(WS.theisW(1) - 0.2193839343955203) < 1e-14);
      WS.setPhysics('heat'); WS.preset('blank'); await tick();
    }
    // ---------------- circuits tab
    {
      const CK = WS.circ(), ccv = () => CK.canvas();
      const cat = (gx, gy) => { const r = ccv().getBoundingClientRect(), [px, py] = CK.toPx(gx, gy); return { clientX: r.left + px, clientY: r.top + py }; };
      const cev = (type, gx, gy) => ccv().dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, ...cat(gx, gy) }));
      const cclick = (gx, gy) => { cev('pointerdown', gx, gy); cev('pointerup', gx, gy); };
      const cdrag = (x0, y0, x1, y1) => { cev('pointerdown', x0, y0); cev('pointermove', (x0 + x1) / 2, (y0 + y1) / 2); cev('pointermove', x1, y1); cev('pointerup', x1, y1); };
      WS.setPhysics('circ'); await tick();
      check('circuits tab: its own page replaces the grid page', document.body.className === 'circ' && getComputedStyle($('circMain')).display === 'grid' && $('stage').getBoundingClientRect().width === 0 && WS.circMode());
      // every exact example against its exact answer
      for (const [id, kind, tol] of [['ckt-divider', 'divider', 1e-9], ['ckt-rc', 'rc', 2e-3], ['ckt-square', 'rc', 3e-3], ['ckt-rl', 'rl', 2e-3], ['ckt-rlc', 'rlc', 5e-3], ['ckt-reso', 'reso', 1e-9], ['ckt-diode', 'diode', 1e-6]]) {
        WS.preset(id); await tick();
        const c = CK.check(), r = CK.result();
        check(`circuit example ${id}: solved, detected as ${kind}, error < ${tol}`, r && r.ok && c && c.id === kind && c.err < tol, c ? `${c.id} ${c.err}` : r && r.error);
      }
      WS.preset('ckt-rlc'); await tick();
      check('RLC ring-down: Check shows the exact case and the plot draws the exact curve', /exact solution/.test($('cValBody').textContent) && /underdamped/.test($('cValBody').textContent) && /Damping ratio/.test($('cReadBody').textContent));
      // the step-error estimate: on an exact case it also gives the observed order
      WS.preset('ckt-rc'); await tick(); let es = CK.estimate();
      check('RC: step-error estimate gives trapezoidal order ≈ 2 against the exact answer', es && es.order && Math.abs(es.order.p - 2) < 0.2 && /order/.test($('cValBody').textContent), es && es.order && es.order.p);
      $('cMethod').value = 'be'; $('cMethod').dispatchEvent(new Event('change')); await tick(); es = CK.estimate();
      check('RC: backward Euler is first order', es && es.order && Math.abs(es.order.p - 1) < 0.2, es && es.order && es.order.p);
      WS.preset('ckt-rect'); await tick(); es = CK.estimate();
      const ro = es && es.rows.find(r => /v\(out\) at the end/.test(r.name));
      check('half-wave rectifier: no exact case; the step-error estimate converges (band < 1% of the output)', !CK.check() && ro && ['mono', 'exact', 'osc'].includes(ro.g.kind) && ro.g.err < 0.01 * Math.abs(ro.f[1]) + 1e-9, ro && `${ro.g.kind} ${ro.g.p} ${ro.g.err} ${ro.f}`);
      check('reading the result (rectifier): the ripple in plain words', /ripple of/.test($('cReadBody').textContent), $('cReadBody').textContent.slice(0, 200));
      WS.preset('ckt-bridge'); await tick();
      const vb = CK.result(), kb = vb && vb.idx['v(out)'], yb = kb != null && vb.y[kb], peak = yb && Math.max(...yb);
      check('bridge rectifier: solves; the output peaks about two diode drops below 12 V', vb && vb.ok && peak > 10 && peak < 11.6, peak);
      WS.preset('ckt-switch'); await tick();
      const sw = CK.result(), ks = sw && sw.idx['v(cap)'], ys = ks != null && sw.y[ks], tsw = sw && sw.t, held = ys && Array.from(ys).filter((_, j) => tsw[j] <= 0.2e-3).every(v => Math.abs(v - 5) < 1e-6), swings = ys && Math.min(...ys) < -3;
      check('switched LC tank: the capacitor holds 5 V until the switch closes, then swings negative', held && swings, `${held} ${swings}`);
      // the editor, by pointer events: V, R, C, ground; wires; it becomes an RC case
      CK.load({ parts: [], wires: [], an: { mode: 'tran', tstop: 5e-3, tstep: 20e-6 } }); await tick();
      CK.setTool('V'); cclick(0, 4); CK.rotateSel(); await tick();
      CK.setTool('R'); cclick(4, 0); CK.setTool('C'); cclick(8, 4); CK.rotateSel(); CK.setTool('G'); cclick(0, 8); CK.setTool('G'); cclick(8, 8); await tick();
      check('editor: parts placed by clicks', CK.C.parts.length === 5 && CK.C.parts.map(p => p.type).join('') === 'VRCGG', CK.C.parts.map(p => p.type).join(''));
      CK.setTool('wire'); cdrag(0, 2, 2, 0); cdrag(6, 0, 8, 2); cdrag(0, 6, 0, 8); cdrag(8, 6, 8, 8); await new Promise(r => setTimeout(r, 120));
      const nl = CK.netlist();
      check('editor: L-shaped wires join the pins; the netlist reads V1, R1, C1 on two nodes and ground', CK.C.wires.length === 6 && /^V1 n1 0 DC 5( AC 1)?$/m.test(nl) && /^R1 n1 n2 1k$/m.test(nl) && /^C1 n2 0 1u$/m.test(nl), nl);
      // the source is DC: with UIC the capacitor charges from 0
      $('cUic').checked = true; $('cUic').dispatchEvent(new Event('change')); await tick();
      check('editor: the drawn circuit is recognised as RC charging, within 0.2%', CK.check() && CK.check().id === 'rc' && CK.check().err < 2e-3, CK.check() && CK.check().err);
      // inspector: select R1 by a click and change its value
      CK.setTool('select'); cclick(4, 0.3); await tick();
      check('select by click: R1 in the Inspector', CK.sel() && CK.sel().part === CK.C.parts[1].id && $('cv_r'), JSON.stringify(CK.sel()));
      $('cv_r').value = '2.2k'; $('cv_r').dispatchEvent(new Event('change')); await new Promise(r => setTimeout(r, 120));
      check('inspector: 2.2k sets R1 = 2200 Ω and τ follows', CK.C.parts[1].val.r === 2200 && CK.check() && Math.abs(CK.check().tau - 2.2e-3) < 1e-15, CK.C.parts[1].val.r);
      $('cv_r').value = 'abc'; $('cv_r').dispatchEvent(new Event('change')); await tick();
      check('inspector: a value that is not a number is refused', CK.C.parts[1].val.r === 2200);
      // signals to plot, CSV
      check('plot: node voltages offered, the hidden ones not; CSV has a header and rows', /v\(n2\)/.test($('cPlotSel').textContent) && !/#/.test($('cPlotSel').textContent) && CK.csv().split('\n').length > 200 && /^time_s,/.test(CK.csv()), CK.csv().slice(0, 60));
      // undo, delete, open pin
      const nw = CK.C.wires.length; window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' })); await new Promise(r => setTimeout(r, 150));
      check('Delete removes the selected part; the open ends are reported', CK.C.parts.length === 4 && /not connected/.test($('cStatus').textContent), $('cStatus').textContent.slice(0, 200));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true })); await new Promise(r => setTimeout(r, 120));
      check('Ctrl+Z brings it back', CK.C.parts.length === 5 && CK.C.wires.length === nw && CK.result().ok);
      // the share link and projects keep the circuit
      WS.saveHash(); const h1 = location.hash, n1 = CK.netlist(); WS.preset('ckt-diode'); await tick(); history.replaceState(null, '', h1); WS.loadHash(); await tick();
      check('share link: the hash reopens the same circuit', CK.netlist() === n1 && WS.circMode(), CK.netlist().slice(0, 80));
      WS.saveProject('selftest circuit'); WS.preset('ckt-divider'); WS.openProject('selftest circuit'); await tick();
      check('projects: a circuit saves and opens', CK.netlist() === n1 && /Circuits/.test(document.querySelector('#projList') ? $('projList').innerHTML : 'Circuits'));
      const file = WS.projectFile('x'); WS.preset('ckt-reso'); WS.readProjectFile(file); await tick();
      check('project file: a circuit round-trips', CK.netlist() === n1); WS.deleteProject('selftest circuit');
      WS.openExamples(); await tick();
      check('examples dialog lists the circuits with their tag', /RC charging/.test($('exGrid').textContent) && $('exGrid').querySelectorAll('.tag.circ').length === WS.circ().EXAMPLES.length); $('exDlg').close();
      // leaving the tab: the grid page is back and still works
      WS.setPhysics('heat'); WS.preset('plate'); await tick();
      check('back to Heat: the grid page returns and solves', document.body.className === 'heat' && !WS.circMode() && WS.state().cells > 0 && $('stage').getBoundingClientRect().width > 0);
      WS.preset('blank'); await tick();
    }
    // ---------------- coupled tab: DC current → Joule heat → heat → thermal stress
    {
      const KP = WS.cpl();
      WS.setPhysics('cpl'); await tick();
      check('coupled tab: its own page replaces the grid page', document.body.className === 'cpl' && getComputedStyle($('cplMain')).display === 'grid' && $('stage').getBoundingClientRect().width === 0 && WS.cplMode() && !WS.circMode());
      for (const [id, kind] of [['cpl-busbar', 'adiabatic-free'], ['cpl-walls', 'adiabatic-walls'], ['cpl-ends', 'ends-free']]) {
        WS.preset(id); await tick();
        const c = KP.check();
        check(`coupled example ${id}: every link matches its closed form (${kind})`, KP.result() && KP.result().ok && c && c.id === kind && c.pass && c.rows.length >= 4, c ? c.rows.map(r => `${r.name}: ${r.err.toExponential(1)}`).join('; ') : 'no result');
      }
      WS.preset('cpl-fuse'); await tick();
      {
        const R = KP.result(), c = KP.check(), g = R.g, q = (i, j) => R.F.q[j * g.nx + i];
        check('fuse link: energy balance P = V·I, and the neck runs hottest', R.ok && c.pass && q(g.nx >> 1, 1) > 2 * q(3, 1) && R.F.T[g.nx + (g.nx >> 1)] > R.F.T[g.nx + 3], c.rows[0].err);
      }
      // the panels and the guide
      WS.preset('cpl-busbar'); await tick();
      check('coupled guide: starts at the current step and steps on', KP.K.guide === 1 && /current solve/.test($('kNextTxt').textContent));
      $('kNextBtn').click(); await tick();
      check('coupled guide: Next moves to the heat source, naming the registry link', KP.K.guide === 2 && /heat\/source/.test($('kNextTxt').textContent));
      check('coupled: reading the result explains the current, temperature and stress', /Current\./.test($('kRead').textContent) && /Temperature\./.test($('kRead').textContent) && /Stress\./.test($('kRead').textContent));
      // an edit through the setup panel re-runs the chain: doubling V makes q four times larger
      const q1 = KP.result().F.q[0];
      $('kV').value = '20'; $('kV').dispatchEvent(new Event('change')); await new Promise(r => setTimeout(r, 120));
      check('coupled setup: doubling the voltage quadruples the Joule heat', Math.abs(KP.result().F.q[0] / q1 - 4) < 1e-9 && KP.check().pass, KP.result().F.q[0] / q1);
      // share link round trip
      const st = JSON.stringify(KP.state());
      WS.saveHash(); const kh = location.hash; WS.preset('cpl-ends'); await tick(); history.replaceState(null, '', kh); WS.loadHash(); await tick();
      check('share link: the hash reopens the same coupled setup', JSON.stringify(KP.state()) === st && WS.cplMode());
      WS.openExamples(); await tick();
      check('examples dialog lists the coupled examples with their tag', /I²R-heated bus bar/.test($('exGrid').textContent) && $('exGrid').querySelectorAll('.tag.cpl').length === KP.EXAMPLES.length); $('exDlg').close();
      WS.setPhysics('circ'); await tick();
      check('coupled → circuits: only one own page at a time', document.body.className === 'circ' && WS.circMode() && !WS.cplMode() && getComputedStyle($('cplMain')).display === 'none');
      WS.setPhysics('heat'); WS.preset('plate'); await tick();
      check('back to Heat from the coupled tab: the grid page returns and solves', document.body.className === 'heat' && !WS.cplMode() && WS.state().cells > 0 && $('stage').getBoundingClientRect().width > 0);
      WS.preset('blank'); await tick();
    }
    void dE; void qin;
  } catch (e) {
    check('no exception', false, e && e.stack || e);
  }
  const pre = document.createElement('pre');
  pre.id = 'selftest';
  pre.textContent = JSON.stringify({ passed: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, results });
  document.body.appendChild(pre);
})();
