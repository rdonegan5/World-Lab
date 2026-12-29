//! Lumped circuits by modified nodal analysis (MNA).
//!
//! Unknowns are the node voltages (ground is node 0, not an unknown) and one branch current for each
//! voltage source and inductor. Each element adds ("stamps") its terms into a dense system A·x = b:
//! circuits on the page have tens of nodes, where a dense LU with partial pivoting is both the
//! simplest and the most robust choice.
//!
//! - **DC operating point**: capacitors open, inductors shorted; Newton iteration for diodes (with
//!   SPICE's junction-voltage limiting), falling back to gmin stepping and then source stepping.
//! - **Transient**: capacitors and inductors become companion models of the chosen integrator,
//!   trapezoidal (second order, default) or backward Euler (first order, damped). The step is fixed,
//!   cut to land on every source corner (breakpoint); the first step after each corner is backward Euler,
//!   as in SPICE, so a sudden step does not ring. A step whose Newton iteration fails is halved.
//! - **AC**: the circuit linearised at the operating point, solved in complex numbers at each frequency.
//!
//! Element currents run from the element's first node to its second through the element (for a
//! voltage source: into its + terminal from the circuit, SPICE's sign).

use crate::netlist::{self, Analysis, Kind, Netlist, Sweep, Wave};

/// Thermal voltage kT/q at 27 °C (SPICE's default temperature), volts.
pub const VT27: f64 = 1.380649e-23 * 300.15 / 1.602176634e-19;
/// SPICE's gmin (S): across every diode junction, and from ground to each node that has no DC path to it
/// (reached only through capacitors or current sources), so that every solve is defined.
pub const GMIN: f64 = 1e-12;

#[derive(Clone, Debug)]
pub enum Dev {
    R { g: f64 },
    C { c: f64, ic: Option<f64> },
    L { l: f64, ic: Option<f64>, br: usize },
    V { wave: Wave, ac: (f64, f64), br: usize },
    I { wave: Wave, ac: (f64, f64) },
    /// Shockley junction with a series resistance rs folded in (no internal node: see `diode_vj`)
    D { is: f64, nvt: f64, vcrit: f64, rs: f64 },
    S { cp: usize, cn: usize, vt: f64, vh: f64, gon: f64, goff: f64, on0: bool },
}

#[derive(Clone, Debug)]
pub struct Elem {
    pub name: String,
    pub a: usize,
    pub b: usize,
    pub dev: Dev,
    /// added by the solver, not in the netlist (none at present; kept for the page's element table)
    pub internal: bool,
}

impl Elem {
    pub fn kind(&self) -> Kind {
        match self.dev {
            Dev::R { .. } => Kind::R,
            Dev::C { .. } => Kind::C,
            Dev::L { .. } => Kind::L,
            Dev::V { .. } => Kind::V,
            Dev::I { .. } => Kind::I,
            Dev::D { .. } => Kind::D,
            Dev::S { .. } => Kind::S,
        }
    }
    /// the element's main value: R (Ω), C (F), L (H), the source's DC value, a diode's Is
    pub fn value(&self) -> f64 {
        match &self.dev {
            Dev::R { g } => 1.0 / g,
            Dev::C { c, .. } => *c,
            Dev::L { l, .. } => *l,
            Dev::V { wave, .. } | Dev::I { wave, .. } => wave.dc(),
            Dev::D { is, .. } => *is,
            Dev::S { gon, .. } => 1.0 / gon,
        }
    }
}

#[derive(Clone, Debug)]
pub struct Circuit {
    /// node names; index 0 is ground ("0")
    pub nodes: Vec<String>,
    pub elems: Vec<Elem>,
    /// number of branch currents (voltage sources and inductors)
    pub nbr: usize,
    /// `.ic` node values (node index, volts)
    pub ics: Vec<(usize, f64)>,
    pub warnings: Vec<String>,
    linear: bool,
    /// nodes with no DC path to ground: they get the gmin leak (index as `nodes`)
    lonely: Vec<bool>,
}

/// Integrator for the transient.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Method {
    Trap,
    Be,
}

#[derive(Clone, Debug)]
pub struct RunOptions {
    pub method: Method,
    /// multiplies the step (1 = the netlist's; 0.5 and 0.25 for a step-error estimate)
    pub hscale: f64,
}

impl Default for RunOptions {
    fn default() -> Self {
        RunOptions { method: Method::Trap, hscale: 1.0 }
    }
}

/// One solved unknown vector per output time, plus counters.
#[derive(Clone, Debug, Default)]
pub struct TranOut {
    pub t: Vec<f64>,
    /// signals (see `Circuit::signal_names`) at each output time
    pub y: Vec<Vec<f64>>,
    pub steps: usize,
    pub halved: usize,
    pub newton: usize,
    pub h: f64,
}

#[derive(Clone, Debug, Default)]
pub struct AcOut {
    pub f: Vec<f64>,
    pub re: Vec<Vec<f64>>,
    pub im: Vec<Vec<f64>>,
}

#[derive(Clone, Debug, Default)]
pub struct RunOut {
    pub circuit: Option<Circuit>,
    pub op: Option<Vec<f64>>,
    pub op_iters: usize,
    pub tran: Option<TranOut>,
    pub ac: Option<AcOut>,
    pub error: Option<String>,
    pub warnings: Vec<String>,
    pub title: String,
}

// ---------------------------------------------------------------------------------------------- linear algebra

