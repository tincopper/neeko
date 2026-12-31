//! 远程主题文件与项目配置安装。

use crate::common::executor::ssh_auth;
use crate::theme::common;

/// 安装远程主题文件和项目配置
/// 每个操作使用独立的 channel（SSH channel 只能 exec 一次）
pub(super) async fn setup_remote_theme(
    session: &russh::client::Handle<ssh_auth::Client>,
    project_path: &str,
) {
    let theme = match common::read_neeko_theme() {
        Some(t) => t,
        None => return,
    };

    for s in crate::theme::service::ThemeStrategy::all() {
        // channel: 安装主题文件到远程 ~/.config/{opencode,pi}/
        match session.channel_open_session().await {
            Ok(mut ch) => {
                if let Err(e) = s.install_remote_files(&mut ch).await {
                    log::warn!(
                        "[SSH] Failed to install remote {} theme files: {}",
                        s.name(),
                        e
                    );
                }
                let _ = ch.close().await;
            }
            Err(e) => {
                log::warn!(
                    "[SSH] Failed to open channel for {} theme install: {}",
                    s.name(),
                    e
                );
            }
        }

        if !s.is_enabled() {
            continue;
        }

        // channel: 写入项目级配置到远程 .opencode/tui.json 或 .pi/settings.json
        match session.channel_open_session().await {
            Ok(mut ch) => {
                if let Err(e) = s.write_remote_config(&mut ch, project_path, &theme).await {
                    log::warn!("[SSH] Failed to write remote {} config: {}", s.name(), e);
                }
                let _ = ch.close().await;
            }
            Err(e) => {
                log::warn!(
                    "[SSH] Failed to open channel for {} config: {}",
                    s.name(),
                    e
                );
            }
        }
    }
}
