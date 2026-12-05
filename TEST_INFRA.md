# SuperNova `v2.0` — Test Altyapısı ve Doğrulama Runbook'u (`TEST_INFRA.md`)

Bu belge, `O:\SuperNova` çalışma ağacı ve mühürlü sivil dağıtım arşivi için doğrulama ortamını, bağımlılık sürümlerini, test izolasyon sınırlarını ve yürütülebilir komutları tanımlar.

---

## 1. Doğrulanmış Ortam ve Bağımlılık Sürümleri

| Bileşen | Doğrulanan Sürüm | Kullanım Alanı | Not |
|---|---|---|---|
| **Python** | `3.13.7` | `sim_server.py`, `civil_dist.py`, `sim_rtx.py`, `tests/*.py` | Aygıtsız sivil simülatör (`sim_server.py`) sıfır harici pip paketi gerektirir. |
| **Node.js** | `v26.4.0` | `sim/*.test.mjs`, `tests/test_*_e2e.mjs` | Yerleşik `node:test` ve `node:assert/strict` kullanır; `package.json` bağımlılığı yoktur. |
| **pySerial** | `3.5` (`requirements-gcs.txt`) | Yalnız `imu_web.py` referans GCS ve GCS regresyonları | `sim_server.py` içinde import edilmez. |
| **Playwright** | `1.65.2` (`requirements-dev.txt`) | `tests/test_browser_e2e.py`, `tests/bench_hardware_classes.py` | Yerel Chromium/Edge + WebGL2 (ANGLE D3D11 / SwiftShader); sıfır CDN. |

---

## 2. İzolasyon ve Güvenlik Sınırları

1. **Çalışma Kopyası Kök İzolasyonu (`tests/e2e_lib.py`):**
   - `ROOT_DIR`, `TESTS_DIR`, `SIM_DIR`, `IMU_WEB_PATH` çalışma zamanında `Path(__file__).resolve()` üzerinden türetilir; başka dizindeki bir kopyadan çalıştırıldığında ana süreç, alt süreç ve sunulan `/sim/*` varlıkları o kopyadan gelir.
   - `IsolatedImuServer` alt süreci yalnızca `127.0.0.1:0` (OS dinamik loopback portu) üzerinde dinler, `discover_lan_ipv4s` çağrısını kapatır, `serial.Serial` çağrılarını yasaklayan `_ForbiddenSerial` koruyucusu takar ve her fixture örneği için ayrı geçici dizinde `SUPERNOVA_UKB_CONFIG_PATH` oluşturur.
   - Bu sayede `COM7`, port `8765`, kullanıcı `%LOCALAPPDATA%\SuperNova\ukb_flight_config.json` dosyası veya yerel ağ etkilenmez.
2. **Aygıtsız Sivil Giriş İzolasyonu (`sim_server.py` & `civil_dist.py`):**
   - `tests/test_civil_entrypoint_and_dist.py`, `serial`/`ukb_config`/`imu_web` import'larını `sys.meta_path` engelleyicisiyle kapatarak `sim_server.py`'yi hem çalışma ağacından hem de çıkarılmış bağımsız sivil ZIP arşivinden başlatıp doğrular.
3. **Salt-Okunur Firmware ve Sıfır CDN Koruması:**
   - `plainFlightController/` (`88` izlenen dosya) salt-okunurdur (`git diff --stat -- plainFlightController` boş kalmalıdır).
   - `e2e_lib.scan_external_urls` tüm Python/JS/CSS/test dosyalarında harici `http(s)://` URL olmadığını denetler (`cdn_violations = 0`).
   - `sim/sim_renderer.js` modülü `sim/sim_physics.js` dosyasını statik olarak import edemez (`T0` testi).
   - Sürüm kilidi `v2.0`'dır (`git grep -n -E '\bv2\.[1-9]\b'` → 0 eşleşme).

---

## 3. Test Paketleri Envanteri

### A. Node.js Paketleri (Saf Başsız — Sandbox İçinde Çalışır)
- `sim/*.test.mjs` (14 dosya): `sim_airframe_calc`, `sim_audio`, `sim_clock`, `sim_controls`, `sim_failures`, `sim_field`, `sim_flight_regressions`, `sim_gamepad`, `sim_physics`, `sim_realism_validation`, `sim_renderer` (`T0` dahil), `sim_scenarios`, `sim_session`, `sim_vv`.
- `tests/test_physics_e2e.mjs`: 6DOF aerodinamik, FC durumları, V-kuyruk mikseri, rüzgâr/gust ve E-M metrikleri.
- `tests/test_scenarios_e2e.mjs`: Senaryo fizik önayarları, `VTailRenderer` kamera/sahne sözleşmeleri ve iniş derecelendirme.

