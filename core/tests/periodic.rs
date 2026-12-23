//! Periodic sides. Taylor–Green vortices (an exact unsteady Navier–Stokes solution:
//! u = A sin(ax) cos(by), v = −(Aa/b) cos(ax) sin(by), decaying as e^{−ν(a²+b²)t}) on a box
//! periodic both ways, explicit and implicit diffusion; Couette flow periodic in x between a
//! still and a sliding wall, with heat: the steady velocity and temperature are both linear.
use worldsim_core::fluid::{Flow, Side, XM, XP, YM, YP};

fn tg_error(n: usize, implicit: bool) -> (f64, u64) {
    let (l, amp, nu, t_end) = (1.0, 1.0, 0.01, 1.0); // Re = A L / ν = 100
    let d = l / n as f64;
    let mut f = Flow::new(n, n, d, d);
    f.implicit = implicit;
    f.configure(vec![false; n * n], [Side::Periodic; 4], nu, false);
    f.taylor_green(amp);
    f.cfl = 0.4;
    assert_eq!(f.advance_to(t_end, 1_000_000), 1);
    let (e, am) = f.taylor_green_error(amp);
    assert!(f.max_div < 1e-8, "divergence {}", f.max_div);
    assert!((am - (-nu * 8.0 * std::f64::consts::PI.powi(2) * t_end).exp()).abs() < 1e-12);
    (e, f.steps)
}

/// 32², 64², 128²: the coarsest grids are not yet asymptotic (the van Leer limiter flattens the
/// velocity peaks there, and the error falls 8–16× per halving); from 64² on the max-norm order
/// is ≈ 1.8: second order in the smooth flow, the limiter still clipping the extrema a little.
#[test]
fn taylor_green_vortices_converge() {
    for implicit in [false, true] {
        let r: Vec<(f64, u64)> = [32, 64, 128].iter().map(|&n| tg_error(n, implicit)).collect();
        let (p1, p2) = ((r[0].0 / r[1].0).log2(), (r[1].0 / r[2].0).log2());
        println!(
            "Taylor–Green Re 100 to t = 1 ({}): max error / amplitude {:.3e} {:.3e} {:.3e} (32², 64², 128²), orders {p1:.2} {p2:.2}, steps {} {} {}",
            if implicit { "implicit diffusion" } else { "explicit" },
            r[0].0, r[1].0, r[2].0, r[0].1, r[1].1, r[2].1
        );
        assert!(r[1].0 < 1e-3 && r[2].0 < 1e-4, "{} {}", r[1].0, r[2].0);
        assert!(p2 > 1.6 && p2 < 2.5, "{p2}");
    }
}

/// x periodic, bottom wall still at 10 °C, top wall sliding at U and held at 30 °C: from rest
/// the flow settles to u = U y/H, v = 0, and the temperature to T = 10 + 20 y/H (the flow
/// runs along the isotherms, so it carries no heat across). Both exact on the grid.
#[test]
fn periodic_couette_flow_is_exact() {
    let (nx, ny, h, u0, nu) = (12, 10, 0.01, 0.01, 1e-5);
    let d = h / ny as f64;
    let mut f = Flow::new(nx, ny, d, d);
    let mut s = [Side::Wall; 4];
    (s[XM], s[XP], s[YP]) = (Side::Periodic, Side::Wall, Side::Moving(u0)); // one periodic side makes the pair
    f.configure(vec![false; nx * ny], s, nu, false);
    assert_eq!(f.side[XP], Side::Periodic);
    let mut st = [f64::NAN; 4];
    (st[YM], st[YP]) = (10.0, 30.0);
    f.set_heat(true, 1.5e-5, st, &vec![0.0; nx * ny], 20.0, false);
    f.implicit = true;
    f.run_to_steady(1e-12, 1e4);
    let (mut eu, mut ev, mut et) = (0.0f64, 0.0f64, 0.0f64);
    for j in 0..ny {
        let y = (j as f64 + 0.5) * d;
        for i in 0..=nx {
            eu = eu.max((f.u_face(i, j) - u0 * y / h).abs() / u0);
        }
        for i in 0..nx {
            et = et.max((f.temp[j * nx + i] - (10.0 + 20.0 * y / h)).abs());
        }
    }
    for j in 0..=ny {
        for i in 0..nx {
            ev = ev.max(f.v_face(i, j).abs() / u0);
        }
    }
    let (qi, qo) = f.side_flux();
    println!("periodic Couette: u error {eu:.1e} U, v {ev:.1e} U, T error {et:.1e} K, side flux in {qi:.1e} out {qo:.1e} (t = {:.0} s)", f.t);
    assert!(eu < 1e-8 && ev < 1e-8 && et < 1e-7, "{eu} {ev} {et}");
    assert!(qi == 0.0 && qo == 0.0);
}

