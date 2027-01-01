//! Coupling, level 1: one-way source terms. A scene is several domains on one grid sharing one field
//! registry, run in a fixed order; links copy a field one domain wrote into a field the next one reads
//! (`to = scale·from + offset`, NaN → `fill`), so no domain knows another's types. Nothing flows back
//! upstream within a step (that is level 2, iterated coupling).
//!
//! The first chain built on it (`joule_chain`): DC current → Joule heat → heat conduction → thermal
//! stress. `dc/joule` becomes `heat/source`, and `heat/temperature − T₀` becomes `solid/dtemp`.

use crate::current::Current;
use crate::domain::{Domain, Heat, Report, Solid};
use crate::elastic::{MBc, SolidInput};
use crate::field::{FieldInfo, Location, Registry};
use crate::grid::{Bc, Grid};
use crate::integrate::Method;

/// Copy field `from` into field `to`: to = scale·from + offset, non-finite values become `fill`.
#[derive(Clone, Copy, Debug)]
pub struct Link {
    pub from: &'static str,
    pub to: FieldInfo,
    pub scale: f64,
    pub offset: f64,
    pub fill: f64,
}

impl Link {
    pub fn copy(from: &'static str, to: FieldInfo) -> Link {
        Link { from, to, scale: 1.0, offset: 0.0, fill: 0.0 }
    }
    /// Apply the link; false when the source field is not there yet.
    pub fn apply(&self, reg: &mut Registry) -> bool {
        let Some(src) = reg.get(self.from) else { return false };
        let data = src.iter().map(|&v| if v.is_finite() { self.scale * v + self.offset } else { self.fill }).collect();
        reg.put(self.to, data).is_ok()
    }
}

/// Domains run in order on one registry, with links between them.
pub struct Scene {
    pub reg: Registry,
    pub domains: Vec<Box<dyn Domain>>,
    pub links: Vec<Link>,
}

impl Scene {
    /// Advance every domain by dt, in order. Before a domain runs, every link into a field it reads is
    /// applied, so it sees what the domains before it wrote in this same step.
    pub fn step(&mut self, dt: f64) -> Vec<Report> {
        let mut out = Vec::with_capacity(self.domains.len());
        for d in self.domains.iter_mut() {
            let reads = d.reads();
            for l in &self.links {
                if reads.iter().any(|r| r.name == l.to.name) {
                    l.apply(&mut self.reg);
                }
            }
            out.push(d.advance(dt, &mut self.reg));
        }
        out
    }
}

/// What the Joule chain needs: per-cell material arrays (n = nx·ny) and the conditions on the box sides
/// (0 −x, 1 +x, 2 −y, 3 +y). Faces of the body that are not on a box side get `heat_surface`.
#[derive(Clone, Debug)]
pub struct ChainInput {
    pub nx: usize,
    pub ny: usize,
    pub dx: f64,
    pub dy: f64,
    pub inside: Vec<bool>,
    /// electrical conductivity S/m
    pub sigma: Vec<f64>,
    /// thermal conductivity W/mK and volumetric heat capacity J/m³K
    pub k: Vec<f64>,
    pub rhoc: Vec<f64>,
    /// Young's modulus Pa, Poisson ratio, expansion 1/K
    pub e: Vec<f64>,
    pub nu: Vec<f64>,
    pub alpha: Vec<f64>,
    /// electrode voltage on each box side (None: insulating)
    pub volt: [Option<f64>; 4],
    /// heat condition on the body's faces on each box side, and on its other outer faces
    pub heat_side: [Bc; 4],
    pub heat_surface: Bc,
    /// mechanical condition on each box side (other outer faces are free)
    pub mech_side: [MBc; 4],
    /// pin rigid-body motion (for a body held by nothing)
    pub free_body: bool,
    pub plane_strain: bool,
    /// starting (and stress-free) temperature °C
    pub t0: f64,
}

impl ChainInput {
    /// A uniform nx×ny body filling the box: insulated, unheld, electrodes nowhere.
    pub fn uniform(nx: usize, ny: usize, dx: f64, dy: f64, sigma: f64, k: f64, rhoc: f64, e: f64, nu: f64, alpha: f64) -> ChainInput {
        let n = nx * ny;
        ChainInput {
            nx,
            ny,
            dx,
            dy,
            inside: vec![true; n],
            sigma: vec![sigma; n],
            k: vec![k; n],
            rhoc: vec![rhoc; n],
            e: vec![e; n],
            nu: vec![nu; n],
            alpha: vec![alpha; n],
            volt: [None; 4],
            heat_side: [Bc::Insulated; 4],
            heat_surface: Bc::Insulated,
            mech_side: [MBc::Free; 4],
            free_body: false,
            plane_strain: false,
            t0: 20.0,
        }
    }
}

/// The current-flow domain of the chain on its own (for the totals: electrode currents, power).
pub fn chain_current(inp: &ChainInput) -> Current {
    let mut cur = Current::new(inp.nx, inp.ny, inp.dx, inp.dy);
    for c in 0..inp.nx * inp.ny {
        if inp.inside[c] {
            cur.set_conductor(c, inp.sigma[c]);
        }
    }
    for s in 0..4 {
        cur.set_side(s, inp.volt[s]);
    }
    cur
}

/// The DC current → Joule heat → heat → thermal stress scene. `steady`: heat jumps to its steady state
/// on every step instead of stepping in time.
pub fn joule_chain(inp: &ChainInput, steady: bool) -> Scene {
    let (nx, ny, dx, dy) = (inp.nx, inp.ny, inp.dx, inp.dy);
    let n = nx * ny;
    let cur = chain_current(inp);
    let mut g = Grid::new(nx, ny, dx, dy);
    for c in 0..n {
        g.inside[c] = inp.inside[c];
        g.k[c] = inp.k[c].max(1e-12);
        g.rhoc[c] = inp.rhoc[c].max(1e-12);
        g.bc[c] = [inp.heat_surface; 4];
    }
    for s in 0..4 {
        g.set_side(s, inp.heat_side[s]);
    }
    let mut heat = Heat::new(g, inp.t0, Method::Sdirk3);
    heat.solver.atol = 1e-6;
    heat.solver.lin_rtol = 1e-12;
    heat.steady = steady;
    let mut si = SolidInput::new(nx, ny, dx, dy);
    si.inside = inp.inside.clone();
    si.e = inp.e.clone();
    si.nu = inp.nu.iter().map(|v| v.clamp(0.0, 0.49)).collect();
    si.alpha = inp.alpha.clone();
    si.rho = vec![0.0; n];
    for s in 0..4 {
        si.set_side(s, inp.mech_side[s]);
    }
    si.free_body = inp.free_body;
    si.plane_strain = inp.plane_strain;
    let cell = |name, unit| FieldInfo::new(name, unit, Location::Cell);
    Scene {
        reg: Registry::new(cur.cells()),
        domains: vec![Box::new(cur), Box::new(heat), Box::new(Solid(si))],
        links: vec![
            Link::copy("dc/joule", cell("heat/source", "W/m³")),
            Link { from: "heat/temperature", to: cell("solid/dtemp", "K"), scale: 1.0, offset: -inp.t0, fill: 0.0 },
        ],
    }
}
