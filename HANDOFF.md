# SuperNova — Sıfırdan Başlayan Ajan İçin Devir ve Mimari Rehberi (`v1.2`)

> **Bu belge sıfır bağlamla (hiçbir önceki sohbeti görmeden) projeye dahil olacak yeni bir ajan / Codex oturumu için tek başına yeterli olacak şekilde hazırlanmıştır.**

---

## 1. Kırmızı Çizgi Kuralları (İhlal Etme)

1. **Sürüm Kilidi — Yalnızca `v1.2`:** Projede, arayüzde, testlerde ve commit mesajlarında **`v1.2` dışında bir üst sürüm etiketi (`v1.x` artışı) asla kullanma**. Teslim öncesi mutlaka üst-sürüm regex taraması yap (0 eşleşme olmalı).
2. **`plainFlightController/` Dokunulmazdır:** `O:\SuperNova\plainFlightController/` altındaki `88` izlenen dosya ESP32-S3 referans firmware'idir. Asla düzenlenmez.
3. **Klasik İlk Harita Dokunulmazdır:** `sim/sim_renderer.js` içindeki `AIRFIELD_MAPS.classic` (**"Klasik Saha (İlk Harita)"**, `mapStyle: 0`, `modernShading: 0`) kullanıcı için anı/referans haritasıdır; geometrisi, renkleri veya sahne akışı değiştirilmez.
4. **Sıfır Harici Ağ / CDN:** Python veya JS koduna asla harici URL/CDN ekleme (`cdn_violations = 0`).
5. **Üç Katmanlı Ayrım:** `sim/sim_renderer.js` modülü `sim/sim_physics.js` dosyasını statik olarak import edemez (`T0` testi denetler).
6. **Git Yazarı & Geçici Raporlar:** Commit yetkisi/ihtiyacı olduğunda yazar kesinlikle `Emir-Gemici <yunusgemici2007@gmail.com>` olmalıdır (`Co-authored-by` satırı **ekleme**). `tests/full_report.json` dosyasını doğrulamadan sonra sil; asla git'e ekleme.

---

## 2. Projenin Amacı ve Varsayılan Uçak Profili

