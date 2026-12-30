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
//!
//! Axisymmetric mode (`Magneto::axisymmetric`): round coils, loops, solenoids and rod magnets about the
//! left side of the box (x = r, y = z). The current runs round the axis (J_φ, A/m², + = into the page
//! on the right of the axis, i.e. anticlockwise seen from +z), and the unknown is the flux function
//! ψ = r·A_φ, with B_r = −(1/r)∂ψ/∂z, B_z = (1/r)∂ψ/∂r. Ampère's law becomes
//!
//!   −∂/∂r(ν/r ∂ψ/∂r) − ∂/∂z(ν/r ∂ψ/∂z) = J_φ + (∇×(ν B_r))_φ,      ψ = 0 on the axis,
//!
//! a plain 2D problem with coefficient ν/r (`Geometry::AxisFlux`). 2πψ is the flux through the circle of
//! radius r at height z (Wb), so its contours are field lines; energy is for the whole body (J).

use crate::elliptic::{Geometry, Problem, Side, Solution};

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

    /// The box as a body of revolution about its left side (x = r, y = z); `j` is then J_φ and `br` is
    /// [B_r, B_z]. The left side is the axis (ψ = 0) whatever condition is set there.
    pub fn axisymmetric(nx: usize, ny: usize, dr: f64, dz: f64) -> Magneto {
        let mut m = Magneto::new(nx, ny, dr, dz);
        m.p.geom = Geometry::AxisFlux;
        m
    }

    #[inline]
    fn axis(&self) -> bool {
        self.p.geom != Geometry::Planar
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
                // round the axis: (∇×M)_φ = ∂M_r/∂z − ∂M_z/∂r, the opposite sign (φ points into the page)
                if self.axis() {
                    out[c] = -out[c];
                }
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
        let axis = self.axis();
        if axis {
            p.side[0] = Side::Value(0.0); // ψ = 0 on the axis
        }
        let sol = p.solve();
        let fd = sol.flux_density(&p);
        // planar: fd = ν·(−∂A/∂x, −∂A/∂y) with the gradients on each cell's own side of its faces: B = (∂A/∂y, −∂A/∂x).
        // round the axis: fd = (ν/r)·(−∂ψ/∂r, −∂ψ/∂z), B = (−(1/r)∂ψ/∂z, (1/r)∂ψ/∂r): the same with the sign turned
        let sgn = if axis { -1.0 } else { 1.0 };
        let b: Vec<[f64; 2]> = fd.iter().zip(&p.a).map(|(q, &a)| [-sgn * q[1] / a, sgn * q[0] / a]).collect();
        let h: Vec<[f64; 2]> = b.iter().enumerate().map(|(c, bv)| [p.a[c] * (bv[0] - self.br[c][0]), p.a[c] * (bv[1] - self.br[c][1])]).collect();
        let current: f64 = self.j.iter().sum::<f64>() * p.dx * p.dy;
        // magnetic co-energy-free form for linear media without magnets: ½∫ν|∇A|² = ½∫B·H (J/m);
        // round the axis ½∫(ν/r)|∇ψ|² dr dz is the energy per radian, so 2π times it for the body (J)
        let energy = if axis { 2.0 * std::f64::consts::PI * sol.energy } else { sol.energy };
        // Ampère round the box: what crosses the sides plus every current inside adds up to zero; relative to
        // the total current flowing either way (the net is often zero: a coil goes in and comes back)
        let gross: f64 = p.f.iter().map(|v| v.abs()).sum::<f64>() * p.dx * p.dy;
        let net: f64 = sol.side_out.iter().sum::<f64>() + sol.source;
        let balance = if gross > 0.0 { net.abs() / gross } else { 0.0 };
        MagnetoResult { sol, b, h, current, energy, jm, balance, axis }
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
    /// solved round the axis (sol.u is ψ = r·A_φ)
    pub axis: bool,
}

impl MagnetoResult {
    /// The potential shown on the page: A_z (Wb/m) in a planar slice; round the axis the flux 2πψ (Wb)
    /// through the circle of radius r at that height. Its contours are field lines in both.
    pub fn potential(&self, c: usize) -> f64 {
        if self.axis {
            2.0 * std::f64::consts::PI * self.sol.u[c]
        } else {
            self.sol.u[c]
        }
    }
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

/// B_z on the axis of a round coil of rectangular cross-section (radii r1..r2, heights z1..z2) carrying a
/// uniform current density J round the axis (A/m²; total ampere-turns J·(r2−r1)·(z2−z1)), in empty space,
/// at height z. Exact: the loop formula μ₀Ia²/2(a²+d²)^{3/2} integrated over the section,
/// B = μ₀J/2 [F(z − z1) − F(z − z2)], F(d) = d·ln((r2 + √(r2²+d²))/(r1 + √(r1²+d²))). Covers a thin loop,
/// a Helmholtz pair (sum two) and a finite solenoid.
pub fn coil_axis_b(r1: f64, r2: f64, z1: f64, z2: f64, j: f64, z: f64) -> f64 {
    let f = |d: f64| {
        if d == 0.0 {
            0.0
        } else {
            d * ((r2 + (r2 * r2 + d * d).sqrt()) / (r1 + (r1 * r1 + d * d).sqrt())).ln()
        }
    };
    0.5 * MU0 * j * (f(z - z1) - f(z - z2))
}

/// B on the axis of a thin loop of radius a carrying current I, at distance d from its plane (T).
pub fn loop_axis_b(a: f64, i: f64, d: f64) -> f64 {
    MU0 * i * a * a / (2.0 * (a * a + d * d).powf(1.5))
}
