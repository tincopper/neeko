import type { Extension } from '@codemirror/state';
import { StateEffect, StateField } from '@codemirror/state';
import { Decoration, DecorationSet, EditorView } from '@codemirror/view';
import { useMemo } from 'react';

import { resolveLspPositionFromOffset } from '@/shared/utils/lspPosition';
import { IS_MACOS } from '@/shared/utils/platform';

import { lspGoToDefinition } from '../api/lspApi';
import { createDebouncedLatestRunner } from '../requestTracker';

import { definitionCacheKey, getOrFetchDefinition } from './lspCache';

/** Debounce for Cmd/Ctrl+hover definition probes (reduces gopls flood). */
const LINK_HIGHLIGHT_DEBOUNCE_MS = 150;

/** probe 间 pending 去重窗口（latest-wins 语义，等价原默认行为）。 */
const PROBE_PENDING_SHARE_MS = 15_000;

const setLinkDeco = StateEffect.define<DecorationSet>();

const linkDecoField = StateField.define<DecorationSet>({
  create() {
    return Decoration.none;
  },
  update(deco, tr) {
    for (const e of tr.effects) {
      if (e.is(setLinkDeco)) return e.value;
    }
    return deco;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/**
 * 当前是否真的存在链接高亮。
 *
 * 事实源是 `linkDecoField`（读 state，不另存布尔影子 —— 外部 `clearLinkHighlight`
 * 也会把它清掉）。`field(field, false)` 返回 undefined = 字段未安装（扩展被 reconfigure
 * 摘除）⇒ 视为无高亮。
 */
function hasLinkHighlight(view: EditorView): boolean {
  try {
    const current = view.state.field(linkDecoField, false);
    return current != null && current !== Decoration.none;
  } catch {
    return false;
  }
}

/**
 * Clear the link highlight decoration on an editor view.
 *
 * 无高亮时是 **no-op**（不 dispatch）：指针移动（`mousemove`）是非状态事件，
 * 不得写入 CodeMirror 事务总线 —— 每次空转事务都会触发全部 gutter/plugin 重算，
 * 并让 CM `HoverPlugin.update` 把未决 hover 重试排到 20ms 后（hover 请求风暴，CPU 100%）。
 */
export function clearLinkHighlight(view: EditorView): void {
  if (!hasLinkHighlight(view)) return;
  view.dispatch({ effects: setLinkDeco.of(Decoration.none) });
}

const linkTheme = EditorView.theme({
  '.cm-lsp-link': {
    textDecoration: 'underline',
    textUnderlineOffset: '2px',
    cursor: 'pointer',
    backgroundColor: 'rgba(60, 130, 255, 0.08)',
    borderRadius: '2px',
  },
});

type LinkProbeArg = {
  clientX: number;
  clientY: number;
  view: EditorView;
};

type LinkProbeHit = {
  view: EditorView;
  from: number;
  to: number;
};

/**
 * CodeMirror extension that shows a clickable underline when
 * Cmd/Ctrl is held and the cursor hovers over a navigable symbol.
 *
 * Flood control:
 * - 150ms debounce on mousemove
 * - latest-wins: only the newest probe may update decorations
 * - probes are single-flight *among themselves* on the backend (dedicated
 *   `definition#probe` bucket) so moving across symbols cancels the previous
 *   probe, while an explicit jump (F12 / Cmd+Click) is never cancelled
 */
export function useLspLinkHighlightExtension(
  projectPath: string | null,
  languageId: string | null,
  uri: string,
): Extension {
  return useMemo(() => {
    if (!projectPath || !languageId || !uri) return [];

    const runner = createDebouncedLatestRunner<LinkProbeArg>({
      debounceMs: LINK_HIGHLIGHT_DEBOUNCE_MS,
    });

    function applyHighlight(view: EditorView, from: number, to: number) {
      const deco = Decoration.mark({ class: 'cm-lsp-link' });
      view.dispatch({
        effects: setLinkDeco.of(Decoration.set([deco.range(from, to)])),
      });
    }

    return [
      linkDecoField,
      linkTheme,
      EditorView.domEventHandlers({
        mousemove(event, view) {
          const modKey = IS_MACOS ? event.metaKey : event.ctrlKey;
          if (!modKey) {
            runner.cancel();
            clearLinkHighlight(view);
            return;
          }

          void runner
            .schedule(
              { clientX: event.clientX, clientY: event.clientY, view },
              async ({ clientX, clientY, view: v }): Promise<LinkProbeHit | false> => {
                const pos = v.posAtCoords({ x: clientX, y: clientY });
                const lspPos = resolveLspPositionFromOffset(pos, (p) => v.state.doc.lineAt(p));
                if (pos === null || !lspPos) return false;

                const word = v.state.wordAt(pos);
                if (!word) return false;

                const key = definitionCacheKey(projectPath, uri, lspPos.line, lspPos.character);
                const wrapped = await getOrFetchDefinition(
                  key,
                  () =>
                    lspGoToDefinition(
                      projectPath!,
                      languageId!,
                      uri,
                      lspPos.line,
                      lspPos.character,
                      true, // probe: best-effort decoration, never cancels a jump
                    ),
                  { sharePendingWithinMs: PROBE_PENDING_SHARE_MS },
                );

                if (!wrapped?.lspResult) return false;

                const currentWord = v.state.wordAt(pos);
                return {
                  view: v,
                  from: currentWord?.from ?? word.from,
                  to: currentWord?.to ?? word.to,
                };
              },
            )
            .then((result) => {
              // null = superseded/cancelled — leave existing decorations alone
              if (result === null) return;
              if (result === false) {
                clearLinkHighlight(view);
                return;
              }
              applyHighlight(result.view, result.from, result.to);
            })
            .catch(() => {
              // ignore — a newer schedule may already be in flight
            });
        },
        mouseleave(_event, view) {
          runner.cancel();
          clearLinkHighlight(view);
        },
      }),
    ];
  }, [projectPath, languageId, uri]);
}
