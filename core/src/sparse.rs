//! Compressed sparse rows, incomplete Cholesky IC(0) and preconditioned CG.

#[derive(Clone, Debug)]
pub struct Csr {
    pub n: usize,
    pub ptr: Vec<usize>,
    pub col: Vec<usize>,
    pub val: Vec<f64>,
    /// position of the diagonal entry of each row in `col`/`val`
    pub diag: Vec<usize>,
}

impl Csr {
    /// Build from per-row (column, value) lists. Duplicates are summed. Every row
    /// must contain its diagonal.
    pub fn from_rows(rows: Vec<Vec<(usize, f64)>>) -> Self {
        let n = rows.len();
        let mut ptr = Vec::with_capacity(n + 1);
        ptr.push(0);
        let mut col = Vec::new();
        let mut val = Vec::new();
        let mut diag = vec![usize::MAX; n];
        for (i, mut r) in rows.into_iter().enumerate() {
            r.sort_by_key(|e| e.0);
            let start = col.len();
            for (c, v) in r {
                if col.len() > start && *col.last().unwrap() == c {
                    *val.last_mut().unwrap() += v;
                } else {
                    col.push(c);
                    val.push(v);
                }
            }
            for p in start..col.len() {
                if col[p] == i {
                    diag[i] = p;
                }
            }
            assert!(diag[i] != usize::MAX, "row {i} has no diagonal");
            ptr.push(col.len());
        }
        Csr { n, ptr, col, val, diag }
    }

    pub fn mul(&self, x: &[f64], y: &mut [f64]) {
        for i in 0..self.n {
            let mut s = 0.0;
            for p in self.ptr[i]..self.ptr[i + 1] {
                s += self.val[p] * x[self.col[p]];
            }
            y[i] = s;
        }
    }

    /// Same pattern, values = s*self + diag(d).
    pub fn scaled_plus_diag(&self, s: f64, d: &[f64]) -> Csr {
        let mut a = self.clone();
        for v in a.val.iter_mut() {
            *v *= s;
        }
        for i in 0..a.n {
            a.val[a.diag[i]] += d[i];
        }
        a
    }
}

/// Incomplete Cholesky with zero fill: A ≈ L Lᵀ on the lower pattern of A.
#[derive(Clone, Debug)]
pub struct Ic0 {
    n: usize,
    ptr: Vec<usize>,
    col: Vec<usize>,
    val: Vec<f64>, // row-wise lower triangle, diagonal last in each row
}

impl Ic0 {
    pub fn new(a: &Csr) -> Ic0 {
        let n = a.n;
        let mut ptr = Vec::with_capacity(n + 1);
        ptr.push(0);
        let mut col = Vec::new();
        let mut val = Vec::new();
        for i in 0..n {
            for p in a.ptr[i]..a.ptr[i + 1] {
                if a.col[p] <= i {
                    col.push(a.col[p]);
                    val.push(a.val[p]);
                }
            }
            ptr.push(col.len());
        }
        for i in 0..n {
            let (s, e) = (ptr[i], ptr[i + 1]);
            for p in s..e {
                let k = col[p];
                let (mut ia, mut ib, kend) = (s, ptr[k], ptr[k + 1]);
                let mut dot = 0.0;
                while ia < p && ib < kend {
                    let (ca, cb) = (col[ia], col[ib]);
                    if cb >= k {
                        break;
                    }
                    if ca == cb {
                        dot += val[ia] * val[ib];
                        ia += 1;
                        ib += 1;
                    } else if ca < cb {
                        ia += 1;
                    } else {
                        ib += 1;
                    }
                }
                if k < i {
                    val[p] = (val[p] - dot) / val[kend - 1];
                } else {
                    let d = val[p] - dot;
                    // M-matrices never break down; guard anyway.
                    val[p] = if d > 0.0 { d.sqrt() } else { val[p].abs().sqrt().max(1e-300) };
                }
            }
        }
        Ic0 { n, ptr, col, val }
    }

