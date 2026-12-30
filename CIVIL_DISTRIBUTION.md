# SuperNova Sivil 3D Uçuş Simülatörü — Dağıtım ve Kapsam Sınırı (`v2.0`)

Bu belge, **SuperNova `v2.0`** sivil pilotaj eğitim simülatörünün aygıtsız giriş yolunu, görünür eğitim kapsamını, ölçülmüş donanım sınıflarını ve mühürlü sivil dağıtım arşivinin teknik sınırlarını tanımlar.

---

## 1. İki Ayrık Giriş Yolu ve Ortam Önkoşulları

| Kullanım | Komut | Donanım / Seri Port | UKB Yapılandırma Yazısı | `pyserial` Gereksinimi | Varsayılan Dinleme |
|---|---|---|---|---|---|
| **Aygıtsız Sivil Simülatör** | `python sim_server.py` veya `python sim_rtx.py --sim-only` | **Kapalı** (`serial` import/thread = 0) | **Kapalı** (HTTP `POST` → `405`, `/ukb_config` → `404`) | **Hayır** (saf Python 3 stdlib) | `127.0.0.1:8765` (isteğe bağlı `--lan` ile salt-okunur LAN) |
| **Referans Donanım GCS + UKB** | `python imu_web.py COM7` veya `python sim_rtx.py` | Açık (`COM7 @ 500000`) | Yerel bilgisayarda açık, LAN'da varsayılan kilitli | Evet (`requirements-gcs.txt`, `pyserial==3.5`) | `0.0.0.0:8765` (`--local-only` ile `127.0.0.1`) |

- Doğrulanan çalışma ortamı: **Python `3.13.7`**, **Node.js `v26.4.0`** (yalnız testler), **Playwright `1.65.2`** (yalnız tarayıcı E2E/kıyaslama).
- `sim_server.py`, `COM7` veya `--allow-lan-ukb` gibi donanım argümanlarını kabul etmez (`ValueError` ile durur).
- `sim_rtx.py --sim-only`, hedef portta halihazırda donanım/GCS kipinde bir sunucu çalışıyorsa bağlanmayı reddeder.
- LAN erişimi (`--lan`) her istemciye kendi tarayıcısında bağımsız 6DOF simülasyon oturumu sunar; istemciler arası paylaşılan çoklu uçak senkronizasyonu yoktur.

---

## 2. Sivil Eğitim Kapsamı (Görünür Yüzey)

Aygıtsız sivil kipte (`data-sim-mode="sim-only"`, `data-sim-scope="civil"`) yalnızca **12 genel sabit-kanat sivil pilotaj dersi** sunulur:

1. `free` — Serbest Uçuş
2. `takeoff` — Kalkış & Güvenli Tırmanış
3. `eight` — Yer Gözlemcisi (LOS) · Sekiz Çizme
4. `stall` — Stall & CH5 Stabilize Kurtarma
5. `landing` — Pist Yaklaşması & Yumuşak İniş
6. `level` — İrtifa ve İstikamet Koruma
7. `dead_stick` — Motorsuz Acil İniş
8. `hand_launch_drill` — Elden Fırlatma ve Tırmanış
9. `deep_stall_recovery` — T-Kuyruk Derin Stall Kurtarması
10. `single_engine_circuit` — Tek Motorla Meydan Turu
11. `single_engine_approach` — Motor Arızası — Tek Motor Yaklaşma
12. `short_field_rto` — Yüksek İrtifa Kısa Pist Kalkışı & İptal (RTO)

