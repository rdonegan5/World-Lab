# WorldSim (World-Lab)

Live: https://rdonegan5.github.io/World-Lab/ · License: GPL-3.0

An engineering simulator that doubles as a learning tool. Heat conduction,
deformation (2D linear elasticity) and air flow (incompressible Navier–Stokes);
accuracy first: every
simulation can show its error against a known analytic or reference solution.

## Layout

- `core/` Rust solver crate (f64, no dependencies), compiled natively and to
  `wasm32-unknown-unknown` with plain C-ABI exports (no wasm-bindgen needed).
  - `grid.rs` cell grid, materials, BCs (fixed T, heat flux, convection,
    insulated), cell-centred finite-volume assembly `C dT/dt = -K T + b`
  - `integrate.rs` method of lines: backward Euler, BDF2 (variable step),
    L-stable SDIRK2(1) and SDIRK3(2) with embedded, filtered error estimates and
    adaptive steps; steady solve
  - `sparse.rs` CSR, IC(0) and modified MIC(0) incomplete Cholesky, preconditioned CG
  - `fluid.rs` incompressible Navier–Stokes on a staggered (MAC) grid: MUSCL /
    van Leer advection, Heun (SSP-RK2) steps with a pressure projection after each
    stage (MIC(0)-PCG, warm-started), walls, inflow, outflow, moving walls, slip;
    obstacles from shapes; Ghia et al. cavity data and the Williamson–Brown
    Strouhal fit
  - `analytic.rs` reference solutions (slab series, plate product series,
    semi-infinite erf, plane wall with convection, steady sine plate)
  - `elastic.rs` plane stress / plane strain on the same grid: bilinear
    elements with Wilson–Taylor incompatible modes (no shear locking in bending),
    fixed and roller supports, edge tractions, gravity, thermal strain; reactions
    and strain energy for equilibrium checks
  - `cases.rs` validation cases; `bench.rs` timed workloads; `ffi.rs` WASM exports
  - `src/bin/spike.rs` convergence/timing report, `tests/validation.rs`,
    `tests/solid.rs` (patch tests, pure bending, cantilever vs Timoshenko),
    `tests/fluid.rs` (Poiseuille order, Ghia cavity, mass balance)
- `tools/wasm_check.mjs` runs the WASM build in Node: cross-check against the
  Heat Transfer JS core, validation cases, timing.

## Web page (`docs/`, the GitHub Pages root)

No framework: `docs/index.html`, `docs/app.js` and `docs/worldsim_core.wasm`.
Draw rectangles, circles and polygons (or import an SVG), give each shape a
material (copper, aluminium, steels, glass, concrete, wood, water, air) and each
edge a boundary condition (fixed T, heat flux, convection, insulated), then run.
Live colour field, probes with a plot and CSV export, step-size/CG/energy-balance
status, steady-state jump. When the setup matches a textbook case (2D plate,
1D slab, plane wall with convection, semi-infinite solid) the Validation panel
shows the error against the exact solution live, and a convergence study
(N/2, N, 2N) shows the second-order space convergence.

The page is guided: tabs pick the physics (Heat, Deformation, Air flow), a step bar (Shape → Material → Edges → Run/Solve → Check) ticks off as
you go and a "Next" banner says what to do, with a button that does it. Edge
conditions are painted with a brush: pick a chip, click edges. Examples open
from a gallery; cards marked "exact" or "reference" have a textbook comparison.

Deformation: edges can be free, fixed, on rollers, or carry a pressure, a total
force or a bending moment (sloped edges are scaled so the total load is right).
Plane stress or plane strain, gravity, and thermal load (uniform ΔT, or the
temperatures from the Heat tab: thermal stress). The deformed shape is drawn
magnified and coloured by von Mises, σx, σy, τxy or displacement; the status bar
shows loads vs reactions. A part with no supports is solved as a free body.
Detected cases: uniform tension / free thermal expansion (exact, patch test),
pure bending (exact, measured in the middle half), cantilever (Timoshenko beam
theory, ≈1%), each with a convergence study.

Air flow: the box is fluid (air or water) and shapes are obstacles. Each box side
is a wall, an inflow, an outflow, a moving wall or a slip plane, painted with
the brush. View speed, u, v, pressure or vorticity, with tracer particles; the
status bar shows the flow in vs out and the largest divergence. Detected cases:
lid-driven cavity at Re = 100 (Ghia, Ghia & Shin 1982, ≈1% of the lid speed on
80²), developed channel flow (exact Poiseuille profile, ≈0.4%), cylinder wake for
47 ≤ Re ≤ 180 (Strouhal number from the wake vs Williamson & Brown, ≈3% on 120×60
with a 10% blockage). `tools/flowbench.mjs` times the cylinder in Node.

