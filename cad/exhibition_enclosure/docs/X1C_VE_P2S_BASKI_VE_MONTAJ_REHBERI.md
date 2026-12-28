# SuperNova Sergi Kasası — X1 Carbon & P2S Hızlı Baskı ve Montaj Rehberi (PLA)

Bu kasa, **uçmayan / motorsuz / servosuz statik sergi** amacıyla `604 × 468 mm` ölçekli çift pervaneli V-kuyruk İHA görünümünde tasarlanmıştır. Tüm açık lehim uçları ve kablolar **kısa devre korumalı dielektrik bölmeler** içinde tutulur.

Donanım (`firmware_wifi/README.md` ile doğrulandı): **ESP32-S3-DevKitC-1 N16R8** (28 mm çift USB-C uçuş kontrolcüsü), **ESP32-WROOM-32D** (Wi-Fi UART rölesi, SoftAP `SuperNova-FC`), **MPU6050** (I2C), **RadioLink R8EF SBUS alıcı**, **5.17 V BEC + XT60 + 3S/4S LiPo (135×38×28 mm'ye kadar)**, **WS2812 LED (GPIO48)**.

---

## 1. Filament Türü ve İhtiyaç Listesi

- **Filament Türü:** **1.75 mm PLA** — sergide katman çizgilerini ve parmak izini en iyi gizlediği için **Matte PLA** (ör. *Bambu PLA Matte*) önerilir; ekonomik alternatif olarak **PLA Basic** kullanılabilir.
- **Toplam Tüketim:** **~803 g (X1 Carbon)** / **~800 g (P2S)** (~269 m)
  - **Tek renk basarsanız:** **1 adet 1 kg makara** tüm uçağı ve standı rahatça çıkarır *(~200 g artar)*.
  - **Çift renk (sergi önerisi) basarsanız:**
    - **Renk A — Mat Beyaz / Açık Gri PLA** (Plaka 1–2, gövde + aviyonik tepsisi): **352 g** → **1× 1 kg makara** *(~648 g artar)*
    - **Renk B — Mat Siyah / Koyu Lacivert PLA** (Plaka 3–6, kanat, V-kuyruk, kanopi, stand, pervaneler): **451 g** → **1× 1 kg makara** *(~549 g artar)*
- **Ek Donanım:**
  - **12 adet Ø6 × 3 mm** neodyum mıknatıs (ön batarya kapağı: 4 adet, arka aviyonik kanopisi: 8 adet — katı `Ø10.8 mm` iç yuvalara gömülü)
  - Hızlı yapıştırıcı (CA / Japon yapıştırıcı — spar, V-kuyruk, burun sensör podu ve stand pilonu için)
  - İsteğe bağlı: 3M Kapton bant / ısı büzülmeli makaron / 2–3 mm cırt kelepçe (`13_Avionics_Insulated_Tray` alt kanallarına gömülür)

---

## 2. Kesin Plaka Bazlı Süre ve Filament Tablosu

> Doğrudan dilimlenmiş nihai `.gcode.3mf` dosyalarından (`Metadata/slice_info.config`) okunan gerçek değerlerdir (`0.24 mm`, 2 duvar, `%10–15 lightning` dolgu, `tree_slim` yalnızca Plate 2 & 6, `140–190 mm/s` dış duvar, `21 mm³/s`).

| Plaka | Parçalar | Renk | Destek | X1 Carbon Süre | X1 Carbon PLA | P2S Süre | P2S PLA |
|---|---|---|---|---:|---:|---:|---:|
| **Plate 1** | `01_Fuselage_Front`, `13_Avionics_Insulated_Tray` | Renk A | Yok | 4 sa 05 dk | 164.8 g (55.2 m) | 4 sa 01 dk | 164.4 g (55.1 m) |
| **Plate 2** | `02_Fuselage_Rear` | Renk A | Slim Tree | 6 sa 12 dk | 187.4 g (62.8 m) | 6 sa 10 dk | 187.1 g (62.7 m) |
| **Plate 3** | `05/06_Wing`, `07/08_VTail` *(dikey, kök Z=0)* | Renk B | Yok | 3 sa 42 dk | 150.6 g (50.5 m) | 3 sa 43 dk | 150.3 g (50.4 m) |
| **Plate 4** | `04_Canopy_Rear`, `03_Hatch_Front`, `09/10_Nacelle` *(dikey)*, `17_Nose_Pod` | Renk B | Yok | 4 sa 46 dk | 112.8 g (37.8 m) | 4 sa 43 dk | 112.3 g (37.6 m) |
| **Plate 5** | `15_Display_Stand_Base` *(isteğe bağlı `Z=16.0 mm` / katman 67 renk değişimi)* | Renk B | Yok | 1 sa 55 dk | 88.0 g (29.5 m) | 1 sa 53 dk | 87.4 g (29.3 m) |
| **Plate 6** | `16_Display_Stand_Pylon`, `14_Joiner_Spars`, `11/12_Propeller` | Renk B | Slim Tree | 3 sa 23 dk | 99.2 g (33.3 m) | 3 sa 23 dk | 98.8 g (33.1 m) |
| **Ara Toplam — Renk A (Plaka 1–2)** | Gövde + tepsi | Beyaz | — | **10 sa 18 dk** | **352.1 g** | **10 sa 11 dk** | **351.5 g** |
| **Ara Toplam — Renk B (Plaka 3–6)** | Kanat, kuyruk, kanopi, stand, pervane | Siyah/Lacivert | — | **13 sa 48 dk** | **450.6 g** | **13 sa 43 dk** | **448.9 g** |
| **GENEL TOPLAM (6 Plaka)** | **17 Parça Tam Set** | **PLA** | — | **24 sa 07 dk** | **802.7 g (269.1 m)** | **23 sa 54 dk** | **800.4 g (268.3 m)** |

*İlk ağır `0.12 mm` taslağa (`103 sa 42 dk` / `1.424 g`) göre baskı süresi **~4.3× kısaltıldı**, filament tüketimi **%44 azaltıldı**.*

---

## 3. Yazıcıya Özel Baskı Kontrol Listesi

| Konu | Bambu Lab X1 Carbon (`BL-P001`) | Bambu Lab P2S (`N7`) |
|---|---|---|
| Hazne / kapak | PLA için **üst camı aralayın/kaldırın**, ön kapıyı hafif açık tutun (heat-creep önlemi). | Kapalı kapak uygundur; Adaptive Airflow soğuk hava girişini otomatik çalıştırır. |
| Aux fan | Profilde `%30` (büyük gövde/kanat kenar kalkmasını önler). | Profilde `%35` (dengeli soğutma). |
| Tabla | **Textured PEI Plate**, `55 °C` (temiz IPA ile silinmiş). | **Textured PEI Plate**, `55 °C` (temiz IPA ile silinmiş). |
| Nozul / akış | `220 °C` ilk katman / `215 °C` diğer, max `18 mm³/s`. | `220 °C` ilk katman / `215 °C` diğer, max `18 mm³/s`. |
| Yasak bölge | Tüm plakalar `[0..18, 0..28] mm` ön-sol LiDAR/temizlik bölgesinden uzaktır. | 256×256×256 mm içinde tam güvenlik payıyla yerleşiktir. |
| İsteğe bağlı çift renk stand | `Plate 5` üzerinde `Z = 16.0 mm` (katman `#67`, `0.24 mm`) noktasında duraklatıp **Beyaz PLA** ile `SUPERNOVA` yazısını öne çıkarabilirsiniz. | Aynı (`Z = 16.0 mm`, katman `#67`). |

- **Destek sökme:** Sadece `Plate 2`, `Plate 4` ve `Plate 6` içinde tabla temaslı *tree support* vardır (`support_top_z_distance: 0.20 mm`). Parçalar soğuduktan sonra ince uçlu penseyle döndürerek çıkarın.
- **Kanat ve V-kuyruk yönü:** `05/06_Wing` (`2,141 mm²` kök tabanı) ve `07/08_VTail` (`439 mm²` kök tabanı) **düz kökleri `Z=0` tabanında dikey** yerleşiktir (`8 mm` brim, desteksiz `%12 lightning` dolgu).

---

## 4. Kısa Devre Korumalı İç Montaj ve Kablolama

### Fiziksel yalıtım yapısı
- **Ön LiPo Bölmesi (`140 mm` net düz uzunluk):** `135×38×28 mm`'ye kadar 3S/4S 2200 mAh LiPo ve yalıtılmış **JST-XH balans cebi** içerir. `4.0 mm` katı ateş duvarının solundaki kapalı `Z=12..44 mm` **XT60 geçişinden** arka orta bölmeye geçer.
- **Orta Bölünmüş Bölme:** Sol cep **5.17 V BEC + XT60** (`3.0 mm` dielektrik stand-off kaburgalar üzerinde), sağ cep **ESP32-WROOM-32D** (`4.0 mm` lehim pin hendekli raylar üzerinde). İkisi arasında `3.2 mm` katı PLA duvar ve üstü kapalı (`Z=40..51.5 mm`) `5V/GND` kablo tüneli vardır.
- **Arka Ana Aviyonik Bölmesi (`13_Avionics_Insulated_Tray`):** `90×70 mm` bakır plaket için `2.4 mm` katı PLA taban + `4.0 mm` alt lehim pin hava boşluğu + alt yüzü düz cırt kelepçe kanalları.
- **IP2X Güvenlik:** Tüm soğutma yarıkları `≤2.4 mm`, üst `WS2812` görüş aralığı üçlü **`2.2 × 12 mm`** dar yarıktır (dışarıdan parmak, ataç veya vida canlı pinlere düşemez).

### Kablo bağlantıları (`firmware_wifi/README.md`)
| Hat | ESP32-S3-DevKitC-1 N16R8 | ESP32-WROOM-32D |
|---|---|---|
| UART TX → RX | `GPIO39` (TX1) | `GPIO16` (RX2) |
| UART RX ← TX | `GPIO21` (RX1) | `GPIO17` (TX2) |
| Besleme | `5V` + `GND` (BEC `5.17 V`) | `5V` + `GND` (ortak) |
| UART Ayarı | `500000 baud`, `8N1`, çapraz TX↔RX + ortak GND | |
| MPU6050 I2C | `SDA = GPIO9`, `SCL = GPIO10`, `3V3` + `GND` | – |
| R8EF SBUS | `SBUS → GPIO18`, `5V` + `GND` | – |
| WS2812 LED | `GPIO48` (kart üstü) | – |

- **Antenler:** `ESP32-WROOM-32D` tamamen dielektrik PLA kapak altındadır; `R8EF` koaksiyel antenleri arka bölmeden kuyruk içi `tail_hollow` odasına geçip kuyruk konisindeki **iki `Ø3.3 mm` 90°-V çıkış borusundan** dışarı alınır.
- **USB-C Servis Erişimi:** Üst kanopi manyetik olarak açılır (`8× Ø6×3 mm` mıknatıs); çift USB-C portu `Y=0..30 mm` açık servis kanalına bakar (dışarıda açık IP2X deliği yoktur). **USB takarken LiPo'yu çıkarın.**

### Mekanik montaj sırası
1. `01_Fuselage_Front` + `02_Fuselage_Rear` parçalarını `14_Structural_Joiner_Spars` içindeki 4 pimle birleştirin (önce kuru deneyin).
2. `12× Ø6×3 mm` mıknatısları kutuplarına dikkat ederek kapak ve gövde yuvalarına CA ile yapıştırın.
3. Kanatları (`05/06_Wing`) ana spar ve dönme önleyici pimlerle; `07/08_VTail` kuyrukları `33.5 mm` V-kuyruk sparlarıyla `45°` yuvalara oturtun.
4. `09/10_Motor_Nacelle` ve açılı `11/12_Propeller` parçalarını kanat hücum kenarlarına, `17_Nose_Sensor_Pod` parçasını burun yuvasına takın.
5. `16_Display_Stand_Pylon` parçasını `15_Display_Stand_Base` yuvasına kilitleyin (CA ile sabitlenir), uçağı düz beşiğe (`0.0°` eğim) oturtun.

---

## 5. Kapatmadan Önce Hızlı Güvenlik Kontrolü
- [ ] Multimetre süreklilik modunda (pil sökük): `5V`–`GND` arası **kısa devre (bip) yok**.
- [ ] `MPU6050` düz yatay konumda (`±0.5°`), `TX↔RX` çaprazlama ve ortak `GND` doğrulandı.
- [ ] İlk güç vermede kanopi açık 30 saniye ısı/koku kontrolü yapıldı; `SuperNova-FC` Wi-Fi ağı görünüyor.
- [ ] **Sergi modunda pervane dekoratiftir (motor ve servo takılı değildir).**
