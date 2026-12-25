//! Incompressible Navier–Stokes on the cell grid:
//! ∂u/∂t + ∇·(u u) = −∇p + ν∇²u, ∇·u = 0 (p is pressure / density).
//!
//! MAC staggering: u on vertical faces, v on horizontal faces, p in cells. Advection is
//! conservative with MUSCL reconstruction (van Leer limiter: second order where the
//! flow is smooth, no wiggles at fronts); diffusion is the 5-point Laplacian. Time:
//! Heun (SSP-RK2) with a pressure projection at each stage; the pressure Poisson
//! equation is solved with IC(0)-preconditioned CG, warm-started from the last pressure.
//!
//! Cells marked solid are obstacles (no-slip, staircase). Domain sides: wall, inflow
//! (uniform normal speed), outflow (zero gradient, p = 0), moving wall (tangential
//! speed), slip (symmetry plane) and periodic (left↔right or bottom↔top wrap round; set on
//! one side of a pair, both become periodic).

use crate::sparse::{bicgstab, pcg, Csr, Ilu0, Mg, Mic0, Precond};

pub const XM: usize = 0;
pub const XP: usize = 1;
pub const YM: usize = 2;
pub const YP: usize = 3;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Side {
    Wall,
    /// Uniform speed into the domain.
    Inflow(f64),
    Outflow,
    /// Wall sliding along itself: +x on bottom/top, +y on left/right.
    Moving(f64),
    Slip,
    /// Wraps round to the opposite side (which is then periodic too).
    Periodic,
}

/// Pressure preconditioner: multigrid from this many fluid cells up, else MIC(0).
pub const MG_MIN: usize = 600;

enum PressPre {
    Mic(Mic0),
    Mg(Mg),
}
impl Precond for PressPre {
    fn apply(&self, r: &[f64], z: &mut [f64]) {
        match self {
            PressPre::Mic(m) => m.apply(r, z),
            PressPre::Mg(m) => m.apply(r, z),
        }
    }
}

const ACTIVE: u8 = 0;
const FIXED: u8 = 1;
const OUT: u8 = 2;
const HALF: u8 = 3; // fluid on one side, obstacle on the other: zero normal velocity on the face
const BURIED: u8 = 4; // inside an obstacle: mirrored (no-slip) when a fluid face needs it
const PER: u8 = 5; // last face of a periodic direction: a copy of the first (the same face)

pub struct Flow {
    pub nx: usize,
    pub ny: usize,
    pub dx: f64,
    pub dy: f64,
    pub nu: f64,
    pub solid: Vec<bool>,
    pub side: [Side; 4],
    /// u on vertical faces, index j·(nx+1)+i
    pub u: Vec<f64>,
    /// v on horizontal faces, index j·nx+i
    pub v: Vec<f64>,
    /// kinematic pressure in cells
    pub p: Vec<f64>,
    pub t: f64,
    pub dt: f64,
    pub steps: u64,
    pub cg_iters: u64,
    pub solves: u64,
    pub max_div: f64,
    /// max |Δu|/Δt of the last step: how far from steady
    pub resid: f64,
    /// Courant number used for the time step
    pub cfl: f64,
    /// Temperature carried by the flow (forced convection), off unless `set_heat` is called.
    pub heat: bool,
    /// thermal diffusivity of the fluid, m²/s
    pub alpha: f64,
    /// cell temperatures; obstacle cells hold their (fixed) surface temperature
    pub temp: Vec<f64>,
    /// side temperatures (left, right, bottom, top): inflow temperature, or a fixed wall
    /// temperature; NaN = insulated wall. Ignored on outflow and slip sides.
    pub side_t: [f64; 4],
    /// max |ΔT|/Δt of the last step (K/s)
    pub tresid: f64,
    /// buoyancy (natural convection): gravity in −y (m/s²), expansion coefficient (1/K),
    /// reference temperature (°C); off while gravity · beta = 0
    pub gravity: f64,
    pub beta: f64,
    pub t_ref: f64,
    /// Implicit diffusion (viscosity and heat conduction, Crank–Nicolson within the Heun
    /// steps, incremental pressure): the time step is then limited by the flow speed only.
    pub implicit: bool,
    /// Choose per step: implicit diffusion only when it allows at least twice the explicit
    /// step (it costs more per step); sets `implicit` before each step of `advance_to`.
    pub auto: bool,
    /// CG iterations spent on the implicit diffusion solves
    pub diff_iters: u64,
    /// Conjugate heat: per cell, an obstacle cell's conductivity relative to the fluid's
    /// (k/k_f; NaN = the cell holds its temperature, the default), its heat capacity per
    /// volume relative to the fluid's (ρc/(ρc)_f) and its heat source q'''/(ρc)_f (K/s).
    /// Empty = every obstacle cell holds its temperature. See `set_conduction`.
    pub kr: Vec<f64>,
    pub cr: Vec<f64>,
    pub src: Vec<f64>,
    /// Uniform driving force per unit mass (m/s², +x, +y): a mean pressure drop along a periodic
    /// direction, −(1/ρ)·Δp/L. Zero by default.
    pub force: [f64; 2],
    /// Inflow sides with the developed parabolic profile 6·w·s(1 − s) across the side (same mean
    /// speed w, peak 1.5·w) instead of a uniform one; read by `configure`. All false by default.
    pub profile: [bool; 4],
    /// temperature fluxes with first-order upwind faces instead of MUSCL (the linear operator
    /// used to precondition the direct steady solve)
    t_up: bool,
    uop: Option<DiffOp>,
    vop: Option<DiffOp>,
    top: Option<DiffOp>,
    uk: Vec<u8>,
    vk: Vec<u8>,
    ufix: Vec<f64>,
    vfix: Vec<f64>,
    row: Vec<usize>,
    cells: Vec<usize>,
    sys: Option<(Csr, PressPre)>,
    comp: Vec<usize>,
    comp_closed: Vec<bool>,
    /// Smooth obstacle outlines (cut-cell immersed boundary): a level set at the (nx+1)·(ny+1)
    /// cell corners, negative inside obstacles (a signed distance), read by `configure`. Empty =
    /// obstacles are the staircase of `solid` cells. See `set_outline`.
    phi: Vec<f64>,
    /// smallest wall distance (in face spacings) the no-slip ghost uses (outline mode)
    pub theta_min: f64,
    /// pressure-projection weight of each u / v face: its open fraction (outline mode), else 1
    wu: Vec<f64>,
    wv: Vec<f64>,
    /// cells carrying a pressure: fluid cells and (outline mode) cut cells with an open face
    pcell: Vec<bool>,
    /// largest viscous operator diagonal relative to the plain 5-point one (≥ 1; outline mode
    /// raises it near walls closer than a face spacing): limits the explicit step
    stiff: f64,
    /// (u, v) change per second of the last two steps, and the step before the last (∂u/∂t for
    /// `outline_force`)
    du: Vec<f64>,
    dv: Vec<f64>,
    du0: Vec<f64>,
    dv0: Vec<f64>,
    dt0: f64,
}

#[inline]
fn vl(a: f64, b: f64) -> f64 {
    if a * b <= 0.0 {
        0.0
    } else {
        2.0 * a * b / (a + b)
    }
}
/// Value on the face between q0 and q1, upwinded by the transport velocity w.
#[inline]
fn face(qm: f64, q0: f64, q1: f64, q2: f64, w: f64) -> f64 {
    if w >= 0.0 {
        q0 + 0.5 * vl(q0 - qm, q1 - q0)
    } else {
        q1 - 0.5 * vl(q1 - q0, q2 - q1)
    }
}


/// The diffusion operator on a set of unknowns (active velocity faces, or fluid and
/// conducting cells): ∇·(κ∇q) at unknown r = (−(K q)[r] + b[r]) / m[r], with K symmetric
/// positive (semi)definite, b holding the boundary values (fixed faces, moving walls,
/// wall and body temperatures) and m the relative heat capacity (1 for the fluid).
struct DiffOp {
    k: Csr,
    b: Vec<f64>,
    m: Vec<f64>,
    /// array index of each unknown
    idx: Vec<usize>,
}

impl DiffOp {
    /// out[idx] += c · ∇²q
    fn add_lap(&self, q: &[f64], c: f64, out: &mut [f64]) {
        let x: Vec<f64> = self.idx.iter().map(|&k| q[k]).collect();
        let mut y = vec![0.0; x.len()];
        self.k.mul(&x, &mut y);
        for (r, &k) in self.idx.iter().enumerate() {
            out[k] += c * (self.b[r] - y[r]) / self.m[r];
        }
    }
    /// Replace q by the solution of q_new − s ∇²q_new = q (s = θ·dt·diffusivity).
    fn solve(&self, q: &mut [f64], s: f64) -> usize {
        if s <= 0.0 || self.idx.is_empty() {
            return 0;
        }
        // Jacobi-preconditioned CG on (M + s K) x = M q + s b, matrix-free (no copy of K)
        let n = self.idx.len();
        let (k, m) = (&self.k, &self.m);
        let dinv: Vec<f64> = (0..n).map(|i| 1.0 / (m[i] + s * k.val[k.diag[i]])).collect();
        let amul = |x: &[f64], y: &mut [f64]| {
            k.mul(x, y);
            for i in 0..n {
                y[i] = m[i] * x[i] + s * y[i];
            }
        };
        let rhs: Vec<f64> = self.idx.iter().enumerate().map(|(r, &c)| m[r] * q[c] + s * self.b[r]).collect();
        let mut x: Vec<f64> = self.idx.iter().map(|&c| q[c]).collect();
        let bn = rhs.iter().map(|v| v * v).sum::<f64>().sqrt();
        let mut r = vec![0.0; n];
        amul(&x, &mut r);
        for i in 0..n {
            r[i] = rhs[i] - r[i];
        }
        // relative to the right-hand side, and also to this step's own change (the initial
        // residual): a temperature of 20 °C changing by 1e-6 K needs the second, or solver
        // noise swamps the slow approach to a steady state (and the heat balance there)
        let r0 = r.iter().map(|v| v * v).sum::<f64>().sqrt();
        let tol = (1e-9 * bn).min((1e-8 * r0).max(1e-14 * bn));
        let mut it = 0;
        if r0 > tol {
            let mut z: Vec<f64> = (0..n).map(|i| r[i] * dinv[i]).collect();
            let mut p = z.clone();
            let mut ap = vec![0.0; n];
            let mut rz: f64 = r.iter().zip(&z).map(|(a, b)| a * b).sum();
            while it < 4 * n + 100 {
                it += 1;
                amul(&p, &mut ap);
                let al = rz / p.iter().zip(&ap).map(|(a, b)| a * b).sum::<f64>();
                let mut rn = 0.0;
                for i in 0..n {
                    x[i] += al * p[i];
                    r[i] -= al * ap[i];
                    rn += r[i] * r[i];
                }
                if rn.sqrt() <= tol {
                    break;
                }
                for i in 0..n {
                    z[i] = r[i] * dinv[i];
                }
                let rz2: f64 = r.iter().zip(&z).map(|(a, b)| a * b).sum();
                let be = rz2 / rz;
                rz = rz2;
                for i in 0..n {
                    p[i] = z[i] + be * p[i];
                }
            }
        }
        for (r, &c) in self.idx.iter().enumerate() {
            q[c] = x[r];
        }
        it
    }
}

impl Flow {
    pub fn new(nx: usize, ny: usize, dx: f64, dy: f64) -> Flow {
        let mut f = Flow {
            nx,
            ny,
            dx,
            dy,
            nu: 1e-6,
            solid: vec![false; nx * ny],
            side: [Side::Wall; 4],
            u: vec![0.0; (nx + 1) * ny],
            v: vec![0.0; nx * (ny + 1)],
            p: vec![0.0; nx * ny],
            t: 0.0,
            dt: 0.0,
            steps: 0,
            cg_iters: 0,
            solves: 0,
            max_div: 0.0,
            resid: 0.0,
            cfl: 0.8,
            heat: false,
            alpha: 0.0,
            temp: vec![0.0; nx * ny],
            side_t: [f64::NAN; 4],
            tresid: 0.0,
            gravity: 0.0,
            beta: 0.0,
            t_ref: 0.0,
            implicit: false,
            auto: false,
            diff_iters: 0,
            kr: vec![],
            cr: vec![],
            src: vec![],
            force: [0.0; 2],
            profile: [false; 4],
            t_up: false,
            uop: None,
            vop: None,
            top: None,
            uk: vec![],
            vk: vec![],
            ufix: vec![],
            vfix: vec![],
            row: vec![],
            cells: vec![],
            sys: None,
            comp: vec![],
            comp_closed: vec![],
            phi: vec![],
            theta_min: 0.1,
            wu: vec![],
            wv: vec![],
            pcell: vec![],
            stiff: 1.0,
            du: vec![],
            dv: vec![],
            du0: vec![],
            dv0: vec![],
            dt0: 0.0,
        };
        f.configure(vec![false; nx * ny], [Side::Wall; 4], 1e-6, false);
        f
    }

    #[inline]
    fn ui(&self, i: usize, j: usize) -> usize {
        j * (self.nx + 1) + i
    }
    #[inline]
    fn vi(&self, i: usize, j: usize) -> usize {
        j * self.nx + i
    }

    #[inline]
    fn px(&self) -> bool {
        self.side[XM] == Side::Periodic
    }
    #[inline]
    fn py(&self) -> bool {
        self.side[YM] == Side::Periodic
    }
    /// Periodic directions: copy the first face onto the last (they are the same face).
    fn sync(&self, u: &mut [f64], v: &mut [f64]) {
        let (nx, ny) = (self.nx, self.ny);
        if self.px() {
            for j in 0..ny {
                u[self.ui(nx, j)] = u[self.ui(0, j)];
            }
        }
        if self.py() {
            for i in 0..nx {
                v[self.vi(i, ny)] = v[self.vi(i, 0)];
            }
        }
    }
    /// Cell (i, j) with periodic wrap-round; None outside a non-periodic side.
    #[inline]
    fn wrap(&self, i: isize, j: isize) -> Option<(usize, usize)> {
        let (nx, ny) = (self.nx as isize, self.ny as isize);
        let i = if self.px() { i.rem_euclid(nx) } else { i };
        let j = if self.py() { j.rem_euclid(ny) } else { j };
        (i >= 0 && j >= 0 && i < nx && j < ny).then_some((i as usize, j as usize))
    }

    /// Start the Taylor–Green vortices on a box with both directions periodic:
    /// u = A sin(ax) cos(by), v = −(A a/b) cos(ax) sin(by), a = 2π/W, b = 2π/H (fluid at rest
    /// elsewhere is not touched: meant for an empty periodic box). Resets the time.
    pub fn taylor_green(&mut self, amp: f64) {
        let (nx, ny, dx, dy) = (self.nx, self.ny, self.dx, self.dy);
        let (a, b) = (2.0 * std::f64::consts::PI / (nx as f64 * dx), 2.0 * std::f64::consts::PI / (ny as f64 * dy));
        for j in 0..ny {
            for i in 0..=nx {
                let (x, y) = (i as f64 * dx, (j as f64 + 0.5) * dy);
                self.u[j * (nx + 1) + i] = amp * (a * x).sin() * (b * y).cos();
            }
        }
        for j in 0..=ny {
            for i in 0..nx {
                let (x, y) = ((i as f64 + 0.5) * dx, j as f64 * dy);
                self.v[j * nx + i] = -amp * a / b * (a * x).cos() * (b * y).sin();
            }
        }
        // the exact pressure, so the first projection starts from the right one
        for j in 0..ny {
            for i in 0..nx {
                let (x, y) = ((i as f64 + 0.5) * dx, (j as f64 + 0.5) * dy);
                self.p[j * nx + i] = -0.25 * amp * amp * ((2.0 * a * x).cos() + (a * a / (b * b)) * (2.0 * b * y).cos());
            }
        }
        self.t = 0.0;
        self.steps = 0;
        self.resid = 0.0;
    }

