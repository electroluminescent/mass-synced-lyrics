// node --test test/edits.test.js : edits as operations (text, words, bars, drags), undo and redo.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'edits.js')).href);
const cand = { synced: true, lines: [
  { start: 1, end: 4, text: 'Paper boats sail', words: [[1, 'Paper'], [2, 'boats'], [3, 'sail']] },
  { start: 4, end: 8, text: 'On the river', words: [] },
  { start: 8, end: 10, text: '', words: [] },
] };

test('a version becomes a document with ends, and words start with their line', async () => {
  const E = await load();
  const d = E.docFrom(cand, 12);
  assert.deepEqual(d.map((l) => [l.start, l.end]), [[1, 4], [4, 8], [8, 12]]);
  assert.equal(d[0].words.length, 3);
  assert.deepEqual(E.docFrom({ synced: false, lines: [] }, 5), []);
});

test('typing in a word or a bar; emptying a word removes it', async () => {
  const E = await load();
  let d = E.docFrom(cand, 12);
  d = E.apply(d, { op: 'word', i: 0, j: 1, text: 'ships' }, 12);
  assert.equal(d[0].text, 'Paper ships sail');
  d = E.apply(d, { op: 'word', i: 0, j: 0, text: '' }, 12);
  assert.deepEqual(d[0].words.map((w) => [w.t, w.text]), [[1, 'ships'], [3, 'sail']]);
  d = E.apply(d, { op: 'text', i: 2, text: 'Now a bar' }, 12);
  assert.equal(d[2].text, 'Now a bar');
});

test('inserting a word divides the segment there; a plain bar gets its first divide', async () => {
  const E = await load();
  let d = E.docFrom(cand, 12);
  d = E.apply(d, { op: 'insertWord', i: 1, t: 6 }, 12);
  assert.deepEqual(d[1].words.map((w) => [w.t, w.text]), [[4, 'On the river'], [6, '']]);
  d = E.apply(d, { op: 'insertWord', i: 0, t: 2.5 }, 12);
  assert.deepEqual(d[0].words.map((w) => w.t), [1, 2, 2.5, 3]);
  assert.throws(() => E.apply(d, { op: 'insertWord', i: 0, t: 2.5 }, 12));
});

test('inserting a bar after one; deleting a bar', async () => {
  const E = await load();
  let d = E.docFrom(cand, 12);
  const t = E.insertBarTime(d, 1);
  assert.equal(t, 6);
  d = E.apply(d, { op: 'insertBar', after: 1, t }, 12);
  assert.deepEqual(d.map((l) => [l.start, l.end, l.text]), [[1, 4, 'Paper boats sail'], [4, 6, 'On the river'], [6, 8, ''], [8, 12, '']]);
  const t0 = E.insertBarTime(d, 0);
  assert.ok(t0 > 3 && t0 < 4, `after the last word: ${t0}`);
  d = E.apply(d, { op: 'removeBar', i: 2 }, 12);
  assert.equal(d[1].end, 8);
});

test('dragging a word pushes the ones it meets, both ways, within the line', async () => {
  const E = await load();
  const d = E.docFrom(cand, 12);
  assert.deepEqual(E.dragWord(d[0], 1, 3.5), [1, 3.5, 3.55]);
  assert.deepEqual(E.dragWord(d[0], 2, 1.5).map((x) => +x.toFixed(2)), [1, 1.45, 1.5]);
  assert.deepEqual(E.dragWord(d[0], 2, 99), [1, 2, 3.95]);
  assert.equal(E.dragStart(d, 1, 0), 3.05);              // not before the last word of the bar before
});

test('undo and redo per version; replay skips edits that no longer fit', async () => {
  const E = await load();
  const h = new E.History({ a: [{ op: 'text', i: 1, text: 'x' }] });
  h.push('a', { op: 'text', i: 1, text: 'y' });
  assert.equal(E.replay(E.docFrom(cand, 12), h.list('a'), 12)[1].text, 'y');
  h.undo('a');
  assert.equal(E.replay(E.docFrom(cand, 12), h.list('a'), 12)[1].text, 'x');
  assert.ok(h.canRedo('a') && !h.canUndo('b'));
  h.redoOne('a');
  assert.deepEqual(h.toJSON(), { a: [{ op: 'text', i: 1, text: 'x' }, { op: 'text', i: 1, text: 'y' }] });
  assert.equal(E.replay(E.docFrom(cand, 12), [{ op: 'text', i: 99, text: 'z' }, { op: 'text', i: 0, text: 'ok' }], 12)[0].text, 'ok');
});

