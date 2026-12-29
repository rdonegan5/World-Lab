//! Magnetostatics in 2D on the shared grid: every slice along z is the same (long wires, coils seen
//! end-on, cables, shields, magnets). The unknown is the z-component of the vector potential A
//! (Wb/m), with B = ∇×(A ẑ) = (∂A/∂y, −∂A/∂x). Ampère's law ∇×H = J with H = ν(B − B_r) gives
//!
//!   −∇·(ν ∇A) = J_z + (∇×(ν B_r))_z,      ν = 1/(μ₀μ_r),
//!
//! a variable-coefficient Poisson problem, solved by the shared elliptic solver (`elliptic`) with
//! a = ν per cell and f = J + the magnets' equivalent currents. J is the current density along z
//! (A/m²); B_r the remanent flux density of a permanent magnet (T, in the plane), μ_r its recoil
//! permeability. The magnets' term is integrated over each cell by the divergence theorem, ∫∇×M dA =
//! ∮ (M_y n_x − M_x n_y) dl with M = ν B_r averaged onto each face: a uniform magnet is a sheet of
//! current round its outline, shared by the cells on both sides of it.
//!
//! Lines of constant A are field lines, and A(p) − A(q) is the flux per metre of depth crossing any
//! curve from q to p. Box sides: A fixed (the field runs along the side; a flux line) or zero normal
//! derivative (the field crosses the side at right angles: a symmetry plane or the face of ideal
//! iron). At least one side must fix A. Everything is per metre of depth.

use crate::elliptic::{Problem, Side, Solution};

/// Vacuum permeability, H/m (CODATA 2018: 1.256 637 062 12 × 10⁻⁶)
pub const MU0: f64 = 1.256_637_062_12e-6;

pub struct Magneto {
    pub p: Problem,
    /// relative permeability per cell
    pub mur: Vec<f64>,
    /// current density J_z per cell (A/m²)
    pub j: Vec<f64>,
    /// remanent flux density per cell (T, [x, y]); zero outside magnets
    pub br: Vec<[f64; 2]>,
}

impl Magneto {
    pub fn new(nx: usize, ny: usize, dx: f64, dy: f64) -> Magneto {
        let n = nx * ny;
        let mut p = Problem::new(nx, ny, dx, dy);
        p.a = vec![1.0 / MU0; n];
        p.side = [Side::Value(0.0); 4];
        Magneto { p, mur: vec![1.0; n], j: vec![0.0; n], br: vec![[0.0; 2]; n] }
    }

    /// Cell c: relative permeability `mur`, current density `jz` (A/m²) and remanence `br` (T).
    pub fn set(&mut self, c: usize, mur: f64, jz: f64, br: [f64; 2]) {
        self.mur[c] = if mur.is_finite() { mur.max(1e-6) } else { 1.0 };
        self.p.a[c] = 1.0 / (MU0 * self.mur[c]);
        self.j[c] = if jz.is_finite() { jz } else { 0.0 };
        self.br[c] = [if br[0].is_finite() { br[0] } else { 0.0 }, if br[1].is_finite() { br[1] } else { 0.0 }];
    }

    /// The magnets' equivalent current per cell (A/m², the cell average of ∇×(ν B_r)): the face values of
    /// M = ν B_r are the mean of the two cells; on a box side the cell's own value (the magnet runs on).
    pub fn magnet_current(&self) -> Vec<f64> {
        let (nx, ny, dx, dy) = (self.p.nx, self.p.ny, self.p.dx, self.p.dy);
        let m: Vec<[f64; 2]> = (0..nx * ny).map(|c| [self.br[c][0] * self.p.a[c], self.br[c][1] * self.p.a[c]]).collect();
        if m.iter().all(|v| v[0] == 0.0 && v[1] == 0.0) {
            return vec![0.0; nx * ny];
        }
        let mut out = vec![0.0; nx * ny];
        for jy in 0..ny {
            for ix in 0..nx {
                let c = jy * nx + ix;
                let face = |o: Option<usize>, k: usize| match o {
                    Some(nb) => 0.5 * (m[c][k] + m[nb][k]),
                    None => m[c][k],
                };
                let (w, e) = (face(ix.checked_sub(1).map(|i| jy * nx + i), 1), face((ix + 1 < nx).then(|| c + 1), 1));
                let (s, n) = (face(jy.checked_sub(1).map(|j| j * nx + ix), 0), face((jy + 1 < ny).then(|| c + nx), 0));
                // ∮ (M_y n_x − M_x n_y) dl over the cell, per unit area
                out[c] = ((e - w) * dy - (n - s) * dx) / (dx * dy);
            }
        }
        out
    }

