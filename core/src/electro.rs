//! Electrostatics on the shared grid: −∇·(ε₀ε_r ∇φ) = ρ, with conductors held at fixed potentials,
//! dielectrics of relative permittivity ε_r, free charge density ρ (C/m³), and box sides at a fixed
//! potential, insulating (no field across: a symmetry line) or carrying a surface charge σ (C/m²).
//! Solved by the shared elliptic solver (`elliptic`); everything is per metre of depth.
//!
//! The charge on a conductor is the electric flux leaving it (Gauss), summed over its faces with the
//! same face conductances the solve uses, so charges, side charges and the free charge balance exactly.

//!
//! Axisymmetric mode (`Electro::axisymmetric`): the box is a half-plane through a body of revolution,
//! x = r from the axis (the left side), y = z. Every cell is a ring, so the same equation is solved with
//! ring volumes and areas; charges, side charges and energy are then totals for the whole body (C, J),
//! and a sphere or a disc on the axis is modelled as itself rather than as an endless cylinder or slab.
//!
//! Floating conductors (`Electro::set_floating`): an isolated piece of metal carries a fixed charge
//! (0 for an uncharged one) and takes whatever potential that charge gives it; the elliptic solver's
//! floating groups find it.

use crate::elliptic::{Geometry, Problem, Side, Solution};

/// Vacuum permittivity, F/m (CODATA 2018)
pub const EPS0: f64 = 8.854_187_812_8e-12;

pub struct Electro {
    pub p: Problem,
    /// relative permittivity per cell (kept for E = D/ε)
    pub er: Vec<f64>,
}

impl Electro {
    pub fn new(nx: usize, ny: usize, dx: f64, dy: f64) -> Electro {
        let mut p = Problem::new(nx, ny, dx, dy);
        p.a = vec![EPS0; nx * ny];
        Electro { p, er: vec![1.0; nx * ny] }
    }

    /// The same box as a body of revolution about its left side (x = r, y = z). The left side is the
    /// axis: no field crosses it, whatever condition was set there.
    pub fn axisymmetric(nx: usize, ny: usize, dr: f64, dz: f64) -> Electro {
        let mut e = Electro::new(nx, ny, dr, dz);
        e.p.geom = Geometry::Axisymmetric;
        e
    }

    /// Cell c: dielectric with relative permittivity `er` and free charge density `rho` (C/m³).
    pub fn set_dielectric(&mut self, c: usize, er: f64, rho: f64) {
        self.er[c] = er.max(1e-6);
        self.p.a[c] = EPS0 * self.er[c];
        self.p.f[c] = rho;
        self.p.held[c] = f64::NAN;
        self.p.group[c] = -1;
    }

    /// Cell c belongs to conductor `k`, held at potential `v` (V).
    pub fn set_conductor(&mut self, c: usize, k: i32, v: f64) {
        self.p.held[c] = v;
        self.p.group[c] = k;
        self.p.f[c] = 0.0;
    }

    /// Conductor `k` floats: its potential is unknown and its charge is `q` (C/m, or C in round mode).
    /// Its cells are set with `set_conductor` as usual (the potential given there is ignored).
    pub fn set_floating(&mut self, k: i32, q: f64) {
        match self.p.floating.iter_mut().find(|f| f.0 == k) {
            Some(f) => f.1 = q,
            None => self.p.floating.push((k, q)),
        }
    }

    pub fn solve(&self) -> ElectroResult {
        // (axisymmetric: the left side is the axis, a ring of zero area, so its condition never enters)
        let sol = self.p.solve();
        let d = sol.flux_density(&self.p);
        let e = d.iter().zip(&self.er).map(|(dv, &er)| [dv[0] / (EPS0 * er), dv[1] / (EPS0 * er)]).collect();
        // the potential of each conductor (fixed, or found for a floating one)
        let mut v = vec![f64::NAN; sol.group_out.len()];
        for (c, &g) in self.p.group.iter().enumerate() {
            if g >= 0 && self.p.held[c].is_finite() && v[g as usize].is_nan() {
                v[g as usize] = sol.u[c];
            }
        }
        ElectroResult { sol, d, e, v }
    }
}

pub struct ElectroResult {
    pub sol: Solution,
    /// electric displacement D = −ε∇φ per cell (C/m²), NaN in conductors
    pub d: Vec<[f64; 2]>,
    /// electric field E = −∇φ per cell (V/m), NaN in conductors
    pub e: Vec<[f64; 2]>,
    /// potential of each conductor (V): the one it is held at, or the one found for a floating conductor
    pub v: Vec<f64>,
}

impl ElectroResult {
    /// Charge on conductor k per metre of depth (C/m).
    pub fn charge(&self, k: usize) -> f64 {
        self.sol.group_out.get(k).copied().unwrap_or(f64::NAN)
    }
    /// Potential of conductor k (V).
    pub fn potential(&self, k: usize) -> f64 {
        self.v.get(k).copied().unwrap_or(f64::NAN)
    }
    /// Charge on box side s per metre (C/m): the flux into the box through it, i.e. the charge that
    /// a grounded (or charged) side carries.
    pub fn side_charge(&self, s: usize) -> f64 {
        self.sol.side_out[s]
    }
}

/// Side condition from the FFI codes: 0 insulating, 1 fixed potential a (V), 2 surface charge a (C/m²).
pub fn side_of(t: u32, a: f64) -> Side {
    match t {
        1 => Side::Value(a),
        2 => Side::Flux(a),
        _ => Side::Zero,
    }
}

// ---------------------------------------------------------------------------------------------
// Exact solutions used by the validation
// ---------------------------------------------------------------------------------------------

