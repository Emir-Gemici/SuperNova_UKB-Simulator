# SuperNova — 3D V-Tail Uçuş Simülatörü Devir Raporu

## Antigravity’den Codex’e İşbirliği Emri · v1.3 Teknofest Uzmanlaşma, Kara Kutu & Saha Modülleri · 2 Aralık 2026

> **Önemli Not (v1.2 Tamamlandı):** `v1.2` ile çoklu kuyruk (`v_tail`, `inverted_v_tail`, `t_tail`, `conventional`, `cruciform`, `twin_boom`, `flying_wing`), çoklu motor yerleşimi (`twin_wing`, `single_tractor`, `single_pusher`, `twin_pusher`), ilk ilkelerden fırçasız motor (`KV`, `Rm`, ESC akım limiti, LiPo `S`/`mAh`, pervane çap/hatve/pal), ISA atmosferi, kanat planform/winglet/gövde/yüzey kaplaması/ek pod sürüklemesi/faydalı yük/washout/kuyruk kolu/eleron diferansiyeli/3 kademeli flap/CG ofseti, 3 tip iniş takımı + `hand_launch`, WebGL2 3D modelleri, profil altı türetilmiş performans özeti (`#simDerivedBox`) ve 7 hazır Teknofest şablonu tamamlanıp doğrulandı (`146/146` E2E, `109/109` Node, `cdn_violations=0`). **Bunları sıfırdan yeniden yazma; mevcut `v1.2` modüllerinin üzerine `v1.3` saha/analiz katmanını modüler biçimde ekle.**

### v1.3 Kapsamındaki Modüller
1. **Uçuş Kara Kutusu (Blackbox) & Debrief Paneli (`sim/sim_physics.js`, `sim/sim_ui.js`):**
   - Harici kütüphane olmadan (`cdn_violations=0`), uçuş boyunca hız (`CAS`/`TAS`), irtifa, AoA, yatış/yunuslama, yük faktörü (`nZ`), dikey temas hızı, batarya akımı/gerilimi ve kumanda çıkışlarını halka tamponda (ring buffer) kaydet.
   - İniş veya kırım sonrasında saf HTML5 Canvas 2D ile yaklaşma/hız/AoA grafiği çizen debrief özeti ile JSON/CSV dışa aktarım ekle.
2. **`4 · Hangar / Yüzey Kontrol` Kamerası (`sim/sim_renderer.js`, `sim/sim_ui.js`):**
   - Araç pistte `DISARMED` iken tüm hareketli yüzeylerin (eleron diferansiyeli, 3 kademeli flap `F/G`, V-kuyruk / Ters-V / T-kuyruk / konvansiyonel / elevon) hareket yönlerini yakından incelemeyi sağlayan kamera görünümü ekle.
3. **Teknofest Uzmanlık Senaryoları (`sim/sim_scenarios.js`, `sim/sim_ui.js`):**
   - Mevcut `1..7` senaryo sıralamasını ve `tests/test_scenarios_e2e.mjs` uyumluluğunu **bozmadan** şu yeni eğitim senaryolarını ekle:
     - `dead_stick`: Havada motor kesmesi sonrası en iyi süzülüş oranıyla piste acil iniş.
     - `hand_launch_drill`: `hand_launch` başlangıcında stall sınırına düşmeden güvenli tırmanış ve rota oturumu.
     - `deep_stall_recovery`: Yüksek hücum açısında kuyruk gölgelenmesi / T-kuyruk deep-stall kurtarma eğitimi.
     - `single_engine_circuit`: Çift motorlu profilde tek motor kaybında yön/yatış trimiyle meydan turu tamamlama.
4. **Özel Rüzgar, Rüzgar Makası (Wind Shear) & İsteğe Bağlı Termik (`sim/sim_physics.js`, `sim/sim_ui.js`):**
   - Mevcut rüzgar presetlerini koruyarak `0–18 m/s` hız ve `0–359°` yön kaydırıcıları, pist son yaklaşmasında alçak irtifa rüzgar makası profili ve isteğe bağlı termik kaldırıcı modunu ekle.
5. **Saha UKB & LAN Ergonomisi (`ukb_config.py`, `ukb_rc_ui.js`, `sim_rtx.py`):**
   - `plainFlightController/` klasörüne **hiç dokunmadan**, `ukb_config.py` / `ukb_rc_ui.js` içindeki `Config.hpp` dışa aktarıcısına `MODEL_TYPE` seçici ekle (`PLANE_FULL_HOUSE_V_TAIL`, `PLANE_FULL_HOUSE`, `PLANE_V_TAIL`, `PLANE_FLYING_WING`, `PLANE_RUDDER_ELEVATOR`, `PLANE_ADVANCED_RUDDER_ELEVATOR`).
   - `sim_rtx.py` başlatıcısına `--local-only`, `--allow-lan-ukb`, `--url` bayrakları ve başlangıçta erişilebilir ağ/yerel adres özeti ekle.

### Koruma & Doğrulama Kuralları (Zorunlu)
- **Korunan Dosyalar:** `plainFlightController/` altı (`88` dosya) asla değiştirilmez. Geriye dönük uyumluluk (`VTailFlightSim`, `VTailRenderer`, 28 anahtarlı `GET /data`, eski profiller ve `1..7` senaryoları) korunur. Harici CDN URL'i eklenmez.
- **Zorunlu Test Kapıları:** Teslim öncesi `node --test`, `python -m unittest discover -s tests -p "test_v11*.py"`, `python -m unittest discover -s tests -p "test_rc*.py"` ve `python -u tests/run_e2e.py --mode full --tier all` sıfır hata ile geçilmelidir.
- **Git Yazarı:** Commit yetkisi verildiğinde yazar kesinlikle `Emir-Gemici <yunusgemici2007@gmail.com>` olur; `Co-authored-by` eklenmez.

### v1.3 uygulama ve doğrulama · 2 Aralık 2026, 21.01 TSİ

**Yerel uygulama hazır. Sürüm kabulü açık.** Çalışma ağacı v1.2 `2dbfdb1` tabanındadır. Son tam E2E denemesinde 146 testin 92’si geçti, 54 tarayıcı testi başlayamadı. Güncel sayımlar [tests/full_report.json](tests/full_report.json) dosyasındadır.

- **Kara kutu.** Fizik motoru 10 Hz’de son 6.000 örneği saklar. Temas veya kırım, örnekleme aralığını beklemeden bir kayıt ve ayrı bir uçuş özeti oluşturur. İnişten sonraki taksi bu özeti korur. Uçuşu sıfırlamak kaydı temizler. Paneldeki TAS, irtifa ve AoA grafiklerinin yanı sıra JSON/CSV dosyalarında CAS, yatış, yunuslama, nZ, temas hızı, akım, gerilim ve kumanda çıkışları bulunur.
- **Hangar.** Pistte DISARMED durumundayken 4 tuşu yakın görünümü seçer. Açı kaydırıcısıyla uçağın çevresinde dönülebilir. Seçilen uçak geometrisi ile mikser çıkışları kullanılır. Flaplı profilde F/G üç konum arasında geçer. ARM veya pistten ayrılma takip kamerasına döndürür.
- **Dersler.** 8–11. sıralarda motorsuz acil iniş, elden fırlatma, T-kuyruk derin stall kurtarması ve tek motorla meydan turu bulunur. Motor arızası ders boyunca uygulanır. Gerektiğinde ders geçici olarak T-kuyruk veya çift motor seçer. Simülatör seçilen uçak profilini ders bitiminde başka bir derse geçerken geri yükler. Tek motor turunda beş kapının ardından piste iniş gerekir.
- **Hava.** Özel hız 0–18 m/s ve akış yönü 0–359° aralığındadır. Rüzgâr makası yatay akışı en alt 30 metrede azaltır. İsteğe bağlı termik pist merkezinin 45 m doğusundadır. İki etki de başlangıçta kapalıdır.
- **Saha araçları.** UKB sekmesinde altı `MODEL_TYPE` seçeneği önizleme, Config.hpp parçası indirme ve profil kaydında kullanılabilir. Başlatıcı `--local-only`, `--allow-lan-ukb` ve `--url` seçeneklerini destekler. Çalışan sunucunun erişim ayarı istekle çelişirse gerekçeyi bildirir.

**Çalıştırılan kontroller**

- `node --test --test-isolation=none "sim/*.test.mjs"` → **116/116**, çıkış 0. Yeni yedi test halka tampon taşmasını, temas örneğini, grafik çizim çağrılarını, indirilen dosya içeriğini, rüzgâr alanını, hangarı ve ders koşullarını kapsar. Canlı fizik döngüsünde T-kuyruk kurtarması ve elden fırlatma 100/100 puana ulaştı. Proje kökünden yalın `node --test` bu Windows oturumunda alt süreç başlatırken `spawn EPERM` döndürdü. Kökte otomatik keşif ayrıca `tmp/publish-*` altındaki eski ve eksik çalışma kopyalarını buluyor.
- Python unittest grupları `test_v11*.py` **3/3**, `test_rc*.py` **4/4**, `test_v13*.py` **3/3**. Python derleme kontrolü çıkış 0. UKB testi her koşu için ayrı bir geçici JSON dosyası kullanıyor.
- Tam E2E sonucu **19 sunucu + 62 fizik + 11 senaryo geçti**, 0 başarısız, 0 atlanan, **54 çalıştırılamayan**, çıkış **1**. Playwright sürücüsünün Windows IPC kanalı kurulurken `WinError 5` oluştu. Bu koşuda tarayıcı FPS’i ve JS/WebGL/ağ hata sayıları ölçülemedi. Statik taramada `cdn_violations=0`.
- İzole HTTP sunucusunda `/`, `/data` ve yeni kara kutu/debrief modülleri dahil kontrol edilen simülatör dosyaları HTTP 200 verdi. `/data` 28 anahtar döndürdü. Firmware koruma kontrolü iki ölçümde de `ok=True`, `tracked_count=88`, `untracked=[]`, `max_pfc_mtime=1795956020.1975756` verdi.

**Antigravity / Neon için devam promptu**

> Mevcut yerel v1.3 değişiklikleriyle çalış. Playwright ve Chromium’un başlatılabildiği Windows oturumunda `python -u tests/run_e2e.py --mode full --tier all --json tests/full_report.json` çalıştır. Tarayıcıda hangara 4 ile girip ARM geçişini, iniş sonrası Canvas grafiğini ve iki indirmenin içeriğini, yeni dersleri ve MODEL_TYPE önizlemesini kontrol et. Gözlenen sonuçları bu bölüme işle. Sürüm kabulü için 146/146 geçiş, sıfır çalıştırılamayan test, sıfır CDN ihlali ve temiz firmware koruma sonucu gerekir.

### v1.3 Antigravity Tarayıcı Doğrulaması ve Sürüm Kabulü · 2 Aralık 2026

**Sürüm Kabulü: ONAYLANDI (v1.3 KABUL EDİLDİ).**

- **Tam 4 Katmanlı E2E Paketi (`run_e2e.py --mode full --tier all --json tests/full_report.json`):** `exit_code=0` · **`146 / 146 PASS`** (`test_server_api.py` 19/19, `test_physics_e2e.mjs` 62/62, `test_scenarios_e2e.mjs` 11/11, Playwright WebGL2 `test_browser_e2e.py` **54/54** `276.586s`, `0` fail, `0` skipped, `0` not_run). `playwright_probe.ok=True`, `webgl2.hasWebGL2=True` (`WebGL 2.0 (OpenGL ES 3.0 Chromium)` / `WebKit WebGL`).
- **Statik & Firmware Koruma Kontrolleri:** `py_checked=8`, `js_checked=29`, `cdn_violations=0`, `pfc_tracked_files=88` (`plainFlightController/` tamamen dokunulmamış).
- **Birim Testleri:** `node --test --test-isolation=none sim/*.test.mjs` (**`116 / 116 PASS`**, çıkış 0); `py_compile` çıkış 0; Python unittest `test_v11*.py` (**3/3**), `test_rc*.py` (**4/4**), `test_v13*.py` (**3/3**) -> **`10 / 10 OK`**.
- **Canlı Chromium v1.3 Fonksiyon Doğrulaması (0 konsol hatası, 0 sayfa hatası, 0 HTTP>=400, 0 harici istek):**
  - **Hangar & Flap Kontrolü:** Pistte `DISARMED` iken `[data-camera="hangar"]` etkin; `4` tuşu hangar kamerasını ve `#simHangarHint` panelini açtı, `#simHangarAngle=-120` uygulandı; `hasFlaps` açıkken `F/G` `%0 → %50 → %100 → %50` geçti; `T` (`ARM`) sonrası kamera otomatik olarak `chase`'e dönüp hangar düğmesi devre dışı kaldı.
  - **Saha Dersleri (8–11):** `dead_stick` motor arızasını `0,0` olarak kilitledi; `hand_launch_drill` yüklendi; `deep_stall_recovery` geçici T-kuyruk bildirimi (`"Bu ders için geçici T-kuyruk düzeni."`) gösterdi; `single_engine_circuit` arızayı `0,1` olarak kilitledi; `free`'ye dönüşte kısıtlar ve geçici bildirim temizlendi.
  - **Özel Rüzgâr / Makas / Termik:** `12.5 m/s` ve `245°` sürgüleri `#simWind` değerini `custom`'a çekti, `#simShear` ve `#simThermal` onay kutuları doğrulandı.
  - **Kara Kutu & Debrief + Dışa Aktarım:** `airborne` dalış temasında (`Kırım · 3.6 sn · Dikey temas hızı 24.14 m/s · 37 örnek`) `#simDebrief` açıldı; Canvas 2D (`853×246`, `15414` çizili piksel) 3 eğriyi çizdi; `SuperNova-ucus-3.6.json` (`37` örnek; `tasMs`, `casMs`, `altitudeM`, `aoaDeg`, `rollDeg`, `pitchDeg`, `nZ`, `currentA`, `voltageV`, `contactSinkMs`) ve `SuperNova-ucus-3.6.csv` (`37` satır) doğrulandı.
  - **UKB `MODEL_TYPE` Önizleme & Export:** `#secRc` altında `6` model tipi listelendi, `#ukbHppPreview` üzerinde `PLANE_FLYING_WING` ve `PLANE_FULL_HOUSE` canlı güncellendi ve `/ukb_config/export_hpp?model_type=PLANE_FLYING_WING` HTTP `200` döndürdü (`test_v11_lan_and_ukb.py` geçersiz `model_type=bad` için HTTP `400` doğruladı).

---

## SuperNova v1.2 Özet Raporu · İlk İlkelerden Donanım & Çoklu Gövde Platformu · 2 Aralık 2026

- **Yeni Fizik & Hesaplama Katmanı (`sim/sim_airframe_calc.js`):** `computeIsaAtmosphere`, `solveBrushlessPropPoint` (LiPo voltaj çökmesi + ESC akım limiti + `KV`/`Rm` + pervane çap/hatve/pal `CT/CP`), `deriveAeroFromGeometry` (Helmbold, Raymer/Shevell `oswaldE`, bileşen `cd0`, statik stabilite payı) ve `computeAirframeSummary`; 7 hazır Teknofest profil şablonu (`AIRFRAME_TEMPLATES`), 7 kuyruk (`v_tail`, `t_tail`, `conventional`, `cruciform`, `twin_boom`, `flying_wing`, `inverted_v_tail`), 4 motor yerleşimi (`twin_wing`, `single_tractor`, `single_pusher`, `twin_pusher`), 4 kanat planformu, 4 kanat ucu tipi, 4 gövde formu, 3 yüzey kaplaması, 3 iniş takımı (`tricycle`, `taildragger`, `belly_handlaunch`) ve `hand_launch`.
- **Simülasyon & 3B Görselleştirme (`sim_propulsion.js`, `sim_aero.js`, `sim_gear.js`, `sim_physics.js`, `sim_renderer.js`, `sim_controls*.js`, `sim_ui.js`, `sim_styles.css`):** Tek motor tork/P-faktörü/kayma akışı, iticilerde sıfır kanat propwash'ı, T-kuyruk deep-stall, ters-V ters yatış/sapma kuplajı, 3 kademeli flap (`KeyF`/`KeyG`), eleron diferansiyeli, ek faydalı yük (`payloadMassKg`) ve gövde altı pod sürüklemesi, canlı batarya `mAh` tüketimi, bağımsız L/R pervane dönüşü/Dead-Stick `0,0` ve profil kartı altında gerçek zamanlı türetilmiş mühendislik özeti (`#simDerivedBox`) ile Türkçe eğitim uyarıları.
- **Doğrulama (`v1.2`):** `python -u tests/run_e2e.py --mode full --tier all` -> **`146 / 146 PASS`** (`cdn_violations=0`, Playwright WebGL2 `54/54`), `node --test` -> **`109 / 109 PASS`**.

---

## Arşivlenmiş Emir · v1.2 Çoklu Gövde & Pilot Özel Araç Eğitim Platformu · 2 Aralık 2026

**Başlangıç Referansı:** `main` (`a4e5ad8` + bu `HANDOFF.md` güncellemesi). Mevcut `v1.1` kararlı sürümünü bozmadan simülatörü, **pilotların kendi gerçek sabit kanatlı araç geometrileriyle antrenman yapabileceği çoklu gövde / kuyruk / motor / iniş takımı eğitim platformuna (`v1.2`)** yükselt.

### 1. Çoklu Kuyruk Konfigürasyonları (`tailType` — Fizik + Mikser + 3B Model)
`sim_physics.js` (`DEFAULT_AIRCRAFT_PARAMS`, `VTailFlightSim`), `sim_aero.js` (`evaluateTailForce`, `evaluateAirframeAero`) ve `sim_renderer.js` (`VTailRenderer`) içine `tailType` parametresini ekle (varsayılan: `v_tail`):
- **`v_tail` (Varsayılan):** Mevcut 2 panelli V-kuyruk (`vTailDihedralDeg`, `vTailElevatorMix`, `vTailRudderMix`) fiziği ve `getVTailHingeTransform` 3B modeli birebir korunur.
- **`t_tail` (T-Kuyruk):** Yatay stabilize dikey stabilize tepesinde modellenir. Normal uçuşta düşük kanat downwash maruziyeti, dikey stabilize uç plakası (end-plate) etkisiyle yüksek yön kararlılığı (`Cn_beta` / `Cn_r` artışı) ve yüksek hücum açısında kanat izinin yatay stabilizeyi örtmesiyle gerçekçi **Deep Stall** (elevatör otorite kaybı ve geç toparlanma karakteri) uygulanır. 3B sahnede üst yatay stabilize + ayrı elevatör ve altta ayrı dikey dümen hareket eder.
- **`conventional` (Konvansiyonel `+` Kuyruk):** Gövde ekseninde ayrı yatay stabilize (elevatör) ve dikey stabilize (dümen). Tek burun motorlu (`single_tractor`) kurulumda kuyruk yüzeyleri pervane slipstream akımından yararlanır.
- **`cruciform` (Haç Kuyruk):** Yatay stabilize dikey stabilizenin ortasında konumlanır; konvansiyonel ve T-kuyruk arasında yer açıklığı ve deep-stall karakteri sergiler.
- **`twin_boom` (Çift Bomlu H-Kuyruk):** İki paralel kuyruk bomu, çift dikey stabilize/dümen ve iki bomu birleştiren yüksek köprü yatay stabilize/elevatör; özellikle itici motorlu (`single_pusher`) Teknofest/keşif İHA'ları için.
- **`flying_wing` (Uçan Kanat / Delta):** Kuyruksuz konfigürasyon (`elevonMix`); gövde arkası yerine kanat firar kenarındaki çift yüzeyin **Elevon mikseri** (`leftElevon = clip(pitch + roll)`, `rightElevon = clip(pitch - roll)`) ile sürülmesi, kanat ucu winglet stabilitesi, daha düşük `Cm_q` pitch sönümü ve ağırlık merkezi (`CG`) kaymalarına karşı yüksek hassasiyet.

### 2. Çoklu Motor / İtki Dizilimi (`motorLayout` — `sim_propulsion.js` + `sim_renderer.js`)
`sim_propulsion.js` (`evaluateTwinPropulsion`, `solveCruiseTrimThrottle`) ve `sim_renderer.js` içine `motorLayout` ekle (varsayılan: `twin_wing`):
- **`twin_wing` (Varsayılan):** Çift kanat üstü ters dönen motor (mevcut tork iptali, diferansiyel yalpa ve tek motor arızası desteği korunur).
- **`single_tractor` (Tek Burun Motoru):** Burunda tek motor/pervane; tam gaz ve tırmanışta gerçekçi **pervane tork tepkisi (roll torque)**, yüksek hücum açısında **P-faktörü**, dikey kuyruğa çarpan **spiralling slipstream** nedeniyle kalkışta sola çekme (sağ dümen düzeltmesi gerektiren) ve ani yunuslama/sapmada jiroskopik presesyon.
- **`single_pusher` (Tek Arka İtici Motor):** Gövde arkasında veya bomlar arasında itici motor; FPV kamerasında temiz ön görüş alanı, itki hattına göre pitch momenti (uygunsa itici yönünde ters pervane dönüşü).

