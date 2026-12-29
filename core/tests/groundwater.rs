//! Groundwater flow through the shared elliptic solver, against exact solutions: Thiem's steady well,
//! Theis's transient drawdown, layers in series, recharge between two rivers, barriers, and the water
//! balance of every solve.

use worldsim_core::elliptic::Side;
use worldsim_core::groundwater::{peaceman_radius, theis, thiem, well_function, Aquifer, Well};

#[test]
fn well_function_matches_tables() {
    // Theis W(u) tables (e.g. Kruseman & de Ridder, Annex 3.1), and E1(1) = 0.219383934...
    for (u, w) in [(1e-6, 13.2383), (1e-3, 6.3315), (0.01, 4.0379), (0.1, 1.8229), (0.5, 0.5598), (1.0, 0.21938393439552), (2.0, 0.04890051070806), (5.0, 1.1483e-3), (10.0, 4.1570e-6)] {
        let got = well_function(u);
        assert!((got / w - 1.0).abs() < 1e-4, "W({u}) = {got}, table {w}");
    }
    assert!((well_function(1.0) - 0.219_383_934_395_520_3).abs() < 1e-14);
    assert!((well_function(0.999_999) - well_function(1.000_001)).abs() < 1e-6, "series and fraction meet");
}

/// A circular island of aquifer (radius R, the head held at h_R beyond it, true outline as wall
/// fractions), one well at the centre cell. Returns (max |h − Thiem| over r ≥ 50 m (the point sink's
/// near field shrinks with the cells) relative to the drawdown at 50 m, bore-head error relative to the drawdown at the bore, T recovered from two
/// observation points relative, water balance).
fn thiem_island(n: usize) -> (f64, f64, f64, f64) {
    let big_r = 500.0;
    let l = 2.0 * big_r * 1.08;
    let d = l / n as f64;
    let c0 = (n / 2) * n + n / 2; // n odd: the centre cell
    let (cx, cy) = (((n / 2) as f64 + 0.5) * d, ((n / 2) as f64 + 0.5) * d);
    let (t, q, hr, rw) = (5e-3, 0.01, 20.0, 0.15);
    let mut aq = Aquifer::new(n, n, d, d);
    let r_at = |i: usize, j: usize| ((i as f64 + 0.5) * d - cx).hypot((j as f64 + 0.5) * d - cy);
    for j in 0..n {
        for i in 0..n {
            let c = j * n + i;
            if r_at(i, j) > big_r {
                aq.set_fixed(c, 0, hr);
            } else {
                aq.set_zone(c, t, 1e-4, 0.0);
            }
        }
    }
    let mut wall = vec![f64::NAN; 4 * n * n];
    for j in 0..n {
        for i in 0..n {
            let c = j * n + i;
            if aq.p.held[c].is_finite() {
                continue;
            }
            let (px, py) = ((i as f64 + 0.5) * d - cx, (j as f64 + 0.5) * d - cy);
            for (k, (di, dj)) in [(-1i64, 0i64), (1, 0), (0, -1), (0, 1)].into_iter().enumerate() {
                let (ni, nj) = (i as i64 + di, j as i64 + dj);
                if ni < 0 || nj < 0 || ni >= n as i64 || nj >= n as i64 || !aq.p.held[nj as usize * n + ni as usize].is_finite() {
                    continue;
                }
                let (sx, sy) = (di as f64 * d, dj as f64 * d);
                let (qa, qb, qc) = (sx * sx + sy * sy, 2.0 * (px * sx + py * sy), px * px + py * py - big_r * big_r);
                let tt = (-qb + (qb * qb - 4.0 * qa * qc).max(0.0).sqrt()) / (2.0 * qa);
                wall[4 * c + k] = tt;
            }
        }
    }
    aq.p.wall = wall;
    aq.wells.push(Well { cell: c0, q, rw });
    let r = aq.steady(true);
    assert!(r.sol.ok, "solve failed");
    // everything pumped comes in from the fixed head around the island
    assert!((r.fixed_out(0) - q).abs() < 1e-9 * q, "inflow {} vs pumped {q}", r.fixed_out(0));
    let s3 = hr - thiem(50.0, q, t, big_r, hr);
    let mut e: f64 = 0.0;
    for j in 0..n {
        for i in 0..n {
            let (c, rr) = (j * n + i, r_at(i, j));
            if rr >= 50.0 && rr < big_r {
                e = e.max((r.sol.u[c] - thiem(rr, q, t, big_r, hr)).abs());
            }
        }
    }
    let bore = r.wells[0].1;
    let eb = (bore - thiem(rw, q, t, big_r, hr)).abs() / (hr - thiem(rw, q, t, big_r, hr));
    // classic two-observation-well estimate: T = Q ln(r2/r1) / (2π (h2 − h1)), on the row through the well
    let (i1, i2) = (n / 2 + (50.0 / d).round() as usize, n / 2 + (250.0 / d).round() as usize);
    let (r1, r2) = (r_at(i1, n / 2), r_at(i2, n / 2));
    let (h1, h2) = (r.sol.u[(n / 2) * n + i1], r.sol.u[(n / 2) * n + i2]);
    let t_est = q * (r2 / r1).ln() / (2.0 * std::f64::consts::PI * (h2 - h1));
    (e / s3, eb, (t_est / t - 1.0).abs(), r.sol.balance())
}

