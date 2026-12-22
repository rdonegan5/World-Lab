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
