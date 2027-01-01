//! Plain C-ABI exports for WebAssembly (no wasm-bindgen needed).
//! Memory: JS allocates f64 buffers with `ws_alloc`, reads/writes them through
//! `memory.buffer`, and frees them with `ws_free`.

use crate::{bench, cases, integrate::Method, integrate::Stats};
use std::sync::Mutex;

static LAST: Mutex<[f64; 6]> = Mutex::new([0.0; 6]);

fn save(stats: &Stats, max_err: f64) {
    *LAST.lock().unwrap() = [
        stats.steps as f64,
        stats.rejected as f64,
        stats.cg_iters as f64,
        stats.factorizations as f64,
        max_err,
        stats.solves as f64,
    ];
}

#[no_mangle]
pub extern "C" fn ws_alloc(n: usize) -> *mut f64 {
    let mut v = vec![0.0f64; n.max(1)];
    let p = v.as_mut_ptr();
    std::mem::forget(v);
    p
}

/// # Safety
/// `p` must come from `ws_alloc(n)` with the same `n`.
#[no_mangle]
pub unsafe extern "C" fn ws_free(p: *mut f64, n: usize) {
    drop(Vec::from_raw_parts(p, n.max(1), n.max(1)));
}

/// Stats of the last run: 0 steps, 1 rejected, 2 CG iterations, 3 factorisations,
/// 4 max error, 5 linear solves.
#[no_mangle]
pub extern "C" fn ws_last(i: u32) -> f64 {
    LAST.lock().unwrap().get(i as usize).copied().unwrap_or(f64::NAN)
}

#[no_mangle]
pub extern "C" fn ws_bench_adaptive(n: u32, tol: f64) -> f64 {
    let (sum, st) = bench::plate_adaptive(n as usize, tol);
    save(&st, 0.0);
    sum
}

#[no_mangle]
pub extern "C" fn ws_bench_fixed(n: u32, steps: u32) -> f64 {
    let (sum, st) = bench::plate_fixed(n as usize, steps as usize);
    save(&st, 0.0);
    sum
}

/// Run a validation case adaptively; returns the max error vs the analytic solution.
/// If `out` is non-null it receives the field (one value per cell, n_cells long).
///
/// # Safety
/// `out` must be null or point to at least n_cells f64.
#[no_mangle]
pub unsafe extern "C" fn ws_case(id: u32, n: u32, param: f64, method: u32, tol: f64, out: *mut f64) -> f64 {
    let case = cases::by_id(id, n as usize, param);
    let r = case.run_adaptive(Method::from_id(method), tol);
    if !out.is_null() {
        std::slice::from_raw_parts_mut(out, r.y.len()).copy_from_slice(&r.y);
    }
    save(&r.stats, r.max_err);
    r.max_err
}

/// Plane-wall convective series (Rust port) at ξ, for cross-checking the JS core.
#[no_mangle]
pub extern "C" fn ws_wall_series(xi: f64, bi: f64, fo: f64) -> f64 {
    let roots = crate::analytic::wall_roots(bi, 60);
    crate::analytic::wall_convective(xi, fo, &roots)
}

#[no_mangle]
pub extern "C" fn ws_erf(x: f64) -> f64 {
    crate::analytic::erf(x)
}

#[no_mangle]
pub extern "C" fn ws_erfc(x: f64) -> f64 {
    crate::analytic::erfc(x)
}

/// Slab with both faces at 0, initial 1: θ(ξ, Fo).
#[no_mangle]
pub extern "C" fn ws_slab_theta(xi: f64, fo: f64) -> f64 {
    crate::analytic::slab_theta(xi, fo)
}

static ROOTS: Mutex<(f64, Vec<f64>)> = Mutex::new((f64::NAN, Vec::new()));

/// Plane wall (centre ξ=0 insulated, surface ξ=1 convecting): θ(ξ, Bi, Fo). Roots cached per Bi.
#[no_mangle]
pub extern "C" fn ws_wall_theta(xi: f64, bi: f64, fo: f64) -> f64 {
    let mut r = ROOTS.lock().unwrap();
    if r.0 != bi {
        *r = (bi, crate::analytic::wall_roots(bi, 80));
    }
    crate::analytic::wall_convective(xi, fo, &r.1)
}

// ---------------------------------------------------------------------------
// Solid mechanics (static). One call solves; the result lives behind a handle.
// ---------------------------------------------------------------------------

use crate::elastic::{self, MBc, SolidInput, SolidResult};

/// Solve a static elasticity problem. Per-cell arrays (n = nx*ny): inside 0/1, E (Pa),
/// ν, ρ (kg/m³), α (1/K), ΔT (K). Per-face arrays (4n, faces -x,+x,-y,+y): type
/// 0 free, 1 fixed, 2 roller, 3 traction (a = tx, b = ty, Pa). flags: bit0 plane strain,
/// bit1 free body (pin rigid-body motion). Returns a handle for the result.
///
/// # Safety
/// Pointers must reference arrays of the sizes above.
#[no_mangle]
pub unsafe extern "C" fn ws_solid_solve(
    nx: u32,
    ny: u32,
    dx: f64,
    dy: f64,
    inside: *const f64,
    e: *const f64,
    nu: *const f64,
    rho: *const f64,
    alpha: *const f64,
    dtemp: *const f64,
    bct: *const f64,
    bca: *const f64,
    bcb: *const f64,
    gx: f64,
    gy: f64,
    flags: u32,
) -> *mut SolidResult {
    let (nx, ny) = (nx as usize, ny as usize);
    let n = nx * ny;
    let mut s = SolidInput::new(nx, ny, dx, dy);
    let (ins, ee, nn, rr, aa, dt) = (sl(inside, n), sl(e, n), sl(nu, n), sl(rho, n), sl(alpha, n), sl(dtemp, n));
    let (bt, ba, bb) = (sl(bct, 4 * n), sl(bca, 4 * n), sl(bcb, 4 * n));
    for c in 0..n {
        s.inside[c] = ins[c] > 0.5;
        s.e[c] = ee[c].max(1.0);
        s.nu[c] = nn[c].clamp(0.0, 0.49);
        s.rho[c] = rr[c];
        s.alpha[c] = aa[c];
        s.dtemp[c] = if dt[c].is_finite() { dt[c] } else { 0.0 };
        for d in 0..4 {
            let i = 4 * c + d;
            s.bc[c][d] = match bt[i] as i32 {
                1 => MBc::Fixed,
                2 => MBc::Roller,
                3 => MBc::Traction(ba[i], bb[i]),
                _ => MBc::Free,
            };
        }
    }
    s.g = (gx, gy);
    s.plane_strain = flags & 1 != 0;
    s.free_body = flags & 2 != 0;
    Box::into_raw(Box::new(elastic::solve(&s)))
}

/// # Safety
/// `h` must come from `ws_solid_solve`.
#[no_mangle]
pub unsafe extern "C" fn ws_solid_free(h: *mut SolidResult) {
    if !h.is_null() {
        drop(Box::from_raw(h));
    }
}

/// Node displacements, 2 per grid node ((nx+1)(ny+1)), NaN off the body.
///
/// # Safety
/// `out` must hold 2*(nx+1)*(ny+1) f64.
#[no_mangle]
pub unsafe extern "C" fn ws_solid_disp(h: *mut SolidResult, out: *mut f64) {
    let r = &*h;
    let o = std::slice::from_raw_parts_mut(out, 2 * r.disp.len());
    for (k, d) in r.disp.iter().enumerate() {
        o[2 * k] = d[0];
        o[2 * k + 1] = d[1];
    }
}

/// Cell stresses, 4 per cell: σx, σy, τxy, von Mises (Pa), NaN outside.
///
/// # Safety
/// `out` must hold 4*nx*ny f64.
#[no_mangle]
pub unsafe extern "C" fn ws_solid_stress(h: *mut SolidResult, out: *mut f64) {
    let r = &*h;
    let o = std::slice::from_raw_parts_mut(out, 4 * r.stress.len());
    for (k, s) in r.stress.iter().enumerate() {
        o[4 * k..4 * k + 4].copy_from_slice(s);
    }
}

/// 0 ok (1/0), 1 CG iterations, 2 relative residual, 3/4 reaction Fx/Fy (N/m),
/// 5/6 applied Fx/Fy, 7 strain energy (J/m), 8 DOFs, 9 constrained DOFs.
///
/// # Safety
/// `h` must come from `ws_solid_solve`.
#[no_mangle]
pub unsafe extern "C" fn ws_solid_get(h: *mut SolidResult, what: u32) -> f64 {
    let r = &*h;
    match what {
        0 => r.ok as u32 as f64,
        1 => r.cg_iters as f64,
        2 => r.rel_res,
        3 => r.reaction.0,
        4 => r.reaction.1,
        5 => r.applied.0,
        6 => r.applied.1,
        7 => r.energy,
        8 => r.ndof as f64,
        9 => r.constrained as f64,
        _ => f64::NAN,
    }
}

