# 键盘快捷键

> **唯一事实源**：`src/shared/utils/shortcutRegistry.ts` 的 `defaultBinding` 字段
> （运行时展示与可改绑定在设置面板，处理逻辑在 `src/shared/hooks/useKeyboardShortcuts.ts` 按 `id` 分派）。
>
> 本文档**不复制绑定表**。历史上这张表抄在根 `AGENTS.md` 里，与代码漂移了 3 项仍未被发现
> （见下），任何静态副本都会重演同样的失效。需要全量清单时读注册表，或在设置面板查看。

## 与旧 `AGENTS.md` 表格的差异（2026-09-25 核对）

移入本文档时逐条比对了 `shortcutRegistry.ts`，旧表 7 行中有 3 行已不成立：

| 旧表声称 | 实际 | 依据 |
| --- | --- | --- |
| `Ctrl+R` 手动刷新终端 | **`Ctrl+Alt+R`**（`refreshTerminal`） | `defaultBinding: 'Ctrl+Alt+R'` |
| `Ctrl+Alt+T` / `Ctrl+W` 打开/关闭副终端 | `Ctrl+W` 现为 **`closeTab`（关闭标签页）**；注册表中不存在 `Ctrl+Alt+T` | `closeTab.defaultBinding` |
| `Escape` 关闭设置面板 | 注册表无此绑定，由设置面板组件自行处理，无法从注册表确认 | — |

仍然成立的 4 项：`Ctrl+[1-9]` 跳转第 N 个项目（`switchProject`）、`Ctrl+Q` 循环切换项目
（`cycleProject`）、`Ctrl+O` 在 IDE 中打开（`openIde`）、`Ctrl+N` 循环切换 Worktree
（`cycleWorktree`）。

## 给改绑定者的提醒

新增或修改绑定只改 `shortcutRegistry.ts`；不要在组件里再写一份 key 字符串判断 —— 那会让设置面板显示
与实际行为分叉，且 `category` 冲突（如 Dock 默认值刻意避开 `Ctrl+1..9` 的项目跳转）无法被集中校验。

## 代码编辑器内（CodeMirror）

> 下表（缩进 / 多光标 / 行操作）由编辑器扩展承担，**不在** `shortcutRegistry` 里（不是应用级动作）。
> 例外是下一小节的 LSP 跳转键位：它们**在**注册表里，但同样只作用于编辑器内。

| 动作 | 绑定 |
| --- | --- |
| 插入缩进（无选区）/ 整块缩进（有选区） | `Tab` |
| 反缩进 | `Shift+Tab` |
| 加光标（多光标） | `Alt/Option + 点击` |
| 列选择 | `Alt/Option + 拖动` |
| 选中下一个相同词 | `⌘D` / `Ctrl+D` |
| 移动行 | `Alt+↑` / `Alt+↓` |
| 复制行 | `Shift+Alt+↑` / `Shift+Alt+↓` |
| 删除行 | `⌘⇧K` / `Ctrl+Shift+K` |
| 跳定义 | `⌘/Ctrl + 点击`（保留；⌘ 不再加光标） |

### 选中代码 → Ask AI（编辑器内）

选中非空文本后出现紧凑胶囊（`✦ Ask AI │ 复制 │ 关闭`）；键盘入口与展开/发送键位：

| 动作 | 绑定 |
| --- | --- |
| 展开 Ask AI 面板（选中代码后） | `⌘K` / `Ctrl+K`（**仅选区非空时**拦截，空选区保留默认行为） |
| 发送输入的问题 | `⌘↵` / `Ctrl+↵` |
| 收起面板回到胶囊 → 再按一次关闭工具栏 | `Esc`（两级；第一级保留选区） |

> 实现落点：`src/features/editor/selection-ai/askSelectionKeymap.ts`（`Mod-k`，经
> `useEditorExtensions` 的 keymap 装配，处理器走稳定 ref）+ `SelectionToolbar` 的两态容器。
> 面板内目标 / Agent / 模型选择与「自动发送」开关见 `components/selection-ai/`。

