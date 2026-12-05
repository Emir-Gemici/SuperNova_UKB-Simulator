# SuperNova Sivil 3D Uçuş Simülatörü (`v2.0`) — Aday Doğrulama Raporu (`VALIDATION_REPORT.md`)

> **KARAR: SINIRLARI İLAN EDİLMİŞ KOŞULLU ONAY (Aygıtsız Sivil Yazılım Dağıtımı İçin) · FİZİKSEL ARAÇ GEÇERLEMESİ VE SAHA EĞİTİMİ AÇIK**

Bu rapor, `O:\SuperNova` çalışma ağacındaki **SuperNova `v2.0`** aygıtsız sivil pilotaj eğitim simülatörü sürümünün yazılım doğrulamasını, canlı donanım sınıfı ölçümlerini, mühürlü dağıtım arşiv kimliğini ve açık kalan fiziksel/saha engellerini kayıt altına alır. Fiziksel uçak ölçümleri veya insan pilot çalışması olmadan fiziksel geçerleme veya öğrenme transferi iddiası **kapatılmaz**.

---

## 1. Aday Kimliği, Ortam ve Mühürlü Sivil Arşiv

| Alan | Değer |
|---|---|
| **Tarih (UTC)** | `2026-12-05` |
| **Depo / Dal / Taban Commit** | `O:\SuperNova` · `main...origin/main` · `v2.0` sürüm commit'i (taban `db0afa97b8466f9038747e5168e585568c80260a`) |
| **Motor & Dağıtım Sürümü** | `v2.0` |
| **`plainFlightController/` Koruması** | `88` izlenen dosya, `0` fark, SHA-256 `22e48c271e7c55ed0026cdb571ac63085fea4c942643b25a49af0a732291c531` |
| **Mühürlü Sivil Arşiv (`civil_dist.py`)** | `25` dosya (`sim_server.py`, `sim_rtx.py`, `CIVIL_DISTRIBUTION.md`, `PHYSICS_AUDIT.md` + `21` izinli `sim/` varlığı; `MANIFEST.json` dahil) |
| **Deterministik Arşiv `archiveSha256` (`v2.0`)** | `d9c224588d5342f3094b644d4962c30dfa914d728fa97faa11fdc1b4bc89589a` *(önceki `v1.2 r2`: `969918704958c476d68b8a8ba9527b7059a6067bc12daedc14a0d14d9acddd99`, `v1.2 r1`: `60e289757ad0ed31564c2b1c4fb9d3dd100165e26b606268c20edd94c5a38c76`)* |
| **Arşiv Ağaç Mührü `treeSha256` (`v2.0`)** | `79bd9c88875f712c720413187ffc7e2ad8fa6d81da551e80406c292a23690b20` *(önceki `v1.2 r2`: `bf0f36f842073767195f2aca6f3103a703a7ef79efbff80637a2f21c3b0f50bd`)* |
| **Doğrulanan Çalışma Ortamı** | Windows 11 · PowerShell 5.1 · Python `3.13.7` · Node.js `v26.4.0` · pySerial `3.5` (yalnız GCS) · Playwright `1.65.2` |
| **Aygıtsız Sivil Giriş Bağımlılığı** | Saf Python 3 stdlib (`pyserial` gerekmez; `sim_server.py` / `sim_rtx.py --sim-only`) |

---

## 2. Önceden Tanımlı Eşikler ve Canlı Donanım Sınıfı Ölçümleri

Ölçümler, çıkarılmış bağımsız sivil arşiv (`sim_server.py --port 0`, `pyserial` bloklu) üzerinde `tests/bench_hardware_classes.py` (`1280×800`, sivil `landing` dersi, 3.0 s kararlı pencere + 10 sentetik `KeyD` → `sim.setInput` denemesi + bayat `localStorage` `'rc'` temizleme testi) ile alınmıştır. Eşikler test koşulmadan önce kodda sabitlenmiştir (`PREDECLARED_THRESHOLDS`).

