import { canonicalFsPath, fileUriOfPath, isAsciiLetter } from './paths';
import type { CanonicalPath, FileRef } from './types';
import { DAP_SOURCE_PREFIX, parseVirtualSourceIdentity } from './virtual';

// ── jdt 文法（本模块唯一正则）───────────────────────────────────────────────

/**
 * `<module>/` 之后的类路径文法：`<pkg 段…>/<Name>.<ext>`。
 * g1 = 包目录（点分或斜杠分段，可缺省），g2 = 类名，g3 = 扩展名（不含点/斜杠）。
 * 贪婪回溯语义：包目录吃到最后一个 `/`，类名/扩展名在末段按最后一个 `.` 切分
 * ——与旧 `jdtClassDisplayPath` 正则 `^jdt://contents/([^/]+)/(.+)\.[^.]+$`
 * 在合法输入上等价；扩展名额外排除 `/`，使「包段带点、末段无扩展名」的
 * 退化输入（如 `a.b/c`）被判为不匹配而非误切。
 */
const JDT_CLASS_PATH_RE = /^(?:(.+)\/)?([^/]+)\.([^./]+)$/;

const JDT_URI_PREFIX = 'jdt://contents/';
const JDT_DISPLAY_PREFIX = 'jdt:/';
const FILE_SCHEME = 'file:';

interface JdtParts {
  module: string;
  classPath: string;
  fileName: string;
}

/**
 * 解析 `<module>/<pkg 段…>/<Name>.<ext>`（前缀与 query 已由调用方剥离）。
 * 包点转斜杠；fileName 扩展名归一为 `.java`。结构不完整返回 null。
 */
export function parseJdtClassPath(moduleAndRest: string): JdtParts | null {
  const slash = moduleAndRest.indexOf('/');
  if (slash <= 0) return null; // 缺 module 或缺类段
  const m = JDT_CLASS_PATH_RE.exec(moduleAndRest.slice(slash + 1));
  if (!m) return null;
  return {
    module: moduleAndRest.slice(0, slash),
    classPath: (m[1] ?? '').replaceAll('.', '/'),
    fileName: `${m[2]}.java`,
  };
}

/**
 * LSP uri → FileRef（jdtls / rust-analyzer 等 definition 目标的唯一入口）。
 *
 * - `jdt://contents/<module>/<pkg(. 分隔)…>/<Name>.<ext>?<query 忽略>`
 *   → `{ kind: 'jdt', module, classPath: 'java/io', fileName: 'PrintStream.java' }`；
 * - `file://…` → `new URL` 解析（浏览器原生管编码/盘符），pathname 逐段
 *   decodeURIComponent（`%2F` 不产生假分隔符）；Windows host 空 + pathname
 *   `/C:/…` 前缀去前导斜杠；非 localhost host 视为 UNC 保留 `//host` 前缀；
 * - 其余 scheme / 非法 uri / jdt 结构不完整 → null。
 */
export function fileRefFromLspUri(uri: string): FileRef | null {
  if (uri.startsWith(JDT_URI_PREFIX)) {
    const pathOnly = uri.slice(JDT_URI_PREFIX.length).split('?')[0] ?? '';
    const jdt = parseJdtClassPath(pathOnly);
    return jdt ? { kind: 'jdt', ...jdt } : null;
  }
  if (!uri.startsWith(FILE_SCHEME)) return null;
  try {
    const url = new URL(uri);
    const segments = url.pathname
      .split('/')
      .map((seg) => decodeURIComponent(seg))
      .filter((seg) => seg.length > 0);
    let path = `/${segments.join('/')}`;
    if (url.host && url.host !== 'localhost') {
      path = `//${url.host}${path}`; // UNC：host 不能静默丢弃
    } else if (url.host === '' && path.length >= 3 && path[2] === ':' && isAsciiLetter(path[1])) {
      path = path.slice(1); // Windows 盘符形态：/C:/… → C:/…
    }
    return { kind: 'fs', path: path as CanonicalPath };
  } catch {
    return null;
  }
}

