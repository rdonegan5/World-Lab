//! Magnetostatics through the shared elliptic solver, against exact solutions: the flat solenoid
//! (current sheets, exact to round-off), the coaxial cable / toroid (B by Ampère, inductance by the
//! energy), a long straight wire, an iron rod and an iron shield in a uniform field, and a round
//! permanent magnet.

use std::f64::consts::PI;
use worldsim_core::elliptic::Side;
use worldsim_core::magneto::{coax_b, coax_inductance, magnet_rod_b, shield_factor, Magneto, MU0};

/// Two vertical current slabs (+J on the left, −J on the right) across the full height; the left side holds
/// A = 0, the right side and top/bottom let the field cross. The core between the slabs has μ_r `core`.
#[test]
fn flat_solenoid_is_exact() {
    let (nx, ny, w, h) = (40, 6, 0.04, 0.01);
    let (dx, dy) = (w / nx as f64, h / ny as f64);
    let mut m = Magneto::new(nx, ny, dx, dy);
    let jz = 2e6; // A/m²: slabs 4 cells = 4 mm thick → 8 kA per metre of height
    for jj in 0..ny {
        for i in 0..nx {
            let c = jj * nx + i;
            let (mur, j) = match i {
                8..=11 => (1.0, jz),
                28..=31 => (1.0, -jz),
                12..=27 => (500.0, 0.0),
                _ => (1.0, 0.0),
            };
            m.set(c, mur, j, [0.0; 2]);
        }
    }
    m.p.side = [Side::Value(0.0), Side::Zero, Side::Zero, Side::Zero];
    let r = m.solve();
    assert!(r.sol.ok && r.balance < 1e-10);
    // H = n I = J t in the core (Ampère round a loop through the core and out where the field is zero)
    let hk = jz * 4.0 * dx;
    for i in [14, 20, 25] {
        let by = r.b[2 * nx + i][1];
        assert!((by - MU0 * 500.0 * hk).abs() < 1e-10 * by.abs(), "B_y {by} vs {}", MU0 * 500.0 * hk);
        assert!((r.h[2 * nx + i][1] - hk).abs() < 1e-9 * hk);
    }
    // no field outside
    for i in [2, 36] {
        assert!(r.b[2 * nx + i][1].abs() < 1e-12, "outside B {}", r.b[2 * nx + i][1]);
    }
    assert!(r.current.abs() < 1e-9);
}

/// Disc of cells (staircase) — cells with centre within r of (cx, cy).
fn ring_cells(n: usize, d: f64, cx: f64, cy: f64, r0: f64, r1: f64) -> Vec<usize> {
    let mut v = vec![];
    for j in 0..n {
        for i in 0..n {
            let r = ((i as f64 + 0.5) * d - cx).hypot((j as f64 + 0.5) * d - cy);
            if r >= r0 && r < r1 {
                v.push(j * n + i);
            }
        }
    }
    v
}

/// Coax: core r < a carries +I, sheath b < r < c carries −I, each uniform. Returns (max |B| error in the gap
/// / B(a), inductance error).
fn coax(n: usize) -> (f64, f64) {
    let (a, b, c, i0) = (0.004, 0.012, 0.015, 100.0);
    let l = 2.0 * c * 1.15;
    let d = l / n as f64;
    let (cx, cy) = (0.5 * l, 0.5 * l);
    let mut m = Magneto::new(n, n, d, d);
    for (cells, cur) in [(ring_cells(n, d, cx, cy, 0.0, a), i0), (ring_cells(n, d, cx, cy, b, c), -i0)] {
        let jz = cur / (cells.len() as f64 * d * d); // the whole current, however the circle is cut
        for k in cells {
            m.set(k, 1.0, jz, [0.0; 2]);
        }
    }
    let r = m.solve();
    assert!(r.sol.ok && r.balance < 1e-9);
    let mut e: f64 = 0.0;
    for j in 0..n {
        for i in 0..n {
            let rr = ((i as f64 + 0.5) * d - cx).hypot((j as f64 + 0.5) * d - cy);
            // a staircase outline disturbs the field within a few cells of it: stay 15% of the gap away
            if rr > a + 0.15 * (b - a) && rr < b - 0.15 * (b - a) {
                let bm = r.b[j * n + i][0].hypot(r.b[j * n + i][1]);
                e = e.max((bm - coax_b(rr, a, b, c, i0)).abs());
            }
        }
    }
    let l_num = 2.0 * r.energy / (i0 * i0);
    (e / coax_b(a, a, b, c, i0), (l_num / coax_inductance(a, b, c) - 1.0).abs())
}

