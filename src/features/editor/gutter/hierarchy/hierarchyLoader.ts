/**
 * 层级 lens 的**异步 loader / 调度器**（2.2）。
 *
 * 数据流：
 * ```
 * ViewPlugin(update 监听) → debounce 400ms（doc/viewport/selection 变化 / 唤醒 effect）
 *   → 运行期门控（活动 tab + quiescent + 语言 id）
 *   → documentSymbol（按文档代缓存）→ 视口内声明行
 *   → 逐行「正向 implementation，为空再反向」（行级缓存按文档代、并发 ≤4、latest-wins、签名校验）
 *   → setHierarchyOverlayEffect → gutter 读 StateField → 图标
 *
 * **查询必须是无副作用的后台通道**（`findBackground`，通用 `lspRequest`）：跳转命令
 * `lsp_go_to_implementation` 每次都记账 preauth + 预读首目标内容（每行最多读盘 512KB，
 * 且冲刷 64 条 preauth FIFO，可能让候选列表里的项目外目标在点击前失效）。lens 只需要计数。
 * ```
 * 门控缺失即请求风暴：RA 冷启动首次推断实测 95–98s，期间每行一次 implementation
 * 就是几十个必超时的往返。
 *
 * 拆分理由：本文件是**状态机**（调度 / 并发 / 丢弃）；`hierarchyContribution.ts` 是**身份与
 * 路由**（片段 / 命中 / 扩展装配），缓存策略在 `hierarchyCaches.ts`，点击激活通道在
 * `useHierarchyActivation.ts`。
 */
import type { Extension } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';

import {
  isEditorCompositionActive,
  isEditorCompositionUpdate,
  onEditorCompositionSettled,
} from '@/features/editor/api/editorComposition';
import type { HierarchyDirection, HierarchyResult } from '@/features/lsp';
import { flattenDocumentSymbols } from '@/features/symbol-nav';
import { POST_EDIT_WINDOW_MS, postEditSchedulerFor } from '@/shared/utils/postEditScheduler';

import { DocumentSymbolCache, LineResultCache } from './hierarchyCaches';
import {
  buildHierarchyOverlay,
  hierarchyOverlayField,
  setHierarchyOverlayEffect,
  wakeHierarchyLensEffect,
  type HierarchyOverlay,
  type HierarchyOverlayEntry,
} from './hierarchyOverlay';
import {
  declarationLines,
  linesInViewport,
  mapWithConcurrency,
  planSignature,
  type DeclarationLine,
} from './hierarchyPlan';
import { queryDeclaration } from './hierarchyQuery';

/** 统一停顿窗口（= postEditScheduler 窗口；滚动/选区的停止后发起，design §7）。 */
export const HIERARCHY_LENS_DEBOUNCE_MS = POST_EDIT_WINDOW_MS;

/**
 * 编辑后的额外静默门槛（ms）。文档编辑后层级查询要重来一整轮（documentSymbol +
 * 视口内逐行 implementation 请求）；300ms 窗口下人类打字停顿（词间/思考）会频繁超过它，
 * 导致「打着字时每停顿一次就来一轮请求风暴」。编辑触发的那一轮改成停手 1s 后才发；
 * 选区/视口/唤醒（不伴随编辑）仍走基础 300ms 窗口。图标保留上一轮结果，不会闪空。
 */
export const HIERARCHY_LENS_EDIT_IDLE_MS = 1000;

/** 本任务在统一调度器里的优先级（LSP 同步 → 语法派生 → hierarchy 查询）。 */
const HIERARCHY_TASK_PRIORITY = 30;

let hierarchyTaskSeq = 0;

/** 单轮并发上限：视口内几十行 × 2 次往返，串行太慢、全并发压垮服务器。 */
export const HIERARCHY_LENS_CONCURRENCY = 4;