#[test]
fn thiem_steady_well_second_order() {
    let res: Vec<_> = [61, 121, 241].iter().map(|&n| thiem_island(n)).collect();
    eprintln!("thiem {res:?}");
    for r in &res {
        assert!(r.3 < 1e-9, "balance {}", r.3);
    }
    let p = (res[1].0 / res[2].0).log2();
    assert!(p > 1.6, "order {p}: {res:?}");
    assert!(res[1].0 < 5e-3 && res[2].0 < 2e-3, "Thiem errors {res:?}");
    // the head in the bore, by Peaceman's equivalent radius, within 1% of Thiem's at r_w
    assert!(res[1].1 < 0.01 && res[2].1 < 0.01, "bore errors {res:?}");
    assert!(res[2].2 < 2e-3, "T from two observation wells {res:?}");
    assert!((peaceman_radius(1.0, 1.0) - 0.198).abs() < 1e-3);
}

/// Square box with every side at head 0, a well at the centre cell pumping since t = 0, compared with
/// Theis at distance `rr` on the row through the well. Returns (max error relative to the final
/// drawdown, worst balance).
fn theis_box(n: usize, sub: usize, rr: f64) -> (f64, f64, Vec<f64>) {
    let l = 2000.0;
    let d = l / n as f64;
    let (t, s, q) = (1e-3, 1e-3, 0.005);
    let mut aq = Aquifer::new(n, n, d, d);
    for c in 0..n * n {
        aq.set_zone(c, t, s, 0.0);
    }
    aq.p.side = [Side::Value(0.0); 4];
    let c0 = (n / 2) * n + n / 2;
    aq.wells.push(Well { cell: c0, q, rw: 0.1 });
    let h0 = aq.steady(false).sol.u;
    assert!(h0.iter().all(|v| v.abs() < 1e-12));
    // log-spaced outputs, 10 per decade, from 100 s to 2e4 s; the boundary (1000 m away) is still far:
    // u there = 1000²·1e-3/(4·1e-3·2e4) = 12.5, W = 2.6e-7
    let times: Vec<f64> = (0..=23).map(|k| 100.0 * 10f64.powf(k as f64 / 10.0)).collect();
    let tr = aq.transient(&h0, &times, sub);
    assert!(tr.ok && tr.steps == times.len() * sub, "run failed");
    let k = n / 2 + (rr / d).round() as usize;
    let r_obs = ((k - n / 2) as f64) * d;
    let ex: Vec<f64> = times.iter().map(|&tt| theis(r_obs, tt, q, t, s)).collect();
    let got: Vec<f64> = tr.heads.iter().map(|h| -h[(n / 2) * n + k]).collect();
    let mut e: f64 = 0.0;
    for (i, &tt) in times.iter().enumerate() {
        // compare once the cone has reached the observation point (u < 1)
        if r_obs * r_obs * s / (4.0 * t * tt) < 1.0 {
            e = e.max((got[i] - ex[i]).abs());
        }
    }
    // late-time water balance: what is pumped comes out of storage (the sides have not felt it)
    let last = tr.times.len() - 1;
    let inflow: f64 = tr.side_out[last].iter().sum();
    assert!(inflow.abs() < 1e-5 * q, "side inflow {inflow}");
    assert!((tr.stored[last] / q - 1.0).abs() < 1e-5, "storage release {} vs {q}", tr.stored[last]);
    (e / ex[last], tr.balance, got)
}

#[test]
fn theis_transient_drawdown() {
    let a = theis_box(101, 8, 100.0);
    let b = theis_box(201, 8, 100.0);
    eprintln!("theis 101: {:.3e} 201: {:.3e}", a.0, b.0);
    assert!(a.1 < 1e-9 && b.1 < 1e-9, "balance {} {}", a.1, b.1);
    assert!(a.0 < 0.02 && b.0 < 6e-3, "Theis errors {} {}", a.0, b.0);
    assert!(a.0 / b.0 > 2.5, "grid convergence {} → {}", a.0, b.0);
    // time steps: halving them changes little (BDF2)
    let c = theis_box(101, 16, 100.0);
    let dmax = a.2.iter().zip(&c.2).map(|(x, y)| (x - y).abs()).fold(0.0, f64::max);
    assert!(dmax < 2e-3 * a.2.last().unwrap(), "time-step sensitivity {dmax}");
}

