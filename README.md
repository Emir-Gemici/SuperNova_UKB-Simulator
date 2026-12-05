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
- **12 Sivil Pilotaj Dersi, 4 Harita & 2 Grafik Kipi:** `classic` (korunan ilk harita), `modern`, `marmara_kulliye` ve `valley` haritaları; `advanced`/`simple` grafik kipi; `LOS`, `Chase`, `FPV` ve `Hangar` kameraları.
- **Pilot Sınıfı Gerçekçilik & Yazılım V&V Manifesti:** 1000 Hz IMU, 50 Hz servo + blowback, 1-RC LiPo Thevenin, motor/ESC termal modeli, 10 şeritli dinamik stall, Dryden türbülans + bina rüzgâr altı türbülansı ve `62` girdilik SuperNova parametre köken/V&V manifesti (`sim/sim_vehicle_audit.js`).
- **İzole Test Altyapısı & GitHub Actions CI:** `127.0.0.1:0` geçici port, örnek başına geçici UKB JSON ve sıfır gerçek seri cihaz izolasyonu (`tests/e2e_lib.py`) + `.github/workflows/civil-sim-ci.yml`.

---

## İki Ayrık Giriş Yolu (Sivil Simülatör vs Referans Donanım GCS)

| Kullanım | Komut | Donanım / Seri Port | UKB Yazısı | `pyserial` | Varsayılan Dinleme |
|---|---|---|---|---|---|
| **Aygıtsız Sivil Simülatör** *(önerilen eğitim girişi)* | `python sim_server.py` veya `python sim_rtx.py --sim-only` | **Kapalı** (`serial` import/thread = 0) | **Kapalı** (`POST` → `405`, `/ukb_config` → `404`) | **Gerekmez** (saf Python 3 stdlib) | `127.0.0.1:8765` (isteğe bağlı `--lan` ile salt-okunur LAN) |
| **Referans Donanım GCS + UKB** | `python imu_web.py COM7` veya `python sim_rtx.py` | Açık (`COM7 @ 500000`) | Yerel bilgisayarda açık, LAN'da varsayılan kilitli | Gerekli (`requirements-gcs.txt`) | `0.0.0.0:8765` (`--local-only` ile `127.0.0.1`) |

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

### 3. Gerçek RC Kumanda (Referans GCS — RadioLink T8FB + R8EF SBUS `CH1–CH8`)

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

# Referans donanım GCS + LAN sunucusu (varsayılan COM7 @ 500000, LAN UKB yazma kilitli)
python imu_web.py COM7
python imu_web.py COM7 --local-only
```

- **Windows Güvenlik Duvarı:** Aynı ağdaki diğer cihazlar bağlanamazsa Yönetici PowerShell'de `8765/TCP` portuna izin verin:

```powershell
New-NetFirewallRule -DisplayName "SuperNova Sim 8765" -Direction Inbound -Protocol TCP -LocalPort 8765 -Action Allow
```

---

## Modüler Dizin Yapısı

- `plainFlightController/` — ESP32-S3 UKB firmware kaynak kodları (`88` izlenen dosya, salt-okunur korunur).
- `sim_server.py` — Saf Python 3 stdlib aygıtsız sivil simülasyon HTTP sunucusu (`127.0.0.1:8765`, `pyserial` gerektirmez).
- `civil_dist.py` — Deterministik SHA-256 mühürlü sivil dağıtım manifesti, ZIP arşivleyici ve doğrulayıcı.
- `sim_rtx.py` — Harici GPU bayraklı Chrome/Edge başlatıcı (`--sim-only`, `--local-only`, `--allow-lan-ukb`, `--url`).
- `imu_web.py` & `ukb_config.py` — Referans Mission Planner GCS HTTP sunucusu (`0.0.0.0:8765`, `COM7 @ 500000`) ve host JSON tabanlı UKB `Config.hpp` snippet üreteci.
- `sim/` — %100 çevrimdışı, sıfır harici CDN bağımlılıklı modüler simülatör dosyaları:
  - `sim_clock.js` — Render kare hızından ayrılmış sabit adımlı `60 Hz` fizik saati ve RC tazelik denetimi.
  - `sim_session.js` — Sürümlü uçuş oturumu (`supernova.flight_session` `v1`), uçuş içi olay kaydı, oynatma izi ve deterministik yeniden hesaplama.
  - `sim_vehicle_audit.js` — SuperNova `62` girdilik parametre köken manifesti ve analitik/hold-out V&V yardımcıları.
  - `sim_airframe_calc.js`, `sim_propulsion.js`, `sim_aero.js`, `sim_atmosphere.js`, `sim_gear.js`, `sim_realism.js`, `sim_physics.js`, `sim_airfield.js` — 6DOF RK4 uçuş fiziği, ilk ilkelerden donanım çözücü, 10 şeritli aerodinamik, Dryden türbülans ve zemin/bina teması.
  - `sim_renderer.js` — Saf WebGL2 3B sahne (`T0`: `sim_physics.js` statik import'u yok), 4 harita (`classic` korunur), 2 grafik kipi (`advanced`/`simple`), 4 kamera ve tek kaynaklı stall HUD.
  - `sim_scenarios.js` — 12 sivil pilotaj dersi (`CIVIL_SCENARIOS`), tek kaynaklı `evaluateStallWarning` ve `STALL_RECOVERY_CRITERIA`.
  - `sim_blackbox.js`, `sim_debrief.js`, `sim_controls.js`, `sim_controls_ui.js`, `sim_gamepad.js`, `sim_audio.js`, `sim_ui.js`, `sim_styles.css` — Kara kutu, debrief, kontrol kalibrasyonu, sentez ses ve arayüz.
  - `ukb_rc_ui.js` — Yalnızca referans GCS (`imu_web.py`) içinde yüklenen gerçek uçuş UKB yapılandırma paneli (sivil arşiv dışında).
- `tests/` — İzole E2E, donanım sınıfı kıyaslama (`bench_hardware_classes.py`), sivil dağıtım (`test_civil_entrypoint_and_dist.py`), fixture izolasyonu (`test_e2e_fixture_isolation.py`) ve regresyon testleri.
- `requirements-gcs.txt`, `requirements-dev.txt`, `.github/workflows/civil-sim-ci.yml` — Sabitlenmiş sürümler (`Python 3.13.7`, `Node v26.4.0`, `pyserial==3.5`, `playwright==1.65.2`) ve CI doğrulama akışı.
- [CIVIL_DISTRIBUTION.md](CIVIL_DISTRIBUTION.md), [PHYSICS_AUDIT.md](PHYSICS_AUDIT.md), [VALIDATION_REPORT.md](VALIDATION_REPORT.md), [TEST_INFRA.md](TEST_INFRA.md), [HANDOFF.md](HANDOFF.md) — Sivil kapsam, mühendislik V&V, aday doğrulama, test runbook ve devir belgeleri.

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
```

Ayrıntılı ortam kurulumu, sandbox sınırları ve tam test akışı için bkz. [TEST_INFRA.md](TEST_INFRA.md).