/// A plane capacitor of layers across the gap: layer i spans [s_i, s_{i+1}] (from the plate at
/// potential `v0`, s = 0, to the plate at `v1`, s = H), relative permittivity er_i and uniform free
/// charge density rho_i. Returns φ(s) by integrating D' = ρ, φ' = −D/ε exactly (piecewise quadratic).
pub struct Layered {
    pub edges: Vec<f64>,
    pub er: Vec<f64>,
    pub rho: Vec<f64>,
    pub v0: f64,
    pub v1: f64,
    d0: f64,
}

impl Layered {
    pub fn new(edges: Vec<f64>, er: Vec<f64>, rho: Vec<f64>, v0: f64, v1: f64) -> Layered {
        let mut l = Layered { edges, er, rho, v0, v1, d0: 0.0 };
        // φ(H) is linear in D0: φ(H) = v0 − D0·Σ t/ε − (terms from ρ)
        let at_h = |l: &Layered, d0: f64| l.phi_with(l.edges[l.edges.len() - 1], d0);
        let a = at_h(&l, 0.0);
        let b = at_h(&l, 1.0);
        l.d0 = (v1 - a) / (b - a);
        l
    }

    fn phi_with(&self, s: f64, d0: f64) -> f64 {
        let (mut phi, mut d) = (self.v0, d0);
        for i in 0..self.er.len() {
            let (a, b) = (self.edges[i], self.edges[i + 1]);
            let eps = EPS0 * self.er[i];
            let e = s.min(b) - a;
            if e <= 0.0 {
                break;
            }
            // over the layer D(s) = d + ρ(s − a), φ' = −D/ε
            phi -= (d * e + 0.5 * self.rho[i] * e * e) / eps;
            d += self.rho[i] * (b - a);
            if s <= b {
                break;
            }
        }
        phi
    }

    pub fn phi(&self, s: f64) -> f64 {
        self.phi_with(s, self.d0)
    }

    /// Charge per unit plate area on the plate at s = 0 (C/m²): D leaving it, D(0).
    pub fn sigma0(&self) -> f64 {
        self.d0
    }

    /// Capacitance per unit plate area, F/m² (no free charge): 1/Σ(t_i/ε_i).
    pub fn capacitance(&self) -> f64 {
        1.0 / (0..self.er.len()).map(|i| (self.edges[i + 1] - self.edges[i]) / (EPS0 * self.er[i])).sum::<f64>()
    }
}

/// Coaxial capacitor: inner conductor radius `a` at potential `va`, outer radius `b` at `vb`,
/// filled with ε_r: φ(r) and the capacitance per metre 2πε/ln(b/a).
pub fn coax_phi(r: f64, a: f64, b: f64, va: f64, vb: f64) -> f64 {
    vb + (va - vb) * (b / r).ln() / (b / a).ln()
}

pub fn coax_capacitance(a: f64, b: f64, er: f64) -> f64 {
    2.0 * std::f64::consts::PI * EPS0 * er / (b / a).ln()
}

/// Spherical capacitor: inner sphere radius `a` at `va`, outer sphere radius `b` at `vb`, filled with ε_r:
/// φ(ρ) at distance ρ from the centre.
pub fn sphere_phi(rho: f64, a: f64, b: f64, va: f64, vb: f64) -> f64 {
    vb + (va - vb) * (1.0 / rho - 1.0 / b) / (1.0 / a - 1.0 / b)
}

/// Capacitance of that spherical capacitor, 4πε ab/(b − a) (F); b = ∞ gives the isolated sphere 4πεa.
pub fn sphere_capacitance(a: f64, b: f64, er: f64) -> f64 {
    let k = 4.0 * std::f64::consts::PI * EPS0 * er;
    if b.is_finite() {
        k * a * b / (b - a)
    } else {
        k * a
    }
}

/// A floating slab (an uncharged or charged metal plate across the whole width) in a plane capacitor:
/// plates at s = 0 (potential `v0`) and s = `h` (`v1`), the slab from s = `a` to `a + t`, ε_r `er` in both
/// gaps, carrying charge `q` per unit plate area (C/m²). The slab's potential: the two gaps are capacitors
/// ε/a and ε/b (b = h − a − t) meeting at the slab, so q = (ε/a)(V − v0) + (ε/b)(V − v1).
pub fn floating_slab_v(a: f64, t: f64, h: f64, v0: f64, v1: f64, q: f64, er: f64) -> f64 {
    let (eps, b) = (EPS0 * er, h - a - t);
    (q + eps * v0 / a + eps * v1 / b) / (eps / a + eps / b)
}

/// A floating metal tube (radii c < d) between the conductors of a coaxial capacitor (inner radius a at
/// `va`, outer radius b at `vb`), ε_r `er` throughout, carrying charge `q` per metre: its potential from the
/// two coaxial gaps in series, q = C₁(V − va) + C₂(V − vb), C₁ = 2πε/ln(c/a), C₂ = 2πε/ln(b/d).
pub fn floating_tube_v(a: f64, c: f64, d: f64, b: f64, va: f64, vb: f64, q: f64, er: f64) -> f64 {
    let (c1, c2) = (coax_capacitance(a, c, er), coax_capacitance(d, b, er));
    (q + c1 * va + c2 * vb) / (c1 + c2)
}

/// A floating metal sphere of radius a carrying charge `q` (C), centred inside a grounded sphere of
/// radius b: V = q/(4πε)·(1/a − 1/b), i.e. q over the spherical capacitance.
pub fn floating_sphere_v(a: f64, b: f64, q: f64, er: f64) -> f64 {
    q / sphere_capacitance(a, b, er)
}
