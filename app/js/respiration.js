// Browser-side respiratory analysis for 100 Hz, three-axis MPU-6050 samples.
// Parameters are engineering starting points; recorded-signal validation is
// required before interpreting quality or rate clinically.
import { butterworthLowpass4, filtfilt, findPeaks, median, percentile } from "./signal.js";

export const RESPIRATION = Object.freeze({
  sampleHz: 100,
  windowS: 12,              // 0.083 Hz FFT bins (~5 breaths/min), 0.25 s updates
  updateS: 0.25,
  sgWindow: 11,             // quadratic SG smoother; 110 ms local smoothing
  highpassHz: 0.15,          // keeps components below 30 breaths/min
  lowpassHz: 2.0,            // suppresses high-frequency movement/noise
  searchMinHz: 0.2,          // engineering analysis band, not a clinical rate range
  searchMaxHz: 2.0,
  minimumQuality: 0.38,      // initial score gate; tune against recorded signals
  quietNoiseRatio: 5,        // continuous low-motion window heuristic
  peakNoiseMultiplier: 2,
  peakSpreadFraction: 0.2,
  minimumPeakGapS: 0.55,     // DSP refractory interval, not a clinical threshold
  switchMargin: 1.35,        // new-axis score must exceed incumbent by 35%
  switchWindows: 3,
});

// Savitzky-Golay coefficients for an 11-point, second-order centered fit.
const SG = [-36, 9, 44, 69, 84, 89, 84, 69, 44, 9, -36].map((v) => v / 429);

function smooth(x) {
  const half = SG.length >> 1;
  const out = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) {
    let v = 0;
    for (let k = -half; k <= half; k++) v += x[Math.max(0, Math.min(x.length - 1, i + k))] * SG[k + half];
    out[i] = v;
  }
  return out;
}

function highpass2(cutoff, fs) {
  const w = 2 * Math.PI * cutoff / fs, c = Math.cos(w), alpha = Math.sin(w) / Math.SQRT2;
  const a0 = 1 + alpha;
  return [{ b0: (1 + c) / 2 / a0, b1: -(1 + c) / a0, b2: (1 + c) / 2 / a0,
    a1: -2 * c / a0, a2: (1 - alpha) / a0 }];
}

function fftPower(samples) {
  let n = 1;
  while (n < samples.length) n <<= 1;
  const re = new Float64Array(n), im = new Float64Array(n);
  // Hann taper avoids edge discontinuities; zero padding refines peak location.
  for (let i = 0; i < samples.length; i++) re[i] = samples[i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (samples.length - 1)));
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = -2 * Math.PI / len, wr0 = Math.cos(angle), wi0 = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let wr = 1, wi = 0;
      for (let j = 0; j < len / 2; j++) {
        const even = i + j, odd = even + len / 2;
        const tr = wr * re[odd] - wi * im[odd], ti = wr * im[odd] + wi * re[odd];
        re[odd] = re[even] - tr; im[odd] = im[even] - ti;
        re[even] += tr; im[even] += ti;
        [wr, wi] = [wr * wr0 - wi * wi0, wr * wi0 + wi * wr0];
      }
    }
  }
  return { re, im, n };
}

