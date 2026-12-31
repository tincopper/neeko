// ── dap-source: 合成身份（适配器虚拟源码）────────────────────────────────────

/**
 * `dap-source:/<reference>/<name>` 前缀。
 *
 * 它是**身份**、不是文件路径：`reference` 只在一个会话内有效，适配器按引用号返回字节。
 * 曾缺席身份文法（`fileRefFromTabPath` 只认 `jdt:`），于是被当相对路径拼根 →
 * `sourceIdentityOf` 不幂等、伪路径成为断点 key 下发后端、新消费者比身份静默不命中。
 */
export const DAP_SOURCE_PREFIX = 'dap-source:/';

/** 虚拟源码名的唯一归一：trim + 空回退（构造点与解析点共用，保证两处一致）。 */
function normalizeVirtualName(raw: string | null | undefined): string {
  return raw && raw.trim() ? raw.trim() : 'source';
}

/**
 * 适配器虚拟源码身份（**唯一构造点**）。
 *
 * 与 `sourceIdentityOf`（物理源码）并列：两者是「同一份源码一种身份」的两个构造入口。
 */
export function virtualSourceIdentity(reference: number, name?: string | null): string {
  return `${DAP_SOURCE_PREFIX}${reference}/${normalizeVirtualName(name)}`;
}

/** 逐字符判定十进制非负整数（不引入正则 —— 本模块唯一正则留给 jdt 文法）。 */
function parseNonNegativeInt(s: string): number | null {
  if (s.length === 0) return null;
  for (const ch of s) {
    const code = ch.charCodeAt(0);
    if (code < 48 || code > 57) return null;
  }
  return Number(s);
}

/**
 * 反解析 `dap-source:/<reference>/<name>`；不合文法返回 null。
 *
 * `name` 取**第一个** `/` 之后的全部内容（标签里带 `/` 也照收，保证与构造点互逆）。
 * 顺带归一 `name`，使「同一引用 + 同一标签的不同写法」收敛到同一身份
 * （与 jdt 的 `.class` → `.java` 同一手法：比较语义，不比较文本）。
 */
export function parseVirtualSourceIdentity(p: string): { reference: number; name: string } | null {
  if (!p.startsWith(DAP_SOURCE_PREFIX)) return null;
  const rest = p.slice(DAP_SOURCE_PREFIX.length);
  const slash = rest.indexOf('/');
  const reference = parseNonNegativeInt(slash < 0 ? rest : rest.slice(0, slash));
  if (reference === null) return null;
  return { reference, name: normalizeVirtualName(slash < 0 ? '' : rest.slice(slash + 1)) };
}