    pub fn solve(&self) -> MagnetoResult {
        let mut p = self.p.clone();
        let jm = self.magnet_current();
        for c in 0..p.nx * p.ny {
            p.f[c] = self.j[c] + jm[c];
        }
        let sol = p.solve();
        let fd = sol.flux_density(&p);
        // fd = ν·(−∂A/∂x, −∂A/∂y) with the gradients on each cell's own side of its faces: B = (∂A/∂y, −∂A/∂x)
        let b: Vec<[f64; 2]> = fd.iter().zip(&p.a).map(|(q, &a)| [-q[1] / a, q[0] / a]).collect();
        let h: Vec<[f64; 2]> = b.iter().enumerate().map(|(c, bv)| [p.a[c] * (bv[0] - self.br[c][0]), p.a[c] * (bv[1] - self.br[c][1])]).collect();
        let current: f64 = self.j.iter().sum::<f64>() * p.dx * p.dy;
        // magnetic co-energy-free form for linear media without magnets: ½∫ν|∇A|² = ½∫B·H (J/m)
        let energy = sol.energy;
        // Ampère round the box: what crosses the sides plus every current inside adds up to zero; relative to
        // the total current flowing either way (the net is often zero: a coil goes in and comes back)
        let gross: f64 = p.f.iter().map(|v| v.abs()).sum::<f64>() * p.dx * p.dy;
        let net: f64 = sol.side_out.iter().sum::<f64>() + sol.source;
        let balance = if gross > 0.0 { net.abs() / gross } else { 0.0 };
        MagnetoResult { sol, b, h, current, energy, jm, balance }
    }
}

pub struct MagnetoResult {
    pub sol: Solution,
    /// flux density B per cell (T)
    pub b: Vec<[f64; 2]>,
    /// field strength H = ν(B − B_r) per cell (A/m)
    pub h: Vec<[f64; 2]>,
    /// net current through the box along z (A)
    pub current: f64,
    /// ½∫ν|∇A|² per metre of depth (J/m): the stored magnetic energy when there are no magnets
    pub energy: f64,
    /// the magnets' equivalent current density per cell (A/m²)
    pub jm: Vec<f64>,
    /// Ampère round the box: |Σ side fluxes + Σ currents| / Σ |currents| (0 = conserved exactly)
    pub balance: f64,
}

/// Side condition from the FFI codes: 0 the field crosses at right angles (∂A/∂n = 0), 1 A fixed at a (Wb/m),
/// 2 a sheet current along the side, a = H_t (A/m) (prescribed ν∂A/∂n).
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

/// |B| of a coaxial cable or a toroid's cross-section, current I up the inner conductor (r < a) and
/// back down the outer one (b < r < c), uniform in each, non-magnetic: Ampère on circles.
pub fn coax_b(r: f64, a: f64, b: f64, c: f64, i: f64) -> f64 {
    let k = MU0 * i / (2.0 * std::f64::consts::PI);
    if r < a {
        k * r / (a * a)
    } else if r < b {
        k / r
    } else if r < c {
        k / r * (c * c - r * r) / (c * c - b * b)
    } else {
        0.0
    }
}

/// Inductance per metre of that coax, from its stored energy ½LI² = ∫B²/(2μ₀) dA: the textbook
/// μ₀/2π [¼ + ln(b/a) + c⁴ ln(c/b)/(c² − b²)² − (3c² − b²)/(4(c² − b²))].
pub fn coax_inductance(a: f64, b: f64, c: f64) -> f64 {
    let (c2, b2) = (c * c, b * b);
    MU0 / (2.0 * std::f64::consts::PI) * (0.25 + (b / a).ln() + c2 * c2 * (c / b).ln() / ((c2 - b2) * (c2 - b2)) - (3.0 * c2 - b2) / (4.0 * (c2 - b2)))
}

/// A cylindrical shell of permeability μ_r (inner radius a, outer b; a = 0 for a solid rod) in a uniform
/// field B₀ across it: the field inside the hole is uniform, B₀·4μ_r b²/((μ_r+1)²b² − (μ_r−1)²a²)
/// (for a solid rod, inside the rod: B₀·2μ_r/(μ_r+1)).
pub fn shield_factor(mur: f64, a: f64, b: f64) -> f64 {
    if a <= 0.0 {
        return 2.0 * mur / (mur + 1.0);
    }
    4.0 * mur * b * b / ((mur + 1.0).powi(2) * b * b - (mur - 1.0).powi(2) * a * a)
}

/// A long round permanent magnet magnetised across its axis (remanence B_r, recoil permeability μ_r) in
/// empty space: the field inside is uniform and along B_r, of size B_r/(μ_r + 1).
pub fn magnet_rod_b(br: f64, mur: f64) -> f64 {
    br / (mur + 1.0)
}