**缩进宽度**：打开文件时检测现有缩进（Tab / 2 / 4 / 8 空格）；检测不出时按语言惯例兜底
（Java/Rust/Python 等 4 空格，Go/Makefile 用 Tab，其余 2 空格）。不做 `.editorconfig`。

**macOS 例外**：焦点在代码编辑器内时，`Option+←/→` 是原生「按词移动」而不是切换标签页；
焦点在终端或其它面板时仍按全局绑定切换标签页。

### 接口 ↔ 实现跳转（LSP，编辑器内，IDEA 同键）

| 动作 | 绑定 | 行为 |
| --- | --- | --- |
| Go to Implementation（接口/抽象方法 → 实现） | `⌘⌥B` / `Ctrl+Alt+B`（`gotoImplementation`） | 0 个实现静默；1 个直接跳；多个开候选列表（↑↓ 选择、`↵` 跳转、`⎋` 关闭） |
| Go to Super Method（实现 → 接口/trait） | `⌘U` / `Ctrl+U`（`gotoSuperMethod`） | 策略来自后端插件数据：Go 走反向 `implementation`，Rust 定位 `impl` 头部的 trait 名再跳定义，其余语言默认无此入口（按键无反应） |

两条键位在 `shortcutRegistry.ts` 里（`category: editor`），由 CodeMirror keymap 承担，不进全局
handler；反向策略是插件字段（`implementation_reverse`），不在前端按语言分支。跳转一律走
`NavigateGoal`（项目外 / `jdt://` 目标由后端 preauth 记账保证可读）。

### 跨文件符号搜索（LSP，编辑器内）

| 动作 | 绑定 | 行为 |
| --- | --- | --- |
| Go to Symbol | `⌘T` / `Ctrl+T`（`gotoSymbol`） | 输入符号名（Java 类、Go struct、Rust trait 等）→ `workspace/symbol` 搜索 → 选中跳转；覆盖当前项目与服务器能索引到的外部库 |

- 空 query 不发请求；输入停顿 200ms 后查询，旧结果不会覆盖新 query。
- 结果最多展示 200 项；后端因不同目标 URI 上限截断时提示「refine your query」。
- 项目内结果走普通编辑；外部库结果只读打开（后端 preauth 记账）；Java `jdt://` 目标经 `java/classFileContents` 打开。
- 该键位由 CodeMirror keymap 承担，不进全局 handler。

## Debug 面板快捷键（面板级，非全局）

| 动作 | 绑定 |
| --- | --- |
| Resume / Continue | `F9` |
| Pause | `F6` |
| Stop | `Ctrl+F2` |
| Step Over | `F8` |
| Step Into | `F7` |
| Step Out | `Shift+F8` |
| Rerun | `Ctrl+F5` |

默认值取 **IntelliJ IDEA** 键位，与仓库其它默认值（`F12` 跳定义、`Alt+Left` 切 tab、
`Ctrl+Alt+Left` 后退）同源。VS Code 是另一套：`F5` / `F10` / `F11` / `Shift+F11` /
`Shift+F5` / `Ctrl+Shift+F5`，可在设置面板「Debug」分组自行改绑。

（macOS 上 chord 里的 `Ctrl` 显示为 `⌘`、`Shift` 显示为 `⇧`，按钮提示按平台渲染。）

**作用域**：只在 Debug 面板可见 **且** 当前项目有选中 session 时生效；焦点在输入框 / 有
modal / 设置页 / quick-open 时不响应。动作当前不可执行时**不吞键**（把默认行为还回去）。

**为什么不在全局白名单里**（`GLOBAL_ACTION_IDS`）：

- 前提相反 —— 全局动作要求「面板不可见时也成立」，Debug 动作没有 session 就没有目标；
- `F7`–`F9` 在浏览器 / webview 有默认行为（插入符浏览等），全局注册会在用户浏览文件时无声劫持。

护栏：`src/shared/hooks/__tests__/shortcutGlobalScope.test.ts`（按 `category` 判定，
新增面板级类别时自动覆盖）。改绑在设置面板「Debug」分组内完成。