// ---------------------------------------------------------------------------
// Air flow (incompressible Navier–Stokes).
// ---------------------------------------------------------------------------

use crate::fluid::{self, Flow, Side};

/// New flow on an nx×ny grid with cell size dx×dy (m): all fluid, walls all round.
#[no_mangle]
pub extern "C" fn ws_flow_new(nx: u32, ny: u32, dx: f64, dy: f64) -> *mut Flow {
    Box::into_raw(Box::new(Flow::new(nx.max(2) as usize, ny.max(2) as usize, dx, dy)))
}

/// # Safety
/// `h` must come from `ws_flow_new` and not be used afterwards.
#[no_mangle]
pub unsafe extern "C" fn ws_flow_free(h: *mut Flow) {
    if !h.is_null() {
        drop(Box::from_raw(h));
    }
}

/// `solid`: one value per cell (> 0.5 = obstacle). `st`, `sa`: four values for the
/// sides left, right, bottom, top: 0 wall, 1 inflow at speed a (m/s, into the
/// domain), 2 outflow, 3 moving wall at speed a (+x on bottom/top, +y on left/right),
/// 4 slip, 5 periodic (wraps round to the opposite side, which becomes periodic too).
/// `nu` kinematic viscosity m²/s. `keep` = 1 keeps velocities and time.
///
/// # Safety
/// Pointers must hold nx·ny and 4 values.
#[no_mangle]
pub unsafe extern "C" fn ws_flow_setup(h: *mut Flow, solid: *const f64, st: *const f64, sa: *const f64, nu: f64, keep: u32) {
    let f = &mut *h;
    let n = f.nx * f.ny;
    let s: Vec<bool> = sl(solid, n).iter().map(|&x| x > 0.5).collect();
    let (t, a) = (sl(st, 4), sl(sa, 4));
    let mut side = [Side::Wall; 4];
    for k in 0..4 {
        side[k] = match t[k] as u32 {
            1 => Side::Inflow(a[k]),
            2 => Side::Outflow,
            3 => Side::Moving(a[k]),
            4 => Side::Slip,
            5 => Side::Periodic,
            _ => Side::Wall,
        };
    }
    f.configure(s, side, if nu.is_finite() { nu } else { 1e-6 }, keep != 0);
}

/// Inflow profile per side (left, right, bottom, top): 1 = the developed parabola 6·U·s(1 − s)
/// (mean U, peak 1.5·U), 0 = uniform. Call before `ws_flow_setup`, which applies it.
///
/// # Safety
/// `h` must be a live flow handle.
#[no_mangle]
pub unsafe extern "C" fn ws_flow_profile(h: *mut Flow, left: u32, right: u32, bottom: u32, top: u32) {
    (*h).profile = [left != 0, right != 0, bottom != 0, top != 0];
}

/// Smooth obstacle outlines (cut-cell immersed boundary) instead of staircases: `phi` holds a
/// signed distance to the obstacles at the (nx+1)·(ny+1) cell corners (index j·(nx+1)+i,
/// negative inside); null = staircases. Call before `ws_flow_setup`, which applies it.
///
/// # Safety
/// `h` a live flow handle, `phi` null or (nx+1)·(ny+1) values.
#[no_mangle]
pub unsafe extern "C" fn ws_flow_outline(h: *mut Flow, phi: *const f64) {
    let f = &mut *h;
    let n = (f.nx + 1) * (f.ny + 1);
    f.set_outline(if phi.is_null() { vec![] } else { sl(phi, n).to_vec() });
}

/// Force on one obstacle from the volume integral (`Flow::outline_force`), per metre of depth and
/// per unit density, into `out[0..2]`: `phib` a signed distance to that body at the cell corners.
/// NaN when the body is too close to a side or another body for the integral's ring.
///
/// # Safety
/// `h` a live handle, `phib` (nx+1)·(ny+1) values, `out` 2 values.
#[no_mangle]
pub unsafe extern "C" fn ws_flow_outline_force(h: *mut Flow, phib: *const f64, out: *mut f64) {
    let f = &*h;
    let r = f.outline_force(sl(phib, (f.nx + 1) * (f.ny + 1)));
    std::slice::from_raw_parts_mut(out, 2).copy_from_slice(&r);
}

/// Uniform driving force per unit mass (m/s²) in +x and +y: the mean pressure drop along a
/// periodic direction, Δp/(ρL). 0, 0 = none.
///
/// # Safety
/// `h` must be a live flow handle.
#[no_mangle]
pub unsafe extern "C" fn ws_flow_force(h: *mut Flow, gx: f64, gy: f64) {
    (*h).force = [if gx.is_finite() { gx } else { 0.0 }, if gy.is_finite() { gy } else { 0.0 }];
}

/// Jump the temperature to its steady state for the current velocity field (no buoyancy:
/// the velocity must not depend on the temperature). Solid heat capacities don't matter.
/// Returns the number of outer (defect-correction) iterations, or −1 if it didn't converge
/// (the temperature is then left as it was, or as far as it got).
///
/// # Safety
/// `h` must be a live flow handle.
#[no_mangle]
pub unsafe extern "C" fn ws_flow_steady_temp(h: *mut Flow) -> f64 {
    let (outer, _, r) = (*h).steady_temperature();
    if r.is_finite() { outer as f64 } else { -1.0 }
}

/// Start the Taylor–Green vortices with amplitude `amp` (m/s) on the whole box (meant for an
/// empty box periodic both ways): u = A sin(2πx/W) cos(2πy/H), v = −A(H/W) cos(2πx/W) sin(2πy/H).
/// Resets the time.
///
/// # Safety
/// `h` must be a live flow handle.
#[no_mangle]
pub unsafe extern "C" fn ws_flow_taylor_green(h: *mut Flow, amp: f64) {
    (*h).taylor_green(amp);
}

/// Taylor–Green check at the current time: `what` 0 = max |velocity − exact| over all faces
/// divided by the exact amplitude now, 1 = that amplitude A·e^{−ν(a²+b²)t} (m/s).
///
/// # Safety
/// `h` must be a live flow handle.
#[no_mangle]
pub unsafe extern "C" fn ws_flow_tg_error(h: *mut Flow, amp: f64, what: u32) -> f64 {
    let (e, a) = (*h).taylor_green_error(amp);
    if what == 0 { e } else { a }
}

/// Heat carried by the flow. `on` 0/1; `alpha` thermal diffusivity (m²/s); `st`: four
/// side temperatures (inflow temperature or fixed wall temperature, NaN = insulated);
/// `body`: nx·ny values, the fixed temperature of obstacle cells; `t_init` starting fluid
/// temperature; `keep` = 1 keeps the current temperature field.
///
/// # Safety
/// Pointers must hold 4 and nx·ny values.
#[no_mangle]
pub unsafe extern "C" fn ws_flow_heat(h: *mut Flow, on: u32, alpha: f64, st: *const f64, body: *const f64, t_init: f64, keep: u32) {
    let f = &mut *h;
    let n = f.nx * f.ny;
    let s = sl(st, 4);
    f.set_heat(on != 0, alpha, [s[0], s[1], s[2], s[3]], sl(body, n), t_init, keep != 0);
}

/// Conjugate heat: per cell, an obstacle's conductivity / the fluid's (NaN = holds its
/// temperature), its ρc / the fluid's, and its heat source q'''/(ρc)_fluid (K/s).
/// Call after `ws_flow_heat`; null `kr` = every obstacle holds its temperature.
///
/// # Safety
/// Pointers must be null or hold nx·ny values.
#[no_mangle]
pub unsafe extern "C" fn ws_flow_conduction(h: *mut Flow, kr: *const f64, cr: *const f64, src: *const f64) {
    let f = &mut *h;
    if kr.is_null() || cr.is_null() || src.is_null() {
        return f.set_conduction(&[], &[], &[]);
    }
    let n = f.nx * f.ny;
    f.set_conduction(sl(kr, n), sl(cr, n), sl(src, n));
}

/// Buoyancy: gravity (m/s², along −y), thermal expansion β (1/K), reference temperature.
///
/// # Safety
/// `h` must be a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_flow_buoyancy(h: *mut Flow, gravity: f64, beta: f64, t_ref: f64) {
    (*h).set_buoyancy(gravity, beta, t_ref);
}

