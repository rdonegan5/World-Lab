// WorldSim — 3D view of the 2D model: the section is extruded along its depth (z), which is
// what a 2D simulation means (every slice along z is the same). Plain WebGL 1, no library.
// window.View3D.create(glCanvas, overlayCanvas) → viewer, or null when WebGL is unavailable.
// window.View3D.grid(opts) builds triangles for cell-based geometry (see below).
// Depth cues: a floor with a soft contact shadow and grid, distance fade (things farther away
// sink into the background), sky/ground shading, an axis triad, an optional slow camera sway
// (motion parallax), and particles drawn larger when nearer.
'use strict';
(() => {
  // ---- small matrix helpers (column-major, like WebGL)
  const perspective = (fovy, aspect, near, far) => {
    const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
    return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
  };
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = a => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const lookAt = (eye, at, up) => {
    const z = norm(sub(eye, at)), x = norm(cross(up, z)), y = cross(z, x);
    return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]);
  };
  const mul = (a, b) => { const o = new Float32Array(16); for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k]; o[c * 4 + r] = s; } return o; };
  const BG = [0.067, 0.067, 0.067];
  const niceStep = x => { const p = 10 ** Math.floor(Math.log10(x)), m = x / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; };

  // lit: Lambert key light + sky/ground ambient (faces pointing up are lighter), so the top, front and sides differ.
  // vf: 0 near → 1 far, used to fade towards the background (aerial perspective). Points shrink with distance.
  const VS = `attribute vec3 p; attribute vec3 c; attribute vec3 n; uniform mat4 M; uniform vec3 L; uniform float lit, psize, fogA, fogB;
    varying vec3 vc; varying float vf;
    void main() { gl_Position = M * vec4(p, 1.0); vec3 nn = normalize(n + vec3(1e-6));
      float sh = 0.28 + 0.54 * max(dot(nn, L), 0.0) + 0.18 * (0.5 + 0.5 * nn.y);
      vc = c * mix(1.0, sh, lit); vf = clamp((gl_Position.w - fogA) / (fogB - fogA), 0.0, 1.0); gl_PointSize = psize / gl_Position.w; }`;
  const FS = `precision mediump float; varying vec3 vc; varying float vf; uniform float alpha, fogK, round; uniform vec3 bg;
    void main() { if (round > 0.5) { vec2 q = gl_PointCoord - 0.5; if (dot(q, q) > 0.25) discard; }
      gl_FragColor = vec4(mix(vc, bg, vf * fogK), alpha); }`;

  // Triangles for cell geometry. opts: { nx, ny, node(i, j) → [x, y] (corner positions),
  // color(c) → [r, g, b] 0..255 or null (cell not drawn), extrude(c) → bool, depth }.
  // Every drawn cell gets a front face at z = 0; extruded cells also a back face at
  // z = −depth and side walls wherever the neighbour is not extruded. opts.face: z of the
  // face of cells that are not extruded (default 0, the front; −depth puts it on the back wall).
  function grid({ nx, ny, node, color, extrude, depth, face = 0 }) {
    const pos = [], col = [], nrm = [];
    const quad = (a, b, c, d, n, rgb) => {
      for (const v of [a, b, c, a, c, d]) { pos.push(v[0], v[1], v[2]); col.push(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255); nrm.push(n[0], n[1], n[2]); }
    };
    const P = (i, j, z) => { const [x, y] = node(i, j); return [x, y, z]; };
    const ext = (i, j) => i >= 0 && j >= 0 && i < nx && j < ny && extrude(j * nx + i);
    const fn = (a, b) => { const e = sub(b, a); return norm([e[1], -e[0], 0]); }; // outward normal of an edge walked counter-clockwise
    let ylo = Infinity;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const c = j * nx + i, rgb = color(c); if (!rgb) continue;
      if (!extrude(c)) { const z = face; quad(P(i, j, z), P(i + 1, j, z), P(i + 1, j + 1, z), P(i, j + 1, z), [0, 0, 1], rgb); continue; }
      const a = P(i, j, 0), b = P(i + 1, j, 0), cc = P(i + 1, j + 1, 0), d = P(i, j + 1, 0);
      ylo = Math.min(ylo, a[1], b[1], cc[1], d[1]);
      quad(a, b, cc, d, [0, 0, 1], rgb);
      const z = -depth, A = P(i, j, z), B = P(i + 1, j, z), C = P(i + 1, j + 1, z), D = P(i, j + 1, z);
      quad(B, A, D, C, [0, 0, -1], rgb);
      if (!ext(i, j - 1)) quad(A, B, b, a, fn(a, b), rgb);
      if (!ext(i + 1, j)) quad(B, C, cc, b, fn(b, cc), rgb);
      if (!ext(i, j + 1)) quad(C, D, d, cc, fn(cc, d), rgb);
      if (!ext(i - 1, j)) quad(D, A, a, d, fn(d, a), rgb);
    }
    return { pos: new Float32Array(pos), col: new Float32Array(col), nrm: new Float32Array(nrm), ylo };
  }

  // Floor below the object: fades out towards its rim, darkens softly under the footprint
  // [x0, x1] × [z0, z1] (contact shadow), with grid lines every `step`.
  function floor({ x0, x1, z0, z1, y, R, step }) {
    const N = 48, X0 = x0 - R, X1 = x1 + R, Z0 = z0 - R, Z1 = z1 + R, sig = 0.35 * R;
    const tone = [0.16, 0.16, 0.17], lineTone = [0.32, 0.32, 0.34];
    const rectDist = (x, z) => Math.hypot(Math.max(x0 - x, 0, x - x1), Math.max(z0 - z, 0, z - z1));
    const fade = (x, z) => { const e = Math.max(0, Math.min(1, 1 - rectDist(x, z) / R)); return e * e * (3 - 2 * e); };
    const shade = (x, z, t) => { const f = fade(x, z), s = 1 - 0.62 * Math.exp(-((rectDist(x, z) / sig) ** 2)); return [0, 1, 2].map(k => BG[k] + (t[k] * s - BG[k]) * f); };
    const tri = { pos: [], col: [] };
    const xs = k => X0 + (X1 - X0) * k / N, zs = k => Z0 + (Z1 - Z0) * k / N;
    for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) {
      const q = [[xs(a), zs(b)], [xs(a + 1), zs(b)], [xs(a + 1), zs(b + 1)], [xs(a), zs(b + 1)]];
      for (const k of [0, 1, 2, 0, 2, 3]) { const [x, z] = q[k]; tri.pos.push(x, y, z); tri.col.push(...shade(x, z, tone)); }
    }
    const lines = { pos: [], col: [] };
    const seg = (ax, az, bx, bz) => { lines.pos.push(ax, y, az, bx, y, bz); lines.col.push(...shade(ax, az, lineTone), ...shade(bx, bz, lineTone)); };
    const pieces = 24;
    for (let x = Math.ceil(X0 / step) * step; x <= X1; x += step) for (let k = 0; k < pieces; k++) seg(x, Z0 + (Z1 - Z0) * k / pieces, x, Z0 + (Z1 - Z0) * (k + 1) / pieces);
    for (let z = Math.ceil(Z0 / step) * step; z <= Z1; z += step) for (let k = 0; k < pieces; k++) seg(X0 + (X1 - X0) * k / pieces, z, X0 + (X1 - X0) * (k + 1) / pieces, z);
    return { tri: { pos: new Float32Array(tri.pos), col: new Float32Array(tri.col) }, lines: { pos: new Float32Array(lines.pos), col: new Float32Array(lines.col) } };
  }

  function create(cv, ov) {
    const gl = cv.getContext('webgl', { antialias: true, alpha: false }) || cv.getContext('experimental-webgl');
    if (!gl) return null;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
    gl.useProgram(prog);
    const U = n => gl.getUniformLocation(prog, n);
    const loc = { p: gl.getAttribLocation(prog, 'p'), c: gl.getAttribLocation(prog, 'c'), n: gl.getAttribLocation(prog, 'n'),
      M: U('M'), L: U('L'), lit: U('lit'), alpha: U('alpha'), psize: U('psize'), fogA: U('fogA'), fogB: U('fogB'), fogK: U('fogK'), round: U('round'), bg: U('bg') };
    const mk = () => ({ p: gl.createBuffer(), c: gl.createBuffer(), n: gl.createBuffer(), count: 0, hasN: false });
    const bufs = { solid: mk(), glass: mk(), lines: mk(), floor: mk(), floorLines: mk(), streaks: mk(), heads: mk() };
    const upload = (b, m) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, b.p); gl.bufferData(gl.ARRAY_BUFFER, m.pos, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, b.c); gl.bufferData(gl.ARRAY_BUFFER, m.col, gl.DYNAMIC_DRAW);
      b.hasN = !!(m.nrm && m.nrm.length);
      if (b.hasN) { gl.bindBuffer(gl.ARRAY_BUFFER, b.n); gl.bufferData(gl.ARRAY_BUFFER, m.nrm, gl.DYNAMIC_DRAW); }
      b.count = m.pos.length / 3;
    };
    const drawBuf = (b, mode) => {
      if (!b.count) return;
      for (const k of b.hasN ? ['p', 'c', 'n'] : ['p', 'c']) { gl.bindBuffer(gl.ARRAY_BUFFER, b[k]); gl.enableVertexAttribArray(loc[k]); gl.vertexAttribPointer(loc[k], 3, gl.FLOAT, false, 0, 0); }
      if (!b.hasN) { gl.disableVertexAttribArray(loc.n); gl.vertexAttrib3f(loc.n, 0, 0, 1); }
      gl.drawArrays(mode, 0, b.count);
    };
    const octx = ov.getContext('2d');
    let scene = null, M = null, size = [1, 1, 1], floorY = 0;
    const cam = { yaw: 0.5, pitch: 0.32, dist: 1, target: [0, 0, 0], fov: 0.65 };
    // slow sway of the camera around its yaw: motion parallax, the strongest depth cue. Stops when you take the camera.
    const sway = { on: true, phase: 0, last: 0, amp: 0.28 };
    const swayOff = () => sway.on ? sway.amp * Math.sin(sway.phase) : 0;
    const eyeOf = () => {
      const yaw = cam.yaw + swayOff();
      return { yaw, eye: [cam.target[0] + cam.dist * Math.sin(yaw) * Math.cos(cam.pitch), cam.target[1] + cam.dist * Math.sin(cam.pitch), cam.target[2] + cam.dist * Math.cos(yaw) * Math.cos(cam.pitch)] };
    };
    const v = {
      gl, stats: { tris: 0, floor: 0, particles: 0 }, onSway: null,
      get sway() { return sway.on; },
      setSway(on) {
        if (!on && sway.on) cam.yaw += swayOff(); // keep the current view
        sway.on = on; sway.phase = 0; sway.last = 0;
        if (v.onSway) v.onSway(on);
        v.render();
      },
      tick(now) { // advance the sway; returns true when it re-rendered
        if (!sway.on) return false;
        if (sway.last) sway.phase += Math.min(0.1, (now - sway.last) / 1000) * 0.55;
        sway.last = now; v.render(); return true;
      },
      reset() {
        if (!scene) return;
        const { W, H, depth } = scene.bounds, diag = Math.hypot(W, H, depth);
        Object.assign(cam, { yaw: 0.5, pitch: 0.32, target: [W / 2, H / 2, -depth / 2], dist: 1.1 * diag / (2 * Math.tan(cam.fov / 2)) });
        sway.phase = 0;
        v.render();
      },
      setScene(s, keepCamera) {
        const first = !scene, b = s.bounds, changed = first || ['W', 'H', 'depth'].some(k => Math.abs(b[k] - scene.bounds[k]) > 1e-12);
        scene = s;
        upload(bufs.solid, s.solid); upload(bufs.glass, s.glass || { pos: new Float32Array(0), col: new Float32Array(0) });
        const ln = s.lines || { pos: [], col: [] };
        upload(bufs.lines, { pos: new Float32Array(ln.pos), col: new Float32Array(ln.col) });
        v.stats.tris = s.solid.pos.length / 9;
        // the floor sits just under the lowest point (a deformed part may sag below y = 0)
        const diag = Math.hypot(b.W, b.H, b.depth), y = Math.min(0, Number.isFinite(s.solid.ylo) ? s.solid.ylo : 0) - 0.006 * diag;
        if (changed || Math.abs(y - floorY) > 1e-3 * diag || !bufs.floor.count) {
          floorY = y;
          const fl = floor({ x0: 0, x1: b.W, z0: -b.depth, z1: 0, y, R: 0.55 * diag, step: niceStep(Math.max(b.W, b.H, b.depth) / 4) });
          upload(bufs.floor, fl.tri); upload(bufs.floorLines, fl.lines); v.stats.floor = fl.tri.pos.length / 9;
        }
        if (changed && !keepCamera) v.reset(); else v.render();
      },
      // particles: { streaks: {pos, col} (line pairs), heads: {pos, col} (points) } or null
      setParticles(p) {
        const empty = { pos: new Float32Array(0), col: new Float32Array(0) };
        upload(bufs.streaks, p ? p.streaks : empty); upload(bufs.heads, p ? p.heads : empty);
        v.stats.particles = bufs.heads.count;
      },
      project(p) { // world → overlay pixels (null if behind the camera)
        const x = M[0] * p[0] + M[4] * p[1] + M[8] * p[2] + M[12], y = M[1] * p[0] + M[5] * p[1] + M[9] * p[2] + M[13], w = M[3] * p[0] + M[7] * p[1] + M[11] * p[2] + M[15];
        if (w <= 0) return null;
        return [(x / w + 1) / 2 * size[0], (1 - y / w) / 2 * size[1]];
      },
      render() {
        const r = cv.getBoundingClientRect(), d = window.devicePixelRatio || 1;
        if (!r.width || !scene) return;
        const wpx = Math.round(r.width * d), hpx = Math.round(r.height * d);
        if (cv.width !== wpx || cv.height !== hpx) { cv.width = wpx; cv.height = hpx; ov.width = wpx; ov.height = hpx; }
        size = [r.width, r.height];
        const { yaw, eye } = eyeOf();
        const diag = Math.hypot(scene.bounds.W, scene.bounds.H, scene.bounds.depth);
        M = mul(perspective(cam.fov, r.width / r.height, cam.dist * 0.02 + diag * 1e-3, cam.dist + 4 * diag), lookAt(eye, cam.target, [0, 1, 0]));
        gl.viewport(0, 0, wpx, hpx);
        gl.clearColor(BG[0], BG[1], BG[2], 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
        gl.uniformMatrix4fv(loc.M, false, M);
        gl.uniform3fv(loc.L, new Float32Array(norm([-0.35, 0.6, 0.72])));
        gl.uniform3fv(loc.bg, new Float32Array(BG));
        // distance fade: from the near side of the object to well behind it
        gl.uniform1f(loc.fogA, cam.dist - 0.45 * diag); gl.uniform1f(loc.fogB, cam.dist + 1.1 * diag); gl.uniform1f(loc.fogK, 0.4);
        gl.uniform1f(loc.psize, 0); gl.uniform1f(loc.round, 0);
        gl.uniform1f(loc.alpha, 1); gl.disable(gl.BLEND); gl.depthMask(true);
        if (eye[1] > floorY) { // floor only when looking from above it
          gl.uniform1f(loc.lit, 0);
          gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(2, 2); drawBuf(bufs.floor, gl.TRIANGLES); gl.disable(gl.POLYGON_OFFSET_FILL);
          drawBuf(bufs.floorLines, gl.LINES);
        }
        gl.uniform1f(loc.lit, 1);
        gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1, 1);
        drawBuf(bufs.solid, gl.TRIANGLES);
        gl.disable(gl.POLYGON_OFFSET_FILL);
        gl.uniform1f(loc.lit, 0); drawBuf(bufs.lines, gl.LINES);
        // particles: streaks, and round heads sized by distance (nearer = bigger)
        drawBuf(bufs.streaks, gl.LINES);
        gl.uniform1f(loc.psize, 3.4 * d * cam.dist); gl.uniform1f(loc.round, 1); drawBuf(bufs.heads, gl.POINTS);
        gl.uniform1f(loc.psize, 0); gl.uniform1f(loc.round, 0);
        gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
        gl.uniform1f(loc.lit, 1); gl.uniform1f(loc.alpha, 0.22); drawBuf(bufs.glass, gl.TRIANGLES);
        gl.depthMask(true); gl.disable(gl.BLEND);
        // overlay: labels, the colour legend and the axis triad
        octx.setTransform(d, 0, 0, d, 0, 0); octx.clearRect(0, 0, r.width, r.height);
        octx.font = '12px system-ui'; octx.textAlign = 'center';
        for (const lb of scene.labels || []) {
          const q = v.project(lb.p); if (!q) continue;
          octx.fillStyle = 'rgba(17,17,17,0.75)'; const w = octx.measureText(lb.text).width + 10; octx.fillRect(q[0] - w / 2, q[1] - 9, w, 18);
          octx.fillStyle = lb.color || '#efefef'; octx.fillText(lb.text, q[0], q[1] + 4);
        }
        const lg = scene.legend;
        if (lg) {
          const x = r.width - 28, y0 = 28, h = Math.max(80, r.height - 80);
          for (let y = 0; y < h; y++) { const q = Math.round(255 * (1 - y / (h - 1))); octx.fillStyle = `rgb(${lg.lut[3 * q]},${lg.lut[3 * q + 1]},${lg.lut[3 * q + 2]})`; octx.fillRect(x, y0 + y, 18, 1); }
          octx.textAlign = 'right'; octx.fillStyle = '#9c9c9c'; octx.font = '11px system-ui';
          for (let k = 0; k <= 4; k++) octx.fillText(lg.fmt(lg.hi - (lg.hi - lg.lo) * k / 4), x - 4, y0 + h * k / 4 + 4);
          octx.fillStyle = '#efefef'; octx.fillText(lg.title, r.width - 10, 16);
        }
        drawTriad(yaw, r.height);
      },
    };
    // x, y, z arrows in the lower left, turning with the camera (the far axis drawn first and dimmer)
    function drawTriad(yaw, h) {
      const p = cam.pitch, right = [Math.cos(yaw), 0, -Math.sin(yaw)], up = [-Math.sin(p) * Math.sin(yaw), Math.cos(p), -Math.sin(p) * Math.cos(yaw)];
      const fwd = [Math.sin(yaw) * Math.cos(p), Math.sin(p), Math.cos(yaw) * Math.cos(p)], o = [44, h - 54], len = 30;
      const axes = [{ e: [1, 0, 0], t: 'x', c: '#e76624' }, { e: [0, 1, 0], t: 'y', c: '#00a888' }, { e: [0, 0, -1], t: 'z depth', c: '#338ced' }]
        .map(a => ({ ...a, sx: dot(a.e, right), sy: -dot(a.e, up), f: dot(a.e, fwd) })).sort((a, b) => a.f - b.f);
      octx.lineWidth = 2; octx.font = '11px system-ui'; octx.textAlign = 'center';
      for (const a of axes) {
        const x = o[0] + a.sx * len, y = o[1] + a.sy * len;
        octx.globalAlpha = a.f < -0.2 ? 0.55 : 1;
        octx.strokeStyle = a.c; octx.beginPath(); octx.moveTo(o[0], o[1]); octx.lineTo(x, y); octx.stroke();
        octx.fillStyle = a.c; octx.beginPath(); octx.arc(x, y, 2.5, 0, 2 * Math.PI); octx.fill();
        const l = Math.hypot(a.sx, a.sy), [ux, uy] = l > 0.35 ? [a.sx / l, a.sy / l] : [0.8, 0.6]; // a foreshortened axis: label beside its tip
        octx.textAlign = Math.abs(ux) < 0.3 ? 'center' : ux > 0 ? 'left' : 'right';
        octx.fillText(a.t, x + ux * 7, y + uy * 9 + 4);
      }
      octx.globalAlpha = 1; octx.lineWidth = 1;
    }
    // orbit (left drag), pan (right or Shift drag), zoom (wheel), reset (double-click); grabbing the view stops the sway
    let dragging = null;
    cv.addEventListener('pointerdown', e => { if (sway.on) v.setSway(false); dragging = { x: e.clientX, y: e.clientY, pan: e.button === 2 || e.shiftKey }; try { cv.setPointerCapture(e.pointerId); } catch { /* synthetic */ } });
    cv.addEventListener('pointermove', e => {
      if (!dragging) return;
      const dx = e.clientX - dragging.x, dy = e.clientY - dragging.y; dragging.x = e.clientX; dragging.y = e.clientY;
      if (dragging.pan) {
        const k = cam.dist * 2 * Math.tan(cam.fov / 2) / Math.max(1, size[1]);
        const right = [Math.cos(cam.yaw), 0, -Math.sin(cam.yaw)], up = [-Math.sin(cam.pitch) * Math.sin(cam.yaw), Math.cos(cam.pitch), -Math.sin(cam.pitch) * Math.cos(cam.yaw)];
        for (let a = 0; a < 3; a++) cam.target[a] += (-dx * right[a] + dy * up[a]) * k;
      } else { cam.yaw -= dx * 0.008; cam.pitch = Math.max(-1.45, Math.min(1.45, cam.pitch + dy * 0.008)); }
      v.render();
    });
    cv.addEventListener('pointerup', () => { dragging = null; });
    cv.addEventListener('wheel', e => { e.preventDefault(); cam.dist *= Math.exp(e.deltaY * 0.0012); v.render(); }, { passive: false });
    cv.addEventListener('dblclick', () => v.reset());
    cv.addEventListener('contextmenu', e => e.preventDefault());
    return v;
  }
  window.View3D = { create, grid };
})();
