// Lines the firmware sends over USB serial (firmware/neoapnea_monitor/neoapnea_monitor.ino):
//
//   ACC: seq, millis, ax, ay, az                 every 10 ms (new firmware)
//   PPG: 1, red0, ..., red24, 1                 every 0.25 s (new firmware)
//   Buffer: 1, az0, az1, red0, ..., red24, 1    legacy firmware
//   SPO2= <value>, <valid>                      after every 100 PPG samples
//
// Legacy frames held two Z samples and 25 PPG samples. Current accelerometer
// samples use ACC lines, and independent PPG frames keep the 1 markers.

export const FRAME_PREFIX = "Buffer: ";
export const SPO2_PREFIX = "SPO2= ";
export const FRAME_VALUES = 29;
export const CHEST_PER_FRAME = 2;
export const PPG_PER_FRAME = 25;
export const ACC_PREFIX = "ACC: ";
export const PPG_FRAME_PREFIX = "PPG: ";

const INTEGER = /^-?\d+$/;
const NUMBER = /^-?\d+(\.\d+)?$/;

/** {chest, ppg} from a frame line, or null if the line is not a complete frame. */
export function parseFrame(line) {
  const prefix = line.startsWith(PPG_FRAME_PREFIX) ? PPG_FRAME_PREFIX : FRAME_PREFIX;
  if (!line.startsWith(prefix)) return null;
  const parts = line.slice(prefix.length).split(",").map((p) => p.trim());
  if (prefix === PPG_FRAME_PREFIX) {
    if (parts.length !== PPG_PER_FRAME + 2 || !parts.every((p) => NUMBER.test(p))) return null;
    const values = parts.map(Number);
    if (values[0] !== 1 || values.at(-1) !== 1) return null;
    return { chest: [], ppg: values.slice(1, -1), legacy: false };
  }
  if (parts.length !== FRAME_VALUES || !parts.every((p) => NUMBER.test(p))) return null;
  const values = parts.map(Number);
  if (values[0] !== 1 || values[FRAME_VALUES - 1] !== 1) return null;
  return {
    chest: values.slice(1, 1 + CHEST_PER_FRAME),
    ppg: values.slice(1 + CHEST_PER_FRAME, FRAME_VALUES - 1),
  };
}

/** Timestamped, sequenced three-axis sample; rejects non-integer or out-of-range values. */
export function parseAcceleration(line) {
  if (!line.startsWith(ACC_PREFIX)) return null;
  const fields = line.slice(ACC_PREFIX.length).split(",").map((p) => p.trim());
  if (fields.length !== 5 || !fields.every((p) => INTEGER.test(p))) return null;
  const [sequence, timeMs, x, y, z] = fields.map(Number);
  if (![sequence, timeMs, x, y, z].every(Number.isSafeInteger) || sequence < 0 || timeMs < 0 || [x, y, z].some((v) => Math.abs(v) > 32768)) return null;
  return { sequence, timeMs, axes: { x, y, z } };
}

/** {value, valid} from an SpO2 line, or null if the line is malformed. */
export function parseSpo2(line) {
  if (!line.startsWith(SPO2_PREFIX)) return null;
  const parts = line.slice(SPO2_PREFIX.length).split(",").map((p) => p.trim());
  if (parts.length !== 2 || !parts.every((p) => INTEGER.test(p))) return null;
  return { value: Number(parts[0]), valid: Number(parts[1]) === 1 };
}

/** Builds a frame line; used by the simulator. */
export function formatFrame(chest, ppg) {
  return FRAME_PREFIX + [1, ...chest, ...ppg, 1].map((v) => Math.round(v)).join(", ");
}

export function formatPpgFrame(ppg) {
  return `${PPG_FRAME_PREFIX}${[1, ...ppg, 1].map((v) => Math.round(v)).join(", ")}`;
}

export function formatAcceleration(sequence, timeMs, x, y, z) {
  return `${ACC_PREFIX}${sequence}, ${timeMs}, ${Math.round(x)}, ${Math.round(y)}, ${Math.round(z)}`;
}

export function formatSpo2(value, valid = true) {
  return `${SPO2_PREFIX}${Math.round(value)}, ${valid ? 1 : 0}`;
}
