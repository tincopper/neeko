# 外部 Provider 域（GitLab / Linear）

> 落点：`src-tauri/src/integrations/`（Linear）、`src-tauri/src/platform/secret_store/`
> （凭据端口 + OS keychain 适配器）、`src-tauri/src/common/git/glab.rs` 与
> `src-tauri/src/common/git/pr/gitlab.rs`（GitLab CLI）、
> `src/features/work-items/providers/`、`src/features/settings/`、
> `src/shared/api/integrationsApi.ts`（前端）。

---

## 1. Scope / Trigger

新增一个「外部 Provider」时需要回答三个问题：凭据谁管、状态从哪来、数据怎么进 Tasks。
本文件记录 GitLab（`glab` CLI）与 Linear（Personal API Key）两个已落地实现的判据。

## 2. Signatures

```rust
// 凭据端口（唯一入口）—— 住在 platform::secret_store，与适配器同域
pub trait SecretStore: Send + Sync {
    fn get(&self, account: &str) -> Result<Option<String>, SecretError>;
    fn set(&self, account: &str, secret: &str) -> Result<(), SecretError>;
    fn delete(&self, account: &str) -> Result<(), SecretError>;
}
pub const SERVICE: &str = "com.neeko.desktop.integrations";
pub const LINEAR_ACCOUNT: &str = "linear.api_key";

// 同步端口 → 阻塞池的唯一适配点（integrations::linear 内部）
trait SecretStoreExt {
    async fn read(&self, account: &str) -> Result<Option<String>, SecretError>;
    async fn write(&self, account: &str, secret: &str) -> Result<(), SecretError>;
    async fn remove(&self, account: &str) -> Result<(), SecretError>;
}

// 非敏感状态（跨 IPC；**没有 token 字段**）
pub enum IntegrationState { NotConfigured{message}, Connected{account_label}, Invalid{message}, Error{message} }

// 命令（薄层，**四个都是 async + Result**）
linear_status() -> Result<IntegrationState, AppError>
linear_connect(api_key: String) -> Result<IntegrationState, AppError>
linear_disconnect() -> Result<IntegrationState, AppError>   // 幂等
linear_list_work_items(limit: Option<u32>) -> Result<Vec<LinearIssue>, AppError>

// GitLab：机器级探测 + 按仓库路由的只读列表
is_glab_installed_command() -> bool
is_glab_authenticated_command() -> bool
list_prs_command(workspace, state, limit)          // dispatch 按 remote 选 GitHub / GitLab
```

前端薄封装：`features/git/api/glabCli.ts`、`shared/api/integrationsApi.ts`（机器级凭据通道，
Settings 与 Tasks 共消费）、`features/work-items/providers/gitlabMr.ts`、
`features/settings/hooks/useIntegrations.ts`。

## 3. Contracts

1. **凭据只进 OS keychain**。`config.json`、SQLite 普通列、`cache_entries`、localStorage、
   React store、日志、Tauri 返回值、错误字符串一律不得出现 API Key。
   `IntegrationState` 类型层就没有密钥字段 —— 想泄漏得先改类型。
2. **验证成功才写入**。`linear_connect` 先打 `viewer`，成功后才 `set`；失败保留旧密钥。
   空 key 直接拒绝且不触碰存储。
3. **`disconnect` 幂等**：删除不存在的条目是成功。
4. **无密钥不发请求**：`list_work_items` 在未配置时返回 `NotConfigured`，绝不发匿名请求。
5. **错误脱敏**：只带状态码 + 归一化分类（`classify_linear_error`），原始 body 不进错误串。
6. **keychain 不可用不回退明文，也不静默回退内存**：
   - Linux 无 Secret Service 时返回 `Error` 状态；
   - **非 macOS/Linux/Windows 的目标**编进 `platform::secret_store::unsupported`，三方法一律
     `Err(Unavailable)`。绝不让 `keyring` crate 落到它自带的 mock 后端（进程内 HashMap：写入
     成功、重启即失、无任何错误）。
   - 因此 `Cargo.toml` **不声明**无特性的裸 `keyring`，只在三个 target 段带后端特性声明。
7. **阻塞的 keychain 调用必须过阻塞池**：端口是同步 trait（OS API 就是阻塞的），
   `integrations::linear` 的每个入口经 `SecretStoreExt` 落到 `spawn_blocking`。
   命令层全部是 `async` —— 同步 `#[tauri::command]` 在主线程跑，一次 keychain 往返就能让
   UI 事件循环停摆。
8. **wire 字段名必须是 camelCase**：`#[serde(tag = "kind", rename_all = "camelCase",
   rename_all_fields = "camelCase")]`。`rename_all` 只改 variant 名，少了 `rename_all_fields`
   时 `account_label` 会以 snake_case 上线而 TS 声明 `accountLabel` —— 前端读 `undefined`，
   静默丢账户名（判据 `serializes_camel_case_fields`）。
9. **测试注入内存实现（构造期，不是装完再换）**：`isolated_state` 经
   `AppStateWrapper::new_with_deps_for_test` 注入 `InMemorySecretStore`，与生产走同一条
   `assemble`。`secret_store` 是**私有字段 + 读接口** —— 运行期不允许被中途替换
   （否则「这份 state 用哪个凭据后端」在两次赋值之间不确定）。
10. **GitLab 凭据归 CLI**：Neeko 不读 `glab` token；只探测 installed/authenticated。
11. **机器级探测不下发工作目录**：`GlabCli::machine`（`repo_path = None`）。传空路径会让执行层
   真的 `current_dir("")`，Local 直接 `ENOENT` —— 结果是「本机装了 glab，Neeko 永远说没装」。
