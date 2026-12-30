# SuperNova UKB + 3D Multi-Airframe Flight Simulator (`v2.0`)

Sabit kanatlı İHA pilot eğitimi için donanım tabanlı fırçasız motor/batarya/pervane fizik çözücülü, sabit adımlı `60 Hz` fizik saatli, sürümlü uçuş kayıtlı (`supernova.flight_session` `v1`), çoklu kuyruk/motor/iniş takımı destekli, ESP32-S3 UKB (`plainFlightController`) uyumlu ve %100 çevrimdışı WebGL2 3D uçuş simülatörü monoreposu.

> **Varsayılan Araç Profili (`SuperNova`):** Simülatör ilk açılışta canlı fabrika profili olan **5.5 kg** kalkış kütlesi, **1.4 m** açıklık / **0.35 m²** alan, **dikdörtgen kanat**, **NACA 4412** profili, **15° kanat dihedrali**, flapsız üstten kanat, **EPS köpük (`eps_foam`)** kaplama, **4 servolu 45° klasik V-kuyruk**, **burun tekerlekli** iniş takımı ve sağ/sol kanatta **çift 3115 900 KV** çekici motor (`Rm = 0.060 Ω`) · **2×60 A ESC** · **4S 8000 mAh LiPo** · **11×8.5 2-palli** pervane verileriyle açılır; simülatörde **en son hangi profil veya şablon açıldıysa/kaydedildiyse sonraki açılışta otomatik olarak o profil yüklenir**.

---

## Sürüm Geçmişi

| Sürüm | Tarih | Özet Değişiklikler |
|---|---|---|
| **v1.0** | **28 Kasım 2026** | İlk monorepo sürümü (`78de27b`–`56b2392`): ESP32-S3 `PLANE_FULL_HOUSE_V_TAIL` UKB firmware koruması, Mission Planner GCS (`127.0.0.1:8765`), WebGL2 3D V-Tail simülatör sahnesi ve HUD, çevrimdışı Web Audio uçuş sesleri, 4 katmanlı E2E doğrulama altyapısı. |
| **v1.1** | **2 Aralık 2026** | **Modüler 6DOF Fizik Motoru** (`sim_propulsion.js`, `sim_aero.js`, `sim_atmosphere.js`, `sim_gear.js`, 4. derece Lie-Grubu RK4 entegratörü, 10 şeritli blade-element kanat + Wieselsberger yer etkisi, Rankine-Froude + BEMT `1−J^1.75` hatve hızı, Dryden MIL-F-8785C türbülans, 3 tekerlekli iniş takımı, koşullu anti-windup PIDF), sol/sağ **tek motor arızası** eğitimi, **aynı ağdan (LAN) çoklu erişim** (`0.0.0.0:8765` + yerel UKB yazma kilidi), **simülasyon içi modüler klavye/oyun kolu/RC tuş atama ve kalibrasyon paneli**, **gerçek uçuş UKB `CH5–CH8` kanal/mod yapılandırması**, canlı Pre-Flight güvenlik kontrol listesi, `Config.hpp` kod dışa aktarma, ESP32 T8FB `RC_CAL_SAVE_ACK:1` doğrulaması ve PS5 DualSense desteği. |
| **v1.2** | **4 Aralık 2026** | **İlk İlkelerden Donanım Çözücü, Çoklu Gövde/Aerodinamik Platform, Pilot Gerçekçiliği, 4 Harita, Kara Kutu & Saha Eğitim Modülleri (`sim_airframe_calc.js`, `sim_realism.js`, `sim_blackbox.js`, `sim_debrief.js`)**: Gerçek **`SuperNova`** varsayılan profili (`5.5 kg`, `1.4 m`, `0.35 m²`, `NACA 4412`, `15°` dihedral, `eps_foam`, `11×8.5` 2-palli pervane, `4S 8000 mAh`, `2×3115 900 KV`) ve en son açılan profil/şablonun otomatik korunması; 1000 Hz IMU, 50 Hz servo + blowback, 1-RC LiPo Thevenin, motor/ESC termal ve bina rüzgâr altı türbülansı; 4 seçilebilir harita (`classic`, `modern`, `marmara_kulliye`, `valley`) ve `advanced`/`simple` grafik kipi; `10 Hz` / `6.000` örneklik kara kutu + JSON/CSV dışa aktarım; `4 · Hangar` kamerası ve yeni uzmanlık dersleri (`dead_stick`, `hand_launch_drill`, `deep_stall_recovery`, `single_engine_circuit`, `single_engine_approach`, `short_field_rto`). |
| **v2.0** | **5 Aralık 2026** | **Aygıtsız Sivil Simülatör Girişi, Sabit `60 Hz` Fizik Saati, Sürümlü Uçuş Kaydı, Tek Kaynaklı Stall Uyarıları & Yazılım V&V (`sim_server.py`, `civil_dist.py`, `sim_clock.js`, `sim_session.js`, `sim_vehicle_audit.js`)**: Saf Python 3 stdlib aygıtsız sivil giriş (`sim_server.py`, `sim_rtx.py --sim-only`) ve SHA-256 mühürlü bağımsız sivil dağıtım arşivi (`SuperNova_CivilSim_v2.0.zip`); kare hızından bağımsız sabit `60 Hz` fizik saati (`sim_clock.js`); `supernova.flight_session` `v1` oturum kaydı, uçuş içi `realism`/`failures`/`params` olaylarının etkin fizik tikinde kaydedilip iki süreçte bit-özdeş yeniden hesaplanması; pozitif/negatif AoA (`stallDir`) ve motorsuz (`dead_stick`) durumlarını kapsayan tek kaynaklı koç + HUD stall uyarıları (`evaluateStallWarning`) ile `STALL_RECOVERY_CRITERIA` (`1.5 s` havada kararlılık, `|yatış|<20°`, `Vz>0.25 m/s`, `<60 m` kayıp) rubriği; `62` girdilik SuperNova parametre köken/V&V manifesti; izole E2E test altyapısı (`127.0.0.1:0`, geçici UKB JSON, sıfır seri cihaz) ve GitHub Actions CI. |

