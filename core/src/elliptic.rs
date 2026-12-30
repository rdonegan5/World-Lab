//! Steady variable-coefficient Poisson problems on the shared cell grid:
//!
//!   −∇·(a ∇u) + b u = f   in the free cells,   u = u_c   in the held cells,
//!
//! with a > 0 per cell (permittivity for electrostatics, transmissivity for groundwater), b ≥ 0 an
//! optional storage term (an implicit time step of a diffusion problem puts S/Δt there; empty = 0)
//! and f per unit volume (free charge density, recharge). A free cell with a ≤ 0 is *inactive*:
//! left out, with no flux across its faces (an impermeable barrier); its u is NaN. Cells can be *held* at a value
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
//!
//! Geometry (`Problem::geom`): the box is either a slice of something that runs on unchanged along
//! the depth (`Planar`, everything per metre of depth), or a half-plane through a body of revolution
//! (`Axisymmetric`: x is the distance r from the axis, which runs along the −x side, y is the height
//! z; every cell is a ring, so volumes are 2πr·dr·dz and face areas 2πr·dz or 2πr·dr, and the outputs
//! are totals for the whole body, not per metre). `AxisFlux` is the form magnetostatics needs for
//! rings of current: the unknown is ψ = r·A_φ (Stokes flux / 2π), the equation −∇·((a/r)∇ψ) = f on
//! the plain (r, z) plane, with ψ = 0 on the axis.

use crate::sparse::{pcg, Csr, Mg};

/// How the 2D grid maps to space.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Geometry {
    /// a slice of an object that is the same all along its depth (per metre of depth)
    Planar,
    /// a body of revolution about the −x side (x = r, y = z): ring volumes 2πr dr dz, totals for the body
    Axisymmetric,
    /// the flux-function form −∇·((a/r)∇ψ) = f on the (r, z) half-plane, axis along the −x side; a fixed
    /// value on the −x side is ψ on the axis (0), with the exact near-axis conductance (ψ ∝ r² there)
    AxisFlux,
}

impl Default for Geometry {
    fn default() -> Self {
        Geometry::Planar
    }
}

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
    /// coefficient a per cell (> 0; only free cells use it; ≤ 0 = inactive, no flux)
    pub a: Vec<f64>,
    /// storage term b per cell (≥ 0, per unit volume); empty = 0 everywhere
    pub b: Vec<f64>,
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
    /// starting guess for u per cell (the previous time step), or None for zero
    pub guess: Option<Vec<f64>>,
    /// planar slice or body of revolution (see the module notes)
    pub geom: Geometry,
}

impl Problem {
    pub fn new(nx: usize, ny: usize, dx: f64, dy: f64) -> Problem {
        let n = nx * ny;
        Problem { nx, ny, dx, dy, a: vec![1.0; n], b: vec![], f: vec![0.0; n], held: vec![f64::NAN; n], group: vec![-1; n], wall: vec![], side: [Side::Zero; 4], rtol: 1e-12, guess: None, geom: Geometry::Planar }
    }

    /// distance of cell c's centre from the axis (axisymmetric geometries; the axis is the −x side)
    #[inline]
    pub fn radius(&self, c: usize) -> f64 {
        ((c % self.nx) as f64 + 0.5) * self.dx
    }

    /// volume of cell c (per metre of depth, or the whole ring)
    #[inline]
    pub fn volume(&self, c: usize) -> f64 {
        match self.geom {
            Geometry::Axisymmetric => 2.0 * std::f64::consts::PI * self.radius(c) * self.dx * self.dy,
            _ => self.dx * self.dy,
        }
    }