    /// z = (L Lᵀ)⁻¹ r
    pub fn apply(&self, r: &[f64], z: &mut [f64]) {
        for i in 0..self.n {
            let e = self.ptr[i + 1] - 1;
            let mut s = r[i];
            for p in self.ptr[i]..e {
                s -= self.val[p] * z[self.col[p]];
            }
            z[i] = s / self.val[e];
        }
        for i in (0..self.n).rev() {
            let e = self.ptr[i + 1] - 1;
            z[i] /= self.val[e];
            let zi = z[i];
            for p in self.ptr[i]..e {
                z[self.col[p]] -= self.val[p] * zi;
            }
        }
    }
}

/// A preconditioner M ≈ A: z = M⁻¹ r.
pub trait Precond {
    fn apply(&self, r: &[f64], z: &mut [f64]);
}
impl Precond for Ic0 {
    fn apply(&self, r: &[f64], z: &mut [f64]) {
        Ic0::apply(self, r, z)
    }
}

/// Modified incomplete Cholesky, MIC(0), for symmetric M-matrices such as 5-point
/// Laplacians: like IC(0), but the fill that IC(0) drops is moved onto the diagonal
/// (scaled by `tau`), so M keeps A's row sums. Iterations grow like √n instead of n.
/// Factor: A ≈ (D⁻¹ + L) D (D⁻¹ + Lᵀ) with L the strict lower part of A and D = p².
#[derive(Clone, Debug)]
pub struct Mic0 {
    a: Csr,
    p: Vec<f64>,
}
impl Mic0 {
    pub fn new(a: &Csr, tau: f64, sigma: f64) -> Mic0 {
        let n = a.n;
        let mut p = vec![0.0; n];
        let has = |i: usize, m: usize| (a.ptr[i]..a.ptr[i + 1]).any(|q| a.col[q] == m);
        for i in 0..n {
            let mut aii = 0.0;
            for q in a.ptr[i]..a.ptr[i + 1] {
                if a.col[q] == i {
                    aii = a.val[q];
                }
            }
            let mut e = aii;
            for q in a.ptr[i]..a.ptr[i + 1] {
                let k = a.col[q];
                if k >= i {
                    continue;
                }
                let aik = a.val[q];
                e -= (aik * p[k]).powi(2);
                let mut s = 0.0;
                for t in a.ptr[k]..a.ptr[k + 1] {
                    let m = a.col[t];
                    if m > k && m != i && !has(i, m) {
                        s += a.val[t];
                    }
                }
                e -= tau * aik * s * p[k] * p[k];
            }
            if !(e >= sigma * aii) || e <= 0.0 {
                e = aii.abs().max(1e-300);
            }
            p[i] = 1.0 / e.sqrt();
        }
        Mic0 { a: a.clone(), p }
    }
}
impl Precond for Mic0 {
    fn apply(&self, r: &[f64], z: &mut [f64]) {
        let (a, p) = (&self.a, &self.p);
        for i in 0..a.n {
            let mut s = r[i];
            for q in a.ptr[i]..a.ptr[i + 1] {
                let k = a.col[q];
                if k < i {
                    s -= a.val[q] * p[k] * z[k];
                }
            }
            z[i] = s * p[i];
        }
        for i in (0..a.n).rev() {
            let mut s = z[i];
            for q in a.ptr[i]..a.ptr[i + 1] {
                let m = a.col[q];
                if m > i {
                    s -= a.val[q] * p[i] * z[m];
                }
            }
            z[i] = s * p[i];
        }
    }
}

/// Aggregation multigrid for grid matrices such as the pressure Poisson equation on cells
/// with obstacles. Unknowns are grouped 2×2 by their grid position (only existing cells
/// join a group), the coarse matrix is the Galerkin product Pᵀ A P with piecewise-constant
/// P, so masks, Neumann/Dirichlet sides and pinned cells carry over to every level and
/// each coarse matrix stays symmetric positive definite. Used as a CG preconditioner: one
/// symmetric V-cycle (forward Gauss–Seidel going down, backward coming up, the coarse
/// correction scaled by `omega` since piecewise-constant transfer under-corrects), dense
/// Cholesky on the coarsest level.
pub struct Mg {
    levels: Vec<MgLevel>,
    /// coarsest level: dense Cholesky factor (row-major lower triangle) and size
    chol: Vec<f64>,
    nc: usize,
    pub omega: f64,
    pub sweeps: usize,
}
struct MgLevel {
    a: Csr,
    /// coarse index of each unknown of this level
    agg: Vec<usize>,
}

