# SuperNova (`v2.0`) — Araç Parametre Kaynakçası ve Bağımsız V&V Denetimi

> **Yöntem ayrımı (`00_ARCHITECT_AUDIT.md` §3):**
> - **Yazılım Doğrulaması (Verification):** Seçilen analitik/ampirik denklemlerin kodda doğru, tutarlı ve yakınsak uygulandığını sınar. Bu belge ve `sim/sim_vv.test.mjs` yazılım doğrulamasını kapatır.
> - **Fiziksel Model Geçerlemesi (Validation):** Hesaplanan gözlenebilirlerin gerçek SuperNova uçağının bağımsız ölçümleriyle (tartım, itki sehpası, sivil süzülüş kaydı) karşılaştırılmasıdır. Depoda izlenebilir fiziksel ölçüm seti bulunmadığından **fiziksel geçerleme açık (`physicalValidationClosed: false`) bırakılmıştır**; uydurma `R²` veya "% gerçekçilik" atanmamıştır.

---

## 1. SuperNova Profili ve Bilinen Kaynak Notları

- **Makine-okunur kayıt:** `sim/sim_vehicle_audit.js` (`SUPERNOVA_PARAMETER_MANIFEST`, `SUPERNOVA_VV_STATUS`).
- **Tarayıcı varsayılanı (`sim/sim_ui.js` → `RESOLVED_SUPERNOVA_DEFAULT` + `apply()`):** `propulsionMode: 'hardware'`, `aeroMode: 'auto'`, `realismMode: 'pilot'`, `failuresEnabled: false`, `cruiseSpeedMs: 25 m/s` (`cd0 = 0.04198`).
  - *Not:* `AIRFRAME_TEMPLATES.supernova.params` doğrudan `DEFAULT_AIRCRAFT_PARAMS` yayılmadan çözüldüğünde `autoCruise` `24.45 m/s` üretir (`cd0 = 0.04204`); diğer tüm katsayılar eşittir.
- **Bilinen belge/araç ayrımları:**
  1. Fabrika şablonu (`sim/sim_airframe_calc.js:247`) **`11×8.5 / eps_foam`** kullanır; `README.md` metni `v2.0` içinde bu değerlerle uzlaştırılmıştır (eski `12×6 / EPO` ifadesi kaldırılmıştır).
  2. `tests/flight_measurements.mjs` (ve içindeki `windTunnel` yardımcısı) `VTailFlightSim`'in kendi kendini sınayan yazılım probudur; fiziksel rüzgâr tüneli ölçümü değildir.

---

## 2. Parametre Kaynakçası, Birimler, Koşullar ve Belirsizlik Özeti

### A. Nominal Şablon Girdileri (`sim/sim_airframe_calc.js` → `AIRFRAME_TEMPLATES.supernova.params`, 35 anahtar)
| Grup | Parametreler ve Nominal Değerler | Birim | Köken (`provenance`) | Belirsizlik / Varsayım | Fiziksel Geçerleme |
|---|---|---|---|---|---|
| Kütle & Geometri | `massKg=5.5`, `payloadMassKg=0`, `wingspanM=1.4`, `wingAreaM2=0.35`, `wingDihedralDeg=15`, `wingSweepDeg=0`, `wingWashoutDeg=0`, `tailArmRatio=1.0`, `cgOffsetMacPct=0`, `vTailDihedralDeg=45` | `kg`, `m`, `m²`, `°`, `% MAC` | `nominal_profile_declaration` | Kalibre tartım, şerit/mastar ve CG denge kaydı depoda yok (`unknown_unmeasured`). | `unvalidated_nominal` |
| Konfigürasyon & Malzeme | `tailType='v_tail'`, `motorLayout='twin_wing'`, `wingMount='high'`, `airfoilType='naca_4412'`, `wingPlanform='rectangular'`, `wingtipType='standard'`, `fuselageType='streamlined'`, `surfaceFinish='eps_foam'`, `gearType='tricycle'`, `hasFlaps=false`, `externalPodDrag=false`, `aileronDiffPct=0`, `vTailElevatorMix=0.5`, `vTailRudderMix=0.5` | `enum`, `bool`, `%` | `nominal_profile_declaration` | V-kuyruk 50/50 miks `PlainFlightController` ile eşleşir; profil kesim/pürüzlülük toleransı ölçülmemiş. | `unvalidated_nominal` |
| İtki & Elektrik | `batteryCellsS=4`, `batteryCapacityMah=8000`, `motorKv=900`, `motorRmOhm=0.060`, `escMaxCurrentA=60`, `propDiameterIn=11`, `propPitchInHw=8.5`, `propBlades=2` | `cells`, `mAh`, `RPM/V`, `Ω`, `A`, `in` | `nominal_profile_declaration` | Etiket değerleri; 4-telli milliohm, optik takometre ve itki sehpası ölçümü yok (`unknown_unmeasured`). | `unvalidated_nominal` |
| Ortam & Standart | `fieldElevationM=0`, `airTempC=15`, `gravity=9.80665` | `m MSL`, `°C`, `m/s²` | `standard_atmosphere_isa` | ISO 80000-3 / ISA deniz seviyesi referansı. | `analytical_verified` |

