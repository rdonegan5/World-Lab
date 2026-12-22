//! Cell grid, materials, boundary conditions and finite-volume assembly.
//!
//! Semi-discrete system (per unit depth):  C dT/dt = -K T + b
//!   C = diag(ρc · cell volume), K symmetric positive (semi)definite, b from BCs/sources.

use crate::sparse::Csr;

/// Boundary condition on an exterior cell face.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Bc {
    /// zero heat flux
    Insulated,
    /// fixed surface temperature
    Fixed(f64),
    /// prescribed heat flux into the body, W/m²
    Flux(f64),
    /// convection to a fluid at `tinf` with coefficient `h` (W/m²K)
    Convection { h: f64, tinf: f64 },
}

/// Face directions: -x, +x, -y, +y.
pub const XM: usize = 0;
pub const XP: usize = 1;
pub const YM: usize = 2;
pub const YP: usize = 3;

#[derive(Clone, Debug)]
pub struct Grid {
    pub nx: usize,
    pub ny: usize,
    pub dx: f64,
    pub dy: f64,
    /// cell belongs to the body
    pub inside: Vec<bool>,
    /// conductivity W/mK
    pub k: Vec<f64>,
    /// volumetric heat capacity ρ·c, J/m³K
    pub rhoc: Vec<f64>,
    /// volumetric source W/m³
    pub source: Vec<f64>,
    /// BC used when the face in that direction is exterior
    pub bc: Vec<[Bc; 4]>,
}

impl Grid {
    pub fn new(nx: usize, ny: usize, dx: f64, dy: f64) -> Grid {
        let n = nx * ny;
        Grid {
            nx,
            ny,
            dx,
            dy,
            inside: vec![true; n],
            k: vec![1.0; n],
            rhoc: vec![1.0; n],
            source: vec![0.0; n],
            bc: vec![[Bc::Insulated; 4]; n],
        }
    }

    #[inline]
    pub fn idx(&self, i: usize, j: usize) -> usize {
        j * self.nx + i
    }

    /// Cell-centre coordinates.
    pub fn center(&self, c: usize) -> (f64, f64) {
        let (i, j) = (c % self.nx, c / self.nx);
        ((i as f64 + 0.5) * self.dx, (j as f64 + 0.5) * self.dy)
    }

    /// Neighbouring body cell in direction `dir`, if any.
    pub fn neighbor(&self, c: usize, dir: usize) -> Option<usize> {
        let (i, j) = (c % self.nx, c / self.nx);
        let nb = match dir {
            XM if i > 0 => c - 1,
            XP if i + 1 < self.nx => c + 1,
            YM if j > 0 => c - self.nx,
            YP if j + 1 < self.ny => c + self.nx,
            _ => return None,
        };
        if self.inside[nb] {
            Some(nb)
        } else {
            None
        }
    }

    /// Set the BC on one whole side of the grid rectangle.
    pub fn set_side(&mut self, dir: usize, bc: Bc) {
        for j in 0..self.ny {
            for i in 0..self.nx {
                let on = match dir {
                    XM => i == 0,
                    XP => i + 1 == self.nx,
                    YM => j == 0,
                    _ => j + 1 == self.ny,
                };
                if on {
                    let c = self.idx(i, j);
                    self.bc[c][dir] = bc;
                }
            }
        }
    }

    pub fn set_material(&mut self, k: f64, rhoc: f64) {
        self.k.iter_mut().for_each(|v| *v = k);
        self.rhoc.iter_mut().for_each(|v| *v = rhoc);
    }

    /// Face area (per unit depth) and centre-to-centre distance for a direction.
    #[inline]
    fn face(&self, dir: usize) -> (f64, f64) {
        if dir < 2 {
            (self.dy, self.dx)
        } else {
            (self.dx, self.dy)
        }
    }