| Donanım Sınıfı & Grafik | Önceden Tanımlı Eşik | `mean / p50 / min` FPS | Kare Süresi (`p50 / p95 / max`) | `>33 ms` / `>50 ms` | `60 Hz` Saat Sapması (`eff. Hz`) | Sentetik Giriş Gecikmesi (`p50 / p95 / max`) | `glErr` / Hata / Dış İstek | Sonuç |
|---|---|---|---|---|---|---|---|---|
| **RTX 5080 D3D11 · `advanced`** | `p50≥55`, `p95≤25 ms`, `max≤60 ms`, `|Δt|≤100 ms`, `p95_in≤40 ms` | `60.30 / 59.88 / 59.52` | `16.7 / 16.8 / 16.8 ms` | `0 / 0` | `-1.80 ms` (`59.96 Hz`) | `14.80 / 24.19 / 30.80 ms` | `0 / 0 / 0` | **GEÇTİ** |
| **RTX 5080 D3D11 · `simple`** | `p50≥55`, `p95≤25 ms`, `max≤60 ms`, `|Δt|≤100 ms`, `p95_in≤40 ms` | `60.18 / 59.88 / 59.52` | `16.7 / 16.8 / 16.8 ms` | `0 / 0` | `-7.50 ms` (`59.85 Hz`) | `14.55 / 15.32 / 15.50 ms` | `0 / 0 / 0` | **GEÇTİ** |
| **CPU SwiftShader · `advanced`** | `p50≥20`, `max≤300 ms`, `|Δt|≤300 ms`, `p95_in≤120 ms` | `28.90 / 30.03 / 12.00` | `33.3 / 66.7 / 83.3 ms` | `36 / 8` | `+6.17 ms` (`60.12 Hz`) | `11.75 / 31.85 / 32.70 ms` | `0 / 0 / 0` | **GEÇTİ** |
| **CPU SwiftShader · `simple`** | `p50≥20`, `max≤300 ms`, `|Δt|≤300 ms`, `p95_in≤120 ms` | `38.50 / 44.82 / 14.99` | `25.0 / 37.53 / 66.7 ms` | `20 / 1` | `+3.57 ms` (`60.07 Hz`) | `14.60 / 30.76 / 30.80 ms` | `0 / 0 / 0` | **GEÇTİ** |

- **Aynı Makinede Çift-İstemci Eşzamanlı İzolasyon (`same_host_dual_client`):** **GEÇTİ** — Aynı çıkarılmış `sim_server.py` örneğine eşzamanlı bağlanan iki bağımsız tarayıcı bağlamı (`Client A`: `landing` + `localStorage` sondası; `Client B`: `takeoff`) birbirinden etkilenmeden çalıştı (`0` hata, `0` dış istek, `0` `/data`, `0` `/ukb_config`). Bu deney fiziksel ikinci LAN bilgisayarı yerine **aynı makinede çoklu oturum izolasyonunu** kanıtlar.
- **Bayat `localStorage` `'rc'` Koruması:** **GEÇTİ** — Her 4 koşuda `supernova_input_source = 'rc'` ön-tohumu aygıtsız kipte güvenli şekilde `'virtual'` kaynağına döndü.

---

## 3. İddia Bazlı Karar Matrisi (KAPALI vs AÇIK)

