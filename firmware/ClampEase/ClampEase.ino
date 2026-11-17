// ClampEase smart clamp firmware (ESP32).
//
// Local behaviour (works with or without Wi-Fi): LOCK / UNLOCK buttons, ADXL345
// vibration alarm with buzzer + LEDs, I2C LCD status, ASSIST button (hold 3 s).
// Cloud: signed events to /api/device/event over HTTPS (certificate verified),
// HMAC-SHA256 with the per-device secret, NTP time, 60 s heartbeat, and a retry
// queue so events survive Wi-Fi loss. Networking runs in its own FreeRTOS task,
// so the alarm, buzzer and LCD never wait for the network.
//
// Secrets live in secrets.h (gitignored). Copy secrets.example.h to start.

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <time.h>
#include <mbedtls/md.h>
#include <esp_system.h>
#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <Adafruit_Sensor.h>
#include <Adafruit_ADXL345_U.h>
#include <math.h>

#if __has_include("secrets.h")
#include "secrets.h"
#else
#error "Copy secrets.example.h to secrets.h and fill in your Wi-Fi and device secret."
#endif
#include "root_ca.h"

#ifndef API_URL
#define API_URL "https://clamp-ease.vercel.app/api/device/event"
#endif

// Initialize I2C LCD at address 0x27 (16 columns, 2 rows)
LiquidCrystal_I2C lcd(0x27, 16, 2);

// Initialize ADXL345 Accelerometer (ID: 12345)
Adafruit_ADXL345_Unified accel = Adafruit_ADXL345_Unified(12345);

// Pin Assignments
const int lockBtnPin = 27;     // Blue Button
const int unlockBtnPin = 13;   // Red Button
const int assistBtnPin = 32;   // Assist Button (hold 3 s)
const int buzzerPin = 14;
const int greenLedPin = 25;
const int redLedPin = 26;

// System State Flags
int lastLockBtnState = LOW;
int lastUnlockBtnState = LOW;
int stableLockState = LOW;
int stableUnlockState = LOW;

bool isUnlocked = true;
bool alarmActive = false;
bool sensorReady = false;
bool redLedState = false;

// Button Debounce Timing
const unsigned long debounceDelay = 30;
unsigned long lastLockDebounce = 0;
unsigned long lastUnlockDebounce = 0;

// Assist button (press and hold)
const unsigned long assistHoldTime = 3000;
unsigned long assistPressedSince = 0;
bool assistSent = false;
unsigned long assistMessageUntil = 0;

// Sensor & Alarm Timing
unsigned long lockStartTime = 0;
unsigned long lastSensorRead = 0;
unsigned long lastLedBlink = 0;

const unsigned long stabilizationTime = 2000; // 2 sec delay after locking before motion detection activates
const unsigned long sensorInterval = 10;
const unsigned long ledBlinkInterval = 250;   // Blinking speed during alarm (250ms)

const float GRAVITY = 9.81;
const float VIBRATION_THRESHOLD = 2.0;         // Sensitivity threshold (m/s^2 deviation)

// ---------------------------------------------------------------------------
// Cloud events
// ---------------------------------------------------------------------------

struct PendingEvent {
  char event[20];
  char data[96];      // JSON object body, e.g. {"deviation":3.10}
};

const int EVENT_QUEUE_LENGTH = 16;
const unsigned long HEARTBEAT_INTERVAL_MS = 60000;
const unsigned long WIFI_RETRY_MS = 10000;
const time_t MIN_VALID_EPOCH = 1700000000;     // NTP has synced once time is after Nov 2023

QueueHandle_t eventQueue = nullptr;
volatile bool cloudOnline = false;

// Queue an event for the network task. Never blocks; drops the oldest event when full.
void queueEvent(const char* event, const char* dataJson) {
  if (!eventQueue) return;
  PendingEvent item;
  memset(&item, 0, sizeof(item));
  strncpy(item.event, event, sizeof(item.event) - 1);
  strncpy(item.data, dataJson ? dataJson : "{}", sizeof(item.data) - 1);
  if (xQueueSend(eventQueue, &item, 0) != pdTRUE) {
    PendingEvent dropped;
    xQueueReceive(eventQueue, &dropped, 0);
    xQueueSend(eventQueue, &item, 0);
    Serial.printf("Event queue full: dropped %s\n", dropped.event);
  }
}

