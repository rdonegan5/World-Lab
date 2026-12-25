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
    radiation, insulated; radiation solves the surface temperature per face by Newton and the
    stage solves linearise it, so steps and Steady state stay implicit; conductivity may vary
    with temperature, k = k₃₀₀(1 + β(T − 300 K)), with K and b rebuilt at each iterate (Picard,
    so the matrix stays symmetric for PCG)), cell-centred finite-volume assembly `C dT/dt = -K T + b`
  - `integrate.rs` method of lines: backward Euler, BDF2 (variable step),
    L-stable SDIRK2(1) and SDIRK3(2) with embedded, filtered error estimates and
    adaptive steps; steady solve
  - `sparse.rs` CSR, IC(0) and modified MIC(0) incomplete Cholesky, preconditioned CG; aggregation
    multigrid (2×2 groups following the fluid mask, Galerkin coarse matrices, symmetric
    V-cycle) as the CG preconditioner of the pressure solve: 13–18 iterations from 64×32
    to 256×128 where MIC(0) needs 48–137; the 200×100 vortex street runs 2.9× faster
  - `fluid.rs` incompressible Navier–Stokes on a staggered (MAC) grid: MUSCL /
    van Leer advection, Heun (SSP-RK2) steps with a pressure projection after each
    stage (multigrid-PCG, MIC(0) below 600 cells, warm-started), walls, inflow, outflow, moving walls, slip, periodic pairs;
    obstacles from shapes; Ghia et al. cavity data and the Williamson–Brown
    Strouhal fit. Diffusion (viscosity, heat) can be implicit: (I − Δt D)q₁ =
    q₀ + Δt A(q₀), then (I − ½Δt D)q₂ = q₀ + ½Δt(A(q₀) + A(q₁)) + ½Δt D q₀,
    with incremental pressure correction, so the steady state is exactly the
    explicit scheme's; `auto` uses it only where it at least doubles the step
    (heated box 48², Ra 10⁴: same Nu to 7 digits in 1807 instead of 11759
    steps, ≈3× faster). `examples/cavitybench.rs` compares the two.
  - `analytic.rs` reference solutions (slab series, plate product series,
    semi-infinite erf, plane wall with convection, steady sine plate)
  - `elastic.rs` plane stress / plane strain on the same grid: bilinear
    elements with Wilson–Taylor incompatible modes (no shear locking in bending),
    fixed and roller supports, edge tractions, gravity, thermal strain; reactions
    and strain energy for equilibrium checks
  - `cases.rs` validation cases; `bench.rs` timed workloads; `ffi.rs` WASM exports
  - `src/bin/spike.rs` convergence/timing report, `tests/validation.rs`,
    `tests/solid.rs` (patch tests, pure bending, cantilever vs Timoshenko),
    `tests/fluid.rs` (Poiseuille order, Ghia cavity, mass balance, heated channel,
    de Vahl Davis natural convection)
- `tools/wasm_check.mjs` runs the WASM build in Node: cross-check against the
  Heat Transfer JS core, validation cases, timing.

## Web page (`docs/`, the GitHub Pages root)

No framework: `docs/index.html`, `docs/app.js` and `docs/worldsim_core.wasm`, plus
`docs/jobs.js` and `docs/worker.js` for long solves in the background.
Draw rectangles, circles and polygons (or import an SVG), give each shape a
material from the library (below) and each
edge a boundary condition (fixed T, heat flux, convection, radiation εσ(T⁴ − T_sur⁴)
with optional convection, insulated), then run. "k varies with T" uses handbook
slopes of k(T) per material (stainless conducts better hot, carbon steel worse).
Live colour field, point and line probes with plots and CSV export (below), step-size/CG/energy-balance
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

**Thermal stress, validated.** Two cases check heat → deformation:
- **Bimetal strip** (two full-width layers bonded along a horizontal line, free, uniform ΔT):
  the curvature fitted through the middle half vs Timoshenko's 1925 bimetal formula. Away
  from the free ends that beam solution is the exact plane-stress answer (σy = τxy = 0, σx
  linear in each layer), so the simulation matches to the solver tolerance (3e-8), in plane
  stress and plane strain (E/(1 − ν²), (1 + ν)α).
