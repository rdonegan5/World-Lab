//! Groundwater flow in a confined aquifer seen from above (or a vertical slice of one), on the shared
//! grid: Darcy's law q = −T∇h with conservation of water gives
//!
//!   S ∂h/∂t = ∇·(T ∇h) + R − Σ Q_w δ(x − x_w)
//!
//! for the head h (m), with transmissivity T = K·b (m²/s; K the hydraulic conductivity of each zone,
//! b the aquifer thickness), storativity S = S_s·b (−), recharge R (m/s) and wells pumping Q_w (m³/s,
//! positive = taken out). Steady flow drops the storage term: −∇·(T∇h) = R − ΣQ, the shared elliptic
//! problem (`elliptic`) with a = T and f = recharge. Lakes and rivers are cells *held* at a head; a
//! barrier (sheet pile, clay core) is an inactive cell, T = 0. Each side of the box is a fixed head, a
//! no-flow side, or a prescribed inflow per metre of side (m²/s).
//!
//! A well is a sink in the cell that holds it. The head of that cell is the average over the cell, not
//! the level in the well bore: Peaceman's equivalent radius r_eq links them, h_bore = h_cell −
//! Q/(2πT)·ln(r_eq/r_w) (Peaceman 1978/1983).
//!
//! Transient flow: variable-step BDF2 (backward Euler for the first step), second order and L-stable
//! enough for a pumping start; each step is one elliptic solve with the storage term S·a₀/Δt. The
//! prepared operator is reused while Δt stays the same.

use crate::elliptic::{Op, Problem, Side, Solution};

#[derive(Clone, Copy, Debug)]
pub struct Well {
    /// cell holding the well
    pub cell: usize,
    /// pumping rate, m³/s (positive = taken out of the aquifer, negative = injected)
    pub q: f64,
    /// radius of the well bore, m
    pub rw: f64,
}

#[derive(Clone, Debug)]
pub struct Aquifer {
    /// a = transmissivity T (m²/s), f = recharge (m/s), held = fixed heads, group = which fixed-head body
    pub p: Problem,
    /// storativity S per cell (dimensionless)
    pub stor: Vec<f64>,
    pub wells: Vec<Well>,
}

/// Peaceman's equivalent well-block radius for a five-point grid with isotropic T:
/// r_eq = 0.14·√(Δx² + Δy²) (≈ 0.198 Δx on square cells).
pub fn peaceman_radius(dx: f64, dy: f64) -> f64 {
    0.14 * (dx * dx + dy * dy).sqrt()
}

impl Aquifer {
    pub fn new(nx: usize, ny: usize, dx: f64, dy: f64) -> Aquifer {
        let mut p = Problem::new(nx, ny, dx, dy);
        p.a = vec![1e-3; nx * ny];
        Aquifer { p, stor: vec![1e-4; nx * ny], wells: vec![] }
    }

    /// Cell c: aquifer with transmissivity `t` (m²/s; ≤ 0 = barrier), storativity `s` and recharge `r` (m/s).
    pub fn set_zone(&mut self, c: usize, t: f64, s: f64, r: f64) {
        self.p.a[c] = if t.is_finite() && t > 0.0 { t } else { 0.0 };
        self.stor[c] = s.max(0.0);
        self.p.f[c] = r;
        self.p.held[c] = f64::NAN;
        self.p.group[c] = -1;
    }

    /// Cell c: held at head `h` (m), part of fixed-head body `k` (a lake or river, for its in/outflow).
    pub fn set_fixed(&mut self, c: usize, k: i32, h: f64) {
        self.p.held[c] = h;
        self.p.group[c] = k;
        self.p.f[c] = 0.0;
    }

    /// A well can only pump from an active aquifer cell.
    fn well_live(&self, w: &Well) -> bool {
        w.cell < self.p.a.len() && !self.p.held[w.cell].is_finite() && self.p.a[w.cell] > 0.0
    }

    /// Sources per unit area: recharge minus the wells (when `pumping`).
    fn sources(&self, pumping: bool) -> Vec<f64> {
        let mut f = self.p.f.clone();
        if pumping {
            let area = self.p.dx * self.p.dy;
            for w in &self.wells {
                if self.well_live(w) {
                    f[w.cell] -= w.q / area;
                }
            }
        }
        f
    }