    /// area of face d of cell c (per metre of depth, or the whole ring: 0 on the axis)
    #[inline]
    pub fn area(&self, c: usize, d: usize) -> f64 {
        match self.geom {
            Geometry::Axisymmetric => {
                let tau = 2.0 * std::f64::consts::PI;
                let i = (c % self.nx) as f64;
                match d {
                    0 => tau * i * self.dx * self.dy,
                    1 => tau * (i + 1.0) * self.dx * self.dy,
                    _ => tau * self.radius(c) * self.dx,
                }
            }
            _ => self.face(d).0,
        }
    }

    /// the coefficient the faces see: a, or a/r in the flux-function form
    #[inline]
    fn coef(&self, c: usize) -> f64 {
        match self.geom {
            Geometry::AxisFlux => self.a[c] / self.radius(c),
            _ => self.a[c],
        }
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

    /// a free cell that takes part in the solve (not held, a > 0)
    #[inline]
    fn active(&self, c: usize) -> bool {
        !self.held[c].is_finite() && self.a[c] > 0.0
    }

    #[inline]
    fn bval(&self, c: usize) -> f64 {
        self.b.get(c).copied().filter(|v| v.is_finite() && *v > 0.0).unwrap_or(0.0)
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
            if !self.active(c) {
                continue;
            }
            for d in 0..4 {
                let dist = self.face(d).1;
                let area = self.area(c, d);
                if area <= 0.0 {
                    continue; // the axis itself (a ring of radius 0): nothing crosses it
                }
                let ac = self.coef(c);
                match self.nb(c, d) {
                    Some(n) if !self.held[n].is_finite() && self.a[n] <= 0.0 => {} // inactive neighbour: no flux
                    Some(n) if self.held[n].is_finite() => {
                        let g = area * ac / (self.theta(c, d) * dist);
                        out.push((c, d, g, Other::Held(n)));
                    }
                    Some(n) => {
                        let g = area / (0.5 * dist / ac + 0.5 * dist / self.coef(n));
                        out.push((c, d, g, Other::Free(n)));
                    }
                    None => match self.side[d] {
                        Side::Zero => {}
                        Side::Value(_) => {
                            // flux form on the axis: ψ ≈ ψ_c (r/r_c)² near r = 0, so the flux (a/r)∂ψ/∂r = 2aψ_c/r_c²
                            let g = if self.geom == Geometry::AxisFlux && d == 0 { 2.0 * area * ac / self.radius(c) } else { area * ac / (0.5 * dist) };
                            out.push((c, d, g, Other::SideValue))
                        }
                        Side::Flux(_) => out.push((c, d, 0.0, Other::SideFlux)),
                    },
                }
            }
        }
        out
    }

    pub fn solve(&self) -> Solution {
        self.prepare().solve(self)
    }