- **Strip heated on one face** (free, fixed temperatures below and above, insulated ends,
  thermal load = the Heat result): the steady temperature is linear through the depth, its
  thermal strain is compatible, so the exact answer has *no stress* and bends to κ = α·ΔT/H.
  With one temperature per cell, n cells through the depth carry (1 − 1/n²) of the thermal
  moment and the elements bend that exactly: the error is 1/n², order 2.00 in the convergence
  study; the leftover staircase stress is 0.6% of EαΔT on 16 cells and halves with each
  refinement. If the Heat result isn't settled yet, the panel offers to solve it.

**Grid error estimate (any setup).** When no textbook answer matches (heat or deformation),
Check offers "Estimate the grid error": it solves again on N/2 and 2N cells across, measures
the order p from the three values, extrapolates to zero cell size (Richardson) and gives your
grid's ± band as Roache's grid convergence index (safety factor 1.25; procedure of Celik et
al. 2008). Quantities: each probe (bilinear between cell centres), the parts' mean and
highest temperature, or the largest displacement and the von Mises stress at probes and at
its peak. Values that change sign between grids get a band from their spread; values whose
differences don't shrink are flagged **not converging** (a sharp inside corner, where the
exact stress is infinite: the L-bracket's peak grows 14.7 → 20.5 → 27.1 MPa). Validated on
the copper plate: at every probe the band covers the true error (and is less than 4× it),
and the zero-cell limit is 6–1000× closer to the exact answer than the grid value.

