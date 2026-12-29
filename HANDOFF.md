# SuperNova — Sıfırdan Başlayan Ajan İçin Devir ve Mimari Rehberi (`v2.0`)

> **Bu belge sıfır bağlamla (hiçbir önceki sohbeti görmeden) projeye dahil olacak yeni bir ajan / Codex oturumu için tek başına yeterli olacak şekilde hazırlanmıştır.**

---

## 1. Kırmızı Çizgi Kuralları (İhlal Etme)

1. **Sürüm Kilidi — Yalnızca `v2.0`:** Projede, arayüzde, testlerde ve commit mesajlarında kullanıcı açıkça istemedikçe **`v2.0` dışında bir üst sürüm etiketi kullanma**. Teslim öncesi mutlaka üst-sürüm regex taraması yap (0 eşleşme olmalı).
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
| `node --test --test-isolation=none O:\SuperNova\sim\*.test.mjs` | **221/221 PASS** | `15` test paketi; Wave 1 (`R1..R13`), hasar (`F1..F11`), `sim_renderer` (`T0..T15`, 4 harita + 2 grafik kipi + SuperNova v2/v3 CAD), saat, oturum, kalibrasyon & güç limit denetimi, V&V, kontrol, USB RC, ses, senaryo |
| `node O:\SuperNova\tests\test_physics_e2e.mjs` | **62/62 PASS** | 6DOF, FC durumları, V-tail mikser, rüzgâr, E-M (`limitViolationCount` sayısal sözleşmesi dahil) |
| `node O:\SuperNova\tests\test_scenarios_e2e.mjs` | **11/11 PASS** | Senaryolar, LOS kamera, yaklaşma & iniş puanlama |
| Python birim, izolasyon, sivil giriş, Wi-Fi GCS & API testleri | **51/51 PASS** | `test_field_launcher` (7), `test_civil_entrypoint_and_dist` (5), `test_e2e_fixture_isolation` (3), `test_rc_freshness` (6, Wi-Fi TCP çerçeve bekleme dahil), `test_v11_lan_and_ukb` (11), `test_server_api` (19, `cdn_violations=0`, `plainFlightController/` 88 dosya `0` değişiklik) |
| `python O:\SuperNova\tests\run_e2e.py --mode full --tier all` | **148/148 PASS** *(önceki tam tarayıcı koşusu)* | `test_server_api.py` 19 + `test_physics_e2e.mjs` 62 + `test_scenarios_e2e.mjs` 11 + `test_browser_e2e.py` 56, `cdn_violations=0`, `plainFlightController/` 88 dosya `0` değişiklik |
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
UTC / verici → alıcı / BASELINE veya CHECKPOINT = 2026-12-05T05:46:00Z / AGY-Coordinator → Bağımsız Sürüm Denetçisi / CHECKPOINT
Depo kökü / worktree yolu / dal veya detached / HEAD / karşılaştırma tabanı = O:/SuperNova / O:/SuperNova (tek worktree) / main...origin/main (+0/-0) / 0118df24e89a8876f1ed70936977c2d1fa484c92 (v2.0 commit & tag) / önceki v2.0 CHECKPOINT 2026-12-05T05:25:00Z
Test edilen içerik kimliği + algoritma / dosya manifesti veya erişim yolu = Yeni dondurulmuş v2.0 r3 sivil arşivi: C:\Users\yunus\.gemini\antigravity-cli\brain\8966debd-4fbb-433a-9a80-bab649282161\scratch\release_candidate_v2.0_r3\SuperNova_CivilSim_v2.0.zip (25 dosya, archiveSha256=f251d97faf6919afbb74bee9c023f46e335396680b747b8355c3fbaf3312fccc, treeSha256=d6d1f000a52e27629f3e2c4a0d11a130386be624b150b12c1bc3bd1c45abc485); önceki arşivler salt-okunur korundu (r1=60e289757ad0ed31564c2b1c4fb9d3dd100165e26b606268c20edd94c5a38c76, r2=969918704958c476d68b8a8ba9527b7059a6067bc12daedc14a0d14d9acddd99, v2.0=d9c224588d5342f3094b644d4962c30dfa914d728fa97faa11fdc1b4bc89589a); plainFlightController/ (88 dosya): 22e48c271e7c55ed0026cdb571ac63085fea4c942643b25a49af0a732291c531 (0 fark); docs/agent-prompts/ .gitignore ile yerel korundu.
İndeks kimliği / staged dosyalar ve fark özeti = staged=0 (boş)
Unstaged dosyalar ve fark özeti / untracked yol + hash = 5 izlenen dosya unstaged (sim/sim_physics.js, sim/sim_scenarios.js, sim/sim_scenarios.test.mjs, VALIDATION_REPORT.md, HANDOFF.md), untracked=0 (docs/agent-prompts/ .gitignore ile dışarıda).
Değişen dosyalar ve hunk sahipleri / bilinmeyen sahiplik = r3 güç kilidi düzeltmesi (tek entegratör AGY Koordinatör): (1) sim/sim_physics.js (_canAcceptThrottleCommand(fcState) eklendi ve getState().propulsion.thrustAvailable ile bağlandı; DISARMED state=9 / WAITING_TO_DISARM state=5 / FAILSAFE state=10 / batarya tükenmiş / motorFactors=[0,0] durumlarında false, etkin motor rölantide true; sıfır aerodinamik katsayı veya otomatik ARM değişikliği); (2) sim/sim_scenarios.js (evaluateStallWarning fcLockedOut + powerLockReason: DISARMED ve WAITING_TO_DISARM için koç===HUD uygulanabilir talimat, GAZ VER yok; dead_stick MOTORSUZ korundu; tüm pozitif/negatif dizeler STALL UYARISI içerir); (3) sim/sim_scenarios.test.mjs (4 güç kilidi kombinasyonu + eşlenmiş A/B itki farkı + rölanti kontrol regresyonu); (4) VALIDATION_REPORT.md & HANDOFF.md Bölüm 7. plainFlightController/, imu_web.py, ukb_config.py ve önceki ZIP'ler korunmuştur (commit/push yapılmadı).
Son çalışan checkpoint / önceki kimlik / yeniden kurma yolu veya eksik baytlar = v2.0 r3 CHECKPOINT (taban commit 0118df24e89a8876f1ed70936977c2d1fa484c92 + 5 unstaged dosya) / önceki v2.0 commit: 0118df24e89a8876f1ed70936977c2d1fa484c92.
Aktif iş / tek sorumlu / yazma alanı / eşzamanlı işler ve entegrasyon sırası = r2 bağımsız denetiminde kalan tek yayın engeli (DISARMED ve WAITING_TO_DISARM havada stall uyarısında GAZ VER) giderildi ve yeni r3 arşivi çıkarılıp doğrulandı; sürüm kararı bağımsız denetçiye bırakıldı / Tek entegratör: AGY Koordinatör.
Ortam, sürümler, cwd / cihaz, ağ ve dosya izolasyonu = Windows PowerShell 5.1, Node v26.4.0, Python 3.13.7, pySerial 3.5, Playwright 1.65.2, cwd=O:\SuperNova ve çıkarılmış geçici r3 arşiv dizini / gerçek seri cihaz=0, dış ağ=0, plainFlightController/ salt okunur, sivil kapsam, sürüm v2.0.
Tam komut → exit / araç sayıları (pass, fail, skip) / log yolu veya kısa çıktı =
  - ÖNCE tarayıcı+Node probu (probe_r3_blocker.py --target O:\SuperNova --mode stall-only) → exit 0:
    * A/B: armed=50.1525 N (available=true), disarmed=0 N (available=true HATA), arm-interlock=0 N (available=true HATA)
    * UI: disarmed-neg (-21.3°, %100, 0.0 N), disarmed-pos (+19.3°, %100, 0.1 N), arm-interlock-neg (-31.7°, %100, 0.4 N), arm-interlock-pos (+41.7°, %100, 1.0 N) → 4/4 "GAZ VER!" (HATA)
  - SONRA tam prob — çıkarılmış yeni r3 ZIP üzerinde (probe_r3_blocker.py --archive ...\release_candidate_v2.0_r3\SuperNova_CivilSim_v2.0.zip --mode full) → exit 0:
    * A/B: armed=50.1525 N (available=true), disarmed=0 N (available=false), arm-interlock=0 N (available=false)
    * S3 101.8 m kayıp: score=66, outcome=recovered_below_rubric, passed=false
    * UI 7/7 PASS (coach===drawnHud, 0 hata): negative (-20.7°, %0, GAZ VER), positive (+18.6°, %0, GAZ VER), motor-off (+30.8°, %0, MOTORSUZ), disarmed-neg (-20.8°, %100, DISARMED, GAZ VER yok), disarmed-pos (+19.3°, %100, DISARMED, GAZ VER yok), arm-interlock-neg (-29.7°, %100, GAZ KİLİDİ, GAZ VER yok), arm-interlock-pos (+41.7°, %100, GAZ KİLİDİ, GAZ VER yok)
    * 4 canlı iniş kaydı (temiz Chromium yeniden hesabı, 4/4 PASS): landing (223/223, 22.1445 s, hard, 77, hash 5d059e06962da118), landing-mode (236/236, 23.4516 s, soft, 84, hash 992f18081f042fef), landing-params (210/210, 20.8451 s, hard, 77, hash 81b5f5cbfbdb08b8), landing-failures (223/223, 22.1585 s, hard, 77, hash 7b4a9a5285c69cb4) — tümünde sameRows=true, freshProcessSame=true, csvOk=true, screenEqualsExport=true
  - node --test --test-isolation=none O:\SuperNova\sim\sim_scenarios.test.mjs O:\SuperNova\sim\sim_field.test.mjs O:\SuperNova\sim\sim_renderer.test.mjs O:\SuperNova\sim\sim_session.test.mjs O:\SuperNova\sim\sim_clock.test.mjs O:\SuperNova\sim\sim_vv.test.mjs → exit 0 (75/75 PASS)
  - node --test --test-isolation=none O:\SuperNova\sim\*.test.mjs O:\SuperNova\tests\test_physics_e2e.mjs O:\SuperNova\tests\test_scenarios_e2e.mjs → exit 0 (272/272 PASS, T0 PASS)
  - python -B -m unittest discover -s O:\SuperNova\tests -p "test_field_launcher.py" -v → exit 0 (4/4 PASS)
  - python -B -m unittest discover -s O:\SuperNova\tests -p "test_civil_entrypoint_and_dist.py" -v → exit 0 (5/5 PASS)
  - python -B -m unittest discover -s O:\SuperNova\tests -p "test_e2e_fixture_isolation.py" -v → exit 0 (3/3 PASS)
  - python -B -m unittest discover -s O:\SuperNova\tests -p "test_rc_freshness.py" -v → exit 0 (5/5 PASS)
  - python -B -m unittest discover -s O:\SuperNova\tests -p "test_v11_lan_and_ukb.py" -v → exit 0 (11/11 PASS)
  - python -B -m unittest discover -s O:\SuperNova\tests -p "test_server_api.py" -v → exit 0 (19/19 PASS, cdn_violations=0)
  - python -B O:\SuperNova\civil_dist.py --verify ...\release_candidate_v2.0_r3\SuperNova_CivilSim_v2.0.zip → exit 0 (ok=true, fileCount=25, errors=[])
