# RTE Külliyesi — F0 Denetim Raporu (`v2.0`)

> **Kapsam:** Bu belge yalnızca **F0 – Denetim** fazının ölçülmüş, doğrulanmış bulgularını içerir. F1–F6 fazlarına kullanıcı onayı olmadan başlanmamıştır.  
> **Depo:** `O:\SuperNova\SuperNova_UKB-Simulator` (`github.com/Emir-Gemici/SuperNova_UKB-Simulator`)  
> **Tarih:** 2026-12-29

---

## 1. Yönetici Özeti, Adlandırma ve Depo Durumu

### Adlandırma Kuralı (Veri Önceliği Bölüm 3)
Mevcut çalışma ağacında:
- **Öncelik 1 (izinli drone/yer fotoğrafları + OpenDroneMap + yer kontrol noktaları / GCP):** **YOK**
- **Öncelik 2 (üniversiteden izinle alınmış vaziyet planı / mimari çizimler):** **YOK**

Bu nedenle mevcut `rte_kulliyesi` sahnesi **"dijital ikiz" olarak adlandırılamaz**; yalnızca **"coğrafi referanslı kampüs modeli"** olarak adlandırılır. `marmara_kulliye` ise ayrı, elle kurulmuş temsili bir sahnedir ve bu denetimin dışındadır.

### Depo ve Çalışma Ağacı Durumu
- **Dal / HEAD:** `main` · `293e657` (`Add WebGL2 graphics pipeline, RTE Kulliyesi map, perf & bug fixes`)
- **Önceden mevcut, commit edilmemiş izlenen dosyalar (`11` adet `M`):**
  `.gitignore`, `imu_web.py`, `scripts/build_rte_campus.py`, `scripts/build_rte_details.py`, `scripts/fetch_rte_kulliyesi.py`, `scripts/rte_kulliyesi_config.json`, `sim/sim_renderer.js`, `sim/sim_renderer.test.mjs`, `sim_server.py`, `tests/test_civil_entrypoint_and_dist.py`, `tests/test_server_api.py`
- **Önceden mevcut, izlenmeyen dosyalar (`3` adet `??`):**
  `SuperNova_Ekip.md`, `SuperNova_UKB_Codex_AGY_Guclendirilmis.md`, `rte_kulliyesi_dijital_ikiz_prompt.md`
- **F0 kapsamında:** Hiçbir `.js`, `.py`, `.json` veya `plainFlightController/` dosyası değiştirilmemiş, `git commit`/`git push` yapılmamıştır. Yalnızca bu rapor (`DIGITAL_TWIN_AUDIT.md`) oluşturulmuş ve `HANDOFF.md` sonuna F0 kontrol noktası eklenmiştir.

---

## 2. Mevcut Pipeline Çalıştırması ve Veri Envanteri

Tüm komutlar yerel önbellek üzerinden (dış ağ olmadan) çalıştırılmıştır:

| Komut | Çıkış | Süre | Özet Çıktı |
|---|---:|---:|---|
| `python scripts/fetch_rte_kulliyesi.py --from-local` | `0` | `22.67 s` | `4678` bina, `1385` yol, `38` otopark, `10` meydan, `45` spor sahası, `982` ağaç, `752` POI, `ground_ortho.jpg` (`4096×3826`), `ground_ortho_core.jpg` (`2498×4096`) |
| `python scripts/build_rte_campus.py` | `0` | `8.15 s` | `4678` bina (`152,092` üçgen, `20` U-avlu kanat, `4,265` kırma çatı), `29,280` yüzey üçgeni, `198` draw batch (`chunk=256.0 m`), `114` landmark |
| `python scripts/build_rte_details.py` | `0` | `34.28 s` | `11,635` instance (`6740+2450+310` ağaç, `1319` lamba, `293` araç, `267` HVAC, `138` güneş paneli, `76` ikaz feneri, `32` cami ışığı, `4` kapı saçağı, `3` bayrak direği, `3` çatı ışıklığı), cami silueti `10,496` üçgen |
| `python scripts/build_rte_campus.py --selftest` | `0` | `0.33 s` | `BUILD_SELFTEST_OK` (`9` draw call, `92` bina + `224` yüzey üçgeni, `3` landmark) |
| `python scripts/build_rte_details.py --selftest` | `0` | `0.32 s` | `DETAILS_SELFTEST_OK` (`mosqueTris=1048`) |

