import { DEFAULT_AIRCRAFT_PARAMS, MAX_STATIC_THRUST_PER_MOTOR_N, buildAircraftParams, computePerformanceMetrics, VTailFlightSim, WIND_PRESETS } from './sim_physics.js';
import {
  AIRFOIL_LIBRARY,
  TAIL_TYPES,
  MOTOR_LAYOUTS,
  WING_MOUNTS,
  GEAR_TYPES,
  WING_PLANFORMS,
  WINGTIP_TYPES,
  FUSELAGE_TYPES,
  SURFACE_FINISHES,
  VISUAL_MODELS,
  AIRFRAME_TEMPLATES,
  computeAirframeSummary,
} from './sim_airframe_calc.js';
import {
  benchCsvTemplate, parseReferenceCsv, parseReferenceJson, preparePropulsionCalibration,
  resolvePropulsionCalibration, PROVENANCE_LABELS_TR,
} from './sim_calibration.js';
import { mountDebrief } from './sim_debrief.js';
import { AIRFIELD_MAPS, GRAPHICS_QUALITIES, VISUAL_WEATHER_PRESETS, RTE_TIME_OF_DAY_PRESETS, resolveMapId, VTailRenderer, hangarAvailable } from './sim_renderer.js';
import { GamepadSource } from './sim_gamepad.js';
import { FlightAudio } from './sim_audio.js';
import { SCENARIOS, getScenariosForScope, FlightLesson, lessonAircraftOverrides } from './sim_scenarios.js';
import { loadSimControls, mapRcChannelsForSim, formatKeyCode, campusTourInput, CAMPUS_TOUR_SECONDS } from './sim_controls.js';
import { mountSimControlsPanel } from './sim_controls_ui.js';
import { SimClock, RC_FRESHNESS_MS, isRcPacketFresh } from './sim_clock.js';
import { SessionRecorder, computeRtePhysicsDataSha256, createRteTerrainContextFromData } from './sim_session.js';

