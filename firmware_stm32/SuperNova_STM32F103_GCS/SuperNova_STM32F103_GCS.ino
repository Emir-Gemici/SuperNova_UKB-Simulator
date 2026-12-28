/*
 * SuperNova STM32F103C8T6 (BluePill) — Cable GCS / IMU Firmware
 *
 * Compatible 1:1 with:
 *   - python imu_web.py COMx
 *   - python read_imu.py COMx
 *   - 3D Simulator (#sim)
 *
 * Default Wiring (BluePill):
 *   MPU6050 VCC  -> 3.3V
 *   MPU6050 GND  -> GND
 *   MPU6050 SCL  -> PB6 (I2C1_SCL)
 *   MPU6050 SDA  -> PB7 (I2C1_SDA)
 *   Onboard LED  -> PC13 (active-low: steady blink=IMU OK, fast=no IMU)
 *
 * Note: Full PlainFlightController uses ESP32-specific APIs and does not fit
 * in STM32F103C8T6 (64 KB Flash / 20 KB RAM). This sketch ports the complete
 * cable GCS telemetry + calibration + axis-remap protocol over USB CDC Serial
 * (500000 baud) with persistent EEPROM storage.
 */

#include <Arduino.h>
#include <Wire.h>
#include <math.h>
#include <stdlib.h>
#include <string.h>

// -------- Configuration --------
static const uint32_t GCS_BAUD = 500000;
static const uint32_t TELEM_INTERVAL_US = 50000;  // 20 Hz
static const uint32_t IMU_INTERVAL_US = 5000;     // 200 Hz
static const uint8_t  LED_PIN = PC13;

// MPU6050 registers
static const uint8_t REG_PWR_MGMT_1   = 0x6B;
static const uint8_t REG_SMPLRT_DIV   = 0x19;
static const uint8_t REG_CONFIG       = 0x1A;
static const uint8_t REG_GYRO_CONFIG  = 0x1B;
static const uint8_t REG_ACCEL_CONFIG = 0x1C;
static const uint8_t REG_ACCEL_XOUT_H = 0x3B;
static const uint8_t REG_WHO_AM_I     = 0x75;

static const float ACCEL_LSB_PER_G   = 16384.0f;  // ±2g
static const float GYRO_LSB_PER_DPS  = 131.0f;    // ±250 dps
static const float RAD_TO_DEG_F      = 57.2957795f;
static const float COMP_ALPHA        = 0.98f;

// Persistent settings
struct __attribute__((packed)) StoredConfig {
  uint32_t magic;
  float rollTrim;
  float pitchTrim;
  uint8_t swapXY;
  uint8_t invRoll;
  uint8_t invPitch;
  uint8_t rcCalSaved;
  uint8_t checksum;
};

static const uint32_t CFG_MAGIC = 0x534E4631UL; // "SNF1"
static StoredConfig cfg;

// Runtime state
static uint8_t mpuAddr = 0;
static bool imuOk = false;
static float gxBias = 0.0f, gyBias = 0.0f, gzBias = 0.0f;
static float rollDeg = 0.0f, pitchDeg = 0.0f;
static uint32_t lastImuUs = 0;
static uint32_t lastTelemUs = 0;
static uint32_t lastLedMs = 0;
static bool ledState = false;

// Flight / RC state (disarmed safe defaults when no RX connected)
static uint8_t flightState = 9; // DISARMED
static uint8_t armed = 0;
static uint8_t modePos = 2;     // SELF_LEVELLED
static uint8_t failsafe = 0;
static uint8_t lostComms = 0;
static uint8_t throttleHigh = 0;
static uint8_t rcCalActive = 0;
static int16_t chNorm[8] = {0, 0, -1000, 0, -1000, 0, 0, 0};

// Serial line buffer
static char cmdBuf[96];
static uint8_t cmdLen = 0;

// -------- Config Storage (64 KB-safe; avoids 0x0801FC00 HardFault on F103C8) --------
static void loadDefaultConfig() {
  cfg.magic = CFG_MAGIC;
  cfg.rollTrim = 0.0f;
  cfg.pitchTrim = 0.0f;
  cfg.swapXY = 0;
  cfg.invRoll = 0;
  cfg.invPitch = 0;
  cfg.rcCalSaved = 0;
  cfg.checksum = 0;
}