/**
 * tab 存储路径 → FileRef（tab.filePath 的唯一入口）。
 * `jdt:/` 前缀为 jdt 展示路径（`tabIdentityOf` 的产出形态），反解析回 jdt ref；
 * 其余（含空串）走 fs canonical。非本模块产出的 `jdt:` 形态按不透明路径兜底，
 * 保持全函数。
 *
 * 另外接受 **LSP uri** 形态：栈帧的 DAP `Source.path` 在 B' 下就是
 * `jdt://contents/<module>/<pkg>/<Name>.class?<attrs>`（jdtls 内 java-debug 对
 * JDK / 依赖类返回的形态，真机实测）。它**不是文件路径** —— 拼项目根会得到
 * `<root>/jdt://…`，表现为「停住了却打不开源码」（`not a readable external debug stop`）。
 * 与展示路径走同一文法（`fileRefFromLspUri`），因此两种表示收敛到**同一身份**。
 */
export function fileRefFromTabPath(projectRoot: string, p: string): FileRef {
  if (p.startsWith(JDT_DISPLAY_PREFIX)) {
    const jdt = parseJdtClassPath(p.slice(JDT_DISPLAY_PREFIX.length));
    if (jdt) return { kind: 'jdt', ...jdt };
  }
  if (p.startsWith(JDT_URI_PREFIX)) {
    const byUri = fileRefFromLspUri(p);
    if (byUri) return byUri;
  }
  if (p.startsWith(DAP_SOURCE_PREFIX)) {
    const virtual = parseVirtualSourceIdentity(p);
    // 合文法 → 结构化身份；**不合文法也绝不拼根**（原样保留，保持全函数且幂等）。
    return virtual ? { kind: 'virtual', ...virtual } : { kind: 'fs', path: p as CanonicalPath };
  }
  return { kind: 'fs', path: canonicalFsPath(projectRoot, p) };
}

/**
 * tab 身份字符串：fs → canonical path；jdt → `jdt:/${module}/${classPath}/${fileName}`
 * （无包段不留双斜杠）。与旧 `jdtClassDisplayPath` 输出逐字一致。
 *
 * **这是 Neeko 的进程内身份，不是 DAP 的 `Source.path`**：java-debug 的
 * `asCompilationUnit` 只认真实存在的文件路径或带 JDT handle 的 `jdt://` uri，
 * `jdt:/…` 两者都不满足（下发它 = 适配器回 `verified:false`，断点永不命中）。
 * 适配器侧的真实路径由 Rust 在 DAP 边界翻译（`src-tauri/src/dap/adapter/java/source_path.rs`），
 * 前端**不要把**本身份当作可下发路径使用。
 */
export function tabIdentityOf(ref: FileRef): string {
  if (ref.kind === 'fs') return ref.path;
  if (ref.kind === 'virtual') return `${DAP_SOURCE_PREFIX}${ref.reference}/${ref.name}`;
  return ref.classPath
    ? `jdt:/${ref.module}/${ref.classPath}/${ref.fileName}`
    : `jdt:/${ref.module}/${ref.fileName}`;
}

/**
 * LSP 文档 uri 推导：fs → `file://<path>`（盘符形态补第三斜杠）；jdt 需原始 query 才能重建，
 * `jdtQuery` 缺省返回 null；**虚拟源码恒 null**（适配器持字节，没有 LSP 文档）。
 *
 * 盘符分支不是形式主义：canonical 形态是 `C:/…`（盘符开头、无前导斜杠），直接拼 `file://` 得到
 * `file://C:/…` —— 按 RFC 3986 的 authority 语义 `C:` 会被当作 host，服务端拿到的路径退化
 * 为 `/…`（jdtls 的 `textDocument/documentSymbol` 会因此找不到文件）。`languageMap.toFileUri`
 * 对同一输入给的是 `file:///C:/…`，两侧形态必须一致。
 *
 * 注意 jdt 身份的扩展名已 canonical 为 `.java`，
 * 反编译类（`.class` 源）的原始 uri 无法从 ref 逐字重建——需要原始 uri 时
 * 必须由 tab 的 `virtualUri` 携带，不经此函数。
 */
export function lspUriOf(ref: FileRef, opts?: { jdtQuery?: string }): string | null {
  if (ref.kind === 'fs') return fileUriOfPath(ref.path);
  if (ref.kind === 'virtual') return null;
  const query = opts?.jdtQuery;
  if (query === undefined) return null;
  return ref.classPath
    ? `jdt://contents/${ref.module}/${ref.classPath.replaceAll('/', '.')}/${ref.fileName}?${query}`
    : `jdt://contents/${ref.module}/${ref.fileName}?${query}`;
}