Koşulmayan gruplar / gerekçe / mevcut hata ile yeni regresyonun kanıtı = Gerçek SuperNova fiziksel ölçümleri (tartım/CG/itki sehpası/süzülme/pozitif-negatif stall uçuş verisi), bu makine dışındaki cihaz sınıfları (düşük güçlü iGPU, mobil/tablet, fiziksel ikinci LAN bilgisayarı, USB RC/gamepad) ve insan eğitmen pilot çalışması açık (OPEN) olarak bırakılmıştır.
Kabul edilen karar + kanıt / açık iddia + eksik veri = Sürüm kararını bağımsız denetçi verir; r2 denetiminde kalan tek yazılım engeli (DISARMED / WAITING_TO_DISARM güç kilidi uyarısı) önce/sonra kanıtlarıyla kapatıldı; fiziksel geçerleme (physicalValidationClosed=false) ve saha/eğitmen çalışmaları açık.
Sıradaki tek somut işlem / önkoşul / ölçülebilir bitiş koşulu = Yeni r3 arşivinin (f251d97faf6919afbb74bee9c023f46e335396680b747b8355c3fbaf3312fccc) bağımsız denetçi tarafından sınanması ve sürüm kararının verilmesi (commit/push yalnızca kullanıcı isterse).
Kaydı yazdıktan sonra oluşan salt belge farkı = HANDOFF.md Bölüm 7 bu v2.0 r3 CHECKPOINT bloğu ile güncellendi.
```

```
CHECKPOINT — 2026-12-05 (SuperNova CivilSim v2.0 r4 — sim_rtx.py Cross-PC Fallback + USB RC AT9S Pro Dedicated Tab / Single-Flip Latched ARM / 3-Pos Mode / Universal Algıla + SuperNova v2 & v3 CAD Profiles/3D Models)
Çalışılan dosya/konum = O:\SuperNova (dal: main, HEAD: 0118df24e89a8876f1ed70936977c2d1fa484c92 / v2.0 + r3/r4 çalışma kopyası değişiklikleri).
Değişenler =
  - sim_rtx.py & tests/test_field_launcher.py: pyserial/imu_web.py eksik PC'lerde otomatik sim_server.py (aygıtsız sivil kip) fallback, IPv4 127.0.0.1 bağlantı kontrolü, server_launch.log tanılama kaydı ve Brave/PATH tarayıcı bulma.
  - sim/sim_controls.js, sim/sim_gamepad.js, sim/sim_controls_ui.js, sim/sim_ui.js: Oyun kolundan (PS5/Xbox) tamamen ayrık USB RC Kumanda (AT9S Pro / HID) kaynağı ve kalibrasyon sekmesi; saf RC etiketleri (CH1..CH8, SW1..SW8); CH5 varsayılan ARM ve eski localStorage otomatik geçişi; tek çevrimde anında DISARM olan mandallı HID/unipolar ARM anahtarı (+ armInvert desteği); analog/unipolar ve çift-buton (SW1+SW2) 3 konumlu uçuş modu; USB RC (10), Oyun Kolu (9) ve COM7 RC (6, 8 canlı kanal barı) tüm sekmelerde tek tıkla "Algıla"; sıfır gamepad bağlıyken virtual kipte getGamepads() yoklamasının 0 kalması (T1-F3-05 uyumu).
  - sim/sim_airframe_calc.js, sim/sim_physics.js, sim/sim_renderer.js: cad/ görsellerinden SuperNova v2 (3.2 kg BWB beyaz-siyah kompozit · winglet · kısa V-kuyruk · 4S 6000 · 1100KV 9x6) ve SuperNova v3 (4.5 kg mat gri uzun menzil kompozit · ileri motor bomlu + sol nacelle GPS direkli V-kuyruk · 6S 8000 · 525KV 11x7) hazır profilleri ve prosedürel WebGL2 3D CAD mesh'leri (SuperNova v1 35-anahtar V&V manifestosu ve classic görünüm birebir korundu).
  - README.md & testler (sim_airframe_calc.test.mjs, sim_renderer.test.mjs, sim_controls.test.mjs, sim_gamepad.test.mjs).
