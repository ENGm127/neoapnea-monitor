// The monitor: turns serial lines into waveforms, vital signs, alarms and
// apnea episodes. Pure logic with no DOM, shared by the app, the tests and
// the README figures.

import { parseAcceleration, parseFrame, parseSpo2 } from "./protocol.js";
import { butterworthLowpass4, filtfilt, heartRate } from "./signal.js";
import { AxisSelector, RESPIRATION, analyzeAxis } from "./respiration.js";

export const SETTINGS = {
  fsChest: 100,             // MPU-6050 samples per second
  fsPpg: 100,               // PPG samples per second
  respirationWindowS: RESPIRATION.windowS,
  accelTimeoutMs: 250,      // 25 missed 100 Hz sample periods invalidate current data
  pauseWarningS: 10,        // warning after this long without detected chest movement
  pauseApneaS: 20,          // operational no-breath alarm; longer pauses are recorded
  hrLow: 100,               // heart-rate alarm limits, bpm
  hrHigh: 180,
  spo2Low: 80,              // SpO2 alarm limit, %
  windowS: 15,              // seconds of signal shown and used for heart rate
  trendEveryS: 15,          // a heart-rate and SpO2 trend point is stored every 15 s
  ppgCutoffHz: 8,           // low-pass applied to the pulse wave
};

/** Breathing alarm levels, in increasing order of urgency. */
export const BREATHING = { ok: "ok", warning: "warning", apnea: "apnea", invalid: "invalid" };

const mean = (v) => v.reduce((a, b) => a + b, 0) / v.length;

export class Monitor {
  /**
   * @param {object} settings  overrides for SETTINGS
   * @param {object} options   startedAt: wall-clock ms of the start of monitoring
   */
  constructor(settings = {}, { startedAt = Date.now() } = {}) {
    this.s = { ...SETTINGS, ...settings };
    this.startedAt = startedAt;
    this.sections = butterworthLowpass4(this.s.ppgCutoffHz, this.s.fsPpg);
    this.listeners = {};
    this.reset();
  }

  reset() {
    // Last windowS seconds of signal
    this.chest = [];
    this.chestT = [];
    this.ppg = [];
    this.ppgT = [];
    this.ppgShown = [];
    this.nChest = 0;
    this.axes = { x: [], y: [], z: [] };
    this.axisT = [];
    this.axisResults = { x: null, y: null, z: null };
    this.selectedAxis = null;
    this.axisSelector = new AxisSelector();
    this.lastSequence = null;
    this.lastDeviceMs = null;
    this.lastSampleTimeS = null;
    this.sampleErrors = { missing: 0, duplicate: 0, outOfOrder: 0, irregular: 0 };
    this.signalValid = false;
    this.timelineS = 0;
    this.lastDetectedSample = -1;
    this.respirationStartT = null;
    this.apneaPending = false;
    this.nPpg = 0;
    // Latest values
    this.hr = 0;              // 0 until the first full window
    this.spo2 = null;         // null until the sensor reports a valid value
    this.breathing = BREATHING.ok;
    this.hrAlarm = false;
    this.spo2Alarm = false;
    this.lastBreath = null;   // time of last accepted respiratory cycle
    // One value per frame (0.25 s) for the whole session
    this.hrHistory = [];
    this.spo2History = [];
    this.trend = [];
    this.episodes = [];
    this.frames = 0;
  }

  on(event, fn) {
    (this.listeners[event] ||= []).push(fn);
    return this;
  }

  emit(event, payload) {
    for (const fn of this.listeners[event] || []) fn(payload);
  }

  /** Seconds of signal received. */
  get elapsed() {
    return this.timelineS;
  }

  /** Wall-clock ms at `seconds` since the start of monitoring. */
  clock(seconds = this.elapsed) {
    return this.startedAt + seconds * 1000;
  }

