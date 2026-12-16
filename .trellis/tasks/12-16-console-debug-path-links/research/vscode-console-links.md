# 调研：VS Code Console / Terminal 路径跳转实现

来源：`microsoft/vscode` main 分支（2026-12 拉取）。

## 1. Debug Console（DOM 文本）

文件：`src/vs/workbench/contrib/debug/browser/linkDetector.ts`、`debugANSIHandling.ts`

- 输出渲染经 `appendStylizedStringToContainer` → `linkDetector.linkify(text, hoverBehavior,
  splitLines, workspaceFolder)`，按行拆分普通字符串。
- `detectLinks`：`WEB_LINK_REGEX` + `PATH_LINK_REGEX`（平台路径 + `LINE_COLUMN` 后缀
  `/(?::(?:line\s+)?([\d]+))?(?::([\d]+))?/`），支持 `:line`、`:line:col`、`:line 123`。
- 路径解析：
  - `./` 相对路径按 `workspaceFolder.toResource`；
  - `~` 拼用户 home；
  - 绝对路径 `URI.file(osPath.normalize(path))`；
  - `fileService.stat` 校验存在且非目录，否则退化为普通文本；
  - 单行超过 `MAX_LENGTH = 2000` 不识别。
- 交互：仅 `Cmd/Ctrl + click` 跳转（有选区时不跳）；hover tooltip；跳转 `openEditor` 带
  `selection: { startLineNumber, startColumn }`；无行号只打开文件。
- 栈帧 `sourceReference` 走独立 `linkifyLocation` → `session.resolveLocationReference`。

## 2. Terminal（xterm buffer）

文件：`src/vs/workbench/contrib/terminalContrib/links/browser/terminalLinkParsing.ts`、
`terminalLocalLinkDetector.ts`、`terminalLink.ts`、`terminalLinkManager.ts`

- **纯函数解析层** `terminalLinkParsing.ts`（输入行文本 + OS，不碰文件系统）：
  1. `detectLinkSuffixes`：先找行/列后缀，覆盖 `foo:339`、`foo:339:12`、`foo:339:12-341.789`、
     `foo#339`、`foo 339`、`"foo", line 339, col 12`、`foo(339,12)`、`foo[339:12]` 等；
  2. `detectPathsNoSuffix`：平台路径正则（绝对/相对/`~`/`./`/`../`/`file://`，处理 git diff
     `a/`、`b/`、引号前缀）；
  3. 合并区间，后缀优先，裁剪尾部特殊字符。
- `terminalLocalLinkDetector.ts`：
  - 相对路径用终端 cwd 解析（候选：cwd → 初始 cwd → 去 `../` 前缀）；
  - 经 `ITerminalLinkResolver.resolveLink` 做真实文件系统校验，不存在不生成链接；
  - 限额：行 2000 字符、链接 1024 字符、单行最多 10 个链接；
  - 尾部 `[ ] " ' .` 等逐层 trim 后重试候选；
  - `fallbackMatchers`（常规规则零命中时）：Python `File "<path>", line N`、`FILE <path>:line:col`、
    MSVC `path(line,col):`、clang `path:line:col:`、PowerShell `path>`、整行路径。
- 交互（`terminalLink.ts`）：默认不显示下划线；hover + modifier（mac Cmd / 其它 Ctrl）才显示下划线/
  pointer；modifier+click 激活；high-confidence 才显示 tooltip。

## 3. 可借鉴结论

- 三层分离：**纯语法解析 → 路径解析/校验（FS/索引）→ 渲染交互适配器**；语言格式是声明式规则，
  引擎不按语言分支。
- 必须校验真实存在再生成可点击链接，避免版本号/URL 片段/非文件路径误判。
- 交互约定：`Cmd/Ctrl+click` 跳转，普通点击保留文本选择。
- 裸文件名：VS Code 终端解析器要求带目录分隔符；Debug Console `POSIX_PATH` 同样需要 `/`。
  Neeko 为覆盖 Java 栈裸文件名，追加"工作区索引唯一 basename 匹配"（无匹配/歧义不生成链接）。
- 外部路径：VS Code 直接读盘打开；Neeko 后端仅有 `InProject` scope，故本期只支持工作区内路径。