---

## `v2.0` Öne Çıkan Yenilikler

- **Aygıtsız Saf-Stdlib Sivil Giriş & Mühürlü Dağıtım:** `sim_server.py` ve `sim_rtx.py --sim-only` yalnızca Python 3 standart kütüphanesiyle (`pyserial` gerektirmeden) `127.0.0.1:8765` üzerinde açılır; `civil_dist.py` deterministik SHA-256 mühürlü bağımsız sivil dağıtım arşivi (`SuperNova_CivilSim_v2.0.zip`) üretir ve doğrular.
- **Kare Hızından Bağımsız `60 Hz` Sabit Fizik Saati:** `sim/sim_clock.js` ile 30/60/144 Hz ve düzensiz kare sürelerinde bit-özdeş kara kutu çıktısı; sekme duraklatma/devamda zaman sıçraması koruması.
- **Sürümlü Uçuş Oturumu & Uçuş İçi Olay Tekrarı:** `sim/sim_session.js` (`supernova.flight_session` `v1`) uçuş içi `input`, `source`, `wind`, `pause`, `realism`, `failures` ve `params` değişikliklerini etkin fizik tikinde kaydeder ve iki bağımsız süreçte bit-özdeş yeniden hesaplar; eski JSON/CSV dosyaları oynatım için okunur.
- **Tek Kaynaklı Stall Uyarıları & `stall` Eğitim Rubriği:** Pozitif/negatif hücum açısı yönüne (`status.stallDir`) ve mevcut itkiye (`propulsion.thrustAvailable`, ör. motorsuz `dead_stick`) göre hem koç hem Canvas2D HUD aynı uyarıyı üretir (`evaluateStallWarning`); `stall` dersi `STALL_RECOVERY_CRITERIA` (`1.5 s` havada kararlılık, `|yatış| < 20°`, `Vz > 0.25 m/s`, `stallMargin > 3 m/s`, `< 60 m` irtifa kaybı & `≥ 80/100`) ile değerlendirilir.
- **Çift-ESP32 Kablosuz Telemetri Köprüsü (`firmware_wifi/` & `imu_web.py wifi`):** Kilitli `plainFlightController/` referansına dokunmadan geliştirilen kablosuz mimari (`ESP32-S3-DevKitC-1 N16R8` + `ESP32-WROOM-32D` · `UartWifiRelay.ino`): S3 `GPIO39 (TX1)` → WROOM `GPIO16 (RX2)`, S3 `GPIO21 (RX1)` ← WROOM `GPIO17 (TX2)`, `500000 baud` 8N1, ortak ESC BEC `5.17 V` (`5V`/`GND`), SoftAP `SuperNova-FC` / `12345678`, TCP `192.168.4.1:14550`, `python imu_web.py wifi` (USB yokken otomatik geçiş). Ayrıntılar için bkz. [firmware_wifi/README.md](firmware_wifi/README.md).
- **12 Sivil Pilotaj Dersi, 5 Harita, 2 Grafik Kipi & CAD Profilleri (`SuperNova v1` / `v2` / `v3`):** `classic` (korunan ilk harita), `modern`, `marmara_kulliye`, `valley` ve yerel veriyle açılan `rte_kulliyesi` (coğrafi referanslı kampüs modeli) haritaları; `advanced`/`simple` grafik kipi; `LOS`, `Chase`, `FPV` ve `Hangar` kameraları; fabrika `SuperNova` (`v1`) profiline ek olarak `SuperNova v2` (beyaz-siyah BWB kompozit · winglet · V-kuyruk) ve `SuperNova v3` (mat gri uzun menzil kompozit · ileri motor bomlu V-kuyruk) hazır profilleri ve prosedürel 3D WebGL2 CAD görünümleri.
- **İtki Referans Kalibrasyonu, Pil Kimyaları & Güç Aktarma Limit Denetimi (`sim/sim_calibration.js`, `sim/sim_airframe_calc.js`):** İsteğe bağlı CSV/JSON üretici/tezgâh verisiyle `A_CALIBRATED` / `B_HYBRID` / `C_THEORETICAL` ayrımı, `LiPo` / `LiHV` / `Li-Ion` / `LiFePO4` hücre gerilim eğrileri ve Motor/ESC/Batarya C/PDB/BEC/Konnektör/Kablo sınır denetimi (`evaluatePowertrainLimits`).
- **Doğrudan USB RC Kumanda (AT9S Pro / HID) & Tüm Sekmelerde `Algıla`:** Oyun kolundan (PS5 / Xbox) tamamen ayrık `USB RC Kumanda (AT9S Pro)` kaynağı ve kalibrasyon sekmesi (`CH1–CH4` çubuklar, `CH5` veya mandallı tek-çevrimli `SW1–SW8` ARM anahtarı, analog/unipolar ve çift-buton 3 konumlu uçuş modu, canlı `µs` kanal/anahtar göstergesi); USB RC, Oyun Kolu ve COM7 RC sekmelerinin tamamında tek tıkla `Algıla` ataması.
- **Diğer PC'ler İçin Otomatik `sim_rtx.py` Fallback:** `pyserial` veya `imu_web.py` olmayan bilgisayarlarda `sim_rtx.py` otomatik olarak saf Python stdlib `sim_server.py` (aygıtsız sivil kip) ile başlar, `127.0.0.1` IPv4 doğrulaması yapar ve tanılama kaydını `server_launch.log` dosyasına yazar.
- **Pilot Sınıfı Gerçekçilik & Yazılım V&V Manifesti:** 1000 Hz IMU, 50 Hz servo + blowback, 1-RC LiPo Thevenin, motor/ESC termal modeli, 10 şeritli dinamik stall, Dryden türbülans + bina rüzgâr altı türbülansı ve `62` girdilik SuperNova parametre köken/V&V manifesti (`sim/sim_vehicle_audit.js`).
- **İzole Test Altyapısı & GitHub Actions CI:** `127.0.0.1:0` geçici port, örnek başına geçici UKB JSON ve sıfır gerçek seri cihaz izolasyonu (`tests/e2e_lib.py`) + `.github/workflows/civil-sim-ci.yml`.