### B. Türetilen ve Ampirik Model Parametreleri (Çözümlenmiş `SuperNova` Pilot Kipi)
| Parametre | Değer | Birim | Kaynak Dosya / Sembol | Varsayım & Belirsizlik | Durum |
|---|---:|---|---|---|---|
| `cl0` / `clAlpha` / `clMax` | `0.38` / `4.2737` / `1.3908` | `-`, `1/rad`, `-` | `sim_airframe_calc.js`, `sim_physics.js`, `sim_realism.js` | NACA 4412 tablosu + Helmbold AR + düşük-Re düzeltmesi (`unknown_unmeasured`). | `unvalidated_model_assumption` |
| `stallAlphaDeg` / `cd0` / `oswaldE` | `15.2` / `0.04198` / `0.7488` | `°`, `-`, `-` | `sim_airframe_calc.js`, `sim_physics.js` | EPS pürüzlülük (`1.24×`) + Raymer/Shevell `e`; uçuş süzülüş poları ölçülmemiş. | `unvalidated_model_assumption` |
| `rho` / `stallSpeed1gMs` | `1.224978` / `13.45` | `kg/m³`, `m/s` | `computeIsaAtmosphere`, `buildAircraftParams` | ISA `R=287.058` (`ICAO`ya göre `-0.00179%`); `Vs1` kapalı formül (`±0.005 m/s` yuvarlama). | `analytical_verified` |
| `staticMarginPct` / `wingStructGLimitG` | `14` / `9.5` (neg `5.51`) | `% MAC`, `g` | `deriveAeroFromGeometry`, `wingStructGLimit` | Tasarım / malzeme sınıfı varsayımı; gerçek yapısal güvenlik sertifikası değildir. | `unvalidated_model_assumption` |
| `maxThrustPerMotorN` / `propMaxRpm` | `23.88` / `9701` | `N`, `RPM` | `solveBrushlessPropPoint` (`3.85 V/cell`) | Yarı-ampirik BEMT (`ct0=0.122398`, `cp0=0.068836`, `j0=0.896364`). | `unvalidated_model_assumption` |
| `ixx` / `iyy` / `izz` / `ixz` | `0.2464` / `0.2386` / `0.4432` / `0.0218` | `kg·m²` | `sim_realism.js` → `computeComponentInertia` | Toplu bileşen atalet tahmini; bifilar sarkaç ölçümü yok. | `unvalidated_model_assumption` |
| Batarya / ESC / Motor Termal | `cellIr25=0.00206 Ω`, `harness=0.003 Ω`, `rEsc=0.0025 Ω`, `cTherm=64 J/K` | `Ω`, `J/K` | `sim_realism.js` (`ElectroThermalBattery`, `stepMotorThermal`) | 1-RC Thevenin (`rp=0.35·r0`, `τ=4 s`); statik çözücüde `rEsc` varsayılanı `0 Ω`. | `unvalidated_model_assumption` |
| Servo / IMU / RC | `50 Hz` (`τ=22 ms`), `1000 Hz` (`τg=15 ms`, `τa=32 ms`), `20 ms` / `100 ms` | `Hz`, `ms` | `sim_realism.js` (`ServoBank`, `VirtualImu`, `RcLinkBuffer`) | Model zamanlama varsayımları; gerçek TX-RX gecikmesi ölçülmemiş. | `unvalidated_model_assumption` |

---

## 3. Yazılım Doğrulaması (Analitik, Korunum ve Yakınsama)

Tüm testler `sim/sim_vv.test.mjs` içinde önceden tanımlanmış kabul eşikleriyle koşulur:

