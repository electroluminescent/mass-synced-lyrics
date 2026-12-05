// node --test test/color.test.js : colours in OKLCH, and changes between them worked out in OKLCH.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'color.js')).href);

test('parse and format', async () => {
  const C = await load();
  assert.deepEqual(C.parse('oklch(75.9% 0.124 258.4)'), { l: 0.759, c: 0.124, h: 258.4, a: 1 });
  assert.equal(C.parse('oklch(100% 0 0 / 0.5)').a, 0.5);
  assert.equal(C.format({ l: 0.5, c: 0.1, h: 370, a: 1 }), 'oklch(50.0% 0.100 10.0)');
});

test('mixing goes straight in L, C and alpha, and the short way round in hue', async () => {
  const C = await load();
  const m = C.parse(C.mix('oklch(20% 0.06 350)', 'oklch(80% 0.12 10)', 0.5));
  assert.ok(Math.abs(m.l - 0.5) < 1e-6 && Math.abs(m.c - 0.09) < 1e-6);
  assert.ok(Math.abs(m.h - 0) < 1e-6 || Math.abs(m.h - 360) < 1e-6, `hue ${m.h}`);    // across 0°, not through 180°
  const g = C.parse(C.mix('oklch(30% 0 0)', 'oklch(70% 0.15 250)', 0.25));               // grey takes the other's hue
  assert.equal(g.h, 250);
  assert.ok(C.parse(C.lighten('oklch(60% 0.1 250)', 0.5)).l > 0.79);
  // over the timelines' blue-grey background a green bar stays green (no drift to turquoise)
  assert.equal(C.parse(C.mix('oklch(78% 0.12 145)', 'oklch(23.9% 0.010 268.3)', 0.6)).h, 145);
});

test('no turquoise: no timeline hue between 160° and 215°, alone or over the background', async () => {
  const C = await load();
  const { LANE_COLORS } = await import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'model.js')).href);
  const all = Object.values(LANE_COLORS).flat();
  for (const c of all) {
    for (const t of [0, 0.3, 0.6]) {
      const h = C.parse(C.mix(c, 'oklch(23.9% 0.010 268.3)', t)).h;
      assert.ok(h < 160 || h > 215, `${c} over the background (${t}): hue ${h}`);
    }
  }
});

test('every colour in the stylesheet and the timelines is OKLCH', () => {
  const fs = require('fs');
  for (const f of ['style.css', 'timeline.js', 'model.js', 'edit.js']) {
    const s = fs.readFileSync(path.join(__dirname, '..', 'renderer', f), 'utf8');
    const bad = s.match(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b(?![\w-])|rgba?\(|hsla?\(|color-mix\(in (?!oklch)|-gradient\((?![^)]*in oklch)/g);
    assert.equal(bad, null, `${f}: ${bad}`);
  }
});

test('every timeline colour has the same lightness and chroma, only its hue differs', async () => {
  const C = await load();
  const { pathToFileURL: u } = require('url');
  const M = await import(u(path.join(__dirname, '..', 'renderer', 'model.js')).href);
  const all = [M.LANE_COLORS.heard, M.LANE_COLORS.current, ...M.LANE_COLORS.folder, ...M.LANE_COLORS.online, M.LANE_COLORS.edited].map(C.parse);
  for (const c of all) assert.deepEqual([c.l, c.c], [all[0].l, all[0].c]);
  assert.equal(new Set(all.map((c) => c.h)).size, all.length);
});