  /** Seconds since the last detected respiratory cycle, while signal quality is valid. */
  get pauseS() {
    if (!this.signalValid) return null;
    const anchor = this.lastBreath ?? this.respirationStartT;
    return anchor === null ? null : this.elapsed - anchor;
  }

  /** Current FFT/peak respiratory-rate estimate, or null until signal quality is adequate. */
  get breathsPerMin() {
    if (this.elapsed < 10) return null;
    if (!this.signalValid || this.selectedAxis === null) return null;
    const rate = this.axisResults[this.selectedAxis]?.rate;
    return rate === null || rate === undefined ? null : Math.round(rate);
  }

  /** Feeds one line from the device. Returns "frame", "spo2" or null if it was ignored. */
  feed(line) {
    line = line.trim();
    const acceleration = parseAcceleration(line);
    if (acceleration) {
      this.processAcceleration(acceleration);
      return "acceleration";
    }
    const frame = parseFrame(line);
    if (frame) {
      if (frame.chest.length) this.processFrame(frame.chest, frame.ppg);
      else this.processPpg(frame.ppg);
      return "frame";
    }
    const spo2 = parseSpo2(line);
    if (spo2) {
      // The SparkFun algorithm reports -999 or implausible values when it has no reading.
      if (spo2.valid && spo2.value > 60 && spo2.value <= 100) this.spo2 = spo2.value;
      return "spo2";
    }
    return null;
  }

  processFrame(chestSamples, ppgSamples) {
    // Old integrated firmware frames cannot provide verified three-axis timing.
    for (const v of chestSamples) {
      this.chest.push(v);
      this.chestT.push(this.timelineS);
      this.timelineS += 1 / 8; // legacy frame stream carried 8 z-only samples/s
      this.nChest++;
    }
    this.signalValid = false;
    this.setBreathing(BREATHING.invalid);
    this.processPpg(ppgSamples);
  }

  processPpg(ppgSamples) {
    const s = this.s;
    for (const v of ppgSamples) {
      this.ppg.push(v);
      this.ppgT.push(this.nPpg / s.fsPpg);
      this.nPpg++;
    }
    const windowFull = this.ppg.length >= s.fsPpg * s.windowS;
    const trim = (arr, n) => { if (arr.length > n) arr.splice(0, arr.length - n); };
    trim(this.chest, s.fsChest * s.windowS);
    trim(this.chestT, s.fsChest * s.windowS);
    trim(this.ppg, s.fsPpg * s.windowS);
    trim(this.ppgT, s.fsPpg * s.windowS);

    if (windowFull) {
      const filtered = filtfilt(this.sections, this.ppg);
      this.ppgShown = Array.from(filtered);
      this.hr = heartRate(filtered, s.fsPpg);
      this.hrAlarm = this.hr < s.hrLow || this.hr > s.hrHigh;
    } else {
      this.ppgShown = this.ppg.slice();
    }
    this.spo2Alarm = this.spo2 !== null && this.spo2 < s.spo2Low;
    this.hrHistory.push(windowFull ? this.hr : 0);
    this.spo2History.push(this.spo2);
    this.frames++;

    if (windowFull && this.frames % Math.max(1, Math.round(s.trendEveryS * 4)) === 0) this.storeTrend();
    this.emit("frame", this);
  }

