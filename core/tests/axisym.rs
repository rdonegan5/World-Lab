//! Axisymmetric (r-z) mode of the shared elliptic solver, against exact answers:
//! - electrostatics: a disc capacitor along the axis (exact to round-off: checks the ring areas and
//!   volumes) and the spherical capacitor with curved outlines (second order; the charged-sphere check);
//! - magnetostatics in the flux-function form ψ = r·A_φ: a uniform axial field (exact to round-off,
//!   checks the axis treatment), the on-axis field of a loop, a Helmholtz pair and a finite solenoid,
//!   and a magnet rod against its equivalent current sheet.

use std::f64::consts::PI;
use worldsim_core::electro::{sphere_capacitance, sphere_phi, Electro, EPS0};
use worldsim_core::elliptic::Side;
use worldsim_core::magneto::{coil_axis_b, loop_axis_b, Magneto, MU0};

#[test]
fn disc_capacitor_round_the_axis_is_exact() {
    // plates on the bottom and top sides, radius R (the right side insulating: no fringing in this model),
    // a layer of glass under air: C = πR²/Σ(t/ε), Q on the plates the total charge
    let (nr, nz, rr, h) = (12, 40, 0.03, 0.01);
    let mut es = Electro::axisymmetric(nr, nz, rr / nr as f64, h / nz as f64);
    for j in 0..nz {
        for i in 0..nr {
            es.set_dielectric(j * nr + i, if j < 16 { 5.0 } else { 1.0 }, 0.0);
        }
    }
    es.p.side = [Side::Value(123.0), Side::Zero, Side::Value(0.0), Side::Value(100.0)]; // the left (axis) value is ignored
    let r = es.solve();
    assert!(r.sol.ok, "res {}", r.sol.res);
    let c_ex = PI * rr * rr / (0.004 / (5.0 * EPS0) + 0.006 / EPS0);
    let c = -r.side_charge(2) / 100.0;
    assert!((c - c_ex).abs() / c_ex < 1e-10, "C {c} vs {c_ex}");
    assert!((2.0 * r.sol.energy / 1e4 - c_ex).abs() / c_ex < 1e-10, "energy C {}", 2.0 * r.sol.energy / 1e4);
    assert!(r.sol.balance() < 1e-10);
    // E is uniform in each layer and has no radial part, even next to the axis
    let ez_air = r.e[30 * nr][1];
    for i in 0..nr {
        assert!((r.e[30 * nr + i][1] - ez_air).abs() < 1e-8 * ez_air.abs() && r.e[30 * nr + i][0].abs() < 1e-8 * ez_air.abs());
    }
}

/// Sphere of radius a at `va` inside a grounded sphere of radius b, both centred on the axis at the middle
/// of the box, true outlines as wall fractions. Returns (capacitance error, max potential error / va).
fn sphere(n: usize, a: f64, b: f64, er: f64) -> (f64, f64) {
    let (lr, lz) = (1.1 * b, 2.2 * b);
    let d = lr / n as f64;
    let nz = 2 * n;
    let zc = 0.5 * lz;
    let va = 10.0;
    let mut es = Electro::axisymmetric(n, nz, d, d);
    let rho_at = |i: usize, j: usize| ((i as f64 + 0.5) * d).hypot((j as f64 + 0.5) * d - zc);
    for j in 0..nz {
        for i in 0..n {
            let c = j * n + i;
            let r = rho_at(i, j);
            if r < a {
                es.set_conductor(c, 0, va);
            } else if r > b {
                es.set_conductor(c, 1, 0.0);
            } else {
                es.set_dielectric(c, er, 0.0);
            }
        }
    }
    let mut wall = vec![f64::NAN; 4 * n * nz];
    for j in 0..nz {
        for i in 0..n {
            let c = j * n + i;
            if es.p.held[c].is_finite() {
                continue;
            }
            let (px, py) = ((i as f64 + 0.5) * d, (j as f64 + 0.5) * d - zc);
            for (k, (di, dj)) in [(-1i64, 0i64), (1, 0), (0, -1), (0, 1)].into_iter().enumerate() {
                let (ni, nj) = (i as i64 + di, j as i64 + dj);
                if ni < 0 || nj < 0 || ni >= n as i64 || nj >= nz as i64 {
                    continue;
                }
                let nc = nj as usize * n + ni as usize;
                if !es.p.held[nc].is_finite() {
                    continue;
                }
                let rr = if rho_at(ni as usize, nj as usize) < a { a } else { b };
                let (sx, sy) = (di as f64 * d, dj as f64 * d);
                let (qa, qb, qc) = (sx * sx + sy * sy, 2.0 * (px * sx + py * sy), px * px + py * py - rr * rr);
                let disc = (qb * qb - 4.0 * qa * qc).max(0.0).sqrt();
                let ts = [(-qb - disc) / (2.0 * qa), (-qb + disc) / (2.0 * qa)];
                wall[4 * c + k] = ts.iter().copied().filter(|t| *t > 0.0 && *t <= 1.0 + 1e-12).fold(f64::NAN, |m, t| if m.is_nan() { t } else { m.min(t) });
            }
        }
    }
    es.p.wall = wall;
    es.p.side = [Side::Zero, Side::Value(0.0), Side::Value(0.0), Side::Value(0.0)];
    let res = es.solve();
    assert!(res.sol.ok);
    assert!(res.sol.balance() < 1e-9, "balance {}", res.sol.balance());
    assert!((res.charge(1) + res.charge(0)).abs() < 1e-9 * res.charge(0).abs());
    let c_ex = sphere_capacitance(a, b, er);
    let c = res.charge(0) / va;
    let mut pe: f64 = 0.0;
    for j in 0..nz {
        for i in 0..n {
            let c = j * n + i;
            if !es.p.held[c].is_finite() {
                pe = pe.max((res.sol.u[c] - sphere_phi(rho_at(i, j), a, b, va, 0.0)).abs());
            }
        }
    }
    ((c - c_ex).abs() / c_ex, pe / va)
}