/// Diffusion scheme: 0 explicit, 1 implicit (time step set by the flow speed only; same
/// steady solutions), 2 automatic (implicit only where it at least doubles the step).
///
/// # Safety
/// `h` must be a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_flow_implicit(h: *mut Flow, mode: u32) {
    (*h).auto = mode == 2;
    (*h).implicit = mode == 1;
}

/// Heat into the fluid through fixed-temperature side s (0 left, 1 right, 2 bottom,
/// 3 top) per metre of depth and per unit conductivity (K); mean Nu = this / ΔT.
///
/// # Safety
/// `h` must be a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_flow_side_heat(h: *mut Flow, s: u32) -> f64 {
    if s < 4 {
        (*h).side_heat(s as usize)
    } else {
        f64::NAN
    }
}

/// Wall-normal temperature gradient into the fluid (K/m) on each face of side s (ny faces
/// for the left/right sides, nx for the bottom/top), NaN where no fixed temperature.
/// # Safety
/// `out` must hold ny (s < 2) or nx (s ≥ 2) f64.
#[no_mangle]
pub unsafe extern "C" fn ws_flow_side_grad(h: *mut Flow, s: u32, out: *mut f64) {
    if s < 4 {
        let g = (*h).side_grad(s as usize);
        std::slice::from_raw_parts_mut(out, g.len()).copy_from_slice(&g);
    }
}

/// Nusselt number on column i of a channel with fixed-temperature bottom and top walls
/// (hydraulic diameter dh).
///
/// # Safety
/// `h` must be a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_flow_nusselt(h: *mut Flow, i: u32, dh: f64) -> f64 {
    let f = &*h;
    if (i as usize) < f.nx && f.heat {
        f.wall_nusselt(i as usize, dh)
    } else {
        f64::NAN
    }
}

/// Advance to t_end (s) with at most max_steps steps: 1 reached, 2 budget used, 0 blew up.
///
/// # Safety
/// `h` must be a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_flow_advance(h: *mut Flow, t_end: f64, max_steps: u32) -> u32 {
    (*h).advance_to(t_end, max_steps)
}

/// 0 t, 1 last dt, 2 steps, 3 CG iterations, 4 pressure solves, 5 max |∇·u| (1/s),
/// 6 max |Δu/Δt| (m/s², steadiness), 7 max speed, 8 volume flux in, 9 flux out (m²/s),
/// 10 max |ΔT/Δt| (K/s); heat flows in K·m²/s (× ρc_p = W/m): 11 from bodies into the
/// fluid, 12 from walls, 13 carried in through inflows, 14 carried out through outflows.
///
/// # Safety
/// `h` must be a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_flow_get(h: *mut Flow, what: u32) -> f64 {
    let f = &*h;
    match what {
        0 => f.t,
        1 => f.dt,
        2 => f.steps as f64,
        3 => f.cg_iters as f64,
        4 => f.solves as f64,
        5 => f.max_div,
        6 => f.resid,
        7 => f.max_speed(),
        8 => f.side_flux().0,
        9 => f.side_flux().1,
        10 => f.tresid,
        11..=14 => f.heat_flows()[what as usize - 11],
        15 => f.implicit as u32 as f64,
        _ => f64::NAN,
    }
}

/// Force of the fluid on obstacles per metre of depth and per unit density (m³/s², × ρ for
/// N/m) into `out[0..2]` (x, y). `mask`: nx·ny values, > 0.5 = this cell counts (one body);
/// a null pointer counts every obstacle. Drag and lift: c = 2F/(U² D).
///
/// # Safety
/// `h` a live handle, `out` 2 values, `mask` null or nx·ny values.
#[no_mangle]
pub unsafe extern "C" fn ws_flow_body_force(h: *mut Flow, mask: *const f64, out: *mut f64) {
    let f = &*h;
    let m: Option<Vec<bool>> = (!mask.is_null()).then(|| sl(mask, f.nx * f.ny).iter().map(|&x| x > 0.5).collect());
    let r = f.body_force(m.as_deref());
    std::slice::from_raw_parts_mut(out, 2).copy_from_slice(&r);
}

/// Fields into `out`: 0 u, 1 v (cell centres), 2 kinematic pressure, 3 vorticity,
/// 4 speed (nx·ny values, NaN in obstacles); 5 u faces ((nx+1)·ny); 6 v faces (nx·(ny+1));
/// 7 temperature (nx·ny, obstacles hold their surface temperature; NaN when heat is off).
///
/// # Safety
/// `out` must hold enough values.
#[no_mangle]
pub unsafe extern "C" fn ws_flow_field(h: *mut Flow, what: u32, out: *mut f64) {
    let f = &*h;
    match what {
        5 => std::slice::from_raw_parts_mut(out, f.u.len()).copy_from_slice(&f.u),
        6 => std::slice::from_raw_parts_mut(out, f.v.len()).copy_from_slice(&f.v),
        7 => f.field(5, std::slice::from_raw_parts_mut(out, f.nx * f.ny)),
        _ => f.field(what, std::slice::from_raw_parts_mut(out, f.nx * f.ny)),
    }
}

/// Ghia et al. Re = 100 cavity data: which 0 = u(y) on the vertical centreline,
/// 1 = v(x) on the horizontal one; col 0 position, 1 value. NaN past the end.
#[no_mangle]
pub extern "C" fn ws_ghia(which: u32, k: u32, col: u32) -> f64 {
    let t = if which == 0 { &fluid::GHIA_RE100_U } else { &fluid::GHIA_RE100_V };
    t.get(k as usize).map(|r| if col == 0 { r.0 } else { r.1 }).unwrap_or(f64::NAN)
}

/// Reference Strouhal number of the laminar cylinder wake at Reynolds number `re`.
#[no_mangle]
pub extern "C" fn ws_strouhal(re: f64) -> f64 {
    fluid::strouhal_cylinder(re)
}

// ---------------------------------------------------------------------------
// Electrostatics (static). One call solves; the result lives behind a handle.
// ---------------------------------------------------------------------------

use crate::electro::{self, Electro, ElectroResult};

/// Solve −∇·(ε₀ε_r∇φ) = ρ. Per-cell arrays (n = nx·ny): `er` relative permittivity, `rho` free
/// charge density (C/m³), `cv` conductor potential (V; NaN = not a conductor), `cid` conductor
/// number (≥ 0, for its charge). `wall`: null, or 4n values, the fraction of the distance from a
/// free cell's centre to its neighbour's at which a conductor's true outline crosses (faces −x, +x,
/// −y, +y; NaN = the shared face). `st`, `sa`: the four box sides (left, right, bottom, top):
/// 0 insulating, 1 fixed potential a (V), 2 surface charge a (C/m²). `rz` 1: the box is a half-plane
/// through a body of revolution about its left side (x = r, y = z); charges and energy are then totals (C, J).
///
/// # Safety
/// Pointers must reference arrays of the sizes above.
#[no_mangle]
pub unsafe extern "C" fn ws_es_solve(nx: u32, ny: u32, dx: f64, dy: f64, er: *const f64, rho: *const f64, cv: *const f64, cid: *const f64, wall: *const f64, st: *const f64, sa: *const f64, rz: u32) -> *mut ElectroResult {
    ws_es_solve_f(nx, ny, dx, dy, er, rho, cv, cid, wall, st, sa, rz, std::ptr::null(), 0)
}

/// As `ws_es_solve`, with floating conductors: `fq` holds `nf` values, one per conductor number
/// (0..nf): NaN = held at its potential in `cv`, a number = the conductor floats with that charge
/// (C/m, or C in round mode) and its potential is found (`ws_es_potential`). `fq` may be null.
///
/// # Safety
/// As `ws_es_solve`; `fq` null or `nf` values.
#[no_mangle]
pub unsafe extern "C" fn ws_es_solve_f(nx: u32, ny: u32, dx: f64, dy: f64, er: *const f64, rho: *const f64, cv: *const f64, cid: *const f64, wall: *const f64, st: *const f64, sa: *const f64, rz: u32, fq: *const f64, nf: u32) -> *mut ElectroResult {
    let (nx, ny) = (nx as usize, ny as usize);
    let n = nx * ny;
    let mut es = if rz == 1 { Electro::axisymmetric(nx, ny, dx, dy) } else { Electro::new(nx, ny, dx, dy) };
    let (er, rho, cv, cid) = (sl(er, n), sl(rho, n), sl(cv, n), sl(cid, n));
    for c in 0..n {
        if cv[c].is_finite() {
            es.set_conductor(c, cid[c].max(0.0) as i32, cv[c]);
        } else {
            es.set_dielectric(c, if er[c].is_finite() { er[c] } else { 1.0 }, if rho[c].is_finite() { rho[c] } else { 0.0 });
        }
    }
    if !wall.is_null() {
        es.p.wall = sl(wall, 4 * n).to_vec();
    }
    let (t, a) = (sl(st, 4), sl(sa, 4));
    for k in 0..4 {
        es.p.side[k] = electro::side_of(t[k] as u32, if a[k].is_finite() { a[k] } else { 0.0 });
    }
    if !fq.is_null() {
        for (k, &q) in sl(fq, nf as usize).iter().enumerate() {
            if q.is_finite() {
                es.set_floating(k as i32, q);
            }
        }
    }
    Box::into_raw(Box::new(es.solve()))
}