1. **Analitik Test 1 — ISA 1976 Troposfer (`0, 1000, 1800, 1800@35°C, 3000, 5000 m`):**
   - Önceden tanımlı eşik: ICAO Doc 7488 (`R = 287.05287 J/(kg·K)`) karşısında `|Δp/p| <= 0.005%`, `|Δρ/ρ| <= 0.005%`, `|Δa/a| <= 0.005%`.
   - Gözlenen işaretli artık nedeni: Kodda `R = 287.058` kullanıldığı için deniz seviyesinde `Δρ/ρ = -0.00179%`, `Δa/a = +0.00089%` (`0..5000 m` aralığında tamamı `<= 0.0019%`).
2. **Analitik Test 2 — 1g Stall Hızı, Açıklık Oranı, MAC ve Denge Poları:**
   - Önceden tanımlı eşik: `|ΔMAC| <= 1e-4 m`, `|ΔAR| <= 1e-4`, `|ΔVs1| <= 0.01 m/s` (2 ondalık yuvarlama).
3. **Ayrılmış (Hold-Out) Tasarım-Dışı Çalışma Noktası (`1800 m, 35 °C, V = 22 m/s, throttle = 0.75, 3.75 V/cell`):**
   - Deniz seviyesi statik noktasından bağımsız sıcak/yüksek seyir noktasında elektromekanik güç/tork korunumu (`|ΔP_shaft| <= 1e-3 W`, `|ΔP_elec| <= 1e-3 W`, `|Δη_prop| <= 1e-6`) ve yoğunluk irtifasına bağlı fiziksel itki düşüşü doğrulanır. *(Bu kontrol model iç tutarlılığıdır; fiziksel motor sehpası geçerlemesi yerine geçmez.)*
4. **Temas-Dışı Serbest Uçuş `h, h/2, h/4` Sayısal Yakınsaması (`1/30, 1/60, 1/120 s`):**
   - Yer teması süreksizliği olmadan 10 s serbest uçuşta (`standard` ve `pilot`) adım küçüldükçe durum farkının daraldığı doğrulanır.

---

### Pilot modunda stall başlangıcı ve toparlanma

