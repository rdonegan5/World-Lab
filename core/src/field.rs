//! Field registry: every field a domain produces or needs, by name, with its unit and where on the grid
//! it lives. Coupling between domains reads and writes registry fields only, so a domain never has to
//! know another domain's types (heat → thermal strain, a heat source into groundwater, ...).
//!
//! Names are "domain/quantity" (`heat/temperature`, `elec/potential`, `flow/u`), so two domains never
//! clash; a coupling maps one name onto another. Values are SI, NaN where the field does not exist
//! (outside a body, inside a conductor).

use crate::cells::CellGrid;

/// Where a field's values sit.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Location {
    /// one value per cell centre (nx·ny)
    Cell,
    /// one value per vertical face, normal to x ((nx+1)·ny)
    FaceX,
    /// one value per horizontal face, normal to y (nx·(ny+1))
    FaceY,
    /// one value per grid node ((nx+1)·(ny+1))
    Node,
}

impl Location {
    /// number of values on grid g
    pub fn len(self, g: &CellGrid) -> usize {
        match self {
            Location::Cell => g.nx * g.ny,
            Location::FaceX => (g.nx + 1) * g.ny,
            Location::FaceY => g.nx * (g.ny + 1),
            Location::Node => (g.nx + 1) * (g.ny + 1),
        }
    }
}

/// What a field is: name, SI unit and location.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FieldInfo {
    pub name: &'static str,
    pub unit: &'static str,
    pub loc: Location,
}

impl FieldInfo {
    pub const fn new(name: &'static str, unit: &'static str, loc: Location) -> FieldInfo {
        FieldInfo { name, unit, loc }
    }
}

/// The fields of one scene, all on the same grid.
#[derive(Clone, Debug)]
pub struct Registry {
    pub grid: CellGrid,
    fields: Vec<(FieldInfo, Vec<f64>)>,
}

impl Registry {
    pub fn new(grid: CellGrid) -> Registry {
        Registry { grid, fields: vec![] }
    }

    /// Store (or replace) a field. Its length must match its location on this grid.
    pub fn put(&mut self, info: FieldInfo, data: Vec<f64>) -> Result<(), String> {
        let want = info.loc.len(&self.grid);
        if data.len() != want {
            return Err(format!("field {}: {} values, its location needs {}", info.name, data.len(), want));
        }
        match self.fields.iter_mut().find(|(i, _)| i.name == info.name) {
            Some(slot) => *slot = (info, data),
            None => self.fields.push((info, data)),
        }
        Ok(())
    }

    pub fn get(&self, name: &str) -> Option<&[f64]> {
        self.fields.iter().find(|(i, _)| i.name == name).map(|(_, d)| d.as_slice())
    }

    pub fn get_mut(&mut self, name: &str) -> Option<&mut Vec<f64>> {
        self.fields.iter_mut().find(|(i, _)| i.name == name).map(|(_, d)| d)
    }

    pub fn info(&self, name: &str) -> Option<FieldInfo> {
        self.fields.iter().find(|(i, _)| i.name == name).map(|(i, _)| *i)
    }

    /// every field's description, in the order they were first stored
    pub fn list(&self) -> Vec<FieldInfo> {
        self.fields.iter().map(|(i, _)| *i).collect()
    }

    pub fn remove(&mut self, name: &str) -> Option<Vec<f64>> {
        let k = self.fields.iter().position(|(i, _)| i.name == name)?;
        Some(self.fields.remove(k).1)
    }

    pub fn len(&self) -> usize {
        self.fields.len()
    }

    pub fn is_empty(&self) -> bool {
        self.fields.is_empty()
    }
}
