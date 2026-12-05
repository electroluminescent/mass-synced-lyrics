// The Edit page: one song at a time. Its versions of the lyrics as timelines under the waveform, played
// along. Edited is your copy of the chosen version: its bars (in the close-up and in the list below, at the
// same scale) can be retimed, retyped, divided into words and added to. Edits are kept per version as a list
// of operations (edits.js), saved with the song, and can be undone.

import { AudioPlayer, bufferPeaks } from './audio.js';
import { confirmBox, debounce, el, fmtClock, fmtTs, hint, menu } from './ui.js';
import { icon, setIcon } from './icons.js';
import { buildLanes, defaultChoice, formatBadge, lineAt } from './model.js';
import { CAP, History, apply, docFrom, dragStart, dragWord, insertBarTime, listScale, replay, rowLayout, toLines, wordAt } from './edits.js';
import { SongList } from './songlist.js';
import { Timeline } from './timeline.js';

export class EditPage {
  constructor(app) {
    this.app = app;
    this.audio = new AudioPlayer();
    this.audio.onStop = (t) => { this.lastStop = t; this.rememberPosition(); };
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
    this.list = new SongList({ columns: ['song', 'lyrics'], empty: 'Drop a file or folder here, or open music on Find.',
      view: a.settings._ui.list_view, onView: (v) => a.setListView(v),
      onOpen: (r) => this.load(r.id), onRemove: (rows) => a.removeRows(rows), onReveal: (r) => window.api.showItem(r.path) });
    this.search = el('input', { type: 'search', placeholder: 'Search songs', oninput: (e) => this.list.setFilter(e.target.value) });
    const left = el('div', { class: 'left card' }, this.search, this.list.bar, this.list.el);

    this.title = el('div', { class: 'ptitle', text: 'No song open' });
    this.sub = el('div', { class: 'caption' });
    this.badge = el('span', { class: 'badge hidden' });
    this.btnPlay = setIcon(el('button', { class: 'accent play', onclick: () => this.toggle(), disabled: true }), 'play', 'Play');
    hint(this.btnPlay, 'Play / pause (Space)');
    this.time = el('span', { class: 'time', text: '0:00 / 0:00' });
    this.vol = el('input', { type: 'range', min: 0, max: 100, value: this.s.playback_volume ?? 80,
      oninput: () => { this.audio.setVolume(this.vol.value); this.volLbl.textContent = this.vol.value + '%'; },
      onchange: () => a.setSetting('playback_volume', Number(this.vol.value)) });
    this.volLbl = el('span', { class: 'muted vol', text: (this.s.playback_volume ?? 80) + '%' });
    this.audio.setVolume(this.s.playback_volume ?? 80);
    this.audioNote = el('span', { class: 'caption grow' });
    this.btnHeard = setIcon(el('button', { class: 'heard-btn', onclick: () => this.extract(), disabled: true,
      hint: () => this.heardHint() }), 'mic', 'Extract lyrics');
    this.heardNote = el('span', { class: 'caption heard-note' });
    const transport = el('div', { class: 'row transport' }, this.btnPlay,
      el('button', { class: 'icon', onclick: () => this.toLastStop(), hint: 'Back to where playback last stopped (Backspace)' }, icon('lastStop')),
      this.time, el('span', { class: 'muted vol-icon' }, icon('volume')), this.vol, this.volLbl, this.audioNote, this.heardNote, this.btnHeard);
    hint(this.btnPlay, 'Play / pause (Space) · Ctrl+Space: play again from where playback last started');

    const seek = (t) => this.seek(t);
    const laneMenu = (lane, bar, t, e) => this.laneMenu(lane, bar, t, e);
    this.ov = new Timeline('overview', { onSeek: seek, onScrub: seek, onLane: (l) => this.chooseLane(l), laneMenu });
    this.zm = new Timeline('zoom', { onSeek: seek, onScrub: seek, onLane: (l) => this.chooseLane(l), laneMenu,
      edit: { begin: (h) => this.dragBegin(h), move: (h, t) => this.dragMove(h, t), end: (h) => this.dragEnd(h),
        menu: (at, e) => this.barMenu(at.i, at.t, e) } });
    this.zm.span = this.s.view_seconds || 8;

    this.versions = el('div', { class: 'versions' });
    this.lyr = el('div', { class: 'lyrics' });
    this.lastWidth = 0;
    new ResizeObserver(() => {                     // a new width: rescale the bars (not while typing or dragging)
      const w = this.lyr.clientWidth;
      if (Math.abs(w - this.lastWidth) < 2 || this.listDragging || this.lyr.contains(document.activeElement)) return;
      this.lastWidth = w;
      this.renderLyrics();
    }).observe(this.lyr);
    this.lyr.addEventListener('wheel', () => { this.userScrolled = performance.now(); }, { passive: true });
    this.lyrNote = el('div', { class: 'caption' });
    this.btnUndo = setIcon(el('button', { class: 'small', onclick: () => this.undo(), hint: 'Undo your last edit (Ctrl+Z)' }), 'undo', 'Undo');
    this.btnRedo = setIcon(el('button', { class: 'small', onclick: () => this.redo(), hint: 'Redo (Ctrl+Y or Ctrl+Shift+Z)' }), 'redo', 'Redo');
    this.btnReset = setIcon(el('button', { class: 'small', onclick: () => this.resetEdits(),
      hint: 'Back to this version as it was, without your edits (the other versions keep theirs)' }), 'reset', 'Revert to Original');
    const lower = el('div', { class: 'lower' },
      el('div', { class: 'row' }, el('h2', { text: 'Edited', hint: 'Click a bar or word to type · drag an edge to change its length · right-click to insert or delete' }),
        el('span', { class: 'grow' }), this.btnUndo, this.btnRedo, this.btnReset),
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
    if ('show_heard' in changed || 'src_embedded' in changed || 'heard_min_confidence' in changed) this.relane();
    if ('playback_volume' in changed && document.activeElement !== this.vol) {
      this.vol.value = changed.playback_volume; this.volLbl.textContent = changed.playback_volume + '%'; this.audio.setVolume(changed.playback_volume);
    }
  }

  // ---------------------------------------------------------------- loading a song
  /** Open a song (resumeAt: where to put the needle once it's loaded, when reopening where you left off). */
  async load(id, { resumeAt = 0 } = {}) {
    const tok = ++this.loadToken;
    this.resumeAt = resumeAt;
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
    this.heardNote.textContent = open.heard && open.heard.status === 'ready' ? `${open.heard.words.length} words heard` : '';
    this.updateHeardButton();
    this.app.saveUi('last_track', t.id);
    this.app.saveUi('last_pos', resumeAt);
    this.savedPosAt = performance.now();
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
      if (this.resumeAt > 0 && this.resumeAt < this.audio.duration) this.audio.seek(this.resumeAt);
      this.resumeAt = 0;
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
      hint: c.detail + (this.hist.canUndo(c.key) ? '\nHas your edits' : ''), onclick: () => this.choose(c.key) },
    c.key === this.choice ? icon('check') : null, c.label + (c.synced ? '' : ' (plain)'),
    this.hist.canUndo(c.key) ? icon('pencil', 14) : null)),
    ...(this.open && !cands.length ? [el('span', { class: 'caption', text: 'No lyrics in the file or beside it. Online sources come next.' })] : []));
  }

  chosen() { return this.open ? this.open.candidates.find((c) => c.key === this.choice) || null : null; }

  // ---------------------------------------------------------------- extracting lyrics (Heard)
  heardHint() {
    const h = this.open && this.open.heard;
    const base = 'Listen to this song and write down the words sung, each with how sure it is (the Heard timeline, ' +
      'brighter the surer). Runs on the CPU, or an NVIDIA GPU when it can (Configuration, Extracting lyrics).';
    if (!h) return base;
    if (h.status === 'unavailable') return base + '\n\nNot available: ' + h.why;
    if (h.status === 'ready') return base + `\n\nDone before (${h.model}): press to listen again.`;
    return base + `\n\nThe ${this.s.heard_model} model is downloaded the first time.`;
  }

  updateHeardButton() {
    const h = this.open && this.open.heard;
    this.btnHeard.disabled = !this.open || !!(h && h.status === 'unavailable');
    if (this.heardBusy) { setIcon(this.btnHeard, 'stop', 'Stop extracting'); this.btnHeard.disabled = false; }
    else setIcon(this.btnHeard, 'mic', h && h.status === 'ready' ? 'Extract again' : 'Extract lyrics');
  }

  async extract() {
    if (!this.open) return;
    if (this.heardBusy) { window.api.call('heard.stop'); return; }
    const id = this.open.track.id;
    const c = this.chosen();
    const hint = c ? c.lines.map((l) => l.text).filter(Boolean).join(' ') : '';
    this.heardBusy = id;
    this.updateHeardButton();
    this.heardNote.textContent = 'Starting…';
    try {
      const res = await window.api.call('heard.extract', { id, hint });
      if (this.open && this.open.track.id === id) {
        this.open.heard = res;
        this.heardNote.textContent = `${res.words.length} words heard`;
        this.relane();
      }
    } catch (e) {
      if (this.open && this.open.track.id === id) this.heardNote.textContent = e.message === 'Stopped.' ? 'Stopped.' : '';
      if (e.message !== 'Stopped.') this.app.error(e.message || String(e));
    } finally {
      this.heardBusy = null;
      this.updateHeardButton();
    }
  }

  heardEvent(d) {
    if (!this.open || d.id !== this.open.track.id || !this.heardBusy) return;
    if (d.note) this.heardNote.textContent = d.note;
    if (d.progress !== undefined) this.heardNote.textContent = `Listening… ${Math.round(d.progress * 100)}%`;
  }

  laneMenu(lane, bar, t, e) {
    if (lane.heard && bar) {
      const pct = Math.floor(bar.conf * 100);
      const cur = this.s.heard_min_confidence ?? 50;
      menu([
        { label: `“${bar.text}”: ${Math.round(bar.conf * 100)}% sure`, disabled: true },
        '-',
        { label: `Include it: Confident from ${pct}%`, disabled: bar.conf * 100 >= cur,
          hint: 'Lower Confident from to this word, so it and every word at least as sure count', action: () => this.app.setSetting('heard_min_confidence', pct) },
        { label: `Leave it out: Confident from ${Math.min(100, pct + 1)}%`, disabled: bar.conf * 100 < cur,
          hint: 'Raise Confident from just above this word, so it and every word less sure are left out', action: () => this.app.setSetting('heard_min_confidence', Math.min(100, pct + 1)) },
        '-',
        { label: 'Play from this word', action: () => this.seek(bar.start) },
      ], e.clientX, e.clientY);
    } else if (lane.cand) {
      menu([{ label: `Show ${lane.label} in Edited`, action: () => this.choose(lane.cand) },
        ...(bar ? [{ label: 'Play from this line', action: () => this.seek(bar.start) }] : [])], e.clientX, e.clientY);
    }
  }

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
    if (!(await confirmBox(`Revert ${this.chosen().label} to the original? Your ${this.hist.list(this.choice).length} edit(s) to it are dropped.`, { ok: 'Revert to Original', cancel: 'Keep them' }))) return;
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

  // ---------------------------------------------------------------- the Edited list: every bar scaled to fit
  listWidth() {
    const w = this.lyr.clientWidth;
    return (w > 100 ? w : 700) - 20 - 64 - 2 * (16 + 6) - 10;   // row padding, timestamp, lead-in/out marks, room
  }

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
    this.listPps = listScale(this.doc, this.listWidth());
    const n = this.doc.filter((l) => l.text).length;
    const capped = this.doc.some((l) => rowLayout(l).segs.some((sg) => sg.capped));
    this.lyrNote.textContent = `${n} bars` + (this.doc.some((l) => l.words.length) ? ', some word by word' : '') +
      (capped ? ` · parts longer than ${CAP} s are drawn ${CAP} s long` : '') +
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
    this.lyrWord = null;
  }

  makeRow(i) {
    const ln = this.doc[i];
    const pps = this.listPps || 50;
    const lay = rowLayout(ln);
    const bar = el('div', { class: 'bar' + (ln.text ? '' : ' gap'), style: { width: Math.max(16, lay.total * pps) + 'px' } });
    for (const sg of lay.segs) {
      const inp = el('input', { type: 'text', class: 'seg' + (sg.j >= 0 ? ' word' : '') + (sg.capped ? ' capped' : ''), spellcheck: 'false',
        placeholder: sg.j >= 0 ? '…' : (ln.text ? '' : 'gap — type to make it a bar'),
        style: { left: sg.x * pps + 'px', width: Math.max(6, sg.len * pps - 1) + 'px' } });
      if (sg.capped) inp.title = `${sg.text ? '“' + sg.text + '” lasts' : 'Lasts'} ${sg.dur.toFixed(1)} s: drawn ${CAP} s long`;
      inp.value = sg.text;
      inp.dataset.i = i;
      inp.dataset.j = sg.j;
      inp.dataset.orig = sg.text;
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
        else if (e.key === 'Escape') { e.preventDefault(); inp.value = inp.dataset.orig; inp.blur(); }
        e.stopPropagation();
      });
      inp.addEventListener('focus', () => { inp.classList.add('editing'); inp.style.minWidth = Math.max(60, textWidth(inp) + 18) + 'px'; });
      inp.addEventListener('input', () => { inp.style.minWidth = Math.max(60, textWidth(inp) + 18) + 'px'; });
      inp.addEventListener('blur', (e) => this.commitField(inp, e.relatedTarget));
      bar.append(inp);
      if (sg.capped) bar.append(el('span', { class: 'cap', style: { left: (sg.x + sg.len) * pps - 2 + 'px' } }, icon('long', 12), `${sg.dur.toFixed(1)} s`));
    }
    // handles: the bar's start, each word's start (its length against the one before), the bar's end (the next bar's start)
    const handle = (x, hit, tip) => {
      const hd = el('div', { class: 'handle' + (hit.kind === 'start' && hit.i === i ? ' start' : ''), style: { left: x - 4 + 'px' }, hint: tip });
      hd.addEventListener('mousedown', (e) => this.listDragStart(e, hit));
      bar.append(hd);
    };
    handle(0, { kind: 'start', i }, 'Drag to move where this bar starts');
    for (const sg of lay.segs) {
      if (sg.j >= 1) {
        bar.append(el('div', { class: 'divide', style: { left: sg.x * pps + 'px' } }));
        handle(sg.x * pps, { kind: 'word', i, j: sg.j }, `Drag to change where “${sg.text || '…'}” starts (the words it meets are pushed along)`);
      }
    }
    if (this.doc[i + 1]) handle(lay.total * pps, { kind: 'start', i: i + 1 }, 'Drag to change where this bar ends (the next one starts)');
    bar.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.barMenu(i, this.listTime(ln, lay, e.clientX - bar.getBoundingClientRect().left), e);
    });
    const ts = el('span', { class: 'ts', text: fmtTs(ln.start), hint: 'Play from here' });
    ts.addEventListener('click', () => this.seek(ln.start));
    // where a line runs straight into the next (no gap between them), both ends say so
    const prev = this.doc[i - 1], next = this.doc[i + 1];
    const leadIn = el('span', { class: 'lead' }, ln.text && prev && prev.text ? icon('leadIn', 16) : null);
    if (ln.text && prev && prev.text) hint(leadIn, 'Follows straight on from the line before (no gap)');
    const leadOut = el('span', { class: 'lead' }, ln.text && next && next.text ? icon('leadOut', 16) : null);
    if (ln.text && next && next.text) hint(leadOut, 'Runs straight into the next line (no gap)');
    const row = el('div', { class: 'ln' }, ts, leadIn, bar, leadOut);
    row.dataset.i = i;
    return row;
  }

  /** The time at x pixels into a row's bar (inside a part drawn shorter than it lasts: its first CAP seconds). */
  listTime(ln, lay, x) {
    const sec = x / (this.listPps || 50);
    for (const sg of lay.segs) if (sec < sg.x + sg.len) return sg.a + Math.max(0, sec - sg.x);
    return ln.end - 0.01;
  }

  listDragStart(e, hit) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const ln = this.doc[hit.i];
    const t0 = hit.kind === 'start' ? ln.start : ln.words[hit.j].t;
    const pps = this.listPps || 50;
    const x0 = e.clientX;
    this.listDragging = true;
    document.body.classList.add('col-resizing');
    this.dragBegin(hit);
    const move = (ev) => this.dragMove(hit, Math.max(0, t0 + (ev.clientX - x0) / pps));
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      document.body.classList.remove('col-resizing');
      this.listDragging = false;
      this.dragEnd(hit);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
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
  rememberPosition() {
    if (this.open && this.audio.ready) this.app.saveUi('last_pos', Math.round(this.audio.position() * 100) / 100);
  }

  toggle() {
    if (!this.audio.ready) return;
    if (!this.audio.playing) this.lastStart = this.audio.position();
    this.audio.toggle();
  }

  replayFromStart() {
    // Ctrl+Space: play again from where playback last started
    if (!this.audio.ready) return;
    const t = this.lastStart ?? this.audio.position();
    this.lastStart = t;
    this.audio.seek(t);
    if (!this.audio.playing) this.audio.play();
  }
  seek(t) { this.audio.seek(t); }
  nudge(d) { this.audio.seek(this.audio.position() + d); }
  toLastStop() { if (this.lastStop !== null) this.audio.seek(this.lastStop); }

  ctrlKey(e) {
    if (e.key === ' ') { this.replayFromStart(); return true; }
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
    if (this.btnPlay._playing !== this.audio.playing) {
      this.btnPlay._playing = this.audio.playing;
      setIcon(this.btnPlay, this.audio.playing ? 'pause' : 'play', this.audio.playing ? 'Pause' : 'Play');
    }
    if (this.audio.playing && performance.now() - (this.savedPosAt || 0) > 5000) {   // where you are, for next time
      this.savedPosAt = performance.now();
      this.rememberPosition();
    }
    this.time.textContent = `${fmtClock(pos)} / ${fmtClock(dur)}`;
    this.ov.draw(pos, this.audio.playing, this.lastStop);
    this.zm.draw(pos, this.audio.playing, this.lastStop);
    const i = this.chosen() && this.chosen().synced ? lineAt(this.doc, pos) : -1;
    if (i !== this.lyrIdx) {
      for (const old of this.lyr.querySelectorAll('.ln.now')) old.classList.remove('now');
      const cur = this.rows && this.rows[i];
      if (cur) {
        cur.classList.add('now');
        this.follow(cur);
      }
      this.lyrIdx = i;
    }
    // what's playing, as precisely as the line allows: its word when it has word times, else the bar
    const j = i >= 0 && this.doc[i] ? wordAt(this.doc[i], pos) : -1;
    const key = i < 0 ? null : `${i}:${j}`;
    if (key !== this.lyrWord) {
      for (const old of this.lyr.querySelectorAll('.playing')) old.classList.remove('playing');
      const row = i >= 0 ? this.rows[i] : null;
      const target = row ? (j >= 0 ? row.querySelector(`input[data-j="${j}"]`) : row.querySelector('.bar')) : null;
      if (target) target.classList.add('playing');
      this.lyrWord = key;
    }
  }

  follow(row) {
    // keep the playing line in the middle of the list, unless you're typing, dragging, or just scrolled it
    if (this.listDragging || this.lyr.contains(document.activeElement)) return;
    if (this.userScrolled && performance.now() - this.userScrolled < 2500) return;
    const box = this.lyr;
    const r = row.getBoundingClientRect(), b = box.getBoundingClientRect();
    const top = box.scrollTop + (r.top - b.top) - (box.clientHeight - r.height) / 2;
    box.scrollTo({ top: Math.max(0, top), behavior: this.audio.playing ? 'smooth' : 'auto' });
  }
}

const round = (t) => Math.round(t * 1000) / 1000;
let measure = null;
function textWidth(inp) {
  if (!measure) measure = document.createElement('canvas').getContext('2d');
  measure.font = getComputedStyle(inp).font;
  return measure.measureText(inp.value || inp.placeholder || '').width;
}
