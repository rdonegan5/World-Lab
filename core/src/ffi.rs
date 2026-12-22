//! Plain C-ABI exports for WebAssembly (no wasm-bindgen needed).
//! Memory: JS allocates f64 buffers with `ws_alloc`, reads/writes them through
//! `memory.buffer`, and frees them with `ws_free`.

use crate::{bench, cases, integrate::Method, integrate::Stats};
use std::sync::Mutex;

static LAST: Mutex<[f64; 6]> = Mutex::new([0.0; 6]);

fn save(stats: &Stats, max_err: f64) {
    *LAST.lock().unwrap() = [
        stats.steps as f64,
        stats.rejected as f64,
        stats.cg_iters as f64,
        stats.factorizations as f64,
        max_err,
        stats.solves as f64,
    ];
}

#[no_mangle]
pub extern "C" fn ws_alloc(n: usize) -> *mut f64 {
    let mut v = vec![0.0f64; n.max(1)];
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `p` must come from `ws_alloc(n)` with the same `n`.
#[no_mangle]
pub unsafe extern "C" fn ws_free(p: *mut f64, n: usize) {
    drop(Vec::from_raw_parts(p, n.max(1), n.max(1)));
}

/// Stats of the last run: 0 steps, 1 rejected, 2 CG iterations, 3 factorisations,
/// 4 max error, 5 linear solves.
#[no_mangle]
pub extern "C" fn ws_last(i: u32) -> f64 {
    LAST.lock().unwrap().get(i as usize).copied().unwrap_or(f64::NAN)
}

#[no_mangle]
pub extern "C" fn ws_bench_adaptive(n: u32, tol: f64) -> f64 {
    let (sum, st) = bench::plate_adaptive(n as usize, tol);
    save(&st, 0.0);
    sum
}

#[no_mangle]
pub extern "C" fn ws_bench_fixed(n: u32, steps: u32) -> f64 {
    let (sum, st) = bench::plate_fixed(n as usize, steps as usize);
    save(&st, 0.0);
    sum
}

/// Run a validation case adaptively; returns the max error vs the analytic solution.
/// If `out` is non-null it receives the field (one value per cell, n_cells long).
///
/// # Safety
/// `out` must be null or point to at least n_cells f64.
#[no_mangle]
pub unsafe extern "C" fn ws_case(id: u32, n: u32, param: f64, method: u32, tol: f64, out: *mut f64) -> f64 {
    let case = cases::by_id(id, n as usize, param);
    let r = case.run_adaptive(Method::from_id(method), tol);
    if !out.is_null() {
        std::slice::from_raw_parts_mut(out, r.y.len()).copy_from_slice(&r.y);
    }
    save(&r.stats, r.max_err);
    r.max_err
}

/// Plane-wall convective series (Rust port) at ξ, for cross-checking the JS core.
#[no_mangle]
pub extern "C" fn ws_wall_series(xi: f64, bi: f64, fo: f64) -> f64 {
    let roots = crate::analytic::wall_roots(bi, 60);
    crate::analytic::wall_convective(xi, fo, &roots)
}

#[no_mangle]
pub extern "C" fn ws_erf(x: f64) -> f64 {
    crate::analytic::erf(x)
}
