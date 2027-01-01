//! The solver trait every domain plugs in through: what kind of solver it is, which registry fields it
//! reads and writes, its largest stable step, and one call that advances it (or solves it, when it is
//! steady) and writes its fields into the registry.
//!
//! Stage 1 of the roadmap: the trait and the adapters below wrap the existing solvers without touching
//! their numerics, so every validation stays exactly as it was. Coupling (stage 3) builds on it: a
//! scene holds several domains and one registry, and moves fields between them by name.

use crate::cells::CellGrid;
use crate::current::Current;
use crate::elastic::{self, SolidInput};
use crate::electro::Electro;
use crate::field::{FieldInfo, Location, Registry};
use crate::fluid::Flow;
use crate::grid::Grid;
use crate::groundwater::Aquifer;
use crate::integrate::{Method, Solver};
use crate::magneto::Magneto;

/// How a domain moves in time.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// no time: each call solves the steady problem (dt is ignored)
    Steady,
    /// implicit time stepping: any dt is stable (accuracy sets it)
    Implicit,
    /// explicit (or partly explicit) stepping: dt is limited by `max_dt`
    Explicit,
}

/// What one `advance` did.
#[derive(Clone, Copy, Debug, Default)]
pub struct Report {
    pub ok: bool,
    /// linear-solver iterations (or steps, for a time-stepping domain)
    pub work: usize,
    /// the domain's time after the call (0 for a steady domain)
    pub t: f64,
}

pub trait Domain {
    /// short name, also the prefix of its field names ("heat", "elec", ...)
    fn name(&self) -> &'static str;
    fn cells(&self) -> CellGrid;
    fn kind(&self) -> Kind;
    /// fields it takes from the registry when they are there (coupling); none yet for most domains
    fn reads(&self) -> Vec<FieldInfo> {
        vec![]
    }
    /// fields it writes into the registry on every `advance`
    fn writes(&self) -> Vec<FieldInfo>;
    /// largest stable step (s); infinite for steady and implicit domains
    fn max_dt(&self) -> f64 {
        f64::INFINITY
    }
    /// advance by dt (or solve, when steady) and write the fields
    fn advance(&mut self, dt: f64, reg: &mut Registry) -> Report;
}

fn cell(name: &'static str, unit: &'static str) -> FieldInfo {
    FieldInfo::new(name, unit, Location::Cell)
}

fn put_all(reg: &mut Registry, infos: &[FieldInfo], data: Vec<Vec<f64>>) {
    for (i, d) in infos.iter().zip(data) {
        reg.put(*i, d).expect("a domain writes fields of its own grid's size");
    }
}

// ---------------------------------------------------------------------------------------------
// Steady elliptic domains
// ---------------------------------------------------------------------------------------------

impl Domain for Electro {
    fn name(&self) -> &'static str {
        "elec"
    }
    fn cells(&self) -> CellGrid {
        CellGrid::new(self.p.nx, self.p.ny, self.p.dx, self.p.dy)
    }
    fn kind(&self) -> Kind {
        Kind::Steady
    }
    fn writes(&self) -> Vec<FieldInfo> {
        vec![cell("elec/potential", "V"), cell("elec/ex", "V/m"), cell("elec/ey", "V/m")]
    }
    fn advance(&mut self, _dt: f64, reg: &mut Registry) -> Report {
        let r = self.solve();
        let ok = r.sol.ok;
        let work = r.sol.iters;
        put_all(reg, &self.writes(), vec![r.sol.u, r.e.iter().map(|e| e[0]).collect(), r.e.iter().map(|e| e[1]).collect()]);
        Report { ok, work, t: 0.0 }
    }
}

impl Domain for Magneto {
    fn name(&self) -> &'static str {
        "mag"
    }
    fn cells(&self) -> CellGrid {
        CellGrid::new(self.p.nx, self.p.ny, self.p.dx, self.p.dy)
    }
    fn kind(&self) -> Kind {
        Kind::Steady
    }
    fn writes(&self) -> Vec<FieldInfo> {
        // the potential shown on the page: A_z (Wb/m) in a slice, the flux 2πψ (Wb) round the axis
        vec![cell("mag/potential", "Wb/m"), cell("mag/bx", "T"), cell("mag/by", "T")]
    }
    fn advance(&mut self, _dt: f64, reg: &mut Registry) -> Report {
        let r = self.solve();
        let pot = (0..r.sol.u.len()).map(|c| r.potential(c)).collect();
        put_all(reg, &self.writes(), vec![pot, r.b.iter().map(|b| b[0]).collect(), r.b.iter().map(|b| b[1]).collect()]);
        Report { ok: r.sol.ok, work: r.sol.iters, t: 0.0 }
    }
}