export function analyzeAxis(input, fs = RESPIRATION.sampleHz) {
  if (input.length < Math.round(RESPIRATION.windowS * fs)) return { quality: 0, rate: null, peaks: [], filtered: [] };
  const raw = Float64Array.from(input);
  const rawSpread = percentile(raw, 95) - percentile(raw, 5);
  const rawDifferences = [];
  for (let i = 1; i < raw.length; i++) rawDifferences.push(Math.abs(raw[i] - raw[i - 1]));
  const rawNoiseAmplitude = median(rawDifferences) * 1.4826 / Math.SQRT2;
  // Remove gravity and slow placement drift before smoothing and zero-phase band limiting.
  const avg = raw.reduce((a, b) => a + b, 0) / raw.length;
  for (let i = 0; i < raw.length; i++) raw[i] -= avg;
  const sg = smooth(raw);
  const band = filtfilt(highpass2(RESPIRATION.highpassHz, fs), sg, 60);
  const filtered = filtfilt(butterworthLowpass4(RESPIRATION.lowpassHz, fs), band, 60);

  const { re, im, n } = fftPower(filtered);
  const df = fs / n, lo = Math.ceil(RESPIRATION.searchMinHz / df), hi = Math.min(Math.floor(RESPIRATION.searchMaxHz / df), n >> 1);
  const powers = [];
  for (let k = lo; k <= hi; k++) powers.push({ k, p: re[k] ** 2 + im[k] ** 2 });
  powers.sort((a, b) => b.p - a.p);
  const best = powers[0];
  const noise = median(powers.map((v) => v.p)) || 1;
  const freq = best ? best.k * df : 0;
  const rate = freq * 60;

  const spread = percentile(filtered, 95) - percentile(filtered, 5);
  const differences = [];
  for (let i = 1; i < filtered.length; i++) differences.push(Math.abs(filtered[i] - filtered[i - 1]));
  const noiseAmp = median(differences) * 1.4826 / Math.SQRT2;
  const prominence = Math.max(rawNoiseAmplitude * RESPIRATION.peakNoiseMultiplier, spread * RESPIRATION.peakSpreadFraction);
  const peaks = findPeaks(filtered, { distance: Math.round(RESPIRATION.minimumPeakGapS * fs), minProminence: prominence });
  const intervals = peaks.slice(1).map((p, i) => (p - peaks[i]) / fs);
  const consistent = intervals.length > 1 ? 1 / (1 + (percentile(intervals, 75) - percentile(intervals, 25)) / Math.max(0.1, median(intervals))) : 0.35;
  const spectral = Math.max(0, Math.min(1, (best?.p || 0) / (noise * 8)));
  const amplitudeRatio = rawSpread / Math.max(1, rawNoiseAmplitude);
  const amplitude = amplitudeRatio > 5 ? Math.min(1, (amplitudeRatio - 4) / 12) : 0;
  const cycleEvidence = peaks.length >= 3 ? consistent : 0.25;
  const quality = Math.max(0, Math.min(1, amplitude * (0.45 * spectral + 0.3 * consistent + 0.25 * cycleEvidence)));
  const rateFromPeaks = intervals.length ? 60 / median(intervals) : null;
  // FFT establishes the dominant periodicity; temporal cycles reject weak harmonics.
  const peakCompatible = rateFromPeaks !== null && Math.abs(rateFromPeaks - rate) <= Math.max(12, rate * 0.3);
  let correctedFreq = freq;
  if (best) {
    const harmonicBin = Math.min(hi, Math.round((2 * freq) / df));
    const harmonicPower = re[harmonicBin] ** 2 + im[harmonicBin] ** 2;
    // Correct an FFT sub-harmonic only when temporal peaks independently support it.
    if (rateFromPeaks !== null && Math.abs(rateFromPeaks - 2 * rate) <= Math.max(10, rate * 0.2) && harmonicPower >= best.p * 0.35) correctedFreq = harmonicBin * df;
  }
  const correctedRate = correctedFreq * 60;
  const resolvedRate = rateFromPeaks !== null && Math.abs(rateFromPeaks - correctedRate) <= Math.max(12, correctedRate * 0.3)
    ? 0.65 * correctedRate + 0.35 * rateFromPeaks : correctedRate;
  return { quality, rate: quality >= RESPIRATION.minimumQuality ? resolvedRate : null, peaks, filtered: Array.from(filtered),
    frequencyHz: correctedFreq, spectralProminence: best ? best.p / noise : 0, rateFromPeaks, spread,
    noiseAmplitude: noiseAmp, rawNoiseAmplitude, rawSpread, subharmonicCorrected: correctedFreq !== freq };
}

export class AxisSelector {
  constructor() { this.selected = null; this.pending = null; this.pendingCount = 0; }
  choose(results) {
    const scores = ["x", "y", "z"].map((axis) => ({ axis, score: results[axis]?.quality || 0 }));
    scores.sort((a, b) => b.score - a.score);
    const best = scores[0];
    if (this.selected === null) {
      this.selected = best.score >= RESPIRATION.minimumQuality ? best.axis : null;
      return this.selected;
    }
    const current = results[this.selected]?.quality || 0;
    if (best.axis === this.selected || best.score < Math.max(RESPIRATION.minimumQuality, current * RESPIRATION.switchMargin)) {
      this.pending = null; this.pendingCount = 0;
      return this.selected;
    }
    if (this.pending === best.axis) this.pendingCount++;
    else { this.pending = best.axis; this.pendingCount = 1; }
    if (this.pendingCount >= RESPIRATION.switchWindows) {
      this.selected = best.axis; this.pending = null; this.pendingCount = 0;
    }
    return this.selected;
  }
}
