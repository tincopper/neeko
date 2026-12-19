import { closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { history, historyKeymap, defaultKeymap } from '@codemirror/commands';
import { foldGutter, indentOnInput, bracketMatching } from '@codemirror/language';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import type { Extension } from '@codemirror/state';
import {
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  drawSelection,
  dropCursor,
  keymap,
  tooltips,
} from '@codemirror/view';
import type { EditorView } from '@codemirror/view';
import { useMemo } from 'react';

import { commentTranslationView } from '@/features/editor/comment/commentView';
import type { IndentUnit } from '@/features/editor/indent/detectIndent';
import { insertNewlineWithStructuralIndent } from '@/features/editor/indent/enterIndent';
import {
  INDENT_COMPARTMENT,
  indentConfigOf,
  indentTabKeymap,
} from '@/features/editor/indent/indentExtension';
import { multiCursorExtension } from '@/features/editor/multiCursor';
import { navigateCaretExtension } from '@/features/editor/navigateCaret';
import { neekoSearchExtension } from '@/features/editor/searchPanel';
import { createThemedServerCompletion, lspDiagnosticsProjection } from '@/features/lsp';
import { createCmTheme } from '@/shared/utils/codemirror';
import { imeSpaceGuard } from '@/shared/utils/codemirrorIme';
import { mouseClickGuard } from '@/shared/utils/codemirrorMouseClickGuard';

import { breakpointLineNumberMarkers } from '../gutter/breakpointLineNumberMarkers';
import { documentFileName } from '../language/documentFile';
import {
  askSelectionKeyBinding,
  NO_ASK_SELECTION,
  type AskSelectionHandlerRef,
} from '../selection-ai/askSelectionKeymap';
import { createLocalCompletionSource } from '../snippets/snippetCompletionSource';

const LOCAL_COMPLETION_SOURCE = createLocalCompletionSource();

interface UseEditorExtensionsParams {
  fontFamily: string;
  fontSize: number;
  langExtension: Extension | null | undefined;
  saveKeymap: Extension;
  viewStateExt: Extension;
  lspClientExt: Extension[];
  lspKeymap: Extension;
  quickFixExt: Extension;
  cmdClickExt: Extension;
  linkHighlightExt: Extension;
  /** 统一 gutter 列（断点 + 运行 + 额外贡献；门控关闭时为空）。 */
  bpGutterExt: Extension[];
  /**
   * Git 行级变更条列（旁路扩展）。**必须排在 `bpGutterExt` 左侧**：CM 按扩展注册顺序
   * 排 gutter，先注册者靠左。
   */
  gitChangeExt: Extension[];
  /**
   * 行尾 blame 注释扩展（仅当前行）。与 `gitChangeExt` 同型：`enabled=false` 时为空数组，
   * **数据不在这里**（经 StateField effect 推送）。
   */
  gitBlameExt?: Extension[];
  /**
   * **行号右侧**的扩展（如层级 lane 的独立 gutter 列）。
   *
   * 为什么单独一个槽位：IDEA 把实现标记放在行号与代码之间；放进 `bpGutterExt`
   * （断点列一侧）会与断点/运行图标挤在同一侧。装配顺序是硬契约，必须由组合根
   * 显式表达，不能让某个 gutter 扩展自己决定出现在哪一侧。
   */
  postLineNumberExt?: Extension[];
  /** 非受控文档同步（C2）：按键回写防抖 / 脏翻转 / 外部写入推入。 */
  docSyncExt: Extension;
  /** 文件的缩进单位（C3）：只在装配时取值，后续变化走 compartment 局部重配。 */
  indentUnit: IndentUnit;
  handleLnClick: (view: EditorView, lineFrom: number) => boolean;
  /**
   * 文件名（项目内相对路径）：断点位置判据按它取注释语法家族
   * （`gutter/runnableLine.ts` → `commentSyntax` 数据表）。
   */
  fileName: string;
  /**
   * ⌘K / Ctrl+K 的处理器（ref 形态）。**必须**是稳定引用：本 memo 的依赖即
   * CodeMirror 的扩展世界生命周期，把每次渲染新建的函数接进来会反复 reconfigure。
   * 处理器在读到时返回 `false`（空选区）即让默认行为继续。
   */
  askSelectionRef?: AskSelectionHandlerRef;
}

/**
 * 组装 CodeMirror extensions：tooltips 挂载、断点 gutter、基础能力、
 * 语言/LSP 扩展。返回含主题的 [extensions, cmTheme] 对。
 *
 * **不变量（配置纯净）**：本 memo 产出的数组是 `@uiw/react-codemirror` 的
 * `extensions` prop——它一变，宿主就 dispatch `StateEffect.reconfigure` 重建整个
 * 扩展世界（lint 等经 appendConfig 惰性安装的扩展会被丢掉）。因此依赖项**只能**
 * 是配置输入（字体、语言扩展、稳定 keymap/扩展引用），**禁止**把活文档内容、
 * `isDirty` 或每次渲染新建的 tab 对象接进来。回归护栏见
 * `__tests__/lspDiagnosticsProjection.test.ts` 与 useEditorSave/useLspNavigation 的稳定性用例。
 */
export function useEditorExtensions({
  fontFamily,
  fontSize,
  langExtension,
  saveKeymap,
  viewStateExt,
  lspClientExt,
  lspKeymap,
  quickFixExt,
  cmdClickExt,
  linkHighlightExt,
  bpGutterExt,
  gitChangeExt,
  gitBlameExt,
  postLineNumberExt,
  docSyncExt,
  indentUnit,
  fileName,
  handleLnClick,
  askSelectionRef,
}: UseEditorExtensionsParams) {
  // Create theme object (new reference triggers CodeMirror reconfigure)
  const cmTheme = useMemo(() => createCmTheme(fontFamily, fontSize), [fontFamily, fontSize]);

  // Build CodeMirror extensions
  // `indentUnit` 刻意不进依赖：单独变化走 compartment 局部重配，不能触发整段重建
  /* eslint-disable react-hooks/exhaustive-deps */
  const extensions = useMemo<Extension[]>(() => {
    const exts: Extension[] = [];

    // Tooltips (completion info panel, hover docs, signature help) are
    // rendered as CHILDREN of the CodeMirror DOM by default, which sits
    // inside `overflow-hidden` containers (FileViewer + ResizablePanel).
    // When CM6 positions tooltips as `absolute` (iOS devices, or after its
    // fixed→absolute fallback detection), `overflow: hidden` clips them at
    // the editor edge — the completion popup gets cropped and looks
    // "covered" by the left/right dock islands. Mounting the tooltip layer
    // on `document.body` puts it outside that clipping chain; `fixed`
    // positioning keeps it viewport-anchored with a top-level z-index.
    // Must be registered FIRST so it wins the `tooltipConfig` facet
    // (facet combine picks the first config with `parent`).
    exts.push(tooltips({ position: 'fixed', parent: document.body }));
    // 编辑器级补全基座：LSP source（有 client 时生效）+ 本地代码模块/语言模板。
    // 不再挂在 LSP client 上，否则无 LSP 的文件拿不到本地补全，且两份
    // `autocompletion` 配置的 override 会冲突。
    exts.push(createThemedServerCompletion({ extraSources: [LOCAL_COMPLETION_SOURCE] }));

    // Order: 变更条列（Git）→ unified gutter（断点 + 运行单列）→ line numbers → rest.
    // lineNumbers is ALWAYS registered here so debug sessions never remove it.
    if (gitChangeExt.length > 0) {
      exts.push(...gitChangeExt);
    }
    // blame 是行内装饰（非 gutter）：位置不影响列布局，紧跟变更高亮装配。
    if (gitBlameExt && gitBlameExt.length > 0) {
      exts.push(...gitBlameExt);
    }
    if (bpGutterExt.length > 0) {
      exts.push(...bpGutterExt);
    }
    // 断点画在行号槽内（IDEA 的做法）：必须与 `lineNumbers()` 同批装配 ——
    // 若挂在统一 gutter 列上，非 runnable 文件（列不建）连断点都会消失。
    exts.push(documentFileName.of(fileName));
    exts.push(breakpointLineNumberMarkers());
    exts.push(
      lineNumbers({
        formatNumber: (n) => String(n),
        // 只挂点击：hover 的可点击性提示是纯 CSS（`:hover` 变亮），不写状态 ——
        // 写状态会在鼠标移动时重建 marker，进而重排格子节点（抖动之源）。
        domEventHandlers: {
          mousedown(view, line) {
            return handleLnClick(view, line.from);
          },
        },
      }),
    );

    // 行号右侧（IDEA 的 Implementations 列位置）：层级 lane 等只读提示。
    if (postLineNumberExt && postLineNumberExt.length > 0) {
      exts.push(...postLineNumberExt);
    }

    exts.push(
      highlightActiveLineGutter(),
      highlightSpecialChars(),
      history(),
      foldGutter(),
      drawSelection(),
      dropCursor(),
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      highlightActiveLine(),
      navigateCaretExtension,
      keymap.of([
        // C4：Enter 必须排在 defaultKeymap 之前 —— 语法缩进优先，无规则时结构兜底。
        { key: 'Enter', run: insertNewlineWithStructuralIndent },
        // 选中 AI：⌘K / Ctrl+K。处理器在空选区返回 false，让默认行为继续。
        askSelectionKeyBinding(askSelectionRef ?? NO_ASK_SELECTION),
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...historyKeymap,
        ...completionKeymap,
      ]),
      // C3：Tab = 光标处插入（补到 tab stop）/ 选区整块缩进；Shift+Tab 反缩进。
      indentTabKeymap,
      // C3：缩进单位与 tabSize（compartment 承载，重配不丢惰性扩展）。
      // 这里取**当前** prop：本 memo 只在其余配置输入变化时重算，届时用最新单位重建基座，
      // 避免「重配后又被旧的冻结值覆盖」；单独的单位变化由 `useFileEditorDocument` 的
      // `INDENT_COMPARTMENT.reconfigure` 处理（不重建扩展世界）。
      INDENT_COMPARTMENT.of(indentConfigOf(indentUnit)),
      saveKeymap,
      // 页内内容搜索：查找面板 + Ctrl+F / Ctrl+G / Esc + 高亮所有选中匹配
      neekoSearchExtension(),
      highlightSelectionMatches(),
      keymap.of(searchKeymap),
      cmTheme,
      viewStateExt,
      // C3：多光标 / 列选择必须在 mouseClickGuard **之前**注册（同一
      // `EditorView.mouseSelectionStyle` facet，先注册者优先），且其 eventFilter 只认 Alt，
      // 普通点击仍由 guard 处理。
      multiCursorExtension(),
      mouseClickGuard(),
      imeSpaceGuard(),
    );

    if (langExtension) exts.push(langExtension);

    // LSP 诊断投影：让 `setDiagnostics` 推送的波浪线在编辑器配置重建（reconfigure
    // 丢弃 lint 经 appendConfig 惰性安装的渲染扩展）后自愈。刻意**不**放进
    // `lspClientExt`——它随 client 挂载/释放起落，会把投影字段一起摘掉；
    // 这里按「编辑器级稳定扩展」装配，生命周期 = EditorView。
    exts.push(lspDiagnosticsProjection());

    // 注释译文：`StateField`（数据）+ `ViewPlugin`（渲染）都是**模块级单例**，
    // 因此放进稳定段不引入配置抖动（AC16）。
    //
    // 关键：这里放的是 **field + view 两个扩展本身**，不是译文数据 —— 译文经
    // `setCommentTranslations` effect 推送。若把译文接进 `extensions` 依赖，
    // 每批译文到达都会触发 reconfigure，把 lint 等惰性扩展丢弃
    // （`quality-guidelines.md` 禁止模式 10）。

    // LSP: @codemirror/lsp-client plugin (hover, diagnostics, completion, document sync)
    // + custom keybinding (F12/Shift+F12) + Cmd+Click jump + link highlight
    // (Cmd/Ctrl+hover underline)
    exts.push(commentTranslationView());

    // C2：文档同步是编辑器级稳定扩展（身份用 ref 读最新 tab），不进配置抖动依赖。
    exts.push(docSyncExt);

    exts.push(...lspClientExt);
    exts.push(lspKeymap);
    exts.push(quickFixExt);
    exts.push(cmdClickExt);
    exts.push(linkHighlightExt);

    return exts;
  }, [
    langExtension,
    cmTheme,
    saveKeymap,
    viewStateExt,
    lspClientExt,
    lspKeymap,
    quickFixExt,
    cmdClickExt,
    linkHighlightExt,
    bpGutterExt,
    gitChangeExt,
    gitBlameExt,
    docSyncExt,
    fileName,
    handleLnClick,
    askSelectionRef,
    // 其余依赖变化时本闭包取的是最近一次渲染的 prop（useMemo 只在依赖变化时执行）。
  ]);
  /* eslint-enable react-hooks/exhaustive-deps */

  return { extensions, cmTheme };
}
