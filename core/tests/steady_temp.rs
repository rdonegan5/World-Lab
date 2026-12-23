//! Direct steady temperature solve for a flow (`Flow::steady_temperature`): defect
//! correction on the upwind operator with ILU(0)-BiCGSTAB. It must land on the same steady
//! field as time stepping, keep the energy balance, and be exact where the answer is known.
use worldsim_core::fluid::{Flow, Side, XM, XP};

fn sides(a: Side, b: Side, c: Side, d: Side) -> [Side; 4] {
    [a, b, c, d]
}

#[test]
fn heated_channel_direct_solve_matches_time_stepping() {
    let (nu, pr, ny) = (0.02, 0.71, 8);
    let nx = 14 * ny;
    let h = 1.0 / ny as f64;
    let mut f = Flow::new(nx, ny, h, h);
    f.configure(vec![false; nx * ny], sides(Side::Inflow(1.0), Side::Outflow, Side::Wall, Side::Wall), nu, false);
    f.set_heat(true, nu / pr, [0.0, f64::NAN, 1.0, 1.0], &vec![0.0; nx * ny], 0.0, false);
    assert_eq!(f.advance_to(70.0, 1_000_000), 1);
    let stepped = f.temp.clone();
    let nu_s = f.wall_nusselt((9.0 / h) as usize, 2.0);
    f.temp.iter_mut().for_each(|t| *t = 0.5);
    let (outer, inner, r) = f.steady_temperature();
    let nu_d = f.wall_nusselt((9.0 / h) as usize, 2.0);
    let dev = f.temp.iter().zip(&stepped).fold(0.0f64, |m, (a, b)| m.max((a - b).abs()));
    let q = f.heat_flows();
    println!("channel: {outer} outer, {inner} inner, max|R| {r:.1e}, max|T − stepped| {dev:.1e}, Nu {nu_d:.4} vs {nu_s:.4}, flows {q:?}");
    assert!(r < 1e-9 && dev < 1e-6 && (nu_d - nu_s).abs() < 1e-4);
    assert!(((q[1] + q[2] - q[3]) / q[1]).abs() < 1e-8, "{q:?}");
}

#[test]
fn conducting_block_with_real_heat_capacity_balances() {
    // a heated conducting block in a channel: velocity first, then T directly; heat
    // capacity changes how long the transient takes, never the steady answer
    let (nx, ny, h) = (40, 12, 1e-3);
    let n = nx * ny;
    let solid: Vec<bool> = (0..n).map(|c| (10..16).contains(&(c % nx)) && c / nx < 5).collect();
    let src: Vec<f64> = solid.iter().map(|&s| if s { 200.0 } else { 0.0 }).collect();
    let run = |cr: f64, direct: bool| {
        let mut f = Flow::new(nx, ny, h, h);
        f.implicit = true;
        f.configure(solid.clone(), sides(Side::Inflow(0.02), Side::Outflow, Side::Wall, Side::Slip), 1.5e-5, false);
        f.set_heat(true, 2.1e-5, [20.0, f64::NAN, f64::NAN, f64::NAN], &vec![20.0; n], 20.0, false);
        f.set_conduction(&vec![50.0; n], &vec![cr; n], &src);
        if direct {
            f.heat = false;
            f.run_to_steady(1e-10, 50.0);
            f.heat = true;
            let (o, i, r) = f.steady_temperature();
            println!("block ρc ratio {cr}: direct {o} outer, {i} inner, max|R| {r:.1e}");
            assert!(r < 1e-8);
        } else {
            // time stepping until the temperature, not only the velocity, has settled
            for _ in 0..300 {
                f.advance_to(f.t + 1.0, 10_000_000);
                if f.tresid < 1e-9 {
                    break;
                }
            }
            println!("block ρc ratio {cr}: stepped to t = {:.0} s, dT/dt {:.1e}", f.t, f.tresid);
        }
        let q = f.heat_flows();
        (f.temp.clone(), q)
    };
    let (ts, qs) = run(1.0, false);
    let (td, qd) = run(2000.0, true);
    let dev = ts.iter().zip(&td).fold(0.0f64, |m, (a, b)| m.max((a - b).abs()));
    let span = ts.iter().fold(0.0f64, |m, t| m.max(t - 20.0));
    println!("block: stepped {qs:?}, direct {qd:?}, max|ΔT| {dev:.1e} of {span:.2}");
    assert!(((qd[0] + qd[1] + qd[2] - qd[3]) / qd[0]).abs() < 1e-8, "{qd:?}");
    assert!(dev < 1e-4 * span);
}

#[test]
fn layered_wall_at_rest_is_exact() {
    let (nx, ny, h, kr) = (30, 3, 1e-3, 10.0);
    let mut f = Flow::new(nx, ny, h, h);
    let solid: Vec<bool> = (0..nx * ny).map(|c| (10..20).contains(&(c % nx))).collect();
    f.configure(solid, [Side::Wall; 4], 1e-5, false);
    let mut st = [f64::NAN; 4];
    st[XM] = 100.0;
    st[XP] = 0.0;
    f.set_heat(true, 1e-5, st, &vec![50.0; nx * ny], 50.0, false);
    let n = nx * ny;
    f.set_conduction(&vec![kr; n], &vec![1000.0; n], &vec![0.0; n]);
    let (o, _, r) = f.steady_temperature();
    let l = 10.0 * h;
    let q = 100.0 / (2.0 * l + l / kr);
    let exact = |x: f64| if x < l { 100.0 - q * x } else if x < 2.0 * l { 100.0 - q * l - q * (x - l) / kr } else { q * (3.0 * l - x) };
    let e = (0..n).fold(0.0f64, |m, c| m.max((f.temp[c] - exact((c % nx) as f64 * h + 0.5 * h)).abs()));
    println!("layered wall: {o} outer, max|R| {r:.1e}, max|T − exact| {e:.1e}");
    assert!(o <= 3 && e < 1e-9);
}
