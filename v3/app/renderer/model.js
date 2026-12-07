// The Edit page's data, without the DOM: which timelines a song has, their bars, and what's playing.
// Pure functions, so they can be tested with node (test/model.test.js).

// Every timeline's colour has the same lightness and chroma in OKLCH; only the hue tells them apart.
export const TRACK_L = 78, TRACK_C = 0.12;
export const track = (hue) => `oklch(${TRACK_L}% ${TRACK_C} ${hue})`;
export const LANE_COLORS = {
  heard: track(60),                              // words interpreted from the song
  current: track(95),                            // the lyrics in the file now
  folder: [track(145), track(120), track(345), track(25)],    // lyric files beside the song (alternating); no turquoise
  online: [track(330), track(285), track(5), track(315), track(350)],   // versions found online (no turquoise or cyan)
  edited: track(262),                            // what will be written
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
/** Found online (and word-synced from one): they're chosen with Select Best Match or by their names. */
export const isFound = (c) => !!c && !['embedded', 'folder'].includes(c.source);

/** The found version that fits what was heard best (else the first found). */
export function bestMatch(cands) {
  const found = (cands || []).filter((c) => isFound(c) && c.source !== 'wordsync' && c.synced);
  return found.reduce((best, c) => (best === null || (c.fit ?? -1) > (best.fit ?? -1) ? c : best), null);
}

export function defaultChoice(cands) {
  const c = cands || [];
  const pick = c.find((x) => x.source === 'folder' && x.synced) || c.find((x) => x.synced) || c[0];
  return pick ? pick.key : null;
}

/** The timelines, top to bottom: Interpreted, Current (in the file), each lyric file beside it, Edited. */
export function buildLanes(open, settings, choice, edited = null) {
  const lanes = [];
  if (!open) return lanes;
  const cands = open.candidates || [];
  if (settings.show_heard !== false) {
    const h = open.heard || { status: 'none', words: [] };
    const minConf = (settings.heard_min_confidence ?? 50) / 100;
    lanes.push({ key: 'heard', label: 'Interpreted', icon: 'ear', color: LANE_COLORS.heard, status: h.status === 'unavailable' ? 'planned' : 'live',
      heard: true, minConf,
      note: h.status === 'partial' ? (h.words.length ? '' : 'Listening…') : h.status === 'ready' ? (h.words.length ? '' : 'No words interpreted') : h.status === 'unavailable'
        ? 'Interpreting lyrics isn\'t available: ' + (h.why || '') : 'Not interpreted yet: press Interpret Lyrics from audio',
      title: h.status === 'ready' ? `Words interpreted from the ${h.source === 'mix' ? 'whole mix' : 'vocals'} (${h.model}, ${String(h.device || '').toUpperCase()}${h.language ? ', ' + h.language : ''}; ` +
        `timing: ${h.timing === 'align' ? 'aligned to the sung letters' : h.timing === 'onsets' ? 'snapped to sung sounds' : 'Whisper'}${h.gaps ? ', with the gaps where the singing stops' : ''}), ` +
        `brighter the surer. Dimmed: below ${Math.round(minConf * 100)}% (Confident from).\nRight-click a word to include or leave it out.` : '',
      bars: (h.words || []).map((w) => ({ start: w[0], end: Math.max(w[1], w[0] + 0.05), text: w[2], words: [], conf: w[3] ?? 1 })) });
  }
  const embedded = cands.filter((c) => c.source === 'embedded');
  if (!embedded.length) {
    lanes.push({ key: 'current', label: 'Current', icon: 'disc', color: LANE_COLORS.current, status: 'live', bars: [],
      note: settings.src_embedded === false ? 'Lyrics in the file: turned off in Configuration' : 'No lyrics in the file' });
  }
  embedded.forEach((c, i) => lanes.push({ key: c.key, cand: c.key, label: embedded.length > 1 ? `Current ${i + 1}` : 'Current', icon: 'disc',
    color: LANE_COLORS.current, status: 'live', bars: barsOf(c.lines), plain: !c.synced,
    note: c.synced ? '' : 'Plain lyrics in the file: no timing', title: c.detail }));
  let fi = 0, oi = 0;
  for (const c of cands) {
    if (c.source === 'embedded') continue;
    const folder = c.source === 'folder';
    const color = folder ? LANE_COLORS.folder[fi++ % LANE_COLORS.folder.length] : LANE_COLORS.online[oi++ % LANE_COLORS.online.length];
    lanes.push({ key: c.key, cand: c.key, label: c.label, icon: folder ? 'file' : c.source === 'wordsync' ? 'clock' : 'globe', color, status: 'live',
      group: folder ? '' : 'found', selected: c.key === choice,
      bars: barsOf(c.lines), plain: !c.synced, note: c.synced ? '' : 'Plain lyrics: no timing', title: c.detail });
  }
  const chosen = cands.find((c) => c.key === choice);
  lanes.push({ key: 'edited', label: 'Edited', icon: 'pencil', color: LANE_COLORS.edited, status: 'live', chosen: chosen ? chosen.key : null,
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

/** The lyrics in the song list, as words (the list draws icons for them): "In file, synced · 2 files" */
export function lyricsBadge(l) {
  if (!l) return '';
  const parts = [];
  if (l.embedded) parts.push(l.embedded === 'synced' ? 'In file, synced' : 'In file');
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

// ---------------------------------------------------------------- the song list as a tree
// Two ways to group the same songs: Artist ▸ Album ▸ Song (from the tags, or the folder names when they're
// missing) or the folders on disk.

const natural = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
const trackNo = (r) => parseInt(String(r.track || '').split('/')[0], 10) || 9999;

function splitPath(p) {
  const sep = p.includes('\\') ? '\\' : '/';
  return { sep, parts: p.split(/[\\/]+/).filter((x, i) => x || i === 0) };
}

/** Groups and songs, nested: {key, label, kind: 'group'|'song', children, row, count}. */
export function buildTree(rows, mode) {
  const root = { key: '', label: '', kind: 'group', children: [], count: 0 };
  if (mode === 'folder') {
    if (!rows.length) return root;
    const split = rows.map((r) => splitPath(r.folder || ''));
    const sep = split[0].sep;
    let common = split[0].parts.slice();
    for (const s of split) {
      let k = 0;
      while (k < common.length && k < s.parts.length && common[k].toLowerCase() === s.parts[k].toLowerCase()) k++;
      common = common.slice(0, k);
    }
    const top = { key: 'f:' + common.join(sep), label: common.join(sep) || sep, kind: 'group', children: [], count: 0, folder: common.join(sep) };
    root.children.push(top);
    rows.forEach((r, i) => {
      let node = top;
      const rel = split[i].parts.slice(common.length);
      rel.forEach((part, d) => {
        const key = node.key + sep + part;
        let child = node.children.find((c) => c.key === key);
        if (!child) {
          child = { key, label: part, kind: 'group', children: [], count: 0, folder: common.concat(rel.slice(0, d + 1)).join(sep) };
          node.children.push(child);
        }
        node = child;
      });
      node.children.push({ key: 's:' + r.id, kind: 'song', row: r });
    });
    compress(top, sep);
    sortTree(root, (a, b) => natural(a.row.name, b.row.name));
  } else {
    for (const r of rows) {
      // missing tags: the folder names stand in (…\Artist\Album\song)
      const parts = splitPath(r.folder || '').parts;
      const artist = r.albumartist || r.artist || parts[parts.length - 2] || 'Unknown artist';
      const album = r.album || parts[parts.length - 1] || 'Unknown album';
      let a = root.children.find((c) => c.label === artist);
      if (!a) { a = { key: 'a:' + artist, label: artist, kind: 'group', children: [], count: 0 }; root.children.push(a); }
      let b = a.children.find((c) => c.label === album);
      if (!b) { b = { key: a.key + '\u0001' + album, label: album, kind: 'group', children: [], count: 0 }; a.children.push(b); }
      b.children.push({ key: 's:' + r.id, kind: 'song', row: r });
    }
    sortTree(root, (a, b) => trackNo(a.row) - trackNo(b.row) || natural(a.row.title, b.row.title));
  }
  count(root);
  return root;
}

function compress(node, sep) {
  // a folder holding only one folder (and no songs) is shown together with it: "Music\Artist\Album"
  for (const c of node.children) if (c.kind === 'group') compress(c, sep);
  while (node.children.length === 1 && node.children[0].kind === 'group') {
    const only = node.children[0];
    node.label = node.label + (node.label.endsWith(sep) ? '' : sep) + only.label;
    node.key = only.key;
    node.folder = only.folder;
    node.children = only.children;
  }
}

function sortTree(node, songOrder) {
  node.children.sort((a, b) => (a.kind !== b.kind ? (a.kind === 'group' ? -1 : 1)
    : a.kind === 'group' ? natural(a.label, b.label) : songOrder(a, b)));
  for (const c of node.children) if (c.kind === 'group') sortTree(c, songOrder);
}

function count(node) {
  if (node.kind === 'song') return 1;
  node.count = node.children.reduce((n, c) => n + count(c), 0);
  return node.count;
}

/** What the list shows: open groups' contents, with depth. Collapsed groups keep their songs hidden. */
export function flattenTree(root, collapsed) {
  const items = [];
  const walk = (node, depth) => {
    for (const c of node.children) {
      if (c.kind === 'group') {
        const open = !collapsed.has(c.key);
        items.push({ kind: 'group', node: c, depth, open });
        if (open) walk(c, depth + 1);
      } else items.push({ kind: 'song', row: c.row, depth });
    }
  };
  walk(root, 0);
  return items;
}

/** Every song in a group, in the list's order. */
export function songsOf(node) {
  const out = [];
  const walk = (n) => { for (const c of n.children) { if (c.kind === 'song') out.push(c.row); else walk(c); } };
  walk(node);
  return out;
}

/** The words interpreted, as view-only lines for the list. */
export function phrases(words, duration) {
  // The words interpreted, in lines. Whisper's words touch, so pauses alone don't show where a line starts; it
  // does write lyrics as lines, though: a capital (other than I, I'm…) or the end of a sentence starts one, and
  // so does a new segment of what it heard. A line too long to be one is split at its longest pause.
  const I_WORDS = /^I('|’|$)/;
  const starts = (w, prev, cur) => {
    if (!cur) return true;
    if (w[0] - prev[1] >= 0.6) return true;
    if (w[4] !== undefined && prev[4] !== undefined && w[4] !== prev[4]) return true;
    if (/[.?!]["”’)]*$/.test(prev[2])) return true;
    const first = String(w[2]).replace(/^["“‘(¿¡]+/, '');
    return cur.length >= 2 && /^\p{Lu}/u.test(first) && !I_WORDS.test(first);
  };
  const lines = [];
  let cur = null;
  words.forEach((w, k) => {
    if (starts(w, words[k - 1], cur)) { cur = []; lines.push(cur); }
    cur.push(w);
  });
  const split = (line) => {
    if (line.length <= 14) return [line];
    let best = 0, score = -Infinity;
    for (let k = 4; k <= line.length - 4; k++) {                 // the longest pause; the middle, of equals
      const g = line[k][0] - line[k - 1][1] - Math.abs(k - line.length / 2) * 1e-4;
      if (g > score) { score = g; best = k; }
    }
    return [...split(line.slice(0, best)), ...split(line.slice(best))];
  };
  const out = lines.flatMap(split).map((l) => ({ start: l[0][0], lastEnd: l[l.length - 1][1],
    words: l.map((w) => ({ t: w[0], text: w[2], conf: w[3] })) }));
  const doc = [];
  for (const p of out) {
    doc.push({ start: p.start, text: p.words.map((w) => w.text).join(' '), words: p.words.length > 1 ? p.words : [] });
    doc.push({ start: p.lastEnd, text: '', words: [] });                 // the pause after it
  }
  for (let i = 0; i < doc.length; i++) doc[i].end = i + 1 < doc.length ? doc[i + 1].start : Math.max(duration || 0, doc[i].start + 1);
  return doc.filter((d, i) => d.text || (i + 1 < doc.length && doc[i + 1].start - d.start > 0.05));
}
