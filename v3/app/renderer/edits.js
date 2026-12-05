// Your edits to a song, as a list of operations on the version they started from (pure: tested with node).
//
// A document is the version's timed lines: [{start, end, text, words: [{t, text}]}]. Lines with an empty text
// are gaps (they end the line before them). A line's words, when it has any, start with the line.
// Operations (each one undoable):
//   {op:'text', i, text}            a line's text (lines without word times)
//   {op:'word', i, j, text}         a word's text (empty: the word is removed)
//   {op:'insertWord', i, t}         a new, empty word starting at t (the segment under t is divided there)
//   {op:'removeWord', i, j}
//   {op:'insertBar', after, t}      a new, empty bar starting at t, after line `after`
//   {op:'removeBar', i}
//   {op:'times', i, start, words}   where the line and each of its words start (drags)

export const MIN = 0.05;          // the shortest a word or bar can be (s)

export function docFrom(cand, duration) {
  if (!cand || !cand.synced) return [];
  const doc = cand.lines.filter((l) => l.start !== null && l.start !== undefined).map((l) => {
    const words = (l.words || []).filter((w) => w[0] !== null && w[0] !== undefined).map((w) => ({ t: w[0], text: w[1] }));
    if (words.length && words[0].t > l.start + 1e-6) words.unshift({ t: l.start, text: '' });   // lead-in before the first timed word
    return { start: l.start, end: l.end, text: l.text || '', words: words.length > 1 ? words : [] };
  });
  return withEnds(doc, duration);
}

export function withEnds(doc, duration) {
  for (let i = 0; i < doc.length; i++) {
    const nxt = i + 1 < doc.length ? doc[i + 1].start : null;
    doc[i].end = nxt !== null ? nxt : Math.max(duration || 0, doc[i].start + 2);
  }
  return doc;
}

const joinWords = (words) => words.map((w) => w.text.trim()).filter(Boolean).join(' ');
const clone = (doc) => doc.map((l) => ({ ...l, words: l.words.map((w) => ({ ...w })) }));

function settle(line) {
  // one word left: the line is plain again; otherwise the text follows the words
  if (line.words.length === 1) { line.text = line.words[0].text; line.words = []; }
  else if (line.words.length) { line.words[0].t = line.start; line.text = joinWords(line.words); }
}

export function apply(doc, op, duration) {
  const d = clone(doc);
  const L = (i) => { if (!d[i]) throw new Error(`no line ${i}`); return d[i]; };
  switch (op.op) {
    case 'text': {
      const ln = L(op.i);
      ln.text = String(op.text).trim();
      ln.words = [];
      break;
    }
    case 'word': {
      const ln = L(op.i);
      if (!ln.words[op.j]) throw new Error(`no word ${op.j}`);
      if (!String(op.text).trim()) return apply(doc, { op: 'removeWord', i: op.i, j: op.j }, duration);
      ln.words[op.j].text = String(op.text).trim();
      settle(ln);
      break;
    }
    case 'removeWord': {
      const ln = L(op.i);
      ln.words.splice(op.j, 1);
      settle(ln);
      break;
    }
    case 'insertWord': {
      const ln = L(op.i);
      const t = Math.min(Math.max(op.t, ln.start + MIN), ln.end - MIN);
      if (!ln.words.length) ln.words = [{ t: ln.start, text: ln.text }];
      if (ln.words.some((w) => Math.abs(w.t - t) < MIN / 2)) throw new Error('a word already starts there');
      ln.words.push({ t, text: '' });
      ln.words.sort((a, b) => a.t - b.t);
      ln.text = joinWords(ln.words);
      break;
    }
    case 'insertBar': {
      const ln = L(op.after);
      const t = Math.min(Math.max(op.t, ln.start + MIN), ln.end - MIN);
      const moved = ln.words.filter((w) => w.t >= t);          // words after the new bar's start go with it
      ln.words = ln.words.filter((w) => w.t < t);
      settle(ln);
      const bar = { start: t, end: ln.end, text: '', words: moved };
      if (moved.length) { moved[0].t = t; settle(bar); }
      d.splice(op.after + 1, 0, bar);
      break;
    }
    case 'removeBar':
      L(op.i);
      d.splice(op.i, 1);
      break;
    case 'times': {
      const ln = L(op.i);
      ln.start = op.start;
      if (op.words && op.words.length === ln.words.length) ln.words.forEach((w, k) => { w.t = op.words[k]; });
      if (ln.words.length) ln.words[0].t = ln.start;
      break;
    }
    default:
      throw new Error(`unknown edit ${op.op}`);
  }
  return withEnds(d, duration);
}

