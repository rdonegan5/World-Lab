//! Conjugate heat: obstacles that conduct (their own conductivity and heat capacity, an
//! optional heat source) instead of holding a fixed temperature. Exact composite wall
//! (series resistances) and the steady energy balance of a heated block in a stream.
use worldsim_core::fluid::{Flow, Side, XM, XP, YM, YP};

/// Layered wall: still fluid | slab (k ratio `kr`) | still fluid between a 100 °C left wall
/// and a 0 °C right wall, top and bottom insulated. Steady: piecewise linear with the same
/// heat flux through every layer, q = ΔT / Σ Lᵢ/kᵢ. Returns (max |T − exact| / ΔT, steps).
fn composite(kr: f64, cr: f64, implicit: bool) -> (f64, u64) {
    let (nx, ny, h) = (30, 3, 1e-3);
    let mut f = Flow::new(nx, ny, h, h);
    f.auto = false;
    f.implicit = implicit;
    let solid: Vec<bool> = (0..nx * ny).map(|c| (10..20).contains(&(c % nx))).collect();
    let sd = [Side::Wall; 4];
    f.configure(solid.clone(), sd, 1e-5, false);
    let mut side_t = [f64::NAN; 4];
    side_t[XM] = 100.0;
    side_t[XP] = 0.0;
    f.set_heat(true, 1e-5, side_t, &vec![50.0; nx * ny], 50.0, false);
    let n = nx * ny;
    f.set_conduction(&vec![kr; n], &vec![cr; n], &vec![0.0; n]);
    let mut k = 0;
    loop {
        f.advance_to(f.t + 5.0, 10_000_000);
        k += 1;
        if f.tresid < 1e-11 || k > 400 {
            break;
        }
    }
    // exact: layers of 10 cells each (L = 0.01 m), conductivities 1, kr, 1
    let l = 10.0 * h;
    let q = 100.0 / (l + l / kr + l);
    let exact = |x: f64| {
        if x < l {
            100.0 - q * x
        } else if x < 2.0 * l {
            100.0 - q * l - q * (x - l) / kr
        } else {
            100.0 - q * l - q * l / kr - q * (x - 2.0 * l)
        }
    };
    let mut e = 0.0f64;
    for j in 0..ny {
        for i in 0..nx {
            e = e.max((f.temp[j * nx + i] - exact((i as f64 + 0.5) * h)).abs() / 100.0);
        }
    }
    let [qb, qw, _, _] = f.heat_flows();
    println!("composite wall k ratio {kr}, ρc ratio {cr}, implicit {implicit}: max |T − exact| / ΔT = {e:.2e}, {} steps, wall heat {qw:.2e}, bodies {qb:.2e}", f.steps);
    (e, f.steps)
}

#[test]
fn composite_wall_is_exact() {
    for (kr, cr) in [(10.0, 1.0), (0.1, 3.0), (500.0, 0.8)] {
        for imp in [false, true] {
            if kr > 100.0 && !imp {
                continue; // explicit steps would be 1000× smaller: implicit only
            }
            let (e, _) = composite(kr, cr, imp);
            assert!(e < 1e-7, "kr {kr} implicit {imp}: {e}");
        }
    }
}

/// A conducting block (k ratio 50) generating heat in a channel flow (cool inflow on the
/// left, outflow on the right, insulated walls): at steady state everything generated
/// leaves with the outflow, and the block's temperature is continuous with the fluid's.
#[test]
fn heated_block_in_a_stream_balances() {
    let (nx, ny, h) = (40, 12, 2e-3);
    let mut f = Flow::new(nx, ny, h, h);
    f.auto = true;
    let solid: Vec<bool> = (0..nx * ny).map(|c| (10..14).contains(&(c % nx)) && (4..8).contains(&(c / nx))).collect();
    let mut sd = [Side::Wall; 4];
    sd[XM] = Side::Inflow(0.02);
    sd[XP] = Side::Outflow;
    (sd[YM], sd[YP]) = (Side::Wall, Side::Wall);
    f.configure(solid.clone(), sd, 15.89e-6, false);
    let mut side_t = [f64::NAN; 4];
    side_t[XM] = 20.0;
    f.set_heat(true, 22.5e-6, side_t, &vec![20.0; nx * ny], 20.0, false);
    let n = nx * ny;
    // 1 kW/m³ of air-equivalent heating: q'''/(ρc)_air ≈ 1000 / 1206 K/s
    let src: Vec<f64> = (0..n).map(|c| if solid[c] { 1000.0 / 1206.0 } else { 0.0 }).collect();
    // heat capacity ratio 1 (a real solid is ~2000× air: same steady state, far slower to reach)
    f.set_conduction(&vec![50.0; n], &vec![1.0; n], &src);
    // generated heat: 16 cells of 2 mm
    let gen = 1000.0 / 1206.0 * 16.0 * h * h;
    let mismatch = |f: &Flow| {
        let [qb, qw, qi, qo] = f.heat_flows();
        ((qb + qw + qi - qo) / gen).abs()
    };
    while f.t < 300.0 {
        f.advance_to(f.t + 1.0, 10_000_000);
        if mismatch(&f) < 1e-6 {
            break;
        }
    }
    let [qb, qw, qi, qo] = f.heat_flows();
    let mis = mismatch(&f);
    println!("heated block: t = {:.0} s, {} steps, generated {gen:.3e}, bodies {qb:.3e}, walls {qw:.1e}, in {qi:.3e}, out {qo:.3e}, mismatch {mis:.1e}, dT/dt {:.1e}", f.t, f.steps, f.tresid);
    assert!((qb / gen - 1.0).abs() < 1e-12, "{qb} {gen}");
    assert!(qw == 0.0, "{qw}");
    assert!(mis < 1e-6, "{mis}");
    // the block is warmer than the air and nearly uniform inside (k ratio 50)
    let tb: Vec<f64> = (0..n).filter(|&c| solid[c]).map(|c| f.temp[c]).collect();
    let (lo, hi) = tb.iter().fold((f64::MAX, f64::MIN), |(a, b), &t| (a.min(t), b.max(t)));
    println!("block temperature {lo:.3} … {hi:.3} °C");
    assert!(lo > 20.0 && hi - lo < 0.2 * (hi - 20.0), "{lo} {hi}");
}