/// # Safety
/// `h` must come from `ws_es_solve` and not be used afterwards.
#[no_mangle]
pub unsafe extern "C" fn ws_es_free(h: *mut ElectroResult) {
    if !h.is_null() {
        drop(Box::from_raw(h));
    }
}

/// Per-cell field into `out` (nx·ny values): 0 potential φ (V; conductors hold theirs), 1 Ex, 2 Ey,
/// 3 |E| (V/m), 4 Dx, 5 Dy (C/m²); E and D are NaN in conductors.
///
/// # Safety
/// `h` a live handle, `out` nx·ny values.
#[no_mangle]
pub unsafe extern "C" fn ws_es_field(h: *mut ElectroResult, what: u32, out: *mut f64) {
    let r = &*h;
    let o = std::slice::from_raw_parts_mut(out, r.sol.u.len());
    for (c, v) in o.iter_mut().enumerate() {
        let (e, d) = (r.e[c], r.d[c]);
        *v = match what {
            0 => r.sol.u[c],
            1 => e[0],
            2 => e[1],
            3 => e[0].hypot(e[1]),
            4 => d[0],
            5 => d[1],
            _ => f64::NAN,
        };
    }
}

/// 0 ok (1/0), 1 CG iterations, 2 relative residual, 3 field energy ½∫ε|E|² (J/m), 4 charge balance
/// mismatch (conductors + sides + free charge, relative), 5 unknowns, 6 anchored (1 = some potential
/// is fixed), 7 free charge in the dielectrics (C/m), 8..11 charge on the sides left, right, bottom,
/// top (C/m), 12 number of conductors.
///
/// # Safety
/// `h` a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_es_get(h: *mut ElectroResult, what: u32) -> f64 {
    let r = &*h;
    match what {
        0 => r.sol.ok as u32 as f64,
        1 => r.sol.iters as f64,
        2 => r.sol.res,
        3 => r.sol.energy,
        4 => r.sol.balance(),
        5 => r.sol.unknowns as f64,
        6 => r.sol.anchored as u32 as f64,
        7 => r.sol.source,
        8..=11 => r.side_charge(what as usize - 8),
        12 => r.sol.group_out.len() as f64,
        _ => f64::NAN,
    }
}

/// Charge on conductor k per metre of depth (C/m): the electric flux leaving it.
///
/// # Safety
/// `h` a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_es_charge(h: *mut ElectroResult, k: u32) -> f64 {
    (*h).charge(k as usize)
}

/// Potential of conductor k (V): the one it is held at, or the one found when it floats.
///
/// # Safety
/// `h` a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_es_potential(h: *mut ElectroResult, k: u32) -> f64 {
    (*h).potential(k as usize)
}

/// Vacuum permittivity ε₀ (F/m), so the page uses the same constant as the solver.
#[no_mangle]
pub extern "C" fn ws_eps0() -> f64 {
    electro::EPS0
}

// ---------------------------------------------------------------------------
// Magnetostatics (static, 2D: A_z). One call solves; the result lives behind a handle.
// ---------------------------------------------------------------------------

use crate::magneto::{self, Magneto, MagnetoResult};

/// Solve −∇·(ν∇A) = J + ∇×(νB_r), ν = 1/(μ₀μ_r). Per-cell arrays (n = nx·ny): `mur` relative permeability,
/// `jz` current density along z (A/m², + = out of the page), `brx`, `bry` remanent flux density of a permanent
/// magnet (T; 0 elsewhere). `st`, `sa`: the four box sides (left, right, bottom, top): 0 the field crosses at
/// right angles (∂A/∂n = 0), 1 A fixed at a (Wb/m: the field runs along the side), 2 tangential H = a (A/m).
/// `rz` 1: round the left side as the axis (x = r, y = z): `jz` is then J_φ (+ = into the page), `brx`, `bry`
/// are B_r, B_z, the left side is the axis (its condition is ignored), and the potential is the flux 2πψ (Wb).
///
/// # Safety
/// Pointers must reference arrays of the sizes above.
#[no_mangle]
pub unsafe extern "C" fn ws_mg_solve(nx: u32, ny: u32, dx: f64, dy: f64, mur: *const f64, jz: *const f64, brx: *const f64, bry: *const f64, st: *const f64, sa: *const f64, rz: u32) -> *mut MagnetoResult {
    let (nx, ny) = (nx as usize, ny as usize);
    let n = nx * ny;
    let mut m = if rz == 1 { Magneto::axisymmetric(nx, ny, dx, dy) } else { Magneto::new(nx, ny, dx, dy) };
    let (mur, jz, brx, bry) = (sl(mur, n), sl(jz, n), sl(brx, n), sl(bry, n));
    for c in 0..n {
        m.set(c, mur[c], jz[c], [brx[c], bry[c]]);
    }
    let (t, a) = (sl(st, 4), sl(sa, 4));
    for k in 0..4 {
        m.p.side[k] = magneto::side_of(t[k] as u32, if a[k].is_finite() { a[k] } else { 0.0 });
    }
    Box::into_raw(Box::new(m.solve()))
}

/// # Safety
/// `h` must come from `ws_mg_solve` and not be used afterwards.
#[no_mangle]
pub unsafe extern "C" fn ws_mg_free(h: *mut MagnetoResult) {
    if !h.is_null() {
        drop(Box::from_raw(h));
    }
}

/// Per-cell field into `out` (nx·ny values): 0 vector potential A_z (Wb/m; its contours are field lines),
/// 1 Bx, 2 By, 3 |B| (T), 4 Hx, 5 Hy, 6 |H| (A/m), 7 the magnets' equivalent current density (A/m²).
///
/// # Safety
/// `h` a live handle, `out` nx·ny values.
#[no_mangle]
pub unsafe extern "C" fn ws_mg_field(h: *mut MagnetoResult, what: u32, out: *mut f64) {
    let r = &*h;
    let o = std::slice::from_raw_parts_mut(out, r.sol.u.len());
    for (c, v) in o.iter_mut().enumerate() {
        let (b, hh) = (r.b[c], r.h[c]);
        *v = match what {
            0 => r.potential(c),
            1 => b[0],
            2 => b[1],
            3 => b[0].hypot(b[1]),
            4 => hh[0],
            5 => hh[1],
            6 => hh[0].hypot(hh[1]),
            7 => r.jm[c],
            _ => f64::NAN,
        };
    }
}

/// 0 ok (1/0), 1 CG iterations, 2 relative residual, 3 energy ½∫ν|∇A|² (J/m), 4 Ampère balance round the box
/// (relative), 5 unknowns, 6 anchored (1 = some side fixes A), 7 net current through the box (A), 8..11 the
/// current carried by each side, left, right, bottom, top (A per metre of depth: ∫H_t along it).
///
/// # Safety
/// `h` a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_mg_get(h: *mut MagnetoResult, what: u32) -> f64 {
    let r = &*h;
    match what {
        0 => r.sol.ok as u32 as f64,
        1 => r.sol.iters as f64,
        2 => r.sol.res,
        3 => r.energy,
        4 => r.balance,
        5 => r.sol.unknowns as f64,
        6 => r.sol.anchored as u32 as f64,
        7 => r.current,
        8..=11 => r.sol.side_out[what as usize - 8],
        _ => f64::NAN,
    }
}

/// Vacuum permeability μ₀ (H/m), so the page uses the same constant as the solver.
#[no_mangle]
pub extern "C" fn ws_mu0() -> f64 {
    magneto::MU0
}

// ---------------------------------------------------------------------------
// Groundwater (steady, or transient from the unpumped steady state). One call solves; the result lives
// behind a handle.
// ---------------------------------------------------------------------------

use crate::groundwater::{self, Aquifer, GwResult, Transient, Well};