### Açıkça Dışlanan Öğeler
- **Kapsam dışı eski senaryo:** Hedef takip / kilitlenme (`combat`) senaryosu sivil yüzeyde gizlidir ve sivil eğitim vaadine dahil değildir.
- **Firmware kaynakları ve derleme çıktıları:** `plainFlightController/` kaynak ağacı ve `build/` altındaki `.bin`, `.elf`, `.map`, `flash_args`, `partitions.csv` dosyaları sivil simülasyon arşivine **kesinlikle dahil edilmez**.
- **Gerçek UKB / GCS arayüzleri:** `imu_web.py`, `ukb_config.py`, `sim/ukb_rc_ui.js`, `imu_viewer.py` ve `read_imu.py` sivil dağıtım arşivinin dışındadır.
- **Geliştirici ve test dosyaları:** `tests/`, `docs/`, `tools/`, `tmp/`, `sim/*.test.mjs`, `HANDOFF.md`, `TEST_INFRA.md` sivil dağıtım arşivine alınmaz.
- **Harici büyük RTE Külliyesi harita verileri (`maps/rte_kulliyesi/`):** Arşivin küçük, deterministik (`26` dosya) ve ek Python bağımlılığı (`numpy`/`pillow`/`scipy`) olmadan çalışır kalması için `maps/rte_kulliyesi/` ikili/görüntü dosyaları mühürlü arşive **bilinçli olarak dahil edilmez**. Gömülü `4` harita (`classic`, `modern`, `marmara_kulliye`, `valley`) arşiv içinden kutudan çıktığı gibi çalışır; yerel üretim komutları (`python scripts/fetch_rte_kulliyesi.py`, `python scripts/build_rte_campus.py`, `python scripts/build_rte_details.py`) çalıştırılmadan `rte_kulliyesi` seçilirse simülatör uyarı verip güvenle `modern` haritada kalır.

---

## 3. Ölçülen Donanım Sınıfları ve Önceden Tanımlı Eşikler (`1280×800`, `landing`)

Çıkarılmış bağımsız sivil arşiv (`sim_server.py --port 0`) üzerinde `tests/bench_hardware_classes.py` ile ölçülen canlı sonuçlar:

| Donanım Sınıfı & Grafik Kipi | Önceden Tanımlı Eşik | Ölçülen FPS (`mean / p50`) | Uzun Kare (`p95 / max`) | `60 Hz` Saat Sapması | Sentetik Giriş Gecikmesi (`p50 / p95`) | Durum |
|---|---|---|---|---|---|---|
| **Harici GPU D3D11 (RTX 5080) · `advanced`** | `p50≥55`, `max≤60 ms`, `|Δt|≤100 ms`, `p95_in≤40 ms` | `60.30 / 59.88` | `16.8 / 16.8 ms` (`0` kare >33 ms) | `-1.80 ms` (`59.96 Hz`) | `14.80 / 24.19 ms` | **GEÇTİ** |
| **Harici GPU D3D11 (RTX 5080) · `simple`** | `p50≥55`, `max≤60 ms`, `|Δt|≤100 ms`, `p95_in≤40 ms` | `60.18 / 59.88` | `16.8 / 16.8 ms` (`0` kare >33 ms) | `-7.50 ms` (`59.85 Hz`) | `14.55 / 15.32 ms` | **GEÇTİ** |
| **CPU SwiftShader · `advanced`** | `p50≥20`, `max≤300 ms`, `|Δt|≤300 ms`, `p95_in≤120 ms` | `28.90 / 30.03` | `66.7 / 83.3 ms` | `+6.17 ms` (`60.12 Hz`) | `11.75 / 31.85 ms` | **GEÇTİ** |
| **CPU SwiftShader · `simple`** *(düşük donanım önerisi)* | `p50≥20`, `max≤300 ms`, `|Δt|≤300 ms`, `p95_in≤120 ms` | `38.50 / 44.82` | `37.53 / 66.7 ms` | `+3.57 ms` (`60.07 Hz`) | `14.60 / 30.76 ms` | **GEÇTİ** |
| **Düşük Güçlü iGPU Dizüstü / Mobil Tarayıcı** | `simple` üzerinde `p50≥30`, `max≤80 ms`, `glErr=0` | — | — | — | — | **AÇIK** (ayrı cihazda ölçülmedi) |

### RTE Külliyesi yerel veri kıyaslaması

30 Aralık 2026 ölçümünde Chromium 159, ANGLE D3D11, GeForce RTX 5080 Laptop GPU ve 1920×1080 çözünürlük kullanıldı. Karşılaştırma aynı `rte-data-1` verisiyle geliştirme deposundaki `f885174` sürümüne göre yapıldı. Her satır 30 ısınma karesinden sonra 120 kareyi kapsar. Sabit A genel bakış, B fakülte, C kalkış alanıdır. Hareketli kamerada B konumunun doğu bileşeni ±60 m değişir.

