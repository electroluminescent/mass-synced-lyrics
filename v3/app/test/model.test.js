// node --test test/model.test.js : the Edit page's data (timelines, playing line, list helpers).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'model.js')).href);

const cand = (key, source, synced, lines) => ({ key, source, label: key, synced, lines, detail: '' });
const L = (start, end, text, words) => ({ start, end, text, words });

test('timelines: Interpreted, Current, each file beside the song, Edited', async () => {
  const m = await load();
  const open = { heard: { status: 'unavailable', why: 'x', words: [] }, candidates: [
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
  assert.equal(m.lyricsBadge({ embedded: 'synced', folder: 2 }), 'In file, synced · 2 files');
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

test('the song list grouped by artist and album, or by folders', async () => {
  const m = await load();
  const rows = [
    { id: '1', title: 'B', artist: 'X', album: 'One', track: '2', name: '02 B.flac', folder: 'C:\\Music\\X\\One' },
    { id: '2', title: 'A', artist: 'X', album: 'One', track: '1', name: '01 A.flac', folder: 'C:\\Music\\X\\One' },
    { id: '3', title: 'C', artist: '', album: '', name: 'c.mp3', folder: 'C:\\Music\\Y' },
  ];
  const t = m.buildTree(rows, 'artist');
  assert.deepEqual(t.children.map((g) => [g.label, g.count]), [['Music', 1], ['X', 2]]);   // no tags: the folder names
  assert.deepEqual(m.songsOf(t).map((r) => r.id), ['3', '2', '1']);           // by track number within an album
  assert.equal(t.children[0].children[0].label, 'Y');
  const f = m.buildTree(rows, 'folder');
  assert.equal(f.children[0].label, 'C:\\Music');
  assert.deepEqual(f.children[0].children.map((g) => g.label), ['X\\One', 'Y']);   // a folder with one folder is shown with it
  const items = m.flattenTree(f, new Set([f.children[0].children[0].key]));
  assert.deepEqual(items.map((i) => (i.kind === 'group' ? i.node.label : i.row.id)), ['C:\\Music', 'X\\One', 'Y', '3']);
});

test('the waveform stays in time with the timelines at any resolution', async () => {
  const { bufferPeaks } = await import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'audio.js')).href);
  for (const sampleRate of [44100, 48000]) {
    const len = sampleRate * 200, data = new Float32Array(len);
    for (const t of [3, 61.5, 187.25]) data[Math.round(t * sampleRate)] = 1;               // clicks at known times
    const buf = { length: len, numberOfChannels: 1, sampleRate, getChannelData: () => data };
    for (const rate of [100, 733, 1300, 2999]) {
      const p = bufferPeaks(buf, rate);
      for (const t of [3, 61.5, 187.25]) {
        const i = Math.floor(t * rate);                                                    // where it's drawn
        assert.ok(Math.max(p[i - 1] || 0, p[i], p[i + 1] || 0) === 255, `${sampleRate} Hz, ${rate}/s: click at ${t} s not at ${i}`);
      }
    }
  }
});

test('interpreted words in lines: a capital or a sentence end starts one, not every tenth word', async () => {
  const { phrases } = await load();
  const said = 'Only love never hesitates Only trust has a price to pay Like a flower in a hurricane I would die ' +
    'before I walk away, walk away. And if we ever get there';
  const words = said.split(' ').map((t, k) => [k * 0.4, (k + 1) * 0.4, t, 0.9]);         // touching, like Whisper's
  for (const w of words.slice(17)) { w[0] += 0.5; w[1] += 0.5; }                         // a breath before "I would"
  const lines = phrases(words, 30).filter((d) => d.text).map((d) => d.text);
  assert.deepEqual(lines, ['Only love never hesitates', 'Only trust has a price to pay', 'Like a flower in a hurricane',
    'I would die before I walk away, walk away.', 'And if we ever get there']);
  // a new segment of what Whisper heard starts a line too; a line too long is split at its longest pause
  const segs = [[0, 0.4, 'one', 1, 0], [0.4, 0.8, 'two', 1, 1]];
  assert.equal(phrases(segs, 2).filter((d) => d.text).length, 2);
  const long = Array.from({ length: 20 }, (_, k) => [k * 0.4 + (k >= 12 ? 0.3 : 0), k * 0.4 + 0.4 + (k >= 12 ? 0.3 : 0), 'la', 1]);
  assert.deepEqual(phrases(long, 20).filter((d) => d.text).map((d) => d.text.split(' ').length), [12, 8]);
});