/** The document after a list of edits; an edit that no longer fits (the version changed) is skipped. */
export function replay(base, ops, duration) {
  let d = clone(base);
  for (const op of ops || []) {
    try { d = apply(d, op, duration); } catch { /* skipped */ }
  }
  return d;
}

/** Where a new bar after line i starts: halfway through it, after its last word. */
export function insertBarTime(doc, i) {
  const ln = doc[i];
  const last = ln.words.length ? ln.words[ln.words.length - 1].t : ln.start;
  return Math.min(Math.max(ln.start + (ln.end - ln.start) / 2, last + 0.25), ln.end - MIN);
}

/** Dragging word j of line i to t: the words it meets are pushed along (both ways), within the line. */
export function dragWord(line, j, t) {
  const T = line.words.map((w) => w.t);
  const n = T.length;
  const lo = line.start + MIN * j, hi = line.end - MIN * (n - j);
  T[j] = Math.min(Math.max(t, lo), hi);
  for (let k = j + 1; k < n; k++) T[k] = Math.max(T[k], T[k - 1] + MIN);
  for (let k = j - 1; k >= 1; k--) T[k] = Math.min(T[k], T[k + 1] - MIN);
  return T;
}

/** Dragging the start of line i: between the line before (after its last word) and this line's second word. */
export function dragStart(doc, i, t) {
  const ln = doc[i], prev = doc[i - 1];
  let lo = 0;
  if (prev) lo = Math.max(prev.start, prev.words.length ? prev.words[prev.words.length - 1].t : prev.start) + MIN;
  const hi = ln.words.length > 1 ? ln.words[1].t - MIN : ln.end - MIN;
  return Math.min(Math.max(t, lo), hi);
}

/** For the timelines: the document as lines like a version's ({start, end, text, words: [[t, text]]}). */
export function toLines(doc) {
  return doc.map((l) => ({ start: l.start, end: l.end, text: l.text, words: l.words.map((w) => [w.t, w.text]) }));
}

/** The word of a line under t (index), or -1 for lines without word times. */
export function wordAt(line, t) {
  let j = -1;
  for (let k = 0; k < line.words.length; k++) if (line.words[k].t <= t + 1e-6) j = k;
  return line.words.length ? Math.max(0, j) : -1;
}

/** Per-version undo/redo, saved as {version: ops}. */
export class History {
  constructor(saved) {
    this.ops = {};
    this.redo = {};
    for (const [k, v] of Object.entries(saved || {})) if (Array.isArray(v)) this.ops[k] = v.slice();
  }
  list(k) { return this.ops[k] || (this.ops[k] = []); }
  push(k, op) { this.list(k).push(op); this.redo[k] = []; }
  undo(k) { const o = this.list(k).pop(); if (o) (this.redo[k] || (this.redo[k] = [])).push(o); return !!o; }
  redoOne(k) { const r = this.redo[k] || []; const o = r.pop(); if (o) this.list(k).push(o); return !!o; }
  canUndo(k) { return this.list(k).length > 0; }
  canRedo(k) { return (this.redo[k] || []).length > 0; }
  reset(k) { this.ops[k] = []; this.redo[k] = []; }
  toJSON() { return Object.fromEntries(Object.entries(this.ops).filter(([, v]) => v.length)); }
}

// ---------------------------------------------------------------- the Edited list's layout
export const CAP = 10;            // a segment longer than this (s) is drawn this long, and marked

/** A line's segments (its words, or the whole line) with where they're drawn, in seconds of the list's scale. */
export function rowLayout(line, cap = CAP) {
  const segs = line.words.length
    ? line.words.map((w, k) => ({ a: w.t, b: k + 1 < line.words.length ? line.words[k + 1].t : line.end, text: w.text, j: k }))
    : [{ a: line.start, b: line.end, text: line.text, j: -1 }];
  let x = 0;
  for (const s of segs) {
    s.dur = Math.max(0, s.b - s.a);
    s.capped = s.dur > cap;
    s.x = x;
    s.len = Math.min(s.dur, cap);
    x += s.len;
  }
  return { segs, total: x };
}

/** Pixels per second so the longest bar (as drawn) fills the width: everything fits, nothing scrolls sideways. */
export function listScale(doc, width, cap = CAP) {
  let longest = 1;
  for (const ln of doc) longest = Math.max(longest, rowLayout(ln, cap).total);
  return Math.max(1, width) / longest;
}
