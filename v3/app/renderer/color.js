// Colours: every colour in the app is written in OKLCH, and every change between colours (brighter when a word
// starts, dimmer when it's less sure, a bar over the background) is worked out in OKLCH too, so lightness and
// hue change evenly as they look. Pure: tested with node.

/** {l: 0–1, c, h: degrees, a: 0–1} from "oklch(L% C H)" or "oklch(L% C H / a)". */
export function parse(s) {
  const m = /oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)/.exec(String(s));
  if (!m) throw new Error(`not an oklch colour: ${s}`);
  return { l: Number(m[1]) / (m[2] ? 100 : 1), c: Number(m[3]), h: Number(m[4]), a: m[5] === undefined ? 1 : Number(m[5]) };
}

export function format({ l, c, h, a = 1 }) {
  const L = Math.max(0, Math.min(1, l)), C = Math.max(0, c), H = ((h % 360) + 360) % 360;
  return `oklch(${(L * 100).toFixed(1)}% ${C.toFixed(3)} ${H.toFixed(1)}${a < 1 ? ` / ${Math.max(0, a).toFixed(3)}` : ''})`;
}

/** From a to b by t (0–1), in OKLCH: lightness, chroma and alpha straight; hue the short way round
 *  (an achromatic end takes the other's hue, so grey to blue doesn't swing through other colours). */
export function mix(a, b, t) {
  const A = typeof a === 'string' ? parse(a) : a, B = typeof b === 'string' ? parse(b) : b;
  let ha = A.h, hb = B.h;
  // a near-grey (like the timelines' background) has no hue worth keeping: the other colour's hue stays, so a
  // green bar over the blue-grey background darkens to a darker green, not to turquoise
  const GREY = 0.04;
  if (A.c < GREY && B.c >= GREY) ha = hb;
  else if (B.c < GREY && A.c >= GREY) hb = ha;
  else if (A.c < 0.002) ha = hb;
  else if (B.c < 0.002) hb = ha;
  let dh = hb - ha;
  if (dh > 180) dh -= 360;
  if (dh < -180) dh += 360;
  return format({ l: A.l + (B.l - A.l) * t, c: A.c + (B.c - A.c) * t, h: ha + dh * t, a: A.a + (B.a - A.a) * t });
}

/** Lighter (k > 0) or darker (k < 0), toward white or black, in OKLCH (chroma eases off toward white). */
export function lighten(color, k) {
  const c = typeof color === 'string' ? parse(color) : color;
  if (k >= 0) return format({ l: c.l + (1 - c.l) * k, c: c.c * (1 - 0.6 * k), h: c.h, a: c.a });
  return format({ l: c.l * (1 + k), c: c.c, h: c.h, a: c.a });
}

export function withAlpha(color, a) {
  const c = typeof color === 'string' ? parse(color) : color;
  return format({ ...c, a });
}

const cache = new Map();
/** mix() remembered (the timelines draw the same few mixes every frame). */
export function mixed(a, b, t) {
  const key = `${a}|${b}|${t.toFixed(3)}`;
  let v = cache.get(key);
  if (!v) { v = mix(a, b, t); if (cache.size > 4000) cache.clear(); cache.set(key, v); }
  return v;
}
