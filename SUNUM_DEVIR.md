# SuperNova v2.0 · 30 Aralık 2026 sunumu

Sunum Türkiye saatiyle 10.30'da. Çalışma klasöründe henüz Git'e kaydedilmemiş uygulama değişiklikleri var. Bunlar çalışma sürümüdür.

## Hemen çalıştırma

Birincil dosya [SuperNova_Sunum.exe](deliverables/Sunum_1030/SuperNova_Sunum.exe). İkinci seçenek [42 saniyelik yerel kayıt](deliverables/Sunum_1030/SuperNova_Ucus.mp4). [Kısa akış](deliverables/Sunum_1030/ONCE_OKU.txt) aynı klasördedir. Sunum sürümü Chrome veya Edge ile yalnızca yerel adreste geçici bir profil açar. Seri aygıt ve Python kurulumu gerekmez.

Kaynak çalıştırma için `python scripts/sunum_baslat.py` kullanın. Tek dosyalık Windows sürümünü PyInstaller bulunan ortamda `python scripts/sunum_paketle.py` ile üretin. Doğrulama komutu `python tests/verify_sunum.py --exe deliverables/Sunum_1030/SuperNova_Sunum.exe --full-tour`. Kayıt için Playwright, Chromium ve FFmpeg ile `python scripts/sunum_video.py` çalıştırın.

Proje kökünde `python sim_rtx.py --sim-only --local-only --url http://127.0.0.1:8876/` komutunu kullanın. Alternatif olarak `python sim_server.py --port 8877` çalıştırın ve tarayıcıda `http://127.0.0.1:8877/` açın. İki yol da seri cihaz gerektirmez.

Haritada RTE Külliyesi'ni seçin. Yerel veride 4.684 bina ve 933 engel var. Alt+V performans göstergesini, Alt+N yerleşke etiketlerini açar. Gerekirse Modern haritayı ve basit grafikleri seçin.

## Devir durumu

Sunum sürümü hazır. Kaynak sürümde 60 saniyelik otomatik tur, kampüse dönüş ve Modern harita geçişi sınandı. Windows EXE farklı bir çalışma dizininden başlatılıp yüklü Chrome ile de denendi. Proje için AGY ortak çalışma tercihi açık. Canlı bağlantı için aynı proje kökünde Antigravity CLI içinde `agy-start` gerekli. Teslimi doğrulayan bir AGY yanıtı henüz alınmadı.

- Grafik için `sim/sim_renderer.js` ve `tests/bench_graphics.py` üzerinde çalışıldı. Gölge, yansıma, arazi ve nesne görünürlük hesapları güncellendi.
- Fizik için tekerlek başına arazi teması, kanat taraması, yoğunluk, itki sehpası ve uçuş kaydı geliştirildi. `node scripts/eval_propulsion_reference.mjs` üretici tablosundaki farklı pervaneleri karşılaştırır.
- `sim_server.py` yalnızca izinli statik dosyaları sunar. Sivil arşiv 26 dosyalı. Büyük harita verileri ayrı tutulur. Yerel `maps/rte_kulliyesi` verilerini ve `plainFlightController/` referansını koruyun.
- Test komutları `node --test --test-isolation=none "sim/*.test.mjs"` ve `python -m unittest discover -s tests -p "test_*.py"`. Grafik ölçümleri `tmp/rte-*.json` içinde.
- Sunumda “coğrafi referanslı kampüs modeli” ve “ölçümle kalibre edilebilir uçuş modeli” ifadelerini kullanın. 16 kontrol noktası, 12 bina yüksekliği, gerçek 4S 11×8,5 sehpa verisi ve bağımsız uçuş ölçümleri bekleniyor.
