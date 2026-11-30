import assert from "node:assert/strict";
import { test } from "node:test";

import { BREATHING, Monitor, SETTINGS, summarize } from "../app/js/engine.js";
import { butterworthLowpass4, filtfilt, findPeaks, heartRate, percentile } from "../app/js/signal.js";
import { AxisSelector } from "../app/js/respiration.js";
import { run } from "./helpers.mjs";

for (const bpm of [80, 120, 150, 180, 220]) {
  test(`heart rate estimate at ${bpm} bpm`, () => {
    const { monitor } = run([[60, true, bpm, 96]], 40);
    assert.ok(Math.abs(monitor.hr - bpm) <= 3, `got ${monitor.hr}`);
  });
}

test("heart rate is 0 for a flat signal", () => {
  assert.equal(heartRate(new Float64Array(1500).fill(20000), 100), 0);
});

test("the low-pass keeps DC and removes 30 Hz", () => {
  const sections = butterworthLowpass4(8, 100);
  const n = 1000;
  const x = Array.from({ length: n }, (_, i) => 5 + Math.sin((2 * Math.PI * 30 * i) / 100));
  const y = filtfilt(sections, x);
  const mid = y.slice(200, 800);
  assert.ok(Math.max(...mid) - Math.min(...mid) < 0.01);
  assert.ok(Math.abs(mid[300] - 5) < 1e-3);
});

test("findPeaks applies distance before prominence, as scipy does", () => {
  const x = [0, 5, 0, 4, 0, 0, 0, 3, 2.5, 3.2, 0];
  assert.deepEqual(findPeaks(x), [1, 3, 7, 9]);
  assert.deepEqual(findPeaks(x, { distance: 3 }), [1, 9]);
  assert.deepEqual(findPeaks(x, { minProminence: 3.5 }), [1, 3]);
});

test("percentile matches numpy's linear interpolation", () => {
  assert.equal(percentile([1, 2, 3, 4], 50), 2.5);
  assert.equal(percentile([1, 2, 3, 4, 5], 95), 4.8);
});

test("normal breathing raises no alarm", () => {
  const { monitor, events } = run([[120, true, 150, 96]], 120);
  assert.equal(monitor.episodes.length, 0);
  assert.ok(!events.breathing.includes(BREATHING.warning) && !events.breathing.includes(BREATHING.apnea));
  assert.ok(!events.hrAlarm.slice(-100).some(Boolean));
  assert.ok(!events.spo2Alarm.some(Boolean));
});

test("breathing rate follows the breaths", () => {
  const { monitor } = run([[120, true, 150, 96]], 60);
  assert.ok(Math.abs(monitor.breathsPerMin - 50) <= 2, `got ${monitor.breathsPerMin}`);
});

test("a 10-20 s pause warns but is not recorded", () => {
  const { monitor, events } = run([[30, true, 150, 96], [15, false, 150, 95], [30, true, 150, 96]], 75);
  assert.ok(events.breathing.includes(BREATHING.warning));
  assert.ok(!events.breathing.includes(BREATHING.apnea));
  assert.equal(monitor.episodes.length, 0);
});

test("no breath since the start raises the alarm", () => {
  const { monitor } = run([[60, false, 150, 96]], 25);
  assert.equal(monitor.breathing, BREATHING.apnea);
  assert.equal(monitor.episodes.length, 0); // nothing to close until breathing starts
});

test("a 25 s apnea is detected and recorded", () => {
  // Default scenario: 40 s of breathing, then a 25 s apnea with bradycardia and desaturation.
  const { monitor, events } = run(null, 100);
  const levels = events.breathing.filter((l) => l === BREATHING.warning || l === BREATHING.apnea);
  assert.deepEqual(levels.slice(0, 2), [BREATHING.warning, BREATHING.apnea]);
  assert.equal(events.breathing.at(-1), BREATHING.ok);
  assert.ok(events.hrAlarm.some(Boolean) && events.spo2Alarm.some(Boolean));

  assert.equal(monitor.episodes.length, 1);
  const e = monitor.episodes[0];
  assert.ok(e.pause_s >= 25 && e.pause_s <= 27, `pause ${e.pause_s}`);
  assert.ok(e.start_s >= 39 && e.start_s <= 41, `start ${e.start_s}`);
  assert.ok(e.hr_min < SETTINGS.hrLow, `hr_min ${e.hr_min}`);
  assert.ok(e.spo2_min < SETTINGS.spo2Low, `spo2_min ${e.spo2_min}`);
  assert.ok(Math.abs(Date.parse(e.started_at) - monitor.clock(e.start_s)) <= 10); // start_s is rounded to 0.01 s

  // The 15 s trend keeps each block's extremes, so the dips during the apnea survive.
  const spo2Min = Math.min(...events.trend.map((p) => p.spo2_min).filter((v) => v !== null));
  const hrMin = Math.min(...events.trend.map((p) => p.hr_min).filter((v) => v !== null));
  assert.equal(spo2Min, e.spo2_min);
  assert.ok(hrMin <= e.hr_min);
});

