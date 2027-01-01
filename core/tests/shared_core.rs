//! Stage 1 shared core: the cell grid, the field registry and the domain trait. The adapters must give
//! exactly (bit for bit) what calling each solver directly gives: stage 1 changes no numbers.

use worldsim_core::bc::Side as BSide;
use worldsim_core::cells::{CellGrid, STEP};
use worldsim_core::domain::{Domain, Heat, Kind, Solid};
use worldsim_core::elastic::{self, SolidInput};
use worldsim_core::electro::Electro;
use worldsim_core::field::{FieldInfo, Location, Registry};
use worldsim_core::fluid::{Flow, Side as FSide};
use worldsim_core::grid::{Bc, Grid};
use worldsim_core::groundwater::Aquifer;
use worldsim_core::integrate::{Method, Solver};
use worldsim_core::magneto::Magneto;

fn same(a: &[f64], b: &[f64]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| x.to_bits() == y.to_bits() || (x.is_nan() && y.is_nan()))
}

#[test]
fn cell_grid_matches_the_heat_grid() {
    let g = Grid::new(7, 5, 0.1, 0.2);
    let cg = CellGrid::new(7, 5, 0.1, 0.2);
    for c in 0..cg.len() {
        assert_eq!(cg.center(c), g.center(c));
        for d in 0..4 {
            assert_eq!(cg.neighbor(c, d), g.neighbor(c, d));
            if let Some(n) = cg.neighbor(c, d) {
                let ((i, j), (ni, nj)) = (cg.ij(c), cg.ij(n));
                assert_eq!((ni as i64 - i as i64, nj as i64 - j as i64), STEP[d]);
            }
        }
    }
    assert_eq!(cg.side_cells(1), vec![6, 13, 20, 27, 34]);
    assert_eq!(cg.size(), (0.7000000000000001, 1.0));
}

#[test]
fn registry_checks_sizes_and_replaces_by_name() {
    let g = CellGrid::new(3, 2, 1.0, 1.0);
    let mut r = Registry::new(g);
    let t = FieldInfo::new("heat/temperature", "°C", Location::Cell);
    assert!(r.put(t, vec![0.0; 5]).is_err());
    r.put(t, vec![1.0; 6]).unwrap();
    r.put(FieldInfo::new("flow/u", "m/s", Location::FaceX), vec![0.0; 8]).unwrap();
    r.put(FieldInfo::new("flow/v", "m/s", Location::FaceY), vec![0.0; 9]).unwrap();
    r.put(FieldInfo::new("solid/ux", "m", Location::Node), vec![0.0; 12]).unwrap();
    r.put(t, vec![2.0; 6]).unwrap();
    assert_eq!(r.len(), 4);
    assert_eq!(r.get("heat/temperature").unwrap()[0], 2.0);
    assert_eq!(r.info("flow/u").unwrap().unit, "m/s");
    assert!(r.remove("flow/v").is_some() && r.get("flow/v").is_none());
}

#[test]
fn side_conditions_round_trip_with_heat() {
    for s in [BSide::Zero, BSide::Value(3.0), BSide::Flux(-2.0)] {
        assert_eq!(BSide::from_heat(s.to_heat()), Some(s));
    }
    assert_eq!(BSide::from_heat(Bc::Convection { h: 10.0, tinf: 20.0 }), None);
}

fn check_writes(d: &dyn Domain, reg: &Registry) {
    for w in d.writes() {
        let f = reg.get(w.name).unwrap_or_else(|| panic!("{} missing", w.name));
        assert_eq!(f.len(), w.loc.len(&d.cells()), "{}", w.name);
        assert!(w.name.starts_with(d.name()));
    }
}

#[test]
fn electro_adapter_is_the_direct_solve() {
    let n = 24;
    let mut es = Electro::new(n, n, 1e-3, 1e-3);
    for c in 0..n * n {
        let (i, j) = (c % n, c / n);
        if (8..12).contains(&i) && (8..16).contains(&j) {
            es.set_conductor(c, 0, 5.0);
        } else {
            es.set_dielectric(c, if i > 16 { 3.0 } else { 1.0 }, 0.0);
        }
    }
    es.p.side = [BSide::Zero, BSide::Value(0.0), BSide::Zero, BSide::Value(1.0)];
    let direct = es.solve();
    let mut reg = Registry::new(es.cells());
    assert_eq!(es.kind(), Kind::Steady);
    assert!(es.advance(0.0, &mut reg).ok);
    check_writes(&es, &reg);
    assert!(same(reg.get("elec/potential").unwrap(), &direct.sol.u));
    assert!(same(reg.get("elec/ey").unwrap(), &direct.e.iter().map(|e| e[1]).collect::<Vec<_>>()));
}

