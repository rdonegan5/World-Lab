//! Stage 3, coupling level 1: DC current → Joule heat → heat → thermal stress, through the registry,
//! checked against the closed forms for an I²R-heated bar.

use worldsim_core::couple::{joule_chain, ChainInput, Link};
use worldsim_core::current::Current;
use worldsim_core::domain::{Domain, Heat};
use worldsim_core::elastic::MBc;
use worldsim_core::field::{FieldInfo, Location, Registry};
use worldsim_core::grid::{Bc, Grid};
use worldsim_core::integrate::{Method, Solver};

// a copper bar 100 mm × 10 mm with 10 mV across it
const L: f64 = 0.1;
const H: f64 = 0.01;
const V: f64 = 0.01;
const SIGMA: f64 = 5.96e7;
const K: f64 = 401.0;
const RHOC: f64 = 8933.0 * 385.0;
const E: f64 = 110e9;
const NU: f64 = 0.34;
const ALPHA: f64 = 17e-6;
const T0: f64 = 20.0;

fn bar(nx: usize, ny: usize) -> ChainInput {
    let mut c = ChainInput::uniform(nx, ny, L / nx as f64, H / ny as f64, SIGMA, K, RHOC, E, NU, ALPHA);
    c.volt = [Some(V), Some(0.0), None, None];
    c.t0 = T0;
    c
}

fn q_exact() -> f64 {
    SIGMA * (V / L).powi(2)
}

fn rel(a: f64, b: f64) -> f64 {
    (a - b).abs() / b.abs().max(1e-300)
}

#[test]
fn joule_heat_is_uniform_in_a_bar_and_sums_to_vi() {
    let inp = bar(40, 4);
    let mut cur = Current::new(inp.nx, inp.ny, inp.dx, inp.dy);
    (0..inp.nx * inp.ny).for_each(|c| cur.set_conductor(c, SIGMA));
    cur.set_side(0, Some(V));
    cur.set_side(1, Some(0.0));
    let r = cur.solve();
    assert!(r.sol.ok);
    for &q in &r.joule {
        assert!(rel(q, q_exact()) < 1e-9, "joule {q} vs {}", q_exact());
    }
    let i = SIGMA * V * H / L; // A per metre of depth
    assert!(rel(r.side_current(0), i) < 1e-9);
    assert!(rel(-r.side_current(1), i) < 1e-9);
    assert!(rel(r.power, V * i) < 1e-9);
    for jx in r.j.iter().map(|j| j[0]) {
        assert!(rel(jx, SIGMA * V / L) < 1e-9);
    }
}

#[test]
fn joule_power_balances_in_a_necked_bar() {
    // a notch from the top over the middle fifth: current crowds through the neck
    let (nx, ny) = (50, 10);
    let mut cur = Current::new(nx, ny, L / nx as f64, H / ny as f64);
    for c in 0..nx * ny {
        let (i, j) = (c % nx, c / nx);
        if !((20..30).contains(&i) && j >= 4) {
            cur.set_conductor(c, SIGMA);
        }
    }
    cur.set_side(0, Some(V));
    cur.set_side(1, Some(0.0));
    let r = cur.solve();
    assert!(r.sol.ok);
    let vi = V * r.side_current(0);
    assert!(rel(r.power, vi) < 1e-9, "P {} vs VI {}", r.power, vi);
    assert!(rel(r.side_current(0), -r.side_current(1)) < 1e-9);
    // hotter in the neck than at the ends
    let q = |i: usize, j: usize| r.joule[j * nx + i];
    assert!(q(25, 1) > 2.0 * q(2, 1));
    assert!(q(25, 6).is_nan());
}

#[test]
fn heat_takes_its_source_from_the_registry() {
    let n = 8;
    let mut g = Grid::new(n, n, 0.01, 0.01);
    g.set_material(50.0, 3.5e6);
    g.set_side(0, Bc::Fixed(20.0));
    let src: Vec<f64> = (0..n * n).map(|c| 1e5 * (c % 3) as f64).collect();
    let mut gd = g.clone();
    gd.source = src.clone();
    let mut direct = Solver::new(gd.assemble(), vec![20.0; n * n], Method::Sdirk3);
    direct.advance_to(50.0);
    let mut h = Heat::new(g, 20.0, Method::Sdirk3);
    let mut reg = Registry::new(h.cells());
    reg.put(FieldInfo::new("heat/source", "W/m³", Location::Cell), src).unwrap();
    h.advance(50.0, &mut reg);
    let t = reg.get("heat/temperature").unwrap();
    assert!(t.iter().zip(&direct.y).all(|(a, b)| a.to_bits() == b.to_bits()));
}

#[test]
fn link_maps_and_fills() {
    let mut reg = Registry::new(worldsim_core::cells::CellGrid::new(2, 1, 1.0, 1.0));
    reg.put(FieldInfo::new("heat/temperature", "°C", Location::Cell), vec![30.0, f64::NAN]).unwrap();
    let l = Link { from: "heat/temperature", to: FieldInfo::new("solid/dtemp", "K", Location::Cell), scale: 1.0, offset: -20.0, fill: 0.0 };
    assert!(l.apply(&mut reg));
    assert_eq!(reg.get("solid/dtemp").unwrap(), &[10.0, 0.0]);
    assert!(!Link::copy("dc/joule", FieldInfo::new("heat/source", "W/m³", Location::Cell)).apply(&mut reg));
}