pub struct GwOut {
    aq: Aquifer,
    /// steady head with the wells pumping
    on: GwResult,
    /// steady head with the wells off (the start of a transient run)
    off: Option<GwResult>,
    tr: Option<Transient>,
    /// discharge per metre at each output time (computed on demand)
    tq: Vec<Option<Vec<[f64; 2]>>>,
}

/// Solve groundwater flow. Per-cell arrays (n = nx·ny): `tr` transmissivity T = K·b (m²/s; ≤ 0 = a
/// barrier), `st` storativity S, `rch` recharge (m/s), `hv` fixed head (m; NaN = aquifer), `hid` which
/// fixed-head body (≥ 0, for its flow). `wall`: null or 4n Shortley–Weller fractions to fixed-head
/// outlines (as `ws_es_solve`). `bt`, `ba`: the four sides (left, right, bottom, top): 0 no flow, 1 fixed
/// head a (m), 2 inflow a per metre of side (m²/s). `wells`: 3 values per well (cell, Q m³/s taken out,
/// bore radius m). `nt` output times `times` (s): 0 = steady only; otherwise also the transient run from
/// the unpumped steady state (level at 0 m when nothing fixes it), `sub` steps per output interval.
///
/// # Safety
/// Pointers must reference arrays of the sizes above (`times` may be null when nt = 0).
#[no_mangle]
pub unsafe extern "C" fn ws_gw_solve(nx: u32, ny: u32, dx: f64, dy: f64, tr: *const f64, st: *const f64, rch: *const f64, hv: *const f64, hid: *const f64, wall: *const f64, bt: *const f64, ba: *const f64, nw: u32, wells: *const f64, nt: u32, times: *const f64, sub: u32) -> *mut GwOut {
    let (nx, ny) = (nx as usize, ny as usize);
    let n = nx * ny;
    let mut aq = Aquifer::new(nx, ny, dx, dy);
    let (tr, st, rch, hv, hid) = (sl(tr, n), sl(st, n), sl(rch, n), sl(hv, n), sl(hid, n));
    let fin = |v: f64, d: f64| if v.is_finite() { v } else { d };
    for c in 0..n {
        if hv[c].is_finite() {
            aq.set_fixed(c, hid[c].max(0.0) as i32, hv[c]);
        } else {
            aq.set_zone(c, fin(tr[c], 0.0), fin(st[c], 0.0), fin(rch[c], 0.0));
        }
    }
    if !wall.is_null() {
        aq.p.wall = sl(wall, 4 * n).to_vec();
    }
    let (t, a) = (sl(bt, 4), sl(ba, 4));
    for k in 0..4 {
        aq.p.side[k] = groundwater::side_of(t[k] as u32, fin(a[k], 0.0));
    }
    let w = if nw > 0 { sl(wells, 3 * nw as usize) } else { &[] };
    for k in 0..nw as usize {
        let c = w[3 * k];
        if c.is_finite() && c >= 0.0 && (c as usize) < n {
            aq.wells.push(Well { cell: c as usize, q: fin(w[3 * k + 1], 0.0), rw: fin(w[3 * k + 2], 0.1) });
        }
    }
    let on = aq.steady(true);
    // the unpumped steady state: the reference for drawdowns, and where a pumping test starts (an aquifer with no
    // fixed head anywhere has none: it starts level at 0 m)
    let off = if nt > 0 || !aq.wells.is_empty() { Some(aq.steady(false)) } else { None };
    let trn = if nt > 0 {
        let h0: Vec<f64> = match &off {
            Some(o) if o.sol.ok => o.sol.u.clone(),
            _ => (0..n).map(|c| if aq.p.held[c].is_finite() { aq.p.held[c] } else if aq.p.a[c] > 0.0 { 0.0 } else { f64::NAN }).collect(),
        };
        Some(aq.transient(&h0, sl(times, nt as usize), sub.max(1) as usize))
    } else {
        None
    };
    let k = trn.as_ref().map(|t| t.times.len()).unwrap_or(0);
    Box::into_raw(Box::new(GwOut { aq, on, off, tr: trn, tq: vec![None; k] }))
}

/// # Safety
/// `h` must come from `ws_gw_solve` and not be used afterwards.
#[no_mangle]
pub unsafe extern "C" fn ws_gw_free(h: *mut GwOut) {
    if !h.is_null() {
        drop(Box::from_raw(h));
    }
}

/// Per-cell field into `out` (nx·ny values): 0 steady head with pumping (m), 1 and 2 its discharge per
/// metre qx, qy (m²/s; NaN outside the aquifer), 3 steady head without pumping (= 0 when there are no
/// wells), 4 head at output time k,
/// 5 and 6 the discharge per metre at output time k.
///
/// # Safety
/// `h` a live handle, `out` nx·ny values.
#[no_mangle]
pub unsafe extern "C" fn ws_gw_field(h: *mut GwOut, what: u32, k: u32, out: *mut f64) {
    let r = &mut *h;
    let n = r.on.sol.u.len();
    let o = std::slice::from_raw_parts_mut(out, n);
    let k = k as usize;
    if (what == 5 || what == 6) && r.tr.as_ref().map(|t| k < t.heads.len()).unwrap_or(false) && r.tq[k].is_none() {
        r.tq[k] = Some(r.aq.p.flux_density_of(&r.tr.as_ref().unwrap().heads[k]));
    }
    for (c, v) in o.iter_mut().enumerate() {
        *v = match what {
            0 => r.on.sol.u[c],
            1 => r.on.q[c][0],
            2 => r.on.q[c][1],
            3 => r.off.as_ref().map(|s| s.sol.u[c]).unwrap_or(r.on.sol.u[c]),
            4 => r.tr.as_ref().and_then(|t| t.heads.get(k)).map(|hh| hh[c]).unwrap_or(f64::NAN),
            5 | 6 => r.tq.get(k).and_then(|q| q.as_ref()).map(|q| q[c][(what - 5) as usize]).unwrap_or(f64::NAN),
            _ => f64::NAN,
        };
    }
}

/// Steady solve (pumping): 0 ok, 1 CG iterations, 2 residual, 3 water-balance mismatch (relative), 4
/// unknowns, 5 anchored, 6 total recharge (m³/s), 7 pumped by live wells (m³/s), 8..11 inflow through
/// the sides left, right, bottom, top (m³/s), 12 number of fixed-head bodies. Transient: 13 ok, 14
/// steps, 15 worst balance mismatch, 16 output times, 17 CG iterations; 18 the unpumped steady state ok.
///
/// # Safety
/// `h` a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_gw_get(h: *mut GwOut, what: u32) -> f64 {
    let r = &*h;
    let s = &r.on.sol;
    let t = r.tr.as_ref();
    let b = |v: bool| v as u32 as f64;
    match what {
        0 => b(s.ok),
        1 => s.iters as f64,
        2 => s.res,
        3 => s.balance(),
        4 => s.unknowns as f64,
        5 => b(s.anchored),
        6 => s.source + r.aq.pumped(),
        7 => r.aq.pumped(),
        8..=11 => s.side_out[what as usize - 8],
        12 => s.group_out.len() as f64,
        13 => t.map(|t| b(t.ok)).unwrap_or(0.0),
        14 => t.map(|t| t.steps as f64).unwrap_or(0.0),
        15 => t.map(|t| t.balance).unwrap_or(f64::NAN),
        16 => t.map(|t| t.times.len() as f64).unwrap_or(0.0),
        17 => t.map(|t| t.iters as f64).unwrap_or(0.0),
        18 => r.off.as_ref().map(|o| b(o.sol.ok)).unwrap_or(0.0),
        _ => f64::NAN,
    }
}

/// Flow out of fixed-head body k into the aquifer (m³/s) in the steady pumped state.
///
/// # Safety
/// `h` a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_gw_fixed(h: *mut GwOut, k: u32) -> f64 {
    (*h).on.fixed_out(k as usize)
}

/// Well w: 0 head of its cell, 1 head in the bore (Peaceman), steady with pumping; 2, 3 the same at
/// output time k.
///
/// # Safety
/// `h` a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_gw_well(h: *mut GwOut, w: u32, what: u32, k: u32) -> f64 {
    let r = &*h;
    let pick = |p: Option<&(f64, f64)>, b: bool| p.map(|v| if b { v.1 } else { v.0 }).unwrap_or(f64::NAN);
    match what {
        0 | 1 => pick(r.on.wells.get(w as usize), what == 1),
        2 | 3 => pick(r.tr.as_ref().and_then(|t| t.wells.get(k as usize)).and_then(|v| v.get(w as usize)), what == 3),
        _ => f64::NAN,
    }
}

