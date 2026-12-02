# SuperNova UKB + 3D Multi-Airframe Flight Simulator (`v1.3`)

Teknofest takımları ve İHA pilotları için donanım tabanlı fırçasız motor/batarya/pervane fizik çözücülü, çoklu kuyruk/motor/iniş takımı destekli, ESP32-S3 UKB (`plainFlightController`) uyumlu, LAN çoklu erişimli ve %100 çevrimdışı WebGL2 3D uçuş simülatörü monoreposu.

---

## Sürüm Geçmişi

| Sürüm | Tarih | Özet Değişiklikler |
|---|---|---|
| **v1.0** | **28 Kasım 2026** | İlk monorepo sürümü (`78de27b`–`56b2392`): ESP32-S3 `PLANE_FULL_HOUSE_V_TAIL` UKB firmware koruması, Mission Planner GCS (`127.0.0.1:8765`), WebGL2 3D V-Tail simülatör sahnesi ve HUD, çevrimdışı Web Audio uçuş sesleri, 4 katmanlı E2E doğrulama altyapısı. |
| **v1.1** | **2 Aralık 2026** | **Modüler 6DOF Fizik Motoru v2.0** (`sim_propulsion.js`, `sim_aero.js`, `sim_atmosphere.js`, `sim_gear.js`, 4. derece Lie-Grubu RK4 entegratörü, 10 şeritli blade-element kanat + Wieselsberger yer etkisi, Rankine-Froude + BEMT `1−J^1.75` hatve hızı, Dryden MIL-F-8785C türbülans, 3 tekerlekli iniş takımı, koşullu anti-windup PIDF), **Teknofest Savaşan İHA Hedef Takip & Kilitlenme** senaryosu, sol/sağ **tek motor arızası** eğitimi, **aynı ağdan (LAN) çoklu erişim** (`0.0.0.0:8765` + yerel UKB yazma kilidi), **simülasyon içi modüler klavye/oyun kolu/RC tuş atama ve kalibrasyon paneli**, **gerçek uçuş UKB `CH5–CH8` kanal/mod yapılandırması**, canlı Pre-Flight güvenlik kontrol listesi, `Config.hpp` kod dışa aktarma, ESP32 T8FB `RC_CAL_SAVE_ACK:1` doğrulaması ve PS5 DualSense desteği. |
| **v1.2** | **2 Aralık 2026** | **İlk İlkelerden Donanım & Çoklu Gövde/Aerodinamik Platform (`sim_airframe_calc.js`)**: Pilotun girdiği **Motor KV, iç direnç (`Ω`), ESC akım limiti (`A`), LiPo hücre (`S`) / kapasite (`mAh`) ve pervane çapı × hatve × pal sayısı**ndan statik itki, yüklü devir, akım, gerilim düşümü, pervane uç Mach, uçuş süresi ve menzil hesabı; **ISA saha rakımı/sıcaklık** yoğunluk irtifası; **6 kanat profili** (`NACA 2412`, `NACA 4412`, `Clark Y`, `NACA 4415`, `NACA 0012`, `MH 45`) + Helmbold/Raymer türetilmiş polar; **7 kuyruk tipi** (`V-Tail`, `Ters V-Tail / TB2`, `T-Tail Deep-Stall`, `Konvansiyonel +`, `Haç`, `Çift Bomlu H-Kuyruk`, `Uçan Kanat / Delta Elevon`); **4 motor yerleşimi** (`Çift Kanat Üstü`, `Tek Burun Çekici` Tork/P-faktörü/Slipstream, `Tek Arka İtici`, `Çift İtici`); **kanat planformu** (`Trapez`, `Dikdörtgen`, `Eliptik`, `Delta`), **kanat ucu** (`Standart`, `Winglet`, `Hoerner`, `Endplate`), **gövde/yüzey kaplama** ve **harici görev podu (`+CD0`)**, **kanat burulması (Washout)**, **kuyruk kolu çarpanı**, **aileron diferansiyeli (%)**, **faydalı yük (`kg`)**, **3 iniş takımı** (`Tricycle`, `Taildragger Ground-Loop`, `Gövde İnişi`), **3 kademeli Flap** (`F`/`G`), CG **Statik Marj (%)**, **El Fırlatma (Hand Launch)**, **Dead-Stick kesinti**, **8 hazır Teknofest şablonu** ve profil altında **canlı hesaplanan mühendislik & uyarı özeti**. |
| **v1.3** | **2 Aralık 2026** | **Uçuş Kara Kutusu, Hangar Kamerası & Teknofest Saha Eğitim Modülleri (`sim_blackbox.js`, `sim_debrief.js`)**: İniş veya kırım anını `10 Hz` / `6.000` örneklik halka tamponda kaydeden **Uçuş Kara Kutusu** (TAS/CAS, irtifa, AoA, yatış/yunuslama, `nZ`, temas dikey hızı, batarya akım/gerilimi ve yüzey çıkışları), saf Canvas 2D **Uçuş Sonrası Değerlendirme Grafiği** ve **JSON / CSV dışa aktarım**; pistte `DISARMED` durumundayken yüzeyleri ve 3 kademeli flabı açı kaydırıcısıyla yakından kontrol ettiren **`4 · Hangar / Yüzey Kontrol` kamerası** (ARM veya havalanmada `Chase`'e döner); **4 yeni Teknofest uzmanlık dersi** (`dead_stick`, `hand_launch_drill`, `deep_stall_recovery`, `single_engine_circuit`); `0–18 m/s` hız ve `0–359°` yön kaydırıcılı **özel rüzgâr**, alçak irtifa **rüzgâr makası (wind shear)** ve isteğe bağlı **termik**; UKB `Config.hpp` dışa aktarıcısında **6 `MODEL_TYPE` seçici** (`PLANE_FULL_HOUSE_V_TAIL` .. `PLANE_ADVANCED_RUDDER_ELEVATOR`) ve `sim_rtx.py` için `--local-only`, `--allow-lan-ukb`, `--url` başlatıcı bayrakları. |

---

## Varsayılan Kontrol Atamaları (Simülasyon & Kumanda)

Simülasyon içindeki tüm tuş/eksen atamaları ve kalibrasyonlar **3D Uçuş Simülatörü (V-Tail)** sekmesinin en altındaki **"Kontrol ayarları, tuş atamaları ve kalibrasyon (Eğitim / Simülasyon)"** panelinden değiştirilebilir.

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

> Not: Oyun kolu USB/Bluetooth bağlantısı kesildiğinde simülatör otomatik olarak `FAILSAFE` durumuna geçip motorları keser; kol yeniden bağlandığında güvenlik için tekrar `ARM` gerektirir.

### 3. Gerçek RC Kumanda (RadioLink T8FB + R8EF SBUS `CH1–CH8` Varsayılanları)

| Kanal | Varsayılan İşlev | Varsayılan Aralık / Eşikler |
|---|---|---|
| `CH1` | Roll (Aileron) | `1000–2000 µs` (`-1024..+1024`), Sağ Çubuk Yatay |
| `CH2` | Pitch (Elevator) | `1000–2000 µs` (`-1024..+1024`), Sağ Çubuk Dikey |
| `CH3` | Throttle (Gaz) | `1000–2000 µs` (`-1024..+1024`), Sol Çubuk Dikey |
| `CH4` | Yaw (V-Tail Rudder) | `1000–2000 µs` (`-1024..+1024`), Sol Çubuk Yatay |
| `CH5 (AUX1)` | 3-Konumlu Uçuş Modu | `LOW < 1250 µs`: `PASS_THROUGH` · `MID 1250–1750 µs`: `RATE` · `HIGH > 1750 µs`: `SELF_LEVELLED` |
| `CH6 (AUX2)` | Pass-Through P1 (`OUT7`) | İniş takımı / yedek servo çıkışı |
| `CH7 (AUX3)` | `ARM / DISARM` Anahtarı | `<= 1750 µs`: `DISARMED` · `> 1750 µs (+512)`: `ARMED` (gaz yüksekken `WAITING_TO_DISARM`) |
| `CH8 (AUX4)` | Pass-Through P2 (`OUT8`) | Aydınlatma / yedek servo çıkışı |

---

## Eğitim (Simülatör) vs Gerçek Uçuş (UKB) Ayrımı

| Alan | Amaç | Nerede Bulunur? | Neleri Değiştirir? |
|---|---|---|---|
| **Simülasyon Kontrol Ayarları** | Pilot eğitimi (yalnızca tarayıcı/simülatör) | `3D Uçuş Simülatörü` sekmesi altı (`sim_controls.js`, `sim_controls_ui.js`) | Klavye tuşları, gamepad eksen/düğme atama & kalibrasyon, sim-içi RC kanal eşleme/expo/ölü bölge (ESP32 flash'ına dokunmaz) |
| **Gerçek Uçuş UKB Ayarları** | Gerçek uçuş donanım mimarisi (`ESP32-S3`) | `Modlar & Kumanda` sekmesi altı (`ukb_config.py`, `ukb_rc_ui.js`) | `MODE_CHANNEL` / `ARM_CHANNEL` (`CH5–CH8`), 3-konumlu mod atamaları (`PASS_THROUGH, RATE, SELF_LEVELLED, ACRO_TRAINER, PROP_HANG`), flap/heading-hold/prop-hang/diferansiyel itki bayrakları, canlı Pre-Flight kontrol listesi, ESP32 Flash RC/IMU kalibrasyonu ve `Config.hpp` dışa aktarma |

---

## Aynı Ağdan (LAN) Çoklu Oynama & Güvenlik Duvarı Kılavuzu

`imu_web.py` varsayılan olarak tüm ağ arayüzlerinde (`0.0.0.0:8765`) dinler; aynı Wi-Fi/LAN ağındaki bilgisayar, tablet veya telefonlar kendi tarayıcılarında bağımsız 6DOF WebGL2 uçuş simülatörünü çalıştırabilir:

```powershell
# Sunucuyu tüm yerel ağa açık başlat (varsayılan COM7 @ 500000)
python imu_web.py COM7

# Yalnızca bu bilgisayardan erişim isterseniz:
python imu_web.py COM7 --local-only

# Özel port veya LAN istemcilerine de UKB yazma izni:
python imu_web.py COM7 --port 8765 --allow-lan-ukb
```

- **LAN Bağlantısı:** Sunucu açılışta terminalde `http://<PC-IP>:8765/#sim` adresini yazar. Ayrıca web arayüzü üst çubuğundaki **`LAN: <ip>:8765`** rozetine tıklayarak paylaşım adresini tek tıkla kopyalayabilirsiniz.
- **Donanım Güvenliği (Varsayılan Kilit):** LAN istemcileri simülatörü özgürce uçurabilir; ancak `/calibrate`, `/set_axes`, `/rc_cal_*` ve `/ukb_config` yazma istekleri varsayılan olarak yalnızca sunucu bilgisayarından (`localhost`) kabul edilir (LAN'dan gelen yazma isteklerine HTTP `403` döner). İstenirse yalnızca `localhost` üzerinden arayüzdeki onay kutusuyla veya `--allow-lan-ukb` ile açılabilir.
- **Windows Güvenlik Duvarı:** Aynı ağdaki diğer cihazlar bağlanamazsa Yönetici PowerShell'de `8765/TCP` portuna izin verin:

```powershell
New-NetFirewallRule -DisplayName "SuperNova GCS 8765" -Direction Inbound -Protocol TCP -LocalPort 8765 -Action Allow
```

---

## Modüler Dizin Yapısı

- `plainFlightController/` — ESP32-S3 UKB firmware kaynak kodları (`PLANE_FULL_HOUSE_V_TAIL`, salt-okunur korunur).
- `imu_web.py` — Mission Planner GCS HTTP sunucusu (`0.0.0.0:8765`), `/network_info`, `/ukb_config`, seri port okuyucu (`COM7 @ 500000`) ve web arayüzü.
- `ukb_config.py` — Gerçek uçuş UKB `CH5–CH8` anahtar/mod doğrulama ve `Config.hpp` C++ kod üreteci.
- `sim_rtx.py` — Simülatörü yüksek performanslı GPU bayrağıyla (`--force-high-performance-gpu`) ayrı Chrome/Edge penceresinde açan başlatıcı (`--local-only`, `--allow-lan-ukb`, `--url` destekli).
- `sim/` — %100 offline, sıfır harici CDN bağımlılıklı modüler simülatör dosyaları:
  - `sim_airframe_calc.js` — ISA atmosferi, fırçasız motor KV / LiPo S / ESC / UIUC-APC pervane tork çözücüsü, airfoil kütüphanesi, Helmbold/Raymer türetilmiş polar, 8 Teknofest araç şablonu ve mühendislik özet hesaplayıcısı.
  - `sim_propulsion.js` — Tek/çift ve çekici/itici motor yerleşimleri, tek motor tork/P-faktörü/spiralling slipstream, Rankine-Froude + BEMT `1−J^1.75` itki modeli.
  - `sim_aero.js` — 10 şeritli Blade-Element kanat, 3 kademeli flap, dihedral/yüksek-alçak kanat kararlılığı, T-kuyruk Deep-Stall, Konvansiyonel/Haç/H-kuyruk ve Elevon mikseri.
  - `sim_atmosphere.js` — Deterministik Dryden MIL-F-8785C doğrusal + dönel türbülans atmosferi.
  - `sim_blackbox.js` & `sim_debrief.js` — `10 Hz` / `6.000` örneklik kara kutu halka tamponu, temas/kırım özeti, saf Canvas 2D yaklaşma grafiği ve JSON/CSV dışa aktarım.
  - `sim_gear.js` — `Tricycle`, `Taildragger` (burun-yukarı oturuş + ground-loop) ve `Gövde Kayağı / El Fırlatma` zemin temas modeli.
  - `sim_physics.js` — 4. derece Lie-Grubu RK4 6DOF uçuş dinamiği, `PlainFlightController` UKB modları, canlı pil tüketimi, özel rüzgâr/makas/termik, Statik Marj (%) ve E-M performans hesabı.
  - `sim_airfield.js` — Pist çevresi yapıları ve 3D süpürülmüş çarpışma geometrisi.
  - `sim_renderer.js` — Saf WebGL2 3D sahne; 7 kuyruk tipi, 4 motor dizilimi, flaplar, iniş takımları, rakip İHA, LOS / Chase / FPV / Hangar kameralar ve HUD.
  - `sim_scenarios.js` — 11 Türkçe pilotaj & Teknofest eğitim senaryosu (`free`, `takeoff`, `eight`, `stall`, `landing`, `combat`, `level`, `dead_stick`, `hand_launch_drill`, `deep_stall_recovery`, `single_engine_circuit`).
  - `sim_controls.js` & `sim_controls_ui.js` — Simülasyon içi modüler klavye (`4` Hangar ve `F/G` flap dahil), gamepad ve RC kanal atama/kalibrasyon yöneticisi.
  - `sim_gamepad.js` — W3C standart (PS5 DualSense / Xbox) kalibreli ve eksen/düğme yeniden atanabilir okuyucu.
  - `ukb_rc_ui.js` — `Modlar & Kumanda` sekmesi gerçek uçuş UKB `MODEL_TYPE`, `CH5–CH8` yapılandırma, çakışma ve Pre-Flight kontrol listesi arayüzü.
  - `sim_audio.js` — Çevrimdışı çok katmanlı motor, hava akışı, ESC ARM ve stall uyarı sesleri.
  - `sim_ui.js` & `sim_styles.css` — Donanım odaklı araç oluşturucu, canlı hesaplanan mühendislik özet kartı, kara kutu değerlendirme paneli, motor kesintisi (Dead-Stick) ve koyu tema stilleri.
  - `*.test.mjs` — Node.js birim, saha modülü, çoklu gövde/donanım ve uçuş regresyon testleri.
- `tests/` — 4 katmanlı E2E ve donanım/ağ test paketi (`run_e2e.py`, `test_server_api.py`, `test_physics_e2e.mjs`, `test_scenarios_e2e.mjs`, `test_browser_e2e.py`, `test_rc_freshness.py`, `test_v11_lan_and_ukb.py`, `test_v13_launcher.py`, `flight_measurements.mjs`).
- `TEST_INFRA.md` & `HANDOFF.md` — Test altyapısı kılavuzu ve mühendislik devir notları.

---

## Çalıştırma ve Testler

```powershell
# GCS + LAN Simülatör sunucusunu başlat (varsayılan COM7 @ 500000)
python imu_web.py COM7

# Ayrı yüksek performanslı GPU tarayıcı penceresiyle başlat (isteğe bağlı: --local-only / --allow-lan-ukb / --url)
python sim_rtx.py
```

```powershell
# Node birim, kontrol, saha modülü, çoklu gövde ve uçuş regresyon testleri (117 test)
node --test --test-isolation=none sim/sim_physics.test.mjs sim/sim_scenarios.test.mjs sim/sim_renderer.test.mjs sim/sim_flight_regressions.test.mjs sim/sim_audio.test.mjs sim/sim_gamepad.test.mjs sim/sim_controls.test.mjs sim/sim_airframe_calc.test.mjs sim/sim_field.test.mjs

# Seri akış tazelik testi + LAN/UKB yapılandırma & başlatıcı CLI testleri
python -m unittest discover -s tests -p test_rc_freshness.py -v
python -m unittest discover -s tests -p test_v11_lan_and_ukb.py -v
python -m unittest discover -s tests -p test_v13_launcher.py -v

# Tam 4 katmanlı E2E doğrulama paketi (Playwright WebGL2 + sunucu + fizik + senaryo = 146 test)
python tests/run_e2e.py --mode full --tier all
```
