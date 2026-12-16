/**
 * Console 链接的**声明式格式规则表**（数据，不是语言分派）。
 *
 * 每种语言/工具的输出格式只是一条 `ConsoleLinkRule` 描述；纯解析引擎不认识任何语言，
 * 也不存在 `languageId` 分支（新增格式 = 追加一行规则数据 + 解析测试）。
 *
 * 规则值的形状约定：
 * - `path` 捕获真实路径原文；`link` 捕获下划线文本（缺省整段 match）；
 * - 路径字符类不含空白、引号、括号、`< > | ? *` 等分隔符，避免吞掉相邻文本；
 * - 扩展名要求 `\.[A-Za-z][A-Za-z0-9]{0,15}`：减少版本号/方法名误配，裸文件名必须带行号后缀
 *   才产生候选（无行号的裸文件名不生成链接，避免日志里的 `foo.bar` 全部误判）。
 */
import type { ConsoleLinkRule } from './types';

const EXT = String.raw`\.[A-Za-z][A-Za-z0-9]{0,15}`;
/** 路径段（目录/文件名）可用字符；不含空白与分隔标点。 */
const SEG = String.raw`[A-Za-z0-9_.$@~+\-]+`;
/** 带扩展名的文件名。 */
const FILENAME = String.raw`[A-Za-z0-9_.$@~+\-]*${EXT}`;
/** 含至少一个分隔符的相对路径（`src/a.ts` / `./a.ts` / `../a.ts`）。 */
const REL_PATH = String.raw`(?:${SEG}[\\/])+${FILENAME}`;
/** 绝对路径（POSIX `/…` 或 Windows `C:\…`）。 */
const ABS_PATH = String.raw`(?:[\\/]|[A-Za-z]:[\\/])(?:${SEG}[\\/])*${FILENAME}`;
/** 带目录的路径（绝对或相对）。 */
const DIR_PATH = String.raw`(?:${ABS_PATH}|${REL_PATH})`;

/**
 * 规则按 priority 降序生效；同优先级按「区间更长、起点更早」优先。
 * 注意 JS 正则的 `g` 状态在解析时重置（见 parse.ts），规则对象可跨调用复用。
 */
export const CONSOLE_LINK_RULES: readonly ConsoleLinkRule[] = [
  {
    id: 'python-traceback',
    // File "/path with space/x.py", line 21, in foo —— 下划线只覆盖引号内路径
    pattern: new RegExp(
      String.raw`File\s+"(?<link>(?<path>[^"\r\n]+))",\s+line\s+(?<line>\d+)(?::(?<column>\d+))?`,
      'g',
    ),
    priority: 100,
  },
  {
    id: 'generic-suffix-colon',
    // Go 栈 `path.go:21`（忽略后续 ` +0x30`）/ Rust panic `path.rs:2:5` / clang `path:10:3:`
    pattern: new RegExp(
      String.raw`(?<link>(?<path>${DIR_PATH}):(?<line>\d+)(?::(?<column>\d+))?)`,
      'g',
    ),
    priority: 90,
  },
  {
    id: 'generic-suffix-bracket',
    // `path(10,2)` / `path(10, 2)` / `path(10:2)` / `path[10:2]` / `path(10)`；也允许裸文件名
    pattern: new RegExp(
      String.raw`(?<link>(?<path>(?:${DIR_PATH}|${FILENAME}))\s?[([](?<line>\d+)(?:\s*[,:]\s*(?<column>\d+))?[)\]])`,
      'g',
    ),
    priority: 90,
  },
  {
    id: 'bare-filename-with-line',
    // Java 栈 `at com.foo.Bar.baz(Foo.java:21)`：无目录裸文件名必须带行号后缀才产生候选
    pattern: new RegExp(
      String.raw`(?<link>(?<path>${FILENAME}):(?<line>\d+)(?::(?<column>\d+))?)`,
      'g',
    ),
    priority: 70,
  },
  {
    id: 'generic-path-no-suffix',
    // 无行号路径（必须含目录分隔符；裸文件名无行号不生成链接）
    pattern: new RegExp(String.raw`(?<link>(?<path>${DIR_PATH}))`, 'g'),
    priority: 30,
  },
];

/** URL（含 `file://`）区间：任何与其重叠的路径候选都会被丢弃。 */
export const URL_PATTERN = /\b[A-Za-z][A-Za-z0-9+.-]{1,15}:\/\/[^\s<>"']+/g;
