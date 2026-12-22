# WorldSim (World-Lab)

Live: https://rdonegan5.github.io/World-Lab/ · License: GPL-3.0

An engineering simulator that doubles as a learning tool. Heat conduction first;
accuracy first: every simulation can show its error against a known analytic or
reference solution.

## Layout

- `core/` Rust solver crate (f64, no dependencies), compiled natively and to
  `wasm32-unknown-unknown` with plain C-ABI exports (no wasm-bindgen needed).
  - `grid.rs` cell grid, materials, BCs (fixed T, heat flux, convection,
    insulated), cell-centred finite-volume assembly `C dT/dt = -K T + b`
  - `integrate.rs` method of lines: backward Euler, BDF2 (variable step),
    L-stable SDIRK2(1) and SDIRK3(2) with embedded, filtered error estimates and
    adaptive steps; steady solve
  - `sparse.rs` CSR, IC(0) incomplete Cholesky, preconditioned CG
  - `analytic.rs` reference solutions (slab series, plate product series,
    semi-infinite erf, plane wall with convection, steady sine plate)
  - `cases.rs` validation cases; `bench.rs` timed workloads; `ffi.rs` WASM exports
  - `src/bin/spike.rs` convergence/timing report, `tests/validation.rs`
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

URL options: `?preset=plate|slab|wall|semi|sink|insert|blank`, `&t=<seconds>`
(open already advanced), `&run=1`, `&study=1`, `&view=mat`. "Copy link to setup"
stores the whole setup in the `#s=` hash.

Run locally: `sh build.sh` then `node tools/serve.mjs 8080` and open http://127.0.0.1:8080/.
Screenshots: `shots/`.

## Tests

`sh check.sh` runs everything:
- `cargo test --release`: 8 tests (space/time convergence orders, adaptive
  tolerance, energy balance).
- `node --test tests/wasm.test.mjs`: 6 tests of the WASM build (validation cases
  match native, analytic helpers, exact steady linear profile, live-sim API:
  energy balance, live BC edits keep state, step budget; cross-check with the
  Heat Transfer JS core when that folder sits next to this one).
- `node tools/page_test.mjs`: opens `docs/?selftest=1` in headless Edge/Chrome;
  `docs/selftest.js` draws with the tools, edits edges and materials, places a
  probe, runs, imports an SVG, round-trips a share link, checks the four
  validated cases and a convergence study (27 checks).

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