    /// Assemble the matrix and its preconditioner once. The returned operator solves any problem with the
    /// same cells, coefficients a, storage b and kinds of side condition: only f, the held values, the
    /// side values and the guess may change (a time step at a fixed Δt).
    pub fn prepare(&self) -> Op {
        let n = self.nx * self.ny;
        let mut map = vec![usize::MAX; n];
        let mut cells = Vec::new();
        for c in 0..n {
            if self.active(c) {
                map[c] = cells.len();
                cells.push(c);
            }
        }
        let m = cells.len();
        let faces = self.faces();
        let mut diag: Vec<f64> = cells.iter().map(|&c| self.bval(c) * self.volume(c)).collect();
        // every connected piece of free cells needs an anchor (a held neighbour, a fixed side or storage);
        // a piece without one has no unique solution
        let anchored = m > 0 && self.pieces_anchored(&map, &cells, &faces, &diag);
        let mut rows: Vec<Vec<(usize, f64)>> = (0..m).map(|_| Vec::with_capacity(5)).collect();
        for &(c, _, g, o) in &faces {
            let u = map[c];
            match o {
                Other::Free(nb) => {
                    diag[u] += g;
                    rows[u].push((map[nb], -g));
                }
                Other::Held(_) | Other::SideValue => diag[u] += g,
                Other::SideFlux => {}
            }
        }
        let mat = if anchored {
            for (u, r) in rows.iter_mut().enumerate() {
                r.push((u, diag[u]));
            }
            let a = Csr::from_rows(rows);
            let ij: Vec<(usize, usize)> = cells.iter().map(|&c| (c % self.nx, c / self.nx)).collect();
            let pre = Mg::new(&a, &ij);
            Some((a, pre))
        } else {
            None
        };
        let b = cells.iter().map(|&c| self.bval(c)).collect();
        Op { map, cells, faces, anchored, mat, b }
    }
    /// The cell-centre flux density of any field u on this problem (as `Solution::flux_density`), e.g.
    /// a stored time step: a·∂u/∂n averaged over each cell's faces, pointing down the gradient.
    pub fn flux_density_of(&self, u: &[f64]) -> Vec<[f64; 2]> {
        let n = self.nx * self.ny;
        let mut f = vec![0.0; 4 * n];
        for (c, d, g, o) in self.faces() {
            f[4 * c + d] = match o {
                Other::Free(nb) => g * (u[c] - u[nb]),
                Other::Held(nb) => g * (u[c] - self.held[nb]),
                Other::SideValue => g * (u[c] - if let Side::Value(v) = self.side[d] { v } else { 0.0 }),
                Other::SideFlux => -(if let Side::Flux(q) = self.side[d] { q } else { 0.0 }) * self.area(c, d),
            };
        }
        (0..n)
            .map(|c| {
                if !self.active(c) || !u[c].is_finite() {
                    return [f64::NAN; 2];
                }
                self.cell_density(c, &f[4 * c..4 * c + 4])
            })
            .collect()
    }

    /// The cell-centre flux density from the four face fluxes out of cell c: each face's flux per its own
    /// area, out through + minus out through −, halved (a face of zero area, the axis, counts as 0).
    fn cell_density(&self, c: usize, q: &[f64]) -> [f64; 2] {
        let per = |d: usize| {
            let a = self.area(c, d);
            if a > 0.0 {
                q[d] / a
            } else {
                0.0
            }
        };
        [0.5 * (per(1) - per(0)), 0.5 * (per(3) - per(2))]
    }

    /// Does every connected piece of free cells touch an anchor (a held cell, a fixed-value side or storage)?
    fn pieces_anchored(&self, map: &[usize], cells: &[usize], faces: &[(usize, usize, f64, Other)], storage: &[f64]) -> bool {
        let m = cells.len();
        let mut anchor: Vec<bool> = storage.iter().map(|&s| s > 0.0).collect();
        for &(c, _, _, o) in faces {
            if matches!(o, Other::Held(_) | Other::SideValue) {
                anchor[map[c]] = true;
            }
        }
        let mut seen = vec![false; m];
        for s in 0..m {
            if seen[s] {
                continue;
            }
            let (mut stack, mut ok) = (vec![s], false);
            seen[s] = true;
            while let Some(u) = stack.pop() {
                ok |= anchor[u];
                for d in 0..4 {
                    if let Some(nb) = self.nb(cells[u], d) {
                        let k = map[nb];
                        if k != usize::MAX && !seen[k] {
                            seen[k] = true;
                            stack.push(k);
                        }
                    }
                }
            }
            if !ok {
                return false;
            }
        }
        true
    }
}

/// A prepared operator (see `Problem::prepare`).
pub struct Op {
    map: Vec<usize>,
    cells: Vec<usize>,
    faces: Vec<(usize, usize, f64, Other)>,
    anchored: bool,
    mat: Option<(Csr, Mg)>,
    b: Vec<f64>,
}