Pipeline sonrası `git status -s` çıktısı önceden mevcut `11 M + 3 ??` durumuyla birebir aynı kalmıştır.

### `maps/rte_kulliyesi/` Disk Envanteri
- **İşlenmiş dosyalar:** `41,965,928` byte (**`40.02 MB`**)
- **`raw/` önbelleği:** `14,160,912` byte (**`13.50 MB`**, `485` dosya; `474` adet `raw/ortho/` Esri karosu = `6.64 MB`)
- **Toplam:** **`53.53 MB`**

| Dosya | Boyut |
|---|---:|
| `campus_geometry.bin` | `24.91 MB` (`26,117,568` B) |
| `heightmap.raw` | `3.37 MB` (`3,537,828` B) |
| `ground_ortho.jpg` | `2.90 MB` (`3,042,966` B) |
| `ground_ortho_core.jpg` | `2.09 MB` (`2,191,009` B) |
| `campus_osm.json` | `2.03 MB` (`2,127,237` B) |
| `campus_colliders.json` | `1.96 MB` (`2,055,595` B) |
| `campus_mosque_geom.bin` | `1.44 MB` (`1,511,424` B) |
| `heightmap_16bit.png` | `0.86 MB` (`899,100` B) |
| `campus_instances.bin` | `0.27 MB` (`279,240` B) |
| `splatmap.png` | `0.08 MB` (`88,318` B) |
| `campus_geometry_manifest.json` | `0.08 MB` (`82,342` B) |
| `campus_landmarks.json` | `0.03 MB` (`29,460` B) |
| `meta.json` | `2,164` B |
| `campus_instances_manifest.json` | `1,438` B |
| `campus_mosque_manifest.json` | `239` B |
| `SOURCES.md` | **YOK** |

### `meta.json` Özeti
- **Merkez (`origin`):** `lat=40.95957418`, `lon=29.13358192`, `originElevM=96.916 m` (`academic_spine_centroid`)
- **Bbox (WGS84, dolgulu):** `south=40.9464032`, `north=40.9709041`, `west=29.1123178`, `east=29.1469136`
- **Yerel alan (sağ-elli Y-up ENU):** `2,916.0 m × 2,724.0 m` (`x ∈ [-1790.512, 1125.488]`, `z ∈ [-1258.445, 1465.555]`)
- **Rakım aralığı:** `11.382 m – 252.868 m` (`relY ∈ [-85.534, 155.952]`)
- **Izgara ve chunk:** `973 × 909` @ `3.0 m` adım; `16 × 15` arazi chunk'ı (`192.0 m`)

### Üretilen Geometri (`campus_geometry.bin`)
- **Toplam batch / draw call:** `198` (`ADMIN_GLASS: 2`, `FACULTY_MODERN: 29`, `MOSQUE: 13`, `ROAD_ASPHALT: 15`, `SPORTS_PITCH: 4`, `SURROUNDING: 116`, `UTILITY: 8`, `WALKWAY: 11`)
- **Toplam üçgen:** `181,372` (`SURROUNDING: 102,838`, `FACULTY_MODERN: 47,198`, `WALKWAY: 19,470`, `ROAD_ASPHALT: 9,078`, `ADMIN_GLASS: 1,347`, `SPORTS_PITCH: 732`, `UTILITY: 402`, `MOSQUE: 307`) + cami ayrı ikilisi `campus_mosque_geom.bin`: `10,496` üçgen.
- **Kalkış noktası (`takeoffPad`):** `x=-16.979, y=3.315, z=-132.055`, `heading=180.0°`, kaynak `parking:w1342387203`, `maxSlopeDeg=1.77°`, `elevSpanM=2.334 m`, `corridorClear=true`, `insideMainCampus=true`.

