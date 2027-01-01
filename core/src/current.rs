//! Steady (DC) current flow in a conductor: −∇·(σ ∇φ) = 0 on the shared elliptic solver, with σ the
//! electrical conductivity (S/m) per cell, electrodes as box sides held at a voltage (or cells held at
//! one), insulating everywhere else. Cells outside the conductor are inactive: no current crosses
//! into them. Everything is per metre of depth (a 2D slice of a part that runs on unchanged).
//!
//! Joule heat. The power the current dissipates is the face conductance times the voltage drop
//! squared, g·Δφ², summed over every conducting face; each face's share goes half to each cell beside
//! it (all of it to the free cell on a face to an electrode). So the heat per cell sums exactly to the
//! total Σ V_k·I_k the electrodes deliver (the discrete form of ∫ J·E = ∫ σ|∇φ|²), and in a uniform bar
//! it is σ(V/L)² in every cell, the boundary half-cells included.

use crate::cells::CellGrid;
use crate::elliptic::{Problem, Side, Solution};

pub struct Current {
    pub p: Problem,
}

impl Current {
    /// A box of nx×ny cells, every cell outside the conductor and every side insulating.
    pub fn new(nx: usize, ny: usize, dx: f64, dy: f64) -> Current {
        let mut p = Problem::new(nx, ny, dx, dy);
        p.a = vec![0.0; nx * ny];
        Current { p }
    }

    /// Cell c conducts with σ (S/m).
    pub fn set_conductor(&mut self, c: usize, sigma: f64) {
        self.p.a[c] = sigma.max(0.0);
        self.p.held[c] = f64::NAN;
        self.p.group[c] = -1;
    }

    /// Cell c is part of electrode `k`, held at `v` volts.
    pub fn set_electrode(&mut self, c: usize, k: i32, v: f64) {
        self.p.held[c] = v;
        self.p.group[c] = k;
    }

    /// Box side s (0 −x, 1 +x, 2 −y, 3 +y) is an electrode at `v` volts (None: insulating).
    pub fn set_side(&mut self, s: usize, v: Option<f64>) {
        self.p.side[s] = match v {
            Some(v) => Side::Value(v),
            None => Side::Zero,
        };
    }

    pub fn cells(&self) -> CellGrid {
        self.p.cells()
    }

    pub fn solve(&self) -> CurrentResult {
        let p = &self.p;
        let sol = p.solve();
        let n = p.nx * p.ny;
        let g = p.cells();
        let active = |c: usize| !p.held[c].is_finite() && p.a[c] > 0.0;
        let mut joule = vec![f64::NAN; n];
        let mut power = 0.0;
        for c in 0..n {
            if !active(c) || !sol.u[c].is_finite() {
                continue;
            }
            let mut w = 0.0;
            for d in 0..4 {
                let q = sol.flux[4 * c + d];
                if q == 0.0 {
                    continue;
                }
                let (du, share) = match g.neighbor(c, d) {
                    Some(nb) if p.held[nb].is_finite() => (sol.u[c] - p.held[nb], 1.0),
                    Some(nb) if active(nb) => (sol.u[c] - sol.u[nb], 0.5),
                    Some(_) => (0.0, 0.0),
                    None => match p.side[d] {
                        Side::Value(v) => (sol.u[c] - v, 1.0),
                        _ => (0.0, 0.0), // a prescribed current density: no drop to charge it with
                    },
                };
                w += share * q * du;
            }
            joule[c] = w / p.volume(c);
            power += w;
        }
        let j = sol.flux_density(p);
        CurrentResult { sol, j, joule, power }
    }
}

pub struct CurrentResult {
    pub sol: Solution,
    /// current density J = −σ∇φ per cell (A/m²), NaN outside the conductor
    pub j: Vec<[f64; 2]>,
    /// Joule heat per unit volume (W/m³), NaN outside the conductor
    pub joule: Vec<f64>,
    /// total heat, W per metre of depth (= Σ V·I over the electrodes)
    pub power: f64,
}

impl CurrentResult {
    /// Current into the conductor through box side s, A per metre of depth.
    pub fn side_current(&self, s: usize) -> f64 {
        self.sol.side_out[s]
    }
    /// Current out of electrode k (held cells), A per metre of depth.
    pub fn electrode_current(&self, k: usize) -> f64 {
        self.sol.group_out.get(k).copied().unwrap_or(f64::NAN)
    }
}