#[test]
fn spherical_capacitor_second_order() {
    let (a, b) = (0.01, 0.04);
    let e: Vec<(f64, f64)> = [40, 80, 160].iter().map(|&n| sphere(n, a, b, 3.0)).collect();
    eprintln!("sphere errors (C, φ) {e:?}");
    let p = (e[1].1 / e[2].1).log2();
    assert!(p > 1.5, "potential order {p}: {e:?}");
    assert!(e[1].0 < 5e-3 && e[2].0 < 2e-3, "capacitance errors {e:?}");
}

#[test]
fn uniform_axial_field_is_exact() {
    // ψ = B r²/2: the field is held by a sheet current on the outer side (H_t = B/μ₀), top and bottom crossed
    // at right angles; only the axis anchors ψ
    let (nr, nz, rr, zz, b0) = (16, 10, 0.08, 0.05, 0.3);
    let mut m = Magneto::axisymmetric(nr, nz, rr / nr as f64, zz / nz as f64);
    m.p.side = [Side::Zero, Side::Flux(b0 / MU0), Side::Zero, Side::Zero];
    let r = m.solve();
    assert!(r.sol.ok, "res {}", r.sol.res);
    let dr = rr / nr as f64;
    for j in 0..nz {
        for i in 0..nr {
            let c = j * nr + i;
            let rc = (i as f64 + 0.5) * dr;
            assert!((r.sol.u[c] - 0.5 * b0 * rc * rc).abs() < 1e-10 * b0 * rr * rr, "ψ at {i},{j}: {} vs {}", r.sol.u[c], 0.5 * b0 * rc * rc);
            assert!((r.b[c][1] - b0).abs() < 1e-9 * b0 && r.b[c][0].abs() < 1e-9 * b0, "B at {i},{j}: {:?}", r.b[c]);
            assert!((r.potential(c) - PI * rc * rc * b0).abs() < 1e-9 * b0 * rr * rr, "flux through the circle");
        }
    }
    // energy B²/2μ₀ × πr²Z; the face sum stops at the last cell centre's outer face pair, i.e. it covers
    // r < R − dr/2 exactly (a flux side carries no potential drop to sum)
    let re = rr - 0.5 * dr;
    let e_ex = b0 * b0 / (2.0 * MU0) * PI * re * re * zz;
    assert!((r.energy - e_ex).abs() / e_ex < 1e-9, "energy {} vs {e_ex}", r.energy);
}

/// Coils in a box round the axis, ψ = 0 on the far sides. Each coil: (r1, r2, z1, z2, J). Returns the solver's
/// B_z on the axis (the cells next to it) and the exact one at the same heights.
fn coils(d: f64, rbox: f64, zbox: f64, list: &[(f64, f64, f64, f64, f64)]) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
    let (nr, nz) = ((rbox / d).round() as usize, (2.0 * zbox / d).round() as usize);
    let mut m = Magneto::axisymmetric(nr, nz, d, d);
    for j in 0..nz {
        for i in 0..nr {
            let (r, z) = ((i as f64 + 0.5) * d, (j as f64 + 0.5) * d - zbox);
            let jj: f64 = list.iter().filter(|c| r > c.0 && r < c.1 && z > c.2 && z < c.3).map(|c| c.4).sum();
            m.set(j * nr + i, 1.0, jj, [0.0, 0.0]);
        }
    }
    let r = m.solve();
    assert!(r.sol.ok, "res {}", r.sol.res);
    assert!(r.balance < 1e-9, "Ampère balance {}", r.balance);
    let (mut zs, mut bs, mut ex) = (vec![], vec![], vec![]);
    for j in 0..nz {
        let z = (j as f64 + 0.5) * d - zbox;
        if z.abs() > 0.6 * zbox {
            continue;
        }
        zs.push(z);
        // the axis cell's B_z is at r = d/2: B_z(r) ≈ B_z(0)(1 − ...) is flat to O(d²) there
        bs.push(r.b[j * nr][1]);
        ex.push(list.iter().map(|c| coil_axis_b(c.0, c.1, c.2, c.3, c.4, z)).sum());
    }
    (zs, bs, ex)
}

