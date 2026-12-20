use std::collections::HashMap;
use std::sync::Arc;

use super::provider::DebugBuildProvider;
use crate::dap::attempts::types::DebugLanguage;

/// Composition-root owned provider registry. The orchestrator depends on this
/// abstraction rather than constructing concrete language providers itself.
#[derive(Default)]
pub(crate) struct BuildProviderRegistry {
    providers: HashMap<DebugLanguage, Arc<dyn DebugBuildProvider>>,
}

impl BuildProviderRegistry {
    pub(crate) fn register(
        &mut self,
        language: DebugLanguage,
        provider: Arc<dyn DebugBuildProvider>,
    ) {
        self.providers.insert(language, provider);
    }

    #[must_use]
    pub(crate) fn get(&self, language: DebugLanguage) -> Option<Arc<dyn DebugBuildProvider>> {
        self.providers.get(&language).cloned()
    }
}
