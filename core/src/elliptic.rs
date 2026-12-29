//! Steady variable-coefficient Poisson problems on the shared cell grid:
//!
//!   −∇·(a ∇u) = f   in the free cells,   u = u_c   in the held cells,
//!
//! with a > 0 per cell (permittivity for electrostatics, hydraulic conductivity for groundwater)
//! and f per unit volume (free charge density, recharge). Cells can be *held* at a value
//! (conductors at a fixed potential, lakes at a fixed head). Each side of the box is a fixed
//! value, a zero-flux side, or a prescribed flux. One solver for every elliptic domain.
//!
//! Discretisation: cell-centred finite volumes, the same as heat conduction. A face between two
//! free cells has conductance area/(½d/a_u + ½d/a_v) (harmonic mean: the normal flux a∂u/∂n is
//! continuous across material jumps). A face between a free cell and a held cell sees the held
//! value on the held region's *true outline*: `wall[4c+d]` is the fraction θ ∈ (0, 1] of the
//! centre-to-centre distance from free cell c to the outline along direction d (Shortley–Weller),
//! so curved conductors are second order instead of a staircase. Without it the outline is the
//! shared face (θ = ½). The matrix stays symmetric positive definite: conjugate gradients with the
//! aggregation multigrid preconditioner (the one the pressure solve uses).
//!
//! Outputs, all per metre of depth: the field u, the flux through every face, the net flux out of
//! each held group and each side (for electrostatics: the charge on each conductor), and the
//! "energy" ½ Σ g (Δu)² = ½ ∫ a |∇u|².

use crate::sparse::{pcg, Csr, Mg};

/// Condition on one side of the box (sides: 0 −x, 1 +x, 2 −y, 3 +y).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Side {
    /// zero normal flux (symmetry line, insulating side, no-flow boundary)
    Zero,
    /// u held at this value on the side
    Value(f64),
    /// prescribed flux into the domain per unit area (surface charge density σ, recharge)
    Flux(f64),
}

#[derive(Clone, Debug)]
pub struct Problem {
    pub nx: usize,
    pub ny: usize,
    pub dx: f64,
    pub dy: f64,
    /// coefficient a per cell (> 0; only free cells use it)
    pub a: Vec<f64>,
    /// source f per unit volume, per cell (free cells only)
    pub f: Vec<f64>,
    /// held value per cell, NaN = free
    pub held: Vec<f64>,
    /// group of each held cell (conductor number, ≥ 0), for the net flux out of each; −1 = none
    pub group: Vec<i32>,
    /// θ per cell face (4 per cell: −x, +x, −y, +y) for faces from a free cell to a held cell; empty or
    /// non-finite = ½ (outline on the shared face)
    pub wall: Vec<f64>,
    pub side: [Side; 4],
    pub rtol: f64,
}

impl Problem {
    pub fn new(nx: usize, ny: usize, dx: f64, dy: f64) -> Problem {
        let n = nx * ny;
        Problem { nx, ny, dx, dy, a: vec![1.0; n], f: vec![0.0; n], held: vec![f64::NAN; n], group: vec![-1; n], wall: vec![], side: [Side::Zero; 4], rtol: 1e-12 }
    }

    #[inline]
    fn nb(&self, c: usize, d: usize) -> Option<usize> {
        let (i, j) = (c % self.nx, c / self.nx);
        match d {
            0 if i > 0 => Some(c - 1),
            1 if i + 1 < self.nx => Some(c + 1),
            2 if j > 0 => Some(c - self.nx),
            3 if j + 1 < self.ny => Some(c + self.nx),
            _ => None,
        }
    }

    /// (face area per unit depth, centre-to-centre distance) for direction d
    #[inline]
    fn face(&self, d: usize) -> (f64, f64) {
        if d < 2 {
            (self.dy, self.dx)
        } else {
            (self.dx, self.dy)
        }
    }

    fn theta(&self, c: usize, d: usize) -> f64 {
        match self.wall.get(4 * c + d) {
            Some(&t) if t.is_finite() && t > 0.0 => t.clamp(1e-3, 1.0),
            _ => 0.5,
        }
    }

    /// Every face of a free cell: (cell, direction, conductance, what is on the other side).
    fn faces(&self) -> Vec<(usize, usize, f64, Other)> {
        let mut out = Vec::new();
        for c in 0..self.nx * self.ny {
            if self.held[c].is_finite() {
                continue;
            }
            for d in 0..4 {
                let (area, dist) = self.face(d);
                match self.nb(c, d) {
                    Some(n) if self.held[n].is_finite() => {
                        let g = area * self.a[c] / (self.theta(c, d) * dist);
                        out.push((c, d, g, Other::Held(n)));
                    }
                    Some(n) => {
                        let g = area / (0.5 * dist / self.a[c] + 0.5 * dist / self.a[n]);
                        out.push((c, d, g, Other::Free(n)));
                    }
                    None => match self.side[d] {
                        Side::Zero => {}
                        Side::Value(v) => out.push((c, d, area * self.a[c] / (0.5 * dist), Other::SideValue(v))),
                        Side::Flux(q) => out.push((c, d, 0.0, Other::SideFlux(q * area))),
                    },
                }
            }
        }
        out
    }