/** 层级 lens 的编辑器配置（facet 注入形态，不直连 store —— 与 `RunCodelensConfig` 同构）。 */
export interface HierarchyLensConfig {
  /** LSP 会话键（项目根 / worktree 根）。 */
  projectPath: string;
  /** 本 tab 的 LSP 文档 uri（与 didOpen 完全一致的那个）。 */
  uri: string;
  /** 语言 id 读取器（`lspLanguageIdRef.current`）：会话握手后才就绪，只在 loader 里读。 */
  getLanguageId: () => string | null;
  /**
   * 门控（运行期）：本 tab 是否为活动 tab。
   *
   * 同 `isQuiescent`：活动态一变就重建扩展世界会丢 lint 惰性扩展。非活动 tab 一轮都不发
   * （隐藏 tab 不该花服务器预算），结果保留（切回时图标直接可用）。
   */
  isActive: () => boolean;
  /**
   * 门控（运行期）：会话就绪且无进行中 progress token（2.2 的 quiescent）。
   *
   * 装配态一变就重建整个扩展世界（reconfigure 会丢掉 lint 等惰性扩展），而 indexing 在长
   * 导入期间会来回翻转。这里只决定「这一轮发不发」，结果保留（图标维持不变）。
   */
  isQuiescent: () => boolean;
  /**
   * 订阅「会话变为静默」—— 服务器从 indexing 回到 ready 时补跑一轮。
   *
   * 为什么必须补跑：文件在冷启动期间打开时一轮都没跑过（零请求是硬要求），若无这个
   * 通知，图标要等用户下一次滚动/编辑才出现（RA 首次推断 95–98s 后通常已经没人动了）。
   */
  subscribeQuiescent?: (onQuiescent: () => void) => () => void;
  /** 文档符号（`textDocument/documentSymbol` 的原始响应）。 */
  loadSymbols: (uri: string) => Promise<unknown>;
  /**
   * **无副作用**的后台查询（`useLspImplementation.findBackground`：通用 `lspRequest`，
   * 不记账 preauth、不预读目标内容、不进 3s TTL 缓存）。
   *
   * 为什么不是 `findImplementations` / `findSuper`：那两条是**跳转**通道，每行一次会
   * 读盘 + 冲刷 preauth FIFO（候选列表里的项目外目标点击前就失效）。lens 只需要计数。
   */
  findBackground: (
    direction: HierarchyDirection,
    uri: string,
    line: number,
    character: number,
  ) => Promise<HierarchyResult>;
  /**
   * 反向入口的**同步**存在性判据（`useLspImplementation.canReverse`）。
   *
   * 为什么先判：`implHeader` 策略只对 `impl X for Y` 头部成立，其余行调用反向查询
   * 会白跑一次语法定位；`none` 策略更不该被问。判据与键位的「让位」逻辑共用同一实现。
   */
  canReverse: (line: number, character: number) => boolean;
  /** 图标点击（0 静默 / 1 直跳 / N 开列表，由 editor 域注入）。 */
  onActivate: (entry: HierarchyOverlayEntry) => void;
}

/**
 * 调度器：debounce → 门控 → 视口内声明行 → 并发查询 → 签名校验 → 派发。
 *
 * **latest-wins**（`runId`）与**签名校验**是两道不同的闸：
 * `runId` 挡「更新的轮次已开始」，签名挡「同一轮里目标集合在 await 期间变了」
 * （编辑改了行号 / 用户滚走了）。两者都通过才派发 —— 陈旧结果画到错误的行上比
 * 没有图标更糟。
 */
class HierarchyLensScheduler {
  private readonly taskId: string;

  private readonly unregister: () => void;

  private runId = 0;

  /** 组字中攒下的重排意图：settle 后补跑一轮（不在组字事务里发查询）。 */
  private compositionPending = false;

  /** 文档代：docChanged 时自增，作为两级缓存的失效键。 */
  private docGen = 0;

  /** 符号表与行结果（键均含文档代；失效 / 在途合并策略见 `hierarchyCaches`）。 */
  private readonly symbolCache = new DocumentSymbolCache();
  private readonly lineCache = new LineResultCache();

  constructor(
    private readonly view: EditorView,
    private readonly config: HierarchyLensConfig,
  ) {
    this.taskId = `hierarchy-lens:${++hierarchyTaskSeq}`;
    // 统一停顿窗口（T3）：与语法派生 / LSP didChange 共用同一个 per-view 调度器。
    this.unregister = postEditSchedulerFor(view).register({
      id: this.taskId,
      priority: HIERARCHY_TASK_PRIORITY,
      run: () => {
        void this.run();
      },
    });
  }

  /** 视图变化入口：文档/视口/选区变化或**唤醒 effect** 才重排（其它 update 不产生请求）。 */
  onUpdate(update: ViewUpdate): void {
    if (update.docChanged) {
      this.docGen += 1;
      // 旧代条目已不可能被命中（键含文档代），清表只是回收内存。
      this.lineCache.retain(this.docGen);
    }
    const woke = update.transactions.some((tr) =>
      tr.effects.some((e) => e.is(wakeHierarchyLensEffect)),
    );
    if (!update.docChanged && !update.viewportChanged && !update.selectionSet && !woke) return;
    // IME 组字：文本未确认，documentSymbol / implementation 查询没有稳定语义；
    // 只记意图，settle 后仍走同一停顿窗口。
    if (isEditorCompositionActive(update.view) || isEditorCompositionUpdate(update)) {
      this.compositionPending = true;
      return;
    }
    // 编辑触发的重查更懒（停手 1s）；仅选区/视口/唤醒变化用基础窗口。
    this.schedule(update.docChanged ? HIERARCHY_LENS_EDIT_IDLE_MS : undefined);
  }

  /** settle 回调取走「组字期间攒下的重排意图」（一次性）。 */
  takeCompositionPending(): boolean {
    if (!this.compositionPending) return false;
    this.compositionPending = false;
    return true;
  }

  schedule(delayMs?: number): void {
    postEditSchedulerFor(this.view).schedule(this.taskId, delayMs);
  }

  destroy(): void {
    this.unregister();
    // 使在途轮次失效（视图销毁后不得再 dispatch）。
    this.runId += 1;
  }

