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
//! Everything is f64. The same code compiles natively and to wasm32.

pub mod analytic;
pub mod bench;
pub mod cases;
pub mod circuit;
pub mod elastic;
pub mod electro;
pub mod elliptic;
pub mod ffi;
pub mod fluid;
pub mod grid;
pub mod groundwater;
pub mod integrate;
pub mod magneto;
pub mod netlist;
pub mod sparse;

pub use grid::{Bc, Grid, System};
pub use integrate::{Method, Solver, Stats};