void toHex(const uint8_t* bytes, size_t length, char* out) {
  static const char digits[] = "0123456789abcdef";
  for (size_t i = 0; i < length; i++) {
    out[i * 2] = digits[bytes[i] >> 4];
    out[i * 2 + 1] = digits[bytes[i] & 0x0f];
  }
  out[length * 2] = '\0';
}

// X-Signature = lowercase hex HMAC-SHA256(DEVICE_SECRET, raw body bytes)
bool signBody(const char* body, char* signatureHex) {
  uint8_t mac[32];
  const mbedtls_md_info_t* info = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  if (mbedtls_md_hmac(info, (const unsigned char*)DEVICE_SECRET, strlen(DEVICE_SECRET),
                      (const unsigned char*)body, strlen(body), mac) != 0) {
    return false;
  }
  toHex(mac, sizeof(mac), signatureHex);
  return true;
}

// Returns the HTTP status, or a negative value on a network/TLS error.
int postEvent(const PendingEvent& item) {
  char nonce[25];
  uint8_t random[12];
  esp_fill_random(random, sizeof(random));
  toHex(random, sizeof(random), nonce);

  // Signed at send time, so queued events always carry a fresh timestamp.
  char body[256];
  int length = snprintf(body, sizeof(body),
    "{\"device_id\":\"%s\",\"event\":\"%s\",\"ts\":%lu,\"nonce\":\"%s\",\"data\":%s}",
    DEVICE_ID, item.event, (unsigned long)time(nullptr), nonce, item.data);
  if (length <= 0 || length >= (int)sizeof(body)) return -100;

  char signature[65];
  if (!signBody(body, signature)) return -101;

  WiFiClientSecure client;
  client.setCACert(ROOT_CA_BUNDLE);
  client.setTimeout(10);
  HTTPClient http;
  if (!http.begin(client, API_URL)) return -102;
  http.setTimeout(10000);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Signature", signature);
  int status = http.POST((uint8_t*)body, length);
  if (status > 0) {
    Serial.printf("%s -> HTTP %d %s\n", item.event, status, http.getString().c_str());
  } else {
    Serial.printf("%s -> error %s\n", item.event, http.errorToString(status).c_str());
  }
  http.end();
  return status;
}

void networkTask(void* parameter) {
  unsigned long lastWifiAttempt = 0;
  unsigned long lastHeartbeat = 0;
  unsigned long retryAt = 0;
  unsigned long backoff = 2000;
  bool timeConfigured = false;

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  lastWifiAttempt = millis();

  for (;;) {
    if (WiFi.status() != WL_CONNECTED) {
      cloudOnline = false;
      if (millis() - lastWifiAttempt > WIFI_RETRY_MS) {
        Serial.println("Wi-Fi lost, reconnecting...");
        WiFi.disconnect();
        WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
        lastWifiAttempt = millis();
      }
      vTaskDelay(pdMS_TO_TICKS(500));
      continue;
    }

    if (!timeConfigured) {
      configTime(0, 0, "pool.ntp.org", "time.google.com");
      timeConfigured = true;
    }
    if (time(nullptr) < MIN_VALID_EPOCH) {
      vTaskDelay(pdMS_TO_TICKS(500));   // wait for NTP; events stay queued
      continue;
    }

    if (millis() - lastHeartbeat >= HEARTBEAT_INTERVAL_MS) {
      lastHeartbeat = millis();
      char data[64];
      snprintf(data, sizeof(data), "{\"rssi\":%d,\"uptime\":%lu}", (int)WiFi.RSSI(), millis() / 1000UL);
      queueEvent("HEARTBEAT", data);
    }

    PendingEvent item;
    if (millis() >= retryAt && xQueuePeek(eventQueue, &item, 0) == pdTRUE) {
      int status = postEvent(item);
      if (status >= 200 && status < 300) {
        xQueueReceive(eventQueue, &item, 0);
        cloudOnline = true;
        backoff = 2000;
      } else if (status >= 400 && status < 500) {
        // Rejected (bad secret, stale clock, replay, invalid): retrying the same event will not help.
        xQueueReceive(eventQueue, &item, 0);
        Serial.printf("Event %s rejected (HTTP %d); check DEVICE_ID / DEVICE_SECRET and NTP\n", item.event, status);
      } else {
        cloudOnline = false;
        retryAt = millis() + backoff;
        backoff = min(backoff * 2, 60000UL);
      }
    }
    vTaskDelay(pdMS_TO_TICKS(50));
  }
}

