# SuperNova Sergi Tipi İHA Aviyonik Gövde Muhafazası — Baskı, Dilimleme ve Montaj Kılavuzu

Bu paket, **SuperNova** çift-ESP32 kablosuz uçuş kontrolcüsü projesindeki tüm elektronik modülleri **kısadevreden tam yalıtımlı** şekilde içine alan, sergi masasında gerçek bir kompozit sabit kanatlı İHA görünümü veren (`604 mm` kanat açıklığı × `448 mm` gövde boyu, ~1:2.2 ölçekli `SuperNova v2/v3` BWB Çift Motorlu V-Kuyruk tasarımı) 3B yazdırılabilir sergi muhafazasını ve hem **Bambu Lab X1 Carbon (`BL-P001`)** hem de **Bambu Lab P2S (`N7`)** için gerçek Bambu Studio motoruyla dilimlenmiş hazır baskı dosyalarını içerir.

---

## 1. Dizin İçeriği

| Klasör / Dosya | Açıklama |
|---|---|
| `sliced_x1_carbon/` | **Bambu Lab X1 Carbon (0.4 mm nozul, Textured PEI, PLA)** için 6 adet hazır `.gcode.3mf` baskı tablası |
| `sliced_p2s/` | **Bambu Lab P2S (0.4 mm nozul, Textured PEI, PLA)** için 6 adet hazır `.gcode.3mf` baskı tablası |
| `stl/` | 17 adet su geçirmez (watertight 2-manifold) tekil `.stl` parçası (en az destekli baskı yönünde hizalanmış) |
| `plates_unsliced_3mf/` | Dilimlenmemiş, 256×256 tablaya koordinatlı yerleştirilmiş 6 adet çok-nesneli `.3mf` proje dosyası |
| `profiles/` | X1 Carbon ve P2S için araştırılıp optimize edilmiş Bambu Studio makine, süreç ve PLA filament `.json` profilleri |
| `renders/` | 3B tasarım önizlemeleri, X-Ray modül yerleşim kanıtı ve 6 tablanın 256×256 yerleşim şeması |
| `build_enclosure.py` | Parametrik `manifold3d` 3B CAD üreticisi |
| `slice_for_bambu.py` | Otomatik Bambu Studio CLI dilimleme hattı |
| `verify_enclosure.py` | Otomatik 3B çarpışma, yalıtım duvarı, 256×256 / dışlama bölgesi ve `.gcode.3mf` bütünlük testi |

---

## 2. Modül Yerleşim Doğrulaması ve Kısadevre Koruması (10/10 Modül · `0.000 mm³` Çarpışma)

Projedeki mevcut lehimli bakır plaket ve harici modüllerin gerçek fiziksel boyutları üzerinden 3B katı hacim kesişim testi (`manifold3d` boolean intersection) çalıştırılmış ve **kapaklar tamamen kapalıyken tüm modüllerde `0.000 mm³` çarpışma** doğrulanmıştır:

| Bölme | İçindeki Modül(ler) | Ayrılan Net Hacim | Kısadevre & Fiziksel Koruma Özellikleri |
|---|---|---|---|
| **Bölme 1 — Ön Batarya Kasası** (`X=24..136 mm`) | **LiPo Batarya** (`105×38×30 mm` maks. zarf; mevcut Profuse paket ~`75×35×24 mm`) + **JST-XH Balans Fişi** | `112 × 58 × 40 mm` | Arkadaki elektroniklerden **4.0 mm kalınlığında yekpare PLA güvenlik duvarı** ile ayrılır (lehim pinleri bataryayı asla delemez). Altında 20 mm cırt bant kanalları ve sağ önde **ayrı duvarlı JST-XH balans fişi park cebi** vardır. |
| **Bölme 2A — Sol Güç Bölmesi** (`X=140..212 mm`, Sol) | **5.17V BEC Regülatör** (`50×26×16 mm`) + **XT60 Konnektör Çifti** | `72 × 42.4 × 44 mm` | Tabanda **3.0 mm dielektrik hava boşluğu kaburgaları**, sol yan gövdede **5 adet pasif soğutma menfezi** ve sağdaki WROOM-32D'den ayıran **3.2 mm yekpare PLA merkez yalıtım duvarı**. |
| **Bölme 2B — Sağ Wi-Fi Bölmesi** (`X=140..212 mm`, Sağ) | **ESP32-WROOM-32D Wi-Fi Köprüsü** (`55×28×29 mm` dikey DuPont jumper kabloları dâhil) | `72 × 42.4 × 46+ mm` | Tabanda **4.0 mm derinliğinde yalıtımlı pin kanalı**, PCB sabitleme rayları ve **2.4 GHz PCB anteninin ince PLA dış kabuğa bakması** sayesinde sergi salonunda kesintisiz `SuperNova-FC` Wi-Fi menzili. |
| **Gövde Birleşim Tüneli** (`X=212..224 mm`) | `UART TX/RX` + ortak `5V/GND` ara kabloları | `28 × 22 mm` kapalı tünel | Ön ve arka bölmeler arası tüm jumper ve besleme kabloları gövde içi kapalı yalıtımlı kanaldan geçer; dışarıda tek bir açık kablo kalmaz. |
| **Bölme 3 — Arka Ana Aviyonik Bölmesi** (`X=224..336 mm`) | **Bakır Delikli Plaket** (`90×70 mm`, maks. `96×74 mm`) + **ESP32-S3-DevKitC-1 N16R8** + **MPU6050 (altında)** + **RadioLink R8EF (DİKEY HALİYLE!)** | `112 × 84 × 75 mm` (kapak kapalı net yükseklik!) | Çıkarılabilir **Dielektrik Aviyonik Kızağı (`13_Avionics_Insulated_Tray`)** plaketin lehimli alt yüzeyini gövde tabanından **6.4 mm** yukarıda (`4.0 mm` hava boşluğu + `2.4 mm` taban) tutar. **R8EF alıcıyı plaketten sökmeden dikey haliyle** (`~62.5 mm`) takabilirsiniz; üst kapak altında **+9 mm** net pay kalır! Üst kanopide **WS2812 RGB durum LED'i gözlem penceresi**, arkada **USB-C bakım portu** ve **R8EF anten kanalı** hazırdır. |

