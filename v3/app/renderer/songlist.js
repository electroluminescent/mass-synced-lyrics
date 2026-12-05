// The list of songs (virtual: only the rows on screen exist), used on Find (full) and in Edit (compact).
// Grouped two ways, switched above the list: Artist ▸ Album ▸ Song (tags) or Folders (on disk).

import { el, fmtClock, menu } from './ui.js';
import { buildTree, filterRows, flattenTree, lyricsBadge, songsOf } from './model.js';
import { icon } from './icons.js';

const ROW = 28;
const INDENT = 16;

function lyricsCell(r) {
  // the lyrics a song has, as icons: in the file (a clock when synced), and lyric files beside it
  const l = r.lyrics || {};
  const out = [];
  if (l.embedded) out.push(el('span', { class: 'lyr-i' }, icon(l.embedded === 'synced' ? 'clock' : 'file', 14), 'file'));
  if (l.folder) out.push(el('span', { class: 'lyr-i' }, icon('files', 14), String(l.folder)));
  if (!out.length) out.push('—');
  return out;
}

const COLUMNS = {
  title: { label: 'Title', w: '2fr', get: (r) => r.title },
  artist: { label: 'Artist', w: '1.3fr', get: (r) => r.artist },
  album: { label: 'Album', w: '1.3fr', get: (r) => r.album },
  format: { label: 'Format', w: '64px', get: (r) => r.format },
  length: { label: 'Length', w: '58px', get: (r) => (r.duration ? fmtClock(r.duration) : ''), cls: 'num' },
  lyrics: { label: 'Lyrics', w: '96px', get: (r) => lyricsBadge(r.lyrics), cls: 'lyr', node: lyricsCell },
  song: { label: 'Song', w: '1fr', get: (r) => r.title + (r.artist ? ` — ${r.artist}` : '') },
};

export const VIEWS = [['artist', 'Artist · Album', 'disc'], ['folder', 'Folders', 'folder']];

export class SongList {
  constructor({ columns, onOpen, onRemove, onReveal, onView, view, empty }) {
    this.cols = columns.map((k) => ({ key: k, ...COLUMNS[k] }));
    this.onOpen = onOpen;
    this.onRemove = onRemove;
    this.onReveal = onReveal;
    this.onView = onView || (() => {});
    this.view = view === 'folder' ? 'folder' : 'artist';
    this.collapsed = { artist: new Set(), folder: new Set() };
    this.rows = [];
    this.shown = [];          // the songs, in the list's order (whether their group is open or not)
    this.items = [];          // what's drawn: groups and the songs of open groups
    this.q = '';
    this.sel = new Set();
    this.anchor = null;
    this.viewing = null;
    const tpl = this.cols.map((c) => c.w).join(' ');
    this.viewBtns = VIEWS.map(([v, label, ic]) => {
      const b = el('button', { class: 'small seg-btn', hint: v === 'folder' ? 'Group by the folders on disk' : 'Group by artist, then album (from the tags)',
        onclick: () => this.setView(v, true) }, icon(ic, 14), label);
      b.dataset.view = v;
      return b;
    });
    this.bar = el('div', { class: 'sl-views' }, ...this.viewBtns);
    this.head = el('div', { class: 'sl-head', style: { gridTemplateColumns: tpl } }, ...this.cols.map((c) => el('div', { text: c.label })));
    this.inner = el('div', { class: 'sl-inner' });
    this.body = el('div', { class: 'sl-body', tabindex: 0 }, this.inner);
    this.emptyEl = el('div', { class: 'sl-empty', text: empty || 'No songs yet.' });
    this.el = el('div', { class: 'songlist' }, this.head, this.body, this.emptyEl);
    this.tpl = tpl;
    this.body.addEventListener('scroll', () => this.render());
    this.body.addEventListener('keydown', (e) => this.key(e));
    new ResizeObserver(() => this.render()).observe(this.body);
    this.markView();
  }

  setRows(rows) { this.rows = rows; this.refilter(); }

  setFilter(q) { this.q = q; this.refilter(); }

  setView(v, byUser = false) {
    v = v === 'folder' ? 'folder' : 'artist';
    if (v === this.view) return;
    this.view = v;
    this.markView();
    this.refilter();
    if (this.viewing) this.scrollTo(this.viewing);
    if (byUser) this.onView(v);
  }

  markView() { for (const b of this.viewBtns) b.classList.toggle('on', b.dataset.view === this.view); }

  refilter() {
    const rows = filterRows(this.rows, this.q);
    this.tree = buildTree(rows, this.view);
    this.shown = songsOf(this.tree);
    this.reflatten();
  }