test('the list: parts longer than 10 s are drawn 10 s long, and the longest bar fills the width', async () => {
  const E = await load();
  const doc = E.docFrom({ synced: true, lines: [
    { start: 0, end: 4, text: 'a b', words: [[0, 'a'], [1, 'b']] },
    { start: 4, end: 30, text: 'long', words: [[4, 'long'], [20, 'tail']] },
  ] }, 30);
  const lay = E.rowLayout(doc[1]);
  assert.deepEqual(lay.segs.map((s) => [s.x, s.len, s.capped]), [[0, 10, true], [10, 10, false]]);
  assert.equal(lay.total, 20);
  assert.equal(E.listScale(doc, 400), 20);           // 400 px over the longest bar as drawn (20 s)
});

test('edges and divides: selecting two selects everything between; moved together or stretched from the far edge', async () => {
  const E = await load();
  const doc = E.docFrom({ synced: true, lines: [
    { start: 1, end: 4, text: 'a b c', words: [[1, 'a'], [2, 'b'], [3, 'c']] },
    { start: 4, end: 6, text: 'd', words: [] },
    { start: 6, end: 9, text: 'e', words: [] },
  ] }, 10);
  const hs = E.handles(doc);
  assert.deepEqual(hs.map((h) => h.key), ['s:0', 'w:0:1', 'w:0:2', 's:1', 's:2']);
  const [lo, hi] = E.selectionRange(hs, new Set(['s:1', 'w:0:1']));
  assert.deepEqual([lo, hi], [1, 3]);                                   // w:0:1 … s:1, with w:0:2 between
  // moved together by +0.5 (held at s:1)
  let times = E.rangeTimes(doc, hs, lo, hi, 3, 4.5, false, 10);
  assert.deepEqual(times, [2.5, 3.5, 4.5]);
  let d = E.apply(doc, E.timesOp(doc, hs, lo, times), 10);
  assert.deepEqual(d[0].words.map((w) => w.t), [1, 2.5, 3.5]);
  assert.equal(d[1].start, 4.5);
  // can't pass the next edge (s:2 at 6)
  assert.deepEqual(E.rangeTimes(doc, hs, lo, hi, 3, 99, false, 10).map((x) => +x.toFixed(2)), [3.95, 4.95, 5.95]);
  // stretched: held at s:1 (4 → 5), from the furthest selected edge w:0:1 (2): ×1.5
  times = E.rangeTimes(doc, hs, lo, hi, 3, 5, true, 10);
  assert.deepEqual(times, [2, 3.5, 5]);
  d = E.apply(doc, E.timesOp(doc, hs, lo, times), 10);
  assert.equal(d[0].end, 5);
});

test('Shift-drag separates (a gap, nothing else moves); separate into a new bar; merge bars', async () => {
  const E = await load();
  const doc = E.docFrom({ synced: true, lines: [
    { start: 1, end: 4, text: 'a b c', words: [[1, 'a'], [2, 'b'], [3, 'c']] },
    { start: 4, end: 6, text: 'd', words: [] },
    { start: 6, end: 9, text: 'e', words: [] },
  ] }, 10);
  // a word divide dragged right: "b" starts later, a gap where it was; "a" and "c" stay
  let d = E.apply(doc, E.separateOp(doc, { kind: 'word', i: 0, j: 1 }, 2.4), 10);
  assert.deepEqual(d[0].words.map((w) => [w.t, w.text]), [[1, 'a'], [2, ''], [2.4, 'b'], [3, 'c']]);
  // dragged left: "a" ends earlier
  d = E.apply(doc, E.separateOp(doc, { kind: 'word', i: 0, j: 1 }, 1.5), 10);
  assert.deepEqual(d[0].words.map((w) => [w.t, w.text]), [[1, 'a'], [1.5, ''], [2, 'b'], [3, 'c']]);
  // a bar's start dragged right: a gap line before it; the bar before still ends at 4
  d = E.apply(doc, E.separateOp(doc, { kind: 'start', i: 1 }, 4.5), 10);
  assert.deepEqual(d.map((l) => [l.start, l.text]), [[1, 'a b c'], [4, ''], [4.5, 'd'], [6, 'e']]);
  // dragged left: the bar before ends earlier, this one still starts at 4
  d = E.apply(doc, E.separateOp(doc, { kind: 'start', i: 1 }, 3.5), 10);
  assert.deepEqual(d.map((l) => [l.start, l.text]), [[1, 'a b c'], [3.5, ''], [4, 'd'], [6, 'e']]);
  assert.equal(E.separateOp(doc, { kind: 'start', i: 1 }, 2.5) && E.separateOp(doc, { kind: 'start', i: 1 }, 2.5).t, 3.05);   // not before "c"
  // separate into a new bar at "b"
  d = E.apply(doc, { op: 'insertBar', after: 0, t: 2 }, 10);
  assert.deepEqual(d.map((l) => [l.start, l.text]), [[1, 'a'], [2, 'b c'], [4, 'd'], [6, 'e']]);
  // merge "d" and "e": one bar, each keeps its time as a word
  d = E.apply(doc, { op: 'mergeBars', i: 1 }, 10);
  assert.deepEqual(d.map((l) => [l.start, l.text]), [[1, 'a b c'], [4, 'd e']]);
  assert.deepEqual(d[1].words.map((w) => [w.t, w.text]), [[4, 'd'], [6, 'e']]);
  // merge across a gap: the gap goes
  d = E.apply(E.apply(doc, { op: 'insertGap', before: 2, t: 5 }, 10), { op: 'mergeBars', i: 1 }, 10);
  assert.deepEqual(d.map((l) => [l.start, l.text]), [[1, 'a b c'], [4, 'd'], [6, 'e']]);
});