---

## İki Ayrık Giriş Yolu (Sivil Simülatör vs Referans Donanım GCS)

| Kullanım | Komut | Donanım / Seri Port | UKB Yazısı | `pyserial` | Varsayılan Dinleme |
|---|---|---|---|---|---|
| **Aygıtsız Sivil Simülatör** *(önerilen eğitim girişi)* | `python sim_server.py` veya `python sim_rtx.py --sim-only` | **Kapalı** (`serial` import/thread = 0) | **Kapalı** (`POST` → `405`, `/ukb_config` → `404`) | **Gerekmez** (saf Python 3 stdlib) | `127.0.0.1:8765` (isteğe bağlı `--lan` ile salt-okunur LAN) |
| **Referans Donanım GCS + UKB (USB veya Wi-Fi)** | `python imu_web.py COM7`, `python imu_web.py wifi` veya `python sim_rtx.py` | Açık (`COM7 @ 500000` veya Wi-Fi TCP `192.168.4.1:14550`) | Yerel bilgisayarda açık, LAN'da varsayılan kilitli | Gerekli (`requirements-gcs.txt`) | `0.0.0.0:8765` (`--local-only` ile `127.0.0.1`) |

- Aygıtsız sivil kip (`sim_server.py` / `sim_rtx.py --sim-only`) yalnızca **12 genel sivil pilotaj dersini** sunar; kapsam dışı eski hedef-takip senaryosunu, donanım UKB arayüzünü (`ukb_rc_ui.js`) ve `COM7` kaynağını gizler. Ayrıntılar ve mühürlü arşiv sınırları için bkz. [CIVIL_DISTRIBUTION.md](CIVIL_DISTRIBUTION.md).

---

## Bilimsel Kapsam: Tamamlanan Yazılım V&V vs Açık Fiziksel/Saha Doğrulaması

- **Tamamlanan (Yazılım Doğrulaması & Altyapı):**
  - E2E test altyapısı kök, `127.0.0.1:0` loopback, seri engelleme ve örnek başına geçici UKB JSON izolasyonu (`tests/e2e_lib.py`).
  - Render kare hızından bağımsız sabit adımlı `60 Hz` fizik saati (`sim/sim_clock.js`).
  - Sürümlü uçuş oturumu kaydı (`supernova.flight_session` `v1`), uçuş içi `realism`/`failures`/`params` olay kaydı, zamanlı oynatma ve iki taze Node sürecinde bit-özdeş yeniden hesaplama (`sim/sim_session.js`).
  - Pozitif/negatif hücum açısı ve motorsuz durumları birleştiren tek kaynaklı koç + HUD stall uyarıları (`evaluateStallWarning`) ve `STALL_RECOVERY_CRITERIA` ders rubriği (`sim/sim_scenarios.js`, `sim/sim_renderer.js`).
  - SuperNova `62` girdilik parametre köken/birim/belirsizlik manifesti + ISA 1976 analitik, aerodinamik denge, tasarım-dışı hold-out itki ve serbest uçuş `h/h/2/h/4` yakınsama doğrulaması (`sim/sim_vehicle_audit.js`, [PHYSICS_AUDIT.md](PHYSICS_AUDIT.md)).
  - Aygıtsız saf-stdlib sivil giriş (`sim_server.py`), `sim_rtx.py --sim-only` ve deterministik SHA-256 mühürlü sivil dağıtım arşivi (`civil_dist.py`).