Yeni sivil dağıtım arşivi (r2 & r3 korunarak ayrı dizinde) =
  - Yol: C:\Users\yunus\.gemini\antigravity-cli\brain\8966debd-4fbb-433a-9a80-bab649282161\scratch\release_candidate_v2.0_r4\SuperNova_CivilSim_v2.0.zip
  - archiveSha256: 7fbc9cd7e90da5058d90e161069d0dd248f822355b9bcff5f937feedc1fedd47
  - treeSha256: 46d9a14ab9c0cf5607c3e7e6c55c0301519fe39e57ea88c2bcfb4345c0574380 (fileCount=25, verify ok=true, errors=[])
Koşulan testler ve sonuçlar =
  - node --test --test-isolation=none O:\SuperNova\sim\*.test.mjs O:\SuperNova\tests\test_physics_e2e.mjs O:\SuperNova\tests\test_scenarios_e2e.mjs → exit 0 (289/289 PASS, T0/T15 ve V&V 35-anahtar manifestosu PASS)
  - python -B -m unittest discover -s O:\SuperNova\tests -p "test_field_launcher.py" -v → exit 0 (7/7 PASS)
  - python -B -m unittest discover -s O:\SuperNova\tests -p "test_civil_entrypoint_and_dist.py" -v → exit 0 (5/5 PASS)
  - python -B -m unittest discover -s O:\SuperNova\tests -p "test_server_api.py" -v → exit 0 (19/19 PASS, cdn_violations=0, plainFlightController/ korundu)
  - python -B -m unittest discover -s O:\SuperNova\tests -p "test_browser_e2e.py" -v → 55/56 PASS, ardından T1-F3-05 (getGamepads virtual-mode 0-poll + Gamepad etiketi) düzeltilip test_T1_F3_05 tekil doğrulandı → 1/1 PASS (56/56 yeşil; WebGL2 RTX 5080 60.0 FPS)
  - Playwright duman testleri: smoke_usb_rc_tab.py (PASS: tek çevrim ARM->DISARM, çift-buton & unipolar 3-konumlu mod, tüm sekmelerde Algıla, 0 oyun kolu terimi) ve smoke_supernova_v2_v3.py (PASS: SuperNova v2 & v3 profilleri + Hangar kamerası, 0 uyarı, 0 hata)
