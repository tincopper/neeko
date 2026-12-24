# Neeko — 领域术语（中文）

> 与 [`CONTEXT.md`](CONTEXT.md) 同义：本文件是术语表的中文版，**不写类型定义与模块树**。
> 架构骨架见 [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)，分层与依赖规则见
> [`docs/neeko-development-spec.md`](docs/neeko-development-spec.md)，术语的跨栈寻址契约见
> [`docs/domain-model.md`](docs/domain-model.md)，模块清单以 `ls src-tauri/src` 与
> `.trellis/spec/{backend,frontend}/directory-structure.md` 为准。

---

## 项目（Project）

被 Neeko 跟踪的工作目录，三态：

| 术语 | 范围 | 生命周期 |
| --- | --- | --- |
| **本地项目** | 本机文件系统目录，带有与项目一同创建的主终端 | 持久化（`sessions.json`） |
| **WSL 项目** | WSL 发行版内的目录；终端 1:N、按标签页按需创建 | 持久化 |
| **远程项目** | SSH 服务器上的目录；终端 1:N、按需创建 | 持久化 |

前端另有**统一项目**视图：把三态压平成单一接口，供跨类型操作（Git、文件浏览）使用。

## Agent

在终端内运行的 AI CLI（opencode / claude-code / gemini / codex / qoder / codebuddy）。内置 Agent 预配置，
自定义 Agent 由用户定义。

## IDE

受配的代码编辑器，记录启动命令。可在「打开方式」中按项目所选 IDE 启动。

## Skill / Tag Group

**Skill** 是含 `SKILL.md` 的可复用能力目录，来源为 **本地目录 / Git 仓库 / Marketplace**；安装后在
`~/.neeko/skills/` 集中管理，经 symlink 或 copy 同步到各 Agent 的工具目录。
**Tag Group** 是按角色聚合 Skill 的分组，组内 Skill 继承启停状态，可绑定到具体项目或全局。

## 终端（Terminal）

全栈交互壳：前端 xterm.js + 后端 PTY/SSH 进程 + 缓存条目（切标签页时 DOM detach/reattach）。
创建即三层同建，销毁即三层同拆。后端实体旧称 `TerminalSession`，规范术语是 **Terminal**。

- **主终端**：项目的默认交互壳。
- **任务终端**：任务运行器以具体命令（而非 shell）拉起，由 `taskStore` 托管。
- **WSL / 远程终端**：打开对应标签页时按需创建，无持久 1:1 终端。

销毁缓存条目会强制干净重建 —— 任务运行器复用已结束的任务标签页时即用此手段。

## 标签页（Tab）/ 标签页组（Tab Group）

| 类型 | 内容 |
| --- | --- |
| `terminal` | xterm.js 里的 PTY 会话（可携带任务命令） |
| `file` | 文本文件编辑器 |
| `diff` | Git diff 视图 |
| `html-preview` | HTML 文件预览 |

提交历史**不是**中间区标签页，而是 Git 停靠面板（`gitControl`）下的 History 页。
**Tab Group** 是归属于单个项目的有序标签页集合，同一时刻只渲染活跃项目的组。

## 分屏（Editor Split）

中间区左右分屏成两个标签页组；标签页可**钉住**（pin）保持可见，另一侧照常导航。分屏比例与钉住状态
存于 dock store。

## 停靠面板（Dock Panel）

**Dock** 是规范术语（口语里的「侧栏 / 面板」），状态全在 `dockStore`：

- **左停靠**：项目侧栏（项目列表 + worktree 选择器），宽度按百分比持久化。
- **右停靠**：工具面板（Files / Git Control / Pull Requests / Browser / History / Skills）。

**Git Control**（`gitControl`）是唯一的 Git 停靠面板，内部两页：**Changes**（暂存、丢弃、提交表单）与
**History**（提交图 / 日志）。面板可见性、堆叠顺序与宽度存在 localStorage。

## Worktree

git worktree：把分支检出到独立目录。Neeko 跟踪**当前活跃** worktree 与每个项目已打开的 worktree 列表，
状态存于 session store。

## 任务运行器（Task Runner）

按项目配置的命令运行器。任务配置为持久化对象（名称 + 命令 + 作用域）；运行即以命令直接拉起终端标签页
（不经 shell）。已有运行中的任务标签页则聚焦，已结束则销毁旧缓存后重建。

## 浏览器（Browser）

内嵌 WebView 窗口。**元素拾取器**注入 JS，选中元素后经 `neeko://` 协议把 HTML 回传 Neeko。

## 连接上下文（Connection Context）

描述一次操作该派发到哪个后端的判别联合：**Local**（项目 ID）、**WSL**（发行版 + 路径）、
**Remote**（主机 / 端口 / 用户名 / 认证方式 + 路径）。跨类型 Git 命令工厂据此路由到
local / `wsl_*` / `remote_*` 变体，UI 不需要知道项目类型。

## 能力（Capabilities）

描述项目支持哪些操作的布尔集合（Git、文件浏览/编辑、提交信息生成等）。面板按能力判断显隐，
**不按项目类型分支**；能力由项目类型派生，运行期不变。

## 活跃项目（Active Project）

当前聚焦的项目：它的标签页组占据中间区、停靠面板可见；同一时刻只有一个。活跃项目 ID 持久化在 session store。

## Session（易混词）

「session」在两处无关语义上出现：

- **持久化后缀** —— `ProjectSession`、`WSLEntrySession`、`RemoteEntrySession` 等是落盘快照，后缀表示
  「持久化记录」。
- **运行时终端** —— 旧的 `TerminalSession` 是运行期对象，已更名为 **Terminal**。

`*Session` = 持久化记录；**Terminal** = 运行时壳。

## Session Store / Config

- **Session store**：`~/.neeko/sessions.json` —— 本地项目（含终端历史）、WSL 条目、远程条目、
  活跃项目 ID、侧栏宽度、worktree 状态。
- **Config**：`~/.neeko/config.json` —— 主题、字体、shell 路径、diff 模式、IDE / Agent 覆盖、快捷键。

## Watcher

监视被跟踪目录的文件系统变化，向前端发事件（`file-changed`、`file-tree-changed`、`git-status-diff`），
使 UI 无需轮询即可保持最新。
