# SuperNova UKB + 3D V-Tail Flight Simulator

Çift motorlu V-Tail sabit kanat İHA (`PLANE_FULL_HOUSE_V_TAIL`) için ESP32-S3 tabanlı Uçuş Kontrol Bilgisayarı (UKB) firmware'i, Mission Planner GCS web arayüzü ve %100 offline WebGL2 3D uçuş simülatörü monoreposu.

## Dizin Yapısı

- `plainFlightController/` — ESP32-S3 UKB firmware kaynak kodları ve donanım dosyaları (`PLANE_FULL_HOUSE_V_TAIL`, SBUS, 500000 baud GCS telemetrisi).
- `imu_web.py` — Mission Planner GCS HTTP sunucusu (`127.0.0.1:8765`), seri port okuyucu (`COM7 @ 500000`) ve simülatör sekmesi barındırıcısı.
- `sim_rtx.py` — Simülatörü yüksek performanslı GPU bayrağıyla (`--force-high-performance-gpu`) ayrı bir Chrome/Edge penceresinde açan başlatıcı.
- `sim/` — Tamamen offline, sıfır harici CDN bağımlılıklı modüler simülatör dosyaları:
  - `sim_physics.js` — 240 Hz alt adımlı birim kuaterniyon 6DOF sabit kanat aerodinamiği, PlainFlightController mod emülasyonu (`PASS_THROUGH`, `RATE`, `SELF_LEVELLED`, `DISARMED`, `WAITING_TO_DISARM`, `FAILSAFE`), düzenlenebilir uçak profili ve Enerji-Manevra (E-M) metrikleri.
  - `sim_airfield.js` — Pist çevresindeki binalar ve 3D süpürülmüş çarpışma geometrisi.
  - `sim_renderer.js` — Saf WebGL2 3D sahne, animasyonlu çift motorlu V-Tail model, zemin gölgesi, rüzgar tulumu, LOS / Chase / FPV kameraları ve Canvas2D HUD.
  - `sim_scenarios.js` — Türkçe pilot eğitim dersleri, canlı koçluk uyarıları ve puanlama.
  - `sim_audio.js` — **Sesi aç** düğmesiyle çalışan çevrimdışı motor, hava akışı ve çarpma sesleri.
  - `sim_ui.js` & `sim_styles.css` — Gerçek kumanda (`T8FB / COM7`), klavye, sanal çubuk ve gamepad girişleri, profil kaydet/yükle yönetimi ve `#secSim` kapsamlı koyu tema arayüzü.
  - `*.test.mjs` — Node.js birim ve uçuş regresyon testleri.
- `tests/` — 4 katmanlı E2E test paketi (`run_e2e.py`, `test_server_api.py`, `test_physics_e2e.mjs`, `test_scenarios_e2e.mjs`, `test_browser_e2e.py`, `test_rc_freshness.py`).
- `imu_viewer.py` & `read_imu.py` — Masaüstü Tkinter IMU görüntüleyici ve seri port test aracı.
- `TEST_INFRA.md` & `HANDOFF.md` — Test altyapısı kılavuzu ve mühendislik/doğrulama devir notları.

## Çalıştırma

```powershell
# GCS + 3D Simülatör sunucusunu başlat (varsayılan COM7 @ 500000)
python imu_web.py COM7

# Veya ayrı Chrome/Edge penceresinde doğrudan simülatör sekmesiyle başlat
python sim_rtx.py
```

Sunucu açıldıktan sonra tarayıcıda `http://127.0.0.1:8765/` adresine gidin.

## Testler

```powershell
# Fizik, sahne, senaryo ve uçuş regresyon birim testleri
node --test sim/sim_physics.test.mjs sim/sim_renderer.test.mjs sim/sim_scenarios.test.mjs sim/sim_flight_regressions.test.mjs

# Seri akış tazelik testi
python -m unittest discover -s tests -p test_rc_freshness.py -v

# Tam E2E test koşucusu
python tests/run_e2e.py --mode full --tier all
```
