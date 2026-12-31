import type { CanonicalPath } from './types';

// ── 字符工具（正则禁用约束：模块内唯一正则留给 jdt 文法）────────────────────

export function unifySlashes(s: string): string {
  return s.replaceAll('\\', '/');
}

export function isAsciiLetter(c: string): boolean {
  const code = c.charCodeAt(0);
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

/** 盘符开头判定（`C:` / `c:`），用于区分相对路径与 Windows 绝对路径。 */
function isDriveStart(s: string): boolean {
  return s.length >= 2 && s.charCodeAt(1) === 58 /* ':' */ && isAsciiLetter(s[0]);
}

/**
 * 绝对路径判定（**唯一判据**）：前导 `/` 或盘符开头。入参须是已统一为正斜杠的形态。
 *
 * 三个边界函数（`canonicalFsPath` / `relativeToRootOrNull` / `rewriteFilePath`）共用它 ——
 * 「相对 vs 绝对」是形态问题，判定写第二遍就会出现两套形态语义。
 */
export function isAbsoluteUnified(unified: string): boolean {
  return unified.startsWith('/') || isDriveStart(unified);
}

/** 压缩连续斜杠、去尾斜杠；绝对路径保留单个前导斜杠；UNC `//host` 前缀保留（host 不得静默丢弃）。 */
function normalizeSlashes(s: string): string {
  const unc = s.startsWith('//');
  const absolute = s.startsWith('/');
  const segments = s.split('/').filter((seg) => seg.length > 0);
  const joined = segments.join('/');
  if (unc) return `//${joined}`;
  return absolute ? `/${joined}` : joined;
}

/**
 * fs 路径边界归一：反斜杠→斜杠；相对路径（非 `/` 或盘符开头）拼 `projectRoot`
 * （root 去尾斜杠）；绝对路径原样。结果消除连续斜杠与尾斜杠。
 *
 * lexical only：不解析 `..`——后端 `read_file_content` 消费前有 canonicalize
 * 安全校验兜底，前端不做路径穿越判定。
 */
export function canonicalFsPath(projectRoot: string, p: string): CanonicalPath {
  const unified = unifySlashes(p);
  if (isAbsoluteUnified(unified)) {
    return normalizeSlashes(unified) as CanonicalPath;
  }
  const root = normalizeSlashes(unifySlashes(projectRoot));
  const rel = normalizeSlashes(unified);
  if (rel === '') return root as CanonicalPath;
  return (root ? `${root}/${rel}` : rel) as CanonicalPath;
}

/**
 * 展示用剥根：canonical fs path 在 `root` 下时剥去前缀返回相对路径，否则原样。
 * 与 `canonicalFsPath` 拼根互逆（root 下绝对路径恒有
 * `canonicalFsPath(root, relativeToRoot(root, p)) === p`）。仅供消费方语义需要
 * 相对形态的展示/匹配场景（文件树定位、agent 消息可读性）——身份判定一律走
 * `sameFile`，不得用本函数的输出做相等比较。
 */
function stripRootPrefix(normalizedRoot: string, unified: string): string | null {
  const prefix = `${normalizedRoot}/`;
  return unified.startsWith(prefix) ? unified.slice(prefix.length) : null;
}

export function relativeToRoot(root: string, p: string): string {
  const unified = unifySlashes(p);
  const r = normalizeSlashes(unifySlashes(root));
  if (r === '') return unified;
  return stripRootPrefix(r, unified) ?? unified;
}

/**
 * 剥根为仓库相对路径：**仅当 `path` 确实位于 `root` 之下**时返回相对路径，否则 null
 * （不可锚定 / 不在根下 → 不能当作仓库相对路径下发 IPC）。
 *
 * 相对 `relativeToRoot`（不在根下时原样返回绝对路径）的「安全版」：把「是否在根下」
 * 的判定收敛到本模块，避免消费侧另立绝对路径正则（与 `canonicalFsPath` 的
 * 绝对路径判定同源 —— 均为 `startsWith('/') || isDriveStart`）。
 *
 * 空 `root`：无法锚定，仅在 `path` 本身为相对形态时原样返回，绝对形态返回 null。
 */
export function relativeToRootOrNull(root: string, path: string): string | null {
  const unified = unifySlashes(path);
  const r = normalizeSlashes(unifySlashes(root));
  if (r === '') {
    return isAbsoluteUnified(unified) ? null : unified;
  }
  return stripRootPrefix(r, unified);
}

/**
 * canonical fs 路径 → `file://` uri（**形态单点**，构造方向唯一实现）。
 *
 * 盘符形态必须补第三个斜杠：canonical 形态是 `C:/…`（盘符开头、无前导斜杠），直接拼 `file://`
 * 得到 `file://C:/…` —— 按 RFC 3986 的 authority 语义 `C:` 被当作 host，服务端拿到的路径退化
 * 为 `/…`（jdtls / rust-analyzer 会因此找不到文件）。POSIX 绝对路径天然得到 `file:///…`。
 *
 * 入参必须是 canonical 绝对路径：相对路径先经 [`canonicalFsPath`]（拼根）或
 * [`fileRefFromTabPath`] 锚定 —— 形态构造与锚定分离，各自只有一个实现。
 */
export function fileUriOfPath(path: string): string {
  return isDriveStart(path) ? `file:///${path}` : `file://${path}`;
}
