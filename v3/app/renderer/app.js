// The window: header, the Find and Edit pages, drag and drop, keys, and the engine's events.

import { $, errorBox, modalIsOpen } from './ui.js';
import { mergeRows } from './model.js';
import { FindPage } from './find.js';
import { EditPage } from './edit.js';

const api = window.api;

class App {
  constructor() {
    this.settings = { _ui: {} };
    this.rows = [];
    this.openAfterIngest = false;
  }

  async init() {
    const r = await api.call('app.init');
    this.version = r.version;
    this.settings = r.settings;
    this.schema = r.schema;
    this.applyTheme(this.settings.theme);
    this.find = new FindPage(this);
    this.edit = new EditPage(this);
    $('#subtitle').textContent = `Add a file or folder, then play its lyrics along in Edit · v${r.version}`;
    $('main').append(this.find.el, this.edit.el);
    this.find.config.build(r.schema, this.settings);
    for (const b of document.querySelectorAll('#tabs button')) b.addEventListener('click', () => this.showTab(b.dataset.tab));
    this.setRows(r.rows);
    this.showTab('find');
    api.on((name, data) => this.event(name, data));
    api.onExit((info) => errorBox('The engine stopped.\n\n' + (info.log || '').slice(-1500)));
    this.dragDrop();
    document.addEventListener('keydown', (e) => this.keydown(e));
    $('#theme').checked = this.settings.theme === 'dark';
    $('#theme').addEventListener('change', (e) => this.setSetting('theme', e.target.checked ? 'dark' : 'light'));
  }

  // ---------------------------------------------------------------- engine events
  event(name, d) {
    if (name === 'rows') {
      this.upsertRows(d.add || []);
      if (this.openAfterIngest && d.add && d.add.length) {        // dropped: open the first song as soon as it's read
        this.openAfterIngest = false;
        this.edit.load(d.add[0].id);
      }
    } else if (name === 'ingest') {
      this.find.ingestState(d);
      this.activity(d.state === 'running' ? `Adding music: ${d.read} of ${d.found}` : '');
      if (d.state !== 'running') this.openAfterIngest = false;
    } else if (name === 'log') this.find.addLog(d.lines || []);
    else if (name === 'settings') this.settingsChanged(d);
    else if (name === 'audio') this.edit.audioProgress(d);
  }

  activity(text) { $('#activity').textContent = text; }

  // ---------------------------------------------------------------- songs
  setRows(rows) { this.rows = rows; this.find.setRows(rows); this.edit.setRows(rows); }
  upsertRows(add) { this.setRows(mergeRows(this.rows, add)); }

  async removeRows(rows) {
    const ids = rows.map((r) => r.id);
    await api.call('library.remove', { ids });
    this.setRows(this.rows.filter((r) => !ids.includes(r.id)));
  }

  async clearRows() {
    await api.call('library.clear');
    this.setRows([]);
  }

  async ingest(paths, open) {
    if (!paths.length) return;
    this.openAfterIngest = !!open;
    await api.call('ingest', { paths, open: !!open });
  }

  // ---------------------------------------------------------------- settings
  async setSetting(key, value) {
    try { await api.call('settings.set', { key, value }); } catch (e) { this.error(e.message); }
  }

  saveUi(key, value) { this.settings._ui[key] = value; api.call('settings.set', { key, value }).catch(() => {}); }

  settingsChanged(changed) {
    for (const [k, v] of Object.entries(changed)) {
      if (k in (this.settings._ui || {})) this.settings._ui[k] = v; else this.settings[k] = v;
    }
    if ('theme' in changed) this.applyTheme(changed.theme);
    this.find.config.update(changed);
    this.edit.settingsChanged(changed);
  }

  applyTheme(mode) {
    document.documentElement.dataset.theme = mode === 'dark' ? 'dark' : 'light';
    api.setTheme(mode);
    const t = $('#theme');
    if (t) t.checked = mode === 'dark';
  }

  // ---------------------------------------------------------------- pages, keys, drag and drop
  showTab(tab) {
    for (const b of document.querySelectorAll('#tabs button')) b.classList.toggle('sel', b.dataset.tab === tab);
    this.find.el.classList.toggle('hidden', tab !== 'find');
    this.edit.el.classList.toggle('hidden', tab !== 'edit');
    this.tab = tab;
  }

  keydown(e) {
    if (e.key === 'F12') { api.devtools(); return; }
    if (modalIsOpen()) return;
    const t = e.target;
    const typing = (t instanceof HTMLInputElement && !['checkbox', 'radio', 'range', 'button'].includes(t.type)) ||
      t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement;
    if (typing) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      if (this.tab === 'edit' && this.edit.ctrlKey(e)) e.preventDefault();
      return;
    }
    if (e.altKey) return;
    if (t.closest && t.closest('.sl-body') && ['ArrowUp', 'ArrowDown', 'Enter', 'Delete'].includes(e.key)) return;
    if (this.tab === 'edit' && this.edit.key(e)) e.preventDefault();
  }

  dragDrop() {
    const over = $('#drop');
    let depth = 0;
    const files = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    document.addEventListener('dragenter', (e) => {
      if (!files(e)) return;
      depth++;
      over.querySelector('.what').textContent = this.settings.open_on_drop !== false ? 'Drop to open in Edit' : 'Drop to add to the list';
      over.classList.remove('hidden');
    });
    document.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) over.classList.add('hidden'); });
    document.addEventListener('dragover', (e) => { if (files(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
    document.addEventListener('drop', (e) => {
      e.preventDefault();
      depth = 0;
      over.classList.add('hidden');
      const paths = [...(e.dataTransfer.files || [])].map((f) => api.pathForFile(f)).filter(Boolean);
      if (!paths.length) return;
      const open = this.settings.open_on_drop !== false;
      if (open) this.showTab('edit');
      this.ingest(paths, open);
    });
  }

  error(msg) { errorBox(msg); }
}

const app = new App();
window.app = app;           // for tests and the devtools console
app.init().catch((e) => errorBox('Couldn\'t start: ' + (e.message || e)));