| İddia / İş | Durum | Kanıt / Gözlem | Açık Engel, Sorumlu Rol & Kapatma Koşulu |
|---|---|---|---|
| **İş 1 — Test fixture kök/loopback/seri/UKB izolasyonu** | **KAPALI (GEÇTİ)** | `tests/test_e2e_fixture_isolation.py` (`3/3`), `tests/test_v11_lan_and_ukb.py` (`11/11`), `tests/test_server_api.py` (`19/19`) | Yok. |
| **İş 2 — Sabit adımlı `60 Hz` fizik saati** | **KAPALI (GEÇTİ)** | `sim/sim_clock.test.mjs` (`16/16`): 30/60/144 Hz ve düzensiz karede bit-özdeş kara kutu SHA-256; SwiftShader 29 FPS'te `effective_hz = 60.12 Hz` | Yok. |
| **İş 3 — Sürümlü uçuş oturumu & tekrar oynatma** | **KAPALI (GEÇTİ)** | `sim/sim_session.test.mjs` (`10/10`): `supernova.flight_session` `v1`, uçuş içi `realism`/`failures`/`params` olay kaydı ve tik-sıralı yeniden uygulama (B1), iki taze Node sürecinde bit-özdeş yeniden hesaplama, oynatım-yalnız kayıt reddi (`NOT_RECOMPUTABLE`), eski JSON/CSV okuma | Yok (`same-engine-fixed-tick` sınırı belgeli). |
| **S1/S2/S3/B1 (`r2`) — Stall uyarıları, ders rubriği & kayıt eşitliği** | **YAZILIM KAPALI / FİZİKSEL AÇIK** | `evaluateStallWarning` tek kaynaklı koç+HUD uyarısı (pozitif/negatif AoA `stallDir`, motorsuz `dead_stick` `thrustAvailable=false`, T-kuyruk derin stall); `STALL_RECOVERY_CRITERIA` (`1.5 s` havada kararlılık — tek adımlık geçici sıçramaları dışlamak için ~3× kısa-periyot sönüm penceresi, `|yatış|<20°`, `Vz>0.25 m/s`, `stallMargin>3 m/s`, `<60 m` kayıp & `≥80/100` eğitim başarısı, yer teması `0/100` başarısız, `≥60 m` kayıp `recovered_below_rubric` / `passed=false`; T-kuyruk 3 s korundu); B1 `landing` gerçekçilik anahtarı canlı/yeniden hesaplama eşitliği (`236/236`, `84/100`, `maxDiff=6.49e-15`) | Fiziksel stall geçerlemesi AÇIK (`physicalValidationClosed: false`): 1g analitik hesap gerçek SuperNova pozitif/negatif stall'ını doğrulamaz. |
| **İş 4 — SuperNova parametre manifesti & yazılım V&V** | **YAZILIM KAPALI / FİZİKSEL AÇIK** | `sim/sim_vv.test.mjs` (`7/7`), `sim/sim_vehicle_audit.js` (`62` girdi), `PHYSICS_AUDIT.md` (`softwareVerificationClosed: true`) | **Önem: Yüksek (Fiziksel geçerleme).** `physicalValidationClosed: false`. Sorumlu: Uçak/itki veri sahibi + geliştirici. Kapatacak veri: gerçek statik itki/akım tezgâhı, tartım/CG/eylemsizlik ölçümü, sakin hava trim/süzülme uçuş kaydı; tekrar koşulu: `sim_vv.test.mjs` + bağımsız hold-out artık raporu. |
| **İş 5 — Aygıtsız sivil giriş & mühürlü arşiv** | **KAPALI (GEÇTİ)** | `sim_server.py`, `sim_rtx.py --sim-only`, `civil_dist.py`, `test_civil_entrypoint_and_dist.py` (`5/5`), `test_rc_freshness.py` (`5/5` referans GCS) | Yok (`build/`, `plainFlightController/`, `imu_web.py`, `ukb_config.py`, `sim/ukb_rc_ui.js`, `combat` dışlandı). |
| **İş 6 — Donanım GPU & CPU SwiftShader + CI + Belgeler** | **BU MAKİNE KAPALI / DİĞER CİHAZLAR AÇIK** | `bench_hardware_classes.py` (4/4 konfigürasyon + çift-istemci PASS), `requirements-*.txt`, `.github/workflows/civil-sim-ci.yml`, `README.md`, `TEST_INFRA.md`, `CIVIL_DISTRIBUTION.md` | **Önem: Orta (Hedef saha cihazları).** Düşük güçlü iGPU dizüstü, mobil/tablet tarayıcı, ikinci fiziksel LAN bilgisayarı (`8765/TCP` güvenlik duvarı) ve fiziksel RC/gamepad USB gecikmesi ayrı cihazlarda ölçülmedi. Sorumlu: Saha test sorumlusu. Kapatacak test: hedef cihazda `bench_hardware_classes.py` + gerçek LAN istemci günlüğü. |
| **İş 6 — İnsan eğitmen / pilot öğrenme transferi** | **AÇIK** | Aşağıdaki Bölüm 4 önceden tanımlı gözlem rubriği hazır; insan pilot deneyi henüz yapılmadı | **Önem: Orta (Eğitim yeterliliği iddiası).** Sorumlu: Sivil uçuş eğitmeni. Kapatacak veri: en az 1 eğitmen + 3 öğrenci pilotun 12 sivil ders gözlem formu ve puan kaydı. |

