//! Forces of the fluid on obstacles (`Flow::body_force`): drag and lift.
//! Exact checks first (the force is the momentum the scheme hands to the obstacle, so these
//! hold to the solver tolerance), then the Schäfer & Turek (1996) cylinder benchmarks
//! "Benchmark computations of laminar flow around a cylinder": 2D-1 (Re 20, steady) and
//! 2D-2 (Re 100, periodic shedding), whose reference ranges are the spread of the best
//! solutions submitted to the benchmark:
//!   2D-1: c_D 5.57 … 5.59, c_L 0.0104 … 0.0110;
//!   2D-2: c_D,max 3.22 … 3.24, c_L,max 0.99 … 1.01, St 0.295 … 0.305,
//! with c = 2F/(ρ Ū² D), Ū the mean inflow speed (2/3 of the peak).
//! Obstacles are staircases of cells, so forces converge at first order or a little better;
//! the checks are grid studies converging towards the benchmark (drag within 0.5% on 20–40 cells
//! per diameter; the lift is far more sensitive to the outline).
use worldsim_core::fluid::{Flow, Side, XM, XP, YM, YP};

fn sides(l: Side, r: Side, b: Side, t: Side) -> [Side; 4] {
    let mut s = [Side::Wall; 4];
    s[XM] = l;
    s[XP] = r;
    s[YM] = b;
    s[YP] = t;
    s
}

/// Plane Poiseuille flow driven by a force G per unit mass along a channel periodic in x,
/// whose lower wall is a strip of obstacle cells: once steady, the strip carries exactly half
/// the driving force, the wall shear stress τ = G·h/2 (per unit density) over the length.
#[test]
fn wall_shear_on_an_obstacle_strip_is_exact() {
    let (nx, ny, m) = (6, 24, 4); // 4 solid rows at the bottom, 20 fluid rows
    let (d, nu, g) = (1.0 / 20.0, 1.0, 8.0);
    let mut solid = vec![false; nx * ny];
    solid[..m * nx].iter_mut().for_each(|s| *s = true);
    let mut f = Flow::new(nx, ny, d, d);
    f.configure(solid, sides(Side::Periodic, Side::Periodic, Side::Wall, Side::Wall), nu, false);
    f.force = [g, 0.0];
    f.run_to_steady(1e-12, 50.0);
    let h = (ny - m) as f64 * d;
    let fx = f.body_force(None);
    let exact = g * h / 2.0 * nx as f64 * d;
    println!("strip: Fx {:.12} vs exact {exact:.12}, Fy {:.2e}", fx[0], fx[1]);
    assert!((fx[0] - exact).abs() < 1e-9 * exact, "{fx:?} vs {exact}");
    assert!(fx[1].abs() < 1e-9 * exact, "{fx:?}");
}

/// Fluid at rest in a closed box under a uniform force: the pressure is hydrostatic and a
/// body feels Archimedes' force, −force × its area (the staircase's area), exactly; with the
/// force along a periodic direction (a mean pressure drop) it is +force × area instead.
#[test]
fn a_body_at_rest_feels_archimedes_force() {
    let (n, d) = (40, 1.0 / 40.0);
    let mut solid = vec![false; n * n];
    let mut cells = 0;
    for j in 0..n {
        for i in 0..n {
            let (x, y) = ((i as f64 + 0.5) * d, (j as f64 + 0.5) * d);
            if (x - 0.45).hypot(y - 0.55) < 0.2 {
                solid[j * n + i] = true;
                cells += 1;
            }
        }
    }
    let a = cells as f64 * d * d;
    for (gx, gy) in [(0.0, -9.81), (3.0, 0.0), (1.5, -2.0)] {
        let mut f = Flow::new(n, n, d, d);
        f.configure(solid.clone(), [Side::Wall; 4], 1e-3, false);
        f.force = [gx, gy];
        f.advance_to(0.05, 100_000);
        let fc = f.body_force(None);
        println!("closed box, force ({gx}, {gy}): F = ({:.10}, {:.10}), −force·A = ({:.10}, {:.10}), |u| {:.1e}", fc[0], fc[1], -gx * a, -gy * a, f.max_speed());
        assert!((fc[0] + gx * a).abs() < 1e-8 && (fc[1] + gy * a).abs() < 1e-8, "{fc:?}");
    }
}

