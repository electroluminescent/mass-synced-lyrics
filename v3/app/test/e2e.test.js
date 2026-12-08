// node --test test/e2e.test.js : the real app, end to end. Launches it, checks every page works, opens music
// (WAV with lyric files beside it, and a DSD file), edits, plays, and restarts to check it resumes.
//   MSL_APP_EXE   test a built app (…\win-unpacked\MassSyncedLyrics3.exe) instead of running from source
//   MSL_PYTHON    the Python that runs the engine from source (default: py -3.12 on Windows, python3 elsewhere)
//   MSL_SHOTS     folder for screenshots (default test/shots; "0": none)
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright-core');

const APP_DIR = path.join(__dirname, '..');
const SHOTS = process.env.MSL_SHOTS === '0' ? null : (process.env.MSL_SHOTS || path.join(__dirname, 'shots'));

function writeWav(file, seconds = 8, rate = 22050) {
  const n = Math.round(seconds * rate);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8); buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const env = (Math.floor(i / rate) % 2) ? 0.6 : 0.15;              // louder every other second: a visible waveform
    buf.writeInt16LE(Math.round(12000 * env * Math.sin(2 * Math.PI * 330 * i / rate)), 44 + i * 2);
  }
  fs.writeFileSync(file, buf);
}

function writeDsf(file, seconds = 2, rate = 2822400) {
  // DSD64 stereo: a tone through a first-order sigma-delta modulator, LSB first, 4096-byte blocks
  const block = 4096, n = Math.round(seconds * rate);
  const nBytes = Math.ceil(n / 8), nBlocks = Math.ceil(nBytes / block);
  const ch = [Buffer.alloc(nBlocks * block), Buffer.alloc(nBlocks * block)];
  for (const c of ch) {
    let integ = 0, y = 1;
    const step = 2 * Math.PI * 1000 / rate;
    for (let i = 0; i < n; i++) {
      integ += 0.5 * Math.sin(step * i) - y;
      y = integ >= 0 ? 1 : -1;
      if (y > 0) c[i >> 3] |= 1 << (i & 7);
    }
  }
  const data = Buffer.alloc(nBlocks * block * 2);
  for (let b = 0; b < nBlocks; b++) for (let k = 0; k < 2; k++) ch[k].copy(data, (b * 2 + k) * block, b * block, (b + 1) * block);
  const fmt = Buffer.alloc(52);
  fmt.write('fmt ', 0); fmt.writeBigUInt64LE(52n, 4);
  [1, 0, 2, 2, rate, 1].forEach((v, i) => fmt.writeUInt32LE(v, 12 + i * 4));
  fmt.writeBigUInt64LE(BigInt(n), 36); fmt.writeUInt32LE(block, 44); fmt.writeUInt32LE(0, 48);
  const dataHead = Buffer.alloc(12); dataHead.write('data', 0); dataHead.writeBigUInt64LE(BigInt(12 + data.length), 4);
  const head = Buffer.alloc(28); head.write('DSD ', 0); head.writeBigUInt64LE(28n, 4);
  head.writeBigUInt64LE(BigInt(28 + 52 + 12 + data.length), 12); head.writeBigUInt64LE(0n, 20);
  fs.writeFileSync(file, Buffer.concat([head, fmt, dataHead, data]));
}

// nothing a test does by keyboard or mouse should change the theme (it did on Windows: a key reached the switch)
const theme = (page) => page.evaluate(() => `${document.documentElement.dataset.theme} (focus: ${document.activeElement && (document.activeElement.id || document.activeElement.className || document.activeElement.tagName)})`);
async function same(page, step) {
  const t = await theme(page);
  assert.ok(t.startsWith('light'), `the theme changed at "${step}": ${t}`);
}

async function until(page, fn, arg, timeout = 20000, what = '') {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { last = await page.evaluate(fn, arg); if (last) return last; } catch (e) { last = e.message; }
    await page.waitForTimeout(100);
  }
  throw new Error(`timed out waiting for ${what || fn.toString().slice(0, 140)} (last: ${JSON.stringify(last)})`);
}

