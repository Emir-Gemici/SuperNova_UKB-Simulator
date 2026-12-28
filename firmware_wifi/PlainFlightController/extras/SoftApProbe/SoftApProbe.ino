// Standalone ESP32-S3 bench diagnostic. No FC, PWM, filesystem or automatic RF.
// Build separately with -Wl,--wrap=register_chipv7_phy for the early power cap.
#include <Arduino.h>
#include <Network.h>
#include <esp_rom_sys.h>
#include <esp_wifi.h>
#include <esp_wifi_default.h>
#include <esp_phy_init.h>

static bool started = false;
static bool attempted = false;
static constexpr int8_t TX_QDBM = 8;

static bool checkStep(const char* name, esp_err_t result)
{
  esp_rom_printf("[PROBE] %s %s\n", name, esp_err_to_name(result));
  return result == ESP_OK;
}

static bool startAp()
{
  if (attempted) return started;
  attempted = true;
  esp_rom_printf("[PROBE] on cpu=%u MHz\n", getCpuFrequencyMhz());
  static esp_phy_calibration_data_t saved;
  checkStep("saved_cal", esp_phy_load_cal_data_from_nvs(&saved));
  if (!Network.begin()) return false;
  esp_netif_t* ap = esp_netif_create_default_wifi_ap();
  if (ap == nullptr) return false;
  wifi_init_config_t init = WIFI_INIT_CONFIG_DEFAULT();
  init.nvs_enable = 0;  // No saved Wi-Fi credentials. Normal PHY calibration is separate.
  if (!checkStep("init", esp_wifi_init(&init)) ||
      !checkStep("ram", esp_wifi_set_storage(WIFI_STORAGE_RAM)) ||
      !checkStep("mode_ap", esp_wifi_set_mode(WIFI_MODE_AP))) return false;
  wifi_config_t config = {};
  strcpy(reinterpret_cast<char*>(config.ap.ssid), "SuperNova-FC");
  strcpy(reinterpret_cast<char*>(config.ap.password), "12345678");
  config.ap.channel = 1;
  config.ap.max_connection = 1;
  config.ap.authmode = WIFI_AUTH_WPA2_PSK;
  config.ap.pairwise_cipher = WIFI_CIPHER_TYPE_CCMP;
  config.ap.beacon_interval = 200;
  if (!checkStep("config", esp_wifi_set_config(WIFI_IF_AP, &config)) ||
      !checkStep("11b", esp_wifi_set_protocol(WIFI_IF_AP, WIFI_PROTOCOL_11B)) ||
      !checkStep("20MHz", esp_wifi_set_bandwidth(WIFI_IF_AP, WIFI_BW20))) return false;
  esp_rom_printf("[PROBE] before esp_wifi_start\n");
  delay(250);
  if (!checkStep("start", esp_wifi_start())) return false;
  if (!checkStep("tx", esp_wifi_set_max_tx_power(TX_QDBM)))
  {
    esp_wifi_stop();
    return false;
  }
  int8_t tx = 0;
  esp_wifi_get_max_tx_power(&tx);
  esp_rom_printf("[PROBE] ready tx_qdBm=%d\n", tx);
  return true;
}

void setup()
{
  esp_rom_printf("[PROBE] setup start, RF off, reset=%d\n", (int)esp_reset_reason());
  Serial.begin(500000);
  Serial.setTimeout(100);
}

void loop()
{
  if (Serial.available())
  {
    String command = Serial.readStringUntil('\n');
    command.trim();
    if (command == "WIFI_ON") started = startAp();
    if (command == "WIFI_OFF" && started && esp_wifi_stop() == ESP_OK) started = false;
    Serial.printf("WIFI_STATUS ok=%u probe=1 attempted=%u cpu=%u\n",
                  started, attempted, getCpuFrequencyMhz());
  }
  delay(5);
}