/// At output time k: 0 the time (s), 1 water released from storage (m³/s), 2..5 inflow through the sides,
/// 6 + g outflow of fixed-head body g (m³/s).
///
/// # Safety
/// `h` a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_gw_tget(h: *mut GwOut, k: u32, what: u32) -> f64 {
    let Some(t) = (*h).tr.as_ref() else { return f64::NAN };
    let k = k as usize;
    if k >= t.times.len() {
        return f64::NAN;
    }
    match what {
        0 => t.times[k],
        1 => t.stored[k],
        2..=5 => t.side_out[k][what as usize - 2],
        g => t.group_out[k].get(g as usize - 6).copied().unwrap_or(f64::NAN),
    }
}

/// The Theis well function W(u) = E₁(u), so the page checks against the same numbers.
#[no_mangle]
pub extern "C" fn ws_theis_w(u: f64) -> f64 {
    groundwater::well_function(u)
}

/// Peaceman's equivalent well-block radius for cells dx × dy (m).
#[no_mangle]
pub extern "C" fn ws_peaceman(dx: f64, dy: f64) -> f64 {
    groundwater::peaceman_radius(dx, dy)
}

// ---------------------------------------------------------------------------
// Live simulation API used by the web page.
// ---------------------------------------------------------------------------

use crate::grid::{Bc, Grid};
use crate::integrate::Solver;

pub struct Sim {
    grid: Grid,
    solver: Option<Solver>,
}

/// New simulation on an nx×ny grid with cell size dx×dy (m). Returns a handle.
#[no_mangle]
pub extern "C" fn ws_sim_new(nx: u32, ny: u32, dx: f64, dy: f64) -> *mut Sim {
    Box::into_raw(Box::new(Sim { grid: Grid::new(nx as usize, ny as usize, dx, dy), solver: None }))
}

/// # Safety
/// `sim` must come from `ws_sim_new` and not be used afterwards.
#[no_mangle]
pub unsafe extern "C" fn ws_sim_free(sim: *mut Sim) {
    if !sim.is_null() {
        drop(Box::from_raw(sim));
    }
}

unsafe fn sl<'a>(p: *const f64, n: usize) -> &'a [f64] {
    std::slice::from_raw_parts(p, n)
}

/// Configure cells and boundary conditions. Arrays have one value per cell
/// (`inside` 0/1, `k` W/mK, `rhoc` J/m³K, `source` W/m³, `t0` initial °C) or four per
/// cell for the faces -x,+x,-y,+y (`bct` 0 insulated, 1 fixed T=a, 2 flux q=a W/m²,
/// 3 convection h=a, T∞=b, 4 radiation ε=a to surroundings at b °C plus convection
/// h=c (`bcc`, may be null = 0)). With `keep` = 1 and an unchanged cell mask the current
/// temperatures and time are kept (live edits); otherwise the state restarts from `t0`.
/// Returns the number of body cells.
///
/// # Safety
/// All pointers must point to arrays of the sizes above.
#[no_mangle]
pub unsafe extern "C" fn ws_sim_setup(
    sim: *mut Sim,
    inside: *const f64,
    k: *const f64,
    rhoc: *const f64,
    source: *const f64,
    t0: *const f64,
    bct: *const f64,
    bca: *const f64,
    bcb: *const f64,
    bcc: *const f64,
    keep: u32,
) -> u32 {
    let s = &mut *sim;
    let n = s.grid.nx * s.grid.ny;
    let old_mask = s.grid.inside.clone();
    let g = &mut s.grid;
    let (ins, kk, rc, src) = (sl(inside, n), sl(k, n), sl(rhoc, n), sl(source, n));
    let (bt, ba, bb) = (sl(bct, 4 * n), sl(bca, 4 * n), sl(bcb, 4 * n));
    let bc3 = if bcc.is_null() { vec![0.0; 4 * n] } else { sl(bcc, 4 * n).to_vec() };
    for c in 0..n {
        g.inside[c] = ins[c] > 0.5;
        g.k[c] = kk[c].max(1e-12);
        g.rhoc[c] = rc[c].max(1e-12);
        g.source[c] = src[c];
        for d in 0..4 {
            let i = 4 * c + d;
            g.bc[c][d] = match bt[i] as i32 {
                1 => Bc::Fixed(ba[i]),
                2 => Bc::Flux(ba[i]),
                3 => Bc::Convection { h: ba[i], tinf: bb[i] },
                4 => Bc::Radiation { eps: ba[i], tsur: bb[i], h: bc3[i] },
                _ => Bc::Insulated,
            };
        }
    }
    let sys = s.grid.assemble();
    let nb = sys.n;
    let same = old_mask == s.grid.inside;
    match (&mut s.solver, keep == 1 && same) {
        (Some(solver), true) => solver.set_system(sys),
        _ => {
            let y0 = sys.gather(sl(t0, n));
            let mut solver = Solver::new(sys, y0, Method::Sdirk3);
            solver.atol = 1e-3;
            solver.lin_rtol = 1e-10;
            s.solver = Some(solver);
        }
    }
    nb as u32
}

/// Conductivity slope per cell, β (1/K), for the next `ws_sim_setup`: k(T) = k·(1 + β(T − 26.85 °C)),
/// k given at 300 K. A null pointer sets every β to 0 (constant k).
///
/// # Safety
/// `sim` must be a live handle; `kt` null or nx*ny f64.
#[no_mangle]
pub unsafe extern "C" fn ws_sim_set_kt(sim: *mut Sim, kt: *const f64) {
    let g = &mut (*sim).grid;
    let n = g.nx * g.ny;
    if kt.is_null() {
        g.kt.iter_mut().for_each(|v| *v = 0.0);
    } else {
        g.kt.copy_from_slice(sl(kt, n));
    }
}

/// # Safety
/// `sim` must be a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_sim_set_tol(sim: *mut Sim, atol: f64, method: u32) {
    if let Some(s) = (*sim).solver.as_mut() {
        s.atol = atol;
        s.method = Method::from_id(method);
    }
}

/// Advance to time `t_end` (s) with at most `max_steps` step attempts.
/// Returns 1 reached, 2 budget used up, 0 failure.
///
/// # Safety
/// `sim` must be a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_sim_advance(sim: *mut Sim, t_end: f64, max_steps: u32) -> u32 {
    match (*sim).solver.as_mut() {
        Some(s) => s.advance_until(t_end, max_steps as usize),
        None => 0,
    }
}

/// Jump to steady state. Returns CG iterations.
///
/// # Safety
/// `sim` must be a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_sim_steady(sim: *mut Sim) -> u32 {
    match (*sim).solver.as_mut() {
        Some(s) => s.to_steady() as u32,
        None => 0,
    }
}

/// Write the temperature field (one value per grid cell, NaN outside the body).
///
/// # Safety
/// `out` must hold nx*ny f64.
#[no_mangle]
pub unsafe extern "C" fn ws_sim_field(sim: *mut Sim, out: *mut f64) {
    let s = &*sim;
    let n = s.grid.nx * s.grid.ny;
    let o = std::slice::from_raw_parts_mut(out, n);
    o.iter_mut().for_each(|v| *v = f64::NAN);
    if let Some(sv) = &s.solver {
        for (u, &c) in sv.sys.cells.iter().enumerate() {
            o[c] = sv.y[u];
        }
    }
}

/// Scalars: 0 t, 1 step size h, 2 steps, 3 rejected, 4 CG iterations, 5 linear solves,
/// 6 stored heat ΣCT (J/m), 7 integrated inflow (J/m), 8 inflow rate now (W/m),
/// 9 factorisations.
///
/// # Safety
/// `sim` must be a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_sim_get(sim: *mut Sim, what: u32) -> f64 {
    let Some(s) = (*sim).solver.as_ref() else { return f64::NAN };
    match what {
        0 => s.t,
        1 => s.h,
        2 => s.stats.steps as f64,
        3 => s.stats.rejected as f64,
        4 => s.stats.cg_iters as f64,
        5 => s.stats.solves as f64,
        6 => s.energy(),
        7 => s.heat_in,
        8 => s.net_inflow(&s.y),
        9 => s.stats.factorizations as f64,
        _ => f64::NAN,
    }
}

// ---------------------------------------------------------------------------
// Circuits. The page writes a SPICE netlist (UTF-8 bytes in an ws_alloc buffer); one call parses it and
// runs its analyses; the result lives behind a handle.
// ---------------------------------------------------------------------------

use crate::circuit::{self, RunOut};

pub struct CktOut {
    r: RunOut,
    names: Vec<String>,
}

