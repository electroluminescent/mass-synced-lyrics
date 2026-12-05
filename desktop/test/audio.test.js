// node --test test/audio.test.js : the vocals waveform is drawn like the backend draws the song's.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'renderer', 'audio.js')).href);

function fakeBuffer(channels, sampleRate) {
  return { length: channels[0].length, numberOfChannels: channels.length, sampleRate, getChannelData: (c) => channels[c] };
}

test('peaks of a decoded buffer: loudest |mono| per 1/100 s, the loudest scaled to 255', async () => {
  const { bufferPeaks } = await load();
  const rate = 1000, n = 1000;                       // one second at 1 kHz: 10 samples a peak
  const l = new Float32Array(n), r = new Float32Array(n);
  for (let i = 0; i < n; i++) { l[i] = i < 500 ? 0.1 : 0.4; r[i] = i < 500 ? -0.1 : 0.4; }
  l[700] = 0.8; r[700] = 0.8;                          // the loudest moment, at 0.70 s
  const p = bufferPeaks(fakeBuffer([l, r], rate), 100);
  assert.equal(p.length, 100);
  assert.equal(p[10], 0);                              // left and right cancel out in mono
  assert.equal(p[70], 255);
  assert.equal(p[60], Math.round((0.4 / 0.8) * 255));
});

test('silence gives a flat waveform, not a division by zero', async () => {
  const { bufferPeaks } = await load();
  const p = bufferPeaks(fakeBuffer([new Float32Array(441)], 44100), 100);
  assert.deepEqual([...p], [0]);
});