    /// Max |velocity − exact Taylor–Green| over all faces at the current time, divided by the
    /// exact amplitude at that time (A e^{−ν(a²+b²)t}); and that amplitude.
    pub fn taylor_green_error(&self, amp: f64) -> (f64, f64) {
        let (nx, ny, dx, dy) = (self.nx, self.ny, self.dx, self.dy);
        let (a, b) = (2.0 * std::f64::consts::PI / (nx as f64 * dx), 2.0 * std::f64::consts::PI / (ny as f64 * dy));
        let am = amp * (-self.nu * (a * a + b * b) * self.t).exp();
        let mut e = 0.0f64;
        for j in 0..ny {
            for i in 0..=nx {
                let (x, y) = (i as f64 * dx, (j as f64 + 0.5) * dy);
                e = e.max((self.u[j * (nx + 1) + i] - am * (a * x).sin() * (b * y).cos()).abs());
            }
        }
        for j in 0..=ny {
            for i in 0..nx {
                let (x, y) = ((i as f64 + 0.5) * dx, j as f64 * dy);
                e = e.max((self.v[j * nx + i] + am * a / b * (a * x).cos() * (b * y).sin()).abs());
            }
        }
        (e / am.abs().max(1e-300), am)
    }

    /// Set obstacles, sides and viscosity. `keep` keeps the velocity and time.
    pub fn configure(&mut self, solid: Vec<bool>, side: [Side; 4], nu: f64, keep: bool) {
        let (nx, ny) = (self.nx, self.ny);
        assert_eq!(solid.len(), nx * ny);
        let mut side = side;
        for (a, b) in [(XM, XP), (YM, YP)] {
            if side[a] == Side::Periodic || side[b] == Side::Periodic {
                (side[a], side[b]) = (Side::Periodic, Side::Periodic);
            }
        }
        let (px, py) = (side[XM] == Side::Periodic, side[YM] == Side::Periodic);
        if solid != self.solid {
            // conduction is set per obstacle cell: a new mask needs `set_conduction` again
            (self.kr, self.cr, self.src) = (vec![], vec![], vec![]);
            self.top = None;
        }
        let mut uk = vec![ACTIVE; (nx + 1) * ny];
        let mut ufix = vec![0.0; (nx + 1) * ny];
        for j in 0..ny {
            for i in 0..=nx {
                let k = j * (nx + 1) + i;
                if px && i == nx {
                    uk[k] = PER;
                    continue;
                }
                let l = if px && i == 0 { Some(solid[j * nx + nx - 1]) } else { (i > 0).then(|| solid[j * nx + i - 1]) };
                let r = (i < nx).then(|| solid[j * nx + i]);
                uk[k] = match (l, r) {
                    (Some(a), Some(b)) => {
                        if a && b {
                            BURIED
                        } else if a || b {
                            HALF
                        } else {
                            ACTIVE
                        }
                    }
                    (None, Some(true)) | (Some(true), None) => BURIED,
                    (None, _) => match side[XM] {
                        Side::Inflow(w) => {
                            ufix[k] = w * self.shape(XM, j);
                            FIXED
                        }
                        Side::Outflow => OUT,
                        _ => FIXED,
                    },
                    (Some(_), None) => match side[XP] {
                        Side::Inflow(w) => {
                            ufix[k] = -w * self.shape(XP, j);
                            FIXED
                        }
                        Side::Outflow => OUT,
                        _ => FIXED,
                    },
                };
            }
        }
        let mut vk = vec![ACTIVE; nx * (ny + 1)];
        let mut vfix = vec![0.0; nx * (ny + 1)];
        for j in 0..=ny {
            for i in 0..nx {
                let k = j * nx + i;
                if py && j == ny {
                    vk[k] = PER;
                    continue;
                }
                let b = if py && j == 0 { Some(solid[(ny - 1) * nx + i]) } else { (j > 0).then(|| solid[(j - 1) * nx + i]) };
                let t = (j < ny).then(|| solid[j * nx + i]);
                vk[k] = match (b, t) {
                    (Some(a), Some(c)) => {
                        if a && c {
                            BURIED
                        } else if a || c {
                            HALF
                        } else {
                            ACTIVE
                        }
                    }
                    (None, Some(true)) | (Some(true), None) => BURIED,
                    (None, _) => match side[YM] {
                        Side::Inflow(w) => {
                            vfix[k] = w * self.shape(YM, i);
                            FIXED
                        }
                        Side::Outflow => OUT,
                        _ => FIXED,
                    },
                    (Some(_), None) => match side[YP] {
                        Side::Inflow(w) => {
                            vfix[k] = -w * self.shape(YP, i);
                            FIXED
                        }
                        Side::Outflow => OUT,
                        _ => FIXED,
                    },
                };
            }
        }
        // smooth outlines: a face is open when its centre is in the fluid (the level set there,
        // linear between its corners, is positive), whatever the cell mask says; its pressure
        // weight is the open fraction of its length
        let (mut wu, mut wv) = (vec![1.0; uk.len()], vec![1.0; vk.len()]);
        if self.phi.len() == (nx + 1) * (ny + 1) {
            let ph = &self.phi;
            let nd = |i: usize, j: usize| ph[j * (nx + 1) + i];
            let open = |a: f64, b: f64| {
                if a > 0.0 && b > 0.0 {
                    1.0
                } else if a <= 0.0 && b <= 0.0 {
                    0.0
                } else {
                    a.max(b) / (a.abs() + b.abs())
                }
            };
            // the kind a boundary face has without obstacles
            let bkind = |s: usize, m: usize, sign: f64| match side[s] {
                Side::Inflow(w) => (FIXED, sign * w * self.shape(s, m)),
                Side::Outflow => (OUT, 0.0),
                _ => (FIXED, 0.0),
            };
            for j in 0..ny {
                for i in 0..=nx {
                    let k = j * (nx + 1) + i;
                    if uk[k] == PER {
                        continue;
                    }
                    let (a, b) = (nd(i, j), nd(i, j + 1));
                    if a + b <= 0.0 {
                        // on the outline (a wall along cell faces): held at 0, as a staircase's
                        (uk[k], ufix[k]) = (if a + b == 0.0 { HALF } else { BURIED }, 0.0);
                        continue;
                    }
                    if uk[k] == HALF || uk[k] == BURIED {
                        (uk[k], ufix[k]) = if (i == 0 && !px) || i == nx { if i == 0 { bkind(XM, j, 1.0) } else { bkind(XP, j, -1.0) } } else { (ACTIVE, 0.0) };
                    }
                    if uk[k] == ACTIVE {
                        wu[k] = open(a, b);
                    }
                }
            }
            for j in 0..=ny {
                for i in 0..nx {
                    let k = j * nx + i;
                    if vk[k] == PER {
                        continue;
                    }
                    let (a, b) = (nd(i, j), nd(i + 1, j));
                    if a + b <= 0.0 {
                        // on the outline (a wall along cell faces): held at 0, as a staircase's
                        (vk[k], vfix[k]) = (if a + b == 0.0 { HALF } else { BURIED }, 0.0);
                        continue;
                    }
                    if vk[k] == HALF || vk[k] == BURIED {
                        (vk[k], vfix[k]) = if (j == 0 && !py) || j == ny { if j == 0 { bkind(YM, i, 1.0) } else { bkind(YP, i, -1.0) } } else { (ACTIVE, 0.0) };
                    }
                    if vk[k] == ACTIVE {
                        wv[k] = open(a, b);
                    }
                }
            }
        }
        if px {
            for j in 0..ny {
                wu[j * (nx + 1) + nx] = wu[j * (nx + 1)];
            }
        }
        if py {
            for i in 0..nx {
                wv[ny * nx + i] = wv[i];
            }
        }
        // pressure cells: fluid cells, and cut cells with an open face (outline mode)
        let pcell: Vec<bool> = (0..nx * ny)
            .map(|c| {
                let (i, j) = (c % nx, c / nx);
                let ue = if px && i + 1 == nx { uk[j * (nx + 1)] } else { uk[j * (nx + 1) + i + 1] };
                let vn = if py && j + 1 == ny { vk[i] } else { vk[(j + 1) * nx + i] };
                !solid[c] || [uk[j * (nx + 1) + i], ue, vk[j * nx + i], vn].contains(&ACTIVE)
            })
            .collect();
        if !keep {
            self.u = vec![0.0; uk.len()];
            self.v = vec![0.0; vk.len()];
            self.p = vec![0.0; nx * ny];
            self.t = 0.0;
            self.steps = 0;
            self.cg_iters = 0;
            self.solves = 0;
            self.resid = 0.0;
            self.max_div = 0.0;
        }
        for k in 0..uk.len() {
            if uk[k] != ACTIVE && uk[k] != OUT && uk[k] != PER {
                self.u[k] = ufix[k];
            }
        }
        for k in 0..vk.len() {
            if vk[k] != ACTIVE && vk[k] != OUT && vk[k] != PER {
                self.v[k] = vfix[k];
            }
        }
        for c in 0..nx * ny {
            if !pcell[c] {
                self.p[c] = 0.0;
            }
        }
        self.solid = solid;
        self.side = side;
        self.nu = nu.max(0.0);
        self.uk = uk;
        self.vk = vk;
        self.ufix = ufix;
        self.vfix = vfix;
        self.wu = wu;
        self.wv = wv;
        self.pcell = pcell;
        let (mut u, mut v) = (std::mem::take(&mut self.u), std::mem::take(&mut self.v));
        self.sync(&mut u, &mut v);
        (self.u, self.v) = (u, v);
        self.build_pressure();
        let (uo, vo) = (self.build_vel_op(true), self.build_vel_op(false));
        let base = 2.0 / (self.dx * self.dx) + 2.0 / (self.dy * self.dy);
        self.stiff = if !self.outline() { 1.0 } else { [&uo, &vo].iter().flat_map(|o| o.k.diag.iter().map(|&d| o.k.val[d])).fold(1.0f64, |m, d| m.max(d / base)) };
        self.uop = Some(uo);
        self.vop = Some(vo);
        self.top = None;
        (self.du, self.dv, self.du0, self.dv0, self.dt0) = (vec![], vec![], vec![], vec![], 0.0);
    }

    /// Smooth obstacle outlines (cut-cell immersed boundary), used from the next `configure` on:
    /// `phi` at the (nx+1)·(ny+1) cell corners (index j·(nx+1)+i), negative inside obstacles, best
    /// a signed distance. A velocity face is then open when its centre is in the fluid, the
    /// projection weights each face by the open fraction of its length (a variational cut-cell
    /// pressure: Batty, Bertails & Bridson 2007, Ng, Min & Gibou 2009), and the viscous term puts
    /// the no-slip wall where the outline crosses the line between two faces (the symmetric ghost
    /// of Gibou et al. 2002). The `solid` mask still marks the obstacle cells for heat and the
    /// fields. Anything else (empty) = the staircase of `solid` cells.
    pub fn set_outline(&mut self, phi: Vec<f64>) {
        // corners on the outline (to round-off) are on it: a face along a wall is then closed
        let eps = 1e-9 * self.dx.min(self.dy);
        self.phi = if phi.len() == (self.nx + 1) * (self.ny + 1) && phi.iter().all(|x| x.is_finite()) { phi.into_iter().map(|x| if x.abs() < eps { 0.0 } else { x }).collect() } else { vec![] };
    }

    /// Obstacles have smooth outlines (`set_outline`) rather than staircases.
    pub fn outline(&self) -> bool {
        self.phi.len() == (self.nx + 1) * (self.ny + 1)
    }

    /// Outline mode: the wall position θ ∈ [theta_min, 1] (in face spacings) between active face
    /// (i, j) of u (or v) and its neighbour (a, b), when that neighbour is buried in an obstacle.
    fn ib_theta(&self, is_u: bool, i: usize, j: usize, a: isize, b: isize) -> Option<f64> {
        self.wall_at(is_u, i as isize, j as isize, a, b).map(|t| t.max(self.theta_min))
    }

    /// Outline mode: where the outline crosses the line from face (i, j) of u (or v), not buried,
    /// to the face (a, b) next to it, buried in an obstacle: θ ∈ (0, 1] face spacings from (i, j).
    /// None when either face is outside the domain or (a, b) is not buried.
    fn wall_at(&self, is_u: bool, i: isize, j: isize, a: isize, b: isize) -> Option<f64> {
        if !self.outline() {
            return None;
        }
        let (nx, ny) = (self.nx as isize, self.ny as isize);
        let (ni, nj) = if is_u { (nx + 1, ny) } else { (nx, ny + 1) };
        let wrap = |a: isize, b: isize| {
            let a = if self.px() { a.rem_euclid(nx) } else { a };
            let b = if self.py() { b.rem_euclid(ny) } else { b };
            (a >= 0 && b >= 0 && a < ni && b < nj).then_some((a as usize, b as usize))
        };
        let ((i, j), (a, b)) = (wrap(i, j)?, wrap(a, b)?);
        let kind = if is_u { &self.uk } else { &self.vk };
        if kind[b * ni as usize + a] != BURIED || kind[j * ni as usize + i] == BURIED {
            return None;
        }
        let (pc, pn) = (self.face_phi(is_u, i, j), self.face_phi(is_u, a, b));
        Some((pc / (pc - pn)).clamp(1e-12, 1.0))
    }

    /// Outline mode: the advection stencil of active face (i, j) with value c, [w2, w1, e1, e2,
    /// s2, s1, n1, n2], with first neighbours buried in an obstacle replaced by the ghost that puts
    /// u = 0 at the outline, −c(1 − θ)/θ with θ ≥ ½ (at most a mirror image). Buried second
    /// neighbours stay the mirror image −c, as on a staircase: a box on cell faces is then exactly
    /// its staircase (test `an_outline_on_cell_faces_is_its_staircase`).
    fn adv_ghosts(&self, is_u: bool, i: usize, j: usize, c: f64, mut q: [f64; 8]) -> [f64; 8] {
        if !self.outline() {
            return q;
        }
        let (ii, jj) = (i as isize, j as isize);
        let g = |x: f64, t: f64| -x * (1.0 - t.max(0.5)) / t.max(0.5);
        // (index of the first neighbour, of the second, step)
        for (k1, di, dj) in [(1usize, -1isize, 0isize), (2, 1, 0), (5, 0, -1), (6, 0, 1)] {
            if let Some(t) = self.wall_at(is_u, ii, jj, ii + di, jj + dj) {
                q[k1] = g(c, t);
            }
        }
        q
    }

    /// The kind of u (or v) face (a, b), wrapping round periodic sides; None outside the domain.
    #[inline]
    fn kind_at(&self, is_u: bool, a: isize, b: isize) -> Option<u8> {
        let (nx, ny) = (self.nx as isize, self.ny as isize);
        let (ni, nj) = if is_u { (nx + 1, ny) } else { (nx, ny + 1) };
        let a = if self.px() { a.rem_euclid(nx) } else { a };
        let b = if self.py() { b.rem_euclid(ny) } else { b };
        (a >= 0 && b >= 0 && a < ni && b < nj).then(|| (if is_u { &self.uk } else { &self.vk })[(b * ni + a) as usize])
    }

    /// One flux per interface: the second neighbour (a2, b2) in the stencil of a face, beyond its
    /// first neighbour (a, b) of value `q1`. When (a, b) is active and (a2, b2) buried, the
    /// interface between the face and (a, b) appears in both their momentum updates, so (a2, b2)
    /// takes the ghost (a, b) itself uses (its no-slip mirror −q1, or with a smooth outline the
    /// ghost that puts u = 0 there): both faces then reconstruct the same value and the flux leaves
    /// one exactly as it enters the other. Otherwise `x` (the face's own ghost or a real value).
    #[inline]
    fn far(&self, is_u: bool, a: isize, b: isize, q1: f64, a2: isize, b2: isize, x: f64) -> f64 {
        if self.kind_at(is_u, a2, b2) != Some(BURIED) || self.kind_at(is_u, a, b) != Some(ACTIVE) {
            return x;
        }
        match self.wall_at(is_u, a, b, a2, b2) {
            Some(t) => -q1 * (1.0 - t.max(0.5)) / t.max(0.5),
            None => -q1,
        }
    }