  private async run(): Promise<void> {
    // 门控第一层：非活动 tab / 服务器未就绪 / 正在 indexing → 一次请求都不发。
    // **保留上次结果**：清空会让图标在索引期间整片闪烁。
    if (!this.config.isActive()) return;
    if (!this.config.isQuiescent()) return;
    if (!this.config.getLanguageId()) return;

    const runId = ++this.runId;
    const docGen = this.docGen;
    let symbols: unknown;
    try {
      symbols = await this.symbols();
    } catch {
      return;
    }
    if (runId !== this.runId) return;

    const plan = this.viewportPlan(symbols);
    if (plan.length === 0) {
      this.dispatch(runId, new Map());
      return;
    }
    const signature = planSignature(plan);

    const results = await mapWithConcurrency(plan, HIERARCHY_LENS_CONCURRENCY, (decl) =>
      this.queryLine(decl),
    );
    if (runId !== this.runId) return;
    // 文档代校验：await 期间编辑过 → 行号已经指向别的代码，本轮结果整批作废。
    // （只比签名不够：行号变化在「同一份旧符号表 + 同一视口」下算出的签名是一样的，
    //  必须看编辑本身有没有发生。）
    if (this.docGen !== docGen) return;
    // 签名校验：await 期间目标集合变了（滚动 / 折叠改变了视口）→ 丢弃本轮。
    if (planSignature(this.viewportPlan(symbols)) !== signature) return;
    this.dispatch(runId, buildHierarchyOverlay(plan, results));
  }

  /** 本视图当前文档代的符号表（同代复用；失败不缓存以便重试）。 */
  private symbols(): Promise<unknown> {
    return this.symbolCache.get(this.docGen, () => this.config.loadSymbols(this.config.uri));
  }

  /**
   * 单行的层级关系：**先正向、为空再反向**（design §4.2 的每行判定）。
   *
   * 顺序不能反：接口方法上的正向查询命中即 `⤓N`（当前是接口侧）；反向只在正向为空时
   * 才有意义（实现方法行 → `⤒`）。失败落 `null`（无图标），不打断整轮。
   */
  private queryLine(decl: DeclarationLine): Promise<HierarchyResult | null> {
    return this.lineCache.get(this.docGen, decl.line, decl.character, () =>
      this.queryLineUncached(decl),
    );
  }

  private async queryLineUncached(decl: DeclarationLine): Promise<HierarchyResult | null> {
    return queryDeclaration(
      this.config.findBackground,
      this.config.uri,
      decl,
      this.config.canReverse(decl.line, decl.character),
    );
  }

  /** 视口内的候选声明行（同一份符号表 + 当前视口，是签名校验的共用判据）。 */
  private viewportPlan(symbols: unknown): DeclarationLine[] {
    const state = this.view.state;
    const viewport = this.view.viewport;
    return linesInViewport(
      declarationLines(flattenDocumentSymbols(symbols), (line) => {
        if (line < 1 || line > state.doc.lines) return null;
        return state.doc.line(line).text;
      }),
      state.doc.lineAt(viewport.from).number,
      state.doc.lineAt(viewport.to).number,
    );
  }

  private dispatch(runId: number, overlay: HierarchyOverlay): void {
    if (runId !== this.runId) return;
    try {
      this.view.dispatch({ effects: setHierarchyOverlayEffect.of(overlay) });
    } catch {
      // 视图在 await 期间被销毁。
    }
  }
}

/**
 * 调度器扩展：覆盖 field + 挂 ViewPlugin。
 *
 * **装配入口是 `createHierarchyLens`**（贡献 + 主题 + 本扩展 + 光标投影）——
 * 单独使用本函数会拿到「有结果但没有图标」的半装配态。
 */
export function createHierarchyLensLoader(config: HierarchyLensConfig): Extension {
  return [
    hierarchyOverlayField,
    ViewPlugin.fromClass(
      class {
        private readonly scheduler: HierarchyLensScheduler;

        private readonly unsubscribe: () => void;

        private readonly unsubscribeSettle: () => void;

        constructor(readonly view: EditorView) {
          this.scheduler = new HierarchyLensScheduler(view, config);
          this.unsubscribeSettle = onEditorCompositionSettled(view, () => {
            // 组字结束 = 编辑刚发生：走编辑后的更长静默门槛。
            if (this.scheduler.takeCompositionPending()) {
              this.scheduler.schedule(HIERARCHY_LENS_EDIT_IDLE_MS);
            }
          });
          // 构造期只排异步任务，不派发（CM 更新周期内禁止 dispatch）。
          this.scheduler.schedule();
          // 变静默即补跑一轮（冷启动期间打开的文件否则要等用户操作才出图标）。
          this.unsubscribe =
            config.subscribeQuiescent?.(() => this.scheduler.schedule()) ?? (() => {});
        }

        update(update: ViewUpdate): void {
          this.scheduler.onUpdate(update);
        }

        destroy(): void {
          this.unsubscribe();
          this.unsubscribeSettle();
          this.scheduler.destroy();
        }
      },
    ),
  ];
}