fn max_rel(bs: &[f64], ex: &[f64]) -> f64 {
    let big = ex.iter().fold(0.0f64, |m, v| m.max(v.abs()));
    bs.iter().zip(ex).fold(0.0f64, |m, (b, e)| m.max((b - e).abs())) / big
}

#[test]
fn loop_on_axis_field() {
    // a ring of radius 5 cm, section 1 cm × 1 cm, 1000 ampere-turns; the box 10 radii out
    let (a, s, nis) = (0.05, 0.01, 1000.0);
    let jd = nis / (s * s);
    let coil = [(a - 0.5 * s, a + 0.5 * s, -0.5 * s, 0.5 * s, jd)];
    let (zs, bs, ex) = coils(0.0025, 0.5, 0.5, &coil);
    let e = max_rel(&bs, &ex);
    eprintln!("loop: max error {e}, centre B {} vs {}", bs[zs.len() / 2], ex[zs.len() / 2]);
    assert!(e < 5e-3, "loop on-axis error {e}");
    // the thick ring is close to the thin loop formula
    let mid = zs.iter().position(|z| z.abs() < 0.002).unwrap();
    assert!((ex[mid] - loop_axis_b(a, nis, zs[mid])).abs() / ex[mid] < 5e-3);
}

#[test]
fn helmholtz_pair_and_solenoid() {
    // Helmholtz: two rings radius R, R apart: the centre field 0.7155 μ₀NI/R and flat to fourth order
    let (rr, s, nis) = (0.05, 0.005, 500.0);
    let jd = nis / (s * s);
    let pair = [(rr - 0.5 * s, rr + 0.5 * s, -0.5 * rr - 0.5 * s, -0.5 * rr + 0.5 * s, jd), (rr - 0.5 * s, rr + 0.5 * s, 0.5 * rr - 0.5 * s, 0.5 * rr + 0.5 * s, jd)];
    let (zs, bs, ex) = coils(0.0025, 0.5, 0.5, &pair);
    let e = max_rel(&bs, &ex);
    let mid = zs.iter().position(|z| z.abs() < 0.002).unwrap();
    let thin = (0.8f64).powf(1.5) * MU0 * nis / rr;
    eprintln!("helmholtz: max error {e}, centre {} vs exact {} (thin {thin})", bs[mid], ex[mid]);
    assert!(e < 5e-3, "Helmholtz on-axis error {e}");
    assert!((bs[mid] - thin).abs() / thin < 1e-2);
    // finite solenoid: length 10 cm, radius 2 cm, 2 mm wall, 2000 ampere-turns; and the error falls with the grid
    let sol = [(0.02, 0.022, -0.05, 0.05, 2000.0 / (0.002 * 0.1))];
    let fine = coils(0.001, 0.25, 0.25, &sol);
    let coarse = coils(0.002, 0.25, 0.25, &sol);
    let (ef, ec) = (max_rel(&fine.1, &fine.2), max_rel(&coarse.1, &coarse.2));
    let mid = fine.0.iter().position(|z| z.abs() < 0.001).unwrap();
    eprintln!("solenoid: errors coarse {ec} fine {ef}, centre {} vs {} (long-solenoid μ₀nI {})", fine.1[mid], fine.2[mid], MU0 * 2000.0 / 0.1);
    assert!(ef < 5e-3 && ef < ec, "solenoid errors {ec} → {ef}");
}

#[test]
fn magnet_rod_matches_its_current_sheet() {
    // a rod magnet (radius 1 cm, length 4 cm, B_r = 1.2 T along z, μ_r = 1) is a solenoid with K = B_r/μ₀ on its
    // side; the page model spreads that sheet over the cells either side of the outline
    let (d, rm, hm, br) = (0.001, 0.01, 0.04, 1.2);
    let (rbox, zbox) = (0.15f64, 0.15f64);
    let (nr, nz) = ((rbox / d).round() as usize, (2.0 * zbox / d).round() as usize);
    let mut m = Magneto::axisymmetric(nr, nz, d, d);
    for j in 0..nz {
        for i in 0..nr {
            let (r, z) = ((i as f64 + 0.5) * d, (j as f64 + 0.5) * d - zbox);
            let inside = r < rm && z.abs() < 0.5 * hm;
            m.set(j * nr + i, 1.0, 0.0, if inside { [0.0, br] } else { [0.0, 0.0] });
        }
    }
    let r = m.solve();
    assert!(r.sol.ok);
    let mut e: f64 = 0.0;
    for j in 0..nz {
        let z = (j as f64 + 0.5) * d - zbox;
        if z.abs() > 0.06 {
            continue;
        }
        // thin sheet of K = B_r/μ₀ at r = R: B = (B_r/2)[(z−z1)/√(R²+(z−z1)²) − (z−z2)/√(R²+(z−z2)²)]
        let (z1, z2) = (-0.5 * hm, 0.5 * hm);
        let ex = 0.5 * br * ((z - z1) / rm.hypot(z - z1) - (z - z2) / rm.hypot(z - z2));
        e = e.max((r.b[j * nr][1] - ex).abs() / br);
    }
    eprintln!("magnet rod: max on-axis error / B_r {e}");
    assert!(e < 1e-2, "magnet rod error {e}");
}
