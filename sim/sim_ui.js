import { DEFAULT_AIRCRAFT_PARAMS, computePerformanceMetrics, VTailFlightSim, WIND_PRESETS } from './sim_physics.js';
import { VTailRenderer } from './sim_renderer.js';
import { FlightAudio } from './sim_audio.js';
import { SCENARIOS, FlightLesson } from './sim_scenarios.js';

const root = document.getElementById('secSim');
const storageKey = 'supernova_vtail_profiles_v1';
const defaultName = 'Varsayılan';
const cameras = { los: 'Yer Gözlemcisi (LOS)', chase: 'Takip (Chase)', fpv: 'Kokpit (FPV)' };
const fields = [
  ['massKg', 'Kütle (kg)', 1.5, 12], ['wingspanM', 'Kanat açıklığı (m)', 0.6, 5],
  ['wingAreaM2', 'Kanat alanı (m²)', 0.1, 3], ['cruiseSpeedMs', 'Seyir hızı (m/s)', 8, 80],
  ['maxThrustPerMotorN', 'Motor başına itki (N)', 1, 200], ['vTailDihedralDeg', 'V-kuyruk açısı (°)', 15, 75],
  ['vTailElevatorMix', 'Elevatör miksi (%)', 10, 100, 100], ['vTailRudderMix', 'Dümen miksi (%)', 10, 100, 100],
  ['cl0', 'Sıfır açıda kaldırma katsayısı', -0.5, 1.2], ['clAlpha', 'Kaldırma eğimi (1/rad)', 1, 8],
  ['clMax', 'Maksimum kaldırma katsayısı', 0.5, 2.5], ['stallAlphaDeg', 'Stall açısı (°)', 6, 30],
  ['cd0', 'Parazit sürükleme katsayısı', 0.005, 0.25], ['oswaldE', 'Oswald verimi', 0.3, 1],
  ['rho', 'Hava yoğunluğu (kg/m³)', 0.3, 2], ['gravity', 'Yerçekimi (m/s²)', 1, 20],
  ['gearHeightM', 'İniş takımı yüksekliği (m)', 0.05, 1],
];
const comparison = [
  ['Kanat yükü (kg/m²)', 'wingLoadingKgM2'], ['İtki/ağırlık', 'thrustToWeight'], ['Stall (m/s)', 'stallSpeed1gMs'],
  ['Köşe hızı (m/s)', 'cornerSpeedMs'], ['Min. yarıçap (m)', 'minTurnRadiusM'],
  ['Sürekli dönüş (°/s)', 'maxSustainedTurnRateDegS'], ['Seyir Ps (m/s)', 'specificExcessPowerCruiseMs'],
  ['En iyi L/D', 'maxLiftToDrag'],
];
const primaryGauges = [
  ['alt', 'İrtifa', 'm', s => s.pose.up],
  ['vz', 'Dikey hız', 'm/s', s => s.velocity.verticalSpeedMs],
  ['heading', 'İstikamet', '°', s => s.pose.yawDeg],
];
const secondaryGauges = [
  ['bank', 'Yatış', '°', s => s.pose.rollDeg],
  ['nose', 'Yunuslama', '°', s => s.pose.pitchDeg],
  ['windSpeed', 'Rüzgar', 'm/s', s => s.velocity.windSpeedMs],
  ['flightTime', 'Uçuş süresi', 'sn', s => s.status.flightTimeS],
  ['angleOfAttack', 'Hücum açısı', '°', s => s.velocity.aoaDeg],
  ['loadFactor', 'Yük faktörü', 'g', s => s.velocity.gForce],
];
const gauges = [...primaryGauges, ...secondaryGauges];
const energy = [
  ['specificEnergyM', 'Özgül enerji Es', 'm'], ['specificExcessPowerMs', 'Özgül aşırı güç Ps', 'm/s'],
  ['cornerSpeedMs', 'Köşe hızı', 'm/s'], ['turnRateDegS', 'Dönüş hızı', '°/s'],
  ['turnRadiusM', 'Dönüş yarıçapı', 'm'], ['accelStallSpeedMs', 'Yatışta stall', 'm/s'],
  ['stallMarginMs', 'Stall marjı', 'm/s'],
];
const metricCells = list => list.map(([id, label, unit]) =>
  '<div><dt>' + label + '</dt><dd><output id="' + id + '">—</output> ' + unit + '</dd></div>').join('');
