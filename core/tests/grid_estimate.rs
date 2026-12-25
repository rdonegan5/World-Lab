//! Grid error estimate (Richardson extrapolation + Roache's grid convergence index, the
//! procedure of Celik et al. 2008) applied to air flow, checked on cases whose answer is
//! known: the band of the middle grid must cover its true error, and the zero-cell limit must
//! be closer to the answer than the middle grid. The same formula as `docs/jobs.js` (`gci`).
use worldsim_core::fluid::{cavity_profiles, strouhal_cylinder, Flow, Side, XM, XP, YM, YP};

fn sides(l: Side, r: Side, b: Side, t: Side) -> [Side; 4] {
    let mut s = [Side::Wall; 4];
    s[XM] = l;
    s[XP] = r;
    s[YM] = b;
    s[YP] = t;
    s
}

/// Values on N/2 (f3), N (f2) and 2N (f1): (observed order p, zero-cell limit, GCI band of N).
fn gci(f3: f64, f2: f64, f1: f64) -> Option<(f64, f64, f64)> {
    let (e32, e21) = (f3 - f2, f2 - f1);
    let r = e21 / e32;
    if !(r > 0.0) {
        return None;
    }
    let p = (1.0 / r).ln() / 2f64.ln();
    if p < 0.3 {
        return None;
    }
    let ext = f1 - e21 / (2f64.powf(p) - 1.0);
    Some((p, ext, 1.25 * e21.abs() * 2f64.powf(p) / (2f64.powf(p) - 1.0)))
}

/// Check the estimate against the known answer; returns (p, band / true error).
fn check(name: &str, f: [f64; 3], exact: f64) -> (f64, f64) {
    let (p, ext, band) = gci(f[0], f[1], f[2]).unwrap_or_else(|| panic!("{name}: no monotone convergence {f:?}"));
    let err = (f[1] - exact).abs();
    println!("{name}: {:.5} / {:.5} / {:.5}, order {p:.2}, limit {ext:.5} (exact {exact}), band ±{band:.2e} vs true error {err:.2e} (×{:.2}), limit off by {:.1e}",
        f[0], f[1], f[2], band / err, (ext - exact).abs());
    assert!(band >= err, "{name}: band {band} does not cover the true error {err}");
    assert!((ext - exact).abs() < err, "{name}: the zero-cell limit is not closer than the grid value");
    (p, band / err)
}

/// de Vahl Davis heated box, Ra = 1e4 (benchmark Nu 2.243), as in tests/fluid.rs.
fn box_nu(n: usize) -> f64 {
    let h = 1.0 / n as f64;
    let mut f = Flow::new(n, n, h, h);
    f.auto = true;
    f.configure(vec![false; n * n], sides(Side::Wall, Side::Wall, Side::Wall, Side::Wall), 0.71, false);
    f.set_heat(true, 1.0, [0.5, -0.5, f64::NAN, f64::NAN], &vec![0.0; n * n], 0.0, false);
    f.set_buoyancy(1.0, 0.71 * 1e4, 0.0);
    assert_eq!(f.advance_to(0.6, 1_000_000), 1);
    f.side_heat(XM)
}

#[test]
fn estimate_covers_the_heated_box_nusselt_error() {
    let f = [box_nu(16), box_nu(32), box_nu(64)];
    let (p, ratio) = check("heated box Ra 1e4, Nu on 16/32/64", f, 2.243);
    assert!(p > 1.5 && ratio < 4.0, "{p} {ratio}");
}

/// Developed Nusselt number in a heated channel (exact 7.5407), as in tests/fluid.rs.
fn channel_nu(ny: usize) -> f64 {
    let (l, nu, pr) = (14.0, 0.02, 0.71);
    let nx = 14 * ny;
    let h = 1.0 / ny as f64;
    let mut f = Flow::new(nx, ny, h, h);
    f.auto = true;
    f.configure(vec![false; nx * ny], sides(Side::Inflow(1.0), Side::Outflow, Side::Wall, Side::Wall), nu, false);
    f.set_heat(true, nu / pr, [0.0, f64::NAN, 1.0, 1.0], &vec![0.0; nx * ny], 0.0, false);
    assert_eq!(f.advance_to(5.0 * l, 1_000_000), 1);
    f.wall_nusselt((9.0 / h) as usize, 2.0)
}