**SuperNova**, iki parçalı bir İHA geliştirme ve pilot eğitim sistemidir:
1. Yer kontrol istasyonu & gerçek ESP32-S3 telemetri okuyucusu (`imu_web.py`, `ukb_config.py`).
2. Tarayıcıda saf WebGL2 + 6DOF + yüksek gerçekçilikli sabit kanat simülatörü (`O:\SuperNova\sim\`).

- **Tarayıcı Varsayılan Uçağı (`SuperNova` — `sim/sim_ui.js` içinde `RESOLVED_SUPERNOVA_DEFAULT`):**
  - `5.5 kg` kalkış kütlesi, `1.4 m` kanat açıklığı, `0.35 m²` kanat alanı, **NACA 4412** kanat profili (`C_L0=0.38`, `C_Lmax=1.48`), dikdörtgen planform, **15° kanat dihedrali**, üstten montaj (`high`), **EPS Köpük (`eps_foam`, 6.0g yapısal sınır)**, 45° V-kuyruk, burun tekerlekli iniş takımı, çift 3115 900 KV çekici motor (`Rm=0.060 Ω`, 2×60 A ESC), 4S 8000 mAh LiPo, `11×8.5` 2-palli pervane.
- **Birim Test Tabanı (`DEFAULT_AIRCRAFT_PARAMS` — `sim/sim_physics.js`):**
  - Eski birim testlerinin kararlılığı için `sim/sim_physics.js` sabiti `6.0 kg / NACA 2412 / 6S 6000mAh / 525 KV / realismMode: 'standard'` olarak korunur.
  - Tarayıcı arayüzü ise açılışta `#simRealism = checked` (`'pilot'`), `#simMap = 'modern'`, `#simGraphics = 'advanced'` ve aktif profili **`SuperNova`** seçer.

---

## 3. Depo ve Modül Haritası (`O:\SuperNova\`)

### Kök Dizin
- [`imu_web.py`](file:///O:/SuperNova/imu_web.py) — Yerel HTTP sunucusu (`GET /data` 28 anahtarlı telemetri, güvenli `/sim/<dosya>` sunumu, 8 POST API, UKB `Config.hpp` önizleme/indirme).
- [`ukb_config.py`](file:///O:/SuperNova/ukb_config.py) — UKB `Config.hpp` okuyucu/yazıcı ve güvenlik doğrulayıcısı (6 `MODEL_TYPE`, yerel ağ/LAN kuralı).
- [`sim_rtx.py`](file:///O:/SuperNova/sim_rtx.py) — Chrome/Edge tarayıcısını `--force-high-performance-gpu` ile harici GPU (RTX) üzerinde başlatan yardımcı script.

### `sim/` Modülleri
| Dosya | Sorumluluk | Önemli Semboller |
|---|---|---|
| `sim_physics.js` | Ana 6DOF RK4 çözücü, FC durum makinesi (`FLIGHT_STATES`), opsiyonel `pilot` alt adımlama ve hasar durumu | `VTailFlightSim`, `DEFAULT_AIRCRAFT_PARAMS`, `FLIGHT_STATES`, `WIND_PRESETS`, `computePerformanceMetrics` |
| `sim_realism.js` | Wave 1 yüksek gerçekçilik motoru (1000 Hz IMU, 50 Hz servo + blowback, 100 ms RC tampon, 1-RC LiPo Thevenin, motor bakır sargı termal yanması, dinamik rotor ataleti, bileşen ataleti + `Ixz`, düşük-Re düzeltmesi) | `VirtualImu`, `ServoBank`, `RcLinkBuffer`, `ElectroThermalBattery`, `stepMotorThermal`, `stepDynamicRotors`, `computeComponentInertia`, `computeLowReAeroAdjust` |
| `sim_aero.js` | Panel/şerit aerodinamiği, Goman-Khrabrov dinamik stall & `-3.5°` histerezisi (`stripSep`), McCormick yer etkisi (GE), T-kuyruk derin stall | `evaluateAirframeAero`, `evaluateTailForce`, `deriveAeroConstants`, `computeAirfoilCL`, `computeAirfoilCD` |
| `sim_propulsion.js` | Motor-ESC-LiPo-pervane eşleşik çözücü, ESC `60 A / 72 A / 81 A` termal + burst + sert OCP, windmilling ve P-faktörü | `evaluatePropulsion`, `solveCruiseTrimThrottle`, `motorThrust`, `fullPitchSpeed` |
| `sim_airframe_calc.js` | İlk ilkelerden donanım & geometri türetimi, 6 airfoil, 7 kuyruk, 4 motor yerleşimi, 8 hazır şablon | `solveBrushlessPropPoint`, `evalPropAerodynamics`, `computeLipoCellVoc`, `computeIsaAtmosphere`, `deriveAeroFromGeometry`, `AIRFRAME_TEMPLATES` |
| `sim_gear.js` | `tricycle`, `taildragger`, `belly` yer teması & süspansiyon kuvvetleri | `evaluateLandingGear` |
| `sim_atmosphere.js` | MIL-F-8785C Dryden sürekli atmosferik türbülans filtresi | `DrydenAtmosphere` |
| `sim_airfield.js` | Pist & bina çarpışma geometrisi (`north=40, east=75` & `100`) | `AIRFIELD_BUILDINGS`, `buildingContact` |
| `sim_renderer.js` | Saf WebGL2 3B sahne, NACA 4412 kanatlı model, 2048×2048 3×3 PCF Shadow FBO, Canvas2D HUD, 4 harita, 2 grafik kipi, PAPI ışıkları | `VTailRenderer`, `AIRFIELD_MAPS`, `GRAPHICS_QUALITIES`, `CAMERA_MODES`, `computePapiLights`, `computeHudTelemetryModel`, `buildAircraftBasisMatrix` |
| `sim_ui.js` & `sim_styles.css` | Tek bakışta kaydırmasız kokpit, profil/şablon yönetimi, gerçekçilik/harita/grafik seçicileri, arıza şeridi | `window.__supernovaSim`, `#simMap`, `#simGraphics`, `#simRealism`, `#simDamageStatus`, `#simProfile` |
| `sim_scenarios.js` | 11 Türkçe eğitim senaryosu (kalkış, LOS 8, stall/CH5, pist yaklaşma, Teknofest Savaşan İHA kilitlenme, saha dersleri 8–11) | `SCENARIOS`, `FlightLesson` |
| `sim_blackbox.js`, `sim_debrief.js`, `sim_audio.js`, `sim_controls.js`, `sim_controls_ui.js`, `sim_gamepad.js`, `ukb_rc_ui.js` | `10 Hz` kara kutu, Canvas2D debrief + JSON/CSV, WebAudio sentez motor sesi, DualSense/klavye kalibrasyonu, UKB arayüzü | `loadSimControls`, `mapRcChannelsForSim`, `mountDebrief` |

### Seçilebilir Haritalar (`AIRFIELD_MAPS`) ve Grafikler (`GRAPHICS_QUALITIES`)
- **`AIRFIELD_MAPS` (`#simMap`, kalıcılık anahtarı `supernova_airfield_map_v1`):**
  1. `modern` (`Modern Hava Üssü (PBR/PAPI)`, `mapStyle=1`) — Varsayılan UI haritası. Hangar, kule + dönen radar, dokulu asfalt pist, PAPI, uzak dağlar, ormanlar.
  2. `marmara_kulliye` (`Marmara Üni. RTE Külliyesi`, `mapStyle=3`) — Başıbüyük-Maltepe kampüsü: yatay Neo-Selçuklu avlulu Mühendislik/Teknoloji ve Tıp fakülteleri + güneş panelleri, kubbeli & çift minareli Külliye Camii, Rektörlük + Türk/Marmara bayrakları, spor kompleksi, güneyde Maltepe sahili, Marmara Denizi & Adalar ufku, PAPI.
  3. `valley` (`Dağ Vadisi Sahası`, `mapStyle=2`) — Alpin çevre sırtları, dağ evi ve vadi atmosferi, PAPI.
  4. `classic` (`Klasik Saha (İlk Harita)`, `mapStyle=0`, `modernShading=0`) — **Dokunulmaz ilk harita**.
- **`GRAPHICS_QUALITIES` (`#simGraphics`, kalıcılık anahtarı `supernova_graphics_mode_v1`):**
  1. `advanced` (`Gelişmiş (PBR / Gölge)`) — ACES tone mapping, GGX speküler, Schlick Fresnel kanopi, 2048×2048 Shadow FBO (3×3 PCF), 2 katman FBM bulut + Mie ufuk parıltısı, prosedürel pist/pervane dokuları, orman VAO çizimleri (`classic` harita hariç; `classic` harita hep klasik gölgelendirmeyi korur).
  2. `simple` (`Basit (Eskisi)`) — Eski hafif Blinn-Phong shader, Shadow FBO atlanır, klasik 1 katman gökyüzü ve sade zemin shader'ı, dokusuz klasik pist/pervane diski ve orman çizimleri atlanır.

---

## 4. Kritik Mimari Sözleşmeler ve Bilinen Tuzaklar

1. **Koordinat Sistemi (`NED/Up` ↔ `WebGL2`):**
   - Fizik ve telemetri `(north, east, up)` kullanır. WebGL2 sahne koordinatları `(X = east, Y = up, Z = -north)`. Dönüşüm için her zaman `aerospaceToWebgl` / `buildAircraftBasisMatrix` kullan.
2. **Donanım ARM Güvenlik Kilidi (`WAITING_TO_DISARM = 5`):**
   - Gerçek `plainFlightController` davranışı gereği `throttle > 0.05` (`ch[2] > -922`) iken `ARM` edilirse durum `WAITING_TO_DISARM`'a düşer ve motorlar `0 N` verir. Otomatik testlerde mutlaka önce `throttle: 0` ile arm edip sonraki adımda gaz aç.
3. **`VTailRenderer` Mock-GL Test Sözleşmeleri (`sim_renderer.test.mjs`):**
   - Kurucu varsayılanları (`mapId = 'classic'`, `graphicsQuality = 'advanced'`; `classic` üzerinde `modernShading=0`) eski mock-GL birim testlerinin değişmeyen çağrı sırasını korur.
   - `T9`, `T13`, kanat ucu/iniş takımı spy testleri VAO `drawElements` sayısını ve `programsDeleted === programsCreated`, `texturesDeleted === texturesCreated` eşitliklerini sıkı kontrol eder.
   - `_hasShadowFbo` yalnızca tam geçerli WebGL2 depth FBO kurulduğunda `true` olur; sahte/eksik mock-GL bağlamında güvenli şekilde `false` kalır.
4. **Hatalı `localStorage` Dayanıklılığı (`T2-F12-05`):**
   - `localStorage` okuyan tüm kodlar (`supernova_vtail_profiles_v1`, `supernova_realism_mode_v1`, `supernova_airfield_map_v1`, `supernova_graphics_mode_v1`) bozuk JSON / geçersiz değerde istisna fırlatmadan varsayılana dönmelidir.
5. **Üst Gösterge Çubuğu Görünürlüğü (`T1-F3-04`):**
   - Kokpit barına (`#simCockpitBar`) kontrol eklenirse üst göstergelerin (`speed`, `simSpeedKmh`, `alt`, `vz`, `heading`) alt kenarı daima `#simGlCanvas` üst kenarının üstünde (`box.bottom <= scene.top`) kalmalıdır.
6. **Playwright GPU ve Windows Sandbox Farkı:**
   - `tests/e2e_lib.py` (satır 39) headless CI taşınabilirliği için Chromium'u bilinçli olarak `--use-angle=swiftshader` ile başlatır. Gerçek RTX GPU testi için `--use-gl=angle --use-angle=d3d11 --force-high-performance-gpu` bayrakları veya `python O:\SuperNova\sim_rtx.py` kullanılır.
   - Windows ortamında `imu_web.py` / `unittest` localhost HTTP testleri, Playwright Chromium E2E testleri ve `git commit`/`push` işlemleri ağ/soket/kilit izni gerektirir (sandbox dışı çalıştırılmalıdır); saf `node --test` ve `py_compile` sandbox içinde çalışır.

---

## 5. Güncel Doğrulanmış Test Durumu (`v1.2`)

Son tam doğrulama çalıştırmalarının tamamı **0 hata / 0 atlama** ile geçti:

| Paket / Kontrol | Sonuç | Kapsam & Notlar |
|---|---|---|
| `node --test --test-isolation=none O:\SuperNova\sim\*.test.mjs` | **153/153 PASS** | 13 test paketi; Wave 1 (`R1..R11`), hasar (`F1..F11`), `sim_renderer` (4 harita + 2 grafik kipi + PAPI + VAO bellek sayacı), kontrol, ses, senaryo |
| `node O:\SuperNova\tests\test_physics_e2e.mjs` | **62/62 PASS** | 6DOF, FC durumları, V-tail mikser, rüzgâr, E-M |
| `node O:\SuperNova\tests\test_scenarios_e2e.mjs` | **11/11 PASS** | Senaryolar, LOS kamera, yaklaşma & iniş puanlama |
| Python birim testleri (`test_v11*.py` 7, `test_rc*.py` 4, `test_field*.py` 3) | **14/14 PASS** | Sunucu API, UKB `Config.hpp`, RC tazeliği, başlatıcı |
| `python O:\SuperNova\tests\run_e2e.py --mode full --tier all` | **147/147 PASS** | `test_server_api.py` 19 + `test_physics_e2e.mjs` 62 + `test_scenarios_e2e.mjs` 11 + `test_browser_e2e.py` 55; `cdn_violations=0`, `plainFlightController/` 88 dosya `0` değişiklik |
| SwiftShader CPU WebGL2 (`test_T4_03`) | **59.5 FPS** (`max gap 33.3 ms`) | Yazılımsal WebGL rasterleştiricide tam akıcılık |
| Donanım GPU WebGL2 (`NVIDIA GeForce RTX 5080 Laptop GPU`, D3D11) | **60.4 FPS (`advanced`) / 60.6 FPS (`simple`)** | `glErr = 0`, Vsync kilidinde stabil |

---

## 6. Sıradaki Görevler — Faz 3 Yol Haritası

Yeni başlayacak ajan için önerilen Faz 3 geliştirme adımları (mevcut 147/147 E2E + 153/153 Node testini kırmadan):

1. **Pilot Eğitimi & Senaryo Derinliği (`sim_physics.js`, `sim_scenarios.js`):**
   - Tek motor arızası (`propBroken` tek taraf) simülasyonunda asimetrik V-kuyruk trim pratiği ve **"Motor Arızası — Tek Motor Yaklaşma"** rehberli dersi.
   - Yüksek saha rakımı + sıcak hava (`Dense Altitude`) ile **"Yüksek İrtifa Kısa Pist Kalkışı & İptal (RTO)"** eğitimi.
   - `pilot` kipinde pist çevresi binaların (`AIRFIELD_BUILDINGS`) rüzgâr altı mekanik türbülans konisinin modellenmesi.
2. **Kara Kutu / Debrief Zenginleştirme (`sim_blackbox.js`, `sim_debrief.js`):**
   - `10 Hz` kara kutuya pil voltajı (`packVoltageV`), paket akımı (`currentA`) ve ESC sıcaklığı (`escTemp`) kanallarını ekleyip Debrief Canvas2D grafiğinde seçilebilir eğriler olarak sunmak.
3. **Gelişmiş Grafik & Marmara Kampüsü Detayları (`sim_renderer.js` — Yalnızca `advanced` kipi):**
   - `marmara_kulliye` kampüsünde sahil yolu / yaya aksı ve gelişmiş pist yaklaşma ışıkları (ALS) ile PAPI görsel netliğini artırmak; `classic` haritaya ve `simple` kipin hafifliğine dokunmadan RTX/4060 GPU bütçesini korumak.
4. **Zorunlu Doğrulama & Teslim Komutları:**
   ```powershell
   node --test --test-isolation=none O:\SuperNova\sim\*.test.mjs
   python -m unittest discover -s O:\SuperNova\tests -p "test_v11*.py"
   python -m unittest discover -s O:\SuperNova\tests -p "test_rc*.py"
   python -m unittest discover -s O:\SuperNova\tests -p "test_field*.py"
   python O:\SuperNova\tests\run_e2e.py --mode full --tier all
   ```
   Ayrıca `v1.2` dışı sürüm taraması boş, `git diff --stat -- plainFlightController` boş olmalıdır.
