//! Solid mechanics validation: patch tests (exact), pure bending (converges, O(h²) from
//! piecewise-constant end tractions), cantilever vs Timoshenko beam theory.

use worldsim_core::elastic::{solve, MBc, SolidInput, SolidResult};

const E: f64 = 200e9;
const NU: f64 = 0.3;

fn bar(nx: usize, ny: usize, l: f64, h: f64) -> SolidInput {
    let mut s = SolidInput::new(nx, ny, l / nx as f64, h / ny as f64);
    s.e.iter_mut().for_each(|v| *v = E);
    s.nu.iter_mut().for_each(|v| *v = NU);
    s
}

fn node_xy(s: &SolidInput, nd: usize) -> (f64, f64) {
    ((nd % (s.nx + 1)) as f64 * s.dx, (nd / (s.nx + 1)) as f64 * s.dy)
}

fn max_disp_err(s: &SolidInput, r: &SolidResult, exact: impl Fn(f64, f64) -> (f64, f64)) -> f64 {
    let mut m: f64 = 0.0;
    for (nd, d) in r.disp.iter().enumerate() {
        if d[0].is_finite() {
            let (x, y) = node_xy(s, nd);
            let (u, v) = exact(x, y);
            m = m.max((d[0] - u).abs()).max((d[1] - v).abs());
        }
    }
    m
}

#[test]
fn tension_patch_test_is_exact() {
    for plane_strain in [false, true] {
        let mut s = bar(20, 4, 1.0, 0.2);
        s.plane_strain = plane_strain;
        s.set_side(0, MBc::Roller);
        s.set_side(2, MBc::Roller);
        let p = 50e6;
        s.set_side(1, MBc::Traction(p, 0.0));
        let r = solve(&s);
        assert!(r.ok);
        let (ex, ey) = if plane_strain { (p * (1.0 - NU * NU) / E, -NU * (1.0 + NU) * p / E) } else { (p / E, -NU * p / E) };
        let err = max_disp_err(&s, &r, |x, y| (ex * x, ey * y));
        assert!(err < 1e-9 * ex, "disp error {err}");
        for st in r.stress.iter() {
            assert!((st[0] - p).abs() < 1e-6 * p && st[1].abs() < 1e-6 * p && st[2].abs() < 1e-6 * p, "{st:?}");
        }
        // equilibrium: reactions balance the applied load
        assert!((r.reaction.0 + r.applied.0).abs() < 1e-8 * p * 0.2);
    }
}

#[test]
fn free_thermal_expansion_is_stress_free() {
    let mut s = bar(16, 8, 0.4, 0.2);
    s.set_side(0, MBc::Roller);
    s.set_side(2, MBc::Roller);
    let (a, dt) = (12e-6, 150.0);
    s.alpha.iter_mut().for_each(|v| *v = a);
    s.dtemp.iter_mut().for_each(|v| *v = dt);
    let r = solve(&s);
    let err = max_disp_err(&s, &r, |x, y| (a * dt * x, a * dt * y));
    assert!(err < 1e-12, "disp error {err}");
    let smax = r.stress.iter().map(|s| s[3]).fold(0.0, f64::max);
    assert!(smax < 1e-3 * E * a * dt, "von Mises {smax}");
}

/// Pure bending by linear end tractions on a free body: σx = M (y - H/2) / I.
fn bending(nx: usize, ny: usize) -> f64 {
    let (l, h, m) = (1.0, 0.2, 1e4);
    let i = h * h * h / 12.0;
    let mut s = bar(nx, ny, l, h);
    s.free_body = true;
    for j in 0..ny {
        let y = (j as f64 + 0.5) * s.dy;
        let sx = m * (y - h / 2.0) / i;
        s.bc[j * nx][0] = MBc::Traction(-sx, 0.0);
        s.bc[j * nx + nx - 1][1] = MBc::Traction(sx, 0.0);
    }
    let r = solve(&s);
    assert!(r.ok);
    // moment actually applied by the face-wise (midpoint) tractions: M(1 - 1/ny²)
    let m: f64 = (0..ny).map(|j| { let y = (j as f64 + 0.5) * s.dy - h / 2.0; m * y / i * y * s.dy }).sum();
    let smax = m * (h / 2.0) / i;
    let mut err: f64 = 0.0;
    for (c, st) in r.stress.iter().enumerate() {
        // middle half of the beam: away from the loaded ends (Saint-Venant)
        let x = (c % nx) as f64 * s.dx + s.dx / 2.0;
        if !(0.25..=0.75).contains(&x) {
            continue;
        }
        let y = (c / nx) as f64 * s.dy + s.dy / 2.0;
        err = err.max((st[0] - m * (y - h / 2.0) / i).abs() / smax);
    }
    err
}