test("clinical alarm settings remain unchanged", () => {
  assert.equal(SETTINGS.pauseWarningS, 10);
  assert.equal(SETTINGS.pauseApneaS, 20);
  assert.equal(SETTINGS.hrLow, 100);
  assert.equal(SETTINGS.hrHigh, 180);
  assert.equal(SETTINGS.spo2Low, 80);
});

for (const [axis, rate, amplitude] of [["x", 35, 360], ["y", 50, 100], ["z", 60, 360]]) {
  test(`three-axis DSP selects ${axis.toUpperCase()} and estimates ${rate} breaths/min`, () => {
    const { monitor } = run([[35, true, 150, 96]], 30, {
      simulator: { axis, breathsPerMin: rate, amplitude, noise: amplitude === 100 ? 10 : 28 },
    });
    assert.equal(monitor.selectedAxis, axis);
    assert.ok(monitor.signalValid);
    assert.ok(Math.abs(monitor.breathsPerMin - rate) <= 8, `got ${monitor.breathsPerMin}`);
  });
}

test("sequenced missing samples invalidate respiratory quality without an apnea alarm", () => {
  const { monitor } = run([[30, false, 150, 96]], 25, { simulator: { missingEvery: 500 } });
  assert.ok(monitor.sampleErrors.missing > 0);
  assert.equal(monitor.signalValid, false);
  assert.notEqual(monitor.breathing, BREATHING.apnea);
  assert.equal(monitor.episodes.length, 0);
});

test("duplicate and out-of-order accelerometer samples are rejected", () => {
  const monitor = new Monitor();
  const sample = (seq) => `ACC: ${seq}, ${seq * 10}, 0, 0, 0`;
  monitor.feed(sample(0)); monitor.feed(sample(0)); monitor.feed(sample(2)); monitor.feed(sample(1));
  assert.equal(monitor.sampleErrors.duplicate, 1);
  assert.equal(monitor.sampleErrors.outOfOrder, 1);
  assert.equal(monitor.nChest, 2);
});

test("a stopped accelerometer stream becomes unavailable instead of aging into apnea", () => {
  const monitor = new Monitor();
  monitor.feed("ACC: 0, 0, 0, 0, 0");
  assert.equal(monitor.checkDataTimeout(performance.now() + SETTINGS.accelTimeoutMs + 1), true);
  assert.equal(monitor.signalValid, false);
  assert.equal(monitor.breathing, BREATHING.invalid);
  assert.equal(monitor.pauseS, null);
  assert.equal(monitor.episodes.length, 0);
});

test("32-bit sequence and device-time rollover preserve sample continuity", () => {
  const monitor = new Monitor();
  monitor.feed("ACC: 4294967295, 4294967290, 0, 0, 0");
  monitor.feed("ACC: 0, 4, 0, 0, 0");
  assert.equal(monitor.nChest, 2);
  assert.equal(monitor.sampleErrors.missing, 0);
  assert.equal(monitor.sampleErrors.outOfOrder, 0);
  assert.equal(monitor.sampleErrors.irregular, 0);
});

test("axis selection waits for repeated evidence before switching", () => {
  const selector = new AxisSelector();
  const scores = (x, y, z) => ({ x: { quality: x }, y: { quality: y }, z: { quality: z } });
  assert.equal(selector.choose(scores(0.8, 0.4, 0.2)), "x");
  assert.equal(selector.choose(scores(0.5, 0.9, 0.2)), "x");
  assert.equal(selector.choose(scores(0.5, 0.9, 0.2)), "x");
  assert.equal(selector.choose(scores(0.5, 0.9, 0.2)), "y");
  assert.equal(selector.choose(scores(0.8, 0.7, 0.2)), "y");
});

test("irregular timestamps restart analysis and motion artifacts do not alone confirm no-breath", () => {
  const interrupted = run([[30, false, 150, 96]], 20, { simulator: { irregular: true } }).monitor;
  assert.ok(interrupted.sampleErrors.irregular > 0);
  assert.equal(interrupted.signalValid, false);
  assert.notEqual(interrupted.breathing, BREATHING.apnea);

  const artifact = run([[40, true, 150, 96]], 32, { simulator: { motionArtifact: true } }).monitor;
  assert.notEqual(artifact.breathing, BREATHING.apnea);
});

test("the summary covers only the chosen window", () => {
  const { monitor } = run(null, 200);
  assert.equal(monitor.episodes.length, 2);
  const now = monitor.clock();
  const all = summarize(monitor.episodes, monitor.trend, 30, now);
  assert.equal(all.apneas, 2);
  assert.ok(all.longestPauseS >= 25);
  assert.ok(all.spo2Min < SETTINGS.spo2Low && all.hrMin < SETTINGS.hrLow && all.hrMax >= 140);
  // A window that starts after the first episode only sees the second.
  const recent = summarize(monitor.episodes, monitor.trend, (now - Date.parse(monitor.episodes[1].started_at) + 1000) / 60000, now);
  assert.equal(recent.apneas, 1);
  const empty = summarize([], [], 30, now);
  assert.deepEqual(empty, { apneas: 0, longestPauseS: null, hrMin: null, hrMax: null, spo2Min: null });
});
