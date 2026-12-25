/*
  MemoraAI badge prototype: ESP32-CAM (AI Thinker)

  What it does
  - Every 3 s sends a camera picture to /api/device/recognize and blinks the LED for the result
  - SOS button (IO13 to GND) calls /api/device/sos
  - Fall detection with an MPU6050 motion sensor: impact, then stillness, then a 15 s "I'm OK" window,
    then /api/device/fall (the server alerts family with the last known location)

  Wiring
  - SOS button : IO13 <-> GND
  - LED        : IO2  -> 220 ohm resistor -> LED long leg, LED short leg -> GND
  - MPU6050    : VCC -> 3V3, GND -> GND, SDA -> IO15, SCL -> IO14   (optional: the badge works without it)

  Button: a short press while a fall alert is counting down means "I'm OK" (cancels).
          Holding it for 2 seconds means "I need help" (sends SOS now).
  LED   : 1 long blink = person recognized, 3 quick blinks = not sure / unknown,
          2 blinks after SOS = sent, 5 very fast = could not send, fast blinking = fall alert counting down.

  The fall thresholds below are starting values. Tune them by testing (see README, "Fall detection").
*/
#include "esp_camera.h"
#include <WiFi.h>
#include <HTTPClient.h>
#include <Wire.h>

// ---- EDIT THESE FOUR ----
const char* WIFI_SSID  = "YOUR_HOTSPOT_NAME";            // 2.4 GHz
const char* WIFI_PASS  = "YOUR_WIFI_PASSWORD";
const char* SERVER     = "http://192.168.1.10:4000";     // your computer's IP, port 4000
const char* DEVICE_KEY = "mk_paste_the_key_from_Settings";

// ---- pins ----
const int SOS_PIN = 13, LED_PIN = 2, IMU_SDA = 15, IMU_SCL = 14;

// ---- timing ----
const unsigned long FRAME_EVERY_MS = 3000;

// ---- fall detection thresholds (in g, 1 g = normal gravity) ----
const float FREEFALL_G = 0.45f;               // almost weightless
const float IMPACT_G = 2.6f;                  // sudden hit
const float STILL_TOLERANCE_G = 0.20f;        // "still" = close to 1 g
const unsigned long IMPACT_WINDOW_MS = 1000;  // impact must follow free-fall within 1 s
const unsigned long STILL_MS = 2500;          // then stillness for this long
const unsigned long CANCEL_MS = 15000;        // time to press "I'm OK"
const unsigned long SAMPLE_MS = 20;           // 50 samples per second

// AI Thinker camera pins
#define PWDN_GPIO_NUM 32
#define RESET_GPIO_NUM -1
#define XCLK_GPIO_NUM 0
#define SIOD_GPIO_NUM 26
#define SIOC_GPIO_NUM 27
#define Y9_GPIO_NUM 35
#define Y8_GPIO_NUM 34
#define Y7_GPIO_NUM 39
#define Y6_GPIO_NUM 36
#define Y5_GPIO_NUM 21
#define Y4_GPIO_NUM 19
#define Y3_GPIO_NUM 18
#define Y2_GPIO_NUM 5
#define VSYNC_GPIO_NUM 25
#define HREF_GPIO_NUM 23
#define PCLK_GPIO_NUM 22

unsigned long lastFrame = 0, lastSos = 0, lastSample = 0;
const uint8_t MPU = 0x68;
bool imuOk = false;

enum FallState { IDLE, FREEFALL_SEEN, IMPACT_SEEN, CANCEL_WINDOW };
FallState fs = IDLE;
unsigned long fsSince = 0;
float peakG = 0;
int lowCount = 0, stillCount = 0, stillTotal = 0;

void blink(int times, int onMs, int offMs) {
  for (int i = 0; i < times; i++) {
    digitalWrite(LED_PIN, HIGH); delay(onMs);
    digitalWrite(LED_PIN, LOW);  if (i < times - 1) delay(offMs);
  }
}

