# SuperNova — Sıfırdan Başlayan Ajan İçin Devir ve Mimari Rehberi (`v2.0`)

> **Bu belge sıfır bağlamla (hiçbir önceki sohbeti görmeden) projeye dahil olacak yeni bir ajan / Codex oturumu için tek başına yeterli olacak şekilde hazırlanmıştır.**

---

## 1. Kırmızı Çizgi Kuralları (İhlal Etme)

1. **Sürüm Kilidi — Yalnızca `v2.0`:** Projede, arayüzde, testlerde ve commit mesajlarında kullanıcı açıkça istemedikçe **`v2.0` dışında bir üst sürüm etiketi (`v2.1+`) kullanma**. Teslim öncesi mutlaka üst-sürüm regex taraması yap (0 eşleşme olmalı).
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
  - `5.5 kg` kalkış kütlesi, `1.4 m` kanat açıklığı, `0.35 m²` kanat alanı, **NACA 4412** kanat profili (`C_L0=0.38`, `C_Lmax=1.48`), dikdörtgen planform, **15° kanat dihedrali**, üstten montaj (`high`), **EPS Köpük (`eps_foam`, 9.5g pozitif kanat yükü sınırı)**, 45° V-kuyruk, burun tekerlekli iniş takımı, çift 3115 900 KV çekici motor (`Rm=0.060 Ω`, 2×60 A ESC), 4S 8000 mAh LiPo, `11×8.5` 2-palli pervane.
- **Birim Test Tabanı (`DEFAULT_AIRCRAFT_PARAMS` — `sim/sim_physics.js`):**
  - Eski birim testlerinin kararlılığı için `sim/sim_physics.js` sabiti `6.0 kg / NACA 2412 / 6S 6000mAh / 525 KV / realismMode: 'standard'` olarak korunur.
  - Tarayıcı arayüzü ise açılışta `#simRealism = checked` (`'pilot'`), `#simMap = 'modern'`, `#simGraphics = 'advanced'` ve aktif profili **`SuperNova`** seçer.

---

## 3. Depo ve Modül Haritası (`O:\SuperNova\`)