---

## 3. Bina ve Yükseklik Doğruluğu Denetimi (`4,678` Bina)

### Ham OSM Etiketleri (`raw/campus_overpass.json`)
- Açık `height=*` etiketi: **`12` (`%0.26`)** — tamamı ana ve sağlık kampüsü **dışındaki** çevre binalarda.
- Yalnızca `building:levels=*` etiketi: **`37` (`%0.79`)** (toplam `levels` etiketi olan: `49`, hepsi `height` ile birlikte 12 veya tek başına 37).
- Ne `height` ne `building:levels` etiketi olan: **`4,629` (`%98.95`)**.
- Görünüm etiketleri: `roof:shape = 0`, `roof:colour = 0`, `building:colour = 0`.
- İç avlulu (delikli) ham OSM binası: `2` (`Yemekhane` `r18072762` built çıktısında `11` iç avlu içeriyor).

### Üretilen Sahnedeki Yükseklik Kaynakları (`campus_colliders.json`)

| Bölge | Bina | Adlı / Adsız | `tag` (`height=*`) | `levels_x3.8` | `override_levels_x3.8` | `courtyard_plinth` | `paired_faculty_wing` | `preset_default:*` | Tahmin / Ezilmiş Oranı |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Ana Kampüs** (`way 179376032`) | `96` | `42 / 54` | `0` | `1` | `1` | `20` | `20` | `54` | **`95 / 96` (`%98.96`)** |
| **Sağlık Kampüsü** (`way 684465707`) | `17` | `5 / 12` | `0` | `1` | `0` | `0` | `0` | `16` | **`16 / 17` (`%94.12`)** |
| **Çevre** | `4,565` | `85 / 4,480` | `12` | `26` | `0` | `0` | `0` | `4,527` | **`4,527 / 4,565` (`%99.17`)** |
| **TOPLAM** | **`4,678`** | `132 / 4,546` | **`12` (`%0.26`)** | **`28` (`%0.60`)** | **`1` (`%0.02`)** | **`20` (`%0.43`)** | **`20` (`%0.43`)** | **`4,597` (`%98.27`)** | **`4,638 / 4,678` (`%99.14`)** |

**Önemli bulgu — OSM `building:levels` ezilmesi:** Ana kampüste OSM'den gelen `10` `building:levels` kaydının **`9`'u** `pair_faculty_courtyard_wings()` (`scripts/build_rte_campus.py:706-778`) tarafından sabit `7.2 m` (`courtyard_plinth`) ve `15.2 m` (`paired_faculty_wing`) değerleriyle ezilmiştir:
- `M1` kanadı (`w1315895026`, OSM `levels=5 → 19.0 m`) ve `M2` kanadı (`w1316170946`, OSM `levels=5 → 19.0 m`) **`15.2 m`'ye kırpılmıştır**.
- Ana kampüste doğrudan OSM kat dönüşümünü koruyan tek yapı **`w1315895039` (`Güney Kapısı`, `levels=3 → 11.4 m`)** olmuştur.
- Sağlık kampüsünde `11` adsız bina **`SURROUNDING`** preset'ine (kırmızı konut çatısı) düşmüştür.

---

## 4. Öncelikli Yapılar Denetimi

