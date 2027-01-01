//! Floating conductors (fixed charge, unknown potential) against exact answers:
//! - a metal slab floating between the plates of a plane capacitor, uncharged and charged, one and two
//!   slabs at once (exact to round-off: the field is uniform in each gap);
//! - a floating metal tube between the conductors of a coaxial cable (second order with true outlines);
//! - a charged floating sphere inside a grounded sphere, in round (r-z) mode (second order);
//! - a floating conductor with nothing else fixing the potential is reported as undetermined.

use worldsim_core::electro::{floating_slab_v, floating_sphere_v, floating_tube_v, Electro, EPS0};
use worldsim_core::elliptic::Side;

/// Plane capacitor, plates on the bottom (v0) and top (v1) sides, width w, with metal slabs across the whole
/// width: `slabs` = (bottom, top) in s, each its own conductor 0, 1, ... (cell rows must align with them).
fn plates(ny: usize, h: f64, er: f64, slabs: &[(f64, f64)], v0: f64, v1: f64) -> Electro {
    let (nx, w) = (4, 0.02);
    let dy = h / ny as f64;
    let mut es = Electro::new(nx, ny, w / nx as f64, dy);
    for j in 0..ny {
        let y = (j as f64 + 0.5) * dy;
        for i in 0..nx {
            let c = j * nx + i;
            match slabs.iter().position(|&(a, b)| y > a && y < b) {
                Some(k) => es.set_conductor(c, k as i32, 0.0),
                None => es.set_dielectric(c, er, 0.0),
            }
        }
    }
    es.p.side = [Side::Zero, Side::Zero, Side::Value(v0), Side::Value(v1)];
    es
}

#[test]
fn floating_slab_is_exact() {
    let (h, w) = (0.01, 0.02);
    let (a, t) = (0.003, 0.002);
    for &(er, q) in &[(1.0, 0.0), (4.0, 0.0), (1.0, 3e-7), (2.5, -1e-7)] {
        let mut es = plates(50, h, er, &[(a, a + t)], 0.0, 100.0);
        es.set_floating(0, q * w); // charge per metre of depth = σ·width
        let r = es.solve();
        assert!(r.sol.ok);
        let v_ex = floating_slab_v(a, t, h, 0.0, 100.0, q, er);
        let v = r.potential(0);
        assert!((v - v_ex).abs() < 1e-9 * 100.0, "er {er} q {q}: V {v} vs {v_ex}");
        assert!((r.charge(0) - q * w).abs() < 1e-9 * (EPS0 * er * 100.0 / h * w), "charge {} vs {}", r.charge(0), q * w);
        assert!(r.sol.balance() < 1e-9, "balance {}", r.sol.balance());
        // the potential is linear in each gap
        let gap = |s: f64| if s < a { v * s / a } else { v + (100.0 - v) * (s - a - t) / (h - a - t) };
        for j in 0..50 {
            let s = (j as f64 + 0.5) * h / 50.0;
            if s < a || s > a + t {
                assert!((r.sol.u[j * 4] - gap(s)).abs() < 1e-8, "φ at {s}");
            }
        }
    }
}

#[test]
fn two_floating_slabs_split_the_voltage() {
    // two uncharged slabs: the field is the same in all three gaps, so each slab sits where the
    // uniform field puts it
    let h = 0.01;
    let s = [(0.002, 0.003), (0.006, 0.0075)];
    let mut es = plates(40, h, 3.0, &s, 0.0, 90.0);
    es.set_floating(0, 0.0);
    es.set_floating(1, 0.0);
    let r = es.solve();
    assert!(r.sol.ok);
    let gaps = h - (s[0].1 - s[0].0) - (s[1].1 - s[1].0);
    let e = 90.0 / gaps;
    let (v0, v1) = (e * s[0].0, e * (s[0].0 + s[1].0 - s[0].1));
    assert!((r.potential(0) - v0).abs() < 1e-8, "{} vs {v0}", r.potential(0));
    assert!((r.potential(1) - v1).abs() < 1e-8, "{} vs {v1}", r.potential(1));
    assert!(r.charge(0).abs() < 1e-12 && r.charge(1).abs() < 1e-12);
}