### 3. Kanat Geometrisi, Flap, İniş Takımı ve Ağırlık Merkezi (CG)
- **Kanat Yerleşimi ve Şekli (`sim_aero.js` + `sim_renderer.js`):**
  - `wingMount`: `'high' | 'mid' | 'low'` (3B gövde montaj yüksekliği + sarkaç/dihedral roll kararlılığı `Cl_beta` düzeltmesi).
  - `wingDihedralDeg`: `-5° .. +10°` ve `wingSweepDeg`: `0° .. 35°` (aero şerit `y` / `x_ac` dağılımı ve 3B kanat geometrisi ile uyumlu).
- **Flap Sistemi (`hasFlaps`, 3 kademe: `%0 / %50 / %100`):**
  - Kanat içi flap şeritlerinde ek kaldırma (`ΔC_L`), parazit/form sürüklemesi (`ΔC_D`) ve yunuslama momenti (`ΔC_m_flap`) artışı.
  - 3B modelde iç flap panellerinin ayrı hareket etmesi.
  - `sim_controls.js` / `sim_controls_ui.js` / `sim_ui.js` üzerinden klavye, gamepad ve gerçek RC (`CH6`) ile flap kademe kontrolü/tuş ataması.
- **İniş Takımı Türü (`gearType` — `sim_gear.js` + `sim_renderer.js`):**
  - `tricycle` (Varsayılan — burun tekerlekli 3 nokta).
  - `taildragger` (Kuyruk tekerlekli: pistte pozitif burun-yukarı oturuş açısı, arka kütle merkezi nedeniyle kalkış/iniş koşusunda **ground-loop** eğilimi ve dikey/düşey rudder disiplini).
  - `belly_handlaunch` (İniş takımsız gövde inişi: sürtünmeli karın kayağı kontağı, çimde/pistte kısa duruş ve el/mancınık fırlatma kalkışı).
- **Ağırlık Merkezi Kaydırma (`cgOffsetMacPct`: `-10% .. +12% MAC`):**
  - `Cm_alpha` ve kontrol/trim otoritesini fiziksel olarak değiştirir (`+` geriye kaydıkça kararlılık düşer, aşırı pozitifte kararsız davranış).
  - Profil formu ve karşılaştırma tablosunda canlı hesaplanan **Statik Marj (%)** (`(X_np - X_cg) / MAC * 100`) gösterilir.

### 4. Hazır Eğitim Filosu (6 Yerleşik Şablon) & Geriye Dönük Uyumluluk (`sim_ui.js`)
Uçak profilleri bölümüne tek tıkla yüklenebilir hazır şablon seçici ekle:
1. `SuperNova Çift Motor V-Tail (Varsayılan)` (`v_tail` + `twin_wing` + `tricycle`)
2. `Üstten Kanat T-Kuyruk Trainer` (`t_tail` + `single_tractor` + `high` + `tricycle`)
3. `Klasik Konvansiyonel Trainer` (`conventional` + `single_tractor` + `high` + `tricycle` + flap)
4. `Teknofest Çift Bomlu İtici İHA` (`twin_boom` + `single_pusher` + `high` + `tricycle` + flap)
5. `Uçan Kanat / Delta (El Fırlatma)` (`flying_wing` + `single_pusher` + `belly_handlaunch`)
6. `Alttan Kanat Akrobasi Taildragger` (`conventional` + `single_tractor` + `low` + `taildragger`)

Eski `v1.0` / `v1.1` JSON içe aktarmaları ve tarayıcı `localStorage` profilleri, yeni alanlar eksik olduğunda otomatik olarak varsayılan V-Tail değerlerini tamamlamalıdır.

### 5. Pilot Eğitim İnovasyonları
- **El Fırlatma (Hand Launch) Başlangıcı (`sim_ui.js` / `sim_physics.js`):** `Başlangıç` seçicisine `Pist` ve `Havada` yanına `El Fırlatma` (~12 m/s ileri hız, `+15°` yukarı yunuslama, `1.8 m` irtifa) eklenir; `belly_handlaunch` veya ağır araçlarla düşük hız kalkış kurtarma eğitimi sağlar.
- **Arıza Eğitimine Tam Motor Kesintisi & Rastgele Arıza:** `Sol Motor Arızası` / `Sağ Motor Arızası` seçeneklerine **Tam Motor Kesintisi (Dead-Stick / Süzülüş)** (`0,0`) ve uçuş içi **Rastgele Motor Arızası (5–20 sn gecikmeli)** eklenir (`sim_ui.js` / `sim_physics.js`).
- **Uçuş Kara Kutusu (Blackbox) & Debrief Paneli (`sim_ui.js` + saf Canvas 2D):** Simülasyon adımında halka tampon (ring buffer) ile hava hızı, irtifa, AoA, yatış, `g` yükü ve tekerlek dokunuş dikey hızı kaydedilir; uçuş/iniş/kırım sonrası saf Canvas 2D grafik olarak çizilir ve **JSON / CSV dışa aktarma** butonları sunulur.
- **Özel Rüzgar Hızı/Yönü & Rüzgar Makası (Wind Shear):** Hazır rüzgar profillerine ek olarak özel rüzgar hızı (`0–18 m/s`), rüzgar yönü (`0–359°`) ve alçak irtifada yön/şiddet değiştiren **Rüzgar Makası** (`windShear`) seçeneği (`sim_atmosphere.js` / `sim_ui.js`).
- **Hangar / Yüzey Kontrol Kamerası (`sim_renderer.js` / `sim_ui.js`):** Pistte `DISARMED` iken pilotun kumanda çubuklarıyla tüm kontrol yüzeylerinin (aileron, V-tail/T-kuyruk/konvansiyonel/H-kuyruk, elevon, flap) yönünü uçuş öncesi gözle doğrulayabileceği yakın yörünge/kuyruk kontrol kamerası (`4 · Hangar / Yüzey Kontrol`).
- **`ukb_config.py` `MODEL_TYPE` Desteği:** Real-flight `Config.hpp` dışa aktarımında firmware'de zaten tanımlı olan sabit kanat model tiplerini seçilebilir yap (`PLANE_FULL_HOUSE_V_TAIL`, `PLANE_FULL_HOUSE`, `PLANE_V_TAIL`, `PLANE_FLYING_WING`, `PLANE_RUDDER_ELEVATOR`, `PLANE_ADVANCED_RUDDER_ELEVATOR`). *(`plainFlightController/` dosyalarına asla dokunma!)*
- **`sim_rtx.py` CLI Geliştirmesi:** `--local-only`, `--allow-lan-ukb` ve uzak/özel sunucu için `--url <http://...>` bayraklarını destekle; sunucu başlatıldığında varsa konsola yerel ve LAN paylaşım linklerini yazdır.

