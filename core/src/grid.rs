//! Cell grid, materials, boundary conditions and finite-volume assembly.
//!
//! Semi-discrete system (per unit depth):  C dT/dt = -K T + b + R(T)
//!   C = diag(ρc · cell volume), K symmetric positive (semi)definite, b from BCs/sources,
//!   R(T) the heat gained through radiating faces (nonlinear, one term per face).
//! Temperatures are in °C; radiation uses absolute temperatures (T + 273.15).
//! Conductivity may vary with temperature, k(T) = k₀·(1 + β(T − T_REF)): then K and b depend on
//! T too, and `System::relinearise` rebuilds them (and the radiating faces' resistances) at a
//! given field, each cell's k taken at its own temperature.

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
    /// radiation to surroundings at `tsur` (°C) with emissivity `eps` (grey, the
    /// surroundings large and black), plus convection with `h` to air at the same `tsur`
    Radiation { eps: f64, tsur: f64, h: f64 },
}

/// Stefan–Boltzmann constant, W/m²K⁴
pub const SIGMA: f64 = 5.670_374_419e-8;
/// 0 °C in kelvin
pub const KELVIN: f64 = 273.15;

/// A radiating exterior face of unknown `u`: heat leaves the cell centre through half a cell
/// of conduction (resistance `rk` = ½d/k per unit area) to the surface, and from the surface
/// by convection and radiation.
#[derive(Clone, Copy, Debug)]
pub struct RadFace {
    pub u: usize,
    pub area: f64,
    pub rk: f64,
    pub eps: f64,
    pub h: f64,
    pub tsur: f64,
}

impl RadFace {
    /// Surface temperature for a cell-centre temperature `tc`: the root of
    /// (Ts − Tc)/rk + h(Ts − T∞) + εσ(Ts⁴ − T∞⁴) = 0 (absolute temperatures in the T⁴), by
    /// Newton from Tc (the function is increasing and convex above 0 K).
    pub fn surface(&self, tc: f64) -> f64 {
        let (ta, sa) = (|t: f64| t + KELVIN, self.tsur + KELVIN);
        let es = self.eps * SIGMA;
        let mut ts = tc;
        for _ in 0..60 {
            let a = ta(ts).max(1e-9);
            let f = (ts - tc) / self.rk + self.h * (ts - self.tsur) + es * (a.powi(4) - sa.powi(4));
            let df = 1.0 / self.rk + self.h + 4.0 * es * a.powi(3);
            let step = f / df;
            ts -= step;
            if ts + KELVIN < 0.0 {
                ts = -KELVIN + 1e-9;
            }
            if step.abs() <= 1e-13 * (1.0 + ts.abs()) {
                break;
            }
        }
        ts
    }
    /// Heat into the body through this face (W per unit depth) and its derivative with
    /// respect to the cell temperature (≤ 0): (q, dq/dTc).
    pub fn flux(&self, tc: f64) -> (f64, f64) {
        let ts = self.surface(tc);
        let a = (ts + KELVIN).max(1e-9);
        let hs = self.h + 4.0 * self.eps * SIGMA * a.powi(3); // surface tangent coefficient
        (self.area * (ts - tc) / self.rk, -self.area / (self.rk + 1.0 / hs.max(1e-300)))
    }
}

/// Temperature at which material conductivities are quoted (300 K), °C.
pub const T_REF: f64 = 26.85;

/// Conductivity at temperature `t` (°C) for k₀ at `T_REF` and slope `beta` (1/K), kept positive.
#[inline]
pub fn k_at(k0: f64, beta: f64, t: f64) -> f64 {
    k0 * (1.0 + beta * (t - T_REF)).max(0.05)
}

/// What a temperature-dependent system needs to rebuild K, b and the radiating faces.
#[derive(Clone, Debug)]
pub struct KVar {
    /// per unknown: k at T_REF and its slope β
    pub k0: Vec<f64>,
    pub beta: Vec<f64>,
    /// interior faces (u, v, ½d/area): conductance 1/(r_u + r_v), r = (½d/area)/k
    pub inter: Vec<(usize, usize, f64)>,
    /// fixed-temperature faces (u, ½d/area, T)
    pub fixed: Vec<(usize, f64, f64)>,
    /// convective faces (u, ½d/area, 1/(h·area), T∞)
    pub conv: Vec<(usize, f64, f64, f64)>,
    /// ½d of each radiating face (same order as `System::rad`)
    pub rad_hd: Vec<f64>,
    /// the parts of b that do not depend on k (fluxes and sources)
    pub b0: Vec<f64>,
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
    /// conductivity slope β (1/K): k(T) = k·(1 + β(T − T_REF)); all zero = constant k
    pub kt: Vec<f64>,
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
            kt: vec![0.0; n],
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
            // nonlinear: handled per face by `RadFace`, outside K and b
            Bc::Radiation { .. } => (0.0, 0.0),
        }
    }

    /// The radiating face of cell `c` in direction `dir` (for unknown `u`), if it has one.
    pub fn rad_face(&self, c: usize, dir: usize, u: usize) -> Option<RadFace> {
        match self.bc[c][dir] {
            Bc::Radiation { eps, tsur, h } if eps > 0.0 || h > 0.0 => {
                let (area, d) = self.face(dir);
                Some(RadFace { u, area, rk: 0.5 * d / self.k[c], eps: eps.max(0.0), h: h.max(0.0), tsur })
            }
            _ => None,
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
        let mut rad = Vec::new();
        let varies = cells.iter().any(|&c| self.kt[c] != 0.0);
        let mut kv = KVar { k0: Vec::new(), beta: Vec::new(), inter: Vec::new(), fixed: Vec::new(), conv: Vec::new(), rad_hd: Vec::new(), b0: vec![0.0; n] };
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
                        if varies && map[nb] > u {
                            kv.inter.push((u, map[nb], 0.5 * d / area));
                        }
                    }
                    None => {
                        let (area, d) = self.face(dir);
                        let (g, r) = self.boundary_terms(c, dir);
                        diag += g;
                        b[u] += r;
                        if let Some(f) = self.rad_face(c, dir, u) {
                            rad.push(f);
                            kv.rad_hd.push(0.5 * d);
                        }
                        if varies {
                            match self.bc[c][dir] {
                                Bc::Fixed(tf) => kv.fixed.push((u, 0.5 * d / area, tf)),
                                Bc::Convection { h, tinf } if h > 0.0 => kv.conv.push((u, 0.5 * d / area, 1.0 / (h * area), tinf)),
                                Bc::Flux(q) => kv.b0[u] += q * area,
                                _ => {}
                            }
                        }
                    }
                }
            }
            row.push((u, diag));
            rows.push(row);
            cap[u] = self.rhoc[c] * vol;
            b[u] += self.source[c] * vol;
            if varies {
                kv.b0[u] += self.source[c] * vol;
                kv.k0.push(self.k[c]);
                kv.beta.push(self.kt[c]);
            }
        }
        let mut sys = System { n, cells, map, k: Csr::from_rows(rows), c: cap, b, rad, kvar: None };
        if varies {
            sys.kvar = Some(kv);
        }
        sys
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
        match sys.kvar {
            Some(_) => sys.inflow_at(y),
            None => q + sys.rad_heat(y),
        }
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
    /// radiating faces (nonlinear)
    pub rad: Vec<RadFace>,
    /// set when conductivity depends on temperature
    pub kvar: Option<KVar>,
}