    pub fn solve(&self) -> Solution {
        let n = self.nx * self.ny;
        let mut map = vec![usize::MAX; n];
        let mut cells = Vec::new();
        for c in 0..n {
            if !self.held[c].is_finite() {
                map[c] = cells.len();
                cells.push(c);
            }
        }
        let m = cells.len();
        let faces = self.faces();
        let anchored = faces.iter().any(|f| matches!(f.3, Other::Held(_) | Other::SideValue(_)));
        let mut rows: Vec<Vec<(usize, f64)>> = (0..m).map(|_| Vec::with_capacity(5)).collect();
        let mut diag = vec![0.0; m];
        let mut rhs: Vec<f64> = cells.iter().map(|&c| self.f[c] * self.dx * self.dy).collect();
        for &(c, _, g, o) in &faces {
            let u = map[c];
            match o {
                Other::Free(nb) => {
                    diag[u] += g;
                    rows[u].push((map[nb], -g));
                }
                Other::Held(nb) => {
                    diag[u] += g;
                    rhs[u] += g * self.held[nb];
                }
                Other::SideValue(v) => {
                    diag[u] += g;
                    rhs[u] += g * v;
                }
                Other::SideFlux(q) => rhs[u] += q,
            }
        }
        let mut x = vec![0.0; m];
        let (mut iters, mut res) = (0, 0.0);
        if m > 0 && anchored {
            for (u, r) in rows.iter_mut().enumerate() {
                r.push((u, diag[u]));
            }
            let a = Csr::from_rows(rows);
            let ij: Vec<(usize, usize)> = cells.iter().map(|&c| (c % self.nx, c / self.nx)).collect();
            let pre = Mg::new(&a, &ij);
            let (it, r) = pcg(&a, &pre, &rhs, &mut x, self.rtol, 20 * m + 200);
            iters = it;
            res = r;
        }
        let mut u = self.held.clone();
        for (k, &c) in cells.iter().enumerate() {
            u[c] = if anchored { x[k] } else { f64::NAN };
        }
        // fluxes out of each free cell through each face; held groups and sides collect what flows into them
        let mut flux = vec![0.0; 4 * n];
        let ngroups = self.group.iter().map(|&g| g + 1).max().unwrap_or(0).max(0) as usize;
        let mut group_out = vec![0.0; ngroups];
        let mut side_out = [0.0; 4];
        let mut energy = 0.0;
        for &(c, d, g, o) in &faces {
            let q = match o {
                Other::Free(nb) => g * (u[c] - u[nb]),
                Other::Held(nb) => g * (u[c] - self.held[nb]),
                Other::SideValue(v) => g * (u[c] - v),
                Other::SideFlux(qa) => -qa,
            };
            flux[4 * c + d] = q;
            match o {
                Other::Free(_) => energy += 0.25 * q * (u[c] - u[self.nb(c, d).unwrap()]), // each interior face is seen twice
                Other::Held(nb) => {
                    energy += 0.5 * q * (u[c] - self.held[nb]);
                    let gk = self.group[nb];
                    if gk >= 0 {
                        group_out[gk as usize] -= q; // flux out of the held region = into the free cell
                    }
                }
                Other::SideValue(v) => {
                    energy += 0.5 * q * (u[c] - v);
                    side_out[d] -= q;
                }
                Other::SideFlux(_) => side_out[d] -= q,
            }
        }
        let source: f64 = cells.iter().map(|&c| self.f[c] * self.dx * self.dy).sum();
        Solution { u, flux, group_out, side_out, energy, source, iters, res, ok: anchored && m > 0 && res.is_finite() && res <= 1e-6, anchored, unknowns: m }
    }
}

#[derive(Clone, Copy, Debug)]
enum Other {
    Free(usize),
    Held(usize),
    SideValue(f64),
    SideFlux(f64),
}

#[derive(Clone, Debug)]
pub struct Solution {
    /// u per cell (held cells keep their value; NaN everywhere when nothing anchors u)
    pub u: Vec<f64>,
    /// flux a·∂u/∂n out of each free cell through each face, per metre of depth (4 per cell; 0 on
    /// zero-flux sides and for held cells)
    pub flux: Vec<f64>,
    /// net flux out of each held group into the free cells (for electrostatics: its charge per metre)
    pub group_out: Vec<f64>,
    /// net flux into the domain through each side
    pub side_out: [f64; 4],
    /// ½ Σ g (Δu)² over every conducting face = ½ ∫ a |∇u|² (per metre of depth)
    pub energy: f64,
    /// ∫ f over the free cells
    pub source: f64,
    pub iters: usize,
    pub res: f64,
    pub ok: bool,
    /// false when no held cell and no fixed-value side touches the free cells (u is undetermined)
    pub anchored: bool,
    pub unknowns: usize,
}

impl Solution {
    /// Conservation: what leaves the held groups and enters through the sides, plus the sources,
    /// must add up to zero (exactly, up to the linear solver). Returns the mismatch relative to the
    /// largest term.
    pub fn balance(&self) -> f64 {
        let terms: Vec<f64> = self.group_out.iter().copied().chain(self.side_out.iter().copied()).chain(std::iter::once(self.source)).collect();
        let s: f64 = terms.iter().sum();
        let big = terms.iter().fold(0.0f64, |m, t| m.max(t.abs()));
        if big > 0.0 {
            s.abs() / big
        } else {
            0.0
        }
    }

    /// Cell-centre gradient-type vector: the flux density a∂u/∂n averaged over each cell's two faces
    /// in x and in y, pointing down the gradient (for electrostatics: D = −ε∇φ, C/m²). NaN in held cells.
    pub fn flux_density(&self, p: &Problem) -> Vec<[f64; 2]> {
        let n = p.nx * p.ny;
        (0..n)
            .map(|c| {
                if p.held[c].is_finite() || !self.u[c].is_finite() {
                    return [f64::NAN; 2];
                }
                let f = &self.flux[4 * c..4 * c + 4];
                // out through +x minus out through −x, per face area
                [0.5 * (f[1] - f[0]) / p.dy, 0.5 * (f[3] - f[2]) / p.dx]
            })
            .collect()
    }
}