    /// The level set at the centre of u (or v) face (i, j).
    #[inline]
    fn face_phi(&self, is_u: bool, i: usize, j: usize) -> f64 {
        let n = self.nx + 1;
        if is_u {
            0.5 * (self.phi[j * n + i] + self.phi[(j + 1) * n + i])
        } else {
            0.5 * (self.phi[j * n + i] + self.phi[j * n + i + 1])
        }
    }

    /// −∇² for the pressure on fluid cells: Neumann on walls/obstacles/inflow,
    /// p = 0 on outflow faces. Closed regions (no outflow) get one cell pinned.
    fn build_pressure(&mut self) {
        let (nx, ny) = (self.nx, self.ny);
        let n = nx * ny;
        let mut row = vec![usize::MAX; n];
        let mut cells = vec![];
        for c in 0..n {
            if self.pcell[c] {
                row[c] = cells.len();
                cells.push(c);
            }
        }
        // the neighbour of cell (i, j) across an open face, and the face's weight (1 between two
        // fluid cells of a staircase; its open fraction with smooth outlines)
        let at = |i: isize, j: isize, di: isize, dj: isize| -> Option<(usize, f64)> {
            let (a, b) = self.wrap(i + di, j + dj)?;
            let (kind, w) = if di != 0 {
                let fi = if di > 0 { i as usize + 1 } else { i as usize };
                let k = self.ui(if fi == nx && self.px() { 0 } else { fi }, j as usize);
                (self.uk[k], self.wu[k])
            } else {
                let fj = if dj > 0 { j as usize + 1 } else { j as usize };
                let k = self.vi(i as usize, if fj == ny && self.py() { 0 } else { fj });
                (self.vk[k], self.wv[k])
            };
            (kind == ACTIVE && self.pcell[b * nx + a]).then_some((b * nx + a, w))
        };
        // connected regions of fluid
        let mut comp = vec![usize::MAX; cells.len()];
        let mut closed = vec![];
        let mut first = vec![];
        for r0 in 0..cells.len() {
            if comp[r0] != usize::MAX {
                continue;
            }
            let id = closed.len();
            let mut open = false;
            let mut stack = vec![r0];
            comp[r0] = id;
            while let Some(r) = stack.pop() {
                let c = cells[r];
                let (i, j) = ((c % nx) as isize, (c / nx) as isize);
                if (i == 0 && self.uk[self.ui(0, j as usize)] == OUT)
                    || (i as usize == nx - 1 && self.uk[self.ui(nx, j as usize)] == OUT)
                    || (j == 0 && self.vk[self.vi(i as usize, 0)] == OUT)
                    || (j as usize == ny - 1 && self.vk[self.vi(i as usize, ny)] == OUT)
                {
                    open = true;
                }
                for (di, dj) in [(-1, 0), (1, 0), (0, -1), (0, 1)] {
                    if let Some((m, _)) = at(i, j, di, dj) {
                        let rr = row[m];
                        if comp[rr] == usize::MAX {
                            comp[rr] = id;
                            stack.push(rr);
                        }
                    }
                }
            }
            closed.push(!open);
            first.push(r0);
        }
        let (ax, ay) = (1.0 / (self.dx * self.dx), 1.0 / (self.dy * self.dy));
        let mut rows = Vec::with_capacity(cells.len());
        for (r, &c) in cells.iter().enumerate() {
            let (i, j) = ((c % nx) as isize, (c / nx) as isize);
            let mut e = vec![];
            let mut d = 0.0;
            for (di, dj, a) in [(-1, 0, ax), (1, 0, ax), (0, -1, ay), (0, 1, ay)] {
                if let Some((m, w)) = at(i, j, di, dj) {
                    d += a * w;
                    e.push((row[m], -a * w));
                } else {
                    let out = match (di, dj) {
                        (-1, _) => i == 0 && self.uk[self.ui(0, j as usize)] == OUT,
                        (1, _) => i as usize == nx - 1 && self.uk[self.ui(nx, j as usize)] == OUT,
                        (_, -1) => j == 0 && self.vk[self.vi(i as usize, 0)] == OUT,
                        _ => j as usize == ny - 1 && self.vk[self.vi(i as usize, ny)] == OUT,
                    };
                    if out {
                        d += 2.0 * a;
                    }
                }
            }
            if closed[comp[r]] && first[comp[r]] == r {
                d += ax;
            }
            e.push((r, d));
            rows.push(e);
        }
        self.sys = if cells.is_empty() {
            None
        } else {
            let a = Csr::from_rows(rows);
            // multigrid once the grid is big enough to coarsen; MIC(0) below that
            let pre = if cells.len() >= MG_MIN {
                let ij: Vec<(usize, usize)> = cells.iter().map(|&c| (c % nx, c / nx)).collect();
                PressPre::Mg(Mg::new(&a, &ij))
            } else {
                PressPre::Mic(Mic0::new(&a, 0.97, 0.25))
            };
            Some((a, pre))
        };
        self.row = row;
        self.cells = cells;
        self.comp = comp;
        self.comp_closed = closed;
    }

    /// u at face (i, j), with ghost values outside the domain and in obstacles.
    /// `r` is the value at the face that asks (buried faces mirror it: no-slip).
    fn ug(&self, u: &[f64], i: isize, j: isize, r: f64) -> f64 {
        let (nx, ny) = (self.nx as isize, self.ny as isize);
        let i = if self.px() { i.rem_euclid(nx) } else { i };
        let j = if self.py() { j.rem_euclid(ny) } else { j };
        if j < 0 || j >= ny {
            let (s, jm) = if j < 0 { (YM, -1 - j) } else { (YP, 2 * ny - 1 - j) };
            let inner = self.ug(u, i, jm.clamp(0, ny - 1), r);
            return match self.side[s] {
                Side::Moving(w) => 2.0 * w - inner,
                Side::Slip | Side::Outflow => inner,
                _ => -inner,
            };
        }
        if i < 0 || i > nx {
            let (s, b) = if i < 0 { (XM, 0) } else { (XP, nx) };
            return match self.side[s] {
                Side::Inflow(_) | Side::Outflow => u[self.ui(b as usize, j as usize)],
                _ => -u[self.ui((2 * b - i).clamp(0, nx) as usize, j as usize)],
            };
        }
        let k = self.ui(i as usize, j as usize);
        if self.uk[k] == BURIED {
            -r
        } else {
            u[k]
        }
    }
    fn vg(&self, v: &[f64], i: isize, j: isize, r: f64) -> f64 {
        let (nx, ny) = (self.nx as isize, self.ny as isize);
        let i = if self.px() { i.rem_euclid(nx) } else { i };
        let j = if self.py() { j.rem_euclid(ny) } else { j };
        if i < 0 || i >= nx {
            let (s, im) = if i < 0 { (XM, -1 - i) } else { (XP, 2 * nx - 1 - i) };
            let inner = self.vg(v, im.clamp(0, nx - 1), j, r);
            return match self.side[s] {
                Side::Moving(w) => 2.0 * w - inner,
                Side::Slip | Side::Outflow => inner,
                _ => -inner,
            };
        }
        if j < 0 || j > ny {
            let (s, b) = if j < 0 { (YM, 0) } else { (YP, ny) };
            return match self.side[s] {
                Side::Inflow(_) | Side::Outflow => v[self.vi(i as usize, b as usize)],
                _ => -v[self.vi(i as usize, (2 * b - j).clamp(0, ny) as usize)],
            };
        }
        let k = self.vi(i as usize, j as usize);
        if self.vk[k] == BURIED {
            -r
        } else {
            v[k]
        }
    }

    /// Neighbour values (east, west, north, south) of active face (i, j) with value c for the
    /// viscous term: outline mode replaces those buried in an obstacle by the ghost that puts
    /// u = 0 at the outline, a distance θ away: −c(1 − θ)/θ (linear through c and the wall).
    #[inline]
    fn vis_ghosts(&self, is_u: bool, i: usize, j: usize, c: f64, nb: [f64; 4], nu: f64) -> (f64, f64, f64, f64) {
        if nu == 0.0 || !self.outline() {
            return (nb[0], nb[1], nb[2], nb[3]);
        }
        let (ii, jj) = (i as isize, j as isize);
        let g = |x: f64, a: isize, b: isize| self.ib_theta(is_u, i, j, a, b).map_or(x, |t| -c * (1.0 - t) / t);
        (g(nb[0], ii + 1, jj), g(nb[1], ii - 1, jj), g(nb[2], ii, jj + 1), g(nb[3], ii, jj - 1))
    }

    /// Right-hand side −∇·(u u) + ν∇²u on the active faces (zero elsewhere).
    /// `nu`: the viscosity treated explicitly (0 when diffusion is implicit).
    fn rhs(&self, u: &[f64], v: &[f64], fu: &mut [f64], fv: &mut [f64], nu: f64) {
        let (nx, ny, dx, dy) = (self.nx, self.ny, self.dx, self.dy);
        let (ax, ay) = (1.0 / (dx * dx), 1.0 / (dy * dy));
        fu.iter_mut().for_each(|x| *x = 0.0);
        fv.iter_mut().for_each(|x| *x = 0.0);
        let (i0, j0) = (if self.px() { 0 } else { 1 }, if self.py() { 0 } else { 1 });
        for j in 0..ny {
            for i in i0..nx {
                let k = self.ui(i, j);
                if self.uk[k] != ACTIVE {
                    continue;
                }
                let im = if i == 0 { nx - 1 } else { i - 1 };
                let (ii, jj, c) = (i as isize, j as isize, u[k]);
                let g = |a: isize, b: isize| self.ug(u, a, b, c);
                let [w2, w1, e1, e2, s2, s1, n1, n2] = self.adv_ghosts(true, i, j, c, [g(ii - 2, jj), g(ii - 1, jj), g(ii + 1, jj), g(ii + 2, jj), g(ii, jj - 2), g(ii, jj - 1), g(ii, jj + 1), g(ii, jj + 2)]);
                let (w2, e2) = (self.far(true, ii - 1, jj, w1, ii - 2, jj, w2), self.far(true, ii + 1, jj, e1, ii + 2, jj, e2));
                let (s2, n2) = (self.far(true, ii, jj - 1, s1, ii, jj - 2, s2), self.far(true, ii, jj + 1, n1, ii, jj + 2, n2));
                let ue = 0.5 * (c + e1);
                let uw = 0.5 * (w1 + c);
                let vn = 0.5 * (v[self.vi(im, j + 1)] + v[self.vi(i, j + 1)]);
                let vs = 0.5 * (v[self.vi(im, j)] + v[self.vi(i, j)]);
                let adv = (ue * face(w1, c, e1, e2, ue) - uw * face(w2, w1, c, e1, uw)) / dx
                    + (vn * face(s1, c, n1, n2, vn) - vs * face(s2, s1, c, n1, vs)) / dy;
                let (e1, w1, n1, s1) = self.vis_ghosts(true, i, j, c, [e1, w1, n1, s1], nu);
                fu[k] = -adv + nu * ((e1 - 2.0 * c + w1) * ax + (n1 - 2.0 * c + s1) * ay) + self.force[0];
            }
        }
        for j in j0..ny {
            for i in 0..nx {
                let k = self.vi(i, j);
                if self.vk[k] != ACTIVE {
                    continue;
                }
                let jm = if j == 0 { ny - 1 } else { j - 1 };
                let (ii, jj, c) = (i as isize, j as isize, v[k]);
                let g = |a: isize, b: isize| self.vg(v, a, b, c);
                let [w2, w1, e1, e2, s2, s1, n1, n2] = self.adv_ghosts(false, i, j, c, [g(ii - 2, jj), g(ii - 1, jj), g(ii + 1, jj), g(ii + 2, jj), g(ii, jj - 2), g(ii, jj - 1), g(ii, jj + 1), g(ii, jj + 2)]);
                let (w2, e2) = (self.far(false, ii - 1, jj, w1, ii - 2, jj, w2), self.far(false, ii + 1, jj, e1, ii + 2, jj, e2));
                let (s2, n2) = (self.far(false, ii, jj - 1, s1, ii, jj - 2, s2), self.far(false, ii, jj + 1, n1, ii, jj + 2, n2));
                let vn = 0.5 * (c + n1);
                let vs = 0.5 * (s1 + c);
                let ue = 0.5 * (u[self.ui(i + 1, jm)] + u[self.ui(i + 1, j)]);
                let uw = 0.5 * (u[self.ui(i, jm)] + u[self.ui(i, j)]);
                let adv = (vn * face(s1, c, n1, n2, vn) - vs * face(s2, s1, c, n1, vs)) / dy
                    + (ue * face(w1, c, e1, e2, ue) - uw * face(w2, w1, c, e1, uw)) / dx;
                let (e1, w1, n1, s1) = self.vis_ghosts(false, i, j, c, [e1, w1, n1, s1], nu);
                fv[k] = -adv + nu * ((e1 - 2.0 * c + w1) * ax + (n1 - 2.0 * c + s1) * ay) + self.force[1];
            }
        }
    }

    /// Make (u, v) divergence-free: solve −∇²p = −∇·u*/s, then u = u* − s∇p.
    /// `incr`: u* already contains −s∇p of the current pressure; solve for the change
    /// δp only and add it (incremental pressure correction, used with implicit diffusion).
    fn project(&mut self, u: &mut [f64], v: &mut [f64], s: f64, incr: bool) {
        let (nx, ny, dx, dy) = (self.nx, self.ny, self.dx, self.dy);
        // outflow faces: zero normal gradient before the correction
        for j in 0..ny {
            for (b, inner) in [(0, 1), (nx, nx - 1)] {
                let (k, ki) = (self.ui(b, j), self.ui(inner, j));
                if self.uk[k] == OUT && self.uk[ki] == ACTIVE {
                    u[k] = u[ki];
                }
            }
        }
        for i in 0..nx {
            for (b, inner) in [(0, 1), (ny, ny - 1)] {
                let (k, ki) = (self.vi(i, b), self.vi(i, inner));
                if self.vk[k] == OUT && self.vk[ki] == ACTIVE {
                    v[k] = v[ki];
                }
            }
        }
        self.sync(u, v);
        let Some((a, ic)) = &self.sys else { return };
        let m = self.cells.len();
        let mut b = vec![0.0; m];
        for (r, &c) in self.cells.iter().enumerate() {
            let (i, j) = (c % nx, c / nx);
            let div = self.div(u, v, i, j);
            b[r] = -div / s;
        }
        // closed regions: the right-hand side must sum to zero
        let nc = self.comp_closed.len();
        let (mut sum, mut cnt) = (vec![0.0; nc], vec![0usize; nc]);
        for r in 0..m {
            if self.comp_closed[self.comp[r]] {
                sum[self.comp[r]] += b[r];
                cnt[self.comp[r]] += 1;
            }
        }
        for r in 0..m {
            let k = self.comp[r];
            if self.comp_closed[k] {
                b[r] -= sum[k] / cnt[k] as f64;
            }
        }
        let mut x: Vec<f64> = if incr { vec![0.0; m] } else { self.cells.iter().map(|&c| self.p[c]).collect() };
        // already divergence-free to round-off (a flow along straight walls): the correction is a
        // constant, i.e. none. Solving would chase round-off down towards underflow.
        let um = self.max_speed().max(1e-300);
        let floor = 1e-14 * um * (1.0 / dx + 1.0 / dy) / s * (m as f64).sqrt();
        if b.iter().map(|x| x * x).sum::<f64>().sqrt() <= floor {
            x.iter_mut().for_each(|v| *v = 0.0);
            let mut dp = vec![0.0; nx * ny];
            for (r, &c) in self.cells.iter().enumerate() {
                dp[c] = 0.0;
                if !incr {
                    self.p[c] = x[r];
                }
            }
            self.apply_grad(u, v, &dp, s);
            self.max_div = 0.0;
            for &c in &self.cells {
                let (i, j) = (c % nx, c / nx);
                self.max_div = self.max_div.max(self.div(u, v, i, j).abs());
            }
            self.solves += 1;
            return;
        }
        // incremental: stop at the same absolute residual as a full solve warm-started from
        // the current pressure would (its right-hand side is b + A·p)
        let rtol = if incr {
            let p0: Vec<f64> = self.cells.iter().map(|&c| self.p[c]).collect();
            let mut ap = vec![0.0; m];
            a.mul(&p0, &mut ap);
            let nf = b.iter().zip(&ap).map(|(x, y)| (x + y) * (x + y)).sum::<f64>().sqrt();
            let ni = b.iter().map(|x| x * x).sum::<f64>().sqrt();
            if ni > 0.0 { (1e-9 * nf / ni).clamp(1e-9, 1e-2) } else { 1e-9 }
        } else {
            1e-9
        };
        let (it, _) = pcg(a, ic, &b, &mut x, rtol, 4 * m + 100);
        self.cg_iters += it as u64;
        self.solves += 1;
        let mut dp = vec![0.0; nx * ny];
        for (r, &c) in self.cells.iter().enumerate() {
            dp[c] = x[r];
            self.p[c] = if incr { self.p[c] + x[r] } else { x[r] };
        }
        self.apply_grad(u, v, &dp, s);
        let mut md = 0.0f64;
        for &c in &self.cells {
            let (i, j) = (c % nx, c / nx);
            md = md.max(self.div(u, v, i, j).abs());
        }
        self.max_div = md;
    }

