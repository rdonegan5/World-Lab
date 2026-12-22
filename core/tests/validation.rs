//! Validation tests: errors vs analytic solutions and observed convergence orders.

use worldsim_core::{cases, cases::Case, Method};

fn observed_order(make: &dyn Fn(usize) -> Case, n: usize, tol: f64) -> (f64, f64) {
    let e1 = make(n).run_adaptive(Method::Sdirk3, tol).max_err;
    let e2 = make(2 * n).run_adaptive(Method::Sdirk3, tol).max_err;
    (e2, (e1 / e2).log2())
}

#[test]
fn slab_space_order_2() {
    let (e, p) = observed_order(&cases::slab_dirichlet, 40, 1e-10);
    assert!(e < 1e-4, "error {e}");
    assert!((p - 2.0).abs() < 0.1, "order {p}");
}

#[test]
fn semi_infinite_space_order_2() {
    let (e, p) = observed_order(&cases::semi_infinite, 80, 1e-10);
    assert!(e < 2e-4, "error {e}");
    assert!((p - 2.0).abs() < 0.1, "order {p}");
}

#[test]
fn wall_convective_space_order_2() {
    for bi in [1.0, 10.0] {
        let (e, p) = observed_order(&|n| cases::wall_convective(n, bi), 40, 1e-10);
        assert!(e < 5e-5, "Bi {bi} error {e}");
        assert!((p - 2.0).abs() < 0.1, "Bi {bi} order {p}");
    }
}

#[test]
fn plate_2d_space_order_2() {
    let (e, p) = observed_order(&cases::plate, 16, 1e-7);
    assert!(e < 2e-3, "error {e}");
    assert!((p - 2.0).abs() < 0.15, "order {p}");
}

#[test]
fn steady_2d_converges() {
    let (e, p) = observed_order(&cases::steady_sine, 40, 0.0);
    assert!(e < 2e-4, "error {e}");
    assert!(p > 1.85, "order {p}");
}

#[test]
fn time_orders() {
    let c = cases::slab_sine(100);
    let reference = c.run_fixed(Method::Sdirk3, 8000).y;
    for (m, want) in [
        (Method::BackwardEuler, 1.0),
        (Method::Bdf2, 2.0),
        (Method::Sdirk2, 2.0),
        (Method::Sdirk3, 3.0),
    ] {
        let e1 = cases::max_diff(&c.run_fixed(m, 40).y, &reference);
        let e2 = cases::max_diff(&c.run_fixed(m, 80).y, &reference);
        let p = (e1 / e2).log2();
        assert!((p - want).abs() < 0.1, "{m:?}: order {p}, want {want}");
    }
}

#[test]
fn adaptive_error_tracks_tolerance() {
    let c = cases::plate(24);
    let reference = c.run_adaptive(Method::Sdirk3, 1e-11).y;
    for m in [Method::Sdirk2, Method::Sdirk3] {
        for tol in [1e-3, 1e-5] {
            let r = c.run_adaptive(m, tol);
            let e = cases::max_diff(&r.y, &reference);
            assert!(e < 2.0 * tol, "{m:?} tol {tol}: time error {e}");
        }
    }
}

#[test]
fn energy_balance() {
    // Heat stored = time integral of boundary inflow (checked with trapezoid on fine steps).
    let c = cases::wall_convective(50, 5.0);
    let mut s = c.solver(Method::Sdirk3);
    let e0: f64 = s.y.iter().zip(&s.sys.c).map(|(y, c)| y * c).sum();
    let mut q_int = 0.0;
    let mut q_prev = c.grid.boundary_heat_in(&s.sys, &s.y);
    let steps = 4000;
    let h = c.t_end / steps as f64;
    for _ in 0..steps {
        s.step_fixed(h);
        let q = c.grid.boundary_heat_in(&s.sys, &s.y);
        q_int += 0.5 * h * (q + q_prev);
        q_prev = q;
    }
    let e1: f64 = s.y.iter().zip(&s.sys.c).map(|(y, c)| y * c).sum();
    assert!(((e1 - e0) - q_int).abs() < 1e-6, "stored {} vs inflow {}", e1 - e0, q_int);
}