const root = document.getElementById('secSim');
const simScope = root?.dataset?.simScope === 'civil' ? 'civil' : 'all';
const simOnlyMode = root?.dataset?.simMode === 'sim-only';
const presentationMode = simOnlyMode && new URLSearchParams(location.search).get('sunum') === '1';
const visibleScenarios = getScenariosForScope(simScope);
const formatScopeLabel = (label) => (
  simScope === 'civil'
    ? String(label).replace(/\s*·\s*TB2 Tarzı/gi, '').replace(/\(\s*TB2\s*\/\s*/gi, '(')
    : label
);
const storageKey = 'supernova_vtail_profiles_v1';
const defaultName = 'SuperNova';
const legacyDefaultName = 'Varsayılan';
const cameras = { los: 'Yer Gözlemcisi (LOS)', chase: 'Takip (Chase)', fpv: 'Kokpit (FPV)', hangar: 'Hangar / Yüzey Kontrol' };

const enumFields = [
  ['tailType', 'Kuyruk Tipi', Object.values(TAIL_TYPES).map(t => [t.id, formatScopeLabel(t.label)])],
  ['motorLayout', 'Motor Yerleşimi', Object.values(MOTOR_LAYOUTS).map(m => [m.id, m.label])],
  ['wingMount', 'Kanat Yerleşimi', Object.values(WING_MOUNTS).map(w => [w.id, w.label])],
  ['airfoilType', 'Kanat Profili (Airfoil)', Object.values(AIRFOIL_LIBRARY).map(a => [a.id, a.label])],
  ['wingPlanform', 'Kanat Planformu', Object.values(WING_PLANFORMS).map(x => [x.id, x.label])],
  ['wingtipType', 'Kanat Ucu Tasarımı', Object.values(WINGTIP_TYPES).map(x => [x.id, x.label])],
  ['fuselageType', 'Gövde Geometrisi', Object.values(FUSELAGE_TYPES).map(x => [x.id, x.label])],
  ['surfaceFinish', 'Yüzey Kaplaması', Object.values(SURFACE_FINISHES).map(x => [x.id, x.label])],
  ['gearType', 'İniş Takımı', Object.values(GEAR_TYPES).map(g => [g.id, g.label])],
  ['visualModel', '3D Gövde Görünümü (CAD)', Object.values(VISUAL_MODELS).map(v => [v.id, v.label])],
];

const geomFields = [
  ['massKg', 'Kuru Kütle (kg)', 0.5, 50],
  ['payloadMassKg', 'Faydalı Yük (kg)', 0, 25],
  ['wingspanM', 'Kanat açıklığı (m)', 0.6, 5],
  ['wingAreaM2', 'Kanat alanı (m²)', 0.1, 3],
  ['wingDihedralDeg', 'Kanat dihedrali (°)', -5, 20],
  ['wingSweepDeg', 'Kanat ok açısı (°)', 0, 35],
  ['wingWashoutDeg', 'Kanat Burulması / Washout (°)', -2, 5],
  ['cgOffsetMacPct', 'CG kayması (% MAC, + arka)', -10, 12],
  ['tailArmRatio', 'Kuyruk Kolu Çarpanı', 0.70, 1.45],
  ['aileronDiffPct', 'Aileron Diferansiyeli (%)', 0, 60],
  ['vTailDihedralDeg', 'V / Ters-V Kuyruk açısı (°)', 15, 75],
  ['vTailElevatorMix', 'Elevatör miksi (%)', 10, 100, 100],
  ['vTailRudderMix', 'Dümen miksi (%)', 10, 100, 100],
  ['fieldElevationM', 'Saha rakımı (m)', -500, 6000],
  ['airTempC', 'Hava sıcaklığı (°C)', -40, 55],
];

const hwPropFields = [
  ['batteryCellsS', 'Batarya LiPo (S)', 2, 14],
  ['batteryCapacityMah', 'Batarya kapasitesi (mAh)', 500, 40000],
  ['motorKv', 'Motor KV (dev/dk/V)', 100, 5000],
  ['motorRmOhm', 'Motor iç direnci (Ω)', 0.005, 0.5],
  ['escMaxCurrentA', 'ESC maks. akım (A)', 10, 300],
  ['propDiameterIn', 'Pervane çapı (inç)', 3, 36],
  ['propPitchInHw', 'Pervane hatvesi (inç)', 2, 30],
  ['propBlades', 'Pervane pal sayısı', 2, 4],
];

const manualOverrideFields = [
  ['maxThrustPerMotorN', 'Motor başına statik itki (N)', 1, MAX_STATIC_THRUST_PER_MOTOR_N],
  ['propMaxRpm', 'Tam gaz yüklü devir (dev/dk)', 500, 60000],
  ['propPitchIn', 'Manuel hatve sınırı (inç, 0 = oto)', 0, 60],
  ['cruiseSpeedMs', 'Seyir hızı (m/s)', 8, 80],
  ['cl0', 'C_L0 (Sıfır açıda kaldırma)', -0.5, 1.2],
  ['clAlpha', 'C_Lα (Kaldırma eğimi 1/rad)', 1, 8],
  ['clMax', 'C_Lmax (Maks. kaldırma)', 0.5, 2.5],
  ['stallAlphaDeg', 'Stall açısı (°)', 6, 30],
  ['cd0', 'C_D0 (Parazit sürükleme)', 0.005, 0.25],
  ['oswaldE', 'Oswald verimi (e)', 0.3, 1],
  ['rho', 'Hava yoğunluğu ρ (kg/m³)', 0.3, 2],
  ['gravity', 'Yerçekimi (m/s²)', 1, 20],
  ['gearHeightM', 'İniş takımı yüksekliği (m)', 0.05, 1],
];

const numericFields = [...geomFields, ...hwPropFields, ...manualOverrideFields];
const hwPropKeys = new Set(hwPropFields.map(([k]) => k));
const geomAeroKeys = new Set([
  'wingDihedralDeg', 'wingSweepDeg', 'wingWashoutDeg', 'tailArmRatio', 'aileronDiffPct',
  'fieldElevationM', 'airTempC', 'wingspanM', 'wingAreaM2', 'externalPodDrag',
]);
const manualPropKeys = new Set(['maxThrustPerMotorN', 'propMaxRpm', 'propPitchIn', 'cruiseSpeedMs']);
const manualAeroKeys = new Set(['cl0', 'clAlpha', 'clMax', 'stallAlphaDeg', 'cd0', 'oswaldE', 'rho', 'gearHeightM']);

const comparison = [
  ['Kanat yükü (kg/m²)', 'wingLoadingKgM2'],
  ['İtki/ağırlık', 'thrustToWeight'],
  ['Statik Marj (%)', 'staticMarginPct'],
  ['Stall (m/s)', 'stallSpeed1gMs'],
  ['Tahmini Uçuş (dk)', 'estFlightTimeMin'],
  ['En iyi L/D', 'maxLiftToDrag'],
  ['Tam gaz düz uçuş (km/sa)', 'maxLevelSpeedMs', 3.6],
  ['Hatve hızı (km/sa)', 'propPitchSpeedMs', 3.6],
];

const primaryGauges = [
  ['alt', presentationMode ? 'İrtifa (AGL)' : 'İrtifa', 'm', s => Number.isFinite(s.pose.agl) ? s.pose.agl : s.pose.up],
  ['vz', 'Dikey hız', 'm/s', s => s.velocity.verticalSpeedMs],
  ['heading', 'İstikamet', '°', s => s.pose.yawDeg],
];

const secondaryGauges = [
  ['simThrustN', 'Anlık itki', 'N', s => s.surfaces.motor1ThrustN + s.surfaces.motor2ThrustN],
  ['simRpm', 'Devir', 'dev/dk', s => s.surfaces.propRpm],
  ['bank', 'Yatış', '°', s => s.pose.rollDeg],
  ['nose', 'Yunuslama', '°', s => s.pose.pitchDeg],
  ['windSpeed', 'Rüzgar', 'm/s', s => s.velocity.windSpeedMs],
  ['flightTime', 'Süre', 'sn', s => s.status.flightTimeS],
  ['angleOfAttack', 'Hücum açısı', '°', s => s.velocity.aoaDeg],
  ['loadFactor', 'Yük', 'g', s => s.velocity.gForce],
  ['simPowerW', 'Güç', 'W', s => s.propulsion?.powerW ?? 0],
  ['simCurrentA', 'Paket Akım', 'A', s => s.propulsion?.currentA ?? 0],
  ['simEscCurrentA', 'ESC/Motor', 'A', s => s.propulsion?.escCurrentMaxA ?? 0],
  ['simVoltV', 'Batarya V', 'V', s => s.propulsion?.packVoltageV ?? ((cachedAircraftParams?.batteryCellsS || 3) * 3.85)],
  ['simBattPct', 'Batarya %', '%', s => s.propulsion?.batteryRemainingPct ?? 100],
  ['simEscTemp', 'ESC Sıc.', '°C', s => Math.max(s.damage?.escTempL ?? 15, s.propulsion?.motorCount === 2 ? (s.damage?.escTempR ?? 15) : -99)],
  ['simStallPct', 'Stall', '%', s => Math.round(Math.max(s.aero?.leftStallFrac ?? 0, s.aero?.rightStallFrac ?? 0) * 100)],
];

const gauges = [...primaryGauges, ...secondaryGauges];
const energy = [
  ['specificEnergyM', 'Özgül enerji Es', 'm'], ['specificExcessPowerMs', 'Özgül aşırı güç Ps', 'm/s'],
  ['cornerSpeedMs', 'Köşe hızı', 'm/s'], ['turnRateDegS', 'Dönüş hızı', '°/s'],
  ['turnRadiusM', 'Yarıçap', 'm'], ['accelStallSpeedMs', 'Yatış stall', 'm/s'],
  ['stallMarginMs', 'Stall marjı', 'm/s'],
];

const metricCells = list => list.map(([id, label, unit]) =>
  '<div><dt>' + label + '</dt><dd><output id="' + id + '">—</output> ' + unit + '</dd></div>').join('');
const fieldInputs = list => list.map(([key, label, min, max]) =>
  `<label>${label}<input type="number" id="sim-${key}" min="${min}" max="${max}" step="any" required></label>`).join('');
const options = entries => entries.map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
const enumSelects = list => list.map(([key, label, opts]) =>
  `<label>${label}<select id="sim-${key}">${options(opts)}</select></label>`).join('');

root.innerHTML = `
${presentationMode ? `<header class="sim-presentation-head">
  <div class="sim-brand"><svg viewBox="0 0 44 38" width="42" height="36" aria-hidden="true">
    <path fill="currentColor" d="M2 28 22 2l20 26-20-12z"/><path fill="#e6f6ff" d="m10 34 12-13 12 13-12-6z"/>
  </svg><strong>SuperNova</strong><span>v2.0</span></div>
  <div id="simPlace">Marmara Üniversitesi · RTE Külliyesi</div>
  <output id="simTourStatus" aria-live="off">Kampüs yükleniyor…</output>
  <button type="button" id="simShowAll">Kokpit ve ayarlar</button>
  <button type="button" id="simShowFull">Tam ekran</button>
</header>` : ''}
<div class="sim-workspace">
  <section class="sim-panel sim-panel-cockpit">
    <div class="sim-cockpit-top">
      <div class="sim-row sim-cockpit-bar">
        <label class="sim-inline-field">Senaryo<select id="simLesson">${options(visibleScenarios.map(s => [s.id, s.label]))}</select></label>
        <label class="sim-inline-field" id="startLabel">Başlangıç<select id="simStart"><option value="runway">Pist</option><option value="airborne">Havada</option><option value="hand_launch">El Fırlatma (Hand Launch)</option></select></label>
        <label class="sim-inline-field">Harita<select id="simMap">${options(Object.values(AIRFIELD_MAPS).map(m => [m.id, m.label]))}</select></label>
        <label class="sim-inline-field">Grafik<select id="simGraphics">${options(Object.values(GRAPHICS_QUALITIES).map(g => [g.id, g.label]))}</select></label>
        <label class="sim-inline-field" title="Açık: donanım VSync (requestAnimationFrame). Kapalı: tarayıcı içi sınırsız zamanlayıcı; gerçek Chrome/Edge DXGI swapchain VSync kapatma için python sim_rtx.py --vsync-off gerekir.">VSync<select id="simVsync"><option value="on" selected>Açık</option><option value="off">Kapalı</option></select></label>
        <label class="sim-inline-field">FPS Sınırı<select id="simFpsLimit"><option value="0" selected>VSync / Sınırsız</option><option value="240">240 FPS</option><option value="144">144 FPS</option><option value="120">120 FPS</option><option value="60">60 FPS</option><option value="30">30 FPS</option></select></label>
        <label class="sim-inline-field" title="WebGL2 powerPreference tercihi. Windows Optimus dizüstülerde işletim sistemi GPU sabitlemesi için python sim_rtx.py --gpu low-power veya high-performance gerekebilir.">GPU<select id="simGpuPref"><option value="high-performance" selected>Harici GPU (Yüksek Perf.)</option><option value="low-power">Dahili GPU (Düşük Güç)</option><option value="default">Sistem Varsayılanı</option></select></label>
        <label class="sim-inline-field">Çözünürlük<select id="simResolution"><option value="auto" selected>Otomatik (%100)</option><option value="scale:0.75">%75 Ölçek</option><option value="scale:0.5">%50 Ölçek</option><option value="1280x720">1280×720</option><option value="1920x1080">1920×1080</option><option value="2560x1440">2560×1440</option><option value="2560x1600">2560×1600</option></select></label>
        <button id="simReset">Uçuşu Sıfırla</button>
        <button type="button" id="simOpenReview">Kayıt İncele</button>
        <button type="button" id="simFullscreen" title="Tam ekran">Tam Ekran</button>
      </div>
      <p id="simMapNotice" class="sim-status" role="status" hidden></p>
      <div class="sim-row sim-cam-bar" aria-label="Kamera">${Object.entries(cameras).map(([id, label], i) => {
        const short = id === 'los' ? 'LOS' : id === 'chase' ? 'Takip' : id === 'fpv' ? 'FPV' : 'Hangar';
        return `<button data-camera="${id}" title="${label}">${i + 1}·${short}</button>`;
      }).join('')}
        <button type="button" data-review-cam="orbit" class="sim-rv-only-cam" hidden title="İnceleme yörünge kamerası">Yörünge</button>
        <button type="button" data-review-cam="free" class="sim-rv-only-cam" hidden title="İnceleme serbest kamerası">Serbest</button>
        ${presentationMode ? `<span id="simTour" hidden>
          <button type="button" data-campus-view="A">Kampüs</button>
          <button type="button" data-campus-view="B">Fakülte</button>
          <button type="button" data-campus-view="E">Cephe</button>
          <button type="button" data-campus-view="C">Pist</button>
          <button type="button" data-campus-view="D">Gün batımı</button>
          <button type="button" id="simDemoFlight" title="Serbest uçuşu havada, takip kamerasıyla başlat">Manuel uçuş</button>
          <button type="button" id="simAutoTour" title="Sanal pilot ile rüzgârsız kampüs turu">Otomatik tur · 60 sn</button>
        </span>` : ''}
        <button type="button" id="simSound" aria-pressed="false">Sesi aç</button>
        <label class="sim-check sim-vol-wrap">Ses<input id="simVolume" type="range" min="0" max="100" value="100" style="width:72px"><output id="simVolOut">100%</output></label>
        <span id="simStatePill" class="sim-mode-pill" data-state="live">CANLI</span>
        <span class="sim-note sim-gpu-tag">GPU · <output id="simGpu">Bekleniyor</output></span>
      </div>
    </div>
    <dl class="sim-metrics sim-instruments" aria-label="Canlı uçuş göstergeleri">
      <div><dt>Hava hızı</dt><dd><output id="speed">—</output> m/s <span class="sim-kmh"><output id="simSpeedKmh">—</output> km/sa</span></dd></div>
      ${metricCells(primaryGauges)}
    </dl>
    <div class="sim-stage" tabindex="0" aria-label="Uçuş kumandası"><canvas id="simGlCanvas" aria-label="Üç boyutlu uçuş sahnesi"></canvas><canvas id="simHudCanvas" aria-label="Uçuş göstergeleri"></canvas><div id="simMapAttribution" class="sim-map-attribution" hidden>© OpenStreetMap contributors (ODbL) · AWS Terrain Tiles · EOX S2 Cloudless 2024 (CC BY 4.0)</div></div>
    <div id="simHangarHint" class="sim-hangar-bar" hidden><span class="sim-note">Çubuklarla yüzeyleri, F/G ile flapları kontrol edin.</span>
      <label class="sim-inline-field">Açı (°)<input id="simHangarAngle" type="range" min="-180" max="180" value="20"></label></div>
    <section id="simDebrief" hidden><h3>Uçuş sonrası değerlendirme</h3>
      <output aria-live="polite"></output>
      <fieldset class="sim-traces"><legend>Grafikte göster</legend></fieldset>
      <canvas aria-label="Seçilen uçuş verilerinin zamana göre değişimi"></canvas>
      <button type="button" data-format="json">JSON indir</button> <button type="button" data-format="csv">CSV indir</button></section>
    <dl class="sim-metrics sim-telemetry-grid" aria-label="Uçuş telemetrisi">${metricCells(secondaryGauges)}</dl>
    <div class="sim-coach-bar">
      <p class="sim-coach" id="simCoach"></p>
      <p id="simResult" class="sim-status sim-result-pill"></p>
    </div>
    <details open class="sim-em-details"><summary>Enerji ve manevra göstergeleri (E-M)</summary><dl class="sim-metrics sim-em-grid">${metricCells(energy)}</dl></details>
    <details id="simVisualDetails" class="sim-em-details"><summary>Görsel &amp; Erişilebilirlik (Yalnız Görsel Efektler)</summary>
      <div class="sim-row sim-compact-row">
        <label class="sim-inline-field">Görsel Hava<select id="simVisualWeather">${options(Object.values(VISUAL_WEATHER_PRESETS).map(w => [w.id, w.label]))}</select></label>
        <label class="sim-inline-field">Islak Pist <output id="simWetnessOut">0%</output><input id="simWetness" type="range" min="0" max="100" value="0" style="width:90px"></label>
        <label class="sim-inline-field">3B Ölçek<select id="simRenderScale"><option value="1" selected>100% (Tam)</option><option value="0.85">85%</option><option value="0.75">75%</option></select></label>
        <label class="sim-check"><input id="simReducedMotion" type="checkbox">Hareketi Azalt</label>
        <label class="sim-check"><input id="simTextureEnabled" type="checkbox" checked>Yüzey Dokuları (01 Texture · Alt+T)</label>
        <label class="sim-check"><input id="simShadowsEnabled" type="checkbox" checked>Güneş Gölgeleri (02 Shadow · Alt+S)</label>
        <label class="sim-check"><input id="simPbrNormalEnabled" type="checkbox" checked>Normal Map &amp; PBR (03 PBR · Alt+P)</label>
        <label class="sim-check"><input id="simSssEnabled" type="checkbox" checked>Işık Geçirgenliği (04 SSS · Alt+B)</label>
        <label class="sim-check"><input id="simPlanarReflectionEnabled" type="checkbox" checked>Düzlemsel Yansıma (05 Water · Alt+R)</label>
        <label class="sim-check"><input id="simCausticsEnabled" type="checkbox" checked>Su Kaustikleri (06 Caustics · Alt+C)</label>
        <label class="sim-check"><input id="simVolumetricFogEnabled" type="checkbox" checked>Hacimsel Sis (07 VolFog · Alt+F)</label>
        <label class="sim-inline-field">Sis Adımı<select id="simVolFogSteps"><option value="12" selected>12 (240 FPS)</option><option value="16">16 (Hızlı)</option><option value="24">24 (Dengeli)</option><option value="30">30 (Yüksek)</option></select></label>
        <label class="sim-inline-field">Gölge<select id="simShadowRes"><option value="2048" selected>2048 (Dengeli)</option><option value="4096">4096 (Ultra)</option></select></label>
        <label class="sim-check"><input id="simBloomEnabled" type="checkbox" checked>HDR Parlama (08 Bloom · Alt+E)</label>
        <label class="sim-check"><input id="simFxaaEnabled" type="checkbox" checked>FXAA Kenar Yumuşatma (Alt+X)</label>
        <label class="sim-check"><input id="simFlareTestEnabled" type="checkbox">Alev / Flare Testi (08 Flare · Alt+L)</label>
        <label class="sim-check"><input id="simCampusPropsEnabled" type="checkbox" checked>Kampüs Çevre Detayları (Alt+K)</label>
        <label class="sim-check"><input id="simCampusLabelsEnabled" type="checkbox">Kampüs Etiketleri (Alt+N)</label>
        <label class="sim-check"><input id="simPerfOverlayEnabled" type="checkbox">Performans Göstergesi (Alt+V)</label>
        <label class="sim-inline-field">RTE Işık<select id="simRteTimeOfDay">${options(Object.values(RTE_TIME_OF_DAY_PRESETS).map(t => [t.id, t.label]))}</select></label>
      </div>
      <div id="simReviewCamControls" class="sim-row sim-compact-row" hidden>
        <label class="sim-inline-field">Yörünge Yön<input id="simOrbitYaw" type="range" min="-180" max="180" value="35" style="width:80px"></label>
        <label class="sim-inline-field">Eğim<input id="simOrbitPitch" type="range" min="0" max="75" value="22" style="width:70px"></label>
        <label class="sim-inline-field">Mesafe<input id="simOrbitDist" type="range" min="2" max="40" step="0.5" value="4.5" style="width:75px"></label>
        <label class="sim-inline-field">FOV<input id="simReviewFov" type="range" min="25" max="85" value="52" style="width:70px"></label>
      </div>
      <p class="sim-note sim-micro-note">Bu ayarlar yalnızca görsel sunumu etkiler; simüle edilen rüzgâr, sürtünme ve fizik değişmez. HUD her zaman tam çözünürlükte çizilir.</p>
    </details>
  </section>
  <section class="sim-panel sim-panel-controls"><h2>Kumanda &amp; Çevre</h2>
    <div class="sim-row sim-compact-row">
      <label class="sim-grow">Kaynak<select id="simSource">${simOnlyMode ? '<option value="virtual">Klavye / Sanal Çubuk</option><option value="usb_rc">USB RC Kumanda (AT9S Pro / HID)</option><option value="gamepad">Oyun Kolu / Gamepad (PS5 DualSense / Xbox)</option>' : '<option value="virtual">Klavye / Sanal Çubuk</option><option value="usb_rc">USB RC Kumanda (AT9S Pro / HID)</option><option value="gamepad">Oyun Kolu / Gamepad (PS5 DualSense / Xbox)</option><option value="rc">Gerçek Kumanda (T8FB / GCS)</option>'}</select></label>
      <label class="sim-check"><input id="simInvert" type="checkbox">Pitch Tersle</label>
    </div>
    <div class="sim-status-strip"><p id="simLink" class="sim-status"></p><p id="simFc"></p></div>
    <fieldset id="simVirtual">
      <div class="sim-row sim-compact-row">
        <button id="simArm">ARM</button>
        <label class="sim-grow">Mod (CH5)<select id="simMode">${options(['PASS_THROUGH', 'RATE', 'SELF_LEVELLED'].map((label, i) => [i, label]))}</select></label>
      </div>
      <div class="sim-stick-grid">
        ${[['Gaz', 0, 100], ['Roll', -100, 100], ['Pitch', -100, 100], ['Yaw', -100, 100]].map(([key, min, max]) =>
          `<label>${key}<input id="sim${key}" type="range" min="${min}" max="${max}" step="${key === 'Gaz' ? 'any' : '1'}" value="0"></label>`).join('')}
      </div>
      <div class="sim-row sim-compact-row" id="simFlapRow" hidden><button type="button" id="simFlapStep">Flap: %0</button><span class="sim-note">F/G ile %0/%50/%100</span></div>
      <p class="sim-note sim-micro-note" id="simKbHelp"></p>
    </fieldset>
    <p id="simPadHelp" class="sim-note sim-micro-note" hidden>USB RC kumanda veya Gamepad bağlayıp bir çubuğu oynatın / tuşa basın: USB RC (4–8 eksen AETR) otomatik tanınır; ARM için kumanda tuşu, T tuşu veya ARM düğmesi kullanılabilir.</p>
    <p id="simCommands" class="sim-note sim-micro-note"></p>
    <div class="sim-subpanel"><h3>Hava koşulları</h3>
      <label>Rüzgar<select id="simWind">${options(Object.values(WIND_PRESETS).map(w => [w.id, w.label]))}</select></label>
      <div class="sim-wind-grid">
        <label><span>Hız <output id="simWindSpeedOut">0</output> m/s</span><input id="simWindSpeed" type="range" min="0" max="18" step="0.1" value="0"></label>
        <label><span>Yön <output id="simWindDirOut">180</output>°</span><input id="simWindDir" type="range" min="0" max="359" value="180"></label>
      </div>
      <div class="sim-check-row">
        <label class="sim-check"><input id="simShear" type="checkbox">Rüzgâr makası</label>
        <label class="sim-check"><input id="simThermal" type="checkbox">Termik</label>
        <label class="sim-check"><input id="simGust" type="checkbox">Ani Rüzgar (Gust)</label>
      </div>
    </div>
    <div class="sim-subpanel"><h3>Arıza &amp; Batarya</h3>
      <label class="sim-check" title="Pilot Eğitimi Gerçekçilik Modu (IMU, 50 Hz Servo, LiPo 1-RC, Motor Termal, Stall/Spin)"><input id="simRealism" type="checkbox" checked>Pilot Gerçekçiliği</label>
      <label class="sim-check" title="ESC/motor aşırı ısınma, düşük pil (LVC), pervane/iniş takımı ve aşırı-G kanat kırımı"><input id="simFailures" type="checkbox">Arıza &amp; Hasar Simülasyonu</label>
      <p class="sim-note sim-micro-note" id="simTrainingConfig" hidden></p>
      <label id="simTrimControl" hidden><span>V-kuyruk yön trimi (<output id="simYawTrimValue">0</output>%)</span>
        <input id="simYawTrim" type="range" min="-50" max="50" step="1" value="0">
      </label>
      <p id="simDamageStatus" class="sim-status" hidden></p>
      <label>Motor durumu<select id="simMotorFault"><option value="1,1">İki Motor Normal</option><option value="0,1">Sol Motor Arızası</option><option value="1,0">Sağ Motor Arızası</option><option value="0,0">Tam Motor Kesintisi (Dead-Stick)</option></select></label>
    </div>
  </section>
</div>
<section class="sim-panel"><h2>Uçak profilleri &amp; Donanım Mühendisliği</h2>
  <div class="sim-row">
    <label>Profiller<select id="simProfile"></select></label>
    <label id="nameLabel" hidden>Yeni profil adı<input type="text" id="simProfileName" maxlength="64"></label>
    <button id="simSave">Kaydet / Uygula</button><button id="simNew">Yeni Profil Ekle</button><button id="simDelete">Sil</button>
    <button id="simFactory">Fabrika Varsayılanına Sıfırla</button>
  </div>
  <p id="profileNotice" class="sim-status" role="status"></p>

  <div class="sim-section-hdr">1. Gövde, Kuyruk, Kanat &amp; İniş Takımı Seçimi</div>
  <div class="sim-fields">
    ${enumSelects(enumFields)}
    <label class="sim-check"><input type="checkbox" id="sim-hasFlaps">Flap Sistemi (3 Kademe)</label>
    <label class="sim-check"><input type="checkbox" id="sim-externalPodDrag">Harici Görev Podu / Gimbal (+CD0)</label>
  </div>

  <div class="sim-section-hdr">2. Fiziksel Ölçüler, CG &amp; Saha Atmosferi</div>
  <div class="sim-fields">${fieldInputs(geomFields)}</div>

  <div class="sim-section-hdr">3. Gerçek Güç Sistemi Donanımı (Motor KV · Batarya S · Pervane İnç/Hatve)</div>
  <p class="sim-note">Motor KV, batarya seri hücre (S), ESC akım limiti ve pervane ölçülerini girdiğinizde statik itki, yüklü devir, akım ve tam gaz hızları gerçek tork dengesiyle hesaplanır.</p>
  <div class="sim-fields">${fieldInputs(hwPropFields)}</div>

  <details id="simBench"><summary>İtki sehpası kalibrasyonu</summary>
    <p class="sim-note">Tek motorda ölçülen PWM yüzdesini, yük altındaki paket gerilimini ve akımını, devri ve itkiyi girin. En az üç gaz basamağını fit, ayrı bir basamağı holdout olarak işaretleyin. Sıcaklığı °C, basıncı Pa, itkiyi N cinsinden yazın.</p>
    <div class="sim-row">
      <button id="simBenchTemplate">CSV şablonu indir</button>
      <button id="simBenchImport">CSV veya JSON uygula</button>
      <input id="simBenchFile" type="file" hidden accept=".csv,.json,text/csv,application/json">
      <button id="simBenchClear" disabled>Kalibrasyonu kaldır</button>
    </div>
    <p class="sim-note" id="simBenchStatus"></p>
    <p class="sim-status" id="simBenchNotice" role="status"></p>
  </details>

  <details id="simManualOverride"><summary>Gelişmiş: Hesaplanan / Manuel Geçersiz Kılma Değerleri (İtki · Devir · Aerodinamik Katsayılar)</summary>
    <p class="sim-note">Üstteki donanım veya geometri alanları değiştirildiğinde aşağıdaki alanlar otomatik güncellenir; doğrudan buradaki değerleri değiştirirseniz manuel geçersiz kılma etkin olur.</p>
    <div class="sim-fields">${fieldInputs(manualOverrideFields)}</div>
  </details>

  <div class="sim-summary-box" id="simDerivedBox">
    <h3>Simülatör Tarafından Hesaplanan Mühendislik &amp; Aerodinamik Özeti</h3>
    <dl class="sim-summary-grid" id="simDerivedSummary"></dl>
    <div class="sim-warn-list" id="simDerivedWarnings"></div>
  </div>

  <div class="sim-row"><button id="simExport">JSON Dışa Aktar</button><button id="simImport">JSON İçe Aktar</button>
    <input type="file" id="simFile" accept="application/json,.json" hidden></div>
  <h3>Profil karşılaştırması</h3><div class="sim-scroll"><table><thead><tr><th>Profil</th>${comparison.map(([label]) => '<th>' + label + '</th>').join('')}</tr></thead><tbody id="simComparison"></tbody></table></div>
</section>
<section class="sim-panel"><details id="simControlsDetails"></details></section>`;

const elements = Object.fromEntries(Array.from(root.querySelectorAll('[id]'), el => [el.id, el]));
function setPresentationLayout(compact) {
  document.body.classList.toggle('sim-showcase', compact);
  elements.simShowAll.textContent = compact ? 'Kokpit ve ayarlar' : 'Sunuma dön';
}
if (presentationMode) {
  setPresentationLayout(true);
  for (const option of elements.simGraphics.options) {
    option.title = option.text;
    option.text = option.value === 'advanced' ? 'Gelişmiş' : 'Basit';
  }
  elements.simShowAll.onclick = () => setPresentationLayout(!document.body.classList.contains('sim-showcase'));
  elements.simShowFull.onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await root.requestFullscreen();
    } catch { elements.simShowFull.title = 'Tarayıcının tam ekran kısayolunu kullanın'; }
  };
  document.addEventListener('fullscreenchange', () => {
    elements.simShowFull.textContent = document.fullscreenElement ? 'Ekranı küçült' : 'Tam ekran';
  });
}
const show = (id, value) => {
  const el = elements[id];
  if (el && el.textContent !== value) el.textContent = value;
};
const sim = new VTailFlightSim();
let cachedAircraftParams = sim.getAircraftParams();
const alertTileCache = new Map();
let lastRenderAtMs = 0;
let renderDtAcc = 0;
let prevSimState = null;
let currSimState = null;
const syncVisualStateSnap = (state) => {
  prevSimState = state || null;
  currSimState = state || null;
};
const lerpNum = (a, b, t) => (Number.isFinite(a) && Number.isFinite(b) ? (a + (b - a) * t) : b);
const lerpAngleDeg = (a, b, t) => {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return b;
  const da = (((b - a) % 360) + 540) % 360 - 180;
  return a + da * t;
};
const visualInterpScratch = {
  pose: { webglPos: [0, 0, 0], forward: [0, 0, -1], right: [1, 0, 0], upVec: [0, 1, 0] },
  velocity: { windVector: [0, 0, 0] },
  surfaces: {},
  propulsion: null,
};
function interpolateVisualState(prev, curr, alpha) {
  if (!prev || !curr || prev === curr) return curr;
  const t = Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1;
  if (t >= 0.999) return curr;
  if (Boolean(prev.status?.crashed) !== Boolean(curr.status?.crashed)) return curr;
  const pp = prev.pose;
  const cp = curr.pose;
  if (!pp || !cp || !Array.isArray(pp.webglPos) || !Array.isArray(cp.webglPos)) return curr;
  const dx = cp.webglPos[0] - pp.webglPos[0];
  const dy = cp.webglPos[1] - pp.webglPos[1];
  const dz = cp.webglPos[2] - pp.webglPos[2];
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz) || (dx * dx + dy * dy + dz * dz) > 2500) {
    return curr;
  }

  const out = visualInterpScratch;
  const op = out.pose;
  op.north = lerpNum(pp.north, cp.north, t);
  op.east = lerpNum(pp.east, cp.east, t);
  op.up = lerpNum(pp.up, cp.up, t);
  op.agl = lerpNum(pp.agl, cp.agl, t);
  op.webglPos[0] = pp.webglPos[0] + dx * t;
  op.webglPos[1] = pp.webglPos[1] + dy * t;
  op.webglPos[2] = pp.webglPos[2] + dz * t;
  const rawYaw = lerpAngleDeg(pp.yawDeg, cp.yawDeg, t);
  op.yawDeg = ((rawYaw % 360) + 360) % 360;
  op.pitchDeg = lerpNum(pp.pitchDeg, cp.pitchDeg, t);
  op.rollDeg = lerpAngleDeg(pp.rollDeg, cp.rollDeg, t);

  // Gimbal-lock-free orthonormal basis nlerp for 3D attitude & camera continuity
  const pf = pp.forward, cf = cp.forward, pu = pp.upVec, cu = cp.upVec;
  if (Array.isArray(pf) && Array.isArray(cf) && Array.isArray(pu) && Array.isArray(cu)) {
    let fx = pf[0] + (cf[0] - pf[0]) * t;
    let fy = pf[1] + (cf[1] - pf[1]) * t;
    let fz = pf[2] + (cf[2] - pf[2]) * t;
    const fl = Math.hypot(fx, fy, fz);
    if (fl > 1e-6) { fx /= fl; fy /= fl; fz /= fl; }
    else { fx = cf[0]; fy = cf[1]; fz = cf[2]; }
    let ux = pu[0] + (cu[0] - pu[0]) * t;
    let uy = pu[1] + (cu[1] - pu[1]) * t;
    let uz = pu[2] + (cu[2] - pu[2]) * t;
    const dotFU = ux * fx + uy * fy + uz * fz;
    ux -= dotFU * fx; uy -= dotFU * fy; uz -= dotFU * fz;
    const ul = Math.hypot(ux, uy, uz);
    if (ul > 1e-6) { ux /= ul; uy /= ul; uz /= ul; }
    else { ux = cu[0]; uy = cu[1]; uz = cu[2]; }
    let rx = fy * uz - fz * uy;
    let ry = fz * ux - fx * uz;
    let rz = fx * uy - fy * ux;
    const rl = Math.hypot(rx, ry, rz) || 1;
    op.forward[0] = fx; op.forward[1] = fy; op.forward[2] = fz;
    op.upVec[0] = ux; op.upVec[1] = uy; op.upVec[2] = uz;
    op.right[0] = rx / rl; op.right[1] = ry / rl; op.right[2] = rz / rl;
  } else {
    op.forward[0] = cf?.[0] ?? 0; op.forward[1] = cf?.[1] ?? 0; op.forward[2] = cf?.[2] ?? -1;
    op.upVec[0] = cu?.[0] ?? 0; op.upVec[1] = cu?.[1] ?? 1; op.upVec[2] = cu?.[2] ?? 0;
    op.right[0] = cp.right?.[0] ?? 1; op.right[1] = cp.right?.[1] ?? 0; op.right[2] = cp.right?.[2] ?? 0;
  }

  const pv = prev.velocity, cv = curr.velocity;
  if (pv && cv) {
    const ov = out.velocity;
    Object.assign(ov, cv);
    ov.airspeedMs = lerpNum(pv.airspeedMs, cv.airspeedMs, t);
    ov.airspeedKmh = lerpNum(pv.airspeedKmh, cv.airspeedKmh, t);
    ov.groundspeedMs = lerpNum(pv.groundspeedMs, cv.groundspeedMs, t);
    ov.verticalSpeedMs = lerpNum(pv.verticalSpeedMs, cv.verticalSpeedMs, t);
    ov.aoaDeg = lerpNum(pv.aoaDeg, cv.aoaDeg, t);
    ov.betaDeg = lerpNum(pv.betaDeg, cv.betaDeg, t);
    ov.gForce = lerpNum(pv.gForce, cv.gForce, t);
    ov.stallProximity = lerpNum(pv.stallProximity, cv.stallProximity, t);
    ov.windSpeedMs = lerpNum(pv.windSpeedMs, cv.windSpeedMs, t);
    const rawWDir = lerpAngleDeg(pv.windDirDeg, cv.windDirDeg, t);
    ov.windDirDeg = ((rawWDir % 360) + 360) % 360;
    if (Array.isArray(pv.windVector) && Array.isArray(cv.windVector)) {
      out.velocity.windVector = visualInterpScratch.velocity.windVector;
      ov.windVector[0] = lerpNum(pv.windVector[0], cv.windVector[0], t);
      ov.windVector[1] = lerpNum(pv.windVector[1], cv.windVector[1], t);
      ov.windVector[2] = lerpNum(pv.windVector[2], cv.windVector[2], t);
    }
  } else {
    out.velocity = cv;
  }

  const ps = prev.surfaces, cs = curr.surfaces;
  if (ps && cs) {
    const os = out.surfaces;
    Object.assign(os, cs);
    os.aileron = lerpNum(ps.aileron, cs.aileron, t);
    os.elevator = lerpNum(ps.elevator, cs.elevator, t);
    os.rudder = lerpNum(ps.rudder, cs.rudder, t);
    os.flap = lerpNum(ps.flap, cs.flap, t);
    os.tailLeft = lerpNum(ps.tailLeft, cs.tailLeft, t);
    os.tailRight = lerpNum(ps.tailRight, cs.tailRight, t);
    os.throttle = lerpNum(ps.throttle, cs.throttle, t);
    os.propRpm = lerpNum(ps.propRpm, cs.propRpm, t);
    if (Number.isFinite(ps.propAngle) && Number.isFinite(cs.propAngle)) {
      os.propAngle = lerpNum(ps.propAngle, cs.propAngle, t);
    }
    os.motor1ThrustN = lerpNum(ps.motor1ThrustN, cs.motor1ThrustN, t);
    os.motor2ThrustN = lerpNum(ps.motor2ThrustN, cs.motor2ThrustN, t);
  } else {
    out.surfaces = cs;
  }

  const ppr = prev.propulsion, cpr = curr.propulsion;
  if (ppr && cpr) {
    const opr = out.propulsion || (out.propulsion = {});
    Object.assign(opr, cpr);
    if (Number.isFinite(ppr.rotorRpmL) && Number.isFinite(cpr.rotorRpmL)) opr.rotorRpmL = lerpNum(ppr.rotorRpmL, cpr.rotorRpmL, t);
    if (Number.isFinite(ppr.rotorRpmR) && Number.isFinite(cpr.rotorRpmR)) opr.rotorRpmR = lerpNum(ppr.rotorRpmR, cpr.rotorRpmR, t);
  } else {
    out.propulsion = cpr;
  }

  out.performance = curr.performance;
  out.aero = curr.aero;
  out.fc = curr.fc;
  out.damage = curr.damage;
  out.realism = curr.realism;
  out.status = curr.status;
  return out;
}
const refreshCachedAircraftParams = (p = null) => {
  cachedAircraftParams = p || sim.getAircraftParams();
  return cachedAircraftParams;
};
let lastReviewActive = false;
let preReviewLiveCamera = 'chase';
let reviewRafPrevNow = null;
let lastReviewRenderKey = '';
let reviewPendingResetTemporal = false;
const reviewCamButtons = Array.from(root.querySelectorAll('[data-review-cam]'));
const tourButtons = Array.from(root.querySelectorAll('[data-campus-view]'));
let campusView = '';
let tourFlying = false;
const syncReviewUiChrome = (rvState) => {
  const inReview = Boolean(rvState?.reviewMode);
  if (elements.simTour) elements.simTour.hidden = inReview || !sim.getTerrainContext();
  for (const b of reviewCamButtons) b.hidden = !inReview;
  if (elements.simReviewCamControls) elements.simReviewCamControls.hidden = !inReview;
  if (elements.simStatePill) {
    elements.simStatePill.dataset.state = inReview ? 'review' : 'live';
    elements.simStatePill.textContent = inReview ? 'KAYIT İNCELEME' : 'CANLI';
  }
  if (inReview && !lastReviewActive) {
    if (presentationMode) {
      releaseTourControls();
      setPresentationLayout(false);
    }
    if (campusView) setCamera(camera);
    preReviewLiveCamera = (camera === 'orbit' || camera === 'free') ? 'chase' : camera;
    simClock.pause();
    held.clear();
    audio.silence();
    renderer?.resetTemporalState();
    reviewRafPrevNow = null;
    lastReviewRenderKey = '';
    reviewPendingResetTemporal = true;
    lastRenderAtMs = 0;
    syncVisualStateSnap(sim.getState());
  } else if (!inReview && lastReviewActive) {
    simClock.pause();
    held.clear();
    if (camera === 'orbit' || camera === 'free') {
      camera = preReviewLiveCamera;
      renderer?.setCameraMode(camera);
    }
    renderer?.resetTemporalState();
    reviewRafPrevNow = null;
    lastReviewRenderKey = '';
    reviewPendingResetTemporal = false;
    lastRenderAtMs = 0;
    lastDisplay = -Infinity;
    syncVisualStateSnap(sim.getState());
  }
  lastReviewActive = inReview;
};
const displayDebrief = mountDebrief(elements.simDebrief, { onReviewChange: syncReviewUiChrome });
if (elements.simOpenReview) {
  elements.simOpenReview.onclick = () => displayDebrief.openDrawer();
}
if (elements.simFullscreen) {
  elements.simFullscreen.onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await root.querySelector('.sim-stage')?.requestFullscreen?.();
    } catch {}
  };
}
for (const btn of reviewCamButtons) {
  btn.onclick = () => {
    if (!displayDebrief.getState().reviewMode) return;
    camera = btn.dataset.reviewCam;
    renderer?.setCameraMode(camera);
    renderer?.resetTemporalState();
    for (const b of reviewCamButtons) b.setAttribute('aria-pressed', String(b === btn));
  };
}
const syncVisualEnv = () => {
  const weather = elements.simVisualWeather?.value || 'clear';
  const wetness = Math.max(0, Math.min(1, (+elements.simWetness?.value || 0) / 100));
  show('simWetnessOut', `${Math.round(wetness * 100)}%`);
  renderer?.setVisualEnvironment({ weather, wetness });
};
if (elements.simVisualWeather) {
  elements.simVisualWeather.onchange = () => {
    const preset = VISUAL_WEATHER_PRESETS[elements.simVisualWeather.value];
    if (preset && elements.simWetness) elements.simWetness.value = String(Math.round(preset.wetness * 100));
    syncVisualEnv();
  };
}
if (elements.simWetness) elements.simWetness.oninput = syncVisualEnv;
if (elements.simRenderScale) {
  elements.simRenderScale.onchange = () => {
    const sc = Number(elements.simRenderScale.value) || 1.0;
    renderer?.setResolutionTarget?.(null);
    renderer?.setRenderScale(sc);
    if (elements.simResolution) {
      const nextRes = sc === 1.0 ? 'auto' : (Math.abs(sc - 0.75) < 1e-3 ? 'scale:0.75' : elements.simResolution.value);
      elements.simResolution.value = nextRes;
      try { localStorage.setItem(resolutionKey, nextRes); } catch {}
    }
    lastRenderAtMs = 0;
  };
}
if (elements.simReducedMotion) {
  elements.simReducedMotion.onchange = () => {
    renderer?.setReducedMotion(elements.simReducedMotion.checked);
  };
}
if (elements.simTextureEnabled) {
  elements.simTextureEnabled.onchange = () => {
    renderer?.setTextureEnabled(elements.simTextureEnabled.checked);
  };
}
if (elements.simShadowsEnabled) {
  elements.simShadowsEnabled.onchange = () => {
    renderer?.setShadowsEnabled(elements.simShadowsEnabled.checked);
  };
}
if (elements.simPbrNormalEnabled) {
  elements.simPbrNormalEnabled.onchange = () => {
    renderer?.setPbrNormalEnabled(elements.simPbrNormalEnabled.checked);
  };
}
if (elements.simSssEnabled) {
  elements.simSssEnabled.onchange = () => {
    renderer?.setSssEnabled(elements.simSssEnabled.checked);
  };
}
if (elements.simPlanarReflectionEnabled) {
  elements.simPlanarReflectionEnabled.onchange = () => {
    renderer?.setPlanarReflectionEnabled(elements.simPlanarReflectionEnabled.checked);
  };
}
if (elements.simCausticsEnabled) {
  elements.simCausticsEnabled.onchange = () => {
    renderer?.setCausticsEnabled(elements.simCausticsEnabled.checked);
  };
}
if (elements.simVolumetricFogEnabled) {
  elements.simVolumetricFogEnabled.onchange = () => {
    renderer?.setVolumetricFogEnabled(elements.simVolumetricFogEnabled.checked);
  };
}
if (elements.simVolFogSteps) {
  elements.simVolFogSteps.onchange = () => {
    renderer?.setVolumetricFogConfig({ steps: Number(elements.simVolFogSteps.value) || 12 });
    lastRenderAtMs = 0;
  };
}
if (elements.simShadowRes) {
  elements.simShadowRes.onchange = () => {
    renderer?.setShadowConfig({ resolution: Number(elements.simShadowRes.value) || 2048 });
    lastRenderAtMs = 0;
  };
}
const vsyncKey = 'supernova_vsync_mode_v1';
const fpsLimitKey = 'supernova_fps_limit_v1';
const gpuPrefKey = 'supernova_gpu_pref_v1';
const resolutionKey = 'supernova_resolution_preset_v1';
const VALID_FPS_LIMITS = new Set(['0', '240', '144', '120', '60', '30']);
const VALID_GPU_PREFS = new Set(['high-performance', 'low-power', 'default']);
const VALID_RES_PRESETS = new Set(['auto', 'scale:0.75', 'scale:0.5', '1280x720', '1920x1080', '2560x1440', '2560x1600']);