/// Wall fractions for free cells next to held cells whose outline is a circle about (cx, cy): the radius of
/// the outline between a free cell and a held neighbour is `outline(r of the free cell, r of the neighbour)`.
fn circle_walls(es: &mut Electro, n: usize, ny: usize, d: f64, cx: f64, cy: f64, outline: &dyn Fn(f64, f64) -> f64) {
    let r_at = |i: usize, j: usize| ((i as f64 + 0.5) * d - cx).hypot((j as f64 + 0.5) * d - cy);
    let mut wall = vec![f64::NAN; 4 * n * ny];
    for j in 0..ny {
        for i in 0..n {
            let c = j * n + i;
            if es.p.held[c].is_finite() {
                continue;
            }
            let (px, py) = ((i as f64 + 0.5) * d - cx, (j as f64 + 0.5) * d - cy);
            for (k, (di, dj)) in [(-1i64, 0i64), (1, 0), (0, -1), (0, 1)].into_iter().enumerate() {
                let (ni, nj) = (i as i64 + di, j as i64 + dj);
                if ni < 0 || nj < 0 || ni >= n as i64 || nj >= ny as i64 || !es.p.held[nj as usize * n + ni as usize].is_finite() {
                    continue;
                }
                let rr = outline(r_at(i, j), r_at(ni as usize, nj as usize));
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

/// Coax a < r < c, tube c..d floating with charge q, gap d < r < b; returns the tube's potential error / va.
fn coax_tube(n: usize, q: f64) -> f64 {
    let (a, c, dd, b, va, er) = (0.004, 0.009, 0.012, 0.02, 50.0, 2.0);
    let l = 2.2 * b;
    let d = l / n as f64;
    let m = l * 0.5;
    let mut es = Electro::new(n, n, d, d);
    for j in 0..n {
        for i in 0..n {
            let r = ((i as f64 + 0.5) * d - m).hypot((j as f64 + 0.5) * d - m);
            let cell = j * n + i;
            if r < a {
                es.set_conductor(cell, 0, va);
            } else if r > c && r < dd {
                es.set_conductor(cell, 1, 0.0);
            } else if r > b {
                es.set_conductor(cell, 2, 0.0);
            } else {
                es.set_dielectric(cell, er, 0.0);
            }
        }
    }
    circle_walls(&mut es, n, n, d, m, m, &|rf, rn| if rn < a { a } else if rn > b { b } else if rf < c { c } else { dd });
    es.set_floating(1, q);
    let r = es.solve();
    assert!(r.sol.ok);
    assert!(r.sol.balance() < 1e-9, "balance {}", r.sol.balance());
    assert!((r.charge(1) - q).abs() < 1e-9 * r.charge(0).abs(), "tube charge {} vs {q}", r.charge(1));
    (r.potential(1) - floating_tube_v(a, c, dd, b, va, 0.0, q, er)).abs() / va
}

#[test]
fn floating_tube_in_a_coax_second_order() {
    for &q in &[0.0, 2e-9] {
        let e: Vec<f64> = [40, 80, 160].iter().map(|&n| coax_tube(n, q)).collect();
        let p = (e[1] / e[2]).log2();
        assert!(e[2] < 2e-3, "q {q}: errors {e:?}");
        assert!(p > 1.4 || e[2] < 1e-5, "q {q}: errors {e:?}, order {p}");
    }
}

/// A sphere of radius a floating with charge q inside a grounded sphere b (round mode); returns its potential error / V.
fn sphere(n: usize, q: f64) -> f64 {
    let (a, b, er) = (0.01, 0.04, 1.0);
    let (lr, nz) = (1.1 * b, 2 * n);
    let d = lr / n as f64;
    let zc = 0.5 * nz as f64 * d;
    let mut es = Electro::axisymmetric(n, nz, d, d);
    for j in 0..nz {
        for i in 0..n {
            let r = ((i as f64 + 0.5) * d).hypot((j as f64 + 0.5) * d - zc);
            let c = j * n + i;
            if r < a {
                es.set_conductor(c, 0, 0.0);
            } else if r > b {
                es.set_conductor(c, 1, 0.0);
            } else {
                es.set_dielectric(c, er, 0.0);
            }
        }
    }
    circle_walls(&mut es, n, nz, d, 0.0, zc, &|_, rn| if rn < a { a } else { b });
    es.p.side = [Side::Zero, Side::Value(0.0), Side::Value(0.0), Side::Value(0.0)];
    es.set_floating(0, q);
    let r = es.solve();
    assert!(r.sol.ok);
    assert!((r.charge(0) - q).abs() < 1e-9 * q.abs(), "charge {} vs {q}", r.charge(0));
    assert!((r.charge(1) + q).abs() < 1e-8 * q.abs(), "outer {}", r.charge(1));
    let v = floating_sphere_v(a, b, q, er);
    (r.potential(0) - v).abs() / v.abs()
}

#[test]
fn charged_floating_sphere_second_order() {
    let q = 1e-10; // 0.1 nC: about 120 V on a 1 cm sphere
    let e: Vec<f64> = [20, 40, 80].iter().map(|&n| sphere(n, q)).collect();
    let p = (e[1] / e[2]).log2();
    assert!(e[2] < 5e-3, "errors {e:?}");
    assert!(p > 1.4 || e[2] < 1e-5, "errors {e:?}, order {p}");
}

#[test]
fn lone_floating_conductor_is_undetermined() {
    // nothing fixes any potential: a floating conductor alone has no defined potential
    let mut es = plates(20, 0.01, 1.0, &[(0.004, 0.006)], 0.0, 0.0);
    es.p.side = [Side::Zero; 4];
    es.set_floating(0, 0.0);
    let r = es.solve();
    assert!(!r.sol.ok);
    assert!(r.potential(0).is_nan());
}

#[test]
fn floating_at_its_held_potential_changes_nothing() {
    // a slab held at the potential the uniform field gives it carries no charge, so floating it with
    // zero charge must give the same field to round-off
    let h = 0.01;
    let mut held = plates(50, h, 1.0, &[(0.003, 0.005)], 0.0, 100.0);
    let v = floating_slab_v(0.003, 0.002, h, 0.0, 100.0, 0.0, 1.0);
    for c in 0..held.p.held.len() {
        if held.p.held[c].is_finite() {
            held.p.held[c] = v;
        }
    }
    let a = held.solve();
    held.set_floating(0, 0.0);
    let b = held.solve();
    assert!(a.charge(0).abs() < 1e-12);
    let du = a.sol.u.iter().zip(&b.sol.u).fold(0.0f64, |m, (x, y)| m.max((x - y).abs()));
    assert!(du < 1e-8, "max change {du}");
}