/// The force along a periodic channel stands for a mean pressure drop. Steady, the momentum
/// balance closes: the body, the strip under it and the top wall together take up the force
/// on every velocity face of the fluid (the scheme applies it there) plus the mean pressure's
/// push on the body's area (G × area, downstream, as Archimedes' force for gravity), to round-off.
#[test]
fn periodic_channel_with_a_block_balances_its_momentum() {
    let (nx, ny, d, nu, g) = (40, 20, 1.0 / 20.0, 0.5, 2.0);
    let mut solid = vec![false; nx * ny];
    // a block in the middle and a strip at the bottom acting as the lower wall
    let mut blk = vec![false; nx * ny];
    for j in 0..ny {
        for i in 0..nx {
            if j < 2 {
                solid[j * nx + i] = true;
            }
            if (16..24).contains(&i) && (8..13).contains(&j) {
                solid[j * nx + i] = true;
                blk[j * nx + i] = true;
            }
        }
    }
    let mut f = Flow::new(nx, ny, d, d);
    f.configure(solid.clone(), sides(Side::Periodic, Side::Periodic, Side::Wall, Side::Wall), nu, false);
    f.force = [g, 0.0];
    f.run_to_steady(1e-11, 100.0);
    let strip: Vec<bool> = solid.iter().zip(&blk).map(|(s, b)| *s && !b).collect();
    let (fb, fs) = (f.body_force(Some(&blk)), f.body_force(Some(&strip)));
    let all = f.body_force(None);
    // the top wall's shear, from the mirrored ghost: ν (u − (−u)) / d per face
    let top: f64 = (0..nx).map(|i| 2.0 * nu * f.u_face(i, ny - 1) / d * d).sum();
    // u faces between two fluid cells (periodic: face 0 joins cell nx − 1 and cell 0)
    let faces = (0..ny).map(|j| (0..nx).filter(|&i| !solid[j * nx + i] && !solid[j * nx + (i + nx - 1) % nx]).count()).sum::<usize>();
    let blk_area = blk.iter().filter(|s| **s).count() as f64 * d * d;
    let drive = g * (faces as f64 * d * d + blk_area);
    println!("block {:?}, strip {:?}, top wall {top:.10}, sum {:.10} vs G·(fluid faces + block area) {drive:.10}", fb, fs, fb[0] + fs[0] + top);
    assert!((all[0] - fb[0] - fs[0]).abs() < 1e-12 && (all[1] - fb[1] - fs[1]).abs() < 1e-12);
    // exact (to round-off) with advection too: both faces of an interface build the same MUSCL
    // stencil, buried values taking the ghost of the face next to them (`Flow::far`), so every
    // flux between two active faces leaves one exactly as it enters the other (it was 4.7e-6
    // when each face mirrored its own value into the obstacle)
    assert!((fb[0] + fs[0] + top - drive).abs() < 1e-9 * drive, "momentum balance");
    assert!(fb[0] > 0.0);
}

/// Schäfer–Turek channel: 2.2 × 0.41, cylinder D = 0.1 at (0.2, 0.2), developed inflow of mean
/// speed `um`, ν = 1e-3, `k` cells per diameter.
pub fn turek(k: usize, um: f64) -> Flow {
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
    f.configure(solid, sides(Side::Inflow(um), Side::Outflow, Side::Wall, Side::Wall), nu, false);
    f
}

/// 2D-1 (Re 20): (c_D, c_L) once steady.
pub fn turek_steady(k: usize) -> (f64, f64) {
    let mut f = turek(k, 0.2);
    let q = 2.0 / (0.2 * 0.2 * 0.1);
    let (mut last, mut t) = (f64::NAN, 0.0);
    loop {
        t += 1.0;
        assert_eq!(f.advance_to(t, 10_000_000), 1);
        let c = f.body_force(None);
        if (c[0] * q - last).abs() < 1e-7 * last.abs() || t >= 60.0 {
            println!("Schäfer–Turek 2D-1, {k} cells/D: c_D {:.5}, c_L {:.5} (t = {t} s, {} steps)", c[0] * q, c[1] * q, f.steps);
            return (c[0] * q, c[1] * q);
        }
        last = c[0] * q;
    }
}

/// Values on N/2, N, 2N: (order, zero-cell limit, GCI band on N), as in grid_estimate.rs.
fn gci(f3: f64, f2: f64, f1: f64) -> Option<(f64, f64, f64)> {
    let (e32, e21) = (f3 - f2, f2 - f1);
    let r = e21 / e32;
    if !(r > 0.0) {
        return None;
    }
    let p = (1.0 / r).ln() / 2f64.ln();
    let ext = f1 - e21 / (2f64.powf(p) - 1.0);
    Some((p, ext, 1.25 * e21.abs() * 2f64.powf(p) / (2f64.powf(p) - 1.0)))
}