bool startCamera() {
  camera_config_t c = {};
  c.ledc_channel = LEDC_CHANNEL_0; c.ledc_timer = LEDC_TIMER_0;
  c.pin_d0 = Y2_GPIO_NUM; c.pin_d1 = Y3_GPIO_NUM; c.pin_d2 = Y4_GPIO_NUM; c.pin_d3 = Y5_GPIO_NUM;
  c.pin_d4 = Y6_GPIO_NUM; c.pin_d5 = Y7_GPIO_NUM; c.pin_d6 = Y8_GPIO_NUM; c.pin_d7 = Y9_GPIO_NUM;
  c.pin_xclk = XCLK_GPIO_NUM; c.pin_pclk = PCLK_GPIO_NUM;
  c.pin_vsync = VSYNC_GPIO_NUM; c.pin_href = HREF_GPIO_NUM;
  c.pin_sccb_sda = SIOD_GPIO_NUM; c.pin_sccb_scl = SIOC_GPIO_NUM;
  c.pin_pwdn = PWDN_GPIO_NUM; c.pin_reset = RESET_GPIO_NUM;
  c.xclk_freq_hz = 20000000;
  c.pixel_format = PIXFORMAT_JPEG;
  c.frame_size = FRAMESIZE_VGA;          // 640x480: big enough for the server to find faces
  c.jpeg_quality = 12;
  c.fb_count = 2;
  c.grab_mode = CAMERA_GRAB_LATEST;
  return esp_camera_init(&c) == ESP_OK;
}

// ---- motion sensor (MPU6050 over I2C, no extra library needed) ----
bool imuBegin() {
  Wire.begin(IMU_SDA, IMU_SCL);
  Wire.setClock(400000);
  Wire.beginTransmission(MPU); Wire.write(0x6B); Wire.write(0x00);          // wake up
  if (Wire.endTransmission() != 0) return false;
  Wire.beginTransmission(MPU); Wire.write(0x1C); Wire.write(0x10); Wire.endTransmission();  // range +/-8 g
  Wire.beginTransmission(MPU); Wire.write(0x1A); Wire.write(0x03); Wire.endTransmission();  // smooth out noise
  return true;
}

int16_t read16() { uint8_t h = Wire.read(); uint8_t l = Wire.read(); return (int16_t)((h << 8) | l); }

bool readAccelG(float &g) {
  Wire.beginTransmission(MPU); Wire.write(0x3B);
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom((int)MPU, 6) != 6) return false;
  float x = read16() / 4096.0f, y = read16() / 4096.0f, z = read16() / 4096.0f;   // +/-8 g range = 4096 per g
  g = sqrtf(x * x + y * y + z * z);
  return true;
}

// Sends the request; returns the response text, or "" if it failed
String post(const String& path, const uint8_t* body, size_t len, const char* type) {
  HTTPClient http; WiFiClient client;
  http.setTimeout(8000);
  if (!http.begin(client, String(SERVER) + path)) return "";
  http.addHeader("X-Device-Key", DEVICE_KEY);
  if (len) http.addHeader("Content-Type", type);
  int code = http.POST((uint8_t*)body, len);
  String resp = code > 0 ? http.getString() : "";
  Serial.printf("POST %s -> %d\n", path.c_str(), code);
  http.end();
  return (code == 200 || code == 201) ? resp : "";
}

String field(const String& json, const String& key) {
  int i = json.indexOf("\"" + key + "\":\"");
  if (i < 0) return "";
  i += key.length() + 4;
  return json.substring(i, json.indexOf('"', i));
}

bool sendSos() {
  for (int attempt = 0; attempt < 3; attempt++) {
    if (post("/api/device/sos", nullptr, 0, "").length()) return true;
    delay(1500);
  }
  return false;
}

bool sendFall() {
  String json = "{\"impactG\":" + String(peakG, 1) + "}";
  for (int attempt = 0; attempt < 3; attempt++) {
    if (post("/api/device/fall", (const uint8_t*)json.c_str(), json.length(), "application/json").length()) return true;
    delay(1500);
  }
  return false;
}

void updateFallDetector(float g, unsigned long now) {
  switch (fs) {
    case IDLE:
      if (g < FREEFALL_G) { if (++lowCount >= 3) { fs = FREEFALL_SEEN; fsSince = now; peakG = 0; lowCount = 0; } }
      else lowCount = 0;
      break;
    case FREEFALL_SEEN:
      if (g > peakG) peakG = g;
      if (g > IMPACT_G) { fs = IMPACT_SEEN; fsSince = now; stillCount = 0; stillTotal = 0; }
      else if (now - fsSince > IMPACT_WINDOW_MS) fs = IDLE;
      break;
    case IMPACT_SEEN:
      if (g > peakG) peakG = g;
      stillTotal++;
      if (fabsf(g - 1.0f) < STILL_TOLERANCE_G) stillCount++;
      if (now - fsSince >= STILL_MS) {
        if (stillTotal > 0 && stillCount * 100 / stillTotal >= 80) {   // lay still afterwards: likely a real fall
          fs = CANCEL_WINDOW; fsSince = now;
          Serial.printf("Possible fall (impact %.1f g). Press the button within %lu s if you are OK.\n", peakG, CANCEL_MS / 1000);
        } else fs = IDLE;                                              // kept moving: probably not a fall
      }
      break;
    default: break;
  }
}

