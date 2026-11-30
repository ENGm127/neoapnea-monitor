/*
 * NeoApnea Monitor research-prototype firmware for Arduino Mega 2560.
 * The MPU-6050 FIFO supplies timestamped raw X/Y/Z acceleration at 100 Hz;
 * respiratory processing remains in the browser. MAX30102 acquisition and
 * its existing 200 Hz / 2-sample averaging setup are retained.
 *
 * MPU-6050: address 0x68; DLPF_CFG=4 (21 Hz accel bandwidth), SMPLRT_DIV=9
 * (1 kHz internal rate / (1 + 9) = 100 Hz with DLPF enabled), ±2 g.
 * FIFO is used so sensor acquisition continues during serial or PPG work.
 * Mega and MAX30102 share the I2C bus (SDA 20, SCL 21).
 *
 * Serial at 115200 baud:
 *   ACC: sequence, millis, ax, ay, az    each 10 ms
 *   PPG: 1, red0 ... red24, 1            each 0.25 s
 *   SPO2= value, valid                   each 100 averaged PPG samples
 * Legacy Buffer lines remain accepted by the browser parser.
 */
#include <Wire.h>
#include "MAX30105.h"
#include "spo2_algorithm.h"

const uint8_t MPU = 0x68;
const uint8_t PPG_PER_FRAME = 25;
const uint16_t SPO2_WINDOW = 100;
const uint32_t SERIAL_BAUD = 115200;
const uint8_t REG_FIFO_EN = 0x23;
const uint8_t REG_USER_CTRL = 0x6A;
const uint8_t REG_PWR_MGMT_1 = 0x6B;
const uint8_t REG_CONFIG = 0x1A;
const uint8_t REG_SMPLRT_DIV = 0x19;
const uint8_t REG_ACCEL_CONFIG = 0x1C;
const uint8_t REG_INT_STATUS = 0x3A;
const uint8_t REG_FIFO_COUNT_H = 0x72;
const uint8_t REG_FIFO_R_W = 0x74;

MAX30105 oximeter;
uint32_t redSamples[PPG_PER_FRAME];
uint32_t redWindow[SPO2_WINDOW];
uint32_t irWindow[SPO2_WINDOW];
uint8_t ppgCount = 0;
uint16_t windowCount = 0;
uint32_t sequenceNumber = 0;
int32_t spo2;
int8_t spo2Valid;
int32_t heartRate;
int8_t heartRateValid;

bool writeMpu(uint8_t reg, uint8_t value) {
  Wire.beginTransmission(MPU);
  Wire.write(reg);
  Wire.write(value);
  return Wire.endTransmission() == 0;
}

uint8_t readMpu(uint8_t reg) {
  Wire.beginTransmission(MPU);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0) return 0;
  Wire.requestFrom(MPU, (uint8_t)1);
  return Wire.available() ? Wire.read() : 0;
}

uint16_t fifoBytes() {
  Wire.beginTransmission(MPU);
  Wire.write(REG_FIFO_COUNT_H);
  if (Wire.endTransmission(false) != 0) return 0;
  Wire.requestFrom(MPU, (uint8_t)2);
  if (Wire.available() < 2) return 0;
  return ((uint16_t)Wire.read() << 8) | Wire.read();
}

bool readFifoAcceleration(int16_t &ax, int16_t &ay, int16_t &az) {
  Wire.beginTransmission(MPU);
  Wire.write(REG_FIFO_R_W);
  if (Wire.endTransmission(false) != 0) return false;
  Wire.requestFrom(MPU, (uint8_t)6);
  if (Wire.available() < 6) return false;
  ax = (int16_t)(((uint16_t)Wire.read() << 8) | Wire.read());
  ay = (int16_t)(((uint16_t)Wire.read() << 8) | Wire.read());
  az = (int16_t)(((uint16_t)Wire.read() << 8) | Wire.read());
  return true;
}