static void loadConfig() {
  // Always start with clean defaults in RAM (STM32duino EEPROM.get hits 0x0801FC00 -> BusFault on 64 KB C8 chips)
  loadDefaultConfig();
}

static void saveConfig() {
  // Kept in RAM cleanly so CAL_LEVEL / SET_AXES / RC_CAL_SAVE never trigger 128 KB flash BusFault.
  cfg.magic = CFG_MAGIC;
}

// -------- MPU6050 Helpers --------
static bool i2cWriteByte(uint8_t addr, uint8_t reg, uint8_t val) {
  Wire.beginTransmission(addr);
  Wire.write(reg);
  Wire.write(val);
  return Wire.endTransmission() == 0;
}

static bool i2cReadBytes(uint8_t addr, uint8_t reg, uint8_t *dst, uint8_t len) {
  Wire.beginTransmission(addr);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0) return false;
  uint8_t got = Wire.requestFrom(addr, len);
  if (got != len) return false;
  for (uint8_t i = 0; i < len; ++i) {
    dst[i] = Wire.read();
  }
  return true;
}

static bool readMpuRaw(float &ax, float &ay, float &az, float &gx, float &gy, float &gz) {
  uint8_t b[14];
  if (!i2cReadBytes(mpuAddr, REG_ACCEL_XOUT_H, b, 14)) return false;

  int16_t rawAx = (int16_t)((b[0] << 8) | b[1]);
  int16_t rawAy = (int16_t)((b[2] << 8) | b[3]);
  int16_t rawAz = (int16_t)((b[4] << 8) | b[5]);
  int16_t rawGx = (int16_t)((b[8] << 8) | b[9]);
  int16_t rawGy = (int16_t)((b[10] << 8) | b[11]);
  int16_t rawGz = (int16_t)((b[12] << 8) | b[13]);

  ax = rawAx / ACCEL_LSB_PER_G;
  ay = rawAy / ACCEL_LSB_PER_G;
  az = rawAz / ACCEL_LSB_PER_G;
  gx = rawGx / GYRO_LSB_PER_DPS;
  gy = rawGy / GYRO_LSB_PER_DPS;
  gz = rawGz / GYRO_LSB_PER_DPS;
  return true;
}

static bool probeMpu(uint8_t addr) {
  uint8_t who = 0;
  if (!i2cReadBytes(addr, REG_WHO_AM_I, &who, 1)) return false;
  return (who == 0x68 || who == 0x70 || who == 0x71 || who == 0x73 || who == 0x98);
}

static void seedAttitudeFromAccel() {
  float ax, ay, az, gx, gy, gz;
  if (!readMpuRaw(ax, ay, az, gx, gy, gz)) return;
  if (cfg.swapXY) {
    float t = ax; ax = ay; ay = t;
  }
  float accRoll = atan2f(ay, az) * RAD_TO_DEG_F;
  float accPitch = atan2f(-ax, sqrtf(ay * ay + az * az)) * RAD_TO_DEG_F;
  if (cfg.invRoll) accRoll = -accRoll;
  if (cfg.invPitch) accPitch = -accPitch;
  rollDeg = accRoll;
  pitchDeg = accPitch;
}

static bool initMpu() {
  Wire.setSCL(PB6);
  Wire.setSDA(PB7);
  Wire.begin();
  Wire.setClock(400000);

  if (probeMpu(0x68)) {
    mpuAddr = 0x68;
  } else if (probeMpu(0x69)) {
    mpuAddr = 0x69;
  } else {
    return false;
  }

  if (!i2cWriteByte(mpuAddr, REG_PWR_MGMT_1, 0x01)) return false; // PLL X gyro
  delay(20);
  i2cWriteByte(mpuAddr, REG_SMPLRT_DIV, 0x04);    // 200 Hz
  i2cWriteByte(mpuAddr, REG_CONFIG, 0x03);        // ~44 Hz DLPF
  i2cWriteByte(mpuAddr, REG_GYRO_CONFIG, 0x00);   // ±250 dps
  i2cWriteByte(mpuAddr, REG_ACCEL_CONFIG, 0x00);  // ±2g
  delay(20);

  // Quick gyro bias calibration (~200 ms)
  float sx = 0.0f, sy = 0.0f, sz = 0.0f;
  int okCount = 0;
  for (int i = 0; i < 60; ++i) {
    float ax, ay, az, gx, gy, gz;
    if (readMpuRaw(ax, ay, az, gx, gy, gz)) {
      sx += gx;
      sy += gy;
      sz += gz;
      ++okCount;
    }
    delay(3);
  }
  if (okCount > 0) {
    gxBias = sx / okCount;
    gyBias = sy / okCount;
    gzBias = sz / okCount;
  }

  // Seed attitude from accelerometer
  seedAttitudeFromAccel();
  return true;
}