  reflatten() {
    this.items = flattenTree(this.tree, this.collapsed[this.view]);
    this.inner.style.height = this.items.length * ROW + 'px';
    this.emptyEl.classList.toggle('hidden', this.shown.length > 0);
    this.render();
  }

  toggle(node) {
    const c = this.collapsed[this.view];
    if (c.has(node.key)) c.delete(node.key); else c.add(node.key);
    this.reflatten();
  }

  setViewing(id) { this.viewing = id; this.reveal(id); this.render(); this.scrollTo(id); }

  /** Open the groups a song is in, so it can be seen. */
  reveal(id) {
    const c = this.collapsed[this.view];
    let changed = false;
    const walk = (node, path) => {
      for (const ch of node.children) {
        if (ch.kind === 'song') { if (ch.row.id === id) { for (const k of path) if (c.delete(k)) changed = true; return true; } }
        else if (walk(ch, [...path, ch.key])) return true;
      }
      return false;
    };
    if (this.tree) walk(this.tree, []);
    if (changed) this.reflatten();
  }

  scrollTo(id) {
    const i = this.items.findIndex((it) => it.kind === 'song' && it.row.id === id);
    if (i < 0) return;
    const top = i * ROW, b = this.body;
    if (top < b.scrollTop) b.scrollTop = top;
    else if (top + ROW > b.scrollTop + b.clientHeight) b.scrollTop = top + ROW - b.clientHeight;
  }

  render() {
    const b = this.body;
    const first = Math.max(0, Math.floor(b.scrollTop / ROW) - 4);
    const last = Math.min(this.items.length, Math.ceil((b.scrollTop + b.clientHeight) / ROW) + 4);
    const frag = [];
    for (let i = first; i < last; i++) {
      const it = this.items[i];
      frag.push(it.kind === 'group' ? this.groupRow(it, i) : this.songRow(it, i));
    }
    this.inner.replaceChildren(...frag);
  }

  groupRow(it, i) {
    const n = it.node;
    const tr = el('div', { class: 'sl-row group' + (it.depth === 0 ? ' top' : ''), style: { top: i * ROW + 'px' }, title: n.folder || n.label },
      el('div', { class: 'grp', style: { paddingLeft: 6 + it.depth * INDENT + 'px' } },
        el('span', { class: 'tw' + (it.open ? ' open' : '') }, icon('chevron', 14)),
        this.view === 'folder' ? icon('folder', 14) : null,
        el('span', { class: 'gl', text: n.label }), el('span', { class: 'gc', text: String(n.count) })));
    tr.addEventListener('mousedown', (e) => { if (e.button === 0) this.toggle(n); });
    tr.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const songs = songsOf(n);
      menu([
        { label: it.open ? 'Collapse' : 'Expand', action: () => this.toggle(n) },
        ...(n.folder ? [{ label: 'Open folder', action: () => window.api.openPath(n.folder) }] : []),
        '-',
        { label: `Remove ${songs.length} song${songs.length !== 1 ? 's' : ''} from the list`, action: () => this.onRemove(songs),
          hint: 'Only from this list: the files stay where they are.' },
      ], e.clientX, e.clientY);
    });
    return tr;
  }

  songRow(it, i) {
    const r = it.row;
    const tr = el('div', { class: 'sl-row' + (this.sel.has(r.id) ? ' sel' : '') + (r.id === this.viewing ? ' viewing' : '') +
      (r.lyrics && r.lyrics.synced ? ' has-synced' : '') + (r.error ? ' err' : ''),
    style: { top: i * ROW + 'px', gridTemplateColumns: this.tpl }, title: r.path },
    ...this.cols.map((c, k) => {
      const pad = k === 0 ? { paddingLeft: 8 + it.depth * INDENT + 'px' } : undefined;
      return c.node ? el('div', { class: c.cls || '', style: pad }, ...c.node(r))
        : el('div', { class: c.cls || '', text: c.get(r) || '', style: pad });
    }));
    tr.addEventListener('mousedown', (e) => this.click(e, r));
    tr.addEventListener('dblclick', () => this.onOpen(r));
    tr.addEventListener('contextmenu', (e) => this.context(e, r));
    return tr;
  }

  click(e, r) {
    if (e.button === 2 && this.sel.has(r.id)) return;
    const i = this.shown.findIndex((x) => x.id === r.id);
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
      this.reveal(this.anchor);
      this.scrollTo(this.anchor);
      this.render();
      e.preventDefault();
    }
  }

  /** The song after (dir 1) or before (dir -1) the one in Edit, in the list's order. */
  neighbour(id, dir) {
    const i = this.shown.findIndex((r) => r.id === id);
    const j = i + dir;
    return j >= 0 && j < this.shown.length ? this.shown[j] : null;
  }
}