    /// Divergence of cell (i, j): the net outflow through its faces (each weighted by its open
    /// fraction with smooth outlines) per area.
    #[inline]
    fn div(&self, u: &[f64], v: &[f64], i: usize, j: usize) -> f64 {
        let (e, w, n, s) = (self.ui(i + 1, j), self.ui(i, j), self.vi(i, j + 1), self.vi(i, j));
        (self.wu[e] * u[e] - self.wu[w] * u[w]) / self.dx + (self.wv[n] * v[n] - self.wv[s] * v[s]) / self.dy
    }

    /// u −= s ∇p on the active and outflow faces (p = 0 just outside an outflow side).
    fn apply_grad(&self, u: &mut [f64], v: &mut [f64], p: &[f64], s: f64) {
        let (nx, ny, dx, dy) = (self.nx, self.ny, self.dx, self.dy);
        for j in 0..ny {
            for i in 0..=nx {
                let k = self.ui(i, j);
                match self.uk[k] {
                    ACTIVE => u[k] -= s * (p[j * nx + i] - p[j * nx + if i == 0 { nx - 1 } else { i - 1 }]) / dx,
                    OUT if i == 0 => u[k] -= s * 2.0 * p[j * nx] / dx,
                    OUT => u[k] += s * 2.0 * p[j * nx + nx - 1] / dx,
                    _ => {}
                }
            }
        }
        for j in 0..=ny {
            for i in 0..nx {
                let k = self.vi(i, j);
                match self.vk[k] {
                    ACTIVE => v[k] -= s * (p[j * nx + i] - p[if j == 0 { ny - 1 } else { j - 1 } * nx + i]) / dy,
                    OUT if j == 0 => v[k] -= s * 2.0 * p[i] / dy,
                    OUT => v[k] += s * 2.0 * p[(ny - 1) * nx + i] / dy,
                    _ => {}
                }
            }
        }
        self.sync(u, v);
    }

    /// Boussinesq buoyancy on the active v faces: g β (T − T_ref), upwards for warm fluid
    /// (gravity points in −y). Does nothing without heat or with g β = 0.
    fn buoyancy(&self, tt: &[f64], fv: &mut [f64]) {
        let gb = self.gravity * self.beta;
        if !self.heat || gb == 0.0 || tt.is_empty() {
            return;
        }
        let nx = self.nx;
        for j in 0..self.ny {
            for i in 0..nx {
                let k = self.vi(i, j);
                if self.vk[k] == ACTIVE {
                    let jm = if j == 0 { self.ny - 1 } else { j - 1 };
                    fv[k] += gb * (0.5 * (tt[jm * nx + i] + tt[j * nx + i]) - self.t_ref);
                }
            }
        }
    }

    /// Gravity (m/s², pointing in −y), thermal expansion coefficient β (1/K) and the
    /// reference temperature of the Boussinesq approximation.
    pub fn set_buoyancy(&mut self, gravity: f64, beta: f64, t_ref: f64) {
        self.gravity = gravity;
        self.beta = beta;
        self.t_ref = t_ref;
    }

    /// Heat conducted into the fluid through a fixed-temperature side, per metre of depth
    /// and divided by k (K): Σ ∂T/∂n · face length with a second-order one-sided gradient.
    /// The mean Nusselt number of that side is this × L / (L ΔT) = this / ΔT.
    pub fn side_heat(&self, s: usize) -> f64 {
        let (nx, ny, dx, dy) = (self.nx, self.ny, self.dx, self.dy);
        let tw = self.side_t[s];
        if !tw.is_finite() || !self.heat || !matches!(self.side[s], Side::Wall | Side::Moving(_)) {
            return f64::NAN;
        }
        let t = |i: usize, j: usize| self.temp[j * nx + i];
        let f = |i0: usize, j0: usize, i1: usize, j1: usize| !self.solid[j0 * nx + i0] && !self.solid[j1 * nx + i1];
        let mut q = 0.0;
        match s {
            XM | XP => {
                for j in 0..ny {
                    let (a, b) = if s == XM { (0, 1) } else { (nx - 1, nx - 2) };
                    if f(a, j, b, j) {
                        q += (8.0 * tw - 9.0 * t(a, j) + t(b, j)) / (3.0 * dx) * dy;
                    }
                }
            }
            _ => {
                for i in 0..nx {
                    let (a, b) = if s == YM { (0, 1) } else { (ny - 1, ny - 2) };
                    if f(i, a, i, b) {
                        q += (8.0 * tw - 9.0 * t(i, a) + t(i, b)) / (3.0 * dy) * dx;
                    }
                }
            }
        }
        q
    }

    /// Wall-normal temperature gradient into the fluid (K/m) on each face of a side at a
    /// fixed temperature (second-order one-sided, as `side_heat`); NaN where an obstacle
    /// touches the side or the side has no fixed temperature. Local Nu = this · x / ΔT.
    pub fn side_grad(&self, s: usize) -> Vec<f64> {
        let (nx, ny, dx, dy) = (self.nx, self.ny, self.dx, self.dy);
        let tw = self.side_t[s];
        let along = if s == XM || s == XP { ny } else { nx };
        if !tw.is_finite() || !self.heat || !matches!(self.side[s], Side::Wall | Side::Moving(_)) {
            return vec![f64::NAN; along];
        }
        let t = |i: usize, j: usize| self.temp[j * nx + i];
        (0..along)
            .map(|k| {
                let ((a0, b0), (a1, b1), h) = match s {
                    XM => ((0, k), (1, k), dx),
                    XP => ((nx - 1, k), (nx - 2, k), dx),
                    YM => ((k, 0), (k, 1), dy),
                    _ => ((k, ny - 1), (k, ny - 2), dy),
                };
                if self.solid[b0 * nx + a0] || self.solid[b1 * nx + a1] {
                    f64::NAN
                } else {
                    (8.0 * tw - 9.0 * t(a0, b0) + t(a1, b1)) / (3.0 * h)
                }
            })
            .collect()
    }

    /// Conjugate heat: let obstacle cells conduct instead of holding their temperature.
    /// Per cell: `k_ratio` = k/k_fluid (NaN, or a fluid cell: ignored), `c_ratio` =
    /// ρc/(ρc)_fluid, `source` = q'''/(ρc)_fluid in K/s (heat generated in the cell).
    /// Faces between two conducting cells (or a conducting cell and the fluid) use the
    /// harmonic mean of the two conductivities, so the heat flux is continuous and a layered
    /// wall is exact. Empty slices: every obstacle cell holds its temperature again.
    pub fn set_conduction(&mut self, k_ratio: &[f64], c_ratio: &[f64], source: &[f64]) {
        let n = self.nx * self.ny;
        if k_ratio.len() != n || !k_ratio.iter().zip(&self.solid).any(|(k, s)| *s && k.is_finite() && *k > 0.0) {
            (self.kr, self.cr, self.src) = (vec![], vec![], vec![]);
        } else {
            let fin = |x: f64, d: f64| if x.is_finite() && x > 0.0 { x } else { d };
            self.kr = (0..n).map(|c| if self.solid[c] { if k_ratio[c] > 0.0 { k_ratio[c] } else { f64::NAN } } else { 1.0 }).collect();
            self.cr = (0..n).map(|c| if self.solid[c] && self.kr[c].is_finite() { fin(c_ratio.get(c).copied().unwrap_or(1.0), 1.0) } else { 1.0 }).collect();
            self.src = (0..n).map(|c| if self.solid[c] && self.kr[c].is_finite() { source.get(c).copied().filter(|x| x.is_finite()).unwrap_or(0.0) } else { 0.0 }).collect();
        }
        self.top = None;
    }

    /// The temperature conductivity ratio of a cell: 1 in the fluid, k/k_f in a conducting
    /// obstacle cell, None in a cell that holds its temperature.
    #[inline]
    fn tk(&self, c: usize) -> Option<f64> {
        if !self.solid[c] {
            Some(1.0)
        } else if self.kr.len() == self.solid.len() && self.kr[c].is_finite() {
            Some(self.kr[c])
        } else {
            None
        }
    }

    /// Largest k/(ρc) ratio of the conducting cells (1 without any).
    fn diff_ratio(&self) -> f64 {
        self.kr.iter().zip(&self.cr).filter(|(k, _)| k.is_finite()).fold(1.0f64, |m, (k, c)| m.max(k / c))
    }

    /// Turn the temperature transport on or off. `side_t`: see the field; `body`: one
    /// value per cell, the fixed temperature of obstacle cells; `t_init`: the starting
    /// fluid temperature (used unless `keep` and the field already exists).
    pub fn set_heat(&mut self, on: bool, alpha: f64, side_t: [f64; 4], body: &[f64], t_init: f64, keep: bool) {
        let n = self.nx * self.ny;
        let kept = keep && self.heat && self.temp.len() == n;
        if !kept {
            self.temp = vec![t_init; n];
        }
        self.heat = on;
        self.alpha = alpha.max(0.0);
        self.side_t = side_t;
        for c in 0..n {
            // a conducting obstacle keeps its evolving temperature on a live edit
            if self.solid[c] && !(kept && self.tk(c).is_some()) {
                self.temp[c] = body[c];
            }
        }
        self.tresid = 0.0;
        self.top = None;
    }

    /// Visit every face that carries heat with (low cell, high cell, flux × face length,
    /// kind). Flux is advective + diffusive, positive towards +x / +y, in K·m²/s per metre
    /// of depth. Kinds: 0 between fluid cells, 1 surface of an obstacle that holds its
    /// temperature, 2 wall at a fixed temperature, 3 inflow side, 4 outflow side, 5 inside
    /// or at the surface of a conducting obstacle. Also passes the volume flux × length.
    fn tfaces(&self, u: &[f64], v: &[f64], tt: &[f64], a: f64, mut f: impl FnMut(Option<usize>, Option<usize>, f64, f64, u8)) {
        let (nx, ny, dx, dy) = (self.nx, self.ny, self.dx, self.dy);
        let fluid = |c: usize| !self.solid[c];
        // boundary face: fluid cell value tc, normal velocity w (+ direction), spacing h;
        // `fluid_hi`: the fluid cell is on the + side of the face (a low-side boundary)
        let bflux = |s: usize, tc: f64, w: f64, h: f64, fluid_hi: bool| -> Option<(f64, u8)> {
            let tb = self.side_t[s];
            let dif = |tb: f64| {
                let d = if fluid_hi { tc - tb } else { tb - tc };
                -a * d / (0.5 * h)
            };
            match self.side[s] {
                Side::Inflow(_) => {
                    let tb = if tb.is_finite() { tb } else { tc };
                    Some((w * tb + dif(tb), 3))
                }
                // open side: what leaves carries the cell's temperature; what is drawn in
                // is ambient air (the side's temperature, else the buoyancy reference)
                Side::Outflow => {
                    let inward = if fluid_hi { w > 0.0 } else { w < 0.0 };
                    let amb = if tb.is_finite() { tb } else if self.gravity != 0.0 { self.t_ref } else { tc };
                    Some((w * if inward { amb } else { tc }, 4))
                }
                Side::Wall | Side::Moving(_) if tb.is_finite() => Some((dif(tb), 2)),
                _ => None,
            }
        };
        let mut one = |lo: Option<usize>, hi: Option<usize>, w: f64, h: f64, len: f64, q: [f64; 4], s_lo: usize, s_hi: usize| {
            let r = match (lo, hi) {
                (Some(l), Some(r)) => match (fluid(l), fluid(r)) {
                    (true, true) => {
                        let qf = if self.t_up { if w >= 0.0 { q[1] } else { q[2] } } else { face(q[0], q[1], q[2], q[3], w) };
                        Some((w * qf - a * (tt[r] - tt[l]) / h, 0))
                    }
                    _ => match (self.tk(l), self.tk(r)) {
                        (None, None) => None,
                        (Some(k), None) | (None, Some(k)) => Some((-a * k * (tt[r] - tt[l]) / (0.5 * h), 1)),
                        (Some(kl), Some(kr)) => Some((-a * (2.0 * kl * kr / (kl + kr)) * (tt[r] - tt[l]) / h, 5)),
                    },
                },
                (None, Some(r)) if fluid(r) => bflux(s_lo, tt[r], w, h, true),
                (Some(l), None) if fluid(l) => bflux(s_hi, tt[l], w, h, false),
                // a conducting obstacle cell against a side: conduction to a fixed temperature
                (None, Some(c)) | (Some(c), None) => {
                    let (s, sign) = if lo.is_none() { (s_lo, 1.0) } else { (s_hi, -1.0) };
                    let tb = self.side_t[s];
                    let fixed = tb.is_finite() && matches!(self.side[s], Side::Inflow(_) | Side::Wall | Side::Moving(_));
                    match self.tk(c) {
                        Some(k) if fixed => Some((-a * k * sign * (tt[c] - tb) / (0.5 * h), 2)),
                        _ => None,
                    }
                }
                _ => None,
            };
            if let Some((fl, kind)) = r {
                let vol = if kind == 0 || kind == 3 || kind == 4 { w * len } else { 0.0 };
                f(lo, hi, fl * len, vol, kind);
            }
        };
        let (px, py) = (self.px(), self.py());
        for j in 0..ny {
            let val = |ii: isize, fb: f64| match self.wrap(ii, j as isize) {
                Some((a, _)) if fluid(j * nx + a) => tt[j * nx + a],
                _ => fb,
            };
            for i in 0..(if px { nx } else { nx + 1 }) {
                let lo = if px && i == 0 { Some(j * nx + nx - 1) } else { (i > 0).then(|| j * nx + i - 1) };
                let hi = (i < nx).then(|| j * nx + i);
                let (ii, w) = (i as isize, u[self.ui(i, j)]);
                let (q1, q2) = (lo.map_or(f64::NAN, |c| tt[c]), hi.map_or(f64::NAN, |c| tt[c]));
                one(lo, hi, w, dx, dy, [val(ii - 2, q1), q1, q2, val(ii + 1, q2)], XM, XP);
            }
        }
        for i in 0..nx {
            let val = |jj: isize, fb: f64| match self.wrap(i as isize, jj) {
                Some((_, b)) if fluid(b * nx + i) => tt[b * nx + i],
                _ => fb,
            };
            for j in 0..(if py { ny } else { ny + 1 }) {
                let lo = if py && j == 0 { Some((ny - 1) * nx + i) } else { (j > 0).then(|| (j - 1) * nx + i) };
                let hi = (j < ny).then(|| j * nx + i);
                let (jj, w) = (j as isize, v[self.vi(i, j)]);
                let (q1, q2) = (lo.map_or(f64::NAN, |c| tt[c]), hi.map_or(f64::NAN, |c| tt[c]));
                one(lo, hi, w, dy, dx, [val(jj - 2, q1), q1, q2, val(jj + 1, q2)], YM, YP);
            }
        }
    }