"Carry heat" lets the flow carry temperature (forced convection, no buoyancy):
∂T/∂t + u·∇T = α∇²T with the same MUSCL/Heun steps. Obstacles keep a fixed
surface temperature, sides bring fluid in at a temperature, are held at one, or
are insulated; the status bar keeps a heat budget (bodies + walls + inflow = out
once steady). Validated: the heated channel reaches the exact developed Nusselt
number 7.541 (0.13% on 16 cells across); a hot cylinder's mean Nu is shown next to
the Churchill–Bernstein correlation for information.

URL options: `?preset=plate|slab|wall|semi|sink|insert|tension|bending|cantilever|bracket|bimetal|cavity|channel|cylinder|heatchannel|hotpipe|wing|step|blank`,
`&t=<seconds>` (heat and air flow: open already advanced), `&phys=solid|flow`, `&run=1`, `&study=1`,
`&view=mat`, `&examples=1`. "Copy link" stores the whole setup in the `#s=` hash.

## Start it on your PC

Double-click **`Start WorldSim.bat`**. It serves `docs/` on http://127.0.0.1:5179/ and
opens WorldSim in its own Edge (or Chrome) app window. Keep the small console
window open while you use it; closing it stops WorldSim. Starting it again while it
runs just opens another window. It needs Node.js 18+. If `docs/worldsim_core.wasm`
is missing it builds it with Rust; without Node it opens the online version.
For desktop and Start-menu icons, run once:
`powershell -ExecutionPolicy Bypass -File tools\shortcut.ps1`.

By hand: `sh build.sh` then `node tools/serve.mjs 8080 [--open]` and open http://127.0.0.1:8080/.
Screenshots: `shots/` (`node tools/shots.mjs name="preset=cantilever" ...`).

## Tests

`sh check.sh` runs everything:
- `cargo test --release`: 17 tests (heat: space/time convergence orders, adaptive
  tolerance, energy balance; solid: tension and thermal patch tests, pure bending,
  cantilever; air flow: Poiseuille second-order convergence, Ghia cavity, mass
  conservation around an obstacle, heated-channel Nusselt number, uniform
  temperature preserved, heat balance round a hot body).
- `node --test tests/wasm.test.mjs`: 9 tests of the WASM build (air flow: mass
  balance and divergence round an obstacle, heat from a hot body, reference helpers; solid API: exact
  tension, cantilever vs beam theory; validation cases
  match native, analytic helpers, exact steady linear profile, live-sim API:
  energy balance, live BC edits keep state, step budget; cross-check with the
  Heat Transfer JS core when that folder sits next to this one).
- `node tools/page_test.mjs`: opens `docs/?selftest=1` in headless Edge/Chrome;
  `docs/selftest.js` draws with the tools, edits edges and materials, places a
  probe, runs, imports an SVG, round-trips a share link, checks the four
  validated cases and a convergence study, then the guide, the edge brush, the
  deformation solve and its validated cases, thermal stress from the heat field
  and a deformation share link, then air flow: side brush, obstacles, mass
  balance, divergence, the cavity and channel checks and a flow share link, then
  heat in the flow: heated-channel Nusselt number, heat budget, a closed box that
  stays at one temperature (60 checks).

## Build and check

```sh
cd core
cargo test --release
cargo run --release --bin spike            # writes the Markdown report to stdout
cargo build --release --lib --target wasm32-unknown-unknown
cd ..
node tools/wasm_check.mjs core/target/wasm32-unknown-unknown/release/worldsim_core.wasm "<Heat Transfer>/src/physics.js"
```

Needs Rust with the `wasm32-unknown-unknown` target (`rustup target add wasm32-unknown-unknown`) and Node 18+.

## Step-1 spike results (2026-12-22)

Full tables: `spike-native.md`, `spike-wasm.md`.

- Space (cell-centred FV): order 2.00 on 1D slab, semi-infinite solid, plane
  wall with convection (Bi 1 and 10), 2D plate; steady 2D sine plate → 1.99.
- Time (fixed steps vs fine reference): BE 1.00, BDF2 2.00, SDIRK2 2.00, SDIRK3 3.00.
- Adaptive: time error stays at or below the tolerance (1e-2 … 1e-8); SDIRK3
  needs 5–16× fewer steps than SDIRK2 at tight tolerances.
- Cross-check vs the Heat Transfer JS core: erf and plane-wall series identical
  (0 difference); the WASM solver at N=160 is within 1–5e-6 of `PH.thetaSeries`.
- Native vs WASM (Node 22): identical results (same checksums), WASM 1.13–1.25×
  slower. 256² grid (65k cells): ≈46 ms per implicit step native (IC(0)-PCG, 34
  CG iterations/step) — fine for live grids up to ~100–150², a better
  preconditioner (MIC/multigrid) is the next speed lever.
