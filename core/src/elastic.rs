//! 2D linear elasticity (plane stress or plane strain) on the cell grid.
//!
//! Each body cell is a rectangular bilinear element (Q1) enriched with Wilson–Taylor
//! incompatible modes (QM6), statically condensed. For rectangles this passes the
//! patch test and represents pure bending exactly, so slender parts don't lock.
//! Nodes are the cell corners; 2 DOFs (u, v) per active node. K u = f is SPD once
//! rigid-body motion is prevented, and is solved with IC(0)-preconditioned CG.
//! Loads: edge tractions (per exterior cell face), gravity, thermal strain α·ΔT.

use crate::sparse::{pcg, Csr, Ic0};
use std::collections::HashMap;

/// Mechanical condition on an exterior cell face.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum MBc {
    Free,
    /// both displacement components zero (clamped)
    Fixed,
    /// normal displacement zero, slides along the face
    Roller,
    /// traction vector (Pa = N/m² of face, per unit thickness)
    Traction(f64, f64),
}

#[derive(Clone, Debug)]
pub struct SolidInput {
    pub nx: usize,
    pub ny: usize,
    pub dx: f64,
    pub dy: f64,
    pub inside: Vec<bool>,
    /// Young's modulus Pa, Poisson ratio, density kg/m³, expansion 1/K, temperature change K
    pub e: Vec<f64>,
    pub nu: Vec<f64>,
    pub rho: Vec<f64>,
    pub alpha: Vec<f64>,
    pub dtemp: Vec<f64>,
    pub bc: Vec<[MBc; 4]>,
    pub plane_strain: bool,
    /// gravity m/s²
    pub g: (f64, f64),
    /// remove rigid-body motion by pinning 3 DOFs (for self-balanced loads)
    pub free_body: bool,
}

impl SolidInput {
    pub fn new(nx: usize, ny: usize, dx: f64, dy: f64) -> Self {
        let n = nx * ny;
        SolidInput {
            nx,
            ny,
            dx,
            dy,
            inside: vec![true; n],
            e: vec![200e9; n],
            nu: vec![0.3; n],
            rho: vec![7800.0; n],
            alpha: vec![12e-6; n],
            dtemp: vec![0.0; n],
            bc: vec![[MBc::Free; 4]; n],
            plane_strain: false,
            g: (0.0, 0.0),
            free_body: false,
        }
    }

