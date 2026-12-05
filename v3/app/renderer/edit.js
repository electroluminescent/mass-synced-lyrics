// The Edit page: one song at a time. Its versions of the lyrics as timelines under the waveform, played
// along. Edited is your copy of the chosen version: its bars (in the close-up and in the list below, at the
// same scale) can be retimed, retyped, divided into words and added to. Edits are kept per version as a list
// of operations (edits.js), saved with the song, and can be undone.

import { AudioPlayer, bufferPeaks } from './audio.js';
import { confirmBox, debounce, el, fmtClock, fmtTs, hint, menu } from './ui.js';
import { buildLanes, defaultChoice, formatBadge, lineAt } from './model.js';
import { History, apply, docFrom, dragStart, dragWord, insertBarTime, replay, toLines, wordAt } from './edits.js';
import { SongList } from './songlist.js';
import { Timeline } from './timeline.js';

export class EditPage {
  constructor(app) {
    this.app = app;
    this.audio = new AudioPlayer();
    this.audio.onStop = (t) => { this.lastStop = t; };
    this.open = null;          // track.open result
    this.choice = null;        // candidate key shown in Edited
    this.lastStop = null;
    this.peaks = null;
    this.loadToken = 0;
    this.doc = [];             // Edited: the chosen version with your edits
    this.hist = new History();
    this.dragDoc = null;       // the document as it was when a drag started
    this.rows = [];            // the Edited list's rows, one per line of the document
    this.saveEdits = debounce(() => this.persist(), 500);
    this.lanes = [];
    this.build();
    requestAnimationFrame(() => this.frame());
  }

  get s() { return this.app.settings; }

  build() {
    const a = this.app;
    this.list = new SongList({ columns: ['song', 'lyrics'], empty: 'Drop a file or folder here, or add music on Find.',
      onOpen: (r) => this.load(r.id), onRemove: (rows) => a.removeRows(rows), onReveal: (r) => window.api.showItem(r.path) });
    this.search = el('input', { type: 'search', placeholder: 'Search songs', oninput: (e) => this.list.setFilter(e.target.value) });
    const left = el('div', { class: 'left card' }, this.search, this.list.el);

    this.title = el('div', { class: 'ptitle', text: 'No song open' });
    this.sub = el('div', { class: 'caption' });
    this.badge = el('span', { class: 'badge hidden' });
    this.btnPlay = el('button', { class: 'accent play', text: '▶ Play', onclick: () => this.toggle(), disabled: true });
    hint(this.btnPlay, 'Play / pause (Space)');
    this.time = el('span', { class: 'time', text: '0:00 / 0:00' });
    this.vol = el('input', { type: 'range', min: 0, max: 100, value: this.s.playback_volume ?? 80,
      oninput: () => { this.audio.setVolume(this.vol.value); this.volLbl.textContent = this.vol.value + '%'; },
      onchange: () => a.setSetting('playback_volume', Number(this.vol.value)) });
    this.volLbl = el('span', { class: 'muted vol', text: (this.s.playback_volume ?? 80) + '%' });
    this.audio.setVolume(this.s.playback_volume ?? 80);
    this.audioNote = el('span', { class: 'caption grow' });
    const transport = el('div', { class: 'row transport' }, this.btnPlay,
      el('button', { text: '−5s', onclick: () => this.nudge(-5), hint: 'Back 5 s (←)' }),
      el('button', { text: '+5s', onclick: () => this.nudge(5), hint: 'Forward 5 s (→)' }),
      el('button', { text: '⤺', class: 'icon', onclick: () => this.toLastStop(), hint: 'Back to where playback last stopped (Backspace)' }),
      this.time, el('span', { class: 'muted', text: '🔊' }), this.vol, this.volLbl, this.audioNote);

    const seek = (t) => this.seek(t);
    this.ov = new Timeline('overview', { onSeek: seek, onScrub: seek, onLane: (l) => this.chooseLane(l) });
    this.zm = new Timeline('zoom', { onSeek: seek, onScrub: seek, onLane: (l) => this.chooseLane(l),
      edit: { begin: (h) => this.dragBegin(h), move: (h, t) => this.dragMove(h, t), end: (h) => this.dragEnd(h),
        menu: (at, e) => this.barMenu(at.i, at.t, e) } });
    new ResizeObserver(() => this.renderLyrics()).observe(this.zm.el);
    this.zm.span = this.s.view_seconds || 8;

    this.versions = el('div', { class: 'versions' });
    this.lyr = el('div', { class: 'lyrics' });
    this.lyrNote = el('div', { class: 'caption' });
    this.btnUndo = el('button', { class: 'small', text: '↶ Undo', onclick: () => this.undo(), hint: 'Undo your last edit (Ctrl+Z)' });
    this.btnRedo = el('button', { class: 'small', text: '↷ Redo', onclick: () => this.redo(), hint: 'Redo (Ctrl+Y or Ctrl+Shift+Z)' });
    this.btnReset = el('button', { class: 'small', text: 'Start over', onclick: () => this.resetEdits(),
      hint: 'Drop your edits to this version (the other versions keep theirs)' });
    const lower = el('div', { class: 'lower' },
      el('div', { class: 'row' }, el('h2', { text: 'Edited' }),
        el('span', { class: 'caption grow', text: 'each bar as long as in the close-up · click a bar or word to type · right-click to insert' }),
        this.btnUndo, this.btnRedo, this.btnReset),
      this.versions, this.lyrNote, this.lyr);

    const right = el('div', { class: 'right' },
      el('div', { class: 'card head' }, el('div', { class: 'row' }, el('div', { class: 'grow' }, this.title, this.sub), this.badge), transport),
      el('div', { class: 'card tl' }, this.ov.el, this.zm.el),
      el('div', { class: 'card grow-card' }, lower));
    this.el = el('section', { id: 'edit', class: 'page hidden' }, left, right);
  }