#[test]
fn magneto_and_groundwater_adapters_are_the_direct_solves() {
    let n = 20;
    let mut m = Magneto::new(n, n, 1e-3, 1e-3);
    for c in 0..n * n {
        let (i, j) = (c % n, c / n);
        m.set(c, if i < 5 { 1000.0 } else { 1.0 }, if (9..11).contains(&i) && (9..11).contains(&j) { 1e6 } else { 0.0 }, [0.0, 0.0]);
    }
    m.p.side = [BSide::Value(0.0); 4];
    let direct = m.solve();
    let mut reg = Registry::new(m.cells());
    m.advance(0.0, &mut reg);
    check_writes(&m, &reg);
    assert!(same(reg.get("mag/bx").unwrap(), &direct.b.iter().map(|b| b[0]).collect::<Vec<_>>()));

    let mut a = Aquifer::new(n, n, 10.0, 10.0);
    for c in 0..n * n {
        a.set_zone(c, 1e-3, 1e-4, if c % 3 == 0 { 1e-8 } else { 0.0 });
    }
    a.p.side = [BSide::Value(10.0), BSide::Value(12.0), BSide::Zero, BSide::Zero];
    let direct = a.steady(true);
    let mut reg = Registry::new(a.cells());
    a.advance(0.0, &mut reg);
    check_writes(&a, &reg);
    assert!(same(reg.get("gw/head").unwrap(), &direct.sol.u));
}

#[test]
fn solid_adapter_is_the_direct_solve() {
    let (nx, ny) = (12, 4);
    let mut inp = SolidInput::new(nx, ny, 0.01, 0.01);
    for c in 0..nx * ny {
        inp.e[c] = 200e9;
        inp.nu[c] = 0.3;
        inp.alpha[c] = 1.2e-5;
        inp.dtemp[c] = if c / nx >= 2 { 50.0 } else { 0.0 };
    }
    inp.free_body = true;
    let direct = elastic::solve(&inp);
    let mut d = Solid(inp);
    let mut reg = Registry::new(d.cells());
    d.advance(0.0, &mut reg);
    check_writes(&d, &reg);
    assert!(same(reg.get("solid/uy").unwrap(), &direct.disp.iter().map(|u| u[1]).collect::<Vec<_>>()));
    assert!(same(reg.get("solid/von_mises").unwrap(), &direct.stress.iter().map(|s| s[3]).collect::<Vec<_>>()));
    // the temperature change can come through the registry instead (coupling level 1)
    let dt: Vec<f64> = (0..nx * ny).map(|c| if c / nx < 2 { 50.0 } else { 0.0 }).collect();
    reg.put(FieldInfo::new("solid/dtemp", "K", Location::Cell), dt.clone()).unwrap();
    d.advance(0.0, &mut reg);
    let mut inp2 = d.0.clone();
    inp2.dtemp = dt;
    assert!(same(reg.get("solid/uy").unwrap(), &elastic::solve(&inp2).disp.iter().map(|u| u[1]).collect::<Vec<_>>()));
}

#[test]
fn heat_adapter_is_the_direct_integration() {
    let n = 10;
    let mut g = Grid::new(n, n, 0.01, 0.01);
    g.set_material(50.0, 3.5e6);
    g.set_side(0, Bc::Fixed(100.0));
    g.set_side(1, Bc::Convection { h: 25.0, tinf: 20.0 });
    let mut direct = Solver::new(g.assemble(), vec![20.0; n * n], Method::Sdirk3);
    direct.advance_to(30.0);
    direct.advance_to(60.0);
    let mut h = Heat::new(g, 20.0, Method::Sdirk3);
    let mut reg = Registry::new(h.cells());
    assert_eq!(h.kind(), Kind::Implicit);
    h.advance(30.0, &mut reg);
    let r = h.advance(30.0, &mut reg);
    assert!(r.ok && (r.t - 60.0).abs() < 1e-9);
    check_writes(&h, &reg);
    assert!(same(reg.get("heat/temperature").unwrap(), &direct.y));
}

#[test]
fn flow_adapter_takes_stable_steps() {
    let n = 16;
    let cavity = || {
        let mut f = Flow::new(n, n, 1.0 / n as f64, 1.0 / n as f64);
        f.configure(vec![false; n * n], [FSide::Wall, FSide::Wall, FSide::Wall, FSide::Moving(1.0)], 0.01, false);
        f
    };
    let (mut f, mut g) = (cavity(), cavity());
    let dt = 0.05;
    let mut reg = Registry::new(f.cells());
    assert_eq!(f.kind(), Kind::Explicit);
    assert!(f.max_dt().is_finite());
    let r = f.advance(dt, &mut reg);
    assert!(r.ok && r.work >= 1);
    check_writes(&f, &reg);
    // the same steps by hand
    let mut left = dt;
    while left > 1e-12 * dt {
        let h = left.min(g.stable_dt());
        g.step(h);
        left -= h;
    }
    assert!(same(reg.get("flow/u").unwrap(), &g.u));
    assert!(same(reg.get("flow/p").unwrap(), &g.p));
}