let vsyncMode = 'on';
try {
  const savedVsync = localStorage.getItem(vsyncKey);
  if (savedVsync === 'on' || savedVsync === 'off') vsyncMode = savedVsync;
} catch {}
if (elements.simVsync) elements.simVsync.value = vsyncMode;

let fpsLimitVal = presentationMode ? '60' : '0';
try {
  const savedFps = localStorage.getItem(fpsLimitKey);
  if (savedFps && VALID_FPS_LIMITS.has(savedFps)) fpsLimitVal = savedFps;
} catch {}
if (elements.simFpsLimit) elements.simFpsLimit.value = fpsLimitVal;

let gpuPrefVal = 'high-performance';
try {
  const savedGpu = localStorage.getItem(gpuPrefKey);
  if (savedGpu && VALID_GPU_PREFS.has(savedGpu)) gpuPrefVal = savedGpu;
} catch {}
if (elements.simGpuPref) elements.simGpuPref.value = gpuPrefVal;

let resolutionPresetVal = 'auto';
try {
  const savedRes = localStorage.getItem(resolutionKey);
  if (savedRes && VALID_RES_PRESETS.has(savedRes)) resolutionPresetVal = savedRes;
} catch {}
if (elements.simResolution) elements.simResolution.value = resolutionPresetVal;

function applyResolutionPreset(preset) {
  const key = VALID_RES_PRESETS.has(preset) ? preset : 'auto';
  resolutionPresetVal = key;
  if (elements.simResolution) elements.simResolution.value = key;
  try { localStorage.setItem(resolutionKey, key); } catch {}
  if (key === 'auto') {
    renderer?.setResolutionTarget?.(null);
    renderer?.setRenderScale?.(1.0);
    if (elements.simRenderScale) elements.simRenderScale.value = '1';
  } else if (key.startsWith('scale:')) {
    const sc = Number(key.slice(6)) || 1.0;
    renderer?.setResolutionTarget?.(null);
    renderer?.setRenderScale?.(sc);
    if (elements.simRenderScale && (sc === 0.75 || sc === 1.0)) {
      elements.simRenderScale.value = String(sc);
    }
  } else {
    const [rw, rh] = key.split('x').map(Number);
    if (Number.isFinite(rw) && Number.isFinite(rh) && rw > 0 && rh > 0) {
      renderer?.setRenderScale?.(1.0);
      renderer?.setResolutionTarget?.({ width: rw, height: rh });
      if (elements.simRenderScale) elements.simRenderScale.value = '1';
    }
  }
  lastRenderAtMs = 0;
  return key;
}

if (elements.simVsync) {
  elements.simVsync.onchange = () => {
    vsyncMode = elements.simVsync.value === 'off' ? 'off' : 'on';
    try { localStorage.setItem(vsyncKey, vsyncMode); } catch {}
    lastRenderAtMs = 0;
    syncLoop();
    stage.focus({ preventScroll: true });
  };
}
if (elements.simFpsLimit) {
  elements.simFpsLimit.onchange = () => {
    const raw = String(elements.simFpsLimit.value);
    fpsLimitVal = VALID_FPS_LIMITS.has(raw) ? raw : '0';
    elements.simFpsLimit.value = fpsLimitVal;
    try { localStorage.setItem(fpsLimitKey, fpsLimitVal); } catch {}
    lastRenderAtMs = 0;
    stage.focus({ preventScroll: true });
  };
}
if (elements.simResolution) {
  elements.simResolution.onchange = () => {
    applyResolutionPreset(elements.simResolution.value);
    stage.focus({ preventScroll: true });
  };
}
if (elements.simBloomEnabled) {
  elements.simBloomEnabled.onchange = () => {
    renderer?.setBloomEnabled(elements.simBloomEnabled.checked);
  };
}
if (elements.simFxaaEnabled) {
  elements.simFxaaEnabled.onchange = () => {
    renderer?.setFxaaEnabled(elements.simFxaaEnabled.checked);
  };
}
if (elements.simFlareTestEnabled) {
  elements.simFlareTestEnabled.onchange = () => {
    renderer?.setFlareTestEnabled(elements.simFlareTestEnabled.checked);
  };
}
if (elements.simCampusPropsEnabled) {
  elements.simCampusPropsEnabled.onchange = () => {
    renderer?.setCampusPropsEnabled(elements.simCampusPropsEnabled.checked);
  };
}
if (elements.simCampusLabelsEnabled) {
  elements.simCampusLabelsEnabled.onchange = () => {
    renderer?.setCampusLabelsEnabled(elements.simCampusLabelsEnabled.checked);
  };
}
if (elements.simPerfOverlayEnabled) {
  elements.simPerfOverlayEnabled.onchange = () => {
    renderer?.setPerfOverlayEnabled(elements.simPerfOverlayEnabled.checked);
  };
}
if (elements.simRteTimeOfDay) {
  elements.simRteTimeOfDay.onchange = () => {
    renderer?.setRteTimeOfDay(elements.simRteTimeOfDay.value);
  };
}
const syncReviewCamSliders = () => {
  renderer?.setReviewCamera({
    yawDeg: Number(elements.simOrbitYaw?.value) || 35,
    pitchDeg: Number(elements.simOrbitPitch?.value) || 22,
    distanceM: Number(elements.simOrbitDist?.value) || 4.5,
    fovDeg: Number(elements.simReviewFov?.value) || 52,
  });
};
for (const el of [elements.simOrbitYaw, elements.simOrbitPitch, elements.simOrbitDist, elements.simReviewFov]) {
  if (el) el.oninput = syncReviewCamSliders;
}
const hangarButton = root.querySelector('[data-camera="hangar"]');
let lastDebriefTime = null, originalTrainingParams = null;
const audio = new FlightAudio();
let userMuted = presentationMode;

function syncSoundButton() {
  elements.simSound.setAttribute('aria-pressed', String(audio.enabled));
  show('simSound', audio.enabled ? 'Sesi kapat' : 'Sesi aç');
}
async function enableSound({ playConfirm = false } = {}) {
  try {
    audio.setVolume(+elements.simVolume.value / 100);
    await audio.setEnabled(true, { playConfirm });
    syncSoundButton();
  } catch {
    await audio.setEnabled(false).catch(() => {});
    elements.simSound.setAttribute('aria-pressed', 'false');
    show('simSound', 'Ses açılamadı · yeniden dene');
  }
}
elements.simSound.onclick = async () => {
  elements.simSound.blur();
  if (audio.enabled) {
    userMuted = true;
    await audio.setEnabled(false).catch(() => {});
    syncSoundButton();
  } else {
    userMuted = false;
    await enableSound({ playConfirm: true });
  }
};
elements.simVolume.oninput = () => {
  const v = +elements.simVolume.value / 100;
  show('simVolOut', elements.simVolume.value + '%');
  audio.setVolume(v);
  if (!userMuted && !audio.enabled && v > 0) enableSound();
};

let renderer, lesson, packet = null, lastPacketAt = -Infinity;
let active = false, frame = 0, lastDisplay = -Infinity;
const simClock = new SimClock();
const sessionRecorder = new SessionRecorder();
let camera = 'chase', armed = false, flapPos = 0;
let simControls = loadSimControls(typeof localStorage !== 'undefined' ? localStorage : null);
const gamepad = new GamepadSource(simControls.gamepad, { deviceKind: 'standard' });
const usbRc = new GamepadSource(simControls.usbRc, { deviceKind: 'usb_rc' });
const held = new Set();

const controlsUi = mountSimControlsPanel(elements.simControlsDetails, simControls, next => {
  simControls = next;
  gamepad.setConfig(simControls.gamepad);
  usbRc.setConfig(simControls.usbRc);
  updateKbHelp();
}, { simOnly: simOnlyMode });

function updateKbHelp() {
  const kb = simControls.keyboard;
  show('simKbHelp',
    `${formatKeyCode(kb.rollLeft)}/${formatKeyCode(kb.rollRight)} yatış, ` +
    `${formatKeyCode(kb.pitchUp)}/${formatKeyCode(kb.pitchDown)} burun, ` +
    `${formatKeyCode(kb.yawLeft)}/${formatKeyCode(kb.yawRight)} dümen. ` +
    `${formatKeyCode(kb.throttleUp)}/${formatKeyCode(kb.throttleDown)} gaz, ${formatKeyCode(kb.brake)} fren, ` +
    `${formatKeyCode(kb.flapUp)}/${formatKeyCode(kb.flapDown)} flap, ${formatKeyCode(kb.armToggle)} ARM, ${formatKeyCode(kb.resetFlight)} sıfırla.`
  );
}
updateKbHelp();

const limit = v => Math.max(-1, Math.min(1, v));
const axis = (negative, positive) => Number(positive.some(k => held.has(k))) - Number(negative.some(k => held.has(k)));
const virtual = () => elements.simSource.value === 'virtual';

const RESOLVED_SUPERNOVA_DEFAULT = sim.setAircraftParams({
  ...DEFAULT_AIRCRAFT_PARAMS,
  ...AIRFRAME_TEMPLATES.supernova.params,
  propulsionMode: 'hardware',
  aeroMode: 'auto',
});

function factoryParams() {
  const out = {};
  for (const [k] of enumFields) out[k] = RESOLVED_SUPERNOVA_DEFAULT[k];
  out.hasFlaps = RESOLVED_SUPERNOVA_DEFAULT.hasFlaps;
  out.externalPodDrag = RESOLVED_SUPERNOVA_DEFAULT.externalPodDrag;
  for (const [k] of numericFields) out[k] = RESOLVED_SUPERNOVA_DEFAULT[k];
  out.propulsionMode = RESOLVED_SUPERNOVA_DEFAULT.propulsionMode;
  out.aeroMode = RESOLVED_SUPERNOVA_DEFAULT.aeroMode;
  return out;
}

const isUntouchedLegacyProfile = p => (
  Math.abs((p?.massKg ?? 6) - 6) < 1e-6 &&
  (p?.airfoilType === undefined || p.airfoilType === 'naca_2412') &&
  (p?.motorKv === undefined || p.motorKv === 525) &&
  (p?.propulsionMode === undefined || p.propulsionMode === 'manual') &&
  (p?.wingDihedralDeg === undefined || p.wingDihedralDeg === 0)
);

const VALID_ENUMS = {
  tailType: TAIL_TYPES,
  motorLayout: MOTOR_LAYOUTS,
  wingMount: WING_MOUNTS,
  airfoilType: AIRFOIL_LIBRARY,
  wingPlanform: WING_PLANFORMS,
  wingtipType: WINGTIP_TYPES,
  fuselageType: FUSELAGE_TYPES,
  surfaceFinish: SURFACE_FINISHES,
  gearType: GEAR_TYPES,
  visualModel: VISUAL_MODELS,
};

