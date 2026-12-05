// The list of songs (virtual: only the rows on screen exist), used on Find (full) and in Edit (compact).

import { el, fmtClock, menu } from './ui.js';
import { filterRows, lyricsBadge } from './model.js';

const ROW = 28;

const COLUMNS = {
  title: { label: 'Title', w: '2fr', get: (r) => r.title },
  artist: { label: 'Artist', w: '1.3fr', get: (r) => r.artist },
  album: { label: 'Album', w: '1.3fr', get: (r) => r.album },
  format: { label: 'Format', w: '64px', get: (r) => r.format },
  length: { label: 'Length', w: '58px', get: (r) => (r.duration ? fmtClock(r.duration) : ''), cls: 'num' },
  lyrics: { label: 'Lyrics', w: '120px', get: (r) => lyricsBadge(r.lyrics), cls: 'lyr',
    tip: (r) => (r.lyrics && r.lyrics.synced ? 'Has synced lyrics' : 'No synced lyrics found yet') },
  song: { label: 'Song', w: '1fr', get: (r) => r.title + (r.artist ? ` — ${r.artist}` : '') },
};

export class SongList {
  constructor({ columns, onOpen, onRemove, onReveal, empty }) {
    this.cols = columns.map((k) => ({ key: k, ...COLUMNS[k] }));
    this.onOpen = onOpen;
    this.onRemove = onRemove;
    this.onReveal = onReveal;
    this.rows = [];
    this.shown = [];
    this.q = '';
    this.sel = new Set();
    this.anchor = null;
    this.viewing = null;
    const tpl = this.cols.map((c) => c.w).join(' ');
    this.head = el('div', { class: 'sl-head', style: { gridTemplateColumns: tpl } }, ...this.cols.map((c) => el('div', { text: c.label })));
    this.inner = el('div', { class: 'sl-inner' });
    this.body = el('div', { class: 'sl-body', tabindex: 0 }, this.inner);
    this.emptyEl = el('div', { class: 'sl-empty', text: empty || 'No songs yet.' });
    this.el = el('div', { class: 'songlist' }, this.head, this.body, this.emptyEl);
    this.tpl = tpl;
    this.body.addEventListener('scroll', () => this.render());
    this.body.addEventListener('keydown', (e) => this.key(e));
    new ResizeObserver(() => this.render()).observe(this.body);
  }

  setRows(rows) { this.rows = rows; this.refilter(); }

  setFilter(q) { this.q = q; this.refilter(); }

  refilter() {
    this.shown = filterRows(this.rows, this.q);
    this.inner.style.height = this.shown.length * ROW + 'px';
    this.emptyEl.classList.toggle('hidden', this.shown.length > 0);
    this.render();
  }

  setViewing(id) { this.viewing = id; this.render(); this.scrollTo(id); }

  scrollTo(id) {
    const i = this.shown.findIndex((r) => r.id === id);
    if (i < 0) return;
    const top = i * ROW, b = this.body;
    if (top < b.scrollTop) b.scrollTop = top;
    else if (top + ROW > b.scrollTop + b.clientHeight) b.scrollTop = top + ROW - b.clientHeight;
  }

  render() {
    const b = this.body;
    const first = Math.max(0, Math.floor(b.scrollTop / ROW) - 4);
    const last = Math.min(this.shown.length, Math.ceil((b.scrollTop + b.clientHeight) / ROW) + 4);
    const frag = [];
    for (let i = first; i < last; i++) {
      const r = this.shown[i];
      const tr = el('div', { class: 'sl-row' + (this.sel.has(r.id) ? ' sel' : '') + (r.id === this.viewing ? ' viewing' : '') +
        (r.lyrics && r.lyrics.synced ? ' has-synced' : '') + (r.error ? ' err' : ''),
      style: { top: i * ROW + 'px', gridTemplateColumns: this.tpl }, title: r.path },
      ...this.cols.map((c) => el('div', { class: c.cls || '', text: c.get(r) || '' })));
      tr.addEventListener('mousedown', (e) => this.click(e, r, i));
      tr.addEventListener('dblclick', () => this.onOpen(r));
      tr.addEventListener('contextmenu', (e) => this.context(e, r));
      frag.push(tr);
    }
    this.inner.replaceChildren(...frag);
  }

  click(e, r, i) {
    if (e.button === 2 && this.sel.has(r.id)) return;
    if (e.shiftKey && this.anchor !== null) {
      const a = this.shown.findIndex((x) => x.id === this.anchor);
      const [lo, hi] = a < i ? [a, i] : [i, a];
      if (!e.ctrlKey) this.sel.clear();
      for (let k = lo; k <= hi; k++) this.sel.add(this.shown[k].id);
    } else if (e.ctrlKey || e.metaKey) {
      if (this.sel.has(r.id)) this.sel.delete(r.id); else this.sel.add(r.id);
      this.anchor = r.id;
    } else {
      this.sel = new Set([r.id]);
      this.anchor = r.id;
    }
    this.render();
  }

  selected() { return this.shown.filter((r) => this.sel.has(r.id)); }

  context(e, r) {
    e.preventDefault();
    const rows = this.sel.has(r.id) ? this.selected() : [r];
    const n = rows.length;
    menu([
      { label: 'Open in Edit', action: () => this.onOpen(r) },
      { label: 'Show in folder', action: () => this.onReveal(r) },
      '-',
      { label: n > 1 ? `Remove ${n} songs from the list` : 'Remove from the list', action: () => this.onRemove(rows),
        hint: 'Only from this list: the files stay where they are.' },
    ], e.clientX, e.clientY);
  }

  key(e) {
    const i = this.shown.findIndex((x) => x.id === this.anchor);
    if (e.key === 'Enter' && i >= 0) { this.onOpen(this.shown[i]); e.preventDefault(); }
    if (e.key === 'Delete' && this.sel.size) { this.onRemove(this.selected()); e.preventDefault(); }
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && this.shown.length) {
      const j = Math.max(0, Math.min(this.shown.length - 1, (i < 0 ? -1 : i) + (e.key === 'ArrowDown' ? 1 : -1)));
      this.sel = new Set([this.shown[j].id]);
      this.anchor = this.shown[j].id;
      this.scrollTo(this.anchor);
      this.render();
      e.preventDefault();
    }
  }

  /** The song after (dir 1) or before (dir -1) the one in Edit. */
  neighbour(id, dir) {
    const i = this.shown.findIndex((r) => r.id === id);
    const j = i + dir;
    return j >= 0 && j < this.shown.length ? this.shown[j] : null;
  }
}