function launch(home) {
  const env = { ...process.env, MSL_HIDDEN: '1', MSL_USER_DATA: path.join(home, 'electron'),
    APPDATA: path.join(home, 'roaming'), LOCALAPPDATA: path.join(home, 'local'),
    XDG_CONFIG_HOME: path.join(home, 'roaming'), XDG_CACHE_HOME: path.join(home, 'local') };
  if (process.platform === 'win32' && process.env.APPDATA) env.PYTHONUSERBASE = path.join(process.env.APPDATA, 'Python');
  if (!process.env.MSL_APP_EXE && process.env.MSL_PYTHON) env.MSL_PYTHON = process.env.MSL_PYTHON;
  const opts = process.env.MSL_APP_EXE ? { executablePath: process.env.MSL_APP_EXE, args: [], env }
    : { args: [APP_DIR], env };
  return _electron.launch({ ...opts, timeout: 60000 });
}

async function watch(app) {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  return { page, errors };
}

test('the app starts, opens music, edits, plays, and resumes where it left off', { timeout: 300000 }, async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'msl3-e2e-'));
  const music = path.join(home, 'Music', 'Artist', 'Album');
  fs.mkdirSync(music, { recursive: true });
  writeWav(path.join(music, '01 - Tone.wav'));
  fs.writeFileSync(path.join(music, '01 - Tone.lrc'),
    '[ti:Tone]\n[00:01.00]<00:01.00>First <00:01.60>line <00:02.20>here\n[00:03.50]Second line\n[00:05.00]\n[00:06.00]Third line\n');
  fs.writeFileSync(path.join(music, 'Tone.lrc'), '[00:01.20]Another version\n[00:04.00]of it\n');
  writeDsf(path.join(music, '02 - Deep.dsf'));
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, name + '.png') }); };

  let app = await launch(home);
  let { page, errors } = await watch(app);
  try {
    const t0 = Date.now();
    // ---- starts: Find with its four parts, the Configuration drawn from the engine's settings
    await until(page, () => window.app && window.app.find && document.querySelectorAll('.cfg-row').length > 30, null, 60000, 'the Find page');
    t.diagnostic(`ready in ${Date.now() - t0} ms`);
    const live = await page.evaluate(() => document.querySelectorAll('.cfg-row.live').length);
    assert.ok(live >= 15, `connected settings: ${live}`);
    // one control shows and filters connected / not connected yet
    await page.click('.cfg-status button:has-text("Connected ")');
    assert.equal(await page.evaluate(() => document.querySelectorAll('.cfg-row.planned:not(.hidden)').length), 0);
    await page.click('.cfg-status button:has-text("All")');
    assert.ok(await page.evaluate(() => document.querySelectorAll('.cfg-row.planned:not(.hidden)').length) > 10);
    // each group of settings collapses, and stays so
    await page.click('.cfg-group[data-group="add"] .cfg-gh');
    assert.ok(await page.evaluate(() => document.querySelector('.cfg-group[data-group="add"]').classList.contains('collapsed')));
    assert.equal(await page.locator('.cfg-group[data-group="add"] .cfg-row').first().isVisible(), false);
    await shot(page, '1-find');

    // ---- open a folder on Find: a new list, the first song opens in Edit
    await page.evaluate((p) => window.app.openNew([p]), path.join(home, 'Music'));
    await until(page, () => window.app.rows.length === 2, null, 30000, 'two songs listed');
    await until(page, () => window.app.tab === 'edit' && window.app.edit.open && window.app.edit.audio.ready, null, 30000, 'the first song playable in Edit');
    const lanes = await page.evaluate(() => window.app.edit.lanes.map((l) => l.key));
    assert.deepEqual(lanes, ['heard', 'current', 'folder:01 - Tone.lrc', 'folder:Tone.lrc', 'edited']);
    const peaks = await page.evaluate(() => window.app.edit.peaks && window.app.edit.peaks.length);
    assert.ok(peaks > 700, `waveform: ${peaks}`);
    await until(page, () => document.querySelectorAll('#edit .lyrics .ln').length === 4, null, 10000, 'four rows in the Edited list');
    // no sideways scrolling: every bar fits
    const fits = await page.evaluate(() => { const l = document.querySelector('#edit .lyrics'); return l.scrollWidth <= l.clientWidth + 1; });
    assert.ok(fits, 'the Edited list scrolls sideways');
    // a line running straight into the next is marked at both ends; a gap breaks it
    const leads = await page.evaluate(() => [...document.querySelectorAll('#edit .lyrics .ln')].map((r) =>
      [...r.querySelectorAll('.lead')].map((l) => (l.querySelector('svg') ? 1 : 0)).join('')));
    assert.deepEqual(leads, ['01', '10', '00', '00']);
    // no emoji anywhere: icons are SVGs
    const emoji = await page.evaluate(() => (document.body.innerText.match(/[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{23E9}-\u{23FA}]/gu) || []).join(''));
    assert.equal(emoji, '', 'emoji in the window');
    assert.ok(await page.locator('button:has-text("Revert to Original")').count() === 1);
    // the song list: Artist · Album, then Folders
    const groups = () => page.evaluate(() => [...document.querySelectorAll('#edit .sl-row.group .gl')].map((g) => g.textContent));
    assert.deepEqual(await groups(), ['Artist', 'Album']);
    await page.click('#edit .sl-views button[data-view="folder"]');
    const fg = await groups();
    assert.equal(fg.length, 1);
    assert.ok(fg[0].endsWith('Album'), fg[0]);
    assert.equal(await page.evaluate(() => window.app.find.list.view), 'folder');
    await shot(page, '2-edit');

    // ---- type in a word, then undo
    const first = page.locator('#edit .lyrics .ln').first().locator('input.seg').first();
    await first.click();
    await first.fill('Hello');
    await first.press('Enter');
    await until(page, () => window.app.edit.doc[0].words[0].text === 'Hello', null, 5000, 'the word typed');
    await same(page, 'typing a word');

    await page.click('#edit .ptitle');
    await page.keyboard.press('Control+z');
    await until(page, () => window.app.edit.doc[0].words[0].text === 'First', null, 5000, 'undone');
    await same(page, 'Ctrl+Z');


    // ---- right-click a plain bar: Insert word here divides it
    const bar = page.locator('#edit .lyrics .ln').nth(1).locator('.bar');
    const box = await bar.boundingBox();
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height / 2, { button: 'right' });
    await page.click('.menu .mi:has-text("Insert word here")');
    await until(page, () => window.app.edit.doc[1].words.length === 2, null, 5000, 'a word inserted');
    await page.keyboard.press('Escape');
    await same(page, 'Insert word here + Escape');

    // ---- play: the word playing is highlighted; Ctrl+Space plays again from where it started
    await page.click('#edit .ptitle');
    await page.evaluate(() => window.app.edit.seek(1.1));
    await page.keyboard.press(' ');
    await until(page, () => window.app.edit.audio.playing && window.app.edit.audio.position() > 1.3, null, 5000, 'playing');
    await until(page, () => document.querySelector('#edit .lyrics .playing') !== null, null, 5000, 'the word playing highlighted');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#edit .lyrics .playing')).fontWeight), '400', 'not bold');
    // the needle on the playing bar, moving along it
    const needleX = () => page.evaluate(() => {
      const n = document.querySelector('#edit .lyrics .ln.now .bar .list-needle');
      if (!n) return null;
      const b = n.parentNode.getBoundingClientRect(), r = n.getBoundingClientRect();
      return r.left + r.width / 2 - b.left;
    });
    const nx1 = await needleX();
    await page.waitForTimeout(250);
    const nx2 = await needleX();
    assert.ok(nx1 !== null && nx1 > 0 && nx2 > nx1, `the needle on the bar: ${nx1} → ${nx2}`);
    assert.equal(await page.locator('#edit .lyrics .list-needle').count(), 1);
    await same(page, 'Space');

    await page.keyboard.press(' ');
    const stopped = await page.evaluate(() => window.app.edit.lastStop);
    assert.ok(stopped > 1.2, `stopped at ${stopped}`);
    await same(page, 'Space again');

    await page.keyboard.press('Control+ ');
    await until(page, () => window.app.edit.audio.playing && window.app.edit.audio.position() < 1.6, null, 5000, 'played again from 1.1 s');
    await same(page, 'Ctrl+Space');

    await page.keyboard.press(' ');

    // ---- edges and divides: Ctrl+click two, everything between is selected; dragging moves them all, as one edit
    await page.evaluate(() => window.app.edit.seek(0));
    const handleBox = async (key, nth = 0) => (await page.locator(`#edit .lyrics .handle[data-key="${key}"]`).nth(nth).boundingBox());
    const h1 = await handleBox('w:0:1');
    await page.keyboard.down('Control');
    await page.mouse.click(h1.x + h1.width / 2, h1.y + h1.height / 2);
    const hEnd = await handleBox('s:1');                         // the end of the first bar (= the second bar's start)
    await page.mouse.click(hEnd.x + hEnd.width / 2, hEnd.y + hEnd.height / 2);
    await page.keyboard.up('Control');
    const sel = await page.evaluate(() => [...window.app.edit.selKeys]);
    assert.deepEqual(sel, ['w:0:1', 'w:0:2', 's:1']);
    const before = await page.evaluate(() => ({ w1: window.app.edit.doc[0].words[1].t, s1: window.app.edit.doc[1].start }));
    const g = await handleBox('w:0:2');
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
    await page.mouse.down();
    await page.mouse.move(g.x + g.width / 2 + 25, g.y + g.height / 2, { steps: 5 });
    await page.mouse.up();
    const after = await page.evaluate(() => ({ w1: window.app.edit.doc[0].words[1].t, s1: window.app.edit.doc[1].start }));
    assert.ok(after.w1 > before.w1 + 0.05 && Math.abs((after.w1 - before.w1) - (after.s1 - before.s1)) < 0.002, JSON.stringify([before, after]));
    await page.click('#edit .ptitle');                         // clicking elsewhere lets go of the selection
    assert.equal(await page.evaluate(() => window.app.edit.handleSel.size), 0);
    await page.keyboard.press('Control+z');                    // one step
    await until(page, (b) => Math.abs(window.app.edit.doc[0].words[1].t - b.w1) < 0.002 && Math.abs(window.app.edit.doc[1].start - b.s1) < 0.002, before, 5000, 'the move undone');
    // dragging across a bar (not clicking a word) draws a box that selects the edges and divides inside it
    const row0 = await page.locator('#edit .lyrics .ln').first().locator('.bar').boundingBox();
    await page.mouse.move(row0.x + 14, row0.y + row0.height / 2);       // on the first word, not its edge
    await page.mouse.down();
    await page.mouse.move(row0.x + row0.width * 0.8, row0.y + row0.height + 2, { steps: 6 });
    await page.mouse.up();
    const boxed = await page.evaluate(() => [...window.app.edit.handleSel]);
    assert.ok(boxed.includes('w:0:1'), JSON.stringify(boxed));
    assert.equal(await page.evaluate(() => document.activeElement.tagName), 'BODY');   // not typing
    await page.click('#edit .ptitle');
    await shot(page, '2b-selection');

    // ---- the list's header: Edited, or another timeline to look at (bold on the timelines)
    assert.match(await page.locator('#edit .view-btn').innerText(), /Edited/);
    await page.click('#edit .view-btn');
    await page.click('.menu .mi:has-text("Tone.lrc  (view only)") >> nth=-1');
    await until(page, () => window.app.edit.viewKey === 'folder:Tone.lrc' && !window.app.edit.listEditable, null, 5000, 'Tone.lrc in the list');
    assert.equal(await page.locator('#edit .lyrics input').count(), 0);               // view only
    assert.ok(await page.evaluate(() => window.app.edit.lanes.find((l) => l.key === 'folder:Tone.lrc').chosenHere));
    assert.match(await page.locator('#edit .view-btn').innerText(), /view only/);
    await page.click('#edit .view-btn');
    await page.click('.menu .mi:has-text("Edited")');
    await until(page, () => window.app.edit.viewKey === 'edited' && window.app.edit.listEditable, null, 5000, 'back to Edited');

    // ---- the close-up's waveform is made for its own resolution
    const hp = await page.evaluate(() => window.app.edit.zm.model.hiPeaks && window.app.edit.zm.model.hiPeaks.rate);
    assert.ok(hp > 100, `close-up peaks per second: ${hp}`);

    // ---- holding the mouse on the waveform holds playback; letting go carries on
    await page.evaluate(() => { window.app.edit.seek(1); window.app.edit.audio.play(); });
    const zb = await page.locator('#edit .timeline.zoom canvas.main').boundingBox();
    await page.mouse.move(zb.x + zb.width / 2, zb.y + 30);
    await page.mouse.down();
    await page.mouse.move(zb.x + zb.width / 2 - 60, zb.y + 30, { steps: 4 });
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => window.app.edit.audio.playing), false, 'still playing while held');
    await page.mouse.up();
    await until(page, () => window.app.edit.audio.playing, null, 3000, 'playing again once let go');
    await page.evaluate(() => window.app.edit.audio.pause());

    // ---- words and bars tell their text and length on hover
    const seg = page.locator('#edit .lyrics .ln').first().locator('input.seg').nth(1);
    await seg.hover();
    await until(page, () => { const t = document.getElementById('tip'); return t && !t.classList.contains('hidden') && /“line”\s+·\s+[\d.]+ s/.test(t.textContent); }, null, 3000, 'a hint with the word and its length');

    // ---- Shift+drag a divide: a gap where it was, nothing else moves
    const words0 = await page.evaluate(() => window.app.edit.doc[0].words.map((w) => w.t));
    const dv = await page.locator('#edit .lyrics .handle[data-key="w:0:1"]').first().boundingBox();
    await page.keyboard.down('Shift');
    await page.mouse.move(dv.x + dv.width / 2, dv.y + dv.height / 2);
    await page.mouse.down();
    await page.mouse.move(dv.x + dv.width / 2 + 20, dv.y + dv.height / 2, { steps: 4 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    const after0 = await page.evaluate(() => window.app.edit.doc[0].words.map((w) => [w.t, w.text]));
    assert.equal(after0.length, words0.length + 1, JSON.stringify(after0));
    assert.equal(after0[1][1], '');                                  // the gap
    assert.equal(after0[1][0], words0[1]);                           // where the divide was
    assert.equal(after0[3][0], words0[2]);                           // "here" didn't move
    await page.click('#edit .ptitle');
    await page.keyboard.press('Control+z');
    await until(page, (n) => window.app.edit.doc[0].words.length === n, words0.length, 5000, 'undone');

    // ---- right-click a bar's end: merge with the next bar
    const endH = await page.locator('#edit .lyrics .ln').first().locator('.handle.end').boundingBox();
    await page.mouse.click(endH.x + endH.width / 2, endH.y + endH.height / 2, { button: 'right' });
    await page.click('.menu .mi:has-text("Merge with the next bar")');
    await until(page, () => window.app.edit.doc[0].text === 'First line here Second line', null, 5000, 'merged');
    await page.keyboard.press('Control+z');
    await until(page, () => window.app.edit.doc[0].text === 'First line here', null, 5000, 'merge undone');

    // ---- right-click anywhere on the timelines: a Controls section, with the Space / Ctrl+Space swap
    const zbox = await page.locator('#edit .timeline.zoom canvas.main').boundingBox();
    await page.mouse.click(zbox.x + zbox.width * 0.3, zbox.y + 30, { button: 'right' });
    await page.click('.menu .mi:has-text("Space plays again")');
    await until(page, () => window.app.settings.space_replays === true, null, 5000, 'Space swapped');
    await page.mouse.click(zbox.x + zbox.width * 0.3, zbox.y + 30, { button: 'right' });
    await page.click('.menu .mi:has-text("Space plays again")');
    await until(page, () => window.app.settings.space_replays === false, null, 5000, 'Space back');

    // ---- Mix / Vocals: the vocals are separated once, then played and drawn
    await page.evaluate(() => { window.__bar = 0; const f = window.app.edit.job.bind(window.app.edit);
      window.app.edit.job = (k, v, c) => { f(k, v, c); if (!document.querySelector('#edit .card-progress').classList.contains('hidden')) window.__bar++; }; });
    assert.ok(await page.locator('#edit .src-ctl').isHidden(), 'Mix / Vocals shows once the vocals are isolated');
    assert.equal(await page.locator('#edit .src-ctl').count(), 1, 'one Mix / Vocals switch');
    await page.click('#edit .vocals-btn');
    await until(page, () => !!window.app.edit.open.vocals && !window.app.edit.vocalsBusy, null, 240000, 'the vocals isolated');
    assert.match(await page.locator('#edit .vocals-btn').innerText(), /Vocals isolated/);
    await page.click('#edit .src-ctl button:has-text("Vocals")');
    await until(page, () => window.app.edit.useVocals && window.app.edit.buffers.vocals, null, 20000, 'the vocals playing');
    assert.ok(await page.evaluate(() => window.__bar) > 0, 'the progress bar along the card showed');
    assert.ok(await page.evaluate(() => document.querySelector('#edit .card-progress').classList.contains('hidden')), 'and went once done');
    // what an action is doing stays within its button's width
    const widths = await page.evaluate(() => [...document.querySelectorAll('#edit .action')].map((a) =>
      [a.querySelector(':scope > button, :scope > .split').getBoundingClientRect().width, a.querySelector('.action-note').getBoundingClientRect().width]));
    assert.equal(widths.length, 4);                       // Isolate Vocals, Interpret, Find synced lyrics, Select Best Match | Word-sync
    // all of them in one group; attached on its right, Auto sync (Auto sync & Save under it), then Save
    const groupCheck = () => page.evaluate(() => {
      const g = document.querySelector('#edit .pipeline'), col = g && g.querySelector(':scope > .auto-col'), save = g && g.querySelector(':scope > .save-btn');
      if (!g || !col || !save) return null;
      const auto = col.querySelector('.auto-btn'), both = col.querySelector('.auto-save');
      const gr = g.getBoundingClientRect(), cr = col.getBoundingClientRect(), sr = save.getBoundingClientRect(), acts = g.querySelector('.actions').getBoundingClientRect();
      const ar = auto.getBoundingClientRect(), br = both.getBoundingClientRect();
      const card = document.querySelector('#edit .card.head').getBoundingClientRect();
      return { inside: g.querySelectorAll('.action').length, after: cr.left >= acts.right - 1, saveLast: Math.abs(sr.right - gr.right) < 2 && sr.left >= cr.right - 1,
        tall: cr.height >= acts.height - 2 && sr.height >= acts.height - 2, under: br.top >= ar.bottom - 1 && br.height < ar.height,
        enabled: !auto.disabled && !both.disabled, shown: gr.right <= card.right + 0.5 && gr.left >= card.left - 0.5 };
    });
    const GROUPED = { inside: 4, after: true, saveLast: true, tall: true, under: true, enabled: true, shown: true };
    assert.deepEqual(await groupCheck(), GROUPED);
    for (const [b, n] of widths) assert.ok(n <= b + 0.5, JSON.stringify(widths));
    const headCheck = () => page.evaluate(() => {       // the song's card is never squeezed: buttons and notes show
      const h = document.querySelector('#edit .card.head'), r = h.getBoundingClientRect();
      return { clipped: h.scrollHeight > h.clientHeight + 1,
        out: [...h.querySelectorAll('.action > button, .action-note, .src-ctl')].some((e) => e.getBoundingClientRect().bottom > r.bottom - 2),
        view: document.querySelector('#edit .view-btn').textContent };
    });
    for (const [w, h] of [[1500, 960], [1000, 640]]) {     // roomy, and a small window (the actions wrap)
      await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h]);
      await page.waitForTimeout(300);
      const head = await headCheck();
      assert.ok(!head.clipped && !head.out, `${w}x${h}: ${JSON.stringify(head)}`);
      assert.ok(!/null|undefined/.test(head.view), head.view);
      assert.deepEqual(await groupCheck(), GROUPED, `${w}x${h}`);
      if (SHOTS && w === 1000) await page.screenshot({ path: path.join(SHOTS, '2c-small.png') });
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1500, 960));

    // ---- Save: Edited goes into the file (read back as the file's lyrics), with its word times
    assert.equal(await page.locator('#edit .save-btn .a-sub').innerText(), 'Not saved');
    const editedLrc = await page.evaluate(() => window.app.edit.savedText());
    assert.match(editedLrc, /<00:0\d\.\d\d>/, 'word times');
    await page.click('#edit .save-btn');
    await until(page, () => !window.app.edit.saveBusy, null, 20000, 'saved');
    assert.equal(await page.locator('#edit .save-btn .a-sub').innerText(), 'In the file');
    const inFile = await page.evaluate(() => { const e = window.app.edit; const c = e.saveTarget(); return c && e.textOf(c); });
    assert.equal(inFile, editedLrc);
    assert.ok(await page.evaluate(() => window.app.edit.lanes.some((l) => l.label === 'Current' && l.bars.length)), 'Current shows them');
    assert.equal(await page.evaluate(() => window.app.edit.chosen().key), 'folder:01 - Tone.lrc', 'Edited still from its version');
    // the song list now says the file has synced lyrics
    assert.ok(await page.evaluate(() => window.app.rows.find((r) => r.id === window.app.edit.open.track.id).lyrics.embedded === 'synced'));

    // the song list is resized with the handle beside it (and remembered)
    await page.waitForTimeout(300);
    const sp = await page.locator('#edit > .splitter').boundingBox();
    const w0 = (await page.locator('#edit > .left').boundingBox()).width;
    await page.mouse.move(sp.x + 6, sp.y + 200);
    await page.mouse.down();
    await page.mouse.move(sp.x + 50, sp.y + 200, { steps: 4 });
    await page.mouse.move(sp.x + 86, sp.y + 200, { steps: 4 });
    await page.mouse.up();
    const w1 = (await page.locator('#edit > .left').boundingBox()).width;
    assert.ok(Math.abs(w1 - w0 - 80) < 3, `song list ${w0} → ${w1}`);
    await until(page, () => window.app.settings._ui.split > 0, null, 5000, 'the song list width remembered');
    // the waveforms are the vocals' own (not the mix's), in both views
    assert.ok(await page.evaluate(() => { const e = window.app.edit;
      return e.zm.model.vocals && e.vocalPeaks.length > 700 && e.zm.model.peaks === e.vocalPeaks && e.ov.model.peaks === e.vocalPeaks
        && e.vocalPeaks !== e.peaks; }), 'the waveform shows the vocals');
    await page.click('#edit .src-ctl button:has-text("Mix")');
    await until(page, () => !window.app.edit.useVocals && !window.app.edit.zm.model.vocals
      && window.app.edit.ov.model.peaks === window.app.edit.peaks, null, 5000, 'back to the mix, and its waveform');

    // ---- Find synced lyrics: how many to keep is set in the dropdown beside the button
    assert.match(await page.locator('#edit .online-btn').first().innerText(), /Find synced lyrics/);
    await page.click('#edit .online-count');
    await page.click('.menu .mi:has-text("3") >> nth=0');
    await until(page, () => window.app.settings.alt_lyrics === 3, null, 5000, 'Versions per song set to 3');
    assert.equal((await page.locator('#edit .online-count').innerText()).trim(), '3');
    // ---- found versions: grouped under Found; Select Best Match uses the best fitting; a name click uses that one
    assert.ok(await page.locator('#edit .m-pick').isDisabled(), 'nothing found yet: nothing to select');
    const found = await page.evaluate(() => {
      const e = window.app.edit, c0 = e.open.candidates.find((c) => c.synced);
      const mk = (key, label, fit) => ({ ...c0, key, source: 'lrclib', label, fit, detail: '', base: '' });
      e.open.candidates.push(mk('lrclib:1', 'LRCLIB 40%', 0.4), mk('lrclib:2', 'LRCLIB 90%', 0.9), mk('netease:3', 'NetEase 70%', 0.7));
      e.relane();
      return e.lanes.filter((l) => l.group === 'found').map((l) => l.label);
    });
    assert.deepEqual(found, ['LRCLIB 40%', 'LRCLIB 90%', 'NetEase 70%']);
    await page.click('#edit .m-pick');
    await until(page, () => window.app.edit.choice === 'lrclib:2', null, 5000, 'the best match used');
    assert.equal((await page.locator('#edit .m-pick .m-main').innerText()).trim(), 'LRCLIB 90%');
    assert.ok(await page.locator('#edit .m-pick .m-sub').isVisible(), '“Select Best Match” under it');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, '2d-found.png') });
    await page.evaluate(() => { const e = window.app.edit; e.chooseLane(e.lanes.find((l) => l.key === 'netease:3')); });
    assert.equal(await page.evaluate(() => window.app.edit.choice), 'netease:3');
    assert.equal((await page.locator('#edit .m-pick .m-main').innerText()).trim(), 'NetEase 70%');
    assert.ok(await page.locator('#edit .m-sync').isDisabled(), 'Word-sync waits for the song to be interpreted');
    await page.evaluate(() => { const e = window.app.edit; e.open.candidates = e.open.candidates.filter((c) => !['lrclib', 'netease'].includes(c.source)); e.choose(e.open.candidates[0].key); e.relane(); });

    if (process.env.MSL_E2E_ONLINE) {                     // (needs the internet: the Windows build check)
      await page.click('#edit .online-btn >> nth=0');
      await until(page, () => !window.app.edit.onlineBusy, null, 60000, 'the search finished');
      assert.match(await page.locator('#edit .action-note').nth(2).innerText(), /found/, 'searched without failing');
    }

    if (process.env.MSL_E2E_HEARD) {
      // ---- Interpret Lyrics from audio: progress shows, and it finishes (the tiny model, from the mix, to keep it quick)
      await page.evaluate(() => { window.app.setSetting('heard_model', 'tiny'); window.app.setSetting('heard_source', 'mix'); });
      await page.evaluate(() => { window.__heard = []; const f = window.app.edit.heardEvent.bind(window.app.edit);
        window.app.edit.heardEvent = (d) => { window.__heard.push(d); f(d); }; });
      await page.click('#edit .heard-btn');
      await until(page, () => window.app.edit.heardBusy === null && window.app.edit.open.heard.status === 'ready', null, 600000, 'lyrics extracted');
      const ev = await page.evaluate(() => window.__heard.filter((d) => d.progress !== undefined).length);
      assert.ok(ev >= 2, `progress events: ${ev}`);
      if (process.env.MSL_E2E_ONLINE) {                   // Auto sync: what's done is skipped; it runs to an end
        await page.click('#edit .auto-btn');
        await until(page, () => !window.app.edit.autoBusy, null, 120000, 'auto sync finished');
        assert.match(await page.locator('#edit .auto-btn .a-sub').innerText(), /Nothing found|No words heard|Synced/);
      }
    }

    // ---- the DSD song plays from its playback copy
    await page.evaluate(() => window.app.edit.load(window.app.rows[1].id));
    await until(page, () => window.app.edit.open.track.dsd && window.app.edit.audio.ready, null, 60000, 'the DSD song playable');
    assert.ok(await page.evaluate(() => window.app.edit.playingCopy), 'played from a copy');
    assert.equal(await page.evaluate(() => window.app.edit.audioNote.textContent), '');   // no notes once it plays
    await page.evaluate(() => window.app.edit.seek(1.25));
    await page.evaluate(() => window.app.edit.rememberPosition());
    await page.waitForTimeout(400);
    await shot(page, '3-dsd');
    assert.deepEqual(errors, []);
  } finally {
    await app.close();
  }

  // ---- start again: the list, the song and the place in it come back
  app = await launch(home);
  ({ page, errors } = await watch(app));
  try {
    await until(page, () => window.app && window.app.edit && window.app.edit.open && window.app.edit.audio.ready, null, 60000, 'resumed in Edit');
    const r = await page.evaluate(() => ({ tab: window.app.tab, n: window.app.rows.length, dsd: window.app.edit.open.track.dsd,
      pos: window.app.edit.audio.position() }));
    assert.equal(r.tab, 'edit');
    assert.equal(r.n, 2);
    assert.equal(await page.evaluate(() => window.app.edit.list.view), 'folder');   // kept
    assert.ok(await page.evaluate(() => document.querySelector('.cfg-group[data-group="add"]').classList.contains('collapsed')));
    assert.ok(r.dsd, 'the song being edited');
    assert.ok(Math.abs(r.pos - 1.25) < 0.05, `position ${r.pos}`);
    const split = await page.evaluate(() => [window.app.settings._ui.split, document.querySelector('#edit > .left').style.width]);
    assert.ok(split[0] > 330 && split[1] === split[0] + 'px', `song list width kept: ${split}`);
    // dropping on Edit adds to the list (here: the same folder again, so nothing new)
    await page.evaluate((p) => window.app.ingest([p], { open: false, replace: false }), path.join(home, 'Music'));
    await page.waitForTimeout(1500);
    assert.equal(await page.evaluate(() => window.app.rows.length), 2);
    await shot(page, '4-resumed');
    assert.deepEqual(errors, []);
  } finally {
    await app.close();
  }
});
