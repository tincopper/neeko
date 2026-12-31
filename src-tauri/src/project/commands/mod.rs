//! Tauri commands for project lifecycle management.
//!
//! Commands are split by responsibility while preserving the public
//! `crate::project::commands::<name>` paths used by the invoke handler.

mod activation;
mod connection;
mod lifecycle;
mod view;

#[cfg(test)]
mod tests;

pub use activation::*;
pub use connection::*;
pub use lifecycle::*;
pub use view::*;
