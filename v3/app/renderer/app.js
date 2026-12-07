// The window: header, the Find and Edit pages, drag and drop, keys, and the engine's events.

import { $, confirmBox, errorBox, modalIsOpen } from './ui.js';
import { mergeRows } from './model.js';
import { icon } from './icons.js';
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
    $('#header .v3').title = `Version ${r.version}`;
    $('main').append(this.find.el, this.edit.el);
    this.find.config.build(r.schema, this.settings);
    for (const b of document.querySelectorAll('#tabs button')) b.addEventListener('click', () => this.showTab(b.dataset.tab));
    this.setRows(r.rows);
    this.showTab('find');
    this.resume(r);
    api.on((name, data) => this.event(name, data));
    api.onExit((info) => errorBox('The engine stopped.\n\n' + (info.log || '').slice(-1500)));
    window.__closing = () => Promise.resolve(this.edit.rememberPosition()).then(() => true, () => true);
    this.dragDrop();
    document.addEventListener('keydown', (e) => this.keydown(e));
    $('#theme').checked = this.settings.theme === 'dark';
    $('#theme').addEventListener('change', (e) => this.setSetting('theme', e.target.checked ? 'dark' : 'light'));
  }

  async resume(r) {
    // open where you left off: the song list (kept by the engine) and the song you were editing
    if (!r.restored) return;
    if (this.settings.session_restore === 'ask' &&
        !(await confirmBox(`Reopen the ${r.restored} song${r.restored !== 1 ? 's' : ''} you had open last time?`, { ok: 'Reopen', cancel: 'Start empty' }))) {
      await this.clearRows();
      return;
    }
    const ui = this.settings._ui || {};
    const last = this.rows.find((x) => x.id === ui.last_track);
    if (last) this.edit.load(last.id, { resumeAt: Number(ui.last_pos) || 0 });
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
    else if (name === 'heard') this.edit.heardEvent(d);
    else if (name === 'vocals') this.edit.vocalsEvent(d);
    else if (name === 'online') this.edit.onlineEvent(d);
    else if (name === 'activity') this.activity(d.text || '');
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

  /** replace: new music opened on Find starts a new list; otherwise (dropped on Edit) it's added to the list. */
  async ingest(paths, { open = false, replace = false } = {}) {
    if (!paths.length) return;
    this.openAfterIngest = !!open;
    if (replace) this.setRows([]);
    await api.call('ingest', { paths, open: !!open, replace: !!replace });
  }

  /** Music opened on Find: a new list, and (unless turned off) its first song opens in Edit. */
  openNew(paths) {
    const open = this.settings.open_on_drop !== false;
    if (open) this.showTab('edit');
    return this.ingest(paths, { open, replace: true });
  }

  // ---------------------------------------------------------------- settings
  async setSetting(key, value) {
    try { await api.call('settings.set', { key, value }); } catch (e) { this.error(e.message); }
  }

  /** Artist · Album or Folders: the same for both lists, kept for next time. */
  setListView(v) {
    this.find.list.setView(v);
    this.edit.list.setView(v);
    this.saveUi('list_view', v);
  }

  saveUi(key, value) { this.settings._ui[key] = value; return api.call('settings.set', { key, value }).catch(() => {}); }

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
    over.querySelector('.box').prepend(icon('drop', 36));
    let depth = 0;
    const files = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
    document.addEventListener('dragenter', (e) => {
      if (!files(e)) return;
      depth++;
      over.querySelector('.what').textContent = this.tab === 'edit' ? 'Drop to add to the song list'
        : 'Drop to open as a new song list' + (this.settings.open_on_drop !== false ? ' (first song in Edit)' : '');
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
      if (this.tab === 'edit') this.ingest(paths, { open: false, replace: false });   // more songs in the list
      else this.openNew(paths);                                                         // new music: a new list
    });
  }

  error(msg) { errorBox(msg); }
}

const app = new App();
window.app = app;           // for tests and the devtools console
app.init().catch((e) => errorBox('Couldn\'t start: ' + (e.message || e)));
