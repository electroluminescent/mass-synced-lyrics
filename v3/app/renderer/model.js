// The Edit page's data, without the DOM: which timelines a song has, their bars, and what's playing.
// Pure functions, so they can be tested with node (test/model.test.js).

export const LANE_COLORS = {
  heard: '#f2a65a',      // words identified in the song (alignment)
  current: '#e6c65c',    // the lyrics in the file now
  folder: ['#7fd6a0', '#5fbf9a', '#9be0b4', '#4fae8a'],   // lyric files beside the song (alternating)
  online: ['#8fe8ee', '#5fc4cc'],                          // later: online versions
  edited: '#7fb2ff',     // what will be written
};

/** Bars for a timeline from parsed lines ({start, end, text, words}): timed, non-empty lines only. */
export function barsOf(lines) {
  const out = [];
  for (let i = 0; i < (lines || []).length; i++) {
    const ln = lines[i];
    if (ln.start === null || ln.start === undefined || !ln.text) continue;
    const end = ln.end !== null && ln.end !== undefined && ln.end > ln.start ? ln.end : ln.start + 2;
    const words = (ln.words || []).filter((w) => w[0] !== null && w[0] !== undefined).map((w) => ({ t: w[0], text: w[1] }));
    out.push({ start: ln.start, end, text: ln.text, words, line: i });
  }
  return out;
}

/** The version shown in Edited before you choose: the first synced lyric file beside the song, else the
 *  synced lyrics in the file, else the first version there is. */
export function defaultChoice(cands) {
  const c = cands || [];
  const pick = c.find((x) => x.source === 'folder' && x.synced) || c.find((x) => x.synced) || c[0];
  return pick ? pick.key : null;
}

/** The timelines, top to bottom: Heard, Current (in the file), each lyric file beside it, Edited. */
export function buildLanes(open, settings, choice, edited = null) {
  const lanes = [];
  if (!open) return lanes;
  const cands = open.candidates || [];
  if (settings.show_heard !== false) {
    const h = open.heard || { status: 'none', words: [] };
    const minConf = (settings.heard_min_confidence ?? 50) / 100;
    lanes.push({ key: 'heard', label: 'Heard', color: LANE_COLORS.heard, status: h.status === 'unavailable' ? 'planned' : 'live',
      heard: true, minConf,
      note: h.status === 'ready' ? (h.words.length ? '' : 'No words heard') : h.status === 'unavailable'
        ? 'Extracting lyrics isn\'t available: ' + (h.why || '') : 'Not extracted yet: press Extract lyrics',
      title: h.status === 'ready' ? `Words extracted from the song (${h.model}, ${String(h.device || '').toUpperCase()}${h.language ? ', ' + h.language : ''}), ` +
        `brighter the surer. Dimmed: below ${Math.round(minConf * 100)}% (Confident from).\nRight-click a word to include or leave it out.` : '',
      bars: (h.words || []).map((w) => ({ start: w[0], end: Math.max(w[1], w[0] + 0.05), text: w[2], words: [], conf: w[3] ?? 1 })) });
  }
  const embedded = cands.filter((c) => c.source === 'embedded');
  if (!embedded.length) {
    lanes.push({ key: 'current', label: 'Current', color: LANE_COLORS.current, status: 'live', bars: [],
      note: settings.src_embedded === false ? 'Lyrics in the file: turned off in Configuration' : 'No lyrics in the file' });
  }
  embedded.forEach((c, i) => lanes.push({ key: c.key, cand: c.key, label: embedded.length > 1 ? `Current ${i + 1}` : 'Current',
    color: LANE_COLORS.current, status: 'live', bars: barsOf(c.lines), plain: !c.synced,
    note: c.synced ? '' : 'Plain lyrics in the file: no timing', title: c.detail }));
  let fi = 0;
  for (const c of cands) {
    if (c.source === 'embedded') continue;
    const pal = c.source === 'folder' ? LANE_COLORS.folder : LANE_COLORS.online;
    lanes.push({ key: c.key, cand: c.key, label: c.label, color: pal[fi++ % pal.length], status: 'live',
      bars: barsOf(c.lines), plain: !c.synced, note: c.synced ? '' : 'Plain lyrics: no timing', title: c.detail });
  }
  const chosen = cands.find((c) => c.key === choice);
  lanes.push({ key: 'edited', label: 'Edited', color: LANE_COLORS.edited, status: 'live', chosen: chosen ? chosen.key : null,
    editable: !!(chosen && chosen.synced), bars: chosen ? barsOf(edited || chosen.lines) : [],
    note: chosen ? (chosen.synced ? '' : 'The chosen version has no timing') : 'No lyrics to edit yet',
    title: chosen ? `Your edits to ${chosen.label}.\nDrag a bar's start or a word mark to move it (the words it meets are pushed along).\nRight-click: insert a word there, insert a bar after, delete.` : '' });
  return lanes;
}

/** Index of the line playing at t (the last one started), or -1. */
export function lineAt(lines, t) {
  let lo = 0, hi = (lines || []).length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = lines[mid].start;
    if (s === null || s === undefined) { hi = mid - 1; continue; }
    if (s <= t + 1e-6) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

/** The bar under t in a lane, or null. */
export function barAt(bars, t) {
  for (const b of bars || []) if (t >= b.start && t < b.end) return b;
  return null;
}

/** "DSF · DSD64 · 2.8 MHz" / "FLAC · 96 kHz · 24-bit" */
export function formatBadge(row) {
  if (!row) return '';
  const parts = [row.format];
  if (row.dsd && row.sample_rate) {
    const mult = Math.round(row.sample_rate / 44100);
    parts.push(`DSD${mult}`, `${(row.sample_rate / 1e6).toFixed(1)} MHz`);
  } else {
    if (row.sample_rate) parts.push(`${+(row.sample_rate / 1000).toFixed(1)} kHz`);
    if (row.bits) parts.push(`${row.bits}-bit`);
  }
  return parts.filter(Boolean).join(' · ');
}

/** The lyrics cell in the song list: "♪ file" / "2 .lrc" … */
export function lyricsBadge(l) {
  if (!l) return '';
  const parts = [];
  if (l.embedded) parts.push(l.embedded === 'synced' ? 'In file ⏱' : 'In file');
  if (l.folder) parts.push(`${l.folder} file${l.folder > 1 ? 's' : ''}`);
  return parts.join(' · ') || '—';
}

/** Upsert rows by id, keeping the order they first came in. */
export function mergeRows(rows, add) {
  const index = new Map(rows.map((r, i) => [r.id, i]));
  const out = rows.slice();
  for (const r of add || []) {
    if (index.has(r.id)) out[index.get(r.id)] = r;
    else { index.set(r.id, out.length); out.push(r); }
  }
  return out;
}

/** Song list filter: words in title, artist, album or file name. */
export function filterRows(rows, q) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  return rows.filter((r) => {
    const hay = `${r.title} ${r.artist} ${r.album} ${r.name}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Ruler tick spacing (s) for a span of `span` seconds over `px` pixels. */
export function tickStep(span, px) {
  const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  for (const s of steps) if (px / (span / s) >= 60) return s;
  return 600;
}

/** How bright a heard word is drawn: by how sure the recogniser was; below the "Confident from" level, dimmed. */
export function heardAlpha(conf, minConf) {
  if (conf < minConf) return 0.13;
  return 0.35 + 0.6 * Math.max(0, Math.min(1, conf));
}