#[test]
fn pure_bending_is_exact_away_from_ends() {
    let e1 = bending(20, 4);
    let e2 = bending(40, 8);
    let e3 = bending(80, 16);
    // QM6 rectangles represent pure bending exactly: away from the ends the stress is exact
    assert!(e1.max(e2).max(e3) < 1e-5, "errors {e1} {e2} {e3}");
}

/// Cantilever (clamped left, uniform shear load P on the right end): tip deflection
/// vs Timoshenko beam theory δ = PL³/3EI + PL/κGA (κ = 5/6). Clamping the whole end
/// face stiffens the root slightly, so agreement is expected within ~1%.
pub fn cantilever_tip(nx: usize, ny: usize) -> (f64, f64) {
    let (l, h, p) = (1.0, 0.1, 1e4);
    let mut s = bar(nx, ny, l, h);
    s.set_side(0, MBc::Fixed);
    s.set_side(1, MBc::Traction(0.0, -p / h));
    let r = solve(&s);
    assert!(r.ok);
    let mut tip = 0.0;
    for j in 0..=ny {
        tip += r.disp[j * (nx + 1) + nx][1];
    }
    tip /= (ny + 1) as f64;
    let i = h * h * h / 12.0;
    let g = E / (2.0 * (1.0 + NU));
    let beam = -(p * l * l * l / (3.0 * E * i) + p * l / (5.0 / 6.0 * g * h));
    (tip, beam)
}

#[test]
fn cantilever_matches_beam_theory() {
    let (t1, beam) = cantilever_tip(50, 5);
    let (t2, _) = cantilever_tip(100, 10);
    let (t3, _) = cantilever_tip(200, 20);
    // converged and within 1% of beam theory
    assert!(((t3 - t2) / t3).abs() < 2e-3, "{t1} {t2} {t3}");
    assert!(((t3 - beam) / beam).abs() < 0.01, "FE {t3} vs beam {beam}");
}

/// Bending curvature of a strip: least-squares v = a + b·x + c·x² through the mid-height
/// nodes in the middle half (away from the free ends), κ = −v'' = −2c.
fn mid_curvature(s: &SolidInput, r: &SolidResult) -> f64 {
    let l = s.nx as f64 * s.dx;
    let j = s.ny / 2;
    // normal equations for (a, b, c), x centred on L/2 for conditioning
    let mut m = [[0.0f64; 3]; 3];
    let mut rhs = [0.0f64; 3];
    for i in 0..=s.nx {
        let x = i as f64 * s.dx;
        if x < 0.25 * l - 1e-12 || x > 0.75 * l + 1e-12 {
            continue;
        }
        let v = r.disp[j * (s.nx + 1) + i][1];
        let xc = x - l / 2.0;
        let ph = [1.0, xc, xc * xc];
        for p in 0..3 {
            rhs[p] += ph[p] * v;
            for q in 0..3 {
                m[p][q] += ph[p] * ph[q];
            }
        }
    }
    // solve 3x3 by Cramer's rule (only c needed)
    let det = |a: &[[f64; 3]; 3]| {
        a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1]) - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0]) + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0])
    };
    let mut mc = m;
    for p in 0..3 {
        mc[p][2] = rhs[p];
    }
    -2.0 * det(&mc) / det(&m)
}