---

## 3. 6 Tablalı Sergi Baskı Planı (2 Renk: AMS Gerektirmez!)

`SuperNova v2` konseptindeki beyaz-siyah kompozit İHA görünümünü **AMS olmadan** yakalamak için parçalar 2 renk grubuna ayrılmıştır:
- **Renk A (Mat Beyaz veya Stealth Gri PLA — Tablo 1–2):** toplam **`~520 g`** (tek 1 kg makaranın yarısı)
- **Renk B (Mat Siyah / Karbon Siyah PLA — Tablo 3–6):** toplam **`~903 g`** (tek 1 kg makaraya sığar)
- **Toplam PLA:** **`~1.42 kg`** (1× Beyaz/Gri + 1× Mat Siyah PLA)

| Tablo | Önerilen Renk | İçerdiği Parçalar | Katman / Doluluk / Destek | X1 Carbon (`BL-P001`) Süre & Gram | P2S (`N7`) Süre & Gram |
|---|---|---|---|---|---|
| **Plate 1** | **Renk A** (Beyaz/Gri) | `01_Fuselage_Front` + `13_Avionics_Insulated_Tray` | `0.12 mm` · 3 duvar · %15 Gyroid · **Desteksiz** · 5 mm brim | `15s 10dk` · `245.3 g` | `14s 00dk` · `244.9 g` |
| **Plate 2** | **Renk A** (Beyaz/Gri) | `02_Fuselage_Rear` (tam merkezde) | `0.12 mm` · 3 duvar · %15 Gyroid · **Ağaç Destek (sadece tabla)** · 5 mm brim | `20s 22dk` · `275.5 g` | `19s 09dk` · `275.1 g` |
| **Plate 3** | **Renk B** (Mat Siyah) | `05_Wing_Left` + `06_Wing_Right` + `07_VTail_Left` + `08_VTail_Right` | `0.12 mm` · 3 duvar · %15 Gyroid · **Desteksiz** · 8 mm brim · yavaş dış ivme | `23s 22dk` · `329.6 g` | `22s 27dk` · `329.3 g` |
| **Plate 4** | **Renk B** (Mat Siyah) | `04_Canopy_Rear_Avionics` + `03_Hatch_Front_Battery` + `09/10_Motor_Nacelles` + `17_Nose_Sensor_Pod` | `0.12 mm` · 3 duvar · %15 Gyroid · **Ağaç Destek (sadece tabla)** · 4 mm brim | `21s 53dk` · `209.3 g` | `20s 33dk` · `208.9 g` |
| **Plate 5** | **Renk B** *(+ opsiyonel `Z=16.0 mm` Beyaz yazı değişimi)* | `15_Display_Stand_Base` (kabartma `SUPERNOVA` plaketi) | `0.16 mm` · **4 duvar** · %20 Gyroid · **Üst Yüzey Ütüleme (Ironing) AÇIK** · **Desteksiz** | `9s 29dk` · `181.9 g` | `9s 07dk` · `181.6 g` |
| **Plate 6** | **Renk B** (Mat Siyah) | `16_Display_Stand_Pylon` + `14_Structural_Joiner_Spars` + `11/12_Propellers` | `0.12 mm` · **4 duvar** · %20 Gyroid · **Ağaç Destek (sadece tabla)** · 4 mm brim | `13s 24dk` · `182.9 g` | `12s 31dk` · `182.5 g` |
| **TOPLAM** | **1× Beyaz + 1× Siyah PLA** | **17/17 Parça** | **Sergi Kalitesi** | **`103s 42dk` · `1424.3 g`** | **`97s 50dk` · `1422.4 g`** |