**Grid error estimate for air flow.** The same button in Air flow solves the flow from rest on
N/2 and 2N to its steady state (the page's Steady state criteria), or, behind a cylinder, runs
the vortex street for 240 D/U and measures the shedding frequency over the second half.
Quantities: speed (and temperature) at each probe, the highest speed, the pressure drop from
inflow to outflow, the heat through each fixed-temperature wall and from the bodies, the hottest
point of conducting bodies, and, where the case is known, the hot-wall Nusselt number (heated
box), the developed Nusselt number (heated channel), the lowest u on the cavity centreline and
the Strouhal number. Time steps shrink with the cells, so the band covers time-stepping error
too. A flow that never settles is reported as such (the estimate needs a steady flow or a
vortex street). Validated (`core/tests/grid_estimate.rs`, the page self-test, the Node tests):
- heated box at Ra = 10⁴, hot-wall Nu on 12/24/48 (page): 2.5545 / 2.3017 / 2.2565, order 2.48,
  band ±0.069 vs the true error 0.059 against de Vahl Davis' 2.243; zero-cell limit 2.2467.
  Natively on 16/32/64: band ±0.035 vs 0.031, limit 2.2460;
- heated channel, developed Nu on 4/8/16 cells across: 7.932 / 7.598 / 7.551, order 2.81, band
  ±0.070 vs the true 0.058 against the exact 7.5407; limit 7.5426;
- lid-driven cavity at Re = 100, lowest u on the vertical centreline on 16/32/64: band ±3.9e-3
  vs the true 3.0e-3 against the same scheme on 128²; limit −0.21406 (Ghia et al. list −0.21090,
  but at their grid point y = 0.4531, not the minimum);
- Strouhal number of the "Vortex street" example (Re = 100, D/H = 0.1, slip walls) on 5/10/20 cells per
  diameter (100×50, 200×100, 400×200 natively): 0.1617 / 0.1772 / 0.1793, order 2.87, zero-cell limit
  0.1796 ± 0.0031 (1.7%) for the 10-cell grid. That limit is 7.8% above the unconfined Williamson–Brown
  fit (0.1666): the side walls speed the wake up. The old "≈3% on 120×60" agreement was coarse-grid
  error cancelling that blockage, so the Vortex street comparison is now labelled information, and the
  new **Cylinder in a channel** example checks against a confined benchmark (below).

**Long solves run in the background.** The convergence study and the grid error estimate run
in a Web Worker (`docs/worker.js`) on its own copy of the WASM core, with a progress bar, the
time left and a Cancel button; the page stays usable meanwhile (the self-test counts timer
ticks during the run: about 100 per second). The jobs themselves (`docs/jobs.js`: heat, deformation,
flow, the GCI and the shedding frequency) are plain data in and out, so the same code also runs
on the page when workers are not available (`&worker=0` forces that) and in the Node tests.

**Material library.** Each shape has its own material, picked in the Inspector (grouped:
metals, non-metals, still fluids) or from the right-click menu, with its numbers and sources shown
under the picker; the help's "Material library" table lists them all with numbered references.
The same entry feeds every physics: k, ρ, c (and the k(T) slope) the heat solve and conducting
bodies in air flow, E, ν and the expansion coefficient the deformation (ρ its gravity), the yield
strength the factor of safety. Materials: copper, aluminium, aluminium 2024-T6, brass 70/30, carbon
steel, stainless 304, Ti-6Al-4V, silicon, alumina, plate glass, borosilicate glass, concrete, oak,
still water and air. Box fluids for air flow: air, water, ethylene glycol, engine oil. Sources:
thermal data near 300 K from Incropera et al., *Fundamentals of Heat and Mass Transfer* (6th ed.),
Tables A.1–A.6; mechanical from Callister & Rethwisch, *Materials Science and Engineering*,
Appendix B (oak: USDA Wood Handbook; silicon: Hopcroft et al. 2010, Okada & Tokumaru 1984). The
self-test checks every entry against its own table (k/ρc against the diffusivity the table lists,
within 1.5%; ν = μ/ρ for the fluids, 1%) and that a material reaches each solver: the copper-plate
check stays exact in brass, uniform tension stretches exactly σL/E for steel and Ti-6Al-4V, and the
box fluid sets the channel's Reynolds number. Typical values: real grades and tempers vary.

**Probes and plots.** Point probes (up to 6) record a time history: temperature in heat; speed,
u, v, pressure and (with heat) temperature in air flow; the plot shows the quantity on screen. The
**Line** tool (L) draws up to 3 lines; "along line L1" plots the quantity on screen against the
distance along it (101 samples, bilinear between cell centres, inside the material or the fluid
only). In air flow with obstacles, "drag and lift over time" plots c_D and c_L of each body.
"Download the plotted data (CSV)" exports what the plot shows, with every quantity: a line gives
s, x, y and all fields (deformation: σx, σy, τxy, von Mises, displacement); probes give their time
histories (deformation: their values); forces give drag, lift (N/m) and both coefficients over time.
Lines are kept in share links and project files. Validated in the self-test: along a steady wall
between 100 and 0 °C the line reads the exact linear profile (to 1e-6 K), along the tension bar
σx = 50 MPa exactly (patch test), across the developed channel u follows the Poiseuille parabola
(1.5% of the peak).

**Drag and lift.** The force of the fluid on each obstacle (`Flow::body_force`, `ws_flow_body_force`)
is the momentum the scheme hands to it each second: the pressure on its faces plus the advective
and viscous fluxes into it. "Reading the result" gives the drag (along the flow) and lift (across
it) per metre of depth and the coefficients c = 2F/(ρU²D), U the mean inflow speed and D the body's
size across the flow; the grid error estimate includes them. Exact checks (`core/tests/forces.rs`):
a strip of obstacle cells as the lower wall of a force-driven periodic channel carries exactly the
wall shear G·h/2 (1e-9); a body in fluid at rest under a uniform force feels exactly Archimedes'
force on its staircase area; a block in a periodic channel closes the momentum balance (to round-off,
advection included). Benchmarks (Schäfer & Turek 1996, the same channel and cylinder as below):
- **2D-1, Re = 20, steady** (new example **Drag on a cylinder (steady)**, `?preset=turek1`): c_D on
  5 / 10 / 20 / 40 cells per diameter 5.833 / 5.665 / 5.608 / **5.603**: within 0.5% of the benchmark
  from 20 cells on (the GCI band ±0.11 of the 10-cell grid covers its 1.5% error), but levelling off
  about 0.4% above the centre of the range 5.57–5.59, i.e. 0.24% above it: the staircase outline's
  own bias at these sizes. (The 5/10/20 extrapolation, 5.579, lands inside the range, but the 40-cell
  run shows that was partly luck.) The lift (0.0106, 0.2% of the drag) is very sensitive to the
  outline: −0.28 / 0.0179 / 0.0122 / 0.0116 on 5 / 10 / 20 / 40 cells, approaching 0.0104–0.0110.
- **2D-2, Re = 100, periodic:** the peak drag c_D,max 3.856 / 3.404 / **3.204** on 5 / 10 / 20 cells
  per diameter, 0.5% below the range 3.22–3.24 on 20 cells; the peak lift c_L,max 0.649 / 0.744 /
  0.879 is still 12% low on 20 cells and rising: the lift needs a smoother outline than a staircase
  of cells gives at an affordable grid (an immersed or cut-cell boundary would be the fix). St 0.3036
  on 20 cells, inside its range. The page's check shows St, c_D,max and c_L,max with their ranges.
  (Staircase numbers from before the conservative advection; rerun since on 5 / 10 / 20 cells, 2D-1
  gives c_D 5.848 / 5.664 / 5.600 and c_L −0.253 / 0.0166 / 0.0120: within 0.3% of the above.)
The page's coarse runs equal the WASM solver run directly on the same grid (self-test).

**Smooth outlines (cut cells), on by default.** Air-flow obstacles keep their true polygon outline
instead of a staircase of whole cells (tick box **smooth outlines**; untick for the staircase, which
is also used while a fluid-material shape is drawn). The page passes a signed distance to the
obstacles at the cell corners (`Flow::set_outline`, `ws_flow_outline`). A velocity face is open
when its centre is in the fluid; the pressure projection weights each face by its open fraction (a
variational cut-cell pressure: Batty, Bertails & Bridson 2007; Ng, Min & Gibou 2009); the viscous
and advective terms put u = 0 where the outline crosses the line between two faces (the symmetric
ghost of Gibou et al. 2002: −c(1 − θ)/θ, θ ≥ 0.1 for viscosity, ≥ ½ for advection). A box whose
sides lie on cell faces is then exactly its staircase (unit test). Forces with smooth outlines come
from a ring round each body (`Flow::outline_force`, `ws_flow_outline_force`): ψ is 1 on and near the
body and falls smoothly to 0 before any side or other body, and the force is the scheme's own
momentum fluxes and pressure where ψ changes, less ψ ∂u/∂t: the momentum the fluid loses to the
body, the discrete form of the volume integral the benchmark's reference values were computed with.
On a staircase it equals `body_force` to round-off; at rest it is Archimedes' force on the outline's
true area (0.1%). The ring's outer edge stays a cell inside the gap to the walls (0.9 × the gap alone
let the faces next to a wall count part of its shear: 0.11% too much on a small box).
Momentum advection is conservative next to bodies too: both faces of an interface build the same
MUSCL stencil, a buried value taking the ghost of the face next to it (`Flow::far`), so each flux
leaves one face exactly as it enters the other (before, each face mirrored its own value into the
obstacle: a 5e-6 leak in the momentum balance, which held the 2D-2 lift 14% low).
Native grid study (`cargo run --release --example forcebench -- 1 o 5 10 20 40`):
- **2D-1:** c_D 5.597 / **5.576 / 5.576** on 10 / 20 / 40 cells per diameter, inside the range
  5.57–5.59 from 20 cells on (the staircase levels off at 5.603, above it); c_L 0.0096 / 0.0103 /
  **0.0105**, rising into 0.0104–0.0110 (1% below it on 20 cells, inside on 40; the staircase's is
  0.0120 / 0.0116). `turek_2d1_with_a_smooth_outline` checks 20 cells (drag within 0.6%, lift
  within 2% of its range).