/// Solve A·x = b in place (A is n×n row-major, overwritten by its LU factors; b becomes x).
/// Err(column) when a pivot vanishes relative to its column: the circuit has no unique solution there.
fn lu_solve(a: &mut [f64], n: usize, b: &mut [f64]) -> Result<(), usize> {
    let colmax: Vec<f64> = (0..n).map(|j| (0..n).map(|i| a[i * n + j].abs()).fold(0.0, f64::max)).collect();
    for k in 0..n {
        let (mut p, mut pv) = (k, a[k * n + k].abs());
        for i in k + 1..n {
            let v = a[i * n + k].abs();
            if v > pv {
                p = i;
                pv = v;
            }
        }
        if !(pv > 1e-13 * colmax[k]) || pv == 0.0 {
            return Err(k);
        }
        if p != k {
            for j in 0..n {
                a.swap(k * n + j, p * n + j);
            }
            b.swap(k, p);
        }
        let d = a[k * n + k];
        for i in k + 1..n {
            let f = a[i * n + k] / d;
            if f != 0.0 {
                a[i * n + k] = 0.0;
                for j in k + 1..n {
                    a[i * n + j] -= f * a[k * n + j];
                }
                b[i] -= f * b[k];
            }
        }
    }
    for k in (0..n).rev() {
        let mut s = b[k];
        for j in k + 1..n {
            s -= a[k * n + j] * b[j];
        }
        b[k] = s / a[k * n + k];
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct C64 {
    pub re: f64,
    pub im: f64,
}

impl C64 {
    fn new(re: f64, im: f64) -> Self {
        C64 { re, im }
    }
    fn add(self, o: C64) -> C64 {
        C64::new(self.re + o.re, self.im + o.im)
    }
    fn sub(self, o: C64) -> C64 {
        C64::new(self.re - o.re, self.im - o.im)
    }
    fn mul(self, o: C64) -> C64 {
        C64::new(self.re * o.re - self.im * o.im, self.re * o.im + self.im * o.re)
    }
    fn div(self, o: C64) -> C64 {
        let d = o.re * o.re + o.im * o.im;
        C64::new((self.re * o.re + self.im * o.im) / d, (self.im * o.re - self.re * o.im) / d)
    }
    fn abs(self) -> f64 {
        self.re.hypot(self.im)
    }
}

fn lu_solve_c(a: &mut [C64], n: usize, b: &mut [C64]) -> Result<(), usize> {
    let colmax: Vec<f64> = (0..n).map(|j| (0..n).map(|i| a[i * n + j].abs()).fold(0.0, f64::max)).collect();
    for k in 0..n {
        let (mut p, mut pv) = (k, a[k * n + k].abs());
        for i in k + 1..n {
            let v = a[i * n + k].abs();
            if v > pv {
                p = i;
                pv = v;
            }
        }
        if !(pv > 1e-13 * colmax[k]) || pv == 0.0 {
            return Err(k);
        }
        if p != k {
            for j in 0..n {
                a.swap(k * n + j, p * n + j);
            }
            b.swap(k, p);
        }
        let d = a[k * n + k];
        for i in k + 1..n {
            let f = a[i * n + k].div(d);
            if f.re != 0.0 || f.im != 0.0 {
                a[i * n + k] = C64::default();
                for j in k + 1..n {
                    a[i * n + j] = a[i * n + j].sub(f.mul(a[k * n + j]));
                }
                b[i] = b[i].sub(f.mul(b[k]));
            }
        }
    }
    for k in (0..n).rev() {
        let mut s = b[k];
        for j in k + 1..n {
            s = s.sub(a[k * n + j].mul(b[j]));
        }
        b[k] = s.div(a[k * n + k]);
    }
    Ok(())
}

/// SPICE's junction-voltage limiting (pnjlim): keeps exp(v/nVt) from overflowing between Newton steps.
fn pnjlim(vnew: f64, vold: f64, vt: f64, vcrit: f64) -> f64 {
    if vnew > vcrit && (vnew - vold).abs() > 2.0 * vt {
        if vold > 0.0 {
            let arg = 1.0 + (vnew - vold) / vt;
            if arg > 0.0 {
                vold + vt * arg.ln()
            } else {
                vcrit
            }
        } else {
            vt * (vnew / vt).ln()
        }
    } else {
        vnew
    }
}

/// Diode current and conductance at junction voltage v (exponent capped so nothing overflows).
fn diode_iv(is: f64, nvt: f64, v: f64) -> (f64, f64) {
    let a = (v / nvt).min(200.0);
    let e = a.exp();
    (is * (e - 1.0), is * e / nvt)
}

/// Junction voltage of a diode with series resistance rs across terminal voltage v: the root of
/// vj + rs·I(vj) = v. Solving it inside the element (instead of an internal node joined by 1/rs) keeps
/// the matrix free of large conductances that would cancel against tiny reverse leakages: a floating
/// source held only by blocking diodes (a bridge rectifier) would otherwise carry round-off of order
/// 1e-16·(1/rs)/(leakage) volts and never converge.
fn diode_vj(is: f64, nvt: f64, rs: f64, v: f64) -> f64 {
    if rs <= 0.0 {
        return v;
    }
    // f(vj) = vj + rs·I(vj) − v is increasing and convex: Newton from a point right of the root
    // converges monotonically. For v ≥ 0 the root lies in [0, v]; for v < 0 in [v, 0].
    let f = |x: f64| x + rs * diode_iv(is, nvt, x).0 - v;
    let mut x = if v >= 0.0 { v.min(nvt * (v / (rs * is) + 1.0).ln()) } else { 0.0 };
    for _ in 0..200 {
        let (_, g) = diode_iv(is, nvt, x);
        let fx = f(x);
        let xn = x - fx / (1.0 + rs * g);
        if (xn - x).abs() <= 1e-15 * x.abs().max(nvt) {
            return xn;
        }
        x = xn;
    }
    x
}

/// Terminal current of a diode (with its series resistance) at terminal voltage v.
fn diode_i(is: f64, nvt: f64, rs: f64, v: f64) -> f64 {
    diode_iv(is, nvt, diode_vj(is, nvt, rs, v)).0
}

/// Terminal conductance dI/dV of a diode with series resistance at terminal voltage v.
fn diode_g(is: f64, nvt: f64, rs: f64, v: f64) -> f64 {
    let gd = diode_iv(is, nvt, diode_vj(is, nvt, rs, v)).1;
    gd / (1.0 + rs * gd)
}

// ---------------------------------------------------------------------------------------------- building

impl Circuit {
    /// Turn a parsed netlist into elements on numbered nodes.
    pub fn from_netlist(nl: &Netlist) -> Result<Circuit, String> {
        let mut nodes: Vec<String> = vec!["0".into()];
        let idx = |s: &str, nodes: &mut Vec<String>| -> usize {
            match nodes.iter().position(|n| n == s) {
                Some(k) => k,
                None => {
                    nodes.push(s.to_string());
                    nodes.len() - 1
                }
            }
        };
        let mut elems = Vec::new();
        let mut nbr = 0;
        let mut warnings = nl.warnings.clone();
        for e in &nl.elements {
            let a = idx(&e.nodes[0], &mut nodes);
            let b = idx(&e.nodes[1], &mut nodes);
            if a == b && e.kind != Kind::S {
                warnings.push(format!("{}: both ends on node {}, it does nothing", e.name, e.nodes[0]));
            }
            let dev = match e.kind {
                Kind::R => Dev::R { g: 1.0 / e.value },
                Kind::C => Dev::C { c: e.value, ic: e.ic },
                Kind::L => {
                    nbr += 1;
                    Dev::L { l: e.value, ic: e.ic, br: nbr - 1 }
                }
                Kind::V => {
                    nbr += 1;
                    Dev::V { wave: e.wave.clone().unwrap_or(Wave::Dc(0.0)), ac: e.ac.unwrap_or((0.0, 0.0)), br: nbr - 1 }
                }
                Kind::I => Dev::I { wave: e.wave.clone().unwrap_or(Wave::Dc(0.0)), ac: e.ac.unwrap_or((0.0, 0.0)) },
                Kind::D => {
                    let m = nl.models.iter().find(|m| Some(&m.name) == e.model.as_ref()).ok_or_else(|| format!("{}: model missing", e.name))?;
                    let is = m.get("is").unwrap_or(1e-14) * e.area;
                    let nvt = m.get("n").unwrap_or(1.0) * VT27;
                    if !(is > 0.0 && nvt > 0.0) {
                        return Err(format!("{}: IS and N must be positive", e.name));
                    }
                    let rs = (m.get("rs").unwrap_or(0.0) / e.area).max(0.0);
                    let vcrit = nvt * (nvt / (std::f64::consts::SQRT_2 * is)).ln();
                    Dev::D { is, nvt, vcrit, rs }
                }
                Kind::S => {
                    let m = nl.models.iter().find(|m| Some(&m.name) == e.model.as_ref()).ok_or_else(|| format!("{}: model missing", e.name))?;
                    let cp = idx(&e.nodes[2], &mut nodes);
                    let cn = idx(&e.nodes[3], &mut nodes);
                    let ron = m.get("ron").unwrap_or(1.0);
                    let roff = m.get("roff").unwrap_or(1e12);
                    if !(ron > 0.0 && roff > 0.0) {
                        return Err(format!("{}: RON and ROFF must be positive", e.name));
                    }
                    let (vt, vh) = (m.get("vt").unwrap_or(0.0), m.get("vh").unwrap_or(0.0).abs());
                    Dev::S { cp, cn, vt, vh, gon: 1.0 / ron, goff: 1.0 / roff, on0: e.on.unwrap_or(false) }
                }
            };
            elems.push(Elem { name: e.name.clone(), a, b, dev, internal: false });
        }
        if elems.is_empty() {
            return Err("the circuit is empty".into());
        }
        let mut ics = Vec::new();
        for (n, v) in &nl.ics {
            match nodes.iter().position(|x| x == n) {
                Some(0) => warnings.push(".ic on ground ignored".into()),
                Some(k) => ics.push((k, *v)),
                None => warnings.push(format!(".ic: node {n} is not in the circuit, ignored")),
            }
        }
        if nodes.len() < 2 {
            return Err("every element is on ground: nothing to solve".into());
        }
        if !elems.iter().any(|e| e.a == 0 || e.b == 0) {
            return Err("nothing connects to ground (node 0): add a ground".into());
        }
        let linear = !elems.iter().any(|e| matches!(e.dev, Dev::D { .. } | Dev::S { .. }));
        let nlen = nodes.len();
        let c = Circuit { nodes, elems, nbr, ics, warnings, linear, lonely: vec![false; nlen] };
        let mut c = c;
        c.check_dc_paths();
        Ok(c)
    }

    /// Warn about nodes with no DC path to ground (only capacitors or current sources reach them).
    fn check_dc_paths(&mut self) {
        let n = self.nodes.len();
        let mut parent: Vec<usize> = (0..n).collect();
        fn find(p: &mut [usize], mut x: usize) -> usize {
            while p[x] != x {
                p[x] = p[p[x]];
                x = p[x];
            }
            x
        }
        for e in &self.elems {
            if !matches!(e.dev, Dev::C { .. } | Dev::I { .. }) {
                let (ra, rb) = (find(&mut parent, e.a), find(&mut parent, e.b));
                parent[ra] = rb;
            }
        }
        let g = find(&mut parent, 0);
        for k in 1..n {
            self.lonely[k] = find(&mut parent, k) != g;
        }
        let lonely: Vec<String> = (1..n).filter(|&k| self.lonely[k]).map(|k| self.nodes[k].clone()).collect();
        if !lonely.is_empty() {
            self.warnings.push(format!("no DC path to ground from node{} {}: its DC voltage is set only by the tiny gmin leak", if lonely.len() > 1 { "s" } else { "" }, lonely.join(", ")));
        }
    }

    pub fn nn(&self) -> usize {
        self.nodes.len() - 1
    }

    /// Names of the output signals: v(node) for every node but ground, then i(element) for every element.
    pub fn signal_names(&self) -> Vec<String> {
        let mut v: Vec<String> = self.nodes[1..].iter().map(|n| format!("v({n})")).collect();
        v.extend(self.elems.iter().map(|e| format!("i({})", e.name)));
        v
    }

    fn unknown_name(&self, k: usize) -> String {
        if k < self.nn() {
            return format!("node {}", self.nodes[k + 1]);
        }
        let br = k - self.nn();
        for e in &self.elems {
            match e.dev {
                Dev::L { br: b, .. } | Dev::V { br: b, .. } if b == br => return format!("the current through {}", e.name),
                _ => {}
            }
        }
        "an initial condition".into()
    }

    fn singular(&self, k: usize) -> String {
        format!("the equations have no unique solution at {} (a loop of voltage sources and inductors, two sources fighting, or a part connected to nothing)", self.unknown_name(k))
    }

    fn vab(&self, x: &[f64], a: usize, b: usize) -> f64 {
        let v = |k: usize| if k == 0 { 0.0 } else { x[k - 1] };
        v(a) - v(b)
    }
}

// ---------------------------------------------------------------------------------------------- stamping

/// Dynamic state of capacitors and inductors after the last accepted time point, per element.
#[derive(Clone, Debug)]
struct Dyn {
    /// capacitor or inductor voltage
    v: Vec<f64>,
    /// capacitor or inductor current
    i: Vec<f64>,
    /// switch states
    on: Vec<bool>,
}

#[derive(Clone, Copy)]
enum Mode<'a> {
    /// operating point: sources × scale, extra shunt to ground on every node, nodes held (`.ic`)
    Dc { scale: f64, gshunt: f64, hold: &'a [(usize, f64)] },
    /// one time step to t of size h from state st; trap = trapezoidal, else backward Euler
    Tran { t: f64, h: f64, trap: bool, st: &'a Dyn },
}

struct Sys {
    n: usize,
    a: Vec<f64>,
    b: Vec<f64>,
}

impl Sys {
    fn new(n: usize) -> Self {
        Sys { n, a: vec![0.0; n * n], b: vec![0.0; n] }
    }
    /// add to A at (node or branch row, column), skipping ground (index 0 for nodes)
    fn add(&mut self, r: Option<usize>, c: Option<usize>, v: f64) {
        if let (Some(r), Some(c)) = (r, c) {
            self.a[r * self.n + c] += v;
        }
    }
    fn rhs(&mut self, r: Option<usize>, v: f64) {
        if let Some(r) = r {
            self.b[r] += v;
        }
    }
    fn conductance(&mut self, a: Option<usize>, b: Option<usize>, g: f64) {
        self.add(a, a, g);
        self.add(b, b, g);
        self.add(a, b, -g);
        self.add(b, a, -g);
    }
    /// a current `i` flowing from a to b through the element (leaves a, enters b)
    fn current(&mut self, a: Option<usize>, b: Option<usize>, i: f64) {
        self.rhs(a, -i);
        self.rhs(b, i);
    }
}

/// node index → unknown row (None for ground)
fn row(k: usize) -> Option<usize> {
    if k == 0 {
        None
    } else {
        Some(k - 1)
    }
}

impl Circuit {
    fn switch_on(&self, x: &[f64], k: usize, prev: bool) -> bool {
        if let Dev::S { cp, cn, vt, vh, .. } = self.elems[k].dev {
            let vc = self.vab(x, cp, cn);
            if prev {
                vc > vt - vh
            } else {
                vc > vt + vh
            }
        } else {
            false
        }
    }

    /// Assemble the linearised system around x. `vd` holds the (limited) diode voltages used; `sw` the
    /// switch states.
    fn load(&self, mode: Mode, vd: &[f64], sw: &[bool]) -> Sys {
        let nn = self.nn();
        let hold = match mode {
            Mode::Dc { hold, .. } => hold.len(),
            _ => 0,
        };
        let n = nn + self.nbr + hold;
        let mut s = Sys::new(n);
        let gsh = match mode {
            Mode::Dc { gshunt, .. } => gshunt,
            _ => 0.0,
        };
        for k in 0..nn {
            s.a[k * n + k] += gsh + if self.lonely[k + 1] { GMIN } else { 0.0 };
        }
        let (t, scale) = match mode {
            Mode::Dc { scale, .. } => (0.0, scale),
            Mode::Tran { t, .. } => (t, 1.0),
        };
        for (k, e) in self.elems.iter().enumerate() {
            let (a, b) = (row(e.a), row(e.b));
            match &e.dev {
                Dev::R { g } => s.conductance(a, b, *g),
                Dev::C { c, .. } => {
                    if let Mode::Tran { h, trap, st, .. } = mode {
                        let (g, ieq) = if trap { (2.0 * c / h, -2.0 * c / h * st.v[k] - st.i[k]) } else { (c / h, -c / h * st.v[k]) };
                        s.conductance(a, b, g);
                        s.current(a, b, ieq);
                    }
                }
                Dev::L { l, br, .. } => {
                    let r = Some(nn + br);
                    s.add(a, r, 1.0);
                    s.add(b, r, -1.0);
                    s.add(r, a, 1.0);
                    s.add(r, b, -1.0);
                    if let Mode::Tran { h, trap, st, .. } = mode {
                        let (z, e0) = if trap { (2.0 * l / h, -2.0 * l / h * st.i[k] - st.v[k]) } else { (l / h, -l / h * st.i[k]) };
                        s.add(r, r, -z);
                        s.rhs(r, e0);
                    }
                }
                Dev::V { wave, br, .. } => {
                    let r = Some(nn + br);
                    s.add(a, r, 1.0);
                    s.add(b, r, -1.0);
                    s.add(r, a, 1.0);
                    s.add(r, b, -1.0);
                    s.rhs(r, scale * wave.at(t));
                }
                Dev::I { wave, .. } => s.current(a, b, scale * wave.at(t)),
                Dev::D { is, nvt, rs, .. } => {
                    // linearised around the (limited) junction voltage vd[k]; the terminal voltage there is vj + rs·I
                    let (id, gd) = diode_iv(*is, *nvt, vd[k]);
                    let g = gd / (1.0 + rs * gd);
                    let vt = vd[k] + rs * id;
                    s.conductance(a, b, g + GMIN);
                    s.current(a, b, id - g * vt);
                }
                Dev::S { gon, goff, .. } => s.conductance(a, b, if sw[k] { *gon } else { *goff }),
            }
        }
        if let Mode::Dc { hold, scale, .. } = mode {
            for (j, &(node, v)) in hold.iter().enumerate() {
                let r = Some(nn + self.nbr + j);
                s.add(row(node), r, 1.0);
                s.add(r, row(node), 1.0);
                s.rhs(r, scale * v);
            }
        }
        s
    }

    /// Newton iteration from x0. Returns the solution and the number of linear solves.
    fn newton(&self, x0: &[f64], mode: Mode, sw: &mut [bool], sw_prev: &[bool], maxit: usize) -> Result<(Vec<f64>, usize), String> {
        let mut x = x0.to_vec();
        let mut vd: Vec<f64> = self.elems.iter().map(|e| if let Dev::D { is, nvt, rs, .. } = e.dev { diode_vj(is, nvt, rs, self.vab(&x, e.a, e.b)) } else { 0.0 }).collect();
        let nn = self.nn();
        for it in 1..=maxit {
            // switch states from the present iterate, with hysteresis around the last accepted state
            let mut flipped = false;
            for k in 0..self.elems.len() {
                if matches!(self.elems[k].dev, Dev::S { .. }) && it > 1 {
                    let on = self.switch_on(&x, k, sw_prev[k]);
                    if on != sw[k] {
                        sw[k] = on;
                        flipped = true;
                    }
                }
            }
            // diode voltages from the iterate, limited
            let mut limited = false;
            for (k, e) in self.elems.iter().enumerate() {
                if let Dev::D { is, nvt, vcrit, rs } = e.dev {
                    let vnew = diode_vj(is, nvt, rs, self.vab(&x, e.a, e.b));
                    let vl = if it == 1 { vd[k] } else { pnjlim(vnew, vd[k], nvt, vcrit) };
                    if (vl - vnew).abs() > 1e-12 {
                        limited = true;
                    }
                    vd[k] = vl;
                }
            }
            let mut s = self.load(mode, &vd, sw);
            let n = s.n;
            lu_solve(&mut s.a, n, &mut s.b).map_err(|k| self.singular(k))?;
            let xn = s.b;
            if !xn.iter().all(|v| v.is_finite()) {
                return Err("the solution blew up (not finite)".into());
            }
            if self.linear {
                return Ok((xn, it));
            }
            let conv = it > 1
                && !limited
                && !flipped
                && xn.iter().zip(&x).enumerate().all(|(k, (a, b))| {
                    let tol = 1e-6 * a.abs().max(b.abs()) + if k < nn { 1e-6 } else { 1e-12 };
                    (a - b).abs() <= tol
                });
            x = xn;
            if conv {
                return Ok((x, it));
            }
        }
        Err(format!("Newton iteration did not converge in {maxit} iterations"))
    }

    fn initial_switches(&self) -> Vec<bool> {
        self.elems.iter().map(|e| matches!(e.dev, Dev::S { on0: true, .. })).collect()
    }

    /// DC operating point with nodes held at `hold`. Returns (x, switch states, Newton iterations).
    fn op_with(&self, hold: &[(usize, f64)]) -> Result<(Vec<f64>, Vec<bool>, usize), String> {
        let n = self.nn() + self.nbr + hold.len();
        let x0 = vec![0.0; n];
        let sw0 = self.initial_switches();
        let mut sw = sw0.clone();
        let mut total = 0;
        let mut prev = sw0.clone();
        // switch states settle: a few rounds with the hysteresis reference updated
        let mut attempt = |mode: Mode, x: &[f64], sw: &mut Vec<bool>, total: &mut usize| -> Result<Vec<f64>, String> {
            let mut xr = x.to_vec();
            for _ in 0..10 {
                let before = sw.clone();
                let (xs, it) = self.newton(&xr, mode, sw, &prev, 150)?;
                *total += it;
                xr = xs;
                prev = sw.clone();
                if *sw == before {
                    break;
                }
            }
            Ok(xr)
        };
        let direct = attempt(Mode::Dc { scale: 1.0, gshunt: 0.0, hold }, &x0, &mut sw, &mut total);
        match direct {
            Ok(x) => return Ok((x, sw, total)),
            Err(e) if e.starts_with("the equations") => return Err(e),
            Err(_) => {}
        }
        // gmin stepping: a large shunt on every node, relaxed decade by decade
        let mut x = x0.clone();
        let mut sw = sw0.clone();
        let mut ok = true;
        let mut g = 1e-2;
        while g > 1e-13 {
            match attempt(Mode::Dc { scale: 1.0, gshunt: g, hold }, &x, &mut sw, &mut total) {
                Ok(xs) => x = xs,
                Err(_) => {
                    ok = false;
                    break;
                }
            }
            g *= 0.1;
        }
        if ok {
            if let Ok(xs) = attempt(Mode::Dc { scale: 1.0, gshunt: 0.0, hold }, &x, &mut sw, &mut total) {
                return Ok((xs, sw, total));
            }
        }
        // source stepping: ramp every source up from zero
        let mut x = x0;
        let mut sw = sw0;
        let mut s = 0.0;
        let mut ds: f64 = 0.1;
        while s < 1.0 {
            let sn = (s + ds).min(1.0);
            match attempt(Mode::Dc { scale: sn, gshunt: 0.0, hold }, &x, &mut sw, &mut total) {
                Ok(xs) => {
                    x = xs;
                    s = sn;
                    ds = (ds * 1.5).min(0.25);
                }
                Err(_) => {
                    ds *= 0.25;
                    if ds < 1e-6 {
                        return Err("no DC operating point: Newton failed even with gmin and source stepping".into());
                    }
                }
            }
        }
        Ok((x, sw, total))
    }

    /// The DC operating point (capacitors open, inductors shorted, sources at their t = 0 values).
    pub fn op(&self) -> Result<(Vec<f64>, usize), String> {
        self.op_with(&[]).map(|(x, _, it)| (x[..self.nn() + self.nbr].to_vec(), it))
    }

    /// Signals (node voltages, element currents) from a solution x. `mode` gives the companion currents
    /// of capacitors in a transient; at DC they are 0.
    fn signals(&self, x: &[f64], t: f64, cap_i: Option<&[f64]>, sw: &[bool]) -> Vec<f64> {
        let nn = self.nn();
        let mut y: Vec<f64> = x[..nn].to_vec();
        for (k, e) in self.elems.iter().enumerate() {
            let v = self.vab(x, e.a, e.b);
            y.push(match &e.dev {
                Dev::R { g } => g * v,
                Dev::C { .. } => cap_i.map(|c| c[k]).unwrap_or(0.0),
                Dev::L { br, .. } | Dev::V { br, .. } => x[nn + br],
                Dev::I { wave, .. } => wave.at(t),
                Dev::D { is, nvt, rs, .. } => diode_i(*is, *nvt, *rs, v),
                Dev::S { gon, goff, .. } => v * if sw[k] { *gon } else { *goff },
            });
        }
        y
    }

    /// Transient from 0 to tstop with step h (cut at breakpoints).
    pub fn tran(&self, tstep: f64, tstop: f64, tstart: f64, uic: bool, method: Method) -> Result<TranOut, String> {
        let nn = self.nn();
        let nx = nn + self.nbr;
        let ne = self.elems.len();
        let h = tstep;
        if !(h > 0.0 && tstop > 0.0) {
            return Err("the time step and the stop time must be positive".into());
        }
        if tstop / h > 2.0e6 {
            return Err(format!("{:.0} steps is too many (at most 2 000 000): take a larger step", tstop / h));
        }
        let mut st = Dyn { v: vec![0.0; ne], i: vec![0.0; ne], on: self.initial_switches() };
        let mut out = TranOut { h, ..Default::default() };
        let x0: Vec<f64>;
        if uic {
            let icv = |n: usize| if n == 0 { 0.0 } else { self.ics.iter().find(|q| q.0 == n).map(|q| q.1).unwrap_or(0.0) };
            for (k, e) in self.elems.iter().enumerate() {
                match &e.dev {
                    Dev::C { ic, .. } => st.v[k] = ic.unwrap_or(icv(e.a) - icv(e.b)),
                    Dev::L { ic, .. } => st.i[k] = ic.unwrap_or(0.0),
                    _ => {}
                }
            }
            // consistent node voltages at t = 0: a backward-Euler step so short that capacitors hold their
            // voltage and inductors their current
            let tiny = h * 1e-9;
            let mut sw = st.on.clone();
            let prev = sw.clone();
            let (x, it) = self.newton(&vec![0.0; nx], Mode::Tran { t: 0.0, h: tiny, trap: false, st: &st }, &mut sw, &prev, 150)?;
            out.newton += it;
            st.on = sw;
            x0 = x;
        } else {
            let (x, sw, it) = self.op_with(&self.ics)?;
            out.newton += it;
            st.on = sw;
            x0 = x[..nx].to_vec();
            for (k, e) in self.elems.iter().enumerate() {
                match &e.dev {
                    Dev::C { .. } => {
                        st.v[k] = self.vab(&x0, e.a, e.b);
                        st.i[k] = 0.0;
                    }
                    Dev::L { br, .. } => {
                        st.i[k] = x0[nn + br];
                        st.v[k] = 0.0;
                    }
                    _ => {}
                }
            }
        }
        let cap_now = |st: &Dyn| -> Vec<f64> { st.i.clone() };
        if tstart <= 0.0 {
            out.t.push(0.0);
            out.y.push(self.signals(&x0, 0.0, Some(&cap_now(&st)), &st.on));
        }
        // breakpoints: corners of every source
        let mut br: Vec<f64> = Vec::new();
        for e in &self.elems {
            if let Dev::V { wave, .. } | Dev::I { wave, .. } = &e.dev {
                br.extend(wave.breakpoints(tstop));
            }
        }
        br.push(tstop);
        br.sort_by(|a, b| a.partial_cmp(b).unwrap());
        br.dedup_by(|a, b| (*a - *b).abs() <= 1e-12 * tstop);
        let mut bi = 0;
        let mut t = 0.0;
        let mut x = x0;
        let mut first = true; // backward Euler after t = 0 and after each breakpoint
        let eps = 1e-9 * h;
        while t < tstop - eps {
            while bi < br.len() && br[bi] <= t + eps {
                bi += 1;
            }
            let nb = if bi < br.len() { br[bi] } else { tstop };
            let mut hs = h.min(nb - t);
            // do not leave a sliver before a breakpoint
            if nb - (t + hs) < 1e-6 * h {
                hs = nb - t;
            }
            let mut tries = 0;
            loop {
                let trap = method == Method::Trap && !first;
                let mut sw = st.on.clone();
                let prev = st.on.clone();
                match self.newton(&x, Mode::Tran { t: t + hs, h: hs, trap, st: &st }, &mut sw, &prev, 60) {
                    Ok((xn, it)) => {
                        out.newton += it;
                        // new dynamic state
                        let mut ns = st.clone();
                        for (k, e) in self.elems.iter().enumerate() {
                            match &e.dev {
                                Dev::C { c, .. } => {
                                    let v = self.vab(&xn, e.a, e.b);
                                    ns.i[k] = if trap { 2.0 * c / hs * (v - st.v[k]) - st.i[k] } else { c / hs * (v - st.v[k]) };
                                    ns.v[k] = v;
                                }
                                Dev::L { br, .. } => {
                                    ns.i[k] = xn[nn + br];
                                    ns.v[k] = self.vab(&xn, e.a, e.b);
                                }
                                _ => {}
                            }
                        }
                        ns.on = sw;
                        st = ns;
                        x = xn;
                        t += hs;
                        out.steps += 1;
                        break;
                    }
                    Err(e) if e.starts_with("the equations") => return Err(e),
                    Err(e) => {
                        tries += 1;
                        out.halved += 1;
                        if tries > 30 {
                            return Err(format!("the time step could not be made to converge at t = {:.4e} s: {e}", t));
                        }
                        hs *= 0.5;
                    }
                }
            }
            let at_break = bi < br.len() && (t - br[bi]).abs() <= eps;
            first = at_break;
            if t >= tstart - eps {
                out.t.push(t);
                out.y.push(self.signals(&x, t, Some(&st.i), &st.on));
            }
        }
        Ok(out)
    }

    /// Small-signal analysis at the frequencies `f`, linearised at the operating point `xop`.
    pub fn ac(&self, xop: &[f64], sw: &[bool], f: &[f64]) -> Result<AcOut, String> {
        let nn = self.nn();
        let n = nn + self.nbr;
        let mut out = AcOut::default();
        for &fr in f {
            let w = 2.0 * std::f64::consts::PI * fr;
            let mut a = vec![C64::default(); n * n];
            let mut b = vec![C64::default(); n];
            let mut add = |a: &mut Vec<C64>, r: Option<usize>, c: Option<usize>, v: C64| {
                if let (Some(r), Some(c)) = (r, c) {
                    a[r * n + c] = a[r * n + c].add(v);
                }
            };
            let adm = |a: &mut Vec<C64>, add: &mut dyn FnMut(&mut Vec<C64>, Option<usize>, Option<usize>, C64), p: Option<usize>, q: Option<usize>, y: C64| {
                add(a, p, p, y);
                add(a, q, q, y);
                add(a, p, q, C64::new(-y.re, -y.im));
                add(a, q, p, C64::new(-y.re, -y.im));
            };
            for k in 0..nn {
                if self.lonely[k + 1] {
                    a[k * n + k].re += GMIN;
                }
            }
            for (k, e) in self.elems.iter().enumerate() {
                let (p, q) = (row(e.a), row(e.b));
                let phasor = |m: f64, ph: f64| C64::new(m * ph.to_radians().cos(), m * ph.to_radians().sin());
                match &e.dev {
                    Dev::R { g } => adm(&mut a, &mut add, p, q, C64::new(*g, 0.0)),
                    Dev::C { c, .. } => adm(&mut a, &mut add, p, q, C64::new(0.0, w * c)),
                    Dev::D { is, nvt, rs, .. } => adm(&mut a, &mut add, p, q, C64::new(diode_g(*is, *nvt, *rs, self.vab(xop, e.a, e.b)) + GMIN, 0.0)),
                    Dev::S { gon, goff, .. } => adm(&mut a, &mut add, p, q, C64::new(if sw[k] { *gon } else { *goff }, 0.0)),
                    Dev::L { l, br, .. } => {
                        let r = Some(nn + br);
                        add(&mut a, p, r, C64::new(1.0, 0.0));
                        add(&mut a, q, r, C64::new(-1.0, 0.0));
                        add(&mut a, r, p, C64::new(1.0, 0.0));
                        add(&mut a, r, q, C64::new(-1.0, 0.0));
                        add(&mut a, r, r, C64::new(0.0, -w * l));
                    }
                    Dev::V { ac, br, .. } => {
                        let r = Some(nn + br);
                        add(&mut a, p, r, C64::new(1.0, 0.0));
                        add(&mut a, q, r, C64::new(-1.0, 0.0));
                        add(&mut a, r, p, C64::new(1.0, 0.0));
                        add(&mut a, r, q, C64::new(-1.0, 0.0));
                        b[nn + br] = b[nn + br].add(phasor(ac.0, ac.1));
                    }
                    Dev::I { ac, .. } => {
                        let i = phasor(ac.0, ac.1);
                        if let Some(p) = p {
                            b[p] = b[p].sub(i);
                        }
                        if let Some(q) = q {
                            b[q] = b[q].add(i);
                        }
                    }
                }
            }
            lu_solve_c(&mut a, n, &mut b).map_err(|k| self.singular(k))?;
            let v = |k: usize| if k == 0 { C64::default() } else { b[k - 1] };
            let mut re: Vec<f64> = b[..nn].iter().map(|z| z.re).collect();
            let mut im: Vec<f64> = b[..nn].iter().map(|z| z.im).collect();
            for (k, e) in self.elems.iter().enumerate() {
                let vab = v(e.a).sub(v(e.b));
                let i = match &e.dev {
                    Dev::R { g } => vab.mul(C64::new(*g, 0.0)),
                    Dev::C { c, .. } => vab.mul(C64::new(0.0, w * c)),
                    Dev::D { is, nvt, rs, .. } => vab.mul(C64::new(diode_g(*is, *nvt, *rs, self.vab(xop, e.a, e.b)), 0.0)),
                    Dev::S { gon, goff, .. } => vab.mul(C64::new(if sw[k] { *gon } else { *goff }, 0.0)),
                    Dev::L { br, .. } | Dev::V { br, .. } => b[nn + br],
                    Dev::I { ac, .. } => C64::new(ac.0 * ac.1.to_radians().cos(), ac.0 * ac.1.to_radians().sin()),
                };
                re.push(i.re);
                im.push(i.im);
            }
            out.f.push(fr);
            out.re.push(re);
            out.im.push(im);
        }
        Ok(out)
    }
}

/// The frequencies of an `.ac` sweep.
pub fn sweep_freqs(sweep: Sweep, n: usize, f0: f64, f1: f64) -> Vec<f64> {
    let mut f = Vec::new();
    match sweep {
        Sweep::Lin => {
            if n == 1 {
                f.push(f0);
            } else {
                for k in 0..n {
                    f.push(f0 + (f1 - f0) * k as f64 / (n - 1) as f64);
                }
            }
        }
        Sweep::Dec | Sweep::Oct => {
            let base: f64 = if sweep == Sweep::Dec { 10.0 } else { 2.0 };
            let m = ((f1 / f0).ln() / base.ln() * n as f64 + 1e-9).floor() as usize;
            for k in 0..=m.min(100_000) {
                f.push(f0 * base.powf(k as f64 / n as f64));
            }
        }
    }
    f
}

/// Parse and run every analysis of a netlist (an operating point when it asks for none).
pub fn run_text(text: &str, opt: &RunOptions) -> RunOut {
    match netlist::parse(text) {
        Ok(nl) => run(&nl, opt),
        Err(e) => RunOut { error: Some(e.to_string()), ..Default::default() },
    }
}

pub fn run(nl: &Netlist, opt: &RunOptions) -> RunOut {
    let mut out = RunOut { title: nl.title.clone(), ..Default::default() };
    let c = match Circuit::from_netlist(nl) {
        Ok(c) => c,
        Err(e) => {
            out.error = Some(e);
            out.warnings = nl.warnings.clone();
            return out;
        }
    };
    out.warnings = c.warnings.clone();
    // the operating point is always computed: it is what the page shows at rest, and AC needs it
    match c.op_with(&[]) {
        Ok((x, sw, it)) => {
            out.op_iters = it;
            out.op = Some(c.signals(&x, 0.0, None, &sw));
            for a in &nl.analyses {
                let r = match a {
                    Analysis::Op => Ok(()),
                    Analysis::Tran { tstep, tstop, tstart, tmax, uic } => {
                        let h = tstep.min(*tmax) * opt.hscale;
                        c.tran(h, *tstop, *tstart, *uic, opt.method).map(|t| out.tran = Some(t))
                    }
                    Analysis::Ac { sweep, n, fstart, fstop } => c.ac(&x, &sw, &sweep_freqs(*sweep, *n, *fstart, *fstop)).map(|a| out.ac = Some(a)),
                };
                if let Err(e) = r {
                    out.error = Some(e);
                    break;
                }
            }
        }
        Err(e) => out.error = Some(e),
    }
    out.circuit = Some(c);
    out
}

// ---------------------------------------------------------------------------------------------- exact answers

/// Closed-form answers the page and the tests check against.
pub mod exact {
    use std::f64::consts::PI;

    /// Capacitor voltage of a series RC charged from a DC source V, starting at v0.
    pub fn rc_step(v: f64, r: f64, c: f64, v0: f64, t: f64) -> f64 {
        v + (v0 - v) * (-t / (r * c)).exp()
    }

    /// Capacitor voltage in a source-free series R-L-C loop: v(0) = v0, and the loop current i0 flowing
    /// into the capacitor's first terminal (so v'(0) = i0/C). Under-, critically and over-damped.
    pub fn rlc_free(r: f64, l: f64, c: f64, v0: f64, i0: f64, t: f64) -> f64 {
        let a = r / (2.0 * l);
        let w0 = 1.0 / (l * c).sqrt();
        let dv0 = i0 / c;
        let d = w0 * w0 - a * a;
        if d.abs() <= 1e-12 * w0 * w0 {
            (-a * t).exp() * (v0 + (dv0 + a * v0) * t)
        } else if d > 0.0 {
            let wd = d.sqrt();
            (-a * t).exp() * (v0 * (wd * t).cos() + (dv0 + a * v0) / wd * (wd * t).sin())
        } else {
            let q = (-d).sqrt();
            let (s1, s2) = (-a + q, -a - q);
            let k1 = (dv0 - s2 * v0) / (s1 - s2);
            k1 * (s1 * t).exp() + (v0 - k1) * (s2 * t).exp()
        }
    }

    /// Series R-L-C driven by a sine, output across R: |H| and its phase (degrees) at frequency f.
    pub fn rlc_bandpass(r: f64, l: f64, c: f64, f: f64) -> (f64, f64) {
        let w = 2.0 * PI * f;
        let x = w * l - 1.0 / (w * c);
        (r / (r * r + x * x).sqrt(), (-x / r).atan().to_degrees())
    }

    /// Resonant frequency 1/(2π√(LC)).
    pub fn resonance(l: f64, c: f64) -> f64 {
        1.0 / (2.0 * PI * (l * c).sqrt())
    }

    /// Lambert W (principal branch) of e^lx, from its logarithm so that huge arguments do not overflow:
    /// solves w + ln w = lx.
    pub fn lambert_w_exp(lx: f64) -> f64 {
        if lx < -700.0 {
            return lx.exp();
        }
        let mut w = if lx > 1.0 { lx - lx.ln() } else { (lx.exp()).max(1e-300) };
        if lx <= 1.0 {
            // Halley on w·e^w = x for moderate x
            let x = lx.exp();
            for _ in 0..60 {
                let ew = w.exp();
                let f = w * ew - x;
                let wn = w - f / (ew * (w + 1.0) - (w + 2.0) * f / (2.0 * w + 2.0));
                if (wn - w).abs() <= 1e-15 * wn.abs().max(1e-300) {
                    return wn;
                }
                w = wn;
            }
            return w;
        }
        for _ in 0..100 {
            let wn = w - (w + w.ln() - lx) / (1.0 + 1.0 / w);
            if (wn - w).abs() <= 1e-15 * wn {
                return wn;
            }
            w = wn;
        }
        w
    }

    pub fn lambert_w(x: f64) -> f64 {
        if x <= 0.0 {
            if x == 0.0 {
                return 0.0;
            }
            // −1/e ≤ x < 0: Halley from a series start
            let mut w: f64 = -0.5;
            for _ in 0..100 {
                let ew = w.exp();
                let f = w * ew - x;
                let wn = w - f / (ew * (w + 1.0) - (w + 2.0) * f / (2.0 * w + 2.0));
                if (wn - w).abs() < 1e-15 {
                    return wn;
                }
                w = wn;
            }
            return w;
        }
        lambert_w_exp(x.ln())
    }

    /// Current through a diode (Shockley, saturation current is, n·VT = nvt) in series with R across a
    /// DC source V, exactly: I = (nVt/R)·W((Is·R/nVt)·e^((V + Is·R)/nVt)) − Is.
    pub fn diode_series(v: f64, r: f64, is: f64, nvt: f64) -> f64 {
        let lx = (is * r / nvt).ln() + (v + is * r) / nvt;
        nvt / r * lambert_w_exp(lx) - is
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lambert() {
        for x in [1e-8, 0.1, 1.0, 2.718281828459045, 10.0, 1e6, 1e100] {
            let w = exact::lambert_w(x);
            assert!((w * w.exp() / x - 1.0).abs() < 1e-12, "W({x}) = {w}");
        }
        assert!((exact::lambert_w(1.0) - 0.567_143_290_409_783_8).abs() < 1e-15);
        assert!((exact::lambert_w(-0.2) - (-0.259_171_101_819_073_7)).abs() < 1e-13);
        let w = exact::lambert_w_exp(2000.0);
        assert!((w + w.ln() - 2000.0).abs() < 1e-10);
    }

    #[test]
    fn lu_detects_a_source_loop() {
        let out = run_text("loop\nV1 a 0 1\nV2 a 0 2\nR1 a 0 1k\n", &RunOptions::default());
        assert!(out.error.as_deref().unwrap_or("").contains("no unique solution"), "{:?}", out.error);
    }
}
