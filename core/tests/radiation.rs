//! Radiating edges (nonlinear): εσ(Ts⁴ − T∞⁴) plus convection at the surface.
//! Steady slab (exact: a scalar balance for the surface temperature, then a straight line),
//! lumped radiative cooling of a thin copper square (closed-form t(T)) and the energy
//! balance of the time stepping.
use worldsim_core::grid::{Bc, Grid, KELVIN, SIGMA, XM, XP};
use worldsim_core::integrate::{Method, Solver};

/// Root of an increasing function on [a, b] by bisection.
fn bisect(f: impl Fn(f64) -> f64, mut a: f64, mut b: f64) -> f64 {
    for _ in 0..200 {
        let m = 0.5 * (a + b);
        if f(m) > 0.0 {
            b = m;
        } else {
            a = m;
        }
    }
    0.5 * (a + b)
}

/// Steel slab 4 cm thick: left face held at 500 °C, right face radiating (ε 0.8) and
/// convecting (h 10) to 20 °C surroundings. Steady: k(T₁ − Ts)/L = h(Ts − T∞) + εσ(Ts⁴ − T∞⁴),
/// and the temperature falls linearly from T₁ to Ts. Returns (max error, Ts exact).
fn slab(via_time: bool) -> (f64, f64) {
    let (nx, ny, dx, k) = (40, 2, 1e-3, 50.0);
    let mut g = Grid::new(nx, ny, dx, dx);
    g.set_material(k, 3.6e6);
    g.set_side(XM, Bc::Fixed(500.0));
    let (eps, h, tinf) = (0.8, 10.0, 20.0);
    g.set_side(XP, Bc::Radiation { eps, tsur: tinf, h });
    let sys = g.assemble();
    assert_eq!(sys.rad.len(), ny);
    let mut s = Solver::new(sys, vec![20.0; nx * ny], Method::Sdirk3);
    if via_time {
        s.atol = 1e-6;
        s.advance_to(20000.0);
    } else {
        s.to_steady();
    }
    let l = nx as f64 * dx;
    let ta = |t: f64| t + KELVIN;
    let ts = bisect(|ts| h * (ts - tinf) + eps * SIGMA * (ta(ts).powi(4) - ta(tinf).powi(4)) - k * (500.0 - ts) / l, tinf, 500.0);
    let q = k * (500.0 - ts) / l;
    let mut e = 0.0f64;
    for (u, &c) in s.sys.cells.iter().enumerate() {
        let x = (c % nx) as f64 * dx + 0.5 * dx;
        e = e.max((s.y[u] - (500.0 - q * x / k)).abs());
    }
    println!("radiating slab ({}): Ts = {ts:.6} °C, q = {q:.2} W/m², max |T − exact| = {e:.2e} K, {} steps", if via_time { "time" } else { "steady" }, s.stats.steps);
    (e, ts)
}

#[test]
fn radiating_slab_is_exact() {
    let (e, ts) = slab(false);
    assert!(e < 1e-7, "{e}"); // 500 °C: round-off of the 1e-12 linear solves
    assert!(ts > 400.0 && ts < 500.0, "{ts}");
    let (e2, _) = slab(true);
    assert!(e2 < 1e-4, "{e2}");
}

/// A 1 cm copper square (Bi ≈ 1e-3: nearly uniform) cooling from 500 °C by radiation only
/// (ε 0.8) to 20 °C surroundings. Lumped: ρc·a²·dT/dt = −4a·εσ(T⁴ − T∞⁴), so
/// F(T) − F(T₀) = −K t with K = 4εσ/(ρc·a), F(T) = [ln((T − T∞)/(T + T∞)) − 2 atan(T/T∞)]/(4T∞³).
#[test]
fn radiative_cooling_matches_the_lumped_solution() {
    let (n, a) = (10, 0.01);
    let dx = a / n as f64;
    let mut g = Grid::new(n, n, dx, dx);
    let rhoc = 8933.0 * 385.0;
    g.set_material(401.0, rhoc);
    let (eps, tinf) = (0.8, 20.0);
    for d in 0..4 {
        g.set_side(d, Bc::Radiation { eps, tsur: tinf, h: 0.0 });
    }
    let sys = g.assemble();
    let mut s = Solver::new(sys, vec![500.0; n * n], Method::Sdirk3);
    s.atol = 1e-4;
    let e0 = s.energy();
    let t_end = 600.0;
    s.advance_to(t_end);
    let mean = s.y.iter().sum::<f64>() / s.y.len() as f64;
    let (ti, t0) = (tinf + KELVIN, 500.0 + KELVIN);
    let f = |t: f64| (((t - ti) / (t + ti)).ln() - 2.0 * (t / ti).atan()) / (4.0 * ti.powi(3));
    let kk = 4.0 * eps * SIGMA / (rhoc * a);
    let target = f(t0) - kk * t_end;
    let exact = bisect(|t| f(t) - target, ti + 1e-9, t0) - KELVIN;
    let spread = s.y.iter().fold(0.0f64, |m, &y| m.max((y - mean).abs()));
    let bal = ((s.energy() - e0) - s.heat_in).abs() / s.heat_in.abs();
    println!("radiative cooling to t = {t_end} s: mean {mean:.4} °C vs lumped {exact:.4} °C (spread inside {spread:.2e} K), energy balance {bal:.1e}, {} steps, {} factorisations", s.stats.steps, s.stats.factorizations);
    assert!((mean - exact).abs() < 0.3, "{mean} {exact}");
    assert!(exact < 300.0, "{exact}");
    assert!(bal < 1e-9, "{bal}");
}