impl System {
    /// Conductivity of each unknown at the field `y`.
    fn k_of(kv: &KVar, y: &[f64]) -> Vec<f64> {
        (0..kv.k0.len()).map(|u| k_at(kv.k0[u], kv.beta[u], y[u])).collect()
    }

    /// Rebuild K, b and the radiating faces' half-cell resistances with each cell's k at its
    /// temperature in `y` (no-op for constant k).
    pub fn relinearise(&mut self, y: &[f64]) {
        let Some(kv) = &self.kvar else { return };
        let k = Self::k_of(kv, y);
        let mut diag = vec![0.0; self.n];
        let mut rows: Vec<Vec<(usize, f64)>> = (0..self.n).map(|_| Vec::with_capacity(5)).collect();
        for &(u, v, hd) in &kv.inter {
            let g = 1.0 / (hd / k[u] + hd / k[v]);
            diag[u] += g;
            diag[v] += g;
            rows[u].push((v, -g));
            rows[v].push((u, -g));
        }
        let mut b = kv.b0.clone();
        for &(u, hd, tf) in &kv.fixed {
            let g = k[u] / hd;
            diag[u] += g;
            b[u] += g * tf;
        }
        for &(u, hd, rh, tinf) in &kv.conv {
            let g = 1.0 / (rh + hd / k[u]);
            diag[u] += g;
            b[u] += g * tinf;
        }
        for (u, r) in rows.iter_mut().enumerate() {
            r.push((u, diag[u]));
        }
        for (f, &hd) in self.rad.iter_mut().zip(&kv.rad_hd) {
            f.rk = hd / k[f.u];
        }
        self.k = Csr::from_rows(rows);
        self.b = b;
    }

    /// Net heat flow into the body (boundaries, radiation and sources, W per unit depth) at `y`,
    /// with k taken at `y` (for constant k this is Σb − ΣK y + R(y)).
    pub fn inflow_at(&self, y: &[f64]) -> f64 {
        let Some(kv) = &self.kvar else {
            let rs: f64 = (0..self.n).map(|i| y[i] * (self.k.ptr[i]..self.k.ptr[i + 1]).map(|p| self.k.val[p]).sum::<f64>()).sum();
            return self.b.iter().sum::<f64>() - rs + self.rad_heat(y);
        };
        let k = Self::k_of(kv, y);
        let mut q: f64 = kv.b0.iter().sum();
        for &(u, hd, tf) in &kv.fixed {
            q += k[u] / hd * (tf - y[u]);
        }
        for &(u, hd, rh, tinf) in &kv.conv {
            q += (tinf - y[u]) / (rh + hd / k[u]);
        }
        for (f, &hd) in self.rad.iter().zip(&kv.rad_hd) {
            q += RadFace { rk: hd / k[f.u], ..*f }.flux(y[f.u]).0;
        }
        q
    }

    /// Heat gained through the radiating faces (W per unit depth) for a state.
    pub fn rad_heat(&self, y: &[f64]) -> f64 {
        self.rad.iter().map(|f| f.flux(y[f.u]).0).sum()
    }

    /// Newton linearisation of the radiating faces about `y`: R(x) ≈ −D x + e with D ≥ 0
    /// diagonal (the tangent conductances) and e = R(y) + D y. Returns (D, e) per unknown.
    pub fn rad_linear(&self, y: &[f64]) -> (Vec<f64>, Vec<f64>) {
        let (mut d, mut e) = (vec![0.0; self.n], vec![0.0; self.n]);
        for f in &self.rad {
            let (q, dq) = f.flux(y[f.u]);
            d[f.u] -= dq;
            e[f.u] += q - dq * y[f.u];
        }
        (d, e)
    }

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