  setRows(rows) { this.list.setRows(rows); }

  settingsChanged(changed) {
    if ('view_seconds' in changed) this.zm.span = changed.view_seconds;
    if ('show_heard' in changed || 'src_embedded' in changed) this.relane();
    if ('playback_volume' in changed && document.activeElement !== this.vol) {
      this.vol.value = changed.playback_volume; this.volLbl.textContent = changed.playback_volume + '%'; this.audio.setVolume(changed.playback_volume);
    }
  }

  // ---------------------------------------------------------------- loading a song
  async load(id) {
    const tok = ++this.loadToken;
    this.app.showTab('edit');
    this.audio.unload();
    this.lastStop = null;
    this.peaks = null;
    this.btnPlay.disabled = true;
    this.audioNote.textContent = 'Opening…';
    let open;
    try {
      open = await window.api.call('track.open', { id });
    } catch (e) {
      if (tok === this.loadToken) { this.audioNote.textContent = ''; this.app.error(e.message || String(e)); }
      return;
    }
    if (tok !== this.loadToken) return;
    this.open = open;
    const t = open.track;
    this.app.upsertRows([t]);
    this.list.setViewing(t.id);
    this.title.textContent = t.title + (t.artist ? ` — ${t.artist}` : '');
    this.sub.textContent = [t.album, t.name].filter(Boolean).join(' · ');
    this.badge.textContent = formatBadge(t);
    this.badge.classList.toggle('hidden', !this.badge.textContent);
    this.audio.duration = t.duration;
    const saved = open.edits || {};
    this.hist = new History(saved.edits);
    this.choice = open.candidates.some((c) => c.key === saved.choice) ? saved.choice : defaultChoice(open.candidates);
    this.rebuildDoc();
    this.relane();
    this.app.saveUi('last_track', t.id);
    await this.loadAudio(t, tok);
  }

