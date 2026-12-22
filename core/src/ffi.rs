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

#[no_mangle]
pub extern "C" fn ws_erfc(x: f64) -> f64 {
    crate::analytic::erfc(x)
}

/// Slab with both faces at 0, initial 1: θ(ξ, Fo).
#[no_mangle]
pub extern "C" fn ws_slab_theta(xi: f64, fo: f64) -> f64 {
    crate::analytic::slab_theta(xi, fo)
}

static ROOTS: Mutex<(f64, Vec<f64>)> = Mutex::new((f64::NAN, Vec::new()));

/// Plane wall (centre ξ=0 insulated, surface ξ=1 convecting): θ(ξ, Bi, Fo). Roots cached per Bi.
#[no_mangle]
pub extern "C" fn ws_wall_theta(xi: f64, bi: f64, fo: f64) -> f64 {
    let mut r = ROOTS.lock().unwrap();
    if r.0 != bi {
        *r = (bi, crate::analytic::wall_roots(bi, 80));
    }
    crate::analytic::wall_convective(xi, fo, &r.1)
}

// ---------------------------------------------------------------------------
// Live simulation API used by the web page.
// ---------------------------------------------------------------------------

use crate::grid::{Bc, Grid};
use crate::integrate::Solver;

pub struct Sim {
    grid: Grid,
    solver: Option<Solver>,
}

/// New simulation on an nx×ny grid with cell size dx×dy (m). Returns a handle.
#[no_mangle]
pub extern "C" fn ws_sim_new(nx: u32, ny: u32, dx: f64, dy: f64) -> *mut Sim {
    Box::into_raw(Box::new(Sim { grid: Grid::new(nx as usize, ny as usize, dx, dy), solver: None }))
}

/// # Safety
/// `sim` must come from `ws_sim_new` and not be used afterwards.
#[no_mangle]
pub unsafe extern "C" fn ws_sim_free(sim: *mut Sim) {
    if !sim.is_null() {
        drop(Box::from_raw(sim));
    }
}

unsafe fn sl<'a>(p: *const f64, n: usize) -> &'a [f64] {
    std::slice::from_raw_parts(p, n)
}

/// Configure cells and boundary conditions. Arrays have one value per cell
/// (`inside` 0/1, `k` W/mK, `rhoc` J/m³K, `source` W/m³, `t0` initial °C) or four per
/// cell for the faces -x,+x,-y,+y (`bct` 0 insulated, 1 fixed T=a, 2 flux q=a W/m²,
/// 3 convection h=a, T∞=b). With `keep` = 1 and an unchanged cell mask the current
/// temperatures and time are kept (live edits); otherwise the state restarts from `t0`.
/// Returns the number of body cells.
///
/// # Safety
/// All pointers must point to arrays of the sizes above.
#[no_mangle]
pub unsafe extern "C" fn ws_sim_setup(
    sim: *mut Sim,
    inside: *const f64,
    k: *const f64,
    rhoc: *const f64,
    source: *const f64,
    t0: *const f64,
    bct: *const f64,
    bca: *const f64,
    bcb: *const f64,
    keep: u32,
) -> u32 {
    let s = &mut *sim;
    let n = s.grid.nx * s.grid.ny;
    let old_mask = s.grid.inside.clone();
    let g = &mut s.grid;
    let (ins, kk, rc, src) = (sl(inside, n), sl(k, n), sl(rhoc, n), sl(source, n));
    let (bt, ba, bb) = (sl(bct, 4 * n), sl(bca, 4 * n), sl(bcb, 4 * n));
    for c in 0..n {
        g.inside[c] = ins[c] > 0.5;
        g.k[c] = kk[c].max(1e-12);
        g.rhoc[c] = rc[c].max(1e-12);
        g.source[c] = src[c];
        for d in 0..4 {
            let i = 4 * c + d;
            g.bc[c][d] = match bt[i] as i32 {
                1 => Bc::Fixed(ba[i]),
                2 => Bc::Flux(ba[i]),
                3 => Bc::Convection { h: ba[i], tinf: bb[i] },
                _ => Bc::Insulated,
            };
        }
    }
    let sys = s.grid.assemble();
    let nb = sys.n;
    let same = old_mask == s.grid.inside;
    match (&mut s.solver, keep == 1 && same) {
        (Some(solver), true) => solver.set_system(sys),
        _ => {
            let y0 = sys.gather(sl(t0, n));
            let mut solver = Solver::new(sys, y0, Method::Sdirk3);
            solver.atol = 1e-3;
            solver.lin_rtol = 1e-10;
            s.solver = Some(solver);
        }
    }
    nb as u32
}

/// # Safety
/// `sim` must be a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_sim_set_tol(sim: *mut Sim, atol: f64, method: u32) {
    if let Some(s) = (*sim).solver.as_mut() {
        s.atol = atol;
        s.method = Method::from_id(method);
    }
}

/// Advance to time `t_end` (s) with at most `max_steps` step attempts.
/// Returns 1 reached, 2 budget used up, 0 failure.
///
/// # Safety
/// `sim` must be a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_sim_advance(sim: *mut Sim, t_end: f64, max_steps: u32) -> u32 {
    match (*sim).solver.as_mut() {
        Some(s) => s.advance_until(t_end, max_steps as usize),
        None => 0,
    }
}

/// Jump to steady state. Returns CG iterations.
///
/// # Safety
/// `sim` must be a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_sim_steady(sim: *mut Sim) -> u32 {
    match (*sim).solver.as_mut() {
        Some(s) => s.to_steady() as u32,
        None => 0,
    }
}

/// Write the temperature field (one value per grid cell, NaN outside the body).
///
/// # Safety
/// `out` must hold nx*ny f64.
#[no_mangle]
pub unsafe extern "C" fn ws_sim_field(sim: *mut Sim, out: *mut f64) {
    let s = &*sim;
    let n = s.grid.nx * s.grid.ny;
    let o = std::slice::from_raw_parts_mut(out, n);
    o.iter_mut().for_each(|v| *v = f64::NAN);
    if let Some(sv) = &s.solver {
        for (u, &c) in sv.sys.cells.iter().enumerate() {
            o[c] = sv.y[u];
        }
    }
}

/// Scalars: 0 t, 1 step size h, 2 steps, 3 rejected, 4 CG iterations, 5 linear solves,
/// 6 stored heat ΣCT (J/m), 7 integrated inflow (J/m), 8 inflow rate now (W/m),
/// 9 factorisations.
///
/// # Safety
/// `sim` must be a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_sim_get(sim: *mut Sim, what: u32) -> f64 {
    let Some(s) = (*sim).solver.as_ref() else { return f64::NAN };
    match what {
        0 => s.t,
        1 => s.h,
        2 => s.stats.steps as f64,
        3 => s.stats.rejected as f64,
        4 => s.stats.cg_iters as f64,
        5 => s.stats.solves as f64,
        6 => s.energy(),
        7 => s.heat_in,
        8 => s.net_inflow(&s.y),
        9 => s.stats.factorizations as f64,
        _ => f64::NAN,
    }
}
