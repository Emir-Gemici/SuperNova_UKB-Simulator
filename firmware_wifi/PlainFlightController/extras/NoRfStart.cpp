// Bench fixture only. Link this object with --wrap=esp_wifi_start to verify
// configuration and cleanup on a board without an antenna. Never start RF.
#include <esp_rom_sys.h>
#include <esp_wifi.h>

extern "C" esp_err_t __wrap_esp_wifi_start()
{
  wifi_config_t config = {};
  wifi_mode_t mode = WIFI_MODE_NULL;
  uint8_t protocol = 0;
  wifi_bandwidth_t bandwidth = WIFI_BW20;
  const bool read = esp_wifi_get_mode(&mode) == ESP_OK &&
                    esp_wifi_get_config(WIFI_IF_AP, &config) == ESP_OK &&
                    esp_wifi_get_protocol(WIFI_IF_AP, &protocol) == ESP_OK &&
                    esp_wifi_get_bandwidth(WIFI_IF_AP, &bandwidth) == ESP_OK;
  esp_rom_printf("[NO_RF] read=%d AP=%d ssid=%s ch=%d visible=%d wpa2=%d 11b=%d bw20=%d\n",
                 read, mode == WIFI_MODE_AP, (const char*)config.ap.ssid, config.ap.channel,
                 !config.ap.ssid_hidden, config.ap.authmode == WIFI_AUTH_WPA2_PSK,
                 protocol == WIFI_PROTOCOL_11B, bandwidth == WIFI_BW20);
  return ESP_FAIL;
}