/// 2D-1 on 5, 10 and 20 cells per diameter (~2.5 min): 5.833 / 5.665 / 5.608. The GCI band of
/// the 10-cell grid (±0.108) covers its error, and 20 cells are within 0.6% of the benchmark.
/// On 40 cells (`examples/forcebench.rs`, 30 min) c_D = 5.6033 and c_L = 0.0116: the drag levels
/// off 0.4% above the benchmark's centre (0.24% above the range), a staircase outline's bias at
/// these sizes, so the 5/10/20 extrapolation (5.579, inside the range) is partly luck.
#[test]
fn turek_2d1_drag_converges_to_the_benchmark() {
    let c: Vec<(f64, f64)> = [5, 10, 20].iter().map(|&k| turek_steady(k)).collect();
    let (p, ext, band) = gci(c[0].0, c[1].0, c[2].0).expect("monotone");
    println!("2D-1 c_D: order {p:.2}, limit {ext:.4}, band ±{band:.3} on 10 cells/D");
    assert!(p > 1.0 && (ext - 5.58).abs() < 0.01 * 5.58, "order {p}, limit {ext}");
    assert!(band >= (c[1].0 - 5.58).abs(), "band {band} does not cover the error of the 10-cell grid");
    assert!((c[2].0 - 5.58).abs() < 0.006 * 5.58, "c_D {} on 20 cells", c[2].0);
    // the lift is tiny here (0.0106, 0.2% of the drag) and set by the cylinder sitting 0.01 below
    // the middle: on 20 cells per diameter it has the benchmark's sign and size
    assert!((0.008..0.016).contains(&c[2].1), "c_L {}", c[2].1);
}

/// 2D-2 (Re 100): peak drag and lift over t = 6 … 10 s (≈ 12 shedding periods after start-up).
pub fn turek_periodic(k: usize) -> (f64, f64, f64) {
    let mut f = turek(k, 1.0);
    let q = 2.0 / (1.0 * 1.0 * 0.1);
    let (mut cd, mut cl, mut t) = (f64::MIN, f64::MIN, 0.0);
    let (mut ups, mut prev) = (vec![], 0.0);
    while t < 10.0 - 1e-9 {
        t += 0.002;
        assert_eq!(f.advance_to(t, 10_000_000), 1);
        let c = f.body_force(None);
        let (d, l) = (c[0] * q, c[1] * q);
        if t > 6.0 {
            cd = cd.max(d);
            cl = cl.max(l);
            if prev < 0.0 && l >= 0.0 {
                ups.push(t - 0.002 * l / (l - prev));
            }
        }
        prev = l;
    }
    let st = (ups.len() - 1) as f64 / (ups[ups.len() - 1] - ups[0]) * 0.1;
    println!("Schäfer–Turek 2D-2, {k} cells/D: c_D,max {cd:.4}, c_L,max {cl:.4}, St (lift) {st:.4}");
    (cd, cl, st)
}

/// 2D-2 grid study on 10 and 20 cells per diameter (~25 min):
/// `cargo test --release --test forces -- --ignored --nocapture`.
/// Result 2026-12-24 (with 5 cells: 3.856 / 0.649 / 0.2741): c_D,max 3.404 / 3.204 (0.5% below
/// 3.22 … 3.24 on 20 cells), c_L,max 0.744 / 0.879 (still 12% low and rising), St 0.2992 / 0.3036.
/// The drag converges onto the benchmark; the lift needs a smoother outline than a staircase.
#[test]
#[ignore]
fn turek_2d2_peak_drag_and_lift() {
    let (a, b) = (turek_periodic(10), turek_periodic(20));
    assert!((b.0 - 3.23).abs() < 0.01 * 3.23 + 0.01, "c_D,max {}", b.0);
    assert!(b.1 > a.1 && b.1 > 0.85 && b.1 < 1.01, "c_L,max {} → {}", a.1, b.1);
    assert!((0.295..=0.305).contains(&b.2), "St {}", b.2);
}

// ------------------------------------------------------------ smooth outlines (cut cells)

/// Signed distance to the Schäfer–Turek cylinder at the cell corners of the k-cells-per-D grid.
fn turek_phi(f: &Flow) -> Vec<f64> {
    (0..(f.nx + 1) * (f.ny + 1)).map(|q| ((q % (f.nx + 1)) as f64 * f.dx - 0.2).hypot((q / (f.nx + 1)) as f64 * f.dy - 0.2) - 0.05).collect()
}

/// The Schäfer–Turek channel with the cylinder's smooth outline (`Flow::set_outline`).
pub fn turek_outline(k: usize, um: f64) -> (Flow, Vec<f64>) {
    let mut f = turek(k, um);
    let phi = turek_phi(&f);
    f.set_outline(phi.clone());
    let (s, sd, nu) = (f.solid.clone(), f.side, f.nu);
    f.configure(s, sd, nu, false);
    (f, phi)
}