    /// Pumped volume per second that reaches the aquifer (wells in a lake or a barrier pump nothing).
    pub fn pumped(&self) -> f64 {
        self.wells.iter().filter(|w| self.well_live(w)).map(|w| w.q).sum()
    }

    /// Steady head, with the wells on or off.
    pub fn steady(&self, pumping: bool) -> GwResult {
        let mut p = self.p.clone();
        p.f = self.sources(pumping);
        let sol = p.solve();
        self.result(&p, sol, pumping)
    }

    fn result(&self, p: &Problem, sol: Solution, pumping: bool) -> GwResult {
        let q = sol.flux_density(p);
        let wells = self.well_heads(&sol.u, pumping);
        GwResult { sol, q, wells }
    }

    /// (head of the well's cell, head in the bore by Peaceman) for each well.
    pub fn well_heads(&self, h: &[f64], pumping: bool) -> Vec<(f64, f64)> {
        let req = peaceman_radius(self.p.dx, self.p.dy);
        self.wells
            .iter()
            .map(|w| {
                if !self.well_live(w) {
                    return (f64::NAN, f64::NAN);
                }
                let hc = h[w.cell];
                let q = if pumping { w.q } else { 0.0 };
                (hc, hc - q / (2.0 * std::f64::consts::PI * self.p.a[w.cell]) * (req / w.rw.max(1e-6)).ln())
            })
            .collect()
    }

    /// Transient head from `h0` (usually the steady head without pumping) with the wells switched on at
    /// t = 0, reported at the increasing output `times` (s). Each output interval is cut into `sub`
    /// steps: equal ones, except the first interval, whose steps grow geometrically (×1.5) from a tiny
    /// first step so the sudden start of pumping is resolved.
    pub fn transient(&self, h0: &[f64], times: &[f64], sub: usize) -> Transient {
        let sub = sub.max(1);
        let n = self.p.nx * self.p.ny;
        let src = self.sources(true);
        let vol = self.p.dx * self.p.dy;
        let mut p = self.p.clone();
        let (mut h_prev, mut h): (Vec<f64>, Vec<f64>) = (h0.to_vec(), h0.to_vec());
        let mut out = Transient { times: vec![], heads: vec![], wells: vec![], side_out: vec![], group_out: vec![], stored: vec![], balance: 0.0, steps: 0, iters: 0, ok: true };
        let (mut t, mut dt_prev) = (0.0f64, 0.0f64);
        let mut cache: Option<(u64, Op)> = None;
        for &t_out in times {
            if !(t_out > t) {
                continue;
            }
            let span = t_out - t;
            let steps: Vec<f64> = if out.times.is_empty() && t == 0.0 {
                let r: f64 = 1.5;
                let first = span * (r - 1.0) / (r.powi(sub as i32) - 1.0);
                (0..sub).map(|k| first * r.powi(k as i32)).collect()
            } else {
                vec![span / sub as f64; sub]
            };
            let mut rate = (0.0, [0.0; 4], vec![]);
            for (k, &dt0) in steps.iter().enumerate() {
                // land exactly on the output time
                let dt = if k + 1 == steps.len() { t_out - t } else { dt0 };
                let w = if dt_prev > 0.0 { dt / dt_prev } else { 0.0 };
                let (a0, a1, a2) = if w > 0.0 && w < 2.4 { ((1.0 + 2.0 * w) / (1.0 + w), 1.0 + w, w * w / (1.0 + w)) } else { (1.0, 1.0, 0.0) };
                p.b = self.stor.iter().map(|&s| s * a0 / dt).collect();
                p.f = (0..n).map(|c| src[c] + self.stor[c] * (a1 * h[c] - a2 * h_prev[c]) / dt).collect();
                p.guess = Some(h.clone());
                let key = (a0 / dt).to_bits();
                if cache.as_ref().map(|(k, _)| *k != key).unwrap_or(true) {
                    cache = Some((key, p.prepare()));
                }
                let sol = cache.as_ref().unwrap().1.solve(&p);
                out.ok &= sol.ok;
                out.iters += sol.iters;
                out.steps += 1;
                out.balance = out.balance.max(sol.balance());
                // rate at which water leaves storage in this step (m³/s): Σ S (h_old − h_new)/Δt, the BDF2 form
                let rel: f64 = (0..n).filter(|&c| sol.u[c].is_finite() && h[c].is_finite() && !self.p.held[c].is_finite()).map(|c| self.stor[c] * (a1 * h[c] - a2 * h_prev[c] - a0 * sol.u[c]) / dt * vol).sum();
                rate = (rel, sol.side_out, sol.group_out.clone());
                h_prev = std::mem::replace(&mut h, sol.u);
                dt_prev = dt;
                t += dt;
            }
            out.times.push(t_out);
            out.wells.push(self.well_heads(&h, true));
            out.stored.push(rate.0);
            out.side_out.push(rate.1);
            out.group_out.push(rate.2);
            out.heads.push(h.clone());
            t = t_out;
        }
        out
    }
}

