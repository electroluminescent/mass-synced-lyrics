// node --test test/model.test.js : the Edit page's data (timelines, playing line, list helpers).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'model.js')).href);

const cand = (key, source, synced, lines) => ({ key, source, label: key, synced, lines, detail: '' });
const L = (start, end, text, words) => ({ start, end, text, words });

test('timelines: Heard, Current, each file beside the song, Edited', async () => {
  const m = await load();
  const open = { heard: { status: 'planned', words: [] }, candidates: [
    cand('embedded:USLT', 'embedded', true, [L(1, 3, 'a'), L(3, 5, '')]),
    cand('folder:Song.lrc', 'folder', true, [L(1.2, 3, 'a', [[1.2, 'a']])]),
    cand('folder:Song.txt', 'folder', false, [L(null, null, 'plain')]),
  ] };
  const choice = m.defaultChoice(open.candidates);
  assert.equal(choice, 'folder:Song.lrc');
  const lanes = m.buildLanes(open, { show_heard: true }, choice);
  assert.deepEqual(lanes.map((l) => l.key), ['heard', 'embedded:USLT', 'folder:Song.lrc', 'folder:Song.txt', 'edited']);
  assert.ok(lanes[4].editable);
  assert.equal(lanes[0].status, 'planned');
  assert.equal(lanes[1].bars.length, 1);                 // the empty line is a gap, not a bar
  assert.deepEqual(lanes[2].bars[0].words, [{ t: 1.2, text: 'a' }]);
  assert.ok(lanes[3].plain && lanes[3].bars.length === 0);
  assert.equal(lanes[4].bars[0].start, 1.2);
  assert.deepEqual(m.buildLanes(open, { show_heard: false }, choice).map((l) => l.key)[0], 'embedded:USLT');
});

test('no lyrics in the file still shows Current, with why', async () => {
  const m = await load();
  const lanes = m.buildLanes({ candidates: [] }, { src_embedded: false }, null);
  const cur = lanes.find((l) => l.key === 'current');
  assert.match(cur.note, /turned off/);
  assert.equal(lanes[lanes.length - 1].note, 'No lyrics to edit yet');
});

test('the playing line and bar', async () => {
  const m = await load();
  const lines = [L(1, 2, 'a'), L(2, 4, 'b'), L(4, 6, 'c')];
  assert.equal(m.lineAt(lines, 0.5), -1);
  assert.equal(m.lineAt(lines, 2), 1);
  assert.equal(m.lineAt(lines, 99), 2);
  assert.equal(m.barAt(m.barsOf(lines), 4.5).text, 'c');
});

test('list helpers and badges', async () => {
  const m = await load();
  const rows = m.mergeRows([{ id: 'a', title: 'x' }], [{ id: 'b', title: 'y' }, { id: 'a', title: 'z' }]);
  assert.deepEqual(rows.map((r) => r.title), ['z', 'y']);
  assert.equal(m.filterRows([{ title: 'Paper Boats', artist: 'A', album: '', name: '' }], 'boats a').length, 1);
  assert.equal(m.formatBadge({ format: 'DSF', dsd: true, sample_rate: 2822400 }), 'DSF · DSD64 · 2.8 MHz');
  assert.equal(m.formatBadge({ format: 'FLAC', sample_rate: 96000, bits: 24 }), 'FLAC · 96 kHz · 24-bit');
  assert.equal(m.lyricsBadge({ embedded: 'synced', folder: 2 }), 'In file ⏱ · 2 files');
  assert.equal(m.tickStep(8, 800), 1);
});

test('heard words: brighter the surer, dimmed below Confident from', async () => {
  const m = await load();
  const lanes = m.buildLanes({ heard: { status: 'ready', words: [[1, 1.4, 'hey', 0.9], [2, 2.2, 'uh', 0.2]], model: 'small' }, candidates: [] },
    { show_heard: true, heard_min_confidence: 50 }, null);
  const h = lanes[0];
  assert.ok(h.heard && h.minConf === 0.5);
  assert.deepEqual(h.bars.map((b) => b.conf), [0.9, 0.2]);
  assert.ok(m.heardAlpha(0.9, 0.5) > m.heardAlpha(0.6, 0.5));
  assert.equal(m.heardAlpha(0.2, 0.5), 0.13);
});