> **Sergi Standı Pro İpucu (Plate 5):** `15_Display_Stand_Base` tabanı `Z = 16.0 mm` yüksekliğine kadar düz plaket, `16.0–17.8 mm` arasında ise kabartma **`SUPERNOVA / V-TAIL UAV • ESP32-S3`** yazısıdır. Bambu Studio'da `Plate 5` dosyasını açıp `Z = 16.0 mm` katmanına tek bir `Pause` ekleyip filamenti Beyaz/Gümüş PLA ile değiştirirseniz yazılar müze plaketi gibi öne çıkar!

---

## 4. Yazıcıya Özel Dilimleme Farkları ve Fiziksel Baskı Kontrol Listesi

Süre sınırı olmadığı için her iki yazıcıda da yüksek hız artefaktlarını (VFA/ringing) ve büyük PLA parça köşe kalkmasını (warping) sıfırlayan özel parametreler ayarlanmıştır:

| Parametre | Bambu Lab **X1 Carbon** (`BL-P001`) | Bambu Lab **P2S** (`N7`) | Neden Bu Ayar Seçildi? |
|---|---|---|---|
| **Tabla / Sıcaklık** | `Textured PEI Plate` · `55 °C` | `Textured PEI Plate` · `55 °C` *(P2S eski Cool Plate desteklemez)* | Büyük 230 mm gövdelerde güvenilir yapışma ve kolay ayrılma |
| **Nozul Sıcaklığı (PLA)** | İlk katman `220 °C`, gövde `215 °C`, maks. hacimsel akış `15 mm³/s` | İlk katman `220 °C`, gövde `215 °C`, maks. hacimsel akış `15 mm³/s` | Bambu PLA Basic, Porima, eSUN PLA+, Sunlu dâhil tüm standart/mat PLA'larda pürüzsüz akış |
| **Kabin / Kapak Yönetimi** | **Ön cam kapı aralık VEYA üst cam kapak hafif açık!** | **Kapak KAPALI kalabilir** *(P2S Adaptive Airflow soğuk hava klepesi)* | X1C'de uzun PLA baskısında kapalı kabin `>38 °C` ısı sürünmesi (heat creep) yapabilir; P2S dışarıdan aktif taze hava çeker |
| **Yan Yardımcı Fan (Aux)** | **`%30`** *(varsayılan %70 yerine!)* | **`%35`** | X1C/P2S'te büyük düz PLA gövdelerin sol köşesini kaldıran #1 sebep %70 yan fandır; %30–35'e indirmek köşe kalkmasını keser |
| **Egzoz Fanı** | **`%80`** | **`%70`** | X1C kabin ısısını düşük tutar |
| **Dış Duvar Hızı / İvme** | `55 mm/s` · `1500 mm/s²` *(Kanatlar `1200 mm/s²`)* | `60 mm/s` · `1800 mm/s²` *(Kanatlar `1400 mm/s²`)* | Sabit düşük dış hız sayesinde tüm aerodinamik yüzeylerde tek tip mat doku, 0 titreşim izi |
| **Duvar Motoru & Hassasiyet** | `Arachne` + `Precise Outer Wall: AÇIK` + `Aligned Seam` | `Arachne` + `Precise Outer Wall: AÇIK` + `Aligned Seam` | İnce kanat firar kenarları, kabartma yazılar ve geçme toleransları (`0.30 mm`) kusursuz çıkar |
| **Dışlama Bölgesi (`256×256`)** | Sol-ön `[0..18, 0..28]` kesici kol bölgesinden **tamamen uzak** | Tüm 6 tablada `outside="false"` | Tüm tablalar brim dâhil sol-ön dışlama bölgesine hiç değmez |
| **Akıllı Sensörler** | Orijinal X1-0.4 başlangıç G-code (LiDAR / titreşim telafisi) | Orijinal P2S başlangıç G-code (`M1015.3` tıkanma & `M1015.4` boş baskı algılama aktif) | Her dosya kendi yazıcısının yerel G-code şablonuyla üretilmiştir |

> **Önemli Kullanım Notu:** Herhangi bir `.gcode.3mf` dosyasını yazdırmadan önce **Bambu Studio'da açıp** katman önizlemesini gözle kontrol etmeniz ve kullandığınız spesifik PLA markasının sıcaklığını (ör. ipek/mat PLA için gerekirse ±5 °C) teyit etmeniz önerilir.

---

## 5. Adım Adım Montaj ve Güvenli Kablolama Rehberi