  async loadAudio(t, tok) {
    const useCopy = async (why) => {
      this.audioNote.textContent = why;
      const path = await window.api.call('audio.copy', { id: t.id });
      if (tok !== this.loadToken) return null;
      this.copyNote = `Playing a copy made for the player (${this.s.decode_rate / 1000} kHz, ${this.s.decode_bits}-bit): ` +
        `${t.format} can't be played directly.`;
      return path;
    };
    try {
      let path = t.path;
      this.copyNote = '';
      if (!t.native) path = await useCopy(t.dsd ? 'Converting DSD for the player…' : `Converting ${t.format} for the player…`);
      if (!path) return;
      try {
        await this.audio.load(await window.api.readAudio(path));
      } catch (e) {
        if (path !== t.path) throw e;
        path = await useCopy(`The player can't decode this ${t.format}: converting…`);   // ALAC in .m4a and such
        if (!path) return;
        await this.audio.load(await window.api.readAudio(path));
      }
      if (tok !== this.loadToken) return;
      this.peaks = bufferPeaks(this.audio.buffer, 100);
      this.btnPlay.disabled = false;
      this.audioNote.textContent = this.copyNote;
      this.relane();
    } catch (e) {
      if (tok !== this.loadToken) return;
      this.audioNote.textContent = 'Can\'t play this file: ' + (e.message || e);
    }
  }

  audioProgress(d) {
    if (!this.open || d.id !== this.open.track.id || d.progress >= 1) return;
    this.audioNote.textContent = `${this.open.track.dsd ? 'Converting DSD' : 'Converting'} for the player… ${Math.round(d.progress * 100)}%`;
  }

  // ---------------------------------------------------------------- versions and the Edited document
  duration() { return this.open ? (this.audio.duration || this.open.track.duration) : 0; }

  rebuildDoc() {
    this.doc = replay(docFrom(this.chosen(), this.duration()), this.hist.list(this.choice || ''), this.duration());
  }

  relane() {
    const open = this.open;
    this.lanes = buildLanes(open, this.s, this.choice, this.chosen() && this.chosen().synced ? toLines(this.doc) : null);
    for (const l of this.lanes) l.chosenHere = l.cand && l.cand === this.choice;
    const model = { duration: open ? this.duration() : 0, peaks: this.peaks, lanes: this.lanes, peakRate: 100 };
    this.ov.setModel(model);
    this.zm.setModel(model);
    this.renderVersions();
    this.renderLyrics();
    this.btnUndo.disabled = !this.hist.canUndo(this.choice || '');
    this.btnRedo.disabled = !this.hist.canRedo(this.choice || '');
    this.btnReset.disabled = this.btnUndo.disabled;
  }

  /** Timelines and the list after the document changed (rowOnly: just that row of the list, during drags). */
  changed(rowOnly = null) {
    this.lanes = buildLanes(this.open, this.s, this.choice, toLines(this.doc));
    for (const l of this.lanes) l.chosenHere = l.cand && l.cand === this.choice;
    this.ov.setModel({ lanes: this.lanes });
    this.zm.setModel({ lanes: this.lanes });
    if (rowOnly !== null) this.renderRow(rowOnly); else this.renderLyrics();
  }

  choose(key) {
    if (key === this.choice) return;
    this.choice = key;
    this.rebuildDoc();
    this.relane();
    this.saveEdits();
  }

  chooseLane(l) { if (l.cand) this.choose(l.cand); }

  renderVersions() {
    const cands = this.open ? this.open.candidates : [];
    this.versions.replaceChildren(...cands.map((c) => el('button', {
      class: 'small' + (c.key === this.choice ? ' on' : ''),
      text: (c.key === this.choice ? '✓ ' : '') + c.label + (c.synced ? '' : ' (plain)') + (this.hist.canUndo(c.key) ? ' ✎' : ''),
      hint: c.detail + (this.hist.canUndo(c.key) ? '\nHas your edits' : ''), onclick: () => this.choose(c.key) })),
    ...(this.open && !cands.length ? [el('span', { class: 'caption', text: 'No lyrics in the file or beside it. Online sources come next.' })] : []));
  }

  chosen() { return this.open ? this.open.candidates.find((c) => c.key === this.choice) || null : null; }