/// Exact start-up of plane Poiseuille flow under a sudden uniform pressure gradient G (per unit
/// mass) between still walls y = 0, H: u = Σ_{n odd} 4GH²/(νn³π³) sin(nπy/H) (1 − e^{−νn²π²t/H²}).
fn startup_exact(g: f64, h: f64, nu: f64, y: f64, t: f64) -> f64 {
    let pi = std::f64::consts::PI;
    (0..400).map(|k| 2 * k + 1).map(|n| {
        let n = n as f64;
        4.0 * g * h * h / (nu * n.powi(3) * pi.powi(3)) * (n * pi * y / h).sin() * (1.0 - (-nu * n * n * pi * pi * t / (h * h)).exp())
    }).sum()
}

/// Periodic channel driven by G from rest: max |u − exact| / u_max(steady) at t = 0.05 H²/ν
/// (developing) and once steady, on `ny` cells across.
fn pchannel(ny: usize, implicit: bool) -> (f64, f64, f64) {
    let (h, nu, g) = (1.0, 1.0, 8.0); // steady centreline speed G H²/(8ν) = 1
    let (nx, d) = (4, h / ny as f64);
    let mut f = Flow::new(nx, ny, d, d);
    f.implicit = implicit;
    let mut s = [Side::Wall; 4];
    (s[XM], s[XP]) = (Side::Periodic, Side::Periodic);
    f.configure(vec![false; nx * ny], s, nu, false);
    f.force = [g, 0.0];
    let err = |f: &Flow| {
        let mut e = 0.0f64;
        for j in 0..ny {
            let ex = startup_exact(g, h, nu, (j as f64 + 0.5) * d, f.t);
            for i in 0..=nx {
                e = e.max((f.u_face(i, j) - ex).abs());
            }
        }
        e
    };
    assert_eq!(f.advance_to(0.05, 10_000_000), 1);
    let e1 = err(&f);
    f.run_to_steady(1e-11, 50.0);
    let e2 = err(&f);
    let (mut vmax, mut q) = (0.0f64, 0.0);
    for j in 0..ny {
        q += f.u_face(0, j) * d;
        for i in 0..nx {
            vmax = vmax.max(f.v_face(i, j).abs());
        }
    }
    let q_exact = g * h.powi(3) / (12.0 * nu);
    assert!(vmax < 1e-9, "v {vmax}"); // implicit: the diffusion solves stop at ~1e-9 relative
    (e1, e2, (q - q_exact).abs() / q_exact)
}

#[test]
fn pressure_driven_periodic_channel_starts_up_as_the_exact_series() {
    for implicit in [false, true] {
        let r: Vec<(f64, f64, f64)> = [10, 20, 40].iter().map(|&n| pchannel(n, implicit)).collect();
        let po = |k: usize, sel: fn(&(f64, f64, f64)) -> f64| (sel(&r[k]) / sel(&r[k + 1])).log2();
        println!(
            "periodic channel ({}): start-up error {:.2e} {:.2e} {:.2e} (order {:.2}), steady {:.2e} {:.2e} {:.2e} (order {:.2}), flow rate {:.1e}",
            if implicit { "implicit" } else { "explicit" },
            r[0].0, r[1].0, r[2].0, po(1, |x| x.0), r[0].1, r[1].1, r[2].1, po(1, |x| x.1), r[2].2
        );
        assert!(r[2].0 < 2e-3 && r[2].1 < 2e-3, "{:?}", r[2]);
        assert!((po(1, |x| x.0) - 2.0).abs() < 0.3 && (po(1, |x| x.1) - 2.0).abs() < 0.3);
    }
}
