// WorldSim background solver: runs the jobs in jobs.js on its own copy of the WASM core, so a
// long solve (grid error estimate, convergence study) leaves the page responsive. The page
// cancels a job by terminating this worker and starting a fresh one.
'use strict';
importScripts('jobs.js');
let W = null;
const ready = fetch('worldsim_core.wasm').then(r => r.arrayBuffer()).then(b => WebAssembly.instantiate(b, {})).then(m => { W = m.instance.exports; });
// every Float64Array in the result is moved, not copied
const transfers = o => { const out = []; const walk = x => { if (x instanceof Float64Array) out.push(x.buffer); else if (x && typeof x === 'object') Object.values(x).forEach(walk); }; walk(o); return out; };
self.onmessage = async e => {
  const { id, type, job } = e.data;
  try {
    await ready;
    let last = 0;
    const progress = (f, msg) => { const now = Date.now(); if (now - last < 100 && f < 1) return; last = now; self.postMessage({ id, progress: f, msg }); };
    const out = self.WSJobs[type](W, job, progress);
    self.postMessage({ id, out }, transfers(out));
  } catch (err) { self.postMessage({ id, error: String(err && err.stack || err) }); }
};