| Grafik ve görünüm | İlk üçgen/kare | Son üçgen/kare | Son çizim çağrısı/kare | FPS | Kare süresi p95 |
|---|---:|---:|---:|---:|---:|
| Gelişmiş A | 794.754 | 387.346 | 278 | 60,00 | 16,7 ms |
| Gelişmiş B | 748.256 | 301.088 | 189 | 60,00 | 16,7 ms |
| Gelişmiş C | 739.260 | 295.120 | 208 | 60,00 | 16,8 ms |
| Gelişmiş hareketli | 887.726 | 441.558 | 265,5 | 60,01 | 16,7 ms |
| Basit A | 656.825 | 283.465 | 237 | 60,00 | 16,7 ms |
| Basit B | 624.571 | 214.695 | 153 | 60,00 | 16,8 ms |
| Basit C | 626.625 | 216.545 | 175 | 60,00 | 16,8 ms |
| Basit hareketli | 629.341 | 223.084 | 153,3 | 60,01 | 16,7 ms |

WebGL tampon nesnesi sayısı 2.185’ten 809’a indi. Bu sayım bellek boyutunu ölçmez. VSync her iki sürümde yaklaşık 60 FPS verdi. Hareketli kamerada görünür örnek listesinin güncellenmesi kare başına ortalama 13,6 kB veri aktardı. Sabit kamerada ısınma sonrasında bu aktarım sıfırdı. Sekiz ölçümde de WebGL hatası, bağlam kaybı ve harici ağ isteği görülmedi.

Harita için donanım hızlandırmalı WebGL2 önerilir. Düşük güçlü tümleşik GPU ve mobil cihazdaki performans açık kalıyor. Yukarıdaki gömülü harita sonuçları kampüs için geçerli değildir. Yeniden ölçmek için geliştirme deposunda yerel harita, Playwright ve Chromium ile `python tests/bench_graphics.py --frames 120 --output tmp/rte-final.json` çalıştırın. Sunumdaki yakın kadraj ve canlı sanal pilot ayrı test edilir.

---

## 4. Tamamlanan vs Açık İddialar (Sınır Beyanı)

| İddia Alanı | Durum | Kanıt / Açık Gereksinim |
|---|---|---|
| Aygıtsız çevrimdışı başlatma, sıfır CDN, sıfır seri/UKB yazısı | **TAMAMLANDI** | `sim_server.py` (`pyserial` bloklu alt süreç) + CSP `script-src 'self'` + çıkarılmış arşiv WebGL2 doğrulaması |
| Sabit `60 Hz` fizik saati, sürümlü kayıt (`supernova.flight_session` `v1`) ve yazılım V&V | **TAMAMLANDI** | `sim_clock.test.mjs`, `sim_session.test.mjs` (iki süreç bit-özdeş), `sim_vv.test.mjs`, `PHYSICS_AUDIT.md` (`softwareVerificationClosed: true`) |
| Aynı makinede iki bağımsız tarayıcı oturumu izolasyonu | **TAMAMLANDI** | `bench_hardware_classes.py` (`same_host_dual_client`: 0 hata, bağımsız ders/depolama) |
| Gerçek SuperNova uçağı fiziksel geçerlemesi | **AÇIK** | `physicalValidationClosed: false` — ekip itki/akım tezgâhı, tartım/CG/eylemsizlik ve sakin hava uçuş kaydı gerekli (`PHYSICS_AUDIT.md`) |
| İkinci fiziksel LAN istemcisi, düşük güçlü iGPU/mobil, fiziksel RC/USB gecikmesi, insan eğitmen pilot çalışması | **AÇIK** | Ayrı fiziksel cihaz ve insan eğitmen/öğrenci gözlem oturumları bekleniyor (`VALIDATION_REPORT.md`) |

---

## 5. Mühürlü Sivil Arşiv Üretimi ve Doğrulama

```powershell
# Sivil dağıtım manifestini salt-okunur JSON olarak incele
python civil_dist.py --manifest

# Deterministik SHA-256 mühürlü sivil simülasyon arşivini geçici/dış bir yola üret
python civil_dist.py --output C:\Temp\SuperNova_CivilSim_v2.0.zip

# Arşivin dosya bütünlüğünü, treeSha256 mührünü ve firmware/GCS dışlama sınırlarını doğrula
python civil_dist.py --verify C:\Temp\SuperNova_CivilSim_v2.0.zip
```