// ---------------------------------------------------------------------------
// Local behaviour (unchanged from the original sketch, plus cloud events)
// ---------------------------------------------------------------------------

// Helper function to update 16x2 I2C LCD display
void displayStatus(const char* line1, const char* line2) {
  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print(line1);
  lcd.setCursor(0, 1);
  lcd.print(line2);
}

// Non-blocking button debounce handler
bool buttonPressed(int pin, int &lastRawState, int &stableState, unsigned long &lastDebounceTime) {
  int currentState = digitalRead(pin);

  if (currentState != lastRawState) {
    lastDebounceTime = millis();
    lastRawState = currentState;
  }

  if (millis() - lastDebounceTime >= debounceDelay) {
    if (currentState != stableState) {
      stableState = currentState;
      if (stableState == HIGH) {
        return true;
      }
    }
  }
  return false;
}

// Lock sequence
void lockClamp() {
  isUnlocked = false;
  alarmActive = false;

  digitalWrite(buzzerPin, LOW);
  noTone(buzzerPin);

  digitalWrite(greenLedPin, LOW);
  digitalWrite(redLedPin, HIGH);
  redLedState = true;

  lockStartTime = millis();
  lastSensorRead = 0;

  displayStatus("  SMART CLAMP   ", " STATUS: LOCKED ");
  Serial.println("State: LOCKED");
  queueEvent("LOCK", "{}");
}

// Unlock sequence
void unlockClamp() {
  digitalWrite(buzzerPin, LOW);
  noTone(buzzerPin);

  alarmActive = false;
  isUnlocked = true;

  digitalWrite(redLedPin, LOW);
  digitalWrite(greenLedPin, HIGH);
  redLedState = false;

  displayStatus("  SMART CLAMP   ", "STATUS: UNLOCKED");
  Serial.println("State: UNLOCKED");
  Serial.println("Alarm Stopped");
  // The server raises an alert unless the fine is paid; it never releases the clamp.
  queueEvent("UNLOCK", "{}");
}

// Trigger warning siren
void triggerAlarm(float deviation) {
  if (alarmActive || isUnlocked) {
    return;
  }

  alarmActive = true;
  digitalWrite(buzzerPin, HIGH);
  digitalWrite(redLedPin, HIGH);
  redLedState = true;

  displayStatus("* WARNING! *", "VIBRATION DETECT");

  Serial.println("WARNING: Vibration Detected!");
  Serial.println("ALARM ACTIVATED!");

  char data[48];
  snprintf(data, sizeof(data), "{\"deviation\":%.2f}", deviation);
  queueEvent("TAMPER_VIBRATION", data);
}

// Continuous non-blocking alarm update (flashes LED & beeps buzzer)
void updateAlarm() {
  if (!alarmActive) {
    return;
  }

  if (millis() - lastLedBlink >= ledBlinkInterval) {
    lastLedBlink = millis();
    redLedState = !redLedState;

    digitalWrite(redLedPin, redLedState ? HIGH : LOW);
    digitalWrite(buzzerPin, redLedState ? HIGH : LOW);
  }
}

// ADXL345 continuous motion monitoring
void checkVibration() {
  if (!sensorReady || isUnlocked || alarmActive) {
    return;
  }

  // Stabilization pause right after locking
  if (millis() - lockStartTime < stabilizationTime) {
    return;
  }

  if (millis() - lastSensorRead < sensorInterval) {
    return;
  }

  lastSensorRead = millis();

  sensors_event_t event;
  accel.getEvent(&event);

  float x = event.acceleration.x;
  float y = event.acceleration.y;
  float z = event.acceleration.z;

  float accelMag = sqrt(x * x + y * y + z * z);
  float deviation = fabs(accelMag - GRAVITY);

  // Trigger alarm if magnitude deviates beyond threshold
  if (deviation > VIBRATION_THRESHOLD) {
    Serial.print("Vibration Triggered! Magnitude: ");
    Serial.print(accelMag);
    Serial.print(" | Deviation: ");
    Serial.println(deviation);

    triggerAlarm(deviation);
  }
}

