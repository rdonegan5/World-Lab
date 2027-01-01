//! Side conditions shared by the scalar domains. A side of the box (0 −x, 1 +x, 2 −y, 3 +y) holds the
//! unknown at a value, lets nothing across, or lets a prescribed flux in. Every elliptic domain uses
//! `Side` as it is (potential, head, vector potential); heat conduction's `grid::Bc` adds convection
//! and radiation on top and maps onto it where it can (`Side::from_heat`). Air flow's sides are velocity
//! conditions (`fluid::Side`: walls, inflow, outflow, periodic), a different kind of thing.

use crate::grid::Bc;

/// Condition on one side of the box (sides: 0 −x, 1 +x, 2 −y, 3 +y).
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Side {
    /// zero normal flux (symmetry line, insulating side, no-flow boundary)
    Zero,
    /// u held at this value on the side
    Value(f64),
    /// prescribed flux into the domain per unit area (surface charge density σ, recharge)
    Flux(f64),
}

impl Side {
    /// The heat condition as a plain side condition, when it is one (convection and radiation are not).
    pub fn from_heat(b: Bc) -> Option<Side> {
        match b {
            Bc::Insulated => Some(Side::Zero),
            Bc::Fixed(t) => Some(Side::Value(t)),
            Bc::Flux(q) => Some(Side::Flux(q)),
            _ => None,
        }
    }

    /// The plain side condition as a heat condition.
    pub fn to_heat(self) -> Bc {
        match self {
            Side::Zero => Bc::Insulated,
            Side::Value(t) => Bc::Fixed(t),
            Side::Flux(q) => Bc::Flux(q),
        }
    }
}
