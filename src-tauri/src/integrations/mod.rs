//! External provider integrations (credentials + connection state).
//!
//! 目前只有 Linear（Personal API Key）。GitLab 走 `glab` CLI，凭据由 CLI 自己管理，
//! 因此不在本域。
//!
//! 凭据端口与 OS keychain 适配器住在 `platform::secret_store`（平台差异集中化）；
//! 本域只消费端口。

pub mod commands;
pub mod linear;
