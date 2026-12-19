import { autocompletion } from '@codemirror/autocomplete';
import type {
  CompletionContext,
  CompletionResult,
  CompletionSource,
} from '@codemirror/autocomplete';
import { LSPPlugin, serverCompletionSource } from '@codemirror/lsp-client';
import type { Extension } from '@codemirror/state';
import { EditorView, tooltips, type Rect } from '@codemirror/view';

import { isEditorCompositionActive } from '@/features/editor/api/editorComposition';

import { getLspImportStrategy } from '../api/lspImportStrategy';

import { buildInfoPanel, buildModuleNodeFromCompletion, listItemMeta } from './completionRenderer';
import { completionTheme } from './completionTheme';
import { maybeAttachSnippetFallback } from './lspCompletionSnippetFallback';
import {
  applyImportStrategyToCompletion,
  prewarmCompletionStrategy,
} from './lspCompletionStrategy';

/**
 * Calculate width / height from a `Rect` ({left, right, top, bottom}).
 * CM6's `Rect` deliberately omits derived dimensions.
 */
function rectSize(r: Rect): { width: number; height: number } {
  return { width: r.right - r.left, height: r.bottom - r.top };
}

/**
 * Flip the info tooltip to the side with more room when the default placement
 * would overflow the viewport horizontally. CM6's built-in `positionInfo` keeps
 * the tooltip on the right of the completion list, which overflows on narrow
 * panes or when the caret sits near the right edge.
 *
 * Coordinate system — this is the tricky part. CM6 renders the info panel as a
 * CHILD of the completion-list tooltip DOM (`addInfoPane` does
 * `this.dom.appendChild(wrap)`), and `placeInfo` copies the returned `style`
 * straight onto it. The list tooltip is `position: fixed`, so the info panel's
 * absolute coordinates must be RELATIVE TO THE LIST DOM, not the viewport.
 * Returning viewport coordinates shifts the panel by `(list.left, list.top)`
 * and makes it overlap/clip against the list ("info panel covers the
 * dropdown"). We therefore subtract `list.top`/`list.left` from every value.
 *
 * Vertically the panel tracks the currently selected option (`option.top`,
 * IDEA-style) instead of pinning to the top of the list. It is clamped on
 * both edges so the panel never detaches from the list visually:
 *   - top    >= list.top    (never floats above the list)
 *   - bottom <= list.bottom (never hangs below the list)
 * and additionally clamped to the viewport so it never overflows the screen.
 *
 * When neither side has room for the full panel width, the panel sits on the
 * side with more space and narrows to what fits there (min 120px) instead of
 * overflowing the viewport edge — it never overlaps the list, so the dropdown
 * always stays readable.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function flipPositionInfo(
  _view: EditorView,
  list: Rect,
  option: Rect,
  infoRect: Rect,
  space: Rect,
) {
  const info = rectSize(infoRect);
  const listWidth = list.right - list.left;
  const gap = 4;

  const rightAvail = space.right - (list.right + gap);
  const leftAvail = list.left - gap - space.left;
  const fitsRight = rightAvail >= info.width;
  const fitsLeft = leftAvail >= info.width;

  // Prefer the right unless it overflows and the left has room. When neither
  // side can fit the full width, pick the side with more room so the panel
  // can stay as wide (and as inside the viewport) as possible.
  const side: 'left' | 'right' =
    fitsRight || (!fitsLeft && rightAvail >= leftAvail) ? 'right' : 'left';

  // Follow the selected option vertically (IDEA-style), but keep the panel
  // visually anchored to the list — it must never drift above the list top
  // or below the list bottom. Then clamp to the viewport as a final safety.
  // All rects are viewport coordinates; convert to list-relative at the end.
  const optionTop = option?.top ?? list.top;
  const listMinTop = list.top;
  const listMaxTop = list.bottom - info.height;
  const viewportMinTop = space.top;
  const viewportMaxTop = space.bottom - info.height;

  // Clamp within the list range first, then within the viewport.
  // When the panel is taller than the list, pin to the list top (the
  // panel will extend past the list bottom but at least starts aligned).
  const clampedToList =
    listMaxTop >= listMinTop ? Math.max(listMinTop, Math.min(optionTop, listMaxTop)) : listMinTop;
  const top = Math.max(viewportMinTop, Math.min(clampedToList, viewportMaxTop));

  // Shrink the panel when the chosen side cannot fit its full width, so it
  // never spills past the viewport edge or slides over the completion list.
  // The 120px floor keeps the panel legible even when the side is tiny
  // (a sliver of the panel may then cross the edge — unavoidable, and far
  // better than hiding the documentation entirely).
  const available = side === 'right' ? rightAvail : leftAvail;
  const panelWidth = Math.min(info.width, Math.max(120, available));

  const style = [
    `top: ${Math.max(0, top - list.top)}px`,
    side === 'right' ? `left: ${listWidth + gap}px` : `right: ${listWidth + gap}px`,
    `max-width: ${panelWidth}px`,
    'max-height: 340px',
    'overflow-y: auto',
  ].join(';');

  return {
    style,
    class: `cm-tooltip cm-tooltip-${side} cm-lsp-completion-info-wrapper`,
  };
}

/**
 * 输入停顿后触发自动补全的延迟（ms），传给 CM autocomplete 的 `activateOnTypingDelay`。
 *
 * **不能**在补全源内再自持定时器延迟：`CompletionContext` 的 `state`/`pos` 是发起
 * source 调用那一刻的快照，延迟期间继续输入会让服务器按新文档返回 `textEdit.range`，
 * 而 `completionResultRange(context, result)` 仍按旧文档换算 → 偏移越界，随后
 * autocomplete 的 `accept()` 用请求期间的 changeset 映射时抛
 * `Position N is out of range for changeset of length M`。浏览器/CM 原生延迟会在
 * 真正发请求前用当前文档重新构造 context，坐标基准始终一致。
 */