  // ---------------------------------------------------------------- editing
  edit(op, focus = null) {
    try {
      this.doc = apply(this.doc, op, this.duration());
    } catch (e) {
      this.app.error(e.message || String(e));
      return;
    }
    this.hist.push(this.choice, op);
    this.afterEdit(focus);
  }

  afterEdit(focus = null) {
    this.changed();
    this.btnUndo.disabled = !this.hist.canUndo(this.choice);
    this.btnRedo.disabled = !this.hist.canRedo(this.choice);
    this.btnReset.disabled = this.btnUndo.disabled;
    this.renderVersions();
    if (focus) this.focusField(focus);
    this.saveEdits();
  }

  undo() { if (this.hist.undo(this.choice)) { this.rebuildDoc(); this.afterEdit(); } }
  redo() { if (this.hist.redoOne(this.choice)) { this.rebuildDoc(); this.afterEdit(); } }

  async resetEdits() {
    if (!this.hist.canUndo(this.choice)) return;
    if (!(await confirmBox(`Drop your ${this.hist.list(this.choice).length} edit(s) to ${this.chosen().label}?`, { ok: 'Start over', cancel: 'Keep them' }))) return;
    this.hist.reset(this.choice);
    this.rebuildDoc();
    this.afterEdit();
  }

  persist() {
    if (!this.open) return;
    window.api.call('edits.save', { id: this.open.track.id, choice: this.choice, edits: this.hist.toJSON() })
      .catch((e) => this.app.error('Couldn\'t save your edits: ' + e.message));
  }

  // drags in the close-up (a bar's start, a word mark)
  dragBegin(h) { this.dragDoc = this.doc; this.dragOp = null; }

  dragMove(h, t) {
    const base = this.dragDoc;
    const ln = base[h.i];
    if (!ln) return;
    let op;
    if (h.kind === 'start') {
      const st = dragStart(base, h.i, t);
      const words = ln.words.map((w, k) => (k === 0 ? st : w.t));
      op = { op: 'times', i: h.i, start: round(st), words: words.map(round) };
    } else {
      op = { op: 'times', i: h.i, start: ln.start, words: dragWord(ln, h.j, t).map(round) };
    }
    this.dragOp = op;
    this.doc = apply(base, op, this.duration());
    this.changed(h.i);
    if (h.kind === 'start' && h.i > 0) this.renderRow(h.i - 1);     // the bar before ends where this one starts
  }

  dragEnd() {
    const op = this.dragOp;
    this.dragDoc = null;
    this.dragOp = null;
    if (!op) return;
    this.hist.push(this.choice, op);
    this.afterEdit();
  }

  barMenu(i, t, e) {
    if (!this.chosen() || !this.chosen().synced) return;
    if (i === null || i === undefined) {
      i = Math.max(0, lineAt(this.doc, t));
      if (!this.doc[i]) return;
    }
    const ln = this.doc[i];
    const inBar = t >= ln.start && t < ln.end;
    const j = wordAt(ln, t);
    const w = j >= 0 ? ln.words[j] : null;
    menu([
      { label: `Insert word here (${fmtTs(t)})`, disabled: !inBar, hint: 'Divide the bar here: a new word starts at this point',
        action: () => this.edit({ op: 'insertWord', i, t: round(t) }, { t: round(t), i }) },
      { label: 'Insert bar after', hint: 'A new bar after this one, in its second half (after its last word)',
        action: () => { const at = round(insertBarTime(this.doc, i)); this.edit({ op: 'insertBar', after: i, t: at }, { i: i + 1, j: 0 }); } },
      '-',
      { label: w ? `Delete word “${w.text || '…'}”` : 'Delete word', disabled: !w || ln.words.length < 2,
        action: () => this.edit({ op: 'removeWord', i, j }) },
      { label: 'Delete bar', action: () => this.edit({ op: 'removeBar', i }), hint: 'The bar before it then lasts until the next one' },
      '-',
      { label: 'Play from this bar', action: () => this.seek(ln.start) },
    ], e.clientX, e.clientY);
  }