const fieldInputs = list => list.map(([key, label, min, max]) =>
  `<label>${label}<input type="number" id="sim-${key}" min="${min}" max="${max}" step="any" required></label>`).join('');
const options = entries => entries.map(([value, label]) => `<option value="${value}">${label}</option>`).join('');

root.innerHTML = `
<div class="sim-workspace">
  <section class="sim-panel">
    <h2>V-Tail uçuş eğitimi</h2>
    <div class="sim-row"><label>Senaryo<select id="simLesson">${options(SCENARIOS.map(s => [s.id,s.label]))}</select></label>
      <label id="startLabel">Başlangıç<select id="simStart"><option value="runway">Pist</option><option value="airborne">Havada</option></select></label>
      <button id="simReset">Uçuşu Sıfırla</button></div>
    <dl class="sim-metrics sim-instruments" aria-label="Canlı uçuş göstergeleri">
      <div><dt>Hava hızı</dt><dd><output id="speed">—</output> m/s <span class="sim-kmh"><output id="simSpeedKmh">—</output> km/sa</span></dd></div>
      ${metricCells(primaryGauges)}
    </dl>
    <div class="sim-stage" tabindex="0" aria-label="Uçuş kumandası"><canvas id="simGlCanvas" aria-label="Üç boyutlu uçuş sahnesi"></canvas><canvas id="simHudCanvas" aria-label="Uçuş göstergeleri"></canvas></div>
    <div class="sim-row" aria-label="Kamera">${Object.entries(cameras).map(([id,label],i) => `<button data-camera="${id}">${i+1} · ${label}</button>`).join('')}</div>
    <div class="sim-row" aria-label="Ses ve grafik"><button type="button" id="simSound" aria-pressed="false">Sesi aç</button>
      <label class="sim-check">Ses <input id="simVolume" type="range" min="0" max="100" value="100" style="width:110px"><output id="simVolOut">100%</output></label>
      <span class="sim-note">Etkin GPU · <output id="simGpu">Bekleniyor</output></span></div>
    <dl class="sim-metrics" aria-label="Uçuş telemetrisi">${metricCells(secondaryGauges)}</dl>
    <p class="sim-coach" id="simCoach"></p>
    <p id="simResult" class="sim-status"></p>
    <details open><summary>Enerji ve manevra göstergeleri (E-M)</summary><dl class="sim-metrics">${metricCells(energy)}</dl></details>
  </section>
  <section class="sim-panel"><h2>Kumanda</h2>
    <label>Kaynak<select id="simSource"><option value="virtual">Klavye / Sanal Çubuk</option><option value="rc">Gerçek Kumanda (T8FB / COM7)</option></select></label>
    <p id="simLink" class="sim-status"></p><p id="simFc"></p>
    <label class="sim-check"><input id="simInvert" type="checkbox">Pitch Tersle</label>
    <fieldset id="simVirtual"><div class="sim-row"><button id="simArm">ARM</button>
      <label>Uçuş modu (CH5)<select id="simMode">${options(['PASS_THROUGH','RATE','SELF_LEVELLED'].map((label,i) => [i,label]))}</select></label></div>
      ${[['Gaz',0,100],['Roll',-100,100],['Pitch',-100,100],['Yaw',-100,100]].map(([key,min,max]) =>
        `<label>${key}<input id="sim${key}" type="range" min="${min}" max="${max}" value="0"></label>`).join('')}
      <p class="sim-note">A/D yatış, W/S veya ↑/↓ burun yukarı/aşağı, Q/E dümen. Shift gaz verir, Ctrl gaz keser. Gamepad sol eksen yatayda dümen, sağ çubuk yatış ve yunuslama, RT gaz.</p>
    </fieldset>
    <p id="simCommands" class="sim-note"></p>
    <h3>Hava koşulları</h3>
    <label>Rüzgar<select id="simWind">${options(Object.values(WIND_PRESETS).map(w => [w.id,w.label]))}</select></label>
    <label class="sim-check"><input id="simGust" type="checkbox">Ani Rüzgar (Gust)</label>
  </section>
</div>
<section class="sim-panel"><h2>Uçak profilleri</h2>
  <div class="sim-row"><label>Etkin profil<select id="simProfile"></select></label>
    <label id="nameLabel" hidden>Yeni profil adı<input type="text" id="simProfileName" maxlength="64"></label>
    <button id="simSave">Kaydet / Uygula</button><button id="simNew">Yeni Profil Ekle</button><button id="simDelete">Sil</button>
    <button id="simFactory">Fabrika Varsayılanına Sıfırla</button></div>
  <div class="sim-fields">${fieldInputs(fields.slice(0,8))}</div>
  <details><summary>Aerodinamik ve ortam parametreleri</summary><div class="sim-fields">${fieldInputs(fields.slice(8))}</div></details>
  <div class="sim-row"><button id="simExport">JSON Dışa Aktar</button><button id="simImport">JSON İçe Aktar</button>
    <input type="file" id="simFile" accept="application/json,.json" hidden></div>
  <p id="profileNotice" class="sim-status" role="status"></p>
  <h3>Profil karşılaştırması</h3><div class="sim-scroll"><table><thead><tr><th>Profil</th>${comparison.map(([label])=>'<th>'+label+'</th>').join('')}</tr></thead><tbody id="simComparison"></tbody></table></div>
</section>`;

