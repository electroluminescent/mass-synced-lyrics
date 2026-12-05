// End-to-end: the real window and the real backend, driven like a person would (Playwright).
//   node --test test/e2e.test.js        (needs Python with the app's requirements; MSL_PYTHON picks it)
// Screenshots go to test/shots/ (MSL_SHOTS=0 to skip).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron: electron } = require('playwright-core');

const ROOT = path.resolve(__dirname, '..', '..');
const PY = process.env.MSL_PYTHON || (process.platform === 'win32' ? 'py' : 'python3');
const PYARGS = process.platform === 'win32' && PY === 'py' ? ['-3.12'] : [];
const SHOTS = path.join(__dirname, 'shots');

function py(code) {
  return execFileSync(PY, [...PYARGS, '-c', code], { cwd: path.join(ROOT, 'tests'), encoding: 'utf-8',
    env: { ...process.env, PYTHONPATH: path.join(ROOT, 'src') + path.delimiter + path.join(ROOT, 'tests') } });
}

async function until(page, fn, arg, timeout = 20000) {
  await page.waitForFunction(fn, arg, { timeout, polling: 50 });
}

test('find, review, edit, play and apply in the real window', { timeout: 180000 }, async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'msl-e2e-'));
  const music = path.join(tmp, 'music');
  const song = path.join(music, 'Some Song.flac');
  py(`
import os, conftest
conftest.make_track(${JSON.stringify(song)}, "flac")
conftest.write_lrc(${JSON.stringify(path.join(music, 'Some Song.lrc'))}, "[ti:Some Song]\\n[00:01.00]First line here\\n[00:04.50]Second line\\n[00:08.20]Third line")
`);
  // two alternative versions of the lyrics, as Find would have pulled them from LRCLIB
  py(`
from mass_synced_lyrics.alternatives import Alt
from mass_synced_lyrics.state import State
st = State(${JSON.stringify(path.join(tmp, 'state.sqlite3'))})
st.set_alternatives(${JSON.stringify(song)}, [
    Alt("lrclib:1", "Some Song · Someone (LRCLIB)", "[00:01.20]First line here\\n[00:04.70]Second line\\n[00:08.40]Third line", fit=90, match=95).to_dict(),
    Alt("lrclib:2", "Some Song (live) · Someone (LRCLIB)", "[00:02.00]First line, live\\n[00:06.00]Second line\\n", fit=60, match=80).to_dict()])
st.close()
`);
  const env = { ...process.env, APPDATA: path.join(tmp, 'appdata'), XDG_CONFIG_HOME: path.join(tmp, 'appdata'),
    LOCALAPPDATA: path.join(tmp, 'la'), MSL_PYTHON: PY, MSL_HIDDEN: process.env.MSL_SHOW ? '' : '1' };
  if (process.platform === 'win32' && process.env.APPDATA && !process.env.PYTHONUSERBASE) {
    env.PYTHONUSERBASE = path.join(process.env.APPDATA, 'Python');   // packages installed with pip --user
  }
  fs.mkdirSync(path.join(tmp, 'appdata', 'mass-synced-lyrics'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'appdata', 'mass-synced-lyrics', 'settings.json'), JSON.stringify({
    music_folder: music, use_online: false, use_acoustid: false, lrc_action: 'keep', session_restore: 'fresh',
    state_db: path.join(tmp, 'state.sqlite3'), log_dir: path.join(tmp, 'logs') }));
  // MSL_APP_EXE: test a built app (its own backend inside) instead of the source tree
  const args = process.env.MSL_APP_EXE ? [] : [path.join(__dirname, '..')];
  if (process.platform === 'linux') args.unshift('--no-sandbox');
  const t0 = Date.now();
  const app = await electron.launch({ args, env, executablePath: process.env.MSL_APP_EXE || undefined });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.setViewportSize({ width: 1500, height: 960 });
  const shot = async (name) => {
    if (process.env.MSL_SHOTS === '0') return;
    fs.mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS, name + '.png') });
  };
  try {
    await until(page, () => window.app && window.app.list && document.title.startsWith('Mass Synced Lyrics'));
    console.log(`# window ready in ${Date.now() - t0} ms`);
    assert.equal(await page.inputValue('#find input.grow'), music);
    await shot('1-find');

    // Find lyrics → switches to Review & player with the song open
    await page.click('text=Find lyrics >> nth=1');
    await until(page, () => window.app.tab === 'review' && window.app.player.st && window.app.player.st.path.endsWith('Some Song.flac'));
    await until(page, () => window.app.player.audio.ready, null, 30000);
    const st = await page.evaluate(() => window.app.player.st);
    assert.deepEqual(st.new_lines.map((l) => l[0]), [1, 4.5, 8.2]);
    assert.deepEqual(st.checkpoints, [1, 8.2]);
    // the alternatives have timelines of their own, between Aligned and Edited
    assert.equal(st.alts.length, 2);
    assert.deepEqual(await page.evaluate(() => window.app.player.laneKeys), ['cur', 'new', 'aligned', 'alt0', 'alt1', 'edit']);
    assert.equal(await page.evaluate(() => window.app.player.lanes.alt1.length), 2);
    assert.ok(await page.isVisible('text=Apply: embed into 1 file(s)'));
    await page.waitForTimeout(300);
    await shot('2-review');

    // Space plays and pauses; position moves
    await page.click('#review .ptitle');
    await page.keyboard.press(' ');
    await page.waitForTimeout(400);
    const p1 = await page.evaluate(() => window.app.player.pos());
    assert.ok(await page.evaluate(() => window.app.player.audio.playing));
    assert.ok(p1 > 0.1, `position ${p1}`);
    await page.keyboard.press(' ');
    assert.ok(!(await page.evaluate(() => window.app.player.audio.playing)));
    // key 2 plays checkpoint 2 (8.2 s ± 1 s)
    await page.keyboard.press('2');
    await page.waitForTimeout(100);
    const cp = await page.evaluate(() => window.app.player.cpRange);
    assert.ok(cp && Math.abs(cp[0] - 7.2) < 0.01, JSON.stringify(cp));
    await page.keyboard.press(' ');

    // type a timestamp: click it, type, Enter
    await page.click('#review .panes .ln[data-i="1"] .ts');
    await page.keyboard.press('Control+a');
    await page.keyboard.type('00:05.00');
    await page.keyboard.press('Enter');
    await until(page, () => window.app.player.st.new_lines[1][0] === 5);
    assert.equal(await page.evaluate(() => window.app.player.st.new_lines[1][3]), 'edited');

    // word timing: give line 1 its own word times, then drag a word mark in the Edited timeline
    await page.click('#review .panes .ln[data-i="0"]', { button: 'right' });
    await page.click('text=Time this line\'s words');
    await until(page, () => (window.app.player.lanes.edit[0].words || []).length === 3);
    await page.evaluate(() => { window.app.player.audio.seek(1.5); });
    await page.waitForTimeout(400);
    const geo = await page.evaluate(() => {
      const p = window.app.player, b = p.lanes.edit[0];
      const r = p.sc.getBoundingClientRect();
      return { x: r.left + p.scX(b.words[1][0]), y: r.top + p.SC.lanes.edit + 8, to: r.left + p.scX(b.words[1][0] + 0.3), w0: b.words[1][0] };
    });
    await page.mouse.move(geo.x, geo.y);
    await page.mouse.down();
    await page.mouse.move(geo.to, geo.y, { steps: 6 });
    await page.mouse.up();
    await until(page, (w0) => Math.abs(window.app.player.lanes.edit[0].words[1][0] - (w0 + 0.3)) < 0.06, geo.w0);
    assert.ok((await page.evaluate(() => window.app.player.st.word_rows))['0']);

    // push: drag "line" past "here" — "here" is pushed along instead of blocking it
    const before = await page.evaluate(() => window.app.player.lanes.edit[0].words.map((w) => w[0]));
    const push = await page.evaluate((w) => {
      const p = window.app.player, r = p.sc.getBoundingClientRect();
      return { x: r.left + p.scX(w[1]), y: r.top + p.SC.lanes.edit + 8, to: r.left + p.scX(w[2] + 0.4) };
    }, before);
    await page.mouse.move(push.x, push.y);
    await page.mouse.down();
    await page.mouse.move(push.to, push.y, { steps: 6 });
    await page.mouse.up();
    await until(page, (w) => window.app.player.lanes.edit[0].words[2][0] > w[2] + 0.3, before);
    // Ctrl+Z undoes it, Ctrl+Y does it again, Ctrl+Z again
    const same = (w) => window.app.player.lanes.edit[0].words.every((x, i) => Math.abs(x[0] - w[i]) < 0.02);
    await page.click('#review .ptitle');
    await page.keyboard.press('Control+z');
    await until(page, same, before);
    await page.keyboard.press('Control+y');
    await until(page, (w) => window.app.player.lanes.edit[0].words[2][0] > w[2] + 0.3, before);
    await page.keyboard.press('Control+z');
    await until(page, same, before);
    assert.ok(await page.evaluate(() => window.app.player.st.can_redo));

    // Ctrl+drag a line's start: its words are scaled with it (not left where they were)
    const sc = await page.evaluate(() => {
      const p = window.app.player, b = p.lanes.edit[0], r = p.sc.getBoundingClientRect();
      return { x: r.left + p.scX(b.start), y: r.top + p.SC.lanes.edit + 8, to: r.left + p.scX(b.start + 0.5), start: b.start, end: b.end,
        offs: b.words.map((w) => w[0] - b.start) };
    });
    await page.mouse.move(sc.x, sc.y);
    await page.keyboard.down('Control');
    await page.mouse.down();
    await page.mouse.move(sc.to, sc.y, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up('Control');
    await until(page, (s) => Math.abs(window.app.player.lanes.edit[0].start - (s.start + 0.5)) < 0.03, sc);
    const scaled = await page.evaluate(() => { const b = window.app.player.lanes.edit[0]; return b.words.map((w) => w[0] - b.start); });
    const k = (sc.end - sc.start - 0.5) / (sc.end - sc.start);
    assert.ok(Math.abs(scaled[1] - sc.offs[1] * k) < 0.06, `scaled ${scaled} from ${sc.offs} × ${k}`);
    await page.click('#review .ptitle');
    await page.keyboard.press('Control+z');
    await until(page, same, before);
    await shot('3-words');

    // the needle leaves a mark where it stopped; scrubbing away keeps it, Backspace goes back to it
    await page.evaluate(() => { window.app.player.audio.seek(2.0); });
    await page.keyboard.press(' ');
    await page.waitForTimeout(500);
    await page.keyboard.press(' ');
    const stop = await page.evaluate(() => window.app.player.lastStop);
    assert.ok(stop > 2.1 && stop < 4, `stopped at ${stop}`);
    await page.evaluate(() => { window.app.player.seek(0.3); });
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => window.app.player.lastStop), stop);
    await page.keyboard.press('Backspace');
    await until(page, (t) => Math.abs(window.app.player.pos() - t) < 0.01, stop);

    // drag a lyric in Edited (select, then move it later)
    const mv = await page.evaluate(() => {
      const p = window.app.player, r = p.ov.getBoundingClientRect();
      return { x: r.left + p.ovX(9.0), y: r.top + p.OV.lanes.edit + 5, to: r.left + p.ovX(9.0) + 10 };
    });
    await page.mouse.click(mv.x, mv.y);
    await page.mouse.move(mv.x, mv.y);
    await page.mouse.down();
    await page.mouse.move(mv.to, mv.y, { steps: 5 });
    await page.mouse.up();
    await until(page, () => window.app.player.st.new_lines[2][0] > 8.25);

    // the choice switches to Edited by itself; Apply writes it
    await until(page, () => window.app.player.st.choice.level === 'edited', null, 10000);
    await page.click('#applybar button.accent');
    await page.click('#modal-back button.accent');
    await until(page, () => /Done: 1 written/.test(document.querySelector('#applybar').textContent), null, 30000);
    const written = py(`
from mass_synced_lyrics.tags import TagFile
print(TagFile(${JSON.stringify(song)}).read().lyrics[0])`);
    assert.match(written, /\[00:05\.00\]Second line/);
    assert.match(written, /\[00:01\.00\]<00:01\.00>First <00:02\.3[0-9]>line/);

    // choose an alternative from the Alternatives menu: it's written as it is
    await page.click('text=Alternatives (2) ▾');
    await page.hover('.menu .mi >> text=Alt 2');
    await page.click('.menu >> nth=1 >> text=Use as they are');
    await until(page, () => (window.app.player.st.choice.level || '').startsWith('alt:'), null, 10000);
    assert.match(await page.evaluate(() => window.app.player.btnAlts.textContent), /✓ {2}Alt 2/);
    // and can be hidden: Edited sits right under Aligned again
    await page.click('text=Show alternatives');
    await until(page, () => window.app.player.laneKeys.length === 4);

    // dark mode
    await page.click('#dark-switch');
    await until(page, () => document.documentElement.dataset.theme === 'dark');
    await page.waitForTimeout(200);
    await shot('4-review-dark');
    await page.click('#tab-find');
    await shot('5-find-dark');
    assert.deepEqual(errors, []);
  } finally {
    if (errors.length) console.log('# page errors:\n' + errors.join('\n'));
    await app.close();
  }
  // the session was saved on close
  assert.ok(fs.existsSync(path.join(tmp, 'appdata', 'mass-synced-lyrics', 'session.json')));
});