- **2D-2** (peaks once the shedding has settled, t 6–14 s): c_D,max 3.286 / **3.231**, c_L,max
  1.002 / **0.990** on 20 / 40 cells, St 0.3000 on 20: on 40 cells both peaks are inside the ranges
  3.22–3.24 and 0.99–1.01 (the lift at the lower edge), on 20 the lift and St are inside and the
  drag is 1.4% high. (Before the conservative advection: c_D,max 3.068, c_L,max 0.857 on 20.) One
  grid pair and no automated check (40 cells takes ~2 h), so the oscillating force is still shown
  as information.

**Reading the result** (side panel): a plain-language reading of what is on screen. Heat:
where the hottest and coolest points are, how far heat has spread (√(αt)) and the Fourier
number. Deformation: what the coloured quantity means, the peak von Mises stress and, for
metals, a factor of safety against the library's typical yield strength (e.g. copper C11000
annealed 69 MPa, aluminium 1100-O 34 MPa, carbon steel 1020 hot rolled 210 MPa, 304 annealed
205 MPa, Ti-6Al-4V 830 MPa; brittle glass, ceramics, concrete and wood get a note instead). Air flow: the Reynolds (and Rayleigh) number
and what that regime means, including where a laminar 2D model stops being quantitative.

**Projects**: save the setup under a name in this browser, reopen or delete it, or download
it as a `.worldsim.json` file and open it elsewhere (results are recomputed, not stored).

