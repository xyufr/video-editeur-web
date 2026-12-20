// Audio resampling and pitch-preserving time stretching (WSOLA: waveform-similarity overlap-add).
// Used for clip speed, speed ramps and project speed, in both preview and export.

/** Cubic (Catmull-Rom) resampling of one channel to `outLength` samples. */
export function resample(input: Float32Array, outLength: number): Float32Array {
  const out = new Float32Array(outLength);
  if (input.length === 0 || outLength === 0) return out;
  if (input.length === outLength) { out.set(input); return out; }
  const ratio = outLength > 1 ? (input.length - 1) / (outLength - 1) : 0;
  const last = input.length - 1;
  for (let i = 0; i < outLength; i++) {
    const x = i * ratio, k = Math.floor(x), t = x - k;
    const y0 = input[Math.max(0, k - 1)], y1 = input[k], y2 = input[Math.min(last, k + 1)], y3 = input[Math.min(last, k + 2)];
    out[i] = y1 + 0.5 * t * (y2 - y0 + t * (2 * y0 - 5 * y1 + 4 * y2 - y3 + t * (3 * (y1 - y2) + y3 - y0)));
  }
  return out;
}

const FRAME = 1024;
const HOP = FRAME / 2;
const SEARCH = 384;
let window: Float32Array | undefined;
function hann(): Float32Array {
  if (!window) {
    window = new Float32Array(FRAME);
    for (let i = 0; i < FRAME; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FRAME);
  }
  return window;
}

/**
 * Stretch planar audio to `outLength` frames without changing pitch. `input` must cover the whole source
 * range; speed = input length / output length. Near-unity ratios and very short inputs fall back to
 * resampling, which is inaudible there.
 */
export function timeStretch(input: Float32Array[], outLength: number): Float32Array[] {
  const inLength = input[0]?.length ?? 0;
  if (outLength <= 0) return input.map(() => new Float32Array(0));
  if (inLength === 0) return input.map(() => new Float32Array(outLength));
  const speed = inLength / outLength;
  if (Math.abs(speed - 1) < 0.015 || inLength < FRAME * 2 || outLength < FRAME * 2) return input.map((ch) => resample(ch, outLength));
  const w = hann();
  const channels = input.length;
  const out = input.map(() => new Float32Array(outLength + FRAME));
  const norm = new Float32Array(outLength + FRAME);
  // Mono guide signal for the similarity search.
  const guide = new Float32Array(inLength);
  for (const ch of input) for (let i = 0; i < inLength; i++) guide[i] += ch[i] / channels;
  let previous = 0; // analysis position of the previous frame
  for (let outPos = 0, k = 0; outPos < outLength; outPos += HOP, k++) {
    const nominal = Math.round(k * HOP * speed);
    let best = Math.min(Math.max(0, nominal), Math.max(0, inLength - FRAME));
    if (k > 0) {
      // Find the offset whose start best continues the previous frame's natural continuation.
      const target = previous + HOP;
      let bestScore = -Infinity;
      const lo = Math.max(0, nominal - SEARCH), hi = Math.min(inLength - FRAME, nominal + SEARCH);
      for (let cand = lo; cand <= hi; cand += 4) {
        let score = 0;
        for (let i = 0; i < HOP; i += 8) {
          const a = target + i < inLength ? guide[target + i] : 0;
          score += a * guide[cand + i];
        }
        if (score > bestScore) { bestScore = score; best = cand; }
      }
      if (lo > hi) best = Math.min(Math.max(0, nominal), Math.max(0, inLength - FRAME));
    }
    previous = best;
    for (let c = 0; c < channels; c++) {
      const src = input[c], dst = out[c];
      for (let i = 0; i < FRAME; i++) {
        const s = best + i < inLength ? src[best + i] : 0;
        dst[outPos + i] += s * w[i];
      }
    }
    for (let i = 0; i < FRAME; i++) norm[outPos + i] += w[i];
  }
  return out.map((ch) => {
    const result = new Float32Array(outLength);
    for (let i = 0; i < outLength; i++) result[i] = norm[i] > 1e-3 ? ch[i] / norm[i] : ch[i];
    return result;
  });
}
