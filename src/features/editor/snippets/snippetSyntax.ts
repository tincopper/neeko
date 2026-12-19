/**
 * 用户代码模块的占位符语法归一。
 *
 * CodeMirror 的 snippet 语法是 `${1}` / `${1:name}` / `${}`；用户也常用 VS Code 风格的
 * `$1` / `$0`。这里把后者转成 CM 语法（`$0` → `${}` 作为最后一个字段），已写成
 * `${...}` 的部分原样保留。
 */
export function normalizeSnippetTemplate(body: string): string {
  let out = '';
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === '\\' && i + 1 < body.length) {
      out += ch + body[i + 1];
      i++;
      continue;
    }
    if (ch === '$' && i + 1 < body.length && /[0-9]/.test(body[i + 1])) {
      let end = i + 1;
      while (end < body.length && /[0-9]/.test(body[end])) end++;
      const num = body.slice(i + 1, end);
      out += num === '0' ? '${}' : `\${${num}}`;
      i = end - 1;
      continue;
    }
    out += ch;
  }
  return out;
}
