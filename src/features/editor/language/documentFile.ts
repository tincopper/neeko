/**
 * 「这份文档是哪个文件」—— 语言派生判据的**输入**。
 *
 * `EditorState` 本身不含路径，而「注释怎么算」「这行有没有可执行代码」这类判断必须知道语言。
 * 装配层提供一次（`useEditorExtensions`），判据从 facet 读，不各自传参 —— 与
 * `runCodelensConfig` 同形态。
 *
 * 缺省空串 ⇒ `detectFamily('') === 'unknown'` ⇒ 无注释数据 ⇒ 判据一律**放行**
 * （不确定时不误拒合法断点）。
 */
import { Facet } from '@codemirror/state';

export const documentFileName = Facet.define<string, string>({
  // 取**第一个非空**文件名：装配层提供真实值，别处的空默认值不得把它盖掉。
  combine: (values) => values.find((v) => v !== '') ?? '',
});