impl Op {
    /// Solve with this operator's matrix and `p`'s sources, held values, side values and guess.
    pub fn solve(&self, p: &Problem) -> Solution {
        let n = p.nx * p.ny;
        let (map, cells, faces, anchored) = (&self.map, &self.cells, &self.faces, self.anchored);
        let m = cells.len();
        // the side values now (the kinds are the prepared ones)
        let side_v = |d: usize| match p.side[d] {
            Side::Value(v) | Side::Flux(v) => v,
            Side::Zero => 0.0,
        };
        let held_v = |o: Other, d: usize| match o {
            Other::Held(nb) => p.held[nb],
            _ => side_v(d),
        };
        let mut rhs: Vec<f64> = cells.iter().map(|&c| p.f[c] * p.volume(c)).collect();
        for &(c, d, g, o) in faces {
            match o {
                Other::Held(_) | Other::SideValue => rhs[map[c]] += g * held_v(o, d),
                Other::SideFlux => rhs[map[c]] += side_v(d) * p.area(c, d),
                Other::Free(_) => {}
            }
        }
        let mut x: Vec<f64> = match &p.guess {
            Some(g) => cells.iter().map(|&c| g.get(c).copied().filter(|v| v.is_finite()).unwrap_or(0.0)).collect(),
            None => vec![0.0; m],
        };
        let (mut iters, mut res) = (0, 0.0);
        if let Some((a, pre)) = &self.mat {
            let (it, r) = pcg(a, pre, &rhs, &mut x, p.rtol, 20 * m + 200);
            iters = it;
            res = r;
        }
        let mut u: Vec<f64> = p.held.clone();
        for (k, &c) in cells.iter().enumerate() {
            u[c] = if anchored { x[k] } else { f64::NAN };
        }
        // fluxes out of each free cell through each face; held groups and sides collect what flows into them
        let mut flux = vec![0.0; 4 * n];
        let ngroups = p.group.iter().map(|&g| g + 1).max().unwrap_or(0).max(0) as usize;
        let mut group_out = vec![0.0; ngroups];
        let mut side_out = [0.0; 4];
        let mut energy = 0.0;
        for &(c, d, g, o) in faces {
            let q = match o {
                Other::Free(nb) => g * (u[c] - u[nb]),
                Other::Held(_) | Other::SideValue => g * (u[c] - held_v(o, d)),
                Other::SideFlux => -side_v(d) * p.area(c, d),
            };
            flux[4 * c + d] = q;
            match o {
                Other::Free(nb) => energy += 0.25 * q * (u[c] - u[nb]), // each interior face is seen twice
                Other::Held(nb) => {
                    energy += 0.5 * q * (u[c] - p.held[nb]);
                    let gk = p.group[nb];
                    if gk >= 0 {
                        group_out[gk as usize] -= q; // flux out of the held region = into the free cell
                    }
                }
                Other::SideValue => {
                    energy += 0.5 * q * (u[c] - side_v(d));
                    side_out[d] -= q;
                }
                Other::SideFlux => side_out[d] -= q,
            }
        }
        let source: f64 = cells.iter().map(|&c| p.f[c] * p.volume(c)).sum();
        // what the storage term takes up: Σ b u V (for a time step: the volume going into storage, with the old level in f)
        let stored: f64 = cells.iter().zip(&self.b).map(|(&c, &b)| b * u[c] * p.volume(c)).sum();
        Solution { u, flux, group_out, side_out, energy, source, stored, iters, res, ok: anchored && m > 0 && res.is_finite() && res <= 1e-6, anchored, unknowns: m }
    }
}

#[derive(Clone, Copy, Debug)]
enum Other {
    Free(usize),
    Held(usize),
    SideValue,
    SideFlux,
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
    /// ∫ b u over the free cells (0 without a storage term)
    pub stored: f64,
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
        let terms: Vec<f64> = self.group_out.iter().copied().chain(self.side_out.iter().copied()).chain([self.source, -self.stored]).collect();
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
                if !p.active(c) || !self.u[c].is_finite() {
                    return [f64::NAN; 2];
                }
                // out through +x minus out through −x, per face area
                p.cell_density(c, &self.flux[4 * c..4 * c + 4])
            })
            .collect()
    }
}