impl Mg {
    /// `ij`: grid position (column, row) of every unknown of `a`.
    pub fn new(a: &Csr, ij: &[(usize, usize)]) -> Mg {
        let mut levels = vec![];
        let mut a = a.clone();
        let mut ij: Vec<(usize, usize)> = ij.to_vec();
        while a.n > 120 {
            // group by (i/2, j/2)
            let mut map = std::collections::HashMap::new();
            let mut agg = Vec::with_capacity(a.n);
            let mut cij = vec![];
            for &(i, j) in &ij {
                let key = (i / 2, j / 2);
                let next = map.len();
                let id = *map.entry(key).or_insert_with(|| {
                    cij.push(key);
                    next
                });
                agg.push(id);
            }
            let nc = cij.len();
            if nc * 10 > a.n * 9 {
                break; // no longer coarsening (thin strips): stop here
            }
            let mut rows: Vec<Vec<(usize, f64)>> = vec![vec![]; nc];
            for r in 0..a.n {
                for p in a.ptr[r]..a.ptr[r + 1] {
                    rows[agg[r]].push((agg[a.col[p]], a.val[p]));
                }
            }
            for (c, row) in rows.iter_mut().enumerate() {
                row.push((c, 0.0)); // make sure the diagonal exists
            }
            let ac = Csr::from_rows(rows);
            levels.push(MgLevel { a, agg });
            a = ac;
            ij = cij;
        }
        // dense Cholesky of the coarsest matrix
        let n = a.n;
        let mut l = vec![0.0; n * n];
        for r in 0..n {
            for p in a.ptr[r]..a.ptr[r + 1] {
                l[r * n + a.col[p]] = a.val[p];
            }
        }
        for j in 0..n {
            let mut d = l[j * n + j];
            for k in 0..j {
                d -= l[j * n + k] * l[j * n + k];
            }
            let d = d.max(1e-300).sqrt();
            l[j * n + j] = d;
            for i in j + 1..n {
                let mut s = l[i * n + j];
                for k in 0..j {
                    s -= l[i * n + k] * l[j * n + k];
                }
                l[i * n + j] = s / d;
            }
            for i in 0..j {
                l[i * n + j] = 0.0;
            }
        }
        Mg { levels, chol: l, nc: n, omega: 1.6, sweeps: 1 }
    }

    pub fn depth(&self) -> usize {
        self.levels.len() + 1
    }

    fn coarse_solve(&self, b: &[f64], x: &mut [f64]) {
        let (n, l) = (self.nc, &self.chol);
        for i in 0..n {
            let mut s = b[i];
            for k in 0..i {
                s -= l[i * n + k] * x[k];
            }
            x[i] = s / l[i * n + i];
        }
        for i in (0..n).rev() {
            let mut s = x[i];
            for k in i + 1..n {
                s -= l[k * n + i] * x[k];
            }
            x[i] = s / l[i * n + i];
        }
    }

    fn gs(a: &Csr, b: &[f64], x: &mut [f64], forward: bool) {
        let mut sweep = |i: usize| {
            let mut s = b[i];
            for p in a.ptr[i]..a.ptr[i + 1] {
                let c = a.col[p];
                if c != i {
                    s -= a.val[p] * x[c];
                }
            }
            x[i] = s / a.val[a.diag[i]];
        };
        if forward {
            (0..a.n).for_each(&mut sweep);
        } else {
            (0..a.n).rev().for_each(&mut sweep);
        }
    }