/// Parse and run a netlist of `len` bytes. `method` 0 trapezoidal, 1 backward Euler; `hscale` multiplies
/// the time step (1 = as written; ½ and ¼ for the step-error estimate).
///
/// # Safety
/// `text` must point to `len` readable bytes.
#[no_mangle]
pub unsafe extern "C" fn ws_ckt_run(text: *const u8, len: u32, method: u32, hscale: f64) -> *mut CktOut {
    let bytes = std::slice::from_raw_parts(text, len as usize);
    let s = String::from_utf8_lossy(bytes);
    let opt = circuit::RunOptions { method: if method == 1 { circuit::Method::Be } else { circuit::Method::Trap }, hscale: if hscale > 0.0 { hscale } else { 1.0 } };
    let r = circuit::run_text(&s, &opt);
    let names = r.circuit.as_ref().map(|c| c.signal_names()).unwrap_or_default();
    Box::into_raw(Box::new(CktOut { r, names }))
}

/// # Safety
/// `h` must come from `ws_ckt_run` and not be used afterwards.
#[no_mangle]
pub unsafe extern "C" fn ws_ckt_free(h: *mut CktOut) {
    if !h.is_null() {
        drop(Box::from_raw(h));
    }
}

/// 0 ok (no error), 1 signals, 2 transient points, 3 AC points, 4 has an operating point, 5 Newton
/// iterations of the operating point, 6 transient steps, 7 halved steps, 8 nodes (with ground),
/// 9 elements, 10 warnings, 11 Newton iterations of the transient, 12 transient step h (s).
///
/// # Safety
/// `h` a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_ckt_get(h: *mut CktOut, what: u32) -> f64 {
    let o = &*h;
    let r = &o.r;
    let tr = r.tran.as_ref();
    let c = r.circuit.as_ref();
    match what {
        0 => r.error.is_none() as u32 as f64,
        1 => o.names.len() as f64,
        2 => tr.map(|t| t.t.len() as f64).unwrap_or(0.0),
        3 => r.ac.as_ref().map(|a| a.f.len() as f64).unwrap_or(0.0),
        4 => r.op.is_some() as u32 as f64,
        5 => r.op_iters as f64,
        6 => tr.map(|t| t.steps as f64).unwrap_or(0.0),
        7 => tr.map(|t| t.halved as f64).unwrap_or(0.0),
        8 => c.map(|c| c.nodes.len() as f64).unwrap_or(0.0),
        9 => c.map(|c| c.elems.len() as f64).unwrap_or(0.0),
        10 => r.warnings.len() as f64,
        11 => tr.map(|t| t.newton as f64).unwrap_or(0.0),
        12 => tr.map(|t| t.h).unwrap_or(f64::NAN),
        _ => f64::NAN,
    }
}

/// Text into `out` (at most `cap` bytes); returns its full length in bytes. `what`: 0 the error,
/// 1 signal name k, 2 warning k, 3 the title, 4 node name k, 5 element name k.
///
/// # Safety
/// `h` a live handle, `out` `cap` writable bytes.
#[no_mangle]
pub unsafe extern "C" fn ws_ckt_text(h: *mut CktOut, what: u32, k: u32, out: *mut u8, cap: u32) -> u32 {
    let o = &*h;
    let k = k as usize;
    let c = o.r.circuit.as_ref();
    let s: String = match what {
        0 => o.r.error.clone().unwrap_or_default(),
        1 => o.names.get(k).cloned().unwrap_or_default(),
        2 => o.r.warnings.get(k).cloned().unwrap_or_default(),
        3 => o.r.title.clone(),
        4 => c.and_then(|c| c.nodes.get(k).cloned()).unwrap_or_default(),
        5 => c.and_then(|c| c.elems.get(k).map(|e| e.name.clone())).unwrap_or_default(),
        _ => String::new(),
    };
    let b = s.as_bytes();
    let n = b.len().min(cap as usize);
    std::ptr::copy_nonoverlapping(b.as_ptr(), out, n);
    b.len() as u32
}

/// Operating-point value of signal `sig` (NaN if none).
///
/// # Safety
/// `h` a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_ckt_op(h: *mut CktOut, sig: u32) -> f64 {
    (*h).r.op.as_ref().and_then(|y| y.get(sig as usize).copied()).unwrap_or(f64::NAN)
}

/// Transient output times into `out` (ws_ckt_get 2 values).
///
/// # Safety
/// `h` a live handle, `out` large enough.
#[no_mangle]
pub unsafe extern "C" fn ws_ckt_times(h: *mut CktOut, out: *mut f64) {
    if let Some(t) = (*h).r.tran.as_ref() {
        std::ptr::copy_nonoverlapping(t.t.as_ptr(), out, t.t.len());
    }
}

/// Signal `sig` over the transient into `out`.
///
/// # Safety
/// `h` a live handle, `out` large enough.
#[no_mangle]
pub unsafe extern "C" fn ws_ckt_tran(h: *mut CktOut, sig: u32, out: *mut f64) {
    if let Some(t) = (*h).r.tran.as_ref() {
        let o = std::slice::from_raw_parts_mut(out, t.t.len());
        for (k, y) in t.y.iter().enumerate() {
            o[k] = y.get(sig as usize).copied().unwrap_or(f64::NAN);
        }
    }
}

/// AC frequencies into `out` (ws_ckt_get 3 values).
///
/// # Safety
/// `h` a live handle, `out` large enough.
#[no_mangle]
pub unsafe extern "C" fn ws_ckt_freqs(h: *mut CktOut, out: *mut f64) {
    if let Some(a) = (*h).r.ac.as_ref() {
        std::ptr::copy_nonoverlapping(a.f.as_ptr(), out, a.f.len());
    }
}

/// Signal `sig` over the AC sweep: `part` 0 real, 1 imaginary, 2 magnitude, 3 phase (degrees).
///
/// # Safety
/// `h` a live handle, `out` large enough.
#[no_mangle]
pub unsafe extern "C" fn ws_ckt_ac(h: *mut CktOut, sig: u32, part: u32, out: *mut f64) {
    if let Some(a) = (*h).r.ac.as_ref() {
        let o = std::slice::from_raw_parts_mut(out, a.f.len());
        let s = sig as usize;
        for k in 0..a.f.len() {
            let (re, im) = (a.re[k].get(s).copied().unwrap_or(f64::NAN), a.im[k].get(s).copied().unwrap_or(f64::NAN));
            o[k] = match part {
                0 => re,
                1 => im,
                2 => re.hypot(im),
                _ => im.atan2(re).to_degrees(),
            };
        }
    }
}

/// Element k: 0 kind (R 0, C 1, L 2, V 3, I 4, D 5, S 6), 1 and 2 its node indices, 3 its value (Ω, F, H,
/// the source's DC value, a diode's Is, a switch's Ron), 4 internal (1 = added by the solver).
///
/// # Safety
/// `h` a live handle.
#[no_mangle]
pub unsafe extern "C" fn ws_ckt_elem(h: *mut CktOut, k: u32, what: u32) -> f64 {
    use crate::netlist::Kind;
    let Some(e) = (*h).r.circuit.as_ref().and_then(|c| c.elems.get(k as usize)) else { return f64::NAN };
    match what {
        0 => match e.kind() {
            Kind::R => 0.0,
            Kind::C => 1.0,
            Kind::L => 2.0,
            Kind::V => 3.0,
            Kind::I => 4.0,
            Kind::D => 5.0,
            Kind::S => 6.0,
        },
        1 => e.a as f64,
        2 => e.b as f64,
        3 => e.value(),
        4 => e.internal as u32 as f64,
        _ => f64::NAN,
    }
}

/// Exact answers, so the page checks against the same numbers as the tests: 0 RC step v(V, R, C, v0, t);
/// 1 source-free series RLC capacitor voltage (R, L, C, v0, i0, t); 2 and 3 series RLC band-pass |H| and
/// phase (R, L, C, f); 4 resonance f₀ (L, C); 5 diode in series with R (V, R, Is, nVt) current;
/// 6 Lambert W(a); 7 the thermal voltage at 27 °C.
#[no_mangle]
pub extern "C" fn ws_ckt_exact(kind: u32, a: f64, b: f64, c: f64, d: f64, e: f64, f: f64) -> f64 {
    use crate::circuit::exact as x;
    match kind {
        0 => x::rc_step(a, b, c, d, e),
        1 => x::rlc_free(a, b, c, d, e, f),
        2 => x::rlc_bandpass(a, b, c, d).0,
        3 => x::rlc_bandpass(a, b, c, d).1,
        4 => x::resonance(a, b),
        5 => x::diode_series(a, b, c, d),
        6 => x::lambert_w(a),
        7 => circuit::VT27,
        _ => f64::NAN,
    }
}