test('written out as LRC: word times, plain lines, gaps; a lead-in before the first word kept as the line start', async () => {
  const E = await load();
  const lead = { synced: true, lines: [{ start: 0.5, end: 2, text: 'Late start', words: [[1, 'Late'], [1.5, 'start']] }] };
  assert.equal(E.toLrc(E.docFrom(cand, 12)), '[00:01.00]<00:01.00>Paper <00:02.00>boats <00:03.00>sail\n[00:04.00]On the river\n[00:08.00]');
  assert.equal(E.toLrc(E.docFrom(lead, 4)), '[00:00.50]<00:01.00>Late <00:01.50>start');
  const d = E.apply(E.docFrom(cand, 12), { op: 'word', i: 0, j: 1, text: 'ships' }, 12);
  assert.match(E.toLrc(d), /<00:02\.00>ships/);
  assert.equal(E.toLrc([{ start: 65.432, end: 70, text: 'x', words: [] }]), '[01:05.43]x');
  // a pause (an empty word) keeps its time; a word of several (no time between them) stays one
  const paused = [{ start: 3.5, end: 5, text: 'Second line', words: [{ t: 3.5, text: 'Second line' }, { t: 4.2, text: '' }] }];
  assert.equal(E.toLrc(paused), '[00:03.50]<00:03.50>Second line <00:04.20>');
});

test('untimed words join the word before them (as LRC read back gives them)', async () => {
  const E = await load();
  const c = { synced: true, lines: [{ start: 3.5, end: 5, text: 'Second line', words: [[3.5, 'Second'], [null, 'line'], [4.2, '']] },
    { start: 5, end: 7, text: 'Pre word two', words: [[null, 'Pre'], [5.5, 'word'], [6, 'two']] }] };
  const d = E.docFrom(c, 7);
  assert.deepEqual(d[0].words, [{ t: 3.5, text: 'Second line' }, { t: 4.2, text: '' }]);
  assert.deepEqual(d[1].words.map((w) => [w.t, w.text]), [[5, 'Pre'], [5.5, 'word'], [6, 'two']]);
  assert.equal(E.toLrc(d), '[00:03.50]<00:03.50>Second line <00:04.20>\n[00:05.00]<00:05.00>Pre <00:05.50>word <00:06.00>two');
});

test('where a time falls along a row as drawn (long parts drawn CAP long)', async () => {
  const E = await load();
  const d = E.docFrom(cand, 30);
  assert.equal(E.rowX(d[0], 1.5), 0.5);
  assert.equal(E.rowX(d[0], 3.25), 2.25);
  assert.equal(E.rowX(d[1], 4), 0);
  const long = { start: 0, end: 30, text: 'held', words: [] };
  assert.equal(E.rowX(long, 29), E.CAP);                                   // drawn CAP long: the needle stops at its end
  assert.equal(E.rowX(d[0], 0), 0);
});
