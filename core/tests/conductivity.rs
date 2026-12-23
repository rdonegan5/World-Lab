//! Temperature-dependent conductivity k(T) = k₀(1 + β(T − T_REF)).
//! Steady slab: the Kirchhoff transform Θ = ∫k dT / k₀ = (T − T_REF) + β/2 (T − T_REF)² obeys
//! Θ'' = 0, so Θ is a straight line between the faces and T follows from the quadratic: exact.
//! Also the energy balance of the time stepping with every boundary kind, and the rebuilt
//! system matching the constant-k assembly as β → 0.
use worldsim_core::grid::{Bc, Grid, T_REF, XM, XP, YM, YP};
use worldsim_core::integrate::{Method, Solver};

/// Stainless steel slab (k 14.9 at 300 K, β 1.1e-3/K), left face 600 °C, right 20 °C.
/// Returns the max error against the Kirchhoff profile on `nx` cells.
fn kslab(nx: usize, via_time: bool) -> f64 {
    let (l, k0, beta, t1, t2) = (0.05, 14.9, 1.1e-3, 600.0, 20.0);
    let dx = l / nx as f64;
    let mut g = Grid::new(nx, 1, dx, dx);
    g.set_material(k0, 7900.0 * 477.0);
    g.kt.iter_mut().for_each(|v| *v = beta);
    g.set_side(XM, Bc::Fixed(t1));
    g.set_side(XP, Bc::Fixed(t2));
    let sys = g.assemble();
    assert!(sys.kvar.is_some());
    let mut s = Solver::new(sys, vec![20.0; nx], Method::Sdirk3);
    if via_time {
        s.atol = 1e-7;
        s.advance_to(3e4);
    } else {
        s.to_steady();
    }
    let th = |t: f64| (t - T_REF) + 0.5 * beta * (t - T_REF).powi(2);
    let inv = |th: f64| T_REF + ((1.0 + 2.0 * beta * th).sqrt() - 1.0) / beta;
    let mut e = 0.0f64;
    for u in 0..nx {
        let x = (u as f64 + 0.5) * dx;
        let exact = inv(th(t1) + (th(t2) - th(t1)) * x / l);
        e = e.max((s.y[u] - exact).abs());
    }
    if nx == 40 && !via_time {
        let mid = inv(0.5 * (th(t1) + th(t2)));
        println!("k(T) slab: midplane {mid:.3} °C (constant k: {:.1}), heat flux {:.1} W/m²", 0.5 * (t1 + t2), k0 * (th(t1) - th(t2)) / l);
    }
    e
}

#[test]
fn kirchhoff_slab_converges_at_second_order() {
    let e: Vec<f64> = [20, 40, 80].iter().map(|&n| kslab(n, false)).collect();
    let (p1, p2) = ((e[0] / e[1]).log2(), (e[1] / e[2]).log2());
    println!("k(T) slab errors {:.3e} {:.3e} {:.3e} K, orders {p1:.3} {p2:.3}", e[0], e[1], e[2]);
    assert!(e[2] < 0.05, "{}", e[2]);
    assert!((p2 - 2.0).abs() < 0.1, "{p2}");
    // the time-stepped run settles on the same answer
    let et = kslab(40, true);
    println!("k(T) slab by time stepping: max error {et:.3e} K (steady solve {:.3e})", e[1]);
    assert!((et - e[1]).abs() < 1e-3, "{et} {}", e[1]);
}

/// A square heated by a flux on one side, convecting and radiating on others, held on one:
/// stored heat must equal the heat that came in, with k changing as it heats.
#[test]
fn energy_balance_with_varying_k() {
    let (n, a) = (24, 0.03);
    let dx = a / n as f64;
    let mut g = Grid::new(n, n, dx, dx);
    g.set_material(14.9, 7900.0 * 477.0);
    g.kt.iter_mut().for_each(|v| *v = 1.1e-3);
    g.source.iter_mut().for_each(|v| *v = 2e6);
    g.set_side(XM, Bc::Flux(2e4));
    g.set_side(XP, Bc::Convection { h: 50.0, tinf: 20.0 });
    g.set_side(YM, Bc::Radiation { eps: 0.7, tsur: 20.0, h: 5.0 });
    g.set_side(YP, Bc::Fixed(100.0));
    let mut s = Solver::new(g.assemble(), vec![20.0; n * n], Method::Sdirk3);
    s.atol = 1e-3;
    let e0 = s.energy();
    s.advance_to(120.0);
    let bal = ((s.energy() - e0) - s.heat_in).abs() / s.heat_in.abs();
    let hot = s.y.iter().cloned().fold(f64::MIN, f64::max);
    println!("k(T) energy balance {bal:.1e}, hottest {hot:.1} °C, {} steps, {} factorisations", s.stats.steps, s.stats.factorizations);
    assert!(bal < 1e-8, "{bal}");
    assert!(hot > 120.0, "{hot}");
}

/// With β tiny the rebuilt K, b (and radiating faces) must reproduce the constant-k assembly.
#[test]
fn rebuilt_system_matches_the_assembly() {
    let (n, dx) = (12, 1e-3);
    let mut g = Grid::new(n, n, dx, dx);
    g.set_material(50.0, 3.6e6);
    for c in 0..n * n {
        g.k[c] = 20.0 + (c % 7) as f64 * 10.0;
        if (c / n + c % n) % 5 == 0 && c % n > 0 && c % n < n - 1 && c / n > 0 && c / n < n - 1 {
            g.inside[c] = false;
        }
    }
    g.set_side(XM, Bc::Fixed(300.0));
    g.set_side(XP, Bc::Convection { h: 30.0, tinf: 10.0 });
    g.set_side(YM, Bc::Flux(500.0));
    g.set_side(YP, Bc::Radiation { eps: 0.9, tsur: 0.0, h: 3.0 });
    let run = |g: &Grid| {
        let mut s = Solver::new(g.assemble(), vec![40.0; g.inside.iter().filter(|&&b| b).count()], Method::Sdirk3);
        s.atol = 1e-6;
        s.advance_to(5.0);
        let a = s.y.clone();
        s.to_steady();
        (a, s.y.clone())
    };
    let (a0, s0) = run(&g);
    g.kt.iter_mut().for_each(|v| *v = 1e-15);
    assert!(g.assemble().kvar.is_some());
    let (a1, s1) = run(&g);
    let d = |x: &[f64], y: &[f64]| x.iter().zip(y).fold(0.0f64, |m, (a, b)| m.max((a - b).abs()));
    println!("constant k vs rebuilt (β = 1e-15): transient {:.1e} K, steady {:.1e} K", d(&a0, &a1), d(&s0, &s1));
    assert!(d(&a0, &a1) < 1e-7 && d(&s0, &s1) < 1e-7);
}
