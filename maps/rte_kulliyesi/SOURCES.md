# RTE Külliyesi — Veri Kaynakları ve Lisans Envanteri (`v2.0`)

> Bu belge `maps/rte_kulliyesi/` altındaki tüm verilerin kaynağını, lisansını, atıf gereksinimini ve uyumluluk durumunu kaydeder.  
> **Ağ kuralı:** Tüm dış ağ erişimi yalnızca tek seferlik veri hazırlama scriptlerindedir (`scripts/fetch_rte_kulliyesi.py`); simülatör çalışma anında sıfır dış ağ/CDN isteği yapar.

| Veri Kaynağı | Erişim (Yalnızca Hazırlık) | Lisans | Atıf Gereksinimi | Yerel Çıktı Dosyaları | Durum |
|---|---|---|---|---|---|
| **OpenStreetMap (Nominatim & Overpass API)** | `nominatim.openstreetmap.org`, `overpass-api.de` (yedek: `overpass.kumi.systems`, `overpass.openstreetmap.ru`) | **ODbL 1.0** (Open Database License) | `© OpenStreetMap contributors` — simülatör arayüzünde `#simMapAttribution` üzerinde görünür (`rte_kulliyesi` seçiliyken). | `raw/campus_boundary.json`, `raw/campus_overpass.json`, `campus_osm.json`, `splatmap.png` | **UYUMLU** |
| **AWS Terrain Tiles (Mapzen/Tilezen Terrarium DEM, z=14)** | `s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png` | Açık veri / kamu malı ve CC-BY üst kaynak karması (SRTM, EU-DEM, GMTED, ALOS — Tilezen atıf belgesine göre) | `AWS Terrain Tiles` (`#simMapAttribution` içinde gösterilir). | `heightmap.raw`, `heightmap_16bit.png`, `meta.json` | **UYUMLU** *(Sınır: ~9.5 m/px karo, ~30 m gerçek çözünürlük; 3.0 m ızgaraya bilineer enterpolasyon gerçek detay eklemez)* |
| **Esri World Imagery (z=16 & z=18)** | `server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}` | **Ticari / Kısıtlı** (Esri Master License Agreement; açık çevrimdışı önbellekleme ve yeniden dağıtım lisansı doğrulanmamış) | Esri / kaynak sağlayıcı atfı (çevrimdışı dağıtım izinli değil). | `ground_ortho.jpg`, `ground_ortho_core.jpg`, `raw/ortho/` (`474` karo, `6.64 MB`) | **LİSANS BLOKERİ — F2'DE AÇIK LİSANSLI/İZİNLİ KAYNAKLA DEĞİŞTİRİLECEK VEYA KAPATILACAK** |
| **Prosedürel Geometri, Doku ve Yerleşim** | Proje içi script/kod (`scripts/build_rte_campus.py`, `scripts/build_rte_details.py`, `sim/sim_renderer.js`) | Proje içi (`v2.0`) | Verisi olmayan tüm yükseklik, cephe ve çatı değerleri `"tahmin"` olarak işaretlenir. | `campus_geometry.bin`, `campus_geometry_manifest.json`, `campus_colliders.json`, `campus_landmarks.json`, `campus_instances.bin`, `campus_instances_manifest.json`, `campus_mosque_geom.bin`, `campus_mosque_manifest.json` | **UYUMLU** |
| **Yasaklı Kaynaklar (Google Maps / Google Earth / Yandex)** | Kullanılmıyor | — | — | `0` dosya | **UYUMLU (0 kullanım)** |

## Öncelik 1 ve Öncelik 2 Veri Durumu
- **Öncelik 1 (izinli drone/yer fotoğrafları + OpenDroneMap + yer kontrol noktaları / GCP):** Henüz mevcut değil (`none_yet`). İzin belgesi ve tarih sağlandığında buraya eklenecek; ham fotoğraflar repoya eklenmeyecek, yüz/plaka bulanıklaştırılacak.
- **Öncelik 2 (üniversiteden izinli vaziyet planı / mimari çizimler):** Henüz mevcut değil (`none_yet`). Resmî belge sağlandığında kaynak kodu, izin tarihi ve kapsamı buraya kaydedilecek.
- **Adlandırma notu:** Öncelik 1 veya 2 verileri eklenmeden bu harita **"dijital ikiz" değil**, **"coğrafi referanslı kampüs modeli"** olarak adlandırılır.

## F1 Ground Truth Referans Dosyası
- `maps/rte_kulliyesi/ground_truth.json`: `16` kontrol noktası (`10` bina köşesi + `6` yol kesişimi) ve `12` öncelikli bina yüksekliği hedefi.
- Tüm referans ölçümleri şu an `pending_measurement` durumundadır; model çıktısından (`campus_osm.json`, `campus_colliders.json`, `heightmap.raw`) değer türetilmesi `scripts/eval_rte_ground_truth.py` tarafından reddedilir.
