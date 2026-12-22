//! Step-1 spike: convergence orders (space, time, adaptive) and native timing.
//! Run: cargo run --release --bin spike  (prints Markdown)

use std::time::Instant;
use worldsim_core::{bench, cases, cases::Case, Method};

fn order(e0: f64, e1: f64, r: f64) -> String {
    if e0 > 0.0 && e1 > 0.0 {
        format!("{:.2}", (e0 / e1).ln() / r.ln())
    } else {
        "-".into()
    }
}

fn spatial(title: &str, make: &dyn Fn(usize) -> Case, ns: &[usize], tol: f64) {
    println!("\n### Space: {title}\n");
    println!("| N | max error | order | RMS error | order | steps | time ms |");
    println!("|---|---|---|---|---|---|---|");
    let mut prev: Option<(f64, f64)> = None;
    for &n in ns {
        let c = make(n);
        let t0 = Instant::now();
        let r = c.run_adaptive(Method::Sdirk3, tol);
        let ms = t0.elapsed().as_secs_f64() * 1e3;
        let (om, or) = match prev {
            Some((m, s)) => (order(m, r.max_err, 2.0), order(s, r.rms_err, 2.0)),
            None => ("".into(), "".into()),
        };
        println!(
            "| {n} | {:.3e} | {om} | {:.3e} | {or} | {} | {ms:.1} |",
            r.max_err, r.rms_err, r.stats.steps
        );
        prev = Some((r.max_err, r.rms_err));
    }
}

fn main() {
    println!("# WorldSim spike results (native, f64)\n");
    println!("All cases dimensionless (k = ρc = 1, unit length): t is the Fourier number.");
    println!("Spatial tables use SDIRK3 adaptive at a tight tolerance so time error is negligible.");

    spatial("1D slab, fixed faces, Fo=0.1", &cases::slab_dirichlet, &[10, 20, 40, 80, 160, 320], 1e-10);
    spatial("Semi-infinite solid (erf), Fo=0.01", &cases::semi_infinite, &[20, 40, 80, 160, 320, 640], 1e-10);
    spatial("Plane wall, convection Bi=1, Fo=0.2", &|n| cases::wall_convective(n, 1.0), &[10, 20, 40, 80, 160, 320], 1e-10);
    spatial("Plane wall, convection Bi=10, Fo=0.2", &|n| cases::wall_convective(n, 10.0), &[10, 20, 40, 80, 160, 320], 1e-10);
    spatial("2D plate, fixed edges, Fo=0.05", &cases::plate, &[10, 20, 40, 80, 160], 1e-8);
    spatial("2D steady, sine edge", &cases::steady_sine, &[10, 20, 40, 80, 160, 320], 0.0);

    // ---- temporal orders: same grid, compare with a very fine reference ----
    println!("\n### Time: fixed steps, 1D slab sine initial, N=200, Fo=0.1\n");
    println!("Error vs a reference of the same semi-discrete system (SDIRK3, 20000 steps).\n");
    let c = cases::slab_sine(200);
    let reference = c.run_fixed(Method::Sdirk3, 20000).y;
    println!("| steps | BE error | order | BDF2 error | order | SDIRK2 error | order | SDIRK3 error | order |");
    println!("|---|---|---|---|---|---|---|---|---|");
    let methods = [Method::BackwardEuler, Method::Bdf2, Method::Sdirk2, Method::Sdirk3];
    let mut prev = [0.0f64; 4];
    for (row, steps) in [5usize, 10, 20, 40, 80, 160, 320].iter().enumerate() {
        let mut line = format!("| {steps} |");
        for (k, m) in methods.iter().enumerate() {
            let e = cases::max_diff(&c.run_fixed(*m, *steps).y, &reference);
            let o = if row > 0 { order(prev[k], e, 2.0) } else { String::new() };
            line += &format!(" {e:.3e} | {o} |");
            prev[k] = e;
        }
        println!("{line}");
    }

    // ---- adaptive: does the error follow the tolerance? ----
    println!("\n### Adaptive steps: 2D plate N=64 (discontinuous start), Fo=0.05\n");
    println!("Error vs a reference of the same grid (SDIRK3, tol 1e-12), and vs the analytic solution.\n");
    let c = cases::plate(64);
    let reference = c.run_adaptive(Method::Sdirk3, 1e-12).y;
    println!("| method | tol | steps | rejected | CG iters | time error | total error vs analytic | ms |");
    println!("|---|---|---|---|---|---|---|---|");
    for m in [Method::Sdirk2, Method::Sdirk3] {
        for tol in [1e-2, 1e-3, 1e-4, 1e-5, 1e-6, 1e-7, 1e-8] {
            let t0 = Instant::now();
            let r = c.run_adaptive(m, tol);
            let ms = t0.elapsed().as_secs_f64() * 1e3;
            println!(
                "| {m:?} | {tol:.0e} | {} | {} | {} | {:.2e} | {:.2e} | {ms:.1} |",
                r.stats.steps,
                r.stats.rejected,
                r.stats.cg_iters,
                cases::max_diff(&r.y, &reference),
                r.max_err
            );
        }
    }

    // ---- timing ----
    println!("\n### Timing (native)\n");
    println!("| workload | ms | steps | CG iters | checksum |");
    println!("|---|---|---|---|---|");
    for &(n, tol) in &[(128usize, 1e-6), (256, 1e-6)] {
        let t0 = Instant::now();
        let (sum, st) = bench::plate_adaptive(n, tol);
        let ms = t0.elapsed().as_secs_f64() * 1e3;
        println!("| plate {n}² SDIRK3 adaptive tol {tol:.0e} | {ms:.1} | {} | {} | {sum:.6} |", st.steps, st.cg_iters);
    }
    for &(n, steps) in &[(256usize, 100usize)] {
        let t0 = Instant::now();
        let (sum, st) = bench::plate_fixed(n, steps);
        let ms = t0.elapsed().as_secs_f64() * 1e3;
        println!("| plate {n}² BE {steps} fixed steps | {ms:.1} | {} | {} | {sum:.6} |", st.steps, st.cg_iters);
    }
}