export const COMPLETION_DEBOUNCE_MS = 120;

/**
 * Wrap `@codemirror/lsp-client`'s `serverCompletionSource` so the selected
 * item's `info` panel shares the hover tooltip's `cm-lsp-hover-tooltip` class,
 * producing a pixel-identical look between code-completion detail and
 * mouse-hover documentation. Function completions without server snippets are
 * upgraded to parameter snippets (IDEA-style auto-fill).
 *
 * The wrapped source returns the same `CompletionResult` shape as the original.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function createThemedCompletionSource(context: CompletionContext): Promise<any> {
  return runThemedCompletionSource(context);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function runThemedCompletionSource(context: CompletionContext): Promise<any> {
  // IME 组字期：拼音临时串（n/i/h/a/o）会被上游识别为 identifier 触发，
  // 进而在 `getCompletions()` 里先 `client.sync()` 再发 `textDocument/completion`。
  // 必须在**调用标准源之前**拦截 —— 拿到结果再丢已经付过 IPC 与同步成本。
  if (context.view && isEditorCompositionActive(context.view)) return Promise.resolve(null);

  // 语言客户端句柄：`completionItem/resolve` 要走同一个
  // LSPClient（`lspHoverExtension.ts` 里取句柄的方式相同）。
  const plugin = context.view ? LSPPlugin.get(context.view) : null;

  // Delegate to the canonical source — keep completion behavior identical.
  return Promise.resolve(serverCompletionSource(context)).then(
    (result: CompletionResult | null) => {
      if (!result) return null;

      // `CompletionResult` exposes the items on `.options`. The
      // `serverCompletionSource` captures documentation inside each option's
      // `info` closure — we lift the rendered HTML out of it below.
      const options = (result as unknown as { options?: unknown[] }).options ?? [];

      // M4 导入策略三态（R4/AC4）：本轮补全按策略变换 option（`auto` = no-op）。
      // 一次请求读一次（同轮选项策略一致，无需逐项读取）。
      const importStrategy = getLspImportStrategy();

      // 自动导包探针（仅 DEV）：这里只能看到"库把 apply 装成了什么"，
      // **看不到** additionalTextEdits —— CM6 option 上不存在该字段（见 dist 的
      // option 字面量），在此判"有没有附加编辑"恒为假。真值在传输层：
      // `tauriLspTransport` 的 `[LSP-probe] completion response` 行
      // （with-additionalTextEdits=N）。
      if (import.meta.env.DEV) {
        const withApply = options.filter(
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          (o: any) => typeof o.apply === 'function',
        ).length;
        console.info(
          `[LSP-probe] completion: ${options.length} items, apply-fn=${withApply}`,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          options.slice(0, 3).map((o: any) => o.label),
        );
      }

      for (const option of options) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const item = option as any;

        // 注：`neekoNeedsResolve`（该项的 import 编辑被推迟到 resolve）由 patch 在
        // **构建期**判定 —— 只有那里能看到原始 item 的 `data`。这里再标注已经太晚：
        // 库装 `apply` 的分支早已求值完毕，延迟项会退化成插入裸 label。
        maybeAttachSnippetFallback(item);

        // M4：按策略变换 apply（`never` 剥离附加编辑只留插入 / `ask` 包确认）
        // + 包上「选中即 resolve → 主题化 info」的 info 函数（`lspCompletionStrategy`）。
        applyImportStrategyToCompletion(item, importStrategy, plugin, (docHtml) =>
          buildInfoPanel(item, item, docHtml),
        );

        // Apply the premium list-item look: icon type + cleaned detail（纯字符串推导，
        // 不建 DOM —— 响应循环逐候选项跑，模块路径节点由 addToOptions.render 懒构建）。
        const meta = listItemMeta(item);
        if (meta.type) item.type = meta.type;
        if (meta.detail) item.detail = meta.detail;
      }

      // 预热首个候选（CM6 打开列表时默认选中它）：把「选中→resolve→接受」的竞态
      // 窗口压到最小。必须在上面标注完 `neekoNeedsResolve` 之后再触发。
      // M4：`never` 下跳过预热（本就是为拿延迟编辑，拿了也丢）；`ask` 保留
      //（预览文案要靠它）。
      prewarmCompletionStrategy(options, importStrategy, plugin);

      return result;
    },
  );
}

/**
 * Drop-in replacement for `@codemirror/lsp-client`'s `serverCompletion()`.
 *
 * Returns an `Extension` that:
 *  1. Wraps the server completion source so info panels render with the
 *     hover tooltip class, matching mouse-hover docs.
 *  2. Upgrades bare-name function completions to parameter snippets so
 *     accepting them auto-fills arguments (IDEA-style).
 *  3. Overrides `positionInfo` so the detail panel follows the selected option
 *     and flips to the left when the editor's right edge would clip it.
 *
 * Pass `{ override: true }` to replace all completion sources (same semantics
 * as `serverCompletion`).
 */