#[test]
fn estimate_covers_the_heated_channel_nusselt_error() {
    let f = [channel_nu(4), channel_nu(8), channel_nu(16)];
    check("heated channel, Nu on 4/8/16 across", f, 7.5407);
}

/// Lid-driven cavity at Re = 100: the minimum of u on the vertical centreline (parabola through
/// the lowest sample and its neighbours). Ghia et al. list −0.21090, but that is their value at
/// the grid point y = 0.4531, not the minimum, and finer solutions give about −0.214. The
/// estimate is about grid error, so the reference here is the same scheme on 128², 4× finer than
/// the grid being estimated (its own error is ~1/16 of that grid's at order 2).
fn cavity_umin(n: usize) -> f64 {
    let mut f = Flow::new(n, n, 1.0 / n as f64, 1.0 / n as f64);
    f.configure(vec![false; n * n], sides(Side::Wall, Side::Wall, Side::Wall, Side::Moving(1.0)), 0.01, false);
    f.run_to_steady(1e-7, 80.0);
    let (up, _) = cavity_profiles(&f, 1.0);
    let m = (1..up.len() - 1).min_by(|&a, &b| up[a].1.total_cmp(&up[b].1)).unwrap();
    let (a, b, c) = (up[m - 1].1, up[m].1, up[m + 1].1); // equally spaced in y
    b -(a - c).powi(2) / (8.0 * (a - 2.0 * b + c))
}

/// Slow (~3 min, the 128² reference): `-- --ignored`. Result 2026-12-24: −0.19815 / −0.21091 /
/// −0.21344, order 2.33, limit −0.21406 vs −0.21391 on 128²; band ±3.95e-3 vs true error 3.01e-3.
#[test]
#[ignore]
fn estimate_covers_the_cavity_centreline_error() {
    let f = [cavity_umin(16), cavity_umin(32), cavity_umin(64)];
    let fine = cavity_umin(128);
    check("cavity Re 100, min u on the centreline, 16/32/64 (reference: 128²)", f, fine);
}

/// Strouhal number of the cylinder wake (the page's "Vortex street": D = 1 cm in 20 × 10 cm,
/// Re = 100, slip top and bottom) on N = 100, 200, 400 cells across (5, 10, 20 per diameter).
/// Slow (tens of minutes): `cargo test --release --test grid_estimate -- --ignored --nocapture`.
fn cylinder_st(nx: usize) -> f64 {
    let (w, hh, d, cx, cy, nu) = (0.2, 0.1, 0.01, 0.05, 0.0503, 15.89e-6);
    let u = 100.0 * nu / d;
    let ny = nx / 2;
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
    f.configure(solid, sides(Side::Inflow(u), Side::Outflow, Side::Slip, Side::Slip), nu, false);
    let (pi, pj) = (((cx + 2.0 * d) / dx) as usize, (cy / dy) as usize);
    let mut hist = vec![];
    let mut out = vec![0.0; nx * ny];
    let mut t = 0.0;
    while t < 15.0 - 1e-9 {
        t += 0.005;
        assert_eq!(f.advance_to(t, 1_000_000), 1);
        f.field(1, &mut out);
        hist.push((f.t, out[pj * nx + pi]));
    }
    let half = &hist[hist.len() / 2..];
    let mean = half.iter().map(|x| x.1).sum::<f64>() / half.len() as f64;
    let mut ups = vec![];
    for k in 1..half.len() {
        let ((ta, va), (tb, vb)) = (half[k - 1], half[k]);
        let (a, b) = (va - mean, vb - mean);
        if a < 0.0 && b >= 0.0 {
            ups.push(ta + (tb - ta) * (-a) / (b - a));
        }
    }
    let fr = (ups.len() - 1) as f64 / (ups[ups.len() - 1] - ups[0]);
    let st = fr * d / u;
    println!("cylinder {nx}×{ny}: St {st:.4} ({} periods, {} steps)", ups.len() - 1, f.steps);
    st
}

