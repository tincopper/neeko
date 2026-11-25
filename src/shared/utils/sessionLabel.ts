/**
 * 会话显示名（Run / Debug）的**全称 / 短名**两个投影。
 *
 * 会话名由语言模块产出（`Run test: com.acme.ArrayTest#test1`、`Debug main: cmd/agent`、
 * `Run test: neeko::parse_simple`），用于启动配置、适配器与日志 —— 必须保持完整且稳定，
 * 不能为了排版改它。但两处 UI 只有一行几十像素：
 *
 * - Debug header 徽标、Task Console 的 tab —— 全称会把相邻控件挤开；
 * - 下拉 / 悬停标题 —— 同名目标只能靠作用域区分，截断就变成两个一样的选项。
 *
 * 所以这里只做**显示层投影**，不改会话名本身：
 *
 * - `shortSessionLabel`：只留最具体的标识（`ArrayTest#test1` / `parse_simple` / `agent`），
 *   用于徽标与 Console tab；
 * - `fullSessionLabel`：去掉冗余动词前缀（`Debug ` / `Run `），用于下拉列表与悬停标题。
 *
 * 动词无关：Run 与 Debug 共用同一套名称形态（见 `languages/<lang>/names.ts`），
 * 因此投影规则也只有一份。
 *
 * 纯函数、零依赖：可被组件与测试直接消费，不 import store。
 */

/**
 * 冗余的动词前缀：`Debug test: …` / `Run main: …`。
 *
 * 只吃「动词 + 空白」，`test:` / `main:` 由 `shortSessionLabel` 另行剥离 ——
 * 两个投影对种类前缀的处理不同（短名不需要，全称需要）。
 */
const VERB_PREFIX = /^(debug|run)\s+/i;

/** 去掉标题里已经出现过的动词前缀（`Debug ` / `Run `，大小写不敏感；无前缀原样返回）。 */
export function stripSessionVerb(label: string): string {
  return label.replace(VERB_PREFIX, '');
}

/** 下拉列表 / 悬停标题用：完整标识，仅去掉冗余的动词前缀。 */
export function fullSessionLabel(label: string): string {
  return stripSessionVerb(label).trim();
}

/**
 * 徽标 / Console tab 用短名：保留**能区分同名目标**的那一段。
 *
 * - `Debug test: com.acme.ArrayTest#test1` → `ArrayTest#test1`（类简单名 + 方法）
 * - `Run test: pkg/math.TestAdd` → `TestAdd`
 * - `Run test: neeko::parse_simple` → `parse_simple`
 * - `Run main: cmd/agent` → `agent`
 * - `Run main: com.acme.App` → `App`
 * - `Run test: src/a.test.ts:adds` → `adds`
 *
 * 空串 / 全空白 → 原样（调用方决定占位文案）。
 */
export function shortSessionLabel(label: string): string {
  const body = stripSessionVerb(label).trim();
  if (!body) return label;

  // 去掉 `test: ` / `main: ` / `benchmark: ` 这类种类前缀（种类已由面板/状态表达）。
  const withoutKind = body.replace(/^[^:\s]+\s*:\s*/, '');

  const hash = withoutKind.indexOf('#');
  if (hash >= 0) {
    // `$` 也是嵌套类分隔符：`Outer$Inner` 的具体标识是 `Inner`。
    const owner = withoutKind.slice(0, hash).split(/[./$]/).filter(Boolean).pop();
    const method = withoutKind.slice(hash + 1).trim();
    if (owner && method) return `${owner}#${method}`;
    if (method) return method;
  }

  const tail = withoutKind
    .split(/::|\/|\.|:/)
    .map((part) => part.trim())
    .filter(Boolean)
    .pop();
  return tail ?? withoutKind;
}
