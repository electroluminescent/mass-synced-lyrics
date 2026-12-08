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
//   {op:'batch', ops}               several of these as one step (moving or scaling a selection)
//   {op:'insertGap', before, t}     a gap (an empty line) starting at t, before line `before`
//   {op:'mergeBars', i}             line i+1 joined onto line i (each keeps its timing, as words); a gap is just removed

export const MIN = 0.05;          // the shortest a word or bar can be (s)

export function docFrom(cand, duration) {
  if (!cand || !cand.synced) return [];
  const doc = cand.lines.filter((l) => l.start !== null && l.start !== undefined).map((l) => {
    // a word without a time of its own goes with the word before it (it's sung in the same stretch); before any, with
    // the line's start
    const words = [];
    let before = '';
    for (const [t, text] of l.words || []) {
      if (t !== null && t !== undefined) words.push({ t, text });
      else if (words.length) words[words.length - 1].text = (words[words.length - 1].text + ' ' + text).trim();
      else before = (before + ' ' + text).trim();
    }
    if (words.length && (before || words[0].t > l.start + 1e-6)) words.unshift({ t: l.start, text: before });   // lead-in before the first timed word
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
    case 'insertGap': {
      const at = op.before;
      const prev = d[at - 1];
      if (!prev) throw new Error('no line before');
      const lastWord = prev.words.length ? prev.words[prev.words.length - 1].t : prev.start;
      if (op.t <= lastWord + MIN / 2 || (d[at] && op.t >= d[at].start - MIN / 2)) throw new Error('no room for a gap there');
      d.splice(at, 0, { start: op.t, end: d[at] ? d[at].start : prev.end, text: '', words: [] });
      break;
    }
    case 'mergeBars': {
      const a = L(op.i), b = L(op.i + 1);
      if (!b.text) { d.splice(op.i + 1, 1); break; }          // the gap after it: the bar just runs on
      if (!a.text) { d.splice(op.i, 1); break; }               // a gap before it: removed
      const wa = a.words.length ? a.words : [{ t: a.start, text: a.text }];
      const wb = b.words.length ? b.words : [{ t: b.start, text: b.text }];
      a.words = [...wa, ...wb];
      a.text = joinWords(a.words);
      d.splice(op.i + 1, 1);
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
    case 'batch': {                                          // several edits as one (a selection moved together)
      let r = d;
      for (const o of op.ops) r = apply(r, o, duration);
      return r;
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

/** Where t falls along a row as drawn (seconds from its left edge, with parts longer than `cap` drawn `cap` long). */
export function rowX(line, t, cap = CAP) {
  const lay = rowLayout(line, cap);
  for (let k = 0; k < lay.segs.length; k++) {
    const s = lay.segs[k];
    if (t < s.b || k === lay.segs.length - 1) return s.x + Math.min(Math.max(0, t - s.a), s.len);
  }
  return 0;
}

// ---------------------------------------------------------------- written out
const ts = (t) => {
  const cs = Math.round(Math.max(0, t) * 100);
  return `${String(Math.floor(cs / 6000)).padStart(2, '0')}:${String(Math.floor(cs / 100) % 60).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
};

/** The document as LRC: a line per bar, word times as <mm:ss.xx> (enhanced LRC), a gap as an empty timed line.
 *  Read back (lyrics.py, then docFrom) it's the same document. */
export function toLrc(doc) {
  const out = [];
  doc.forEach((ln) => {
    // every word with its time; an empty one is a pause (a time with no word), except the lead-in at the line's start
    const body = ln.words.length
      ? ln.words.filter((w, k) => k > 0 || w.text.trim()).map((w) => `<${ts(w.t)}>${w.text.trim()}`).join(' ')
      : (ln.text || '').trim();
    out.push(`[${ts(ln.start)}]${body}`);
  });
  return out.join('\n');
}

/** Pixels per second so the longest bar (as drawn) fills the width: everything fits, nothing scrolls sideways. */
export function listScale(doc, width, cap = CAP) {
  let longest = 1;
  for (const ln of doc) longest = Math.max(longest, rowLayout(ln, cap).total);
  return Math.max(1, width) / longest;
}

// ---------------------------------------------------------------- edges and divides, selected together
// Every place a time can be dragged in the list: each bar's start (which is also where the bar before ends) and
// each word's start inside a bar. Selecting some of them selects everything between the first and the last.

export function handles(doc) {
  const out = [];
  doc.forEach((ln, i) => {
    out.push({ key: `s:${i}`, kind: 'start', i, t: ln.start });
    ln.words.forEach((w, j) => { if (j > 0) out.push({ key: `w:${i}:${j}`, kind: 'word', i, j, t: w.t }); });
  });
  return out;
}

/** [first, last] index of the selection (everything between the first and last selected), or null. */
export function selectionRange(hs, keys) {
  let lo = -1, hi = -1;
  hs.forEach((h, k) => { if (keys.has(h.key)) { if (lo < 0) lo = k; hi = k; } });
  return lo < 0 ? null : [lo, hi];
}

/** New times for handles lo..hi when handle `grab` is dragged to t: moved together, or (scale) stretched from
 *  the selected edge furthest from it. Kept inside the handles around the selection, in order. */
export function rangeTimes(doc, hs, lo, hi, grab, t, scale, duration) {
  const T = hs.slice(lo, hi + 1).map((h) => h.t);
  const before = lo > 0 ? hs[lo - 1].t + MIN : 0;
  const last = doc[doc.length - 1];
  const after = hi + 1 < hs.length ? hs[hi + 1].t - MIN : Math.max(duration || 0, last ? last.end : 0) - MIN;
  const g = hs[grab].t;
  const anchor = grab - lo >= hi - grab ? lo : hi;                  // the selected edge furthest from the one held
  if (scale && anchor !== grab) {
    const A = hs[anchor].t;
    let k = (t - A) / (g - A);
    let gapMin = Infinity;
    for (let i = 1; i < T.length; i++) gapMin = Math.min(gapMin, T[i] - T[i - 1]);
    const kMin = Number.isFinite(gapMin) && gapMin > 0 ? MIN / gapMin : 0.01;
    const far = anchor === lo ? T[T.length - 1] : T[0];
    const kMax = anchor === lo ? (after - A) / Math.max(1e-6, far - A) : (A - before) / Math.max(1e-6, A - far);
    k = Math.min(Math.max(k, kMin), Math.max(kMin, kMax));
    return T.map((x) => A + (x - A) * k);
  }
  let delta = t - g;
  delta = Math.min(Math.max(delta, before - T[0]), after - T[T.length - 1]);
  return T.map((x) => x + delta);
}

/** The edit that puts handles lo.. at these times: one 'times' per line touched, as one step. */
export function timesOp(doc, hs, lo, times) {
  const lines = new Map();
  times.forEach((t, k) => {
    const h = hs[lo + k];
    if (!lines.has(h.i)) {
      const ln = doc[h.i];
      lines.set(h.i, { op: 'times', i: h.i, start: ln.start, words: ln.words.map((w) => w.t) });
    }
    const o = lines.get(h.i);
    const r = Math.round(t * 1000) / 1000;
    if (h.kind === 'start') { o.start = r; if (o.words.length) o.words[0] = r; } else o.words[h.j] = r;
  });
  return { op: 'batch', ops: [...lines.values()] };
}

/** Shift-dragging an edge or divide: it separates instead of moving. The side you drag away from stays where it
 *  was; a gap fills the space between (an empty line between bars, an empty segment between words). Nothing else
 *  moves. Returns the edit, or null when there's no room. */
export function separateOp(doc, h, t) {
  const ln = doc[h.i];
  if (h.kind === 'start') {
    if (h.i === 0) return null;
    const p = ln.start;
    if (t > p) {                                                       // this bar starts later; a gap before it
      const hi = ln.words.length > 1 ? ln.words[1].t - MIN : ln.end - MIN;
      const nt = Math.min(t, hi);
      if (nt < p + MIN) return null;
      const words = ln.words.map((w, k) => (k === 0 ? nt : w.t));
      return { op: 'batch', ops: [{ op: 'times', i: h.i, start: r3(nt), words: words.map(r3) }, { op: 'insertGap', before: h.i, t: r3(p) }] };
    }
    const prev = doc[h.i - 1];
    const lo = (prev.words.length ? prev.words[prev.words.length - 1].t : prev.start) + MIN;
    const nt = Math.max(t, lo);                                        // the bar before ends earlier; a gap after it
    if (nt > p - MIN) return null;
    return { op: 'insertGap', before: h.i, t: r3(nt) };
  }
  const p = ln.words[h.j].t;
  if (t > p) {                                                         // this word starts later; a gap before it
    const hi = h.j + 1 < ln.words.length ? ln.words[h.j + 1].t - MIN : ln.end - MIN;
    const nt = Math.min(t, hi);
    if (nt < p + MIN) return null;
    const words = ln.words.map((w, k) => (k === h.j ? nt : w.t));
    return { op: 'batch', ops: [{ op: 'times', i: h.i, start: ln.start, words: words.map(r3) }, { op: 'insertWord', i: h.i, t: r3(p) }] };
  }
  const nt = Math.max(t, ln.words[h.j - 1].t + MIN);                  // the word before ends earlier; a gap after it
  if (nt > p - MIN) return null;
  return { op: 'insertWord', i: h.i, t: r3(nt) };
}

const r3 = (t) => Math.round(t * 1000) / 1000;