Kanadın kritik hücum açısına farklı hız ve yatışlarda ulaşabilmesi modelin temel varsayımıdır. [FAA Airplane Flying Handbook, Bölüm 5](https://www.faa.gov/sites/faa.gov/files/regulations_policies/handbooks_manuals/aviation/airplane_handbook/06_afh_ch5.pdf)

`sim_aero.js` on kanat kesitinin yerel akışını hesaplar. Pilot modunda her kesitin kaldırma ve sürüklemesi, o kesitte zamanla gelişen ayrılmaya bağlıdır. Uçak düzeyindeki stall göstergesi, işaretli ayrılmayı yerel dinamik basınç ve kesit alanıyla ağırlıklandırır. Boyutsuz 0,35 eşiği mevcut modelin ampirik varsayımıdır. T-kuyrukta gölgelenme, pozitif hücum açısında ayrılmış kanat akışına bağlıdır.

`sim_realism_validation.test.mjs` kısa elevatör girdisini, kalıcı pozitif ve negatif hücum açısını, yana yakın akışı ve T-kuyruk başlangıcını ayrı sınar. SuperNova'ya özgü kritik açıları ve ayrılma süresini doğrulamak için aynı konfigürasyona ait bağımsız, zaman eşlemeli hücum açısı, hava hızı ve normal ivme ölçümleri gerekir.

## 4. Fiziksel Geçerlemeyi Kapatmak İçin Takımdan İstenen Ölçüm Kayıtları

Fiziksel model geçerlemesi ancak aşağıdaki üç bağımsız ölçüm paketi (cihaz çözünürlüğü, tekrar yayılımı ve **kalibrasyon/hold-out ayrımı** ile) teslim edildiğinde kapatılabilir:

1. **Tartım, CG ve Geometri Kaydı (`airframe_mass_cg_geometry`):** Kuru + batarya kütlesi, kanat açıklığı/kord/alan, hücum kenarından CG konumu, kanat ve V-kuyruk dihedrali (terazi/kumpas çözünürlüğü ve ölçüm tarihi ile).
2. **Statik İtki Sehpası Verisi (`static_propulsion_bench`):** `3115 900 KV + 11×8.5 + 4S 8000 mAh` için gaz basamaklarında itki (`N`), devir (`RPM`), paket gerilimi (`V`), akım (`A`), ortam `T/P` ve hücre sıcaklığı; en az bir çalışma noktası model ayarına katılmadan **hold-out** olarak ayrılmalı ve işaretli artık (`model - ölçüm`) belirsizlik bütçesiyle raporlanmalıdır.
3. **Sivil Süzülüş & Düz Uçuş Kaydı (`civil_steady_glide_and_trim`):** Motorsuz kararlı süzülüş ve düz seyirde IAS/TAS, çöküş hızı, irtifa, ortam `T/P`, rüzgâr tahmini ve flap/CG konfigürasyonu.

## 5. Arazi, atmosfer ve kara kutu

Kampüste yatay eksenler doğu ve kuzeydir. WebGL konumunda doğu `x`, kuzey `-z`, yukarı `y` olur. Aynı yükseklik ızgarası görselleştirmeye ve temasa veri sağlar. Her tekerin konumunda yükseklik ve iki eğim bileşeni hesaplanır. Yay ve sönüm yerel normale göre, yuvarlanma ve yanal sürtünme teğet düzlemde uygulanır. İki fizik alt adımı arasında kanat boyunca örnekler taranır. Bu yaklaşım, her olası çarpma geometrisini kapsayan tam yüzey kesişim testi değildir.

Pilot kipinde otomatik atmosfer, deniz seviyesine ayarlanmış profilde kampüsün kotunu hesaba katar. Elle girilen yoğunluk ve yükseltilmiş saha profilleri kendi referansını korur. Kara kutudaki `altitudeM` yerel düşey konum, `altitudeMslM` deniz seviyesine göre irtifa, `aglM` o andaki zeminden yüksekliktir. Bir tepenin üzerinden geçerken AGL değişimi tek başına tırmanışı göstermez. `verticalSpeedMs` yukarı yönde pozitiftir. `tasMs` gerçek hava hızı, `casMs` hesaplanan kalibre edilmiş hava hızıdır.

## 6. İtki sehpası verisini uygulama

1. Uçak profilindeki motor, pervane ve bataryayı kontrol edin. **İtki sehpası kalibrasyonu** bölümünden CSV şablonunu indirin. SuperNova için varsayılan profil 900 KV, iki pal, 11×8,5 inç ve 4S kullanır.
2. Bir ESC ile tek motorun ölçümlerini girin. `packVoltageV` yük altındaki uç gerilimi, `packCurrentA` paket tarafındaki akımdır. İki motorun toplam akımı bu alana girilmez. Gaz yüzdesi, devir, newton cinsinden itki, ortam sıcaklığı ve paskal cinsinden basıncı kaydedin. Kaynak, tarih, ölçüm belirsizliği ve hücre sıcaklığı kaydını saklayın.
3. En az üç ayrı gaz basamağını `fit`, en az bir farklı basamağı `holdout` olarak işaretleyin. Aynı gaz basamağı iki grupta bulunamaz. Yazılım, direnç kestirimi için en az iki uygun örnek ve her iki grupta en fazla %18 ortalama mutlak yüzdesel itki hatası arar. Bu eşik yalnızca profilin yazılıma kabulü içindir.
4. Dosyayı arayüzden yükleyin veya `node scripts/eval_propulsion_reference.mjs dosya.csv` ile ham ve ayarlanmış modelin ayrılmış ölçümlerdeki hatalarını karşılaştırın. Bir ayar, farklı motor KV değeri veya farklı pervane ile yeniden kullanılamaz. Tam fiziksel geçerleme için bölüm 4'teki bağımsız veriler de gerekir.

### Mevcut üretici tablosuyla kontrol

`node scripts/eval_propulsion_reference.mjs`, depodaki `3115verileri.png` görselinde yer alan METAK B3115 900 KV motorun 6S çalışma noktalarını okuma amacıyla kodlanmış 12 satırla karşılaştırır. Hesap iki pal, 15 °C, 1,225 kg/m³ ve gaz yüzdesinin doğrudan PWM görev çevrimi olduğu varsayımlarını kullanır. Gerilim yük altında, akım paket tarafında kabul edilmiştir. Devir ölçümü yoktur.

| Pervane | Nokta | İtki RMSE | Ortalama mutlak yüzdesel itki hatası | Akım RMSE |
|---|---:|---:|---:|---:|
| 9×4,5 | 6 | 5,114 N | %24,76 | 9,82 A |
| 10×4,5 | 6 | 6,679 N | %15,97 | 7,74 A |

Bu iki 6S karşılaştırması SuperNova'nın 4S ve 11×8,5 inç profilinden ayrı tutulur. Tablo o profilin katsayılarını değiştirmez. Saha kontrol noktaları ve bağımsız uçuş kayıtları gelene kadar fiziksel geçerleme açıktır.