12. **GitLab 列表按仓库路由**：`list_prs_command` 由后端按 remote 解析 provider；
   前端只在 `git_info.git_provider === 'GitLab'` 时请求，避免拿 GitHub 的 PR 填 GitLab 段。
13. **只读**：GitLab provider 的写方法一律 `bail!("{READ_ONLY}")`；Linear 无写命令。
    **不返回 `Ok(vec![])`** —— 空列表会让筛选器渲染成「这个仓库没有任何作者」，
    那是一个看起来正常、实际在说谎的状态。

## 4. Validation & Error Matrix

| 条件 | 行为 |
| --- | --- |
| Linear key 为空/空白 | `Invalid`，不写 keychain |
| `viewer` 返回 401/403 | `Invalid`，旧密钥保留 |
| Linear 5xx / 429 | `Error`（带状态码，不含 body） |
| keychain 读失败 | `Error`，不当作「未配置」 |
| 目标平台无凭据后端 | `Error`（`Unavailable`），不静默回退内存 |
| `glab` 未安装 | blocked + 安装提示 |
| `glab` 未登录 | blocked + `glab auth login` 提示 |
| 探测抛错 | blocked（不把失败当「已登录」） |
| 当前仓库不是 GitLab | 不请求列表（宿主判 `git_provider`） |

## 5. Good / Base / Bad Cases

- Good：connect 成功 → keychain 有值 → Tasks 能拉到 Linear issues。
- Base：未配置 → Settings 显示 Not configured，Tasks 不请求。
- Bad：把 key 存进 `config.json`；或 `linear_status` 返回 token 供前端「显示」；
  或在 keychain 不可用时回退到文件存储。

## 6. Tests Required

- `secret_store`：内存实现往返 / 幂等删除 / account 隔离。
- `linear`：空 key 不写、未配置不发请求、401/403→Invalid、5xx 不含 body、
  展示名脱敏、query 有界、状态序列化不含密钥字段、**wire 键是 `accountLabel`**、
  **无 runtime 时存取必须 panic**（证明真的走了阻塞池）。
- `glab`：错误分类、JSON 映射（缺字段降级）、state 词表归一、`--per-page` 边界、
  **机器级构造不下发工作目录**、**长输出按字符截断不 panic**。
- 前端：Provider 顺序（无 Jira/Bitbucket）、不读 activeProject、blocked 原因可见、
  GitHub 开关共享 key、Linear token 提交后清空且不入 DOM、Check again 重探全部。

## 7. Wrong vs Correct

```rust
// Wrong：把密钥写进普通配置
let mut config = storage.load_config()?;
config["linearApiKey"] = json!(api_key);

// Correct：端口写入 keychain，返回值只有非敏感状态
LinearClient::new(store).connect(&api_key).await  // → IntegrationState
```

```tsx
// Wrong：组件自己持有密钥快照
const [savedKey, setSavedKey] = useState('');

// Correct：提交即清空，store 只存非敏感状态
await connectLinear(apiKey); setApiKey('');
```

---

## 8. 三个 Provider 在 Tasks 看板的接入差异

| Provider | 触发条件 | 数据范围 | 是否可写 |
| --- | --- | --- | --- |
| GitHub | 用户打开开关 + `gh` ready | 当前 Workspace 仓库的 PR | 只读（本期） |
| GitLab | `git_provider === 'GitLab'` + `glab` ready | 当前 Workspace 仓库的 MR | 只读 |
| Linear | keychain 有可用密钥 | **账户级** issue，不绑项目 | 只读 |

三者的差异是结构性的，不是实现偷懒：

- GitHub/GitLab 的读取锚点是**仓库**（`WorkspaceSession`），所以换 worktree 会换列表；
- Linear 的 issue 挂在 team/project 上，与 Git 仓库无关，所以 `fetchLinearIssues` **不收**
  `workspace` —— 给它塞一个会让「换 worktree 换 issue」这种不成立的行为看起来成立；
- Linear 未配置密钥时前端**不请求**（后端也不发匿名请求），错误横幅显示可读原因。

映射契约（`viewModel.ts`）：

- `prStage` / `linearStateToStage` 都必须把任何状态落进某一列 —— 掉出看板的卡片在界面上
  与「不存在」无法区分。Linear 的状态名用户可自定义，所以按关键字归类而非枚举匹配。
- Linear **有** `updatedAt`，照实传；PR/MR 没有，用 `createdAt` 而不是 `Date.now()`。
- `projectId` 对外部工作项恒为空串：它们不属于任何 Neeko 项目库。

错误横幅：三条 provider 错误只显示**第一条**（带 provider 名字），一个按钮一起重拉
（`useProviderErrors`）—— 拼三条没人读完，而重试入口只有一个。

---

## 9. CLI 安装 / 登录指引（2026-11-26 补）

Provider 不可用时，卡片必须给出**官方**安装链接与登录命令原文：

| CLI | 安装链接 | 登录命令 |
| --- | --- | --- |
| GitHub | `https://cli.github.com/` | `gh auth login` |
| GitLab | `https://gitlab.com/gitlab-org/cli#installation` | `glab auth login` |

契约：

1. URL 与命令原文是**常量**（`git/api/githubCli.ts`、`git/api/glabCli.ts`），不在组件里散写。
2. Neeko **不执行**安装或 `auth login`：两者都要交互（包管理器选择、浏览器授权），
   替用户跑在后台等于让失败变成静默。
3. 链接走 `openInDefaultBrowser`（Tauri 命令，含 scheme 校验），不用 `<a href>` 裸跳 ——
   裸跳会把 webview 带走。
4. 指引只在 `status !== 'ready'` 时出现：已就绪还显示「请安装」会让用户以为没装上。
5. 复制失败**不显示 Copied**：没复制成功还提示成功，比不给按钮更糟。
