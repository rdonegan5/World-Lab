//! Validation cases with known analytic solutions (all dimensionless: k = ρc = 1,
//! so α = 1 and t is the Fourier number on a unit length).

use crate::analytic as an;
use crate::grid::{Bc, Grid, XM, XP, YM, YP};
use crate::integrate::{solve_steady, Method, Solver, Stats};
use std::f64::consts::PI;

pub struct Case {
    pub name: &'static str,
    pub grid: Grid,
    /// initial temperature per grid cell
    pub init: Vec<f64>,
    /// final time; `f64::INFINITY` = steady state
    pub t_end: f64,
    /// exact solution at t_end, (x, y) -> T
    pub exact: Box<dyn Fn(f64, f64) -> f64>,
}

pub const CASE_NAMES: [&str; 6] = [
    "slab_dirichlet",
    "slab_sine",
    "plate",
    "semi_infinite",
    "wall_convective",
    "steady_sine",
];

pub fn by_id(id: u32, n: usize, param: f64) -> Case {
    match id {
        0 => slab_dirichlet(n),
        1 => slab_sine(n),
        2 => plate(n),
        3 => semi_infinite(n),
        4 => wall_convective(n, if param > 0.0 { param } else { 1.0 }),
        _ => steady_sine(n),
    }
}

fn line(n: usize) -> Grid {
    Grid::new(n, 1, 1.0 / n as f64, 1.0)
}

/// 1D slab, T=0 at both faces, T0 = 1, to Fo = 0.1.
pub fn slab_dirichlet(n: usize) -> Case {
    let mut g = line(n);
    g.set_side(XM, Bc::Fixed(0.0));
    g.set_side(XP, Bc::Fixed(0.0));
    let t = 0.1;
    Case {
        name: "1D slab, fixed faces",
        init: vec![1.0; n],
        grid: g,
        t_end: t,
        exact: Box::new(move |x, _| an::slab_theta(x, t)),
    }
}

/// 1D slab, T=0 at both faces, smooth initial sin(πx) (pure temporal test).
pub fn slab_sine(n: usize) -> Case {
    let mut g = line(n);
    g.set_side(XM, Bc::Fixed(0.0));
    g.set_side(XP, Bc::Fixed(0.0));
    let init = (0..n).map(|c| (PI * g.center(c).0).sin()).collect();
    let t = 0.1;
    Case {
        name: "1D slab, sine initial",
        init,
        grid: g,
        t_end: t,
        exact: Box::new(move |x, _| (PI * x).sin() * (-PI * PI * t).exp()),
    }
}

/// 2D unit square, all edges at 0, T0 = 1, to Fo = 0.05.
pub fn plate(n: usize) -> Case {
    let h = 1.0 / n as f64;
    let mut g = Grid::new(n, n, h, h);
    for d in [XM, XP, YM, YP] {
        g.set_side(d, Bc::Fixed(0.0));
    }
    let t = 0.05;
    Case {
        name: "2D plate, fixed edges",
        init: vec![1.0; n * n],
        grid: g,
        t_end: t,
        exact: Box::new(move |x, y| an::plate_theta(x, y, t, t)),
    }
}

/// Semi-infinite solid (domain [0,1], far end insulated) at 0, surface at 1, Fo=0.01.
pub fn semi_infinite(n: usize) -> Case {
    let mut g = line(n);
    g.set_side(XM, Bc::Fixed(1.0));
    let t = 0.01;
    Case {
        name: "Semi-infinite solid",
        init: vec![0.0; n],
        grid: g,
        t_end: t,
        exact: Box::new(move |x, _| an::semi_infinite(x, t, 1.0, 0.0, 1.0)),
    }
}

/// Plane wall half-thickness 1: centre insulated, surface convecting (h = Bi) to 0,
/// T0 = 1, to Fo = 0.2. Same series as the Heat Transfer JS core (PH.thetaSeries).
pub fn wall_convective(n: usize, bi: f64) -> Case {
    let mut g = line(n);
    g.set_side(XP, Bc::Convection { h: bi, tinf: 0.0 });
    let t = 0.2;
    let roots = an::wall_roots(bi, 60);
    Case {
        name: "Plane wall, convection",
        init: vec![1.0; n],
        grid: g,
        t_end: t,
        exact: Box::new(move |x, _| an::wall_convective(x, t, &roots)),
    }
}

/// Steady unit square, sin(πx) on top, 0 elsewhere.
pub fn steady_sine(n: usize) -> Case {
    let h = 1.0 / n as f64;
    let mut g = Grid::new(n, n, h, h);
    for d in [XM, XP, YM] {
        g.set_side(d, Bc::Fixed(0.0));
    }
    for i in 0..n {
        let c = g.idx(i, n - 1);
        g.bc[c][YP] = Bc::Fixed((PI * (i as f64 + 0.5) * h).sin());
    }
    Case {
        name: "2D steady, sine edge",
        init: vec![0.0; n * n],
        grid: g,
        t_end: f64::INFINITY,
        exact: Box::new(an::steady_sine),
    }
}

pub struct RunResult {
    /// per unknown
    pub y: Vec<f64>,
    pub stats: Stats,
    pub max_err: f64,
    pub rms_err: f64,
}

impl Case {
    pub fn solver(&self, method: Method) -> Solver {
        let sys = self.grid.assemble();
        let y0 = sys.gather(&self.init);
        Solver::new(sys, y0, method)
    }

    /// Errors of a field (per unknown) against the exact solution.
    pub fn errors(&self, y: &[f64]) -> (f64, f64) {
        let sys_cells: Vec<usize> = (0..self.grid.inside.len()).filter(|&c| self.grid.inside[c]).collect();
        let (mut mx, mut s2) = (0.0f64, 0.0);
        for (u, &c) in sys_cells.iter().enumerate() {
            let (x, yy) = self.grid.center(c);
            let e = (y[u] - (self.exact)(x, yy)).abs();
            mx = mx.max(e);
            s2 += e * e;
        }
        (mx, (s2 / sys_cells.len() as f64).sqrt())
    }

    /// Run adaptively (or steady) to t_end.
    pub fn run_adaptive(&self, method: Method, tol: f64) -> RunResult {
        if self.t_end.is_infinite() {
            let sys = self.grid.assemble();
            let (y, it) = solve_steady(&sys, 1e-13);
            let (max_err, rms_err) = self.errors(&y);
            let stats = Stats { cg_iters: it, solves: 1, ..Default::default() };
            return RunResult { y, stats, max_err, rms_err };
        }
        let mut s = self.solver(method);
        s.atol = tol;
        s.advance_to(self.t_end);
        let (max_err, rms_err) = self.errors(&s.y);
        RunResult { y: s.y, stats: s.stats, max_err, rms_err }
    }

    /// Run with `nsteps` fixed steps to t_end.
    pub fn run_fixed(&self, method: Method, nsteps: usize) -> RunResult {
        let mut s = self.solver(method);
        s.advance_fixed(self.t_end, nsteps);
        let (max_err, rms_err) = self.errors(&s.y);
        RunResult { y: s.y, stats: s.stats, max_err, rms_err }
    }
}

/// max |a - b|
pub fn max_diff(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).map(|(x, y)| (x - y).abs()).fold(0.0, f64::max)
}
