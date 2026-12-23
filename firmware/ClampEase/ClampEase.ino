// ClampEase smart clamp firmware (ESP32, Arduino-ESP32 core 3.x and 4.x).
//
// Local behaviour (works with or without Wi-Fi): LOCK / UNLOCK buttons, ADXL345
// vibration alarm with LEDs (buzzer optional, silent by default), I2C LCD clamp
// status, ASSIST button (hold 3 s).
// Cloud: signed events to https://clamp-ease.vercel.app/api/device/event only
// (certificate verified), HMAC-SHA256 with the per-device secret, NTP time, nonce,
// 60 s heartbeat, and a retry queue so events survive Wi-Fi loss. The device holds
// no vehicle data and never talks to Telegram: the server looks up the deployment
// and sends alerts. Networking runs in its own FreeRTOS task on core 0; LCD,
// sensor and buttons run on core 1.
//
// Secrets live in secrets.h (gitignored). Copy secrets.example.h to start.

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <time.h>
#include <mbedtls/version.h>
#if MBEDTLS_VERSION_MAJOR >= 4
#include <psa/crypto.h>     // Arduino-ESP32 core 4.x (mbedTLS 4): HMAC through PSA
#else
#include <mbedtls/md.h>
#endif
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

// Buzzer: 0 = silent testing mode (default; the buzzer is removed from the circuit),
// 1 = buzzer fitted on GPIO 14. Override at build time with
// -DCLAMPEASE_ENABLE_BUZZER=1. In silent mode GPIO 14 is never configured or
// driven, and buzzerPin does not exist, so no direct buzzer write can compile.
// The alarm, LEDs, LCD and cloud events behave the same in both modes.
#ifndef CLAMPEASE_ENABLE_BUZZER
#define CLAMPEASE_ENABLE_BUZZER 0
#endif

// Pin Assignments
const int lockBtnPin = 27;     // Blue Button
const int unlockBtnPin = 13;   // Red Button
const int assistBtnPin = 32;   // Assist Button (hold 3 s)
#if CLAMPEASE_ENABLE_BUZZER
const int buzzerPin = 14;
#endif
const int greenLedPin = 25;
const int redLedPin = 26;
// Buzzer access goes only through buzzerInit() / buzzerSet(), defined above lockClamp().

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

// Assist button (debounced, press and hold)
const unsigned long assistHoldTime = 3000;
int lastAssistRawState = LOW;
int stableAssistState = LOW;
unsigned long lastAssistDebounce = 0;
unsigned long assistPressedSince = 0;
bool assistHeld = false;
bool assistSent = false;
unsigned long assistMessageUntil = 0;
const unsigned long assistBeepMs = 150;        // non-blocking confirmation beep
unsigned long beepUntil = 0;

// Sensor & Alarm Timing
unsigned long lockStartTime = 0;
unsigned long lastSensorRead = 0;
unsigned long lastLedBlink = 0;
unsigned long alarmStartTime = 0;
const unsigned long alarmDuration = 10000;     // buzzer/flash stops after 10 s
const unsigned long rearmQuietMs = 2000;       // vibration must stay normal this long before re-arming
bool armed = false;                            // false after an alarm until vibration settles
unsigned long quietSince = 0;

// Power saving: LCD backlight (and green LED while UNLOCKED) off after idle.
// The red LED stays on while LOCKED.
const unsigned long screenTimeout = 10000;
unsigned long lastActivityTime = 0;
bool isScreenOn = true;

