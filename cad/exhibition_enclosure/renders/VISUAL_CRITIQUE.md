# SuperNova Exhibition UAV Enclosure — Visual & Printability Critique

> **Scope / Kapsam:** 5 render (`renders/01_*.png` – `05_*.png`) ve `cad_manifest.json` üzerinden sergi ziyaretçisi deneyimi ("wow" faktörü), görsel/geometrik anomaliler ve Bambu Lab X1C / P2S PLA baskı kalitesi değerlendirmesi.  
> **Not:** Bu belge yalnızca gözlemsel eleştiri içerir; `build_enclosure.py`, STL veya PNG dosyalarında değişiklik yapılmamıştır.

---

## 1. Genel Sergi Değerlendirmesi / Executive Summary

- **Güçlü Yönler:** Genel siluet (ok açılı kanat + yukarı kıvrık winglet/sharklet, V-kuyruk, burun/ön kanat bağlantılı ikiz motor naselleri ve stand üzerinde dengeli duruş) modern bir araştırma/taktik İHA kimliği taşıyor. Manifestte **tüm 17 parça `watertight: true` ve `fits_256_bed: true`**.
- **Kritik Eksikler:** Mevcut hâliyle model "müze/sergi vitrini" yerine "kaba prototip" izlenimi veriyor. Başlıca nedenler: (1) **`05_top_planform.png` tamamen bozuk/karanlık**, (2) **`LiPo_Battery_Pack` için `483.84 mm³` gerçek çarpışma/örtüşme** (X-ray'de açıkça görülüyor), (3) **gövde–kuyruk / gövde–kanat / kanopi birleşimlerinde sert basamak ve düşük poligonlu (faceted) yüzeyler**, (4) **koyu lacivert/siyah parçalarda detay kaybı ve stand yazısının neredeyse görünmez olması**.

| Render | Boyut | Durum | Öne Çıkan Bulgu |
|---|---:|---|---|
| `01_hero_assembled_stand.png` | 805 KB | OK | Genel siluet iyi; burun bölgesi ezik/pürüzlü, `17_Nose_Sensor_Pod` oyuncak gibi parlak mavi ve gövdeye kaba monte edilmiş, stand yazısı okunmuyor. |
| `02_rear_three_quarter.png` | 721 KB | OK | V-kuyruk köklerinde fillet yok, kanat kökü beyaz–lacivert geçişinde basamak/çıkıntı var, kuyruk üstü ızgara/louver pürüzlü. |
| `03_internal_electronics_fit.png` | 388 KB | UYARI | Kanat içlerinde koyu üçgen/chevron klip/Z-fighting artefaktları var; başlık "Hatches Open" diyor ama kapaklar şeffaf/kapalı gösterilmiş. |
| `04_xray_side_clearance.png` | 218 KB | UYARI | `LiPo_Battery_Pack` ön-alt köşede gri blokla çakışıyor (`483.84 mm³`); arka kanopi iç tavanında 4 adet sivri koyu louver artığı/dişi sarkıyor. |
| `05_top_planform.png` | **11 KB** | **BOZUK (P0)** | Tüm kadraj düz koyu lacivert (kamera mesh içinde/clipping); başlık metni bile zor okunuyor. Üst simetri doğrulanamıyor. |

---

## 2. Önceliklendirilmiş Düzeltme Listesi (P0 / P1 / P2)

### P0 — Bloklayıcı / Kritik Görsel ve Geometrik Hatalar

1. **`05_top_planform.png` Render Hatası (Kamera / Near-Clip):**
   - Dosya yalnızca `11,130 B` ve tamamen koyu lacivert tek bir yüzey gösteriyor. Kamera büyük olasılıkla üstten bakarken koyu kanat/gövde mesh'inin içine girmiş veya ortografik/perspektif clip düzlemine takılmış.
   - **Düzeltme:** Üstten planform kamerasını açık arka planlı ve tüm `604 × 448 mm` zarfı görecek yüksekliğe çekin; başlık rengi koyu arka planla çakışmayacak şekilde aydınlık zemine otursun. Bu görsel olmadan kanat ok açısı, nasel paralelliği ve V-kuyruk simetrisi onaylanamaz.

2. **`LiPo_Battery_Pack` Çarpışması (`483.84 mm³` — `01_Fuselage_Front` / `17_Nose_Sensor_Pod`):**
   - `cad_manifest.json` içinde diğer tüm bileşenler `0.0 mm³` iken yalnızca `"LiPo_Battery_Pack": 483.84`.
   - `04_xray_side_clearance.png` ön-alt köşede mavi LiPo kutusunun içine giren küçük gri bir dikdörtgen blok (muhtemelen burun sensör bağlantı bossu / iç durdurucu sekme) açıkça görülüyor.
   - **Düzeltme:** LiPo yuvasını 3–5 mm geriye kaydırın veya iç burun durdurucu/sensör flanşını batarya zarfının dışına alın; hedef `0.0 mm³`.

3. **Kanat İçi Koyu Üçgen Artefaktları (`05_Wing_Left`, `06_Wing_Right`):**
   - `03_internal_electronics_fit.png` içinde her iki kanadın nasel arkasında koyu üçgen/chevron lekeler ve hücum kenarından dışarı fırlayan ikiz koyu pimler görünüyor (olası Z-fighting, ters normal veya içten taşan spar/montaj parçası).
   - **Düzeltme:** Kanat kök/nasel birleşimindeki iç boşaltmaları ve spar/pim derinliğini temizleyin.

4. **Arka Kanopi İç Tavanında Sivri Louver Artıkları (`04_Canopy_Rear_Avionics`):**
   - `04_xray_side_clearance.png` arka eğimde tavanın içinden aşağı sarkan 4 adet koyu üçgen/elmas biçimli "diş" görünüyor (boolean kesici artığı). Hem görsel hem PLA baskıda sarkma/ipliklenme riski.
   - **Düzeltme:** Louver kesicilerini kanopi et kalınlığından temiz şekilde çıkarın veya içeriye düz pahlı geçiş verin.

---

### P1 — Sergi Kalitesi ("Wow" Faktörü) ve Belirgin Birleşim Hataları

5. **Burun Bölgesi ve `17_Nose_Sensor_Pod` Entegrasyonu:**
   - `01_hero_assembled_stand.png`: Beyaz burun yüzeyi küt, büzüşmüş ve düşük poligonlu (faceted); etrafında koyu çentikler/gölgeler var. Parlak camgöbeği (cyan) sensör podu gerçekçi bir elektro-optik/pitot modülünden çok oyuncak eki gibi duruyor.
   - **Düzeltme:** Burun ucunu daha akıcı bir loft + temiz dairesel yuvayla yuvarlatın; podun tabanına oturma yakası (collar/bezel) ekleyin. Sergi baskısında podu **mat siyah/antrasit veya metalik gri** (isteğe bağlı parlak lens halkalı) planlayın.

6. **Ön Kapak (`03_Hatch_Front_Battery`) ↔ Arka Kanopi (`04_Canopy_Rear_Avionics`) Geçişi:**
   - `01_hero_assembled_stand.png` ve `04_xray_side_clearance.png`: Ön kapak köşelerinde gövdeye sürten/dışa taşan koyu kulakçıklar var; kapak ile arka kanopi arasında keskin beyaz bir şerit ve aniden yükselen kambur ("kaplumbağa kabuğu / tabut kapağı") siluet oluşuyor.
   - **Düzeltme:** Kanopi ön eğimini daha yatık ve aerodinamik yapın; kapak çevresindeki etek/kilit çıkıntılarını gövde dış hattına sıfır (flush) oturtun ve iki kapak arasına ince bir ön cam/fairing geçişi ekleyin.

7. **V-Kuyruk Kök Birleşimi (`07_VTail_Left`, `08_VTail_Right` ↔ `02_Fuselage_Rear`):**
   - `02_rear_three_quarter.png`: İnce, düz koyu levhalar yuvarlak beyaz gövdeye **hiçbir fillet/fairing olmadan** saplanmış gibi duruyor. Ön plandaki sağ V-kuyruğun alt köşesi gövde yanını kesen üçgen bir levha olarak göze batıyor.
   - **Düzeltme:** Gövde–kuyruk köküne 3–5 mm yarıçaplı küçük bir aerodinamik kök fairing/fillet ekleyin; arka ucun gövde siluetiyle hizalanmasını temizleyin.

8. **Kanat Kökü / Firar Kenarı Beyaz–Lacivert Basamağı (`02_Fuselage_Rear` ↔ `05/06_Wing`):**
   - `02_rear_three_quarter.png`: Gövdeye bütünleşik beyaz kanat kökü uzantısı ile koyu lacivert kanat paneli düz bir hat boyunca birleşiyor ve firar kenarında beyaz stub arkaya taşıp belirgin bir basamak oluşturuyor.
   - **Düzeltme:** İki parçanın firar kenarı profilini birebir eşitleyin veya birleşim hattını kasıtlı ve temiz bir panel çizgisine dönüştürün.

9. **Stand Tabanı Yazısı ve Kontrast (`15_Display_Stand_Base`, `16_Display_Stand_Pylon`):**
   - Hem `01` hem `02` renderlarında koyu lacivert/siyah taban üzerindeki **"SUPERNOVA"** kabartma yazısı neredeyse tamamen görünmez. Sergi ışıklarında düz siyah kütle gibi okunacaktır.
   - **Düzeltme:** Yazıyı 0.6–0.8 mm kabartıp **AMS çok renkli filament geçişiyle** beyaz/gümüş/turkuaz basın; pilonun gövde altındaki beşik kollarını (cradle) biraz daha ince ve zarif biçimlendirin.

10. **Gövde Mesh Çözünürlüğü ve Koyu Lacivert Gölgelenme:**
    - `cad_manifest.json`: `01_Fuselage_Front` 8.904, `02_Fuselage_Rear` 9.744 üçgen — özellikle burun ve kanat kökü kavislere yakın bakıldığında yüzeyde fasetlenme (poligon izleri) belli oluyor. Koyu lacivert rengin kendisi de kanat/kanopi/V-kuyruk eğimlerini düzleştiriyor.
    - **Düzeltme:** Export tessellation/loft çözünürlüğünü artırın (gövde parçaları için hedef 30k–60k üçgen); sergi baskısında saf siyah yerine **Matte Navy / Charcoal veya Gunmetal** kullanmak yüzey hatlarını daha iyi ortaya çıkarır.

---

### P2 — İnce Detay ve Sunum Cilası

11. **Pervane Açısı (`11_Propeller_CW`, `12_Propeller_CCW`):**
    - `01_hero_assembled_stand.png`: Pervaneler tam dikey (12/6 yönünde) kilitlenmiş. Statik sergide 25–35° asimetrik açıyla konumlandırmak çok daha dinamik görünür ve alt palın stand tabanına görsel yakınlığını rahatlatır.
12. **Yan ve Arka Havalandırma Izgaraları (Louvers):**
    - `01`'deki 5 dikey yan yarık ve `02`'deki arka beyaz tailcone üzerindeki "waffle" ızgaralar kaba boolean çökmesi gibi görünüyor. Daha keskin kenarlı, derinliği ve açısı tutarlı NACA/louver kanalları sergi kalitesini ciddi artırır.
13. **Gövde Orta Ek Yeri (`01_Fuselage_Front` ↔ `02_Fuselage_Rear`):**
    - Kanat hücum kenarı önündeki dikey halka ek yeri açıkça görülüyor; buraya 0.5 mm V-groove panel çizgisi veya ince bir renk şeridi (decal/AMS stripe) ekleyerek ek yerini tasarım detayına dönüştürün.
14. **Hafif Burun Yukarı Sergi Açısı (Opsiyonel):**
    - Düz (0°) duruş teknik kontrol için iyi, ancak sergide **3–5° burun yukarı** pitch daha etkileyici bir "uçuşta" hissi verir.

---

## 3. Bambu Lab X1C / P2S (PLA, 256×256×256 mm) Baskı Kalitesi Değerlendirmesi

| Parça Grubu | Print Boyutu (mm) | Risk / Görsel Baskı Etkisi | Öneri |
|---|---|---|---|
| `01_Fuselage_Front`, `02_Fuselage_Rear` | `218×120×64`, `234×152×62` | Üst kubbe ve burun kıvrımlarında **belirgin katman merdivenleşmesi (stair-stepping)**; alt çene/kuyruk kıvrımlarında destek izi riski. Manifest hacmi toplam ~993 cm³ (dolu değilse iç kabuk et kalınlığı kontrol edilmeli, yüksek ağırlık standa yük bindirir). | Adaptive Layer Height (`0.08–0.16 mm`) + Matte PLA; yan louver ve alt eğimlerde 45° pah ile desteksiz köprüleme. |
| `03_Hatch_Front_Battery`, `04_Canopy_Rear_Avionics` | `114×80×23`, `222×100×36` | Geniş sığ kubbe tepesinde **en çok göze çarpacak stair-stepping bölgesi**. Koyu renkte katman çizgileri spot ışığı altında parlar. | **Matte Charcoal/Navy PLA**, üst katmanlarda `0.08–0.12 mm` değişken katman yüksekliği; iç etek çıkıntılarını 45° pahla desteksiz yapın. |
| `05_Wing_Left`, `06_Wing_Right` | `154×34.6×226` | **Dikey baskı (Z=226 mm)** kanat profili yüzey kalitesi için çok iyi. Risk: dar taban (`34.6 mm`) nedeniyle yüksek Z'de titreşim/tabladan kalkma; tepedeki ince sharklet ucu kırılgan/kıvrılmaya açık. | **8–10 mm brim**, Z>140 mm için yavaşlatılmış dış duvar hızı; sharklet ucunu min. 1.5–2 mm et kalınlığında tutun. |
| `07_VTail_Left`, `08_VTail_Right` | `78×9.74×126` | **En riskli tutunma geometrisi:** yalnızca `9.74 mm` kök kalınlığıyla `126 mm` dikey yükseklik! İnce firar kenarı sergi sırasında ziyaretçi temasında kolay kırılır. | Geniş brim + mouse-ears, düşük ivmelenme; gerekirse alt tabanda küçük geçici destek/stabilizör kanatçığı. |
| `09/10_Motor_Nacelle` | `80.5×31.2×31.2` | Dikey baskıda çok temiz çıkar; spinner ucu yuvarlaklığında hafif iz olabilir. | 3+ duvar, %20 infill. |
| `11_Propeller_CW`, `12_Propeller_CCW` | `120×25×20` | Yatay baskıda burgu alt yüzünde **destek izleri**, pal yüzeyinde stair-stepping ve **çok kırılgan pal uçları**. | Slim tree support, yavaş overhang fan hızı; hafif zımpara veya uçlarda min. 1.5 mm kalınlık. |
| `17_Nose_Sensor_Pod` | `15.2×21.8×32.2` | Öne uzanan ince pitot/namlu ucu **son derece kırılgan**; sergide dokunulduğunda kopabilir. | 4+ duvar / %100 dolgu; tabana 1.5 mm fillet ekleyin. |
| `15_Display_Stand_Base` | `142×208×17.6` | Büyük düz tabanda PLA köşe kalkması (warping) riski; tek renk yazıda okunabilirlik sıfır. | Temiz PEI tabla, 55–60 °C yatak, ilk katman soğutma kapalı; üst 2–3 katmanda **AMS renk değişimi**. |
| `16_Display_Stand_Pylon` | `108×100×133.9` | Beşik kollarının alt yüzeyinde ağır destek izi kalabilir. | Gerekirse yan yatırarak veya ayrılabilir pilon+beşik şeklinde basın; ağır üst gövde için %25+ gyroid infill. |

---

## 4. Kısa Revizyon Önceliği

1. **`05_top_planform.png` kamerasını düzelt** (bozuk 11 KB render).
2. **`LiPo_Battery_Pack` `483.84 mm³` çarpışmasını sıfırla** + kanopi içi 4 louver dişini ve kanat içi koyu artefaktları temizle.
3. **Burun + `17_Nose_Sensor_Pod`, kanopi silueti, V-kuyruk fillet'leri ve kanat kökü beyaz–lacivert basamağını** yumuşat.
4. **Export mesh çözünürlüğünü artır**, `15_Display_Stand_Base` yazısına kontrast/AMS renk planla ve V-kuyruk / pitot / sharklet uçlarını sergi dayanımı için güçlendir.

---

## 5. Revizyon Kontrolü (11:12 Renderları)

`cad_manifest.json` ve yeniden üretilen görseller (`01`–`05` + yeni `06_build_plates_256x256_layout.png`) tekrar incelendi:

| Öncelik / Madde | Durum | 11:12 Gözlemi |
|---|---|---|
| **P0** — `05_top_planform.png` bozuk render (11 KB → 129 KB) | **DÜZELDİ** | Açık arka planda net üst planform. Kanat ok açısı, nasel paralelliği, V-kuyruk simetrisi ve ofsetli pitot ucu açıkça doğrulanabiliyor. |
| **P0** — `LiPo_Battery_Pack` `483.84 mm³` çakışması | **DÜZELDİ (Manifest)** | `cad_manifest.json` içinde **10/10 modül `0.0 mm³`**. `04_xray_side_clearance.png` başlığı da güncellenmiş. *(Not: fiziksel LiPo kablo/büküm uzunluğu için `fitment-auditor` raporu ayrı olarak takip edilmeli.)* |
| **P0** — Kanat içi koyu üçgen/chevron artefaktları (`05/06_Wing`) | **AÇIK** | `03_internal_electronics_fit.png` içinde aynı koyu üçgen lekeler ve hücum kenarı pim çıkıntıları duruyor (`3974` üçgen, değişmemiş). |
| **P0** — Arka kanopi iç tavanında 4 sivri louver dişi (`04_Canopy`) | **AÇIK** | `04_xray_side_clearance.png` arka eğim iç yüzeyinde 4 koyu üçgen kesici artığı hâlâ sarkıyor. |
| **P1** — `17_Nose_Sensor_Pod` renk ve oran | **DÜZELDİ** | Oyuncak camgöbeği renk yerine koyu lacivert/antrasit yapıldı; boyut `13.2×17.8×28.9 mm` (`3.53 cm³`, `1096` üçgen) ile çok daha gerçekçi ve derli toplu. |
| **P1** — `03_Hatch_Front_Battery` ön köşe kulakçıkları | **DÜZELDİ** | Kapak daraltılıp (`104×68×20.9 mm`) yumuşatıldı; `01_hero_assembled_stand.png` burun kenarındaki taşan koyu kulakçıklar temizlendi. |
| **P1** — V-kuyruk kök fillet'leri (`07/08_VTail`) | **AÇIK** | `1780` üçgen, hâlâ fillet/fairing olmadan düz levha gibi gövdeye saplanıyor (`02_rear_three_quarter.png`). |
| **P1** — Kanat kökü beyaz–lacivert firar kenarı basamağı | **AÇIK** | `02_rear_three_quarter.png` ve `05_top_planform.png` üzerinde düz beyaz–lacivert ek hattı ve arkaya taşan beyaz stub basamağı devam ediyor. |
| **P1** — Kanopi kambur silueti / burun fasetlenmesi | **AÇIK** | `01_Fuselage_Front` (`9656` üçgen) ve `02_Fuselage_Rear` (`9616` üçgen) düşük poligonlu; kanopi yüksek kambur geçişini koruyor. |
| **P1** — `15_Display_Stand_Base` yazı kontrastı | **KISMEN İYİLEŞTİ / AÇIK** | Biraz daha açık koyu-gri/lacivert gölgelenme sayesinde `"SUPERNOVA"` yazısı `01`'de hafif okunuyor; sergi için **AMS çok renkli üst katman** önerisi geçerli. |
| **P2** — Pervane açısı (`11/12_Propeller`) | **DÜZELDİ** | `01` ve `02` renderlarında pervaneler artık ~25–30° diyagonal duruyor; çok daha dinamik görünüyor. |
| **P2** — Yan/arka louver ızgaraları & `03` başlığı | **AÇIK** | `05_top_planform.png` yan louver'ların **yalnızca sol tarafta** olduğunu gösteriyor; arka waffle ızgara pürüzlü, `03` başlığı hâlâ `(Hatches Open)`. |
| **Yeni (P2)** — `06_build_plates_256x256_layout.png` | **İYİ / MİNÖR** | 6 plakanın tamamı brim'lerle `256×256` içine sığıyor ve X1C `18×28 mm` kırmızı yasak bölgesinden uzak. Alt satır başlıkları (`Plate4/5/6`) üst satırın `X (mm)` etiketine hafif biniyor. |

