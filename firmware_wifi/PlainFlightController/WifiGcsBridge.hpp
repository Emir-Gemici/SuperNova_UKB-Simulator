#pragma once

#include <Arduino.h>
#include <Network.h>
#include <esp_netif.h>
#include <esp_rom_sys.h>
#include <esp_wifi.h>
#include <esp_wifi_default.h>
#include <lwip/sockets.h>

// ESP32-S3 native 2.4 GHz radio only. Fit the 1U module's antenna before WIFI_ON.
class WifiGcsBridge
{
  public:
    static constexpr char AP_SSID[] = "SuperNova-FC";
    static constexpr char AP_PASS[] = "12345678";
    static constexpr uint16_t TCP_PORT = 14550U;

    static bool running() { return s_radio && s_server; }

    static void begin()
    {
      if (ready()) return;
      if (s_ap != nullptr || s_driver)
      {
        stop();
        if (s_driver) return;
      }

      // Use IDF directly so the *first* AP beacon has the correct SSID,
      // authentication and channel. Arduino WiFi.mode(AP) starts RF first.
      esp_rom_printf("[SN] WIFI_ON native AP init\n");
      s_error = "none";
      if (!Network.begin()) return fail("network");
      const esp_netif_config_t netConfig = ESP_NETIF_DEFAULT_WIFI_AP();
      s_ap = esp_netif_new(&netConfig);
      if (s_ap == nullptr) return fail("netif");
      if (!check("attach", esp_netif_attach_wifi_ap(s_ap)) ||
          !check("handlers", esp_wifi_set_default_wifi_ap_handlers())) return;

      wifi_init_config_t init = WIFI_INIT_CONFIG_DEFAULT();
      init.nvs_enable = 0;  // AP settings are volatile. Keep IDF PHY calibration intact.
      if (!check("init", esp_wifi_init(&init))) return;
      s_driver = true;

      wifi_config_t conf = {};
      static_assert(sizeof(AP_SSID) <= sizeof(conf.ap.ssid) && sizeof(AP_PASS) <= sizeof(conf.ap.password));
      memcpy(conf.ap.ssid, AP_SSID, sizeof(AP_SSID));
      memcpy(conf.ap.password, AP_PASS, sizeof(AP_PASS));
      conf.ap.ssid_len = sizeof(AP_SSID) - 1;
      conf.ap.channel = 1;
      conf.ap.max_connection = 2;
      conf.ap.beacon_interval = 200;
      conf.ap.authmode = WIFI_AUTH_WPA2_PSK;
      conf.ap.pairwise_cipher = WIFI_CIPHER_TYPE_CCMP;
      if (!check("storage", esp_wifi_set_storage(WIFI_STORAGE_RAM)) ||
          !check("mode", esp_wifi_set_mode(WIFI_MODE_AP)) ||
          !check("config", esp_wifi_set_config(WIFI_IF_AP, &conf)) ||
          !check("11b", esp_wifi_set_protocol(WIFI_IF_AP, WIFI_PROTOCOL_11B)) ||
          !check("20MHz", esp_wifi_set_bandwidth(WIFI_IF_AP, WIFI_BW20))) return;

      // Modem sleep is a station setting. TX power can only be set after start.
      esp_rom_printf("[SN] AP 11b 20MHz configured, entering esp_wifi_start\n");
      if (!check("start", esp_wifi_start())) return;
      s_radio = true;
      if (!check("tx_power", esp_wifi_set_max_tx_power(TX_QDBM)) ||
          !check("tx_read", esp_wifi_get_max_tx_power(&s_power))) return;
      if (s_power > TX_QDBM) return fail("tx_limit");

      // AP_START runs asynchronously. The default SoftAP netif supplies DHCP.
      const uint32_t t0 = millis();
      while (!networkReady() && millis() - t0 < 1000U) delay(5);
      if (!networkReady()) return fail("ip_dhcp");

      s_server.begin();
      if (!s_server)
      {
        s_server.end();  // bind/listen may have failed after socket creation.
        return fail("tcp_listen");
      }
      s_server.setNoDelay(true);
      esp_rom_printf("[SN] SuperNova-FC up 192.168.4.1:14550\n");
    }