Air flow: the box is fluid (air or water) and shapes are obstacles. Each box side
is a wall, an inflow, an outflow, a moving wall, a slip plane or periodic (wraps
round to the opposite side, which follows; a periodic pair can carry a pressure drop Δp that
drives the flow round), painted with the brush. View speed, u, v, pressure or vorticity, with tracer particles; the
status bar shows the flow in vs out and the largest divergence. Detected cases:
a channel driven by a pressure drop (periodic left↔right: the exact start-up series, then
the Poiseuille parabola), Taylor–Green vortices in a box periodic both ways (exact decaying Navier–Stokes
solution, 3e-4 of the amplitude on 40²), lid-driven cavity at Re = 100 (Ghia, Ghia & Shin 1982, ≈1% of the lid speed on
80²), developed channel flow (exact Poiseuille profile, ≈0.4%), cylinder wake for
47 ≤ Re ≤ 180 (Strouhal number from the wake vs Williamson & Brown for an unconfined cylinder:
information, since the box's walls raise St; see the grid study above). `tools/flowbench.mjs`
times the cylinder in Node.

**Cylinder in a channel (Schäfer–Turek benchmark 2D-2).** A cylinder of diameter D at (2D, 2D)
in a channel 4.1 D high and 22 D long, no-slip walls, a *developed* (parabolic) inflow of mean
speed Ū and Re = ŪD/ν = 100 (Schäfer & Turek 1996, "Benchmark computations of laminar flow around
a cylinder"). The cylinder sits slightly below the middle, so the wake starts shedding on its own.
Reference: St = D·f/Ū between 0.2950 and 0.3050 (the spread of the best solutions submitted).
An inflow side can now be **uniform or developed** (side form: Profile; u = 6Ū·s(1 − s), peak
1.5 Ū; `ws_flow_profile`). Natively over 10 s (≈30 periods, frequency from the last half):
5 cells per D 0.2741, 10 cells **0.2992**, 20 cells **0.3036**: both finer grids inside the range,
converging at order 2.49 to a zero-cell limit of 0.3046 (GCI band ±0.0068 on the 10-cell grid). The page checks whether the measured St is inside the
range; a hint sets Re back to 100.

"Carry heat" lets the flow carry temperature (forced convection, no buoyancy):
∂T/∂t + u·∇T = α∇²T with the same MUSCL/Heun steps. Obstacles keep a fixed
surface temperature, sides bring fluid in at a temperature, are held at one, or
are insulated; the status bar keeps a heat budget (bodies + walls + inflow = out
once steady). Validated: the heated channel reaches the exact developed Nusselt
number 7.541 (0.13% on 16 cells across); a hot cylinder's mean Nu is shown next to
the Churchill–Bernstein correlation for information.

"Warm rises" adds buoyancy (natural convection, Boussinesq): each fluid cell gets
an upward force g·β·(T − Tref) per unit mass, β = 1/T for air and 2.76×10⁻⁴ /K for
water, Tref = the inflow's temperature or the middle of the set temperatures. The
bar below the canvas shows the Rayleigh number. Validated: a square box with one hot
and one cold side (top and bottom insulated) vs de Vahl Davis (1983): hot-wall
Nu 2.262 vs 2.243 at Ra = 10⁴ on 40² (0.85%) and 4.578 vs 4.519 at Ra = 10⁵ on 60²
(1.3%), with the peak centreline velocities within 1%. Natively the error halves
or better with each grid refinement (Ra = 10⁴: 1.39% on 32², 0.61% on 48²).

Open sides carry a **surroundings temperature**: air drawn in through an outflow side
comes in at it (it used to re-enter at the temperature of the cell beside it, so
warm air leaving at the top was fed back in and an open domain kept heating up and
speeding up), and it becomes the buoyancy reference, so still outside air is in
balance. Validated: a **hot vertical plate in open air** (the left side, 10 cm,
20 K above the air; the other three sides open) vs the laminar similarity solution
Nu_x = (Gr_x/4)^¼·g(Pr) (Ostrach 1953, LeFevre's fit for g): over 0.3–0.8 of the
plate the local Nusselt number is within 10.6% (mean 5.7%) on 30×60, 4.7% (mean
1.7%) on 60×120 and 5.0% (mean 2.0%) on 80×160; the rest is the finite box and the
open top. "Hot plate in still air" shows it, with the local Nu along the plate.

**Hot pipe in still air** (information, like the hot pipe in a stream): a 1 cm pipe at
40 °C in 20 °C air, open on every side, vs the Churchill–Chu correlation (Ra_D ≈ 1.9×10³:
Nu 2.98). Simulated 3.49 at 10 cells across the pipe, 3.38 at 20; a box twice as wide
gives 3.60. At this low Ra much of the heat still conducts outwards, and in 2D
conduction from a cylinder depends on how far away the surroundings are, so a 2D box
cannot reproduce an open-air experiment closely: shown as information, ±20%.

**Conjugate heat.** An obstacle can hold its temperature (as before) or *conduct*:
heat then flows through its material (its own k and ρc) and across its surface with
continuous temperature and heat flux, and it may release heat (W/m³). Faces between
two cells use the harmonic mean of their conductivities, so layers in series are
exact. Validated: a layered wall (fluid | slab | fluid between a hot and a cold wall,
k ratios 0.1 to 500) matches the exact piecewise-linear profile to 1e-13 of ΔT, and a
heat-releasing block in a channel flow closes its energy balance (released = carried
out − carried in) to 5e-7. On the page: **Double glazing** (exact, two glass panes and
an air gap: U = 2.16 W/m²K) and **Cooling a warm chip** (energy balance). "Fast
warm-up" (on by default) gives the solids the fluid's heat capacity: the steady state
is the same, reached in fluid time instead of the solid's (aluminium stores 2000× more
heat per volume than air).

**Isotherms and heat-flux arrows** ("isotherms" and "heat flux" next to "fit colours";
`&iso=1&flux=1` in a link): lines of equal temperature at round steps (marching squares
through the cell centres) and arrows of the conducted heat flux q = −k∇T with each
cell's own k, on the Heat result and on the air-flow temperature view (there the
conducted part only). In "Double glazing" the arrows are the same length through glass
and air: one flux crosses every layer. **Steady state** now also runs buoyancy-only
flows and pure conduction (still fluid). Without buoyancy the temperature doesn't move
the air, so Steady state runs only until the velocity settles and then solves the
temperature directly for it: defect correction T ← T + M⁻¹R(T), with M the same transport
with first-order upwind faces (assembled by probing with a distance-2 colouring) solved by
ILU(0)-preconditioned BiCGSTAB. The fixed point is exactly R(T) = 0 of the time-stepped
scheme, so heat capacities don't matter: a chip with copper's real ρc settles at once.
Buoyant flows with real heat capacities still run to the steady state with fast warm-up,
then switch back.

Implicit temperature steps use the L-stable IMEX scheme ARS(2,2,2) (Ascher, Ruuth &
Spiteri 1997) instead of Crank–Nicolson: a well-conducting solid with a small heat
capacity is very stiff, and Crank–Nicolson let it ring (alternating ±1e-4 K for
hundreds of steps); ARS damps it and keeps the exact discrete steady state. The
diffusion solves now also converge relative to each step's own change, not only to
the temperature level (20 °C changing by 1e-6 K was lost in solver noise): the
heated box (48², Ra = 10⁴, implicit) reaches the same Nu in 891 steps instead of 1807.

Working with shapes: left-drag moves a shape, the arrow keys nudge it (Shift for
fine steps), Ctrl+D duplicates, Delete removes, Ctrl+Z / Ctrl+Shift+Z undo and redo.
Hovering highlights what a click would hit; a right-click opens a menu for that
thing (a shape's material and temperature, an edge's condition, a box side, a
probe, or empty space for tools and examples). The **3D view** button (or V)
shows the 2D section extruded into the object it stands for: a long bar or wall
for heat and plane strain, a thin plate for plane stress, a long channel with
glass sides for air flow. Left-drag orbits, right-drag pans, the wheel zooms and a
double-click resets it (`docs/view3d.js`, plain WebGL). Depth cues:
- **Floor:** a floor with a soft contact shadow and a grid.
- **Distance fade:** far parts sink into the background.
- **Shading:** sky/ground ambient light, so the top, front and sides differ.
- **Axis triad:** x, y and z arrows in the corner, turning with the view.
- **Sway:** a slow camera swing (motion parallax). It is on when the view opens and stops when you grab the view; the "↔ sway" button toggles it.
- **Particles (air flow):** they drift through the whole depth of the box in front of the coloured slice on the back wall, and nearer ones are drawn larger.

`&sway=0` turns the sway off in a link.

URL options: `?preset=plate|slab|wall|semi|sink|insert|tension|bending|cantilever|bracket|bimetal|hotstrip|cavity|channel|cylinder|heatchannel|heatbox|hotplate|freepipe|glazing|chip|hotpipe|wing|step|turek|turek1|blank`,
`&t=<seconds>` (heat and air flow: open already advanced), `&phys=solid|flow`, `&run=1`, `&study=1`, `&estimate=1` (grid error estimate),
`&view=mat`, `&iso=1`, `&flux=1`, `&examples=1`, `&v3d=1` (3D view), `&worker=0` (long solves on the page, not in a worker). `&line=x0,y0,x1,y1` draws a line probe, `&plot=time|force|line:0` picks the plot. "Copy link" stores the whole setup in the `#s=` hash.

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
- `cargo test --release`: 49 tests (smooth outlines: a box on cell faces is exactly its staircase, the ring force closes the momentum balance and gives Archimedes on the true area, Schäfer–Turek 2D-1 on 20 cells with a smooth outline: drag within 0.6%, lift within 2% of its range; forces on obstacles: wall shear on an obstacle strip, Archimedes at rest, the momentum balance of a block in a periodic channel, the Schäfer–Turek 2D-1 drag grid study on 5/10/20 cells: band covering the error, 20 cells within 0.6% of the benchmark; multigrid vs MIC(0) on masked Poisson problems; heat: space/time convergence orders, adaptive
  tolerance, energy balance; solid: tension and thermal patch tests, pure bending,
  cantilever, a free strip with a linear temperature (exact curvature, error 1/n², stress-free in the limit,
  plane stress and strain), the bimetal strip vs Timoshenko to 1e-6; air flow: Poiseuille second-order convergence, Ghia cavity, mass
  conservation around an obstacle, heated-channel Nusselt number, uniform
  temperature preserved, heat balance round a hot body, de Vahl Davis heated box at
  Ra = 10⁴ on two grids, hot vertical plate in open air vs the similarity solution on two grids; implicit diffusion reaching the same steady states (heated box,
  Poiseuille, heated channel, Ghia cavity) and its operators matching the explicit ones, also with
  conducting obstacles; conjugate heat: exact layered wall, energy balance of a heated block in a stream; radiation:
  exact steady radiating slab (steady and time-stepped), radiative cooling vs the closed-form lumped T⁴ law; k(T): exact Kirchhoff slab at second order, steady
  and time-stepped, energy balance with every boundary kind, the rebuilt system equal to the assembly; periodic sides: Taylor–Green vortices at
  Re 100 (max-norm order ≈ 1.8 from 64² to 128², explicit and implicit diffusion), Couette flow periodic in x
  with heat, velocity and temperature exact; steady plane Couette flow vs its exact linear profile; a pressure-driven periodic channel vs the exact start-up series and the
  parabola at second order, explicit and implicit; direct steady temperature: a heated channel equal to
  time stepping (Nu to 1e-4), a heated conducting block with 2000× the heat capacity equal to a time-stepped
  run and in energy balance to 1e-8, the layered wall exact at rest in two iterations; grid error estimate: the GCI band covers the true error of the heated box's Nu vs de Vahl Davis and of the heated channel's developed Nu, and the zero-cell limit is closer; the Schäfer–Turek cylinder's Strouhal number inside the benchmark range on 10 cells per diameter).
  `cargo test --release -- --ignored` adds the slower checks: Ra = 10⁵, the cavity estimate against a 128² solution
  (~3 min), the Strouhal grid studies of the vortex street (~45 min) and of the Schäfer–Turek cylinder (~15 min), and its peak drag and lift on 10 and 20 cells (`--test forces`, ~25 min).
- `node --test tests/wasm.test.mjs`: 20 tests of the WASM build (the body force: Archimedes per body and the background job's steady cylinder drag; the developed inflow profile: parabolic faces, mean speed and flux kept; background jobs: the heated-box estimate on 12/24/48 covering the error vs de Vahl Davis, heat and deformation jobs equal to the direct API, the shedding frequency helper; air flow: direct steady temperature vs long time stepping, mass
  balance and divergence round an obstacle, heat from a hot body, heated box at
  Ra = 10³, Taylor–Green on periodic sides, a force-driven periodic channel, reference helpers, exact layered wall through the conduction API; solid API: exact
  tension, cantilever vs beam theory; validation cases
  match native, analytic helpers, exact steady linear profile, exact radiating slab (edge code 4), Kirchhoff slab through ws_sim_set_kt, live-sim API:
  energy balance, live BC edits keep state, step budget; cross-check with the
  Heat Transfer JS core when that folder sits next to this one).
- `node tools/page_test.mjs`: opens `docs/?selftest=1` in headless Edge/Chrome in real time and reads the result over the DevTools protocol (Chrome's virtual time would race ahead while a worker solves);
  `docs/selftest.js` draws with the tools, edits edges and materials, places a
  probe, runs, imports an SVG, round-trips a share link, checks the four
  validated cases and a convergence study, then the guide, the edge brush, the
  deformation solve and its validated cases, thermal stress from the heat field
  and a deformation share link, then air flow: side brush, obstacles, mass
  balance, divergence, the cavity and channel checks and a flow share link, then
  heat in the flow: heated-channel Nusselt number, heat budget, a closed box that
  stays at one temperature; natural convection vs de Vahl Davis and the hot plate vs the
  similarity solution; conjugate heat (double glazing exact, the warm chip's energy balance,
  a share link keeping a conducting body; the hot pipe in still air and its plume; Steady state for
  buoyancy-only flows, and without buoyancy the direct temperature solve landing on the exact glazing profile and closing the warm chip's balance with real heat capacities; isotherms and heat-flux arrows; red-hot copper cooling by radiation vs the lumped law and a share link
  keeping ε, T_sur and h; the furnace wall with k(T) vs the Kirchhoff profile, its order-2
  convergence study and a share link keeping k(T); periodic side pairing, the Taylor–Green hint,
  decay check and share link; the pressure-driven channel's start-up, steady parabola and Δp hint); right-click menus,
  dragging, undo/redo, the 3D view and its depth cues; the bimetal strip vs Timoshenko and the strip heated on
  one face (exact curvature, order 2, the settle-the-heat hint); the grid error estimate covering the true error
  on the copper plate and flagging the L-bracket's corner peak; Reading the result in all three physics; saved
  projects and project files; the air-flow estimate in the Web Worker (Cancel, progress, the page answering timers meanwhile, the heated box's Nu band covering the error vs de Vahl Davis); the Schäfer–Turek cylinder (detection, the profile choice, the Re hint, a coarse run matching the native solver, its peak drag and lift); the material library (each entry against its own table, a material reaching heat, deformation and flow); line probes (exact linear wall, patch-test stress, Poiseuille across the channel), their CSV and share links, the flow probes' time history; drag and lift on the steady cylinder (2D-1), the forces plot and CSV (201 checks).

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