  processAcceleration({ sequence, timeMs, axes }) {
    let sampleIntervalMs = 10;
    if (this.lastSequence !== null) {
      const sequenceDelta = (sequence - this.lastSequence + 0x100000000) % 0x100000000;
      if (sequenceDelta === 0) { this.sampleErrors.duplicate++; return; }
      if (sequenceDelta > 0x7fffffff) { this.sampleErrors.outOfOrder++; return; }
      sampleIntervalMs = (timeMs - this.lastDeviceMs + 0x100000000) % 0x100000000;
      if (sequenceDelta !== 1 || sampleIntervalMs < 8 || sampleIntervalMs > 12) {
        if (sequenceDelta > 1) this.sampleErrors.missing += sequenceDelta - 1;
        this.sampleErrors.irregular++;
        this.resetRespiratoryWindow();
        this.signalValid = false;
        this.setBreathing(BREATHING.invalid);
      }
    }
    this.lastSequence = sequence;
    this.lastDeviceMs = timeMs;
    this.lastSampleWallMs = performance.now();
    const t = this.lastSampleTimeS === null ? 0 : this.lastSampleTimeS + sampleIntervalMs / 1000;
    this.lastSampleTimeS = t;
    if (this.respirationStartT === null) this.respirationStartT = t;
    this.timelineS = Math.max(this.timelineS, t);
    const cap = Math.round(this.s.fsChest * this.s.respirationWindowS);
    this.axisT.push(t);
    for (const axis of ["x", "y", "z"]) {
      this.axes[axis].push(axes[axis]);
      if (this.axes[axis].length > cap) this.axes[axis].shift();
    }
    if (this.axisT.length > cap) this.axisT.shift();
    this.nChest++;
    if (this.axes.x.length === cap && this.nChest % Math.round(this.s.fsChest * RESPIRATION.updateS) === 0) {
      for (const axis of ["x", "y", "z"]) this.axisResults[axis] = analyzeAxis(this.axes[axis], this.s.fsChest);
      this.selectedAxis = this.axisSelector.choose(this.axisResults);
      const quiet = ["x", "y", "z"].every((axis) => this.axisResults[axis].rawSpread <= Math.max(1, this.axisResults[axis].rawNoiseAmplitude * RESPIRATION.quietNoiseRatio));
      if (this.selectedAxis === null && quiet) {
        // With continuous sequenced samples, a quiet chest is evidence of no
        // detected movement. Choose the least noisy axis; do not use this path
        // after a communication gap because the window has been reset.
        this.selectedAxis = ["x", "y", "z"].sort((a, b) => this.axisResults[a].spread - this.axisResults[b].spread)[0];
        this.axisSelector.selected = this.selectedAxis;
      }
      if (this.selectedAxis) {
        const result = this.axisResults[this.selectedAxis];
        this.signalValid = result.quality >= RESPIRATION.minimumQuality || quiet;
        this.chest = this.axes[this.selectedAxis].slice();
        this.chestT = this.axisT.slice();
        if (result.quality >= RESPIRATION.minimumQuality) this.detectRespiratoryCycles(result);
      } else this.signalValid = false;
    }
    this.timelineS = Math.max(this.timelineS, t + 1 / this.s.fsChest);
    if (!this.signalValid) this.setBreathing(BREATHING.invalid);
    else this.updatePauseState(t);
    this.emit("frame", this);
  }

  /** Mark a stopped accelerometer stream unavailable instead of extending an apnea by timeout. */
  checkDataTimeout(nowMs = performance.now()) {
    if (this.lastSampleWallMs === null || this.lastSampleWallMs === undefined) return false;
    if (nowMs - this.lastSampleWallMs <= this.s.accelTimeoutMs) return false;
    this.lastSampleWallMs = null;
    this.signalValid = false;
    this.resetRespiratoryWindow();
    this.setBreathing(BREATHING.invalid);
    this.emit("frame", this);
    return true;
  }

  resetRespiratoryWindow() {
    this.axes = { x: [], y: [], z: [] };
    this.axisT = [];
    this.axisResults = { x: null, y: null, z: null };
    this.selectedAxis = null;
    this.axisSelector = new AxisSelector();
    this.lastBreath = null;
    this.respirationStartT = null;
    this.apneaPending = false;
    this.lastDetectedSample = this.nChest;
  }

  detectRespiratoryCycles(result) {
    const base = this.nChest - this.axes[this.selectedAxis].length;
    for (const peak of result.peaks) {
      const index = base + peak;
      if (index <= this.lastDetectedSample) continue;
      const t = this.axisT[peak];
      this.lastDetectedSample = index;
      if (this.apneaPending && this.lastBreath !== null) this.recordEpisode(this.lastBreath, t - this.lastBreath, t);
      this.apneaPending = false;
      this.lastBreath = t;
      this.setBreathing(BREATHING.ok);
    }
  }

