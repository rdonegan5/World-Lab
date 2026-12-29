//! Electrostatics through the shared elliptic solver, against exact solutions:
//! layered plane capacitors (exact to round-off), a charged layer between plates (second order),
//! and the coaxial capacitor with curved conductors (second order with sub-cell outlines).

use worldsim_core::electro::{coax_capacitance, coax_phi, Electro, Layered, EPS0};
use worldsim_core::elliptic::Side;

/// Plates on the bottom (v0) and top (v1) sides, insulating left/right, horizontal layers.
fn plates(nx: usize, ny: usize, h: f64, layers: &[(f64, f64, f64)], v0: f64, v1: f64) -> (Electro, Layered) {
    let w = 0.02;
    let mut es = Electro::new(nx, ny, w / nx as f64, h / ny as f64);
    let mut edges = vec![0.0];
    let (mut er, mut rho) = (vec![], vec![]);
    for &(top, e, r) in layers {
        edges.push(top);
        er.push(e);
        rho.push(r);
    }
    for j in 0..ny {
        let y = (j as f64 + 0.5) * h / ny as f64;
        let k = (0..layers.len()).find(|&k| y < edges[k + 1]).unwrap();
        for i in 0..nx {
            es.set_dielectric(j * nx + i, er[k], rho[k]);
        }
    }
    es.p.side = [Side::Zero, Side::Zero, Side::Value(v0), Side::Value(v1)];
    (es, Layered::new(edges, er, rho, v0, v1))
}

#[test]
fn layered_capacitor_is_exact() {
    let h = 0.01;
    // glass under air, layer boundary on a cell face (ny = 40: 0.004 = 16 cells)
    let (es, ex) = plates(8, 40, h, &[(0.004, 7.0, 0.0), (0.01, 1.0, 0.0)], 0.0, 100.0);
    let r = es.solve();
    assert!(r.sol.ok, "solve failed: res {}", r.sol.res);
    let mut err: f64 = 0.0;
    for j in 0..40 {
        let y = (j as f64 + 0.5) * h / 40.0;
        err = err.max((r.sol.u[j * 8 + 3] - ex.phi(y)).abs());
    }
    assert!(err < 1e-8, "max potential error {err} V");
    // charge on the bottom plate per metre of depth = σ·W; capacitance from charge and from energy
    let (q, c_exact) = (r.side_charge(2), ex.capacitance() * 0.02);
    assert!(((q / (0.0 - 100.0)) - c_exact).abs() / c_exact < 1e-10, "C = {} vs {c_exact}", q / -100.0);
    assert!((2.0 * r.sol.energy / 1e4 - c_exact).abs() / c_exact < 1e-10, "energy C = {}", 2.0 * r.sol.energy / 1e4);
    assert!(r.sol.balance() < 1e-10, "charge balance {}", r.sol.balance());
    // the field is V/m and continuous D across the interface: E jumps by ε_r
    let (e_glass, e_air) = (r.e[5 * 8 + 3][1], r.e[30 * 8 + 3][1]);
    assert!((e_air / e_glass - 7.0).abs() < 1e-8, "E ratio {}", e_air / e_glass);
}

#[test]
fn charged_layer_converges_at_second_order() {
    let h = 0.01;
    let mut errs = vec![];
    for ny in [20, 40, 80] {
        let (es, ex) = plates(4, ny, h, &[(0.005, 2.0, 1e-4), (0.01, 4.0, -3e-5)], 10.0, -10.0);
        let r = es.solve();
        let mut e: f64 = 0.0;
        for j in 0..ny {
            let y = (j as f64 + 0.5) * h / ny as f64;
            e = e.max((r.sol.u[j * 4 + 1] - ex.phi(y)).abs());
        }
        assert!(r.sol.balance() < 1e-9, "balance {}", r.sol.balance());
        errs.push(e);
    }
    let p1 = (errs[0] / errs[1]).log2();
    let p2 = (errs[1] / errs[2]).log2();
    assert!((p1 - 2.0).abs() < 0.2 && (p2 - 2.0).abs() < 0.2, "orders {p1} {p2}, errors {errs:?}");
}