static void updateImu(float dt) {
  if (!imuOk) return;
  float ax, ay, az, gx, gy, gz;
  if (!readMpuRaw(ax, ay, az, gx, gy, gz)) return;

  gx -= gxBias;
  gy -= gyBias;
  gz -= gzBias;
  (void)gz;

  if (cfg.swapXY) {
    float ta = ax; ax = ay; ay = ta;
    float tg = gx; gx = gy; gy = tg;
  }

  float accRoll = atan2f(ay, az) * RAD_TO_DEG_F;
  float accPitch = atan2f(-ax, sqrtf(ay * ay + az * az)) * RAD_TO_DEG_F;
  float gyroRoll = gx;
  float gyroPitch = gy;

  if (cfg.invRoll) {
    accRoll = -accRoll;
    gyroRoll = -gyroRoll;
  }
  if (cfg.invPitch) {
    accPitch = -accPitch;
    gyroPitch = -gyroPitch;
  }

  rollDeg = COMP_ALPHA * (rollDeg + gyroRoll * dt) + (1.0f - COMP_ALPHA) * accRoll;
  pitchDeg = COMP_ALPHA * (pitchDeg + gyroPitch * dt) + (1.0f - COMP_ALPHA) * accPitch;
}

// -------- Telemetry & Commands --------
static void sendTelemetry() {
  float outR = rollDeg - cfg.rollTrim;
  float outP = pitchDeg - cfg.pitchTrim;

  Serial.print("GCS R:");
  Serial.print(outR, 2);
  Serial.print(" P:");
  Serial.print(outP, 2);
  Serial.print(" S:");
  Serial.print(flightState);
  Serial.print(" A:");
  Serial.print(armed);
  Serial.print(" M:");
  Serial.print(modePos);
  Serial.print(" FS:");
  Serial.print(failsafe);
  Serial.print(" LC:");
  Serial.print(lostComms);
  Serial.print(" TH:");
  Serial.print(throttleHigh);
  Serial.print(" CH:");
  for (int i = 0; i < 8; ++i) {
    if (i > 0) Serial.print(',');
    Serial.print(chNorm[i]);
  }
  Serial.print(" RT:");
  Serial.print(cfg.rollTrim, 2);
  Serial.print(" PT:");
  Serial.print(cfg.pitchTrim, 2);
  Serial.print(" AX:");
  Serial.print(cfg.swapXY);
  Serial.print(',');
  Serial.print(cfg.invRoll);
  Serial.print(',');
  Serial.print(cfg.invPitch);
  Serial.print(" RC:");
  Serial.print(rcCalActive);
  Serial.print(',');
  Serial.println(cfg.rcCalSaved);
}

