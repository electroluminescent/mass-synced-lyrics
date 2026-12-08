// Icons: one set, one style. 24×24, drawn with a 1.8 px rounded stroke in the current text colour (a few
// shapes are filled where a stroke alone reads poorly at 16 px: play, pause, stop). No emoji anywhere.

const P = {
  play: '<path d="M8 5.2v13.6L19 12z" fill="currentColor"/>',
  pause: '<rect x="6.5" y="5" width="4" height="14" rx="1" fill="currentColor"/><rect x="13.5" y="5" width="4" height="14" rx="1" fill="currentColor"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor"/>',
  lastStop: '<path d="M5 4v16" stroke-dasharray="2.2 2.6"/><path d="M20 12H9"/><path d="M12.5 8.5L9 12l3.5 3.5"/>',
  volume: '<path d="M4 9.5v5h3.5L12 18V6L7.5 9.5z"/><path d="M15.5 9a4.2 4.2 0 0 1 0 6"/><path d="M18 6.5a8 8 0 0 1 0 11"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0"/><path d="M12 17.5V21"/>',
  undo: '<path d="M9 13.5L4.5 9 9 4.5"/><path d="M4.5 9H15a4.5 4.5 0 0 1 0 9h-4"/>',
  redo: '<path d="M15 13.5L19.5 9 15 4.5"/><path d="M19.5 9H9a4.5 4.5 0 0 0 0 9h4"/>',
  reset: '<path d="M4 12a8 8 0 1 0 2.4-5.7"/><path d="M4 4.5v4h4"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  pencil: '<path d="M4.5 19.5h4l10-10-4-4-10 10z"/><path d="M13 7l4 4"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/>',
  file: '<path d="M7 3.5h7l4 4v13H7z"/><path d="M14 3.5v4h4"/><path d="M9.5 12.5h5M9.5 16h5"/>',
  folder: '<path d="M3.5 7a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  files: '<path d="M8 3.5h6l4 4v10.5H8z"/><path d="M14 3.5v4h4"/><path d="M5 7v13.5h10"/>',
  drop: '<path d="M12 3.5v11"/><path d="M7.5 10L12 14.5 16.5 10"/><path d="M4 15v3.5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V15"/>',
  long: '<path d="M3 12c1.5-2.5 3-2.5 4.5 0s3 2.5 4.5 0 3-2.5 4.5 0"/><path d="M18 9l3 3-3 3"/>',
  chevron: '<path d="M9.5 6l6 6-6 6"/>',
  ear: '<path d="M6.5 9.5a5.5 5.5 0 0 1 11 0c0 3.2-2.4 4.2-3.3 5.8-.7 1.2-.6 2.4-1.3 3.4a2.8 2.8 0 0 1-4.9-.4"/><path d="M9.5 10a2.5 2.5 0 0 1 5 0c0 1.4-1.1 1.9-1.7 2.8"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17"/><path d="M12 3.5c2.4 2.3 3.6 5.2 3.6 8.5s-1.2 6.2-3.6 8.5c-2.4-2.3-3.6-5.2-3.6-8.5S9.6 5.8 12 3.5z"/>',
  disc: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2.5"/>',
  warn: '<path d="M12 4l9 15.5H3z"/><path d="M12 10v4"/><path d="M12 17v.01"/>',
  error: '<circle cx="12" cy="12" r="8.5"/><path d="M9 9l6 6M15 9l-6 6"/>',
  // a line running straight into the next one (no gap), seen from each side
  leadOut: '<path d="M4 7h8.5a4 4 0 0 1 4 4v8"/><path d="M12.5 15l4 4 4-4"/>',
  leadIn: '<path d="M7 3v6a4 4 0 0 0 4 4h9"/><path d="M16 9l4 4-4 4"/>',
  // everything at once: a four-pointed spark and a small one
  saveFile: '<path d="M7 3.5h7l4 4v13H7z"/><path d="M14 3.5v4h4"/><path d="M12.5 10.5v6.5"/><path d="M9.8 14.3l2.7 2.7 2.7-2.7"/>',
  sparkle: '<path d="M10 3.5l1.6 4.9 4.9 1.6-4.9 1.6L10 16.5l-1.6-4.9L3.5 10l4.9-1.6z"/><path d="M17.5 14.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/>',
};

const NS = 'http://www.w3.org/2000/svg';

/** An icon element. size: px (default 16). */
export function icon(name, size = 16, cls = '') {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', size);
  s.setAttribute('height', size);
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.8');
  s.setAttribute('stroke-linecap', 'round');
  s.setAttribute('stroke-linejoin', 'round');
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('class', ('icon ' + cls).trim());
  s.innerHTML = P[name] || '';
  return s;
}

/** An icon as an image source, in one colour (for canvases). */
export function iconSrc(name, color, size = 16) {
  const svg = `<svg xmlns="${NS}" viewBox="0 0 24 24" width="${size}" height="${size}" style="color: ${color}" fill="none" ` +
    `stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${P[name] || ''}</svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

/** Set a button's (or any element's) content to an icon and a label. */
export function setIcon(e, name, label = '') {
  e.replaceChildren(icon(name), ...(label ? [document.createTextNode(label)] : []));
  return e;
}

export const ICONS = Object.keys(P);