    /// dT/dt = −∇·(u T) + T ∇·u + α∇²T on fluid cells (zero in obstacles). The T ∇·u
    /// term is zero for a divergence-free u; it keeps a uniform T exactly uniform when
    /// the velocity is not (the first step from rest with an inflow).
    /// `a`: the diffusivity treated explicitly (0 when diffusion is implicit).
    /// In a conducting obstacle cell: dT/dt = (∇·(κ∇T)·α + source) / (ρc ratio).
    fn tflux(&self, u: &[f64], v: &[f64], tt: &[f64], a: f64, out: &mut [f64]) {
        out.iter_mut().for_each(|x| *x = 0.0);
        let area = self.dx * self.dy;
        let act = |c: usize| self.tk(c).is_some();
        self.tfaces(u, v, tt, a, |lo, hi, fl, vol, _| {
            if let Some(l) = lo.filter(|&l| act(l)) {
                out[l] -= (fl - vol * tt[l]) / area;
            }
            if let Some(r) = hi.filter(|&r| act(r)) {
                out[r] += (fl - vol * tt[r]) / area;
            }
        });
        if !self.kr.is_empty() {
            for c in 0..out.len() {
                if self.solid[c] && self.kr[c].is_finite() {
                    out[c] = (out[c] + self.src[c]) / self.cr[c];
                }
            }
        }
    }

    /// Jump the temperature to its steady state for the current (frozen) velocity: the field where
    /// the time-stepped transport (MUSCL advection + conduction + sources) no longer changes.
    /// Defect correction: T ← T + M⁻¹ R(T), R the exact time derivative and M the same operator
    /// with first-order upwind faces (assembled column by column with a distance-2 colouring,
    /// solved by ILU(0)-BiCGSTAB). The fixed point is exactly R(T) = 0, so heat capacities don't
    /// matter: a conducting solid that would take hours to warm up is settled at once.
    /// Returns (outer iterations, total BiCGSTAB iterations, final max |R| in K/s); outer = 0
    /// without heat, max |R| = ∞ if 100 outer iterations did not converge, NaN if it broke down.
    /// Meant for forced convection: with buoyancy T moves the flow too.
    pub fn steady_temperature(&mut self) -> (usize, usize, f64) {
        if !self.heat {
            return (0, 0, 0.0);
        }
        let n = self.nx * self.ny;
        let nx = self.nx;
        let mut row = vec![usize::MAX; n];
        let mut idx = vec![];
        for c in 0..n {
            if self.tk(c).is_some() {
                row[c] = idx.len();
                idx.push(c);
            }
        }
        let m = idx.len();
        if m == 0 {
            return (0, 0, 0.0);
        }
        let nbrs = |c: usize| -> Vec<usize> {
            let (i, j) = ((c % nx) as isize, (c / nx) as isize);
            [(-1, 0), (1, 0), (0, -1), (0, 1)].iter().filter_map(|&(di, dj)| self.wrap(i + di, j + dj).map(|(a, b)| b * nx + a)).filter(|&k| row[k] != usize::MAX).collect()
        };
        let adj: Vec<Vec<usize>> = idx.iter().map(|&c| nbrs(c)).collect();
        // distance-2 colouring: cells of one colour have disjoint stencils, so one probe per colour
        let mut color = vec![usize::MAX; m];
        let mut ncol = 0;
        for r in 0..m {
            let mut used = vec![];
            for &a in &adj[r] {
                used.push(color[row[a]]);
                for &b in &adj[row[a]] {
                    used.push(color[row[b]]);
                }
            }
            let k = (0..).find(|k| !used.contains(k)).unwrap();
            color[r] = k;
            ncol = ncol.max(k + 1);
        }
        let (u, v) = (self.u.clone(), self.v.clone());
        let al = self.alpha;
        let mut t = self.temp.clone();
        let eval = |f: &mut Flow, tt: &[f64], up: bool| -> Vec<f64> {
            f.t_up = up;
            let mut out = vec![0.0; n];
            f.tflux(&u, &v, tt, al, &mut out);
            f.t_up = false;
            out
        };
        // M = −∂R_up/∂T (R_up is affine in T: each probe gives exact columns)
        let base = eval(self, &t, true);
        let mut rows: Vec<Vec<(usize, f64)>> = (0..m).map(|r| vec![(r, 0.0)]).collect();
        for k in 0..ncol {
            let mut tp = t.clone();
            for r in 0..m {
                if color[r] == k {
                    tp[idx[r]] += 1.0;
                }
            }
            let rp = eval(self, &tp, true);
            for col in 0..m {
                if color[col] != k {
                    continue;
                }
                for rr in std::iter::once(idx[col]).chain(adj[col].iter().copied()) {
                    let d = rp[rr] - base[rr];
                    if d != 0.0 {
                        rows[row[rr]].push((col, -d));
                    }
                }
            }
        }
        let a = Csr::from_rows(rows);
        let pre = Ilu0::new(&a);
        let span = idx.iter().map(|&c| t[c]).fold(f64::MIN, f64::max) - idx.iter().map(|&c| t[c]).fold(f64::MAX, f64::min);
        let sides = self.side_t.iter().chain(t.iter()).filter(|x| x.is_finite()).fold((f64::MAX, f64::MIN), |(lo, hi), &x| (lo.min(x), hi.max(x)));
        let scale = span.max(sides.1 - sides.0).max(1.0);
        let (mut outer, mut inner, mut rmax, mut done) = (0, 0, f64::INFINITY, false);
        for _ in 0..100 {
            outer += 1;
            let r = eval(self, &t, false);
            let rr: Vec<f64> = idx.iter().map(|&c| r[c]).collect();
            rmax = rr.iter().fold(0.0f64, |mx, x| mx.max(x.abs()));
            let mut d = vec![0.0; m];
            let (it, _) = bicgstab(&a, &pre, &rr, &mut d, 1e-12, 4 * m + 200);
            inner += it;
            let dmax = d.iter().fold(0.0f64, |mx, x| mx.max(x.abs()));
            for r in 0..m {
                t[idx[r]] += d[r];
            }
            if !dmax.is_finite() {
                return (outer, inner, f64::NAN);
            }
            if dmax <= 1e-11 * scale {
                let r = eval(self, &t, false);
                rmax = idx.iter().fold(0.0f64, |mx, &c| mx.max(r[c].abs()));
                done = true;
                break;
            }
        }
        if !done {
            rmax = f64::INFINITY;
        }
        self.temp = t;
        self.tresid = 0.0;
        (outer, inner, rmax)
    }

    /// Heat flows of the current state, per metre of depth, in K·m²/s (× ρ c_p of the fluid
    /// for W/m): [from bodies: out of obstacles that hold their temperature plus the heat
    /// generated in conducting ones, in from walls, carried in through inflow sides,
    /// carried out through outflow sides]. Steady state: [0] + [1] + [2] = [3].
    pub fn heat_flows(&self) -> [f64; 4] {
        let mut q = [0.0; 4];
        if !self.heat {
            return q;
        }
        q[0] = self.src.iter().sum::<f64>() * self.dx * self.dy;
        self.tfaces(&self.u, &self.v, &self.temp, self.alpha, |_, hi, fl, _, kind| {
            let into = if hi.is_some_and(|r| self.tk(r).is_some()) { fl } else { -fl };
            match kind {
                1 => q[0] += into,
                2 => q[1] += into,
                3 => q[2] += into,
                4 => q[3] -= into,
                _ => {}
            }
        });
        q
    }

    /// Force of the fluid on obstacles, per metre of depth and per unit density (m³/s²;
    /// × ρ for N/m): [Fx, Fy]. `mask`: count only obstacle cells where it is true (one
    /// body); None = all obstacles.
    ///
    /// It is the momentum the scheme hands to the obstacle each second: the pressure on the
    /// faces between fluid and obstacle cells plus the advective and viscous fluxes from
    /// active velocity faces into faces at or inside an obstacle (whose velocity is held at
    /// zero). So it closes the domain's momentum balance exactly (to round-off), advection
    /// included: both faces of an interface build the same MUSCL stencil (`far`). Along a
    /// periodic direction the driving force is a mean pressure drop and pushes the body's
    /// area too. The geometry is the staircase of cells, so the force converges at first to
    /// second order in the cell size towards the smooth body's (Schäfer–Turek check).
    pub fn body_force(&self, mask: Option<&[bool]>) -> [f64; 2] {
        let (nx, ny, dx, dy) = (self.nx, self.ny, self.dx, self.dy);
        let (px, py) = (self.px(), self.py());
        let solid_at = |i: isize, j: isize| -> bool {
            if i < 0 || j < 0 || i >= nx as isize || j >= ny as isize {
                return false;
            }
            let c = j as usize * nx + i as usize;
            self.solid[c] && mask.map_or(true, |m| m[c])
        };
        // is u face (i, j) at or inside an obstacle that counts?
        let u_body = |i: isize, j: isize| -> bool {
            let i = if px { i.rem_euclid(nx as isize) } else { i };
            let j = if py { j.rem_euclid(ny as isize) } else { j };
            if j < 0 || j >= ny as isize || i < 0 || i > nx as isize {
                return false;
            }
            let k = self.ui(i as usize, j as usize);
            if self.uk[k] != HALF && self.uk[k] != BURIED {
                return false;
            }
            let il = if px && i == 0 { nx as isize - 1 } else { i - 1 };
            solid_at(il, j) || solid_at(i, j)
        };
        let v_body = |i: isize, j: isize| -> bool {
            let i = if px { i.rem_euclid(nx as isize) } else { i };
            let j = if py { j.rem_euclid(ny as isize) } else { j };
            if i < 0 || i >= nx as isize || j < 0 || j > ny as isize {
                return false;
            }
            let k = self.vi(i as usize, j as usize);
            if self.vk[k] != HALF && self.vk[k] != BURIED {
                return false;
            }
            let jb = if py && j == 0 { ny as isize - 1 } else { j - 1 };
            solid_at(i, jb) || solid_at(i, j)
        };
        let (u, v, nu) = (&self.u, &self.v, self.nu);
        let mut f = [0.0f64; 2];
        // pressure on the faces between fluid and obstacle cells
        for j in 0..ny {
            for i in 0..nx {
                let c = j * nx + i;
                if self.solid[c] {
                    continue;
                }
                let (ii, jj) = (i as isize, j as isize);
                // at the face, half a cell from the centre: p plus the driving force over that
                // half cell (at rest under a uniform force, ∇p = force exactly: Archimedes)
                // (non-periodic directions). Along a periodic direction the force stands for a mean
                // pressure drop, p_total = p − force·x, added below.
                let (p, hx, hy) = (self.p[c], if px { 0.0 } else { 0.5 * dx * self.force[0] }, if py { 0.0 } else { 0.5 * dy * self.force[1] });
                if solid_at(if px { (ii + 1).rem_euclid(nx as isize) } else { ii + 1 }, jj) {
                    f[0] += (p + hx) * dy;
                }
                if solid_at(if px { (ii - 1).rem_euclid(nx as isize) } else { ii - 1 }, jj) {
                    f[0] -= (p - hx) * dy;
                }
                if solid_at(ii, if py { (jj + 1).rem_euclid(ny as isize) } else { jj + 1 }) {
                    f[1] += (p + hy) * dx;
                }
                if solid_at(ii, if py { (jj - 1).rem_euclid(ny as isize) } else { jj - 1 }) {
                    f[1] -= (p - hy) * dx;
                }
            }
        }
        // the mean pressure −force·x along periodic directions: −∮(−force·x) n ds = force × area,
        // except along rows that are solid all the way round (a wall: no ends to push on)
        if px && self.force[0] != 0.0 {
            for j in 0..ny {
                let n = (0..nx).filter(|&i| solid_at(i as isize, j as isize)).count();
                if n < nx {
                    f[0] += self.force[0] * n as f64 * dx * dy;
                }
            }
        }
        if py && self.force[1] != 0.0 {
            for i in 0..nx {
                let n = (0..ny).filter(|&j| solid_at(i as isize, j as isize)).count();
                if n < ny {
                    f[1] += self.force[1] * n as f64 * dx * dy;
                }
            }
        }
        // advective and viscous fluxes from active u faces into obstacle faces
        let (i0, j0) = (if px { 0 } else { 1 }, if py { 0 } else { 1 });
        for j in 0..ny {
            for i in i0..nx {
                let k = self.ui(i, j);
                if self.uk[k] != ACTIVE {
                    continue;
                }
                let (ii, jj, c) = (i as isize, j as isize, u[k]);
                let (e, w, n, s) = (u_body(ii + 1, jj), u_body(ii - 1, jj), u_body(ii, jj + 1), u_body(ii, jj - 1));
                if !(e || w || n || s) {
                    continue;
                }
                let im = if i == 0 { nx - 1 } else { i - 1 };
                let g = |a: isize, b: isize| self.ug(u, a, b, c);
                let (w2, w1, e1, e2) = (g(ii - 2, jj), g(ii - 1, jj), g(ii + 1, jj), g(ii + 2, jj));
                let (s2, s1, n1, n2) = (g(ii, jj - 2), g(ii, jj - 1), g(ii, jj + 1), g(ii, jj + 2));
                if e {
                    let ue = 0.5 * (c + e1);
                    f[0] += (ue * face(w1, c, e1, e2, ue) - nu * (e1 - c) / dx) * dy;
                }
                if w {
                    let uw = 0.5 * (w1 + c);
                    f[0] -= (uw * face(w2, w1, c, e1, uw) + nu * (w1 - c) / dx) * dy;
                }
                if n {
                    let vn = 0.5 * (v[self.vi(im, j + 1)] + v[self.vi(i, j + 1)]);
                    f[0] += (vn * face(s1, c, n1, n2, vn) - nu * (n1 - c) / dy) * dx;
                }
                if s {
                    let vs = 0.5 * (v[self.vi(im, j)] + v[self.vi(i, j)]);
                    f[0] -= (vs * face(s2, s1, c, n1, vs) + nu * (s1 - c) / dy) * dx;
                }
            }
        }
        for j in j0..ny {
            for i in 0..nx {
                let k = self.vi(i, j);
                if self.vk[k] != ACTIVE {
                    continue;
                }
                let (ii, jj, c) = (i as isize, j as isize, v[k]);
                let (e, w, n, s) = (v_body(ii + 1, jj), v_body(ii - 1, jj), v_body(ii, jj + 1), v_body(ii, jj - 1));
                if !(e || w || n || s) {
                    continue;
                }
                let jm = if j == 0 { ny - 1 } else { j - 1 };
                let g = |a: isize, b: isize| self.vg(v, a, b, c);
                let (w2, w1, e1, e2) = (g(ii - 2, jj), g(ii - 1, jj), g(ii + 1, jj), g(ii + 2, jj));
                let (s2, s1, n1, n2) = (g(ii, jj - 2), g(ii, jj - 1), g(ii, jj + 1), g(ii, jj + 2));
                if n {
                    let vn = 0.5 * (c + n1);
                    f[1] += (vn * face(s1, c, n1, n2, vn) - nu * (n1 - c) / dy) * dx;
                }
                if s {
                    let vs = 0.5 * (s1 + c);
                    f[1] -= (vs * face(s2, s1, c, n1, vs) + nu * (s1 - c) / dy) * dx;
                }
                if e {
                    let ue = 0.5 * (u[self.ui(i + 1, jm)] + u[self.ui(i + 1, j)]);
                    f[1] += (ue * face(w1, c, e1, e2, ue) - nu * (e1 - c) / dx) * dy;
                }
                if w {
                    let uw = 0.5 * (u[self.ui(i, jm)] + u[self.ui(i, j)]);
                    f[1] -= (uw * face(w2, w1, c, e1, uw) + nu * (w1 - c) / dx) * dy;
                }
            }
        }
        f
    }

