// Diagnostic only. Keep the calibration mode and NVS data selected by IDF.
#include <esp_rom_sys.h>
#include <esp_private/phy.h>
#include <phy_init_data.h>

extern "C" int __real_register_chipv7_phy(const esp_phy_init_data_t*,
                                          esp_phy_calibration_data_t*, esp_phy_calibration_mode_t);

extern "C" int __wrap_register_chipv7_phy(const esp_phy_init_data_t* data,
                                         esp_phy_calibration_data_t* calibration, esp_phy_calibration_mode_t mode)
{
  static_assert(CONFIG_IDF_TARGET_ESP32S3 && PHY_TX_POWER_OFFSET + PHY_TX_POWER_NUM <= sizeof(data->params));
  // Minimum ESP-IDF 6.1 Kconfig setting at initialization. The runtime API has
  // a different minimum (2 dBm) and is valid only once esp_wifi_start returns.
  constexpr uint8_t cap = 10 * 4;
  static esp_phy_init_data_t limited;
  limited = *data;
  for (int i = PHY_TX_POWER_OFFSET; i < PHY_TX_POWER_OFFSET + PHY_TX_POWER_NUM; ++i)
  {
    if (limited.params[i] > cap) limited.params[i] = cap;
  }
  esp_rom_printf("[PROBE] PHY enter cal=%d max_qdBm=%u n=%u\n",
                 (int)mode, limited.params[PHY_TX_POWER_OFFSET], PHY_TX_POWER_NUM);
  esp_rom_delay_us(5000);
  const int rc = __real_register_chipv7_phy(&limited, calibration, mode);
  esp_rom_printf("[PROBE] PHY return %d\n", rc);
  return rc;
}
