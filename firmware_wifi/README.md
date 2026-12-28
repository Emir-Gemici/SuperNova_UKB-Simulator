# SuperNova Kablosuz Telemetri Firmware Mimarisi (`firmware_wifi/`)

Bu dizin, `O:\SuperNova\plainFlightController\` altındaki kilitli referans firmware'e (`88` izlenen dosya, salt-okunur) **dokunmadan** geliştirilen çift ESP32 kablosuz telemetri köprüsü ve Wi-Fi GCS kaynak kodlarını barındırır.

---

## 1. Nihai Çift-ESP32 Kablosuz Mimari (Kaynak Koddan Doğrulanmış)

```text
+-----------------------------------+   UART1 -> UART2 (500000 baud, 8N1)   +-----------------------------------+
|  Kart 1: ESP32-S3-DevKitC-1 N16R8 |                                       |  Kart 2: ESP32-WROOM-32D          |
|  PlainFlightController (-D...RELAY|  S3 GPIO39 (TX1) ---> WROOM GPIO16 RX2|  extras/UartWifiRelay.ino         |
|  MPU6050 I2C: GPIO9/10            |  S3 GPIO21 (RX1) <--- WROOM GPIO17 TX2|  SoftAP: "SuperNova-FC"           |
|  R8EF SBUS:   GPIO18 (Serial2)    |                                       |  Şifre : "12345678" (WPA2-PSK)    |
|  PWM 1-8:     GPIO1,2,4,5,6,7,15,16                                       |  TCP   : 192.168.4.1:14550        |
|  ADC: GPIO8 | WS2812 LED: GPIO48  |     Ortak ESC BEC 5.17 V (5V + GND)   |  TX Gücü: WIFI_POWER_8_5dBm       |
+-----------------------------------+---------------------------------------+-----------------------------------+
                                                                                              |
                                                                                  Wi-Fi SoftAP + TCP (20 Hz)
                                                                                              v
                                                                            +-----------------------------------+
                                                                            |  Yer Kontrol İstasyonu (PC)       |
                                                                            |  python imu_web.py wifi           |
                                                                            |  http://127.0.0.1:8765/ (#sim)    |
                                                                            +-----------------------------------+
```

### Neden Çift-ESP32 UART Rölesi?
- **Uçuş kontrol döngüsü izolasyonu:** Uçuş kontrolcüsü (`ESP32-S3-DevKitC-1 N16R8`) üzerinde 2.4 GHz RF başlatma akım darbeleri ve lwIP soket yükü uçuş döngüsünden tamamen ayrılır; S3 yalnızca hafif ve bloklamayan `Serial1` üzerinden `GCS R:...` telemetri satırlarını gönderir (`SerialMonitor.cpp`).
- **Ayrı Wi-Fi röle kartı:** `ESP32-WROOM-32D` (`UartWifiRelay.ino`), `SuperNova-FC` erişim noktasını açar, `500000 baud` UART2 üzerinden gelen `GCS R:...` çerçevelerini doğrular ve `MSG_DONTWAIT` + `TCP_NODELAY` ile `192.168.4.1:14550` TCP soketine aktarır.
- **Ortak besleme ve topraklama:** Her iki kart, ESC BEC çıkışından regüle **`5.17 V`** ortak `5V` ve **`GND`** hattı üzerinden beslenir (500000 baud UART sinyal bütünlüğü için ortak GND zorunludur).

---

## 2. Doğrulanmış Pin ve Bağlantı Tablosu

### A. Kart-Kartı UART Röle Bağlantısı (`SUPERNOVA_UART_RELAY=1`)
| Sinyal | Kart 1: ESP32-S3 (`DEVKIT_N16R8`) | Kart 2: ESP32-WROOM-32D (`UartWifiRelay`) | Kaynak Doğrulama |
|---|---|---|---|
| **Telemetri TX → RX** | `GPIO39` (`SERIAL_PORT_2_TX`, `Serial1` TX) | `GPIO16` (`UART_RX`, `Serial2` RX2) | `SerialMonitor.cpp:34-36`, `BoardConfig.hpp:211`, `UartWifiRelay.ino:10` |
| **Geri Dönüş RX ← TX** | `GPIO21` (`RELAY_RX`, `Serial1` RX) | `GPIO17` (`UART_TX`, `Serial2` TX2) | `SerialMonitor.cpp:33`, `UartWifiRelay.ino:11` |
| **Besleme & Toprak** | `5V` & `GND` (ESC BEC `5.17 V`) | `5V` & `GND` (ESC BEC `5.17 V`) | Ortak 5V / GND |
| **Baud / Çerçeve** | `500000 baud`, `8N1` (`InternalConfig::USB_BAUD`) | `500000 baud`, `8N1` (`UART_BAUD`) | `SerialMonitor.cpp:61`, `UartWifiRelay.ino:9` |

> **Kritik Donanım Notu (`GPIO33–37`):** `ESP32-S3-DevKitC-1 N16R8` üzerinde `GPIO33–37` pinleri dahili Octal PSRAM'e ayrıldığı için kesinlikle kullanılmaz (`BoardConfig.hpp:194`). `SerialMonitor.cpp` derleme zamanında `static_assert(Config::GNSS_TYPE == GnssType::NONE && RELAY_TX == 39)` ile `GPIO39` kullanımını zorunlu kılar.

### B. ESP32-S3 Uçuş Kontrolcüsü Çevre Birimleri (`BoardConfig::DEVKIT_N16R8`)
| Çevre Birimi | Pin(ler) | Not |
|---|---|---|
| **MPU6050 IMU (I2C)** | `GPIO9` (SDA), `GPIO10` (SCL) | `Config::SelectedImu = Mpu6050`, `±250 °/s` |
| **R8EF SBUS Alıcı** | `GPIO18` (RX), `GPIO17` (TX) | `SERIAL_PORT_1` → `InternalConfig.hpp` içinde `Serial2` olarak eşlenir (UART0 CH343 tanılama için serbest kalır) |
| **Servo Çıkışları (1–4)** | `GPIO1`, `GPIO2`, `GPIO4`, `GPIO5` | `50 Hz`, `PLANE_FULL_HOUSE_V_TAIL` (sol/sağ aileron + V-kuyruk sol/sağ) |
| **Motor / ESC Çıkışları (5–6)** | `GPIO6`, `GPIO7` | `150 Hz` PWM (çift motor) |
| **Pass-Through Çıkışları (7–8)** | `GPIO15`, `GPIO16` | `50 Hz` (`AUX2` / `AUX4`) |
| **Batarya ADC** | `GPIO8` (`ADC1_CH7`) | ADC1 kullanımı Wi-Fi çakışmasını önler |
| **Dahili RGB LED (WS2812)** | `GPIO48` | Durum göstergesi |

---

## 3. Wi-Fi SoftAP ve GCS Bağlantı Parametreleri

| Parametre | Değer | Kaynak |
|---|---|---|
| **SoftAP SSID** | `SuperNova-FC` | `UartWifiRelay.ino:6` & `WifiGcsBridge.hpp:15` |
| **Parola** | `12345678` (WPA2-PSK, Kanal 1, maks. 2 istemci) | `UartWifiRelay.ino:7, 111` |
| **IP & TCP Port** | `192.168.4.1:14550` (`TCP_NODELAY`, `MSG_DONTWAIT`) | `UartWifiRelay.ino:8, 112, 128` |
| **RF Çıkış Gücü** | `WIFI_POWER_8_5dBm` (WROOM-32D röle) | `UartWifiRelay.ino:118` |
| **Telemetri Hızı & Biçimi** | `~20 Hz`, `GCS R:<roll> P:<pitch> S:<state> A:<arm> M:<mode> FS:<fs> LC:<lc> TH:<th> CH:<c1..c8> ...` | `SerialMonitor.cpp:412-436`, `UartWifiRelay.ino:27-31` |

### GCS (`imu_web.py`) Çalıştırma
```powershell
# 1) Bilgisayarın Wi-Fi bağlantısını "SuperNova-FC" (şifre: 12345678) ağına bağlayın.
# 2) Doğrudan kablosuz TCP köprüsüyle GCS + 3B Simülatör sunucusunu başlatın:
python O:\SuperNova\imu_web.py wifi

# İsteğe bağlı özel IP/port belirtimi:
python O:\SuperNova\imu_web.py wifi:192.168.4.1:14550

# Otomatik yedek (USB COM portu yoksa imu_web.py 192.168.4.1:14550 adresine otomatik düşer):
python O:\SuperNova\imu_web.py COM7
```
- Tarayıcıdan `http://127.0.0.1:8765/` (Mission Planner GCS) veya `http://127.0.0.1:8765/#sim` (3B Simülatör) adresini açın.
- `imu_web.py` (`_TcpGcsStream`), TCP soketi açılsa bile geçerli bir `GCS R:...` satırı gelmeden `connected: true` vermez ve `2.5 s` akış kesintisinde bağlantıyı yeniler.
- **Not:** `UartWifiRelay.ino` tek yönlü telemetri akışı (S3 → WROOM-32D → GCS) taşır. Çift yönlü kalibrasyon/tanılama komutları (`CAL_LEVEL`, `SET_AXES`, `RC_CAL_*`, `RELAY_STATUS`, `WIFI_STATUS`) S3 USB seri portu üzerinden çalışır.

---

## 4. Derleme Komutları (`arduino-cli`)

### Kart 1 — ESP32-S3 Uçuş Kontrolcüsü (`SUPERNOVA_UART_RELAY=1`)
```powershell
arduino-cli compile `
  --fqbn "esp32:esp32:esp32s3:USBMode=hwcdc,CDCOnBoot=cdc,FlashSize=16M,PartitionScheme=huge_app,PSRAM=disabled,FlashMode=dio,CPUFreq=80" `
  --build-property "compiler.cpp.extra_flags=-DSUPERNOVA_UART_RELAY=1" `
  --build-property "compiler.c.elf.extra_flags=-Wl,--wrap=esp_brownout_init" `
  O:\SuperNova\firmware_wifi\PlainFlightController
```

### Kart 2 — ESP32-WROOM-32D Wi-Fi Rölesi
```powershell
arduino-cli compile `
  --fqbn "esp32:esp32:esp32:FlashSize=4M,PartitionScheme=default,FlashMode=dio,CPUFreq=160" `
  O:\SuperNova\firmware_wifi\PlainFlightController\extras\UartWifiRelay
```

---

## 5. `plainFlightController/` Tabanına Göre Değişiklik Özeti

`O:\SuperNova\plainFlightController\` (`88` dosya) birebir korunur. `firmware_wifi/PlainFlightController/` içinde eklenen/değiştirilen bileşenler:
- **`SerialMonitor.cpp` / `SerialMonitor.hpp`:** `SUPERNOVA_UART_RELAY` altında `Serial1` (`GPIO21` RX, `GPIO39` TX, `500000 baud`) çıkışı, `RELAY_STATUS` tanılama çıktısı ve `WifiGcsBridge` satır yayını.
- **`FlightControl.cpp` / `FlightControl.hpp`:** USB ve TCP komut akışı ayrımı (`pollCommandStream`, `processGcsCommand`), `WIFI_STATUS` ve `RELAY_STATUS` komutları, güvenli portal kapanışı.
- **`InternalConfig.hpp`:** `DEVKIT_N16R8` üzerinde `SERIAL_PORT_1` (SBUS) için `Serial2` eşlemesi (CH343 UART0 tanılama hattını korur).
- **`WifiGcsBridge.hpp` (yeni) & `WifiConfig.cpp` / `WifiConfig.hpp` / `Configurator.hpp` / `DemandProcessor.cpp` / `DemandProcessor.hpp`:** İsteğe bağlı yerel S3 SoftAP köprüsü (otomatik RF başlatmaz) ve yapılandırma portalı paylaşım koruması.
- **`PlainFlightController.ino`:** Açılış tanılama kaydı (`esp_rom_printf`) ve brownout korumasını aktif tutan `__wrap_esp_brownout_init` uyumluluk sarmalayıcısı.
- **`extras/UartWifiRelay/UartWifiRelay.ino`:** Kart 2 (`ESP32-WROOM-32D`) UART2 → SoftAP TCP köprü yazılımı.
- **`extras/SoftApProbe/` & `extras/NoRfStart.cpp`:** RF başlatma ve anten olmadan doğrulama amaçlı masaüstü tanılama yardımcıları.
- Derleme çıktıları (`firmware_wifi/**/build/`, `build_wifi/`) `.gitignore` ile sürüm kontrolü dışında tutulur.