/// Insulated bar: every cell heats at the same rate, ΔT = q·t/(ρc), exactly.
fn adiabatic(mech: [MBc; 4], free_body: bool, steps: usize, t_end: f64) -> (Registry, f64) {
    let mut inp = bar(40, 4);
    inp.mech_side = mech;
    inp.free_body = free_body;
    let mut sc = joule_chain(&inp, false);
    for _ in 0..steps {
        let rep = sc.step(t_end / steps as f64);
        assert!(rep.iter().all(|r| r.ok), "{rep:?}");
    }
    (sc.reg, q_exact() * t_end / RHOC)
}

#[test]
fn adiabatic_bar_heats_by_q_t_over_rho_c() {
    let (reg, dt) = adiabatic([MBc::Free; 4], true, 5, 10.0);
    for &t in reg.get("heat/temperature").unwrap() {
        assert!(rel(t - T0, dt) < 1e-9, "ΔT {} vs {}", t - T0, dt);
    }
    // the registry carried the source through
    assert!(reg.get("heat/source").unwrap().iter().all(|&q| rel(q, q_exact()) < 1e-9));
}

#[test]
fn free_bar_expands_by_alpha_dt_l_without_stress() {
    let (reg, dt) = adiabatic([MBc::Free; 4], true, 2, 10.0);
    let (nx, ny) = (40, 4);
    let ux = reg.get("solid/ux").unwrap();
    for j in 0..=ny {
        let grow = ux[j * (nx + 1) + nx] - ux[j * (nx + 1)];
        assert!(rel(grow, ALPHA * dt * L) < 1e-6, "ΔL {grow} vs {}", ALPHA * dt * L);
    }
    let s0 = E * ALPHA * dt;
    for k in ["solid/sx", "solid/sy", "solid/txy"] {
        assert!(reg.get(k).unwrap().iter().all(|s| s.abs() < 1e-6 * s0), "{k}");
    }
}

#[test]
fn bar_between_walls_carries_minus_e_alpha_dt() {
    // smooth walls at both ends (no axial growth), resting on a smooth floor
    let (reg, dt) = adiabatic([MBc::Roller, MBc::Roller, MBc::Roller, MBc::Free], false, 2, 10.0);
    let s0 = E * ALPHA * dt;
    for &sx in reg.get("solid/sx").unwrap() {
        assert!(rel(sx, -s0) < 1e-6, "σx {sx} vs {}", -s0);
    }
    assert!(reg.get("solid/sy").unwrap().iter().all(|s| s.abs() < 1e-6 * s0));
    // it can only grow upward, by (1 + ν)·α·ΔT·H (plane stress)
    let (nx, ny) = (40, 4);
    let uy = reg.get("solid/uy").unwrap();
    for i in 0..=nx {
        assert!(rel(uy[ny * (nx + 1) + i], (1.0 + NU) * ALPHA * dt * H) < 1e-6);
    }
}

/// Ends held at T₀ (the electrodes as heat sinks): T = T₀ + q·x(L − x)/(2k), peak qL²/(8k) mid-bar.
fn cooled_ends_peak(nx: usize) -> (f64, f64, Registry) {
    let mut inp = bar(nx, 2);
    inp.heat_side = [Bc::Fixed(T0), Bc::Fixed(T0), Bc::Insulated, Bc::Insulated];
    inp.mech_side = [MBc::Free; 4];
    inp.free_body = true;
    let mut sc = joule_chain(&inp, true);
    assert!(sc.step(0.0).iter().all(|r| r.ok));
    let t = sc.reg.get("heat/temperature").unwrap();
    // cell-centre error against the parabola, the largest over the bar
    let dx = L / nx as f64;
    let mut err: f64 = 0.0;
    for (c, &tc) in t.iter().enumerate() {
        let x = (c % nx) as f64 * dx + 0.5 * dx;
        err = err.max((tc - (T0 + q_exact() * x * (L - x) / (2.0 * K))).abs());
    }
    let peak = t.iter().cloned().fold(f64::MIN, f64::max) - T0;
    (peak, err, sc.reg)
}

#[test]
fn cooled_ends_bar_has_the_parabolic_profile_to_second_order() {
    let exact = q_exact() * L * L / (8.0 * K);
    let (p1, e1, _) = cooled_ends_peak(20);
    let (p2, e2, reg) = cooled_ends_peak(40);
    assert!(rel(p2, exact) < 2e-3, "peak {p2} vs {exact}");
    assert!(rel(p1, exact) < 6e-3);
    let order = (e1 / e2).log2();
    assert!((order - 2.0).abs() < 0.2, "order {order} ({e1} → {e2})");
    // a thin free bar grows by α·∫ΔT dx = α·qL³/(12k); within 1% for L/H = 10
    let ux = reg.get("solid/ux").unwrap();
    let grow = ux[40] - ux[0];
    let thin = ALPHA * q_exact() * L.powi(3) / (12.0 * K);
    assert!(rel(grow, thin) < 0.01, "ΔL {grow} vs {thin}");
}
