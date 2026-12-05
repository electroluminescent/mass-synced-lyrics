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