    /// Force of the fluid on one obstacle per metre of depth and per unit density (m³/s²): the
    /// momentum the scheme hands to it each second, read off a ring around it. With a weight ψ that
    /// is 1 on and near the body and falls smoothly to 0 well before any side or other obstacle,
    /// summing ψ × (each active face's momentum update) and regrouping by parts gives
    ///   F = Σ_interfaces F_i (ψ_b − ψ_a) + Σ_cells p (ψ_east − ψ_west) − Σ_faces ψ (∂u/∂t − f) A
    /// (F_i the scheme's advective + viscous flux between neighbouring faces a → b, f the driving
    /// force), the discrete form of the volume integral the Schäfer–Turek reference values were
    /// computed with (John 2004). Only faces where ψ changes enter, away from the wall, so it needs
    /// nothing from the outline treatment: on a staircase it equals `body_force` (to round-off), and it works the same for smooth outlines (cut cells). ∂u/∂t (small near a
    /// no-slip wall) is the last two steps' change extrapolated to the current time.
    ///
    /// `phib`: a signed distance to this body at the (nx+1)·(ny+1) cell corners (index
    /// j·(nx+1)+i, negative inside). ψ = 1 up to distance δ₁, then ½(1 + cos) down to 0 at δ₂ =
    /// min(0.9 × the gap to the nearest side or other obstacle cell, the gap less a cell), δ₁ = max(0.3 δ₂, 1.5 cells).
    /// [NaN, NaN] when that leaves the ring fewer than 3 cells wide.
    pub fn outline_force(&self, phib: &[f64]) -> [f64; 2] {
        let (nx, ny, dx, dy) = (self.nx, self.ny, self.dx, self.dy);
        let n1 = nx + 1;
        if phib.len() != n1 * (ny + 1) {
            return [f64::NAN; 2];
        }
        let pc = |i: usize, j: usize| 0.25 * (phib[j * n1 + i] + phib[j * n1 + i + 1] + phib[(j + 1) * n1 + i] + phib[(j + 1) * n1 + i + 1]);
        let h = dx.max(dy);
        // the gap: to every side (periodic ones too) and to obstacle cells of other bodies
        let mut gap = f64::INFINITY;
        for j in 0..=ny {
            for i in 0..=nx {
                if i == 0 || j == 0 || i == nx || j == ny {
                    gap = gap.min(phib[j * n1 + i]);
                }
            }
        }
        for j in 0..ny {
            for i in 0..nx {
                let d = pc(i, j);
                if self.solid[j * nx + i] && d > 0.75 * dx.hypot(dy) {
                    gap = gap.min(d - 0.5 * dx.hypot(dy));
                }
            }
        }
        // ψ = 0 on every face next to a side or another body: the inner corners of those faces are
        // a cell closer than the gap, so 0.9 × gap alone let a little wall shear into the ring
        let d2 = (0.9 * gap).min(gap - h);
        let d1 = (0.3 * d2).max(1.5 * h);
        if !(d2 - d1 >= 3.0 * h) {
            return [f64::NAN; 2];
        }
        let psi: Vec<f64> = phib
            .iter()
            .map(|&d| if d <= d1 { 1.0 } else if d >= d2 { 0.0 } else { 0.5 * (1.0 + (std::f64::consts::PI * (d - d1) / (d2 - d1)).cos()) })
            .collect();
        let (u, v, p) = (&self.u, &self.v, &self.p);
        let mut f = [0.0f64; 2];
        let area = dx * dy;
        let (nu, px, py) = (self.nu, self.px(), self.py());
        let pu = |i: usize, j: usize| 0.5 * (psi[j * n1 + i] + psi[(j + 1) * n1 + i]);
        let pv = |i: usize, j: usize| 0.5 * (psi[j * n1 + i] + psi[j * n1 + i + 1]);
        // the neighbour face (wrapping round periodic sides), if active
        let un = |i: usize, j: usize| -> Option<(usize, usize)> {
            let i = if px && i == nx { 0 } else { i };
            let j = if py && j == ny { 0 } else { j };
            (i <= nx && j < ny && self.uk[self.ui(i, j)] == ACTIVE).then_some((i, j))
        };
        let vn_ = |i: usize, j: usize| -> Option<(usize, usize)> {
            let i = if px && i == nx { 0 } else { i };
            let j = if py && j == ny { 0 } else { j };
            (i < nx && j <= ny && self.vk[self.vi(i, j)] == ACTIVE).then_some((i, j))
        };
        // x momentum: fluxes between neighbouring active u faces where ψ changes
        for j in 0..ny {
            for i in 0..=nx {
                let k = self.ui(i, j);
                if self.uk[k] != ACTIVE {
                    continue;
                }
                let sf = pu(i, j);
                let (ii, jj, c) = (i as isize, j as isize, u[k]);
                let g = |a: isize, b: isize| self.ug(u, a, b, c);
                let im = if i == 0 { nx - 1 } else { i - 1 };
                if let Some((a, b)) = un(i + 1, j) {
                    let sg = pu(a, b);
                    if sg != sf {
                        let [w2, w1, e1, e2, ..] = self.adv_ghosts(true, i, j, c, [g(ii - 2, jj), g(ii - 1, jj), g(ii + 1, jj), g(ii + 2, jj), 0.0, 0.0, 0.0, 0.0]);
                        let _ = w2;
                        let e2 = self.far(true, ii + 1, jj, e1, ii + 2, jj, e2);
                        let ue = 0.5 * (c + e1);
                        f[0] += (ue * face(w1, c, e1, e2, ue) - nu * (e1 - c) / dx) * dy * (sg - sf);
                    }
                }
                if let Some((a, b)) = un(i, j + 1) {
                    let sg = pu(a, b);
                    if sg != sf {
                        let [_, _, _, _, s2, s1, n1, n2] = self.adv_ghosts(true, i, j, c, [0.0, 0.0, 0.0, 0.0, g(ii, jj - 2), g(ii, jj - 1), g(ii, jj + 1), g(ii, jj + 2)]);
                        let _ = s2;
                        let n2 = self.far(true, ii, jj + 1, n1, ii, jj + 2, n2);
                        let vn = 0.5 * (v[self.vi(im, j + 1)] + v[self.vi(i.min(nx - 1), j + 1)]);
                        f[0] += (vn * face(s1, c, n1, n2, vn) - nu * (n1 - c) / dy) * dx * (sg - sf);
                    }
                }
            }
        }
        // y momentum
        for j in 0..=ny {
            for i in 0..nx {
                let k = self.vi(i, j);
                if self.vk[k] != ACTIVE {
                    continue;
                }
                let sf = pv(i, j);
                let (ii, jj, c) = (i as isize, j as isize, v[k]);
                let g = |a: isize, b: isize| self.vg(v, a, b, c);
                let jm = if j == 0 { ny - 1 } else { j - 1 };
                if let Some((a, b)) = vn_(i, j + 1) {
                    let sg = pv(a, b);
                    if sg != sf {
                        let [_, _, _, _, _, s1, n1, n2] = self.adv_ghosts(false, i, j, c, [0.0, 0.0, 0.0, 0.0, g(ii, jj - 2), g(ii, jj - 1), g(ii, jj + 1), g(ii, jj + 2)]);
                        let n2 = self.far(false, ii, jj + 1, n1, ii, jj + 2, n2);
                        let vn = 0.5 * (c + n1);
                        f[1] += (vn * face(s1, c, n1, n2, vn) - nu * (n1 - c) / dy) * dx * (sg - sf);
                    }
                }
                if let Some((a, b)) = vn_(i + 1, j) {
                    let sg = pv(a, b);
                    if sg != sf {
                        let [_, w1, e1, e2, ..] = self.adv_ghosts(false, i, j, c, [0.0, g(ii - 1, jj), g(ii + 1, jj), g(ii + 2, jj), 0.0, 0.0, 0.0, 0.0]);
                        let e2 = self.far(false, ii + 1, jj, e1, ii + 2, jj, e2);
                        let ue = 0.5 * (u[self.ui(i + 1, jm)] + u[self.ui(i + 1, j.min(ny - 1))]);
                        f[1] += (ue * face(w1, c, e1, e2, ue) - nu * (e1 - c) / dx) * dy * (sg - sf);
                    }
                }
            }
        }
        // pressure where ψ changes across a cell: p (ψ_east − ψ_west) along the cell's side
        for j in 0..ny {
            for i in 0..nx {
                let c = j * nx + i;
                if !self.pcell[c] {
                    continue;
                }
                if let (Some(w), Some(e)) = (un(i, j), un(i + 1, j)) {
                    f[0] += p[c] * dy * (pu(e.0, e.1) - pu(w.0, w.1));
                }
                if let (Some(s_), Some(n_)) = (vn_(i, j), vn_(i, j + 1)) {
                    f[1] += p[c] * dx * (pv(n_.0, n_.1) - pv(s_.0, s_.1));
                }
            }
        }
        // the driving force. Along a periodic direction it stands for a mean pressure drop: as the
        // scheme applies it, on every active face, plus its push on the body's area. Otherwise
        // (gravity-like) the pressure carries its hydrostatic part, and ψ f over the fluid is
        // ∫ψ over every face slot less the body's area: at rest the force is then Archimedes' on
        // the body's area (the outline's, or the staircase's cells) whatever the ring.
        if self.force != [0.0; 2] {
            let mut body = 0.0;
            for j in 0..ny {
                for i in 0..nx {
                    let q = [phib[j * n1 + i], phib[j * n1 + i + 1], phib[(j + 1) * n1 + i], phib[(j + 1) * n1 + i + 1]];
                    body += if self.outline() { 1.0 - frac_pos(q) } else if self.solid[j * nx + i] && q.iter().sum::<f64>() < 0.0 { 1.0 } else { 0.0 } * area;
                }
            }
            let (mut au, mut su, mut av, mut sv) = (0.0, 0.0, 0.0, 0.0);
            for j in 0..ny {
                for i in 0..=nx {
                    let k = self.ui(i, j);
                    if (1..nx).contains(&i) || (px && i == 0) {
                        su += pu(i, j) * area;
                    }
                    if self.uk[k] == ACTIVE {
                        au += pu(i, j) * area;
                    }
                }
            }
            for j in 0..=ny {
                for i in 0..nx {
                    let k = self.vi(i, j);
                    if (1..ny).contains(&j) || (py && j == 0) {
                        sv += pv(i, j) * area;
                    }
                    if self.vk[k] == ACTIVE {
                        av += pv(i, j) * area;
                    }
                }
            }
            f[0] += self.force[0] * if px { au + body } else { su - body };
            f[1] += self.force[1] * if py { av + body } else { sv - body };
        }
        // ψ ∂u/∂t on the open velocity faces
        let rate = |d: &[f64], d0: &[f64], k: usize| -> f64 {
            if d.len() <= k {
                return 0.0;
            }
            if d0.len() == d.len() && self.dt0 > 0.0 {
                d[k] + (d[k] - d0[k]) * self.dt / (self.dt + self.dt0)
            } else {
                d[k]
            }
        };
        for j in 0..ny {
            for i in 0..=nx {
                let k = self.ui(i, j);
                if self.uk[k] == ACTIVE {
                    let s = 0.5 * (psi[j * n1 + i] + psi[(j + 1) * n1 + i]);
                    f[0] -= s * rate(&self.du, &self.du0, k) * area;
                }
            }
        }
        for j in 0..=ny {
            for i in 0..nx {
                let k = self.vi(i, j);
                if self.vk[k] == ACTIVE {
                    let s = 0.5 * (psi[j * n1 + i] + psi[j * n1 + i + 1]);
                    f[1] -= s * rate(&self.dv, &self.dv0, k) * area;
                }
            }
        }
        f
    }

    /// Nusselt number Nu = q·dh / (k (T_wall − T_bulk)) on column i of a channel whose
    /// bottom and top walls are at fixed temperatures: mean of the two walls. The wall
    /// gradient uses a second-order one-sided formula; T_bulk is velocity-weighted.
    pub fn wall_nusselt(&self, i: usize, dh: f64) -> f64 {
        let (nx, ny, dy) = (self.nx, self.ny, self.dy);
        let (mut ut, mut us) = (0.0, 0.0);
        for j in 0..ny {
            let c = j * nx + i;
            if !self.solid[c] {
                let uc = 0.5 * (self.u[self.ui(i, j)] + self.u[self.ui(i + 1, j)]);
                ut += uc * self.temp[c];
                us += uc;
            }
        }
        let tb = ut / us;
        let t = |j: usize| self.temp[j * nx + i];
        let (wb, wt) = (self.side_t[YM], self.side_t[YP]);
        let nb = (8.0 * wb - 9.0 * t(0) + t(1)) / (3.0 * dy) * dh / (wb - tb);
        let nt = (8.0 * wt - 9.0 * t(ny - 1) + t(ny - 2)) / (3.0 * dy) * dh / (wt - tb);
        0.5 * (nb + nt)
    }

    /// Inflow profile factor on side s at face m along it: 1, or 6·x(1 − x) when parabolic.
    fn shape(&self, s: usize, m: usize) -> f64 {
        if !self.profile[s] {
            return 1.0;
        }
        let n = if s < 2 { self.ny } else { self.nx };
        let x = (m as f64 + 0.5) / n as f64;
        6.0 * x * (1.0 - x)
    }

    pub fn max_speed(&self) -> f64 {
        let mut m = self.u.iter().chain(self.v.iter()).fold(0.0f64, |m, x| m.max(x.abs()));
        for (k, s) in self.side.iter().enumerate() {
            if let Side::Inflow(w) | Side::Moving(w) = *s {
                m = m.max(w.abs() * if self.profile[k] && matches!(s, Side::Inflow(_)) { 1.5 } else { 1.0 });
            }
        }
        m
    }

    /// Largest stable step: advection (Courant number `cfl`) and explicit diffusion combined.
    pub fn stable_dt(&self) -> f64 {
        self.stable_dt_for(self.implicit)
    }

    /// Pick the scheme for the next step when `auto` is on.
    fn choose(&mut self) {
        if self.auto {
            self.implicit = self.stable_dt_for(true) > 2.0 * self.stable_dt_for(false);
        }
    }

    /// Largest stable step with explicit (false) or implicit (true) diffusion.
    pub fn stable_dt_for(&self, implicit: bool) -> f64 {
        let um = self.max_speed();
        let ic = um / self.dx + um / self.dy; // 1/dt from advection, per unit Courant number
        // explicit diffusion of momentum, and of heat (half-cell distances at fixed-T
        // walls make its largest eigenvalue up to 1.5× the interior one)
        // (conducting obstacles: up to 2·k/(ρc) relative to the fluid; the implicit cap below
        // follows the fluid's own diffusion)
        let kd = if implicit || self.kr.is_empty() { 1.5 } else { 1.5f64.max(2.0 * self.diff_ratio()) };
        // (smooth outlines: a wall closer than a face spacing stiffens the viscous term)
        let nu = if implicit { self.nu } else { self.nu * self.stiff };
        let d = if self.heat { nu.max(self.alpha * kd) } else { nu };
        let mut iv = d * (1.0 / (self.dx * self.dx) + 1.0 / (self.dy * self.dy)) / 0.4;
        let mut inv = ic / self.cfl;
        if implicit {
            // diffusion is stable at any step; keep it within 25× the explicit limit so
            // diffusion-led transients stay resolved
            iv /= 25.0;
            // from rest, buoyancy is what sets the pace: a cell's worth of travel per step
            let gb = (self.gravity * self.beta).abs();
            if self.heat && gb > 0.0 {
                let dtm = self.temp.iter().zip(&self.solid).filter(|(_, s)| !**s).fold(0.0f64, |m, (t, _)| m.max((t - self.t_ref).abs()));
                let sides = self.side_t.iter().filter(|t| t.is_finite()).fold(dtm, |m, t| m.max((t - self.t_ref).abs()));
                if sides > 0.0 {
                    inv = inv.max((gb * sides / self.dx.min(self.dy)).sqrt() / self.cfl);
                }
            }
        }
        inv += iv;
        if inv > 0.0 {
            1.0 / inv
        } else {
            1.0
        }
    }