- **Açık Kalan (Gerçek Fiziksel / Saha Kanıtı Gerektiren) İddialar:**
  - Gerçek SuperNova uçağına ait statik itki/akım tezgâhı, tartım/CG/eylemsizlik ve sakin hava süzülüş/stall uçuş ölçümleri henüz teslim edilmediği için **fiziksel model geçerlemesi açıktır** (`physicalValidationClosed: false`, bkz. [PHYSICS_AUDIT.md](PHYSICS_AUDIT.md)).
  - Düşük güçlü iGPU dizüstü / mobil tarayıcı sınıfları, ikinci fiziksel LAN bilgisayarı (Wi-Fi + güvenlik duvarı), fiziksel RC/gamepad USB uçtan-uca gecikmesi ve insan eğitmen/pilot öğrenme transferi gözlem raporu açıktır (bkz. [VALIDATION_REPORT.md](VALIDATION_REPORT.md)).

---

## Varsayılan Kontrol Atamaları (Simülasyon & Kumanda)

Simülasyon içindeki tüm tuş/eksen atamaları ve kalibrasyonlar **3D Uçuş Simülatörü** panelinin altındaki **"Kontrol ayarları, tuş atamaları ve kalibrasyon (Eğitim / Simülasyon)"** bölümünden değiştirilebilir.

### 1. Klavye (Simülasyon Varsayılanları)

| İşlev | Varsayılan Tuş(lar) | Açıklama |
|---|---|---|
| Sola / Sağa Yatış (Roll) | `A` / `D` | Kanat yatışı (sanal çubukla toplanır) |
| Burun Yukarı / Aşağı (Pitch) | `W` veya `↑` / `S` veya `↓` | Yunuslama (tercihe göre **Pitch Tersle** ile çevrilebilir) |
| Sola / Sağa Dümen (Yaw) | `Q` / `E` | V-Kuyruk dümen kontrolü |
| Gaz Artır / Azalt (Throttle) | `Sol/Sağ Shift` / `Sol/Sağ Ctrl` | Sürekli gaz kaydırıcısını artırır/azaltır |
| Tekerlek Freni | `B` | Pistte durma ve yer frenlemesi |
| Flap Aç / Kapat | `F` / `G` | 3 kademeli flap (`%0 / %50 / %100`, flaplı araçlarda) |
| Motor Kilidi Aç/Kapat | `T` | Sanal kumandada `ARM` / `DISARM` değişimi |
| Uçuşu Sıfırla | `R` | Aktif senaryoyu başlangıç durumuna döndürür |
| Kamera Seçimi | `1` / `2` / `3` / `4` | `1`: LOS (Yer Gözlemcisi), `2`: Chase (Takip), `3`: FPV (Kokpit), `4`: Hangar / Yüzey Kontrol (pistte `DISARMED`) |

### 2. Oyun Kolu (PS5 DualSense / Xbox / W3C Standart Varsayılanları)

| İşlev | Varsayılan Giriş | Varsayılan Ayar |
|---|---|---|
| Yatış (Roll) | Sağ Çubuk Yatay (`Eksen 2`) | Tersli: Hayır |
| Yunuslama (Pitch) | Sağ Çubuk Dikey (`Eksen 3`) | Tersli: Evet (öne itince burun aşağı) |
| Dümen (Yaw) | Sol Çubuk Yatay (`Eksen 0`) | Tersli: Hayır |
| Gaz (Throttle) | `R2 / RT` (`Düğme 7`) | Analog tetik (`0..100%`) |
| Tekerlek Freni | `L2 / LT` (`Düğme 6`) | Analog tetik (`0..100%`) |
| Motor Kilidi (`ARM/DISARM`) | `Çarpı / A` (`Düğme 0`) | Güvenlik kilidi: ARM için gaz `<%5` olmalı |
| Uçuş Modu Döngüsü (CH5) | `Üçgen / Y` (`Düğme 3`) | `PASS_THROUGH` ↔ `RATE` ↔ `SELF_LEVELLED` |
| Kamera Döngüsü | `Kare / X` (`Düğme 2`) | `LOS` → `Chase` → `FPV` (pistte `DISARMED` iken `Hangar` dahil) |
| Uçuşu Sıfırla | `Options / Start` (`Düğme 9`) | Aktif senaryoyu sıfırlar |
| Ölü Bölge / Expo | Deadzone `%8`, Expo `%0` | Simülatör kontrol panelinden kalibre edilebilir |

### 3. Doğrudan USB RC Kumanda (RadioLink AT9S Pro / USB HID Varsayılanları)

| İşlev | Varsayılan Giriş | Açıklama |
|---|---|---|
| Yatış / Yunuslama / Gaz / Dümen | `CH1` / `CH2` / `CH3` / `CH4` | AETR (tek tıkla TAER şablonu + yön çevirme + `Merkez`/`Sınır` kalibrasyonu) |
| Motor Kilidi (`ARM / DISARM`) | `CH5 (Eksen 4 · AUX1)` veya `SW1–SW8` | Mandallı anahtar: açma (gaz `<%5`) → ARM, tek seferde kapatma → anında DISARM (`ARM Anahtarını Çevir` destekli) |
| Uçuş Modu (3 Konumlu) | `CH6 (Eksen 5 · AUX2)` veya `SW1 + SW2` | Hem analog/unipolar tek kanal hem de çift HID anahtarlı 3 konumlu anahtar (`PASS_THROUGH` / `RATE` / `SELF_LEVELLED`) |
| Hızlı Atama (`Algıla`) | Tüm sekmelerde aktif | USB RC, Oyun Kolu ve COM7 RC sekmelerinde `Algıla` düğmesine basıp çubuğu oynatmak veya anahtarı çevirmek yeterli |

