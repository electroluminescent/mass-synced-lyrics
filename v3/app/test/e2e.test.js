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
  const env = { ...process.env, MSL_HIDDEN: '1', APPDATA: path.join(home, 'roaming'), LOCALAPPDATA: path.join(home, 'local'),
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
    await same(page, 'Space');

    await page.keyboard.press(' ');
    const stopped = await page.evaluate(() => window.app.edit.lastStop);
    assert.ok(stopped > 1.2, `stopped at ${stopped}`);
    await same(page, 'Space again');

    await page.keyboard.press('Control+ ');
    await until(page, () => window.app.edit.audio.playing && window.app.edit.audio.position() < 1.6, null, 5000, 'played again from 1.1 s');
    await same(page, 'Ctrl+Space');

    await page.keyboard.press(' ');

    // ---- the DSD song plays from its playback copy
    await page.evaluate(() => window.app.edit.load(window.app.rows[1].id));
    await until(page, () => window.app.edit.open.track.dsd && window.app.edit.audio.ready, null, 60000, 'the DSD song playable');
    const dsdNote = await page.evaluate(() => window.app.edit.audioNote.textContent);
    assert.match(dsdNote, /copy/);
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