// ---------------------------------------------------------------------------
// Coupled chain: DC current → Joule heat → heat → thermal stress (coupling level 1).
// ---------------------------------------------------------------------------

use crate::couple::{chain_current, joule_chain, ChainInput};

pub struct ChainOut {
    nx: usize,
    ny: usize,
    /// the registry's fields at the end, in `ws_chain_field` order
    fields: Vec<Vec<f64>>,
    /// per frame: t, T max, T mean, von Mises max, T min
    hist: [Vec<f64>; 5],
    /// ok, power, side currents ×4, t, frames, dc iterations, heat steps, solid CG iterations, steady
    scal: [f64; 12],
}

/// Run the chain. Per-cell arrays (n = nx·ny): inside 0/1, σ (S/m), k (W/mK), ρc (J/m³K), E (Pa), ν,
/// α (1/K). `cfg` (28 values): [0..4] electrode voltage per side −x,+x,−y,+y (NaN = insulating);
/// [4..8] heat condition per side (0 insulated, 1 fixed T = a, 2 flux q = a, 3 convection h = a to b °C),
/// [8..12] its a, [12..16] its b; [16..19] the same (type, a, b) for the body's other outer faces;
/// [19] unused; [20..24] mechanical condition per side (0 free, 1 fixed, 2 roller); [24] flags (bit0
/// plane strain, bit1 free body); [25] T₀ (°C, also the stress-free temperature); [26] end time (s; not
/// finite or ≤ 0 = steady state); [27] frames (transient: equal steps, each one a history point).
///
/// # Safety
/// Pointers must reference arrays of the sizes above.
#[no_mangle]
pub unsafe extern "C" fn ws_chain_run(nx: u32, ny: u32, dx: f64, dy: f64, inside: *const f64, sigma: *const f64, k: *const f64, rhoc: *const f64, e: *const f64, nu: *const f64, alpha: *const f64, cfg: *const f64) -> *mut ChainOut {
    let (nx, ny) = (nx as usize, ny as usize);
    let n = nx * ny;
    let cf = sl(cfg, 28);
    let hbc = |t: f64, a: f64, b: f64| match t as i32 {
        1 => Bc::Fixed(a),
        2 => Bc::Flux(a),
        3 => Bc::Convection { h: a, tinf: b },
        _ => Bc::Insulated,
    };
    let mbc = |t: f64| match t as i32 {
        1 => MBc::Fixed,
        2 => MBc::Roller,
        _ => MBc::Free,
    };
    let inp = ChainInput {
        nx,
        ny,
        dx,
        dy,
        inside: sl(inside, n).iter().map(|v| *v > 0.5).collect(),
        sigma: sl(sigma, n).to_vec(),
        k: sl(k, n).to_vec(),
        rhoc: sl(rhoc, n).to_vec(),
        e: sl(e, n).iter().map(|v| v.max(1.0)).collect(),
        nu: sl(nu, n).to_vec(),
        alpha: sl(alpha, n).to_vec(),
        volt: std::array::from_fn(|s| Some(cf[s]).filter(|v| v.is_finite())),
        heat_side: std::array::from_fn(|s| hbc(cf[4 + s], cf[8 + s], cf[12 + s])),
        heat_surface: hbc(cf[16], cf[17], cf[18]),
        mech_side: std::array::from_fn(|s| mbc(cf[20 + s])),
        free_body: (cf[24] as u32) & 2 != 0,
        plane_strain: (cf[24] as u32) & 1 != 0,
        t0: cf[25],
    };
    let steady = !(cf[26].is_finite() && cf[26] > 0.0);
    let frames = if steady { 1 } else { (cf[27] as usize).clamp(1, 400) };
    let dt = if steady { 0.0 } else { cf[26] / frames as f64 };
    let cur = chain_current(&inp).solve();
    let mut sc = joule_chain(&inp, steady);
    let mut hist: [Vec<f64>; 5] = Default::default();
    let mut ok = cur.sol.ok;
    let (mut heat_steps, mut cg, mut t) = (0usize, 0usize, 0.0);
    let push = |hist: &mut [Vec<f64>; 5], t: f64, reg: &crate::field::Registry| {
        let temp: Vec<f64> = reg.get("heat/temperature").map(|v| v.iter().copied().filter(|x| x.is_finite()).collect()).unwrap_or_default();
        let vm = reg.get("solid/von_mises").map(|v| v.iter().copied().filter(|x| x.is_finite()).fold(0.0, f64::max)).unwrap_or(f64::NAN);
        let m = temp.len().max(1) as f64;
        hist[0].push(t);
        hist[1].push(temp.iter().copied().fold(f64::MIN, f64::max));
        hist[2].push(temp.iter().sum::<f64>() / m);
        hist[3].push(vm);
        hist[4].push(temp.iter().copied().fold(f64::MAX, f64::min));
    };
    if !steady {
        // the starting state: uniform T₀, no stress
        for (v, x) in hist.iter_mut().zip([0.0, inp.t0, inp.t0, 0.0, inp.t0]) {
            v.push(x);
        }
    }
    for _ in 0..frames {
        let rep = sc.step(dt);
        ok &= rep.iter().all(|r| r.ok);
        heat_steps += rep[1].work;
        cg += rep[2].work;
        t = rep[1].t;
        push(&mut hist, t, &sc.reg);
    }
    let names = ["dc/potential", "dc/jx", "dc/jy", "dc/joule", "heat/temperature", "solid/sx", "solid/sy", "solid/txy", "solid/von_mises", "solid/ux", "solid/uy"];
    let fields = names.iter().map(|f| sc.reg.get(f).map(|v| v.to_vec()).unwrap_or_default()).collect();
    let scal = [ok as u32 as f64, cur.power, cur.side_current(0), cur.side_current(1), cur.side_current(2), cur.side_current(3), t, frames as f64, cur.sol.iters as f64, heat_steps as f64, cg as f64, steady as u32 as f64];
    Box::into_raw(Box::new(ChainOut { nx, ny, fields, hist, scal }))
}

/// # Safety
/// `h` must come from `ws_chain_run`.
#[no_mangle]
pub unsafe extern "C" fn ws_chain_free(h: *mut ChainOut) {
    if !h.is_null() {
        drop(Box::from_raw(h));
    }
}

/// A field: 0 potential (V), 1/2 current density Jx/Jy (A/m²), 3 Joule heat (W/m³), 4 temperature (°C),
/// 5–8 σx, σy, τxy, von Mises (Pa), all per cell (nx·ny, NaN outside); 9/10 displacement ux/uy (m) per
/// grid node ((nx+1)·(ny+1)). Returns the number of values written.
///
/// # Safety
/// `out` must hold (nx+1)·(ny+1) f64.
#[no_mangle]
pub unsafe extern "C" fn ws_chain_field(h: *mut ChainOut, what: u32, out: *mut f64) -> u32 {
    let r = &*h;
    let Some(f) = r.fields.get(what as usize) else { return 0 };
    let want = if what >= 9 { (r.nx + 1) * (r.ny + 1) } else { r.nx * r.ny };
    let o = std::slice::from_raw_parts_mut(out, want);
    for (k, v) in o.iter_mut().enumerate() {
        *v = f.get(k).copied().unwrap_or(f64::NAN);
    }
    want as u32
}

/// 0 ok, 1 Joule power (W/m), 2–5 current into the body through each side (A/m), 6 end time (s),
/// 7 frames, 8 current-solve CG iterations, 9 heat time steps, 10 solid CG iterations, 11 steady (1/0).
///
/// # Safety
/// `h` must come from `ws_chain_run`.
#[no_mangle]
pub unsafe extern "C" fn ws_chain_get(h: *mut ChainOut, what: u32) -> f64 {
    (*h).scal.get(what as usize).copied().unwrap_or(f64::NAN)
}

/// History (one value per frame, the start included for a transient): 0 t, 1 T max, 2 T mean,
/// 3 von Mises max, 4 T min. Returns the number of frames; `out` may be null to ask only that.
///
/// # Safety
/// `out` null or holding that many f64.
#[no_mangle]
pub unsafe extern "C" fn ws_chain_hist(h: *mut ChainOut, what: u32, out: *mut f64) -> u32 {
    let r = &*h;
    let Some(v) = r.hist.get(what as usize) else { return 0 };
    if !out.is_null() {
        std::slice::from_raw_parts_mut(out, v.len()).copy_from_slice(v);
    }
    v.len() as u32
}
