// Playback for the player (Web Audio): sample-accurate position, instant seeking, logarithmic volume.

export function volumeGain(level) {
  // 0–100 on a decibel scale: 100 = 0 dB, 50 = −20 dB, 25 = −30 dB … 0 = silent
  level = Math.max(0, Math.min(100, Number(level) || 0));
  return level <= 0 ? 0 : 10 ** (-40 * (1 - level / 100) / 20);
}

export class AudioPlayer {
  constructor() {
    this.ctx = null;
    this.gain = null;
    this.buffer = null;
    this.source = null;
    this.playing = false;
    this.offset = 0;
    this.startedAt = 0;
    this.level = 80;
    this.duration = 0;          // the song's length (from the backend while the audio loads)
    this.onStop = null;         // (t): playback stopped at t (paused or reached the end)
  }

  _ensure() {
    if (this.ctx) return;
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    this.gain = this.ctx.createGain();
    this.gain.gain.value = volumeGain(this.level);
    this.gain.connect(this.ctx.destination);
  }

  async load(arrayBuffer) {
    this._ensure();
    this.stop();
    this.buffer = await this.ctx.decodeAudioData(arrayBuffer);
    this.duration = this.buffer.duration;
    return this.duration;
  }

  /** Decode without switching to it (the vocals, while the mix plays). */
  async decode(arrayBuffer) {
    this._ensure();
    return this.ctx.decodeAudioData(arrayBuffer);
  }

  /** Switch to another decoded buffer of the same song (mix ↔ vocals), at the same place, still playing if it was. */
  use(buffer) {
    const was = this.playing;
    const t = this.position();
    this._kill();
    this.playing = false;
    this.buffer = buffer;
    this.duration = buffer.duration;
    this.offset = Math.min(t, buffer.duration);
    if (was) this.play();
  }

  unload(duration = 0) {
    this.stop();
    this.buffer = null;
    this.duration = duration;
  }

  get ready() { return this.buffer !== null; }

  _latency() {
    return this.ctx ? (this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0) : 0;
  }

  position() {
    if (!this.playing || !this.ctx) return this.offset;
    const t = this.offset + Math.max(0, this.ctx.currentTime - this.startedAt - this._latency());
    return Math.min(t, this.duration || t);
  }

  play() {
    if (!this.buffer || this.playing) return;
    this._ensure();
    if (this.ctx.state === 'suspended') this.ctx.resume();
    if (this.offset >= this.buffer.duration - 0.01) this.offset = 0;
    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer;
    src.connect(this.gain);
    src.onended = () => {
      if (this.source !== src) return;            // stopped for a seek or a pause
      this.playing = false;
      this.offset = this.buffer ? this.buffer.duration : 0;
      this.source = null;
      if (this.onStop) this.onStop(this.offset);
    };
    this.source = src;
    this.startedAt = this.ctx.currentTime;
    src.start(0, this.offset);
    this.playing = true;
  }

  pause() {
    if (!this.playing) return;
    this.offset = this.position();
    this._kill();
    this.playing = false;
    if (this.onStop) this.onStop(this.offset);
  }

  stop() {
    this._kill();
    this.playing = false;
    this.offset = 0;
  }

  _kill() {
    const s = this.source;
    this.source = null;
    if (s) { try { s.stop(); } catch { /* not started */ } s.disconnect(); }
  }

  toggle() { this.playing ? this.pause() : this.play(); }

  // ---- scrubbing: while the mouse is held, playback holds still; short snatches of sound follow the mouse
  scrubStart() {
    if (this.scrubbing) return;
    this.scrubbing = { resume: this.playing };
    if (this.playing) { this.offset = this.position(); this._kill(); this.playing = false; }   // no onStop: not a stop
  }

  /** A short snatch of the song at t (with soft edges), while scrubbing. */
  grain(t, dur = 0.08) {
    if (!this.buffer) return;
    this._ensure();
    if (this.ctx.state === 'suspended') this.ctx.resume();
    if (this._grain) { try { this._grain.stop(); } catch { /* ended */ } }
    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer;
    const g = this.ctx.createGain();
    const now = this.ctx.currentTime;
    g.gain.setValueAtTime(0, now);
    g.gain.linearRampToValueAtTime(1, now + 0.008);
    g.gain.setValueAtTime(1, now + dur - 0.012);
    g.gain.linearRampToValueAtTime(0, now + dur);
    src.connect(g);
    g.connect(this.gain);
    src.start(now, Math.max(0, Math.min(t, this.buffer.duration - dur)), dur);
    this._grain = src;
  }

  scrubEnd() {
    const s = this.scrubbing;
    this.scrubbing = null;
    if (s && s.resume) this.play();                         // carries on from where it was let go
  }

  seek(t) {
    t = Math.max(0, Math.min(Number(t) || 0, this.duration || 0));
    if (this.playing) {
      this._kill();
      this.playing = false;
      this.offset = t;
      this.play();
    } else {
      this.offset = t;
    }
  }

  setVolume(level) {
    this.level = Math.max(0, Math.min(100, Number(level) || 0));
    if (this.gain) this.gain.gain.setTargetAtTime(volumeGain(this.level), this.ctx.currentTime, 0.01);
  }
}

export function bufferPeaks(buf, rate = 100) {
  // The waveform of a decoded AudioBuffer like the backend draws it: the loudest |mono| sample in each
  // 1/rate s, scaled so the loudest is 255 (a Uint8Array, rate values a second).
  const len = buf.length, nch = buf.numberOfChannels;
  const ch = Array.from({ length: nch }, (_, c) => buf.getChannelData(c));
  // value i covers exactly [i / rate, (i + 1) / rate) s: a whole number of samples per value would put the
  // waveform out of time with the timelines further and further into the song (e.g. 1300 a second at 44.1 kHz)
  const step = buf.sampleRate / rate;
  const n = Math.max(1, Math.ceil(len / step));
  const raw = new Float32Array(n);
  let top = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * step), b = Math.min(len, Math.max(a + 1, Math.floor((i + 1) * step)));
    let m = 0;
    for (let j = a; j < b; j++) {
      let s = 0;
      for (let c = 0; c < nch; c++) s += ch[c][j];
      s = Math.abs(s / nch);
      if (s > m) m = s;
    }
    raw[i] = m;
    if (m > top) top = m;
  }
  const out = new Uint8Array(n);
  if (top > 0) for (let i = 0; i < n; i++) out[i] = Math.round((raw[i] / top) * 255);
  return out;
}