    /// ∇² on the active u (or v) faces with the same ghost values as `rhs`: walls and
    /// inflow sides mirror (no-slip), moving walls 2w − u, slip and outflow sides copy,
    /// buried faces mirror, fixed and half faces are known values, outflow faces copy.
    fn build_vel_op(&self, is_u: bool) -> DiffOp {
        let (nx, ny) = (self.nx, self.ny);
        let (ax, ay) = (1.0 / (self.dx * self.dx), 1.0 / (self.dy * self.dy));
        let (ni, nj) = if is_u { (nx + 1, ny) } else { (nx, ny + 1) };
        let (kind, vals) = if is_u { (&self.uk, &self.u) } else { (&self.vk, &self.v) };
        let mut row = vec![usize::MAX; ni * nj];
        let mut idx = vec![];
        for k in 0..ni * nj {
            if kind[k] == ACTIVE {
                row[k] = idx.len();
                idx.push(k);
            }
        }
        let (mut rows, mut b) = (Vec::with_capacity(idx.len()), Vec::with_capacity(idx.len()));
        for (r, &k) in idx.iter().enumerate() {
            let (i, j) = ((k % ni) as isize, (k / ni) as isize);
            let (mut e, mut d, mut bb) = (vec![], 0.0, 0.0);
            for (di, dj) in [(-1isize, 0isize), (1, 0), (0, -1), (0, 1)] {
                let w = if di != 0 { ax } else { ay };
                let (mut a, mut c) = (i + di, j + dj);
                if self.px() {
                    a = a.rem_euclid(nx as isize);
                }
                if self.py() {
                    c = c.rem_euclid(ny as isize);
                }
                let inside = a >= 0 && c >= 0 && (a as usize) < ni && (c as usize) < nj;
                // neighbour value g = al·q + be (al, be) or an unknown (col)
                let (al, be, col) = if !inside {
                    let s = if is_u { if c < 0 { YM } else { YP } } else if a < 0 { XM } else { XP };
                    match self.side[s] {
                        Side::Moving(wv) => (-1.0, 2.0 * wv, None),
                        Side::Slip | Side::Outflow => (1.0, 0.0, None),
                        _ => (-1.0, 0.0, None),
                    }
                } else {
                    let m = c as usize * ni + a as usize;
                    match kind[m] {
                        ACTIVE => (0.0, 0.0, Some(row[m])),
                        BURIED => match self.ib_theta(is_u, i as usize, j as usize, i + di, j + dj) {
                            Some(t) => (-(1.0 - t) / t, 0.0, None),
                            None => (-1.0, 0.0, None),
                        },
                        OUT => (1.0, 0.0, None),
                        _ => (0.0, vals[m], None),
                    }
                };
                match col {
                    Some(cc) => {
                        d += w;
                        e.push((cc, -w));
                    }
                    None => {
                        d += w * (1.0 - al);
                        bb += w * be;
                    }
                }
            }
            e.push((r, d));
            rows.push(e);
            b.push(bb);
        }
        let m = vec![1.0; idx.len()];
        DiffOp { k: Csr::from_rows(rows), b, m, idx }
    }

    /// ∇·(κ∇T) on the fluid and conducting cells with the boundary rules of `tfaces`:
    /// obstacles and walls at a fixed temperature half a cell away, inflow at its
    /// temperature, the rest insulated; harmonic-mean conductivity between cells.
    fn build_t_op(&self) -> DiffOp {
        let (nx, ny) = (self.nx, self.ny);
        let (ax, ay) = (1.0 / (self.dx * self.dx), 1.0 / (self.dy * self.dy));
        let mut row = vec![usize::MAX; nx * ny];
        let mut idx = vec![];
        for c in 0..nx * ny {
            if self.tk(c).is_some() {
                row[c] = idx.len();
                idx.push(c);
            }
        }
        let (mut rows, mut b) = (Vec::with_capacity(idx.len()), Vec::with_capacity(idx.len()));
        for (r, &c) in idx.iter().enumerate() {
            let (i, j) = ((c % nx) as isize, (c / nx) as isize);
            let (mut e, mut d, mut bb) = (vec![], 0.0, 0.0);
            let kc = self.tk(c).unwrap_or(1.0);
            for (di, dj) in [(-1isize, 0isize), (1, 0), (0, -1), (0, 1)] {
                let w0 = if di != 0 { ax } else { ay };
                let w = w0 * kc;
                if let Some((a, cc)) = self.wrap(i + di, j + dj) {
                    let m = cc * nx + a;
                    match self.tk(m) {
                        None => {
                            d += 2.0 * w;
                            bb += 2.0 * w * self.temp[m];
                        }
                        Some(km) => {
                            let g = w0 * 2.0 * kc * km / (kc + km);
                            d += g;
                            e.push((row[m], -g));
                        }
                    }
                } else {
                    let s = if di < 0 { XM } else if di > 0 { XP } else if dj < 0 { YM } else { YP };
                    let tb = self.side_t[s];
                    let fixed = tb.is_finite() && matches!(self.side[s], Side::Inflow(_) | Side::Wall | Side::Moving(_));
                    if fixed {
                        d += 2.0 * w;
                        bb += 2.0 * w * tb;
                    }
                }
            }
            e.push((r, d));
            rows.push(e);
            b.push(bb);
        }
        let m = idx.iter().map(|&c| if self.solid[c] { self.cr[c] } else { 1.0 }).collect();
        DiffOp { k: Csr::from_rows(rows), b, m, idx }
    }

    /// Heun step with implicit diffusion (A = advection + buoyancy, D = diffusion):
    ///   (I − Δt D) q₁ = q₀ + Δt A(q₀)                                  then project
    ///   (I − ½Δt D) q₂ = q₀ + ½Δt (A(q₀) + A(q₁)) + ½Δt D q₀            then project
    /// for u, v (with −Δt∇p of the current pressure, incremental correction). Temperature
    /// uses the L-stable IMEX scheme ARS(2,2,2) (Ascher, Ruuth & Spiteri 1997), γ = 1 − 1/√2,
    /// δ = 1 − 1/(2γ):
    ///   (I − γΔt D) Q₁ = T₀ + γΔt A(T₀)
    ///   (I − γΔt D) T₂ = T₀ + Δt (δ A(T₀) + (1 − δ) A(Q₁)) + (1 − γ)Δt D Q₁
    /// with A(Q₁) advected by the velocity at t + γΔt: stiff modes (a well-conducting solid
    /// with a small heat capacity) are damped instead of ringing as under Crank–Nicolson.
    /// At a steady state both are exactly A + D = 0: the same discrete steady solution as
    /// the explicit scheme, reached with steps set by the flow speed only.
    fn step_implicit(&mut self, dt: f64) {
        if self.heat && self.top.is_none() {
            self.top = Some(self.build_t_op());
        }
        let (nu, al) = (self.nu, self.alpha);
        let (u0, v0) = (self.u.clone(), self.v.clone());
        let t0 = if self.heat { self.temp.clone() } else { vec![] };
        let (mut fu0, mut fv0) = (vec![0.0; u0.len()], vec![0.0; v0.len()]);
        self.rhs(&u0, &v0, &mut fu0, &mut fv0, 0.0);
        self.buoyancy(&t0, &mut fv0);
        // stage 1
        let mut u1: Vec<f64> = u0.iter().zip(&fu0).map(|(a, f)| a + dt * f).collect();
        let mut v1: Vec<f64> = v0.iter().zip(&fv0).map(|(a, f)| a + dt * f).collect();
        let p = self.p.clone();
        self.apply_grad(&mut u1, &mut v1, &p, dt);
        let mut it = self.uop.as_ref().map_or(0, |o| o.solve(&mut u1, dt * nu));
        it += self.vop.as_ref().map_or(0, |o| o.solve(&mut v1, dt * nu));
        self.project(&mut u1, &mut v1, dt, true);
        let mut ft0 = vec![0.0; t0.len()];
        let (g, de) = (1.0 - std::f64::consts::FRAC_1_SQRT_2, 1.0 - 0.5 / (1.0 - std::f64::consts::FRAC_1_SQRT_2));
        let (mut q1, mut t1) = (vec![], vec![]);
        if self.heat {
            self.tflux(&u0, &v0, &t0, 0.0, &mut ft0);
            q1 = t0.iter().zip(&ft0).map(|(a, f)| a + g * dt * f).collect();
            it += self.top.as_ref().map_or(0, |o| o.solve(&mut q1, g * dt * al));
            // the temperature at t + Δt for the buoyancy of the velocity's second stage
            t1 = t0.iter().zip(&q1).map(|(a, q)| a + (q - a) / g).collect();
        }
        // stage 2
        let (mut fu1, mut fv1) = (vec![0.0; u0.len()], vec![0.0; v0.len()]);
        self.rhs(&u1, &v1, &mut fu1, &mut fv1, 0.0);
        self.buoyancy(&t1, &mut fv1);
        let mut u2: Vec<f64> = (0..u0.len()).map(|k| u0[k] + 0.5 * dt * (fu0[k] + fu1[k])).collect();
        let mut v2: Vec<f64> = (0..v0.len()).map(|k| v0[k] + 0.5 * dt * (fv0[k] + fv1[k])).collect();
        if let Some(o) = &self.uop {
            o.add_lap(&u0, 0.5 * dt * nu, &mut u2);
        }
        if let Some(o) = &self.vop {
            o.add_lap(&v0, 0.5 * dt * nu, &mut v2);
        }
        let p = self.p.clone();
        self.apply_grad(&mut u2, &mut v2, &p, dt);
        it += self.uop.as_ref().map_or(0, |o| o.solve(&mut u2, 0.5 * dt * nu));
        it += self.vop.as_ref().map_or(0, |o| o.solve(&mut v2, 0.5 * dt * nu));
        self.project(&mut u2, &mut v2, dt, true);
        if self.heat {
            let mut ft1 = vec![0.0; t0.len()];
            let ug: Vec<f64> = u0.iter().zip(&u1).map(|(a, b)| (1.0 - g) * a + g * b).collect();
            let vg: Vec<f64> = v0.iter().zip(&v1).map(|(a, b)| (1.0 - g) * a + g * b).collect();
            self.tflux(&ug, &vg, &q1, 0.0, &mut ft1);
            let mut t2: Vec<f64> = (0..t0.len()).map(|k| t0[k] + dt * (de * ft0[k] + (1.0 - de) * ft1[k])).collect();
            if let Some(o) = &self.top {
                o.add_lap(&q1, (1.0 - g) * dt * al, &mut t2);
                it += o.solve(&mut t2, g * dt * al);
            }
            self.tresid = t2.iter().zip(&t0).fold(0.0f64, |m, (a, b)| m.max((a - b).abs())) / dt;
            self.temp = t2;
        }
        self.diff_iters += it as u64;
        let mut r = 0.0f64;
        for k in 0..u2.len() {
            r = r.max((u2[k] - u0[k]).abs());
        }
        for k in 0..v2.len() {
            r = r.max((v2[k] - v0[k]).abs());
        }
        if u2.iter().chain(&v2).any(|x| !x.is_finite()) {
            r = f64::NAN; // blown up: let the caller see it (max() skips NaN)
        }
        self.resid = r / dt;
        self.rates(&u0, &v0, &u2, &v2, dt);
        self.u = u2;
        self.v = v2;
        self.t += dt;
        self.dt = dt;
        self.steps += 1;
    }

    /// Keep (u − u0)/dt of this step and the last for ∂u/∂t in `outline_force`.
    fn rates(&mut self, u0: &[f64], v0: &[f64], u: &[f64], v: &[f64], dt: f64) {
        self.du0 = std::mem::take(&mut self.du);
        self.dv0 = std::mem::take(&mut self.dv);
        self.dt0 = self.dt;
        self.du = u.iter().zip(u0).map(|(a, b)| (a - b) / dt).collect();
        self.dv = v.iter().zip(v0).map(|(a, b)| (a - b) / dt).collect();
    }

    /// One Heun step of size dt.
    pub fn step(&mut self, dt: f64) {
        if self.implicit {
            return self.step_implicit(dt);
        }
        let (u0, v0) = (self.u.clone(), self.v.clone());
        let t0 = if self.heat { self.temp.clone() } else { vec![] };
        let mut fu = vec![0.0; u0.len()];
        let mut fv = vec![0.0; v0.len()];
        self.rhs(&u0, &v0, &mut fu, &mut fv, self.nu);
        self.buoyancy(&t0, &mut fv);
        let mut u1: Vec<f64> = u0.iter().zip(&fu).map(|(a, f)| a + dt * f).collect();
        let mut v1: Vec<f64> = v0.iter().zip(&fv).map(|(a, f)| a + dt * f).collect();
        self.project(&mut u1, &mut v1, dt, false);
        // temperature: Heun with the same (divergence-free) velocities as each stage
        let mut t1 = vec![];
        let mut ft = vec![0.0; t0.len()];
        if self.heat {
            self.tflux(&u0, &v0, &t0, self.alpha, &mut ft);
            t1 = t0.iter().zip(&ft).map(|(a, f)| a + dt * f).collect();
        }
        self.rhs(&u1, &v1, &mut fu, &mut fv, self.nu);
        self.buoyancy(&t1, &mut fv);
        if self.heat {
            self.tflux(&u1, &v1, &t1, self.alpha, &mut ft);
            let t2: Vec<f64> = (0..t0.len()).map(|k| 0.5 * (t0[k] + t1[k] + dt * ft[k])).collect();
            self.tresid = t2.iter().zip(&t0).fold(0.0f64, |m, (a, b)| m.max((a - b).abs())) / dt;
            self.temp = t2;
        }
        let mut u2: Vec<f64> = (0..u0.len()).map(|k| 0.5 * (u0[k] + u1[k] + dt * fu[k])).collect();
        let mut v2: Vec<f64> = (0..v0.len()).map(|k| 0.5 * (v0[k] + v1[k] + dt * fv[k])).collect();
        self.project(&mut u2, &mut v2, 0.5 * dt, false);
        let mut r = 0.0f64;
        for k in 0..u2.len() {
            r = r.max((u2[k] - u0[k]).abs());
        }
        for k in 0..v2.len() {
            r = r.max((v2[k] - v0[k]).abs());
        }
        if u2.iter().chain(&v2).any(|x| !x.is_finite()) {
            r = f64::NAN; // blown up: let the caller see it (max() skips NaN)
        }
        self.resid = r / dt;
        self.rates(&u0, &v0, &u2, &v2, dt);
        self.u = u2;
        self.v = v2;
        self.t += dt;
        self.dt = dt;
        self.steps += 1;
    }

    /// Advance to t_end in stable steps. 1 = reached, 2 = step budget used, 0 = blew up.
    pub fn advance_to(&mut self, t_end: f64, max_steps: u32) -> u32 {
        let mut n = 0;
        while self.t < t_end * (1.0 - 1e-13) {
            if n >= max_steps {
                return 2;
            }
            self.choose();
            let mut dt = self.stable_dt();
            let room = t_end - self.t;
            if dt >= room {
                dt = room;
            } else if dt > 0.5 * room {
                dt = 0.5 * room;
            }
            self.step(dt);
            n += 1;
            if !self.resid.is_finite() {
                return 0;
            }
        }
        1
    }

    /// Run until max |Δu/Δt| < tol (or t_max). Returns the time reached.
    pub fn run_to_steady(&mut self, tol: f64, t_max: f64) -> f64 {
        while self.t < t_max {
            self.choose();
            let dt = self.stable_dt();
            self.step(dt);
            if self.steps > 20 && self.resid < tol {
                break;
            }
            if !self.resid.is_finite() {
                break;
            }
        }
        self.t
    }

    /// Volume flux through the domain sides per metre of depth: (in, out), both ≥ 0.
    pub fn side_flux(&self) -> (f64, f64) {
        let (nx, ny) = (self.nx, self.ny);
        let (mut qi, mut qo) = (0.0, 0.0);
        let mut add = |q: f64| if q >= 0.0 { qi += q } else { qo -= q };
        // periodic sides: what leaves one side enters the other, not the domain
        if !self.px() {
            for j in 0..ny {
                add(self.u[self.ui(0, j)] * self.dy);
                add(-self.u[self.ui(nx, j)] * self.dy);
            }
        }
        if !self.py() {
            for i in 0..nx {
                add(self.v[self.vi(i, 0)] * self.dx);
                add(-self.v[self.vi(i, ny)] * self.dx);
            }
        }
        (qi, qo)
    }