/// Coax in a square box: inner conductor r < a at `va`, everything beyond r > b at 0, with the exact
/// circle crossings as wall fractions. Returns (capacitance error, max potential error / va).
fn coax(n: usize, a: f64, b: f64, er: f64, smooth: bool) -> (f64, f64) {
    let l = 2.0 * b * 1.1;
    let d = l / n as f64;
    let (cx, cy) = (0.5 * l, 0.5 * l);
    let va = 50.0;
    let mut es = Electro::new(n, n, d, d);
    let r_at = |i: usize, j: usize| ((i as f64 + 0.5) * d - cx).hypot((j as f64 + 0.5) * d - cy);
    for j in 0..n {
        for i in 0..n {
            let r = r_at(i, j);
            let c = j * n + i;
            if r < a {
                es.set_conductor(c, 0, va);
            } else if r > b {
                es.set_conductor(c, 1, 0.0);
            } else {
                es.set_dielectric(c, er, 0.0);
            }
        }
    }
    if smooth {
        let mut wall = vec![f64::NAN; 4 * n * n];
        for j in 0..n {
            for i in 0..n {
                let c = j * n + i;
                if es.p.held[c].is_finite() {
                    continue;
                }
                let (px, py) = ((i as f64 + 0.5) * d - cx, (j as f64 + 0.5) * d - cy);
                for (k, (di, dj)) in [(-1i64, 0i64), (1, 0), (0, -1), (0, 1)].into_iter().enumerate() {
                    let (ni, nj) = (i as i64 + di, j as i64 + dj);
                    if ni < 0 || nj < 0 || ni >= n as i64 || nj >= n as i64 {
                        continue;
                    }
                    let nc = nj as usize * n + ni as usize;
                    if !es.p.held[nc].is_finite() {
                        continue;
                    }
                    // |p + t·s| = R with s the step to the neighbour: smallest t in (0, 1]
                    let rr = if r_at(ni as usize, nj as usize) < a { a } else { b };
                    let (sx, sy) = (di as f64 * d, dj as f64 * d);
                    let (qa, qb, qc) = (sx * sx + sy * sy, 2.0 * (px * sx + py * sy), px * px + py * py - rr * rr);
                    let disc = (qb * qb - 4.0 * qa * qc).max(0.0).sqrt();
                    let ts = [(-qb - disc) / (2.0 * qa), (-qb + disc) / (2.0 * qa)];
                    wall[4 * c + k] = ts.iter().copied().filter(|t| *t > 0.0 && *t <= 1.0 + 1e-12).fold(f64::NAN, |m, t| if m.is_nan() { t } else { m.min(t) });
                }
            }
        }
        es.p.wall = wall;
    }
    let res = es.solve();
    assert!(res.sol.ok);
    assert!(res.sol.balance() < 1e-9, "balance {}", res.sol.balance());
    let c_ex = coax_capacitance(a, b, er);
    let c = res.charge(0) / va;
    // the outer conductor carries the opposite charge
    assert!((res.charge(1) + res.charge(0)).abs() < 1e-9 * res.charge(0).abs());
    let mut pe: f64 = 0.0;
    for j in 0..n {
        for i in 0..n {
            let c = j * n + i;
            if !es.p.held[c].is_finite() {
                pe = pe.max((res.sol.u[c] - coax_phi(r_at(i, j), a, b, va, 0.0)).abs());
            }
        }
    }
    let _ = EPS0;
    ((c - c_ex).abs() / c_ex, pe / va)
}

#[test]
fn coax_capacitance_second_order_with_true_outlines() {
    let (a, b) = (0.005, 0.02);
    let e: Vec<(f64, f64)> = [40, 80, 160].iter().map(|&n| coax(n, a, b, 2.25, true)).collect();
    // second order in the potential, and the capacitance within 0.3% on 80 cells across
    let p = (e[1].1 / e[2].1).log2();
    assert!(p > 1.6, "potential order {p}: {e:?}");
    assert!(e[1].0 < 3e-3 && e[2].0 < 1e-3, "capacitance errors {e:?}");
    // staircase conductors are far worse on the same grid (in the potential; their capacitance can land close by luck)
    let st = coax(80, a, b, 2.25, false);
    assert!(st.1 > 5.0 * e[1].1, "staircase {st:?} vs smooth {:?}", e[1]);
    eprintln!("coax smooth {e:?} staircase {st:?}");
}

#[test]
fn unanchored_problem_is_reported() {
    let mut es = Electro::new(10, 10, 0.001, 0.001);
    es.p.side = [Side::Zero; 4];
    let r = es.solve();
    assert!(!r.sol.ok && !r.sol.anchored);
}