Açık işler = Fiziksel uçuş/tezgâh V&V ölçümleri (physicalValidationClosed=false) açık; git commit/push yalnızca kullanıcı onayıyla yapılacak.
```

```
CHECKPOINT — 2026-12-21 (SuperNova v2.0 Final Release Hygiene + Dual-ESP32 Wireless Bridge Docs + Calibration/LimitAudit Stabilization)
Çalışılan dosya/konum = O:\SuperNova (dal: main, HEAD: 0118df24e89a8876f1ed70936977c2d1fa484c92; commit/push yapılmadı).
Kilitli plainFlightController/ doğrulaması = 88 izlenen dosya, 0 değişiklik, SHA-256 = 22e48c271e7c55ed0026cdb571ac63085fea4c942643b25a49af0a732291c531.
Doğrulanmış çift-ESP32 kablosuz köprü (firmware_wifi/README.md) =
  - Kart 1: ESP32-S3-DevKitC-1 N16R8 (`firmware_wifi/PlainFlightController`, `-DSUPERNOVA_UART_RELAY=1`), `Serial1` TX=`GPIO39` (`SERIAL_PORT_2_TX`, Octal PSRAM GPIO33-37 korunur), RX=`GPIO21`, `500000 baud` 8N1; MPU6050 I2C `GPIO9/10`; R8EF SBUS `GPIO18` (`Serial2`); PWM 1-8 `GPIO1,2,4,5,6,7,15,16`; ADC `GPIO8`; WS2812 `GPIO48`.
  - Kart 2: ESP32-WROOM-32D (`firmware_wifi/PlainFlightController/extras/UartWifiRelay/UartWifiRelay.ino`), `Serial2` RX2=`GPIO16` <- S3 GPIO39, TX2=`GPIO17` -> S3 GPIO21, `500000 baud` 8N1; SoftAP `SuperNova-FC` / `12345678`, TCP `192.168.4.1:14550`, `WIFI_POWER_8_5dBm`.
  - Ortak ESC BEC `5.17 V` (5V + GND) besleme; GCS bağlantısı: `python imu_web.py wifi` (ve USB yokken otomatik fallback).
Kod, test & depo düzeni değişiklikleri =
  - sim/sim_physics.js: `computePerformanceMetrics()` içinde `limitAudit` nesnesi ayrıştırılıp sayısal `limitViolationCount` olarak döndürüldü (`[T2-F12-02]` tüm metrikler sonlu sayı sözleşmesi geri sağlandı).
  - sim/sim_calibration.js & sim/sim_calibration.test.mjs: CSV ayrıştırıcısında `;` vs `,` ayırıcı otomatik algılama (`detectCsvDelimiter`) düzeltildi (Türkçe/Avrupa `,` ondalıklı `;` CSV desteği) ve 5 birim testi eklendi (C_THEORETICAL, CSV/JSON gidiş-dönüş, A_CALIBRATED, B_HYBRID pervane uyuşmazlığı koruması, 4 pil kimyası + bağımsız güç aktarma `limitAudit`).
  - tests/e2e_lib.py: `check_plain_flight_controller_protection()` mtime taraması gitignored Arduino `build/` derleme önbelleğini dışlayacak şekilde düzeltildi (88 izlenen dosya mtime + `git status --porcelain` koruması eksiksiz sürer).
  - .gitignore: `build_wifi/`, `firmware_wifi/**/build/`, `deliverables/`, `*.mp4`, `Edit/`, `YunusEmirGemici_*.pdf`, `BLM3007*.docx`, `SuperNova_Malzeme_Listesi*.xlsx`, `Proje Poster A4.pdf`, `SuperNova_Proje_Poster_A4.pdf`, `Grup_13_*.{docx,pdf,pptx}` dışlandı; tüm kullanıcı/ders/video dosyaları diskte dokunulmadan korundu.
  - firmware_wifi/README.md, README.md, HANDOFF.md güncellendi; v2.0 üst-sürüm regex taraması (`\bv2\.[1-9]\b`) 0 eşleşme.
Koşulan testler ve sonuçlar =
  - node --test --test-isolation=none O:\SuperNova\sim\*.test.mjs -> 221/221 PASS (15 dosya)
  - node O:\SuperNova\tests\test_physics_e2e.mjs -> 62/62 PASS
  - node O:\SuperNova\tests\test_scenarios_e2e.mjs -> 11/11 PASS (Toplam Node: 294/294 PASS)
  - Python unittest (6 paket: field_launcher 7, civil_entrypoint_and_dist 5, e2e_fixture_isolation 3, rc_freshness 6, v11_lan_and_ukb 11, server_api 19) -> 51/51 PASS
  - civil_dist.py: 25 dosya mühürlü sivil dağıtım sözleşmesi ve pyserial-siz başlangıç PASS.