const elements = Object.fromEntries(Array.from(root.querySelectorAll('[id]'), el => [el.id, el]));
const show = (id, value) => {
  const el = elements[id];
  if (el.textContent !== value) el.textContent = value;
};
const sim = new VTailFlightSim();
const audio = new FlightAudio();
let userMuted = false;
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
let active = false, frame = 0, previousTime = null, lastDisplay = -Infinity;
let camera = 'chase', armed = false, padPresent = false;
const held = new Set();
const limit = v => Math.max(-1, Math.min(1, v));
const axis = (negative, positive) => Number(positive.some(k => held.has(k))) - Number(negative.some(k => held.has(k)));
const virtual = () => elements.simSource.value === 'virtual';

function factoryParams() {
  return Object.fromEntries(fields.map(([k]) => [k, DEFAULT_AIRCRAFT_PARAMS[k]]));
}
function readProfiles(data) {
  if (data?.version !== 1 || !Array.isArray(data.profiles) || !data.profiles.length) throw Error();
  const names = new Set();
  const profiles = data.profiles.map(({name, params}) => {
    if (typeof name !== 'string' || !name.trim() || name !== name.trim() || name.length > 64 || names.has(name)) throw Error();
    names.add(name);
    const values = {};
    for (const [key,,min,max,scale=1] of fields) {
      const v = params?.[key];
      if (!Number.isFinite(v) || v * scale < min || v * scale > max) throw Error();
      values[key] = v;
    }
    return { name, params: values };
  });
  if (!names.has(defaultName) || !names.has(data.selected)) throw Error();
  return { version: 1, selected: data.selected, profiles };
}
let library = { version: 1, selected: defaultName, profiles: [{ name: defaultName, params: factoryParams() }] };
let newProfile = false;
try {
  const raw = localStorage.getItem(storageKey);
  if (raw) library = readProfiles(JSON.parse(raw));
} catch { show('profileNotice', 'Kayıt okunamadı. Fabrika değerleri yüklendi.'); }
function persist(message) {
  try { localStorage.setItem(storageKey, JSON.stringify(library)); show('profileNotice', message); }
  catch { show('profileNotice', 'Profil bu oturumda etkin. Tarayıcı kaydına yazılamadı.'); }
}
function activeProfile() { return library.profiles.find(p => p.name === library.selected); }
function apply(params) {
  sim.setAircraftParams(params);
  renderer?.setAircraftGeometry(sim.getAircraftParams());
}
function compare(params) {
  const body = elements.simComparison;
  body.replaceChildren();
  const rows = newProfile ? [...library.profiles, { name: elements.simProfileName.value || 'Yeni profil', params }] : library.profiles;
  for (const item of rows) {
    const edited = !newProfile && item === activeProfile();
    const profile = edited ? params : item.params;
    const metrics = computePerformanceMetrics(profile);
    const row = body.insertRow();
    row.insertCell().textContent = item.name;
    for (const [, key] of comparison) {
      const belowStall = key === 'specificExcessPowerCruiseMs' && profile.cruiseSpeedMs < metrics.stallSpeed1gMs;
      row.insertCell().textContent = belowStall ? 'Düz seyir mümkün değil' : metrics[key].toFixed(2);
    }
  }
}
function loadProfile() {
  newProfile = false;
  elements.nameLabel.hidden = true;
  elements.simProfile.replaceChildren(...library.profiles.map(p => new Option(p.name, p.name)));
  elements.simProfile.value = library.selected;
  elements.simDelete.disabled = library.selected === defaultName;
  const p = activeProfile().params;
  for (const [key,,,,scale=1] of fields) elements['sim-'+key].value = +(p[key] * scale).toFixed(6);
  apply(p);
  compare(p);
}
function formParams() {
  const p = {};
  for (const [key,,,,scale=1] of fields) {
    const input = elements['sim-'+key];
    if (!input.validity.valid) return null;
    p[key] = input.valueAsNumber / scale;
  }
  return p;
}
for (const [key] of fields) elements['sim-'+key].oninput = () => {
  const params = formParams();
  if (params) { apply(params); compare(params); }
};
elements.simProfile.onchange = () => { library.selected = elements.simProfile.value; loadProfile(); persist('Profil yüklendi.'); };
elements.simNew.onclick = () => {
  newProfile = true;
  elements.nameLabel.hidden = false;
  elements.simProfileName.value = '';
  elements.simProfileName.focus();
  elements.simDelete.disabled = true;
  compare(sim.getAircraftParams());
  show('profileNotice', 'Yeni profil için bir ad girip Kaydet seçin.');
};
elements.simSave.onclick = () => {
  const params = formParams();
  if (!params) { show('profileNotice', 'Parametre sınırlarını kontrol edin.'); return; }
  if (newProfile) {
    const name = elements.simProfileName.value.trim();
    if (!name || library.profiles.some(p => p.name === name)) { show('profileNotice', 'Benzersiz bir profil adı girin.'); return; }
    library.profiles.push({name, params});
    library.selected = name;
  } else activeProfile().params = params;
  loadProfile();
  persist('Profil kaydedildi.');
};
elements.simDelete.onclick = () => {
  if (library.selected === defaultName) return;
  library.profiles = library.profiles.filter(p => p.name !== library.selected);
  library.selected = defaultName;
  loadProfile(); persist('Profil silindi.');
};
elements.simFactory.onclick = () => {
  library.selected = defaultName;
  activeProfile().params = factoryParams();
  loadProfile(); persist('Fabrika değerleri yüklendi.');
};
elements.simExport.onclick = () => {
  const url = URL.createObjectURL(new Blob([JSON.stringify(library,null,2)], {type:'application/json'}));
  const link = document.createElement('a');
  link.href = url; link.download = 'supernova-profiller.json'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
elements.simImport.onclick = () => elements.simFile.click();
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
loadProfile();
if (!elements.profileNotice.textContent) persist('');

function setCamera(mode) {
  camera = mode;
  renderer?.setCameraMode(mode);
  for (const b of root.querySelectorAll('[data-camera]')) b.setAttribute('aria-pressed', String(b.dataset.camera === mode));
}
for (const b of root.querySelectorAll('[data-camera]')) b.onclick = () => setCamera(b.dataset.camera);
function clearVirtual() {
  held.clear();
  armed = false;
  for (const k of ['Gaz','Roll','Pitch','Yaw']) elements['sim'+k].value = 0;
}
function resetFlight() {
  audio.reset();
  const spec = SCENARIOS.find(s => s.id === elements.simLesson.value);
  clearVirtual();
  elements.startLabel.hidden = spec.id !== 'free';
  sim.reset(spec.id === 'free' ? elements.simStart.value : spec.preset);
  const s = sim.getState();
  drawFlightMetrics(s);
  elements.simMode.value = s.fc.modePos;
  if (virtual()) {
    armed = s.fc.armed;
    elements.simGaz.value = armed ? (spec.id === 'landing' ? 8 : 35) : 0;
  }
  lesson = new FlightLesson(spec.id, s);
  setCamera(spec.id === 'eight' ? 'los' : camera);
  renderer?.setScenarioObjects(lesson.objects());
  previousTime = null;
  lastDisplay = -Infinity;
}
elements.simReset.onclick = resetFlight;
elements.simStart.onchange = resetFlight;
elements.simLesson.onchange = resetFlight;
elements.simArm.onclick = () => { armed = !armed; show('simArm', armed ? 'DISARM' : 'ARM'); };
elements.simSource.onchange = () => {
  clearVirtual();
  elements.simVirtual.disabled = !virtual();
  sim.setInput({armedSwitch:false, throttle:0, failsafe:false, lostComms:false});
  sim.step(1/240);
  lastDisplay = -Infinity;
};
function windChanged() { sim.setWind({preset:elements.simWind.value, gustEnabled:elements.simGust.checked}); }
elements.simWind.onchange = windChanged;
elements.simGust.onchange = windChanged;
const stage = root.querySelector('.sim-stage');
root.addEventListener('pointerdown', e => {
  if (!e.target.closest('#simSound') && active && !userMuted && !audio.enabled) enableSound();
});
for (const control of [elements.simLesson, elements.simStart, elements.simSource, elements.simMode, elements.simWind]) {
  control.addEventListener('change', () => stage.focus({preventScroll:true}));
}
const flightKeys = new Set(['KeyA','KeyD','KeyW','KeyS','KeyQ','KeyE','ArrowUp','ArrowDown','ShiftLeft','ShiftRight','ControlLeft','ControlRight']);
window.addEventListener('keydown', e => {
  if (!active || document.hidden || e.metaKey || e.altKey || e.target.closest?.('input[type=text], input[type=number], textarea, select, [contenteditable=true]')) return;
  const mode = {Digit1:'los', Digit2:'chase', Digit3:'fpv'}[e.code];
  if (mode) { e.preventDefault(); setCamera(mode); }
  else if (virtual() && flightKeys.has(e.code)) {
    e.preventDefault();
    held.add(e.code);
    if (!userMuted && !audio.enabled) enableSound();
  }
});
window.addEventListener('keyup', e => held.delete(e.code));
window.addEventListener('blur', () => held.clear());

function rcReady() {
  return packet?.connected && packet.has_rc && performance.now() - lastPacketAt < 750 &&
    Number.isFinite(packet.seq) && Array.isArray(packet.ch) &&
    packet.ch.length >= 8 && packet.ch.slice(0,8).every(Number.isFinite);
}
function readInput(dt) {
  const pitchInverted = elements.simInvert.checked;
  if (!virtual()) {
    const valid = rcReady(), ch = valid ? packet.ch : [0,0,-1024,0,0,0,-1024,0];
    return {roll:limit(ch[0]/1024), pitch:limit(ch[1]/1024), throttle:(limit(ch[2]/1024)+1)/2,
      yaw:limit(ch[3]/1024), ch, armedSwitch:!!(valid && packet.armed && ch[6]>512 && packet.state!==6),
      failsafe:!valid || !!packet.failsafe || packet.state===10, lostComms:!valid || !!packet.lost_comms, pitchInverted};
  }
  const pad = Array.from(navigator.getGamepads?.() ?? []).find(p => p?.connected && p.mapping==='standard');
  padPresent = !!pad;
  const padAxis = i => Math.abs(pad?.axes[i] ?? 0) > 0.1 ? pad.axes[i] : 0;
  const change = axis(['ControlLeft','ControlRight'], ['ShiftLeft','ShiftRight']);
  if (change) elements.simGaz.value = Math.max(0, Math.min(100, +elements.simGaz.value + change * dt * 90));
  return {
    roll:limit(+elements.simRoll.value/100 + axis(['KeyA'],['KeyD'])*0.5 + padAxis(2)),
    pitch:limit(+elements.simPitch.value/100 + axis(['ArrowUp','KeyW'],['ArrowDown','KeyS'])*0.5 - padAxis(3)),
    yaw:limit(+elements.simYaw.value/100 + axis(['KeyQ'],['KeyE'])*0.5 + padAxis(0)),
    throttle:Math.max(+elements.simGaz.value/100, pad?.buttons[7]?.value ?? 0),
    modePos:+elements.simMode.value, armedSwitch:armed, pitchInverted, failsafe:false, lostComms:false,
  };
}
function drawFlightMetrics(s) {
  show('speed', s.velocity.airspeedMs.toFixed(1));
  show('simSpeedKmh', s.velocity.airspeedKmh.toFixed(1));
  for (const [id,,,read] of gauges) show(id, read(s).toFixed(1));
  for (const [key] of energy) {
    const value = s.performance[key];
    const straight = key === 'turnRadiusM' && s.velocity.groundspeedMs > 0.05;
    show(key, Number.isFinite(value) ? value.toFixed(1) : straight ? '∞' : '—');
  }
}
function drawReadouts(s, input) {
  drawFlightMetrics(s);
  show('simCoach', lesson.coach);
  show('simResult', lesson.summary || 'Puan ' + lesson.score + ' / 100');
  show('simFc', 'Simülatör · ' + s.fc.stateName + ' · ' + (s.status.crashed ? 'Kırım' : s.status.onGround ? 'Yerde' : 'Havada'));
  show('simArm', armed ? 'DISARM' : 'ARM');
  const axes = [input.roll, input.pitch * (input.pitchInverted ? -1 : 1), input.yaw, input.throttle].map(x => Math.round(x*100));
  show('simCommands', 'Roll ' + axes[0] + '% · Pitch ' + axes[1] + '% · Yaw ' + axes[2] + '% · Gaz ' + axes[3] + '%');
  let link = virtual() ? 'Sanal kumanda' + (padPresent ? ' · Gamepad' : '') : 'COM7 · Kumanda Yok';
  if (!virtual() && rcReady()) link = 'COM7 · ' + (packet.state_name ?? packet.stateName ?? packet.state) + ' · ' + Number(packet.hz || 0).toFixed(1) + ' Hz · #' + packet.seq;
  if (packet?.connected && packet.state === 6) link += ' · AP_WIFI — uçuş kumandası devre dışı';
  show('simLink', link);
}
function tick(now) {
  const dt = previousTime === null ? 0 : Math.min(0.1,(now-previousTime)/1000);
  previousTime = now;
  const input = readInput(dt);
  sim.setInput(input);
  let s = sim.getState();
  const count = Math.ceil(dt * 60);
  for (let i=0;i<count;i++) {
    sim.step(dt/count);
    s = sim.getState();
    lesson.step(s,dt/count);
  }
  renderer.setScenarioObjects(lesson.objects());
  renderer.render(s,dt,{scenarioId:lesson.lesson.id, showStallOverlay:true});
  audio.update(s);
  if (now-lastDisplay >= 80) { drawReadouts(s,input); lastDisplay=now; }
  frame=requestAnimationFrame(tick);
}
function syncLoop() {
  audio.setActive(active && !document.hidden).catch(() => {});
  cancelAnimationFrame(frame);
  previousTime=null; held.clear();
  if (!active || document.hidden) return;
  if (!renderer) {
    renderer=new VTailRenderer(elements.simGlCanvas,elements.simHudCanvas);
    show('simGpu', renderer.glAvailable ? renderer.gpuName : 'WebGL2 kullanılamıyor');
    renderer.setAircraftGeometry(sim.getAircraftParams());
    renderer.setCameraMode(camera);
  }
  renderer.resize();
  frame=requestAnimationFrame(tick);
}
new ResizeObserver(() => { if (active) renderer?.resize(); }).observe(stage);
document.addEventListener('visibilitychange',syncLoop);
resetFlight();
window.__supernovaSim = {
  onTelemetry(d) {
    // Polling /data can succeed while the serial reader repeats its last sample.
    if (d?.connected && (!packet?.connected || d.seq !== packet.seq)) lastPacketAt = performance.now();
    packet = d && typeof d === 'object' ? d : null;
  },
  onTabActive(value) { active=!!value; syncLoop(); },
};
window.__supernovaSim.onTabActive(!root.classList.contains('hidden'));
if (location.hash === '#sim') document.querySelector('button[data-tab="sim"]')?.click();
