/**
 * 层级 lens 的两级缓存（**纯内存、无 CodeMirror 依赖**，可直接 new 出来单测）。
 *
 * 为什么从调度器里抽出来：`hierarchyLoader.ts` 是**状态机**（debounce / 并发 / 丢弃），
 * 缓存是**数据策略**（键怎么算、失效怎么算、在途怎么合并）。混在一个文件里时，
 * 「缓存是否按文档代失效」只能靠驱动一整套 CodeMirror 生命周期来断言；提成类之后，
 * 失效语义可以被逐条钉死（`hierarchyCaches.test.ts`），loader 只剩调度。
 *
 * 两级缓存的键都含**文档代**（`docGen`，docChanged 时自增）：
 * - 符号表：每代一次 `textDocument/documentSymbol`；
 * - 行结果：每代每个 `line:character` 一次（值是在途 promise ⇒ 并发的两轮 run 共享一次往返）。
 *
 * 失效有两个手段，分工不同：**键含文档代**保证正确（旧代条目永不会被新代命中），
 * `retain(docGen)` 只是**回收内存**（否则每代的结果会一直累积到上限）。
 */
import type { HierarchyResult } from '@/features/lsp';

/**
 * 行级缓存上限（每文档代）。
 *
 * 同一代内滚动只是**新增**可见行，条目数被文档的声明行总数自然限制。上限兜住
 * 「超大文件 + 长时间滚动」的极端：超出按插入序淘汰最旧条目（行查询是幂等纯读取，
 * 重查一次只是多一次往返，不会出错）。
 */
export const HIERARCHY_LENS_CACHE_MAX = 400;

/**
 * 文档符号缓存：**单槽**（键 = 文档代）。
 *
 * 为什么不用模块级缓存：文件级缓存键必须能区分「同一 uri 的两个编辑器各自的文档版本」，
 * 而文档代是每视图的局部计数器 —— 跨视图共享会命中别的编辑器在同一代上的符号表
 * （打开顺序不同即错行）。每个视图各取一次 `documentSymbol` 的代价可忽略。
 */
export class DocumentSymbolCache {
  private slot: { docGen: number; pending: Promise<unknown> } | null = null;

  /** 同代复用（滚动不变），换代重取（编辑即失效）。**失败不缓存**以便下一轮重试。 */
  get(docGen: number, load: () => Promise<unknown>): Promise<unknown> {
    if (this.slot?.docGen === docGen) return this.slot.pending;
    const pending = load();
    const entry = { docGen, pending };
    this.slot = entry;
    pending.catch(() => {
      if (this.slot === entry) this.slot = null;
    });
    return pending;
  }
}

/**
 * 行级缓存：键 = `${docGen}|${line}|${character}`，值是**在途 promise**。
 *
 * 为什么必须按文档代而不是走 `hierarchyCache` 的 3s TTL：那个 key 不含文档版本，
 * 编辑后 3 秒内会复用陈旧结果（画出对不上代码的假图标），而滚动停顿超过 TTL 又会
 * 整轮重查（同一批行反复打服务器）。
 *
 * 缓存的**是 promise 而不是结果**：同代内并发的两轮 run（debounce 交叠）共享同一次
 * 往返（in-flight 去重）；失败不缓存（瞬时错误下一次仍要能重试）。
 */
export class LineResultCache {
  private readonly entries = new Map<string, Promise<HierarchyResult | null>>();

  private generation: number | null = null;

  constructor(private readonly max = HIERARCHY_LENS_CACHE_MAX) {}

  /** 同代同位置复用（含在途 promise）；未命中才 `load`。 */
  get(
    docGen: number,
    line: number,
    character: number,
    load: () => Promise<HierarchyResult | null>,
  ): Promise<HierarchyResult | null> {
    // 首次写入即锚定代：`retain` 据此判定「换代」而不是「首次调用」。
    if (this.generation === null) this.generation = docGen;
    const key = `${docGen}|${line}|${character}`;
    const cached = this.entries.get(key);
    if (cached) return cached;

    const pending = load();
    this.entries.set(key, pending);
    pending.catch(() => {
      if (this.entries.get(key) === pending) this.entries.delete(key);
    });
    this.evict();
    return pending;
  }

  /** 换代即整表清空（旧代条目已不可能被命中，清表只为回收内存）。 */
  retain(docGen: number): void {
    if (this.generation === docGen) return;
    this.generation = docGen;
    this.entries.clear();
  }

  clear(): void {
    this.generation = null;
    this.entries.clear();
  }

  /** 上限：按插入序淘汰最旧条目（`Map` 迭代序 = 插入序）。 */
  private evict(): void {
    while (this.entries.size > this.max) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) return;
      this.entries.delete(oldest);
    }
  }
}
