//! Wall-clock comparison of explicit and implicit diffusion on the heated box (de Vahl Davis).
//! cargo run --release --example cavitybench -- <n> <Ra> <t_end>
use std::time::Instant;
use worldsim_core::fluid::{Flow, Side, XM};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    let n: usize = a.get(1).map_or(48, |s| s.parse().unwrap());
    let ra: f64 = a.get(2).map_or(1e4, |s| s.parse().unwrap());
    let t_end: f64 = a.get(3).map_or(0.3, |s| s.parse().unwrap());
    for imp in [false, true] {
        let h = 1.0 / n as f64;
        let mut f = Flow::new(n, n, h, h);
        f.implicit = imp;
        f.configure(vec![false; n * n], [Side::Wall; 4], 0.71, false);
        f.set_heat(true, 1.0, [0.5, -0.5, f64::NAN, f64::NAN], &vec![0.0; n * n], 0.0, false);
        f.set_buoyancy(1.0, 0.71 * ra, 0.0);
        let t0 = Instant::now();
        f.advance_to(t_end, 10_000_000);
        println!(
            "{}: Nu {:.5}, {} steps, {:.2} s, pressure CG {:.1}/solve, diffusion CG {:.1}/step",
            if imp { "implicit" } else { "explicit" },
            f.side_heat(XM),
            f.steps,
            t0.elapsed().as_secs_f64(),
            f.cg_iters as f64 / f.solves as f64,
            f.diff_iters as f64 / f.steps as f64
        );
    }
}
