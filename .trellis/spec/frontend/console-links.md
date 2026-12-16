# Console 路径链接（Console Links）

> Task Console / Debug Console 的路径（含行号/列号）识别与跳转契约。
> 适用于任何「从输出文本跳到文件行」的入口；新增格式或接线面板前先读本文。

## 三层分工（单向依赖）

| 层 | 落点 | 职责 |
| --- | --- | --- |
| 纯解析 | `src/shared/utils/console-links/`（`types.ts` / `rules.ts` / `parse.ts`） | 单行文本 → `ConsoleLinkSpan[]`（`start/end/path/line/column`）；零 IO、零 store、零语言分支 |
| 校验/动作 | `src/features/quick-open/console-links/session.ts`（经 `@/features/quick-open` 门面导出 `createConsoleLinkSession`） | 归一 + 工作区范围/存在性校验 + 裸文件名索引匹配 + 打开/ reveal |
| 渲染/交互 | `src/shared/utils/console-links/xterm.ts`（Task Console）、`src/shared/components/ConsoleLinkText.tsx`（Debug Console） | 只消费 `ConsoleLinkSession` port 与 `parseConsoleLinks`，不写正则 |

- `shared/` 不得反向 import features；适配器只依赖 `ConsoleLinkSession` 接口（port）。
- 跨 feature 消费经 `@/features/quick-open` 门面（task / runner 都只走公开面）。

## 新增语言/工具格式

- 在 `rules.ts` 的 `CONSOLE_LINK_RULES` 追加一条声明式规则数据（`pattern` 用命名组：
  `path` 必填；`line` / `column` 可选；`link` 可选 = 下划线文本，缺省整段 match），并在
  `__tests__/parse.test.ts` 覆盖该格式与边界。
- **禁止**在解析/校验/适配器里按 `languageId` 分支：规则是语法数据，不是语言策略；引擎按
  `priority` 仲裁重叠区间并排除 URL 区间。
- 裸文件名（无目录）只有带行号时才产生候选；由工作区文件索引 `matchUniqueByBasename` 唯一匹配，
  无匹配或同名多义 → 不生成链接。

## 路径身份与有效性

- 归一走 `shared/utils/fileRef`（红线 12）：`canonicalFsPath` / `relativeToRootOrNull`；
  禁止消费侧自造 `replace(/\\/g)` 等形态重写（`check_path_identity_scope` 台账约束）。
- 工作区内校验走 `readFileStat(workspace, relPath)`（`shared/api/fileBytes`）：WorkspaceSession 寻址、
  强制 `InProject`，覆盖 Local / WSL / SSH。
- **工作区外绝对路径**（VS Code 式）：`probeExternalFile(workspace, absolutePath)`（后端
  `probe_external_file`：Local canonicalize+metadata / WSL·SSH `test -f`）为真则返回
  `readOnly: true`；打开走 `openExternalReadOnlyFile`（`quick-open/openFile.ts`）建只读 tab，
  内容经 `readExternalFileContent`（后端 `read_external_file_content` → `common/file/external.rs`：
  `Trusted` + `max_bytes = 512 KiB` + binary detect）。tab 身份走 `sourceIdentityOf`（JDK 缓存路径
  归 `jdt:/…`），读取地址用 `canonicalFsPath` 真实绝对路径；非绝对路径不进入外部通道，
  外部文件不提供编辑/保存。
- 工作区内打开复用 `openProjectFile({ projectId, filePath, line, column })`（`quick-open/openFile.ts`）：
  有行号定位行列，无行号走默认打开语义（line=1/col=0）；tab 复用、`navigateGoal`、worktree
  键空间、语言扩展屏障全部由其内部处理。工作区外走 `openExternalReadOnlyFile`（同文件），
  语义一致但 tab 为 `readOnly: true`。
- session 内 resolve 缓存（上限 500 条）；工作区文件索引由 `fileIndexLoader.ts` 按
  `workspace.key` 缓存 + in-flight 去重（Quick Open 每次打开用 `refresh: true` 重读）。

## 交互约定

- `Cmd/Ctrl + 点击` 打开编辑器并定位（有行号跳行列，无行号只开文件）。
- 普通点击不跳转：Task Console 传 `plainClickReveal: true` → `revealInFileManager`（保留既有行为）；
  Debug Console 不拦截普通点击 → 保留文本选择/复制。
- 解析失败（不存在/工作区外/索引无匹配）时保持纯文本；不产生误导性跳转。

## 测试要点

- 解析层纯函数：每种格式 + 区间精确 + 重叠仲裁 + URL 排除 + 尾标点（`parse.test.ts`）。
- session：mock `@/shared/api/fileBytes` 的 `readFileStat`、`fileApi` 的 `probeExternalFile` 与
  `openProjectFile`/`openExternalReadOnlyFile`，覆盖相对/绝对/工作区外探测（存在→只读链接/不存在→null）/
  裸名唯一与歧义/worktree/缓存/激活参数/reveal（`session.test.ts`）。外部只读 tab 构造见
  `openExternalFile.test.ts`；后端外部通道单测在 `src-tauri/src/common/file/external.rs`。
- 适配器：mock `ConsoleLinkSession`，断言 provider 仅返回解析成功链接、modifier/plain 点击行为、
  disposer（`xterm.test.ts` / `ConsoleLinkText.test.tsx` / `DebugConsolePane.test.tsx`）。