const TPL_PREFIX = '__tpl__:';
const builtInTemplates = Object.values(AIRFRAME_TEMPLATES).filter(t => t.id !== 'supernova');
function builtInId(sel) {
  return typeof sel === 'string' && sel.startsWith(TPL_PREFIX) ? sel.slice(TPL_PREFIX.length) : '';
}
function isBuiltInSelection(sel) {
  const id = builtInId(sel);
  return Boolean(id && id !== 'supernova' && Object.hasOwn(AIRFRAME_TEMPLATES, id));
}
function builtInDisplayName(tplId) {
  const tpl = Object.hasOwn(AIRFRAME_TEMPLATES, tplId) ? AIRFRAME_TEMPLATES[tplId] : null;
  return tpl ? formatScopeLabel(tpl.label).split(' (')[0].trim().slice(0, 64) : defaultName;
}
function builtInParams(tplId) {
  const tpl = Object.hasOwn(AIRFRAME_TEMPLATES, tplId) ? AIRFRAME_TEMPLATES[tplId] : null;
  if (!tpl) return factoryParams();
  return {
    ...DEFAULT_AIRCRAFT_PARAMS,
    ...tpl.params,
    propulsionMode: 'hardware',
    aeroMode: 'auto',
  };
}

function readProfiles(data) {
  if (data?.version !== 1 || !Array.isArray(data.profiles) || !data.profiles.length) throw Error();
  const hasSuperNova = data.profiles.some(item => item?.name === defaultName);
  const names = new Set();
  const profiles = data.profiles.map(({ name: rawName, params }) => {
    if (typeof rawName !== 'string' || !rawName.trim() || rawName !== rawName.trim() || rawName.length > 64 || rawName.startsWith(TPL_PREFIX)) throw Error();
    const migratedFromLegacy = !hasSuperNova && rawName === legacyDefaultName;
    const name = migratedFromLegacy ? defaultName : rawName;
    if (names.has(name)) throw Error();
    names.add(name);
    if (migratedFromLegacy && isUntouchedLegacyProfile(params)) {
      return { name, params: factoryParams() };
    }
    const values = {};
    for (const [key] of enumFields) {
      const rawEnum = params?.[key];
      if (rawEnum === undefined) {
        values[key] = DEFAULT_AIRCRAFT_PARAMS[key];
      } else if (typeof rawEnum === 'string' && Object.hasOwn(VALID_ENUMS[key], rawEnum)) {
        values[key] = rawEnum;
      } else {
        throw Error();
      }
    }
    values.hasFlaps = params?.hasFlaps === undefined ? DEFAULT_AIRCRAFT_PARAMS.hasFlaps : Boolean(params.hasFlaps);
    values.externalPodDrag = params?.externalPodDrag === undefined
      ? DEFAULT_AIRCRAFT_PARAMS.externalPodDrag
      : Boolean(params.externalPodDrag);
    for (const [key, , min, max, scale = 1] of numericFields) {
      const v = params?.[key] === undefined ? DEFAULT_AIRCRAFT_PARAMS[key] : params[key];
      if (!Number.isFinite(v) || v * scale < min || v * scale > max) throw Error();
      values[key] = v;
    }
    values.propulsionMode = params?.propulsionMode === 'hardware' || params?.propulsionMode === 'manual'
      ? params.propulsionMode
      : DEFAULT_AIRCRAFT_PARAMS.propulsionMode;
    values.aeroMode = params?.aeroMode === 'auto' || params?.aeroMode === 'manual'
      ? params.aeroMode
      : DEFAULT_AIRCRAFT_PARAMS.aeroMode;
    if (params?.calibrationSummary != null) {
      values.calibrationSummary = resolvePropulsionCalibration(values, params.calibrationSummary);
      if (!values.calibrationSummary || values.propulsionMode !== 'hardware') throw Error();
    }
    const isUntouchedPreviousSuperNova = (
      !values.calibrationSummary &&
      name === defaultName &&
      (values.surfaceFinish === 'epo_foam' || values.surfaceFinish === 'eps_foam') &&
      Math.abs(values.massKg - 5.5) < 1e-6 &&
      values.airfoilType === 'naca_4412' &&
      values.wingPlanform === 'rectangular' &&
      values.gearType === 'tricycle' &&
      values.motorLayout === 'twin_wing' &&
      Math.abs(values.wingDihedralDeg - 15) < 1e-6 &&
      Math.abs(values.wingspanM - 1.4) < 1e-6 &&
      Math.abs(values.wingAreaM2 - 0.35) < 1e-6 &&
      values.motorKv === 900 &&
      values.escMaxCurrentA === 60 &&
      values.batteryCellsS === 4 &&
      values.batteryCapacityMah === 8000 &&
      values.propDiameterIn === 12 &&
      values.propPitchInHw === 6 &&
      values.propBlades === 2 &&
      values.propulsionMode === 'hardware' &&
      values.aeroMode === 'auto'
    );
    if (isUntouchedPreviousSuperNova) {
      values.surfaceFinish = 'eps_foam';
      values.propDiameterIn = 11;
      values.propPitchInHw = 8.5;
      values.propBlades = 2;
    }
    return { name, params: values };
  });
  const selected = !hasSuperNova && data.selected === legacyDefaultName ? defaultName : data.selected;
  if (!names.has(defaultName) || (!names.has(selected) && !isBuiltInSelection(selected))) throw Error();
  const rawLast = !hasSuperNova && data.lastSaved === legacyDefaultName ? defaultName : data.lastSaved;
  const lastSaved = typeof rawLast === 'string' && names.has(rawLast)
    ? rawLast
    : (names.has(selected) ? selected : defaultName);
  return { version: 1, selected, lastSaved, profiles };
}

let library = {
  version: 1,
  selected: defaultName,
  lastSaved: defaultName,
  profiles: [{ name: defaultName, params: factoryParams() }],
};
let newProfile = false;
let needsMigrationPersist = false;
let factoryConfirmPending = false;
let factoryConfirmTimer = 0;
function clearFactoryConfirm() {
  factoryConfirmPending = false;
  if (factoryConfirmTimer) {
    clearTimeout(factoryConfirmTimer);
    factoryConfirmTimer = 0;
  }
  show('simFactory', 'Fabrika Varsayılanına Sıfırla');
}
try {
  const raw = localStorage.getItem(storageKey);
  if (raw) {
    const parsed = JSON.parse(raw);
    library = readProfiles(parsed);
    const oldSn = parsed?.profiles?.find(item => item?.name === defaultName)?.params;
    const newSn = library.profiles.find(item => item?.name === defaultName)?.params;
    needsMigrationPersist = parsed?.selected !== library.selected ||
      parsed?.profiles?.[0]?.name !== library.profiles?.[0]?.name ||
      oldSn?.surfaceFinish !== newSn?.surfaceFinish ||
      oldSn?.propDiameterIn !== newSn?.propDiameterIn ||
      oldSn?.propPitchInHw !== newSn?.propPitchInHw ||
      oldSn?.propBlades !== newSn?.propBlades;
  }
} catch { show('profileNotice', 'Kayıt okunamadı. SuperNova varsayılan değerleri yüklendi.'); }

function persist(message) {
  try { localStorage.setItem(storageKey, JSON.stringify(library)); show('profileNotice', message); }
  catch { show('profileNotice', 'Profil bu oturumda etkin. Tarayıcı kaydına yazılamadı.'); }
}
function activeProfile() {
  if (isBuiltInSelection(library.selected)) {
    const id = builtInId(library.selected);
    return { name: builtInDisplayName(id), params: builtInParams(id), builtIn: true };
  }
  return library.profiles.find(p => p.name === library.selected);
}

function syncMotorFaultOptions(motorCount) {
  const sel = elements.simMotorFault;
  if (!sel) return;
  const prev = sel.value;
  const opts = motorCount === 1
    ? [['1,1', 'Motor Normal'], ['0,0', 'Motor Kesintisi (Dead-Stick)']]
    : [
        ['1,1', 'İki Motor Normal'],
        ['0,1', 'Sol Motor Arızası'],
        ['1,0', 'Sağ Motor Arızası'],
        ['0,0', 'Çift Motor Kesintisi (Dead-Stick)'],
      ];
  sel.innerHTML = options(opts);
  sel.value = opts.some(([v]) => v === prev) ? prev : opts[0][0];
}

function syncFlapUi(hasFlaps) {
  elements.simFlapRow.hidden = !hasFlaps;
  if (!hasFlaps) flapPos = 0;
  show('simFlapStep', `Flap: %${Math.round(flapPos * 100)}`);
}

function renderDerivedSummary(p) {
  const s = computeAirframeSummary(p);
  const cal = p.calibrationSummary;
  elements.simBenchClear.disabled = !cal;
  show('simBenchStatus', cal
    ? [
      PROVENANCE_LABELS_TR[cal.provenance], cal.dataSource,
      `${cal.fitCount} ayar noktası, ortalama mutlak itki hatası %${cal.fitMaePct}`,
      `${cal.holdoutCount} bağımsız kontrol noktası, ortalama mutlak itki hatası %${cal.holdoutMaePct}`,
      `Kontrol RMSE değerleri ${cal.holdoutRmseN} N, ${cal.holdoutRpmRmse} dev/dk, ${cal.holdoutCurrentRmseA} A`,
      `Ortalama itki sapması ${cal.holdoutBiasN} N (model − ölçüm)`,
    ].filter(Boolean).join(' · ')
    : 'Sehpa kalibrasyonu kapalı. Kalibrasyon donanım değiştiğinde kaldırılır.');
  show('simBenchNotice', '');
  const items = [
    ...(s.payloadMassKg > 0
      ? [['Toplam Kalkış Kütlesi', `${s.effectiveMassKg.toFixed(2)} kg (${Number(p.massKg).toFixed(2)} boş + ${s.payloadMassKg.toFixed(2)} yük)`]]
      : []),
    ['Statik İtki / Motor', `${s.staticThrustPerMotorN.toFixed(1)} N (${s.staticThrustPerMotorKgf.toFixed(2)} kgf)`],
    ['Toplam Statik İtki', `${s.totalStaticThrustN.toFixed(1)} N (${s.motorCount} motor) · T/W ${s.thrustToWeight.toFixed(2)}`],
    ['Tam Gaz Devir & Uç Hızı', `${s.staticRpm} dev/dk · Mach ${s.tipMach.toFixed(2)}`],
    ['Tam Gaz Akım & Güç', `${s.staticCurrentA.toFixed(1)} A · ${Math.round(s.staticPowerW)} W (${s.staticPackVoltageV.toFixed(1)} V)`],
    ['Tahmini Uçuş & Menzil', `${s.estFlightTimeMin.toFixed(1)} dk (${s.cruiseCurrentA.toFixed(1)} A) · ${s.estRangeKm.toFixed(1)} km`],
    ['Saha Yoğunluğu (ISA)', `ρ ${s.rho.toFixed(3)} kg/m³ · Y.İrtifa ${Math.round(s.densityAltitudeM)} m`],
    ['Geometri & Kanat Yükü', `AR ${s.aspectRatio.toFixed(2)} · MAC ${s.meanChordM.toFixed(3)} m · ${s.wingLoadingKgM2.toFixed(1)} kg/m²`],
    ['Aerodinamik Polar', `CL0 ${Number(p.cl0).toFixed(2)} · CLα ${Number(p.clAlpha).toFixed(2)} · CD0 ${Number(p.cd0).toFixed(4)} · e ${Number(p.oswaldE).toFixed(2)}`],
    ['Stall Hızları (1g / 55°)', `${s.stallSpeed1gMs.toFixed(1)} m/s (${(s.stallSpeed1gMs * 3.6).toFixed(0)} km/sa) / ${(s.stallSpeed55BankMs * 3.6).toFixed(0)} km/sa`],
    ...(p.hasFlaps ? [['Flap Açık Stall Hızı', `${s.stallSpeedFlapMs.toFixed(1)} m/s (${(s.stallSpeedFlapMs * 3.6).toFixed(0)} km/sa)`]] : []),
    ['En İyi L/D & Süzülüş', `L/D ${s.maxLiftToDrag.toFixed(1)} @ ${(s.bestGlideSpeedMs * 3.6).toFixed(0)} km/sa · Önerilen ${(s.optCruiseSpeedMs * 3.6).toFixed(0)} km/sa`],
    ['Düz Uçuş Maks. & Hatve Hızı', `${s.maxLevelSpeedMs > 0 ? (s.maxLevelSpeedMs * 3.6).toFixed(0) + ' km/sa' : 'Yetersiz'} · Hatve ${(s.propPitchSpeedMs * 3.6).toFixed(0)} km/sa`],
    ['Statik Marj (CG)', `%${s.staticMarginPct.toFixed(1)}`],
    ['Tırmanma & Kalkış Koşusu', `+${s.maxClimbRateMs.toFixed(1)} m/s · ${p.gearType === 'belly_handlaunch' ? 'El Fırlatma' : Math.round(s.takeoffDistanceM) + ' m pist'}`],
  ];
  elements.simDerivedSummary.innerHTML = items.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
  if (s.warnings.length) {
    elements.simDerivedWarnings.innerHTML = s.warnings.map(w => `<div class="sim-warn-item">⚠ ${w}</div>`).join('');
  } else {
    elements.simDerivedWarnings.innerHTML = '';
  }
}

function writeFormInputs(p) {
  for (const [key] of enumFields) elements['sim-' + key].value = p[key];
  elements['sim-hasFlaps'].checked = Boolean(p.hasFlaps);
  elements['sim-externalPodDrag'].checked = Boolean(p.externalPodDrag);
  for (const [key, , , , scale = 1] of numericFields) {
    elements['sim-' + key].value = +(Number(p[key]) * scale).toFixed(6);
  }
  const isVTail = p.tailType === 'v_tail' || p.tailType === 'inverted_v_tail';
  for (const k of ['vTailDihedralDeg', 'vTailElevatorMix', 'vTailRudderMix']) {
    elements['sim-' + k].disabled = !isVTail;
  }
}

function apply(params) {
  const training = lesson?.lesson.field;
  if (originalTrainingParams) {
    sim.setAircraftParams(originalTrainingParams);
    originalTrainingParams = null;
  }
  const realismMode = elements.simRealism?.checked ? 'pilot' : 'standard';
  const failuresEnabled = Boolean(elements.simFailures?.checked);
  const applied = sim.setAircraftParams({ ...params, realismMode, failuresEnabled });
  refreshCachedAircraftParams(applied);
  renderer?.setAircraftGeometry(applied);
  syncMotorFaultOptions(applied.motorCount);
  syncFlapUi(applied.hasFlaps);
  renderDerivedSummary(applied);
  if (training) resetFlight();
  else if (sessionRecorder.initial) sessionRecorder.recordParamsChange(simClock.tickIndex, applied);
  return applied;
}

function compare(params) {
  const body = elements.simComparison;
  body.replaceChildren();
  const active = activeProfile();
  const rows = newProfile
    ? [...library.profiles, { name: elements.simProfileName.value || 'Yeni profil', params }]
    : (active?.builtIn ? [...library.profiles, active] : library.profiles);
  for (const item of rows) {
    const edited = !newProfile && item === active;
    const profile = edited ? params : item.params;
    const metrics = computePerformanceMetrics(profile);
    const row = body.insertRow();
    row.insertCell().textContent = item.name;
    for (const [, key, scale = 1] of comparison) {
      const belowStall = key === 'specificExcessPowerCruiseMs' && profile.cruiseSpeedMs < metrics.stallSpeed1gMs;
      const cell = row.insertCell();
      if (belowStall) cell.textContent = 'Düz seyir mümkün değil';
      else if (key === 'minTurnRadiusM' && metrics.maxSustainedTurnRateDegS === 0) cell.textContent = 'Sürekli dönüş mümkün değil';
      else if (key === 'maxLevelSpeedMs' && metrics[key] === 0) cell.textContent = 'Düz uçuş mümkün değil';
      else cell.textContent = (Number(metrics[key]) * scale).toFixed(2);
    }
  }
}

function loadProfile() {
  newProfile = false;
  elements.nameLabel.hidden = true;
  const customGroup = document.createElement('optgroup');
  customGroup.label = 'Özel Profiller';
  const customProfiles = library.profiles.filter(p => p.name !== defaultName);
  if (customProfiles.length) {
    customGroup.append(...customProfiles.map(p => new Option(p.name, p.name)));
  } else {
    const emptyOpt = new Option('(Henüz özel profil yok)', '');
    emptyOpt.disabled = true;
    customGroup.append(emptyOpt);
  }

  const defaultGroup = document.createElement('optgroup');
  defaultGroup.label = 'Varsayılan Profiller';
  const superNovaLabel = AIRFRAME_TEMPLATES.supernova?.label || defaultName;
  defaultGroup.append(
    new Option(superNovaLabel, defaultName),
    ...builtInTemplates.map(t => new Option(formatScopeLabel(t.label), TPL_PREFIX + t.id)),
  );

  elements.simProfile.replaceChildren(customGroup, defaultGroup);
  elements.simProfile.value = library.selected;
  elements.simDelete.disabled = library.selected === defaultName || isBuiltInSelection(library.selected);
  const p = activeProfile().params;
  const applied = apply({ calibrationSummary: null, ...p });
  writeFormInputs(applied);
  compare(applied);
  return applied;
}

function formParams() {
  const live = originalTrainingParams || sim.getAircraftParams();
  const base = activeProfile()?.params || factoryParams();
  const p = {
    propulsionMode: live?.propulsionMode || base.propulsionMode || 'manual',
    aeroMode: live?.aeroMode || base.aeroMode || 'manual',
  };
  for (const [key] of enumFields) p[key] = elements['sim-' + key].value;
  p.hasFlaps = elements['sim-hasFlaps'].checked;
  p.externalPodDrag = elements['sim-externalPodDrag'].checked;
  for (const [key, label, min, max, scale = 1] of numericFields) {
    const input = elements['sim-' + key];
    input.setAttribute('aria-invalid', String(!input.validity.valid));
    if (!input.validity.valid) {
      show('profileNotice', label + ' için ' + min + ' ile ' + max + ' arasında bir değer girin. Son geçerli profil etkin.');
      return null;
    }
    p[key] = input.valueAsNumber / scale;
  }
  p.calibrationSummary = resolvePropulsionCalibration(p, live.calibrationSummary);
  return p;
}

function handleFieldChange(changedKey) {
  clearFactoryConfirm();
  const params = formParams();
  if (!params) return;

  if (hwPropKeys.has(changedKey) || changedKey === 'motorLayout') {
    params.propulsionMode = 'hardware';
    if (changedKey === 'motorLayout') params.aeroMode = 'auto';
  } else if ((changedKey !== 'visualModel' && enumFields.some(([k]) => k === changedKey)) || geomAeroKeys.has(changedKey) || changedKey === 'cgOffsetMacPct') {
    params.aeroMode = 'auto';
  } else if (manualPropKeys.has(changedKey)) {
    params.propulsionMode = 'manual';
  } else if (manualAeroKeys.has(changedKey)) {
    params.aeroMode = 'manual';
  }

  const applied = apply(params);
  // Keep manual override display synced without overwriting the active input mid-typing
  if (!manualPropKeys.has(changedKey)) {
    elements['sim-maxThrustPerMotorN'].value = +Number(applied.maxThrustPerMotorN).toFixed(2);
    elements['sim-propMaxRpm'].value = Math.round(applied.propMaxRpm);
    elements['sim-cruiseSpeedMs'].value = +Number(applied.cruiseSpeedMs).toFixed(2);
  }
  if (!manualAeroKeys.has(changedKey)) {
    for (const [k] of manualOverrideFields) {
      if (manualAeroKeys.has(k)) elements['sim-' + k].value = +Number(applied[k]).toFixed(4);
    }
  }
  const isVTail = applied.tailType === 'v_tail' || applied.tailType === 'inverted_v_tail';
  for (const k of ['vTailDihedralDeg', 'vTailElevatorMix', 'vTailRudderMix']) {
    elements['sim-' + k].disabled = !isVTail;
  }

  compare(applied);
  if (changedKey === 'maxThrustPerMotorN') {
    show('profileNotice', 'Uçuşa uygulandı · ' + applied.maxThrustPerMotorN + ' N/motor. Kalıcı kayıt için Kaydet’i seçin.');
  } else if (applied.propulsionMode === 'hardware') {
    show('profileNotice', `Hesaplandı ve uygulandı · ${applied.maxThrustPerMotorN.toFixed(1)} N/motor (${applied.propMaxRpm} dev/dk). Kalıcı kayıt için Kaydet’i seçin.`);
  } else {
    show('profileNotice', `Gövde / aerodinamik uçuşa uygulandı · Statik Marj %${applied.staticMarginPct.toFixed(1)}. Kalıcı kayıt için Kaydet’i seçin.`);
  }
}

