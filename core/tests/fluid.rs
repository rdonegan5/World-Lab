//! Air-flow validation: Poiseuille channel (exact), lid-driven cavity vs Ghia et al.
//! (benchmark data), mass conservation around an obstacle.
use worldsim_core::fluid::{ghia_error, Flow, Side, XM, XP, YM, YP};

fn sides(l: Side, r: Side, b: Side, t: Side) -> [Side; 4] {
    let mut s = [Side::Wall; 4];
    s[XM] = l;
    s[XP] = r;
    s[YM] = b;
    s[YP] = t;
    s
}

/// Uniform inflow develops into the parabola u = 6U·η(1−η) (η = y/H) down a channel.
fn channel_error(ny: usize) -> f64 {
    let (h, l, u0, nu) = (1.0, 6.0, 1.0, 0.1); // Re_H = 10: entrance length ≈ 0.5 H
    let nx = ny * 6;
    let mut f = Flow::new(nx, ny, l / nx as f64, h / ny as f64);
    f.configure(vec![false; nx * ny], sides(Side::Inflow(u0), Side::Outflow, Side::Wall, Side::Wall), nu, false);
    f.run_to_steady(1e-7, 200.0);
    let i = nx - nx / 6; // one H before the outlet
    (0..ny)
        .map(|j| {
            let eta = (j as f64 + 0.5) / ny as f64;
            (f.u_face(i, j) - 6.0 * u0 * eta * (1.0 - eta)).abs() / (1.5 * u0)
        })
        .fold(0.0, f64::max)
}

#[test]
fn channel_flow_becomes_poiseuille() {
    let (e1, e2) = (channel_error(10), channel_error(20));
    let order = (e1 / e2).log2();
    println!("Poiseuille: err {e1:.2e} (ny=10), {e2:.2e} (ny=20), order {order:.2}");
    assert!(e2 < 5e-3, "{e2}");
    assert!(order > 1.7, "{order}");
}

#[test]
fn lid_driven_cavity_matches_ghia_re100() {
    let n = 64;
    let mut f = Flow::new(n, n, 1.0 / n as f64, 1.0 / n as f64);
    f.configure(vec![false; n * n], sides(Side::Wall, Side::Wall, Side::Wall, Side::Moving(1.0)), 0.01, false);
    let t = f.run_to_steady(1e-5, 60.0);
    let (eu, ev) = ghia_error(&f, 1.0);
    println!("cavity 64², steady at t = {t:.1}: max |u − Ghia| = {eu:.4}, max |v − Ghia| = {ev:.4}, div {:.1e}", f.max_div);
    assert!(eu < 0.02 && ev < 0.02, "{eu} {ev}");
    assert!(f.max_div < 1e-6);
}

#[test]
fn obstacle_flow_conserves_mass() {
    let (nx, ny) = (60, 30);
    let mut solid = vec![false; nx * ny];
    for j in 0..ny {
        for i in 0..nx {
            let (x, y) = (i as f64 + 0.5 - 15.0, j as f64 + 0.5 - 15.3);
            solid[j * nx + i] = x * x + y * y < 16.0;
        }
    }
    let mut f = Flow::new(nx, ny, 0.01, 0.01);
    f.configure(solid, sides(Side::Inflow(0.1), Side::Outflow, Side::Slip, Side::Slip), 1e-4, false);
    assert_eq!(f.advance_to(2.0, 100_000), 1);
    let (qi, qo) = f.side_flux();
    println!("in {qi:.6e}, out {qo:.6e}, div {:.1e}", f.max_div);
    assert!(((qi - qo) / qi).abs() < 1e-8, "{qi} {qo}");
    assert!(f.max_div * 0.01 < 1e-8 * 0.1);
    // a closed box with a moving lid: no flux through the sides at all
    let mut g = Flow::new(20, 20, 0.05, 0.05);
    g.configure(vec![false; 400], sides(Side::Wall, Side::Wall, Side::Wall, Side::Moving(1.0)), 0.01, false);
    g.advance_to(1.0, 100_000);
    assert!(g.side_flux().0 < 1e-12 && g.max_div < 1e-6);
}