### 4. Gerçek RC Kumanda (Referans GCS — RadioLink T8FB + R8EF SBUS `CH1–CH8`)

| Kanal | Varsayılan İşlev | Varsayılan Aralık / Eşikler |
|---|---|---|
| `CH1`–`CH4` | Roll / Pitch / Throttle / Yaw | `1000–2000 µs` (`-1024..+1024`) |
| `CH5 (AUX1)` | 3-Konumlu Uçuş Modu | `LOW < 1250 µs`: `PASS_THROUGH` · `MID 1250–1750 µs`: `RATE` · `HIGH > 1750 µs`: `SELF_LEVELLED` |
| `CH6 (AUX2)` / `CH8 (AUX4)` | Pass-Through (`OUT7` / `OUT8`) | Yedek servo çıkışları |
| `CH7 (AUX3)` | `ARM / DISARM` Anahtarı | `<= 1750 µs`: `DISARMED` · `> 1750 µs (+512)`: `ARMED` (gaz yüksekken `WAITING_TO_DISARM`) |

---

## Aynı Ağdan (LAN) Paylaşım & Güvenlik Duvarı Kılavuzu

Aynı yerel ağdaki bilgisayarlar tarayıcı üzerinden simülatörü açabilir. **Not:** Her istemci kendi tarayıcısında bağımsız 6DOF fiziğini çalıştırır; istemciler arası paylaşılan çoklu uçak senkronizasyonu (multiplayer) bulunmamaktadır.

```powershell
# Aygıtsız sivil simülatörü yalnızca bu bilgisayarda başlat (önerilen varsayılan)
python sim_server.py

# Aygıtsız sivil simülatörü yerel ağa salt-okunur paylaş (seri port ve UKB kapalı)
python sim_server.py --lan --port 8765

# Referans donanım GCS + LAN sunucusu (USB COM7 @ 500000 veya doğrudan Wi-Fi SoftAP SuperNova-FC)
python imu_web.py COM7
python imu_web.py wifi
python imu_web.py COM7 --local-only
```

- **Windows Güvenlik Duvarı:** Aynı ağdaki diğer cihazlar bağlanamazsa Yönetici PowerShell'de `8765/TCP` portuna izin verin:

```powershell
New-NetFirewallRule -DisplayName "SuperNova Sim 8765" -Direction Inbound -Protocol TCP -LocalPort 8765 -Action Allow
```

---

## Fiziksel Sergi Kasası (3B Baskı Mekanik Gövde — X1C + 2× P2S)

SuperNova donanımını (**uçmayan / motorsuz / servosuz**) statik sergide kısa devre korumalı olarak sergilemek üzere **`604 × 468 mm`** ölçeğinde çift motor nacelli BWB V-kuyruk 3B baskı kasa tasarlanıp üretilmiştir:

- **CAD & Doğrulama:** `17/17` watertight STL (`fits_256_bed: true`), `10/10` elektronik mockup **`0.000 mm³`** çakışma (`cad/exhibition_enclosure/cad_manifest.json`, en yüksek `JST_Balance_Plug: 0.0001 mm³`).
- **Mekanik & Elektriksel Güvenlik:** IP2X **`≤2.4 mm`** soğutma panjurları, **`3× 2.2×12 mm`** WS2812 LED gözlem yarığı, çift **`Ø3.3 mm`** 90°-V **`R8EF`** anten çıkış tüpü, **`12× Ø6×3 mm`** neodyum mıknatıs yuvası ve multimetreyle doğrulanan **`XL4015 = 5.17 V`** regülatör çıkışı ([`Plate1ve2.jpeg`](Plate1ve2.jpeg), [`SonHalVİdeo.mp4`](SonHalVİdeo.mp4)).

### 6 Plakalık Hibrit PLA / PETG Üretim Tablosu (X1C + 2× P2S)

| Plaka | Yazıcı | Filament / Profil | Süre | Ağırlık |
|---|---|---|---:|---:|
| **Plate 1** | P2S #1 | Siyah PLA | `242 dk` (`4h 01m`) | `164.45 g` |
| **Plate 2** | P2S #1 | Siyah PETG (`0.28 mm`, `222` katman, `tree_slim`, PLA-matched) | `306 dk` (`5h 05m`) | `143.19 g` |
| **Plate 3** | P2S #2 | Beyaz PLA | `223 dk` (`3h 43m`) | `150.26 g` |
| **Plate 4** | P2S #2 | Beyaz PLA | `283 dk` (`4h 43m`) | `112.34 g` |
| **Plate 5** | X1C | Beyaz PLA | `116 dk` (`1h 55m`) | `87.97 g` |
| **Plate 6** | X1C | Beyaz PLA (`tree_slim`) | `204 dk` (`3h 23m`) | `99.16 g` |
| **TOPLAM (6 Plaka)** | **X1C + 2× P2S** | **`614.18 g PLA` + `143.19 g PETG`** | **`1374 dk` (`22h 54m`)** | **`757.37 g`** |