#[test]
#[ignore]
fn estimate_of_the_strouhal_number() {
    let f = [cylinder_st(100), cylinder_st(200), cylinder_st(400)];
    println!("St 100/200/400: {f:?}, Williamson–Brown (unconfined) {:.4}, gci {:?}", strouhal_cylinder(100.0), gci(f[0], f[1], f[2]));
}

/// Schäfer & Turek (1996) benchmark 2D-2: a cylinder (D = 0.1) at (0.2, 0.2) in a 2.2 × 0.41
/// channel with no-slip walls, developed (parabolic) inflow of mean speed 1, ν = 1e-3, Re = 100.
/// Reference Strouhal number St = D·f/Ū = 0.2950 … 0.3050 (the spread of the benchmark's
/// best solutions). `k` cells per diameter across x (the height gets round(4.1·k) cells).
/// Returns (St, wake amplitude, steps).
pub fn turek_st(k: usize, t_end: f64) -> (f64, f64, u64) {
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
    f.configure(solid, sides(Side::Inflow(1.0), Side::Outflow, Side::Wall, Side::Wall), nu, false);
    let (pi, pj) = (((cx + 2.0 * d) / dx) as usize, (cy / dy).round() as usize);
    let (mut ts, mut vs) = (vec![], vec![]);
    let mut t = 0.0;
    while t < t_end - 1e-9 {
        t += 0.002;
        assert_eq!(f.advance_to(t, 1_000_000), 1);
        ts.push(f.t);
        vs.push(f.v_face(pi, pj));
    }
    let n0 = ts.len() / 2;
    let mean = vs[n0..].iter().sum::<f64>() / (ts.len() - n0) as f64;
    let amp = vs[n0..].iter().fold(0.0f64, |m, v| m.max((v - mean).abs()));
    let mut ups = vec![];
    for m in n0 + 1..ts.len() {
        let (a, b) = (vs[m - 1] - mean, vs[m] - mean);
        if a < 0.0 && b >= 0.0 {
            ups.push(ts[m - 1] + (ts[m] - ts[m - 1]) * (-a) / (b - a));
        }
    }
    let st = if ups.len() > 2 { (ups.len() - 1) as f64 / (ups[ups.len() - 1] - ups[0]) * d / 1.0 } else { f64::NAN };
    println!("Schäfer–Turek 2D-2, {k} cells/D ({nx}×{ny}): St {st:.4} over {} periods, wake amplitude {amp:.3}, {} steps", ups.len().max(1) - 1, f.steps);
    (st, amp, f.steps)
}

/// 10 cells across the cylinder, 6 s (St 0.2922 over the last 3 s, 8 periods with conservative near-wall MUSCL, was 0.2988; the 20-cell run gives 0.3000).
#[test]
fn turek_benchmark_strouhal() {
    let (st, amp, _) = turek_st(10, 6.0);
    assert!((0.288..=0.305).contains(&st) && amp > 0.5, "St {st}, amplitude {amp}");
}

/// Grid study on 5, 10, 20 cells per diameter over 10 s (~15 min):
/// `cargo test --release --test grid_estimate -- --ignored --nocapture turek`.
/// Result 2026-12-24: 0.2741 / 0.2992 / 0.3036 (the finer two inside 0.2950–0.3050), order 2.49,
/// limit 0.3046, band ±0.0068 on 10 cells.
#[test]
#[ignore]
fn turek_benchmark_grid_study() {
    let f = [turek_st(5, 10.0).0, turek_st(10, 10.0).0, turek_st(20, 10.0).0];
    println!("St 5/10/20 cells per D: {f:?}, gci {:?}", gci(f[0], f[1], f[2]));
    if let Some((_, ext, band)) = gci(f[0], f[1], f[2]) {
        assert!((0.295 - band..=0.305 + band).contains(&ext), "limit {ext} ± {band}");
    }
}