#[test]
fn coax_field_and_inductance() {
    // the energy integral matches the closed form
    let (a, b, c, i0) = (0.004, 0.012, 0.015, 100.0);
    let mut w = 0.0;
    let nr = 200000;
    for k in 0..nr {
        let r = (k as f64 + 0.5) * c / nr as f64;
        w += coax_b(r, a, b, c, i0).powi(2) / (2.0 * MU0) * 2.0 * PI * r * c / nr as f64;
    }
    assert!((2.0 * w / (i0 * i0) / coax_inductance(a, b, c) - 1.0).abs() < 1e-6);
    let e: Vec<(f64, f64)> = [60, 120, 240].iter().map(|&n| coax(n)).collect();
    eprintln!("coax {e:?}");
    assert!(e[1].0 < 0.02 && e[2].0 < 0.01, "B errors {e:?}");
    assert!(e[1].1 < 0.02 && e[2].1 < 0.01, "inductance errors {e:?}");
    assert!(e[2].1 < e[0].1, "inductance should converge: {e:?}");
}

/// A round wire at the centre of a square box whose sides all hold A = 0: out to 30% of the way to the sides the
/// box changes B by under 1% (its correction is a fourfold harmonic, growing like r⁴), so B = μ₀I/(2πr); the
/// average of the tangential B round a ring is Ampère's μ₀I/(2πr) whatever the box.
#[test]
fn straight_wire() {
    let (n, l, a, i0) = (160, 0.1, 0.004, 50.0);
    let d = l / n as f64;
    let mut m = Magneto::new(n, n, d, d);
    let cells = ring_cells(n, d, 0.5 * l, 0.5 * l, 0.0, a);
    let jz = i0 / (cells.len() as f64 * d * d);
    for k in cells {
        m.set(k, 1.0, jz, [0.0; 2]);
    }
    let r = m.solve();
    assert!(r.sol.ok && r.balance < 1e-9);
    // pointwise, from twice the radius out to a quarter of the box; the ring average of the tangential B
    let (mut e, mut ring, mut nr): (f64, f64, usize) = (0.0, 0.0, 0);
    let rm = 0.02;
    for j in 0..n {
        for i in 0..n {
            let (x, y) = ((i as f64 + 0.5) * d - 0.5 * l, (j as f64 + 0.5) * d - 0.5 * l);
            let rr = x.hypot(y);
            let ex = MU0 * i0 / (2.0 * PI * rr);
            let b = r.b[j * n + i];
            if rr > 2.0 * a && rr < 0.15 * l {
                e = e.max((b[0].hypot(b[1]) / ex - 1.0).abs());
            }
            if (rr - rm).abs() < 0.5 * d {
                ring += (-b[0] * y + b[1] * x) / rr / ex;
                nr += 1;
            }
        }
    }
    let ring = ring / nr as f64 - 1.0;
    eprintln!("wire max rel err {e}, ring mean {ring}");
    assert!(e < 0.01, "wire B error {e}");
    assert!(ring.abs() < 0.002, "ring {ring}");
    // the field circles the wire anticlockwise for current out of the page (+z): at (x>0, y=0) B points +y
    let c = (n / 2) * n + n / 2 + 20;
    assert!(r.b[c][1] > 0.0 && r.b[c][1].abs() > 10.0 * r.b[c][0].abs());
}

/// Uniform field B0 along y: the left and right sides hold A = ∓B0(x − W/2), top and bottom let it cross.
fn uniform(m: &mut Magneto, b0: f64, w: f64) {
    m.p.side = [Side::Value(b0 * w / 2.0), Side::Value(-b0 * w / 2.0), Side::Zero, Side::Zero];
}