// What the LCD currently shows. refreshDisplay() redraws only when the wanted screen changes.
enum ScreenId { SCR_NONE, SCR_OTHER, SCR_UNLOCKED, SCR_LOCKED, SCR_ALARM, SCR_ASSIST_HOLD, SCR_ASSIST_SENT };
ScreenId shownScreen = SCR_NONE;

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
#if MBEDTLS_VERSION_MAJOR >= 4
  // mbedTLS 4 removed mbedtls_md_hmac(); use the PSA one-shot MAC with the secret as an HMAC key.
  if (psa_crypto_init() != PSA_SUCCESS) return false;
  psa_key_attributes_t attributes = PSA_KEY_ATTRIBUTES_INIT;
  psa_set_key_type(&attributes, PSA_KEY_TYPE_HMAC);
  psa_set_key_usage_flags(&attributes, PSA_KEY_USAGE_SIGN_MESSAGE);
  psa_set_key_algorithm(&attributes, PSA_ALG_HMAC(PSA_ALG_SHA_256));
  psa_key_id_t key = 0;
  if (psa_import_key(&attributes, (const uint8_t*)DEVICE_SECRET, strlen(DEVICE_SECRET), &key) != PSA_SUCCESS) {
    return false;
  }
  size_t macLength = 0;
  psa_status_t status = psa_mac_compute(key, PSA_ALG_HMAC(PSA_ALG_SHA_256),
                                        (const uint8_t*)body, strlen(body), mac, sizeof(mac), &macLength);
  psa_destroy_key(key);
  if (status != PSA_SUCCESS || macLength != sizeof(mac)) return false;
#else
  const mbedtls_md_info_t* info = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  if (mbedtls_md_hmac(info, (const unsigned char*)DEVICE_SECRET, strlen(DEVICE_SECRET),
                      (const unsigned char*)body, strlen(body), mac) != 0) {
    return false;
  }