  // ---------------------------------------------------------------- the Edited list: bars at the close-up's scale
  pps() { return this.zm.w && this.zm.span ? this.zm.w / this.zm.span : 100; }

  renderLyrics() {
    const c = this.chosen();
    this.lyrIdx = -2;
    this.lyrWord = null;
    if (!c) { this.lyrNote.textContent = ''; this.lyr.replaceChildren(); this.rows = []; return; }
    if (!c.synced) {
      this.lyrNote.textContent = 'Plain lyrics (no timing): choose a synced version to edit timing.';
      this.rows = [];
      this.lyr.replaceChildren(...c.lines.map((ln) => el('div', { class: 'ln plain', text: ln.text || ' ' })));
      return;
    }
    const n = this.doc.filter((l) => l.text).length;
    this.lyrNote.textContent = `${n} bars` + (this.doc.some((l) => l.words.length) ? ', some word by word' : '') +
      (this.hist.canUndo(this.choice) ? ` · ${this.hist.list(this.choice).length} edit(s)` : '');
    this.rows = this.doc.map((_, i) => this.makeRow(i));
    this.lyr.replaceChildren(...this.rows);
  }

  renderRow(i) {
    if (!this.rows || !this.rows[i] || !this.doc[i]) return;
    const r = this.makeRow(i);
    this.rows[i].replaceWith(r);
    this.rows[i] = r;
    this.lyrIdx = -2;
  }