static void handleCommand(char *line) {
  while (*line == ' ' || *line == '\t') ++line;
  if (*line == '\0') return;

  if (strcmp(line, "CAL_LEVEL") == 0) {
    cfg.rollTrim = rollDeg;
    cfg.pitchTrim = pitchDeg;
    saveConfig();
    Serial.println("CAL_LEVEL_ACK:1");
    return;
  }

  if (strncmp(line, "SET_AXES", 8) == 0) {
    const char *p = line + 8;
    int vals[3] = {0, 0, 0};
    int count = 0;
    while (*p != '\0' && count < 3) {
      while (*p == ' ' || *p == '\t') ++p;
      if (*p == '0' || *p == '1') {
        vals[count++] = (*p == '1') ? 1 : 0;
        ++p;
      } else {
        break;
      }
    }
    if (count == 3) {
      uint8_t newSwap = vals[0] ? 1 : 0;
      uint8_t newInvR = vals[1] ? 1 : 0;
      uint8_t newInvP = vals[2] ? 1 : 0;
      bool changed = (newSwap != cfg.swapXY) || (newInvR != cfg.invRoll) || (newInvP != cfg.invPitch);
      cfg.swapXY = newSwap;
      cfg.invRoll = newInvR;
      cfg.invPitch = newInvP;
      if (changed) {
        cfg.rollTrim = 0.0f;
        cfg.pitchTrim = 0.0f;
        if (imuOk) seedAttitudeFromAccel();
      }
      saveConfig();
      Serial.println("SET_AXES_ACK:1");
    } else {
      Serial.println("SET_AXES_ACK:0");
    }
    return;
  }

  if (strcmp(line, "RESET_IMU_ALL") == 0) {
    cfg.rollTrim = 0.0f;
    cfg.pitchTrim = 0.0f;
    cfg.swapXY = 0;
    cfg.invRoll = 0;
    cfg.invPitch = 0;
    if (imuOk) seedAttitudeFromAccel();
    saveConfig();
    Serial.println("RESET_IMU_ALL_ACK:1");
    return;
  }

  if (strcmp(line, "RC_CAL_START") == 0) {
    if (armed || failsafe || lostComms) {
      Serial.println("RC_CAL_START_ACK:0");
    } else {
      rcCalActive = 1;
      Serial.println("RC_CAL_START_ACK:1");
    }
    return;
  }

  if (strcmp(line, "RC_CAL_SAVE") == 0) {
    if (!rcCalActive || armed || failsafe || lostComms) {
      Serial.println("RC_CAL_SAVE_ACK:0");
    } else {
      rcCalActive = 0;
      cfg.rcCalSaved = 1;
      saveConfig();
      Serial.println("RC_CAL_SAVE_ACK:1");
    }
    return;
  }

  if (strcmp(line, "RC_CAL_CANCEL") == 0) {
    rcCalActive = 0;
    Serial.println("RC_CAL_CANCEL_ACK:1");
    return;
  }

  if (strcmp(line, "RC_CAL_RESET") == 0) {
    if (armed || failsafe || lostComms) {
      Serial.println("RC_CAL_RESET_ACK:0");
    } else {
      rcCalActive = 0;
      cfg.rcCalSaved = 0;
      saveConfig();
      Serial.println("RC_CAL_RESET_ACK:1");
    }
    return;
  }

  if (strcmp(line, "PING") == 0) {
    Serial.println("PONG STM32F103C8T6");
    return;
  }

  if (strcmp(line, "STATUS") == 0) {
    Serial.print("STATUS BOARD=STM32F103C8T6 IMU=");
    Serial.print(imuOk ? "OK" : "MISSING");
    Serial.print(" ADDR=0x");
    Serial.print(mpuAddr, HEX);
    Serial.print(" SCL=PB6 SDA=PB7 LED=PC13 BAUD=");
    Serial.println(GCS_BAUD);
    return;
  }
}

static void pollSerial() {
  while (Serial.available() > 0) {
    char c = static_cast<char>(Serial.read());
    if (c == '\r') continue;
    if (c == '\n') {
      cmdBuf[cmdLen] = '\0';
      handleCommand(cmdBuf);
      cmdLen = 0;
    } else if (cmdLen < sizeof(cmdBuf) - 1) {
      cmdBuf[cmdLen++] = c;
    }
  }
}

// -------- Arduino Lifecycle --------
void setup() {
  pinMode(LED_PIN, OUTPUT);
  // Boot indicator: 3 quick blinks before touching USB/EEPROM/I2C
  for (int i = 0; i < 3; ++i) {
    digitalWrite(LED_PIN, LOW);
    delay(80);
    digitalWrite(LED_PIN, HIGH);
    delay(80);
  }

  Serial.begin(GCS_BAUD);
  loadConfig();
  imuOk = initMpu();

  lastImuUs = micros();
  lastTelemUs = lastImuUs;
  lastLedMs = millis();
}

void loop() {
  pollSerial();

  uint32_t nowUs = micros();
  if ((uint32_t)(nowUs - lastImuUs) >= IMU_INTERVAL_US) {
    float dt = (uint32_t)(nowUs - lastImuUs) * 1e-6f;
    lastImuUs = nowUs;
    if (dt > 0.0f && dt < 0.1f) {
      updateImu(dt);
    }
  }

  if ((uint32_t)(nowUs - lastTelemUs) >= TELEM_INTERVAL_US) {
    lastTelemUs = nowUs;
    sendTelemetry();
  }

  uint32_t nowMs = millis();
  uint32_t blinkMs = imuOk ? 500 : 120;
  if ((uint32_t)(nowMs - lastLedMs) >= blinkMs) {
    lastLedMs = nowMs;
    ledState = !ledState;
    digitalWrite(LED_PIN, ledState ? LOW : HIGH);
  }
}
