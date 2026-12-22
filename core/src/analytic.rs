//! Analytic reference solutions used for validation.
//! Temperatures are normalised: θ = (T - T_s)/(T_0 - T_s) unless noted.

use std::f64::consts::PI;

/// erf, same algorithm as the Heat Transfer project's JS core (series for x<2.5,
/// continued fraction for erfc above).
pub fn erf(x: f64) -> f64 {
    let s = if x < 0.0 { -1.0 } else { 1.0 };
    let x = x.abs();
    if x < 2.5 {
        let (mut sum, mut term, mut n) = (x, x, 0.0);
        loop {
            n += 1.0;
            term *= -x * x / n;
            sum += term / (2.0 * n + 1.0);
            if term.abs() < 1e-17 || n > 200.0 {
                break;
            }
        }
        s * 2.0 / PI.sqrt() * sum
    } else {
        s * (1.0 - erfc_cf(x))
    }
}

fn erfc_cf(x: f64) -> f64 {
    let mut f = 0.0;
    for n in (1..=60).rev() {
        f = (n as f64 / 2.0) / (x + f);
    }
    (-x * x).exp() / PI.sqrt() / (x + f)
}

pub fn erfc(x: f64) -> f64 {
    if x >= 2.5 {
        erfc_cf(x)
    } else {
        1.0 - erf(x)
    }
}

/// Slab 0<ξ<1, both faces held at 0, uniform initial 1, Fo = αt/L².
pub fn slab_theta(xi: f64, fo: f64) -> f64 {
    let mut s = 0.0;
    let mut n = 1.0;
    loop {
        let lam = n * PI;
        let e = (-lam * lam * fo).exp();
        if e < 1e-22 || n > 400_001.0 {
            break;
        }
        s += 4.0 / lam * (lam * xi).sin() * e;
        n += 2.0;
    }
    s
}

/// Square/rectangle with all edges at 0, uniform initial 1 (product solution).
pub fn plate_theta(xi: f64, eta: f64, fo_x: f64, fo_y: f64) -> f64 {
    slab_theta(xi, fo_x) * slab_theta(eta, fo_y)
}

/// Semi-infinite solid initially at T_i, surface suddenly at T_s.
pub fn semi_infinite(x: f64, t: f64, alpha: f64, ti: f64, ts: f64) -> f64 {
    ts + (ti - ts) * erf(x / (2.0 * (alpha * t).sqrt()))
}

/// Eigenvalues λ tan λ = Bi for the plane wall with convection.
pub fn wall_roots(bi: f64, n: usize) -> Vec<f64> {
    (0..n)
        .map(|k| {
            let (mut a, mut b) = (k as f64 * PI + 1e-12, k as f64 * PI + PI / 2.0 - 1e-12);
            let f = |l: f64| l * l.tan() - bi;
            let mut fa = f(a);
            for _ in 0..200 {
                let m = 0.5 * (a + b);
                let fm = f(m);
                if fa * fm <= 0.0 {
                    b = m;
                } else {
                    a = m;
                    fa = fm;
                }
            }
            0.5 * (a + b)
        })
        .collect()
}

/// Plane wall of half-thickness L, centre ξ=0 (insulated by symmetry), surface ξ=1
/// convecting to T∞; θ = (T - T∞)/(T_i - T∞), Fo = αt/L². Exact series.
pub fn wall_convective(xi: f64, fo: f64, roots: &[f64]) -> f64 {
    roots
        .iter()
        .map(|&l| 4.0 * l.sin() / (2.0 * l + (2.0 * l).sin()) * (-l * l * fo).exp() * (l * xi).cos())
        .sum()
}

/// Steady unit square: T=0 on x=0, x=1, y=0; T = sin(πx) on y=1.
pub fn steady_sine(x: f64, y: f64) -> f64 {
    (PI * x).sin() * (PI * y).sinh() / PI.sinh()
}
