/**
 * The word diff the assistant's cards show (hud-diff; ask-claude-improve D15): a token LCS over
 * words, whitespace and punctuation, with one whole replace beyond DIFF_TOKEN_CAP tokens.
 */

export type DiffOp = { op: 'eq' | 'del' | 'ins'; text: string };

/** Beyond this many tokens on either side the diff is one whole replace (the LCS table is n*m). */
export const DIFF_TOKEN_CAP = 4000;

/** Words, runs of whitespace and single punctuation marks are tokens. */
export function tokenize(s: string): string[] {
  return s.match(/[\p{L}\p{N}_'’%$-]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? [];
}

function push(out: DiffOp[], op: DiffOp['op'], text: string): void {
  if (!text) return;
  const last = out.at(-1);
  if (last && last.op === op) last.text += text;
  else out.push({ op, text });
}

/**
 * One change block per run of changes: a whitespace-only equal token between two changes joins
 * them (it is on both sides), so "Worked on" reads as one delete, and a block is its delete, then
 * its insert.
 */
function blocks(ops: readonly DiffOp[]): DiffOp[] {
  const out: DiffOp[] = [];
  let del = '';
  let ins = '';
  let open = false;
  const flush = () => {
    push(out, 'del', del);
    push(out, 'ins', ins);
    del = ins = '';
    open = false;
  };
  ops.forEach((o, i) => {
    if (o.op === 'del') {
      del += o.text;
      open = true;
    } else if (o.op === 'ins') {
      ins += o.text;
      open = true;
    } else if (open && /^\s+$/.test(o.text) && ops[i + 1] && ops[i + 1]!.op !== 'eq') {
      del += o.text;
      ins += o.text;
    } else {
      flush();
      push(out, 'eq', o.text);
    }
  });
  flush();
  return out;
}

/** A token LCS diff of `before` and `after` (design D15). */
export function wordDiff(before: string, after: string): DiffOp[] {
  if (before === after) return before ? [{ op: 'eq', text: before }] : [];
  if (!after) return [{ op: 'del', text: before }];
  if (!before) return [{ op: 'ins', text: after }];
  const a = tokenize(before);
  const b = tokenize(after);
  if (a.length >= DIFF_TOKEN_CAP || b.length >= DIFF_TOKEN_CAP) {
    return [
      { op: 'del', text: before },
      { op: 'ins', text: after },
    ];
  }
  // Common prefix and suffix first: the table only covers the changed middle.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const out: DiffOp[] = [];
  push(out, 'eq', a.slice(0, start).join(''));
  const ma = a.slice(start, endA);
  const mb = b.slice(start, endB);
  const n = ma.length;
  const m = mb.length;
  const lcs: Uint16Array[] = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) lcs[i]![j] = ma[i] === mb[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  }
  const mid: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (ma[i] === mb[j]) {
      push(mid, 'eq', ma[i++]!);
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) push(mid, 'del', ma[i++]!);
    else push(mid, 'ins', mb[j++]!);
  }
  while (i < n) push(mid, 'del', ma[i++]!);
  while (j < m) push(mid, 'ins', mb[j++]!);
  for (const o of blocks(mid)) push(out, o.op, o.text);
  push(out, 'eq', a.slice(endA).join(''));
  return out;
}