### Kök Dizin
- [`imu_web.py`](file:///O:/SuperNova/imu_web.py) — Yerel HTTP sunucusu (`GET /data` 28 anahtarlı telemetri, güvenli `/sim/<dosya>` sunumu, 8 POST API, UKB `Config.hpp` önizleme/indirme).
- [`ukb_config.py`](file:///O:/SuperNova/ukb_config.py) — UKB JSON yapılandırma doğrulayıcısı ve `Config.hpp` snippet üreteci (host JSON dosyasını saklar, C++ başlığına doğrudan yazmaz; 6 `MODEL_TYPE`, yerel ağ/LAN kilidi).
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
| `sim_scenarios.js` | 13 Türkçe eğitim senaryosu (kalkış, LOS 8, stall/CH5, pist yaklaşma, Teknofest Savaşan İHA kilitlenme, saha dersleri 8–13) | `SCENARIOS`, `FlightLesson` |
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

## 5. Güncel Doğrulanmış Test Durumu (`v2.0`)

Son tam doğrulama çalıştırmalarının tamamı **0 hata / 0 atlama** ile geçti:

| Paket / Kontrol | Sonuç | Kapsam & Notlar |
|---|---|---|
| `node --test --test-isolation=none O:\SuperNova\sim\*.test.mjs` | **157/157 PASS** | 13 test paketi; Wave 1 (`R1..R11`), hasar (`F1..F11`), `sim_renderer` (4 harita + 2 grafik kipi + PAPI + VAO bellek sayacı), kontrol, ses, senaryo |
| `node O:\SuperNova\tests\test_physics_e2e.mjs` | **62/62 PASS** | 6DOF, FC durumları, V-tail mikser, rüzgâr, E-M |
| `node O:\SuperNova\tests\test_scenarios_e2e.mjs` | **11/11 PASS** | Senaryolar, LOS kamera, yaklaşma & iniş puanlama |
| Python birim testleri (`test_v11*.py` 7, `test_rc*.py` 4, `test_field*.py` 3) | **14/14 PASS** | Sunucu API, UKB `Config.hpp`, RC tazeliği, başlatıcı |
| `python O:\SuperNova\tests\run_e2e.py --mode full --tier all` | **148/148 PASS** | `test_server_api.py` 19 + `test_physics_e2e.mjs` 62 + `test_scenarios_e2e.mjs` 11 + `test_browser_e2e.py` 56, `cdn_violations=0`, `plainFlightController/` 88 dosya `0` değişiklik |
| SwiftShader CPU WebGL2 (`test_T4_03`) | **58.4 FPS** | En uzun kare aralığı 33.3 ms |
| Donanım GPU WebGL2 (`NVIDIA GeForce RTX 5080 Laptop GPU`, D3D11) | **60.0 FPS** (`advanced` ve `simple`) | Marmara yaklaşması, 1280×800 tarayıcı, her kipte 2.5 sn örnekleme, en uzun kare aralığı 16.8 ms, `glErr = 0` |

---

## 6. Faz 3 Uygulaması · 4 Aralık 2026

1. **Pilot eğitimi.** Senaryo menüsündeki **Motor Arızası — Tek Motor Yaklaşma** sol pervane kırıkken başlar. Pilot V-kuyruk yön trimini ayarlayıp çalışan sağ motorla iki saniye dengeli alçalır ve piste iner. **Yüksek İrtifa Kısa Pist Kalkışı & İptal (RTO)** dersinde son 80 m kullanılır. Ders koşulları 1.800 m saha rakımı ve 35 °C olarak seçildi (hesaplanan yoğunluk irtifası 2.871 m). Koşuyu pist içinde durdurarak iptal etmek ve yeterli hızla kalkıp 15 m’ye tırmanmak ayrı ayrı puanlanır. Ders çıkışında asıl profil geri yüklenir.
2. **Bina türbülansı.** Pilot kipinde iki saha binasının rüzgâr altındaki akışa yanal ve dikey bileşenler eklenir. Etki rüzgâr yönünü izler ve mesafeyle azalır.
3. **Uçuş sonrası inceleme ve harita.** 10 Hz kara kutunun JSON/CSV çıktısında paket gerilimi (`packVoltageV`), paket akımı (`currentA`) ve etkin ESC’lerin en yüksek sıcaklığı (`escTemp`) bulunur. İniş veya kırım sonrasında grafikte her kanal ayrı seçilebilir. Marmara haritasının gelişmiş kipinde sahil yolu, yaya aksı, tek çizim çağrısıyla ALS ışıkları ve daha belirgin PAPI lambaları bulunur.
4. **Kumanda kaynağı geçişi.** Kaynak değiştiğinde simülatör önceki kaynaktan bekleyen RC paketlerini temizler. Pilot kipinde eski bir bağlantı kaybı bildiriminin sanal kumandayı kilitlemesi regresyon testinde denetlenir.
5. **Doğrulama komutları**
   ```powershell
   node --test --test-isolation=none O:\SuperNova\sim\*.test.mjs
   python -m unittest discover -s O:\SuperNova\tests -p "test_v11*.py"
   python -m unittest discover -s O:\SuperNova\tests -p "test_rc*.py"
   python -m unittest discover -s O:\SuperNova\tests -p "test_field*.py"
   python O:\SuperNova\tests\run_e2e.py --mode full --tier all
   ```
   Ayrıca `v2.0` dışı üst sürüm taraması boş, `git diff --stat -- plainFlightController` boş olmalıdır.

---

## 7. Aktif Devir Checkpoint (`06_UNIVERSAL_HANDOFF`)

```text
UTC / verici → alıcı / BASELINE veya CHECKPOINT = 2026-12-05T05:25:00Z / AGY-Coordinator → v2.0 Sürüm Commit & Etiket / CHECKPOINT
Depo kökü / worktree yolu / dal veya detached / HEAD / karşılaştırma tabanı = O:/SuperNova / O:/SuperNova (tek worktree) / main...origin/main / taban db0afa97b8466f9038747e5168e585568c80260a → v2.0 commit + tag v2.0 / r2 CHECKPOINT 2026-12-04T20:28:19Z
Test edilen içerik kimliği + algoritma / dosya manifesti veya erişim yolu = v2.0 mühürlü sivil arşiv (SuperNova_CivilSim_v2.0.zip): archiveSha256=d9c224588d5342f3094b644d4962c30dfa914d728fa97faa11fdc1b4bc89589a / treeSha256=79bd9c88875f712c720413187ffc7e2ad8fa6d81da551e80406c292a23690b20 (25 dosya); plainFlightController/ (88 dosya): 22e48c271e7c55ed0026cdb571ac63085fea4c942643b25a49af0a732291c531 (0 fark); docs/agent-prompts/ .gitignore ile yerel tutuldu.
İndeks kimliği / staged dosyalar ve fark özeti = 68b7eed75143e603fda4fec5dedf23d9c5c8114546777d28a53020233004dd92 / staged=0 (boş, sha256=e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855)
Unstaged dosyalar ve fark özeti / untracked yol + hash = 35 izlenen dosya unstaged (diff sha256=5c2c9861a6876ad422dc1ec1bb6763b57a000808295888ba2a3673edc24c1c24, status_z sha256=6d55266d19035575a06ead858ef10dca3fc67b49a6dbeda1f89de03f084914f9); untracked (audit paketi hariç 17 dosya): .github/workflows/civil-sim-ci.yml (3f4cb4ffe71361ca48c5db1ccb73632349adaf2d708eb0167281a14d761fbada), CIVIL_DISTRIBUTION.md (dac891a35a84c92514da912c93802d002cbde6cc1ac444a1d24c917433b9a628), PHYSICS_AUDIT.md (00c8e2b104753e929c247ffe2ff293d36624538f291d75dfee10f32fdef48538), VALIDATION_REPORT.md (4e30f149382855bc10f9149fb15063b1feb06bf015566fba8009b5f23d27408c), civil_dist.py (afb69a4be447c427b492875e37793ac2f8cc020fa7bebfd59b773ed38db96f7b), requirements-dev.txt (f9fde22575dbec10c06be4496bb92ac285358fd64fe79ebacca10a7a827c5e2a), requirements-gcs.txt (f40330351cc4799db89d1a637d0b61a09dd62691e4f72a43b05eef678e34995b), sim/sim_clock.js (d5a9ef25e3d74972dca8b2475c2e557e85928aac612cb697b19adaefe6be741a), sim/sim_clock.test.mjs (36de6fd26753338bd5ee1e1b3d56dc9078aaabfbef713da772d2d60e0854da4b), sim/sim_session.js (50c3bb0a033b10e59254e404eb8bd305ae255192de37627da287080fdb04d8a3), sim/sim_session.test.mjs (5abcb21dab31b9832afb2208ff1e953ae54ac04b8042a4729776ae98e0a586a1), sim/sim_vehicle_audit.js (e234d528170286f491dd1e43daee1bee99877d08e5960e269c41c86774177778), sim/sim_vv.test.mjs (910ce437e91699e0ba2da91fe1867639190711b0d9af95bf02660cb7d08c67fc), sim_server.py (957134cc090ad7f79cb36bf1ca59b73d1df7a763be14732047f5412b83b9d79e), tests/bench_hardware_classes.py (49820d2f34b5151f806eaff9244d0849271ff44df5f4155bdf1108fe054ad676), tests/test_civil_entrypoint_and_dist.py (ca915f5c12b61a8d3ef491d6ae481ce9321bb1ab5ba92d27bf8ed7de85013a72), tests/test_e2e_fixture_isolation.py (cf2a593077cf75f626f6e4972312d70d586e1422bbb7f95cf1c58db3f8fb6a77)
Değişen dosyalar ve hunk sahipleri / bilinmeyen sahiplik = r2 (S1/S2/S3/B1/B4) değişikliği (tek entegratör AGY Koordinatör): (1) sim/sim_physics.js (status.stallDir -1|0|1, propulsion.effectiveMotorFactors & thrustAvailable; sıfır aerodinamik katsayı değişikliği); (2) sim/sim_scenarios.js (evaluateStallWarning tek kaynaklı koç+HUD uyarısı, STALL_RECOVERY_CRITERIA 1.5 s havada kararlılık / |yatış|<20° / Vz>0.25 m/s / stallMargin>3 m/s / <60 m kayıp & >=80 puan / yer teması 0 puan failed / yüksek kayıp recovered_below_rubric passed=false; T-kuyruk 3 s korundu); (3) sim/sim_renderer.js (sim_scenarios.js'ten evaluateStallWarning importu — T0 sim_physics.js yasağı korundu, dinamik HUD uyarı kutusu genişliği); (4) sim/sim_session.js (SUPPORTED_EVENT_TYPES'a realism/failures/params eklendi, tik-sıralı yeniden uygulama, bilinmeyen/oynatım-yalnız session-v1 kayıtlarında NOT_RECOMPUTABLE, eski JSON/CSV'de INVALID_RECORD korundu); (5) sim/sim_ui.js (simCoach = lesson.coach, simRealism/simFailures/apply(params) olay kaydı, debrief açılışında anlık drawReadouts B4 düzeltmesi); (6) sim/sim_scenarios.test.mjs & sim/sim_session.test.mjs (S1/S2/S3 ve iki süreçli B1 regresyonları); (7) VALIDATION_REPORT.md, PHYSICS_AUDIT.md, sim/sim_vehicle_audit.js, TEST_INFRA.md (14 test dosyası + r2 mührü + belge uzlaştırmaları) & HANDOFF.md Bölüm 7. plainFlightController/, imu_web.py, ukb_config.py, AIRFIELD_MAPS.classic, GRAPHICS_QUALITIES.simple ve eski r1 ZIP (60e28975...) korunmuştur (commit/push/stash/reset/restore/clean yapılmadı).
Son çalışan checkpoint / önceki kimlik / yeniden kurma yolu veya eksik baytlar = r2 CHECKPOINT (c6d5e5146eebe40ea9f522ac0760e91b7dad5354fba996b746f350309007a44d) / önceki İş 6 CHECKPOINT: 11b288c06771aa449de7dfe41b17eda85792fef105e80cdd8f1f59f2c6584459 / çalışma ağacı commit edilmediği için bağımsız yeniden kurma garantisi yok
Aktif iş / tek sorumlu / yazma alanı / eşzamanlı işler ve entegrasyon sırası = NEON_STALL_VE_KAYIT (S1, S2, S3, B1 + B4) tamamlandı ve yeni r2 arşivi donduruldu; bağımsız @release-auditor denetimine sunuluyor / Tek entegratör: AGY Koordinatör.
Ortam, sürümler, cwd / cihaz, ağ ve dosya izolasyonu = Windows PowerShell 5.1, Node v26.4.0, Python 3.13.7, pySerial 3.5, Playwright 1.65.2, cwd=O:\SuperNova / gerçek seri cihaz=0, dış ağ=0, plainFlightController/ salt okunur, sivil kapsam, sürüm strictly v1.2 (git grep -n -i "v1\.3" → exit 1)
Tam komut → exit / araç sayıları (pass, fail, skip) / log yolu veya kısa çıktı =
  - ÖNCE/SONRA tarayıcı+Node probu (repro_s1_s2_s3_b1.py) → exit 0:
    * S1 neg (-20.7°, stallDir=-1): ÖNCE koç+HUD="STALL UYARISI — BURNU İNDİR + GAZ VER!" → SONRA koç===HUD==="NEGATİF STALL UYARISI — İTİŞİ BIRAK / BURNU TOPLA + GAZ VER!"
    * S1 pos (+31.7°, stallDir=1): koç===HUD==="STALL UYARISI — BURNU İNDİR + GAZ VER!"
    * S2 dead_stick (motorFactors=[0,0], thrustAvailable=false): ÖNCE HUD="GAZ VER" vs koç="süzülüş" → SONRA koç===HUD==="STALL UYARISI (MOTORSUZ) — BURNU İNDİR, SÜZÜLÜŞ HIZINA DÖN!"
    * S3 stall: ÖNCE steep82=97/100, onGround=60/100, highLoss(101.8m)=67/100 "tamamlandı" → SONRA steep82 summary="", onGround=0/100 failed, highLoss=66/100 recovered_below_rubric (passed=false)
    * B1 landing (#simRealism 2.3 s'de kapatıldı): ÖNCE orig 84/100 soft @ 23.451 s vs rec 77/100 hard @ 22.145 s (maxDiff=14.47) → SONRA events=["input","realism"], orig===rec (236 örnek, 23.451081993676805 s, 84/100 YUMUŞAK İNİŞ ✓, firstDiffRow=-1, maxDiff=6.49e-15)
  - node --test tests/test_physics_e2e.mjs → exit 0 (62/62 PASS)
  - node --test sim/sim_realism_validation.test.mjs sim/sim_controls.test.mjs → exit 0
  - node --test sim/sim_vv.test.mjs sim/sim_field.test.mjs → exit 0
  - node --test sim/sim_clock.test.mjs sim/sim_session.test.mjs → exit 0 (26/26 PASS)
  - node --test sim/sim_scenarios.test.mjs sim/sim_renderer.test.mjs → exit 0 (29/29 PASS, T0 PASS)
  - node --test --test-isolation=none O:\SuperNova\sim\*.test.mjs O:\SuperNova\tests\test_physics_e2e.mjs O:\SuperNova\tests\test_scenarios_e2e.mjs → exit 0 (271/271 PASS)
  - python -B -m unittest discover -s O:\SuperNova\tests -p "test_field_launcher.py" -v → exit 0 (4/4 PASS)
  - python -B -m unittest discover -s O:\SuperNova\tests -p "test_civil_entrypoint_and_dist.py" -v → exit 0 (5/5 PASS)
  - python -B -m unittest discover -s O:\SuperNova\tests -p "test_e2e_fixture_isolation.py" -v → exit 0 (3/3 PASS)
  - python -B -m unittest discover -s O:\SuperNova\tests -p "test_rc_freshness.py" -v → exit 0 (5/5 PASS)
  - python -B -m unittest discover -s O:\SuperNova\tests -p "test_v11_lan_and_ukb.py" -v → exit 0 (11/11 PASS)
  - python -B -m unittest discover -s O:\SuperNova\tests -p "test_server_api.py" -v → exit 0 (19/19 PASS, cdn_violations=0)
  - python -B O:\SuperNova\civil_dist.py --verify ...\release_candidate_v1.2_r2\SuperNova_CivilSim_v1.2.zip → exit 0 (ok=true, fileCount=25, errors=[])
Koşulmayan gruplar / gerekçe / mevcut hata ile yeni regresyonun kanıtı = Gerçek SuperNova fiziksel ölçümleri (tartım/CG/itki sehpası/süzülme/pozitif-negatif stall uçuş verisi), bu makine dışındaki cihaz sınıfları (düşük güçlü iGPU, mobil/tablet, fiziksel ikinci LAN bilgisayarı, USB RC/gamepad) ve insan eğitmen pilot çalışması açık (OPEN) olarak bırakılmıştır.
Kabul edilen karar + kanıt / açık iddia + eksik veri = Sürüm kararını bağımsız denetçi (@release-auditor) verir; S1/S2/S3/B1 yazılım engelleri önce/sonra kanıtlarıyla kapatıldı, fiziksel geçerleme (physicalValidationClosed=false) ve saha/eğitmen çalışmaları açık.
Sıradaki tek somut işlem / önkoşul / ölçülebilir bitiş koşulu = Yeni r2 arşivinin (969918704958c476d68b8a8ba9527b7059a6067bc12daedc14a0d14d9acddd99) bağımsız @release-auditor tarafından denetlenmesi ve INDEPENDENT_RELEASE_AUDIT_REPORT_R2.md raporunun üretilmesi.
Kaydı yazdıktan sonra oluşan salt belge farkı = HANDOFF.md Bölüm 7 İş 6 CHECKPOINT bloğu bu r2 CHECKPOINT bloğu ile güncellendi.
```