### B. Python Paketleri (Birim, İzolasyon, API, GCS & Dağıtım)
- `tests/test_field_launcher.py`: `sim_rtx.py` başlatıcı ve `ukb_config` doğrulaması *(sandbox içinde çalışır)*.
- `tests/test_civil_entrypoint_and_dist.py`: `sim_server.py` (pyserial bloklu), `sim_rtx.py --sim-only`, `civil_dist.py` deterministik arşiv/tamper reddi ve çıkarılmış arşivden başlatma *(loopback soketi için Windows'ta sandbox dışı izin gerekir)*.
- `tests/test_e2e_fixture_isolation.py`: Başka dizin kopyasında kök/loopback/port=0/eşzamanlı geçici UKB/sıfır seri cihaz izolasyonu *(loopback soketi gerekir)*.
- `tests/test_rc_freshness.py`: Referans `imu_web.py` seri okuyucu ve `/rc_cal_save` ACK akışı sahte seri aygıtla *(loopback soketi gerekir)*.
- `tests/test_v11_lan_and_ukb.py`: Üretim `0.0.0.0` LAN varsayılanı, LAN UKB kilidi, CSRF/aynı-köken koruması ve atomik UKB JSON kalıcılığı *(loopback soketi gerekir)*.
- `tests/test_server_api.py`: Sunucu rotaları, 28 anahtarlı `/data` şeması, yol geçişi (path traversal) engelleri, sıfır CDN taraması, `plainFlightController/` koruması ve CLI şeması *(loopback soketi gerekir)*.

### C. Tarayıcı WebGL2 ve Donanım Sınıfı Kıyaslama Paketleri *(Playwright + Loopback — Sandbox Dışı İzin Gerekir)*
- `tests/bench_hardware_classes.py`: Çıkarılmış bağımsız sivil arşiv üzerinde önceden tanımlı eşiklerle donanım GPU (D3D11) ve CPU SwiftShader × `{advanced, simple}` FPS dağılımı, uzun kare, `60 Hz` saat sapması, sentetik DOM→`setInput` giriş gecikmesi ve aynı makinede çift-istemci izolasyonu ölçer.
- `tests/test_browser_e2e.py`: `imu_web.py` referans GCS+sim arayüzünde Playwright WebGL2 E2E testleri (`SUPERNOVA_E2E_GPU=hardware|swiftshader|auto`).
- `tests/run_e2e.py`: Birleşik E2E koşucu (`--mode selfcheck|full`, `--tier 1|2|3|4|all`, `--json`).

---

## 4. Windows Sandbox ve Çalıştırma Notları

- Windows PowerShell 5.1 üzerinde:
  - `node --test`, `node --check`, `python -B -m py_compile` ve `test_field_launcher.py` kısıtlı sandbox içinde doğrudan çalışır.
  - Loopback istemci soketi (`127.0.0.1`) açan Python HTTP testleri ve Playwright Chromium başlatan tarayıcı testleri Windows sandbox'ında `WinError 10013` / `WinError 5` ile engellenebilir; bu gruplar sandbox dışı izinle çalıştırılır.
  - Global Python `site-packages` içinde bir `tests` paketi olabileceğinden Python birim testleri daima `python -B -m unittest discover -s tests -p "<dosya>.py" -v` biçiminde çağrılır.
- **Kalıcı çıktı bırakma yasağı:** `tests/*_report*.json` ve geçici `.zip` arşivleri doğrulama sonrası temizlenir; çalışma ağacına eklenmez.

---

## 5. Standart Doğrulama Komutları

```powershell
# Sözdizimi kontrolleri (sandbox içi)
python -B -m py_compile sim_server.py civil_dist.py sim_rtx.py imu_web.py ukb_config.py tests\*.py
node --check sim\sim_ui.js sim\sim_scenarios.js sim\sim_controls_ui.js sim\sim_clock.js sim\sim_session.js sim\sim_vehicle_audit.js

# Tüm Node birim, V&V, fizik ve senaryo testleri (sandbox içi)
node --test --test-isolation=none sim\*.test.mjs
node tests\test_physics_e2e.mjs
node tests\test_scenarios_e2e.mjs

# Tüm Python birim, izolasyon, sivil giriş, referans GCS ve API testleri
python -B -m unittest discover -s tests -p "test_field_launcher.py" -v
python -B -m unittest discover -s tests -p "test_civil_entrypoint_and_dist.py" -v
python -B -m unittest discover -s tests -p "test_e2e_fixture_isolation.py" -v
python -B -m unittest discover -s tests -p "test_rc_freshness.py" -v
python -B -m unittest discover -s tests -p "test_v11_lan_and_ukb.py" -v
python -B -m unittest discover -s tests -p "test_server_api.py" -v

# Çıkarılmış sivil arşiv üzerinde donanım sınıfı ve çift-istemci kıyaslaması
python -B tests\bench_hardware_classes.py

# Birleşik E2E koşucu
python -B tests\run_e2e.py --mode selfcheck
python -B tests\run_e2e.py --mode full --tier all
```