    /// Conductance from cell centre through the exterior face to the BC, and the
    /// constant part (G·T_bc or q·A). Returns (G, rhs).
    pub fn boundary_terms(&self, c: usize, dir: usize) -> (f64, f64) {
        let (area, d) = self.face(dir);
        let kc = self.k[c];
        match self.bc[c][dir] {
            Bc::Insulated => (0.0, 0.0),
            Bc::Fixed(tf) => {
                let g = area * kc / (0.5 * d);
                (g, g * tf)
            }
            Bc::Flux(q) => (0.0, q * area),
            Bc::Convection { h, tinf } => {
                if h > 0.0 {
                    let g = area / (1.0 / h + 0.5 * d / kc);
                    (g, g * tinf)
                } else {
                    (0.0, 0.0)
                }
            }
        }
    }

    pub fn assemble(&self) -> System {
        let mut map = vec![usize::MAX; self.nx * self.ny];
        let mut cells = Vec::new();
        for c in 0..self.nx * self.ny {
            if self.inside[c] {
                map[c] = cells.len();
                cells.push(c);
            }
        }
        let n = cells.len();
        let vol = self.dx * self.dy;
        let mut rows = Vec::with_capacity(n);
        let mut cap = vec![0.0; n];
        let mut b = vec![0.0; n];
        for (u, &c) in cells.iter().enumerate() {
            let mut row = Vec::with_capacity(5);
            let mut diag = 0.0;
            for dir in 0..4 {
                match self.neighbor(c, dir) {
                    Some(nb) => {
                        let (area, d) = self.face(dir);
                        let g = area / (0.5 * d / self.k[c] + 0.5 * d / self.k[nb]);
                        diag += g;
                        row.push((map[nb], -g));
                    }
                    None => {
                        let (g, r) = self.boundary_terms(c, dir);
                        diag += g;
                        b[u] += r;
                    }
                }
            }
            row.push((u, diag));
            rows.push(row);
            cap[u] = self.rhoc[c] * vol;
            b[u] += self.source[c] * vol;
        }
        System { n, cells, map, k: Csr::from_rows(rows), c: cap, b }
    }

    /// Net heat flow into the body through exterior faces (W per unit depth) for
    /// a temperature field given per unknown.
    pub fn boundary_heat_in(&self, sys: &System, y: &[f64]) -> f64 {
        let mut q = 0.0;
        for (u, &c) in sys.cells.iter().enumerate() {
            for dir in 0..4 {
                if self.neighbor(c, dir).is_none() {
                    let (g, r) = self.boundary_terms(c, dir);
                    q += r - g * y[u];
                }
            }
        }
        q
    }
}

/// Assembled semi-discrete system over the body cells ("unknowns").
#[derive(Clone, Debug)]
pub struct System {
    pub n: usize,
    /// unknown -> grid cell
    pub cells: Vec<usize>,
    /// grid cell -> unknown (usize::MAX outside)
    pub map: Vec<usize>,
    pub k: Csr,
    pub c: Vec<f64>,
    pub b: Vec<f64>,
}

impl System {
    /// Pick the body cells out of a full-grid field.
    pub fn gather(&self, field: &[f64]) -> Vec<f64> {
        self.cells.iter().map(|&c| field[c]).collect()
    }

    /// Spread unknowns back to a full-grid field (outside cells get `fill`).
    pub fn scatter(&self, y: &[f64], ncells: usize, fill: f64) -> Vec<f64> {
        let mut f = vec![fill; ncells];
        for (u, &c) in self.cells.iter().enumerate() {
            f[c] = y[u];
        }
        f
    }

    /// Smallest cell time constant C_i / K_ii (explicit stability scale).
    pub fn min_tau(&self) -> f64 {
        (0..self.n)
            .map(|i| {
                let kd = self.k.val[self.k.diag[i]];
                if kd > 0.0 {
                    self.c[i] / kd
                } else {
                    f64::INFINITY
                }
            })
            .fold(f64::INFINITY, f64::min)
    }
}