  makeRow(i) {
    const ln = this.doc[i];
    const pps = this.pps();
    const width = Math.max(28, (ln.end - ln.start) * pps);
    const bar = el('div', { class: 'bar' + (ln.text ? '' : ' gap'), style: { width: width + 'px' } });
    const segs = ln.words.length ? ln.words.map((w, k) => [w.t, k + 1 < ln.words.length ? ln.words[k + 1].t : ln.end, w.text, k])
      : [[ln.start, ln.end, ln.text, -1]];
    for (const [a, b, text, j] of segs) {
      const left = (a - ln.start) * pps;
      const inp = el('input', { type: 'text', class: 'seg' + (j >= 0 ? ' word' : ''), spellcheck: 'false',
        placeholder: j >= 0 ? '…' : (ln.text ? '' : 'gap — type to make it a bar'),
        style: { left: left + 'px', width: Math.max(12, (b - a) * pps - 1) + 'px' } });
      inp.value = text;
      inp.dataset.i = i;
      inp.dataset.j = j;
      inp.dataset.orig = text;
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
        else if (e.key === 'Escape') { e.preventDefault(); inp.value = inp.dataset.orig; inp.blur(); }
        e.stopPropagation();
      });
      inp.addEventListener('focus', () => { inp.classList.add('editing'); inp.style.minWidth = Math.max(60, textWidth(inp) + 18) + 'px'; });
      inp.addEventListener('input', () => { inp.style.minWidth = Math.max(60, textWidth(inp) + 18) + 'px'; });
      inp.addEventListener('blur', (e) => this.commitField(inp, e.relatedTarget));
      bar.append(inp);
    }
    for (const w of ln.words.slice(1)) bar.append(el('div', { class: 'divide', style: { left: (w.t - ln.start) * pps + 'px' } }));
    bar.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const r = bar.getBoundingClientRect();
      this.barMenu(i, ln.start + (e.clientX - r.left) / pps, e);
    });
    const ts = el('span', { class: 'ts', text: fmtTs(ln.start), hint: 'Play from here' });
    ts.addEventListener('click', () => this.seek(ln.start));
    const row = el('div', { class: 'ln' }, ts, bar);
    row.dataset.i = i;
    return row;
  }

  commitField(inp, next) {
    if (!inp.isConnected) return;                 // the list was redrawn under it
    inp.classList.remove('editing');
    inp.style.minWidth = '';
    const v = inp.value.trim();
    if (v === inp.dataset.orig.trim()) return;
    const i = Number(inp.dataset.i), j = Number(inp.dataset.j);
    const focus = next && next.dataset && next.dataset.i !== undefined ? { i: Number(next.dataset.i), j: Number(next.dataset.j) } : null;
    if (focus && j >= 0 && !v && focus.i === i && focus.j > j) focus.j -= 1;   // the emptied word goes away
    this.edit(j >= 0 ? { op: 'word', i, j, text: v } : { op: 'text', i, text: v }, focus);
  }

  focusField(f) {
    let i = f.i, j = f.j;
    if (f.t !== undefined) j = wordAt(this.doc[i], f.t + 1e-4);     // the word just inserted at t
    const row = this.rows && this.rows[i];
    if (!row) return;
    const inp = row.querySelector(`input[data-j="${j}"]`) || row.querySelector('input');
    if (inp) { inp.focus(); inp.select(); }
  }

  // ---------------------------------------------------------------- playing
  toggle() { if (this.audio.ready) this.audio.toggle(); }
  seek(t) { this.audio.seek(t); }
  nudge(d) { this.audio.seek(this.audio.position() + d); }
  toLastStop() { if (this.lastStop !== null) this.audio.seek(this.lastStop); }

  ctrlKey(e) {
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) { this.undo(); return true; }
    if (k === 'y' || (k === 'z' && e.shiftKey)) { this.redo(); return true; }
    return false;
  }

  key(e) {
    if (e.key === ' ') { this.toggle(); return true; }
    if (e.key === 'ArrowLeft') { this.nudge(e.shiftKey ? -1 : -5); return true; }
    if (e.key === 'ArrowRight') { this.nudge(e.shiftKey ? 1 : 5); return true; }
    if (e.key === 'Backspace') { this.toLastStop(); return true; }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && this.open) {
      const n = this.list.neighbour(this.open.track.id, e.key === 'ArrowDown' ? 1 : -1);
      if (n) this.load(n.id);
      return true;
    }
    return false;
  }

  frame() {
    requestAnimationFrame(() => this.frame());
    if (this.el.classList.contains('hidden')) return;
    const pos = this.audio.position();
    const dur = this.audio.duration || 0;
    this.btnPlay.textContent = this.audio.playing ? '❚❚ Pause' : '▶ Play';
    this.time.textContent = `${fmtClock(pos)} / ${fmtClock(dur)}`;
    this.ov.draw(pos, this.audio.playing, this.lastStop);
    this.zm.draw(pos, this.audio.playing, this.lastStop);
    const i = this.chosen() && this.chosen().synced ? lineAt(this.doc, pos) : -1;
    if (i !== this.lyrIdx) {
      const old = this.lyr.querySelector('.ln.now');
      if (old) old.classList.remove('now');
      const cur = this.rows && this.rows[i];
      const typing = this.lyr.contains(document.activeElement);
      if (cur) {
        cur.classList.add('now');
        if (!typing && this.audio.playing) {
          const box = this.lyr;
          box.scrollTo({ top: cur.offsetTop - box.clientHeight / 2 + cur.offsetHeight / 2, behavior: 'smooth' });
        }
      }
      this.lyrIdx = i;
    }
    // the word playing
    const j = i >= 0 && this.doc[i] ? wordAt(this.doc[i], pos) : -1;
    const wkey = j >= 0 ? `${i}:${j}` : null;
    if (wkey !== this.lyrWord) {
      const old = this.lyr.querySelector('input.now');
      if (old) old.classList.remove('now');
      const inp = j >= 0 && this.rows[i] ? this.rows[i].querySelector(`input[data-j="${j}"]`) : null;
      if (inp) inp.classList.add('now');
      this.lyrWord = wkey;
    }
  }
}

const round = (t) => Math.round(t * 1000) / 1000;
let measure = null;
function textWidth(inp) {
  if (!measure) measure = document.createElement('canvas').getContext('2d');
  measure.font = getComputedStyle(inp).font;
  return measure.measureText(inp.value || inp.placeholder || '').width;
}