void resetFifo() {
  writeMpu(REG_USER_CTRL, 0x44); // FIFO enable plus reset
  writeMpu(REG_USER_CTRL, 0x40);
}

void emitAcceleration() {
  // Drain buffered sensor readings promptly. A FIFO overrun creates an explicit
  // sequence gap; the browser invalidates its respiratory window on that gap.
  const uint8_t status = readMpu(REG_INT_STATUS);
  if (status & 0x10) {
    uint16_t lostEstimate = fifoBytes() / 6;
    if (lostEstimate == 0) lostEstimate = 1;
    sequenceNumber += lostEstimate;
    resetFifo();
  }
  uint16_t bytes = fifoBytes();
  uint32_t sampleTimeMs = millis() - (uint32_t)((bytes / 6 > 0 ? bytes / 6 - 1 : 0) * 10UL);
  while (bytes >= 6) {
    int16_t ax, ay, az;
    if (!readFifoAcceleration(ax, ay, az)) break;
    Serial.print(F("ACC: "));
    Serial.print(sequenceNumber++);
    Serial.print(F(", "));
    Serial.print(sampleTimeMs);
    sampleTimeMs += 10;
    Serial.print(F(", "));
    Serial.print(ax); Serial.print(F(", "));
    Serial.print(ay); Serial.print(F(", "));
    Serial.println(az);
    bytes -= 6;
  }
}

void emitPpgFrame() {
  Serial.print(F("PPG: 1"));
  for (uint8_t i = 0; i < PPG_PER_FRAME; i++) {
    Serial.print(F(", "));
    Serial.print(redSamples[i]);
  }
  Serial.println(F(", 1"));
}

void setup() {
  Serial.begin(SERIAL_BAUD);
  Wire.begin();
  Wire.setClock(400000);

  // Wake, choose the X-gyro PLL clock, DLPF_CFG 4, 100 Hz, ±2 g, accel FIFO.
  writeMpu(REG_PWR_MGMT_1, 0x01);
  delay(10);
  const bool mpuReady = writeMpu(REG_CONFIG, 0x04) &&
    writeMpu(REG_SMPLRT_DIV, 9) && writeMpu(REG_ACCEL_CONFIG, 0x00) &&
    writeMpu(REG_FIFO_EN, 0x08) && writeMpu(REG_USER_CTRL, 0x40);
  Serial.println(mpuReady ? F("Accelerometer ready") : F("Accelerometer configuration failed"));

  if (!oximeter.begin(Wire, I2C_SPEED_FAST)) Serial.println(F("Pulse oximeter not found"));
  else {
    Serial.println(F("Pulse oximeter ready"));
    byte ledBrightness = 60;
    byte sampleAverage = 2;
    byte ledMode = 2;
    byte sampleRate = 200;
    int pulseWidth = 69;
    int adcRange = 4096;
    oximeter.setup(ledBrightness, sampleAverage, ledMode, sampleRate, pulseWidth, adcRange);
  }
}

void loop() {
  emitAcceleration();
  oximeter.check();
  while (oximeter.available()) {
    const uint32_t red = oximeter.getFIFORed();
    const uint32_t ir = oximeter.getFIFOIR();
    redSamples[ppgCount++] = red;
    redWindow[windowCount] = red;
    irWindow[windowCount] = ir;
    oximeter.nextSample();

    if (ppgCount == PPG_PER_FRAME) {
      emitPpgFrame();
      ppgCount = 0;
    }
    if (++windowCount == SPO2_WINDOW) {
      maxim_heart_rate_and_oxygen_saturation(irWindow, SPO2_WINDOW, redWindow, &spo2, &spo2Valid,
                                             &heartRate, &heartRateValid);
      windowCount = 0;
      Serial.print(F("SPO2= "));
      Serial.print(spo2, DEC);
      Serial.print(F(", "));
      Serial.println(spo2Valid, DEC);
    }
  }
  // Drain accelerometer FIFO again after PPG work, including the occasional
  // windowed SpO2 calculation, so foreground processing never loses samples.
  emitAcceleration();
}
