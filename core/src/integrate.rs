//! Implicit time integration of  C y' = b - K y + R(y)  (method of lines).
//!
//! Every stage solves (C + s K) x = r + s R(x). Without radiating faces (R = 0) that is
//! one SPD system; we cache the matrix and its IC(0) factor for the current `s` and
//! solve with PCG. With radiating faces, Newton: R is linearised per face (a diagonal
//! tangent conductance, so the matrix stays SPD) and the stage solve repeats until the
//! temperatures stop changing (quadratic convergence, typically 2–4 iterations).

use crate::grid::System;
use crate::sparse::{pcg, Csr, Ic0};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Method {
    /// backward Euler, order 1, L-stable (fixed step only)
    BackwardEuler,
    /// variable-step BDF2, order 2 (fixed step only; first step SDIRK2)
    Bdf2,
    /// 2-stage L-stable SDIRK, order 2, embedded order 1
    Sdirk2,
    /// 3-stage L-stable SDIRK (Alexander), order 3, embedded order 2
    Sdirk3,
}

impl Method {
    pub fn from_id(id: u32) -> Method {
        match id {
            0 => Method::BackwardEuler,
            1 => Method::Bdf2,
            2 => Method::Sdirk2,
            _ => Method::Sdirk3,
        }
    }
    pub fn order(self) -> u32 {
        match self {
            Method::BackwardEuler => 1,
            Method::Bdf2 | Method::Sdirk2 => 2,
            Method::Sdirk3 => 3,
        }
    }
    pub fn adaptive(self) -> bool {
        matches!(self, Method::Sdirk2 | Method::Sdirk3)
    }
}

struct Tableau {
    s: usize,
    gamma: f64,
    a: [[f64; 3]; 3],
    b: [f64; 3],
    bhat: [f64; 3],
    /// order of the embedded solution
    p_hat: f64,
}