/// Iron rod (a = 0) or shell (inner radius a, outer b) in a uniform field: mean B_y in the middle vs exact.
fn shield(n: usize, mur: f64, a: f64, b: f64, l: f64) -> f64 {
    let d = l / n as f64;
    let b0 = 0.01;
    let mut m = Magneto::new(n, n, d, d);
    for k in ring_cells(n, d, 0.5 * l, 0.5 * l, a, b) {
        m.set(k, mur, 0.0, [0.0; 2]);
    }
    uniform(&mut m, b0, l);
    let r = m.solve();
    assert!(r.sol.ok, "res {}", r.sol.res);
    let probe = if a > 0.0 { 0.5 * a } else { 0.5 * b };
    let cells = ring_cells(n, d, 0.5 * l, 0.5 * l, 0.0, probe);
    let by = cells.iter().map(|&c| r.b[c][1]).sum::<f64>() / cells.len() as f64;
    by / (b0 * shield_factor(mur, a, b)) - 1.0
}

#[test]
fn iron_rod_and_shield_in_uniform_field() {
    // without anything in the box the field is uniform, exactly
    let mut m = Magneto::new(20, 20, 0.005, 0.005);
    uniform(&mut m, 0.02, 0.1);
    let r = m.solve();
    assert!(r.b.iter().all(|b| (b[1] - 0.02).abs() < 1e-12 && b[0].abs() < 1e-12));
    let rod: Vec<f64> = [80, 160].iter().map(|&n| shield(n, 100.0, 0.0, 0.01, 0.1)).collect();
    let sh: Vec<f64> = [80, 160, 320].iter().map(|&n| shield(n, 100.0, 0.007, 0.01, 0.1)).collect();
    eprintln!("rod {rod:?} shield {sh:?}");
    assert!(rod[0].abs() < 0.03 && rod[1].abs() < 0.03, "rod {rod:?}");
    assert!(sh[1].abs() < 0.03 && sh[2].abs() < 0.03, "shield {sh:?}");
}

/// A round magnet magnetised along +y: the field inside is uniform, B_r/(μ_r + 1). The box disturbs it by about
/// (R/half-width)²: sides that all hold A = 0 lower it (−3.5% at R = 0.2 half-widths), sides that let the field
/// cross raise it; holding A on the top and bottom and letting it cross left and right nearly cancels the two.
fn magnet(n: usize, l: f64, mixed: bool) -> f64 {
    let (rr, br, mur) = (0.01, 1.2, 1.05);
    let d = l / n as f64;
    let mut m = Magneto::new(n, n, d, d);
    for k in ring_cells(n, d, 0.5 * l, 0.5 * l, 0.0, rr) {
        m.set(k, mur, 0.0, [0.0, br]);
    }
    if mixed {
        m.p.side = [Side::Zero, Side::Zero, Side::Value(0.0), Side::Value(0.0)];
    }
    let r = m.solve();
    assert!(r.sol.ok);
    let cells = ring_cells(n, d, 0.5 * l, 0.5 * l, 0.0, 0.5 * rr);
    let by = cells.iter().map(|&c| r.b[c][1]).sum::<f64>() / cells.len() as f64;
    // H inside points against B (the demagnetising field)
    assert!(r.h[cells[0]][1] < 0.0);
    // the equivalent currents of a uniform magnet add up to zero (a sheet going up one side and down the other)
    assert!(r.jm.iter().sum::<f64>().abs() * d * d < 1e-9 * br / MU0 * rr);
    by / magnet_rod_b(br, mur) - 1.0
}

#[test]
fn round_magnet() {
    let e: Vec<f64> = [(80, 0.1, true), (160, 0.1, true), (160, 0.1, false), (320, 0.2, false)].iter().map(|&(n, l, m)| magnet(n, l, m)).collect();
    eprintln!("magnet {e:?}");
    assert!(e[0].abs() < 0.01 && e[1].abs() < 0.005, "magnet, mixed sides {e:?}");
    // all sides A = 0: the box's (R/L)² effect, a quarter of it in a box twice as big
    assert!(e[2] < -0.02 && e[3] < 0.0 && e[3].abs() < 0.4 * e[2].abs(), "magnet, flux-line sides {e:?}");
}

#[test]
fn unanchored_problem_is_reported() {
    let mut m = Magneto::new(10, 10, 0.001, 0.001);
    m.p.side = [Side::Zero; 4];
    let r = m.solve();
    assert!(!r.sol.ok && !r.sol.anchored);
}
