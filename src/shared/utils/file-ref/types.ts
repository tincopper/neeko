/** canonical fs 路径：只由本模块边界函数产出（branded，防裸字符串混入比较）。 */
export type CanonicalPath = string & { readonly __brand: 'canonical' };

/**
 * 文件身份：fs 路径、jdt 类文件（module + 包路径 + 文件名），或适配器虚拟源码。
 *
 * 三者都是**身份**而不是「路径」：jdt 与 virtual 都不存在于文件系统，只是各自的
 * 内容通道不同（前者由后端翻译成真实文件，后者由 adapter 持字节）。
 */
export type FileRef =
  | { kind: 'fs'; path: CanonicalPath }
  // classPath：包路径，源 uri 的点分包已转斜杠（`java.lang` → `java/lang`）；
  // fileName：扩展名 canonical 为 `.java`（.class 反编译与 .java 带源码是
  // 同一类的两种载体，身份统一取 .java 形态，与 jdt 展示路径一致）。
  | { kind: 'jdt'; module: string; classPath: string; fileName: string }
  // 适配器虚拟源码（DAP `sourceReference`）：`reference` 是会话内引用号，
  // `name` 是适配器给的**标签**（不是文件名 —— 不做路径式归一）。
  | { kind: 'virtual'; reference: number; name: string };