---

## 4. Sivil Pilotaj Eğitmen Gözlem Protokolü (Önceden Tanımlı Rubrik — `DURUM: AÇIK`)

Aşağıdaki ölçütler insan eğitmen oturumları **başlamadan önce** belirlenmiştir. Gerçek oturumlar tamamlandığında her satıra tarih, eğitmen adı, öğrenci anonim kimliği ve gözlem sonucu eklenecektir (sahte veri girilmez).

| # | Ders ID | Sivil Eğitim Hedefi | Önceden Belirlenen Başarı Eşiği | Gözlem Durumu |
|---|---|---|---|---|
| 1 | `free` | Temel gaz, yatış, yunuslama, dümen ve pist farkındalığı | Kırımsız kalkış + kontrollü tur + piste iniş | **AÇIK** |
| 2 | `takeoff` | Gaz sıfırda ARM, pist ekseninde hızlanma ve güvenli tırmanış | Puan `≥ 85/100`, 30 m üzerinde yatış `< 15°`, stall marjı `> 2 m/s` | **AÇIK** |
| 3 | `eight` | Yer gözlemcisi (LOS) bakış açısında ters geliş kontrolü | 12/12 kapı geçişi (`100/100`), kontrol yönü karışıklığı olmadan | **AÇIK** |
| 4 | `stall` | Stall tanıma, hücum açısı yönüne uygun kurtarma ve `CH5 SELF_LEVELLED` toparlanma | Puan `≥ 80/100`, irtifa kaybı `< 60 m`, pozitif tırmanış (`Vz > 0.25 m/s`), `|yatış| < 20°`, `1.5 s` kesintisiz havada kararlılık (`STALL_RECOVERY_CRITERIA`; not: analitik 1g hesabı gerçek SuperNova'nın pozitif/negatif stall'ını fiziksel olarak doğrulamaz) | **AÇIK** |
| 5 | `landing` | Pist orta çizgisi hizalama, süzülüş ve yumuşak teker koyma | Puan `≥ 80/100`, pist içi (`onRunway=true`), `|Vz| ≤ 1.8 m/s` | **AÇIK** |
| 6 | `level` | Sabit 60 m irtifa ve kuzey istikameti koruma | `100/100` (kesintisiz 4.0 s koridor içinde) | **AÇIK** |
| 7 | `dead_stick` | Çift motor kesintisinde en iyi süzülüş hızını tutup piste iniş | Puan `≥ 80/100`, pist içi iniş, stall olmadan | **AÇIK** |
| 8 | `hand_launch_drill` | Elden fırlatma sonrası stall olmadan kuzey tırmanışı | `100/100` (20 m irtifada 3 s kararlı tırmanış) | **AÇIK** |
| 9 | `deep_stall_recovery` | T-kuyruk derin stall gölgelenmesinden kontrollü çıkış | `100/100` (`deepStallFactor < 0.1`, 3 s kararlı uçuş) | **AÇIK** |
| 10 | `single_engine_circuit` | Tek motor arızasında koordineli 5 kapılı meydan turu ve iniş | Puan `≥ 85/100`, 5/5 kapı + pist içi iniş | **AÇIK** |
| 11 | `single_engine_approach` | Kırık sol pervane ile yön trimi kurup tek motor yaklaşma/iniş | Puan `≥ 80/100`, 35 m altında 2 s dengeli trim + pist içi iniş | **AÇIK** |
| 12 | `short_field_rto` | 1800 m / 35 °C yoğunluk irtifasında kısa pist kalkış veya iptal (RTO) | `100/100` (pist içi güvenli duruş veya güvenli 15 m tırmanış) | **AÇIK** |