    static void stop()
    {
      s_client.stop();
      if (s_server) s_server.end();
      if (s_radio)
      {
        const esp_err_t err = esp_wifi_stop();
        if (err != ESP_OK && err != ESP_ERR_WIFI_NOT_STARTED)
        {
          s_error = "stop";
          return;
        }
        s_radio = false;
      }
      if (s_ap != nullptr)
      {
        esp_netif_destroy_default_wifi(s_ap);
        s_ap = nullptr;
      }
      if (s_driver)
      {
        if (esp_wifi_deinit() != ESP_OK)
        {
          s_error = "deinit";
          return;
        }
        s_driver = false;
      }
      s_power = 0;
      s_error = "none";
    }

    // Return true on a new session so a command can never span two clients.
    static bool poll()
    {
      if (!s_server) return false;
      // Socket probes involve lwIP. Keep them off the high-rate control path.
      const uint32_t now = millis();
      if (now - s_lastPoll < 5U) return false;
      s_lastPoll = now;
      if (s_server.hasClient())
      {
        NetworkClient incoming = s_server.accept();
        if (incoming)
        {
          s_client.stop();
          s_client = incoming;
          return true;
        }
      }
      if (hasClient() && !s_client.connected()) s_client.stop();
      return false;
    }

    static bool hasClient()
    {
      return s_client.fd() >= 0;
    }

    static NetworkClient& client()
    {
      return s_client;
    }

    static void writeLine(const char* data, size_t len)
    {
      s_client.write(reinterpret_cast<const uint8_t*>(data), len);
    }

    static void printStatus(Print& out, const char* rejected = nullptr)
    {
      const bool ok = ready();
      wifi_sta_list_t stations = {};
      if (ok) esp_wifi_ap_get_sta_list(&stations);
      out.printf("WIFI_STATUS ok=%u cfg=%u ssid=%s ip=%s port=%u sta=%u client=%u radio=%u tx_qdbm=%d err=%s\n",
        ok ? 1U : 0U, ok ? 1U : 0U, ok ? AP_SSID : "", ok ? "192.168.4.1" : "0.0.0.0",
        static_cast<unsigned int>(TCP_PORT), static_cast<unsigned int>(stations.num),
        hasClient() ? 1U : 0U, s_radio ? 1U : 0U, static_cast<int>(s_power), rejected ? rejected : s_error);
    }

  private:
    // NetworkClient::write retries for seconds on a stalled socket. Both GCS
    // frames and Print-based command replies must leave the control loop free.
    class GcsClient final : public NetworkClient
    {
      public:
        using NetworkClient::operator=;
        using NetworkClient::write;

        size_t write(uint8_t byte) override { return write(&byte, 1U); }
        size_t write(const uint8_t* data, size_t len) override
        {
          if (fd() < 0 || !data || !len) return 0U;
          const int n = send(fd(), data, len, MSG_DONTWAIT);
          if (n < 0 && (errno == EWOULDBLOCK || errno == EAGAIN)) return 0U;
          if (n == static_cast<int>(len)) return len;
          stop();  // Never splice a partial frame into the next line.
          return 0U;
        }
    };

    static constexpr int8_t TX_QDBM = 8;  // 2 dBm in quarter-dBm units
    inline static NetworkServer s_server{TCP_PORT};
    inline static GcsClient s_client;
    inline static uint32_t s_lastPoll = 0U;
    inline static int8_t s_power = 0;
    inline static esp_netif_t* s_ap = nullptr;
    inline static bool s_driver = false;
    inline static bool s_radio = false;
    inline static const char* s_error = "none";

    static bool networkReady()
    {
      esp_netif_ip_info_t info = {};
      esp_netif_dhcp_status_t dhcp = ESP_NETIF_DHCP_INIT;
      return s_ap && esp_netif_is_netif_up(s_ap) &&
             esp_netif_get_ip_info(s_ap, &info) == ESP_OK &&
             info.ip.addr == static_cast<uint32_t>(IPAddress(192, 168, 4, 1)) &&
             esp_netif_dhcps_get_status(s_ap, &dhcp) == ESP_OK && dhcp == ESP_NETIF_DHCP_STARTED;
    }

    static bool ready()
    {
      return s_radio && s_server && networkReady();
    }

    static void fail(const char* step)
    {
      stop();
      if (!s_driver) s_error = step;
    }

    static bool check(const char* step, esp_err_t err)
    {
      if (err == ESP_OK) return true;
      esp_rom_printf("[SN] WiFi %s failed: %s\n", step, esp_err_to_name(err));
      fail(step);
      return false;
    }
};
