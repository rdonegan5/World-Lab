//! Drag and lift on the Schäfer–Turek cylinder (1996): 2D-1 (Re 20, steady) and 2D-2 (Re 100,
//! periodic), on k cells per diameter. `cargo run --release --example forcebench -- 1 10 20 40`
//! (case, then grids). Prints c_D, c_L (and for 2D-2 their maxima and St) per grid.
use worldsim_core::fluid::{Flow, Side, XM, XP, YM, YP};

fn turek(k: usize, um: f64) -> Flow {
    let (w, hh, d, cx, cy, nu) = (2.2, 0.41, 0.1, 0.2, 0.2, 1e-3);
    let (nx, ny) = (22 * k, (4.1 * k as f64).round() as usize);
    let (dx, dy) = (w / nx as f64, hh / ny as f64);
    let mut solid = vec![false; nx * ny];
    for j in 0..ny {
        for i in 0..nx {
            let (x, y) = ((i as f64 + 0.5) * dx, (j as f64 + 0.5) * dy);
            solid[j * nx + i] = (x - cx).hypot(y - cy) < d / 2.0;
        }
    }
    let mut f = Flow::new(nx, ny, dx, dy);
    f.auto = true;
    f.profile[XM] = true;
    let mut s = [Side::Wall; 4];
    s[XM] = Side::Inflow(um);
    s[XP] = Side::Outflow;
    s[YM] = Side::Wall;
    s[YP] = Side::Wall;
    f.configure(solid, s, nu, false);
    f
}

fn main() {
    let a: Vec<usize> = std::env::args().skip(1).map(|x| x.parse().unwrap()).collect();
    let case = a[0];
    for &k in &a[1..] {
        let t0 = std::time::Instant::now();
        if case == 1 {
            let mut f = turek(k, 0.2);
            let q = 2.0 / (0.2 * 0.2 * 0.1);
            let mut last = 0.0;
            let mut t = 0.0;
            loop {
                t += 1.0;
                f.advance_to(t, 10_000_000);
                let fc = f.body_force(None);
                let cd = fc[0] * q;
                if (cd - last).abs() < 1e-7 * cd.abs() || t > 200.0 {
                    println!("2D-1 k={k} ({}x{}): cD {cd:.5} cL {:.5} at t {t} ({} steps, {:.1} s)", f.nx, f.ny, fc[1] * q, f.steps, t0.elapsed().as_secs_f64());
                    break;
                }
                last = cd;
            }
        } else {
            let mut f = turek(k, 1.0);
            let q = 2.0 / (1.0 * 1.0 * 0.1);
            let (mut cdm, mut clm, mut clmin) = (f64::MIN, f64::MIN, f64::MAX);
            let mut t = 0.0;
            let (mut ups, mut prev) = (vec![], 0.0);
            while t < 10.0 - 1e-9 {
                t += 0.002;
                f.advance_to(t, 10_000_000);
                let fc = f.body_force(None);
                let (cd, cl) = (fc[0] * q, fc[1] * q);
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
            let st = (ups.len() - 1) as f64 / (ups[ups.len() - 1] - ups[0]) * 0.1;
            println!("2D-2 k={k}: cDmax {cdm:.4} cLmax {clm:.4} cLmin {clmin:.4} St(cL) {st:.4} ({} steps, {:.1} s)", f.steps, t0.elapsed().as_secs_f64());
        }
    }
}
