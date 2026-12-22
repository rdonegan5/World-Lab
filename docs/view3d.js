// WorldSim — 3D view of the 2D model: the section is extruded along its depth (z), which is
// what a 2D simulation means (every slice along z is the same). Plain WebGL 1, no library.
// window.View3D.create(glCanvas, overlayCanvas) → viewer, or null when WebGL is unavailable.
// window.View3D.grid(opts) builds triangles for cell-based geometry (see below).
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

  const VS = `attribute vec3 p; attribute vec3 c; attribute vec3 n; uniform mat4 M; uniform vec3 L; uniform float lit; varying vec3 vc;
    void main() { gl_Position = M * vec4(p, 1.0); float d = max(dot(normalize(n + vec3(1e-6)), L), 0.0); vc = c * mix(1.0, 0.42 + 0.58 * d, lit); }`;
  const FS = `precision mediump float; varying vec3 vc; uniform float alpha; void main() { gl_FragColor = vec4(vc, alpha); }`;

  // Triangles for cell geometry. opts: { nx, ny, node(i, j) → [x, y] (corner positions),
  // color(c) → [r, g, b] 0..255 or null (cell not drawn), extrude(c) → bool, depth }.
  // Every drawn cell gets a front face at z = 0; extruded cells also a back face at
  // z = −depth and side walls wherever the neighbour is not extruded.
  function grid({ nx, ny, node, color, extrude, depth }) {
    const pos = [], col = [], nrm = [];
    const quad = (a, b, c, d, n, rgb) => {
      for (const v of [a, b, c, a, c, d]) { pos.push(v[0], v[1], v[2]); col.push(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255); nrm.push(n[0], n[1], n[2]); }
    };
    const P = (i, j, z) => { const [x, y] = node(i, j); return [x, y, z]; };
    const ext = (i, j) => i >= 0 && j >= 0 && i < nx && j < ny && extrude(j * nx + i);
    const fn = (a, b) => { const e = sub(b, a); return norm([e[1], -e[0], 0]); }; // outward normal of an edge walked counter-clockwise
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const c = j * nx + i, rgb = color(c); if (!rgb) continue;
      const a = P(i, j, 0), b = P(i + 1, j, 0), cc = P(i + 1, j + 1, 0), d = P(i, j + 1, 0);
      quad(a, b, cc, d, [0, 0, 1], rgb);
      if (!extrude(c)) continue;
      const z = -depth, A = P(i, j, z), B = P(i + 1, j, z), C = P(i + 1, j + 1, z), D = P(i, j + 1, z);
      quad(B, A, D, C, [0, 0, -1], rgb);
      if (!ext(i, j - 1)) quad(A, B, b, a, fn(a, b), rgb);
      if (!ext(i + 1, j)) quad(B, C, cc, b, fn(b, cc), rgb);
      if (!ext(i, j + 1)) quad(C, D, d, cc, fn(cc, d), rgb);
      if (!ext(i - 1, j)) quad(D, A, a, d, fn(d, a), rgb);
    }
    return { pos: new Float32Array(pos), col: new Float32Array(col), nrm: new Float32Array(nrm) };
  }

  function create(cv, ov) {
    const gl = cv.getContext('webgl', { antialias: true, alpha: false }) || cv.getContext('experimental-webgl');
    if (!gl) return null;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
    gl.useProgram(prog);
    const loc = { p: gl.getAttribLocation(prog, 'p'), c: gl.getAttribLocation(prog, 'c'), n: gl.getAttribLocation(prog, 'n'), M: gl.getUniformLocation(prog, 'M'), L: gl.getUniformLocation(prog, 'L'), lit: gl.getUniformLocation(prog, 'lit'), alpha: gl.getUniformLocation(prog, 'alpha') };
    const mk = () => ({ p: gl.createBuffer(), c: gl.createBuffer(), n: gl.createBuffer(), count: 0 });
    const bufs = { solid: mk(), glass: mk(), lines: mk() };
    const upload = (b, m) => {
      for (const k of ['p', 'c', 'n']) { gl.bindBuffer(gl.ARRAY_BUFFER, b[k]); gl.bufferData(gl.ARRAY_BUFFER, m[{ p: 'pos', c: 'col', n: 'nrm' }[k]], gl.DYNAMIC_DRAW); }
      b.count = m.pos.length / 3;
    };
    const drawBuf = (b, mode) => {
      if (!b.count) return;
      for (const k of ['p', 'c', 'n']) { gl.bindBuffer(gl.ARRAY_BUFFER, b[k]); gl.enableVertexAttribArray(loc[k]); gl.vertexAttribPointer(loc[k], 3, gl.FLOAT, false, 0, 0); }
      gl.drawArrays(mode, 0, b.count);
    };
    const octx = ov.getContext('2d');
    let scene = null, M = null, size = [1, 1, 1];
    const cam = { yaw: 0.5, pitch: 0.32, dist: 1, target: [0, 0, 0], fov: 0.65 };
    const v = {
      gl, stats: { tris: 0 },
      reset() {
        if (!scene) return;
        const { W, H, depth } = scene.bounds, diag = Math.hypot(W, H, depth);
        Object.assign(cam, { yaw: 0.5, pitch: 0.32, target: [W / 2, H / 2, -depth / 2], dist: 1.1 * diag / (2 * Math.tan(cam.fov / 2)) });
        v.render();
      },
      setScene(s, keepCamera) {
        const first = !scene, b = s.bounds, changed = first || ['W', 'H', 'depth'].some(k => Math.abs(b[k] - scene.bounds[k]) > 1e-12);
        scene = s;
        upload(bufs.solid, s.solid); upload(bufs.glass, s.glass || { pos: new Float32Array(0), col: new Float32Array(0), nrm: new Float32Array(0) });
        const ln = s.lines || { pos: [], col: [] };
        upload(bufs.lines, { pos: new Float32Array(ln.pos), col: new Float32Array(ln.col), nrm: new Float32Array(ln.pos.length) });
        v.stats.tris = s.solid.pos.length / 9;
        if (changed && !keepCamera) v.reset(); else v.render();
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
        const eye = [cam.target[0] + cam.dist * Math.sin(cam.yaw) * Math.cos(cam.pitch), cam.target[1] + cam.dist * Math.sin(cam.pitch), cam.target[2] + cam.dist * Math.cos(cam.yaw) * Math.cos(cam.pitch)];
        const diag = Math.hypot(scene.bounds.W, scene.bounds.H, scene.bounds.depth);
        M = mul(perspective(cam.fov, r.width / r.height, cam.dist * 0.02 + diag * 1e-3, cam.dist + 4 * diag), lookAt(eye, cam.target, [0, 1, 0]));
        gl.viewport(0, 0, wpx, hpx);
        gl.clearColor(0.067, 0.067, 0.067, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
        gl.uniformMatrix4fv(loc.M, false, M);
        gl.uniform3fv(loc.L, new Float32Array(norm([-0.35, 0.6, 0.72])));
        gl.uniform1f(loc.lit, 1); gl.uniform1f(loc.alpha, 1); gl.disable(gl.BLEND); gl.depthMask(true);
        gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1, 1);
        drawBuf(bufs.solid, gl.TRIANGLES);
        gl.disable(gl.POLYGON_OFFSET_FILL);
        gl.uniform1f(loc.lit, 0); drawBuf(bufs.lines, gl.LINES);
        gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthMask(false);
        gl.uniform1f(loc.lit, 1); gl.uniform1f(loc.alpha, 0.22); drawBuf(bufs.glass, gl.TRIANGLES);
        gl.depthMask(true); gl.disable(gl.BLEND);
        // overlay: labels and the colour legend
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
      },
    };
    // orbit (left drag), pan (right or Shift drag), zoom (wheel), reset (double-click)
    let dragging = null;
    cv.addEventListener('pointerdown', e => { dragging = { x: e.clientX, y: e.clientY, pan: e.button === 2 || e.shiftKey }; try { cv.setPointerCapture(e.pointerId); } catch { /* synthetic */ } });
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