| Öncelikli Yapı | OSM Durumu | Yükseklik Kaynağı | Tespit Edilen Eksik / Hata |
|---|---|---|---|
| **Teknoloji Fak. `T1–T4` & `TH`** | `T2` (`w1041524136`+`w1317068721`) ve `T4` (`w1041524137`+`w1317068724`) adlandırılmış. **`T1` ve `T3` bu kodlarla OSM'de YOK.** `TH` blokları OSM'de adlandırılmamış. | `7.2 m` plinth / `15.2 m` kanat (**tahmin/ezilmiş**; `T2`/`T4` OSM `levels=2` ezildi). | `w1041524152`+`w1317068723` ("Mekatronik Müh. Böl.") ve `w1041524138`+`w1317068722` (adsız) blokların gerçek `T1`/`T3` eşlemesi doğrulanmalı. Yakındaki adsız `w1041524139`, `w1041524151`, `w1085198661`, `r18043735*` bloklarının `TH` kimliği/çatı şekli belirsiz. |
| **Mühendislik Fak. `M1–M5`** | `5/5` ayak izi ve isim mevcut (`w1041524140..44` + kanatlar). | Tümü `7.2 / 15.2 m` (**tahmin/ezilmiş**; `M1`/`M2` `levels=5 → 19.0 m` kırpıldı). | Güneydeki 3 büyük adsız blok (`w1134215287`, `w1315895038`, `w1134215295`) `14.5 m` varsayılanla çiziliyor. |
| **Diğer Fakülteler / Akademik / Yurt** | `AEF (A1–A5)`, `İktisat (K1–K2)`, `İşletme (1–2)`, `Siyasal`, `Finansal` adlandırılmış. **`Rektörlük` ve `Merkez Kütüphane` bina olarak ADSIZ/EKSİK.** | `0/22` OSM yükseklik/kat etiketi; tümü `7.2 / 15.2 m` (**tahmin**). `Yemekhane` (`r18072762`) `11.4 m` hardcoded override. | Merkez omurgada `4` adsız `building=construction` (`w1134215292`, `w1315495923`, `w1315495924`, `w1315495925`) ve `3` adet `r18043735*` var. Batı yamaçtaki `10` yurt bloğu bina olarak adsız (`19.0 m` tahmin). |
| **Cami / Mescit** | **KRİTİK EKSİK:** Ana cami alanı `w1554439698` (`60.3, -219.3`) OSM'de `landuse=construction, construction=religous, name="Cami İnşaatı"`. | Ana kampüste üretilen tek `MOSQUE`: doğudaki **`Mescit` (`w1315495951`, `516.9 m²`, `8.5 m` tahmin)**. | `w1554439698` içinde `building=*` olmadığı için **Külliye Ana Camii sahnede hiç yok**. Çevre mahallede **`w361216012` ("Cem Evi", `1,611.7 m²`)** yanlışlıkla `MOSQUE` olarak sınıflanıp cami kubbesi/minaresi giydirilmiş (`14` toplam `MOSQUE` yapısı). |
| **Ana Girişler** | `Güney Kapısı (Aydınevler)` (`w1315895039`) ve `Öğrenci ve Misafir Girişi` (`w1134215291`). | `11.4 m` (`levels=3`) / `4.2 m` (**tahmin**). | Kuzey / Başıbüyük Kontrol Kapısı bina olarak yok (yalnızca İETT durağı POI'si var). |
| **Yollar** | `1,385` yol (`273` ana kampüs kesişimli: `176` footway, `49` service, `20` track, `15` cycleway, `7` path, `3` steps, `2` construction, `1` residential). | Genişlikler `ROAD_WIDTHS_M` tahmin tablosu. | Kampüs ring yolları tek tip `6.0 m` `service` şeridi. `camC.png`'de görüldüğü gibi bir `service` yolu `takeoffPad` (`parking:w1342387203`) üzerinden geçiyor; `camB.png`'de paralel `service` şeritleri yoğun kesikli çizgi üretiyor. |
| **Otoparklar & Meydanlar** | `38` otopark (`6` ana kampüs, `5` sağlık); `10` meydan (`4` ana kampüs, `1` sağlık). | Yüzeyler `terrain + ROAD_OFFSETS_M`. | `takeoffPad` içinde `elevSpanM=2.334 m`, `service` yoluyla üst üste binme mevcut. |
| **Spor Alanları** | `45` açık saha (`12` ana kampüs, `4` sağlık: futbol, basketbol, tenis, voleybol). | Düz yüzey ofseti. | Kapalı spor salonu (`preset=SPORTS`) = **`0`** (`w1433511873` `building=no` etiketli). |

---

## 5. Arazi, Görünüm, Çarpışma, Tekrarlanabilirlik ve Kırmızı Çizgi / Lisans Denetimi

### Bilinen Teknik Sınırlar (Kodda Doğrulandı)
- **Arazi DEM:** `AWS Terrain Tiles (Terrarium) z=14` (~9.5 m/px karo, ~30 m SRTM/EU-DEM kökenli) → `3.0 m` ızgaraya bilineer enterpolasyon. İstinat duvarı, merdiven ve bina teras kotlarını yakalamaz (ana kampüs blokları altında `1.9–9.6 m` taban kot farkı).
- **Görünüm:** Tüm cephe ve çatılar prosedürel renk/shader paletiyle çizilmektedir; gerçek fotoğraftan cephe/çatı atlası veya fotogrametri ağı yoktur. `camA.png`–`camE.png` görüntülerinde arka plandaki bazı avlulu bloklar kiremit rengi kırma çatı, `T` blokları gri konsol çatı ve güneş panelli olarak görünmektedir.
- **Çarpışma ↔ Görsel Uyumsuzlukları (`sim/sim_renderer.js:1856-1874`, `sim/sim_physics.js:818-842`):**
  1. `checkRtePointCollision` içinde `padM` yalnızca AABB ön kontrolünde kullanılır; 2B poligon testi (`pointInRing2dJs`) yalnızca uçak CG merkezini kontrol eder → `1.4 m` kanat açıklığında kanat ucu duvar içine ~`0.70 m` girebilir.
  2. Yükseklik kontrolü `y > b.roofY + padM` şeklindedir; `deckY` hesaba katılmadığı için **`83` binada `+1.33 m`'ye kadar** görsel çatı/parapet içine giriş mümkündür.
  3. `20` fakülte kanadının `+1.95 m` konsol saçakları, `14` cami kubbe/minaresi (`10,496` üçgen) ve `11,635` instanced çevre elemanı (ağaçlar, lambalar, araçlar, HVAC, güneş panelleri, kapı saçakları, bayrak direkleri) çarpışma geometrisinde **yoktur**.
- **Deterministik Tekrarlanabilirlik:** `sim/sim_session.js:15-16, 134-135, 147, 514, 521-522` satırlarında `rte_kulliyesi` sabit olarak **`recomputable: false`** (yalnızca playback) işaretlenmiştir. Harita verisinde sürüm/SHA-256 doğrulaması yoktur (F5 hedefi).
- **Sivil Dağıtım Paketi (`civil_dist.py`):** `expected_civil_payload_paths()` = **`25` dosya**, `has_maps=False` — `maps/rte_kulliyesi/` (`40.02 MB` işlenmiş) dağıtım arşivinde yoktur (F6 konusu).
- **Performans Yükü Gözlemi:** `simple` kipinde `volumetricFogActive=false`, `bloomActive=false`, `fxaaActive=false` olmasına rağmen `rte_kulliyesi` hâlâ `advanced` ile **birebir aynı `247` draw call ve `1,663,923` üçgeni** (Cam A) çizmektedir (F4 optimizasyon adayı).

### Kırmızı Çizgiler ve Lisans Denetimi
| Kontrol | Durum | Kanıt |
|---|---|---|
| Sürüm kilidi (`v2.0`) | **UYUMLU** | `git grep -n -E "\bv2\.[1-9]\b"` → `0` eşleşme |
| `plainFlightController/` dokunulmazlığı | **UYUMLU** | `git diff --stat -- plainFlightController` → boş (`0` değişiklik) |
| `sim_renderer.js` → `sim_physics.js` statik import yok | **UYUMLU** | Yalnızca satır 6'daki yorum satırı; statik import `0` |
| Çalışma anında sıfır dış ağ/CDN | **UYUMLU** | Playwright 1080p koşusunda `EXTERNAL_REQUESTS: 0` |
| Google Maps / Earth / Yandex kullanımı | **UYUMLU** | Yapılandırmada ve scriptlerde yok |
| **Esri World Imagery çevrimdışı önbellek lisansı** | **BLOKER / RİSK** | `scripts/rte_kulliyesi_config.json:27-39` ve `scripts/fetch_rte_kulliyesi.py`, açık çevrimdışı önbellekleme/dağıtım lisansı doğrulanmamış **Esri World Imagery** karolarını (`ground_ortho.jpg`, `ground_ortho_core.jpg`, `raw/ortho/` `474` dosya / `6.64 MB`) saklamaktadır. |
| **Arayüzde OSM atfı** | **EKSİK** | `sim/*.js`, `sim_server.py`, `imu_web.py` içinde `OpenStreetMap` / `ODbL` / `© Open` eşleşmesi: **`0`** |
| **`maps/rte_kulliyesi/SOURCES.md`** | **EKSİK** | Dosya mevcut değil (`False`) |

---

## 6. Ölçülen 1080p Performans, Ekran Görüntüleri ve Test Sonuçları

### RTX 5080 Laptop GPU (D3D11, Chromium `1920×1080`, GL canvas `1918×1078`)
> Not: `60.00` ortalama FPS tarayıcı VSync tavanına (`16.67 ms`) takılıdır; gerçek GPU üst tavanı ölçülmedi. `getRendererMetrics()` şu an `glErrorCount` alanı döndürmediği için script tarafında `glErrors: null` raporlanmıştır.

| Kip | Kamera (`noon`) | Örnek | Ort. FPS | p50 FPS | Ort. ms | p95 ms | Max gap ms | Draw Calls | Üçgen | Görünür Chunk |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `advanced` | A (genel) | `180` kare (`3.0 s`) | **`60.00`** | `59.88` | `16.67` | `16.7` | `16.8` | `247` | `1,663,923` | `127` |
| `advanced` | B (bloklar) | `180` kare (`3.0 s`) | **`60.00`** | `59.88` | `16.67` | `16.8` | `16.8` | `192` | `1,345,026` | `90` |
| `simple` | A (genel) | `180` kare (`3.0 s`) | **`60.00`** | `59.88` | `16.67` | `16.7` | `16.8` | `247` | `1,663,923` | `127` |
| `simple` | B (bloklar) | `180` kare (`3.0 s`) | **`60.00`** | `59.88` | `16.67` | `16.8` | `16.8` | `192` | `1,345,026` | `90` |

- **Zayıf iGPU (`simple` ≥ 30 FPS):** **ölçülmedi** (cihaz mevcut değil).
- **Kabul kriteri (1080p `advanced` ≥ 60 FPS, RTX sınıfı):** RTX 5080'de VSync tavanında **`60.00` FPS** (`p95 ≤ 16.8 ms`, `maxGap = 16.8 ms`, `0` hata, `0` dış ağ isteği).
- **Yatay RMSE ≤ 1 m / bina yüksekliği hatası ≤ 1 m:** **ölçülmedi** (F1 ground truth referans dosyası henüz yok; mevcut yüksekliklerin `%99.14`'ü tahmin/ezilmiş).

### F0 Ekran Görüntüleri (`1920×1080`, `advanced`, 0 hata, 0 dış istek)
Kayıt dizini: `C:\Users\yunus\.gemini\antigravity-cli\brain\1e8df61c-b828-44fa-a5ca-e7af38693e3b\rte_f0_audit\`
- `camA.png` (`noon`, `2,671,692` B, `247` draw call, `1,663,923` üçgen, `127` chunk)
- `camB.png` (`noon`, `2,029,513` B, `192` draw call, `1,345,026` üçgen, `90` chunk)
- `camC.png` (`noon`, `1,442,196` B, `174` draw call, `1,170,509` üçgen, `89` chunk — `service` yolunun kalkış alanını kestiği açıkça görülüyor)
- `camD.png` (`dusk`, `2,017,792` B, `166` draw call, `1,208,856` üçgen, `84` chunk)
- `camE.png` (`golden`, `1,234,501` B, `186` draw call, `1,308,196` üçgen, `86` chunk)

### Regresyon Test Sonuçları
| Test Paketi | Sonuç | Süre |
|---|---|---:|
| `node --test --test-isolation=none sim\*.test.mjs` | **`252 / 252` PASS** | `21.88 s` |
| `node tests\test_physics_e2e.mjs` | **`62 / 62` PASS** | `0.58 s` |
| `node tests\test_scenarios_e2e.mjs` | **`11 / 11` PASS** | `0.50 s` |
| `test_civil_entrypoint_and_dist.py` | **`7 / 7` OK** | `6.67 s` |
| `test_server_api.py` | **`20 / 20` OK** | `3.92 s` |
| `test_field_launcher.py` | **`7 / 7` OK** | `0.05 s` |
| `test_e2e_fixture_isolation.py` | **`3 / 3` OK** | `3.34 s` |
| `test_rc_freshness.py` | **`6 / 6` OK** | `0.64 s` |
| `test_v11_lan_and_ukb.py` | **`11 / 11` OK** | `1.07 s` |

---

## 7. Kullanıcıdan Gereken Veri, İzinler ve F1 Öncesi Onay Kalemleri

### A. Gerçek "Dijital İkiz" İçin Gereken Veriler ve İzinler
1. **Öncelik 1 (en yüksek doğruluk):**
   - Üniversite rektörlüğü / güvenlikten **yazılı çekim izni** ve gerekiyorsa **SHGM uçuş izni** (İHA/drone için).
   - Bindirmeli (%70–80) drone ve/veya yer cephe fotoğrafları (OpenDroneMap için; ham fotoğraflar repoya girmeyecek, yüz/plaka bulanıklaştırılacak).
   - En az **15 yer kontrol noktası (GCP)** (bina köşesi, yol kesişimi; RTK/ölçüm veya resmî plan koordinatı).
2. **Öncelik 2 (resmî kaynak):**
   - Marmara Üniversitesi Yapı İşleri ve Teknik Daire Başkanlığından izinli **vaziyet planı** (`DWG`/`DXF`/`PDF`) ve mimari kat/yükseklik kesitleri.
   - Resmî blok kod haritası: `T1–T4`, `TH` blokları, merkezdeki 4 `construction` ve 3 `r18043735*` bloğu, `Rektörlük` / `Merkez Kütüphane`, `Külliye Ana Camii` güncel durumu (`w1554439698`), güney/kuzey kapıları, kapalı spor salonu.
3. **Öncelik 1 veya 2 yoksa:**
   - Çıktı **"coğrafi referanslı kampüs modeli"** olarak kalacaktır. F1 için yine de bağımsız olarak ölçülmüş/belgelenmiş **15 kontrol noktası** ve **10 bina yüksekliği** gerekir (modelin kendi verisinden türetilemez).

### B. F1 Öncesi Kullanıcı Kararı ve Onay Gerektiren Konular
1. **Commit ayrımı:** Çalışma ağacında önceden mevcut `11` değiştirilmiş dosya (`v3–v7`) var. Bunlar ayrı bir commit mi yapılsın, yoksa F0 belgesi tek başına mı commit edilsin?
2. **Esri World Imagery lisansı:** `scripts/rte_kulliyesi_config.json` içindeki Esri çevrimdışı ortofoto önbelleği F2'de kaldırılıp açık lisanslı/prosedürel zemine mi geçilsin, yoksa açık lisanslı/izinli bir ortofoto sağlanacak mı?
3. **F1 onayı:** Bu denetim onaylandığında **F1 – Ground truth** (referans şeması + hata raporu üreten test + `SOURCES.md` + arayüz OSM atfı) fazına geçilecektir. Onay gelmeden F1–F6 başlatılmayacaktır.