fn tableau(m: Method) -> Tableau {
    match m {
        Method::Sdirk3 => {
            let g = 0.435_866_521_508_458_999_4_f64;
            let b1 = -(6.0 * g * g - 16.0 * g + 1.0) / 4.0;
            let b2 = (6.0 * g * g - 20.0 * g + 5.0) / 4.0;
            // embedded order 2 with b̂3 = 0: Σb̂ = 1, Σb̂c = 1/2
            let bh2 = (1.0 - 2.0 * g) / (1.0 - g);
            Tableau {
                s: 3,
                gamma: g,
                a: [[g, 0.0, 0.0], [(1.0 - g) / 2.0, g, 0.0], [b1, b2, g]],
                b: [b1, b2, g],
                bhat: [1.0 - bh2, bh2, 0.0],
                p_hat: 2.0,
            }
        }
        _ => {
            let g = 1.0 - std::f64::consts::FRAC_1_SQRT_2;
            Tableau {
                s: 2,
                gamma: g,
                a: [[g, 0.0, 0.0], [1.0 - g, g, 0.0], [0.0; 3]],
                b: [1.0 - g, g, 0.0],
                bhat: [1.0, 0.0, 0.0],
                p_hat: 1.0,
            }
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Stats {
    pub steps: usize,
    pub rejected: usize,
    pub solves: usize,
    pub cg_iters: usize,
    pub factorizations: usize,
    pub max_lin_res: f64,
}

pub struct Solver {
    pub sys: System,
    pub t: f64,
    pub y: Vec<f64>,
    pub method: Method,
    /// absolute tolerance (K) and relative tolerance for the step controller
    pub atol: f64,
    pub rtol: f64,
    /// CG relative residual target
    pub lin_rtol: f64,
    /// controller step size (adaptive) – exposed for display
    pub h: f64,
    pub h_max: f64,
    pub stats: Stats,
    /// time integral of the net heat inflow (boundaries + sources) since t=0, J per unit depth
    pub heat_in: f64,
    /// row sums of K = boundary conductance per unknown
    rowsum: Vec<f64>,
    y_prev: Option<Vec<f64>>,
    h_prev: f64,
    mat: Option<(f64, Csr, Ic0)>,
}

impl Solver {
    pub fn new(sys: System, y0: Vec<f64>, method: Method) -> Solver {
        assert_eq!(sys.n, y0.len());
        Solver {
            sys,
            t: 0.0,
            y: y0,
            method,
            atol: 1e-6,
            rtol: 0.0,
            lin_rtol: 1e-12,
            h: 0.0,
            h_max: f64::INFINITY,
            stats: Stats::default(),
            heat_in: 0.0,
            rowsum: Vec::new(),
            y_prev: None,
            h_prev: 0.0,
            mat: None,
        }
        .with_rowsum()
    }

    fn with_rowsum(mut self) -> Self {
        self.rowsum = row_sums(&self.sys);
        self
    }

    /// Replace the system (e.g. BCs or materials changed) keeping the state.
    pub fn set_system(&mut self, sys: System) {
        assert_eq!(sys.n, self.y.len());
        self.sys = sys;
        self.rowsum = row_sums(&self.sys);
        self.mat = None;
        self.y_prev = None;
    }

    /// Net heat inflow rate Σ(b - K y) + R(y) for a state (W per unit depth).
    pub fn net_inflow(&self, y: &[f64]) -> f64 {
        if self.sys.kvar.is_some() {
            return self.sys.inflow_at(y);
        }
        self.sys.b.iter().sum::<f64>() - y.iter().zip(&self.rowsum).map(|(y, r)| y * r).sum::<f64>() + self.sys.rad_heat(y)
    }

    /// Stored heat Σ C y (J per unit depth, relative to 0 °C/K).
    pub fn energy(&self) -> f64 {
        self.y.iter().zip(&self.sys.c).map(|(y, c)| y * c).sum()
    }

    /// Jump to the steady state (keeps t). Returns CG iterations.
    pub fn to_steady(&mut self) -> usize {
        let (x, it) = if self.sys.rad.is_empty() && self.sys.kvar.is_none() { solve_steady(&self.sys, 1e-12) } else { solve_steady_rad(&self.sys, &self.y, 1e-12) };
        self.sys.relinearise(&x);
        self.mat = None;
        self.y = x;
        self.y_prev = None;
        it
    }

    /// Stage solve (C + s K(x)) x = r + s (b(x) − b₀) + s R(x): linear, or Newton on the radiating
    /// faces and Picard on a temperature-dependent conductivity (K, b rebuilt at the latest x).
    /// x holds the initial guess.
    fn stage_solve(&mut self, s: f64, r: &[f64], x: &mut [f64]) {
        if self.sys.rad.is_empty() && self.sys.kvar.is_none() {
            return self.lin_solve(s, r, x);
        }
        // r = C z + s b was formed with the b of the previous linearisation: keep its C z part
        let cz: Vec<f64> = r.iter().zip(&self.sys.b).map(|(r, b)| r - s * b).collect();
        for _ in 0..100 {
            self.sys.relinearise(x);
            let (d, e) = self.sys.rad_linear(x);
            let diag: Vec<f64> = self.sys.c.iter().zip(&d).map(|(c, d)| c + s * d).collect();
            let a = self.sys.k.scaled_plus_diag(s, &diag);
            let ic = Ic0::new(&a);
            let rhs: Vec<f64> = (0..self.sys.n).map(|i| cz[i] + s * (self.sys.b[i] + e[i])).collect();
            let old = x.to_vec();
            let (it, res) = pcg(&a, &ic, &rhs, x, self.lin_rtol, 10 * self.sys.n + 100);
            self.stats.solves += 1;
            self.stats.factorizations += 1;
            self.stats.cg_iters += it;
            self.stats.max_lin_res = self.stats.max_lin_res.max(res);
            let (mut dx, mut sc) = (0.0f64, 1.0f64);
            for (a, b) in x.iter().zip(&old) {
                dx = dx.max((a - b).abs());
                sc = sc.max(a.abs());
            }
            if dx <= 1e-11 * sc {
                break;
            }
        }
        if self.sys.kvar.is_some() {
            self.sys.relinearise(x);
            self.mat = None;
        }
    }

    /// Solve (C + s K) x = rhs, x holds the initial guess.
    fn lin_solve(&mut self, s: f64, rhs: &[f64], x: &mut [f64]) {
        let rebuild = match &self.mat {
            Some((s0, _, _)) => (s0 - s).abs() > 1e-13 * s.abs().max(1e-300),
            None => true,
        };
        if rebuild {
            let a = self.sys.k.scaled_plus_diag(s, &self.sys.c);
            let ic = Ic0::new(&a);
            self.mat = Some((s, a, ic));
            self.stats.factorizations += 1;
        }
        let (_, a, ic) = self.mat.as_ref().unwrap();
        let (it, res) = pcg(a, ic, rhs, x, self.lin_rtol, 10 * self.sys.n + 100);
        self.stats.solves += 1;
        self.stats.cg_iters += it;
        if res > self.stats.max_lin_res {
            self.stats.max_lin_res = res;
        }
    }

    /// r = C z + s b
    fn rhs(&self, z: &[f64], s: f64) -> Vec<f64> {
        z.iter()
            .zip(&self.sys.c)
            .zip(&self.sys.b)
            .map(|((z, c), b)| c * z + s * b)
            .collect()
    }

    /// One trial step of size h: (new state, scaled error norm; 0 if no estimate,
    /// heat inflow over the step).
    fn attempt(&mut self, h: f64) -> (Vec<f64>, f64, f64) {
        match self.method {
            Method::BackwardEuler => {
                let r = self.rhs(&self.y.clone(), h);
                let mut x = self.y.clone();
                self.stage_solve(h, &r, &mut x);
                let q = h * self.net_inflow(&x);
                (x, 0.0, q)
            }
            Method::Bdf2 if self.y_prev.is_some() => {
                let w = h / self.h_prev;
                let a0 = (1.0 + 2.0 * w) / (1.0 + w);
                let a1 = 1.0 + w;
                let a2 = w * w / (1.0 + w);
                let yp = self.y_prev.as_ref().unwrap();
                let z: Vec<f64> = self.y.iter().zip(yp).map(|(y, p)| (a1 * y - a2 * p) / a0).collect();
                let s = h / a0;
                let r = self.rhs(&z, s);
                // extrapolated guess
                let mut x: Vec<f64> = self.y.iter().zip(yp).map(|(y, p)| y + w * (y - p)).collect();
                self.stage_solve(s, &r, &mut x);
                // BDF2 energy: C(a0 y+ - a1 y + a2 yp) = h(b - K y+); report C·Δy-consistent inflow
                let q = h * self.net_inflow(&x);
                (x, 0.0, q)
            }
            m => self.sdirk(if m == Method::Bdf2 { Method::Sdirk2 } else { m }, h),
        }
    }

    fn sdirk(&mut self, m: Method, h: f64) -> (Vec<f64>, f64, f64) {
        let tb = tableau(m);
        let s = tb.gamma * h;
        let n = self.y.len();
        let y = self.y.clone();
        let mut ks: Vec<Vec<f64>> = Vec::with_capacity(tb.s);
        let mut q_step = 0.0;
        for i in 0..tb.s {
            let mut z = y.clone();
            for (j, kj) in ks.iter().enumerate() {
                let c = h * tb.a[i][j];
                for q in 0..n {
                    z[q] += c * kj[q];
                }
            }
            let r = self.rhs(&z, s);
            let mut yi = match ks.last() {
                Some(kp) => (0..n).map(|q| z[q] + s * kp[q]).collect(),
                None => z.clone(),
            };
            self.stage_solve(s, &r, &mut yi);
            q_step += h * tb.b[i] * self.net_inflow(&yi);
            let ki: Vec<f64> = (0..n).map(|q| (yi[q] - z[q]) / s).collect();
            ks.push(ki);
        }
        let mut ynew = y.clone();
        let mut err = vec![0.0; n];
        for i in 0..tb.s {
            let (bi, di) = (h * tb.b[i], h * (tb.b[i] - tb.bhat[i]));
            for q in 0..n {
                ynew[q] += bi * ks[i][q];
                err[q] += di * ks[i][q];
            }
        }
        // Filter the estimate through (C + γhK)⁻¹ C so stiff modes don't inflate it.
        let r: Vec<f64> = err.iter().zip(&self.sys.c).map(|(e, c)| e * c).collect();
        let mut ef = err.clone();
        self.lin_solve(s, &r, &mut ef);
        let mut norm: f64 = 0.0;
        for q in 0..n {
            let sc = self.atol + self.rtol * y[q].abs().max(ynew[q].abs());
            norm = norm.max(ef[q].abs() / sc);
        }
        (ynew, norm, q_step)
    }

    fn commit(&mut self, ynew: Vec<f64>, h: f64, q: f64) {
        self.heat_in += q;
        let old = std::mem::replace(&mut self.y, ynew);
        self.y_prev = Some(old);
        self.h_prev = h;
        self.t += h;
        self.stats.steps += 1;
    }

    /// One fixed step (any method).
    pub fn step_fixed(&mut self, h: f64) {
        let (yn, _, q) = self.attempt(h);
        self.commit(yn, h, q);
    }

    /// Advance to t_end in `nsteps` equal steps.
    pub fn advance_fixed(&mut self, t_end: f64, nsteps: usize) {
        let h = (t_end - self.t) / nsteps as f64;
        for _ in 0..nsteps {
            self.step_fixed(h);
        }
        self.t = t_end;
    }

    /// Advance to t_end with error control (SDIRK2/SDIRK3). Other methods fall
    /// back to SDIRK3. Returns false if the step size collapsed.
    pub fn advance_to(&mut self, t_end: f64) -> bool {
        self.advance_until(t_end, usize::MAX) != 0
    }

    /// Like `advance_to` but stops after `max_steps` attempts (accepted or rejected).
    /// Returns 1 = reached t_end, 2 = stopped early (budget), 0 = step size collapsed.
    pub fn advance_until(&mut self, t_end: f64, max_steps: usize) -> u32 {
        let mut budget = max_steps;
        if !self.method.adaptive() {
            self.method = Method::Sdirk3;
        }
        let p_hat = tableau(self.method).p_hat;
        if !(self.h > 1e-280) || !self.h.is_finite() {
            let tau = self.sys.min_tau();
            self.h = if tau.is_finite() && tau > 0.0 { 0.05 * tau } else { (t_end - self.t).abs().max(1e-6) };
        }
        let span = (t_end - self.t).abs().max(1e-300);
        while t_end - self.t > 1e-13 * span.max(self.t.abs()) {
            if budget == 0 {
                return 2;
            }
            budget -= 1;
            let room = t_end - self.t;
            let clamped = self.h.min(self.h_max) >= room;
            let h = self.h.min(self.h_max).min(room);
            let (yn, err, q) = self.attempt(h);
            let fac = (0.9 * err.max(1e-12).powf(-1.0 / (p_hat + 1.0))).clamp(0.2, 5.0);
            if err <= 1.0 {
                self.commit(yn, h, q);
                if clamped && room < self.h {
                    self.t = t_end;
                    if fac < 1.0 {
                        self.h = h * fac;
                    }
                } else {
                    self.h = h * fac;
                }
            } else {
                self.stats.rejected += 1;
                self.h = h * fac.min(0.9);
                if self.h < 1e-14 * span {
                    return 0;
                }
            }
        }
        self.t = t_end;
        1
    }
}

fn row_sums(sys: &System) -> Vec<f64> {
    (0..sys.n)
        .map(|i| (sys.k.ptr[i]..sys.k.ptr[i + 1]).map(|p| sys.k.val[p]).sum())
        .collect()
}

/// Steady state K(y) y = b(y) + R(y) with radiating faces (Newton) and/or a temperature-dependent
/// conductivity (Picard: K and b rebuilt at the latest iterate), from `y0`.
pub fn solve_steady_rad(sys: &System, y0: &[f64], rtol: f64) -> (Vec<f64>, usize) {
    let mut sys = sys.clone();
    let mut x = y0.to_vec();
    let mut total = 0;
    for _ in 0..400 {
        sys.relinearise(&x);
        let (d, e) = sys.rad_linear(&x);
        let a = sys.k.scaled_plus_diag(1.0, &d);
        let ic = Ic0::new(&a);
        let rhs: Vec<f64> = sys.b.iter().zip(&e).map(|(b, e)| b + e).collect();
        let old = x.clone();
        let (it, _) = pcg(&a, &ic, &rhs, &mut x, rtol, 20 * sys.n + 100);
        total += it;
        let (mut dx, mut sc) = (0.0f64, 1.0f64);
        for (a, b) in x.iter().zip(&old) {
            dx = dx.max((a - b).abs());
            sc = sc.max(a.abs());
        }
        if dx <= 1e-11 * sc {
            break;
        }
    }
    (x, total)
}

/// Steady state K y = b (needs at least one fixed or convective boundary).
pub fn solve_steady(sys: &System, rtol: f64) -> (Vec<f64>, usize) {
    let ic = Ic0::new(&sys.k);
    let mut x = vec![0.0; sys.n];
    let (it, _) = pcg(&sys.k, &ic, &sys.b, &mut x, rtol, 20 * sys.n + 100);
    (x, it)
}