export interface ThemedServerCompletionOptions {
  /** 与 LSP source 并列的本地 completion source（用户 snippet / 语言模板）。 */
  extraSources?: readonly CompletionSource[];
}

export function createThemedServerCompletion(
  options: ThemedServerCompletionOptions = {},
): Extension {
  // The `serverCompletionSource` already handles capability checks, document
  // syncing, and the LSP request lifecycle — we only re-skin the produced DOM
  // and upgrade function snippets. Note: `override` is unconditionally set so
  // our themed source is the only completion source — this is the same intent
  // as the upstream `serverCompletion({ override: true })` behavior.
  //
  // `completionTheme()` is an `EditorView.theme()` extension that injects
  // app-themed styles for the autocomplete dropdown, info panel, signature
  // help, and hover tooltips. Using `EditorView.theme()` (not global CSS)
  // is critical: CodeMirror ships a `baseTheme` with double-class selectors
  // (e.g. `.cm-tooltip.cm-tooltip-autocomplete`, specificity 0,2,0) that
  // would otherwise win over single-class rules in our stylesheet.
  //
  // `tooltips({ position: 'fixed' })` ensures the dropdown is positioned
  // relative to the viewport, not the editor container, so it can extend
  // past the editor's bottom edge without being clipped.
  return [
    completionTheme(),
    tooltips({ position: 'fixed' }),
    autocompletion({
      override: [createThemedCompletionSource, ...(options.extraSources ?? [])],
      // 自动补全（打字触发）延迟：停顿后才会用**当时**的文档构造 context 并请求，
      // 不在 source 内延迟（见 `COMPLETION_DEBOUNCE_MS` 注释）。
      activateOnTypingDelay: COMPLETION_DEBOUNCE_MS,
      positionInfo: flipPositionInfo,
      closeOnBlur: true,
      // Premium list-item class (spacing + two-line layout via CSS).
      optionClass: () => 'cm-completion-item-enhanced',
      // Inject the module-path node (second line of each item).
      addToOptions: [
        {
          render: (completion) => buildModuleNodeFromCompletion(completion),
          position: 30,
        },
      ],
    }),
  ] as Extension;
}