    pub fn set_side(&mut self, dir: usize, bc: MBc) {
        for j in 0..self.ny {
            for i in 0..self.nx {
                let on = match dir {
                    0 => i == 0,
                    1 => i + 1 == self.nx,
                    2 => j == 0,
                    _ => j + 1 == self.ny,
                };
                if on {
                    self.bc[j * self.nx + i][dir] = bc;
                }
            }
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct SolidResult {
    /// (u, v) per grid node ((nx+1)(ny+1)), NaN for nodes not on the body
    pub disp: Vec<[f64; 2]>,
    /// (σx, σy, τxy, von Mises) per cell at its centre, NaN outside
    pub stress: Vec<[f64; 4]>,
    pub cg_iters: usize,
    pub rel_res: f64,
    /// sum of support reactions
    pub reaction: (f64, f64),
    /// sum of applied tractions + body forces
    pub applied: (f64, f64),
    pub energy: f64,
    pub ndof: usize,
    pub constrained: usize,
    pub ok: bool,
}

const XI: [f64; 4] = [-1.0, 1.0, 1.0, -1.0];
const ETA: [f64; 4] = [-1.0, -1.0, 1.0, 1.0];

/// Constitutive matrix for E = 1.
fn dmat(nu: f64, plane_strain: bool) -> [[f64; 3]; 3] {
    if plane_strain {
        let c = 1.0 / ((1.0 + nu) * (1.0 - 2.0 * nu));
        [[c * (1.0 - nu), c * nu, 0.0], [c * nu, c * (1.0 - nu), 0.0], [0.0, 0.0, c * (1.0 - 2.0 * nu) / 2.0]]
    } else {
        let c = 1.0 / (1.0 - nu * nu);
        [[c, c * nu, 0.0], [c * nu, c, 0.0], [0.0, 0.0, c * (1.0 - nu) / 2.0]]
    }
}

/// Condensed element data for E = 1 (stiffness scales linearly with E).
struct Elem {
    k: [[f64; 8]; 8],
    /// K_ui K_ii⁻¹, for condensing internal (bubble) loads
    t: [[f64; 4]; 8],
    /// ∫ B_uᵀ D [1,1,0] dA: thermal load per unit (E·strain)
    hth: [f64; 8],
    d: [[f64; 3]; 3],
}

fn inv4(m: [[f64; 4]; 4]) -> [[f64; 4]; 4] {
    let mut a = m;
    let mut r = [[0.0; 4]; 4];
    for (i, row) in r.iter_mut().enumerate() {
        row[i] = 1.0;
    }
    for c in 0..4 {
        let mut p = c;
        for k in c + 1..4 {
            if a[k][c].abs() > a[p][c].abs() {
                p = k;
            }
        }
        a.swap(c, p);
        r.swap(c, p);
        let piv = a[c][c];
        for k in 0..4 {
            a[c][k] /= piv;
            r[c][k] /= piv;
        }
        for row in 0..4 {
            if row != c {
                let f = a[row][c];
                for k in 0..4 {
                    a[row][k] -= f * a[c][k];
                    r[row][k] -= f * r[c][k];
                }
            }
        }
    }
    r
}

fn element(dx: f64, dy: f64, nu: f64, plane_strain: bool) -> Elem {
    let d = dmat(nu, plane_strain);
    let g = 1.0 / 3f64.sqrt();
    let det = dx * dy / 4.0;
    let mut k = [[0.0; 12]; 12];
    let mut hth = [0.0; 8];
    for &(xi, eta) in &[(-g, -g), (g, -g), (g, g), (-g, g)] {
        let mut b = [[0.0; 12]; 3];
        for i in 0..4 {
            let gx = XI[i] * (1.0 + eta * ETA[i]) / 4.0 * 2.0 / dx;
            let gy = ETA[i] * (1.0 + xi * XI[i]) / 4.0 * 2.0 / dy;
            b[0][2 * i] = gx;
            b[2][2 * i] = gy;
            b[1][2 * i + 1] = gy;
            b[2][2 * i + 1] = gx;
        }
        let p1x = -2.0 * xi * 2.0 / dx;
        let p2y = -2.0 * eta * 2.0 / dy;
        b[0][8] = p1x; // u bubble in ξ
        b[2][9] = p2y; // u bubble in η
        b[2][10] = p1x; // v bubble in ξ
        b[1][11] = p2y; // v bubble in η
        // DB
        let mut db = [[0.0; 12]; 3];
        for r in 0..3 {
            for c in 0..12 {
                db[r][c] = (0..3).map(|q| d[r][q] * b[q][c]).sum();
            }
        }
        for r in 0..12 {
            for c in 0..12 {
                k[r][c] += det * (0..3).map(|q| b[q][r] * db[q][c]).sum::<f64>();
            }
        }
        // thermal: Bᵀ D [1,1,0]
        for (r, h) in hth.iter_mut().enumerate() {
            let de = [d[0][0] + d[0][1], d[1][0] + d[1][1], d[2][0] + d[2][1]];
            *h += det * (0..3).map(|q| b[q][r] * de[q]).sum::<f64>();
        }
    }
    let mut kii = [[0.0; 4]; 4];
    for r in 0..4 {
        for c in 0..4 {
            kii[r][c] = k[8 + r][8 + c];
        }
    }
    let kinv = inv4(kii);
    let mut t = [[0.0; 4]; 8];
    for r in 0..8 {
        for c in 0..4 {
            t[r][c] = (0..4).map(|q| k[r][8 + q] * kinv[q][c]).sum();
        }
    }
    let mut kc = [[0.0; 8]; 8];
    for r in 0..8 {
        for c in 0..8 {
            kc[r][c] = k[r][c] - (0..4).map(|q| t[r][q] * k[8 + q][c]).sum::<f64>();
        }
    }
    Elem { k: kc, t, hth, d }
}

pub fn solve(inp: &SolidInput) -> SolidResult {
    let (nx, ny, dx, dy) = (inp.nx, inp.ny, inp.dx, inp.dy);
    let nn = (nx + 1) * (ny + 1);
    let ncell = nx * ny;
    let node = |i: usize, j: usize| j * (nx + 1) + i;
    let corners = |c: usize| {
        let (i, j) = (c % nx, c / nx);
        [node(i, j), node(i + 1, j), node(i + 1, j + 1), node(i, j + 1)]
    };
    // active nodes
    let mut map = vec![usize::MAX; nn];
    let mut nodes = Vec::new();
    for c in 0..ncell {
        if inp.inside[c] {
            for nd in corners(c) {
                if map[nd] == usize::MAX {
                    map[nd] = 0;
                }
            }
        }
    }
    for (nd, m) in map.iter_mut().enumerate() {
        if *m == 0 {
            *m = nodes.len();
            nodes.push(nd);
        }
    }
    let ndof = 2 * nodes.len();
    let mut res = SolidResult { ndof, ..Default::default() };
    res.disp = vec![[f64::NAN; 2]; nn];
    res.stress = vec![[f64::NAN; 4]; ncell];
    if ndof == 0 {
        res.ok = true;
        return res;
    }
    let mut cache: HashMap<u64, Elem> = HashMap::new();
    let mut rows: Vec<Vec<(usize, f64)>> = vec![Vec::with_capacity(18); ndof];
    let mut f = vec![0.0; ndof];
    let mut fixed = vec![false; ndof];
    let area = dx * dy;
    for c in 0..ncell {
        if !inp.inside[c] {
            continue;
        }
        let el = cache.entry(inp.nu[c].to_bits()).or_insert_with(|| element(dx, dy, inp.nu[c], inp.plane_strain));
        let cn = corners(c);
        let dofs: [usize; 8] = std::array::from_fn(|q| 2 * map[cn[q / 2]] + q % 2);
        let e = inp.e[c];
        for r in 0..8 {
            for s in 0..8 {
                rows[dofs[r]].push((dofs[s], e * el.k[r][s]));
            }
        }
        // thermal load
        let eps0 = inp.alpha[c] * inp.dtemp[c] * if inp.plane_strain { 1.0 + inp.nu[c] } else { 1.0 };
        // gravity: Q1 part A/4 per node, bubble part 2A/3 per mode, condensed
        let (bx, by) = (inp.rho[c] * inp.g.0, inp.rho[c] * inp.g.1);
        let fi = [bx * 2.0 * area / 3.0, bx * 2.0 * area / 3.0, by * 2.0 * area / 3.0, by * 2.0 * area / 3.0];
        for r in 0..8 {
            let fq = if r % 2 == 0 { bx } else { by } * area / 4.0;
            let cond: f64 = (0..4).map(|q| el.t[r][q] * fi[q]).sum();
            f[dofs[r]] += e * eps0 * el.hth[r] + fq - cond;
        }
        res.applied.0 += bx * area;
        res.applied.1 += by * area;
        // faces
        for dir in 0..4 {
            let (i, j) = (c % nx, c / nx);
            let nb = match dir {
                0 if i > 0 => Some(c - 1),
                1 if i + 1 < nx => Some(c + 1),
                2 if j > 0 => Some(c - nx),
                3 if j + 1 < ny => Some(c + nx),
                _ => None,
            };
            if nb.map(|n| inp.inside[n]).unwrap_or(false) {
                continue;
            }
            let (a, b, len) = match dir {
                0 => (cn[0], cn[3], dy),
                1 => (cn[1], cn[2], dy),
                2 => (cn[0], cn[1], dx),
                _ => (cn[3], cn[2], dx),
            };
            match inp.bc[c][dir] {
                MBc::Free => {}
                MBc::Fixed => {
                    for nd in [a, b] {
                        fixed[2 * map[nd]] = true;
                        fixed[2 * map[nd] + 1] = true;
                    }
                }
                MBc::Roller => {
                    let comp = if dir < 2 { 0 } else { 1 };
                    for nd in [a, b] {
                        fixed[2 * map[nd] + comp] = true;
                    }
                }
                MBc::Traction(tx, ty) => {
                    for nd in [a, b] {
                        f[2 * map[nd]] += tx * len / 2.0;
                        f[2 * map[nd] + 1] += ty * len / 2.0;
                    }
                    res.applied.0 += tx * len;
                    res.applied.1 += ty * len;
                }
            }
        }
    }
    if inp.free_body {
        // pin node A (u, v) and the transverse DOF of the node farthest from A
        let a = nodes[0];
        let (ax, ay) = ((a % (nx + 1)) as f64 * dx, (a / (nx + 1)) as f64 * dy);
        let (mut best, mut bd) = (0, -1.0);
        for (k, &nd) in nodes.iter().enumerate() {
            let (x, y) = ((nd % (nx + 1)) as f64 * dx, (nd / (nx + 1)) as f64 * dy);
            let d2 = (x - ax).powi(2) + (y - ay).powi(2);
            if d2 > bd {
                bd = d2;
                best = k;
            }
        }
        let bnd = nodes[best];
        let (bxp, byp) = ((bnd % (nx + 1)) as f64 * dx, (bnd / (nx + 1)) as f64 * dy);
        fixed[0] = true;
        fixed[1] = true;
        fixed[2 * best + if (bxp - ax).abs() >= (byp - ay).abs() { 1 } else { 0 }] = true;
    }
    res.constrained = fixed.iter().filter(|&&x| x).count();
    let kfull = Csr::from_rows(rows);
    // reduced system: constrained rows/cols -> identity scaled by the diagonal
    let mut red = kfull.clone();
    for r in 0..ndof {
        for p in red.ptr[r]..red.ptr[r + 1] {
            let cidx = red.col[p];
            if (fixed[r] || fixed[cidx]) && cidx != r {
                red.val[p] = 0.0;
            }
        }
    }
    let mut rhs = f.clone();
    for r in 0..ndof {
        if fixed[r] {
            rhs[r] = 0.0;
        }
    }
    let ic = Ic0::new(&red);
    let mut u = vec![0.0; ndof];
    let (it, rr) = pcg(&red, &ic, &rhs, &mut u, 1e-12, 40 * ndof + 1000);
    res.cg_iters = it;
    res.rel_res = rr;
    res.ok = rr <= 1e-8 && u.iter().all(|x| x.is_finite());
    // reactions and energy
    let mut ku = vec![0.0; ndof];
    kfull.mul(&u, &mut ku);
    for r in 0..ndof {
        if fixed[r] {
            let reac = ku[r] - f[r];
            if r % 2 == 0 {
                res.reaction.0 += reac;
            } else {
                res.reaction.1 += reac;
            }
        }
    }
    res.energy = 0.5 * u.iter().zip(&ku).map(|(a, b)| a * b).sum::<f64>();
    for (k, &nd) in nodes.iter().enumerate() {
        res.disp[nd] = [u[2 * k], u[2 * k + 1]];
    }
    // stresses at cell centres
    for c in 0..ncell {
        if !inp.inside[c] {
            continue;
        }
        let el = &cache[&inp.nu[c].to_bits()];
        let cn = corners(c);
        let mut eps = [0.0; 3];
        for i in 0..4 {
            let (gx, gy) = (XI[i] / (2.0 * dx), ETA[i] / (2.0 * dy));
            let [ux, vy] = res.disp[cn[i]];
            eps[0] += gx * ux;
            eps[1] += gy * vy;
            eps[2] += gy * ux + gx * vy;
        }
        let nu = inp.nu[c];
        let eps0 = inp.alpha[c] * inp.dtemp[c] * if inp.plane_strain { 1.0 + nu } else { 1.0 };
        let em = [eps[0] - eps0, eps[1] - eps0, eps[2]];
        let e = inp.e[c];
        let s: [f64; 3] = std::array::from_fn(|r| e * (0..3).map(|q| el.d[r][q] * em[q]).sum::<f64>());
        let vm = if inp.plane_strain {
            let sz = nu * (s[0] + s[1]) - e * inp.alpha[c] * inp.dtemp[c];
            (((s[0] - s[1]).powi(2) + (s[1] - sz).powi(2) + (sz - s[0]).powi(2)) / 2.0 + 3.0 * s[2] * s[2]).sqrt()
        } else {
            (s[0] * s[0] - s[0] * s[1] + s[1] * s[1] + 3.0 * s[2] * s[2]).sqrt()
        };
        res.stress[c] = [s[0], s[1], s[2], vm];
    }
    res
}
