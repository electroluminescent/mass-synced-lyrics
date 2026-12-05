// The Find page, in four parts: Add music · Configuration · Songs · Activity.
// Finding lyrics online comes next; for now Find takes music in and lists what lyrics each song already has.

import { el } from './ui.js';
import { icon, setIcon } from './icons.js';
import { ConfigPanel } from './config.js';
import { SongList } from './songlist.js';

const AUDIO_FILTER = [{ name: 'Music', extensions: ['mp3', 'flac', 'm4a', 'mp4', 'aac', 'ogg', 'oga', 'opus', 'wav', 'aiff', 'aif',
  'wma', 'wv', 'ape', 'mpc', 'dsf', 'dff'] }, { name: 'All files', extensions: ['*'] }];

export class FindPage {
  constructor(app) {
    this.app = app;
    this.config = new ConfigPanel(app);
    this.build();
  }

  build() {
    const a = this.app;
    // ---- Add music
    this.pathIn = el('input', { type: 'text', placeholder: 'Paste a folder or file path, then Enter',
      onkeydown: (e) => { if (e.key === 'Enter' && this.pathIn.value.trim()) { a.openNew([this.pathIn.value.trim()]); this.pathIn.value = ''; } } });
    this.progress = el('div', { class: 'ingest hidden' },
      this.progText = el('div', { class: 'caption' }), this.progBar = el('progress'),
      el('button', { class: 'small', text: 'Stop', onclick: () => window.api.call('ingest.stop') }));
    const drop = el('div', { class: 'dropzone' },
      icon('drop', 28), el('div', { class: 'big', text: 'Drop music here' }));
    drop.title = 'A file or a folder (with its subfolders) starts a new song list, and its first song opens in Edit. ' +
      'To add songs to the list you have, drop them on Edit.';
    const add = el('section', { class: 'card q-add' },
      el('h2', { text: 'Open music' }),
      drop,
      el('div', { class: 'row' },
        setIcon(el('button', { class: 'accent', hint: 'A new song list from a folder (and its subfolders)', onclick: async () => {
          const p = await window.api.pickFolder('Open a folder of music', a.settings._ui.last_folder);
          if (p) { a.saveUi('last_folder', p); a.openNew([p]); }
        } }), 'folder', 'Open folder…'),
        setIcon(el('button', { hint: 'A new song list from these files', onclick: async () => {
          const ps = await window.api.pickFiles('Open music files', AUDIO_FILTER, true);
          if (ps.length) a.openNew(ps);
        } }), 'files', 'Open files…'),
        this.pathIn),
      this.progress);

    // ---- Songs
    this.list = new SongList({ columns: ['title', 'artist', 'album', 'format', 'length', 'lyrics'],
      view: a.settings._ui.list_view, onView: (v) => a.setListView(v),
      empty: 'Add or drop music to list it here. Double-click a song to open it in Edit.',
      onOpen: (r) => a.edit.load(r.id), onRemove: (rows) => a.removeRows(rows), onReveal: (r) => window.api.showItem(r.path) });
    this.count = el('span', { class: 'caption' });
    const songs = el('section', { class: 'card q-songs' },
      el('div', { class: 'row' }, el('h2', { text: 'Songs' }), this.count, el('span', { class: 'grow' }), this.list.bar,
        el('input', { type: 'search', placeholder: 'Search', oninput: (e) => this.list.setFilter(e.target.value) }),
        el('button', { text: 'Open in Edit', onclick: () => { const s = this.list.selected()[0] || this.list.shown[0]; if (s) a.edit.load(s.id); } }),
        el('button', { text: 'Clear list', onclick: () => a.clearRows() })),
      this.list.el);

    // ---- Activity
    this.log = el('div', { class: 'log' });
    const activity = el('section', { class: 'card q-log' }, el('h2', { text: 'Activity' }), this.log);

    // ---- Configuration
    const cfg = el('section', { class: 'card q-config' },
      el('h2', { text: 'Configuration' }),
      this.config.el);

    this.el = el('section', { id: 'find', class: 'page' },
      el('div', { class: 'col-l' }, add, songs),
      el('div', { class: 'col-r' }, cfg, activity));
  }

  setRows(rows) {
    this.list.setRows(rows);
    const synced = rows.filter((r) => r.lyrics && r.lyrics.synced).length;
    this.count.textContent = rows.length ? `${rows.length} song${rows.length !== 1 ? 's' : ''} · ${synced} with synced lyrics` : '';
  }

  ingestState(d) {
    const running = d.state === 'running';
    this.progress.classList.toggle('hidden', !running);
    if (running) {
      this.progText.textContent = `Reading ${d.read} of ${d.found} found…` + (d.current ? `  ${d.current}` : '');
      if (d.found) { this.progBar.max = d.found; this.progBar.value = d.read; } else this.progBar.removeAttribute('value');
    }
  }

  addLog(lines) {
    for (const ln of lines) this.log.append(el('div', { text: ln }));
    while (this.log.children.length > 500) this.log.firstChild.remove();
    this.log.scrollTop = this.log.scrollHeight;
  }
}