> Ayrıntılı baskı ve kısa devre korumalı montaj adımları: [`cad/exhibition_enclosure/docs/X1C_VE_P2S_BASKI_VE_MONTAJ_REHBERI.md`](cad/exhibition_enclosure/docs/X1C_VE_P2S_BASKI_VE_MONTAJ_REHBERI.md).

---

## Modüler Dizin Yapısı ve Sürüm Hijyeni

- `plainFlightController/` — Kilitli ESP32-S3 UKB referans firmware'i (`88` izlenen dosya, salt-okunur korunur; SHA-256 `22e48c271e7c55ed0026cdb571ac63085fea4c942643b25a49af0a732291c531`).
- `firmware_wifi/` — Çift-ESP32 kablosuz telemetri köprüsü kaynak kodları (`PlainFlightController` `-DSUPERNOVA_UART_RELAY=1` + `extras/UartWifiRelay/UartWifiRelay.ino`); ayrıntılı pinout ve derleme kılavuzu için bkz. [firmware_wifi/README.md](firmware_wifi/README.md).
- `firmware_stm32/` — STM32F103C8T6 kablolu USB/SWD GCS telemetri köprüsü kaynak kodları (`SuperNova_STM32F103_GCS`).
- `cad/` & `logo.jpeg` & `3115verileri.png` — SuperNova v2/v3 CAD referans görselleri, proje amblemi ve 3115 motor veri referansı.
- `X1_Carbon/` — Bambu Lab X1 Carbon (`BL-P001`) için dilimlenmiş 6 plaka `.gcode.3mf` dosyaları (`Plate1`–`Plate6`).
- `P2S/` — Bambu Lab P2S (`N7`) için dilimlenmiş PLA plakaları ve hibrit arka gövde PETG baskısı ([`P2S/Plate2_Fuselage_Rear_PETG.gcode.3mf`](P2S/Plate2_Fuselage_Rear_PETG.gcode.3mf)).
- `cad/exhibition_enclosure/` — `604 × 468 mm` sergi kasası CAD kaynakları (`build_enclosure.py`, `slice_for_bambu.py`, `cad_manifest.json`, `slice_summary.json`, `stl/` 17 watertight STL), baskı/montaj rehberi ([`cad/exhibition_enclosure/docs/X1C_VE_P2S_BASKI_VE_MONTAJ_REHBERI.md`](cad/exhibition_enclosure/docs/X1C_VE_P2S_BASKI_VE_MONTAJ_REHBERI.md)) ve render görselleri (`cad/exhibition_enclosure/renders/`).
- [`Plate1ve2.jpeg`](Plate1ve2.jpeg) & [`SonHalVİdeo.mp4`](SonHalVİdeo.mp4) — Gerçek açık iç hazne donanım doğrulaması (`XL4015 = 5.17 V`) ve montajlı sergi kasası son hal videosu.
- `proje/` — Nihai teslim paketi: demo video (`proje/SuperNova_Kablosuz_IMU_Demo_Final.mp4`), sunum (`proje/SuperNova_Sunum_V2_1/`), poster (`Grup_13_..._Poster.{pptx,pdf}`) ve teknik rapor (`Grup_13_..._Rapor.{docx,pdf}`). *(Yerel diskte korunur.)*
- `sim_server.py` — Saf Python 3 stdlib aygıtsız sivil simülasyon HTTP sunucusu (`127.0.0.1:8765`, `pyserial` gerektirmez).
- `civil_dist.py` — Deterministik SHA-256 mühürlü sivil dağıtım manifesti, ZIP arşivleyici ve doğrulayıcı (`26` dosya).
- `sim_rtx.py` — Harici GPU bayraklı Chrome/Edge başlatıcı (`--sim-only`, `--local-only`, `--allow-lan-ukb`, `--url`) ve otomatik `sim_server.py` fallback.
- `imu_web.py` & `ukb_config.py` — Referans Mission Planner GCS HTTP sunucusu (`0.0.0.0:8765`, USB `COM7 @ 500000` + Wi-Fi TCP `192.168.4.1:14550`) ve host JSON tabanlı UKB `Config.hpp` snippet üreteci.
- `python scripts/sunum_baslat.py` kampüsü varsayılan olarak açar. İlk ekranda `Otomatik tur · 60 sn` sanal pilotu, `Kokpit ve ayarlar` tüm kumandaları açar. Yerel Windows EXE ve video üretimi [sunum notunda](SUNUM_DEVIR.md) açıklanır.
- `sim/` — %100 çevrimdışı, sıfır harici CDN bağımlılıklı modüler simülatör dosyaları:
  - `sim_clock.js` — Render kare hızından ayrılmış sabit adımlı `60 Hz` fizik saati ve RC tazelik denetimi.
  - `sim_session.js` — Sürümlü uçuş oturumu (`supernova.flight_session` `v1`), uçuş içi olay kaydı, oynatma izi ve deterministik yeniden hesaplama.
  - `sim_vehicle_audit.js` — SuperNova `62` girdilik parametre köken manifesti ve analitik/hold-out V&V yardımcıları.
  - `sim_calibration.js` — İsteğe bağlı motor/pervane referans veri ayrıştırıcı (CSV/JSON) ve `A_CALIBRATED`/`B_HYBRID`/`C_THEORETICAL` kalibrasyon motoru.
  - `sim_airframe_calc.js`, `sim_propulsion.js`, `sim_aero.js`, `sim_atmosphere.js`, `sim_gear.js`, `sim_realism.js`, `sim_physics.js`, `sim_airfield.js` — 6DOF RK4 uçuş fiziği, ilk ilkelerden donanım çözücü, 4 pil kimyası, bağımsız güç aktarma limit denetimi, 10 şeritli aerodinamik, Dryden türbülans ve zemin/bina teması.
  - `sim_renderer.js` — Saf WebGL2 3B sahne (`T0`: `sim_physics.js` ve `sim_session.js` statik import'u yok), 5 harita (`classic` korunur; `rte_kulliyesi` yerel veri gerektirir), 2 grafik kipi (`advanced`/`simple`), 4 kamera, `SuperNova v1/v2/v3` görselleri ve tek kaynaklı stall HUD.
  - `sim_scenarios.js` — 12 sivil pilotaj dersi (`CIVIL_SCENARIOS`), tek kaynaklı `evaluateStallWarning` ve `STALL_RECOVERY_CRITERIA`.
  - `sim_blackbox.js`, `sim_debrief.js`, `sim_controls.js`, `sim_controls_ui.js`, `sim_gamepad.js`, `sim_audio.js`, `sim_ui.js`, `sim_styles.css` — Kara kutu, debrief, USB RC (AT9S Pro) + Oyun Kolu + Klavye + COM7 RC kalibrasyonu, sentez ses ve arayüz.
  - `ukb_rc_ui.js` — Yalnızca referans GCS (`imu_web.py`) içinde yüklenen gerçek uçuş UKB yapılandırma paneli (sivil arşiv dışında).
- `tests/` — İzole E2E, donanım sınıfı kıyaslama (`bench_hardware_classes.py`), sivil dağıtım (`test_civil_entrypoint_and_dist.py`), fixture izolasyonu (`test_e2e_fixture_isolation.py`) ve regresyon testleri.
- `requirements-gcs.txt`, `requirements-dev.txt`, `.github/workflows/civil-sim-ci.yml` — Sabitlenmiş sürümler (`Python 3.13.7`, `Node v26.4.0`, `pyserial==3.5`, `playwright==1.65.2`) ve CI doğrulama akışı.
- `.gitignore` kapsamı — Derleme çıktıları (`build/`, `build_wifi/`, `firmware_wifi/**/build/`, `tmp/`), büyük video ve teslim çıktıları (`deliverables/`, `*.mp4`), kişisel çalışma klasörleri (`Edit/`, `YunusEmirGemici_*.pdf`) ve ikili ders teslim belgeleri (`Grup_13_*.{docx,pdf,pptx}`, `BLM3007*.docx`, `SuperNova_Malzeme_Listesi*.xlsx`) yerel diskte korunurken Git geçmişi temiz tutulur.
- [firmware_wifi/README.md](firmware_wifi/README.md), [CIVIL_DISTRIBUTION.md](CIVIL_DISTRIBUTION.md), [PHYSICS_AUDIT.md](PHYSICS_AUDIT.md), [VALIDATION_REPORT.md](VALIDATION_REPORT.md), [TEST_INFRA.md](TEST_INFRA.md), [HANDOFF.md](HANDOFF.md) — Kablosuz firmware, sivil kapsam, mühendislik V&V, aday doğrulama, test runbook ve devir belgeleri.

### RTE Külliyesi Coğrafi Referanslı Kampüs Modeli (`rte_kulliyesi`)

`rte_kulliyesi` haritası, Öncelik 1 (izinli drone/yer fotoğrafları + GCP) ve Öncelik 2 (resmî vaziyet planı / mimari çizimler) kullanıcı verisi henüz sağlanmadığından **"dijital ikiz" değil, açık lisanslı verilerle üretilmiş "coğrafi referanslı kampüs modeli"** olarak sunulur (ayrıntılı denetim: [DIGITAL_TWIN_AUDIT.md](DIGITAL_TWIN_AUDIT.md), kaynak ve lisans kayıtları: [maps/rte_kulliyesi/SOURCES.md](maps/rte_kulliyesi/SOURCES.md)).

- **Açık Lisanslı Veri Kaynakları:** OpenStreetMap (`ODbL`), AWS Terrain Tiles (Terrarium z14), EOX Sentinel-2 Cloudless 2024 (`CC BY 4.0`). Çalışma anında dış ağ isteği yapılmaz (`0` external request); Esri World Imagery, Google Maps/Earth ve Yandex kullanılmaz. Arayüzde `#simMapAttribution` ile kaynak atfı yalnız `rte_kulliyesi` haritasında görünür.
- **Üretim ve Doğrulama Araçları (`scripts/`):** `fetch_rte_kulliyesi.py` (ham OSM/DEM/ortofoto indirme veya `--from-local`), `build_rte_campus.py` (`overrides.json` kalıcı bina düzeltme katmanı, chunk batching ve `data_manifest.json`), `build_rte_details.py` (cami, ağaç/prop instancing ve `933` katı silindirik engel çarpıştırıcısı), `eval_rte_ground_truth.py` (`ground_truth.json`, `INCOMPLETE_NO_GROUND_TRUTH`, `1.0 m` kabul eşiği ve `FAIL_PROVENANCE` kilidi), `import_rte_photogrammetry.py` (isteğe bağlı OBJ→ikili fotogrametri içe aktarıcı + yüz/plaka gizlilik bulanıklaştırma).
- **Görüntü ve uçuş modeli** — 3, 6 ve 12 m aralıklı arazi ağları kenarları paylaşır. Görüş hacmi, gölge ve yansıma için görünür nesneler ayrı seçilir. 1920×1080 gelişmiş A görünümünde kare başına üçgen sayısı 794.754’ten 387.346’ya indi. Aynı RTX 5080 Laptop GPU ile VSync sınırında yaklaşık 60 FPS ölçüldü. Ayrıntılar [ölçüm tablosunda](CIVIL_DISTRIBUTION.md). Tekerlekler kendi temas noktasının yüksekliği ve eğimiyle hesaplanır. Kanat boyunca örnekler iki fizik alt adımı arasında bina, çatı ve engellere karşı taranır. `data_manifest.json` fizik verilerini SHA-256 ile denetler.
- **Sivil Dağıtım Politikası (`civil_dist.py`):** `maps/rte_kulliyesi/` ikili/görüntü önbellekleri `.gitignore` ve 26 dosyalık mühürlü sivil dağıtım arşivi (`SuperNova_CivilSim_v2.0.zip`) **dışındadır**. Yerel üretim çalıştırılmadan `rte_kulliyesi` seçilirse simülatör uyarı verip güvenle `modern` haritada kalır.

### Güncel Doğrulanmış Test Özeti (`v2.0`)

| Paket | Komut | Sonuç |
|---|---|---|
| **Node Birim, Saat, Oturum (F5 RTE dahil), Renderer (F4 dahil) & V&V** | `node --test --test-isolation=none sim\*.test.mjs` | **256/256 PASS** (`14` dosya) |
| **Node 6DOF Fizik & Senaryo E2E** | `node tests\test_physics_e2e.mjs` · `node tests\test_scenarios_e2e.mjs` | **62/62** + **11/11 PASS** (**329/329** toplam Node) |
| **Python RTE, Sivil Giriş, İzolasyon, GCS, Wi-Fi & API** | `test_rte_ground_truth` (6), `test_rte_overrides` (5), `test_rte_photogrammetry` (3), `test_civil_entrypoint_and_dist` (7), `test_server_api` (20), `test_field_launcher` (7), `test_e2e_fixture_isolation` (3), `test_rc_freshness` (6), `test_v11_lan_and_ukb` (11) | **68/68 PASS** (`0` dış URL, `plainFlightController/` 88 dosya `0` değişiklik) |
| **Sivil Arşiv Mühür Doğrulaması** | `python civil_dist.py --output ...` · `--verify ...` | **PASS** (`25` dosya, `errors: []`, `rte` önbelleği hariç) |
| **RTE Ground Truth Değerlendiricisi** | `python scripts/eval_rte_ground_truth.py` | **EXIT 0 · `INCOMPLETE_NO_GROUND_TRUTH`** (`0/16` CP, `0/12` BH beklemede; `0` eşleşmeyen hedef) |

---

## Çalıştırma ve Doğrulama Komutları

```powershell
# 1) Aygıtsız sivil simülatörü başlat (pyserial gerektirmez)
python sim_server.py
# veya harici GPU tarayıcı penceresiyle:
python sim_rtx.py --sim-only

# 2) Mühürlü sivil dağıtım arşivi üret ve doğrula
python civil_dist.py --output C:\Temp\SuperNova_CivilSim_v2.0.zip
python civil_dist.py --verify C:\Temp\SuperNova_CivilSim_v2.0.zip

# 3) Node birim, saat, oturum, V&V, fizik ve senaryo testleri
node --test --test-isolation=none sim\*.test.mjs
node tests\test_physics_e2e.mjs
node tests\test_scenarios_e2e.mjs

# 4) Python sivil giriş, fixture izolasyonu, API ve referans GCS testleri
python -B -m unittest discover -s tests -p "test_civil_entrypoint_and_dist.py" -v
python -B -m unittest discover -s tests -p "test_e2e_fixture_isolation.py" -v
python -B -m unittest discover -s tests -p "test_rc_freshness.py" -v
python -B -m unittest discover -s tests -p "test_v11_lan_and_ukb.py" -v
python -B -m unittest discover -s tests -p "test_field_launcher.py" -v
python -B -m unittest discover -s tests -p "test_server_api.py" -v

# 5) Çıkarılmış sivil arşiv üzerinde donanım sınıfı + çift-istemci WebGL2 kıyaslaması
python -B tests\bench_hardware_classes.py

# 6) Opsiyonel: RTE Külliyesi çevrimdışı harita verilerini tek seferlik üret (.gitignore kapsamındadır)
# Önkoşul (yalnızca scripts/ üretim araçları için; sim_server.py saf Python stdlib ile çalışır):
pip install numpy pillow scipy
python scripts/fetch_rte_kulliyesi.py
python scripts/build_rte_campus.py
python scripts/build_rte_details.py
python scripts/eval_rte_ground_truth.py
```

Ayrıntılı ortam kurulumu, sandbox sınırları ve tam test akışı için bkz. [TEST_INFRA.md](TEST_INFRA.md).
