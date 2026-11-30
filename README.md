<p align="center">
  <img src="docs/img/banner.png" alt="NeoApnea Monitor research prototype: synthetic chest-motion and pulse signals during a simulated pause in detected movement." width="100%">
</p>

<p align="center">
  <a href="https://abrilcode.github.io/neoapnea-monitor/"><b>Live demo</b></a> ·
  <a href="#hardware">Hardware</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#serial-protocol">Serial protocol</a> ·
  <a href="#limitations">Limitations</a>
</p>

<p align="center">
  <a href="https://github.com/abrilcode/neoapnea-monitor/actions/workflows/test.yml"><img src="https://github.com/abrilcode/neoapnea-monitor/actions/workflows/test.yml/badge.svg" alt="Tests"></a>
  <a href="https://abrilcode.github.io/neoapnea-monitor/"><img src="https://img.shields.io/badge/demo-live-1f4e9d" alt="Live demo"></a>
  <img src="https://img.shields.io/badge/board-Arduino%20Mega%202560-0f7b74" alt="Arduino Mega 2560">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-5b8bd0" alt="MIT license"></a>
</p>

NeoApnea Monitor is a browser-based research prototype for exploring chest movement, heart rate and oxygen saturation signals. The specified target population is full-term newborn infants after the first 24 hours following birth. An accelerometer and pulse oximeter feed an Arduino Mega; the browser plots the signals, sounds operational alarms and records extended pauses in detected chest movement.

It started as a student project and was rebuilt in 2026 for public release.

> [!WARNING]
> NeoApnea Monitor is a research prototype, not a medical device. It has been tested on a bench rig and with simulated signals, never on an infant. Do not use it to monitor a patient.

## Try it

