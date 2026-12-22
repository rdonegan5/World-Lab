//! Fixed workloads timed identically natively (bin/spike) and in WASM (tools/wasm_check.mjs).

use crate::cases;
use crate::integrate::{Method, Stats};

/// 2D plate n×n, SDIRK3 adaptive to Fo=0.05 at tolerance `tol`.
pub fn plate_adaptive(n: usize, tol: f64) -> (f64, Stats) {
    let case = cases::plate(n);
    let mut s = case.solver(Method::Sdirk3);
    s.atol = tol;
    s.lin_rtol = 1e-10;
    s.advance_to(case.t_end);
    (s.y.iter().sum(), s.stats)
}

/// 2D plate n×n, `steps` fixed backward-Euler steps (one factorisation): per-step cost.
pub fn plate_fixed(n: usize, steps: usize) -> (f64, Stats) {
    let case = cases::plate(n);
    let mut s = case.solver(Method::BackwardEuler);
    s.lin_rtol = 1e-10;
    s.advance_fixed(case.t_end, steps);
    (s.y.iter().sum(), s.stats)
}
