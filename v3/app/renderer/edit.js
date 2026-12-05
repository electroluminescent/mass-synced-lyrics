// The Edit page: one song at a time. Its versions of the lyrics as timelines under the waveform, played
// along; the chosen version (Edited) in the lyrics pane. Editing the timing comes next: the timelines and
// the data they show are the groundwork for it.

import { AudioPlayer, bufferPeaks } from './audio.js';
import { el, fmtClock, fmtTs, hint } from './ui.js';
import { buildLanes, defaultChoice, formatBadge, lineAt } from './model.js';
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
    this.zm = new Timeline('zoom', { onSeek: seek, onScrub: seek, onLane: (l) => this.chooseLane(l) });
    this.zm.span = this.s.view_seconds || 8;

    this.versions = el('div', { class: 'versions' });
    this.lyr = el('div', { class: 'lyrics' });
    this.lyrNote = el('div', { class: 'caption' });
    const lower = el('div', { class: 'lower' },
      el('div', { class: 'row' }, el('h2', { text: 'Edited' }), el('span', { class: 'caption', text: 'shows the version chosen here — editing comes next' })),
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
    this.choice = defaultChoice(open.candidates);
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

  // ---------------------------------------------------------------- versions
  relane() {
    const open = this.open;
    this.lanes = buildLanes(open, this.s, this.choice);
    for (const l of this.lanes) l.chosenHere = l.cand && l.cand === this.choice;
    const model = { duration: open ? (this.audio.duration || open.track.duration) : 0, peaks: this.peaks, lanes: this.lanes, peakRate: 100 };
    this.ov.setModel(model);
    this.zm.setModel(model);
    this.renderVersions();
    this.renderLyrics();
  }

  chooseLane(l) {
    if (l.cand) { this.choice = l.cand; this.relane(); }
  }

  renderVersions() {
    const cands = this.open ? this.open.candidates : [];
    this.versions.replaceChildren(...cands.map((c) => el('button', {
      class: 'small' + (c.key === this.choice ? ' on' : ''), text: (c.key === this.choice ? '✓ ' : '') + c.label + (c.synced ? '' : ' (plain)'),
      hint: c.detail, onclick: () => { this.choice = c.key; this.relane(); } })),
    ...(this.open && !cands.length ? [el('span', { class: 'caption', text: 'No lyrics in the file or beside it. Online sources come next.' })] : []));
  }

  chosen() { return this.open ? this.open.candidates.find((c) => c.key === this.choice) || null : null; }

  renderLyrics() {
    const c = this.chosen();
    this.lyrLines = c ? c.lines : [];
    this.lyrIdx = -2;
    this.lyrNote.textContent = c ? (c.synced ? `${c.lines.filter((l) => l.text).length} lines` + (c.words ? ', timed to the word' : '') : 'Plain lyrics (no timing)') : '';
    this.lyr.replaceChildren(...this.lyrLines.map((ln, i) => {
      const row = el('div', { class: 'ln' + (ln.text ? '' : ' gap') },
        el('span', { class: 'ts', text: ln.start === null ? '' : fmtTs(ln.start) }), el('span', { text: ln.text || '·' }));
      if (ln.start !== null) row.addEventListener('click', () => this.seek(ln.start));
      row.dataset.i = i;
      return row;
    }));
  }

  // ---------------------------------------------------------------- playing
  toggle() { if (this.audio.ready) this.audio.toggle(); }
  seek(t) { this.audio.seek(t); }
  nudge(d) { this.audio.seek(this.audio.position() + d); }
  toLastStop() { if (this.lastStop !== null) this.audio.seek(this.lastStop); }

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
    const i = this.chosen() && this.chosen().synced ? lineAt(this.lyrLines, pos) : -1;
    if (i !== this.lyrIdx) {
      const old = this.lyr.querySelector('.ln.now');
      if (old) old.classList.remove('now');
      const cur = this.lyr.children[i];
      if (cur) {
        cur.classList.add('now');
        const box = this.lyr;
        box.scrollTo({ top: cur.offsetTop - box.clientHeight / 2 + cur.offsetHeight / 2, behavior: 'smooth' });
      }
      this.lyrIdx = i;
    }
  }
}
