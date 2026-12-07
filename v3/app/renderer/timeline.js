// A waveform with timelines under it, drawn on a canvas. Two of these on the Edit page:
//   overview  the whole song;            click or drag to jump
//   zoom      a few seconds around the needle (fixed in the middle); drag to scrub
// Each timeline (lane) is a row of bars, one per lyric line, with marks where words start.

import { fmtClock, showTip, hideTip } from './ui.js';
import { barAt, heardAlpha, tickStep } from './model.js';
import { iconSrc } from './icons.js';
import { lighten, mixed } from './color.js';

const ICON_IMG = new Map();      // icons drawn on the label canvas, by name and colour

const BG = 'oklch(23.9% 0.010 268.3)', WAVE = 'oklch(48.8% 0.024 264.3)', WAVE_PLAYED = 'oklch(66.2% 0.025 264.4)', PLAYHEAD = 'oklch(67.3% 0.215 25.0)', LAST_STOP = 'oklch(77.3% 0.136 235.1)';
const WAVE_VOC = 'oklch(51.7% 0.104 297.3)', WAVE_VOC_PLAYED = 'oklch(69.7% 0.107 297.4)';   // the vocals alone
const LABEL_W = 144;                                  // the timelines' names (room for the Found bracket)
const FOUND = 'oklch(72.0% 0.060 330.0)';           // the Found bracket: the found versions' first hue, quieter
const RULER = 'oklch(70.4% 0.016 260.7)', GRID = 'oklch(100.0% 0.000 0.0 / 0.06)', TEXT = 'oklch(17.6% 0.014 258.4)', LABEL = 'oklch(85.0% 0.012 259.8)';

const GEO = {
  overview: { wave: 54, lane: 13, gap: 1, ruler: 16, font: 10 },
  zoom: { wave: 96, lane: 24, gap: 1, ruler: 18, font: 12 },
};

