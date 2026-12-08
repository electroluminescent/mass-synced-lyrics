// The Edit page: one song at a time. Its versions of the lyrics as timelines under the waveform, played
// along. Edited is your copy of the chosen version: its bars (in the close-up and in the list below, at the
// same scale) can be retimed, retyped, divided into words and added to. Edits are kept per version as a list
// of operations (edits.js), saved with the song, and can be undone.

import { AudioPlayer, bufferPeaks } from './audio.js';
import { confirmBox, debounce, el, fmtClock, fmtTs, hint, menu } from './ui.js';
import { icon, setIcon } from './icons.js';
import { LANE_COLORS, bestMatch, buildLanes, defaultChoice, formatBadge, isFound, lineAt, phrases } from './model.js';

const VOCALS_COLOR = 'oklch(69.7% 0.107 297.4)';   // the vocals' waveform colour
const COUNTS = [1, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20];   // how many synced versions to find
import { CAP, History, apply, docFrom, dragStart, dragWord, handles, insertBarTime, rangeTimes, separateOp, replay, rowLayout, rowX, selectionRange, timesOp, toLines, toLrc, wordAt } from './edits.js';
import { SongList } from './songlist.js';
import { Timeline, flash } from './timeline.js';
import { lighten, mix } from './color.js';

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
    this.handleSel = new Set(); // edges and divides selected in the list (everything between the first and last)
    document.addEventListener('mousedown', (e) => {      // clicking anywhere else lets go of the selection
      if (!this.handleSel.size || e.ctrlKey || (e.target.closest && e.target.closest('.handle, .menu'))) return;
      if (this.lyr.contains(e.target) && e.target.closest('.seg, .bar')) return;   // decided on mouseup there
      this.clearHandleSel();
    }, true);
    this.saveEdits = debounce(() => this.persist(), 500);
    this.lanes = [];
    this.build();
    requestAnimationFrame(() => this.frame());
  }

  get s() { return this.app.settings; }

  build() {
    const a = this.app;
    this.list = new SongList({ columns: ['song', 'lyrics'], empty: '',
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
      hint: () => this.heardHint() }), 'ear', 'Interpret Lyrics from audio');
    this.heardNote = el('span', { class: 'caption action-note heard-note' });
    this.cardBar = el('div', { class: 'card-progress hidden' }, el('div', { class: 'fill' }));
    this.jobs = new Map();       // what's going on for this song: kind → {f, color, at}
    this.btnMix = el('button', { class: 'small seg-btn on', onclick: () => this.setSource(false), hint: 'Play the song as it is' }, 'Mix');
    this.btnIso = setIcon(el('button', { class: 'vocals-btn', onclick: () => this.isolate(), disabled: true,
      hint: 'Separate the vocals from the music (on the CPU, about a minute; once per song). Then Vocals plays them, ' +
        'and interpreting listens to them.' }), 'mic', 'Isolate Vocals');
    this.vocalsNote = el('span', { class: 'caption action-note' });
    this.btnVoc = el('button', { class: 'small seg-btn', onclick: () => this.setSource(true), hint: 'Play only the isolated vocals' },
      icon('mic', 12), 'Vocals');
    // once the vocals are isolated, this takes the place of Isolate Vocals' note: the only Mix / Vocals switch
    this.srcCtl = el('div', { class: 'sl-views src-ctl hidden' }, this.btnMix, this.btnVoc);
    this.useVocals = false;
    // finding synced lyrics online: the button, with how many versions to keep in a dropdown on its side
    this.btnFind = setIcon(el('button', { class: 'online-btn', onclick: () => this.findOnline(), disabled: true,
      hint: () => `Look for synced lyrics online (${(this.s.online_sources || []).map((s) => ({ lrclib: 'LRCLIB', netease: 'NetEase' })[s] || s).join(', ')}): ` +
        'the best matches for this song become versions, each with its own timeline.' }), 'globe', 'Find synced lyrics');
    this.btnCount = el('button', { class: 'online-btn online-count', onclick: (e) => this.countMenu(e),
      hint: 'How many versions to keep (Versions per song)' });
    this.markCount();
    this.onlineNote = el('span', { class: 'caption action-note' });
    // which found version to use: Select Best Match (or a found timeline's name), and word-syncing it
    this.matchMain = el('span', { class: 'm-main' });
    this.matchSub = el('span', { class: 'm-sub hidden', text: 'Select Best Match' });
    this.btnMatch = el('button', { class: 'match-btn m-pick', onclick: () => this.selectBest(), disabled: true,
      hint: () => 'Use the found version that fits what was heard best (Edited starts from it). Or click a found ' +
        'timeline\'s name to use that one.' }, el('span', { class: 'm-text' }, this.matchMain, this.matchSub));
    this.btnSync = setIcon(el('button', { class: 'match-btn m-sync', onclick: () => this.syncWords(), disabled: true,
      hint: () => (this.heardReady() ? '' : 'Interpret Lyrics from audio first. ') + 'Word-sync: the chosen found version\'s words and ' +
        'lines, each word timed from the song (the words heard, and where its letters are sung). With none chosen, the ' +
        'best match is chosen first.' }), 'clock', 'Word-sync');
    this.matchNote = el('span', { class: 'caption action-note' });
    this.autoLabel = el('span', { class: 'a-main', text: 'Auto sync' });
    this.autoNote = el('span', { class: 'a-sub' });
    this.btnAuto = el('button', { class: 'auto-btn', onclick: () => this.autoSync(), disabled: true,
      hint: 'Everything, in order, for this song: isolate the vocals and interpret the lyrics (unless done), look for ' +
        'synced lyrics (unless found), select the best match and word-sync it.' },
    icon('sparkle', 20), el('span', { class: 'a-text' }, this.autoLabel, this.autoNote));
    this.btnAutoSave = el('button', { class: 'auto-save', onclick: () => (this.autoBusy ? this.autoSync() : this.autoSync(true)), disabled: true,
      hint: () => 'Auto sync, then save the Edited lyrics ' + this.saveWhere() + '.' }, icon('saveFile', 14), 'Auto sync & Save');
    // saving Edited: into the song's file (or an .lrc beside it, per Write lyrics), with whether it's there already
    this.saveLabel = el('span', { class: 'a-main', text: 'Save' });
    this.saveNote = el('span', { class: 'a-sub' });
    this.btnSave = el('button', { class: 'save-btn', onclick: () => this.saveFile(), disabled: true,
      hint: () => 'Save the Edited lyrics ' + this.saveWhere() + (this.s.output_mode === 'lrc' ? '' : ', replacing the lyrics ' +
        'there') + (this.s.backups === false ? '.' : ' (what was there is kept: Configuration, Writing).') },
    icon('saveFile', 20), el('span', { class: 'a-text' }, this.saveLabel, this.saveNote));
    this.listNeedle = el('div', { class: 'list-needle' });
    const transport = el('div', { class: 'row transport' }, this.btnPlay,
      el('button', { class: 'icon', onclick: () => this.toLastStop(), hint: 'Back to where playback last stopped (Backspace)' }, icon('lastStop')),
      this.time, el('span', { class: 'muted vol-icon' }, icon('volume')), this.vol, this.volLbl, this.audioNote,
      // the song's actions side by side, each with what it's doing underneath, grouped, with Auto sync (all of
      // them, in order) attached on the right
      el('div', { class: 'pipeline' },
        el('div', { class: 'actions' },
          el('div', { class: 'action' }, this.btnIso, this.vocalsNote, this.srcCtl),
          el('div', { class: 'action' }, this.btnHeard, this.heardNote),
          el('div', { class: 'action' }, el('div', { class: 'split' }, this.btnFind, this.btnCount), this.onlineNote),
          el('div', { class: 'action match' }, el('div', { class: 'split' }, this.btnMatch, this.btnSync), this.matchNote)),
        el('div', { class: 'auto-col' }, this.btnAuto, this.btnAutoSave),
        this.btnSave));
    hint(this.btnPlay, () => (this.s.space_replays
      ? 'Play / pause (Ctrl+Space) · Space: play again from where playback last started'
      : 'Play / pause (Space) · Ctrl+Space: play again from where playback last started'));

    const seek = (t) => this.seek(t);
    const laneMenu = (lane, bar, t, e) => this.laneMenu(lane, bar, t, e);
    const scrub = { onScrubStart: () => this.audio.scrubStart(), onScrubEnd: () => this.audio.scrubEnd() };
    this.ov = new Timeline('overview', { onSeek: seek, onScrub: seek, onLane: (l) => this.chooseLane(l), laneMenu, ...scrub });
    this.zm = new Timeline('zoom', { onSeek: seek, onScrub: seek, onLane: (l) => this.chooseLane(l), laneMenu, ...scrub,
      edit: { begin: (h) => this.dragBegin(h), move: (h, t, shift) => this.dragMove(h, t, shift), end: (h) => this.dragEnd(h),
        menu: (at, e) => this.barMenu(at.i, at.t, e) } });
    this.zm.span = this.s.view_seconds || 8;

    this.viewKey = 'edited';     // which timeline the list shows: Edited (to edit) or another (to look at)
    this.viewBtn = el('button', { class: 'view-btn', onclick: () => this.viewMenu() });
    this.lyr = el('div', { class: 'lyrics' });
    this.lastWidth = 0;
    new ResizeObserver(debounce(() => this.updateHiPeaks(), 200)).observe(this.zm.el);   // sharper or wider: new peaks
    new ResizeObserver(() => {                     // a new width: rescale the bars (not while typing or dragging)
      const w = this.lyr.clientWidth;
      if (Math.abs(w - this.lastWidth) < 2 || this.listDragging || this.lyr.contains(document.activeElement)) return;
      this.lastWidth = w;
      this.renderLyrics();
    }).observe(this.lyr);
    this.lyr.addEventListener('wheel', () => { this.userScrolled = performance.now(); }, { passive: true });
    this.lyrNote = el('div', { class: 'caption hidden' });   // kept for counts in hints and tests, not shown
    this.btnUndo = setIcon(el('button', { class: 'small', onclick: () => this.undo(), hint: 'Undo your last edit (Ctrl+Z)' }), 'undo', 'Undo');
    this.btnRedo = setIcon(el('button', { class: 'small', onclick: () => this.redo(), hint: 'Redo (Ctrl+Y or Ctrl+Shift+Z)' }), 'redo', 'Redo');
    this.btnReset = setIcon(el('button', { class: 'small', onclick: () => this.resetEdits(),
      hint: 'Back to this version as it was, without your edits (the other versions keep theirs)' }), 'reset', 'Revert to Original');
    const lower = el('div', { class: 'lower' },
      el('div', { class: 'row' }, this.viewBtn, el('span', { class: 'grow' }), this.btnUndo, this.btnRedo, this.btnReset),
      this.lyrNote, this.lyr);

    const right = el('div', { class: 'right' },
      el('div', { class: 'card head' }, el('div', { class: 'row' }, el('div', { class: 'grow' }, this.title, this.sub)), transport, this.cardBar),
      el('div', { class: 'card tl' }, this.ov.el, this.zm.el),
      el('div', { class: 'card grow-card' }, lower));
    // the handle between the songs and the rest: drag to resize (remembered), double-click for the usual width
    const LEFT_W = 330;
    const fit = (w) => Math.round(Math.max(220, Math.min(w, (this.el.clientWidth || window.innerWidth) - 612)));
    if (a.settings._ui.split > 0) left.style.width = a.settings._ui.split + 'px';
    const splitter = el('div', { class: 'splitter', hint: 'Drag to resize the song list · double-click: the usual width' });
    splitter.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const x0 = e.clientX, w0 = left.getBoundingClientRect().width;
      document.body.classList.add('col-resizing');
      splitter.classList.add('on');
      const move = (ev) => { left.style.width = fit(w0 + ev.clientX - x0) + 'px'; };
      const up = () => {
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        document.body.classList.remove('col-resizing');
        splitter.classList.remove('on');
        a.saveUi('split', Math.round(left.getBoundingClientRect().width));
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    });
    splitter.addEventListener('dblclick', () => { left.style.width = LEFT_W + 'px'; a.saveUi('split', 0); });
    this.left = left;
    this.el = el('section', { id: 'edit', class: 'page hidden' }, left, splitter, right);
  }

  setRows(rows) { this.list.setRows(rows); }

  settingsChanged(changed) {
    if ('view_seconds' in changed) { this.zm.span = changed.view_seconds; this.renderLyrics(); this.updateHiPeaks(); }
    if ('show_heard' in changed || 'src_embedded' in changed || 'heard_min_confidence' in changed) this.relane();
    if ('alt_lyrics' in changed) this.markCount();
    if ('heard_timing' in changed || 'heard_gaps' in changed || 'heard_source' in changed || 'heard_model' in changed) this.refreshHeard();
    if ('playback_volume' in changed && document.activeElement !== this.vol) {
      this.vol.value = changed.playback_volume; this.volLbl.textContent = changed.playback_volume + '%'; this.audio.setVolume(changed.playback_volume);
    }
  }

  // ---------------------------------------------------------------- loading a song
  /** Open a song (resumeAt: where to put the needle once it's loaded, when reopening where you left off). */
  async load(id, { resumeAt = 0 } = {}) {
    const tok = ++this.loadToken;
    this.playingCopy = false;
    this.jobs.clear();
    this.job('load', undefined);
    this.resumeAt = resumeAt;
    this.app.showTab('edit');
    this.audio.unload();
    this.lastStop = null;
    this.peaks = null;
    this.buffers = { mix: null, vocals: null };
    this.vocalPeaks = null;
    this.hiKey = null;
    this.zm.setModel({ hiPeaks: null });
    this.useVocals = false;
    this.markSource();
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
    this.sub.textContent = t.album || '';
    hint(this.title, () => `${t.path}\n${formatBadge(t)}` + (this.playingCopy ? `\nPlayed from a copy (${this.s.decode_rate / 1000} kHz, ${this.s.decode_bits}-bit)` : ''));
    this.audio.duration = t.duration;
    const saved = open.edits || {};
    this.hist = new History(saved.edits);
    this.choice = open.candidates.some((c) => c.key === saved.choice) ? saved.choice : defaultChoice(open.candidates);
    this.viewKey = 'edited';
    for (const b of [this.btnUndo, this.btnRedo, this.btnReset]) b.classList.remove('hidden');
    this.rebuildDoc();
    this.relane();
    this.heardNote.textContent = open.heard && open.heard.status === 'ready' ? `${open.heard.words.length} words` : '';
    this.vocalsNote.textContent = '';
    const nOnline = open.candidates.filter((c) => !['embedded', 'folder'].includes(c.source)).length;
    this.onlineNote.textContent = nOnline ? `${nOnline} found before` : '';
    this.btnFind.disabled = false;
    this.btnAuto.disabled = false;
    this.btnAutoSave.disabled = !!this.autoBusy;
    if (!this.autoBusy) this.autoNote.textContent = '';
    this.saveNote.textContent = '';
    this.markSave();
    this.markSource();
    this.updateHeardButton();
    this.alignIfNeeded();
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
      this.copyNote = '';
      this.playingCopy = true;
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
      this.buffers.mix = this.audio.buffer;
      this.hiKey = null;
      this.btnPlay.disabled = false;
      if (this.resumeAt > 0 && this.resumeAt < this.audio.duration) this.audio.seek(this.resumeAt);
      this.resumeAt = 0;
      this.audioNote.textContent = this.copyNote;
      this.relane();
      this.updateHiPeaks();
      this.job('load', null);
      this.job('copy', null);
    } catch (e) {
      if (tok !== this.loadToken) return;
      this.audioNote.textContent = 'Can\'t play this file: ' + (e.message || e);
      this.job('load', null);
      this.job('copy', null);
    }
  }

  // ---------------------------------------------------------------- Mix / Vocals
  markSource(busy = null) {
    this.btnMix.classList.toggle('on', !this.useVocals);
    this.btnVoc.classList.toggle('on', this.useVocals);
    const v = this.open && this.open.vocals;
    const sw = !!v && !this.vocalsBusy;
    this.srcCtl.classList.toggle('hidden', !sw);
    this.vocalsNote.classList.toggle('hidden', sw);
    // the Isolate Vocals button
    this.btnIso.disabled = !this.open || (!!v && !this.vocalsBusy);
    if (this.vocalsBusy) setIcon(this.btnIso, 'stop', 'Stop isolating');
    else setIcon(this.btnIso, v ? 'check' : 'mic', v ? 'Vocals isolated' : 'Isolate Vocals');
    if (busy !== null) this.vocalsNote.textContent = `Vocals ${Math.round(busy * 100)}%`;
  }

  async setSource(vocals) {
    if (!this.open || !this.audio.ready) return;
    if (!vocals) {
      if (this.useVocals && this.buffers.mix) { this.audio.use(this.buffers.mix); this.useVocals = false; this.waveChanged(); }
      this.markSource();
      return;
    }
    if (this.useVocals || !this.open.vocals) return;
    const id = this.open.track.id;
    try {
      if (!this.buffers.vocals) {
        const buf = await this.audio.decode(await window.api.readAudio(this.open.vocals));
        if (!this.open || this.open.track.id !== id) return;
        this.buffers.vocals = buf;
        this.vocalPeaks = bufferPeaks(buf, 100);
      }
      this.audio.use(this.buffers.vocals);
      this.useVocals = true;
      this.waveChanged();
    } catch (e) {
      this.app.error('Couldn\'t play the vocals: ' + (e.message || e));
    } finally {
      this.markSource();
    }
  }

  /** Isolate Vocals: separate them from the music (once per song); Vocals can then play them. */
  async isolate() {
    if (!this.open) return;
    if (this.vocalsBusy) { window.api.call('heard.stop'); return; }
    if (this.open.vocals) return;
    const id = this.open.track.id;
    this.vocalsBusy = id;
    this.job('vocals', 0, VOCALS_COLOR);
    this.vocalsNote.textContent = 'Starting';
    this.markSource(0);
    try {
      const path = await window.api.call('vocals.make', { id });
      if (!this.open || this.open.track.id !== id) return;
      this.open.vocals = path;
      this.vocalsNote.textContent = '';
    } catch (e) {
      if (this.open && this.open.track.id === id) this.vocalsNote.textContent = e.message === 'Stopped.' ? 'Stopped' : 'Failed (Activity)';
      if (e.message !== 'Stopped.') this.app.error('Couldn\'t isolate the vocals: ' + (e.message || e));
    } finally {
      this.vocalsBusy = null;
      this.job('vocals', null);
      this.markSource();
    }
  }

  markCount() {
    this.btnCount.replaceChildren(el('span', { text: String(this.s.alt_lyrics ?? 5) }), icon('chevron', 12, 'dd'));
  }

  countMenu(e) {
    const r = this.btnCount.getBoundingClientRect();
    const cur = this.s.alt_lyrics ?? 5;
    menu([{ label: 'Versions to keep', disabled: true },
      ...COUNTS.map((n) => ({ label: String(n), checked: n === cur, action: () => this.app.setSetting('alt_lyrics', n) }))],
    r.left, r.bottom + 2);
    e.stopPropagation();
  }

  /** Look for synced lyrics online: the best matches replace the versions found online before. */
  async findOnline() {
    if (!this.open) return;
    if (this.onlineBusy) { window.api.call('online.stop'); return; }
    const id = this.open.track.id;
    this.onlineBusy = id;
    this.markMatch();
    setIcon(this.btnFind, 'stop', 'Stop looking');
    this.onlineNote.textContent = 'Searching';
    this.job('online', 0, LANE_COLORS.online[0]);
    try {
      const res = await window.api.call('online.find', { id, limit: this.s.alt_lyrics ?? 5 });
      if (!this.open || this.open.track.id !== id) return;
      const keep = this.open.candidates.filter((c) => ['embedded', 'folder'].includes(c.source));
      this.open.candidates = [...keep, ...res.candidates];
      if (!this.open.candidates.some((c) => c.key === this.choice)) {
        this.choice = defaultChoice(this.open.candidates);
        this.rebuildDoc();
      }
      this.onlineNote.textContent = res.candidates.length ? `${res.candidates.length} found` : 'None found';
      this.relane();
    } catch (e) {
      if (this.open && this.open.track.id === id) this.onlineNote.textContent = e.message === 'Stopped.' ? 'Stopped' : 'Failed (Activity)';
      if (e.message !== 'Stopped.') this.app.error('Couldn\'t look for synced lyrics: ' + (e.message || e));
    } finally {
      this.onlineBusy = null;
      this.job('online', null);
      setIcon(this.btnFind, 'globe', 'Find synced lyrics');
      this.markMatch();
    }
  }

  onlineEvent(d) {
    if (!this.open || d.id !== this.open.track.id) return;
    if (this.matchBusy) {                                  // word-syncing
      if (d.progress !== undefined) this.job('wordsync', d.progress, LANE_COLORS.online[0]);
      if (d.text) this.matchNote.textContent = d.text;
      return;
    }
    if (!this.onlineBusy) return;
    if (d.progress !== undefined) this.job('online', d.progress, LANE_COLORS.online[0]);
    if (d.text) this.onlineNote.textContent = d.text;
  }

  vocalsEvent(d) {
    if (!this.open || d.id !== this.open.track.id) return;
    if (d.progress !== undefined && this.vocalsBusy) { this.markSource(d.progress); this.job('vocals', d.progress, VOCALS_COLOR); }
    if (d.state) this.job('vocals', null);
    if (d.text && this.vocalsBusy && d.progress === undefined) this.vocalsNote.textContent = d.text;
  }

  /** Peaks for the close-up at its own resolution (device pixels across its seconds), so it's as sharp as the screen. */
  updateHiPeaks() {
    const buf = this.useVocals ? this.buffers && this.buffers.vocals : this.buffers && this.buffers.mix;
    if (!buf || !this.zm.w) return;
    const need = Math.ceil((this.zm.w * (window.devicePixelRatio || 1)) / Math.max(1, this.zm.span || 8));
    const rate = Math.min(4000, Math.max(100, need));
    const key = `${rate}|${this.useVocals}|${buf.length}`;
    if (key === this.hiKey) return;
    this.hiKey = key;
    this.zm.setModel({ hiPeaks: { rate, vocals: this.useVocals, data: bufferPeaks(buf, rate) } });
  }

  waveChanged() {
    const model = { peaks: this.useVocals ? this.vocalPeaks : this.peaks, vocals: this.useVocals };
    this.ov.setModel(model);
    this.zm.setModel(model);
    this.updateHiPeaks();
  }

  audioProgress(d) {
    if (!this.open || d.id !== this.open.track.id) return;
    if (d.progress >= 1 || d.state === 'ready' || d.state === 'error') { this.job('copy', null); return; }
    this.job('copy', d.progress);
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
    for (const l of this.lanes) l.chosenHere = l.key === this.viewKey;
    const model = { duration: open ? this.duration() : 0, peaks: this.useVocals ? this.vocalPeaks : this.peaks,
      vocals: this.useVocals, lanes: this.lanes, peakRate: 100 };
    this.ov.setModel(model);
    this.zm.setModel(model);
    this.renderViewButton();
    this.renderLyrics();
    this.btnUndo.disabled = !this.hist.canUndo(this.choice || '');
    this.btnRedo.disabled = !this.hist.canRedo(this.choice || '');
    this.btnReset.disabled = this.btnUndo.disabled;
    this.markMatch();
    this.markSave();
  }

  /** Timelines and the list after the document changed (rowOnly: just that row of the list, during drags). */
  changed(rowOnly = null) {
    this.lanes = buildLanes(this.open, this.s, this.choice, toLines(this.doc));
    for (const l of this.lanes) l.chosenHere = l.key === this.viewKey;
    this.ov.setModel({ lanes: this.lanes });
    this.zm.setModel({ lanes: this.lanes });
    if (rowOnly !== null) this.renderRow(rowOnly); else this.renderLyrics();
    this.markSave();
  }

  choose(key) {
    if (key === this.choice) return;
    this.choice = key;
    this.rebuildDoc();
    this.relane();
    this.saveEdits();
  }

  /** A timeline's name clicked: a found version is used (Edited starts from it, like Select Best Match); the others
   *  are shown in the list (Edited to edit it; the others to look at). */
  chooseLane(l) {
    if (l.group === 'found' && l.cand) { this.useFound(l.cand); return; }
    this.setView(l.key);
  }

  /** Auto sync: each step that isn't done yet, in order; stopping stops the step going on and the rest. */
  async autoSync(save = false) {
    if (!this.open) return;
    if (this.autoBusy) {
      this.autoStop = true;
      if (this.heardBusy || this.vocalsBusy) window.api.call('heard.stop');
      if (this.onlineBusy || this.matchBusy) window.api.call('online.stop');
      return;
    }
    const id = this.open.track.id;
    const here = () => !this.autoStop && this.open && this.open.track.id === id;
    this.autoBusy = id;
    this.autoStop = false;
    this.btnAuto.classList.add('busy');
    this.btnAutoSave.disabled = true;
    this.autoLabel.textContent = 'Stop';
    const step = (t) => { this.autoNote.textContent = t; };
    let result = '';
    try {
      if (this.s.heard_source !== 'mix' && !this.open.vocals) { step('Isolating vocals'); await this.isolate(); }
      if (!here()) return;
      const heard = () => this.open.heard && this.open.heard.status === 'ready';
      if (!heard()) { step('Interpreting'); await this.extract(); }
      if (!here()) return;
      if (!heard()) { result = 'Interpreting failed'; return; }
      if (!this.heardReady()) { result = 'No words heard'; return; }
      if (!bestMatch(this.open.candidates)) { step('Finding lyrics'); await this.findOnline(); }
      if (!here()) return;
      if (!bestMatch(this.open.candidates)) { result = 'Nothing found'; return; }
      step('Word-syncing');
      this.selectBest();
      await this.syncWords();
      if (!here()) return;
      result = this.chosen() && this.chosen().source === 'wordsync' ? 'Synced' : 'Word-sync failed';
      if (save && result === 'Synced') {
        step('Saving');
        result = (await this.saveFile()) ? 'Synced & saved' : 'Saving failed';
      }
    } finally {
      this.autoBusy = null;
      this.btnAuto.classList.remove('busy');
      this.btnAutoSave.disabled = !this.open;
      this.markSave();
      this.autoLabel.textContent = 'Auto sync';
      step(this.autoStop ? 'Stopped' : result);
      this.autoStop = false;
    }
  }

  // ---------------------------------------------------------------- saving Edited (Write lyrics)
  saveWhere() { return this.s.output_mode === 'lrc' ? 'as an .lrc file beside the song' : 'into the song\'s file'; }

  /** What Save writes: Edited as LRC (plain text when the version in use has no timing). */
  savedText() {
    const c = this.chosen();
    if (!c) return '';
    if (!c.synced) return c.lines.map((l) => l.text || '').join('\n').trim();
    return this.doc.length ? toLrc(this.doc) : '';
  }

  /** The version Save writes over: the lyrics in the file, or the .lrc beside it. */
  saveTarget() {
    if (!this.open) return null;
    if (this.s.output_mode === 'lrc') {
      const p = (this.open.track.path || '').split(/[\\/]/).pop();
      const name = p.replace(/\.[^.]*$/, '') + '.lrc';
      return this.open.candidates.find((c) => c.key === 'folder:' + name) || null;
    }
    return this.open.candidates.find((c) => c.source === 'embedded') || null;
  }

  textOf(c) {
    if (!c) return '';
    if (!this.lrcOf) this.lrcOf = new WeakMap();
    if (!this.lrcOf.has(c)) this.lrcOf.set(c, c.synced ? toLrc(docFrom(c, this.duration())) : c.lines.map((l) => l.text || '').join('\n').trim());
    return this.lrcOf.get(c);
  }

  /** The Save button: whether there's anything to save, and whether it's saved already. */
  markSave() {
    if (!this.btnSave) return;
    const text = this.open ? this.savedText() : '';
    const there = !!text && this.textOf(this.saveTarget()) === text;
    this.btnSave.disabled = !text || !!this.saveBusy || !!this.autoBusy;
    this.btnSave.classList.toggle('saved', there);
    if (this.saveBusy) this.saveNote.textContent = 'Saving';
    else if (!text) this.saveNote.textContent = '';
    else this.saveNote.textContent = there ? (this.s.output_mode === 'lrc' ? 'In the .lrc' : 'In the file') : 'Not saved';
  }

  async saveFile() {
    if (!this.open || this.saveBusy) return false;
    const text = this.savedText();
    if (!text) return false;
    const id = this.open.track.id;
    const target = this.saveTarget();
    const fromTarget = !!(target && this.choice === target.key) || (this.chosen() && this.chosen().source === 'embedded' && this.s.output_mode !== 'lrc');
    this.saveBusy = id;
    this.markSave();
    try {
      const r = await window.api.call('lyrics.write', { id, text });
      this.app.upsertRows([r.track]);
      if (!this.open || this.open.track.id !== id) return true;
      this.open.track = r.track;
      this.open.candidates = r.candidates;
      if (fromTarget) {                 // Edited was the lyrics saved over: they now hold the edits, so start afresh
        for (const k of [this.choice, r.key]) if (k) this.hist.reset(k);
        this.choice = null;
        this.choose(r.key);
      } else {
        if (!this.chosen()) this.choice = defaultChoice(r.candidates);
        this.rebuildDoc();
        this.relane();
      }
      return true;
    } catch (e) {
      if (this.open && this.open.track.id === id) this.saveNote.textContent = 'Failed (Activity)';
      this.app.error('Couldn\'t save the lyrics: ' + (e.message || e));
      return false;
    } finally {
      const failed = this.saveNote.textContent.startsWith('Failed');
      this.saveBusy = null;
      if (!failed) this.markSave();
      else this.btnSave.disabled = false;
    }
  }

  heardReady() { const h = this.open && this.open.heard; return !!(h && h.status === 'ready' && h.words && h.words.length); }

  /** The combo button: the found version in use (source and fit, with "Select Best Match" under it), or the ask. */
  markMatch() {
    if (!this.btnMatch) return;
    const cands = this.open ? this.open.candidates : [];
    const found = cands.filter(isFound);
    const c = cands.find((x) => x.key === this.choice);
    const used = isFound(c) ? (c.source === 'wordsync' ? cands.find((x) => x.key === c.base) || c : c) : null;
    if (used) {
      const pct = used.fit !== null && used.fit !== undefined ? ` ${Math.round(used.fit * 100)}%` : '';
      const name = pct ? used.label.replace(/\s+\d+%$/, '') : used.label;
      this.matchMain.textContent = name + pct;
    } else this.matchMain.textContent = 'Select Best Match';
    if (!this.matchBusy) {                       // the right side says whether the version in use is word-synced
      const synced = !!(c && c.source === 'wordsync');
      setIcon(this.btnSync, synced ? 'check' : 'clock', synced ? 'Word-synced' : 'Word-sync');
    }
    this.matchSub.classList.toggle('hidden', !used);
    this.btnMatch.classList.toggle('two', !!used);
    this.btnMatch.disabled = !this.open || !found.length || !!this.matchBusy;
    if (!this.matchBusy) this.btnSync.disabled = !this.open || !this.heardReady() || !!this.onlineBusy;
  }

  useFound(key) {
    this.choose(key);
    this.setView('edited');
    this.markMatch();
  }

  selectBest() {
    const best = this.open && bestMatch(this.open.candidates);
    if (best) this.useFound(best.key);
    return best;
  }

  /** The chosen found version (else the best match; else looked for first), timed word by word from the song. */
  async syncWords() {
    if (!this.open) return;
    if (this.matchBusy) { window.api.call('online.stop'); return; }
    const id = this.open.track.id;
    let c = this.chosen();
    if (!isFound(c)) {
      if (!bestMatch(this.open.candidates)) await this.findOnline();
      if (!this.open || this.open.track.id !== id) return;
      c = this.selectBest();
      if (!c) { this.matchNote.textContent = 'Nothing found to word-sync'; return; }
    }
    const base = c.source === 'wordsync' ? c.base : c.key;
    this.matchBusy = id;
    setIcon(this.btnSync, 'stop', 'Stop');
    this.btnSync.disabled = false;
    this.matchNote.textContent = 'Word-syncing';
    this.job('wordsync', 0, LANE_COLORS.online[0]);
    try {
      const res = await window.api.call('online.wordsync', { id, key: base });
      if (!this.open || this.open.track.id !== id) return;
      this.open.candidates = [...this.open.candidates.filter((x) => x.source !== 'wordsync'), res.candidate];
      this.matchNote.textContent = '';
      this.choice = null;                                   // the new version is a different one, even if it was chosen
      this.useFound(res.candidate.key);
    } catch (e) {
      if (this.open && this.open.track.id === id) this.matchNote.textContent = e.message === 'Stopped.' ? 'Stopped' : 'Failed (Activity)';
      if (e.message !== 'Stopped.') this.app.error('Couldn\'t word-sync: ' + (e.message || e));
    } finally {
      this.matchBusy = null;
      this.job('wordsync', null);
      this.markMatch();
    }
  }

  setView(key) {
    if (!this.lanes.some((l) => l.key === key)) key = 'edited';
    this.viewKey = key;
    this.clearHandleSel();
    for (const l of this.lanes) l.chosenHere = l.key === key;
    this.ov.drawLabels();
    this.zm.drawLabels();
    this.renderViewButton();
    this.renderLyrics();
    const editing = key === 'edited';
    for (const b of [this.btnUndo, this.btnRedo, this.btnReset]) b.classList.toggle('hidden', !editing);
  }

  viewedLane() { return this.lanes.find((l) => l.key === this.viewKey) || this.lanes.find((l) => l.key === 'edited'); }

  renderViewButton() {
    const l = this.viewedLane();
    if (!l) { this.viewBtn.replaceChildren('Edited'); return; }
    this.viewBtn.style.setProperty('--lane', l.color);
    this.viewBtn.replaceChildren(...[icon(l.icon || 'pencil', 16), el('span', { text: l.label }),
      l.key === 'edited' ? null : el('span', { class: 'ro', text: 'view only' }), icon('chevron', 14, 'dd')].filter(Boolean));
    hint(this.viewBtn, l.key === 'edited'
      ? `Edited: your copy of ${this.chosen() ? this.chosen().label : 'a version'}. Click a bar or word to type, drag an edge, right-click to insert or delete.\nClick to show another timeline here (view only).`
      : `${l.label}: view only. Click to show Edited or another timeline.`);
  }

  viewMenu() {
    const r = this.viewBtn.getBoundingClientRect();
    const cands = this.open ? this.open.candidates.filter((c) => c.synced) : [];
    menu([
      ...this.lanes.map((l) => ({ label: l.label + (l.key === 'edited' ? '' : '  (view only)'), checked: l.key === this.viewKey,
        disabled: l.key !== 'edited' && !l.bars.length, action: () => this.setView(l.key) })),
      '-',
      { label: 'Start Edited from', sub: cands.length ? cands.map((c) => ({ label: c.label, checked: c.key === this.choice,
        hint: c.detail + (this.hist.canUndo(c.key) ? '\nHas your edits (kept)' : ''), action: () => { this.choose(c.key); this.setView('edited'); } }))
        : [{ label: 'No synced versions', disabled: true }] },
    ], r.left, r.bottom + 2);
  }

  renderVersionsUnused() {
    const cands = this.open ? this.open.candidates : [];
    this.versions.replaceChildren(...cands.map((c) => el('button', {
      class: 'small' + (c.key === this.choice ? ' on' : ''),
      hint: c.detail + (this.hist.canUndo(c.key) ? '\nHas your edits' : ''), onclick: () => this.choose(c.key) },
    c.key === this.choice ? icon('check') : null, c.label + (c.synced ? '' : ' (plain)'),
    this.hist.canUndo(c.key) ? icon('pencil', 14) : null)),
    ...(this.open && !cands.length ? [el('span', { class: 'caption', text: 'No lyrics in the file or beside it. Online sources come next.' })] : []));
  }

  chosen() { return this.open ? this.open.candidates.find((c) => c.key === this.choice) || null : null; }

  // ---------------------------------------------------------------- interpreting lyrics from audio (Interpreted)
  heardHint() {
    const h = this.open && this.open.heard;
    const base = 'Listen to this song and write down the words sung, each with how sure it is (the Interpreted timeline, ' +
      'brighter the surer). Runs on the CPU, or an NVIDIA GPU when it can (Configuration, Interpreting lyrics).';
    if (!h) return base;
    if (h.status === 'unavailable') return base + '\n\nNot available: ' + h.why;
    if (h.status === 'ready') return base + `\n\nDone before (${h.model}): press to listen again.`;
    return base + `\n\nThe ${this.s.heard_model} model is downloaded the first time.`;
  }

  updateHeardButton() {
    const h = this.open && this.open.heard;
    this.btnHeard.disabled = !this.open || !!(h && h.status === 'unavailable');
    if (this.heardBusy) { setIcon(this.btnHeard, 'stop', 'Stop interpreting'); this.btnHeard.disabled = false; }
    else setIcon(this.btnHeard, 'ear', h && h.status === 'ready' ? 'Interpret again' : 'Interpret Lyrics from audio');
  }

  /** Interpret the song (listen); or, with alignOnly, only align the words heard before to the sung letters. */
  async extract(alignOnly = false) {
    if (!this.open) return;
    if (this.heardBusy) { window.api.call('heard.stop'); return; }
    const id = this.open.track.id;
    const c = this.chosen();
    const hint = c ? c.lines.map((l) => l.text).filter(Boolean).join(' ') : '';
    this.heardBusy = id;
    if (!alignOnly) {
      this.open.heard = { ...(this.open.heard || {}), status: 'partial', words: [] };  // words appear as they're heard
      this.relane();
    }
    this.updateHeardButton();
    this.heardProgress(0, alignOnly ? 'Aligning' : 'Starting');
    try {
      const res = await window.api.call(alignOnly ? 'heard.align' : 'heard.extract', alignOnly ? { id } : { id, hint });
      if (this.open && this.open.track.id === id) {
        this.open.heard = res;
        if (res.vocals_path) { this.open.vocals = res.vocals_path; this.markSource(); }   // interpreting isolated them
        this.heardNote.textContent = `${res.words.length} words`;
        this.relane();
      }
    } catch (e) {
      if (this.open && this.open.track.id === id) {
        this.heardNote.textContent = e.message === 'Stopped.' ? 'Stopped' : 'Failed (Activity)';
        const h = await window.api.call('heard.get', { id }).catch(() => null);   // what was there before
        if (h && this.open && this.open.track.id === id) { this.open.heard = h; this.relane(); }
      }
      if (e.message !== 'Stopped.') this.app.error('Couldn\'t interpret the lyrics: ' + (e.message || String(e)));
    } finally {
      this.heardBusy = null;
      this.job('interpret', null);
      this.updateHeardButton();
    }
  }

  heardProgress(f, text) {
    this.job('interpret', f ?? 0, LANE_COLORS.heard);
    if (text) { this.heardNote.textContent = text; this.heardNote.title = text; }
  }

  /** Progress of something going on (kind: interpret, vocals, copy, load): the bar along the bottom of the song's
   *  card shows the one that moved last. f: 0–1, undefined: going on without a measure, null: finished. */
  job(kind, f, color = null) {
    if (f === null) this.jobs.delete(kind);
    else this.jobs.set(kind, { f, color: color || (this.jobs.get(kind) || {}).color || 'var(--accent)', at: performance.now() });
    let cur = null;
    for (const j of this.jobs.values()) if (!cur || j.at > cur.at) cur = j;
    this.cardBar.classList.toggle('hidden', !cur);
    if (!cur) return;
    const fill = this.cardBar.firstChild;
    fill.style.background = cur.color;
    this.cardBar.classList.toggle('busy', cur.f === undefined);
    fill.style.width = cur.f === undefined ? '' : `${(Math.max(0, Math.min(1, cur.f)) * 100).toFixed(2)}%`;
  }

  heardEvent(d) {
    if (!this.open || d.id !== this.open.track.id || !this.heardBusy) return;
    if ((d.add || d.reset) && this.open.heard) {
      if (d.reset) this.open.heard.words.length = 0;            // listening again (on the CPU)
      else this.open.heard.words.push(...d.add);
      if (!this.relaneSoon) {
        this.relaneSoon = setTimeout(() => { this.relaneSoon = null; this.relane(); }, 300);
      }
    }
    if (d.progress !== undefined) this.heardProgress(d.progress, d.text);
    else if (d.text) this.heardNote.textContent = d.text;
  }

  async refreshHeard() {
    // Word timing changed: the words heard are re-timed (no listening again)
    if (!this.open || this.heardBusy) return;
    const id = this.open.track.id;
    const h = await window.api.call('heard.get', { id }).catch(() => null);
    if (h && this.open && this.open.track.id === id) { this.open.heard = h; this.relane(); this.alignIfNeeded(); }
  }

  /** Words heard before alignment to the sung letters existed (or before choosing it) get aligned, once. */
  alignIfNeeded() {
    const h = this.open && this.open.heard;
    if (h && h.status === 'ready' && h.align_needed && !this.heardBusy && !this.alignTried?.has(this.open.track.id)) {
      (this.alignTried ||= new Set()).add(this.open.track.id);
      this.extract(true);
    }
  }

  /** Right-click anywhere on the timelines: what fits where you clicked, then the controls. */
  laneMenu(lane, bar, t, e) {
    const items = [];
    if (lane && lane.heard && bar) {
      const pct = Math.floor(bar.conf * 100);
      const cur = this.s.heard_min_confidence ?? 50;
      items.push(
        { label: `“${bar.text}”: ${Math.round(bar.conf * 100)}% sure`, disabled: true },
        '-',
        { label: `Include it: Confident from ${pct}%`, disabled: bar.conf * 100 >= cur,
          hint: 'Lower Confident from to this word, so it and every word at least as sure count', action: () => this.app.setSetting('heard_min_confidence', pct) },
        { label: `Leave it out: Confident from ${Math.min(100, pct + 1)}%`, disabled: bar.conf * 100 < cur,
          hint: 'Raise Confident from just above this word, so it and every word less sure are left out', action: () => this.app.setSetting('heard_min_confidence', Math.min(100, pct + 1)) },
        { label: 'Play from this word', action: () => this.seek(bar.start) });
    } else if (lane && lane.cand) {
      items.push({ label: `Show ${lane.label} in the list (view only)`, action: () => this.setView(lane.key) });
      if (lane.cand !== this.choice) items.push({ label: `Start Edited from ${lane.label}`, action: () => { this.choose(lane.cand); this.setView('edited'); } });
      if (bar) items.push({ label: 'Play from this line', action: () => this.seek(bar.start) });
    } else if (t !== null && t !== undefined) {
      items.push({ label: `Play from ${fmtTs(t)}`, action: () => this.seek(t) });
    }
    menu([...items, ...this.controlItems(items.length > 0)], e.clientX, e.clientY);
  }

  /** The Controls section of the timelines' menus. */
  controlItems(separate = true) {
    const swapped = !!this.s.space_replays;
    return [
      ...(separate ? ['-'] : []),
      { label: 'Controls', disabled: true },
      { label: 'Space plays again from where playback last started', checked: swapped,
        hint: swapped ? 'On: Space plays again from where it last started, Ctrl+Space plays and pauses'
          : 'Off: Space plays and pauses, Ctrl+Space plays again from where it last started',
        action: () => this.app.setSetting('space_replays', !swapped) },
    ];
  }

  // ---------------------------------------------------------------- editing
  edit(op, focus = null) {
    if (op.op !== 'times' && op.op !== 'word' && op.op !== 'text') this.handleSel.clear();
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
    this.renderViewButton();
    if (focus) this.focusField(focus);
    this.saveEdits();
  }

  undo() { if (this.hist.undo(this.choice)) { this.handleSel.clear(); this.rebuildDoc(); this.afterEdit(); } }
  redo() { if (this.hist.redoOne(this.choice)) { this.handleSel.clear(); this.rebuildDoc(); this.afterEdit(); } }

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

  dragMove(h, t, shift = false) {
    const base = this.dragDoc;
    const ln = base[h.i];
    if (!ln) return;
    if (shift) {                       // Shift: separate, leaving a gap, and move nothing else
      const sep = separateOp(base, h, t);
      this.dragOp = sep;
      this.doc = sep ? apply(base, sep, this.duration()) : base;
      this.changed();
      return;
    }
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
      { label: 'Merge with the previous bar', disabled: i === 0, action: () => this.edit({ op: 'mergeBars', i: i - 1 }),
        hint: 'One bar; each part keeps its timing (as words)' },
      { label: 'Merge with the next bar', disabled: !this.doc[i + 1], action: () => this.edit({ op: 'mergeBars', i }),
        hint: 'One bar; each part keeps its timing (as words)' },
      '-',
      { label: 'Play from this bar', action: () => this.seek(ln.start) },
      ...this.controlItems(),
    ], e.clientX, e.clientY);
  }

  // ---------------------------------------------------------------- the Edited list: every bar scaled to fit
  listWidth() {
    const w = this.lyr.clientWidth;
    return (w > 100 ? w : 700) - 20 - 64 - 2 * (16 + 6) - 10;   // row padding, timestamp, lead-in/out marks, room
  }

  renderLyrics() {
    this.lyrIdx = -2;
    this.lyrWord = null;
    this.listDoc = this.doc;
    if (this.viewKey !== 'edited' && this.open) { this.renderView(); return; }
    this.listEditable = true;
    const c = this.chosen();
    if (!c) { this.lyrNote.textContent = ''; this.lyr.replaceChildren(); this.rows = []; return; }
    if (!c.synced) {
      this.lyrNote.textContent = 'Plain lyrics (no timing): choose a synced version to edit timing.';
      this.rows = [];
      this.lyr.replaceChildren(...c.lines.map((ln) => el('div', { class: 'ln plain', text: ln.text || ' ' })));
      return;
    }
    // the close-up's scale (its seconds across the list's width), so bars look as long as there; a line longer
    // than the list is squeezed to fit it (and marked with its real length)
    this.listW = this.listWidth();
    this.listPps = this.listW / Math.max(1, this.s.view_seconds || 8);
    this.rowPps = [];
    const n = this.doc.filter((l) => l.text).length;
    const capped = this.doc.some((l) => rowLayout(l).segs.some((sg) => sg.capped));
    this.lyrNote.textContent = `${n} bars` + (this.doc.some((l) => l.words.length) ? ', some word by word' : '') +
      (capped ? ` · parts longer than ${CAP} s are drawn ${CAP} s long` : '') +
      (this.doc.some((l) => rowLayout(l).total * this.listPps > this.listW) ? ' · lines longer than the list are squeezed to fit' : '') +
      (this.hist.canUndo(this.choice) ? ` · ${this.hist.list(this.choice).length} edit(s)` : '');
    this.selKeys = this.selRange().keys;
    this.rows = this.doc.map((_, i) => this.makeRow(i));
    this.lyr.replaceChildren(...this.rows);
  }

  /** Another timeline in the list: the same bars, to look at (its own lines; the words interpreted as phrases). */
  renderView() {
    this.listEditable = false;
    const l = this.viewedLane();
    const dur = this.duration();
    let doc;
    if (l.heard) {
      doc = phrases((this.open.heard && this.open.heard.words) || [], dur);
    } else {
      const c = this.open.candidates.find((x) => x.key === l.cand);
      if (!c) { this.lyr.replaceChildren(); this.rows = []; return; }
      if (!c.synced) {
        this.lyrNote.textContent = 'Plain lyrics (no timing)';
        this.rows = [];
        this.lyr.replaceChildren(...c.lines.map((ln) => el('div', { class: 'ln plain', text: ln.text || ' ' })));
        return;
      }
      doc = docFrom(c, dur);
    }
    this.listDoc = doc;
    this.listW = this.listWidth();
    this.listPps = this.listW / Math.max(1, this.s.view_seconds || 8);
    this.lyrNote.textContent = `${doc.filter((x) => x.text).length} ${l.heard ? 'phrases' : 'bars'} · view only`;
    this.rowPps = [];
    this.rows = doc.map((ln, i) => {
      const lay = rowLayout(ln);
      const k = lay.total * this.listPps > this.listW ? this.listW / (lay.total * this.listPps) : 1;
      const pps = this.listPps * k;
      this.rowPps[i] = pps;
      const bar = el('div', { class: 'bar ro' + (ln.text ? '' : ' gap'), style: { width: Math.max(16, lay.total * pps) + 'px', '--lane': l.color } },
        ...lay.segs.map((sg) => el('span', { class: 'seg' + (sg.j >= 0 ? ' word' : ''), 'data-j': sg.j,
          style: { left: sg.x * pps + 'px', width: Math.max(6, sg.len * pps - 1) + 'px' }, text: sg.text,
          hint: () => (sg.j >= 0 ? `“${sg.text || '…'}”  ·  ${sg.dur.toFixed(2)} s\n` : '') + `“${ln.text || 'gap'}”  ·  ${(ln.end - ln.start).toFixed(2)} s` })),
        ...lay.segs.filter((sg) => sg.j >= 1).map((sg) => el('div', { class: 'divide', style: { left: sg.x * pps + 'px' } })));
      bar.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        menu([{ label: 'Play from here', action: () => this.seek(ln.start) },
          ...(l.cand ? [{ label: `Start Edited from ${l.label}`, action: () => { this.choose(l.cand); this.setView('edited'); } }] : []),
          { label: 'Show Edited', action: () => this.setView('edited') }, ...this.controlItems()], e.clientX, e.clientY);
      });
      const ts = el('span', { class: 'ts', text: fmtTs(ln.start), hint: 'Play from here' });
      ts.addEventListener('click', () => this.seek(ln.start));
      const row = el('div', { class: 'ln' }, ts, el('span', { class: 'lead' }), bar, el('span', { class: 'lead' }));
      row.dataset.i = i;
      return row;
    });
    this.lyr.replaceChildren(...this.rows);
  }

  renderRow(i) {
    if (!this.listEditable) return;
    if (!this.rows || !this.rows[i] || !this.doc[i]) return;
    const r = this.makeRow(i);
    this.rows[i].replaceWith(r);
    this.rows[i] = r;
    this.lyrIdx = -2;
    this.lyrWord = null;
  }

  makeRow(i) {
    const ln = this.doc[i];
    const lay = rowLayout(ln);
    const base = this.listPps || 50;
    const squeeze = lay.total * base > this.listW ? this.listW / (lay.total * base) : 1;
    const pps = base * squeeze;
    this.rowPps[i] = pps;
    const bar = el('div', { class: 'bar' + (ln.text ? '' : ' gap') + (squeeze < 1 ? ' squeezed' : ''),
      style: { width: Math.max(16, lay.total * pps) + 'px' } });
    if (squeeze < 1) {
      bar.append(el('span', { class: 'cap squeeze', style: { left: lay.total * pps - 2 + 'px' },
        title: `This line lasts ${(ln.end - ln.start).toFixed(1)} s: drawn ${Math.round(squeeze * 100)}% as long, to fit` },
      icon('long', 12), `${(ln.end - ln.start).toFixed(1)} s`));
    }
    for (const sg of lay.segs) {
      const inp = el('input', { type: 'text', class: 'seg' + (sg.j >= 0 ? ' word' : '') + (sg.capped ? ' capped' : ''), spellcheck: 'false',
        placeholder: sg.j >= 0 ? '…' : '',
        style: { left: sg.x * pps + 'px', width: Math.max(6, sg.len * pps - 1) + 'px' } });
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
      inp.addEventListener('mousedown', (e) => this.segDown(e, inp));
      hint(inp, () => (sg.j >= 0 ? `“${sg.text || '…'}”  ·  ${sg.dur.toFixed(2)} s\n` : '') +
        `“${ln.text || 'gap'}”  ·  ${(ln.end - ln.start).toFixed(2)} s` + (sg.capped ? `\n(drawn ${CAP} s long)` : ''));
      bar.append(inp);
      if (sg.capped) bar.append(el('span', { class: 'cap', style: { left: (sg.x + sg.len) * pps - 2 + 'px' } }, icon('long', 12), `${sg.dur.toFixed(1)} s`));
    }
    // handles: the bar's start, each word's start (its length against the one before), the bar's end (the next bar's start)
    const handle = (x, hit, tip) => {
      const key = hit.kind === 'start' ? `s:${hit.i}` : `w:${hit.i}:${hit.j}`;
      const hd = el('div', { class: 'handle' + (hit.kind === 'start' && hit.i === i ? ' start' : '') + (hit.i !== i ? ' end' : ''),
        style: { left: x - 4 + 'px' }, hint: tip + '\nShift+drag: leave a gap instead · Ctrl+click: select (with others: everything between) · ' +
          'drag a selection to move it, Ctrl+drag to stretch it · right-click: separate or merge' });
      hd.dataset.key = key;
      hd.addEventListener('mousedown', (e) => this.listDragStart(e, hit, key));
      hd.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); this.handleMenu(hit, i, e); });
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
    row.addEventListener('mousedown', (e) => { if (!e.target.closest('.seg, .handle, .ts')) this.bandStart(e, null); });
    this.paintRow(row);
    return row;
  }

  /** Right-click on an edge or a divide: separate there, or merge across it. */
  handleMenu(hit, row, e) {
    const items = [];
    if (hit.kind === 'word') {
      const w = this.doc[hit.i].words[hit.j];
      items.push({ label: 'Separate into a new bar here', hint: `“${w.text || '…'}” and what follows become a bar of their own`,
        action: () => this.edit({ op: 'insertBar', after: hit.i, t: w.t }) });
    } else if (hit.i === row) {
      items.push({ label: 'Merge with the previous bar', disabled: row === 0, action: () => this.edit({ op: 'mergeBars', i: row - 1 }) });
    } else {
      items.push({ label: 'Merge with the next bar', action: () => this.edit({ op: 'mergeBars', i: row }) });
    }
    menu([...items, ...this.controlItems()], e.clientX, e.clientY);
  }

  /** The time at x pixels into a row's bar (inside a part drawn shorter than it lasts: its first CAP seconds). */
  listTime(ln, lay, x) {
    const sec = x / (this.rowPps[this.doc.indexOf(ln)] || this.listPps || 50);
    for (const sg of lay.segs) if (sec < sg.x + sg.len) return sg.a + Math.max(0, sec - sg.x);
    return ln.end - 0.01;
  }

  // ---------------------------------------------------------------- selecting edges and divides in the list
  clearHandleSel() {
    if (!this.handleSel.size) return;
    this.handleSel.clear();
    this.paintSelection();
  }

  selRange() {
    const hs = handles(this.doc);
    const r = selectionRange(hs, this.handleSel);
    return { hs, r, keys: r ? new Set(hs.slice(r[0], r[1] + 1).map((h) => h.key)) : new Set() };
  }

  paintSelection() {
    this.selKeys = this.selRange().keys;
    for (const row of this.rows || []) this.paintRow(row);
  }

  paintRow(row) {
    // selected edges and divides, and the parts between two of them
    const keys = this.selKeys || new Set();
    for (const hd of row.querySelectorAll('.handle')) hd.classList.toggle('sel', keys.has(hd.dataset.key));
    const i = Number(row.dataset.i);
    const ln = this.doc[i];
    if (!ln) return;
    for (const inp of row.querySelectorAll('input.seg')) {
      const j = Number(inp.dataset.j);
      const a = j > 0 ? `w:${i}:${j}` : `s:${i}`;
      const b = j >= 0 && j + 1 < ln.words.length ? `w:${i}:${j + 1}` : `s:${i + 1}`;
      inp.classList.toggle('in-sel', keys.has(a) && keys.has(b));
    }
  }

  listDragStart(e, hit, key) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const ctrl = e.ctrlKey || e.metaKey;
    const x0 = e.clientX;
    const pps = this.rowPps[hit.i] || this.listPps || 50;
    const inSel = this.selRange().keys.has(key) && this.selRange().keys.size > 1;
    let mode = null;                               // single (push), range (move together), scale (Ctrl: stretch)
    let base = null, hs = null, lo = 0, hi = 0, grab = 0, t0 = 0;
    const begin = () => {
      base = this.doc;
      if (ctrl && this.handleSel.size) {           // stretch from the selected edge furthest from this one
        hs = handles(base);
        const keys = new Set([...this.handleSel, key]);
        [lo, hi] = selectionRange(hs, keys);
        grab = hs.findIndex((h) => h.key === key);
        mode = 'scale';
      } else if (inSel) {
        hs = handles(base);
        [lo, hi] = selectionRange(hs, this.handleSel);
        grab = hs.findIndex((h) => h.key === key);
        mode = 'range';
      } else {
        this.clearHandleSel();
        mode = 'single';
        this.dragBegin(hit);
      }
      t0 = hit.kind === 'start' ? base[hit.i].start : base[hit.i].words[hit.j].t;
      this.listDragging = true;
      document.body.classList.add('col-resizing');
    };
    const move = (ev) => {
      if (!mode) { if (Math.abs(ev.clientX - x0) < 3) return; begin(); }
      const t = Math.max(0, t0 + (ev.clientX - x0) / pps);
      if (mode === 'single') { this.dragMove(hit, t, ev.shiftKey); return; }
      const times = rangeTimes(base, hs, lo, hi, grab, t, mode === 'scale', this.duration());
      this.dragOp = timesOp(base, hs, lo, times);
      this.doc = apply(base, this.dragOp, this.duration());
      this.changed();
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      if (!mode) {                                 // a click: Ctrl toggles this one in the selection
        if (ctrl) {
          if (this.handleSel.has(key)) this.handleSel.delete(key); else this.handleSel.add(key);
          this.paintSelection();
        } else this.clearHandleSel();
        return;
      }
      document.body.classList.remove('col-resizing');
      this.listDragging = false;
      if (mode === 'single') { this.dragEnd(hit); return; }
      const op = this.dragOp;
      this.dragOp = null;
      if (op) { this.hist.push(this.choice, op); this.afterEdit(); }
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  segDown(e, inp) {
    // on a word or bar: a click types in it; a drag draws a box that selects the edges and divides it crosses
    if (e.button !== 0 || document.activeElement === inp) return;
    e.preventDefault();
    this.bandStart(e, inp);
  }

  bandStart(e, inp) {
    if (e.button !== 0) return;
    const box = this.lyr;
    const r0 = box.getBoundingClientRect();
    const sx = e.clientX - r0.left, sy = e.clientY - r0.top + box.scrollTop;
    const ctrl = e.ctrlKey || e.metaKey;
    let band = null;
    const move = (ev) => {
      const x = ev.clientX - r0.left, y = ev.clientY - r0.top + box.scrollTop;
      if (!band) {
        if (Math.hypot(x - sx, y - sy) < 4) return;
        band = el('div', { class: 'band' });
        box.append(band);
        this.listDragging = true;
      }
      Object.assign(band.style, { left: Math.min(x, sx) + 'px', top: Math.min(y, sy) + 'px',
        width: Math.abs(x - sx) + 'px', height: Math.abs(y - sy) + 'px' });
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      if (!band) {                                 // a click
        if (!ctrl) this.clearHandleSel();
        if (inp) { inp.focus(); inp.select(); }
        return;
      }
      const b = band.getBoundingClientRect();
      band.remove();
      this.listDragging = false;
      if (!ctrl) this.handleSel.clear();
      for (const hd of box.querySelectorAll('.handle')) {
        const h = hd.getBoundingClientRect();                 // a mark the box touches (its middle, across)
        const cx = h.left + h.width / 2;
        if (cx >= b.left && cx <= b.right && h.bottom >= b.top && h.top <= b.bottom) this.handleSel.add(hd.dataset.key);
      }
      this.paintSelection();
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
    if (this.open && this.audio.ready) return this.app.saveUi('last_pos', Math.round(this.audio.position() * 100) / 100);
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
  seek(t) {
    this.audio.seek(t);
    if (this.audio.scrubbing) {                       // held on the waveform: a snatch of sound where the mouse is
      const now = performance.now();
      if (now - (this.lastGrain || 0) > 45) { this.lastGrain = now; this.audio.grain(this.audio.offset); }
    }
  }
  nudge(d) { this.audio.seek(this.audio.position() + d); }
  toLastStop() { if (this.lastStop !== null) this.audio.seek(this.lastStop); }

  ctrlKey(e) {
    if (e.key === ' ') { if (this.s.space_replays) this.toggle(); else this.replayFromStart(); return true; }
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) { this.undo(); return true; }
    if (k === 'y' || (k === 'z' && e.shiftKey)) { this.redo(); return true; }
    return false;
  }

  key(e) {
    if (e.key === ' ') { if (this.s.space_replays) this.replayFromStart(); else this.toggle(); return true; }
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
    const doc = this.listDoc || this.doc;
    const i = doc && doc.length ? lineAt(doc, pos) : -1;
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
    const j = i >= 0 && doc[i] ? wordAt(doc[i], pos) : -1;
    const key = i < 0 ? null : `${i}:${j}`;
    if (key !== this.lyrWord) {
      for (const old of this.lyr.querySelectorAll('.playing')) { old.classList.remove('playing'); old.style.background = ''; old.style.color = ''; }
      const row = i >= 0 ? this.rows[i] : null;
      this.playingEl = row ? (j >= 0 ? row.querySelector(`.seg[data-j="${j}"]`) : row.querySelector('.bar')) : null;
      if (this.playingEl) this.playingEl.classList.add('playing');
      this.lyrWord = key;
    }
    if (this.playingEl && i >= 0) {          // just started: a flash, easing out over the word's (or line's) length
      const ln = doc[i];
      const a = j >= 0 ? ln.words[j].t : ln.start, b = j >= 0 && j + 1 < ln.words.length ? ln.words[j + 1].t : ln.end;
      const f = this.audio.playing ? flash(pos, a, b) : 0;
      const lane = this.viewedLane();
      // the timeline's colour, lighter while it flashes (in OKLCH)
      const k = Math.round(f * 1.3 * 100) / 100;
      this.playingEl.style.background = f > 0.005 && lane ? lighten(lane.color, k) : '';
      // readable while it flashes: the brighter the bar, the darker the words (in OKLCH); never bold
      this.playingEl.style.color = f > 0.005 ? mix('oklch(16% 0.04 260)', 'oklch(6% 0.02 260)', Math.min(1, f * 2.2)) : '';
    }
    // the needle on the playing bar, where in the bar it is (as the bar is drawn)
    const bar = i >= 0 && doc[i] && this.rows && this.rows[i] ? this.rows[i].querySelector('.bar') : null;
    if (bar && pos < doc[i].end + 0.05) {
      if (this.listNeedle.parentNode !== bar) bar.append(this.listNeedle);
      this.listNeedle.style.transform = `translateX(${rowX(doc[i], pos) * ((this.rowPps && this.rowPps[i]) || this.listPps || 50)}px)`;
    } else if (this.listNeedle.parentNode) this.listNeedle.remove();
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

/** Interpreted words as phrases for the list: a new phrase after a pause of 0.7 s or more, or every 10 words. */
