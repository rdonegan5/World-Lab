//! Multigrid preconditioner for the pressure equation: same solutions as MIC(0)-PCG, and
//! iteration counts that stay nearly flat as the grid is refined.
use worldsim_core::sparse::{pcg, Csr, Mg, Mic0};

/// −∇² on the cells of an n×m grid minus a round hole: Neumann on the walls and the hole;
/// Dirichlet (p = 0 half a cell outside) on the right side when `open`, else one cell pinned.
fn poisson(n: usize, m: usize, open: bool) -> (Csr, Vec<(usize, usize)>) {
    let inside = |i: usize, j: usize| {
        let (x, y) = ((i as f64 + 0.5) / m as f64 - 0.3, (j as f64 + 0.5) / m as f64 - 0.5);
        x * x + y * y > 0.1 * 0.1
    };
    let mut id = vec![usize::MAX; n * m];
    let mut ij = vec![];
    for j in 0..m {
        for i in 0..n {
            if inside(i, j) {
                id[j * n + i] = ij.len();
                ij.push((i, j));
            }
        }
    }
    let mut rows = vec![];
    for (r, &(i, j)) in ij.iter().enumerate() {
        let mut e = vec![];
        let mut d = 0.0;
        for (di, dj) in [(-1isize, 0isize), (1, 0), (0, -1), (0, 1)] {
            let (a, b) = (i as isize + di, j as isize + dj);
            if a >= 0 && b >= 0 && (a as usize) < n && (b as usize) < m && id[b as usize * n + a as usize] != usize::MAX {
                d += 1.0;
                e.push((id[b as usize * n + a as usize], -1.0));
            } else if open && a as usize == n {
                d += 2.0;
            }
        }
        if !open && r == 0 {
            d += 1.0;
        }
        e.push((r, d));
        rows.push(e);
    }
    (Csr::from_rows(rows), ij)
}

fn solve_both(n: usize, m: usize, open: bool) -> (usize, usize, f64) {
    let (a, ij) = poisson(n, m, open);
    // a right-hand side with zero sum (as for the closed pressure problem)
    let mut b: Vec<f64> = ij.iter().map(|&(i, j)| ((i * 7 + j * 13) % 17) as f64 - 8.0).collect();
    let mean = b.iter().sum::<f64>() / b.len() as f64;
    b.iter_mut().for_each(|v| *v -= mean);
    let mic = Mic0::new(&a, 0.97, 0.25);
    let mg = Mg::new(&a, &ij);
    let (mut x1, mut x2) = (vec![0.0; a.n], vec![0.0; a.n]);
    let (i1, _) = pcg(&a, &mic, &b, &mut x1, 1e-10, 10_000);
    let (i2, _) = pcg(&a, &mg, &b, &mut x2, 1e-10, 10_000);
    let scale = x1.iter().fold(0.0f64, |s, v| s.max(v.abs()));
    let diff = x1.iter().zip(&x2).fold(0.0f64, |s, (p, q)| s.max((p - q).abs())) / scale;
    println!("{n}×{m} {}: MIC(0) {i1} iterations, multigrid {i2} ({} levels), difference {diff:.1e}", if open { "open" } else { "closed" }, mg.depth());
    (i1, i2, diff)
}

#[test]
fn multigrid_matches_mic0_with_fewer_iterations() {
    let mut last = 0;
    for (n, m) in [(64, 32), (128, 64), (256, 128)] {
        for open in [true, false] {
            let (i1, i2, diff) = solve_both(n, m, open);
            assert!(diff < 1e-7, "{diff}");
            assert!(i2 < i1, "{i2} vs {i1}");
            if open {
                last = i2;
            }
        }
    }
    assert!(last < 30, "multigrid iterations should stay low on 256×128: {last}");
}
