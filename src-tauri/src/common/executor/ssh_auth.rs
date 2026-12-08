//! SSH authentication helpers for establishing authenticated connections.

use crate::common::connection::types::AuthMethod;
use anyhow::Result;
use russh::client;
use std::sync::Arc;

/// 连接池取用失败：区分「凭据缺失」与「建连失败」。
///
/// 调用方据此给出可行动的报错（缺凭据 → 提示输入；建连失败 → 显示网络/认证原因），
/// 而不是统一压成一句「SSH error」。
#[derive(Debug, thiserror::Error)]
pub enum PoolError {
    /// 凭据尚未提供（`AuthMethod::Unset`）：**没有发起任何网络连接**。
    #[error("{0}")]
    MissingCredentials(String),
    /// 建连 / 认证失败。
    #[error("{0}")]
    Connect(#[from] anyhow::Error),
}

/// SSH client handler that accepts all server keys.
pub struct Client;

impl client::Handler for Client {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        _server_public_key: &russh::keys::PublicKey,
    ) -> Result<bool, Self::Error> {
        Ok(true)
    }
}

/// 「缺凭据」的唯一措辞（`authenticate` 的 `Unset` 分支与建连前置判据共用）。
fn missing_credentials(username: &str) -> anyhow::Error {
    anyhow::anyhow!(
        "SSH credentials are required for {username}: none were provided (or they were not \
         remembered across restarts)"
    )
}

/// 建连**之前**的凭据判据：缺凭据时不去尝试网络连接。
///
/// 建连后才发现缺凭据的代价是「一个必然失败的 TCP/握手往返」+ 一条无法区分原因的
/// 网络错误（实测：`127.0.0.1:1` 上先撞 `Connection refused`，用户以为服务器挂了）。
fn ensure_credentials(username: &str, auth: &AuthMethod) -> Result<()> {
    if auth.is_unset() {
        return Err(missing_credentials(username));
    }
    Ok(())
}

/// Authenticate an existing SSH handle using the provided credentials.
///
/// [`AuthMethod::Unset`] 表示「此刻没有可用凭据」：**必须**在发起任何认证之前报错，
/// 绝不能回退成空密码登录 —— 那会把「用户还没输密码」变成一次静默的失败登录
/// （服务器侧留下失败记录，用户侧只看到笼统的 auth failed）。
pub async fn authenticate(
    session: &mut client::Handle<Client>,
    username: &str,
    auth: &AuthMethod,
) -> Result<()> {
    let auth_result = match auth {
        AuthMethod::Unset => return Err(missing_credentials(username)),
        AuthMethod::Password(password) => {
            session
                .authenticate_password(username, password.as_str())
                .await?
        }
        AuthMethod::KeyFile(key_path) => {
            let key_pair = russh::keys::load_secret_key(key_path, None)?;
            let key_with_hash = russh::keys::PrivateKeyWithHashAlg::new(Arc::new(key_pair), None);
            session
                .authenticate_publickey(username, key_with_hash)
                .await?
        }
        AuthMethod::KeyFileWithPassphrase {
            key_path,
            passphrase,
        } => {
            let key_pair = russh::keys::load_secret_key(key_path, Some(passphrase.as_str()))?;
            let key_with_hash = russh::keys::PrivateKeyWithHashAlg::new(Arc::new(key_pair), None);
            session
                .authenticate_publickey(username, key_with_hash)
                .await?
        }
    };

    if !auth_result.success() {
        return Err(anyhow::anyhow!("SSH authentication failed"));
    }

    Ok(())
}

/// Connect to an SSH server and authenticate. Returns the authenticated handle.
pub async fn connect_and_authenticate(
    host: &str,
    port: u16,
    username: &str,
    auth: &AuthMethod,
) -> Result<client::Handle<Client>> {
    ensure_credentials(username, auth)?;
    let config = Arc::new(client::Config::default());
    let mut session = client::connect(config, (host, port), Client).await?;
    authenticate(&mut session, username, auth).await?;
    Ok(session)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `Unset` 必须在**建连之前**就被拒绝，而不是拿空密码去试。
    ///
    /// 事故形态：把「尚未提供凭据」编码成 `Password("")` 时，认证层无从区分
    /// 「用户密码是空串」与「用户还没输」—— 它只会真的发一次空密码登录。
    /// 这里用 `127.0.0.1:1`（必然连不上）验证：错误必须来自凭据判据本身，
    /// 而不是来自网络层（否则说明它先尝试建连了）。
    #[tokio::test]
    async fn unset_credentials_are_refused_before_any_login_attempt() {
        let err = match connect_and_authenticate("127.0.0.1", 1, "dev", &AuthMethod::Unset).await {
            Ok(_) => panic!("Unset 必须报错"),
            Err(e) => e,
        };
        let message = err.to_string();
        assert!(
            message.contains("credentials are required"),
            "错误必须点明「缺凭据」而不是笼统的连接失败：{message}"
        );
        assert!(
            message.contains("dev"),
            "错误必须带上用户名，便于定位是哪个连接缺凭据：{message}"
        );
    }
}