#endif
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
    // Take the event off the queue before sending (not peek). queueEvent() may drop the
    // oldest entry from the main task when the queue is full; with peek, that could remove
    // the wrong event after a successful send.
    if (millis() >= retryAt && xQueueReceive(eventQueue, &item, 0) == pdTRUE) {
      int status = postEvent(item);
      if (status >= 200 && status < 300) {
        cloudOnline = true;
        backoff = 2000;
      } else if (status >= 400 && status < 500) {
        // Rejected (bad secret, stale clock, replay, invalid): retrying the same event will not help.
        Serial.printf("Event %s rejected (HTTP %d); check DEVICE_ID / DEVICE_SECRET and NTP\n", item.event, status);
      } else {
        // Network/TLS error or 5xx: put it back at the front and retry with back-off.
        xQueueSendToFront(eventQueue, &item, 0);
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
// Every message also wakes the display and restarts the idle timer.
void displayStatus(const char* line1, const char* line2) {
  shownScreen = SCR_OTHER;              // free-form message; refreshDisplay() redraws on the next change
  isScreenOn = true;
  lcd.backlight();
  lastActivityTime = millis();
  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print(line1);
  lcd.setCursor(0, 1);
  lcd.print(line2);
}

// Single place that decides the main screen, by priority:
//   1. active alarm  2. ASSIST hold prompt  3. ASSIST confirmation  4. LOCKED / UNLOCKED.
// Call it whenever alarm, ASSIST or lock state changes, so a lower-priority screen can
// never overwrite the alarm and nothing is lost when the alarm ends mid-ASSIST.
void refreshDisplay() {
  ScreenId want;
  if (alarmActive) want = SCR_ALARM;
  else if (assistHeld && !assistSent) want = SCR_ASSIST_HOLD;
  else if (assistMessageUntil) want = SCR_ASSIST_SENT;
  else want = isUnlocked ? SCR_UNLOCKED : SCR_LOCKED;
  if (want == shownScreen) return;

  switch (want) {
    case SCR_ALARM:       displayStatus("* WARNING! *", "VIBRATION DETECT"); break;
    case SCR_ASSIST_HOLD: displayStatus("  SMART CLAMP   ", "HOLD 3s FOR HELP"); break;
    case SCR_ASSIST_SENT: displayStatus("  SMART CLAMP   ", "ASSISTANCE SENT!"); break;
    case SCR_UNLOCKED:    displayStatus("  SMART CLAMP   ", "STATUS: UNLOCKED"); break;
    default:              displayStatus("  SMART CLAMP   ", " STATUS: LOCKED "); break;
  }
  shownScreen = want;
}

// Restart the idle timer; if the display was asleep, bring back the backlight, the
// state LEDs and the status text. Called on LOCK / UNLOCK / ASSIST interaction.
void wakeScreen() {
  lastActivityTime = millis();
  if (isScreenOn) return;
  isScreenOn = true;
  lcd.backlight();
  if (!alarmActive) {
    digitalWrite(greenLedPin, isUnlocked ? HIGH : LOW);
    digitalWrite(redLedPin, isUnlocked ? LOW : HIGH);
    redLedState = !isUnlocked;
    refreshDisplay();
  }
}

// Sleep after screenTimeout of inactivity. Never during an alarm or an assist
// interaction. Red stays on while LOCKED; green goes off while UNLOCKED.
void updatePowerSave() {
  if (!isScreenOn || alarmActive || assistHeld || assistMessageUntil) return;
  if (millis() - lastActivityTime < screenTimeout) return;
  isScreenOn = false;
  lcd.noBacklight();
  lcd.clear();
  shownScreen = SCR_NONE;
  digitalWrite(greenLedPin, LOW);
  digitalWrite(redLedPin, isUnlocked ? LOW : HIGH);
  redLedState = !isUnlocked;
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

// The only code that touches the buzzer pin (see CLAMPEASE_ENABLE_BUZZER). Both are
// no-ops in silent mode. Defined here, not with the pin, so the Arduino-generated
// prototypes stay after the type definitions above.
void buzzerInit() {
#if CLAMPEASE_ENABLE_BUZZER
  pinMode(buzzerPin, OUTPUT);
#endif
}

void buzzerSet(bool on) {
#if CLAMPEASE_ENABLE_BUZZER
  digitalWrite(buzzerPin, on ? HIGH : LOW);
#else
  (void)on;
#endif
}

// Lock sequence
void lockClamp() {
  isUnlocked = false;
  alarmActive = false;
  armed = true;
  quietSince = 0;
  beepUntil = 0;

  buzzerSet(false);

  digitalWrite(greenLedPin, LOW);
  digitalWrite(redLedPin, HIGH);
  redLedState = true;

  lockStartTime = millis();
  lastSensorRead = 0;

  refreshDisplay();
  Serial.println("State: LOCKED");
  queueEvent("LOCK", "{}");
}

// Unlock sequence
void unlockClamp() {
  buzzerSet(false);
  beepUntil = 0;

  alarmActive = false;
  isUnlocked = true;

  digitalWrite(redLedPin, LOW);
  digitalWrite(greenLedPin, HIGH);
  redLedState = false;

  refreshDisplay();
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
  alarmStartTime = millis();
  lastLedBlink = alarmStartTime;
  beepUntil = 0;
  buzzerSet(true);
  digitalWrite(redLedPin, HIGH);
  redLedState = true;

  refreshDisplay();                     // shows the alarm screen (highest priority)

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

  // Auto-stop: silence the buzzer, keep the red LED on (LOCKED). The alarm stays
  // disarmed until vibration has settled (see checkVibration).
  if (millis() - alarmStartTime >= alarmDuration) {
    alarmActive = false;
    armed = false;
    quietSince = 0;
    buzzerSet(false);
    digitalWrite(redLedPin, HIGH);
    redLedState = true;
    refreshDisplay();                   // back to ASSIST prompt/confirmation if active, else LOCKED
    Serial.println("Alarm auto-stopped; waiting for vibration to settle");
    return;
  }

  if (millis() - lastLedBlink >= ledBlinkInterval) {
    lastLedBlink = millis();
    redLedState = !redLedState;

    digitalWrite(redLedPin, redLedState ? HIGH : LOW);
    buzzerSet(redLedState);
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

  // After an auto-stopped alarm, stay disarmed until vibration has been normal for
  // rearmQuietMs without interruption; continuous shaking never re-triggers.
  if (!armed) {
    if (deviation > VIBRATION_THRESHOLD) {
      quietSince = 0;
    } else if (quietSince == 0) {
      quietSince = millis();
    } else if (millis() - quietSince >= rearmQuietMs) {
      armed = true;
      Serial.println("Vibration settled; alarm re-armed");
    }
    return;
  }

  // Trigger alarm if magnitude deviates beyond threshold
  if (deviation > VIBRATION_THRESHOLD) {
    Serial.print("Vibration Triggered! Magnitude: ");
    Serial.print(accelMag);
    Serial.print(" | Deviation: ");
    Serial.println(deviation);

    triggerAlarm(deviation);
  }
}

// ASSIST: debounced; hold continuously for 3 s. Releasing earlier cancels. One request per hold.
void checkAssist() {
  int raw = digitalRead(assistBtnPin);
  if (raw != lastAssistRawState) {
    lastAssistDebounce = millis();
    lastAssistRawState = raw;
  }

  if (millis() - lastAssistDebounce >= debounceDelay && raw != stableAssistState) {
    stableAssistState = raw;
    if (stableAssistState == HIGH) {
      assistHeld = true;
      assistSent = false;
      assistPressedSince = millis();
      wakeScreen();
      refreshDisplay();                 // HOLD prompt, unless an alarm is showing
    } else {
      assistHeld = false;
      refreshDisplay();                 // released: cancelled if early; alarm/state screen returns
    }
  }

  if (assistHeld && !assistSent && millis() - assistPressedSince >= assistHoldTime) {
    assistSent = true;
    queueEvent("ASSIST", "{\"held_ms\":3000}");   // queued exactly once per continuous hold
    assistMessageUntil = millis() + 5000;
    if (!alarmActive) {
      buzzerSet(true);                             // short confirmation beep, ended below
      beepUntil = millis() + assistBeepMs;
    }
    refreshDisplay();                   // confirmation (not while the alarm is showing)
    Serial.println("Assistance requested");
  }

  // Confirmation window over: return to the alarm, hold prompt or LOCKED/UNLOCKED screen.
  if (assistMessageUntil && millis() > assistMessageUntil) {
    assistMessageUntil = 0;
    refreshDisplay();
  }

  // End the confirmation beep without blocking (never touches the alarm buzzer).
  if (beepUntil && millis() >= beepUntil) {
    beepUntil = 0;
    if (!alarmActive) buzzerSet(false);
  }
}

void setup() {
  Serial.begin(9600);

  pinMode(lockBtnPin, INPUT_PULLDOWN);
  pinMode(unlockBtnPin, INPUT_PULLDOWN);
  pinMode(assistBtnPin, INPUT_PULLDOWN);

  buzzerInit();                         // no-op in silent mode: GPIO 14 stays unconfigured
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
  buzzerSet(false);

  displayStatus("  SMART CLAMP   ", "STATUS: UNLOCKED");
  Serial.println("SmartClamp System Ready");

  // Cloud: queue BOOT and start the network task on core 0 (loop() runs on core 1).
  eventQueue = xQueueCreate(EVENT_QUEUE_LENGTH, sizeof(PendingEvent));
  queueEvent("BOOT", "{}");
  xTaskCreatePinnedToCore(networkTask, "network", 16384, nullptr, 1, nullptr, 0);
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

  // Any LOCK / UNLOCK press wakes the display and LEDs.
  if (lockTriggered || unlockTriggered) wakeScreen();

  // Assistance button (hold 3 s). Checked before the LOCK / UNLOCK handling below,
  // whose 400 ms "Processing..." pause would otherwise delay the ASSIST prompt.
  checkAssist();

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

  // Check vibration sensor
  checkVibration();

  // Update active alarm output
  updateAlarm();

  // Idle power saving (LCD backlight, green LED)
  updatePowerSave();

  delay(5);
}