### Gerekli Yardımcı Malzemeler (Opsiyonel / Önerilen)
- **Japon yapıştırıcı (CA orta kıvam) veya 5 dk epoksi:** Ön-arka gövde birleşimi, motor naselleri ve V-kuyruk sparları için (kanatlar sökülebilir kalabilir veya sabitlenebilir).
- **Ø6 × 3 mm Neodimyum Mıknatıs (12 adet, opsiyonel):** Ön batarya kapağı (4×2) ve arka aviyonik kanopisi (8×2) yuvalarına (mıknatıssız da iç kılavuz dudakları kapakları hizalı tutar).
- **20 mm Cırt Bant (Velcro):** LiPo bataryayı ön batarya kasasına kilitlemek için.
- **Plastik Kablo Bağı (2.5 mm):** Bakır plaketi dielektrik kızağa ve BEC'i sol bölmeye sabitlemek için.

### Montaj Sırası
1. **Brim ve Destek Temizliği:** Plate 2, 4 ve 6'daki ağaç destekleri el/kargaburun ile koparın (`0.18 mm` Z boşluğu sayesinde iz bırakmadan temiz ayrılır). Brim kenarlarını çapak alma bıçağıyla düzeltin.
2. **Ön + Arka Gövde Birleşimi:** `14_Structural_Joiner_Spars` içindeki **4 adet Ø5×19 mm pimi** arka gövde bölme deliklerine yerleştirin, ön ve arka gövdeyi alt dil-oluk (tongue-and-groove) kilidiyle birleştirin (kalıcı birleşim için birleşim yüzeyine az miktarda CA/epoksi uygulayın).
3. **Kısadevre Korumalı Elektronik Montajı:**
   - **Bakır Plaket (`ESP32-S3` + `MPU6050` + dikey `R8EF`):** Plaketi `13_Avionics_Insulated_Tray` dielektrik kızağına oturtun (alt lehim pinleri ortadaki 4 mm boşlukta havada kalır!) ve köşe kablo bağı deliklerinden düz (0°) şekilde sabitleyin. Kızağı arka aviyonik bölmesine kaydırın. **MPU6050 yönü** uçak burun/kanat ekseniyle tam hizalı olur.
   - **ESP32-WROOM-32D:** Sağ orta bölmeye (`Bölme 2B`) PCB anteni sağ-öne bakacak şekilde oturtun; 4 adet UART/besleme jumper kablosunu merkezi kapalı tünelden arka plakete geçirin.
   - **5.17V BEC & XT60:** Sol orta bölmeye (`Bölme 2A`) kaburgalar üzerine yerleştirip kablo bağıyla sabitleyin; `5V/GND` çıkışını bölme üst çentiğinden geçirip merkezi tünelden plakete bağlayın. XT60 giriş ucunu ön güvenlik duvarı çentiğinden batarya bölmesine uzatın.
   - **LiPo Batarya:** Cırt bandı ön batarya bölmesi alt kanallarından geçirin, LiPo'yu sabitleyin, beyaz **JST-XH balans fişini sağ öndeki yalıtımlı park cebine** koyun!
   - **Son Kontrol:** Güç vermeden önce dışarıdan sarkan kablo ve birbirine temas edebilecek açık pin olmadığını gözle kontrol edin; ardından ön ve arka kapakları kapatın.
4. **Kanatlar, V-Kuyruk, Motor Naselleri, Pervaneler ve Burun Podu:**
   - 2× Ana Kanat Sparı (`74×18×10 mm`) + 2× dönme önleyici pimi arka gövde yan yuvalarına takıp sol/sağ kanatları oturtun (sergiye taşırken söküp takmak isterseniz kanatları yapıştırmayabilirsiniz!).
   - 2× V-Kuyruk Sparı (`48×12×6 mm`) ile 45° V-kuyrukları kuyruk konisine takın.
   - Sol/sağ motor nasellerini kanat hücum kenarındaki çift pim deliklerine geçirip CW/CCW pervaneleri ön millere takın.
   - `17_Nose_Sensor_Pod` (EO/IR kamera + Pitot) parçasını burun yuvasına takın.
5. **Sergi Standı ve Canlı İMU Gösterimi:**
   - `16_Display_Stand_Pylon` dikmesini `15_Display_Stand_Base` yuvasına oturtun.
   - Uçağı standın düz (`0.0°`) beşiğine koyun — açılışta MPU6050 tam yatay kalibre olur, üst kanopi penceresinden **WS2812 RGB LED** görünür! Ziyaretçilere göstermek için uçağı tek elle standdan kaldırıp sağa-sola/yukarı-aşağı yatırdığınızda laptop ekranındaki Mission Planner HUD ve 3B uçak kablosuz (`SuperNova-FC`, 20 Hz) anlık tepki verir!
