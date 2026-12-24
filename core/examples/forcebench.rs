//! Drag and lift on the Schäfer–Turek cylinder (1996): 2D-1 (Re 20, steady) and 2D-2 (Re 100,
//! periodic), on k cells per diameter, with a staircase (s) or a smooth outline (o).
//! `cargo run --release --example forcebench -- 1 o 10 20 40` (case, outline, then grids).
//! Prints c_D, c_L (and for 2D-2 their maxima and St) per grid: from the volume integral
//! (`outline_force`) and, for staircases, the momentum handed to the cells (`body_force`).
use worldsim_core::fluid::{Flow, Side, XM, XP, YM, YP};

fn turek(k: usize, um: f64, smooth: bool) -> (Flow, Vec<f64>) {
    let (w, hh, d, cx, cy, nu) = (2.2, 0.41, 0.1, 0.2, 0.2, 1e-3);
    let sq = std::env::var("SQUARE").is_ok();
    let (nx, ny) = (22 * k, (4.1 * k as f64).round() as usize);
    let (dx, dy) = (w / nx as f64, hh / ny as f64);
    let mut solid = vec![false; nx * ny];
    for j in 0..ny {
        for i in 0..nx {
            let (x, y) = ((i as f64 + 0.5) * dx, (j as f64 + 0.5) * dy);
            solid[j * nx + i] = if sq { (x - cx).abs().max((y - cy).abs()) < d / 2.0 } else { (x - cx).hypot(y - cy) < d / 2.0 };
        }
    }
    let box_sd = |x: f64, y: f64| { let (qx, qy) = ((x - cx).abs() - d / 2.0, (y - cy).abs() - d / 2.0); qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0) };
    let phi: Vec<f64> = (0..(nx + 1) * (ny + 1)).map(|q| { let (x, y) = ((q % (nx + 1)) as f64 * dx, (q / (nx + 1)) as f64 * dy); if sq { box_sd(x, y) } else { (x - cx).hypot(y - cy) - d / 2.0 } }).collect();
    let mut f = Flow::new(nx, ny, dx, dy);
    f.auto = true;
    f.profile[XM] = true;
    if let Some(t) = std::env::var("THETA").ok().and_then(|x| x.parse().ok()) {
        f.theta_min = t;
    }
    if smooth {
        f.set_outline(phi.clone());
    }
    if let Ok(m) = std::env::var("IMPL") {
        f.auto = false;
        f.implicit = m == "1";
    }
    let mut s = [Side::Wall; 4];
    s[XM] = Side::Inflow(um);
    s[XP] = Side::Outflow;
    s[YM] = Side::Wall;
    s[YP] = Side::Wall;
    f.configure(solid, s, nu, false);
    (f, phi)
}

fn main() {
    let a: Vec<String> = std::env::args().skip(1).collect();
    let case: usize = a[0].parse().unwrap();
    let smooth = a[1] == "o";
    for k in a[2..].iter().map(|x| x.parse::<usize>().unwrap()) {
        let t0 = std::time::Instant::now();
        if case == 1 {
            let (mut f, phi) = turek(k, 0.2, smooth);
            let q = 2.0 / (0.2 * 0.2 * 0.1);
            let (mut last, mut t) = (0.0, 0.0);
            loop {
                t += 1.0;
                f.advance_to(t, 10_000_000);
                let fo = f.outline_force(&phi);
                let cd = fo[0] * q;
                if (cd - last).abs() < 1e-7 * cd.abs() || t > 200.0 {
                    let fb = f.body_force(None);
                    println!("2D-1 k={k} ({}x{}) {}: cD {cd:.5} cL {:.5} (cells: {:.5} {:.5}) at t {t} ({} steps, {:.1} s)", f.nx, f.ny, a[1], fo[1] * q, fb[0] * q, fb[1] * q, f.steps, t0.elapsed().as_secs_f64());
                    break;
                }
                last = cd;
            }
        } else {
            let (mut f, phi) = turek(k, 1.0, smooth);
            let q = 2.0 / (1.0 * 1.0 * 0.1);
            let (mut cdm, mut clm, mut clmin) = (f64::MIN, f64::MIN, f64::MAX);
            let mut t = 0.0;
            let (mut ups, mut prev) = (vec![], 0.0);
            while t < 10.0 - 1e-9 {
                t += 0.002;
                f.advance_to(t, 10_000_000);
                let fc = f.outline_force(&phi);
                let (cd, cl) = (fc[0] * q, fc[1] * q);
                if std::env::var("TRACE").is_ok() && t > 6.0 && t < 6.4 {
                    let fb = f.body_force(None);
                    println!("t {t:.3} volume {cd:.4} {cl:.4} cells {:.4} {:.4}", fb[0] * q, fb[1] * q);
                }
                if t > 6.0 {
                    cdm = cdm.max(cd);
                    clm = clm.max(cl);
                    clmin = clmin.min(cl);
                    if prev < 0.0 && cl >= 0.0 {
                        ups.push(t - 0.002 * cl / (cl - prev));
                    }
                }
                prev = cl;
            }
            let st = if ups.len() < 2 { f64::NAN } else { (ups.len() - 1) as f64 / (ups[ups.len() - 1] - ups[0]) * 0.1 };
            println!("implicit {} dt {:.2e}", f.implicit, f.stable_dt());
            println!("2D-2 k={k} {}: cDmax {cdm:.4} cLmax {clm:.4} cLmin {clmin:.4} St(cL) {st:.4} ({} steps, {:.1} s)", a[1], f.steps, t0.elapsed().as_secs_f64());
        }
    }
}