/// Steady (DC) current flow: the potential, the current density and the Joule heat it leaves behind.
impl Domain for Current {
    fn name(&self) -> &'static str {
        "dc"
    }
    fn cells(&self) -> CellGrid {
        self.p.cells()
    }
    fn kind(&self) -> Kind {
        Kind::Steady
    }
    fn writes(&self) -> Vec<FieldInfo> {
        vec![cell("dc/potential", "V"), cell("dc/jx", "A/m²"), cell("dc/jy", "A/m²"), cell("dc/joule", "W/m³")]
    }
    fn advance(&mut self, _dt: f64, reg: &mut Registry) -> Report {
        let r = self.solve();
        let (ok, work) = (r.sol.ok, r.sol.iters);
        put_all(reg, &self.writes(), vec![r.sol.u, r.j.iter().map(|j| j[0]).collect(), r.j.iter().map(|j| j[1]).collect(), r.joule]);
        Report { ok, work, t: 0.0 }
    }
}

/// Groundwater, steady state with the wells pumping.
impl Domain for Aquifer {
    fn name(&self) -> &'static str {
        "gw"
    }
    fn cells(&self) -> CellGrid {
        CellGrid::new(self.p.nx, self.p.ny, self.p.dx, self.p.dy)
    }
    fn kind(&self) -> Kind {
        Kind::Steady
    }
    fn writes(&self) -> Vec<FieldInfo> {
        vec![cell("gw/head", "m"), cell("gw/qx", "m²/s"), cell("gw/qy", "m²/s")]
    }
    fn advance(&mut self, _dt: f64, reg: &mut Registry) -> Report {
        let r = self.steady(true);
        let (ok, work) = (r.sol.ok, r.sol.iters);
        put_all(reg, &self.writes(), vec![r.sol.u, r.q.iter().map(|q| q[0]).collect(), r.q.iter().map(|q| q[1]).collect()]);
        Report { ok, work, t: 0.0 }
    }
}

// ---------------------------------------------------------------------------------------------
// Deformation (steady linear elasticity)
// ---------------------------------------------------------------------------------------------

/// Deformation as a domain: the input as the page builds it.
pub struct Solid(pub SolidInput);

impl Domain for Solid {
    fn name(&self) -> &'static str {
        "solid"
    }
    fn cells(&self) -> CellGrid {
        CellGrid::new(self.0.nx, self.0.ny, self.0.dx, self.0.dy)
    }
    fn kind(&self) -> Kind {
        Kind::Steady
    }
    fn reads(&self) -> Vec<FieldInfo> {
        // thermal strain comes from a temperature change per cell (today set by the page from heat)
        vec![cell("solid/dtemp", "K")]
    }
    fn writes(&self) -> Vec<FieldInfo> {
        vec![
            FieldInfo::new("solid/ux", "m", Location::Node),
            FieldInfo::new("solid/uy", "m", Location::Node),
            cell("solid/sx", "Pa"),
            cell("solid/sy", "Pa"),
            cell("solid/txy", "Pa"),
            cell("solid/von_mises", "Pa"),
        ]
    }
    fn advance(&mut self, _dt: f64, reg: &mut Registry) -> Report {
        if let Some(dt) = reg.get("solid/dtemp") {
            self.0.dtemp = dt.to_vec();
        }
        let r = elastic::solve(&self.0);
        let s = |k: usize| r.stress.iter().map(|v| v[k]).collect::<Vec<f64>>();
        put_all(reg, &self.writes(), vec![r.disp.iter().map(|d| d[0]).collect(), r.disp.iter().map(|d| d[1]).collect(), s(0), s(1), s(2), s(3)]);
        Report { ok: r.ok, work: r.cg_iters, t: 0.0 }
    }
}