// ASSIST: hold the button for 3 s. One request per hold.
void checkAssist() {
  if (digitalRead(assistBtnPin) == HIGH) {
    if (assistPressedSince == 0) assistPressedSince = millis();
    if (!assistSent && millis() - assistPressedSince >= assistHoldTime) {
      assistSent = true;
      queueEvent("ASSIST", "{\"held_ms\":3000}");
      displayStatus("  SMART CLAMP   ", "HELP REQUESTED  ");
      assistMessageUntil = millis() + 5000;
      if (!alarmActive) {
        tone(buzzerPin, 2000, 150);
      }
      Serial.println("Assistance requested");
    }
  } else {
    assistPressedSince = 0;
    assistSent = false;
  }

  // Restore the normal status line after the confirmation message.
  if (assistMessageUntil && millis() > assistMessageUntil && !alarmActive) {
    assistMessageUntil = 0;
    displayStatus("  SMART CLAMP   ", isUnlocked ? "STATUS: UNLOCKED" : " STATUS: LOCKED ");
  }
}

void setup() {
  Serial.begin(9600);

  pinMode(lockBtnPin, INPUT_PULLDOWN);
  pinMode(unlockBtnPin, INPUT_PULLDOWN);
  pinMode(assistBtnPin, INPUT_PULLDOWN);

  pinMode(buzzerPin, OUTPUT);
  pinMode(greenLedPin, OUTPUT);
  pinMode(redLedPin, OUTPUT);

  // Initialize I2C bus on GPIO 21 (SDA) and GPIO 22 (SCL)
  Wire.begin(21, 22);

  // Initialize I2C LCD
  lcd.init();
  lcd.backlight();

  // Initialize ADXL345 (Default I2C address 0x53)
  if (accel.begin(0x53)) {
    sensorReady = true;
    accel.setRange(ADXL345_RANGE_16_G);
    Serial.println("ADXL345 initialized successfully!");
  } else {
    sensorReady = false;
    Serial.println("Failed to find ADXL345 chip!");
  }

  // System boots into UNLOCKED state
  isUnlocked = true;
  digitalWrite(greenLedPin, HIGH);
  digitalWrite(redLedPin, LOW);
  digitalWrite(buzzerPin, LOW);

  displayStatus("  SMART CLAMP   ", "STATUS: UNLOCKED");
  Serial.println("SmartClamp System Ready");

  // Cloud: queue BOOT and start the network task on core 0 (loop() runs on core 1).
  eventQueue = xQueueCreate(EVENT_QUEUE_LENGTH, sizeof(PendingEvent));
  queueEvent("BOOT", "{}");
  xTaskCreatePinnedToCore(networkTask, "network", 12288, nullptr, 1, nullptr, 0);
}

void loop() {
  bool lockTriggered = buttonPressed(
    lockBtnPin,
    lastLockBtnState,
    stableLockState,
    lastLockDebounce
  );

  bool unlockTriggered = buttonPressed(
    unlockBtnPin,
    lastUnlockBtnState,
    stableUnlockState,
    lastUnlockDebounce
  );

  // UNLOCK button has priority over locking and alarm cancellation
  if (unlockTriggered && !isUnlocked) {
    Serial.println("Action: Unlocking...");
    displayStatus("  SMART CLAMP   ", " Processing...  ");
    delay(400);

    unlockClamp();
  }
  // LOCK button
  else if (lockTriggered && isUnlocked) {
    Serial.println("Action: Locking...");
    displayStatus("  SMART CLAMP   ", " Processing...  ");
    delay(400);

    lockClamp();
  }

  // Assistance button (hold 3 s)
  checkAssist();

  // Check vibration sensor
  checkVibration();

  // Update active alarm output
  updateAlarm();

  delay(5);
}