pub struct GwResult {
    pub sol: Solution,
    /// discharge per metre of width T·(−∇h) at each cell centre (m²/s), NaN outside the aquifer
    pub q: Vec<[f64; 2]>,
    /// per well: (head of its cell, head in the bore) in m
    pub wells: Vec<(f64, f64)>,
}

impl GwResult {
    /// Flow out of fixed-head body k into the aquifer (m³/s; negative = the aquifer feeds it).
    pub fn fixed_out(&self, k: usize) -> f64 {
        self.sol.group_out.get(k).copied().unwrap_or(f64::NAN)
    }
}

/// Heads at the output times of a transient run.
pub struct Transient {
    pub times: Vec<f64>,
    pub heads: Vec<Vec<f64>>,
    /// per output time, per well: (cell head, bore head)
    pub wells: Vec<Vec<(f64, f64)>>,
    /// per output time: flow into the box through each side (m³/s) in the last step
    pub side_out: Vec<[f64; 4]>,
    /// per output time: flow out of each fixed-head body (m³/s) in the last step
    pub group_out: Vec<Vec<f64>>,
    /// per output time: water released from storage (m³/s) in the last step
    pub stored: Vec<f64>,
    /// worst relative water-balance mismatch of any step
    pub balance: f64,
    pub steps: usize,
    pub iters: usize,
    pub ok: bool,
}

/// Side condition from the FFI codes: 0 no flow, 1 fixed head a (m), 2 inflow a per metre of side (m²/s).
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

/// Thiem (1906): steady head around a well pumping Q from a confined aquifer of transmissivity T, with
/// the head held at `h_r` on the circle of radius R: h(r) = h_R − Q/(2πT)·ln(R/r).
pub fn thiem(r: f64, q: f64, t: f64, big_r: f64, h_r: f64) -> f64 {
    h_r - q / (2.0 * std::f64::consts::PI * t) * (big_r / r).ln()
}

/// The exponential integral E₁(u) = ∫_u^∞ e^(−x)/x dx, the Theis well function W(u).
/// Series below u = 1, continued fraction above (Numerical Recipes §6.3); relative error < 1e-14.
pub fn well_function(u: f64) -> f64 {
    if !(u > 0.0) {
        return if u == 0.0 { f64::INFINITY } else { f64::NAN };
    }
    if u > 700.0 {
        return 0.0;
    }
    const EULER: f64 = 0.577_215_664_901_532_9;
    if u < 1.0 {
        let (mut sum, mut term) = (0.0, 1.0);
        for k in 1..200 {
            term *= -u / k as f64;
            let add = -term / k as f64;
            sum += add;
            if add.abs() < 1e-17 * sum.abs().max(1e-300) {
                break;
            }
        }
        -EULER - u.ln() + sum
    } else {
        // modified Lentz for E1(u) = e^(−u) · 1/(u + 1 − 1/(u + 3 − 4/(u + 5 − …)))
        let tiny = 1e-300;
        let mut b = u + 1.0;
        let mut c = 1.0 / tiny;
        let mut d = 1.0 / b;
        let mut h = d;
        for i in 1..500 {
            let an = -((i * i) as f64);
            b += 2.0;
            d = 1.0 / (an * d + b);
            c = b + an / c;
            let del = c * d;
            h *= del;
            if (del - 1.0).abs() < 1e-16 {
                break;
            }
        }
        h * (-u).exp()
    }
}

/// Theis (1935): drawdown s(r, t) = Q/(4πT)·W(r²S/(4Tt)) around a well pumping Q since t = 0 from an
/// infinite confined aquifer of transmissivity T and storativity S, initially at rest.
pub fn theis(r: f64, t: f64, q: f64, tr: f64, s: f64) -> f64 {
    if !(t > 0.0) {
        return 0.0;
    }
    q / (4.0 * std::f64::consts::PI * tr) * well_function(r * r * s / (4.0 * tr * t))
}
