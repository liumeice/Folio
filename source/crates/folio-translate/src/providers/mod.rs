//! Provider 工厂与公共模块。

pub mod engine;
pub mod http;
pub mod llm;
pub mod ollama;
pub mod prompt;

use crate::{ProviderKind, ProviderProfile, Result, TranslationError, TranslationProvider};

pub fn make_provider(profile: &ProviderProfile) -> Result<Box<dyn TranslationProvider>> {
    match profile.kind {
        ProviderKind::Llm => Ok(Box::new(llm::LlmProvider::new(profile.llm()?)?)),
        ProviderKind::Engine => Ok(Box::new(engine::EngineProvider::new(profile.engine()?)?)),
        ProviderKind::Ollama => Ok(Box::new(ollama::OllamaProvider::new(profile.ollama()?)?)),
    }
}

pub fn require_secret(ctx: &crate::ProviderContext) -> Result<&str> {
    ctx.secret
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| TranslationError::new("NO_SECRET", format!("provider {} requires an API key", ctx.profile.id)))
}