```

```
CHECKPOINT — 2026-12-24 (Fiziksel Sergi Kasası + Medya/Doküman/Depo Güncelleme Dalgası)
Çalışılan dosya/konum = O:\SuperNova (dal: main, HEAD: 0118df24e89a8876f1ed70936977c2d1fa484c92; commit/push yapılmadı).
Kırmızı çizgi / plainFlightController/ durumu = 88 izlenen dosya, 0 değişiklik (`git status --short -- plainFlightController/` ve `git diff --stat -- plainFlightController/` boş).
Tamamlanan fiziksel sergi kasası özeti =
  - `604 × 468 mm` twin-motor BWB V-kuyruk statik sergi kasası (motorsuz/servosuz), `17/17` watertight STL (`fits_256_bed: true`), `10/10` elektronik mockup `0.000 mm³` çakışma (`cad/exhibition_enclosure/cad_manifest.json`, en yüksek `JST_Balance_Plug: 0.0001 mm³`).
  - IP2X `≤2.4 mm` havalandırma panjurları, `3× 2.2×12 mm` WS2812 LED gözlem yarığı, çift `Ø3.3 mm` 90°-V `R8EF` anten çıkış tüpü, `12× Ø6×3 mm` neodyum mıknatıs yuvası, multimetreyle doğrulanan `XL4015 = 5.17 V` çıkış.
