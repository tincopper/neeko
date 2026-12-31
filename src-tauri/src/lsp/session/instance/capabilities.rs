//! 能力声明与 `initialize` 载荷：客户端 capabilities、插件扩展合并、响应解析。
//!
//! 语言差异只作为 [`LspPlugin`] 字段消费（红线 15），本模块不按语言名分支。

use anyhow::Result;
use lsp_server::Message;
use serde_json::Value;

use crate::lsp::plugin::LspPlugin;

/// Client capabilities advertised to the language server during `initialize`.
///
/// `completionItem.snippetSupport: true` lets servers return snippet-format
/// `insertText` (e.g. `foo(${1:param1}, ${2:param2})`) so accepting a function
/// completion auto-fills its parameters with tab-stop placeholders
/// (IDEA-style), instead of inserting only the bare function name.
///
/// `completionItem.documentation: true` asks servers to include per-item
/// documentation in completion responses — the info panel's docs section
/// ("function documentation hints") depends on it.
///
/// `completionItem.resolveSupport.properties: ["additionalTextEdits"]` declares
/// we can fetch auto-import edits later via `completionItem/resolve` — every
/// mainstream LSP client declares this for every server. Servers react
/// differently and all three reactions are handled by one generic consumer
/// (`src/features/lsp/hooks/lspCompletionResolve.ts`), hence it is declared
/// globally rather than per plugin (measured 2026-09-19, same probe/scenario):
///   - rust-analyzer 1.97.1: without it, **every** flyimport candidate is
///     dropped (no `HashMap` in the list at all); with it, candidates appear
///     and the `use …;` edit moves to `completionItem/resolve`
///   - jdtls 1.61.0: without it, import edits arrive inline (33/33); with it,
///     they move to resolve too (returns `import java.awt.List;`)
///   - gopls v0.23.0: always inline, unaffected by the declaration
///
/// `documentation`/`detail` are deliberately NOT listed — including them makes
/// servers defer docs as well, rendering the info panel empty until resolve.
pub(crate) fn build_client_capabilities() -> Value {
    serde_json::json!({
        "textDocument": {
            "hover": { "contentFormat": ["markdown", "plaintext"] },
            "definition": { "linkSupport": true },
            // `implementation`：接口 ↔ 实现跳转（`lsp_go_to_implementation`）。
            // `linkSupport` 声明我们消费 `LocationLink` 形态（`targetUri` /
            // `targetRange` / `targetSelectionRange`，由 `UnifiedLocation` 归一）。
            // 红线 14：声明与消费者同 diff；**不**声明 `typeHierarchy` ——
            // rust-analyzer 不支持（实测 `unknown request`），全局声明就是假声明。
            "implementation": { "linkSupport": true },
            "references": {},
            "completion": { "completionItem": { "snippetSupport": true, "documentation": true, "documentationFormat": ["markdown", "plaintext"], "resolveSupport": { "properties": ["additionalTextEdits"] } } },
            "codeAction": {
                // `codeActionLiteralSupport`：声明我们消费结构化 CodeAction（带 `edit` 的
                // quickfix，经 `groupQuickFixActions` 铺进菜单）。**不声明** `resolveSupport`：
                // 本栈没有 `codeAction/resolve` 通道，声明会让 jdtls 把 edit 全部推迟到
                // resolve（同 `resolveAdditionalTextEditsSupport` 事故，2026-09-18）。
                "codeActionLiteralSupport": { "codeActionKind": { "valueSet": ["quickfix", "source"] } }
            }
        },
        "workspace": { "workspaceFolders": true, "configuration": true, "didChangeConfiguration": { "dynamicRegistration": false } },
        "window": { "workDoneProgress": true }
    })
}

/// Merge a plugin's extra client capabilities **over** the base set (top-level keys).
///
/// 用于服务端专属能力：rust-analyzer 的 `experimental.runnables` 只有客户端在
/// `capabilities.experimental.runnables.kinds` 声明后才应答（实测 1.97.1）。按插件声明
/// 而不是全局注入 —— 其它语言（gopls / jdtls）的 initialize 载荷保持逐字节不变。
///
/// 合并语义：顶层 key 浅合并（同名 key 由插件覆盖）。`None` → 原样返回（逐字节不变）。
pub(crate) fn merge_client_capabilities(mut base: Value, plugin: &LspPlugin) -> Value {
    let Some(extra) = plugin.client_capabilities.clone() else {
        return base;
    };
    match (base.as_object_mut(), extra.as_object()) {
        (Some(base_obj), Some(extra_obj)) => {
            for (k, v) in extra_obj {
                base_obj.insert(k.clone(), v.clone());
            }
            base
        }
        // 非对象形态无法浅合并 → 退回基础集（不猜语义）。
        _ => base,
    }
}

/// Build the `initializationOptions` payload for a plugin, or `None` when the
/// plugin declares neither options nor extended capabilities — callers must
/// then omit the key entirely (an empty `{}` would be a gratuitous change to
/// every other language's initialize payload).
pub(crate) fn init_options_for(plugin: &LspPlugin) -> Option<Value> {
    // 运行时提供者优先：载荷可能依赖"此刻磁盘上是否已有某文件"（jdtls 的 bundles）。
    let base = plugin
        .initialization_options_provider
        .map(|provider| provider())
        .or_else(|| plugin.initialization_options.clone());
    if base.is_none() && plugin.extended_client_capabilities.is_none() {
        return None;
    }
    Some(merge_extended_client_capabilities_into_init_options(
        base.unwrap_or_else(|| serde_json::json!({})),
        plugin,
    ))
}

/// Merge plugin-declared `extendedClientCapabilities` into `initializationOptions`.
///
/// JDT 只从 `initializationOptions.extendedClientCapabilities` 读取（见
/// plugin/builtins/java.rs），`capabilities` 下的同名字段它永远看不见。
/// Only plugins that declare them (currently java/jdtls) gain the extra key;
/// all other languages get the input back byte-identical. Non-object input
/// with declared caps cannot be merged, so a fresh object holding only the
/// extra key is returned instead.
pub(crate) fn merge_extended_client_capabilities_into_init_options(
    mut init_options: Value,
    plugin: &LspPlugin,
) -> Value {
    match plugin.extended_client_capabilities.clone() {
        Some(extra) => match init_options.as_object_mut() {
            Some(obj) => {
                obj.insert("extendedClientCapabilities".into(), extra);
                init_options
            }
            None => serde_json::json!({ "extendedClientCapabilities": extra }),
        },
        None => init_options,
    }
}

/// When the server answered with an error (e.g. typescript-language-server
/// failing to locate a TypeScript installation), the server's own message is
/// surfaced instead of a bare "has no result", so the real cause is visible.
pub(crate) fn parse_initialize_response(msg: Message) -> Result<Value> {
    match msg {
        Message::Response(resp) => {
            if let Some(err) = resp.error {
                anyhow::bail!(
                    "LSP initialize failed: [{code}] {message}",
                    code = err.code,
                    message = err.message
                );
            }
            resp.result
                .ok_or_else(|| anyhow::anyhow!("LSP initialize response has no result"))
        }
        _ => anyhow::bail!("LSP initialization: unexpected message type"),
    }
}