// Returns 0 = not pressed, 1 = short press, 2 = held for 2 seconds
int readButton() {
  if (digitalRead(SOS_PIN) != LOW) return 0;
  delay(50);
  if (digitalRead(SOS_PIN) != LOW) return 0;
  unsigned long t = millis();
  while (digitalRead(SOS_PIN) == LOW && millis() - t < 2000) delay(10);
  int result = digitalRead(SOS_PIN) == LOW ? 2 : 1;
  while (digitalRead(SOS_PIN) == LOW) delay(10);                       // wait for release
  return result;
}

void setup() {
  Serial.begin(115200);
  pinMode(SOS_PIN, INPUT_PULLUP);
  pinMode(LED_PIN, OUTPUT); digitalWrite(LED_PIN, LOW);
  if (!startCamera()) { Serial.println("Camera failed. Check the camera ribbon and power."); blink(10, 100, 100); delay(3000); ESP.restart(); }
  imuOk = imuBegin();
  Serial.println(imuOk ? "Motion sensor found: fall detection is ON" : "No motion sensor found: fall detection is OFF");
  WiFi.mode(WIFI_STA); WiFi.setSleep(false); WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.print("Connecting to Wi-Fi");
  unsigned long t = millis();
  while (WiFi.status() != WL_CONNECTED) {
    delay(400); Serial.print(".");
    if (millis() - t > 20000) { Serial.println("\nWi-Fi failed. Restarting."); ESP.restart(); }
  }
  Serial.println("\nConnected. Badge IP: " + WiFi.localIP().toString());
  blink(2, 100, 100);
}

void loop() {
  unsigned long now = millis();

  if (WiFi.status() != WL_CONNECTED) { WiFi.reconnect(); delay(2000); return; }

  // Motion: sample 50 times a second
  if (imuOk && now - lastSample >= SAMPLE_MS) {
    lastSample = now;
    float g;
    if (readAccelG(g)) updateFallDetector(g, now);
  }

  // A possible fall is counting down: blink fast, wait for "I'm OK" or "help"
  if (fs == CANCEL_WINDOW) {
    digitalWrite(LED_PIN, (now / 150) % 2);
    int b = readButton();
    if (b == 1) { fs = IDLE; digitalWrite(LED_PIN, LOW); Serial.println("Fall alert cancelled (I'm OK)"); blink(1, 300, 0); }
    else if (b == 2 || now - fsSince >= CANCEL_MS) {
      digitalWrite(LED_PIN, LOW);
      fs = IDLE;
      bool sent = (b == 2) ? sendSos() : sendFall();
      Serial.println(sent ? "Alert sent" : "Alert FAILED to send");
      if (sent) blink(2, 150, 100); else blink(5, 60, 60);
    }
    return;
  }

  // SOS button
  int b = readButton();
  if (b && millis() - lastSos > 5000) {
    lastSos = millis();
    Serial.println("SOS pressed");
    blink(1, 500, 0);
    if (sendSos()) blink(2, 150, 100); else blink(5, 60, 60);
  }

  // Face check every few seconds (not while a fall is being checked)
  if (fs == IDLE && now - lastFrame > FRAME_EVERY_MS) {
    lastFrame = now;
    camera_fb_t* fb = esp_camera_fb_get();
    if (!fb) { Serial.println("No camera frame"); return; }
    String r = post("/api/device/recognize", fb->buf, fb->len, "image/jpeg");
    esp_camera_fb_return(fb);
    String status = field(r, "status");
    Serial.println("Status: " + status + "  Says: " + field(r, "speech"));
    if (status == "match") blink(1, 400, 0);
    else if (status == "unknown" || status == "unsure") blink(3, 80, 80);
  }
}
