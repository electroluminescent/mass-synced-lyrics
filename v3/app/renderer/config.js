// The Configuration panel (Find page): every setting, grouped by what it's for, with its description and
// whether it's connected yet. Drawn from the engine's schema (engine/msl/settings.py).

import { el } from './ui.js';

const STEP_LABEL = { add: 'Add', find: 'Find', align: 'Align', edit: 'Edit', write: 'Write', app: 'App' };

export class ConfigPanel {
  constructor(app) {
    this.app = app;
    this.inputs = new Map();     // key → { row, set(value) }
    this.q = '';
    this.onlyLive = false;
    this.el = el('div', { class: 'config' });
  }

  build(schema, values) {
    this.schema = schema;
    const live = schema.settings.filter((s) => s.status === 'live').length;
    const head = el('div', { class: 'cfg-head' },
      el('input', { type: 'search', placeholder: 'Search settings', oninput: (e) => { this.q = e.target.value; this.filter(); } }),
      el('label', { class: 'check' }, el('input', { type: 'checkbox', onchange: (e) => { this.onlyLive = e.target.checked; this.filter(); } }),
        'Connected only'),
      el('span', { class: 'legend' },
        el('span', { class: 'dot live' }), `Connected (${live})`,
        el('span', { class: 'dot planned' }), `Not connected yet (${schema.settings.length - live})`));
    const body = el('div', { class: 'cfg-body' });
    for (const g of schema.groups) {
      const items = schema.settings.filter((s) => s.group === g.key);
      if (!items.length) continue;
      const nLive = items.filter((s) => s.status === 'live').length;
      const card = el('section', { class: 'cfg-group' + (nLive === 0 ? ' planned' : nLive === items.length ? ' live' : ' mixed') },
        el('div', { class: 'cfg-gh' },
          el('span', { class: 'step', text: STEP_LABEL[g.step] || g.step }),
          el('h3', { text: g.title }),
          el('span', { class: 'cfg-count', text: nLive === items.length ? 'connected' : nLive ? `${nLive} of ${items.length} connected` : 'not connected yet' })),
        el('div', { class: 'cfg-purpose', text: g.purpose }));
      for (const s of items) card.append(this.row(s, values[s.key]));
      body.append(card);
    }
    this.el.replaceChildren(head, body);
  }

  row(s, value) {
    const ctl = control(s, value, (v) => this.app.setSetting(s.key, v));
    const row = el('div', { class: `cfg-row ${s.status}`, 'data-key': s.key },
      el('span', { class: `dot ${s.status}`, hint: s.status === 'live' ? 'Connected: used now' : 'Not connected yet: kept for when this step is built' }),
      el('div', { class: 'cfg-main' },
        el('div', { class: 'cfg-top' }, el('span', { class: 'cfg-label', text: s.label }), ctl.el),
        el('div', { class: 'cfg-desc', text: s.description })));
    row._text = `${s.label} ${s.description} ${s.key}`.toLowerCase();
    this.inputs.set(s.key, { row, set: ctl.set });
    return row;
  }

  update(values) {
    for (const [k, v] of Object.entries(values)) {
      const i = this.inputs.get(k);
      if (i) i.set(v);
    }
  }

  filter() {
    const words = this.q.toLowerCase().split(/\s+/).filter(Boolean);
    for (const { row } of this.inputs.values()) {
      const ok = (!this.onlyLive || row.classList.contains('live')) && words.every((w) => row._text.includes(w));
      row.classList.toggle('hidden', !ok);
    }
    for (const g of this.el.querySelectorAll('.cfg-group')) {
      g.classList.toggle('hidden', !g.querySelector('.cfg-row:not(.hidden)'));
    }
  }
}

function control(s, value, change) {
  if (s.type === 'bool') {
    const inp = el('input', { type: 'checkbox', onchange: () => change(inp.checked) });
    inp.checked = !!value;
    return { el: el('label', { class: 'switch' }, inp), set: (v) => { inp.checked = !!v; } };
  }
  if (s.type === 'int' || s.type === 'float') {
    const inp = el('input', { type: 'number', min: s.min ?? undefined, max: s.max ?? undefined, step: s.step ?? (s.type === 'int' ? 1 : 0.1),
      onchange: () => change(Number(inp.value)) });
    inp.value = value;
    return { el: el('span', { class: 'num' }, inp, s.unit ? el('span', { class: 'muted', text: s.unit }) : null),
      set: (v) => { if (document.activeElement !== inp) inp.value = v; } };
  }
  if (s.type === 'choice') {
    const sel = el('select', { onchange: () => { const c = s.choices[sel.selectedIndex]; change(c ? c[0] : sel.value); } },
      ...s.choices.map(([v, label]) => el('option', { value: String(v), text: label })));
    const set = (v) => { const i = s.choices.findIndex((c) => String(c[0]) === String(v)); if (i >= 0) sel.selectedIndex = i; };
    set(value);
    return { el: sel, set };
  }
  if (s.type === 'multi') {
    const boxes = s.choices.map(([v, label]) => {
      const inp = el('input', { type: 'checkbox', onchange: () => change(boxes.filter((b) => b.inp.checked).map((b) => b.v)) });
      return { v, inp, el: el('label', { class: 'chip' }, inp, label) };
    });
    const set = (vals) => { for (const b of boxes) b.inp.checked = (vals || []).includes(b.v); };
    set(value);
    return { el: el('div', { class: 'chips' }, ...boxes.map((b) => b.el)), set };
  }
  const inp = el('input', { type: s.type === 'secret' ? 'password' : 'text', placeholder: s.type === 'path' ? '(default)' : '',
    onchange: () => change(inp.value) });
  inp.value = value ?? '';
  const wrap = el('span', { class: 'txt' }, inp);
  if (s.type === 'path') {
    wrap.append(el('button', { class: 'small', text: 'Browse…', onclick: async () => {
      const p = s.key.endsWith('_dir') ? await window.api.pickFolder(s.label, inp.value) : (await window.api.pickFiles(s.label, [], false))[0];
      if (p) { inp.value = p; change(p); }
    } }));
  }
  return { el: wrap, set: (v) => { if (document.activeElement !== inp) inp.value = v ?? ''; } };
}