export class Timeline {
  constructor(mode, { onSeek, onScrub, onLane, edit, laneMenu, onScrubStart, onScrubEnd } = {}) {
    this.mode = mode;
    this.g = GEO[mode];
    this.onSeek = onSeek || (() => {});
    this.onScrub = onScrub || (() => {});
    this.onLane = onLane || (() => {});
    this.onScrubStart = onScrubStart || (() => {});    // the mouse is held on the waveform: playback holds still
    this.onScrubEnd = onScrubEnd || (() => {});
    this.laneMenu = laneMenu || null;   // (lane, bar, t, event): right-click on a lane that isn't editable
    this.edit = edit || null;   // { begin(hit), move(hit, t), end(hit), menu(at, event) } for the editable lane (close-up)
    this.el = document.createElement('div');
    this.el.className = `timeline ${mode}`;
    this.lbl = document.createElement('canvas');
    this.lbl.className = 'lbl';
    this.cv = document.createElement('canvas');
    this.cv.className = 'main';
    this.el.append(this.lbl, this.cv);
    this.model = { duration: 0, peaks: null, lanes: [], peakRate: 100, playing: -1 };
    this.span = 8;
    this.bg = null;           // overview: the static part, drawn once per change
    this.drag = null;
    this.cv.addEventListener('mousedown', (e) => this.down(e));
    this.cv.addEventListener('mousemove', (e) => this.hover(e));
    this.cv.addEventListener('mouseleave', () => hideTip());
    this.cv.addEventListener('contextmenu', (e) => this.context(e));
    this.lbl.addEventListener('click', (e) => { const l = this.laneAtY(e.offsetY); if (l) this.onLane(l); });
    this.lbl.addEventListener('mousemove', (e) => {
      const l = this.laneAtY(e.offsetY);
      if (l) showTip(this.laneTip(l), e.clientX, e.clientY); else hideTip();
    });
    this.lbl.addEventListener('mouseleave', () => hideTip());
    this.lbl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (this.laneMenu) this.laneMenu(this.laneAtY(e.offsetY), null, null, e);
    });
    window.addEventListener('mousemove', (e) => this.move(e));
    window.addEventListener('mouseup', () => {
      const d = this.drag;
      if (!d) return;
      this.drag = null;
      this.cv.style.cursor = '';
      if (d.kind === 'edit') this.edit.end(d.hit);
      else this.onScrubEnd();
    });
    new ResizeObserver(() => this.resize()).observe(this.el);
  }

  height() { return this.g.wave + this.model.lanes.length * (this.g.lane + this.g.gap) + this.g.ruler + 4; }

  setModel(m) {
    Object.assign(this.model, m);
    this.bg = null;
    this.resize();
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const h = this.height();
    const w = Math.max(50, this.cv.clientWidth || this.el.clientWidth - LABEL_W - 2);
    for (const [c, cw] of [[this.cv, w], [this.lbl, LABEL_W]]) {
      c.style.height = h + 'px';
      if (c.width !== Math.round(cw * dpr) || c.height !== Math.round(h * dpr)) {
        c.width = Math.round(cw * dpr);
        c.height = Math.round(h * dpr);
      }
    }
    this.w = w; this.h = h; this.dpr = dpr;
    this.bg = null;
    this.drawLabels();
  }

  laneY(i) { return this.g.wave + 2 + i * (this.g.lane + this.g.gap); }

  laneAtY(y) {
    const i = Math.floor((y - this.g.wave - 2) / (this.g.lane + this.g.gap));
    return i >= 0 && i < this.model.lanes.length ? this.model.lanes[i] : null;
  }

  laneTip(l) {
    const st = l.status === 'planned' ? (l.key === 'edited' ? '\nEditing: not connected yet' : '\nNot connected yet') : '';
    return [l.label, l.title || '', l.note || '', l.group === 'found' ? 'Click: use this version (Edited starts from it)' : l.cand ? 'Click: show this version in the list' : ''].filter(Boolean).join('\n') + st;
  }

  // ---------------------------------------------------------------- time ↔ x
  view(pos) {
    if (this.mode === 'overview') return [0, Math.max(0.001, this.model.duration)];
    return [pos - this.span / 2, this.span];
  }
  tx(t, pos) { const [a, s] = this.view(pos); return ((t - a) / s) * this.w; }
  xt(x, pos) { const [a, s] = this.view(pos); return a + (x / this.w) * s; }

  // ---------------------------------------------------------------- mouse
  down(e) {
    if (e.button !== 0 || !this.model.duration) return;
    const pos = this.pos || 0;
    const hit = this.editHit(e.offsetX, e.offsetY);
    if (hit) {
      this.drag = { kind: 'edit', hit };
      this.edit.begin(hit);
      e.preventDefault();
      return;
    }
    this.onScrubStart();
    if (this.mode === 'overview') {
      this.drag = { kind: 'seek' };
      this.onSeek(this.clamp(this.xt(e.offsetX, pos)));
    } else {
      this.drag = { kind: 'scrub', x0: e.clientX, t0: pos, moved: false };
      this.cv.style.cursor = 'grabbing';
    }
    e.preventDefault();
  }

  move(e) {
    const d = this.drag;
    if (!d) return;
    const r = this.cv.getBoundingClientRect();
    if (d.kind === 'edit') { this.edit.move(d.hit, this.clamp(this.xt(e.clientX - r.left, this.pos || 0)), e.shiftKey); return; }
    if (d.kind === 'seek') this.onSeek(this.clamp(this.xt(e.clientX - r.left, this.pos || 0)));
    else {
      if (Math.abs(e.clientX - d.x0) > 2) d.moved = true;
      this.onScrub(this.clamp(d.t0 - ((e.clientX - d.x0) / this.w) * this.span));
    }
  }

  /** A bar's start or a word mark under the mouse in the editable lane (close-up only). */
  editHit(x, y) {
    if (!this.edit || this.mode !== 'zoom') return null;
    const lane = this.laneAtY(y);
    if (!lane || !lane.editable) return null;
    const pos = this.pos || 0;
    let best = null, bestD = 6;
    for (const b of lane.bars) {
      const x0 = this.tx(b.start, pos);
      if (x0 < -10 || x0 > this.w + 10) { if (b.words.length === 0) continue; }
      const d0 = Math.abs(x - x0);
      if (d0 < bestD) { best = { kind: 'start', i: b.line, text: b.text }; bestD = d0; }
      b.words.forEach((w, k) => {
        if (k === 0) return;
        const dw = Math.abs(x - this.tx(w.t, pos));
        if (dw < bestD) { best = { kind: 'word', i: b.line, j: k, text: w.text }; bestD = dw; }
      });
    }
    return best;
  }

  context(e) {
    const lane = this.laneAtY(e.offsetY);
    const t = this.clamp(this.xt(e.offsetX, this.pos || 0));
    if (!lane) {                                           // the waveform or the ruler: just the general items
      e.preventDefault();
      if (this.laneMenu) this.laneMenu(null, null, t, e);
      return;
    }
    const b = barAt(lane.bars, t);
    if (lane.editable && this.edit && this.mode === 'zoom') {
      e.preventDefault();
      this.edit.menu({ i: b ? b.line : null, t }, e);
    } else if (this.laneMenu) {
      e.preventDefault();
      this.laneMenu(lane, b, t, e);
    }
  }

  clamp(t) { return Math.max(0, Math.min(this.model.duration || 0, t)); }

  hover(e) {
    if (this.drag) return;
    const hit = this.editHit(e.offsetX, e.offsetY);
    this.cv.style.cursor = hit ? 'col-resize' : '';
    if (hit) {
      showTip(hit.kind === 'start' ? 'Drag to move where this bar starts (Shift: leave a gap instead)'
        : `Drag to move where “${hit.text}” starts\n(the words it meets are pushed along; Shift: leave a gap instead)`, e.clientX, e.clientY);
      return;
    }
    const t = this.xt(e.offsetX, this.pos || 0);
    const lane = this.laneAtY(e.offsetY);
    if (!lane || t < 0) { hideTip(); return; }
    const b = barAt(lane.bars, t);
    showTip(`${lane.label} · ${fmtClock(t)}\n` + (b ? describe(b, t, lane) : (lane.note || (lane.bars.length ? '(between lines)' : ''))),
      e.clientX, e.clientY);
  }

  // ---------------------------------------------------------------- drawing
  drawLabels() {
    const c = this.lbl, x = c.getContext('2d');
    x.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    x.fillStyle = BG;
    x.fillRect(0, 0, LABEL_W, this.h);
    x.font = `${this.g.font}px "Segoe UI", system-ui, sans-serif`;
    x.textBaseline = 'middle';
    // the versions found online, grouped: a bracket down their left with "Found" along it
    const lanes = this.model.lanes;
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i].group !== 'found' || (i && lanes[i - 1].group === 'found')) continue;
      let j = i;
      while (j + 1 < lanes.length && lanes[j + 1].group === 'found') j++;
      const y0 = this.laneY(i) + 1, y1 = this.laneY(j) + this.g.lane - 1;
      x.strokeStyle = FOUND; x.lineWidth = 1;
      x.beginPath(); x.moveTo(13.5, y0); x.lineTo(10.5, y0); x.lineTo(10.5, y1); x.lineTo(13.5, y1); x.stroke();
      const fs = Math.max(8, Math.min(10, this.g.font - 1));
      x.font = `600 ${fs}px "Segoe UI", system-ui, sans-serif`;
      const tw = x.measureText('Found').width;
      if (y1 - y0 >= tw + 6) {
        x.save(); x.translate(5.5, (y0 + y1) / 2); x.rotate(-Math.PI / 2);
        x.fillStyle = FOUND; x.textAlign = 'center'; x.fillText('Found', 0, 0); x.restore();
      }
    }
    lanes.forEach((l, i) => {
      const y = this.laneY(i), mid = y + this.g.lane / 2;
      const ind = l.group === 'found' ? 12 : 0;            // inside the Found bracket
      x.fillStyle = l.color;
      x.fillRect(4 + ind, y + 1, 3, this.g.lane - 2);
      const is = Math.min(16, this.g.lane - 2);
      const img = l.icon ? this.icon(l.icon, l.color, is) : null;
      if (img && img.complete) x.drawImage(img, 11 + ind, mid - is / 2, is, is);
      const strong = l.chosenHere || l.selected;
      x.fillStyle = strong ? 'oklch(100.0% 0.000 0.0)' : LABEL;
      x.font = `${strong ? '600 ' : ''}${this.g.font}px "Segoe UI", system-ui, sans-serif`;
      x.fillText(clip(x, l.label, LABEL_W - 32 - is - ind), 15 + is + ind, mid);
      if (l.status === 'planned') {            // not connected yet: a hollow dot
        x.strokeStyle = 'oklch(64.9% 0.016 264.5)';
        x.beginPath(); x.arc(LABEL_W - 8, mid, 3, 0, Math.PI * 2); x.stroke();
      }
    });
  }

  icon(name, color, size) {
    const key = `${name}|${color}|${size}`;
    let img = ICON_IMG.get(key);
    if (!img) {
      img = new Image();
      img.onload = () => this.drawLabels();
      img.src = iconSrc(name, color, size * 2);
      ICON_IMG.set(key, img);
    } else if (!img.complete) img.addEventListener('load', () => this.drawLabels(), { once: true });
    return img;
  }

  draw(pos, playing, lastStop) {
    if (!this.w) return;
    this.pos = pos;
    this.playing = playing;
    const x = this.cv.getContext('2d');
    x.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (this.mode === 'overview') {
      if (!this.bg) this.bg = this.renderStatic();
      x.drawImage(this.bg, 0, 0, this.w, this.h);
      // played part of the waveform, a little brighter
      const px = this.tx(pos, pos);
      x.save();
      x.beginPath(); x.rect(0, 0, px, this.g.wave); x.clip();
      this.drawWave(x, pos, this.model.vocals ? WAVE_VOC_PLAYED : WAVE_PLAYED);
      x.restore();
      this.drawPlaying(x, pos);
    } else {
      x.fillStyle = BG;
      x.fillRect(0, 0, this.w, this.h);
      this.drawGrid(x, pos);
      this.drawWave(x, pos, this.model.vocals ? WAVE_VOC : WAVE);
      this.drawLanes(x, pos, true);
      this.drawRuler(x, pos);
    }
    if (lastStop !== null && lastStop !== undefined) this.mark(x, this.tx(lastStop, pos), LAST_STOP, true);
    this.mark(x, this.tx(pos, pos), PLAYHEAD, false);
  }

  renderStatic() {
    const off = document.createElement('canvas');
    off.width = Math.round(this.w * this.dpr);
    off.height = Math.round(this.h * this.dpr);
    const x = off.getContext('2d');
    x.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    x.fillStyle = BG;
    x.fillRect(0, 0, this.w, this.h);
    this.drawGrid(x, 0);
    this.drawWave(x, 0, this.model.vocals ? WAVE_VOC : WAVE);
    this.drawLanes(x, 0, false);
    this.drawRuler(x, 0);
    return off;
  }

  drawGrid(x, pos) {
    const [a, s] = this.view(pos);
    const step = tickStep(s, this.w);
    x.fillStyle = GRID;
    for (let t = Math.ceil(a / step) * step; t < a + s; t += step) x.fillRect(Math.round(this.tx(t, pos)), 0, 1, this.h - this.g.ruler);
  }

  drawWave(x, pos, color) {
    // one column per device pixel; the close-up uses peaks made for its own resolution (hiPeaks) when there are
    const hp = this.mode === 'zoom' && this.model.hiPeaks && this.model.hiPeaks.vocals === !!this.model.vocals ? this.model.hiPeaks : null;
    const p = hp ? hp.data : this.model.peaks;
    const mid = this.g.wave / 2 + 2, amp = this.g.wave / 2 - 4;
    x.fillStyle = color;
    if (!p || !p.length) {
      x.fillRect(0, mid, this.w, 1);
      return;
    }
    const rate = hp ? hp.rate : this.model.peakRate;
    const [a, s] = this.view(pos);
    const cols = Math.max(1, Math.round(this.w * (this.dpr || 1)));
    const cw = this.w / cols;
    const perCol = (s * rate) / cols;
    for (let c = 0; c < cols; c++) {
      const i0 = Math.floor((a + (c / cols) * s) * rate);
      const i1 = Math.max(i0 + 1, Math.floor(i0 + perCol));
      if (i1 <= 0 || i0 >= p.length) continue;
      let m = 0;
      for (let i = Math.max(0, i0); i < Math.min(p.length, i1); i++) if (p[i] > m) m = p[i];
      const hgt = Math.max(cw, (m / 255) * amp);
      x.fillRect(c * cw, mid - hgt, cw, hgt * 2);
    }
  }

  drawLanes(x, pos, detail) {
    const [a, s] = this.view(pos);
    const g = this.g;
    x.font = `${g.font}px "Segoe UI", system-ui, sans-serif`;
    x.textBaseline = 'middle';
    this.model.lanes.forEach((l, i) => {
      const y = this.laneY(i);
      x.fillStyle = 'oklch(100.0% 0.000 0.0 / 0.03)';
      x.fillRect(0, y, this.w, g.lane);
      if (!l.bars.length) {
        if (l.status === 'planned' && l.key === 'heard') hatch(x, 0, y, this.w, g.lane);
        // (why it's empty is in the tooltip, not written on the timeline)
        return;
      }
      for (const b of l.bars) {
        if (b.end < a || b.start > a + s) continue;
        const x0 = this.tx(b.start, pos), x1 = this.tx(b.end, pos);
        const bw = Math.max(1, x1 - x0 - 1);
        if (l.heard) {                                     // a heard word: brighter the surer
          x.fillStyle = mixed(BG, l.color, heardAlpha(b.conf, l.minConf));    // in OKLCH, from the background
          x.fillRect(x0, y, bw, g.lane);
          if (detail && pos >= b.start && pos < b.end) {
            x.strokeStyle = 'oklch(100.0% 0.000 0.0)'; x.lineWidth = 1.5; x.strokeRect(x0 + 0.75, y + 0.75, Math.max(1, bw - 1.5), g.lane - 1.5);
          }
          if (bw > 14) {
            x.fillStyle = b.conf < l.minConf ? 'oklch(64.9% 0.016 264.5)' : TEXT;
            x.save(); x.beginPath(); x.rect(x0 + 1, y, bw - 2, g.lane); x.clip();
            x.fillText(b.text, x0 + 3, y + g.lane / 2 + 0.5);
            x.restore();
          }
          continue;
        }
        x.fillStyle = mixed(BG, l.color, 0.55);
        x.fillRect(x0, y, bw, g.lane);
        x.fillStyle = l.color;
        x.fillRect(x0, y, Math.min(2, bw), g.lane);          // where the line starts
        if (detail && pos >= b.start && pos < b.end) this.playingMark(x, b, pos, y, x0, x1, l);
        if (b.words.length) {
          // broken down word by word: each word starts on its own segment
          b.words.forEach((w, k) => {
            const wx = Math.max(x0, this.tx(w.t, pos));
            const nx = k + 1 < b.words.length ? this.tx(b.words[k + 1].t, pos) : x1;
            if (k > 0 && wx > x0 + 1) {
              x.fillStyle = l.editable ? 'oklch(100.0% 0.000 0.0 / 0.85)' : 'oklch(17.6% 0.014 258.4 / 0.55)';
              x.fillRect(wx, y, 1, g.lane);
            }
            const nt = k + 1 < b.words.length ? b.words[k + 1].t : b.end;
            const isPlaying = detail && pos >= w.t && pos < nt;            // drawn (darker) by playingMark
            if (nx - wx > 10 && w.text && !isPlaying) this.segText(x, w.text, wx, nx, y, true);
          });
        } else if (bw > 24 && !(detail && pos >= b.start && pos < b.end)) this.segText(x, b.text, x0, x1, y, false);
      }
    });
  }

  segText(x, text, a, b, y, word, color = TEXT) {
    const g = this.g;
    x.fillStyle = color;
    x.save();
    x.beginPath(); x.rect(a + 3, y, b - a - 5, g.lane); x.clip();
    const start = word ? a + 4 : Math.max(a + 5, Math.min(5, b - 40));   // a line's text stays in view as it scrolls
    x.fillText(text, start, y + g.lane / 2 + 0.5);
    x.restore();
  }

  drawPlaying(x, pos) {
    // overview: what's playing in each lane (the static layer doesn't know the position)
    this.model.lanes.forEach((l, i) => {
      const b = barAt(l.bars, pos);
      if (!b) return;
      const x0 = this.tx(b.start, pos), x1 = this.tx(b.end, pos);
      if (!l.heard) this.playingMark(x, b, pos, this.laneY(i), x0, x1, l);
    });
  }

  /** What's playing, as precisely as the bar allows: its word when it's timed word by word, else the bar. */
  playingMark(x, b, pos, y, x0, x1, l) {
    const g = this.g;
    let a = x0, z = x1, ta = b.start, tz = b.end;
    if (b.words && b.words.length) {
      let k = -1;
      for (let i = 0; i < b.words.length; i++) if (b.words[i].t <= pos) k = i;
      if (k >= 0) {
        ta = b.words[k].t;
        tz = k + 1 < b.words.length ? b.words[k + 1].t : b.end;
        a = this.tx(ta, pos);
        z = k + 1 < b.words.length ? this.tx(tz, pos) : x1;
      }
    }
    // a word (or line) that has just started flashes bright, easing out to its playing brightness over its length
    // (colours worked out in OKLCH: the lane's own colour, lighter while it flashes)
    const f = this.playing ? flash(pos, ta, tz) : 0;
    x.fillStyle = lighten(mixed(BG, l.color, 0.9), Math.round(f * 1.3 * 100) / 100);
    x.fillRect(a, y, Math.max(1, z - a - 1), g.lane);
    const text = b.words && b.words.length ? (b.words.find((w) => w.t === ta) || {}).text : b.text;
    // the words stay readable as it flashes: the brighter the bar, the darker the words
    if (text && z - a > 10) this.segText(x, text, a, z, y, !!(b.words && b.words.length), mixed(TEXT, 'oklch(8% 0.02 258)', Math.min(1, f * 2.2)));
    x.strokeStyle = 'oklch(100.0% 0.000 0.0)';
    x.lineWidth = 1;
    x.strokeRect(Math.round(x0) + 0.5, y + 0.5, Math.max(1, x1 - x0 - 1), g.lane - 1);
  }

  drawRuler(x, pos) {
    const [a, s] = this.view(pos);
    const step = tickStep(s, this.w);
    const y = this.h - this.g.ruler;
    const pps = this.w / s;
    x.font = `10px "Segoe UI", system-ui, sans-serif`;
    x.textBaseline = 'top';
    // Which labels show is decided from the times alone (the same whatever the scroll position, so nothing
    // flickers as the close-up moves): word ticks first, left to right; a regular tick's label only where no
    // word tick's label is.
    const words = this.mode === 'zoom' ? this.wordTicks(x, pps) : [];
    const last = this.model.lanes[this.model.lanes.length - 1];
    if (words.length) {
      x.fillStyle = last.color;
      for (const wt of words) {
        if (wt.t < a - 2 || wt.t > a + s) continue;
        const px = this.tx(wt.t, pos);
        x.fillRect(Math.round(px), y, 1, 6);
        if (wt.show) x.fillText(wt.label, px + 3, y + 5);
      }
    }
    x.fillStyle = RULER;
    for (let k = Math.max(0, Math.ceil(a / step)); k * step < a + s; k++) {
      const t = k * step;
      const label = step < 1 ? `${fmtClock(Math.floor(t + 1e-6))}.${Math.round((t % 1) * 10) % 10}` : fmtClock(t);
      const w = x.measureText(label).width;
      const l0 = t * pps, r0 = l0 + 3 + w;
      if (words.some((wt) => wt.show && wt.r * 1 >= l0 - 2 && wt.l <= r0 + 2)) continue;   // a word's label is there: it wins
      const px = this.tx(t, pos);
      x.fillRect(Math.round(px), y, 1, 4);
      x.fillText(label, px + 3, y + 3);
    }
  }

  /** The Edited timeline's word (and bar) starts, with which of their labels fit, for this zoom. */
  wordTicks(x, pps) {
    const last = this.model.lanes[this.model.lanes.length - 1];
    if (!last || !last.bars.length) return [];
    if (this._wt && this._wt.bars === last.bars && Math.abs(this._wt.pps - pps) < 1e-6) return this._wt.ticks;
    const times = [];
    for (const b of last.bars) {
      const ts = b.words.length ? b.words.map((w) => w.t) : [b.start];
      if (b.words.length && ts[0] > b.start + 1e-3) ts.unshift(b.start);
      times.push(...ts);
    }
    times.sort((p, q) => p - q);
    let edge = -Infinity;
    const ticks = times.map((t) => {
      const label = fmtFine(t);
      const l = t * pps, r = l + 3 + x.measureText(label).width;
      const show = l >= edge + 2;
      if (show) edge = r;
      return { t, label, l, r, show };
    });
    this._wt = { bars: last.bars, pps, ticks };
    return ticks;
  }

  mark(x, px, color, dashed) {
    if (!Number.isFinite(px) || px < -2 || px > this.w + 2) return;
    x.save();
    x.strokeStyle = color;
    x.lineWidth = dashed ? 1.5 : 2;
    if (dashed) x.setLineDash([4, 3]);
    x.beginPath();
    x.moveTo(Math.round(px) + 0.5, 0);
    x.lineTo(Math.round(px) + 0.5, this.h - this.g.ruler);
    x.stroke();
    x.restore();
  }
}