    fn vcycle(&self, l: usize, b: &[f64], x: &mut [f64]) {
        if l == self.levels.len() {
            return self.coarse_solve(b, x);
        }
        let lv = &self.levels[l];
        let a = &lv.a;
        x.iter_mut().for_each(|v| *v = 0.0);
        for _ in 0..self.sweeps {
            Mg::gs(a, b, x, true);
        }
        let mut r = vec![0.0; a.n];
        a.mul(x, &mut r);
        let nc = if l + 1 < self.levels.len() { self.levels[l + 1].a.n } else { self.nc };
        let mut rc = vec![0.0; nc];
        for i in 0..a.n {
            rc[lv.agg[i]] += b[i] - r[i];
        }
        let mut xc = vec![0.0; nc];
        self.vcycle(l + 1, &rc, &mut xc);
        for i in 0..a.n {
            x[i] += self.omega * xc[lv.agg[i]];
        }
        for _ in 0..self.sweeps {
            Mg::gs(a, b, x, false);
        }
    }
}
impl Precond for Mg {
    fn apply(&self, r: &[f64], z: &mut [f64]) {
        self.vcycle(0, r, z);
    }
}

fn dot(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

/// Diagonal (Jacobi) preconditioner: enough for well-conditioned systems such as
/// I + s·K (implicit diffusion over one time step), and free to rebuild when s changes.
pub struct Jacobi(pub Vec<f64>);
impl Jacobi {
    pub fn new(a: &Csr) -> Jacobi {
        Jacobi((0..a.n).map(|i| 1.0 / a.val[a.diag[i]]).collect())
    }
}
impl Precond for Jacobi {
    fn apply(&self, r: &[f64], z: &mut [f64]) {
        for i in 0..r.len() {
            z[i] = r[i] * self.0[i];
        }
    }
}

/// Preconditioned conjugate gradients. `x` holds the initial guess and the result.
/// Stops when ‖r‖₂ ≤ rtol·‖b‖₂. Returns (iterations, final relative residual).
pub fn pcg<P: Precond>(a: &Csr, m: &P, b: &[f64], x: &mut [f64], rtol: f64, max_it: usize) -> (usize, f64) {
    let n = a.n;
    let bn = dot(b, b).sqrt();
    if bn == 0.0 {
        x.iter_mut().for_each(|v| *v = 0.0);
        return (0, 0.0);
    }
    let mut r = vec![0.0; n];
    a.mul(x, &mut r);
    for i in 0..n {
        r[i] = b[i] - r[i];
    }
    let mut rn = dot(&r, &r).sqrt();
    if rn <= rtol * bn {
        return (0, rn / bn);
    }
    let mut z = vec![0.0; n];
    m.apply(&r, &mut z);
    let mut p = z.clone();
    let mut q = vec![0.0; n];
    let mut rz = dot(&r, &z);
    let mut it = 0;
    while it < max_it {
        it += 1;
        a.mul(&p, &mut q);
        let pq = dot(&p, &q);
        // breakdown (an underflowed or exhausted search direction): x is as good as it gets
        if !(pq > 0.0 && pq.is_finite() && rz.is_finite()) {
            break;
        }
        let alpha = rz / pq;
        for i in 0..n {
            x[i] += alpha * p[i];
            r[i] -= alpha * q[i];
        }
        rn = dot(&r, &r).sqrt();
        if rn <= rtol * bn {
            break;
        }
        m.apply(&r, &mut z);
        let rz2 = dot(&r, &z);
        if !(rz2 > 0.0 && rz2.is_finite()) {
            break;
        }
        let beta = rz2 / rz;
        rz = rz2;
        for i in 0..n {
            p[i] = z[i] + beta * p[i];
        }
    }
    (it, rn / bn)
}

/// Incomplete LU with zero fill, ILU(0), for a general (nonsymmetric) matrix with the sparsity
/// of `a`: L unit lower and U upper share the CSR layout.
pub struct Ilu0 {
    lu: Csr,
}

impl Ilu0 {
    pub fn new(a: &Csr) -> Ilu0 {
        let mut lu = a.clone();
        let n = lu.n;
        let mut pos = vec![usize::MAX; n]; // column -> position in the current row
        for i in 0..n {
            let (s, e) = (lu.ptr[i], lu.ptr[i + 1]);
            for p in s..e {
                pos[lu.col[p]] = p;
            }
            for p in s..e {
                let k = lu.col[p];
                if k >= i {
                    break; // columns are sorted
                }
                let dk = lu.val[lu.diag[k]];
                let lik = if dk != 0.0 { lu.val[p] / dk } else { 0.0 };
                lu.val[p] = lik;
                for q in lu.diag[k] + 1..lu.ptr[k + 1] {
                    let j = lu.col[q];
                    let pj = pos[j];
                    if pj != usize::MAX {
                        lu.val[pj] -= lik * lu.val[q];
                    }
                }
            }
            for p in s..e {
                pos[lu.col[p]] = usize::MAX;
            }
            if lu.val[lu.diag[i]] == 0.0 {
                lu.val[lu.diag[i]] = 1e-300;
            }
        }
        Ilu0 { lu }
    }
}

impl Precond for Ilu0 {
    fn apply(&self, r: &[f64], z: &mut [f64]) {
        let a = &self.lu;
        let n = a.n;
        for i in 0..n {
            let mut s = r[i];
            for p in a.ptr[i]..a.diag[i] {
                s -= a.val[p] * z[a.col[p]];
            }
            z[i] = s;
        }
        for i in (0..n).rev() {
            let mut s = z[i];
            for p in a.diag[i] + 1..a.ptr[i + 1] {
                s -= a.val[p] * z[a.col[p]];
            }
            z[i] = s / a.val[a.diag[i]];
        }
    }
}

/// Right-preconditioned BiCGSTAB for a general matrix: solves A x = b, x holds the initial guess.
/// Stops at ‖b − A x‖ ≤ rtol·‖b‖ (or breakdown). Returns (iterations, relative residual).
pub fn bicgstab<P: Precond>(a: &Csr, m: &P, b: &[f64], x: &mut [f64], rtol: f64, max_it: usize) -> (usize, f64) {
    let n = a.n;
    let bn = dot(b, b).sqrt();
    if bn == 0.0 {
        x.iter_mut().for_each(|v| *v = 0.0);
        return (0, 0.0);
    }
    let mut r = vec![0.0; n];
    a.mul(x, &mut r);
    for i in 0..n {
        r[i] = b[i] - r[i];
    }
    let r0 = r.clone();
    let (mut rho, mut alpha, mut omega) = (1.0, 1.0, 1.0);
    let (mut v, mut p) = (vec![0.0; n], vec![0.0; n]);
    let (mut ph, mut sh, mut t) = (vec![0.0; n], vec![0.0; n], vec![0.0; n]);
    let mut rn = dot(&r, &r).sqrt();
    let mut it = 0;
    while rn > rtol * bn && it < max_it {
        it += 1;
        let rho1 = dot(&r0, &r);
        if rho1 == 0.0 || !rho1.is_finite() {
            break;
        }
        let beta = (rho1 / rho) * (alpha / omega);
        rho = rho1;
        for i in 0..n {
            p[i] = r[i] + beta * (p[i] - omega * v[i]);
        }
        m.apply(&p, &mut ph);
        a.mul(&ph, &mut v);
        let r0v = dot(&r0, &v);
        if r0v == 0.0 || !r0v.is_finite() {
            break;
        }
        alpha = rho / r0v;
        let mut s = r.clone();
        for i in 0..n {
            s[i] -= alpha * v[i];
        }
        let sn = dot(&s, &s).sqrt();
        if sn <= rtol * bn {
            for i in 0..n {
                x[i] += alpha * ph[i];
            }
            rn = sn;
            break;
        }
        m.apply(&s, &mut sh);
        a.mul(&sh, &mut t);
        let tt = dot(&t, &t);
        omega = if tt > 0.0 { dot(&t, &s) / tt } else { 0.0 };
        for i in 0..n {
            x[i] += alpha * ph[i] + omega * sh[i];
            r[i] = s[i] - omega * t[i];
        }
        rn = dot(&r, &r).sqrt();
        if omega == 0.0 {
            break;
        }
    }
    (it, rn / bn)
}