/// The ring force (`outline_force`) on a staircase is the momentum the fluid loses to the body: in
/// the periodic channel with a block it equals `body_force` to round-off. (It was 0.11% off while
/// the ring's outer edge, 0.9 × the gap to the walls, still gave the faces next to a wall some
/// weight, and so counted part of the wall's shear.)
#[test]
fn the_ring_force_closes_the_momentum_balance() {
    let (nx, ny, d, nu, g) = (40, 20, 1.0 / 20.0, 0.5, 2.0);
    let (mut solid, mut blk) = (vec![false; nx * ny], vec![false; nx * ny]);
    for j in 0..ny {
        for i in 0..nx {
            if (16..24).contains(&i) && (8..13).contains(&j) {
                solid[j * nx + i] = true;
                blk[j * nx + i] = true;
            }
        }
    }
    // a signed distance to the block (on cell faces)
    let sd = |x: f64, y: f64| {
        let (qx, qy) = ((x - 1.0).abs() - 0.2, (y - 0.525).abs() - 0.125);
        qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0)
    };
    let phib: Vec<f64> = (0..(nx + 1) * (ny + 1)).map(|q| sd((q % (nx + 1)) as f64 * d, (q / (nx + 1)) as f64 * d)).collect();
    let mut f = Flow::new(nx, ny, d, d);
    f.configure(solid, sides(Side::Periodic, Side::Periodic, Side::Wall, Side::Wall), nu, false);
    f.force = [g, 0.0];
    f.run_to_steady(1e-11, 100.0);
    let (fb, fr) = (f.body_force(Some(&blk)), f.outline_force(&phib));
    println!("block: body_force {fb:?}, ring {fr:?}");
    assert!((fr[0] - fb[0]).abs() < 1e-9 * fb[0] && (fr[1] - fb[1]).abs() < 1e-9 * fb[0], "{fr:?} vs {fb:?}");
}

/// A circle at rest in a closed box under a uniform force, smooth outline: Archimedes' force on the
/// circle's true area πR² (0.5%: the area is sampled 8 × 8 per cut cell).
#[test]
fn an_outlined_body_at_rest_feels_archimedes_force() {
    let (n, d, r) = (64, 1.0 / 64.0, 0.2);
    let sdc = |x: f64, y: f64| (x - 0.47).hypot(y - 0.52) - r;
    let solid: Vec<bool> = (0..n * n).map(|c| sdc((c % n) as f64 * d + 0.5 * d, (c / n) as f64 * d + 0.5 * d) < 0.0).collect();
    let phi: Vec<f64> = (0..(n + 1) * (n + 1)).map(|q| sdc((q % (n + 1)) as f64 * d, (q / (n + 1)) as f64 * d)).collect();
    let mut f = Flow::new(n, n, d, d);
    f.set_outline(phi.clone());
    f.configure(solid, [Side::Wall; 4], 1e-3, false);
    f.force = [1.5, -2.0];
    f.advance_to(0.05, 100_000);
    let fr = f.outline_force(&phi);
    let a = std::f64::consts::PI * r * r;
    println!("outline at rest: F = {fr:?} vs −force·πR² = ({}, {}), |u| {:.1e}", -1.5 * a, 2.0 * a, f.max_speed());
    assert!((fr[0] + 1.5 * a).abs() < 5e-3 * 1.5 * a && (fr[1] - 2.0 * a).abs() < 5e-3 * 2.0 * a, "{fr:?}");
    assert!(f.max_speed() < 1e-9);
}

/// 2D-1 with the smooth outline on k cells per diameter: (c_D, c_L) from the ring force once steady.
pub fn turek_outline_steady(k: usize) -> (f64, f64) {
    let (mut f, phi) = turek_outline(k, 0.2);
    let q = 2.0 / (0.2 * 0.2 * 0.1);
    let (mut last, mut t) = (f64::NAN, 0.0);
    loop {
        t += 1.0;
        assert_eq!(f.advance_to(t, 10_000_000), 1);
        let c = f.outline_force(&phi);
        if (c[0] * q - last).abs() < 1e-7 * last.abs() || t >= 60.0 {
            println!("Schäfer–Turek 2D-1, outline, {k} cells/D: c_D {:.5}, c_L {:.5} (t = {t} s)", c[0] * q, c[1] * q);
            return (c[0] * q, c[1] * q);
        }
        last = c[0] * q;
    }
}

/// 2D-1 with the smooth outline on 20 cells per diameter (~4 min): drag within 0.6% of the
/// benchmark (5.576, inside 5.57–5.59), lift within 2% of its range 0.0104–0.0110 (0.01031 on 20
/// cells, rising to 0.01052 on 40, inside; the staircase's 0.0120 is 15% high on 20 cells).
/// Grid study (examples/forcebench.rs): see the readme's "Smooth outlines" section.
#[test]
fn turek_2d1_with_a_smooth_outline() {
    let (cd, cl) = turek_outline_steady(20);
    assert!((cd - 5.58).abs() < 0.006 * 5.58, "c_D {cd}");
    assert!((0.0102..=0.0110).contains(&cl), "c_L {cl}");
}
