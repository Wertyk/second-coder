type WordDiffRun = { kind: "equal" | "delete" | "insert"; text: string };

function wordsWithSpacing(text: string) {
  let offset = 0;
  const tokens = Array.from(text.matchAll(/\S+/gu), match => {
    const word = match[0];
    const spacing = text.slice(offset, match.index);
    offset = match.index + word.length;
    return { word, spacing };
  });
  return { tokens, trailing: text.slice(offset) };
}

export function diffWords(original: string, draft: string): WordDiffRun[] {
  const before = wordsWithSpacing(original);
  const after = wordsWithSpacing(draft);
  const a = before.tokens;
  const b = after.tokens;
  const lengths = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lengths[i][j] = a[i].word === b[j].word ? lengths[i + 1][j + 1] + 1
        : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }

  const runs: WordDiffRun[] = [];
  function append(kind: WordDiffRun["kind"], text: string) {
    if (!text) return;
    const previous = runs.at(-1);
    if (previous?.kind === kind) previous.text += text;
    else runs.push({ kind, text });
  }

  function appendSpacing(left: string, right: string) {
    if (left === right) append("equal", left);
    else {
      append("delete", left);
      append("insert", right);
    }
  }

  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i].word === b[j].word) {
      appendSpacing(a[i].spacing, b[j].spacing);
      append("equal", a[i].word);
      i++;
      j++;
    } else if (i < a.length && (j === b.length || lengths[i + 1][j] >= lengths[i][j + 1])) {
      append("delete", a[i].spacing + a[i].word);
      i++;
    } else {
      append("insert", b[j].spacing + b[j].word);
      j++;
    }
  }
  appendSpacing(before.trailing, after.trailing);
  return runs;
}
