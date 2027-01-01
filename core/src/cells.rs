//! The shared cell grid every domain works on: nx × ny rectangular cells of dx × dy, numbered row by
//! row (c = j·nx + i), with the four directions / box sides numbered the same way everywhere:
//! 0 −x (left), 1 +x (right), 2 −y (bottom), 3 +y (top).
//!
//! Heat (`grid::Grid`), deformation (`elastic`), air flow (`fluid::Flow`) and the elliptic domains
//! (`elliptic::Problem`) each carry their own nx, ny, dx, dy; `CellGrid` is that shared geometry on its
//! own, so the field registry (`field`) and the domain trait (`domain`) can speak about any of them.
//! Masks (which cells are body, fluid or held) stay with each domain.

/// −x direction / left side
pub const XM: usize = 0;
/// +x direction / right side
pub const XP: usize = 1;
/// −y direction / bottom side
pub const YM: usize = 2;
/// +y direction / top side
pub const YP: usize = 3;

/// Unit step (di, dj) for each direction.
pub const STEP: [(i64, i64); 4] = [(-1, 0), (1, 0), (0, -1), (0, 1)];

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CellGrid {
    pub nx: usize,
    pub ny: usize,
    pub dx: f64,
    pub dy: f64,
}

impl CellGrid {
    pub fn new(nx: usize, ny: usize, dx: f64, dy: f64) -> CellGrid {
        CellGrid { nx, ny, dx, dy }
    }

    /// number of cells
    #[inline]
    pub fn len(&self) -> usize {
        self.nx * self.ny
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    #[inline]
    pub fn idx(&self, i: usize, j: usize) -> usize {
        j * self.nx + i
    }

    #[inline]
    pub fn ij(&self, c: usize) -> (usize, usize) {
        (c % self.nx, c / self.nx)
    }

    /// cell-centre coordinates
    #[inline]
    pub fn center(&self, c: usize) -> (f64, f64) {
        let (i, j) = self.ij(c);
        ((i as f64 + 0.5) * self.dx, (j as f64 + 0.5) * self.dy)
    }

    /// the neighbouring cell in direction d, or None at the box side
    #[inline]
    pub fn neighbor(&self, c: usize, d: usize) -> Option<usize> {
        let (i, j) = self.ij(c);
        match d {
            XM if i > 0 => Some(c - 1),
            XP if i + 1 < self.nx => Some(c + 1),
            YM if j > 0 => Some(c - self.nx),
            YP if j + 1 < self.ny => Some(c + self.nx),
            _ => None,
        }
    }

    /// (face area per metre of depth, centre-to-centre distance) for faces in direction d
    #[inline]
    pub fn face(&self, d: usize) -> (f64, f64) {
        if d < 2 {
            (self.dy, self.dx)
        } else {
            (self.dx, self.dy)
        }
    }

    /// the box size (W, H)
    pub fn size(&self) -> (f64, f64) {
        (self.nx as f64 * self.dx, self.ny as f64 * self.dy)
    }

    /// the cells along box side s, in order along the side
    pub fn side_cells(&self, s: usize) -> Vec<usize> {
        match s {
            XM => (0..self.ny).map(|j| self.idx(0, j)).collect(),
            XP => (0..self.ny).map(|j| self.idx(self.nx - 1, j)).collect(),
            YM => (0..self.nx).map(|i| self.idx(i, 0)).collect(),
            _ => (0..self.nx).map(|i| self.idx(i, self.ny - 1)).collect(),
        }
    }
}
