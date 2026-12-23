//! Air-flow validation: Poiseuille channel (exact), lid-driven cavity vs Ghia et al.
//! (benchmark data), mass conservation around an obstacle; heat carried by the flow:
//! developed Nusselt number in a heated channel (exact 7.5407), uniform temperature
//! preserved, steady heat balance around a hot body; natural convection: heated box vs
//! de Vahl Davis, hot vertical plate in open air vs the similarity solution.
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
fn channel_error(ny: usize, imp: bool) -> f64 {
    let (h, l, u0, nu) = (1.0, 6.0, 1.0, 0.1); // Re_H = 10: entrance length ≈ 0.5 H
    let nx = ny * 6;
    let mut f = Flow::new(nx, ny, l / nx as f64, h / ny as f64);
    f.implicit = imp;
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
    let (e1, e2) = (channel_error(10, false), channel_error(20, false));
    let order = (e1 / e2).log2();
    println!("Poiseuille: err {e1:.2e} (ny=10), {e2:.2e} (ny=20), order {order:.2}");
    assert!(e2 < 5e-3, "{e2}");
    assert!(order > 1.7, "{order}");
}

#[test]
fn plane_couette_matches_exact_linear_profile() {
    let n = 40;
    let h = 1.0 / n as f64;
    let mut f = Flow::new(n, n, h, h);
    f.configure(vec![false; n * n], sides(Side::Periodic, Side::Periodic, Side::Wall, Side::Moving(1.0)), 0.01, false);
    f.run_to_steady(1e-9, 200.0);
    let e = (0..n).flat_map(|j| (0..=n).map(move |i| (i, j))).map(|(_, j)| {
        let y = (j as f64 + 0.5) * h;
        (f.u_face(n / 2, j) - y).abs()
    }).fold(0.0, f64::max);
    println!("Couette flow: max error {e:.3e} on {n}²");
    assert!(e < 2e-8, "{e}");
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

/// Channel (H = 1, mean speed 1, Re_H = 50, Pr = 0.71) with both walls at T = 1 and
/// inflow at T = 0: Nu (on D_h = 2H) at x = 9H, and the steady heat balance.
fn heated_channel(ny: usize, imp: bool) -> (f64, [f64; 4]) {
    let (l, nu, pr) = (14.0, 0.02, 0.71);
    let nx = 14 * ny;
    let h = 1.0 / ny as f64;
    let mut f = Flow::new(nx, ny, h, h);
    f.implicit = imp;
    f.configure(vec![false; nx * ny], sides(Side::Inflow(1.0), Side::Outflow, Side::Wall, Side::Wall), nu, false);
    f.set_heat(true, nu / pr, [0.0, f64::NAN, 1.0, 1.0], &vec![0.0; nx * ny], 0.0, false);
    assert_eq!(f.advance_to(5.0 * l, 1_000_000), 1);
    let nu_x = f.wall_nusselt((9.0 / h) as usize, 2.0);
    (nu_x, f.heat_flows())
}

#[test]
fn heated_channel_reaches_developed_nusselt() {
    let exact = 7.5407; // parallel plates, equal constant wall temperatures, developed
    let (n8, _) = heated_channel(8, false);
    let (n16, q) = heated_channel(16, false);
    let (e8, e16) = ((n8 / exact - 1.0).abs(), (n16 / exact - 1.0).abs());
    println!("Nu: ny=8 {n8:.4} ({:.2}%), ny=16 {n16:.4} ({:.2}%) vs {exact}; flows {q:?}", 100.0 * e8, 100.0 * e16);
    assert!(e16 < 0.01 && e16 < e8, "{n8} {n16}");
    // steady: heat from the walls + heat carried in = heat carried out
    let bal = (q[1] + q[2] - q[3]) / q[1];
    assert!(bal.abs() < 1e-6, "balance {bal}");
}

/// Differentially heated square cavity (de Vahl Davis 1983), L = 1, α = 1, Pr = 0.71:
/// left wall T = +½, right −½, top and bottom insulated. Returns (Nu hot, Nu cold, dT/dt).
fn heated_cavity(n: usize, ra: f64, imp: bool) -> (f64, f64, f64, u64) {
    let h = 1.0 / n as f64;
    let mut f = Flow::new(n, n, h, h);
    f.implicit = imp;
    f.configure(vec![false; n * n], sides(Side::Wall, Side::Wall, Side::Wall, Side::Wall), 0.71, false);
    f.set_heat(true, 1.0, [0.5, -0.5, f64::NAN, f64::NAN], &vec![0.0; n * n], 0.0, false);
    f.set_buoyancy(1.0, 0.71 * ra, 0.0); // g β ΔT L³ / (ν α) = Ra
    assert_eq!(f.advance_to(0.6, 1_000_000), 1);
    (f.side_heat(XM), -f.side_heat(XP), f.tresid, f.steps)
}

#[test]
fn heated_cavity_matches_de_vahl_davis() {
    let bench = 2.243; // Ra = 1e4, mean Nusselt number of the hot wall
    let (h32, c32, _, _) = heated_cavity(32, 1e4, false);
    let (h48, c48, r, _) = heated_cavity(48, 1e4, false);
    let (e32, e48) = ((h32 / bench - 1.0).abs(), (h48 / bench - 1.0).abs());
    println!("Ra 1e4: Nu hot/cold 32² {h32:.4}/{c32:.4} ({:.2}%), 48² {h48:.4}/{c48:.4} ({:.2}%) vs {bench}; dT/dt {r:.1e}", 100.0 * e32, 100.0 * e48);
    assert!(r < 1e-4, "not steady: {r}");
    assert!(e48 < 0.01 && e48 < e32, "{h32} {h48}");
    assert!((h48 / c48 - 1.0).abs() < 1e-3, "hot and cold walls disagree: {h48} {c48}");
}

/// Slower check at Ra = 1e5 (benchmark 4.519): `cargo test --release --test fluid -- --ignored`.
#[test]
#[ignore]
fn heated_cavity_ra_1e5() {
    for n in [40, 60] {
        let (hot, cold, r, steps) = heated_cavity(n, 1e5, true);
        println!("Ra 1e5 {n}² (implicit diffusion): Nu {hot:.4}/{cold:.4} ({:.2}%) dT/dt {r:.1e}, {steps} steps", 100.0 * (hot / 4.519 - 1.0));
    }
}

#[test]
fn uniform_temperature_stays_uniform_around_an_obstacle() {
    let (nx, ny) = (60, 30);
    let mut solid = vec![false; nx * ny];
    for j in 0..ny {
        for i in 0..nx {
            let (x, y) = (i as f64 + 0.5 - 15.0, j as f64 + 0.5 - 15.3);
            solid[j * nx + i] = x * x + y * y < 16.0;
        }
    }
    let mut f = Flow::new(nx, ny, 0.01, 0.01);
    f.configure(solid, sides(Side::Inflow(0.1), Side::Outflow, Side::Slip, Side::Wall), 1e-4, false);
    f.set_heat(true, 1.4e-4, [5.0, f64::NAN, f64::NAN, 5.0], &vec![5.0; nx * ny], 5.0, false);
    assert_eq!(f.advance_to(2.0, 100_000), 1);
    let dev = f.temp.iter().fold(0.0f64, |m, t| m.max((t - 5.0).abs()));
    println!("max |T - 5| = {dev:.1e}");
    assert!(dev < 1e-9);
    // a hot body in a slow (steady, Re 8) stream: what it gives the fluid leaves
    // through the outflow once steady
    let body: Vec<f64> = f.solid.iter().map(|&s| if s { 50.0 } else { 0.0 }).collect();
    let solid = f.solid.clone();
    f.configure(solid, sides(Side::Inflow(0.1), Side::Outflow, Side::Slip, Side::Wall), 1e-3, true);
    f.set_heat(true, 1.4e-3, [5.0, f64::NAN, f64::NAN, f64::NAN], &body, 5.0, true);
    f.advance_to(30.0, 1_000_000);
    let q = f.heat_flows();
    println!("hot body: flows {q:?}, dT/dt {:.1e}", f.tresid);
    assert!(q[0] > 0.0 && ((q[0] + q[2] - q[3]) / q[0]).abs() < 1e-4, "{q:?}");
}

/// Implicit diffusion (Crank–Nicolson in the Heun stages, incremental pressure) reaches
/// the same steady solutions as the explicit scheme, in fewer steps where diffusion
/// limited the explicit step.
#[test]
fn implicit_diffusion_reaches_the_same_steady_states() {
    // natural convection: the explicit step is set by heat diffusion
    let (he, _, _, se) = heated_cavity(48, 1e4, false);
    let (hi, ci, ri, si) = heated_cavity(48, 1e4, true);
    println!("heated box 48², Ra 1e4: Nu explicit {he:.6} ({se} steps), implicit {hi:.6} / cold {ci:.6} ({si} steps), dT/dt {ri:.1e}");
    assert!(ri < 1e-4, "not steady {ri}");
    assert!((hi / he - 1.0).abs() < 2e-4, "{he} {hi}");
    assert!((hi / ci - 1.0).abs() < 1e-3);
    assert!(si * 3 < se, "{si} vs {se} steps");
    // channel: Poiseuille profile, and the heated channel's Nusselt number and heat balance
    let e = channel_error(20, true);
    println!("Poiseuille ny=20 implicit: err {e:.2e}");
    assert!(e < 5e-3, "{e}");
    let (n16, q) = heated_channel(16, true);
    println!("heated channel ny=16 implicit: Nu {n16:.4}; flows {q:?}");
    assert!((n16 / 7.5407 - 1.0).abs() < 0.01, "{n16}");
    assert!(((q[1] + q[2] - q[3]) / q[1]).abs() < 1e-6);
    // lid-driven cavity vs Ghia
    let n = 64;
    let mut f = Flow::new(n, n, 1.0 / n as f64, 1.0 / n as f64);
    f.implicit = true;
    f.configure(vec![false; n * n], sides(Side::Wall, Side::Wall, Side::Wall, Side::Moving(1.0)), 0.01, false);
    let t = f.run_to_steady(1e-5, 60.0);
    let (eu, ev) = ghia_error(&f, 1.0);
    println!("cavity 64² implicit, steady at t = {t:.1} in {} steps: max |u − Ghia| = {eu:.4}, |v − Ghia| = {ev:.4}", f.steps);
    assert!(eu < 0.02 && ev < 0.02 && f.max_div < 1e-6, "{eu} {ev}");
}

/// LeFevre's fit (Incropera eq. 9.20) of the similarity solution for a laminar
/// natural-convection boundary layer on an isothermal vertical plate:
/// Nu_x = (Gr_x / 4)^¼ · g(Pr).
fn g_pr(pr: f64) -> f64 {
    0.75 * pr.sqrt() / (0.609 + 1.221 * pr.sqrt() + 1.238 * pr).powf(0.25)
}

/// Hot vertical plate (the left side, 10 cm, 20 K above the air) in open air: the other
/// three sides are open (outflow, p = 0), so air is drawn in and rises along the plate.
/// Returns (max and mean |Nu_x / similarity − 1| over 0.3 H … 0.8 H, steps).
fn hot_plate(n: usize) -> (f64, f64, u64) {
    let (w, hh) = (0.05, 0.1);
    let (nx, ny) = (n / 2, n);
    let (nu, al, g, beta, dt) = (15.89e-6, 22.5e-6, 9.81, 1.0 / 293.15, 20.0);
    let mut f = Flow::new(nx, ny, w / nx as f64, hh / ny as f64);
    f.auto = true;
    f.configure(vec![false; nx * ny], sides(Side::Wall, Side::Outflow, Side::Outflow, Side::Outflow), nu, false);
    f.set_heat(true, al, [20.0 + dt, f64::NAN, f64::NAN, f64::NAN], &vec![0.0; nx * ny], 20.0, false);
    f.set_buoyancy(g, beta, 20.0);
    // the boundary layer settles in about one rise time H / u (≈ 0.7 s); 3 s is ample
    assert_eq!(f.advance_to(3.0, 1_000_000), 1);
    assert!(f.max_speed() < 0.2, "{}", f.max_speed());
    let grad = f.side_grad(XM);
    let gp = g_pr(nu / al);
    let (mut emax, mut esum, mut cnt) = (0.0f64, 0.0, 0);
    for (j, gr) in grad.iter().enumerate() {
        let x = (j as f64 + 0.5) * hh / ny as f64;
        if x < 0.3 * hh || x > 0.8 * hh {
            continue;
        }
        let nu_sim = gr * x / dt;
        let grx = g * beta * dt * x.powi(3) / (nu * nu);
        let nu_ex = (grx / 4.0).powf(0.25) * gp;
        let e = (nu_sim / nu_ex - 1.0).abs();
        emax = emax.max(e);
        esum += e;
        cnt += 1;
    }
    println!("hot plate {nx}×{ny}: Nu_x vs similarity, max {:.2}%, mean {:.2}%, {} steps, dT/dt {:.1e}", 100.0 * emax, 100.0 * esum / cnt as f64, f.steps, f.tresid);
    (emax, esum / cnt as f64, f.steps)
}

#[test]
fn hot_vertical_plate_matches_the_similarity_solution() {
    // 30×60: max 10.6 %, mean 5.7 %; 60×120: max 4.7 %, mean 1.7 % (80×160: 5.0 / 2.0 %)
    let (_, m1, _) = hot_plate(60);
    let (e2, m2, _) = hot_plate(120);
    assert!(m2 < 0.5 * m1, "{m1} {m2}");
    assert!(e2 < 0.06 && m2 < 0.03, "{e2} {m2}");
}