// ---------------------------------------------------------------------------------------------
// Heat conduction (implicit, adaptive)
// ---------------------------------------------------------------------------------------------

/// Heat conduction as a domain: the grid and its time integrator. With `steady` set, each `advance`
/// jumps to the steady state instead of stepping in time.
pub struct Heat {
    pub grid: Grid,
    pub solver: Solver,
    pub steady: bool,
}

impl Heat {
    /// start from a uniform temperature t0 (°C)
    pub fn new(grid: Grid, t0: f64, method: Method) -> Heat {
        let sys = grid.assemble();
        let n = sys.n;
        Heat { grid, solver: Solver::new(sys, vec![t0; n], method), steady: false }
    }

    /// Take a new volumetric source (W/m³ per cell; NaN counts as 0) and rebuild the system when it
    /// changed. The temperatures and the time are kept.
    pub fn set_source(&mut self, q: &[f64]) {
        let q: Vec<f64> = q.iter().map(|v| if v.is_finite() { *v } else { 0.0 }).collect();
        if q != self.grid.source {
            self.grid.source = q;
            self.solver.set_system(self.grid.assemble());
        }
    }
}

impl Domain for Heat {
    fn name(&self) -> &'static str {
        "heat"
    }
    fn cells(&self) -> CellGrid {
        CellGrid::new(self.grid.nx, self.grid.ny, self.grid.dx, self.grid.dy)
    }
    fn kind(&self) -> Kind {
        if self.steady {
            Kind::Steady
        } else {
            Kind::Implicit
        }
    }
    fn reads(&self) -> Vec<FieldInfo> {
        // a heat source per cell (Joule heat from a current, for one)
        vec![cell("heat/source", "W/m³")]
    }
    fn writes(&self) -> Vec<FieldInfo> {
        vec![cell("heat/temperature", "°C")]
    }
    fn advance(&mut self, dt: f64, reg: &mut Registry) -> Report {
        if let Some(q) = reg.get("heat/source") {
            let q = q.to_vec();
            self.set_source(&q);
        }
        let before = self.solver.stats.steps;
        let ok = if self.steady {
            self.solver.to_steady();
            self.solver.y.iter().all(|v| v.is_finite())
        } else {
            self.solver.advance_to(self.solver.t + dt)
        };
        let t = self.solver.sys.scatter(&self.solver.y, self.grid.nx * self.grid.ny, f64::NAN);
        put_all(reg, &self.writes(), vec![t]);
        Report { ok, work: self.solver.stats.steps - before, t: self.solver.t }
    }
}

// ---------------------------------------------------------------------------------------------
// Air flow (explicit advection: Courant-limited steps)
// ---------------------------------------------------------------------------------------------

impl Domain for Flow {
    fn name(&self) -> &'static str {
        "flow"
    }
    fn cells(&self) -> CellGrid {
        CellGrid::new(self.nx, self.ny, self.dx, self.dy)
    }
    fn kind(&self) -> Kind {
        Kind::Explicit
    }
    fn writes(&self) -> Vec<FieldInfo> {
        let mut w = vec![FieldInfo::new("flow/u", "m/s", Location::FaceX), FieldInfo::new("flow/v", "m/s", Location::FaceY), cell("flow/p", "m²/s²")];
        if self.heat {
            w.push(cell("flow/temperature", "°C"));
        }
        w
    }
    fn max_dt(&self) -> f64 {
        self.stable_dt()
    }
    /// advance by dt in equal steps no longer than the stable step
    fn advance(&mut self, dt: f64, reg: &mut Registry) -> Report {
        let mut left = dt;
        let mut steps = 0;
        while left > 1e-12 * dt.max(1e-300) {
            let h = left.min(self.stable_dt());
            if !(h > 0.0) || !h.is_finite() {
                break;
            }
            self.step(h);
            left -= h;
            steps += 1;
        }
        let mut data = vec![self.u.clone(), self.v.clone(), self.p.clone()];
        if self.heat {
            data.push(self.temp.clone());
        }
        put_all(reg, &self.writes(), data);
        let ok = self.u.iter().chain(&self.v).all(|x| x.is_finite());
        Report { ok, work: steps, t: self.t }
    }
}
