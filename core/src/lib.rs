//! WorldSim solver core.
//!
//! Heat conduction on a 2D cell grid (1D = one row), discretised in space with a
//! cell-centred finite-volume method (second order) and integrated in time by the
//! method of lines with implicit, L-stable schemes: backward Euler, BDF2 and
//! SDIRK2/SDIRK3 with embedded error estimates and adaptive step control.
//! Linear systems (C + s K) x = r are symmetric positive definite and solved with
//! conjugate gradients preconditioned by incomplete Cholesky IC(0).
//! Deformation: 2D linear elasticity (`elastic`). Air flow: incompressible
//! Navier–Stokes with a projection method (`fluid`). Steady elliptic problems −∇·(a∇u) = f with
//! held cells (`elliptic`, shared by every such domain); electrostatics (`electro`), 2D
//! magnetostatics of the vector potential A_z (`magneto`) and groundwater flow, steady and transient (`groundwater`), on top of it. Lumped circuits by modified
//! nodal analysis (`circuit`), read from SPICE netlists by a parser kept on its own (`netlist`).
//! Shared core (stage 1): the cell grid (`cells`), side conditions (`bc`), the field registry (`field`) and
//! the solver trait every domain implements (`domain`), the base for coupling domains. DC current flow
//! (`current`) and coupling level 1 (`couple`: one-way source terms between domains through the registry,
//! the first chain DC current → Joule heat → heat → thermal stress).
//! Everything is f64. The same code compiles natively and to wasm32.

pub mod analytic;
pub mod bc;
pub mod bench;
pub mod cases;
pub mod cells;
pub mod circuit;
pub mod couple;
pub mod current;
pub mod domain;
pub mod elastic;
pub mod electro;
pub mod elliptic;
pub mod ffi;
pub mod field;
pub mod fluid;
pub mod grid;
pub mod groundwater;
pub mod integrate;
pub mod magneto;
pub mod netlist;
pub mod sparse;

pub use grid::{Bc, Grid, System};
pub use integrate::{Method, Solver, Stats};