#[test]
fn layers_in_series_are_exact() {
    // flow along x from a fixed head 10 m on the left to 4 m on the right through three layers of K
    let (nx, ny, l) = (60, 3, 300.0);
    let d = l / nx as f64;
    let ks = [(100.0, 1e-3), (200.0, 1e-5), (300.0, 3e-4)];
    let mut aq = Aquifer::new(nx, ny, d, d);
    for c in 0..nx * ny {
        let x = (c % nx) as f64 * d + 0.5 * d;
        let t = ks.iter().find(|(xe, _)| x < *xe).unwrap().1;
        aq.set_zone(c, t, 1e-4, 0.0);
    }
    aq.p.side = [Side::Value(10.0), Side::Value(4.0), Side::Zero, Side::Zero];
    let r = aq.steady(true);
    // q per metre of width = Δh / Σ(L_i/T_i)
    let qex = 6.0 / (100.0 / 1e-3 + 100.0 / 1e-5 + 100.0 / 3e-4);
    let mut e: f64 = 0.0;
    for i in 0..nx {
        let x = (i as f64 + 0.5) * d;
        let (mut h, mut x0) = (10.0, 0.0);
        for &(xe, t) in &ks {
            let seg = x.min(xe) - x0;
            if seg <= 0.0 {
                break;
            }
            h -= qex * seg / t;
            x0 = xe;
        }
        e = e.max((r.sol.u[ny / 2 * nx + i] - h).abs());
    }
    assert!(e < 1e-9, "head error {e}");
    assert!((r.sol.side_out[0] / (qex * ny as f64 * d) - 1.0).abs() < 1e-9, "inflow {} vs {}", r.sol.side_out[0], qex * ny as f64 * d);
    assert!((r.q[ny / 2 * nx + 30][0] / qex - 1.0).abs() < 1e-9);
}

#[test]
fn recharge_between_rivers_second_order() {
    // a strip between two rivers at 0 m: h = R x (L − x) / (2T), the groundwater mound
    let (l, t, rch) = (1000.0, 2e-3, 1e-8);
    let mut errs = vec![];
    for nx in [25, 50, 100] {
        let d = l / nx as f64;
        let mut aq = Aquifer::new(nx, 2, d, d);
        for c in 0..2 * nx {
            aq.set_zone(c, t, 1e-4, rch);
        }
        aq.p.side = [Side::Value(0.0), Side::Value(0.0), Side::Zero, Side::Zero];
        let r = aq.steady(true);
        let mut e: f64 = 0.0;
        for i in 0..nx {
            let x = (i as f64 + 0.5) * d;
            e = e.max((r.sol.u[i] - rch * x * (l - x) / (2.0 * t)).abs());
        }
        // all the recharge drains to the two rivers
        assert!(((r.sol.side_out[0] + r.sol.side_out[1]) / -(rch * l * 2.0 * d) - 1.0).abs() < 1e-9);
        errs.push(e);
    }
    let p = (errs[1] / errs[2]).log2();
    assert!((p - 2.0).abs() < 0.2, "order {p}: {errs:?}");
}

#[test]
fn barrier_cuts_the_flow() {
    // a wall of inactive cells right across the box: no flow, two separate pieces
    let n = 20;
    let mut aq = Aquifer::new(n, n, 1.0, 1.0);
    for c in 0..n * n {
        aq.set_zone(c, if c % n == 10 { 0.0 } else { 1e-3 }, 1e-4, 0.0);
    }
    aq.p.side = [Side::Value(5.0), Side::Value(1.0), Side::Zero, Side::Zero];
    let r = aq.steady(true);
    assert!(r.sol.ok);
    assert!(r.sol.side_out[0].abs() < 1e-12 && r.sol.side_out[1].abs() < 1e-12);
    assert!(r.sol.u[3].abs() - 5.0 < 1e-9 && (r.sol.u[15] - 1.0).abs() < 1e-9 && r.sol.u[10].is_nan());
    // a gap in the wall lets water through
    aq.set_zone(10 + 5 * n, 1e-3, 1e-4, 0.0);
    let r2 = aq.steady(true);
    assert!(r2.sol.side_out[0] > 0.0 && (r2.sol.side_out[0] + r2.sol.side_out[1]).abs() < 1e-12);
    // a closed basin with no fixed head anywhere is reported, also if only one piece lacks one
    aq.set_zone(10 + 5 * n, 0.0, 1e-4, 0.0);
    aq.p.side = [Side::Value(5.0), Side::Zero, Side::Zero, Side::Zero];
    let r3 = aq.steady(true);
    assert!(!r3.sol.ok && !r3.sol.anchored);
}

