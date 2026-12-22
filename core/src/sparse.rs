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

fn dot(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

/// Preconditioned conjugate gradients. `x` holds the initial guess and the result.
/// Stops when ‖r‖₂ ≤ rtol·‖b‖₂. Returns (iterations, final relative residual).
pub fn pcg(a: &Csr, m: &Ic0, b: &[f64], x: &mut [f64], rtol: f64, max_it: usize) -> (usize, f64) {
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
        let alpha = rz / dot(&p, &q);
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
        let beta = rz2 / rz;
        rz = rz2;
        for i in 0..n {
            p[i] = z[i] + beta * p[i];
        }
    }
    (it, rn / bn)
}