/// Free strip with a temperature that varies linearly through its depth (what the Heat
/// solve gives between two fixed-temperature faces): the thermal strain is compatible,
/// so the exact 2D solution is stress-free and bends at κ = α·ΔT/H (plane strain:
/// (1 + ν)·α·ΔT/H). The temperature is sampled per cell, as the page passes it on.
fn heated_strip(nx: usize, ny: usize, plane_strain: bool) -> (f64, f64, f64) {
    let (l, h, a, dt, t0) = (0.2, 0.02, 12e-6, 100.0, 30.0);
    let mut s = bar(nx, ny, l, h);
    s.plane_strain = plane_strain;
    s.free_body = true;
    s.alpha.iter_mut().for_each(|v| *v = a);
    for c in 0..nx * ny {
        let y = (c / nx) as f64 * s.dy + s.dy / 2.0;
        s.dtemp[c] = t0 + dt * (y / h - 0.5);
    }
    let r = solve(&s);
    assert!(r.ok);
    let exact = a * dt / h * if plane_strain { 1.0 + NU } else { 1.0 };
    // in-plane stresses only: in plane strain σz = ν(σx + σy) − EαΔT is real (z is held)
    let smax = r.stress.iter().map(|s| s[0].abs().max(s[1].abs()).max(s[2].abs())).fold(0.0, f64::max);
    (mid_curvature(&s, &r), exact, smax / (E * a * dt))
}

#[test]
fn linear_temperature_bends_a_free_strip_without_stress() {
    for plane_strain in [false, true] {
        let mut prev = f64::NAN;
        for (nx, ny) in [(40, 4), (80, 8), (160, 16)] {
            let (k, exact, srel) = heated_strip(nx, ny, plane_strain);
            let err = ((k - exact) / exact).abs();
            eprintln!("strip {nx}x{ny} strain={plane_strain}: κ {k:.6e} exact {exact:.6e} err {err:.2e} max|σ|/EαΔT {srel:.2e}");
            // the cell-sampled temperature carries (1 − 1/ny²) of the continuous thermal moment and
            // the elements bend it exactly, so the error is 1/ny²: second order
            assert!((err - 1.0 / (ny * ny) as f64).abs() < 1e-6, "curvature error {err}");
            // cell-wise constant temperature leaves a small staircase stress that shrinks with the grid
            assert!(srel < 0.6 / ny as f64, "stress {srel}");
            if prev.is_finite() {
                assert!(srel < 0.6 * prev, "stress should shrink: {prev} -> {srel}");
            }
            prev = srel;
        }
    }
}

/// Timoshenko (1925) bimetal strip, layers of thickness t1, t2 and moduli E1, E2 heated by ΔT:
/// κ = 6(α2 − α1)ΔT(1 + m)² / (h[3(1 + m)² + (1 + mn)(m² + 1/(mn))]), m = t1/t2, n = E1/E2.
pub fn timoshenko_bimetal(t1: f64, t2: f64, e1: f64, e2: f64, a1: f64, a2: f64, dt: f64) -> f64 {
    let (m, n, h) = (t1 / t2, e1 / e2, t1 + t2);
    6.0 * (a2 - a1) * dt * (1.0 + m).powi(2) / (h * (3.0 * (1.0 + m).powi(2) + (1.0 + m * n) * (m * m + 1.0 / (m * n))))
}

fn bimetal(nx: usize, ny: usize) -> (f64, f64) {
    // steel below, copper above, as in the page's "Bimetal strip heated" example
    let (l, h, dt) = (0.2, 0.02, 100.0);
    let (es, nus, als) = (200e9, 0.29, 12e-6);
    let (ec, nuc, alc) = (117e9, 0.34, 16.5e-6);
    let mut s = bar(nx, ny, l, h);
    s.free_body = true;
    for c in 0..nx * ny {
        let top = c / nx >= ny / 2;
        s.e[c] = if top { ec } else { es };
        s.nu[c] = if top { nuc } else { nus };
        s.alpha[c] = if top { alc } else { als };
        s.dtemp[c] = dt;
    }
    let r = solve(&s);
    assert!(r.ok);
    (mid_curvature(&s, &r), timoshenko_bimetal(h / 2.0, h / 2.0, es, ec, als, alc, dt))
}

#[test]
fn bimetal_strip_matches_timoshenko() {
    let (k1, beam) = bimetal(80, 8);
    let (k2, _) = bimetal(160, 16);
    let (k3, _) = bimetal(320, 32);
    eprintln!("bimetal κ {k1:.9e} {k2:.9e} {k3:.9e} vs Timoshenko {beam:.9e}");
    assert!(((k3 - k2) / k3).abs() < 2e-3, "not converged: {k1} {k2} {k3}");
    // away from the free ends the beam solution is the exact plane-stress solution (σy = τxy = 0,
    // σx linear in each layer), so agreement is to solver tolerance, not just beam-theory accuracy
    assert!(((k1 - beam) / beam).abs() < 1e-6, "FE {k1} vs Timoshenko {beam}");
}
