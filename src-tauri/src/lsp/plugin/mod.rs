//! Language server plugin system.
//!
//! - [`types`] — descriptors & settings (no language table)
//! - [`registry`] — registration + extension routing
//! - [`builtins`] — one module per language / family (extensible inventory)

pub mod builtins;
pub mod registry;
pub mod types;

pub use registry::{DetectionMarker, LspPluginRegistry};
pub use types::{
    CustomLspServerConfig, ExternalRootKind, ExternalRootProbe, ExternalRootProbeOp,
    ImplementationReverse, LspAutoStart, LspExtensionConflict, LspExtensionMapEntry,
    LspInstallMethod, LspPlugin, LspServerTuning, LspSettings, RootScope,
};