/** 1:02.35 */
function fmtFine(t) {
  const cs = Math.round(Math.max(0, t) * 100);
  return `${Math.floor(cs / 6000)}:${String(Math.floor(cs / 100) % 60).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
}

/** A bar (and the word under t) in words, with how long they last: for the tooltip, in case they're cut off. */
export function describe(b, t, lane) {
  const len = (x) => `${x.toFixed(2)} s`;
  let out = '';
  if (b.words && b.words.length) {
    let k = -1;
    for (let i = 0; i < b.words.length; i++) if (b.words[i].t <= t) k = i;
    if (k >= 0) {
      const w = b.words[k], end = k + 1 < b.words.length ? b.words[k + 1].t : b.end;
      out += `“${w.text || '…'}”  ·  ${len(end - w.t)}\n`;
    }
  }
  out += `“${b.text}”  ·  ${len(b.end - b.start)}`;
  if (lane && lane.heard) out += `  ·  ${Math.round(b.conf * 100)}% sure` + (b.conf < lane.minConf ? ' (below Confident from)' : '');
  return out;
}

/** How much brighter a part is, just after it starts: 0.45, easing out to 0 at its end. */
export function flash(pos, start, end) {
  const f = Math.min(1, Math.max(0, (pos - start) / Math.max(0.05, end - start)));
  return 0.45 * (1 - f) * (1 - f);
}

function hatch(x, x0, y, w, h) {
  x.save();
  x.beginPath(); x.rect(x0, y, w, h); x.clip();
  x.strokeStyle = 'oklch(78% 0.12 60 / 0.18)';   // Interpreted's colour, faint
  x.lineWidth = 1;
  for (let i = -h; i < w; i += 8) { x.beginPath(); x.moveTo(x0 + i, y + h); x.lineTo(x0 + i + h, y); x.stroke(); }
  x.restore();
}

function clip(x, s, w) {
  if (x.measureText(s).width <= w) return s;
  while (s.length > 1 && x.measureText(s + '…').width > w) s = s.slice(0, -1);
  return s + '…';
}