    /// u at a vertical face, read from the solution (for profiles).
    pub fn u_face(&self, i: usize, j: usize) -> f64 {
        self.u[self.ui(i, j)]
    }
    pub fn v_face(&self, i: usize, j: usize) -> f64 {
        self.v[self.vi(i, j)]
    }

    /// Cell fields: 0 u, 1 v (cell centre), 2 kinematic pressure, 3 vorticity, 4 speed
    /// (NaN in obstacles); 5 temperature (obstacles hold their surface temperature).
    pub fn field(&self, what: u32, out: &mut [f64]) {
        let (nx, ny) = (self.nx, self.ny);
        for j in 0..ny {
            for i in 0..nx {
                let c = j * nx + i;
                if what == 5 {
                    out[c] = if self.heat { self.temp[c] } else { f64::NAN };
                    continue;
                }
                if self.solid[c] {
                    out[c] = f64::NAN;
                    continue;
                }
                let uc = 0.5 * (self.u[self.ui(i, j)] + self.u[self.ui(i + 1, j)]);
                let vc = 0.5 * (self.v[self.vi(i, j)] + self.v[self.vi(i, j + 1)]);
                out[c] = match what {
                    0 => uc,
                    1 => vc,
                    2 => self.p[c],
                    3 => {
                        let mut w = 0.0;
                        for (ci, cj) in [(i, j), (i + 1, j), (i, j + 1), (i + 1, j + 1)] {
                            w += self.corner_vorticity(ci as isize, cj as isize);
                        }
                        0.25 * w
                    }
                    _ => uc.hypot(vc),
                };
            }
        }
    }

    fn corner_vorticity(&self, i: isize, j: isize) -> f64 {
        let (u, v) = (&self.u, &self.v);
        let a = self.vg(v, i - 1, j, 0.0);
        let b = self.vg(v, i, j, a);
        let a = self.vg(v, i - 1, j, b);
        let c = self.ug(u, i, j - 1, 0.0);
        let d = self.ug(u, i, j, c);
        let c = self.ug(u, i, j - 1, d);
        (b - a) / self.dx - (d - c) / self.dy
    }
}

/// Fraction of a cell where a level set, bilinear between its corner values [(0,0), (1,0), (0,1),
/// (1,1)], is positive: 8 × 8 midpoint samples (exact when no corner changes sign).
fn frac_pos(q: [f64; 4]) -> f64 {
    if q.iter().all(|&x| x > 0.0) {
        return 1.0;
    }
    if q.iter().all(|&x| x <= 0.0) {
        return 0.0;
    }
    let mut n = 0;
    for a in 0..8 {
        for b in 0..8 {
            let (x, y) = ((a as f64 + 0.5) / 8.0, (b as f64 + 0.5) / 8.0);
            let v = q[0] * (1.0 - x) * (1.0 - y) + q[1] * x * (1.0 - y) + q[2] * (1.0 - x) * y + q[3] * x * y;
            if v > 0.0 {
                n += 1;
            }
        }
    }
    n as f64 / 64.0
}

/// Ghia, Ghia & Shin (1982), lid-driven cavity at Re = 100: u along the vertical
/// centreline (y, u/U) and v along the horizontal centreline (x, v/U).
pub const GHIA_RE100_U: [(f64, f64); 17] = [
    (1.0000, 1.00000),
    (0.9766, 0.84123),
    (0.9688, 0.78871),
    (0.9609, 0.73722),
    (0.9531, 0.68717),
    (0.8516, 0.23151),
    (0.7344, 0.00332),
    (0.6172, -0.13641),
    (0.5000, -0.20581),
    (0.4531, -0.21090),
    (0.2813, -0.15662),
    (0.1719, -0.10150),
    (0.1016, -0.06434),
    (0.0703, -0.04775),
    (0.0625, -0.04192),
    (0.0547, -0.03717),
    (0.0000, 0.00000),
];
pub const GHIA_RE100_V: [(f64, f64); 17] = [
    (1.0000, 0.00000),
    (0.9688, -0.05906),
    (0.9609, -0.07391),
    (0.9531, -0.08864),
    (0.9453, -0.10313),
    (0.9063, -0.16914),
    (0.8594, -0.22445),
    (0.8047, -0.24533),
    (0.5000, 0.05454),
    (0.2344, 0.17527),
    (0.2266, 0.17507),
    (0.1563, 0.16077),
    (0.0938, 0.12317),
    (0.0781, 0.10890),
    (0.0703, 0.10091),
    (0.0625, 0.09233),
    (0.0000, 0.00000),
];

/// Strouhal number of the laminar cylinder wake, Williamson & Brown (1998) fit,
/// unconfined cylinder, roughly 50 < Re < 180.
pub fn strouhal_cylinder(re: f64) -> f64 {
    0.2731 - 1.1129 / re.sqrt() + 0.4821 / re
}

/// Centreline profiles of a square cavity solution (unit lid speed scaling):
/// u(y) at x = W/2 and v(x) at y = H/2, linearly interpolated, normalised by `lid`.
pub fn cavity_profiles(f: &Flow, lid: f64) -> (Vec<(f64, f64)>, Vec<(f64, f64)>) {
    let (nx, ny) = (f.nx, f.ny);
    let (w, h) = (nx as f64 * f.dx, ny as f64 * f.dy);
    // u along x = W/2: u faces at x = i dx; average the two nearest columns if nx is odd
    let col = |j: usize| {
        if nx % 2 == 0 {
            f.u_face(nx / 2, j)
        } else {
            0.5 * (f.u_face(nx / 2, j) + f.u_face(nx / 2 + 1, j))
        }
    };
    let mut up = vec![(0.0, 0.0)];
    for j in 0..ny {
        up.push(((j as f64 + 0.5) * f.dy / h, col(j) / lid));
    }
    up.push((1.0, 1.0));
    let row = |i: usize| {
        if ny % 2 == 0 {
            f.v_face(i, ny / 2)
        } else {
            0.5 * (f.v_face(i, ny / 2) + f.v_face(i, ny / 2 + 1))
        }
    };
    let mut vp = vec![(0.0, 0.0)];
    for i in 0..nx {
        vp.push(((i as f64 + 0.5) * f.dx / w, row(i) / lid));
    }
    vp.push((1.0, 0.0));
    (up, vp)
}

/// Linear interpolation in a sorted (x, y) table.
pub fn interp(tab: &[(f64, f64)], x: f64) -> f64 {
    for k in 1..tab.len() {
        if x <= tab[k].0 {
            let (a, b) = (tab[k - 1], tab[k]);
            return a.1 + (b.1 - a.1) * (x - a.0) / (b.0 - a.0);
        }
    }
    tab[tab.len() - 1].1
}

/// Max deviation from Ghia's Re = 100 data: (u on the vertical centreline, v on the horizontal).
pub fn ghia_error(f: &Flow, lid: f64) -> (f64, f64) {
    let (up, vp) = cavity_profiles(f, lid);
    let eu = GHIA_RE100_U.iter().map(|&(y, g)| (interp(&up, y) - g).abs()).fold(0.0, f64::max);
    let ev = GHIA_RE100_V.iter().map(|&(x, g)| (interp(&vp, x) - g).abs()).fold(0.0, f64::max);
    (eu, ev)
}

#[cfg(test)]
mod tests {
    use super::*;

    // deterministic pseudo-random numbers in [-1, 1)
    fn rnd(k: usize) -> f64 {
        let x = (k as u64).wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        ((x >> 11) as f64 / (1u64 << 53) as f64) * 2.0 - 1.0
    }

    /// A box whose sides lie on cell faces is the same body as a staircase and as a smooth outline:
    /// the face kinds, the right-hand side (advection + viscosity) and the projection must agree.
    #[test]
    fn an_outline_on_cell_faces_is_its_staircase() {
        let (nx, ny, d) = (24, 16, 0.05);
        let (x0, x1, y0, y1) = (8.0 * d, 13.0 * d, 5.0 * d, 9.0 * d);
        let sd = |x: f64, y: f64| {
            let (qx, qy) = ((x - 0.5 * (x0 + x1)).abs() - 0.5 * (x1 - x0), (y - 0.5 * (y0 + y1)).abs() - 0.5 * (y1 - y0));
            qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0)
        };
        let solid: Vec<bool> = (0..nx * ny).map(|c| sd((c % nx) as f64 * d + 0.5 * d, (c / nx) as f64 * d + 0.5 * d) < 0.0).collect();
        let phi: Vec<f64> = (0..(nx + 1) * (ny + 1)).map(|q| sd((q % (nx + 1)) as f64 * d, (q / (nx + 1)) as f64 * d)).collect();
        let sides = [Side::Inflow(0.3), Side::Outflow, Side::Wall, Side::Moving(0.1)];
        let mut a = Flow::new(nx, ny, d, d);
        a.configure(solid.clone(), sides, 0.01, false);
        let mut b = Flow::new(nx, ny, d, d);
        b.set_outline(phi);
        b.configure(solid, sides, 0.01, false);
        let same = |x: u8, y: u8| x == y;
        assert!(a.uk.iter().zip(&b.uk).all(|(x, y)| same(*x, *y)) && a.vk.iter().zip(&b.vk).all(|(x, y)| same(*x, *y)), "face kinds");
        assert_eq!(a.pcell, b.pcell);
        for k in 0..a.u.len() {
            if a.uk[k] == ACTIVE {
                a.u[k] = rnd(k);
            }
        }
        for k in 0..a.v.len() {
            if a.vk[k] == ACTIVE {
                a.v[k] = rnd(k + 777);
            }
        }
        (b.u, b.v) = (a.u.clone(), a.v.clone());
        let (u, v) = (a.u.clone(), a.v.clone());
        let (mut fa, mut ga, mut fb, mut gb) = (vec![0.0; u.len()], vec![0.0; v.len()], vec![0.0; u.len()], vec![0.0; v.len()]);
        a.rhs(&u, &v, &mut fa, &mut ga, 0.01);
        b.rhs(&u, &v, &mut fb, &mut gb, 0.01);
        let eu = (0..u.len()).fold(0.0f64, |m, k| m.max((fa[k] - fb[k]).abs()));
        let ev = (0..v.len()).fold(0.0f64, |m, k| m.max((ga[k] - gb[k]).abs()));
        assert!(eu < 1e-12 && ev < 1e-12, "rhs u {eu} v {ev}");
        // the implicit viscous operators too
        let (mut la, mut lb) = (vec![0.0; u.len()], vec![0.0; u.len()]);
        a.uop.as_ref().unwrap().add_lap(&u, 1.0, &mut la);
        b.uop.as_ref().unwrap().add_lap(&u, 1.0, &mut lb);
        assert!((0..u.len()).all(|k| (la[k] - lb[k]).abs() < 1e-9), "viscous operator");
        let (mut ua, mut va, mut ub, mut vb) = (u.clone(), v.clone(), u.clone(), v.clone());
        a.project(&mut ua, &mut va, 0.1, false);
        b.project(&mut ub, &mut vb, 0.1, false);
        let ep = ua.iter().zip(&ub).chain(va.iter().zip(&vb)).fold(0.0f64, |m, (x, y)| m.max((x - y).abs()));
        assert!(ep < 1e-7, "projection {ep}");
    }

    /// The implicit-diffusion operators must equal the explicit ones (rhs with and without
    /// viscosity, tflux with zero velocity) for every kind of boundary.
    #[test]
    fn diffusion_operators_match_the_explicit_terms() {
        let (nx, ny) = (14, 9);
        let mut f = Flow::new(nx, ny, 0.1, 0.07);
        let mut solid = vec![false; nx * ny];
        for j in 3..6 {
            for i in 5..8 {
                solid[j * nx + i] = true;
            }
        }
        // a small block on the bottom wall (conducting below)
        for c in [11, 12, nx + 11] {
            solid[c] = true;
        }
        f.configure(solid, [Side::Inflow(0.3), Side::Outflow, Side::Moving(0.2), Side::Slip], 1.0, false);
        for k in 0..f.u.len() {
            if f.uk[k] == ACTIVE {
                f.u[k] = rnd(k);
            }
        }
        for k in 0..f.v.len() {
            if f.vk[k] == ACTIVE {
                f.v[k] = rnd(k + 1000);
            }
        }
        for j in 0..ny {
            let (k, ki) = (f.ui(nx, j), f.ui(nx - 1, j));
            if f.uk[k] == OUT {
                f.u[k] = f.u[ki]; // outflow: zero gradient (as the projection leaves it)
            }
        }
        let (u, v) = (f.u.clone(), f.v.clone());
        let (mut a, mut b) = (vec![0.0; u.len()], vec![0.0; v.len()]);
        let (mut a0, mut b0) = (vec![0.0; u.len()], vec![0.0; v.len()]);
        f.rhs(&u, &v, &mut a, &mut b, 1.0);
        f.rhs(&u, &v, &mut a0, &mut b0, 0.0);
        let (mut lu, mut lv) = (vec![0.0; u.len()], vec![0.0; v.len()]);
        f.uop.as_ref().unwrap().add_lap(&u, 1.0, &mut lu);
        f.vop.as_ref().unwrap().add_lap(&v, 1.0, &mut lv);
        let eu = (0..u.len()).fold(0.0f64, |m, k| m.max((a[k] - a0[k] - lu[k]).abs()));
        let ev = (0..v.len()).fold(0.0f64, |m, k| m.max((b[k] - b0[k] - lv[k]).abs()));
        assert!(eu < 1e-9 && ev < 1e-9, "u {eu} v {ev}");
        // temperature: bodies at 50, inflow at 10, moving bottom wall at 40, slip top insulated
        let body: Vec<f64> = (0..nx * ny).map(|_| 50.0).collect();
        f.set_heat(true, 1.0, [10.0, f64::NAN, 40.0, f64::NAN], &body, 0.0, false);
        for c in 0..nx * ny {
            if !f.solid[c] {
                f.temp[c] = 20.0 + 5.0 * rnd(c + 5000);
            }
        }
        let tt = f.temp.clone();
        let (zu, zv) = (vec![0.0; u.len()], vec![0.0; v.len()]);
        let mut ft = vec![0.0; tt.len()];
        f.tflux(&zu, &zv, &tt, 1.0, &mut ft);
        let op = f.build_t_op();
        let mut lt = vec![0.0; tt.len()];
        op.add_lap(&tt, 1.0, &mut lt);
        let et = (0..tt.len()).fold(0.0f64, |m, k| m.max((ft[k] - lt[k]).abs()));
        assert!(et < 1e-9, "T {et}");
        // conjugate: obstacle cells conduct (k ratios 0.3 … 30, ρc ratio 2), except one that
        // holds its temperature; the block on the bottom wall conducts to it
        let n = nx * ny;
        let kr: Vec<f64> = (0..n).map(|c| if c == 4 * nx + 6 { f64::NAN } else { 0.3 + 30.0 * rnd(c + 9000) }).collect();
        f.set_conduction(&kr, &vec![2.0; n], &vec![0.0; n]);
        for c in 0..n {
            if f.tk(c).is_some() {
                f.temp[c] = 20.0 + 5.0 * rnd(c + 7000);
            }
        }
        let tt = f.temp.clone();
        f.tflux(&zu, &zv, &tt, 1.0, &mut ft);
        let op = f.build_t_op();
        let mut lt = vec![0.0; tt.len()];
        op.add_lap(&tt, 1.0, &mut lt);
        let et = (0..tt.len()).fold(0.0f64, |m, k| m.max((ft[k] - lt[k]).abs()));
        assert!(et < 1e-9 * ft.iter().fold(1.0f64, |m, x| m.max(x.abs())), "conjugate T {et}");
        assert!(ft[11] != 0.0 && ft[4 * nx + 6] == 0.0);
    }
}