### 6. Değişmez Koruma Kuralları & Zorunlu Doğrulama Kapıları
1. **`O:\SuperNova\plainFlightController\` KESİNLİKLE DOKUNULMAZ** (88 izlenen dosya bayt düzeyinde aynı kalır).
2. **Çevrimdışı & Sıfır CDN:** `imu_web.py`, `sim/*` ve `tests/*` içinde hiçbir harici `http://` veya `https://` URL bulunmaz; tüm grafik/ses/kara kutu çizimi yerel WebGL2 + Canvas 2D + Web Audio API ile çalışır.
3. **Geriye Dönük Uyumluluk:** `VTailFlightSim`, `VTailRenderer` sınıf adları/API'leri, 28 alanlı `GET /data`, mevcut sekiz `POST` ucu + `v1.1` LAN/`/ukb_config` uçları, varsayılan SuperNova V-Tail profili ve LAN/UKB `localhost` yazma kilidi tam korunur.
4. **Git Yazar Kuralı:** Commit ve push yapılabiliyorsa yazar/committer KESİNLİKLE `Emir-Gemici <yunusgemici2007@gmail.com>` olmalıdır (`Co-authored-by` veya Codex imzası eklenmez); yetki engeli varsa değişiklikler temiz bırakılır ve `HANDOFF.md`'ye raporlanır.
5. **Test & Dokümantasyon Kapısı:**
   - Yeni eklenen her özellik (tüm `tailType` aerodinamik/Deep Stall/elevon mikser testleri, `single_tractor`/`single_pusher` itki/tork/P-faktörü testleri, flap `ΔC_L/ΔC_D`, `taildragger`/`belly_handlaunch` iniş takımı, `CG`/Statik Marj, El Fırlatma, Blackbox, Hangar kamerası, `ukb_config` `MODEL_TYPE`, `sim_rtx.py` CLI) için otomatik birim ve E2E testleri yazılmalıdır.
   - Tüm doğrulamalar çalıştırılıp 0 hata hedeflenir ve gerçek sonuçlar kaydedilir:
     - `python -m py_compile imu_web.py ukb_config.py sim_rtx.py`
     - `node --test --test-isolation=none O:\SuperNova\sim\sim_physics.test.mjs O:\SuperNova\sim\sim_scenarios.test.mjs O:\SuperNova\sim\sim_renderer.test.mjs O:\SuperNova\sim\sim_flight_regressions.test.mjs O:\SuperNova\sim\sim_audio.test.mjs O:\SuperNova\sim\sim_gamepad.test.mjs O:\SuperNova\sim\sim_controls.test.mjs` (+ yeni yazılan test dosyaları)
     - `node O:\SuperNova\tests\test_physics_e2e.mjs` ve `node O:\SuperNova\tests\test_scenarios_e2e.mjs`
     - `python -m unittest discover -s O:\SuperNova\tests -p "test_*.py" -v`
     - `python O:\SuperNova\tests\run_e2e.py --mode full --tier all` (Playwright/Windows erişim engeli varsa açıkça not edilip kalan tüm katmanlar 0 hata ile doğrulanır).
   - İş bittiğinde `README.md` (`v1.0 = 28 Kasım 2026`, `v1.1 = 2 Aralık 2026`, yeni `v1.2` tarihi ve güncellenen kontrol/özellik tablolarıyla) ve `HANDOFF.md` ölçülen gerçek sonuçlarla güncellenir.

## SuperNova v1.1 · Modüler 6DOF Motor v2.0, LAN Erişimi, Simülasyon Kontrol & Gerçek Uçuş UKB · 2 Aralık 2026

**Tüm bilinen hatalar giderildi ve v1.1 doğrulamasından eksiksiz geçildi.**

- **Önceki hataların kalıcı çözümü:**
  - **Stall toparlanması (108/108 geçiş):** `sim_aero.js` içinde çift sayılan stall-sonrası adverse yaw düzeltildi ve stall-sonrası yön kararlılığı güçlendirildi. Hem `29 N/motor` (54/54) hem `290 N/motor` (54/54) profillerinde tüm yatış yönleri (`−15° / 0° / +15°`) ve kurtarma eylemleri (`PASS_THROUGH` bırakma, `SELF_LEVELLED` nötr çubuk, burun indirme) geçiyor.
  - **290 N/motor düz uçuş hızı (~286 km/sa):** `sim_propulsion.js` içinde Rankine-Froude aktüatör disk momentum korunumu (`propPitchIn = 0` otomatik modda statik itkiyle tutarlı çıkış hızı) uygulanarak 290 N/motor profilinde 130–150 km/sa yapay tavanı kaldırıldı (~286 km/sa düz uçuş); fiziksel hatve/RPM girildiğinde ise geometrik hatve hızı bağımsız sınırı koruyor.
  - **Havada başlangıç gazı:** `sim_ui.js` sabit `%35` yerine `sim.getTrimThrottle(airspeed)` ile profilin gerçek seyir denge gazını (`~%62`) yüklüyor.
  - **Teknofest Savaşan İHA (Senaryo 6):** `sim_scenarios.js` içine 21 m/s hızla uçan turuncu rakip İHA rotası, 15–180 m / ±18° yanal / ±14° düşey görüş konisi ve 4,0 sn kesintisiz HUD kilitlenme mantığı (`KİLİTLENDİ ✓`, 100/100) eklendi; `level` koruma dersi 7. senaryo olarak korundu.
- **v1.1 Modüler İnovasyonlar:**
  - **6DOF Fizik Motoru v2.0:** `sim_propulsion.js`, `sim_aero.js` (10 şeritli kanat + Wieselsberger yer etkisi + 2 panelli V-kuyruk), `sim_atmosphere.js` (MIL-F-8785C Dryden doğrusal+dönel türbülans), `sim_gear.js` (3 tekerlekli Coulomb iniş takımı), `sim_physics.js` (Lie-Grubu RK4 entegratörü, koşullu anti-windup PIDF) ve kokpitte sol/sağ **tek motor arızası** eğitimi ile canlı `W` / stall `%` göstergeleri.
  - **Aynı Ağdan (LAN) Çoklu Erişim (`imu_web.py`):** Varsayılan `0.0.0.0:8765` yayını, `/network_info`, kopyalanabilir `LAN:` üst çubuk rozeti, `--local-only` / `--allow-lan-ukb` bayrakları ve varsayılan `localhost`-only donanım yazma kilidi (LAN istemcilerine `403`).
  - **Simülasyon İçi Kontrol Özelleştirme (`sim_controls.js`, `sim_controls_ui.js`, `sim_gamepad.js`):** Eğitim için klavye tuş atama yakalayıcısı, PS5 DualSense / Xbox eksen-düğme atama, deadzone/expo ve merkez/sınır kalibrasyonu ile simülasyona özel RC kanal eşlemesi.
  - **Gerçek Uçuş UKB Yapılandırması (`ukb_config.py`, `ukb_rc_ui.js`):** `Modlar & Kumanda` sekmesinde `CH5–CH8 (AUX1–AUX4)` anahtar/mod eşlemesi (`PASS_THROUGH, RATE, SELF_LEVELLED, ACRO_TRAINER, PROP_HANG`), çakışma engelleme, canlı 6 maddelik Pre-Flight güvenlik kontrol listesi ve `Config.hpp` C++ kod dışa aktarma.
- **v1.1 Doğrulama Sonuçları (Son Düzenlemeler Sonrası Gözlenen):**
  - **Tam E2E Paketi (`run_e2e.py --mode full --tier all`):** **146 / 146 PASS** (`test_server_api.py` 19/19, `test_physics_e2e.mjs` 62/62, `test_scenarios_e2e.mjs` 11/11, `test_browser_e2e.py` 54/54 Playwright WebGL2, `py=7 js=24`, `cdn_violations=0`, `plainFlightController/` koruma `ok=True / 88 dosya dokunulmadı`).
  - **Node Birim & Regresyon Paketleri:** **99 / 99 PASS** (`sim_physics`, `sim_scenarios`, `sim_renderer`, `sim_flight_regressions`, `sim_audio`, `sim_gamepad`, `sim_controls`).
  - **Donanım ACK & v1.1 API/LAN Testleri:** `test_rc_freshness.py` **4 / 4 OK**, `test_v11_lan_and_ukb.py` **3 / 3 OK**.
  - **Dokümantasyon:** `README.md` v1.0 (28 Kasım 2026) ve v1.1 (2 Aralık 2026) tarihleriyle, klavye / DualSense-Xbox / T8FB varsayılan kontrol tabloları ve LAN/Güvenlik Duvarı rehberiyle güncellendi.

## Neon’a son devir · 2 Aralık 2026

**M4 kapanışı açık.** Kullanıcı uçuş sırasında stall’dan toparlamanın eski sürümden daha zor olduğunu ve profil alanına 290 N girdiğinde yaklaşık 130 km/sa gördüğünü bildirdi. Son yerel düzeltme otomatik deneylerden geçti. Kullanıcının kendi kumandası ve profiliyle sonucu yeniden ürettiğine dair kayıt yok. Aşağıdaki sayısal sonuçlar, o uçuşun kaydı yerine kullanılamaz.

- **Nereden devam edilecek?** Ana çalışma ağacında 11 değiştirilmiş ve 3 yeni dosya var. Yerel `main` ve son alınan `origin/main` referansı `56b2392` üzerinde. Üç uygulama commit’i sırasıyla `a75f3a9`, `6d88185` ve `20b9b71`. Devir sırasında `git bundle verify` başarılı oldu. Paket ucu `20b9b71315863a02615255aa15e875d46c0a5aea`. Son yayın denemesinde Git ağ bağlantısı kurulamadı, GitHub entegrasyonu da yazma işlemine 403 döndürdü. Bu son devir notu paketten sonra çalışma ağacına eklendi. [Doğrulanmış Git paketi](tmp/SuperNova-kumanda-ucus-v2.bundle)
- **Hangi sonuçlar kesin?** 2 Aralık saat 14.49 TSİ raporunda 146 E2E testinden 92’si çalıştı ve geçti. Playwright sürücüsü `WinError 5` ile başlatılamadığı için 54 test çalıştırılamadı, çıkış kodu 1. Statik CDN ihlali 0. Ayrı Node koşusu 88/88, seri okuma ve kalibrasyon koşusu 4/4 geçti. Donanımda flaş kalıcılığı, fiziksel DualSense ve bu sürümün tarayıcıdaki JS/WebGL/ağ hata sayıları açık. [Son E2E raporu](tests/full_report.json)
- **Bilinen kabul farkı.** Altıncı ders sabit kapılarla irtifa ve istikamet korumayı puanlıyor. Tarayıcı testi `T4-08` hâlâ farklı bir görev metni bekliyor. Son koşuda bu test çalışmadı. Kapsam kararı ile gerçek test sonucunu ayrı kaydet. [Tarayıcı testleri](tests/test_browser_e2e.py)

### AGY’ye kopyalanacak prompt

> Neon, `O:\SuperNova` projesini devral. Değişiklik yapmadan önce HANDOFF.md ve TEST_INFRA.md dosyalarını baştan sona oku. Yerel değişiklikleri koru ve doğrulanmış v2 paketini başlangıç commit’i `56b2392` ile karşılaştır.
>
> Öncelik kullanıcının iki uçuş gözlemi. Aynı profil, kumanda kaynağı, pitch yönü, CH5 modu ve başlangıç koşullarında stall davranışını eski ve güncel sürümde tekrarla. İlk stall anından toparlanmaya kadar kumanda girişini, hücum açısını, yatışı, hava hızını ve irtifa kaybını kaydet. Hız karşılaştırmasında motor başına girilen statik itkiyi, gerçekten uygulanan profili ve 290 km/sa hesabının dayandığı verileri ayırt et. Önceki deneylerin koşulları ve ölçümleri hemen aşağıdaki bölümde.
>
> COM7 mevcutken T8FB kaydetme onayını, güç döngüsünden sonra kanal uçlarını ve simülatöre ulaşan kanalları doğrula. DualSense’i fiziksel olarak bağlayıp kaynak seçimi ve bağlantı kaybını dene. Playwright çalışabilen Windows oturumunda `python tests/run_e2e.py --mode full --tier all --json tests/full_report.json` komutunu çalıştır. `plainFlightController/` salt okunur kalmalı. Üç GCS sekmesini, 28 alanlı `/data` şemasını, sekiz POST ucunu, çevrimdışı çalışmayı ve UKB’nin Euler açı kontrolünü koru. Ölçümleri ve kalan engelleri bu dosyaya yaz. Yayın gerçekleşirse GitHub’daki `main` SHA’sını ayrıca doğrula.

## 2 Aralık 2026 · Sahadan gelen 290 N ve stall geri bildirimi

**Güncel sürüm, 8765 portunda sunuluyor.** Açık simülatör sekmesini yenileyince yeni profil alanları ve stall düzeltmesi yüklenir. T8FB ve gamepad değişiklikleriyle birlikte üç yerel commit [güncel Git paketinde](tmp/SuperNova-kumanda-ucus-v2.bundle) bulunuyor. Aşağıdaki önceki bölüm ilk iki commit’in ölçümlerini saklar.

**İtki.** Önceki form 200 N/motor ile sınırlıydı. Kullanıcı 290 girince değer ekranda kalıyor, model son geçerli profille çalışıyordu. Fizik motoru ve profil formu artık 1–500 N/motor aralığını paylaşıyor. Form geçersiz alanı belirtir ve geçerli düzenlemenin uçuşa uygulandığını gösterir. Karşılaştırma tablosu tam gaz düz uçuş tahminini ve pervane hatve hızını, telemetri ise anlık toplam itkiyi ve devri gösterir. Eski kayıtlar ve JSON dosyaları önceki pervane varsayımıyla açılır.

| Aynı 6 kg profil, aynı pervane | 29 N/motor | 290 N/motor |
|---|---:|---:|
| Durgun havada tam gaz verildikten 60 ms sonra motor başına itki | 28,61 N | 285,68 N |
| Aynı anda yatay hız | 0,42 m/s | 4,19 m/s |
| Tam gaz itki ve 1 g sürükleme dengesinden tahmini düz uçuş hızı | 132,3 km/sa | 150,2 km/sa |
| Varsayılan tam gaz pervane hatve hızı | 158,4 km/sa | 158,4 km/sa |

Hatve alanında 0, eski profillerdeki seyir hızına bağlı tahmini seçer. Girilen fiziksel hatve ve yüklü devir, bu tahminin yerini alır. Kullanıcının bildirdiği yaklaşık 290 km/sa, gerçek uçak için hesapladığı değerdir. Hesabın girişleri ve ölçülmüş uçuş verileri bu oturumda bulunmuyordu.

**Stall.** Önceki model, ilk kanat düşüşünde belirlediği yönde sürekli bir moment uyguluyordu. Yüksek hücum açısında aileronun sapma etkisi de ileri hava akışı azalmasına rağmen yüksek kalıyordu. Düzeltme ilk kopuş etkisini 0,8 s zaman sabitiyle azaltır. Süren dönmeyi anlık gövde hızları, yan kayma ve kumandalar belirler. UKB’nin açı kontrol denklemleri korunur.

| 120 m başlangıç irtifasında toparlama, 29 N/motor | Önceki iki commit | Güncel |
|---|---:|---:|
| CH5 SELF_LEVELLED ve nötr çubukla | 11/18 | 18/18 |
| Burun indirip CH5 ile düzleme | 12/18 | 18/18 |
| PASS_THROUGH, gaz kapalı ve çekişi bırakma | 18/18 | 18/18 |
| Çekiş sürerken yalnız karşı aileron, giriş ve 0,5 s sonraki yatış | 30,9° → 66,3° | 30,3° → 38,2° |

Deney iki giriş modu, −15°/0°/+15° başlangıç yatışı ve ilk stall’dan sonra 0,5/1,5/2,5 s çekiş içerir. Başarı için modelin havada kalması, en az 0,75 s boyunca stall dışında uçması, hücum açısının mutlak değerinin 13° altında ve hava hızının en az 17 m/s olması gerekir. CH5 denemelerinde yatışın mutlak değeri ayrıca 30° altında olmalıdır. Aynı 54 deney 290 N/motor profilinde de geçti. Nominal profilde en uzun CH5 toparlanması bu ölçüte göre 3,05 s sürdü. Bu deneyler gerçek uçak için bir kurtarma zarfı oluşturmaz. [Uçuş regresyonları](sim/sim_flight_regressions.test.mjs)

**Son doğrulama.** Node tek süreçte 88/88, bağımsız fizik E2E 62/62, senaryo E2E 11/11, API 19/19 ve seri bağlantı 4/4 geçti. Python derleme çıkışı 0. Canlı ana sayfa, veri ucu ve sekiz simülasyon dosyası 200 döndü. Firmware koruma kontrolü 88 dosyada geçti. Tam E2E koşusu 92 geçti, 0 başarısız, 0 atlanan, 54 çalıştırılamayan ve çıkış 1 verdi. Statik CDN ihlali 0. Windows, Playwright sürücü sürecini başlatmayı engelledi. [Tam rapor](tests/full_report.json)

**Antigravity’ye güncel devir**

> O:\SuperNova içinde bu bölümü ve TEST_INFRA.md’yi oku. Başlangıç 56b2392, ilk iki yerel commit a75f3a9 ve 6d88185. Üçüncü commit’i de içeren tmp/SuperNova-kumanda-ucus-v2.bundle dosyasını git bundle verify ile kontrol et. Çalışma ağacındaki düzenlemeleri koruyarak üç commit’i incele. Normal Windows oturumunda 146 testin tamamını, COM7’de kaydın güç döngüsünden sonra korunmasını ve fiziksel DualSense bağlantısını doğrula. GitHub yazma erişimi bulunan oturumda main dalını güncelle ve uzak SHA’yı raporla.

## 2 Aralık 2026 · Kumanda kalibrasyonu, DualSense ve uçuş modeli

**Yazılım yerelde çalışıyor.** 8765 portundaki GCS güncel kalibrasyon ekranını sunuyor. Tam E2E koşusunda 146 testin 92’si geçti. Playwright sürücüsü Windows erişim hatası verdiği için 54 tarayıcı testi çalışmadı. Fiziksel donanım doğrulaması ve GitHub yayını açık. [Tam koşu raporu](tests/full_report.json)

### Kumandanın kaydı ve kullanımı

ESP32 kanal uçlarını ve merkezlerini ölçüyor, kalibrasyonu uygulayıp kanalları GCS’ye iletiyor. Sunucu daha önce üç telemetri paketi gelince kaydetme isteğini bitiriyordu. Artık yalnızca eşleşen `RC_CAL_SAVE_ACK:1` flaş yazma onayı oluşturuyor. Ret, zaman aşımı, eski yanıt, kapalı bağlantı ve etkin kalibrasyonun bulunmaması ayrı ele alınıyor. Mevcut sekiz POST ucu ve 28 alanlı JSON sözleşmesi korunuyor. Son işlem sonucu `X-RC-Calibration` başlığında, etkin kanal kalibrasyonu ise mevcut telemetride bulunuyor.

- **T8FB.** Modlar & Kumanda sekmesinde kalibrasyonu başlatın. Çubuklar ile CH5 ve CH7’yi uçtan uca hareket ettirin. Gazı en alta, merkezli çubukları ortaya alın ve kaydedin. Ekran yetersiz kanal hareketini ve ESP32’nin onayını ayrı gösterir. Simülasyonda **Gerçek Kumanda** kaynağı UKB’nin düzeltilmiş kanallarını kullanır. Kaynak seçimi sayfa yenilendiğinde korunur.
- **PS5 DualSense ve standart eşlemeli gamepad’ler.** USB veya Bluetooth bağlantısından sonra bir düğmeye basıp **Gamepad** kaynağını seçin. Sağ çubuk yatış ve yunuslama, sol çubuk dümen, R2 gaz, L2 tekerlek frenidir. Çarpı/A düşük gazda ARM yapar. Bağlantı kaybında simülatör gazı keser, yeniden bağlanan kol yeni ARM komutu gerektirir. Fiziksel kol testi açık. [Giriş uygulaması](sim/sim_gamepad.js) · [Eksen ve bağlantı testi](sim/sim_gamepad.test.mjs)
- **Donanım durumu.** Canlı `/data` 28 alan döndürdü. `connected=false`, `has_rc=false` ve Windows seri port listesinde COM7 yoktu. Seri kayıt onayı sanal alıcı ile HTTP’den seri okuyucuya kadar doğrulandı. Gerçek ESP32’de güç döngüsünden sonra kaydın korunması saha doğrulaması bekliyor.

### Uçuş deneyleri

Aynı ölçüm programı, başlangıç commit’i `56b2392` ve güncel model üzerinde çalıştırıldı. Çubuk taramasında 25 m/s hızda 20 eşit aralık kullanıldı. Ardışık iki açısal tepki arasındaki fark tam kumanda tepkisinin binde birinden küçükse o aralık doygun sayıldı. Tablodaki katsayı ve açılar simülasyon çıktısıdır. Gerçek uçağın parametrelerini doğrulayacak pervane tezgâhı, rüzgâr tüneli veya uçuş kaydı bu çalışmaya dahil değildi. [Tekrarlanabilir ölçüm programı](tests/flight_measurements.mjs) · [Sayısal regresyonlar](sim/sim_flight_regressions.test.mjs)

| Deney | Önce | Sonra |
|---|---:|---:|
| Doygun çubuk aralığı, elevator / rudder | %65 / %50 | %0 / %0 |
| 15° / 45° / 70° V-kuyrukta yunuslama ivmesi, +10° hücum açısı, °/s² | −13,98 / −13,98 / −13,98 | −26,09 / −13,98 / −3,27 |
| Aynı kuyruk açılarında sapma ivmesi, 10° istikamet sapması, °/s² | −7,15 / −7,15 / −7,15 | −0,95 / −7,11 / −12,56 |
| Tam çekişte en yüksek hücum açısı, 2 s, varsayılan / 30 kg büyük profil | 53,76° / 5,35° | 49,12° / 44,75° |
| 40 m/s başlangıç, %15 gaz, 0,15 s sonra motor başına itki | 0,882 N | 0,000 N |
| Etkin sürükleme katsayısı, 45° / 70° / 88° | 0,442 / 0,406 / 0,382 | 0,732 / 1,268 / 1,430 |
| Düşük kaldırma eğimli profilde 8° / 9° / 10° için kaldırma katsayısı | 0,706 / 1,074 / 1,280 | 0,639 / 0,691 / 0,744 |
| Asimetrik stall, karşı ailerondan önce ve 0,5 s sonra yatış | 31,1° → 39,9° | 30,9° → 66,3° |
| İlk kare yükü, airborne / los_fig8 / stall_drill / approach / combat_lock, g | 1,004 / 0,462 / 0,388 / 0,321 / 0,501 | 1,004 / 1,004 / 1,005 / 1,003 / 1,004 |
| Yaklaşmada ilk dikey hız | 0,00 m/s | −1,05 m/s |
| Yan rüzgâr seçildiği anda ve ilk 0,1 µs sonrasında özgül fazla güç, m/s | −2,622 / −8,986 | −11,033 / −11,033 |
| 17 m/s başlangıç, sıfır gaz, ARM açık, teker koymadan 0,1 m/s altına kadar mesafe | 252,8 m | 72,6 m |

Kuyruk kolu ve panel alanı profil geometrisinden hesaplanıyor. Motorların ayrı itki katsayıları, kuyruk yüzeylerinin sürüklemesi ve dümenin ters yatış momenti uçuşa katılıyor. Model ile E-M tablosu aynı pervane eğrisini kullanıyor. Tekerlek freni klavyede B ile uygulanıyor. Kuaterniyon adımı üstel dönüş kullanıyor. 0,5 kg ve 80 m/s deneyinde 30 ve 480 Hz simülasyon sonuçları arasında yarım saniye sonunda 0,023 m/s hız ve 0,035° yatış farkı ölçüldü.

Seyir deneyi yeni pervanenin 25 m/s denge gazını kullanıyor (%62). SELF_LEVELLED deneyi uçaktan trim yunuslamasını istiyor, dönüş deneyi çekişten önce 55° yatışa ulaşıldığını ölçüyor. UKB’nin Euler açı hatalı SELF_LEVELLED ve FAILSAFE denklemleri korundu. Altıncı ders, Teknofest için sabit kapılarla gösterilen irtifa ve istikamet koridorunda kesintisiz dört saniyeyi puanlıyor. Koridordan çıkınca sayaç sıfırlanıyor.

### Doğrulama ve yayın

- Python derleme denetimi, `imu_web.py` ve `tests/e2e_lib.py` için çıkış 0. API testleri 19/19, seri bağlantı ve kalibrasyon 4/4.
- Node fizik, senaryo, çizim, ses, gamepad ve uçuş regresyonları aynı süreçte 85/85 geçti. Fizik ve çizim alt kümesi 45/45. Varsayılan çok süreçli Node komutunda Windows `spawn EPERM` döndürdü. Tek süreç seçeneği `--test-isolation=none`.
- Node E2E fizik 62/62, senaryo 11/11 geçti. Altıncı dersin `T1-F10-04` sözleşmesi geçti.
- Tam koşu 92 geçti, 0 başarısız, 0 atlanan, 54 çalıştırılamayan, çıkış 1. Playwright sürücüsünün başlatılması `WinError 5` ile engellendi. Statik dış CDN sayısı 0. Bu koşu için tarayıcı JS, WebGL ve ağ hatası sayıları ölçülemedi. [Koşu çıktısı](tests/full_report.json)
- Canlı HTTP testinde ana sayfa, `/data` ve sekiz JS/CSS dosyasının tamamı 200 döndü. Firmware kontrolü `ok=True, tracked_count=88, untracked=[]`. 88 dosyanın her biri `git cat-file --filters 56b2392:<yol>` çıktısıyla bayt düzeyinde eşleşti. En yeni firmware dosyasının zaman damgası `1795956020.1975756`.
- Başlangıçta ana çalışma ağacı temizdi. Ses düzeltmesi ve bitmiş Web Audio kaynağı regresyonu zaten `83656be` geçmişindeydi. Yeni çalışmalar için iki commit ayrı yerel Git deposunda hazırlandı. Ana deponun `.git` dizini oturuma salt okunur, GitHub bağlantısı yazma denemesinde HTTP 403 verdi. Taşınabilir iki commit paketi `tmp/SuperNova-kumanda-ucus.bundle` yolunda tutuluyor.

### Antigravity’ye devir metni

> O:\SuperNova altında önce HANDOFF.md’nin 2 Aralık bölümünü, ardından TEST_INFRA.md’yi oku. Referans başlangıç 56b2392. İki yerel commit’i içeren tmp/SuperNova-kumanda-ucus.bundle dosyasını git bundle verify ile doğrula. Çalışma ağacındaki düzenlemeleri koruyarak paketi ayrı bir dalda incele. Playwright çalışabilen Windows oturumunda tam 146 testi çalıştır. COM7 ve gerçek DualSense ile kaynak seçimini, ESP32 kaydetme onayını, güç döngüsü sonrası kanal uçlarını, pitch yönünü ve kol ayrıldığında gaz kesilmesini kontrol et. Firmware korumasını tekrar ölç. Sonuçları HANDOFF.md’ye işle, ardından yetkili GitHub oturumunda main dalına gönder ve uzak SHA’yı doğrula.

## Çevrimdışı uçuş sesi ve kalan üç fizik bulgusu · 1 Aralık 2026

Simülasyon sekmesindeki **Sesi aç** düğmesi yerel Web Audio sentezini başlatır. İki pervanenin sesi hesaplanan devri, hava akışı sesi hava hızını izler. Bina veya zemin kırımında tek bir çarpma sesi üretilir. Sekme gizlendiğinde veya ses kapatıldığında ses durur. Sıfırlama önceki çarpma sesini keser. [Ses motoru](sim/sim_audio.js) · [Ses testi](sim/sim_audio.test.mjs)

Önceki incelemede açık kalan **20, 21 ve 24** için model ve regresyonlar tamamlandı.

- **20 · V-kuyruk.** Her iki kuyruk yüzeyinin sapması gövdeye doğrudan kuvvet uygular. Yunuslama ve sapma momentleri aynı kuvvetten, 0,50 m moment koluyla üretilir. Kuvvet sınırı, sabit yüzey ile hareketli kuyrukçuk alanını ve yerel hava akışını kullanır. Karşıt kumanda darbelerinde ilk alt adımda doğrusal ve açısal tepkinin yön değiştirdiği doğrulandı.
- **21 · Motor ve pervane.** Devir zaman içinde değişir, itki devir oranının karesiyle ölçeklenir. Nominal hızlanma zaman sabiti 12 ms, yavaşlama zaman sabiti 120 ms seçildi. Bunlar simülatör varsayımlarıdır. Gerçek motor ve pervane üzerinde ölçüm gerekir. Emniyet kesmesinde motor itkisi sıfırlanır. Görsel ve ses kalan pervane devrini izler.
- **24 · Anlık yük.** Havada kütle veya kanat alanı değiştirildiğinde kuvvet örneği simülasyon saatini ilerletmeden yeniden hesaplanır. 6 kg'dan 12 kg'a geçişte yük aynı anda yarıya indi. Aynı durumda kanat alanını iki katına çıkarmak önceki yük değerini geri verdi. [Uçuş regresyonları](sim/sim_flight_regressions.test.mjs)

**Doğrulama.** Altı dosyalık Node koşusu 136/136 geçti. Python derlemesi çıkış 0, seri veri güncelliği testi 1/1 geçti. Canlı sunucu ana sayfa, 28 alanlı telemetri ve yedi JS/CSS dosyası için HTTP 200 döndürdü. Tam E2E koşusu 91 geçti, 1 başarısız, 54 çalışmadı, 0 CDN ihlali verdi. Altıncı ders sözleşmesine ait önceki `T1-F10-04` sonucu ve Playwright sürücüsünde Windows erişim engeli sürüyor. Ses durum geçişleri otomatik testle doğrulandı. Fiziksel hoparlör, tarayıcının etkin RTX adaptörü ve gerçek uçak verilerine karşı kalibrasyon ölçülmedi. [Tam yerel rapor](tests/full_report.json)

**Antigravity için devir istemi.** Çalışmaları `O:\SuperNova` içinde sürdür. Yeni değişiklikleri doğruladıktan sonra `Emir-Gemici/SuperNova_UKB-Simulator` deposuna da kaydet ve uzak commit kimliğini doğrula. Etkileşimli Windows oturumunda **Sesi aç** ile motor, hava akışı ve kırım sesini dinle. RTX seçimini “Etkin GPU” satırından kaydet. Kalibrasyonda ölçülmüş motor geçiş süresi ve uçuş telemetrisini kullan.

## Bina çarpışmaları, uçuş fiziği ve GPU doğrulaması · 1 Aralık 2026

**Pilotun gördüğü sonuç.** İki bina artık çizim ve fizik için aynı cephe, cam, taban ve çatı parçalarını kullanıyor. Motor, her fizik alt adımında uçağın gövdesi, kanadı, kuyruğu, iniş takımı ve motor gruplarının yaklaşık temas hacimlerini hareket boyunca tarıyor. Bina temasında uçuş saati ve hareket ilk temas anında duruyor, itki kesiliyor, uçak görüntüsünün yerini kısa bir patlama ve duman efekti alıyor. Ders hangi binaya çarpıldığını ve 0/100 puanı gösteriyor. Uçuş devam ederken önceden alınmış bir ders puanı varsa bina çarpışması sonucu onun yerini alıyor. Yeniden başlatınca kırım kaydı temizleniyor. [Harita ve çarpışma geometrisi](sim/sim_airfield.js) · [Uçuş regresyonları](sim/sim_flight_regressions.test.mjs)

**Ölçülen davranış.** Her iki cephe 30, 60 ve 240 Hz'de kontrol edildi. Çatı temasları 32,00 ve 40,00 m'de gerçekleşti. Kanat ucu teması, dar kanatla aynı konumdan açık geçiş, binaların arasından ve kısa çatının üzerinden geçiş ayrı ayrı doğrulandı. Testlerde bina teması iniş olarak kaydedilmedi. Yerde burun ve kuyruk teması da eklendi. Teker üzerinde yavaş sürtmede gövde ucunu zemin destekliyor.

**Önceki 16–30 listesinin durumu.**

- 16–19 ve 25–28 için gövde ve teker temasını, ileri/geri yönlendirmeyi, stall başlangıcını ve iniş kaydını kapsayan düzeltmeler uygulandı. Önceden frende +21,32 m/s² ölçülen doğuya hareket aynı koşulda artık −21,68 m/s². Tekerin normal yükü sıfırken ek yunuslama momenti oluşmadı. 42 ve 44 cm'den başlayan iki son yaklaşma da iniş kaydı üretti. Gövdenin darbe yükü ile stall göstergesinde kullanılan kanat yükü ayrı hesaplanıyor.
- 22, 23 ve 29 için dike yakın yönelim dönüşümü, sıfırlamada ani rüzgâr yönü ve yandan akışta indüklenmiş sürükleme hesabı düzeltildi. 30 için profil tablosu seçilen seyir hızı 1 g stall hızının altındaysa “Düz seyir mümkün değil” gösteriyor. Mevcut sayısal performans API’si teorik değeri döndürmeye devam ediyor.
- **20, 21 ve 24 açık.** V-kuyruk sapmasının doğrudan doğrusal kuvveti, motor/pervane hızlanma ve yavaşlama tepkisi ve kütle değiştiği anda yük göstergesinin güncellenmesi ayrıca ele alınmalı. Gerçek araca göre aerodinamik doğruluğu belirlemek için ölçülmüş itki/devir eğrileri ve karşılaştırılabilir uçuş kaydı gerekiyor.

**Görüntü ve RTX başlatma.** Pencere çerçeveleri ve çatılarla birlikte çizilen binalar güneş yönünde gölge düşürüyor. Zemin renk geçişleri ve asfalt yüzey ayrıntısı güncellendi. Intel sürücüsünde yapılan gerçek derleme, gökyüzü shader'ındaki `noise2` adının ayrılmış GLSL adıyla çakıştığını ortaya çıkardı. Yeniden adlandırma sonrası dört shader programının kaynakları aynı sürücüde başarıyla derlendi ve bağlandı. Bilgisayarda Intel Graphics ve NVIDIA GeForce RTX 5080 Laptop GPU (sürücü 621.40) algılandı.

Proje kökünde `python sim_rtx.py` komutu yerel sunucuyu kullanır veya gerekirse COM7 ile başlatır. Chrome veya Edge'i ayrı bir tarayıcı profiliyle, `--force-high-performance-gpu` seçeneğiyle doğrudan simülasyon sekmesinde açar. Ayrı profilin kendi yerel uçak profilleri bulunur. Kamera düğmelerinin altındaki “Etkin GPU” satırı tarayıcının bildirdiği kartı gösterir. Windows oturumu tarayıcı işlemini başlatmayı engellediği için canlı sekmede RTX seçimi, kare hızı ve görüntü kalitesi bu koşuda doğrulanamadı. [Başlatıcı](sim_rtx.py) · [Chromium GPU seçeneği](https://chromium.googlesource.com/chromium/src/+/HEAD/gpu/config/gpu_switches.cc) · [WebGL yüksek performans tercihi](https://registry.khronos.org/webgl/specs/latest/1.0/)

**Son doğrulama.** `python -m py_compile imu_web.py sim_rtx.py` çıkış 0. Beş dosyalık Node koşusunda 132/132 geçti. Seri veri güncelliği testi 1/1 geçti. Canlı `/`, 28 alanlı `/data` ve altı simülasyon dosyası HTTP 200 döndürdü. Altı dosyanın sunulan içeriği diskle birebir eşleşti. Tam E2E koşusunda 91 geçti, önceki altıncı ders testi `T1-F10-04` başarısız oldu, 54 tarayıcı testi `WinError 5` nedeniyle çalışmadı. Çıkış 1, statik CDN ihlali 0. [Tam rapor](tests/full_report.json)

**Antigravity için devir istemi.** Bina çarpışma ve 0/100 sonuç testlerini koru. Açık 20, 21 ve 24 numaralı bulguları ölçümle karşılaştır. Etkileşimli Windows oturumunda RTX başlatıcısını çalıştır, “Etkin GPU” değerini ve ölçülen kare süresini kaydet. Üç kamerada temas efektini ve sıfırlama sonrasını görüntüyle doğrula.

## Harita güncellemesi ve üçüncü uçuş fiziği incelemesi · 1 Aralık 2026

**Harita.** Pistin doğusuna 8 katlı (32 m) ve 10 katlı (40 m) iki bina eklendi. Merkezleri pist merkezine göre 40 m kuzeyde, 75 ve 100 m doğuda. Taban kenarları arasında 14 m boşluk var. İkisi de görsel sahne öğesi. Uçağın binalarla çarpışması modellenmiyor. Cepheler, camlar ve çatılar yerel geometriyle üretilip birlikte çiziliyor. [Sahne kodu](sim/sim_renderer.js)

**Görünürlük deneyi.** Pistteki başlangıç konumundan 1280 × 720 çözünürlükte, WebGL test düzeneğinde çizime gönderilen geometri ve kamera matrisleri kullanıldı. Binaların bütün köşeleri üç kamerada da kadrajdaydı. Yatay görüntü sınırları takip kamerasında 931–1018 ve 1036–1141 piksel, kokpitte 877–939 ve 962–1032 piksel, yer kamerasında 51–154 ve 170–255 piksel çıktı. İki bina toplam 576 üçgen ve kare başına bir çizim çağrısı kullanıyor. Gerçek tarayıcı görüntüsü bu oturumda doğrulanamadı.

**Fizik.** Önceki dokuz açık bulguya (16–24) aşağıdaki altı bulgu eklendi. Ölçümler yerel simülatörde yapıldı. Bu turda fizik motoru değiştirilmedi.

25. **Teker freni ilk temasta yatay hızı artırabiliyor.** Batıya bakan gövde, 7 m/s hava hızı, −10° yunuslama ve doğuya esen 7 m/s rüzgârla denendi. Uçak yere göre doğuya 0,106 m/s ilerliyordu. Aynı başlangıçta merkez yüksekliğini 18,1 cm’den 18,0 cm’ye indirince doğu ivmesi −0,015’ten +21,32 m/s²’ye geçti. Fren, düşey alçalma hızının eğik gövde eksenindeki bileşenini tekerin boyuna yer hızı gibi kullanıyor.
26. **Teker yük taşımadan yunuslama momenti üretiyor.** +8° yunuslama ve 8 m/s hızla yükselen uçakta takım açık boyunda, sıkışma ve normal kuvvet sıfırdı. 18,0 cm yükseklikteki ilk adımda burun aşağıya, aynı uçak 18,01 cm’deyken yukarıya döndü. 0,1 ve 0,01 ms adımları aynı yön farkını verdi. Takımın açıyı düzeltme momenti normal kuvvet sıfırken de uygulanıyor.
27. **Kısa son yaklaşmada gerçek bir iniş kayıttan düşebiliyor.** 14 m/s hız ve −6° yunuslamayla 42 cm’den başlatılan inişte yaklaşık 2,33 m/s alçalmayla temas oldu. Üç saniye sonra iniş kaydı ve ders sonucu boştu. Başlangıç yüksekliği 44 cm’ye çıkarılınca sert iniş ve 79/100 puan kaydedildi. Sonuç 240 ve 1000 Hz’de tekrarlandı. İlk iniş de tekrar teması süzen 43 cm’lik eşiğe takılıyor.
28. **İniş darbesi göstergedeki stall hızını yükseltiyor.** Yumuşak bir inişte ardışık iki milisaniye örneği karşılaştırıldı. Hava hızı 16,81 m/s civarında kaldı, hücum açısı 8,49°’den 8,45°’ye indi. Teker yük alınca gövde yükü 1,01 g’den 5,91 g’ye, gösterilen stall hızı 14,69’dan 35,59 m/s’ye çıktı. Hız marjı +2,12’den −18,79 m/s’ye döndü. Gösterge, iniş takımının taşıdığı yükü de kanadın taşıması gereken yük sayıyor.
29. **Kanat açıklığı boyunca esen rüzgârda indüklenmiş sürükleme kaldırmayla tutarlı azalmıyor.** Yatayda duran gövdeye neredeyse tam yandan 7 m/s akış verildi. Hesaplanan kaldırma bir mikronewtonun altındayken yalnız Oswald verimini 0,4’ten 1,0’a almak yatay kuvveti 0,57 N değiştirdi. Model kaldırma hesabında kanat profili düzlemindeki hızı, indüklenmiş sürüklemede ise toplam hava hızını kullanıyor. Deney bu uç akış koşulundaki iç tutarlılığı ölçüyor. [İndüklenmiş sürükleme bağıntısı, NASA Glenn](https://www1.grc.nasa.gov/beginners-guide-to-aeronautics/induced-drag-coefficient/)
30. **Profil karşılaştırması, kanadın taşıyamadığı hız için düz seyir değeri veriyor.** Fabrika profilinde yalnız seyir hızı 12 m/s seçildi. Düz ve sabit irtifalı uçuş için gereken kaldırma katsayısı 1,91, profilin azami katsayısı 1,28 ve 1 g stall hızı 14,64 m/s. Buna rağmen tablo bu uçuş noktası için “Seyir Ps” değerini +8,26 m/s gösteriyor. Seyir hesabı gerekli kaldırmanın üretilebilirliğini kontrol etmiyor. [Fizik ve profil hesabı](sim/sim_physics.js)

**Antigravity için devir istemi.** Açık 16–30 numaralı bulgular üzerinde çalış. Her grubun ölçüm örneklerini önce regresyon testine dönüştür. İlk grupta teker ve gövde temasını, zemin düzlemindeki kuvvetleri ve iniş olaylarını aynı temas çözümüne bağla (16, 17, 19, 25–28). Ardından kanat ve kuyruk kuvvetlerini, stall simetrisini ve pervanenin zaman içindeki tepkisini ele al (18, 20, 21, 29). Son olarak yönelim, rüzgâr, yük ve profil göstergelerini aynı fizik örneğinden türet ve seçilen seyir noktasının mümkün olup olmadığını denetle (22–24, 30). Değişen ölçümleri ve test sonuçlarını bu rapora işle.

**Doğrulama.** Python derlemesi çıkış 0 verdi. Beş dosyalık Node koşusunda 122/122 geçti. Tam E2E koşusunda 91 geçti, önceki altıncı ders testi `T1-F10-04` başarısız oldu, 54 tarayıcı testi Playwright sürücüsünü başlatırken `WinError 5` nedeniyle çalışmadı. Statik taramada 0 CDN ihlali ve 88 korunan firmware dosyası raporlandı. Canlı sunucu `/`, `/data` ve beş JS/CSS dosyasına HTTP 200 verdi. Beş dosyanın içeriği diskle eşleşti. `/data` 28 alan döndürdü. Sunucu COM7 için açık olmasına rağmen kontrol anında Windows port listesinde COM7 görünmedi ve `has_rc=false` okundu. [Tam test raporu](tests/full_report.json)

## İkinci uçuş fiziği incelemesi · 1 Aralık 2026

**16–24 numaralı dokuz bulgu açık.** Serbest uçuş denemeleri yerel Node sürecinde, fizik motorunun kamu API’siyle yapıldı. Aksi yazılmadıkça fabrika profili, doğrudan kumanda modu ve kapalı motor kullanıldı. Aşağıdaki sayılar simülasyon ölçümüdür. Bu turda yalnızca bu rapor güncellendi.

### Temas ve uçuş dinamiği

16. **Burun ve kuyruk zemine girebiliyor.** Çizilen gövdede burun, merkezden 0,52 m önde ve kuyruk 0,58 m arkada. Düz kanatlarla 0,70 m yükseklikten, −50° yunuslama ve 8 m/s hızla başlatılan uçuşta 50 ms sonra burun merkez çizgisinin ucu zeminin 1,64 cm altına girdi. +55° yunuslama ve sıfır ilk hızla başlatılan ikinci denemede kuyruk kesitinin alt kenarı 219 ms sonra zeminin 1,36 cm altındaydı. Her iki örnekte `onGround=false` ve `crashed=false`. Sonuç 1 ve 0,5 ms zaman adımlarında tekrarlandı. Temas hesabı yalnız takım yüksekliğini ve kanat açıklığını kullanıyor. [Gövde geometrisi](sim/sim_renderer.js) · [Temas hesabı](sim/sim_physics.js)
17. **Stall teker temasından önce kapanıyor.** 18 cm takım yüksekliği, 17° yunuslama, batıya bakan gövde ve doğuya doğru 7 m/s rüzgârla karşılaştırıldı. Merkez yüksekliği 21,99 cm iken motor “yerde, stall yok”, 22,01 cm iken “havada, stall var” bildirdi. Her iki örnekte hücum açısı 17,00°, profil eşiği 15° ve tekerler zeminden yukarıda. Neden, 4 cm’lik yer yakınlığı payının stall hesabını da kapatması.
18. **Simetrik uçuşlarda stall aynı kanadı düşürüyor.** 14 m/s ve başlangıç yatışı ±5° olan iki uçuşta yunuslama komutu aynı, dümen komutları birbirinin tersiydi. 240 Hz’de stall öncesi yatışlar +5,26° ve −5,26° oldu. Stall başlarken `wingDropDir` iki uçuşta da −1 seçildi. 0,375 s’de yatışlar +1,44° ve −18,10° oldu. Aynı yön yanlılığı 120 ve 480 Hz’de de görüldü.
19. **Teker yönlendirmesi geri giderken tersine dönmüyor.** Aynı 3,5 m/s hava hızında, sakin hava ve 7 m/s kuyruk rüzgârı kullanılarak ileri ve geri yer hareketi oluşturuldu. Aynı dümen girişinde 5 ms boyunca uçaklar zıt yönlere 1,75 cm gitti. Tekere ait yönlendirme katkısı her ikisinde de yaklaşık +0,000863° çıktı. Katkı, aynı girişle tekerler yerden 3 mm yukarıdayken oluşan aerodinamik sapma ve sıfır dümen kontrolü çıkarılarak ölçüldü. Model teker yönlendirme momentinde boyuna yer hızının mutlak değerini kullanıyor.

### Eksik fiziksel tepkiler

20. **V-kuyruk sapması moment üretiyor, doğrudan kuyruk kuvveti gövde ivmesine girmiyor.** 25 m/s yatay uçuşta zıt ve eşit yunuslama komutları kuyruk yüzeylerini ±0,25’e götürdü. 0,1 ms’lik adımda burun açıları zıt yönlere değişirken düşey ivmeler −4,893167 ve −4,893181 m/s² oldu. Zaman adımı küçüldükçe doğrudan ivme farkı sıfıra gidiyor. Kod yüzey sapmasını moment toplamına ekliyor. Gerçek uçakta kumanda yüzeyinin değiştirdiği kuyruk kuvveti hem kuvvet hem moment dengesine katılır. Bu uçaktaki büyüklük ölçülmedi. [NASA, kuyruk kuvveti ve denge](https://www1.grc.nasa.gov/beginners-guide-to-aeronautics/trimmed-aircraft/)
21. **Motor ve pervane ataletinin geçiş tepkisi yok.** Pistte gaz sıfırdan tama alındığında 1 mikrosaniyelik adımda pervane 0’dan 9.500 dev/dk’ya, toplam itki yaklaşık 58 N’a geçti. Gaz kesilince bir sonraki mikrosaniyede ikisi de sıfırlandı. Modelde devir ve itki doğrudan anlık gazdan hesaplanıyor. Gerçek motorun hızlanma ve yavaşlama süresi için ölçüm gerekir. [Dönme ataleti ve açısal ivme](https://openstax.org/books/university-physics-volume-1/pages/10-7-newtons-second-law-for-rotation)

### Göstergeler ve profil değişiklikleri

22. **Dike yakın uçuşta bildirilen yatış ve istikamet sıçrıyor.** Aynı 35° yatış ve 40° istikamette yunuslama 88,18° iken değerler doğru. 88,19° iken motor yatışı 0° ve istikameti 5,01° döndürüyor. Gövdenin yön vektörü sürekli. Sıçrama, kuaterniyonun Euler açılarına dönüştürülmesindeki eşikten geliyor.
23. **Ani rüzgâr açıkken sıfırlama ilk örnekte yanlış yön gösteriyor.** `crosswind` ve `gustEnabled=true` ile `reset('airborne')` sonrasında aynı örnekte rüzgâr vektörünün yönü 97,13°, `windDirDeg` ise 90°. İlk fizik adımında ikisi 97,13°’de birleşiyor. Sıfırlama kodu vektörü hesaplıyor, yön alanına ön ayarın sabit yönünü yazıyor.
24. **Kütle değişince anlık yük eski kuvvet örneğinden kalıyor.** 25 m/s yatay başlangıçta kütle 6 kg’dan 12 kg’a çıkarıldığında `getAircraftParams()` yeni kütleyi döndürürken `velocity.gForce` 0,501 g kaldı. 0,1 mikrosaniyelik bir fizik adımından sonra 0,250 g oldu. Bu, profil değişimi ile bir sonraki hesap adımı arasındaki telemetri tutarsızlığıdır.

Mevcut beş Node test dosyası bu incelemede **122 geçti, 0 başarısız** sonucu verdi. Yukarıdaki denemeler ayrıca çalıştırıldı.

## Uçuş fiziği düzeltmeleri ve COM7 doğrulaması · 1 Aralık 2026

**30 Kasım incelemesindeki 15 bulgunun düzeltmeleri uygulandı.** Fizik motoru ve ders sonuçları aşağıdaki regresyonlarla doğrulandı. M4 tam tarayıcı kabulü açık.

- **Kumanda (2).** Yeni RC paketi alınmayan 750 ms sonunda `has_rc` kapanıyor. Yalnız IMU verisi gelmesi bu süreyi uzatmıyor. Sonraki geçerli RC paketi bağlantıyı geri getiriyor. Canlı COM7 oturumunda `/data` 28 alan döndürdü. `has_rc=true`, 20,0 Hz ve ilerleyen paket sayacı görüldü. Süre aşımı ve geri dönüş deneyi ayrı bir sanal seri akışında yapıldı. [Seri akış regresyonu](tests/test_rc_freshness.py)
- **Zemin ve iniş (1, 4, 6, 13, 14).** Temas konumu ve gelen dikey hız alt adım içinde hesaplanıyor. Her iki kanat ucu ve seçilen iniş takımı yüksekliği hesaba katılıyor. Önceki sert inişte 30/60/120/240 Hz çağrıların tamamı kırım verdi (19,841–19,851 m/s). Aynı yumuşak yaklaşma pistte 87, pist sonunun ötesinde 0 puan aldı. Normal inişte `landingEvent.gForce` temastan sonraki ilk 150 ms sırasında örneklenen en yüksek gövde normal yükünü içeriyor. Örnek inişte kayıt ve telemetri 5,91 g verdi. Temas kuvveti henüz örneklenmemişse veya kırımda çözüm ilk temasta durmuşsa değer `null`. [Uçuş regresyonları](sim/sim_flight_regressions.test.mjs)
- **Kaldırma, süzülüş ve stall (5, 7–11).** Sürükleme üç eksendeki bağıl hava hızına karşı uygulanıyor. Serbest akıştaki kanat eğrisi ve en iyi süzülüş hesabı profilin kaldırma sınırını kullanıyor. Kokpit, motorun stall durumunu ve profilin açı eşiğini gösteriyor. Stall'dan çıkışta hücum açısı azalınca 1 g hızına erişmek gerekmiyor. Denemede 13,41 m/s hızda ve 13,34° açıda toparlanma kaydedildi. 0,501 g pozitif yükte gösterilen stall hızı 10,36 m/s oldu.
- **Başlangıç ve göstergeler (3, 12, 15).** Varsayılan havada başlangıçta 25 m/s hız, 2,85° hücum açısı ve sıfır dikey hız ölçüldü. Dönüş hızı yatay yer izinin yön değişiminden geliyor. Sonlu bir yarıçap bulunmadığında `turnRadiusM=null`; arayüz düz gidişte ∞, duruşta — gösteriyor. Motorsuz ve rüzgârsız yan kayma denemesinde özgül güç −5,258 m/s, hız ve irtifadan bağımsız hesaplanan enerji değişimi −5,253 m/s oldu.

### Doğrulama komutları ve sonuçları

- `python -m py_compile imu_web.py` çıkış kodu 0.
- `node --test --test-isolation=none sim/sim_physics.test.mjs sim/sim_renderer.test.mjs sim/sim_scenarios.test.mjs sim/sim_flight_regressions.test.mjs tests/test_physics_e2e.mjs` sonucunda **122 geçti, 0 başarısız, 0 atlandı**. Bu sayıya 10 yeni regresyon dahildir.
- `python -B -m unittest discover -s tests -p test_rc_freshness.py -v` sonucunda **1 geçti**.
- `python tests/run_e2e.py --mode full --tier all --json tests/full_report.json` çıkış kodu 1. **91 geçti, 1 başarısız, 54 çalışmadı, 0 atlandı.** Başarısız test önceki altıncı ders kapsam farkı olan `T1-F10-04`. Python Playwright sürücüsü Windows oturumunda `WinError 5` verdi. Chromium'u Node Playwright ile açma denemesi de `spawn EPERM` verdi. Statik taramada `cdn_violations=0`. [Tam E2E raporu](tests/full_report.json)
- Canlı sunucuda `/`, `/data` ve beş simülatör JS/CSS dosyası HTTP 200 döndü. Sunulan beş dosya diskteki sürümlerle bayt düzeyinde eşleşti. `plainFlightController/` içindeki 88 dosyanın içerik ve son yazma zamanı özetleri düzenlemeler öncesiyle aynı çıktı.

## Uçuş fiziği incelemesi · 30 Kasım 2026

**Düzeltme öncesi ölçümler.** İlk yedi madde önceki incelemede, 8–15 bu incelemede yeniden üretildi. Ölçümler simülatöre aittir.

### Önceki yedi bulgu

1. **İnişin örnekleme hızına bağlılığı.** Başlangıç yüksekliği 0,60 m, hava hızı 70 m/s ve yunuslama −17° iken 60 Hz çağrıda 0,00 m/s ile yumuşak iniş, 120 Hz’de 19,79 m/s ile kırım kaydedildi. Zemin sınırı, temas hızı okunmadan dikey hızı sıfırlayabiliyor.
2. **Eski kumanda komutu.** Bir RC paketini izleyen 2 saniyelik yalnız IMU akışında simülatör ARM ve %62,5 gazı geçerli saydı. Yalnız IMU taşıyan paketler de ortak `seq` sayacını ilerletiyor.
3. **Dönüş göstergeleri.** Düz uçuşta 25 m/s hava hızında yarıçap 0 m. Yatış verilen ayrı bir denemede gösterge −174,9°/s iken yer izi yönünün ölçülen değişimi +1,3°/s oldu.
4. **Kanat ucu teması.** Varsayılan 1,40 m açıklık, 0,45 m yükseklik ve 90° yatışta alt kanat ucu zeminin yaklaşık 25 cm altında. Motor hâlâ havada ve hasarsız durumu bildiriyor.
5. **Kokpitteki stall eşiği.** Profil eşiği 25° iken 18,83° hücum açısında kokpit stall uyarısı veriyor. Aynı anda fizik motorunda `stalled=false`.
6. **Pist dışı iniş puanı.** Aynı yaklaşma pistte ve pist sonunun 199 m ötesinde 87/100 aldı. Çim zemini algılanıyor, ancak boyuna pist sınırı puana girmiyor.
7. **Ters bağıl akış.** Yere göre hareketsiz, doğuya bakan ve motoru kapalı uçağa doğuya doğru 7 m/s rüzgâr uygulandığında ilk yatay hareket batıya oldu.

### Yeni denemeler

Denemeler `VTailFlightSim` ve `computePerformanceMetrics` üzerinden çalıştırıldı. Aksi belirtilmeyen profil değerleri fabrika varsayılanıdır. Kaynak dosya [sim_physics.js](sim/sim_physics.js).

8. **Kanat profilin azami kaldırma katsayısını aşabiliyor.** `clMax=0.80`, 10° hücum açısı ve 7 m/s yatay bağıl akışta düşey ivmeden bulunan kaldırma katsayısı 0,988 oldu. Aynı deney 15°’de 0,800 verdi. Motor kapalıydı, model 150 m yükseklikteydi. `computeCL` doğrusal bölgede profil sınırını aşabiliyor. [NASA kaldırma denklemi](https://www1.grc.nasa.gov/beginners-guide-to-aeronautics/lift-equation/)
9. **Stall durumundan çıkış 1 g stall hızına kilitli.** Durgun havada 14 m/s başlangıç ve 240 Hz örnekleme ile üretilen stall sonrasında uçak, mutlak hücum açısı 8° altında olduğu hâlde 0,47 s daha stall durumunda kaldı. Durum, hız 14,65 m/s’ye çıktığında kapandı. Koddaki çıkış koşulu hem açının azalmasını hem de hızın 1 g eşiğini geçmesini istiyor. Deneme girdileri `modePos=0`, sıfır gaz, ilk 35 adım `pitch=-0.5`, ardından `pitch=0.1`. [FAA uçuş el kitabı, bölüm 5](https://www.faa.gov/sites/faa.gov/files/regulations_policies/handbooks_manuals/aviation/airplane_handbook/06_afh_ch5.pdf)
10. **Pozitif yük 1 g’nin altına düşünce gösterilen stall hızı değişmiyor.** Yatay başlangıçta 25 m/s ve yaklaşık sıfır hücum açısında motor 0,501 g ölçtü. Bu yük için aynı profilin teorik stall hızı 10,36 m/s iken `accelStallSpeedMs` 14,64 m/s verdi. Hesap, yükün mutlak değerini en az 1 alıyor. Bu ölçüm pozitif yük içindir. [FAA yük faktörü ve stall hızı](https://www.faa.gov/sites/faa.gov/files/regulations_policies/handbooks_manuals/aviation/airplane_handbook/11_afh_ch10.pdf)
11. **En iyi süzülüş hesabı kanadın sağlayamayacağı kaldırmayı kullanıyor.** `cd0=0.12` ve `clMax=1.00` için en iyi süzülüş hızı 14,62 m/s, 1 g stall hızı 16,57 m/s çıktı. Daha doğrudan kontrol, optimum noktada istenen kaldırma katsayısının 1,28 olmasıdır. Profilin sınırı 1,00. [NASA süzülüşte kaldırma ve sürükleme](https://www1.grc.nasa.gov/beginners-guide-to-aeronautics/lift-to-drag-ratio/)
12. **Havada başlangıç hesaplanan seyir dengesini kurmuyor.** Varsayılan `airborne` başlangıcında 25 m/s hızda burun açısı +2,85°, hücum açısı 0° ve dikey hız +1,24 m/s. İlk 10 mikrosaniyelik adımda yük 0,50 g. Başlangıç hızı gövde eksenine verildiği için §6.1’deki 2,85° seyir hücum açısı oluşmuyor.
13. **Kısa iniş takımıyla “Pist” başlangıcı havada.** `gearHeightM=0.05` ile `runway` seçildiğinde gövde 0,18 m’de ve `onGround=false` başlıyor. Rüzgârsız, gazsız denemede teker yüksekliğine ulaşması yaklaşık 0,16 s sürdü ve aşağı yönde 1,59 m/s hıza erişti.
14. **İniş kaydındaki g ile uçuşta hesaplanan temas yükü farklı.** Yumuşak iniş testinin başlangıcında (1,2 m yükseklik, 17 m/s, +3° yunuslama, `modePos=2`, `pitch=-0.08`, sıfır gaz) temas hızı 1,48 m/s ve kayıt 1,96 g oldu. 1.000 Hz örneklemede teması izleyen ilk 150 ms içinde yük telemetrisi 5,91 g’ye ulaştı. Kayıttaki sayı hızdan türetilen bir tahmin. İniş raporunda kullanılan yükün tanımı açık olmalı.
15. **Motorsuz yan kaymada enerji kaybı eksik gösteriliyor.** Durgun havada 25 m/s yatay başlangıç, `modePos=0`, sıfır gaz ve `yaw=0.15` ile 0,30 s sonra yan kayma yaklaşık −11° oldu. Hız ve irtifadan hesaplanan özgül enerjinin değişimi −5,20 m/s iken `specificExcessPowerMs` −3,17 m/s verdi. Adım 1 ms’den 0,5 ms’ye düşürüldüğünde fark korundu. Sıfır dümenle kontrol denemesinde iki sonuç da yaklaşık −2,54 m/s çıktı.

### Düzeltme sırası ve doğrulama

Önce **kumanda verisinin güncelliği** (2) ve **zemin teması** (1, 4, 13, 14) ele alınmalı. Temasın konumu ve şiddeti güvenilir olunca **iniş puanı** (6) kontrol edilebilir. **Bağıl akış, kanat profili ve stall** (7–11) birlikte incelenmeli. Ardından **seyir başlangıcı, kokpit ve uçuş göstergeleri** (3, 5, 12, 15) aynı fizik durumuna karşı sınanmalı.

Bu turda aşağıdaki testler **112 geçti, 0 başarısız, 0 atlandı**, çıkış kodu `0`. Yukarıdaki sayısal denemeler ayrıca çalıştırıldı. Tam tarayıcı E2E sonucu aşağıdaki M4 doğrulama kaydındadır.

```powershell
node --test --test-isolation=none sim/sim_physics.test.mjs sim/sim_renderer.test.mjs sim/sim_scenarios.test.mjs tests/test_physics_e2e.mjs
```

---

## Codex doğrulaması · 30 Kasım 2026, 06.49 TSİ

**M4 kabulü açık.** `sim/sim_ui.js` içinde gerçek kumanda bağlantı göstergesi artık `/data` paketindeki `state_name` alanını okuyor. Eski paketler için sırasıyla `stateName` ve sayısal `state` kullanılıyor. [Arayüz düzeltmesi](sim/sim_ui.js)

- **Pitch Tersle davranışı.** Node’da DOM ve kare zamanlaması taklit edilerek gerçek arayüz modülü ve M1 fizik motoru birlikte çalıştırıldı. T3-02’deki aynı `CH2 = -716` girdisinde `#simLink` her iki durumda da `PASS_THROUGH` gösterdi. Tersleme kapalıyken komut `−%70` ve burun açısı `+14,4°`, açıkken komut `+%70` ve burun açısı `−8,5°` ölçüldü. İki eski paket biçimine geri dönüş de geçti. Playwright ile doğrudan T3-02 denemesi sürücü başlatılırken `[WinError 5] Erişim engellendi` ile durdu. Tarayıcıdaki T3-02 sonucu doğrulama bekliyor.
- **Derleme ve birim testleri.** `python -m py_compile imu_web.py` ve `node --test --test-isolation=none sim/sim_physics.test.mjs sim/sim_renderer.test.mjs` çıkış kodu `0` verdi. M1 ve M2 toplam **44/44** geçti.
- **Güncel E2E koşusu.** `python tests/run_e2e.py --mode full --tier all --json tests/full_report.json` çıkış kodu `1` verdi. 146 testten **91 geçti, 1 başarısız oldu, 54 tarayıcı testi başlayamadı** (`skipped=0`). Sunucu ve eski API sözleşmeleri 19/19, fizik 62/62, senaryo ve çizim 10/11 geçti. Statik taramada `cdn_violations=0`. [30 Kasım koşu raporu](tests/full_report.json)
- **Açık kapsam.** Altıncı ders *İrtifa ve İstikamet Koruma*. Özgün rakip İHA takip ve muharebe kilitlenmesi gereksinimi açık olduğu için `[T1-F10-04]` başarısız. Önceki tam tarayıcı koşusunda bu kapsama bağlı dört test de başarısızdı.
- **Firmware kontrolü.** 88 dosyanın göreli yolları ve içerik özetlerinden hesaplanan toplu SHA-256, önceki Codex ölçümüyle aynı (`6c0c3b3e29599dfd563b441a8a4343f0f99e4073aae5b187b05a912ff7e8bb83`). En son dosya değişikliği 29 Kasım 2026, 15.40.20 TSİ.

Antigravity’nin düzeltme öncesi koşusunda 146 testin tamamı çalışmıştı. Aşağıdaki 59,4 FPS ve 33,4 ms ölçümleri o koşuya aittir. [29 Kasım tam tarayıcı koşusunun arşiv kopyası](tests/full_report_20261129T183521Z.json)

---

## Antigravity’den Codex’e devir · 29 Kasım 2026, 21.40 TSİ

**M4 kabulü açık — ancak tüm `146/146` test tarayıcı dahil çalıştırıldı (`not_run=0`, `skipped=0`).** Sandbox dışındaki Windows oturumundan yürütülen tam E2E koşusunda **`140` test geçti, `6` test başarısız oldu** (`4` kapsam farkı + `1` Node senaryo kapsam farkı + `1` tarayıcıda yeni yakalanan `#simLink` `state_name` hatası). Koşucu `exit 1` döndürdü. Koşunun zaman damgası `2026-11-29T18:35:21Z`. [Makine tarafından üretilen tam rapor](tests/full_report_20261129T183521Z.json)

### Önceki devirdeki teslimatlar (Korunuyor)

- `imu_web.py` içine dördüncü simülatör sekmesi, `onTelemetry` ve `onTabActive` bağlantıları ve `sim/` diziniyle sınırlı statik dosya sunumu eklendi. Fizik ve çizim için M1 ve M2 kamu API’leri kullanıldı; önceki 3 GCS sekmesi (`all`, `rc`, `hud`), 28 anahtarlı `/data` şeması ve 8 legacy POST ucu korundu.
- `sim/sim_scenarios.js` ilk 5 dersi Türkçe koçluk ve puanlamayla sunuyor; ancak uygulamadaki 6. ders **İrtifa ve İstikamet Koruma** (`id: 'level'`) olarak bırakılmış, özgün **Teknofest Savaşan İHA / Rakip İHA Takip ve 4 sn Kilitlenme** senaryosu henüz yazılmamıştır (`sim_renderer.js` içindeki `targetUav` ve `lockInfo` desteğine karşın).
- Bu devirde Antigravity yalnızca tam doğrulamayı yürüttü; `imu_web.py`, `sim/`, `tests/` ve `plainFlightController/` dosyalarında hiçbir değişiklik yapmadı.

### Yeni doğrulama sonuçları (`146/146` çalıştı)

- **Tam E2E (`python tests/run_e2e.py --mode full --tier all --keep-going --json tests/full_report.json`):** `exit_code=1`, `ran=146`, `passed=140`, `failed=6`, `skipped=0`, `not_run=0`.
  - `test_server_api.py`: **19 / 19 PASS** (`returncode=0`, `2.647s`)
  - `test_physics_e2e.mjs`: **62 / 62 PASS** (`returncode=0`, `110.08 ms`)
  - `test_scenarios_e2e.mjs`: **10 / 11 PASS, 1 FAIL** (`returncode=1`, `62.86 ms`)
  - `test_browser_e2e.py`: **49 / 54 PASS, 5 FAIL (`4` assertion fail + `1` error)** (`returncode=1`, `195.519s`; tam çıktı için ayrı `python tests/test_browser_e2e.py -v` koşusu: `189.701s`, aynı `49 pass / 4 fail / 1 error`)
- **Tarayıcı / WebGL2 FPS & Hata Ölçümü:**
  - Ortam (`playwright_probe`): `ok=true`, `channel="chromium"`, `WebGL 2.0 (OpenGL ES 3.0 Chromium)`, `renderer="WebKit WebGL"` (ANGLE SwiftShader, [TEST_INFRA.md](TEST_INFRA.md)).
  - `T4-03` (`test_T4_03_60fps_frame_pacing_and_active_webgl2_rendering`) **GEÇTİ**: ölçülen kare hızı **`59.4 FPS`**, en uzun kare aralığı **`33.4 ms`**, aktif sahne piksel mutasyonu doğrulandı (`changed: true`), `gl.getError() === 0`.
  - JS/WebGL/Ağ Hataları: `test_T1_F11_03_browser_zero_console_page_network_errors` ve geçen `49` tarayıcı testinde konsol JS hatası, yakalanmamış sayfa hatası, ağ hatası ve WebGL hatası **`0`** ölçüldü.
- **Çalışmayan / Başarısız Olan 6 Test ve Nedenleri (`not_run=0`, `skipped=0`):**
  1. `[T1-F10-04]` (`tests/test_scenarios_e2e.mjs:278-293` — **FAIL**): `sim/sim_scenarios.js` içindeki 6. ders `"İrtifa ve İstikamet Koruma"` olduğu için özgün `/Teknofest|Savaşan|Kilit/i` beklentisini karşılamıyor (**kapsam farkı — açık kabul maddesi**).
  2. `test_T1_F10_05_ui_lists_and_switches_all_6_scenarios` (`tests/test_browser_e2e.py:595` — **FAIL**): `Scenario option missing: Teknofest|Savaşan İHA` (**aynı 6. ders kapsam farkı**).
  3. `test_T1_F10_06_scenario_6_teknofest_lockon_and_em_readout` (`tests/test_browser_e2e.py:602` — **FAIL**): `select_option_in_sim(r"Teknofest|Savaşan İHA")` `False` döndü (**aynı 6. ders kapsam farkı**).
  4. `test_T3_14_F12_F10_custom_profile_updates_teknofest_em_and_scenario6` (`tests/test_browser_e2e.py:977` — **FAIL**): `select_option_in_sim(r"Teknofest|Savaşan İHA")` `False` döndü (**aynı 6. ders kapsam farkı**).
  5. `test_T4_08_editable_profile_save_load_reset_compare_and_teknofest_lockon` (`tests/test_browser_e2e.py:1143` — **FAIL**): `select_option_in_sim(r"Teknofest|Savaşan İHA")` `False` döndü (**aynı 6. ders kapsam farkı**).
  6. `test_T3_02_F2_F3_pitch_tersle_reverses_stick_pitch_direction` (`tests/test_browser_e2e.py:924` — **ERROR: `TimeoutError` 6000 ms**): Tarayıcı paketi çalışınca yakalanan yeni hata — `self.sim.wait_readout("#simLink", "PASS_THROUGH")` zaman aşımına düştü. **Kök neden (`sim/sim_ui.js:320`):** `drawReadouts()` içinde `(packet.stateName ?? packet.state)` yazılmış; ancak `/data` JSON'u `stateName` değil snake_case `state_name` gönderdiği için `#simLink` ekranda `"PASS_THROUGH"` yerine sayısal `"0"` yazıyor (`COM7 · 0 · 20.0 Hz`).
- **Çevrimdışı Çalışma & Firmware Koruması:** `static_checks.ok=true`, `cdn_violations=0` (`5` `.py` + `9` `.js/.mjs` tarandı). `plainFlightController/` altındaki `88` dosya salt okunur korundu (en yeni dosya zaman damgası `2026-11-29T15:40:20`, değişmedi; byte-içerik SHA-256 `6c5b1e260651ad1b35ee9c6b5a0ee378a77de91e2c438c5c9f6d6877845f7a28`).

### Codex’in tamamlayacağı kalan işler (M4 Kapanışı İçin)

1. **`sim/sim_ui.js:320` Hata Düzeltmesi (`T3-02`):** `#simLink` metni oluştururken `packet.state_name` alanını oku (`packet.state_name ?? packet.stateName ?? packet.state`) ve `test_T3_02` içine gerçek donanım yön + `Pitch Tersle` kontrolünün tamamen geçtiğini doğrula.
2. **6. Ders Kapsam Açığının Kapatılması (`sim/sim_scenarios.js` & `sim/sim_ui.js`):** Kullanıcı aksini istemedikçe 6. dersi özgün Teknofest Savaşan İHA görevine tamamla (**`Teknofest Savaşan İHA: Rakip İHA Takip & 4 sn Kilitlenme`** — `preset: 'combat_lock'`, AI rakip İHA hareketi, `sim_renderer.setScenarioObjects({ targetUav, lockInfo, ... })` üzerinden `KİLİTLENME KUTUSU` / `4.0 s` kesintisiz kilitlenme sayacı + puanlama ve E-M telemetrisi).
3. **Final Tam Doğrulama (`146/146 PASS`):** Düzeltmelerden sonra şu komutları çalıştırıp `exit 0` (`146/146 pass, 0 fail, 0 not_run`) ve `plainFlightController/` korunumunu doğrula; ardından [HANDOFF.md](HANDOFF.md) (ve gerekirse `TEST_READY.md`) sonucunu güncelle:
   - `python tests/run_e2e.py --mode full --tier all --json tests/full_report.json` (Playwright için sandbox dışı oturumda)
   - Mevcut 3 GCS sekmesi (`all`, `rc`, `hud`), `/data` 28 anahtarı, 8 legacy `POST` ucu, `cdn_violations=0` ve `plainFlightController/` salt okunur kalmaya devam etmeli.

*Not: Aşağıdaki "Arşiv · 29 Kasım 2026, 20.48 TSİ" bölümü ilk devir sözleşmelerini, E-M formüllerini ve `VTailRenderer` / `VTailFlightSim` kamu API ayrıntılarını eksiksiz belgelemektedir.*

---

**Arşiv · 29 Kasım 2026, 20.48 TSİ.** Aşağıdaki ilk devir, M3 öncesindeki durumu ve özgün sözleşmeleri kaydeder. Güncel uygulama ve doğrulama sonuçları yukarıdadır.

> **Hazırlanma Zamanı:** 2026-11-29T20:48+03:00  
> **Çalışma Dizini:** `O:\SuperNova` (kökte `.git` yoktur; yalnızca `O:\SuperNova\plainFlightController\` alt klasöründe kendi `.git` deposu vardır)  
> **Hedef Ajan:** OpenAI Codex (konuşma geçmişine veya `.gemini/brain/` dosyalarına erişimi olmadan sıfırdan devam edecek)  
> **Genel Durum:** **M1 (6DOF Fizik Motoru)** ve **M2 (WebGL2 3D Sahne, V-Tail Model & Kameralar)** tamamlandı ve doğrulandı. **4 Katmanlı E2E Test Altyapısı (`O:\SuperNova\tests\`)** yazıldı ancak 4 düzeltme bekliyor. **M3 (`sim_scenarios.js`, `sim_ui.js`, `sim_styles.css`, `imu_web.py` entegrasyonu)** ve **M4 (tam tarayıcı/E2E doğrulama)** henüz yapılmadı.

---

## 1. Projenin Amacı ve Mimarisi

### 1.1 Amaç
`O:\SuperNova\imu_web.py` üzerinde çalışan mevcut **PlainFlightController • Mission Planner GCS** web arayüzüne (`http://127.0.0.1:8765/`), İHA-1 ticari lisanslı ancak yalnızca multirotor (drone) tecrübesi olan bir pilotu **Çift Motorlu V-Tail Sabit Kanat İHA'ya (`PLANE_FULL_HOUSE_V_TAIL`)** ve **Teknofest Savaşan İHA** görevlerine hazırlamak için **%100 offline, harici CDN'siz, 60 FPS çalışan, Türkçe arayüzlü** `"3D Uçuş Simülatörü (V-Tail)"` sekmesi eklemek ve uçtan uca doğrulamaktır.

### 1.2 Hedef Mimari
```text
O:\SuperNova\
├── plainFlightController\      [SALT OKUNUR / KESİNLİKLE DOKUNMA] ESP32-S3 C++ firmware & PCB/dokümanlar
├── imu_web.py                  [HENÜZ DEĞİŞTİRİLMEDİ] Python 3.13 HTTP + seri port GCS sunucusu (127.0.0.1:8765, COM7 @ 500000)
│                               Mevcut 3 sekme: all ("Tümü (GCS)"), rc ("Modlar & Kumanda"), hud ("HUD & 3D Model")
│                               M3 ile eklenecek: GET /sim/<dosya>, #secSim 4. sekme, pollLoop -> __supernovaSim.onTelemetry(d)
├── sim\                        Modüler, saf ES modülleri + kapsamlandırılmış CSS (sıfır CDN, sıfır bundler)
│   ├── sim_physics.js          [TAMAMLANDI - M1] 6DOF aerodinamik, 240 Hz kuaterniyon, PlainFlightController emülatörü, E-M metrikleri
│   ├── sim_physics.test.mjs    [TAMAMLANDI - M1] Node.js birim testleri (30/30 PASS)
│   ├── sim_renderer.js         [TAMAMLANDI - M2] Saf WebGL2 3D sahne, V-Tail İHA, 3 kamera (LOS/Chase/FPV), Canvas2D HUD, Target/Lock-On
│   ├── sim_renderer.test.mjs   [TAMAMLANDI - M2] Node.js birim testleri (14/14 PASS)
│   ├── sim_scenarios.js        [YAPILMADI - M3] 5 eğitim senaryosu + 6. Teknofest Savaşan İHA (Rakip İHA + 4 sn Lock-On), koçluk & puanlama
│   ├── sim_ui.js               [YAPILMADI - M3] Sekme yaşam döngüsü, 60 FPS RAF, kaynak seçici (COM7 / Klavye / Gamepad), profil save/load UI
│   └── sim_styles.css          [YAPILMADI - M3] Yalnızca `#secSim` altına izole edilmiş koyu tema GCS stilleri
├── tests\                      [OLUŞTURULDU - E2E DÜZELTME BEKLİYOR] 4 katmanlı, 146 testlik E2E doğrulama paketi
│   ├── e2e_lib.py              İzole ephemeral sunucu (port=0 + stdin state enjeksiyonu), raw socket, URL tarayıcı, readiness probe
│   ├── run_e2e.py              Tekil CLI koşucu (--mode selfcheck|full, --tier 1|2|3|4|all, --json, --port, --headed, --keep-going)
│   ├── test_server_api.py      HTTP rotaları, 28 anahtarlı /data şeması, 8 legacy POST ucu, path traversal & eşzamanlılık (19 test)
│   ├── test_physics_e2e.mjs    6DOF, 6 kg V-Tail, FC modları, rüzgar, E-M ve profil değişimi testleri (62 test; 1 hata var)
│   ├── test_scenarios_e2e.mjs  Senaryo presetleri, renderer ve sim_scenarios.js kontrat testleri (11 test; 1 white-box düzeltmesi var)
│   └── test_browser_e2e.py     Playwright Chromium WebGL2 tarayıcı E2E testleri (54 test; 13 zayıf assertion güçlendirilecek)
├── TEST_INFRA.md               E2E test altyapısı kullanım ve metodoloji belgesi
├── TEST_READY.md               [YAPILMADI] E2E suite düzeltme+onay sonrası yayımlanacak hazırlık belgesi
└── HANDOFF.md                  Bu devir dokümanı
```

### 1.3 Mevcut `imu_web.py` ve `plainFlightController/` Referans Gerçekliği
Codex'in firmware dosyalarını yeniden taramasına gerek kalmaması için `imu_web.py` ve `plainFlightController/` üzerinden çıkarılmış kesin teknik gerçekler:

1. **`imu_web.py` Sunucu & Seri Port Yapısı (2056 satır, 72.057 byte):**
   - `HOST = "127.0.0.1"`, `HTTP_PORT = 8765`, `PORT = sys.argv[1] if len(sys.argv) > 1 else "COM7"`, `BAUD = 500000`.
   - `ReusableThreadingHTTPServer((HOST, HTTP_PORT), ImuHandler)`, `protocol_version = "HTTP/1.1"`.
   - `GCS_PATTERN` (`imu_web.py:16-18`), firmware'deki `SerialMonitor.cpp:374` çıktısını `20 Hz` hızla parse eder:  
     `GCS R:<f> P:<f> S:<u> A:<0|1> M:<u> FS:<0|1> LC:<0|1> TH:<0|1> CH:<8 ints> [RT:<f> PT:<f>] [AX:<3 bools>] [RC:<2 bools>]`
   - Mevcut `GET` uçları (`2070-2082`): `/` (`HTML_PAGE`), `/data` (28 anahtarlı JSON). Diğer tüm yollar `404`.
   - Mevcut `POST` uçları (`2083-2199`): `/set_axes`, `/calibrate`, `/reset_cal`, `/rc_cal_start`, `/rc_cal_save`, `/rc_cal_cancel`, `/rc_cal_reset`, `/reset_rc_minmax` — hepsi HTTP `200` + `application/json` (`_snapshot_unlocked()`) döndürür.
   - `GET /data` JSON şeması (**tam 28 anahtar**, `tests/e2e_lib.py:45-74` ile birebir doğrulanmış):
     `armed`, `ch`, `ch_max`, `ch_min`, `connected`, `failsafe`, `has_rc`, `hz`, `imu_inv_pitch`, `imu_inv_roll`, `imu_swap_xy`, `lost_comms`, `mode_name`, `mode_pos`, `pitch`, `pitch_offset`, `port`, `pwm`, `raw_pitch`, `raw_roll`, `rc_cal_active`, `rc_cal_saved`, `roll`, `roll_offset`, `seq`, `state`, `state_name`, `throttle_high`.
   - `FLIGHT_STATES` (`imu_web.py:22-34`): `0: PASS_THROUGH`, `1: RATE`, `2: SELF_LEVELLED`, `3: ACRO_TRAINER`, `4: PROP_HANG`, `5: WAITING_TO_DISARM`, `6: AP_WIFI`, `7: FAULTED`, `8: CALIBRATE`, `9: DISARMED`, `10: FAILSAFE`.
   - Mevcut 3 sekme (`738-740`): `data-tab="all"`, `data-tab="rc"`, `data-tab="hud"`.
   - Mevcut 5 canvas: `#stickLeftCanvas`, `#stickRightCanvas`, `#hudCanvas`, `#modelCanvas`, `#chartCanvas`.
   - **Kritik CSS Notu (`imu_web.py:709-714`):** Global çıplak `canvas { display: block; border-radius: 6px; background: #0a1019; align-self: center; }` kuralı vardır. `sim_styles.css` mutlaka `#secSim canvas` üzerinden bunu override etmelidir.
   - **Kritik Python String Notu (`imu_web.py:78`):** `HTML_PAGE = """..."""` ham string (`r"""`) DEĞİLDİR! İçine `\n` veya `\u` içeren JS kodu gömülürse Python kaçış dizisi hatası/bozulması olur; tüm JS/CSS kodunu `O:\SuperNova\sim\` içinde tutup `imu_web.py`'ye yalnızca minimal `<link>`, `<button>`, `<div id="secSim">`, 3 satır sekme geçişi, `pollLoop()` içinde tek satır hook ve `<script type="module" src="/sim/sim_ui.js"></script>` eklemek gerekir.

2. **Firmware (`O:\SuperNova\plainFlightController\PlainFlightController\`) Sözleşmesi:**
   - `Config.hpp`: `MODEL_TYPE = PLANE_FULL_HOUSE_V_TAIL`, `RECEIVER_TYPE = SBUS`, `ARM_CHANNEL = AUX3` (CH7 = `ch[6]`), `MODE_CHANNEL = AUX1` (CH5 = `ch[4]`), `USE_FLAPS = false`, `USE_DIFFERENTIAL_THRUST = false`, `TX_DEADBAND_NORM = 10`, `USB_BAUD = 500000`, `PRINT_PERIOD_MS = 50` (20 Hz).
   - `SBus.cpp`: `REVERSE_PITCH_CHANNEL = true` -> `ch[1] = -1024` **BURUN YUKARI** (çubuğu kendine çek), `ch[1] = +1024` **BURUN AŞAĞI** (ileri it).
   - `ModelTypes.hpp` (`PlaneFullHouseVTail`): 4 servo (sol/sağ aileron; sol taileron `yaw - pitch`, sağ taileron `yaw + pitch`) + 2 motor (eşit `throttle`).
   - `DemandProcessor.cpp` & `RxBase.hpp`:
     - Deadband: `|ch| < 10` -> `0`.
     - CH5 (`ch[4]`): `< -512` -> `PASS_THROUGH (0)`, `[-512..512]` -> `RATE (1)`, `> 512` -> `SELF_LEVELLED (2)`.
     - CH7 (`ch[6]`): `> 512` -> arm isteği; ancak throttle `ch[2] > -922` (LOW_THROTTLE_NORM, ~%5) ise veya son durum `FAILSAFE/CALIBRATE/WAITING_TO_DISARM` ise `WAITING_TO_DISARM (5)` durumuna kilitlenir (motor = 0). `!armed && ch[2] > 512` gerçek donanımda `AP_WIFI (6)` açar.
   - `Configurator.hpp` & `FlightControl.cpp`:
     - `RATE`: Pitch/Roll max `200°/s`, Yaw max `150°/s`.
     - `SELF_LEVELLED`: Roll/Pitch max `±55°` (dış döngü kazancı `200 / 55 = 3.636 (deg/s)/deg`), Yaw `RATE` modunda `150°/s`.
     - PIDF (1 kHz döngü): Pitch/Roll `P=25, I=50, D=0, FF=18`; Yaw `P=25, I=0, D=0, FF=10` (fixed-wing `USE_HEADING_HOLD = false` iken yaw I sıfırlanır).
     - `FAILSAFE (10)`: Sabit kanat kendini düzeltir (`SELF_LEVELLED`, roll=0, pitch=0) ve motorları `0`'a keser.

---

## 2. Kullanıcı Görevleri ve Gereksinimler

### R1 — Kesin Kurallar, Modülerlik ve Koruma
1. `O:\SuperNova\plainFlightController\` altındaki C++ firmware dosyalarına **KESİNLİKLE DOKUNMA**.
2. `O:\SuperNova\imu_web.py` içindeki mevcut sekmeleri (`"Tümü (GCS)"`, `"Modlar & Kumanda"`, `"HUD & 3D Model"`) ve mevcut HTTP API uçlarını (`/data`, `/calibrate`, `/reset_cal`, `/set_axes`, `/rc_cal_start`, `/rc_cal_save`, `/rc_cal_cancel`, `/rc_cal_reset`, `/reset_rc_minmax`) **HİÇ BOZMA**.
3. Simülatörü `imu_web.py` içine gömmek yerine `O:\SuperNova\sim\` klasöründe modüler dosyalar (`sim_physics.js`, `sim_renderer.js`, `sim_scenarios.js`, `sim_ui.js`, `sim_styles.css`) olarak geliştir ve `imu_web.py` üzerinden `GET /sim/<dosya>` şeklinde sun (path traversal korumalı, allowlist uzantılı `.js`, `.css`, `.html`, `.json`).
4. **Tamamen OFFLINE** çalışmalı; harici CDN bağlantısı olmamalı; saf WebGL2 + Canvas 2D ile 60 FPS akıcı çalışmalı.
5. Ön görüşme sonucu: Ek kısıt yok (`Integrity mode: development`, mevcut çalışan kütüphane/yaklaşım kısıtı yok, yukarıdaki R1 kuralları korunur).

### R2 — Gerçek Donanım Telemetri Sözleşmesi ve Giriş Kaynakları
1. `GET /data` (20 Hz) JSON alanlarını kullan: `connected`, `has_rc`, `hz`, `seq`, `ch[0..7]` (`-1024..+1024`), `armed`, `mode_pos`, `mode_name`, `state`, `failsafe`, `lost_comms`.
   - `ch[0]`: CH1 Roll / Aileron (`-1024` sol, `+1024` sağ)
   - `ch[1]`: CH2 Pitch / Elevator (`-1024` burun yukarı/tırmanış, `+1024` burun aşağı/dalış) + arayüzde `"Pitch Tersle"` onay kutusu.
   - `ch[2]`: CH3 Throttle (`-1024` sıfır, `+1024` tam gaz)
   - `ch[3]`: CH4 Yaw / V-Tail Rudder (`-1024` sol, `+1024` sağ)
   - `ch[4]`: CH5 3-konumlu uçuş modu
   - `ch[6]`: CH7 ARM / DISARM
2. Kumanda bağlı değilken de çalışabilmesi için `"Kaynak: Gerçek Kumanda (T8FB / COM7) | Klavye / Sanal Çubuk"` geçişi (klavye + sanal çubuk/slider + Gamepad API desteği). Gerçek donanımda `state === 6` (`AP_WIFI`) geldiğinde net uyarı gösterilmeli.

### R3 — 6DOF Sabit Kanat V-Tail Aerodinamiği & Kullanıcı Uçak Parametreleri
1. Kullanıcı tarafından verilen özel mekanik parametreler (varsayılan profil olarak kayıtlı):
   - Kalkış kütlesi: **`6.0 kg`**
   - Kanat açıklığı: **`1.4 m`**
   - Kanat alanı: **`0.35 m²`** (MAC `0.25 m`, Aspect Ratio `5.6`)
   - Seyir hızı: **`25 m/s`**
   - Motor itkisi: **`29 N` / motor** (2 motor toplam **`58 N`**)
   - V-Tail miks oranı: **`%50 rudder / %50 elevator`**
   - V-Tail dihedral açısı: **`45°`**
   - Stall hızı: Mekanikçi tarafından `bilinmiyor` bırakıldı, ekip tutarlı biçimde **`14.64 m/s` (1g)** / **`19.3 m/s` (55° yatış)** olarak hesaplayıp modele işledi.
2. Gerçekçi aerodinamik: hava hızı (m/s & km/h), hücum açısı (AoA), `C_L(alpha)` + gerçekçi stall + tek kanat düşmesi (wing drop — burun yukarı çekme stall'ı kötüleştirir, burun aşağı + gaz kurtarır), parazit+indüklenmiş sürükleme, çift motor itki, bank-to-turn, ters sapma (adverse yaw), yer etkisi (`up < 1.4 m`), pist (`0.025`) vs çim (`0.19`) yuvarlanma sürtünmesi, iniş darbesi (G / `Vz` sınıflandırması) ve kırım tespiti.
3. Rüzgar ayarları: `Rüzgarsız`, `Hafif`, `Orta`, `Yan Rüzgar` + `Ani Rüzgar (Gust)`.
4. PlainFlightController modlarının birebir emülasyonu: `DISARMED (9)`, `WAITING_TO_DISARM (5)`, `PASS_THROUGH (0)`, `RATE (1)` (200/200/150°/s), `SELF_LEVELLED (2)` (±55°), `FAILSAFE (10)`.

### R4 — 3D Sahne, Kameralar, Türkçe Eğitim Modülü
1. **3D Sahne (60 FPS):** Çift motorlu V-Tail İHA (dönen 2 pervane, hareket eden sol/sağ aileron ve V-kuyruk taileronlar, kanat ucu renkleri sol kırmızı / sağ yeşil), pist (merkez çizgisi, eşik çizgileri, mesafe tabelaları), rüzgar yönüne dönen rüzgar tulumu (windsock), çim arazi, gökyüzü/ufuk, pist yaklaşma kılavuzu ve uçağın tam altında **zemin gölgesi (ground shadow)**.
2. **3 Kamera Modu (`1` / `2` / `3` kısayolları):**
   - `1`: Yer Gözlemcisi (LOS — pist kenarında sabit `N=-110, E=-28, U=1.7`, otomatik takip + mesafeye göre akıllı zoom, pilota doğru geliş refleks eğitimi).
   - `2`: Takip Kamerası (Chase — 3. şahıs).
   - `3`: Kokpit / FPV (hava hızı şeridi, irtifa şeridi, AoA/Stall göstergesi, yapay ufuk, pist/hedef yön oku).
3. **5 Eğitim Senaryosu + Canlı Koçluk & Puanlama:**
   - (1) Serbest Uçuş (pistten kalkış veya havada başlat)
   - (2) Kalkış & Güvenli Tırmanış
   - (3) Yer Gözlemcisi (LOS) Sekiz Çizme & Ters Geliş Pratiği (3D kapılar / yön okları ile)
   - (4) Stall (Perdövites) & CH5 Stabilize Acil Kurtarma Tatbikatı
   - (5) Pist Yaklaşması & Yumuşak İniş (iniş dikey hızı m/s, pist merkez sapması, yumuşaklık puanı)
   - Canlı uyarılar: `"STALL UYARISI — BURNU İNDİR + GAZ VER!"`, `"HIZ DÜŞÜK"`, `"TERS GELİŞ (UÇAK SANA DÖNÜK)"`, `"YUMUŞAK İNİŞ ✓ / SERT İNİŞ ⚠"`.

### Takip İsteği (Mid-Run Follow-Up — Düzenlenebilir Profiller & Teknofest Savaşan İHA İnovasyonları)
Kullanıcı yürütme sırasında şu ek gereksinimleri ekledi:
1. **Düzenlenebilir Uçak Profili Save/Load Sistemi:**
   - Uçağın tüm parametrelerini (kütle, kanat açıklığı, kanat alanı, seyir hızı, motor itkisi, V-Tail miks, V-Tail dihedral açısı vb.) simülatör arayüzünden anında düzenleyebilme.
   - Verilen metriklerin `"Varsayılan"` (`Default`) profil olarak kayıtlı olması, **varsayılan profilin bile düzenlenebilmesi** + **`Fabrika Varsayılanına Sıfırla`** düğmesi.
   - **`Yeni Profil Ekle`** butonu, adlandırılmış profilleri `localStorage` üzerinde kalıcı kaydetme/yükleme/silme + JSON dışa aktarma (`Dışa Aktar`) ve içe aktarma (`İçe Aktar`).
   - Profil değiştiğinde hem `VTailFlightSim.setAircraftParams(...)` fizik motorunun hem de `VTailRenderer.setAircraftGeometry(...)` 3D model geometrisinin canlı güncellenmesi.
2. **Teknofest Savaşan İHA Takımı İçin Faydalı İnovasyonlar (M1 & M2 kısmı yapıldı, M3 UI/senaryosu yapılacak):**
   - **6. Senaryo — Teknofest Savaşan İHA: Rakip İHA Takip & 4 sn Kilitlenme (Lock-On):** Yapay zeka rakip İHA 3D uçuşu, FPV/Chase nişangah kutusu (`KİLİTLENME KUTUSU`), kesintisiz 4.0 saniye kutu içinde kilitlenme sayacı ve hedef okları.
   - **Enerji-Manevra (E-M) Kuramı Telemetrisi:** Canlı özgül enerji `Es` (`specificEnergyM`), özgül aşırı güç `Ps` (`specificExcessPowerMs`), dönüş hızı (`turnRateDegS`), dönüş yarıçapı (`turnRadiusM`), köşe hızı `V_corner` (`cornerSpeedMs`), hızlandırılmış stall hızı (`accelStallSpeedMs`) ve stall marjı (`stallMarginMs`).
   - **Profiller Arası Teknofest Airframe Trade-Off Karşılaştırma Tablosu & Uçuş Performans Özeti:** Profillerin kanat yüklemesi, T/W oranı, `V_corner`, `R_min`, `maxSustainedTurnRateDegS`, `Ps` ve `L/D_max` metriklerini kıyaslama.

### Kabul Kriterleri (Acceptance Criteria)
1. `python -m py_compile O:\SuperNova\imu_web.py` sıfır hata ile geçmeli.
2. Fizik motoru için otomatik Node.js/Python birim testleri (düz uçuş, kalkış, stall & burun aşağı+gaz kurtarma, bank-to-turn, PASS_THROUGH vs RATE vs SELF_LEVELLED ±55° sınırı, iniş & kırım) çalışıp geçmeli.
3. Sunucu başlatılıp `GET /`, `GET /data` ve tüm `GET /sim/*` dosyalarının HTTP 200 döndürdüğü doğrulanmalı.
4. Tarayıcıda (Playwright / Chromium) **0 JS hatası** ile tüm sekmelerin ve 3D simülatörün akıcı çalıştığı; klavye modunda kalkış–dönüş–kamera değişimi–sıfırlama akışının (ve profil kaydet/yükle + Teknofest özelliklerinin) uçtan uca doğrulanıp raporlanması.

---

## 3. Tamamlanan İşlemler

1. **Step 0 Keşif & Mimari Tasarım (Tamamlandı):**
   - `imu_web.py` ve `plainFlightController/` tüm sabitleri, seri protokolü, kanal polariteleri ve arayüz noktalarıyla çözümlendi.
   - 6 kg / 1.4 m / 0.35 m² V-Tail İHA için tutarlı aerodinamik ve kontrol katsayıları türetildi.
2. **M1 — 6DOF Aerodinamik & Uçuş Kontrolcü Fizik Motoru (Tamamlandı — 3. İterasyon Gate PASS):**
   - `O:\SuperNova\sim\sim_physics.js` (1.182 satır, 47.868 byte) ve `O:\SuperNova\sim\sim_physics.test.mjs` (789 satır, 40.493 byte) yazıldı.
   - **30/30 birim testi (13 suite)** geçiyor; bağımsız incelemede **Auditor CLEAN**, **Reviewer APPROVE**, **Challenger APPROVE** aldı.
   - İlk iterasyonlardaki tüm hatalar (özellikle yerde disarmed rüzgar altında sürüklenme bug'ı) Coulomb fren/lastik sürtünmesi eklenerek çözüldü (30 sn yan rüzgar+gust altında drift `< 0.0017 m`).
   - Follow-up gereksinimleri olan `setAircraftParams()`, `getAircraftParams()`, `computePerformanceMetrics()` ve canlı `getState().performance` eklendi.
3. **M2 — 3D WebGL2 Sahne, Animasyonlu V-Tail Model & Kameralar (Tamamlandı — 3. İterasyon Gate PASS):**
   - `O:\SuperNova\sim\sim_renderer.js` (3.034 satır, 129.654 byte) ve `O:\SuperNova\sim\sim_renderer.test.mjs` (883 satır, 39.745 byte) yazıldı.
   - **14/14 birim testi** ve **9/9 Challenger probe** geçti; **Auditor CLEAN**, **Reviewer APPROVE**, **Challenger APPROVE** aldı.
   - Çift pervane, hareketli sol/sağ aileron & 45° V-Tail taileron, sol kırmızı / sağ yeşil kanat ucu fenerleri, 240×18 m pist + mesafe tabelaları + yaklaşma şeritleri, rüzgar tulumu, prosedürel çim/gökyüzü, zemin gölgesi (`y=0.03`), 3 kamera modu (`los`, `chase`, `fpv`), Canvas2D FPV HUD, dinamik geometri (`setAircraftGeometry`) ve Teknofest `targetUav` + `lockInfo` (`KİLİTLENME KUTUSU`) render desteği hazır.
4. **E2E Test Altyapısının Yazılması (Oluşturuldu — Revizyon Bekliyor):**
   - `O:\SuperNova\TEST_INFRA.md` ve `O:\SuperNova\tests\` altında 6 dosya oluşturuldu (`146` test: Tier 1 = 64, Tier 2 = 60, Tier 3 = 14, Tier 4 = 8; F1–F12 tam matris).

---

## 4. Yarım Kalan İşlemler

1. **M3 — GCS Entegrasyonu, Senaryolar, Profil Yöneticisi & Türkçe Arayüz (HİÇ BAŞLANMADI):**
   - `O:\SuperNova\sim\sim_scenarios.js` oluşturulacak (6 senaryo + yapay zeka rakip İHA + 4 sn kilitlenme mantığı + 3D kapılar + koçluk uyarıları + puanlama).
   - `O:\SuperNova\sim\sim_styles.css` oluşturulacak (`#secSim` kapsamlı koyu tema, `#secSim canvas` override, responsive yerleşim).
   - `O:\SuperNova\sim\sim_ui.js` oluşturulacak (`window.__supernovaSim` köprüsü, 60 FPS RAF döngüsü, Gerçek Kumanda / Klavye + Sanal Çubuk + Gamepad giriş yöneticisi, `Pitch Tersle`, rüzgar kontrolleri, kamera `1`/`2`/`3` kısayolları, profil save/load/reset/import/export + Teknofest E-M karşılaştırma paneli, Türkçe telemetri/uyarı/senaryo HUD).
   - `O:\SuperNova\imu_web.py` içine minimal entegrasyon yapılacak (`GET /sim/<dosya>`, CSS/script bağlantıları, 4. sekme `"3D Uçuş Simülatörü (V-Tail)"`, `#secSim`, sekme görünürlük + `__supernovaSim.onTabActive`, `pollLoop()` içinde `__supernovaSim.onTelemetry(d)`).
2. **E2E Test Paketindeki Düzeltmeler (YARIM KALDI):**
   - `tests/test_physics_e2e.mjs` içindeki `[T1-F5-05]` düzeltilecek (`armed: false` -> `armed: true`).
   - `tests/test_scenarios_e2e.mjs` içindeki `[T1-F8-03]` white-box regex kontrolü opaque-box kontrat testine dönüştürülecek.
   - `tests/test_browser_e2e.py` içindeki 13 zayıf / yalnızca `assert_clean()` çağıran test gerçek davranışsal assertion'larla güçlendirilecek.
   - `tests/test_server_api.py` ve `tests/run_e2e.py` içindeki iç içe `selfcheck` çalışma tekrarları sadeleştirilecek.
   - Tüm düzeltmeler sonrası `TEST_READY.md` oluşturulabilir.
3. **M4 — Uçtan Uca Doğrulama & Canlı WebGL2 Testleri (HİÇ BAŞLANMADI):**
   - `python O:\SuperNova\tests\run_e2e.py --mode full --tier all` ile 146/146 testin geçirilmesi.
   - Canlı Chromium (SwiftShader / gerçek GPU) üzerinde 0 JS/GL/ağ hatası, shader derleme, piksel çizimi, klavye kalkış–dönüş–kamera değişimi–sıfırlama ve profil/Teknofest akışlarının doğrulanması.

---

## 5. Oluşturulan ve Değiştirilen Dosyalar

### Oluşturulan Dosyalar (Dondurulmuş Mevcut Durum)
| Dosya Yolu | Boyut (Byte) | Satır | Durum | Açıklama |
|---|---:|---:|---|---|
| `O:\SuperNova\sim\sim_physics.js` | 47.868 | 1.182 | **Tamamlandı (PASS)** | 6DOF V-Tail fizik + PlainFlightController + E-M metrikleri + düzenlenebilir profil desteği |
| `O:\SuperNova\sim\sim_physics.test.mjs` | 40.493 | 789 | **Tamamlandı (30/30)** | Node.js fizik ve kontrolcü birim testleri (13 suite) |
| `O:\SuperNova\sim\sim_renderer.js` | 129.654 | 3.034 | **Tamamlandı (PASS)** | Saf WebGL2 3D sahne, V-Tail İHA, 3 kamera, FPV HUD, `targetUav` & `lockInfo` |
| `O:\SuperNova\sim\sim_renderer.test.mjs` | 39.745 | 883 | **Tamamlandı (14/14)** | Node.js renderer/matematik/shader/HUD mock testleri |
| `O:\SuperNova\TEST_INFRA.md` | 4.974 | 54 | **Oluşturuldu** | 4 katmanlı E2E test altyapısı ve Windows/Playwright çalıştırma kılavuzu |
| `O:\SuperNova\tests\e2e_lib.py` | 17.226 | 429 | **Oluşturuldu** | İzole ephemeral `imu_web.py` başlatıcı (`port=0`), HTTP/raw socket, readiness probe |
| `O:\SuperNova\tests\run_e2e.py` | 12.850 | 269 | **Tamamlandı / İyileştirilebilir** | Birleşik E2E test koşucusu (`--mode selfcheck|full`, `--tier`, `--json`) |
| `O:\SuperNova\tests\test_server_api.py` | 16.025 | 323 | **Oluşturuldu / Revizyon** | HTTP API, 28 anahtar şeması, 8 legacy POST ucu, güvenlik/traversal testleri |
| `O:\SuperNova\tests\test_physics_e2e.mjs` | 41.365 | 756 | **1 Hata (`T1-F5-05`)** | 62 testlik F2/F4/F5/F6/F7/F10/F12 fizik E2E paketi |
| `O:\SuperNova\tests\test_scenarios_e2e.mjs` | 13.770 | 350 | **Revizyon (`T1-F8-03`)** | 11 testlik sahne/kamera/senaryo E2E paketi (`sim_scenarios.js` yokken 1 skip) |
| `O:\SuperNova\tests\test_browser_e2e.py` | 46.803 | 1.011 | **13 Zayıf Test** | 54 testlik Playwright Chromium WebGL2 tarayıcı E2E paketi (M3 bekliyor) |
| `O:\SuperNova\HANDOFF.md` | — | — | **Yeni (Bu dosya)** | Codex için eksiksiz devir dokümanı |

### Değiştirilmeyen / Korunan Dosyalar
- `O:\SuperNova\imu_web.py` (`72.057 byte`, `2.056 satır`, `2026-11-29 15:43:20`): **Henüz hiç değiştirilmedi** (baz durumdadır). M3 adımında minimal cerrahi düzenleme yapılacak.
- `O:\SuperNova\plainFlightController\`: **Kesinlikle dokunulmadı** (en yeni dosya zaman damgası `Configurator.hpp` `2026-11-29 15:40:20`, görev başlangıcı olan `16:26` öncesidir). Not: Bu alt klasör kendi `.git` deposunu taşır ve kullanıcı/ortamdan kalan eski takip edilen değişiklikler içerir; görev boyunca sıfır dosya eklenmiş veya değiştirilmiştir.

### Henüz Oluşturulmamış Dosyalar (M3 + Çıktı)
- `O:\SuperNova\sim\sim_scenarios.js`
- `O:\SuperNova\sim\sim_ui.js`
- `O:\SuperNova\sim\sim_styles.css`
- `O:\SuperNova\TEST_READY.md` (isteğe bağlı / test takibi için)

---

## 6. Alınan Teknik Kararlar, Arayüz Sözleşmeleri ve Gerekçeleri

### 6.1 Aerodinamik ve Sayısal Entegrasyon Kararları (`sim_physics.js`)
- **6 kg V-Tail Parametrizasyonu:**
  - $W = 6.0 \times 9.80665 = 58.84\text{ N}$, $S = 0.35\text{ m}^2$, $b = 1.4\text{ m} \Rightarrow AR = 5.60$, $\bar{c} = 0.25\text{ m}$, kanat yüklemesi $17.14\text{ kg/m}^2$ ($168.11\text{ N/m}^2$), statik $T/W = 58 / 58.84 = 0.9857$ (dikine hover yapamaz, sabit kanat gibi kalkış koşusu gerekir).
  - $25\text{ m/s}$ seyir hızında $C_{L,\text{cruise}} = 0.4392$; $C_{L0} = 0.22$, $C_{L_\alpha} = 4.40\text{ rad}^{-1} \Rightarrow \alpha_{\text{cruise}} = 2.85^\circ$.
  - $C_{L,\max} = 1.28$ ($\alpha_{\text{stall}} = 15.0^\circ$) $\Rightarrow$ $V_{s,1g} = \sqrt{\frac{2W}{\rho S C_{L,\max}}} = 14.64\text{ m/s}$ ($52.7\text{ km/h}$); `SELF_LEVELLED` maks $55^\circ$ yatışta hızlandırılmış stall $V_s(55^\circ) = 19.3\text{ m/s}$.
  - Sürükleme polari: $C_{D0} = 0.032$, $e = 0.78 \Rightarrow L/D_{\text{cruise}} = 9.54$, $L/D_{\max} = 10.36$.
  - Atalet momentleri: `ixx = 0.32`, `iyy = 0.48`, `izz = 0.72 kg·m²` (profil değişiminde kütle ve açıklık karesiyle ölçeklenir).
  - **240 Hz Alt-Adımlı (4 substep/kare) Birim Kuaterniyon 6DOF:** `step(dt)` en fazla `dt <= 0.05 s` kırpar ve 4 alt adımda entegre eder. Gerekçe: Yüksek hızda roll sönümleme, iniş takımı yay-damperi ve kapalı döngü PIDF (1 kHz `dt`-ölçekli I-terimi) 60 Hz açık Euler'de kararsızlaşabilir; birim kuaterniyon ise $\pm 90^\circ$ yunuslamada gimbal lock'u önler.

### 6.2 Koordinat Sistemi Sözleşmesi (`M1 ↔ M2 ↔ M3`)
- **Fizik Dünyası (`pose`):** `{ north, east, up }` (metre).
  - Pist: `north: [-120, +120]` (`240 m` uzunluk), `east: [-9, +9]` (`18 m` genişlik), zemin `up = 0`.
  - Varsayılan kalkış başlangıcı (`runway`): `north = -100, east = 0, up = 0.18` (iniş takımı yüksekliği), `yawDeg = 0` (`+north` yönü).
  - LOS Pilot konumu: `north = -110, east = -28, up = 1.7`.
- **WebGL Sağ-El Y-Yukarı Koordinatları:** `webgl_X = east`, `webgl_Y = up`, `webgl_Z = -north`.
- **Euler Açıları (HUD/telemetri için):** `rollDeg` (`+` sağ kanat aşağı), `pitchDeg` (`+` burun yukarı), `yawDeg` (`0°` = `+north`, `90°` = `+east`).

### 6.3 `O:\SuperNova\sim\sim_physics.js` Kesin Kamu API'si
M3 yazarken değiştirilmemesi ve doğrudan tüketilmesi gereken export'lar:
- `DEFAULT_AIRCRAFT_PARAMS` (ve `AIRCRAFT_PARAMS` takma adı): `{ massKg: 6.0, wingspanM: 1.4, wingAreaM2: 0.35, meanChordM: 0.25, aspectRatio: 5.6, cruiseSpeedMs: 25.0, maxThrustPerMotorN: 29.0, totalMaxThrustN: 58.0, vTailDihedralDeg: 45, vTailElevatorMix: 0.5, vTailRudderMix: 0.5, vTailMix: { elevator: 0.5, rudder: 0.5 }, stallSpeed1gMs: 14.64, cl0: 0.22, clAlpha: 4.40, clMax: 1.28, stallAlphaDeg: 15.0, cd0: 0.032, oswaldE: 0.78, rho: 1.225, gravity: 9.80665, ixx: 0.32, iyy: 0.48, izz: 0.72, gearHeightM: 0.18 }`
- `FLIGHT_STATES`: `{ PASS_THROUGH: 0, RATE: 1, SELF_LEVELLED: 2, WAITING_TO_DISARM: 5, DISARMED: 9, FAILSAFE: 10 }`
- `WIND_PRESETS`: `{ calm, light, moderate, crosswind }` (her biri `{ id, label, speedMs, dirDeg, gustMs }`)
- `computePerformanceMetrics(params)`: `{ wingLoadingKgM2, thrustToWeight, stallSpeed1gMs, stallSpeed55BankMs, cornerSpeedMs, maxLiftToDrag, bestGlideSpeedMs, minTurnRadiusM, maxSustainedTurnRateDegS, specificExcessPowerCruiseMs }`
- `class VTailFlightSim`:
  - `constructor(initialPreset = 'runway', aircraftParams = null)`
  - `setAircraftParams(params)` → türetilmiş değerleri (MAC, AR, stall hızı, ataletler) günceller; **ÖNEMLİ NOT:** `totalMaxThrustN` her zaman `2 * maxThrustPerMotorN` olarak hesaplanır; profil düzenleme UI'ı itki değiştirirken **`maxThrustPerMotorN`** alanını güncellemelidir!
  - `getAircraftParams()` → klonlanmış aktif profil nesnesi döndürür.
  - `reset(preset = 'runway')` → `'runway' | 'airborne' | 'los_fig8' | 'stall_drill' | 'approach' | 'combat_lock'` veya özel `{ north, east, up, airspeedMs, yawDeg, pitchDeg, rollDeg, armed, modePos }`.
  - `setWind({ preset, gustEnabled })`
  - `setInput({ ch, roll, pitch, throttle, yaw, modePos, armedSwitch, failsafe, lostComms, pitchInverted })`
  - `step(dtSeconds)`
  - `getState()` → `{ pose: { north, east, up, rollDeg, pitchDeg, yawDeg, webglPos, forward, right, upVec }, velocity: { airspeedMs, airspeedKmh, groundspeedMs, verticalSpeedMs, aoaDeg, sideslipDeg, gForce, windVector, windSpeedMs, windDirDeg }, performance: { specificEnergyM, specificExcessPowerMs, turnRateDegS, turnRadiusM, cornerSpeedMs, accelStallSpeedMs, stallMarginMs }, surfaces: { leftAileron, rightAileron, leftTaileron, rightTaileron, throttle, motor1ThrustN, motor2ThrustN, propRpm }, fc: { state, stateName, armed, modePos, modeName, failsafe, lostComms, throttleHigh }, status: { onGround, onRunway, inGroundEffect, stalled, stallSeverity, wingDropDir, crashed, crashReason, flightTimeS, distanceFromPilotM, headingTowardPilot, landingEvent } }`

### 6.4 `O:\SuperNova\sim\sim_renderer.js` Kesin Kamu API'si
- Sabitler: `CAMERA_MODES` (`LOS: 'los'`, `CHASE: 'chase'`, `FPV: 'fpv'`), `LOS_PILOT_POS`, `RUNWAY_SPEC`, `VTAIL_GEOMETRY`.
- Yardımcı saf fonksiyonlar: `aerospaceToWebgl`, `mat4*`, `transformPointMat4`, `projectWorldToScreen`, `buildAircraftBasisMatrix`, `getVTailHingeTransform`, `computeVTailSurfaceAnglesRad`, `computeWindsockTransform`, `computeGroundShadowParams`, `computeGroundShadowMatrix`, `computeLosFovDeg`, `computeCameraPose`, `wrapDeg360`, `wrapSignedDeg180`, `computeHudTelemetryModel`, `computeLockHudModel`.
- `class VTailRenderer`:
  - `constructor(webglCanvas, hudCanvas)` (`glAvailable` boolean özelliği içerir)
  - `resize()`
  - `setCameraMode(mode)` (`'los' | 'chase' | 'fpv'`)
  - `setAircraftGeometry({ wingspanM, wingAreaM2, vTailDihedralDeg })` & `getAircraftGeometry()` (null/boş geçilirse `1.4 / 0.35 / 45` varsayılanına döner; `[0.6, 5.0]`, `[0.1, 3.0]`, `[15, 75]` arası clamp'lenir)
  - `setScenarioObjects({ gates, targetPoint, targetUav, lockInfo })`:
    - `gates`: `[{ north, east, up, yawDeg, radiusM, active, passed }]`
    - `targetPoint`: `{ north, east, up } | null`
    - `targetUav`: `{ webglPos, forward, right, upVec, north?, east?, up?, rollDeg?, pitchDeg?, yawDeg?, propRpm? } | null`
    - `lockInfo`: `{ active, inBox, progressS, requiredS, distanceM, locked, targetScreenX, targetScreenY } | null`
  - `render(simState, dtSeconds = 1/60, uiOptions = {})` (`uiOptions`: örn. `{ showStallOverlay, bannerText, scenarioId }`)
  - `getCameraInfo()` → `{ mode, fovDeg, distanceM }`
  - `dispose()`

### 6.5 `imu_web.py` ↔ `sim_ui.js` ↔ `tests/test_browser_e2e.py` Entegrasyon ve DOM Sözleşmesi
E2E testleri (`tests/e2e_lib.py:374-432` ve `tests/test_browser_e2e.py`) M3 arayüzünün şu kesin DOM elemanlarını ve Türkçe metin/etiket kalıplarını beklemektedir. **M3 yazılırken bu sözleşmeye birebir uyulmalıdır:**
1. **`imu_web.py` Değişiklikleri (`e2e_lib.probe_workspace_readiness` kontrolleri):**
   - `ImuHandler.do_GET`: `/sim/<dosya>` rotası (strict `O:\SuperNova\sim\` dizin sınırlaması; `%2e%2e`, `..`, backslash ve izinli uzantılar dışında `403/404` dönüşü; `.js`/`.mjs` -> `application/javascript; charset=utf-8`, `.css` -> `text/css; charset=utf-8`, `.html`, `.json`).
   - `<head>` içine `<link rel="stylesheet" href="/sim/sim_styles.css" />`
   - `.tabs` içine: `<button class="tab-btn" data-tab="sim">3D Uçuş Simülatörü (V-Tail)</button>`
   - `.shell` içine: `<div id="secSim" class="section hidden"></div>`
   - Tab değiştirme (`imu_web.py:1765-1773`): `#secRc` gizle (`tab === "hud" || tab === "sim"`), `#secHud` gizle (`tab === "rc" || tab === "sim"`), `#secSim` gizle (`tab !== "sim"`), ayrıca `window.__supernovaSim?.onTabActive?.(tab === "sim")` çağır.
   - `pollLoop()` (`imu_web.py:1718-1736`) içinde başarılı JSON sonrası: `window.__supernovaSim?.onTelemetry?.(d);`
   - `</body>` öncesi: `<script type="module" src="/sim/sim_ui.js"></script>`
2. **M3 `sim_ui.js` ve `sim_scenarios.js` DOM / Seçici Beklentileri:**
   - **Global köprü:** `window.__supernovaSim = { onTelemetry(d), onTabActive(active), ... }`
   - **Tuval elemanları:** `#secSim` içinde biri `webgl2` (3D sahne), diğeri `2d` (FPV/HUD overlay) olan 2 `<canvas>` (`cssW > 200`, `cssH > 150`).
   - **Giriş Kaynağı Seçici (`<select>` veya buton/radio):** `"Gerçek Kumanda (T8FB / COM7)"` ve `"Klavye / Sanal Çubuk"` seçenekleri; bağlı değilken uyarı (`"Bağlı Değil|Kumanda Yok|Bekleniyor|COM7|bağlantı"`), `state === 6` geldiğinde `"AP_WIFI"` uyarısı; `"Pitch Tersle"` checkbox'ı; sanal gaz slider'ı (`label/id/name` içinde `Gaz` veya `Throttle` geçen `<input type="range">`, 0..100); `ARM / Arm Et` ve `Sıfırla / Reset` butonları; uçuş modu seçici (`PASS_THROUGH`, `RATE`, `SELF_LEVELLED`).
   - **Kamera & Rüzgar:** `1` (`Yer Gözlemcisi` / `LOS`), `2` (`Takip` / `Chase`), `3` (`Kokpit` / `FPV`) — simülatör sekmesi gizliyken (`tab !== "sim"`) klavye kısayolları yoksayılmalı! Rüzgar seçici (`Rüzgarsız`, `Hafif`, `Orta`, `Yan Rüzgar`) + `Ani Rüzgar / Gust` checkbox'ı.
   - **6 Senaryo (`sim_scenarios.js`):** İsimleri şu kalıpları içermeli: `Serbest Uçuş`, `Kalkış`, `Sekiz Çizme` (seçilince LOS kamerayı otomatik açar), `Stall`, `Pist Yaklaşması`, `Teknofest|Savaşan İHA` (açıldığında `Kilit/Lock/Rakip/Hedef` ve `Ps/Es/V_corner/Köşe/Dönüş/Yarıçap/Stall` metriklerini göstermeli).
   - **Profil Yönetimi (F12):** `localStorage` anahtarı `supernova_vtail_profiles_v1` (veya `supernova|profile|profil` içeren anahtar). `"Varsayılan"` profil dahil düzenlenebilir `<input type="number">` alanları (`6` kg, `1.4` m, `0.35` m², `25` m/s, `29` N, `%50`, `45°`), `"Yeni Profil Ekle"` butonu + metin adı girişi, `"Kaydet / Güncelle / Uygula"`, `"Fabrika Varsayılanına Sıfırla"`, `"Dışa Aktar"` (JSON), `"İçe Aktar"` (JSON — bozuk JSON güvenli yakalanmalı!), `"Karşılaştır / Trade-off / E-M"` tablosu.

---

## 7. Mevcut Hatalar, Bilinen Kısıtlar ve Çözüm Denemeleri

### 7.1 Aktif Açık Hatalar (Düzeltilmesi Gerekenler)
1. **`tests/test_physics_e2e.mjs:214-231` — `[T1-F5-05]` Başarısız Test Hatası:**
   - **Hata:** `AssertionError [ERR_ASSERTION]: Grass should slow faster (6.623656520487099 vs 6.623656520487099)`
   - **Kök Neden:** Satır 222 ve 225'te `simRwy` ve `simGrass` `armed: false` ile başlatılıyor. `sim_physics.js:1005` disarmed durumda park frenini (`muBrake = 0.55`) devreye soktuğundan pist ve çim yuvarlanma sürtünmeleri (`0.025` vs `0.19`) aynı fren değerine eziliyor. (`sim/sim_physics.test.mjs:319-339` aynı testi `armed: true, modePos: 1` + `throttle: 0` ile doğru çalıştırıyor.)
   - **Çözüm:** `tests/test_physics_e2e.mjs:222-226` içinde `armed: true, modePos: 1` ve `setInput({ armedSwitch: true, modePos: 1, throttle: 0 })` kullan.
2. **`tests/test_server_api.py:215-247` ve `337-360` — Kademeli `selfcheck` Hatası & 3× Tekrar:**
   - `test_T1_F11_05` ve `test_T2_F11_05` doğrudan çalıştırıldığında alt süreç olarak `run_e2e.py --mode selfcheck` çağırıyor; `[T1-F5-05]` fail olduğu için ikisi de fail oluyor ve `run_e2e.py` `--keep-going` verilmedikçe sonraki suite'leri atlıyor. Ayrıca aynı `selfcheck` koşusunu 3 kez tekrarlatıyor (tek alt süreç veya `--tier 1` kapsamına indirmek hızlandırır).
3. **`tests/test_browser_e2e.py` — 13 Adet Yetersiz Assertion (Forensic Auditor Reddi):**
   - `T1_F3_03` (`417`), `T2_F3_02` (`709`), `T2_F3_03` (`718`), `T2_F9_05` (`815`), `T2_F12_04` (`842`), `T4_02` (`970`), `T4_05` (`1024`), `T4_06` (`1039`), `T4_07` (`1048`) yalnızca `self.sim.assert_clean()` çağırıyor ve UI helper'ların (`select_input_source`, `click_sim_button`, `set_range_input`, vb.) `False` dönüşünü kontrol etmiyor.
   - `T1_F3_04` (`429`, `|m/s` statik birim metniyle sahte eşleşme), `T1_F3_05` (`440`, sadece `typeof navigator.getGamepads === 'function'`), `T3_02` (`874`, Pitch Tersle sonrası gerçek pitch yönü terslenmesini doğrulamıyor), `T3_11` (`916`, kalkış/tırmanış doğrulamıyor) ve `T1_F12_03` (`615`, `7.5` değerinin uygulandığını factory reset öncesi kontrol etmiyor) gerçek davranışsal DOM/telemetri assertion'ları ile güçlendirilmelidir.
4. **`tests/test_scenarios_e2e.mjs:212-224` — `[T1-F8-03]` White-Box Test İhlali:**
   - `sim_renderer.js` kaynak kodunu okuyup iç/özel sembol adlarını (`buildPropBladesData`, `_meshNavLeft`, vb.) regex ile eşleştiriyor. Bunu `VTailRenderer` kamu API'si + `VTAIL_GEOMETRY.dihedralDeg === 45` + farklı aileron/taileron/propRpm/rüzgar durumlarıyla opaque-box kontrat doğrulamasına çevir.

### 7.2 Önceki İterasyonlarda Çözülmüş Hatalar (Tekrar Açılmamalı)
- **M1 Park Halinde Rüzgar Sürüklenmesi:** İterasyon 2'de `crosswind` altında 2 sn'de `0.56 m` kayma tespit edildi -> İterasyon 3'te Coulomb statik fren (`muBrake`), yanal lastik sürtünmesi ve statik yaw tutuşu eklendi; 30 sn'de drift `< 0.0017 m` olarak doğrulandı.
- **M2 Kamera Arkasındaki Rakip İHA Oku 180° Tersi & Windsock `NaN`:** `computeLockHudModel` arkasındaki hedeflerde `dirX = clipX; dirY = -clipY;` düzeltildi; `computeWindsockTransform` içine `Infinity`/`NaN`/sıfır rüzgar korumaları eklendi; `< 500px` FPV HUD rozet çakışması giderildi.

### 7.3 Ortam ve Bilinen Kısıtlar (Çalışırken Dikkat Edilecekler)
1. **Windows Sandbox + Loopback + Chromium + `__pycache__` ACL Kısıtı:**
   - Windows ajan sandbox'ında `127.0.0.1` loopback soketleri `WinError 10013` verebilir, Chromium child process başlatma zaman aşımına düşebilir ve `O:\SuperNova\__pycache__\` klasörünün önceki sandbox SID'lerinden kalan ACL'leri nedeniyle `python -m py_compile O:\SuperNova\imu_web.py` sandbox içinde `PermissionError [Errno 13]` alabilir.
   - Çözüm: `python -X pycache_prefix="$env:TEMP\pyc_tmp" -m py_compile ...` sandbox içinde sorunsuz çalışır (`exit=0`); gerçek `python -m py_compile` ve `run_e2e.py` (Playwright/HTTP) komutlarını sandbox dışı / normal terminal yetkisiyle çalıştırın.
   - SwiftShader yazılım WebGL2 modunda headless Chromium ~25–55 FPS arası çalışır (`test_browser_e2e.py` içinde `T4_03` `>= 20 FPS`, `maxGap < 500 ms`, `gl.getError() === 0` doğrulaması vardır; donanımsal GPU tarayıcısında 60 FPS hedeflenir).
2. **M1/M2 Bilinen Küçük Notlar (Bloklayıcı Değil):**
   - `sim_physics.js` içinde aşırı uç değerlerin aynı anda girilmesi (`massKg=0.5, wingAreaM2=5.0, maxThrustPerMotorN=200`, `T/W=81.6`) açık alt-adım limitini aşabilir; gerçekçi İHA profilleri (`1.5–12 kg`) tamamen kararlıdır (UI'da makul slider/input sınırları koymak faydalı).
   - `sim_physics.js` `Yaw PIDF` kasıtlı olarak `ki=0` kullanır (bank-to-turn'de yaw windup önlemek için).
   - `computeLockHudModel` kameranın arkasındaki çapraz hedeflerde aspect çarpımı kullanmadığı için kenarda ~15° açı sapması oluşur (kadran ve yön doğrudur).

---

## 8. Çalıştırılan Terminal Komutları ve Ortam Araçları

- **Yerel Çalışma Zamanları (Doğrulanmış):**
  - Python: `3.13.7` (`unittest`, `playwright 1.65.2`, `pyserial 3.5`, `numpy 2.5.1`, `scipy 1.17.1`, `requests 2.32.5`, `httpx 0.28.1`; `pytest` ve `py` launcher **yok**)
  - Node.js: `v26.4.0` (yerleşik `node --test` ve ESM desteği)
  - Tarayıcılar: Playwright `chromium-1255` (SwiftShader WebGL2 aktif), ayrıca sistemde `msedge.exe` ve `chrome.exe` kurulu.
- **Doğrudan Çalıştırılan Temel Komutlar:**
  - `node --check O:\SuperNova\sim\sim_physics.js` -> `exit 0`
  - `node --check O:\SuperNova\sim\sim_renderer.js` -> `exit 0`
  - `node --test O:\SuperNova\sim\sim_physics.test.mjs` -> `exit 0` (`30/30` pass)
  - `node --test O:\SuperNova\sim\sim_renderer.test.mjs` -> `exit 0` (`14/14` pass)
  - `node --test O:\SuperNova\tests\test_physics_e2e.mjs` -> `exit 1` (`61/62` pass, `[T1-F5-05]` fail)
  - `$env:SUPERNOVA_SKIP_M3_SCENARIO_FILE="1"; node --test O:\SuperNova\tests\test_scenarios_e2e.mjs` -> `exit 0` (`10 pass, 0 fail, 1 skipped`)
  - `python -X pycache_prefix="$env:TEMP\pyc_tmp" -m py_compile O:\SuperNova\imu_web.py O:\SuperNova\tests\e2e_lib.py O:\SuperNova\tests\run_e2e.py O:\SuperNova\tests\test_server_api.py O:\SuperNova\tests\test_browser_e2e.py` -> `exit 0`
  - `python O:\SuperNova\tests\run_e2e.py --mode selfcheck --json <temp>\selfcheck.json` (normal yetkiyle önceki ajan doğrulamasında) -> `exit 1` (`T1-F5-05` kademeli hatası nedeniyle)

---

## 9. Test Sonuçları Özeti (Devir Anı İtibarıyla)

| Paket / Komut | Toplam | Geçen | Kalan / Hata | Durum | Not |
|---|---:|---:|---:|---|---|
| `sim/sim_physics.test.mjs` | 30 | 30 | 0 | **GEÇTİ** | 13 suite, `156.86 ms` |
| `sim/sim_renderer.test.mjs` | 14 | 14 | 0 | **GEÇTİ** | + 9/9 Challenger probe PASS, `96.40 ms` |
| `tests/test_physics_e2e.mjs` | 62 | 61 | 1 fail | **KISMİ** | Sadece `[T1-F5-05]` `armed: false` test setup hatası |
| `tests/test_scenarios_e2e.mjs` | 11 | 10 | 1 skip | **GEÇTİ** | `sim_scenarios.js` olmadığı için `[T1-F10-04]` skip; `[T1-F8-03]` white-box düzeltilmeli |
| `tests/test_server_api.py` (selfcheck) | 19 | 11 | 6 skip, 2 fail | **KISMİ** | 6 skip = M3 henüz yok; 2 fail = `T1-F5-05` kademeli `selfcheck` fail |
| `tests/test_browser_e2e.py` | 54 | 0 | 54 skip | **BEKLEMEDE** | M3 yok (`AWAITING_M3_INTEGRATION`) + 13 testte assertion güçlendirilecek |
| Playwright WebGL2 Probe | 1 | 1 | 0 | **GEÇTİ** | Chromium `WebGL 2.0 (OpenGL ES 3.0 Chromium)` doğrulandı |
| Python Sözdizimi (`py_compile`) | 5 | 5 | 0 | **GEÇTİ** | Temp `pycache_prefix` ile `exit 0` (sandbox'ta `__pycache__` ACL notu Bölüm 7.3'te) |

---

## 10. Bundan Sonra Yapılması Gereken İşlemlerin Sıralı Listesi (Codex Yol Haritası)

1. **Ortamı ve Temel Testleri Kontrol Et:**
   - `O:\SuperNova\plainFlightController\` dosyalarına dokunmadığını teyit et.
   - `node --test O:\SuperNova\sim\sim_physics.test.mjs` ve `sim_renderer.test.mjs` testlerinin yeşil olduğunu doğrula.
2. **M3 — `O:\SuperNova\sim\sim_scenarios.js` Modülünü Yaz:**
   - 6 Türkçe senaryoyu (`Serbest Uçuş` [pist/havada seçeneği], `Kalkış & Güvenli Tırmanış`, `Yer Gözlemcisi (LOS) Sekiz Çizme & Ters Geliş Pratiği`, `Stall (Perdövites) & CH5 Stabilize Acil Kurtarma Tatbikatı`, `Pist Yaklaşması & Yumuşak İniş`, `Teknofest Savaşan İHA: Rakip İHA Takip & 4 sn Kilitlenme`) implemente et.
   - `sim_renderer.setScenarioObjects({ gates, targetPoint, targetUav, lockInfo })` kontratını kullanarak 3D kapılar, yön okları ve rakip İHA + `4.0 s` kesintisiz kilitlenme durum makinesi üret.
   - Gerçek zamanlı Türkçe koçluk uyarılarını (`"STALL UYARISI — BURNU İNDİR + GAZ VER!"`, `"HIZ DÜŞÜK"`, `"TERS GELİŞ (UÇAK SANA DÖNÜK)"`, `"YUMUŞAK İNİŞ ✓ / SERT İNİŞ ⚠"`) ve senaryo sonu performans özetini/puanlamasını döndür.
3. **M3 — `O:\SuperNova\sim\sim_styles.css` ve `O:\SuperNova\sim\sim_ui.js` Modüllerini Yaz:**
   - `sim_styles.css`: Tüm kuralları `#secSim` altında kapsa; `imu_web.py`'deki global `canvas` kuralını `#secSim canvas` için ez; eski 5 canvas boyutunu asla bozma.
   - `sim_ui.js`:
     - WebGL2 (`#simGlCanvas` vb.) + Canvas2D HUD (`#simHudCanvas`) iki katmanlı kanvası kur, `VTailFlightSim` + `VTailRenderer` + `sim_scenarios.js` orkestrasyonunu 60 FPS `requestAnimationFrame` döngüsünde çalıştır (sekme gizliyken duraklat, `dt` sıçramasını önle, `sim_renderer.resize()` yönet).
     - `window.__supernovaSim = { onTelemetry(d), onTabActive(active), ... }` arayüzünü dışa aç.
     - Giriş kaynağı geçişi (`Gerçek Kumanda (T8FB / COM7)` vs `Klavye / Sanal Çubuk` + `Gamepad API`), `Pitch Tersle`, `ARM/DISARM`, 3 uçuş modu (CH5), rüzgar presetleri + `Ani Rüzgar (Gust)`, kamera butonları + `1`/`2`/`3` kısayolları (yalnızca sekme aktifken!).
     - **Düzenlenebilir Profil Sistemi:** `DEFAULT_AIRCRAFT_PARAMS` değerlerini `"Varsayılan"` profil olarak `localStorage` (`supernova_vtail_profiles_v1`) içinde sakla; `Varsayılan` profil dahil tüm alanları düzenlenebilir yap; `"Yeni Profil Ekle"`, `"Kaydet / Uygula"`, `"Sil"`, `"Fabrika Varsayılanına Sıfırla"`, `"Dışa Aktar"` (JSON), `"İçe Aktar"` (hata korumalı JSON) ekle; her değişiklikte `sim.setAircraftParams(...)` (özellikle `maxThrustPerMotorN` üzerinden!) ve `renderer.setAircraftGeometry(...)` çağır.
     - **Teknofest Paneli:** `computePerformanceMetrics()` ile profiller arası Trade-Off karşılaştırma tablosu + canlı E-M telemetrisi (`Es`, `Ps`, `V_corner`, `turnRateDegS`, `turnRadiusM`, `stallMarginMs`).
4. **M3 — `O:\SuperNova\imu_web.py` Minimal Entegrasyonunu Yap:**
   - Bölüm 6.5'teki kontrata göre `ImuHandler.do_GET` içine güvenli `GET /sim/<dosya>` statik sunumunu ekle (sadece `O:\SuperNova\sim\`, traversal reddi, doğru MIME tipleri).
   - `HTML_PAGE` içine CSS linki, 4. sekme butonu (`data-tab="sim"`), `#secSim`, sekme görünürlük + `onTabActive`, `pollLoop()` içinde `onTelemetry(d)` ve `<script type="module" src="/sim/sim_ui.js"></script>` ekle. Mevcut 3 sekmeye ve 8 POST API ucuna dokunma.
5. **E2E Test Paketindeki Bilinen Hataları Düzelt (`O:\SuperNova\tests\`):**
   - `test_physics_e2e.mjs` `[T1-F5-05]`: `armed: true, modePos: 1` ile yuvarlanma sürtünmesi testini düzelt.
   - `test_scenarios_e2e.mjs` `[T1-F8-03]`: Private sembol regex'ini opaque-box `VTailRenderer` davranış kontrolüne çevir.
   - `test_browser_e2e.py`: Bölüm 7.1'de listelenen 13 zayıf/assertion-free testi gerçek DOM/telemetri/uçuş doğrulamalarıyla güçlendir.
   - `test_server_api.py` / `run_e2e.py`: Nested `selfcheck` tekrarını sadeleştir.
6. **Tam Doğrulama (Hepsi Geçmeden Bitirme):**
   - `python -m py_compile O:\SuperNova\imu_web.py` -> `exit 0` (normal terminalde veya geçici `__pycache__` izin kontrolüyle).
   - `node --test O:\SuperNova\sim\sim_physics.test.mjs` ve `O:\SuperNova\sim\sim_renderer.test.mjs` -> 100% PASS.
   - `python O:\SuperNova\tests\run_e2e.py --mode full --tier all --json O:\SuperNova\tests\full_report.json` -> tüm 146/146 test (HTTP 200, `/data`, `/sim/*`, traversal güvenliği, 6DOF fizik, 6 senaryo, Playwright Chromium WebGL2 0 JS/GL/ağ hatası, kalkış–dönüş–kamera `1/2/3`–sıfırlama, profil save/load, Teknofest kilitlenme & E-M) **%100 PASS**.
   - Canlı sunucu başlatıp (`http://127.0.0.1:8765/`) gerçek yanıtları ve 60 FPS akıcılığı teyit et; `plainFlightController/` dosyalarının değiştirilmediğini son kez doğrula ve kullanıcıya sonuç raporunu sun.