Open the **[live demo](https://abrilcode.github.io/neoapnea-monitor/)**. Nothing to install, and no hardware needed: the built-in simulator plays a 100 s loop of normal breathing, a 25 s apnea in which the heart rate falls to 80 bpm and SpO2 to 76 %, and recovery. Set the speed to 4× to reach the first apnea in about 15 s.

<p align="center">
  <img src="docs/img/app-screenshot.png" alt="The monitor during a simulated apnea: the three alarms are red, the chest trace has been flat for 24.9 s, heart rate 93 bpm, SpO2 77 %; panels A to D." width="100%">
</p>
<p align="center"><sub><b>Figure 1.</b> The monitor during a simulated apnea. (A) Chest motion in g, flat since the last breath; (B) photoplethysmogram; (C) heart-rate and SpO₂ trend in 15 s blocks, with the apnea shaded; (D) summary and episode table.</sub></p>

To run it locally (Node 20 or later, no dependencies):

```bash
git clone https://github.com/abrilcode/neoapnea-monitor.git
cd neoapnea-monitor
node scripts/serve.mjs        # http://localhost:8000
```

Any static file server pointed at `app/` works as well, for example `python3 -m http.server --directory app 8000`.

## What it does

| | |
|---|---|
| **Breathing** | Browser-side three-axis respiratory analysis selects one stable axis. Warning after 10 s and no-breath alarm after 20 s without detected chest movement, while valid samples are present. |
| **Heart rate** | From the pulse wave: 8 Hz low-pass, peak detection, median of the last 8 beat intervals. Alarm below 100 or above 180 bpm. |
| **SpO2** | Reported by the sensor once a second. Alarm below 80 %. |
| **Episodes** | Every pause longer than 20 s is recorded when breathing resumes: length, start, heart rate (min, max, mean) and SpO2 (min, mean). |
| **Trend** | Heart rate and SpO2 every 15 s, keeping each block's extremes so a short dip is not averaged away. Summary of the last 30 min, 1 h, 12 h or 24 h. |
| **Patients** | Records per patient, kept in the browser. Export as CSV or JSON. |
| **Sound** | Optional alarm tones: one beep for a warning, three for an alarm. |

## Hardware

<p align="center">
  <img src="docs/img/system.png" alt="System overview: MPU-6050 on a chest band and MAX30102 on a finger inside the incubator, cabled to an Arduino Mega 2560 outside it, which streams over USB serial to the browser monitor, which saves episodes." width="100%">
</p>
<p align="center"><sub><b>Figure 2.</b> System overview: sensors inside the incubator, acquisition on the Arduino outside it, monitoring and records in the browser.</sub></p>

| Part | Role | Placement |
|---|---|---|
| Arduino Mega 2560 | Samples both sensors and streams them over USB | Outside the incubator |
| MPU-6050 breakout (GY-521) | 3-axis accelerometer; the browser selects the clearest axis | On a band around the chest, at the level of the diaphragm |
| MAX30102 breakout | Red and infrared PPG: the pulse wave and SpO2 | On a finger |
| USB-B cable, jumper wires | | |

Both sensors share the Mega's I2C bus: four wires each.

<p align="center">
  <img src="docs/img/wiring.png" alt="Wiring: Mega 5V, GND, SDA pin 20 and SCL pin 21 go to VCC, GND, SDA and SCL on the GY-521 (address 0x68) and VIN, GND, SDA and SCL on the MAX30102 (address 0x57)." width="100%">
</p>
<p align="center"><sub><b>Figure 3.</b> Wiring. Both sensors share the Mega's I2C bus (SDA pin 20, SCL pin 21).</sub></p>

### Flash the firmware

With the Arduino IDE: install **MPU6050** by Electronic Cats and **SparkFun MAX3010x Pulse and Proximity Sensor Library** from the Library Manager, open [`firmware/neoapnea_monitor/neoapnea_monitor.ino`](firmware/neoapnea_monitor/neoapnea_monitor.ino), select *Arduino Mega or Mega 2560* and upload.

Or with [arduino-cli](https://arduino.github.io/arduino-cli/):

```bash
arduino-cli core install arduino:avr
arduino-cli lib install "MPU6050" "SparkFun MAX3010x Pulse and Proximity Sensor Library"
arduino-cli compile --fqbn arduino:avr:mega firmware/neoapnea_monitor
arduino-cli upload  --fqbn arduino:avr:mega --port /dev/cu.usbmodem1101 firmware/neoapnea_monitor
```

### Connect

Open the app in Chrome or Edge on a desktop (Web Serial is not available in Safari or Firefox), choose **Arduino**, press **Connect** and pick the board's port. The live demo works for this too. Close the Arduino IDE's Serial Monitor first, as only one program can hold the port.

<p align="center">
  <img src="docs/img/connect.png" alt="Connecting in four steps: plug the Mega in by USB; in the monitor choose Arduino and press Connect; pick the board's port in the browser's list; the chest and pulse signals appear." width="100%">
</p>
<p align="center"><sub><b>Figure 4.</b> Connecting the Arduino over Web Serial.</sub></p>

## How it works

<p align="center">
  <img src="docs/img/detection.png" alt="Detection on the simulator: the chest trace goes flat at 40 s; the breathing alarm turns yellow at 10 s and red at 20 s; heart rate falls below 100 bpm and SpO2 below 80 %; the episode is saved when breathing resumes after 25.1 s." width="100%">
</p>
<p align="center"><sub><b>Figure 5.</b> Detection on the built-in simulator: from the chest signal to a saved apnea record.</sub></p>

The intended population specified for this prototype is full-term newborns (gestational age ≥37 weeks), with monitoring beginning after the first 24 hours following birth. Supplied reference ranges (RR 30–60 breaths/min and HR 120–160 bpm, with the stated sleep/activity context) are informational only; they do not replace operational alarm settings. The accelerometer detects chest movement, not airflow, and cannot confirm a clinical diagnosis of apnea.

Everything runs in [`app/js/engine.js`](app/js/engine.js), which has no DOM code, so the app, the tests and the figures above all use the same implementation. The figures are rendered from the monitor's output on the built-in simulator ([`docs/figures`](docs/figures)).

| Setting | Value | |
|---|---|---|
| `fsChest` | 100 Hz | MPU-6050 output rate: 1 kHz internal rate / (1 + divider 9) with DLPF enabled |
| respiratory window | 12 s | rolling FFT window; 0.083 Hz bins before zero padding (about 5 breaths/min resolution) |
| respiratory filter | 0.15–2.0 Hz | second-order high-pass plus fourth-order low-pass; lower cutoff retains slower components |
| Savitzky–Golay | 11 samples, order 2 | about 110 ms smoothing before zero-phase filtering |
| analysis update | 0.25 s | overlapping windows balance rate stability and pause response |
| FFT search | 0.2–2.0 Hz | engineering analysis band, wider than supplied RR reference values |
| quality gate | amplitude-to-noise, spectral prominence, cycle consistency; score ≥0.38 | configurable engineering heuristic; not validated on recorded newborn data |

The browser removes the per-axis mean, applies Savitzky–Golay smoothing and zero-phase Butterworth high/low-pass filters, then uses a Hann-window FFT to find the dominant frequency in each axis. Time-domain peaks use adaptive prominence from measured noise and signal spread. A doubled spectral peak is accepted as a sub-harmonic correction only when temporal peaks independently support it. The axis score combines spectral prominence, amplitude-to-noise and cycle consistency; a new axis must score at least 35% better in three consecutive windows before selection changes. The RespiRater source inspected for this adaptation uses an AccX path, Savitzky–Golay (31, order 3), a 0.5 Hz second-order high-pass, 5 s windows, a 0.5–4 Hz FFT search and peak spacing/prominence, then divides computed rates by four. That source did not implement three-axis selection or sub-harmonic correction in the inspected file; NeoApnea’s code is an independent implementation and uses lower cutoffs and a longer window for its engineering target. The 12 s window improves frequency resolution but delays initial classification; it updates at 0.25 s once full.
| `pauseWarningS` | 10 s | no detected chest movement warning |
| `pauseApneaS` | 20 s | operational no-breath alarm; longer pauses are recorded |
| `hrLow`, `hrHigh` | 100, 180 bpm | heart-rate alarm limits |
| `spo2Low` | 80 % | SpO2 alarm limit |
| `windowS` | 15 s | signal shown, and used for the heart rate |
| `trendEveryS` | 15 s | trend resolution |

Each recorded episode has these fields, in the app and in the CSV and JSON exports:

| Field | Meaning |
|---|---|
| `number` | Episode number for the patient |
| `started_at` | Start of the pause, ISO 8601 |
| `start_s` | Start, in seconds since monitoring began |
| `pause_s` | Length of the pause, s |
| `hr_min`, `hr_max`, `hr_mean` | Heart rate during the pause, bpm |
| `spo2_min`, `spo2_mean` | SpO2 during the pause, % |
| `simulated` | `true` if it came from the simulator |

## Serial protocol

<p align="center">
  <img src="docs/img/serial-frame.png" alt="Legacy integrated serial frame, retained for reference; current firmware sends accelerometer and PPG streams independently." width="100%">
</p>
<p align="center"><sub><b>Figure 6.</b> Legacy integrated frame layout for reference. Current firmware emits independent 100 Hz accelerometer records and 4 Hz PPG frames.</sub></p>

```
ACC: sequence, millis, ax, ay, az                  every 10 ms
PPG: 1, red0, red1, ..., red24, 1                 every 0.25 s
SPO2= 96, 1                                       after every 100 PPG samples
```

Text at 115200 baud, one line per message. `ACC` includes a sequence number, device timestamp and raw three-axis counts. `PPG` preserves the start/end markers and 25 red LED values but is decoupled from accelerometer timing. `SPO2` carries the value and validity flag. The browser accepts legacy `Buffer` frames but marks respiratory quality unavailable because they lack X/Y data and reliable sample timing. Sequence gaps, duplicates, out-of-order records and irregular intervals invalidate and restart the respiratory window; disconnected or invalid data are not interpreted as confirmed absent movement. The simulator produces the current format.

## Project layout

```
app/                       the monitor: a static site, no build step
  js/engine.js             protocol integration, alarms, episodes, trend
  js/respiration.js        three-axis smoothing, filtering, FFT and cycle quality
  js/signal.js             low-pass filter, peak detection, heart rate
  js/protocol.js           serial line parser
  js/simulator.js          simulated sensors
  js/serial.js             Web Serial reader
  js/store.js              patient records in localStorage, CSV and JSON export
  js/charts.js             waveforms and trend on canvas
firmware/neoapnea_monitor/ Arduino sketch
docs/figures/              sources of the images in this README
tests/                     test suite (node --test)
scripts/serve.mjs          local server
```

## Development

```bash
npm test                        # or: node --test 'tests/*.test.mjs'
node docs/figures/build.mjs     # re-render docs/img (needs Google Chrome or Chromium)
```

The tests run the simulator through the engine and check serial parsing, heart rate from 80 to 220 bpm, X/Y/Z selection, rates and low-amplitude breathing, sample loss and duplicate/out-of-order rejection, 10 s warning and 20 s event settings, episode recording, trend summaries and patient storage. Synthetic scenarios are software checks only.

## Limitations

- **No clinical validation.** The monitor was checked on a bench rig that rocks the accelerometer up and down, and with synthetic signals. Neither shows how it would perform on an infant.
- **Respiratory processing is not clinically validated.** Filter, axis-score, prominence and quality parameters are engineering starting values. They need validation against recorded signals and physical chest-motion testing; low-amplitude movement may be missed.
- **Obstructive apnea is missed.** When the airway is blocked the chest keeps moving while no air flows, so a chest-motion sensor still sees breathing.
- **SpO2 is unvalidated.** SparkFun's `maxim_heart_rate_and_oxygen_saturation()` assumes 25 samples per second but is fed 100. The MAX30102 is not a validated neonatal oximeter, and neonatal probes go on a hand or foot.
- **The pulse wave is sensitive to movement**, and so is the heart rate taken from it.
- **Firmware timing.** The MPU-6050 is configured for DLPF_CFG 4 (nominal 21 Hz accelerometer bandwidth), divider 9 and ±2 g. With the filter enabled, the 1 kHz internal sample clock yields 100 Hz. FIFO overrun creates a sequence gap; actual timing and bus behavior need bench validation.
- **Signal interpretation.** The MPU-6050 measures chest movement, not airflow; obstructive apnea with continued effort can be missed. Missing samples, motion artifact, disconnection and absence of detected movement are separate conditions.
- **Records stay in one browser.** They are kept unencrypted in `localStorage` and are lost if the browser's site data is cleared; export them to keep them.

## Next steps

- Test the heart-rate and bradycardia logic on the [PhysioNet Preterm Infant Cardio-Respiratory Signals Database](https://physionet.org/content/picsdb/) [2]: ECG and respiration from 10 preterm infants, with annotated bradycardias.
- Validate the browser DSP with recorded three-axis signals and bench-test the MPU-6050 FIFO and 100 Hz sample timing.
- Any test on infants needs approval from an ethics committee.

## References

1. Eichenwald, E. C., & Committee on Fetus and Newborn (2016). Apnea of prematurity. *Pediatrics*, 137(1), e20153757. https://doi.org/10.1542/peds.2015-3757
2. Gee, A. H., Barbieri, R., Paydarfar, D., & Indic, P. (2017). Predicting bradycardia in preterm infants using point process analysis of heart rate. *IEEE Transactions on Biomedical Engineering*, 64(9), 2300–2308. https://doi.org/10.1109/TBME.2016.2632746
3. Pullano, S. A., et al. (2017). Medical devices for pediatric apnea monitoring and therapy: past and new trends. *IEEE Reviews in Biomedical Engineering*, 10, 199–212. https://doi.org/10.1109/RBME.2017.2757899
4. Lim, K., et al. (2020). Predicting apnoeic events in preterm infants. *Frontiers in Pediatrics*, 8, 570. https://doi.org/10.3389/fped.2020.00570
5. Xu, S., et al. (2021). Wireless skin sensors for physiological monitoring of infants in low-income and middle-income countries. *The Lancet Digital Health*, 3(4), e266–e273. https://doi.org/10.1016/S2589-7500(21)00001-7
6. Yüzer, A. H., Sümbül, H., & Polat, K. (2020). A novel wearable real-time sleep apnea detection system based on the acceleration sensor. *IRBM*, 41(1), 39–47. https://doi.org/10.1016/j.irbm.2019.10.007

## Author

Abril Herrlein.

## License

Code under the [MIT license](LICENSE). The IBM Plex Sans, IBM Plex Mono and Source Serif 4 fonts in `app/fonts` are under the [SIL Open Font License 1.1](app/fonts/OFL.txt).