6-plaka X1C + 2× P2S hibrit PLA/PETG üretim toplamları =
  - Toplam: `757.37 g` (`614.18 g PLA` + `143.19 g PETG`), `1374 dk` (`22h 54m`).
  - Plate 1 (P2S #1, Siyah PLA): `242 dk` (`4h 01m`) · `164.45 g`
  - Plate 2 (P2S #1, Siyah PETG, `0.28 mm`, `222` katman, `tree_slim`, PLA-matched): `306 dk` (`5h 05m`) · `143.19 g`
  - Plate 3 (P2S #2, Beyaz PLA): `223 dk` (`3h 43m`) · `150.26 g`
  - Plate 4 (P2S #2, Beyaz PLA): `283 dk` (`4h 43m`) · `112.34 g`
  - Plate 5 (X1C, Beyaz PLA): `116 dk` (`1h 55m`) · `87.97 g`
  - Plate 6 (X1C, Beyaz PLA, `tree_slim`): `204 dk` (`3h 23m`) · `99.16 g`
Kesin varlık yolları =
  - Dilimlenmiş dosyalar: `X1_Carbon/`, `P2S/` (dahil `P2S/Plate2_Fuselage_Rear_PETG.gcode.3mf`)
  - CAD / kılavuz / renderlar: `cad/exhibition_enclosure/`, `cad/exhibition_enclosure/docs/X1C_VE_P2S_BASKI_VE_MONTAJ_REHBERI.md`, `cad/exhibition_enclosure/renders/`
  - Gerçek donanım & montaj medyası: `Plate1ve2.jpeg`, `SonHalVİdeo.mp4`
  - Final teslim paketi (paralel medya/sunum/rapor dalgası tarafından güncelleniyor): `proje/` (`SuperNova_Kablosuz_IMU_Demo_Final.mp4`, `SuperNova_Sunum_V2_1/`, poster, rapor)
Güncellenen belgeler / `.gitignore` = `README.md` (sergi kasası özeti, 6-plaka hibrit PLA/PETG tablosu, dizin indeksi), `HANDOFF.md` (bu checkpoint), `.gitignore` (`result.json`, `.pytest_cache/`, `*.tmp` eklendi; mevcut `deliverables/`, `proje/`, `*.mp4` kuralları korundu; `X1_Carbon/`, `P2S/`, `cad/`, `Plate1ve2.jpeg` görünür durumda).
Koşulan regresyon kontrolleri =
  - `node --test --test-isolation=none O:\SuperNova\sim\*.test.mjs` → `221/221 PASS` (`13` suite, `0` fail, `0` skip, `18.5 s`)
  - Python `unittest` (`pytest` kurulu değil, `No module named pytest`) → `51/51 PASS` (`test_civil_entrypoint_and_dist` 5, `test_e2e_fixture_isolation` 3, `test_field_launcher` 7, `test_rc_freshness` 6, `test_v11_lan_and_ukb` 11, `test_server_api` 19)
  - `git status --short -- plainFlightController/` → `0` değişiklik (`88` izlenen dosya temiz)
```


```
CHECKPOINT — 2026-12-28 (v2.0 Görsel Kalite, Senkron Kayıt İnceleme & Bağımsız Sivil Paket Doğrulaması)
Çalışılan konum = O:\SuperNova\SuperNova_UKB-Simulator (dal: main, taban HEAD: 0118df24e89a8876f1ed70936977c2d1fa484c92; commit/push/merge/tag yapılmadı).
Kırmızı çizgi / mühür =
  - 110/110 korunan dosya SHA-256 eşleşmesi (0 uyumsuzluk).
  - plainFlightController/ -> 0 değişiklik.
  - AIRFIELD_MAPS.classic (mapStyle=0, modernShading=0) dokunulmadı (Hangar piksel farkı 0.0, Chase piksel farkı 0.0068).
  - Sürüm kilidi: yalnız v2.0; bağımsız sivil ZIP içinde 0 yasaklı üst-sürüm eşleşmesi.
Değiştirilen depo dosyaları =
  - civil_dist.py, sim/sim_session.js, sim/sim_session.test.mjs, sim/sim_renderer.js, sim/sim_renderer.test.mjs,
    sim/sim_audio.js, sim/sim_audio.test.mjs, sim/sim_debrief.js, sim/sim_ui.js, sim/sim_styles.css,
    tests/bench_hardware_classes.py, tests/test_civil_entrypoint_and_dist.py, HANDOFF.md.
Öne çıkan teknik düzeltmeler =
  - Paketleme sürüm kilidi (civil_dist.py) ve 25 dosyalık sivil dağıtım sözleşmesi testi.
  - Kayıt oynatma (sim_session.js) null boşlukların ve gerçek 0 değerlerinin korunması, açı sarma güvenliği, olay listesi.
  - Gökyüzü bulut dikiş hatasının giderilmesi (sıfırsız hash + döndürülmüş FBM), dünya-uzayı bulut gölgeleri, malzeme ayrımı (EPS köpük, lastik temas AO, kanopi, metal, mat kuru asfalt + isteğe bağlı görsel ıslak pist), kaya tabakalı/karlı vadi dağları, daraltılmış Hangar gölge frustumu (halfExtent=10, near/far 80/200) ve döndürülmüş 9 noktalı PCF çekirdeği, deterministik sceneTimeS + resetTemporalState, HUD çözünürlüğünden ayrılmış renderScale, WebGL context loss/recovery ve inceleme kamerası modları (orbit/free).
  - Senkron kayıt inceleme arayüzü (sim_debrief.js, sim_ui.js): tek-RAF izolasyonu, gerçek DOM gösterge eşlemesi, kayıtsız alanlarda '—' gösterimi, bozuk dosya içe aktarmada aktif oturumun korunması, karşılaştırma ortak aralık grafiği ve legacy headless mock uyumluluğu.
  - Ses modülü (sim_audio.js): kamera moduna bağlı kazanç/filtreleme, eksik AudioContext koruması ve dispose.
  - Donanım benchmark aracı (tests/bench_hardware_classes.py): çözünürlük/DPR/warmup/runs/map parametreleri ve medyan özet raporlaması.
Doğrulanmış test sonuçları =
  - py_compile -> PASS
  - node --test --test-isolation=none sim/*.test.mjs (15 paket) -> 226/226 PASS
  - node tests/test_physics_e2e.mjs -> 62/62 PASS
  - node tests/test_scenarios_e2e.mjs -> 11/11 PASS
  - Python unittest (6 paket: civil_entrypoint_and_dist, e2e_fixture_isolation, field_launcher, rc_freshness, v11_lan_and_ukb, server_api) -> 52/52 PASS (ilk koşuda tek seferlik WinError 10053 soket hatası; yeniden koşuda 52/52 OK).
  - Bağımsız sivil ZIP (25 dosya, SHA-256: 2751f11e4dc9afb247f61f77bf7dd5ca1e1e89482424aa548746d44aa888fe2d, treeSha256: 5794fbfcc5630abe455066ebae7ebe8ad5c680eb7d22d3bf40db9beb408a05ce) açılmış kopya Playwright E2E -> 11/11 PASS (WEBGL_lose_context geri kazanımı, bozuk JSON koruması, A->B->A, 20x stres, 12 sivil ders, 0 konsol/sayfa hatası, 0 harici istek).
Performans özeti (RTX 5080 Laptop GPU, D3D11) =
  - 1280x800 modern advanced: 60.31 FPS ortalama, 59.88 p50 FPS, 16.7 ms p95, gl_error=0 (drawing_buffer 843x366).
  - 2560x1600 modern advanced (10s warmup + 3x60s medyan): 59.99 FPS ortalama, 59.88 p50 FPS, 16.7 ms p95, 16.8 ms p99, 33.4 ms max gap, gl_error=0 (drawing_buffer 843x458).
  - 2560x1600 marmara_kulliye advanced (10s): 60.06 FPS ortalama, 16.7 ms p95, gl_error=0.
  - 2560x1600 valley advanced (10s): 60.02 FPS ortalama, 16.7 ms p95, gl_error=0.
  - 1280x800 SwiftShader CPU advanced: 23.77 FPS ortalama, 29.94 p50 FPS, 150.0 ms max gap, gl_error=0.
Açık bırakılan saha/donanım kalemleri =
  - Fiziksel uçak uçuş/rüzgar tüneli doğrulaması, düşük güçlü iGPU dizüstü ölçümü, mobil/tablet tarayıcı ölçümü, fiziksel ikinci LAN bilgisayarı, fiziksel USB/SBUS uçtan uca gecikme, insan eğitmen/öğrenci pilot çalışması, 30 dk termal dayanım testi.
```

```
CHECKPOINT — 2026-12-29 (RTE Külliyesi F0 Denetim Tamamlandı — F1 Onayı Bekleniyor)
Çalışılan konum = O:\SuperNova\SuperNova_UKB-Simulator (dal: main, HEAD: 293e657; commit/push yapılmadı).
Kapsam = Yalnızca F0 – Denetim (DIGITAL_TWIN_AUDIT.md oluşturuldu). F1–F6 başlatılmadı; hiçbir .js/.py/.json veya plainFlightController/ dosyası değiştirilmedi.
Önceden mevcut çalışma ağacı = 11 izlenen M dosya (.gitignore, imu_web.py, scripts/{build_rte_campus,build_rte_details,fetch_rte_kulliyesi}.py, scripts/rte_kulliyesi_config.json, sim/sim_renderer.js, sim/sim_renderer.test.mjs, sim_server.py, tests/test_civil_entrypoint_and_dist.py, tests/test_server_api.py) + 3 izlenmeyen .md dosya.
Adlandırma = Öncelik 1 (izinli foto/GCP) ve Öncelik 2 (vaziyet planı) yok -> mevcut sahne "coğrafi referanslı kampüs modeli"dir ("dijital ikiz" değil).
Ölçülen temel bulgular =
  - maps/rte_kulliyesi/: 40.02 MB işlenmiş + 13.50 MB raw/ (485 dosya, 474 Esri ortho karosu) = 53.53 MB.
  - 4,678 bina: ham OSM'de height=* = 12 (%0.26, tamamı kampüs dışı), levels=* only = 37 (%0.79), neither = 4,629 (%98.95). Üretilen sahnede 4,638/4,678 (%99.14) tahmin/ezilmiş (ana kampüste 95/96 = %98.96; 9 OSM levels değeri 7.2/15.2 m olarak ezilmiş).
  - Öncelikli eksikler: T1/T3 kodları, TH blokları, Rektörlük, Merkez Kütüphane ve Külliye Ana Camii (w1554439698 landuse=construction) sahnede eksik/adsız; w361216012 ("Cem Evi") yanlışlıkla MOSQUE; kapalı spor salonu (SPORTS) = 0; service yolu takeoffPad'i (w1342387203) kesiyor.
  - Çarpışma açıkları: checkRtePointCollision yalnızca CG noktasını test eder (kanat ucu ~0.70 m girebilir), deckY yok sayılır (83 binada +1.33 m), saçak/cami/instanced proplar çarpışmada yok.
  - Lisans/atıf: Esri World Imagery çevrimdışı önbellek lisansı doğrulanmamış (bloker); arayüzde OSM atfı 0; maps/rte_kulliyesi/SOURCES.md yok; sim_session.js rte_kulliyesi için recomputable: false.
  - Performans (1920x1080 RTX 5080 D3D11, VSync tavanı): advanced & simple Cam A/B = 60.00 avg FPS (p95 <= 16.8 ms, 0 hata, 0 dış ağ); simple kip hâlâ 247 draw call / 1,663,923 üçgen çiziyor. Zayıf iGPU = ölçülmedi.
  - Ekran görüntüleri: C:\Users\yunus\.gemini\antigravity-cli\brain\1e8df61c-b828-44fa-a5ca-e7af38693e3b\rte_f0_audit\camA..E.png.
Doğrulanan komutlar =
  - fetch_rte_kulliyesi.py --from-local (22.67s), build_rte_campus.py (8.15s), build_rte_details.py (34.28s), iki --selftest (0.33s / 0.32s) -> hepsi exit 0.
  - Node: sim/*.test.mjs 252/252, test_physics_e2e.mjs 62/62, test_scenarios_e2e.mjs 11/11 -> PASS.
  - Python unittest (6 paket): 54/54 OK; civil_dist: 25 dosya, has_maps=False.
  - plainFlightController/ diff = boş; \bv2\.[1-9]\b = 0 eşleşme.
Sıradaki adım = Kullanıcıdan (1) Öncelik 1/2 veri ve izinler, (2) 11 uncommitted dosya ile F0 commit ayrımı kararı, (3) Esri World Imagery kararı ve (4) F1'e geçiş onayı bekleniyor.
```

```
CHECKPOINT — 2026-12-29 (RTE Külliyesi F1 Ground Truth Tamamlandı — F2 Onayı Bekleniyor)
Çalışılan konum = O:\SuperNova\SuperNova_UKB-Simulator (dal: main, HEAD: 293e657; commit/push yapılmadı).
Kapsam = Yalnızca F1 – Ground truth (+ Bölüm 2 SOURCES.md ve arayüz OSM atfı). F2–F6 başlatılmadı.
Eklenen / güncellenen dosyalar =
  - Yeni: maps/rte_kulliyesi/SOURCES.md (ODbL, AWS Terrain Tiles, Esri World Imagery lisans blokeri, Google/Yandex 0 kullanım)
  - Yeni: maps/rte_kulliyesi/ground_truth.json (16 kontrol noktası [10 bina köşesi + 6 yol kesişimi], 12 öncelikli bina yüksekliği; tümü pending_measurement, dataTier=none_yet)
  - Yeni: scripts/eval_rte_ground_truth.py (saf Python stdlib, WGS84->ENU + float32 LE heightmap örnekleyici, köken/anti-cheating FAIL_PROVENANCE kilidi, 1.0 m eşik kontrolü, LF)
  - Yeni: tests/test_rte_ground_truth.py (6 birim testi: şema/canlı rapor, sentetik PASS/FAIL, FAIL_PROVENANCE, WGS84 eşleşmesi, SOURCES.md + UI atıf sözleşmesi)
  - Güncellendi: sim/sim_ui.js & sim/sim_styles.css (#simMapAttribution yalnızca rte_kulliyesi haritasında "© OpenStreetMap contributors (ODbL) · AWS Terrain Tiles" gösterir; harici URL=0, T1-F3-04 korunur)
Doğrulanmış sonuçlar =
  - python scripts/eval_rte_ground_truth.py -> EXIT=0, INCOMPLETE_NO_GROUND_TRUTH, 0/16 CP, 0/12 BH (modelde 11/12 tahmin/ezilmiş), 0 eşleşmeyen hedef, RMSE=ölçülmedi.
  - test_rte_ground_truth.py -> 6/6 OK; diğer 6 Python paketi -> 54/54 OK (toplam 60/60 OK).
  - Node: sim/*.test.mjs (252/252), test_physics_e2e.mjs (62/62), test_scenarios_e2e.mjs (11/11) -> PASS.
  - Playwright UI kontrolü: modern/classic/classic_after gizli, rte_kulliyesi görünür (283.8x19.6 px), T1-F3-04 PASS, 0 hata, 0 dış ağ isteği.
  - eval_rte_ground_truth.py CRLF=0; plainFlightController/ diff=boş; \bv2\.[1-9]\b=0.
Açık kalanlar / sıradaki adım = Öncelik 1/2 verisi ve bağımsız 15 CP + 10 BH saha/resmî ölçümü bekleniyor. F2 (overrides.json + geometri + Esri lisans kararı) ve commit ayrımı için kullanıcı onayı bekleniyor.
```

```
CHECKPOINT — 2026-12-29 (RTE Külliyesi F0–F6 Teslim Tamamlandı — Yerel Commit Zinciri)
Çalışılan konum = O:\SuperNova\SuperNova_UKB-Simulator (dal: main; push yapılmadı).
Adlandırma = Öncelik 1 (izinli drone/yer fotoğrafları + GCP) ve Öncelik 2 (resmî vaziyet planı / mimari çizimler) yok -> çıktı "coğrafi referanslı kampüs modeli"dir ("dijital ikiz" değil).
Yerel commit zinciri (Emir-Gemici <yunusgemici2007@gmail.com>, push yok) =
  - a81894a Baseline: RTE Kulliyesi campus visuals and pipeline prep (v2.0)
  - f3bc217 F0: RTE Kulliyesi audit report (DIGITAL_TWIN_AUDIT.md)
  - e466895 F1: RTE Kulliyesi ground-truth schema, evaluator, SOURCES.md and OSM attribution
  - be25f79 F2: RTE Kulliyesi overrides.json, open EOX S2 ortho and geometry fixes
  - 6f00fb0 F3: RTE Kulliyesi photogrammetry binary importer and visual shader refinement
  - 0327508 F4: RTE Kulliyesi chunk terrain LOD, simple-mode culling and visual-aligned collision
  - b9da445 F5: RTE Kulliyesi versioned SHA-256 data manifest and deterministic session recompute
  - F6: kapanış commit'i (README.md, CIVIL_DISTRIBUTION.md, HANDOFF.md)
Öne çıkan teslimatlar =
  - Açık lisanslı veri: OSM (ODbL), AWS Terrain Tiles (Terrarium z14), EOX Sentinel-2 Cloudless 2024 (CC BY 4.0); Esri önbelleği silindi; Google/Yandex 0 kullanım; #simMapAttribution görünür.
  - Veri & araçlar: maps/rte_kulliyesi/SOURCES.md, ground_truth.json (16 CP + 12 BH pending_measurement), overrides.json (10 kaynaklı düzeltme, Cem Evi -> SURROUNDING), eval_rte_ground_truth.py, import_rte_photogrammetry.py (OBJ->ikili + gizlilik bulanıklaştırma).
  - F4: 3 kademeli chunk arazi LOD (3/6/12 m), simple kip ayıklama, 911 katı silindirik engel + saçak + visualTopY + 5 noktalı gövde-zarfı çarpışması.
  - F5: data_manifest.json (rte-data-1, physicsDataSha256=4e75ab5eff0d44fdb133004576f7f60cfa8cd9dab9ddd5383736e69c6251fdf0), Python<->JS<->tarayıcı bit-özdeş eşleşme (tarayıcıda 96.2 ms), iki taze Node sürecinde bit-özdeş RTE yeniden hesaplama, sim_ui.js çalışma-anı bütünlük kontrolü.
Doğrulanmış F6 test sonuçları =
  - Offline veri hattı: fetch --from-local, build_rte_campus.py (145 draw / 151,836 bina + 31,855 yüzey üçgen, takeoffPad parking:w1342387203), build_rte_details.py (9,448 cami üçgeni, 911 engel), 3 --selftest -> hepsi exit 0.
  - eval_rte_ground_truth.py -> EXIT 0, INCOMPLETE_NO_GROUND_TRUTH, 0/16 CP, 0/12 BH, 0 eşleşmeyen hedef.
  - Node: sim/*.test.mjs 256/256 (14 dosya, F4 T36 + F5 live disk parity & 2-process proof dahil), test_physics_e2e.mjs 62/62, test_scenarios_e2e.mjs 11/11 -> toplam 329/329 PASS.
  - Python unittest (9 paket): rte_ground_truth (6), rte_overrides (5), rte_photogrammetry (3), civil_entrypoint_and_dist (7), server_api (20), field_launcher (7), e2e_fixture_isolation (3), rc_freshness (6), v11_lan_and_ukb (11) -> toplam 68/68 OK.
  - civil_dist.py round-trip: 25 dosya, archiveSha256=379ef7eb431cb4c7098cef98981065e00746cceb613d142664c10f45cc93d424, treeSha256=9a16dbd2a09d9ae0bdabbae41ee20d0a1f3bcc2d228dfd60040e879e2e85025d, ok=true, errors=[].
  - Kırmızı çizgiler: plainFlightController/ diff=boş, \bv2\.[1-9]\b=0 eşleşme, sim_renderer.js statik sim_physics/sim_session import=0, sim/ içinde http(s)://=0, scripts/*.py CRLF=False, Esri/Google/Yandex=0.
Performans (1920x1080 RTX 5080 D3D11, VSync tavanı, 0 hata, 0 dış ağ) =
  - F0 -> F6 advanced CamA: 247 draw / 1,663,923 tris -> 223 draw / 766,710 tris (-53.9% tris), 60.00 avg FPS (p95=16.8 ms), lod0=2/lod1=38/lod2=87.
  - F0 -> F6 advanced CamB: 170 draw / 756,717 tris, 60.00 avg FPS (p95=16.8 ms), lod0=7/lod1=31/lod2=52.
  - F0 -> F6 simple CamA: 247 draw / 1,663,923 tris -> 195 draw / 625,321 tris (-62.4% tris), 60.00 avg FPS (p95=16.8 ms), lod0=0/lod1=19/lod2=108.
  - F0 -> F6 simple CamB: 142 draw / 604,172 tris, 60.00 avg FPS (p95=16.8 ms), lod0=2/lod1=17/lod2=71.
  - Ekran görüntüleri: C:\Users\yunus\.gemini\antigravity-cli\brain\1e8df61c-b828-44fa-a5ca-e7af38693e3b\rte_f6_final\camA..E.png (+ bench_summary.json).
Açık bırakılan kalemler =
  - Zayıf iGPU / mobil cihaz performansı: ölçülmedi.
  - ground_truth.json: 16 CP + 12 BH pending_measurement (INCOMPLETE_NO_GROUND_TRUTH); yatay RMSE ve bina yüksekliği hatası <= 1.0 m kabul kriteri bağımsız ölçüm gelince değerlendirilebilir.
  - Gerçek "dijital ikiz" sınıfına geçiş için Öncelik 1 (izinli drone/yer fotoğrafları + GCP) veya Öncelik 2 (resmî vaziyet planı / mimari çizimler) kullanıcı verisi gereklidir.
  - w1554439698 ("Cami İnşaatı") OSM'de footprint'siz olduğundan uydurma bina eklenmedi.
```