  updatePauseState(t) {
    const anchor = this.lastBreath ?? this.respirationStartT;
    if (anchor === null) return;
    const pause = t - anchor;
    if (pause > this.s.pauseApneaS) { this.apneaPending = true; this.setBreathing(BREATHING.apnea); }
    else if (pause > this.s.pauseWarningS) this.setBreathing(BREATHING.warning);
  }

  setBreathing(level) {
    if (level !== this.breathing) {
      this.breathing = level;
      this.emit("breathing", level);
    }
  }

  /** Summarises an apnea that started at `start` s and lasted `pause` s, ending at `end` s. */
  recordEpisode(start, pause, end) {
    const perS = 4; // HR and SpO2 history is sampled once per 0.25 s PPG frame
    const first = Math.floor(start * perS);
    const last = Math.floor(end * perS) + 1;
    const hr = this.hrHistory.slice(first, last).filter((h) => h > 0);
    const spo2 = this.spo2History.slice(first, last).filter((v) => v !== null);
    const episode = {
      number: this.episodes.length + 1,
      started_at: new Date(this.clock(start)).toISOString(),
      start_s: Math.round(start * 100) / 100,
      pause_s: Math.round(pause * 100) / 100,
      hr_min: hr.length ? Math.min(...hr) : null,
      hr_max: hr.length ? Math.max(...hr) : null,
      hr_mean: hr.length ? Math.trunc(mean(hr)) : null,
      spo2_min: spo2.length ? Math.min(...spo2) : null,
      spo2_mean: spo2.length ? Math.trunc(mean(spo2)) : null,
    };
    this.episodes.push(episode);
    this.emit("episode", episode);
  }

  /** Stores the latest values and the extremes of the last trendEveryS seconds. */
  storeTrend() {
    const block = Math.round(this.s.trendEveryS * 4);
    const hr = this.hrHistory.slice(-block).filter((h) => h > 0);
    const spo2 = this.spo2History.slice(-block).filter((v) => v !== null);
    const point = {
      at: new Date(this.clock()).toISOString(),
      t_s: this.elapsed,
      hr: this.hr || null,
      hr_min: hr.length ? Math.min(...hr) : null,
      hr_max: hr.length ? Math.max(...hr) : null,
      spo2: this.spo2,
      spo2_min: spo2.length ? Math.min(...spo2) : null,
    };
    this.trend.push(point);
    this.emit("trend", point);
  }
}

/**
 * Summary of the episodes and trend points from the last `minutes`, ending at `now` (ms).
 * Values are null when there is nothing to summarise.
 */
export function summarize(episodes, trend, minutes, now) {
  const since = now - minutes * 60 * 1000;
  const inWindow = (iso) => {
    const t = Date.parse(iso);
    return t >= since && t <= now;
  };
  const eps = episodes.filter((e) => inWindow(e.started_at));
  const pts = trend.filter((p) => inWindow(p.at));
  const hrMins = pts.map((p) => p.hr_min ?? p.hr).filter((v) => v > 0);
  const hrMaxs = pts.map((p) => p.hr_max ?? p.hr).filter((v) => v > 0);
  const spo2Mins = pts.map((p) => p.spo2_min ?? p.spo2).filter((v) => v !== null && v !== undefined);
  return {
    apneas: eps.length,
    longestPauseS: eps.length ? Math.max(...eps.map((e) => e.pause_s)) : null,
    hrMin: hrMins.length ? Math.min(...hrMins) : null,
    hrMax: hrMaxs.length ? Math.max(...hrMaxs) : null,
    spo2Min: spo2Mins.length ? Math.min(...spo2Mins) : null,
  };
}