for (const [key] of enumFields) elements['sim-' + key].onchange = () => handleFieldChange(key);
elements['sim-hasFlaps'].onchange = () => handleFieldChange('hasFlaps');
elements['sim-externalPodDrag'].onchange = () => handleFieldChange('externalPodDrag');
for (const [key] of numericFields) elements['sim-' + key].oninput = () => handleFieldChange(key);

function uniqueCustomName(base) {
  const stem = (base || 'Özel Profil').trim().slice(0, 58) || 'Özel Profil';
  if (!library.profiles.some(p => p.name === stem)) return stem;
  let idx = 2;
  while (library.profiles.some(p => p.name === `${stem} (${idx})`)) idx += 1;
  return `${stem} (${idx})`.slice(0, 64);
}

elements.simProfile.onchange = () => {
  clearFactoryConfirm();
  library.selected = elements.simProfile.value;
  loadProfile();
  const msg = isBuiltInSelection(library.selected)
    ? `Varsayılan profil yüklendi: ${activeProfile().name}`
    : 'Profil yüklendi.';
  persist(msg);
};
elements.simNew.onclick = () => {
  clearFactoryConfirm();
  newProfile = true;
  elements.nameLabel.hidden = false;
  elements.simProfileName.value = '';
  elements.simProfileName.focus();
  elements.simDelete.disabled = true;
  compare(sim.getAircraftParams());
  show('profileNotice', 'Yeni profil için bir ad girip Kaydet seçin.');
};
elements.simSave.onclick = () => {
  clearFactoryConfirm();
  const params = formParams();
  if (!params) return;
  let savedAsCustomFromBuiltIn = false;
  if (newProfile) {
    const name = elements.simProfileName.value.trim();
    if (!name || name.startsWith(TPL_PREFIX) || library.profiles.some(p => p.name === name)) {
      show('profileNotice', 'Benzersiz bir profil adı girin.');
      return;
    }
    library.profiles.push({ name, params });
    library.selected = name;
  } else if (isBuiltInSelection(library.selected)) {
    const name = uniqueCustomName(builtInDisplayName(builtInId(library.selected)));
    library.profiles.push({ name, params });
    library.selected = name;
    savedAsCustomFromBuiltIn = true;
  } else {
    activeProfile().params = params;
  }
  const applied = loadProfile();
  activeProfile().params = { ...params, ...Object.fromEntries(numericFields.map(([key]) => [key, applied[key]])),
    propulsionMode: applied.propulsionMode, aeroMode: applied.aeroMode };
  library.lastSaved = library.selected;
  persist(savedAsCustomFromBuiltIn ? `Özel profil olarak kaydedildi: ${library.selected}` : 'Profil kaydedildi.');
};
elements.simDelete.onclick = () => {
  clearFactoryConfirm();
  if (library.selected === defaultName || isBuiltInSelection(library.selected)) return;
  const removed = library.selected;
  library.profiles = library.profiles.filter(p => p.name !== removed);
  library.selected = defaultName;
  if (library.lastSaved === removed) library.lastSaved = defaultName;
  loadProfile(); persist('Profil silindi.');
};
elements.simFactory.onclick = () => {
  if (!factoryConfirmPending) {
    const target = library.profiles.some(p => p.name === library.lastSaved) ? library.lastSaved : defaultName;
    library.selected = target;
    loadProfile();
    persist(`En son kaydedilen "${target}" profili yüklendi. Fabrika SuperNova değerlerine sıfırlamak için tekrar basın.`);
    factoryConfirmPending = true;
    show('simFactory', 'Fabrika Sıfırlamayı Onayla');
    factoryConfirmTimer = setTimeout(clearFactoryConfirm, 8000);
    return;
  }
  clearFactoryConfirm();
  library.selected = defaultName;
  library.lastSaved = defaultName;
  activeProfile().params = factoryParams();
  loadProfile();
  persist('Fabrika değerleri yüklendi.');
};
function downloadProfileFile(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
elements.simExport.onclick = () => downloadProfileFile('supernova-profiller.json', JSON.stringify(library, null, 2), 'application/json');
elements.simBenchTemplate.onclick = () => {
  const cfg = formParams();
  if (cfg) downloadProfileFile('supernova-itki-sehpasi.csv', benchCsvTemplate(cfg), 'text/csv;charset=utf-8');
};
function applyBench(cfg, calibrationSummary) {
  clearFactoryConfirm();
  const applied = apply({ ...cfg, propulsionMode: 'hardware', calibrationSummary });
  writeFormInputs(applied);
  compare(applied);
  const note = calibrationSummary ? 'Kalibrasyon uçuşa uygulandı.' : 'Kalibrasyon kaldırıldı.';
  show('simBenchNotice', note + ' Profilde saklamak için Kaydet / Uygula seçin.');
}
elements.simBenchClear.onclick = () => {
  const cfg = formParams();
  if (cfg) applyBench(cfg, null);
};
elements.simBenchImport.onclick = () => elements.simBenchFile.click();
elements.simBenchFile.onchange = async () => {
  const file = elements.simBenchFile.files[0];
  if (!file) return;
  try {
    if (file.size > 1024 * 1024) throw new Error('Dosya 1 MB sınırını aşıyor.');
    const text = (await file.text()).trim();
    const cfg = formParams();
    if (!cfg) throw new Error('Önce profil alanlarını düzeltin.');
    const dataset = text.startsWith('{') ? parseReferenceJson(text) : parseReferenceCsv(text);
    const { summary } = preparePropulsionCalibration(cfg, dataset);
    applyBench(cfg, summary);
  } catch (err) {
    show('simBenchNotice', err instanceof SyntaxError ? 'Geçersiz ölçüm JSON dosyası.' : err.message);
  } finally {
    elements.simBenchFile.value = '';
  }
};
elements.simImport.onclick = () => { clearFactoryConfirm(); elements.simFile.click(); };
elements.simFile.onchange = async () => {
  const file = elements.simFile.files[0];
  if (!file) return;
  try {
    if (file.size > 1024 * 1024) throw Error();
    const next = readProfiles(JSON.parse(await file.text()));
    library = next;
    loadProfile(); persist('Profiller içe aktarıldı.');
  } catch { show('profileNotice', 'Geçersiz profil JSON dosyası. Mevcut profiller korundu.'); }
  elements.simFile.value = '';
};
const realismKey = 'supernova_realism_mode_v1';
try {
  const savedRealism = localStorage.getItem(realismKey);
  if (savedRealism === 'standard' || savedRealism === 'pilot') {
    elements.simRealism.checked = savedRealism === 'pilot';
  }
} catch {}
elements.simRealism.onchange = () => {
  const mode = elements.simRealism.checked ? 'pilot' : 'standard';
  try { localStorage.setItem(realismKey, mode); } catch {}
  const applied = sim.setRealismMode(mode);
  refreshCachedAircraftParams(applied);
  sessionRecorder.recordRealismChange(simClock.tickIndex, mode);
  if (originalTrainingParams) {
    originalTrainingParams = buildAircraftParams({realismMode: mode, cruiseSpeedMs: originalTrainingParams.cruiseSpeedMs}, originalTrainingParams);
  }
  const profile = originalTrainingParams || applied;
  if (profile.aeroMode === 'auto') writeFormInputs(profile);
  renderDerivedSummary(profile);
  compare(profile);
  stage.focus({ preventScroll: true });
};
const failuresKey = 'supernova_failures_enabled_v1';
try {
  const savedFailures = localStorage.getItem(failuresKey);
  if (savedFailures === '1' || savedFailures === '0') {
    elements.simFailures.checked = savedFailures === '1';
  }
} catch {}
elements.simFailures.onchange = () => {
  const enabled = Boolean(elements.simFailures.checked);
  try { localStorage.setItem(failuresKey, enabled ? '1' : '0'); } catch {}
  const applied = sim.setFailuresEnabled(enabled);
  refreshCachedAircraftParams(applied);
  sessionRecorder.recordFailuresChange(simClock.tickIndex, enabled);
  if (originalTrainingParams) {
    originalTrainingParams = buildAircraftParams({ failuresEnabled: enabled, cruiseSpeedMs: originalTrainingParams.cruiseSpeedMs }, originalTrainingParams);
  }
  stage.focus({ preventScroll: true });
};
loadProfile();
if (!elements.profileNotice.textContent || needsMigrationPersist) persist(elements.profileNotice.textContent || '');

function setCamera(mode) {
  if (campusView) {
    if (campusView === 'D') renderer?.setRteTimeOfDay(elements.simRteTimeOfDay.value);
    renderer?.setRteCameraPreset('clear');
    campusView = '';
    for (const b of tourButtons) b.setAttribute('aria-pressed', 'false');
  }
  if (mode === 'hangar' && !hangarAvailable(sim.getState())) mode = 'chase';
  camera = mode;
  elements.simHangarHint.hidden = mode !== 'hangar';
  renderer?.setCameraMode(mode);
  for (const b of root.querySelectorAll('[data-camera]')) b.setAttribute('aria-pressed', String(b.dataset.camera === mode));
}
elements.simHangarAngle.oninput = () => { if (renderer) renderer.hangarAzimuthDeg = +elements.simHangarAngle.value; };
for (const b of root.querySelectorAll('[data-camera]')) b.onclick = () => setCamera(b.dataset.camera);
function showCampusView(preset) {
  if (tourFlying) returnToPad();
  if (!presentationMode || !sim.getTerrainContext()) return;
  if (campusView === 'D' && preset !== 'D') renderer?.setRteTimeOfDay(elements.simRteTimeOfDay.value);
  if (!renderer?.setRteCameraPreset(preset, { frameCampus: true })) return;
  campusView = preset;
  elements.simHangarHint.hidden = true;
  for (const b of root.querySelectorAll('[data-camera]')) b.setAttribute('aria-pressed', 'false');
  for (const b of tourButtons) b.setAttribute('aria-pressed', String(b.dataset.campusView === preset));
  stage.focus({ preventScroll: true });
}
for (const b of tourButtons) b.onclick = () => showCampusView(b.dataset.campusView);
function releaseTourControls() {
  if (!tourFlying) return;
  tourFlying = false;
  elements.simAutoTour.textContent = 'Otomatik tur · 60 sn';
  elements.simAutoTour.setAttribute('aria-pressed', 'false');
  elements.simDemoFlight.textContent = 'Manuel uçuş';
  elements.simDemoFlight.title = 'Serbest uçuşu havada, takip kamerasıyla başlat';
}
function returnToPad() {
  releaseTourControls();
  elements.simStart.value = 'runway';
  setCamera('chase');
  resetFlight();
}
function startCampusFlight(automatic) {
  if (!sim.getTerrainContext()) return;
  if (tourFlying) {
    if (automatic) showCampusView('A');
    else releaseTourControls();
    stage.focus({ preventScroll: true });
    return;
  }
  if (!virtual()) {
    elements.simSource.value = 'virtual';
    configureSource();
  }
  autoSwitchedPad = true;
  if (automatic) {
    elements.simWind.value = 'calm';
    elements.simGust.checked = elements.simShear.checked = elements.simThermal.checked = false;
    windChanged();
  }
  elements.simLesson.value = 'free';
  elements.simStart.value = 'airborne';
  setCamera('chase');
  resetFlight();
  if (automatic) {
    tourFlying = true;
    elements.simMode.value = '2';
    elements.simAutoTour.textContent = 'Turu bitir';
    elements.simAutoTour.setAttribute('aria-pressed', 'true');
    elements.simDemoFlight.textContent = 'Kumandayı al';
    elements.simDemoFlight.title = 'Sanal pilotu kapatıp aynı uçuşa devam et';
  }
  stage.focus({ preventScroll: true });
}
if (presentationMode) {
  elements.simDemoFlight.onclick = () => startCampusFlight(false);
  elements.simAutoTour.onclick = () => startCampusFlight(true);
  root.querySelector('.sim-panel-controls').addEventListener('input', releaseTourControls, true);
}
function stepFlap(dir) {
  if (!sim.getAircraftParams().hasFlaps) return;
  const levels = [0, 0.5, 1.0];
  const curIdx = levels.reduce((best, v, idx) => Math.abs(v - flapPos) < Math.abs(levels[best] - flapPos) ? idx : best, 0);
  const nextIdx = Math.max(0, Math.min(2, curIdx + dir));
  flapPos = levels[nextIdx];
  show('simFlapStep', `Flap: %${Math.round(flapPos * 100)}`);
}
elements.simFlapStep.onclick = () => {
  if (flapPos >= 0.99) flapPos = 0;
  else if (flapPos >= 0.49) flapPos = 1.0;
  else flapPos = 0.5;
  show('simFlapStep', `Flap: %${Math.round(flapPos * 100)}`);
};

function clearVirtual() {
  held.clear();
  gamepad.reset();
  usbRc.reset();
  armed = false;
  flapPos = 0;
  for (const k of ['Gaz', 'Roll', 'Pitch', 'Yaw']) elements['sim' + k].value = 0;
  syncFlapUi(sim.getAircraftParams().hasFlaps);
}
function resetFlight() {
  releaseTourControls();
  if (displayDebrief.getState().reviewMode) {
    displayDebrief.exitReview();
  }
  audio.reset();
  if (originalTrainingParams) {
    sim.setAircraftParams(originalTrainingParams);
    originalTrainingParams = null;
  }
  const spec = visibleScenarios.find(s => s.id === elements.simLesson.value) || visibleScenarios[0];
  if (elements.simLesson.value !== spec.id) elements.simLesson.value = spec.id;
  const params = sim.getAircraftParams();
  const overrides = lessonAircraftOverrides(spec, params);
  const changed = Object.keys(overrides).length > 0;
  if (changed) {
    originalTrainingParams = params;
    sim.setAircraftParams(overrides);
  }
  const trainingParams = refreshCachedAircraftParams();
  lastRenderAtMs = 0;
  renderDtAcc = 0;
  elements.simTrainingConfig.hidden = !changed;
  if (changed) {
    const note = spec.weather ? `Saha ${trainingParams.fieldElevationM} m · ${trainingParams.airTempC} °C · Yoğunluk irtifası ${Math.round(computeAirframeSummary(trainingParams).densityAltitudeM)} m` :
      spec.brokenLeftProp ? 'Bu ders için geçici çift motor ve V-kuyruk düzeni.' :
      spec.twin ? 'Bu ders için geçici çift motorlu kanat düzeni.' : 'Bu ders için geçici T-kuyruk düzeni.';
    show('simTrainingConfig', note);
  }
  elements.simTrimControl.hidden = !spec.brokenLeftProp;
  elements.simYawTrim.value = 0;
  show('simYawTrimValue', '0');
  renderer?.setAircraftGeometry(trainingParams);
  syncMotorFaultOptions(trainingParams.motorCount);
  elements.simMotorFault.value = spec.brokenLeftProp ? '0,1' : spec.fault || '1,1';
  elements.simMotorFault.disabled = Boolean(spec.fault || spec.brokenLeftProp);
  lastDebriefTime = null;
  displayDebrief(null);
  clearVirtual();
  elements.startLabel.hidden = spec.id !== 'free';
  sim.reset(spec.id === 'free' ? elements.simStart.value : spec.preset, { brokenLeftProp: spec.brokenLeftProp });
  const s = sim.getState();
  syncVisualStateSnap(s);
  drawFlightMetrics(s);
  elements.simMode.value = s.fc.modePos;
  if (virtual()) {
    armed = s.fc.armed;
    elements.simGaz.value = armed
      ? (spec.id === 'dead_stick'
          ? 0
          : spec.id === 'stall'
            ? 12
            : spec.id === 'landing'
              ? 8
              : Math.round(sim.getTrimThrottle(s.velocity.airspeedMs) * 100))
      : 0;
  }
  if (spec.id === 'hand_launch_drill' && virtual()) elements.simGaz.value = 100;
  const bestGlideMs = spec.id === 'dead_stick' ? computeAirframeSummary(trainingParams).bestGlideSpeedMs : undefined;
  lesson = new FlightLesson(spec.id, s, bestGlideMs, trainingParams.cruiseSpeedMs);
  setCamera(spec.id === 'eight' ? 'los' : camera);
  renderer?.setScenarioObjects(lesson.objects());
  simClock.reset();
  sessionRecorder.start({
    preset: spec.id === 'free' ? elements.simStart.value : spec.preset,
    lessonId: spec.id,
    profileName: elements.simProfile?.value || defaultName,
    resolvedParams: trainingParams,
    resetOptions: { brokenLeftProp: spec.brokenLeftProp },
    wind: sim.getWindConfig(),
    seeds: sim.getSeeds(),
    source: elements.simSource.value,
    fixedDt: simClock.fixedDt,
    mapId: renderer?.getMap?.() || elements.simMap?.value || 'modern',
    mapData: (renderer?.getMap?.() || elements.simMap?.value) === 'rte_kulliyesi'
      ? (renderer?.getRteMapDataDescriptor?.() || null)
      : null,
  });
  lastDisplay = -Infinity;
}
elements.simReset.onclick = () => tourFlying ? showCampusView('A') : resetFlight();
elements.simStart.onchange = resetFlight;
elements.simLesson.onchange = resetFlight;
elements.simYawTrim.oninput = () => show('simYawTrimValue', elements.simYawTrim.value);
const mapKey = 'supernova_airfield_map_v1';
let initialMapId = 'modern';
try {
  const savedMap = localStorage.getItem(mapKey);
  if (savedMap && Object.hasOwn(AIRFIELD_MAPS, savedMap)) initialMapId = savedMap;
} catch {}
if (presentationMode) initialMapId = 'rte_kulliyesi';
function setMapNotice(msg = '') {
  if (!elements.simMapNotice) return;
  elements.simMapNotice.textContent = msg;
  elements.simMapNotice.hidden = !msg;
}
function syncMapAttribution(mapId) {
  if (presentationMode) {
    elements.simPlace.textContent = mapId === 'rte_kulliyesi'
      ? 'Marmara Üniversitesi · RTE Külliyesi' : AIRFIELD_MAPS[mapId]?.label || 'Uçuş sahası';
  }
  if (!elements.simMapAttribution) return;
  elements.simMapAttribution.hidden = mapId !== 'rte_kulliyesi';
}
function syncTerrainContextForMap(mapId, { resetToPad = false } = {}) {
  if (elements.simTour) elements.simTour.hidden = true;
  if (campusView) setCamera(camera);
  if (mapId === 'rte_kulliyesi') {
    const terrain = renderer?.getRtePhysicsDataBundle?.();
    if (terrain) {
      setMapNotice('');
      sim.setTerrainContext(createRteTerrainContextFromData(terrain));
      if (elements.simTour) elements.simTour.hidden = displayDebrief.getState().reviewMode;
      if (resetToPad) resetFlight();
      return true;
    }
    return false;
  }
  const hadTerrain = Boolean(sim.getTerrainContext());
  sim.setTerrainContext(null);
  if (resetToPad && hadTerrain) resetFlight();
  return true;
}
elements.simMap.value = initialMapId;
syncMapAttribution(initialMapId);
elements.simMap.onchange = () => {
  const nextMap = Object.hasOwn(AIRFIELD_MAPS, elements.simMap.value) ? elements.simMap.value : 'modern';
  if (nextMap !== 'rte_kulliyesi') setMapNotice('');
  try { localStorage.setItem(mapKey, nextMap); } catch {}
  const ok = renderer ? renderer.setMap(nextMap) : true;
  if (!ok) {
    elements.simMap.value = 'modern';
    try { localStorage.setItem(mapKey, 'modern'); } catch {}
  }
  syncMapAttribution(ok ? nextMap : 'modern');
  syncTerrainContextForMap(ok ? nextMap : 'modern', { resetToPad: true });
  stage.focus({ preventScroll: true });
};
const graphicsKey = 'supernova_graphics_mode_v1';
let initialGraphicsQuality = 'advanced';
try {
  const savedGraphics = localStorage.getItem(graphicsKey);
  if (savedGraphics && Object.hasOwn(GRAPHICS_QUALITIES, savedGraphics)) initialGraphicsQuality = savedGraphics;
} catch {}
elements.simGraphics.value = initialGraphicsQuality;
elements.simGraphics.onchange = () => {
  const nextQuality = Object.hasOwn(GRAPHICS_QUALITIES, elements.simGraphics.value) ? elements.simGraphics.value : 'advanced';
  try { localStorage.setItem(graphicsKey, nextQuality); } catch {}
  renderer?.setGraphicsQuality(nextQuality);
  stage.focus({ preventScroll: true });
};
const activePadSource = () => {
  const src = elements.simSource.value;
  return src === 'usb_rc' ? usbRc : src === 'gamepad' ? gamepad : null;
};
elements.simArm.onclick = () => {
  releaseTourControls();
  if (campusView) setCamera('chase');
  const padSrc = activePadSource();
  if (padSrc) {
    armed = padSrc.toggleArm();
  } else {
    armed = !armed;
  }
  show('simArm', armed ? 'DISARM' : 'ARM');
};
const sourceKey = 'supernova_input_source';
let autoSwitchedPad = false;
try {
  const saved = localStorage.getItem(sourceKey);
  const allowedSources = simOnlyMode ? ['virtual', 'usb_rc', 'gamepad'] : ['virtual', 'usb_rc', 'gamepad', 'rc'];
  if (allowedSources.includes(saved)) elements.simSource.value = saved;
} catch {}
function connectedPads(pads) {
  return Array.from(pads || []).filter(p => p?.connected && ((p.axes?.length || 0) > 0 || (p.buttons?.length || 0) > 0));
}
function preferredPadSourceFor(pads) {
  const list = connectedPads(pads);
  if (!list.length) return null;
  return list.some(p => p.mapping !== 'standard') ? 'usb_rc' : 'gamepad';
}
function configureSource() {
  releaseTourControls();
  clearVirtual();
  const source = elements.simSource.value;
  elements.simVirtual.disabled = source === 'rc';
  elements.simArm.disabled = source === 'rc';
  elements.simPadHelp.hidden = source !== 'gamepad' && source !== 'usb_rc';
  if (source === 'usb_rc') {
    show('simPadHelp', 'USB RC Kumanda (AT9S Pro / HID): CH1 Roll, CH2 Pitch, CH3 Gaz, CH4 Yaw, CH5 ARM. Kanal/anahtar algılama ve kalibrasyon için "USB RC Kumanda (AT9S Pro)" sekmesini kullanın.');
    controlsUi.selectTab('usb_rc');
  } else if (source === 'gamepad') {
    show('simPadHelp', 'Oyun Kolu (PS5 DualSense / Xbox): bir tuşa basın — sağ çubuk Roll/Pitch, sol Yaw, R2 gaz, L2 fren, Çarpı/A ARM.');
    controlsUi.selectTab('gp');
  } else if (source === 'rc') {
    controlsUi.selectTab('rc');
  } else {
    controlsUi.selectTab('kb');
  }
  for (const key of ['Gaz', 'Roll', 'Pitch', 'Yaw']) elements['sim' + key].disabled = !virtual();
  sim.disarm();
  sessionRecorder.recordSourceChange(simClock.tickIndex, source);
  show('simArm', 'ARM');
  lastDisplay = -Infinity;
}
elements.simSource.onchange = () => {
  if (elements.simSource.value !== 'gamepad' && elements.simSource.value !== 'usb_rc') autoSwitchedPad = true;
  try { localStorage.setItem(sourceKey, elements.simSource.value); } catch {}
  configureSource();
};
window.addEventListener('gamepadconnected', e => {
  if (elements.simSource.value === 'virtual' && !autoSwitchedPad) {
    autoSwitchedPad = true;
    elements.simSource.value = e?.gamepad?.mapping === 'standard' ? 'gamepad' : 'usb_rc';
    configureSource();
  }
});
configureSource();
elements.simWind.add(new Option('Özel', 'custom'));
function windChanged() {
  const preset = Object.hasOwn(WIND_PRESETS, elements.simWind.value) ? WIND_PRESETS[elements.simWind.value] : null;
  if (preset) {
    elements.simWindSpeed.value = preset.speedMs;
    elements.simWindDir.value = preset.dirDeg;
  }
  const wind = preset ? {preset: preset.id} : {speedMs: +elements.simWindSpeed.value, dirDeg: +elements.simWindDir.value};
  show('simWindSpeedOut', elements.simWindSpeed.value);
  show('simWindDirOut', elements.simWindDir.value);
  const windCfg = {...wind, gustEnabled: elements.simGust.checked, shear: elements.simShear.checked, thermal: elements.simThermal.checked};
  sim.setWind(windCfg);
  sessionRecorder.recordWindChange(simClock.tickIndex, sim.getWindConfig());
}
for (const slider of [elements.simWindSpeed, elements.simWindDir]) slider.oninput = () => {
  elements.simWind.value = 'custom';
  windChanged();
};
elements.simShear.onchange = elements.simThermal.onchange = windChanged;
elements.simWind.onchange = windChanged;
elements.simGust.onchange = windChanged;
const stage = root.querySelector('.sim-stage');
root.addEventListener('pointerdown', e => {
  if (!e.target.closest('#simSound') && active && !userMuted && !audio.enabled) enableSound();
});
for (const control of [elements.simLesson, elements.simStart, elements.simMap, elements.simGraphics, elements.simSource, elements.simMode, elements.simWind, elements.simMotorFault]) {
  control.addEventListener('change', () => stage.focus({ preventScroll: true }));
}
function isFlightKey(code) {
  const kb = simControls.keyboard;
  return code === kb.rollLeft || code === kb.rollRight || code === kb.pitchUp || code === kb.pitchUpAlt ||
    code === kb.pitchDown || code === kb.pitchDownAlt || code === kb.yawLeft || code === kb.yawRight ||
    code === kb.throttleUp || code === kb.throttleUpAlt || code === kb.throttleDown || code === kb.throttleDownAlt ||
    code === kb.brake;
}
window.addEventListener('keydown', e => {
  if (!active || document.hidden || e.metaKey) return;
  if (controlsUi.handleCaptureKey(e)) return;
  if (e.altKey && !e.ctrlKey && !e.shiftKey) {
    if (!e.repeat && !e.target.closest?.('input[type=text], input[type=number], textarea, select, [contenteditable=true]')) {
      if (e.code === 'KeyT') {
        e.preventDefault();
        const next = !(elements.simTextureEnabled ? elements.simTextureEnabled.checked : renderer?.getTextureEnabled?.());
        if (elements.simTextureEnabled) elements.simTextureEnabled.checked = next;
        renderer?.setTextureEnabled?.(next);
        return;
      }
      if (e.code === 'KeyS') {
        e.preventDefault();
        const next = !(elements.simShadowsEnabled ? elements.simShadowsEnabled.checked : renderer?.getShadowsEnabled?.());
        if (elements.simShadowsEnabled) elements.simShadowsEnabled.checked = next;
        renderer?.setShadowsEnabled?.(next);
        return;
      }
      if (e.code === 'KeyP') {
        e.preventDefault();
        const next = !(elements.simPbrNormalEnabled ? elements.simPbrNormalEnabled.checked : renderer?.getPbrNormalEnabled?.());
        if (elements.simPbrNormalEnabled) elements.simPbrNormalEnabled.checked = next;
        renderer?.setPbrNormalEnabled?.(next);
        return;
      }
      if (e.code === 'KeyB') {
        e.preventDefault();
        const next = !(elements.simSssEnabled ? elements.simSssEnabled.checked : renderer?.getSssEnabled?.());
        if (elements.simSssEnabled) elements.simSssEnabled.checked = next;
        renderer?.setSssEnabled?.(next);
        return;
      }
      if (e.code === 'KeyR') {
        e.preventDefault();
        const next = !(elements.simPlanarReflectionEnabled ? elements.simPlanarReflectionEnabled.checked : renderer?.getPlanarReflectionEnabled?.());
        if (elements.simPlanarReflectionEnabled) elements.simPlanarReflectionEnabled.checked = next;
        renderer?.setPlanarReflectionEnabled?.(next);
        return;
      }
      if (e.code === 'KeyC') {
        e.preventDefault();
        const next = !(elements.simCausticsEnabled ? elements.simCausticsEnabled.checked : renderer?.getCausticsEnabled?.());
        if (elements.simCausticsEnabled) elements.simCausticsEnabled.checked = next;
        renderer?.setCausticsEnabled?.(next);
        return;
      }
      if (e.code === 'KeyF') {
        e.preventDefault();
        const next = !(elements.simVolumetricFogEnabled ? elements.simVolumetricFogEnabled.checked : renderer?.getVolumetricFogEnabled?.());
        if (elements.simVolumetricFogEnabled) elements.simVolumetricFogEnabled.checked = next;
        renderer?.setVolumetricFogEnabled?.(next);
        return;
      }
      if (e.code === 'KeyE') {
        e.preventDefault();
        const next = !(elements.simBloomEnabled ? elements.simBloomEnabled.checked : renderer?.getBloomEnabled?.());
        if (elements.simBloomEnabled) elements.simBloomEnabled.checked = next;
        renderer?.setBloomEnabled?.(next);
        return;
      }
      if (e.code === 'KeyX') {
        e.preventDefault();
        const next = !(elements.simFxaaEnabled ? elements.simFxaaEnabled.checked : renderer?.getFxaaEnabled?.());
        if (elements.simFxaaEnabled) elements.simFxaaEnabled.checked = next;
        renderer?.setFxaaEnabled?.(next);
        return;
      }
      if (e.code === 'KeyL') {
        e.preventDefault();
        const next = !(elements.simFlareTestEnabled ? elements.simFlareTestEnabled.checked : renderer?.getFlareTestEnabled?.());
        if (elements.simFlareTestEnabled) elements.simFlareTestEnabled.checked = next;
        renderer?.setFlareTestEnabled?.(next);
        return;
      }
      if (e.code === 'KeyK') {
        e.preventDefault();
        const next = !(elements.simCampusPropsEnabled ? elements.simCampusPropsEnabled.checked : renderer?.getCampusPropsEnabled?.());
        if (elements.simCampusPropsEnabled) elements.simCampusPropsEnabled.checked = next;
        renderer?.setCampusPropsEnabled?.(next);
        return;
      }
      if (e.code === 'KeyN') {
        e.preventDefault();
        const next = !(elements.simCampusLabelsEnabled ? elements.simCampusLabelsEnabled.checked : renderer?.getCampusLabelsEnabled?.());
        if (elements.simCampusLabelsEnabled) elements.simCampusLabelsEnabled.checked = next;
        renderer?.setCampusLabelsEnabled?.(next);
        return;
      }
      if (e.code === 'KeyV') {
        e.preventDefault();
        const next = !(elements.simPerfOverlayEnabled ? elements.simPerfOverlayEnabled.checked : renderer?.getPerfOverlayEnabled?.());
        if (elements.simPerfOverlayEnabled) elements.simPerfOverlayEnabled.checked = next;
        renderer?.setPerfOverlayEnabled?.(next);
        return;
      }
    }
    return;
  }
  if (e.altKey) return;
  if (e.target.closest?.('input[type=text], input[type=number], textarea, select, [contenteditable=true]')) return;
  if (e.target === elements.simYawTrim && e.key.startsWith('Arrow')) return;
  const kb = simControls.keyboard;
  const camMap = { [kb.camHangar]: 'hangar', [kb.camLos]: 'los', [kb.camChase]: 'chase', [kb.camFpv]: 'fpv' };
  if (tourFlying && (isFlightKey(e.code) || [kb.armToggle, kb.flapUp, kb.flapDown].includes(e.code))) releaseTourControls();
  const mode = Object.hasOwn(camMap, e.code) ? camMap[e.code] : '';
  if (mode) { e.preventDefault(); setCamera(mode); }
  else if (elements.simSource.value !== 'rc' && e.code === kb.flapUp && !e.repeat) { e.preventDefault(); stepFlap(1); }
  else if (elements.simSource.value !== 'rc' && e.code === kb.flapDown && !e.repeat) { e.preventDefault(); stepFlap(-1); }
  else if ((virtual() || activePadSource()) && e.code === kb.armToggle && !e.repeat) {
    e.preventDefault();
    if (campusView) setCamera('chase');
    const padSrc = activePadSource();
    armed = padSrc ? padSrc.toggleArm() : !armed;
    show('simArm', armed ? 'DISARM' : 'ARM');
  } else if (e.code === kb.resetFlight && !e.repeat) {
    e.preventDefault();
    if (tourFlying) showCampusView('A');
    else resetFlight();
  } else if (virtual() && isFlightKey(e.code)) {
    e.preventDefault();
    held.add(e.code);
    if (!userMuted && !audio.enabled) enableSound();
  }
});
window.addEventListener('keyup', e => held.delete(e.code));
window.addEventListener('blur', () => held.clear());

function rcReady(nowMs = performance.now()) {
  return isRcPacketFresh(packet, lastPacketAt, nowMs, RC_FRESHNESS_MS);
}
function pollFrameSource() {
  const curSource = elements.simSource.value;
  const needPadPoll = curSource === 'gamepad' || curSource === 'usb_rc' || Boolean(elements.simControlsDetails?.open);
  let pads = null;
  if (needPadPoll) {
    try { pads = navigator.getGamepads?.(); } catch {}
  }
  if (curSource === 'virtual' && !autoSwitchedPad && pads) {
    const preferred = preferredPadSourceFor(pads);
    if (preferred) {
      autoSwitchedPad = true;
      elements.simSource.value = preferred;
      configureSource();
    }
  }
  const source = elements.simSource.value;
  const pitchInverted = elements.simInvert.checked;
  const motorFactors = lesson.lesson.brokenLeftProp ? [1, 1] : elements.simMotorFault.value.split(',').map(Number);
  const yawTrim = Number(elements.simYawTrim.value) / 100;
  let padInput = null;
  let didReset = false;
  const padSrc = activePadSource();
  if (padSrc) {
    padInput = padSrc.read(pads);
    if (padInput.modePosOverride !== null && padInput.modePosOverride !== undefined) {
      elements.simMode.value = String(padInput.modePosOverride);
    } else if (padInput.modeCyclePressed) {
      elements.simMode.value = String((+elements.simMode.value + 1) % 3);
    }
    if (padInput.cameraCyclePressed) {
      const order = hangarAvailable(sim.getState()) ? Object.keys(cameras) : ['los', 'chase', 'fpv'];
      setCamera(order[(order.indexOf(camera) + 1) % order.length]);
    }
    if (padInput.resetPressed) {
      resetFlight();
      didReset = true;
    } else {
      armed = padInput.armedSwitch;
    }
  }
  // Keep passive live calibration meters updated for whichever HID device is attached
  if (source !== 'usb_rc') {
    usbRc.read(connectedPads(pads).filter(p => p.mapping !== 'standard'));
  }
  controlsUi.sampleUsbRc(usbRc.lastRaw);
  if (source !== 'gamepad' && connectedPads(pads).some(p => p.mapping === 'standard')) {
    gamepad.read(pads);
  }
  return { source, pitchInverted, motorFactors, yawTrim, padInput, didReset };
}
function buildTickInput(frameSource, tickDt, state) {
  const { source, pitchInverted, motorFactors, yawTrim, padInput } = frameSource;
  if (tourFlying && source === 'virtual') {
    return { ...campusTourInput(state || sim.getState()), motorFactors };
  }
  if (source === 'gamepad' || source === 'usb_rc') {
    return { ...padInput, flapPos, modePos: +elements.simMode.value, pitchInverted, motorFactors, yawTrim };
  }
  if (source === 'rc') {
    const valid = rcReady(), ch = valid ? packet.ch : [0, 0, -1024, 0, 0, 0, -1024, 0];
    const mapped = mapRcChannelsForSim(ch, simControls.rc);
    return {
      roll: limit(mapped.roll),
      pitch: limit(mapped.pitch),
      throttle: mapped.throttle,
      yaw: limit(mapped.yaw),
      ch: mapped.ch,
      brake: 0,
      armedSwitch: !!(valid && !packet.rc_cal_active && packet.armed && mapped.armRawNorm > 512 && packet.state !== 6),
      failsafe: !valid || !!packet.failsafe || packet.state === 10,
      lostComms: !valid || !!packet.lost_comms,
      pitchInverted,
      motorFactors,
      yawTrim,
    };
  }
  const kb = simControls.keyboard;
  if (tickDt > 0) {
    const change = axis([kb.throttleDown, kb.throttleDownAlt], [kb.throttleUp, kb.throttleUpAlt]);
    if (change) elements.simGaz.value = Math.max(0, Math.min(100, +elements.simGaz.value + change * tickDt * kb.throttleRatePctS));
  }
  return {
    roll: limit(+elements.simRoll.value / 100 + axis([kb.rollLeft], [kb.rollRight]) * kb.rateScale),
    pitch: limit(+elements.simPitch.value / 100 + axis([kb.pitchUp, kb.pitchUpAlt], [kb.pitchDown, kb.pitchDownAlt]) * kb.rateScale),
    yaw: limit(+elements.simYaw.value / 100 + axis([kb.yawLeft], [kb.yawRight]) * kb.rateScale),
    throttle: +elements.simGaz.value / 100,
    brake: Number(held.has(kb.brake)),
    flapPos,
    modePos: +elements.simMode.value,
    armedSwitch: armed,
    pitchInverted,
    failsafe: false,
    lostComms: false,
    motorFactors,
    yawTrim,
  };
}
function setTileAlert(id, level) {
  let entry = alertTileCache.get(id);
  if (entry === undefined) {
    const tile = elements[id]?.closest('div') || null;
    entry = tile ? { tile, level: '' } : null;
    alertTileCache.set(id, entry);
  }
  if (!entry || entry.level === level) return;
  entry.level = level;
  entry.tile.classList.toggle('sim-tile-warn', level === 'warn');
  entry.tile.classList.toggle('sim-tile-crit', level === 'crit');
}
function drawFlightMetrics(s) {
  show('speed', s.velocity.airspeedMs.toFixed(1));
  show('simSpeedKmh', s.velocity.airspeedKmh.toFixed(1));
  for (const [id, , , read] of gauges) show(id, read(s).toFixed(1));
  for (const [key] of energy) {
    const value = s.performance[key];
    const straight = key === 'turnRadiusM' && s.velocity.groundspeedMs > 0.05;
    show(key, Number.isFinite(value) ? value.toFixed(1) : straight ? '∞' : '—');
  }
  const battPct = s.propulsion?.batteryRemainingPct ?? 100;
  setTileAlert('simBattPct', battPct <= 5 ? 'crit' : battPct <= 15 ? 'warn' : '');
  const cellV = s.propulsion?.cellVoltageV ?? 3.85;
  setTileAlert('simVoltV', cellV < 3.45 ? 'crit' : cellV < 3.65 ? 'warn' : '');
  const maxEscT = s.propulsion?.escTempMaxC ?? 15;
  const escBurst = s.damage?.escStateL === 'burst' || s.damage?.escStateR === 'burst';
  setTileAlert('simEscTemp', maxEscT >= 105 ? 'crit' : maxEscT >= 90 || escBurst ? 'warn' : '');
  const escMaxI = s.propulsion?.escCurrentMaxA ?? 0;
  const escRated = cachedAircraftParams?.escMaxCurrentA || 60;
  setTileAlert('simEscCurrentA', escMaxI > escRated * 1.2 ? 'crit' : escMaxI > escRated ? 'warn' : '');
  const stallFrac = Math.max(s.aero?.leftStallFrac ?? 0, s.aero?.rightStallFrac ?? 0);
  setTileAlert('simStallPct', s.status.stalled || stallFrac >= 0.85 ? 'crit' : stallFrac >= 0.6 ? 'warn' : '');
}
function drawReadouts(s, input) {
  if (presentationMode) {
    const seconds = Math.max(0, Math.ceil(CAMPUS_TOUR_SECONDS - s.status.flightTimeS));
    const label = tourButtons.find(b => b.dataset.campusView === campusView)?.textContent;
    const loading = elements.simMap.value === 'rte_kulliyesi' && !sim.getTerrainContext();
    const status = renderer && !renderer.glAvailable ? 'WebGL2 kullanılamıyor' : loading ? 'Kampüs yükleniyor…' : s.status.crashed ? 'Kırım · Uçuşu sıfırla'
      : tourFlying ? 'Sanal pilot · ' + seconds + ' sn' : label || (s.status.onGround ? 'Yerde' : 'Manuel uçuş');
    if (elements.simTourStatus.textContent !== status) elements.simTourStatus.textContent = status;
    if (tourFlying && input) elements.simGaz.value = Math.round(input.throttle * 100);
  }
  drawFlightMetrics(s);
  show('simCoach', lesson.coach);
  show('simResult', lesson.summary || 'Puan ' + lesson.score + ' / 100');
  show('simFc', 'Simülatör · ' + s.fc.stateName + ' · ' + (s.status.crashed ? 'Kırım' : s.status.onGround ? 'Yerde' : 'Havada'));
  if (elements.simDamageStatus) {
    const d = s.damage;
    const r = s.realism;
    const parts = [];
    if (d) {
      if (d.battery === 'depleted') parts.push('Batarya Tükendi (%0) — Motorlar Kesildi');
      else if (d.battery === 'low') parts.push('Kritik Batarya (LVC) — Güç Kısılıyor');
      else if (d.battery === 'warn') parts.push('Düşük Batarya (%15↓)');
      const m2 = s.propulsion?.motorCount === 2;
      const escMaxT = Math.round(Math.max(d.escTempL ?? 15, m2 ? (d.escTempR ?? 15) : -99));
      const escTag = (st, lbl) => st === 'burned' ? `${lbl} YANDI` : st === 'thermal_cut' ? `${lbl} TERMAL KESME`
        : st === 'throttling' ? `${lbl} KISMA` : st === 'burst' ? `${lbl} BURST` : '';
      const eL = escTag(d.escStateL, m2 ? 'Sol ESC' : 'ESC');
      const eR = m2 ? escTag(d.escStateR, 'Sağ ESC') : '';
      if (eL || eR) parts.push(`${[eL, eR].filter(Boolean).join(' / ')} (${escMaxT}°C)`);
      if (d.motorL === 'prop_strike') parts.push(m2 ? 'Sol Motor Kırık' : 'Motor/Pervane Kırık');
      else if (d.motorL === 'motor_burned') parts.push(m2 ? 'Sol Motor Sargısı Yandı' : 'Motor Sargısı Yandı');
      if (m2 && d.motorR === 'prop_strike') parts.push('Sağ Motor Kırık');
      else if (m2 && d.motorR === 'motor_burned') parts.push('Sağ Motor Sargısı Yandı');
      if (d.wingL === 'broken') parts.push('Sol Kanat Kırık');
      else if (d.wingL === 'scraped') parts.push('Sol Kanat Sürtünme');
      if (d.wingR === 'broken') parts.push('Sağ Kanat Kırık');
      else if (d.wingR === 'scraped') parts.push('Sağ Kanat Sürtünme');
      if (d.gear === 'collapsed') parts.push('İniş Takımı Kırık');
    }
    if (r?.mode === 'pilot') {
      if ((r.motorTempMaxC ?? 0) >= 120) parts.push(`Motor Sıc. ${Math.round(r.motorTempMaxC)}°C`);
      if ((r.lvcThrottleScale ?? 1) < 0.95 && d?.battery !== 'depleted') parts.push(`Voltaj Düşümü LVC (%${Math.round(r.lvcThrottleScale * 100)})`);
      if (r.gyroClipped) parts.push('IMU Gyro Doyum (>250°/s)');
      if ((r.horizonDriftDeg ?? 0) >= 8) parts.push(`IMU Ufuk Sapması ${r.horizonDriftDeg.toFixed(0)}°`);
    }
    elements.simDamageStatus.hidden = parts.length === 0;
    show('simDamageStatus', parts.join(' · '));
  }
  show('simArm', armed ? 'DISARM' : 'ARM');
  const axes = [input.roll, input.pitch * (input.pitchInverted ? -1 : 1), input.yaw, input.throttle].map(x => Math.round(x * 100));
  show('simCommands', 'Roll ' + axes[0] + '% · Pitch ' + axes[1] + '% · Yaw ' + axes[2] + '% · Gaz ' + axes[3] + '%');
  const rc = !simOnlyMode && elements.simSource.value === 'rc';
  const isUsbRc = elements.simSource.value === 'usb_rc';
  const telemetryPort = packet?.port || 'GCS';
  let link = virtual()
    ? (simOnlyMode ? 'Sanal kumanda · Aygıtsız Sivil Kip' : 'Sanal kumanda')
    : rc
      ? telemetryPort + ' · Kumanda Yok'
      : isUsbRc
        ? (input.name ? `USB RC · ${input.name}` : 'USB RC Kumanda (AT9S Pro / HID) bekleniyor — çubuğu oynatın')
        : (input.name || 'Gamepad bekleniyor (PS5 / Xbox) — tuşa basın');
  if (rc && rcReady()) link = telemetryPort + ' · ' + (packet.state_name ?? packet.stateName ?? packet.state) + ' · ' + Number(packet.hz || 0).toFixed(1) + ' Hz · #' + packet.seq +
    (packet.rc_cal_active ? ' · Kalibrasyon sürüyor' : packet.rc_cal_saved ? ' · UKB özel kalibrasyonu' : ' · UKB varsayılan uçları');
  if (rc && packet?.connected && packet.state === 6) link += ' · AP_WIFI — uçuş kumandası devre dışı';
  show('simLink', link);
  controlsUi.updateLiveMeters(gamepad.lastRaw, rcReady() ? packet.ch : null, usbRc.lastRaw);
}
function reviewAgl(sample) {
  if (Number.isFinite(sample.aglM)) return sample.aglM;
  if (!Number.isFinite(sample.altitudeM)) return NaN;
  const ground = renderer?.getTerrainHeight?.(sample.eastM ?? 0, -(sample.northM ?? 0));
  return sample.altitudeM - (Number.isFinite(ground) ? ground : 0);
}

function buildReviewPresentationSnapshot(sample) {
  const params = sim.getAircraftParams();
  const north = Number.isFinite(sample.northM) ? sample.northM : 0;
  const east = Number.isFinite(sample.eastM) ? sample.eastM : 0;
  const up = Number.isFinite(sample.altitudeM) ? sample.altitudeM : 0;
  const agl = reviewAgl(sample);
  const tas = Number.isFinite(sample.tasMs) ? sample.tasMs : 0;
  const throttle = Number.isFinite(sample.throttle) ? sample.throttle : 0;
  return {
    timeS: sample.timeS,
    pose: {
      north,
      east,
      up,
      agl,
      altitudeMslM: sample.altitudeMslM,
      webglPos: [east, up, -north],
      rollDeg: Number.isFinite(sample.rollDeg) ? sample.rollDeg : 0,
      pitchDeg: Number.isFinite(sample.pitchDeg) ? sample.pitchDeg : 0,
      yawDeg: Number.isFinite(sample.yawDeg) ? sample.yawDeg : 0,
    },
    velocity: {
      airspeedMs: tas,
      airspeedKmh: tas * 3.6,
      verticalSpeedMs: sample.verticalSpeedMs ?? 0,
      aoaDeg: Number.isFinite(sample.aoaDeg) ? sample.aoaDeg : 0,
      gForce: Number.isFinite(sample.nZ) ? sample.nZ : 1,
      windSpeedMs: sample.windSpeedMs ?? 0,
      windDirDeg: sample.windDirDeg ?? 180,
      stallProximity: sample.stallProximity ?? 0,
    },
    surfaces: {
      propRpm: sample.propRpm ?? 0,
      throttle,
      leftAileron: sample.leftAileron,
      rightAileron: sample.rightAileron,
      leftTaileron: sample.leftTaileron,
      rightTaileron: sample.rightTaileron,
      flapPos: sample.flapPos,
    },
    propulsion: {
      packVoltageV: sample.packVoltageV,
      currentA: sample.currentA,
      totalCurrentA: sample.currentA,
      rotorRpmL: sample.rotorRpmL,
      rotorRpmR: sample.rotorRpmR,
      escCurrentMaxA: sample.escCurrentMaxA,
      powerW: sample.powerW,
      batteryRemainingPct: sample.batteryRemainingPct,
      escTempMaxC: sample.escTemp,
      motorLayout: params.motorLayout || 'twin_wing',
      motorCount: params.motorCount || 2,
    },
    aero: {
      tailType: params.tailType || 'v_tail',
      wingMount: params.wingMount || 'high',
      wingSweepDeg: params.wingSweepDeg || 0,
      wingDihedralDeg: params.wingDihedralDeg || 0,
      stallAlphaDeg: params.stallAlphaDeg || 13,
      cruiseSpeedMs: params.cruiseSpeedMs || 20,
      stallSpeed1gMs: params.stallSpeed1gMs || 11,
    },
    fc: { stateName: 'KAYIT İNCELEME', modeName: 'TEKRAR', armed: false, failsafe: false },
    status: { onGround: (sample.gearClearanceM ?? (agl - 0.35)) <= 1e-8, onRunway: agl <= 0.35, crashed: false, stalled: false },
  };
}
function drawReviewReadouts(sample) {
  show('speed', Number.isFinite(sample.tasMs) ? sample.tasMs.toFixed(1) : '—');
  show('simSpeedKmh', Number.isFinite(sample.tasMs) ? (sample.tasMs * 3.6).toFixed(1) : '—');
  const altDisplayRv = reviewAgl(sample);
  show('alt', Number.isFinite(altDisplayRv) ? altDisplayRv.toFixed(1) : '—');
  show('heading', Number.isFinite(sample.yawDeg) ? sample.yawDeg.toFixed(1) : '—');
  show('bank', Number.isFinite(sample.rollDeg) ? sample.rollDeg.toFixed(1) : '—');
  show('nose', Number.isFinite(sample.pitchDeg) ? sample.pitchDeg.toFixed(1) : '—');
  show('flightTime', Number.isFinite(sample.timeS) ? sample.timeS.toFixed(1) : '—');
  show('angleOfAttack', Number.isFinite(sample.aoaDeg) ? sample.aoaDeg.toFixed(1) : '—');
  show('loadFactor', Number.isFinite(sample.nZ) ? sample.nZ.toFixed(1) : '—');
  show('simVoltV', Number.isFinite(sample.packVoltageV) ? sample.packVoltageV.toFixed(2) : '—');
  show('simCurrentA', Number.isFinite(sample.currentA) ? sample.currentA.toFixed(1) : '—');
  show('simEscTemp', Number.isFinite(sample.escTemp) ? sample.escTemp.toFixed(1) : '—');
  const display = (id, value, digits = 1) => show(id, Number.isFinite(value) ? value.toFixed(digits) : '—');
  display('vz', sample.verticalSpeedMs);
  display('simThrustN', Number.isFinite(sample.motor1ThrustN) && Number.isFinite(sample.motor2ThrustN)
    ? sample.motor1ThrustN + sample.motor2ThrustN : null);
  display('simRpm', sample.propRpm, 0);
  display('windSpeed', sample.windSpeedMs);
  display('simPowerW', sample.powerW);
  display('simEscCurrentA', sample.escCurrentMaxA);
  display('simBattPct', sample.batteryRemainingPct, 0);
  display('simStallPct', sample.stallPct, 0);
  for (const [key] of energy) show(key, '—');
  for (const id of ['simBattPct', 'simVoltV', 'simEscTemp', 'simEscCurrentA', 'simStallPct']) {
    setTileAlert(id, '');
  }
  const kindLabel = sample.sampleKind === 'interpolated'
    ? 'Görsel ara değer'
    : sample.sampleKind === 'clamped'
      ? 'Sınır örneği'
      : 'Ölçüm';
  show('simFc', `Kayıt İnceleme · t=${sample.timeS.toFixed(2)} sn · ${kindLabel}`);
}
let timerFrame = 0;
let loopGeneration = 0;
const uncappedChannel = typeof MessageChannel === 'function' ? new MessageChannel() : null;

function cancelScheduledFrame() {
  loopGeneration++;
  if (frame) {
    cancelAnimationFrame(frame);
    frame = 0;
  }
  if (timerFrame) {
    clearTimeout(timerFrame);
    timerFrame = 0;
  }
}

function scheduleNextFrame(forceRaf = false, delayMs = 0) {
  if (!active || document.hidden) return;
  const gen = loopGeneration;
  if (vsyncMode === 'off' && !forceRaf) {
    if (delayMs > 1.2) {
      timerFrame = setTimeout(() => {
        timerFrame = 0;
        if (gen !== loopGeneration || !active || document.hidden) return;
        tick(performance.now());
      }, Math.max(0, Math.floor(delayMs - 1.0)));
    } else if (uncappedChannel) {
      uncappedChannel.port1.onmessage = () => {
        if (gen !== loopGeneration || !active || document.hidden) return;
        tick(performance.now());
      };
      uncappedChannel.port2.postMessage(null);
    } else {
      timerFrame = setTimeout(() => {
        timerFrame = 0;
        if (gen !== loopGeneration || !active || document.hidden) return;
        tick(performance.now());
      }, 0);
    }
  } else {
    frame = requestAnimationFrame((ts) => {
      frame = 0;
      if (gen !== loopGeneration || !active || document.hidden) return;
      tick(ts);
    });
  }
}

function getEffectiveFpsCap() {
  const raw = elements.simFpsLimit ? Number(elements.simFpsLimit.value) : Number(fpsLimitVal);
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

function tick(now) {
  const rv = displayDebrief.getState();
  if (rv.reviewMode) {
    const dtRv = reviewRafPrevNow === null ? 0 : Math.min(0.1, Math.max(0, (now - reviewRafPrevNow) / 1000));
    reviewRafPrevNow = now;
    if (rv.playing) displayDebrief.stepReview(dtRv);
    const rvCur = displayDebrief.getState();
    if (displayDebrief.consumeResetTemporal()) reviewPendingResetTemporal = true;
    if (rvCur.sample) {
      const rvKey = `${rvCur.reviewTimeS}|${camera}|${renderer?.mapId}|${renderer?.graphicsQuality}|${renderer?.glWidth}x${renderer?.glHeight}|${renderer?._diagMode}|${renderer?._rteTimeOfDay}|${renderer?._visualEnv?.weather}|${renderer?._visualEnv?.wetness}|${renderer?._textureEnabled}|${renderer?._shadowsEnabled}|${renderer?._pbrNormalEnabled}|${renderer?._sssEnabled}|${renderer?._planarReflectionEnabled}|${renderer?._causticsEnabled}|${renderer?._volFogEnabled}|${renderer?._bloomEnabled}|${renderer?._fxaaEnabled}|${renderer?._flareTestEnabled}|${renderer?._campusPropsEnabled}|${renderer?._campusLabelsEnabled}|${renderer?._perfOverlayEnabled}|${JSON.stringify(renderer?._reviewCam)}|${JSON.stringify(renderer?._debugCamera)}`;
      const fpsCapRv = getEffectiveFpsCap();
      const minGapRvMs = fpsCapRv > 0 ? Math.max(0, (1000 / fpsCapRv) - 0.5) : 0;
      const stateChanged = rvKey !== lastReviewRenderKey || reviewPendingResetTemporal || lastRenderAtMs === 0;
      const pacedDue = fpsCapRv <= 0 || lastRenderAtMs === 0 || (now - lastRenderAtMs) >= minGapRvMs;
      if (stateChanged || (rvCur.playing && pacedDue)) {
        drawReviewReadouts(rvCur.sample);
        if (rvCur.hasFullPose) {
          const snapState = buildReviewPresentationSnapshot(rvCur.sample);
          renderer.render(snapState, 0, {
            reviewMode: true,
            sceneTimeS: rvCur.reviewTimeS,
            resetTemporal: reviewPendingResetTemporal,
            showStallOverlay: false,
          });
        }
        reviewPendingResetTemporal = false;
        lastReviewRenderKey = rvKey;
        lastRenderAtMs = now;
      }
    }
    scheduleNextFrame(true);
    return;
  }
  reviewRafPrevNow = null;
  const stepInfo = simClock.advance(now);
  const frameSource = pollFrameSource();
  let s = sim.getState();
  if (!currSimState || !prevSimState) syncVisualStateSnap(s);
  let displayInput;
  let renderDt = stepInfo.renderDt;
  if (frameSource.didReset) {
    renderDt = 0;
    displayInput = buildTickInput(frameSource, 0);
    syncVisualStateSnap(s);
  } else if (stepInfo.steps > 0) {
    for (let i = 0; i < stepInfo.steps; i++) {
      prevSimState = currSimState || s;
      const tickIdx = stepInfo.startTick + i;
      displayInput = buildTickInput(frameSource, stepInfo.fixedDt, s);
      sessionRecorder.recordInput(tickIdx, frameSource.source, displayInput);
      sim.setInput(displayInput);
      sim.step(stepInfo.fixedDt);
      s = sim.getState();
      currSimState = s;
      lesson.step(s, stepInfo.fixedDt);
    }
    sessionRecorder.setTotalTicks(simClock.tickIndex);
  } else {
    displayInput = buildTickInput(frameSource, 0);
  }
  if (stepInfo.steps > 0 || frameSource.didReset) {
    renderer.setScenarioObjects(lesson.objects());
  }
  if (tourFlying && s.status.flightTimeS >= CAMPUS_TOUR_SECONDS) {
    showCampusView('A');
    scheduleNextFrame(true);
    return;
  }
  if (tourFlying && s.status.crashed) releaseTourControls();
  const available = hangarAvailable(s);
  hangarButton.disabled = !available;
  if (camera === 'hangar' && !available) setCamera('chase');
  if (sim.getDebriefTime() !== lastDebriefTime) {
    lastDebriefTime = sim.getDebriefTime();
    const rawDebrief = sim.getDebrief();
    displayDebrief(rawDebrief ? sessionRecorder.buildEnvelope({ debrief: rawDebrief, samples: rawDebrief.samples, lesson }) : null);
    drawReadouts(s, displayInput);
    lastDisplay = now;
  }
  renderDtAcc = Math.min(0.1, renderDtAcc + renderDt);
  const fpsCap = getEffectiveFpsCap();
  const minRenderGapMs = fpsCap > 0 ? Math.max(0, (1000 / fpsCap) - 0.5) : 0;
  const elapsedSinceRenderMs = lastRenderAtMs === 0 ? Infinity : (now - lastRenderAtMs);
  const shouldRender = frameSource.didReset || fpsCap <= 0 || lastRenderAtMs === 0 || elapsedSinceRenderMs >= minRenderGapMs || (fpsCap >= 60 && stepInfo.steps > 0);
  if (shouldRender) {
    const renderState = frameSource.didReset
      ? s
      : interpolateVisualState(prevSimState, s, stepInfo.alpha);
    renderer.render(renderState, renderDtAcc, {
      scenarioId: lesson.lesson.id, showStallOverlay: true,
      closeFollow: presentationMode && document.body.classList.contains('sim-showcase'),
    });
    audio.update(s, { cameraMode: camera });
    lastRenderAtMs = now;
    renderDtAcc = 0;
  }
  if (now - lastDisplay >= 33) { drawReadouts(s, displayInput); lastDisplay = now; }
  const waitMs = (!shouldRender && fpsCap > 0 && Number.isFinite(elapsedSinceRenderMs)) ? Math.max(0, minRenderGapMs - elapsedSinceRenderMs) : 0;
  scheduleNextFrame(false, waitMs);
}

function createAndConfigureRenderer(powerPref = gpuPrefVal) {
  const r = new VTailRenderer(elements.simGlCanvas, elements.simHudCanvas, { powerPreference: powerPref });
  r.setOnRteDataReady(() => {
    if (renderer?.getMap?.() !== 'rte_kulliyesi') return;
    const manifest = renderer.getRteMapDataDescriptor?.();
    const bundle = renderer.getRtePhysicsDataBundle?.();
    if (manifest && bundle) {
      let actualSha = '';
      try {
        actualSha = computeRtePhysicsDataSha256({
          dataVersion: manifest.dataVersion,
          meta: bundle.meta,
          heights: bundle.heights,
          colliders: bundle.colliders,
        });
      } catch (err) {
        actualSha = `error:${err?.message || err}`;
      }
      const expectedSha = String(manifest.physicsDataSha256).toLowerCase();
      if (actualSha !== expectedSha) {
        renderer.setMap('modern');
        elements.simMap.value = 'modern';
        try { localStorage.setItem(mapKey, 'modern'); } catch {}
        syncMapAttribution('modern');
        syncTerrainContextForMap('modern', { resetToPad: false });
        setMapNotice(
          `RTE Külliyesi veri bütünlüğü uyuşmazlığı (SHA-256 beklenen ${expectedSha.slice(0, 12)}…, ` +
          `bulunan ${actualSha.slice(0, 12)}…). Varsayılan haritaya dönüldü; yeniden üretin: ` +
          `python scripts/build_rte_campus.py && python scripts/build_rte_details.py`
        );
        return;
      }
    }
    if (syncTerrainContextForMap('rte_kulliyesi', { resetToPad: true }) && presentationMode) showCampusView('A');
  });
  r.setOnRteDataError((msg) => {
    if (elements.simMap.value !== 'rte_kulliyesi') return;
    elements.simMap.value = 'modern';
    try { localStorage.setItem(mapKey, 'modern'); } catch {}
    syncMapAttribution('modern');
    syncTerrainContextForMap('modern', { resetToPad: false });
    setMapNotice(msg);
  });
  show('simGpu', r.glAvailable ? r.gpuName : 'WebGL2 kullanılamıyor');
  if (presentationMode && !r.glAvailable) setMapNotice('WebGL2 açılamadı. Sunum klasöründeki SuperNova_Ucus.mp4 kaydını kullanabilirsiniz.');
  r.setMap(elements.simMap.value);
  syncMapAttribution(elements.simMap.value);
  syncTerrainContextForMap(elements.simMap.value, { resetToPad: false });
  r.setGraphicsQuality(elements.simGraphics.value);
  r.setTextureEnabled(elements.simTextureEnabled ? elements.simTextureEnabled.checked : true);
  r.setShadowsEnabled(elements.simShadowsEnabled ? elements.simShadowsEnabled.checked : true);
  r.setPbrNormalEnabled(elements.simPbrNormalEnabled ? elements.simPbrNormalEnabled.checked : true);
  r.setSssEnabled(elements.simSssEnabled ? elements.simSssEnabled.checked : true);
  r.setPlanarReflectionEnabled(elements.simPlanarReflectionEnabled ? elements.simPlanarReflectionEnabled.checked : true);
  r.setCausticsEnabled(elements.simCausticsEnabled ? elements.simCausticsEnabled.checked : true);
  r.setVolumetricFogEnabled(elements.simVolumetricFogEnabled ? elements.simVolumetricFogEnabled.checked : true);
  if (elements.simVolFogSteps) r.setVolumetricFogConfig({ steps: Number(elements.simVolFogSteps.value) || 12 });
  if (elements.simShadowRes) r.setShadowConfig({ resolution: Number(elements.simShadowRes.value) || 2048 });
  r.setBloomEnabled(elements.simBloomEnabled ? elements.simBloomEnabled.checked : true);
  r.setFxaaEnabled(elements.simFxaaEnabled ? elements.simFxaaEnabled.checked : true);
  r.setFlareTestEnabled(elements.simFlareTestEnabled ? elements.simFlareTestEnabled.checked : false);
  r.setCampusPropsEnabled(elements.simCampusPropsEnabled ? elements.simCampusPropsEnabled.checked : true);
  r.setCampusLabelsEnabled(elements.simCampusLabelsEnabled ? elements.simCampusLabelsEnabled.checked : false);
  r.setPerfOverlayEnabled(elements.simPerfOverlayEnabled ? elements.simPerfOverlayEnabled.checked : false);
  if (elements.simRteTimeOfDay) r.setRteTimeOfDay(elements.simRteTimeOfDay.value);
  if (elements.simReducedMotion) r.setReducedMotion(elements.simReducedMotion.checked);
  r.setVisualEnvironment({
    weather: elements.simVisualWeather?.value || 'clear',
    wetness: Math.max(0, Math.min(1, (+elements.simWetness?.value || 0) / 100)),
  });
  r.setAircraftGeometry(sim.getAircraftParams());
  r.setCameraMode(camera);
  return r;
}

function applyGpuPreference(pref) {
  const next = VALID_GPU_PREFS.has(pref) ? pref : 'high-performance';
  gpuPrefVal = next;
  if (elements.simGpuPref) elements.simGpuPref.value = next;
  try { localStorage.setItem(gpuPrefKey, next); } catch {}
  if (renderer) {
    const oldCanvas = elements.simGlCanvas;
    renderer.dispose();
    renderer = null;
    if (oldCanvas && oldCanvas.parentNode) {
      const freshCanvas = document.createElement('canvas');
      freshCanvas.id = 'simGlCanvas';
      freshCanvas.setAttribute('aria-label', oldCanvas.getAttribute('aria-label') || 'Üç boyutlu uçuş sahnesi');
      oldCanvas.parentNode.replaceChild(freshCanvas, oldCanvas);
      elements.simGlCanvas = freshCanvas;
    }
    renderer = createAndConfigureRenderer(next);
    applyResolutionPreset(resolutionPresetVal);
    if (lesson) renderer.setScenarioObjects(lesson.objects());
    renderer.resize();
    syncVisualStateSnap(sim.getState());
    lastRenderAtMs = 0;
  }
  return next;
}

if (elements.simGpuPref) {
  elements.simGpuPref.onchange = () => {
    applyGpuPreference(elements.simGpuPref.value);
    stage.focus({ preventScroll: true });
  };
}

function syncLoop() {
  audio.setActive(active && !document.hidden).catch(() => {});
  cancelScheduledFrame();
  if (!active || document.hidden) sessionRecorder.recordPause(simClock.tickIndex, document.hidden ? 'hidden' : 'tab_inactive');
  simClock.pause(); held.clear();
  syncVisualStateSnap(sim.getState());
  lastRenderAtMs = 0; renderDtAcc = 0;
  if (!active || document.hidden) { gamepad.reset(); usbRc.reset(); return; }
  if (!renderer) {
    renderer = createAndConfigureRenderer(gpuPrefVal);
    applyResolutionPreset(resolutionPresetVal);
    if (lesson) renderer.setScenarioObjects(lesson.objects());
  }
  renderer.resize();
  scheduleNextFrame(Boolean(displayDebrief.getState().reviewMode));
}
new ResizeObserver(() => { if (active) { renderer?.resize(); lastRenderAtMs = 0; } }).observe(stage);
document.addEventListener('visibilitychange', syncLoop);
window.addEventListener('pagehide', () => { cancelScheduledFrame(); displayDebrief.dispose?.(); audio.dispose?.(); renderer?.dispose(); });
resetFlight();
window.__supernovaSim = {
  onTelemetry(d) {
    if (d?.connected && (!packet?.connected || d.seq !== packet.seq)) lastPacketAt = performance.now();
    packet = d && typeof d === 'object' ? d : null;
  },
  onTabActive(value) { active = !!value; syncLoop(); },
  loadReviewRecord(raw) { return displayDebrief.openReview(raw); },
  seekReview(t) { return displayDebrief.seek(t, { resetTemporal: true }); },
  exitReview() { displayDebrief.exitReview(); },
  getReviewState() { return displayDebrief.getState(); },
  setVisualEnvironment(opts) {
    if (opts?.weather && elements.simVisualWeather) elements.simVisualWeather.value = opts.weather;
    if (opts?.wetness !== undefined && elements.simWetness) elements.simWetness.value = String(Math.round(opts.wetness * 100));
    syncVisualEnv();
    return renderer?.getVisualEnvironment?.();
  },
  setDiagnosticMode(mode) { return renderer?.setDiagnosticMode?.(mode); },
  setRenderScale(scale) {
    renderer?.setResolutionTarget?.(null);
    const r = renderer?.setRenderScale?.(scale);
    lastRenderAtMs = 0;
    return r;
  },
  setVsync(mode) {
    const next = (mode === false || mode === 'off') ? 'off' : 'on';
    vsyncMode = next;
    if (elements.simVsync) elements.simVsync.value = next;
    try { localStorage.setItem(vsyncKey, next); } catch {}
    lastRenderAtMs = 0;
    syncLoop();
    return next;
  },
  getVsync() { return vsyncMode; },
  setFpsLimit(fps) {
    const raw = String(Number(fps) || 0);
    const next = VALID_FPS_LIMITS.has(raw) ? raw : '0';
    fpsLimitVal = next;
    if (elements.simFpsLimit) elements.simFpsLimit.value = next;
    try { localStorage.setItem(fpsLimitKey, next); } catch {}
    lastRenderAtMs = 0;
    return Number(next);
  },
  getFpsLimit() { return getEffectiveFpsCap(); },
  setGpuPreference(pref) { return applyGpuPreference(pref); },
  getGpuPreference() { return gpuPrefVal; },
  setResolutionPreset(preset) { return applyResolutionPreset(preset); },
  getResolutionPreset() { return resolutionPresetVal; },
  setTextureEnabled(enabled) {
    const val = Boolean(enabled);
    if (elements.simTextureEnabled) elements.simTextureEnabled.checked = val;
    return renderer?.setTextureEnabled?.(val);
  },
  getTextureEnabled() { return renderer?.getTextureEnabled?.() ?? true; },
  setShadowsEnabled(enabled) {
    const val = Boolean(enabled);
    if (elements.simShadowsEnabled) elements.simShadowsEnabled.checked = val;
    return renderer?.setShadowsEnabled?.(val);
  },
  getShadowsEnabled() { return renderer?.getShadowsEnabled?.() ?? true; },
  setPbrNormalEnabled(enabled) {
    const val = Boolean(enabled);
    if (elements.simPbrNormalEnabled) elements.simPbrNormalEnabled.checked = val;
    return renderer?.setPbrNormalEnabled?.(val);
  },
  getPbrNormalEnabled() { return renderer?.getPbrNormalEnabled?.() ?? true; },
  setSssEnabled(enabled) {
    const val = Boolean(enabled);
    if (elements.simSssEnabled) elements.simSssEnabled.checked = val;
    return renderer?.setSssEnabled?.(val);
  },
  getSssEnabled() { return renderer?.getSssEnabled?.() ?? true; },
  setSssConfig(cfg) { return renderer?.setSssConfig?.(cfg) ?? null; },
  getSssConfig() { return renderer?.getSssConfig?.() ?? null; },
  setPlanarReflectionEnabled(enabled) {
    const val = Boolean(enabled);
    if (elements.simPlanarReflectionEnabled) elements.simPlanarReflectionEnabled.checked = val;
    return renderer?.setPlanarReflectionEnabled?.(val);
  },
  getPlanarReflectionEnabled() { return renderer?.getPlanarReflectionEnabled?.() ?? true; },
  setPlanarReflectionConfig(cfg) { return renderer?.setPlanarReflectionConfig?.(cfg) ?? null; },
  getPlanarReflectionConfig() { return renderer?.getPlanarReflectionConfig?.() ?? null; },
  setPondEnabled(enabled) { return renderer?.setPondEnabled?.(enabled); },
  getPondEnabled() { return renderer?.getPondEnabled?.() ?? true; },
  setCausticsEnabled(enabled) {
    const val = Boolean(enabled);
    if (elements.simCausticsEnabled) elements.simCausticsEnabled.checked = val;
    return renderer?.setCausticsEnabled?.(val);
  },
  getCausticsEnabled() { return renderer?.getCausticsEnabled?.() ?? true; },
  setCausticsConfig(cfg) { return renderer?.setCausticsConfig?.(cfg) ?? null; },
  getCausticsConfig() { return renderer?.getCausticsConfig?.() ?? null; },
  setVolumetricFogEnabled(enabled) {
    const val = Boolean(enabled);
    if (elements.simVolumetricFogEnabled) elements.simVolumetricFogEnabled.checked = val;
    return renderer?.setVolumetricFogEnabled?.(val);
  },
  getVolumetricFogEnabled() { return renderer?.getVolumetricFogEnabled?.() ?? true; },
  setVolumetricFogConfig(cfg) { return renderer?.setVolumetricFogConfig?.(cfg) ?? null; },
  getVolumetricFogConfig() { return renderer?.getVolumetricFogConfig?.() ?? null; },
  setBloomEnabled(enabled) {
    const val = Boolean(enabled);
    if (elements.simBloomEnabled) elements.simBloomEnabled.checked = val;
    return renderer?.setBloomEnabled?.(val);
  },
  getBloomEnabled() { return renderer?.getBloomEnabled?.() ?? true; },
  setFxaaEnabled(enabled) {
    const val = Boolean(enabled);
    if (elements.simFxaaEnabled) elements.simFxaaEnabled.checked = val;
    return renderer?.setFxaaEnabled?.(val);
  },
  getFxaaEnabled() { return renderer?.getFxaaEnabled?.() ?? true; },
  setBloomConfig(cfg) { return renderer?.setBloomConfig?.(cfg) ?? null; },
  getBloomConfig() { return renderer?.getBloomConfig?.() ?? null; },
  setFlareTestEnabled(enabled) {
    const val = Boolean(enabled);
    if (elements.simFlareTestEnabled) elements.simFlareTestEnabled.checked = val;
    return renderer?.setFlareTestEnabled?.(val);
  },
  setMap(id) {
    const resolved = resolveMapId(id);
    if (!resolved) return false;
    if (resolved !== 'rte_kulliyesi') setMapNotice('');
    if (elements.simMap) elements.simMap.value = resolved;
    try { localStorage.setItem(mapKey, resolved); } catch {}
    const ok = renderer?.setMap?.(resolved) ?? false;
    if (!ok) {
      if (elements.simMap) elements.simMap.value = 'modern';
      try { localStorage.setItem(mapKey, 'modern'); } catch {}
    }
    syncMapAttribution(ok ? resolved : 'modern');
    syncTerrainContextForMap(ok ? resolved : 'modern', { resetToPad: true });
    return ok;
  },
  getMap() { return renderer?.getMap?.() ?? elements.simMap?.value; },
  loadRteCampusData(baseUrl) { return renderer?.loadRteCampusData?.(baseUrl); },
  getTerrainHeight(x, z) { return renderer?.getTerrainHeight?.(x, z) ?? 0; },
  getRteMeta() { return renderer?.getRteMeta?.() ?? null; },
  getRteTakeoffPad() { return renderer?.getRteTakeoffPad?.() ?? null; },
  checkRteBuildingCollision(x, y, z, padM = 0) { return renderer?.checkRteBuildingCollision?.(x, y, z, padM) ?? null; },
  setCampusPropsEnabled(enabled) {
    const val = Boolean(enabled);
    if (elements.simCampusPropsEnabled) elements.simCampusPropsEnabled.checked = val;
    return renderer?.setCampusPropsEnabled?.(val);
  },
  getCampusPropsEnabled() { return renderer?.getCampusPropsEnabled?.() ?? true; },
  setCampusLabelsEnabled(enabled) {
    const val = Boolean(enabled);
    if (elements.simCampusLabelsEnabled) elements.simCampusLabelsEnabled.checked = val;
    return renderer?.setCampusLabelsEnabled?.(val);
  },
  getCampusLabelsEnabled() { return renderer?.getCampusLabelsEnabled?.() ?? false; },
  setPerfOverlayEnabled(enabled) {
    const val = Boolean(enabled);
    if (elements.simPerfOverlayEnabled) elements.simPerfOverlayEnabled.checked = val;
    return renderer?.setPerfOverlayEnabled?.(val);
  },
  getPerfOverlayEnabled() { return renderer?.getPerfOverlayEnabled?.() ?? false; },
  setRteTimeOfDay(preset) {
    if (elements.simRteTimeOfDay && Object.hasOwn(RTE_TIME_OF_DAY_PRESETS, preset)) {
      elements.simRteTimeOfDay.value = preset;
    }
    return renderer?.setRteTimeOfDay?.(preset) ?? false;
  },
  getRteTimeOfDay() { return renderer?.getRteTimeOfDay?.() ?? 'noon'; },
  setRteCameraPreset(preset) { return renderer?.setRteCameraPreset?.(preset) ?? false; },
  getFlareTestEnabled() { return renderer?.getFlareTestEnabled?.() ?? false; },
  setLandingLightEnabled(enabled) { return renderer?.setLandingLightEnabled?.(enabled); },
  getLandingLightEnabled() { return renderer?.getLandingLightEnabled?.() ?? true; },
  setShadowConfig(cfg) { return renderer?.setShadowConfig?.(cfg) ?? null; },
  getShadowConfig() { return renderer?.getShadowConfig?.() ?? null; },
  setDebugCamera(cfg) { return renderer?.setDebugCamera?.(cfg) ?? null; },
  captureDebugPng() { return renderer?.captureDebugPng?.() ?? null; },
  setCamera(mode) {
    if (displayDebrief.getState().reviewMode && (mode === 'orbit' || mode === 'free')) {
      camera = mode;
      renderer?.setCameraMode(mode);
      renderer?.resetTemporalState();
      return true;
    }
    return setCamera(mode);
  },
  getRendererMetrics() { return renderer?.getMetrics?.() || null; },
  getDebugState() {
    return {
      tickIndex: simClock.tickIndex,
      lessonId: lesson.lesson.id,
      lessonScore: lesson.score,
      lessonSummary: lesson.summary,
      camera,
      map: elements.simMap.value,
      graphics: elements.simGraphics.value,
      vsync: vsyncMode,
      fpsLimit: getEffectiveFpsCap(),
      gpuPreference: gpuPrefVal,
      resolutionPreset: resolutionPresetVal,
      review: displayDebrief.getState(),
      renderer: renderer?.getMetrics?.() || null,
    };
  },
};
window.__supernovaSim.onTabActive(!root.classList.contains('hidden'));
if (location.hash === '#sim') document.querySelector('button[data-tab="sim"]')?.click();
if (simOnlyMode) {
  const lanBadgeEl = document.getElementById('lanBadge');
  if (lanBadgeEl) {
    fetch('/network_info', { cache: 'no-store' })
      .then(res => (res.ok ? res.json() : null))
      .then(info => {
        if (!info) return;
        const firstIp = (info.lan_ips && info.lan_ips[0]) || '127.0.0.1';
        const shareUrl = location.protocol + '/' + '/' + firstIp + ':' + info.port + '/';
        if (!info.lan_enabled) {
          lanBadgeEl.textContent = 'Yalnızca Yerel';
        } else if (info.lan_ips && info.lan_ips.length) {
          lanBadgeEl.textContent = 'LAN: ' + firstIp + ':' + info.port;
        } else {
          lanBadgeEl.textContent = 'LAN Açık :' + info.port;
        }
        lanBadgeEl.dataset.shareUrl = shareUrl;
        lanBadgeEl.onclick = async () => {
          try {
            await navigator.clipboard?.writeText(shareUrl);
            const prev = lanBadgeEl.textContent;
            lanBadgeEl.textContent = 'Kopyalandı ✓';
            setTimeout(() => { lanBadgeEl.textContent = prev; }, 1400);
          } catch (_) {}
        };
      })
      .catch(() => {});
  }
}
