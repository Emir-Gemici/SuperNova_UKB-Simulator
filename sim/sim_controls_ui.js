import {
  GAMEPAD_AXIS_LABELS,
  GAMEPAD_BUTTON_LABELS,
  USB_RC_AXIS_LABELS,
  USB_RC_BUTTON_LABELS,
  USB_RC_PRESETS,
  applyAxisCalibration,
  cloneDefaultControls,
  formatKeyCode,
  measureUsbRcAxis,
  normalizeSimControls,
  saveSimControls,
  usbRcStickAxis,
} from './sim_controls.js';

const KB_FIELDS = [
  ['rollLeft', 'Sola Yatış'],
  ['rollRight', 'Sağa Yatış'],
  ['pitchUp', 'Burun Yukarı'],
  ['pitchUpAlt', 'Burun Yukarı (Alt)'],
  ['pitchDown', 'Burun Aşağı'],
  ['pitchDownAlt', 'Burun Aşağı (Alt)'],
  ['yawLeft', 'Sola Dümen'],
  ['yawRight', 'Sağa Dümen'],
  ['throttleUp', 'Gaz Artır'],
  ['throttleUpAlt', 'Gaz Artır (Alt)'],
  ['throttleDown', 'Gaz Azalt'],
  ['throttleDownAlt', 'Gaz Azalt (Alt)'],
  ['brake', 'Tekerlek Freni'],
  ['armToggle', 'Motor Kilidi Aç/Kapat'],
  ['resetFlight', 'Yeniden Başlat'],
  ['camLos', 'Kamera 1 (LOS)'],
  ['camChase', 'Kamera 2 (Takip)'],
  ['camFpv', 'Kamera 3 (Kokpit)'],
  ['camHangar', 'Kamera 4 (Hangar)'],
  ['flapUp', 'Flap Aç (+Kademe)'],
  ['flapDown', 'Flap Kapa (-Kademe)'],
];

const RC_CHANNEL_OPTS = Array.from({ length: 8 }, (_, i) => `<option value="${i}">Kanal ${i + 1} (CH${i + 1})</option>`).join('');
const GP_AXIS_OPTS = Object.entries(GAMEPAD_AXIS_LABELS).map(([k, lbl]) => `<option value="${k}">${lbl}</option>`).join('');
const GP_BTN_OPTS = Object.entries(GAMEPAD_BUTTON_LABELS).map(([k, lbl]) => `<option value="${k}">${lbl}</option>`).join('');
const GP_THR_OPTS = [
  ['button:7', 'R2 / RT (Sağ Tetik)'],
  ['button:6', 'L2 / LT (Sol Tetik)'],
  ['axis:2', 'Eksen 2 — USB RC Gaz (CH3 / Z)'],
  ['axis:1', 'Eksen 1 (Sol Dikey / CH2)'],
  ['axis:3', 'Eksen 3 (Sağ Dikey / CH4)'],
  ['axis:0', 'Eksen 0 (CH1)'],
  ['axis:4', 'Eksen 4 (AUX1 / CH5)'],
  ['axis:5', 'Eksen 5 (AUX2 / CH6)'],
  ['button:5', 'R1 / RB'],
  ['button:4', 'L1 / LB'],
].map(([v, lbl]) => `<option value="${v}">${lbl}</option>`).join('');
const GP_BRK_OPTS = [
  ['button:-1', 'Atanmamış'],
  ['button:6', 'L2 / LT (Sol Tetik)'],
  ['button:7', 'R2 / RT (Sağ Tetik)'],
  ['axis:4', 'Eksen 4 (AUX1 / CH5)'],
  ['axis:5', 'Eksen 5 (AUX2 / CH6)'],
  ['axis:1', 'Eksen 1'],
  ['axis:3', 'Eksen 3'],
  ['button:4', 'L1 / LB'],
  ['button:5', 'R1 / RB'],
].map(([v, lbl]) => `<option value="${v}">${lbl}</option>`).join('');
const GP_SWITCH_OPTS = [
  ...Object.entries(GAMEPAD_BUTTON_LABELS).map(([k, lbl]) => [`button:${k}`, lbl]),
  ['axis:4', 'Eksen 4 (AUX1 Anahtar)'],
  ['axis:5', 'Eksen 5 (AUX2 Anahtar)'],
  ['axis:6', 'Eksen 6 (AUX3 Anahtar)'],
  ['axis:7', 'Eksen 7 (AUX4 Anahtar)'],
].map(([v, lbl]) => `<option value="${v}">${lbl}</option>`).join('');

// Pure RC-transmitter option lists (ZERO PlayStation/Xbox labels)
const USB_RC_AXIS_OPTS = Object.entries(USB_RC_AXIS_LABELS)
  .map(([k, lbl]) => `<option value="${k}">${lbl}</option>`).join('');
const USB_RC_BTN_OPTS = Object.entries(USB_RC_BUTTON_LABELS)
  .map(([k, lbl]) => `<option value="${k}">${lbl}</option>`).join('');
const USB_RC_SWITCH_OPTS = [
  ['button:-1', 'Atanmamış (Yalnızca Ekran / Klavye)'],
  ['axis:4', 'CH5 (Eksen 4 · AUX1)'],
  ['axis:5', 'CH6 (Eksen 5 · AUX2)'],
  ['axis:6', 'CH7 (Eksen 6 · AUX3)'],
  ['axis:7', 'CH8 (Eksen 7 · AUX4)'],
  ['axis:0', 'CH1 (Eksen 0)'],
  ['axis:1', 'CH2 (Eksen 1)'],
  ['axis:2', 'CH3 (Eksen 2)'],
  ['axis:3', 'CH4 (Eksen 3)'],
  ...Array.from({ length: 8 }, (_, i) => [`button:${i}`, `HID Anahtar ${i + 1} (SW${i + 1})`]),
].map(([v, lbl]) => `<option value="${v}">${lbl}</option>`).join('');
const USB_RC_BRK_OPTS = [
  ['button:-1', 'Atanmamış'],
  ['axis:5', 'CH6 (Eksen 5 · AUX2)'],
  ['axis:6', 'CH7 (Eksen 6 · AUX3)'],
  ['axis:7', 'CH8 (Eksen 7 · AUX4)'],
  ['axis:4', 'CH5 (Eksen 4 · AUX1)'],
  ...Array.from({ length: 8 }, (_, i) => [`button:${i}`, `HID Anahtar ${i + 1} (SW${i + 1})`]),
].map(([v, lbl]) => `<option value="${v}">${lbl}</option>`).join('');

const DETECT_LABELS = {
  roll: 'Yatış (Roll)',
  pitch: 'Yunuslama (Pitch)',
  throttle: 'Gaz (Throttle)',
  yaw: 'Dümen (Yaw)',
  arm: 'Motor Kilidi (ARM)',
  mode: 'Uçuş Modu',
  modeAlt: 'Uçuş Modu 3. Konum (2. Anahtar)',
  brake: 'Fren',
  camera: 'Kamera Değiştir',
  reset: 'Yeniden Başlat',
};
const MODE_POS_LABELS = ['PASS_THROUGH', 'RATE', 'SELF_LEVELLED'];

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function mountSimControlsPanel(container, initialCfg, onChange, options = {}) {
  const simOnly = Boolean(options?.simOnly);
  let cfg = normalizeSimControls(initialCfg);
  let activeSubTab = 'kb';
  let capturingKeyField = null;
  let gpSpanActive = false;
  let gpSpanMin = Array(8).fill(1);
  let gpSpanMax = Array(8).fill(-1);
  let gpMeterCount = 4;
  let usbRcSpanActive = false;
  let usbRcSpanMin = Array(8).fill(1);
  let usbRcSpanMax = Array(8).fill(-1);
  let usbRcSpanStart = null;
  let usbRcMeterCount = 5;
  let usbRcSwitchCount = 0;
  let detectState = null;
  let rcSpanActive = false;
  let rcSpanMin = Array(8).fill(1024);
  let rcSpanMax = Array(8).fill(-1024);

  const commit = (msg = '') => {
    cfg = saveSimControls(typeof localStorage !== 'undefined' ? localStorage : null, cfg);
    onChange(cfg);
    if (msg) {
      const n = container.querySelector('#simCtrlNotice');
      if (n) n.textContent = msg;
    }
  };

  const panelNote = simOnly
    ? 'Bu ayarlar yalnızca aygıtsız 3D sivil pilotaj simülasyonu içindir (klavye tuşları ve oyun kolu). Gerçek UKB donanımına ve seri porta erişilmez.'
    : 'Bu ayarlar yalnızca 3D simülatör eğitimi içindir (klavye tuşları, PS5 DualSense / Xbox ve simülasyon kanal eşlemesi). Gerçek uçuş ESP32 UKB ayarları için <strong>Modlar &amp; Kumanda</strong> sekmesini kullanın.';

  container.innerHTML = `
    <summary>Kontrol ayarları, tuş atamaları ve kalibrasyon (Eğitim / Simülasyon)</summary>
    <p class="sim-note">${panelNote}</p>
    <div class="sim-ctrl-tabs" role="tablist">
      <button type="button" data-ctrltab="kb" aria-pressed="true">Klavye Atamaları</button>
      <button type="button" data-ctrltab="usb_rc" aria-pressed="false">USB RC Kumanda (AT9S Pro)</button>
      <button type="button" data-ctrltab="gp" aria-pressed="false">Oyun Kolu (PS5 / Xbox)</button>
      <button type="button" data-ctrltab="rc" aria-pressed="false"${simOnly ? ' hidden' : ''}>RC Kanal Eşleme (COM7)</button>
    </div>
    <p id="simCtrlNotice" class="sim-status" role="status"></p>

    <div data-ctrlpane="kb">
      <div class="sim-ctrl-grid" id="simKbGrid"></div>
      <div class="sim-row">
        <label><span>Klavye çubuk duyarlılığı (<output id="simKbRateOut"></output>%)</span><input id="simKbRate" type="range" min="20" max="100" step="5"></label>
        <label><span>Gaz artış hızı (<output id="simKbThrOut"></output> %/sn)</span><input id="simKbThrRate" type="range" min="30" max="180" step="5"></label>
        <button type="button" id="simKbDefaults">Varsayılan Tuşlar</button>
      </div>
    </div>

    <div data-ctrlpane="usb_rc" hidden>
      <p class="sim-note">Doğrudan USB ile bağlı RC kumandalar (RadioLink AT9S Pro, FlySky, EdgeTX/OpenTX HID) için bağımsız kanal eşleme, yön çevirme, uç-değer kalibrasyonu ve tek tıkla kanal/anahtar algılama. 3 konumlu mod anahtarınız tek analog kanalda (CH5/CH6) veya iki HID anahtarında (SW1 + SW2) çalışabilir.</p>
      <div class="sim-ctrl-grid">
        <div class="sim-ctrl-row"><label style="flex:1">Yatış (Roll)<select id="simUsbRcRollAxis">${USB_RC_AXIS_OPTS}</select></label><button type="button" data-detect="usb_rc:roll">Algıla</button></div>
        <label class="sim-check"><input type="checkbox" id="simUsbRcRollInv">Yatış Yönünü Çevir</label>
        <div class="sim-ctrl-row"><label style="flex:1">Yunuslama (Pitch)<select id="simUsbRcPitchAxis">${USB_RC_AXIS_OPTS}</select></label><button type="button" data-detect="usb_rc:pitch">Algıla</button></div>
        <label class="sim-check"><input type="checkbox" id="simUsbRcPitchInv">Yunuslama Yönünü Çevir</label>
        <div class="sim-ctrl-row"><label style="flex:1">Gaz (Throttle)<select id="simUsbRcThrAxis">${USB_RC_AXIS_OPTS}</select></label><button type="button" data-detect="usb_rc:throttle">Algıla</button></div>
        <label class="sim-check"><input type="checkbox" id="simUsbRcThrInv">Gaz Yönünü Çevir</label>
        <div class="sim-ctrl-row"><label style="flex:1">Dümen (Yaw)<select id="simUsbRcYawAxis">${USB_RC_AXIS_OPTS}</select></label><button type="button" data-detect="usb_rc:yaw">Algıla</button></div>
        <label class="sim-check"><input type="checkbox" id="simUsbRcYawInv">Dümen Yönünü Çevir</label>
        <div class="sim-ctrl-row"><label style="flex:1">Motor Kilidi (ARM · CH5)<select id="simUsbRcArmSrc">${USB_RC_SWITCH_OPTS}</select></label><button type="button" data-detect="usb_rc:arm">Algıla</button></div>
        <label class="sim-check"><input type="checkbox" id="simUsbRcArmInv">ARM Anahtarını Çevir</label>
        <div class="sim-ctrl-row"><label style="flex:1">Uçuş Modu Anahtarı<select id="simUsbRcModeSrc">${USB_RC_SWITCH_OPTS}</select></label><button type="button" data-detect="usb_rc:mode">Algıla</button></div>
        <label class="sim-check"><input type="checkbox" id="simUsbRcModeInv">Mod Anahtarını Çevir</label>
        <div class="sim-ctrl-row"><label style="flex:1">Mod 3. Konum (2. Anahtar · Opsiyonel)<select id="simUsbRcModeAltBtn">${USB_RC_BTN_OPTS}</select></label><button type="button" data-detect="usb_rc:modeAlt">Algıla</button></div>
        <div class="sim-ctrl-row"><label style="flex:1">Fren Kanalı / Anahtarı<select id="simUsbRcBrkSrc">${USB_RC_BRK_OPTS}</select></label><button type="button" data-detect="usb_rc:brake">Algıla</button></div>
        <div class="sim-ctrl-row"><label style="flex:1">Kamera Anahtarı (İsteğe Bağlı)<select id="simUsbRcCamBtn">${USB_RC_BTN_OPTS}</select></label><button type="button" data-detect="usb_rc:camera">Algıla</button></div>
        <div class="sim-ctrl-row"><label style="flex:1">Yeniden Başlat Anahtarı (İsteğe Bağlı)<select id="simUsbRcResetBtn">${USB_RC_BTN_OPTS}</select></label><button type="button" data-detect="usb_rc:reset">Algıla</button></div>
      </div>
      <div class="sim-row">
        <label><span>Ölü Bölge (<output id="simUsbRcDzOut"></output>%)</span><input id="simUsbRcDz" type="range" min="0" max="30" step="1"></label>
        <label><span>Merkez hassasiyeti (<output id="simUsbRcExpoOut"></output>%)</span><input id="simUsbRcExpo" type="range" min="20" max="150" step="1" aria-describedby="simUsbRcCurveHelp"></label>
      </div>
      <p id="simUsbRcCurveHelp" class="sim-note sim-micro-note">%100 doğrusal tepkidir. Küçük hareketleri yumuşatmak için sola, güçlendirmek için sağa kaydırın. Yatış, burun ve dümen her iki uçta tam komuta ulaşır.</p>
      <p id="simUsbRcLive" class="sim-note sim-micro-note">Bağlı USB RC kumanda bekleniyor (AT9S Pro / USB HID çubuklarını oynatın).</p>
      <output id="simUsbRcCommands" class="sim-note sim-micro-note"></output>
      <div class="sim-ctrl-grid" id="simUsbRcMeters"></div>
      <div class="sim-row" id="simUsbRcSwitches" style="flex-wrap:wrap;gap:6px"></div>
      <div class="sim-row">
        <button type="button" id="simUsbRcCenter">Merkez Noktayı Al</button>
        <button type="button" id="simUsbRcSpan">Sınır Ölçümü Başlat</button>
        <button type="button" id="simUsbRcAetr">AT9S Pro / AETR (CH5 ARM)</button>
        <button type="button" id="simUsbRcTaer">TAER (CH5 ARM)</button>
        <button type="button" id="simUsbRcDefaults">Varsayılan</button>
      </div>
      <p class="sim-note sim-micro-note">Sınır ölçümünü yatış, burun ve dümen merkezdeyken başlatın. Ölçmek istediğiniz çubukları iki uca götürüp ölçümü bitirin.</p>
    </div>

    <div data-ctrlpane="gp" hidden>
      <div class="sim-ctrl-grid">
        <div class="sim-ctrl-row"><label style="flex:1">Yatış (Roll) Ekseni<select id="simGpRollAxis">${GP_AXIS_OPTS}</select></label><button type="button" data-detect="gp:roll">Algıla</button></div>
        <label class="sim-check"><input type="checkbox" id="simGpRollInv">Yatış Yönünü Çevir</label>
        <div class="sim-ctrl-row"><label style="flex:1">Yunuslama (Pitch) Ekseni<select id="simGpPitchAxis">${GP_AXIS_OPTS}</select></label><button type="button" data-detect="gp:pitch">Algıla</button></div>
        <label class="sim-check"><input type="checkbox" id="simGpPitchInv">Yunuslama Yönünü Çevir</label>
        <div class="sim-ctrl-row"><label style="flex:1">Dümen (Yaw) Ekseni<select id="simGpYawAxis">${GP_AXIS_OPTS}</select></label><button type="button" data-detect="gp:yaw">Algıla</button></div>
        <label class="sim-check"><input type="checkbox" id="simGpYawInv">Dümen Yönünü Çevir</label>
        <div class="sim-ctrl-row"><label style="flex:1">Gaz Kaynağı<select id="simGpThrSrc">${GP_THR_OPTS}</select></label><button type="button" data-detect="gp:throttle">Algıla</button></div>
        <label class="sim-check"><input type="checkbox" id="simGpThrInv">Gaz Yönünü Çevir</label>
        <div class="sim-ctrl-row"><label style="flex:1">Fren Kaynağı<select id="simGpBrkSrc">${GP_BRK_OPTS}</select></label><button type="button" data-detect="gp:brake">Algıla</button></div>
        <div class="sim-ctrl-row"><label style="flex:1">Motor Kilidi (ARM)<select id="simGpArmBtn">${GP_SWITCH_OPTS}</select></label><button type="button" data-detect="gp:arm">Algıla</button></div>
        <div class="sim-ctrl-row"><label style="flex:1">Uçuş Modu Değiştir<select id="simGpModeBtn">${GP_SWITCH_OPTS}</select></label><button type="button" data-detect="gp:mode">Algıla</button></div>
        <div class="sim-ctrl-row"><label style="flex:1">Kamera Değiştir<select id="simGpCamBtn">${GP_BTN_OPTS}</select></label><button type="button" data-detect="gp:camera">Algıla</button></div>
        <div class="sim-ctrl-row"><label style="flex:1">Yeniden Başlat Tuşu<select id="simGpResetBtn">${GP_BTN_OPTS}</select></label><button type="button" data-detect="gp:reset">Algıla</button></div>
      </div>
      <div class="sim-row">
        <label><span>Ölü Bölge (<output id="simGpDzOut"></output>%)</span><input id="simGpDz" type="range" min="0" max="30" step="1"></label>
        <label><span>Üstel Yumuşatma / Expo (<output id="simGpExpoOut"></output>%)</span><input id="simGpExpo" type="range" min="0" max="75" step="5"></label>
      </div>
      <p id="simGpBtnLive" class="sim-note sim-micro-note">Bağlı oyun kolu (PS5 DualSense / Xbox) bekleniyor (çubukları oynatın).</p>
      <div class="sim-ctrl-grid" id="simGpMeters"></div>
      <div class="sim-row">
        <button type="button" id="simGpCenter">Merkez Noktayı Al</button>
        <button type="button" id="simGpSpan">Sınır Ölçümü Başlat</button>
        <button type="button" id="simGpDefaults">Varsayılan Kol (DualSense/Xbox)</button>
      </div>
    </div>

    <div data-ctrlpane="rc" hidden>
      <div class="sim-ctrl-grid">
        <div class="sim-ctrl-row"><label style="flex:1">Yatış (Roll) Kanalı<select id="simRcRollCh">${RC_CHANNEL_OPTS}</select></label><button type="button" data-detect="rc:roll">Algıla</button></div>
        <label class="sim-check"><input type="checkbox" id="simRcRollInv">Roll Kanalını Çevir</label>
        <div class="sim-ctrl-row"><label style="flex:1">Yunuslama (Pitch) Kanalı<select id="simRcPitchCh">${RC_CHANNEL_OPTS}</select></label><button type="button" data-detect="rc:pitch">Algıla</button></div>
        <label class="sim-check"><input type="checkbox" id="simRcPitchInv">Pitch Kanalını Çevir</label>
        <div class="sim-ctrl-row"><label style="flex:1">Gaz (Throttle) Kanalı<select id="simRcThrCh">${RC_CHANNEL_OPTS}</select></label><button type="button" data-detect="rc:throttle">Algıla</button></div>
        <label class="sim-check"><input type="checkbox" id="simRcThrInv">Gaz Kanalını Çevir</label>
        <div class="sim-ctrl-row"><label style="flex:1">Dümen (Yaw) Kanalı<select id="simRcYawCh">${RC_CHANNEL_OPTS}</select></label><button type="button" data-detect="rc:yaw">Algıla</button></div>
        <label class="sim-check"><input type="checkbox" id="simRcYawInv">Yaw Kanalını Çevir</label>
        <div class="sim-ctrl-row"><label style="flex:1">Uçuş Modu Seçim Kanalı<select id="simRcModeCh">${RC_CHANNEL_OPTS}</select></label><button type="button" data-detect="rc:mode">Algıla</button></div>
        <div class="sim-ctrl-row"><label style="flex:1">Motor Kilidi Anahtar Kanalı<select id="simRcArmCh">${RC_CHANNEL_OPTS}</select></label><button type="button" data-detect="rc:arm">Algıla</button></div>
      </div>
      <div class="sim-row">
        <label><span>Sim Ek Ölü Bölge (<output id="simRcDzOut"></output>)</span><input id="simRcDz" type="range" min="0" max="60" step="2"></label>
        <label><span>Sim Expo (<output id="simRcExpoOut"></output>%)</span><input id="simRcExpo" type="range" min="0" max="75" step="5"></label>
      </div>
      <div class="sim-ctrl-grid" id="simRcMeters"></div>
      <div class="sim-row">
        <button type="button" id="simRcCenter">Merkez Noktayı Al</button>
        <button type="button" id="simRcSpan">Sınır Ölçümü Başlat</button>
        <button type="button" id="simRcDefaults">Varsayılan Eşleme</button>
      </div>
    </div>
  `;

  const q = sel => container.querySelector(sel);

  function renderKb() {
    const grid = q('#simKbGrid');
    const frag = document.createDocumentFragment();
    for (const [key, label] of KB_FIELDS) {
      const cap = capturingKeyField === key;
      const txt = cap ? 'Tuşa Bas...' : formatKeyCode(cfg.keyboard[key]);
      const row = document.createElement('div');
      row.className = 'sim-ctrl-row';
      const span = document.createElement('span');
      span.textContent = label;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = cap ? 'sim-key-btn capturing' : 'sim-key-btn';
      btn.dataset.keyfield = key;
      btn.textContent = txt;
      btn.onclick = () => {
        capturingKeyField = key;
        q('#simCtrlNotice').textContent = 'Yeni tuşa basın (iptal için Esc).';
        renderKb();
      };
      row.append(span, btn);
      frag.append(row);
    }
    grid.replaceChildren(frag);
    const r = Math.round(cfg.keyboard.rateScale * 100);
    q('#simKbRate').value = r;
    q('#simKbRateOut').textContent = String(r);
    const tr = Math.round(cfg.keyboard.throttleRatePctS);
    q('#simKbThrRate').value = tr;
    q('#simKbThrOut').textContent = String(tr);
  }

  function renderGp() {
    const gp = cfg.gamepad;
    q('#simGpRollAxis').value = String(gp.rollAxis);
    q('#simGpRollInv').checked = gp.rollInvert;
    q('#simGpPitchAxis').value = String(gp.pitchAxis);
    q('#simGpPitchInv').checked = gp.pitchInvert;
    q('#simGpYawAxis').value = String(gp.yawAxis);
    q('#simGpYawInv').checked = gp.yawInvert;
    q('#simGpThrSrc').value = `${gp.throttleType}:${gp.throttleIndex}`;
    q('#simGpThrInv').checked = gp.throttleInvert;
    q('#simGpBrkSrc').value = `${gp.brakeType}:${gp.brakeIndex}`;
    q('#simGpArmBtn').value = gp.armType === 'axis' && gp.armAxis >= 0 ? `axis:${gp.armAxis}` : `button:${gp.armButton}`;
    q('#simGpModeBtn').value = gp.modeType === 'axis' && gp.modeAxis >= 0 ? `axis:${gp.modeAxis}` : `button:${gp.modeCycleButton}`;
    q('#simGpCamBtn').value = String(gp.cameraCycleButton);
    q('#simGpResetBtn').value = String(gp.resetButton);
    const dz = Math.round(gp.deadzone * 100);
    q('#simGpDz').value = dz;
    q('#simGpDzOut').textContent = String(dz);
    const expo = Math.round(gp.expo * 100);
    q('#simGpExpo').value = expo;
    q('#simGpExpoOut').textContent = String(expo);
    const meterIdxs = Array.from({ length: gpMeterCount }, (_, i) => i);
    q('#simGpMeters').innerHTML = meterIdxs.map(i => `
      <div class="sim-ctrl-row" style="display:block">
        <div style="display:flex;justify-content:space-between"><span>Eksen ${i}</span><output id="simGpAxVal${i}">0.00</output></div>
        <div class="sim-meter-track"><div class="sim-meter-fill" id="simGpAxBar${i}"></div></div>
        <small style="color:#93a4b8">Min ${gp.cal[i].min.toFixed(2)} · Mrk ${gp.cal[i].center.toFixed(2)} · Max ${gp.cal[i].max.toFixed(2)}</small>
      </div>
    `).join('');
  }

  function rcChRoleTag(rc, idx) {
    const roles = [];
    if (rc.rollCh === idx) roles.push('Roll');
    if (rc.pitchCh === idx) roles.push('Pitch');
    if (rc.throttleCh === idx) roles.push('Gaz');
    if (rc.yawCh === idx) roles.push('Yaw');
    if (rc.modeCh === idx) roles.push('Mod');
    if (rc.armCh === idx) roles.push('ARM');
    return roles.length ? ` · ${roles.join('/')}` : '';
  }

  function renderRc() {
    const rc = cfg.rc;
    q('#simRcRollCh').value = String(rc.rollCh);
    q('#simRcRollInv').checked = rc.rollInvert;
    q('#simRcPitchCh').value = String(rc.pitchCh);
    q('#simRcPitchInv').checked = rc.pitchInvert;
    q('#simRcThrCh').value = String(rc.throttleCh);
    q('#simRcThrInv').checked = rc.throttleInvert;
    q('#simRcYawCh').value = String(rc.yawCh);
    q('#simRcYawInv').checked = rc.yawInvert;
    q('#simRcModeCh').value = String(rc.modeCh);
    q('#simRcArmCh').value = String(rc.armCh);
    q('#simRcDz').value = rc.deadbandNorm;
    q('#simRcDzOut').textContent = String(rc.deadbandNorm);
    const expo = Math.round(rc.expo * 100);
    q('#simRcExpo').value = expo;
    q('#simRcExpoOut').textContent = String(expo);
    q('#simRcMeters').innerHTML = [0, 1, 2, 3, 4, 5, 6, 7].map(i => `
      <div class="sim-ctrl-row" style="display:block">
        <div style="display:flex;justify-content:space-between"><span>CH${i + 1}${rcChRoleTag(rc, i)}</span><output id="simRcChVal${i}">0</output></div>
        <div class="sim-meter-track"><div class="sim-meter-fill" id="simRcChBar${i}"></div></div>
        <small style="color:#93a4b8">[${Math.round(rc.cal[i].min)} .. ${Math.round(rc.cal[i].center)} .. ${Math.round(rc.cal[i].max)}]</small>
      </div>
    `).join('');
    syncDetectButtons();
  }

  function usbRcAxisRoleTag(u, idx) {
    const roles = [];
    if (u.rollAxis === idx) roles.push('Roll');
    if (u.pitchAxis === idx) roles.push('Pitch');
    if (u.throttleAxis === idx) roles.push('Gaz');
    if (u.yawAxis === idx) roles.push('Yaw');
    if (u.armType === 'axis' && u.armAxis === idx) roles.push('ARM');
    if (u.modeType === 'axis' && u.modeAxis === idx) roles.push('Mod');
    if (u.brakeType === 'axis' && u.brakeIndex === idx) roles.push('Fren');
    return roles.length ? ` · ${roles.join('/')}` : '';
  }

  function syncDetectButtons() {
    const curKey = detectState ? `${detectState.tab}:${detectState.field}` : '';
    for (const btn of container.querySelectorAll('[data-detect]')) {
      const active = curKey === btn.dataset.detect;
      btn.textContent = active ? 'Oynatın...' : 'Algıla';
      btn.classList.toggle('capturing', active);
    }
  }

  function renderUsbRc() {
    const u = cfg.usbRc;
    q('#simUsbRcRollAxis').value = String(u.rollAxis);
    q('#simUsbRcRollInv').checked = u.rollInvert;
    q('#simUsbRcPitchAxis').value = String(u.pitchAxis);
    q('#simUsbRcPitchInv').checked = u.pitchInvert;
    q('#simUsbRcThrAxis').value = String(u.throttleAxis);
    q('#simUsbRcThrInv').checked = u.throttleInvert;
    q('#simUsbRcYawAxis').value = String(u.yawAxis);
    q('#simUsbRcYawInv').checked = u.yawInvert;
    q('#simUsbRcBrkSrc').value = `${u.brakeType}:${u.brakeIndex}`;
    q('#simUsbRcArmSrc').value = u.armType === 'axis' && u.armAxis >= 0 ? `axis:${u.armAxis}` : `button:${u.armButton}`;
    q('#simUsbRcArmInv').checked = u.armInvert;
    q('#simUsbRcModeSrc').value = u.modeType === 'axis' && u.modeAxis >= 0 ? `axis:${u.modeAxis}` : `button:${u.modeCycleButton}`;
    q('#simUsbRcModeInv').checked = u.modeInvert;
    q('#simUsbRcModeAltBtn').value = String(u.modeAltButton);
    q('#simUsbRcCamBtn').value = String(u.cameraCycleButton);
    q('#simUsbRcResetBtn').value = String(u.resetButton);
    const dz = Math.round(u.deadzone * 100);
    q('#simUsbRcDz').value = dz;
    q('#simUsbRcDzOut').textContent = String(dz);
    const sensitivity = Math.round((1 - u.expo) * 100);
    q('#simUsbRcExpo').value = sensitivity;
    q('#simUsbRcExpoOut').textContent = String(sensitivity);
    const meterIdxs = Array.from({ length: usbRcMeterCount }, (_, i) => i);
    q('#simUsbRcMeters').innerHTML = meterIdxs.map(i => `
      <div class="sim-ctrl-row" style="display:block">
        <div style="display:flex;justify-content:space-between"><span>CH${i + 1} (Eksen ${i})${usbRcAxisRoleTag(u, i)}</span><output id="simUsbRcAxVal${i}">1500 µs (0.00)</output></div>
        <div class="sim-meter-track"><div class="sim-meter-fill" id="simUsbRcAxBar${i}"></div></div>
        <small style="color:#93a4b8">Min ${u.cal[i].min.toFixed(2)} · Mrk ${u.cal[i].center.toFixed(2)} · Max ${u.cal[i].max.toFixed(2)}</small>
      </div>
    `).join('');
    const swHost = q('#simUsbRcSwitches');
    if (swHost) {
      swHost.innerHTML = usbRcSwitchCount > 0
        ? Array.from({ length: Math.min(8, usbRcSwitchCount) }, (_, i) =>
            `<span id="simUsbRcSw${i}" class="sim-pill" style="font-size:11px;padding:2px 8px;border:1px solid #334155;border-radius:10px">SW${i + 1}: KAPALI</span>`
          ).join('')
        : '';
    }
    syncDetectButtons();
  }

  function setActiveSubTab(tabId) {
    if (!tabId) return;
    const btn = container.querySelector(`[data-ctrltab="${tabId}"]`);
    if (!btn || btn.hidden) return;
    if (detectState && detectState.tab !== tabId) {
      detectState = null;
      syncDetectButtons();
    }
    activeSubTab = tabId;
    for (const b of container.querySelectorAll('[data-ctrltab]')) {
      b.setAttribute('aria-pressed', String(b.dataset.ctrltab === activeSubTab));
    }
    for (const pane of container.querySelectorAll('[data-ctrlpane]')) {
      pane.hidden = pane.dataset.ctrlpane !== activeSubTab;
    }
  }

  function renderAll() {
    renderKb();
    renderUsbRc();
    renderGp();
    renderRc();
  }

  for (const btn of container.querySelectorAll('[data-ctrltab]')) {
    btn.onclick = () => setActiveSubTab(btn.dataset.ctrltab);
  }

  q('#simKbRate').oninput = e => {
    cfg.keyboard.rateScale = +e.target.value / 100;
    q('#simKbRateOut').textContent = e.target.value;
    commit();
  };
  q('#simKbThrRate').oninput = e => {
    cfg.keyboard.throttleRatePctS = +e.target.value;
    q('#simKbThrOut').textContent = e.target.value;
    commit();
  };
  q('#simKbDefaults').onclick = () => {
    cfg.keyboard = cloneDefaultControls().keyboard;
    capturingKeyField = null;
    commit('Klavye tuşları varsayılana döndürüldü.');
    renderKb();
  };

  const bindGpSelect = (sel, prop) => {
    q(sel).onchange = e => { cfg.gamepad[prop] = +e.target.value; commit('Oyun kolu ataması kaydedildi.'); };
  };
  const bindGpCheck = (sel, prop) => {
    q(sel).onchange = e => { cfg.gamepad[prop] = e.target.checked; commit('Oyun kolu yönü güncellendi.'); };
  };
  bindGpSelect('#simGpRollAxis', 'rollAxis');
  bindGpCheck('#simGpRollInv', 'rollInvert');
  bindGpSelect('#simGpPitchAxis', 'pitchAxis');
  bindGpCheck('#simGpPitchInv', 'pitchInvert');
  bindGpSelect('#simGpYawAxis', 'yawAxis');
  bindGpCheck('#simGpYawInv', 'yawInvert');
  q('#simGpThrSrc').onchange = e => {
    const [t, idx] = e.target.value.split(':');
    cfg.gamepad.throttleType = t;
    cfg.gamepad.throttleIndex = +idx;
    commit('Gaz kaynağı güncellendi.');
  };
  bindGpCheck('#simGpThrInv', 'throttleInvert');
  q('#simGpBrkSrc').onchange = e => {
    const [t, idx] = e.target.value.split(':');
    cfg.gamepad.brakeType = t;
    cfg.gamepad.brakeIndex = +idx;
    commit('Fren kaynağı güncellendi.');
  };
  q('#simGpArmBtn').onchange = e => {
    const [t, idx] = e.target.value.split(':');
    cfg.gamepad.armType = t === 'axis' ? 'axis' : 'button';
    if (cfg.gamepad.armType === 'axis') cfg.gamepad.armAxis = +idx;
    else cfg.gamepad.armButton = +idx;
    commit('Motor kilidi (ARM) ataması kaydedildi.');
  };
  q('#simGpModeBtn').onchange = e => {
    const [t, idx] = e.target.value.split(':');
    cfg.gamepad.modeType = t === 'axis' ? 'axis' : 'button';
    if (cfg.gamepad.modeType === 'axis') cfg.gamepad.modeAxis = +idx;
    else cfg.gamepad.modeCycleButton = +idx;
    commit('Uçuş modu ataması kaydedildi.');
  };
  bindGpSelect('#simGpCamBtn', 'cameraCycleButton');
  bindGpSelect('#simGpResetBtn', 'resetButton');
  q('#simGpDz').oninput = e => { cfg.gamepad.deadzone = +e.target.value / 100; q('#simGpDzOut').textContent = e.target.value; commit(); };
  q('#simGpExpo').oninput = e => { cfg.gamepad.expo = +e.target.value / 100; q('#simGpExpoOut').textContent = e.target.value; commit(); };
  q('#simGpDefaults').onclick = () => {
    cfg.gamepad = cloneDefaultControls().gamepad;
    gpSpanActive = false;
    q('#simGpSpan').textContent = 'Sınır Ölçümü Başlat';
    commit('Oyun kolu ayarları varsayılana döndürüldü.');
    renderGp();
  };

  const bindUsbRcSel = (sel, prop) => {
    q(sel).onchange = e => {
      cfg.usbRc[prop] = +e.target.value;
      if (prop === 'throttleAxis') cfg.usbRc.throttleIndex = cfg.usbRc.throttleAxis;
      commit('USB RC kanal ataması kaydedildi.');
      renderUsbRc();
    };
  };
  const bindUsbRcChk = (sel, prop) => {
    q(sel).onchange = e => { cfg.usbRc[prop] = e.target.checked; commit('USB RC kanal yönü güncellendi.'); };
  };
  bindUsbRcSel('#simUsbRcRollAxis', 'rollAxis');
  bindUsbRcChk('#simUsbRcRollInv', 'rollInvert');
  bindUsbRcSel('#simUsbRcPitchAxis', 'pitchAxis');
  bindUsbRcChk('#simUsbRcPitchInv', 'pitchInvert');
  bindUsbRcSel('#simUsbRcThrAxis', 'throttleAxis');
  bindUsbRcChk('#simUsbRcThrInv', 'throttleInvert');
  bindUsbRcSel('#simUsbRcYawAxis', 'yawAxis');
  bindUsbRcChk('#simUsbRcYawInv', 'yawInvert');
  q('#simUsbRcBrkSrc').onchange = e => {
    const [t, idx] = e.target.value.split(':');
    cfg.usbRc.brakeType = t;
    cfg.usbRc.brakeIndex = +idx;
    commit('USB RC fren kaynağı güncellendi.');
    renderUsbRc();
  };
  q('#simUsbRcArmSrc').onchange = e => {
    const [t, idx] = e.target.value.split(':');
    cfg.usbRc.armType = t === 'axis' ? 'axis' : 'button';
    if (cfg.usbRc.armType === 'axis') { cfg.usbRc.armAxis = +idx; cfg.usbRc.armButton = -1; }
    else { cfg.usbRc.armButton = +idx; cfg.usbRc.armAxis = -1; }
    commit('USB RC ARM ataması kaydedildi.');
    renderUsbRc();
  };
  bindUsbRcChk('#simUsbRcArmInv', 'armInvert');
  q('#simUsbRcModeSrc').onchange = e => {
    const [t, idx] = e.target.value.split(':');
    cfg.usbRc.modeType = t === 'axis' ? 'axis' : 'button';
    if (cfg.usbRc.modeType === 'axis') { cfg.usbRc.modeAxis = +idx; cfg.usbRc.modeCycleButton = -1; cfg.usbRc.modeAltButton = -1; }
    else { cfg.usbRc.modeCycleButton = +idx; cfg.usbRc.modeAxis = -1; }
    commit('USB RC uçuş modu ataması kaydedildi.');
    renderUsbRc();
  };
  bindUsbRcChk('#simUsbRcModeInv', 'modeInvert');
  q('#simUsbRcModeAltBtn').onchange = e => {
    cfg.usbRc.modeAltButton = +e.target.value;
    if (cfg.usbRc.modeAltButton >= 0 && cfg.usbRc.modeType === 'axis') {
      cfg.usbRc.modeType = 'button';
      cfg.usbRc.modeAxis = -1;
    }
    commit('USB RC 3. konum mod anahtarı güncellendi.');
    renderUsbRc();
  };
  bindUsbRcSel('#simUsbRcCamBtn', 'cameraCycleButton');
  bindUsbRcSel('#simUsbRcResetBtn', 'resetButton');
  for (const btn of container.querySelectorAll('[data-detect]')) {
    btn.onclick = () => {
      const [tab, field] = btn.dataset.detect.split(':');
      if (detectState && detectState.tab === tab && detectState.field === field) {
        detectState = null;
        q('#simCtrlNotice').textContent = 'Kanal / tuş algılama iptal edildi.';
        syncDetectButtons();
        return;
      }
      capturingKeyField = null;
      if (tab === 'usb_rc') {
        if (!latestUsbRcRaw?.axes?.length) {
          q('#simCtrlNotice').textContent = 'Algılamak için önce AT9S Pro / USB RC kumandanın bir çubuğunu oynatın.';
          return;
        }
        detectState = {
          tab,
          field,
          snapAxes: latestUsbRcRaw.axes.slice(0, 8),
          snapBtns: (latestUsbRcRaw.buttons || []).slice(0, 16).map(v => v > 0.5),
          snapBtnVals: (latestUsbRcRaw.buttons || []).slice(0, 16).map(v => Number(v) || 0),
          snapRc: [],
        };
        q('#simCtrlNotice').textContent = `${DETECT_LABELS[field] || field} için kumandadaki çubuğu oynatın veya anahtarı çevirin (iptal: Esc).`;
      } else if (tab === 'gp') {
        if (!latestGpRaw?.axes?.length && !(latestGpRaw?.buttons?.length)) {
          q('#simCtrlNotice').textContent = 'Algılamak için önce oyun kolunun (PS5 / Xbox) bir tuşuna basın veya çubuğu oynatın.';
          return;
        }
        detectState = {
          tab,
          field,
          snapAxes: (latestGpRaw.axes || []).slice(0, 8),
          snapBtns: (latestGpRaw.buttons || []).slice(0, 16).map(v => v > 0.5),
          snapBtnVals: (latestGpRaw.buttons || []).slice(0, 16).map(v => Number(v) || 0),
          snapRc: [],
        };
        q('#simCtrlNotice').textContent = `${DETECT_LABELS[field] || field} için oyun kolundaki çubuğu oynatın veya tuşa basın (iptal: Esc).`;
      } else if (tab === 'rc') {
        if (!latestRcRaw) {
          q('#simCtrlNotice').textContent = 'Algılamak için canlı SBUS kumanda (COM7) akışı bekleniyor.';
          return;
        }
        detectState = {
          tab,
          field,
          snapAxes: [],
          snapBtns: [],
          snapBtnVals: [],
          snapRc: latestRcRaw.slice(0, 8).map(v => Number(v) || 0),
        };
        q('#simCtrlNotice').textContent = `${DETECT_LABELS[field] || field} için kumandadaki çubuğu oynatın veya anahtarı çevirin (iptal: Esc).`;
      }
      syncDetectButtons();
    };
  }
  q('#simUsbRcDz').oninput = e => { cfg.usbRc.deadzone = +e.target.value / 100; q('#simUsbRcDzOut').textContent = e.target.value; commit(); };
  q('#simUsbRcExpo').oninput = e => { cfg.usbRc.expo = 1 - Number(e.target.value) / 100; q('#simUsbRcExpoOut').textContent = e.target.value; commit(); };
  q('#simUsbRcAetr').onclick = () => {
    cfg.usbRc = structuredClone(USB_RC_PRESETS.aetr);
    usbRcSpanActive = false;
    q('#simUsbRcSpan').textContent = 'Sınır Ölçümü Başlat';
    commit('AT9S Pro / AETR (Eksen 0 Roll, 1 Pitch, 2 Gaz, 3 Yaw) şablonu uygulandı.');
    renderUsbRc();
  };
  q('#simUsbRcTaer').onclick = () => {
    cfg.usbRc = structuredClone(USB_RC_PRESETS.taer);
    usbRcSpanActive = false;
    q('#simUsbRcSpan').textContent = 'Sınır Ölçümü Başlat';
    commit('TAER (Eksen 0 Gaz, 1 Roll, 2 Pitch, 3 Yaw) şablonu uygulandı.');
    renderUsbRc();
  };
  q('#simUsbRcDefaults').onclick = () => {
    cfg.usbRc = cloneDefaultControls().usbRc;
    usbRcSpanActive = false;
    q('#simUsbRcSpan').textContent = 'Sınır Ölçümü Başlat';
    commit('USB RC kumanda ayarları varsayılana döndürüldü.');
    renderUsbRc();
  };

  const bindRcSel = (sel, prop) => {
    q(sel).onchange = e => { cfg.rc[prop] = +e.target.value; commit('Simülasyon RC kanalı güncellendi.'); renderRc(); };
  };
  const bindRcChk = (sel, prop) => {
    q(sel).onchange = e => { cfg.rc[prop] = e.target.checked; commit('Simülasyon RC yönü güncellendi.'); };
  };
  bindRcSel('#simRcRollCh', 'rollCh');
  bindRcChk('#simRcRollInv', 'rollInvert');
  bindRcSel('#simRcPitchCh', 'pitchCh');
  bindRcChk('#simRcPitchInv', 'pitchInvert');
  bindRcSel('#simRcThrCh', 'throttleCh');
  bindRcChk('#simRcThrInv', 'throttleInvert');
  bindRcSel('#simRcYawCh', 'yawCh');
  bindRcChk('#simRcYawInv', 'yawInvert');
  bindRcSel('#simRcModeCh', 'modeCh');
  bindRcSel('#simRcArmCh', 'armCh');
  q('#simRcDz').oninput = e => { cfg.rc.deadbandNorm = +e.target.value; q('#simRcDzOut').textContent = e.target.value; commit(); };
  q('#simRcExpo').oninput = e => { cfg.rc.expo = +e.target.value / 100; q('#simRcExpoOut').textContent = e.target.value; commit(); };
  q('#simRcDefaults').onclick = () => {
    cfg.rc = cloneDefaultControls().rc;
    rcSpanActive = false;
    q('#simRcSpan').textContent = 'Sınır Ölçümü Başlat';
    commit('Simülasyon RC eşlemesi varsayılana döndürüldü.');
    renderRc();
  };

  let latestGpRaw = null;
  let latestUsbRcRaw = null;
  let latestRcRaw = null;

  q('#simUsbRcCenter').onclick = () => {
    if (!latestUsbRcRaw?.axes?.length) {
      q('#simCtrlNotice').textContent = 'Merkez almak için önce USB RC kumandanın bir çubuğunu oynatın.';
      return;
    }
    const updated = [];
    latestUsbRcRaw.axes.forEach((v, i) => {
      if (!usbRcStickAxis(cfg.usbRc, i)) return;
      const cal = cfg.usbRc.cal[i];
      const measured = measureUsbRcAxis(cal.min, v, cal.max, true);
      if (measured) {
        cfg.usbRc.cal[i] = measured;
        updated.push('CH' + (i + 1));
      }
    });
    commit(updated.length ? 'Merkez kaydedildi · ' + updated.join(', ') : 'Çubukları ortalayıp sınır ölçümünü başlatın.');
    renderUsbRc();
  };
  q('#simUsbRcSpan').onclick = () => {
    if (!usbRcSpanActive) {
      if (!latestUsbRcRaw?.axes?.length) {
        q('#simCtrlNotice').textContent = 'Ölçüm için önce USB RC kumandayı bağlayıp bir çubuğu oynatın.';
        return;
      }
      usbRcSpanActive = true;
      usbRcSpanStart = latestUsbRcRaw;
      usbRcSpanMin = Array.from({ length: 8 }, (_, i) => latestUsbRcRaw.axes[i] ?? 1);
      usbRcSpanMax = Array.from({ length: 8 }, (_, i) => latestUsbRcRaw.axes[i] ?? -1);
      q('#simUsbRcSpan').textContent = 'Sınır Ölçümü Bitir';
      q('#simCtrlNotice').textContent = 'AT9S Pro / USB RC çubuklarını ve 3 konumlu anahtarları tüm uçlara hareket ettirip tekrar tıklayın.';
    } else {
      usbRcSpanActive = false;
      const n = usbRcSpanStart.axes.length;
      const updated = [], incomplete = [];
      for (let i = 0; i < n; i++) {
        const measured = measureUsbRcAxis(usbRcSpanMin[i], usbRcSpanStart.axes[i], usbRcSpanMax[i], usbRcStickAxis(cfg.usbRc, i));
        if (measured) {
          cfg.usbRc.cal[i] = measured;
          updated.push('CH' + (i + 1));
        } else if (usbRcStickAxis(cfg.usbRc, i)) {
          incomplete.push('CH' + (i + 1));
        }
      }
      q('#simUsbRcSpan').textContent = 'Sınır Ölçümü Başlat';
      const saved = updated.length ? 'Kaydedilen kanallar · ' + updated.join(', ') : 'Ölçüm yetersiz.';
      commit(saved + (incomplete.length ? ' İki yönü de ölçülmeyen çubuklar önceki ayarda · ' + incomplete.join(', ') : ''));
      renderUsbRc();
    }
  };

  q('#simGpCenter').onclick = () => {
    if (!latestGpRaw?.axes?.length) {
      q('#simCtrlNotice').textContent = 'Merkez almak için önce oyun kolunun bir çubuğunu oynatın.';
      return;
    }
    const stickAxes = new Set([cfg.gamepad.rollAxis, cfg.gamepad.pitchAxis, cfg.gamepad.yawAxis]);
    latestGpRaw.axes.forEach((v, i) => {
      if (i < 8 && Number.isFinite(v) && stickAxes.has(i)) cfg.gamepad.cal[i].center = clamp(v, -0.5, 0.5);
    });
    commit('Oyun kolu merkez noktaları kaydedildi.');
    renderGp();
  };
  q('#simGpSpan').onclick = () => {
    if (!gpSpanActive) {
      if (!latestGpRaw?.axes?.length) {
        q('#simCtrlNotice').textContent = 'Ölçüm için önce oyun kolunu bağlayıp bir çubuğu oynatın.';
        return;
      }
      gpSpanActive = true;
      gpSpanMin = Array.from({ length: 8 }, (_, i) => latestGpRaw.axes[i] ?? 1);
      gpSpanMax = Array.from({ length: 8 }, (_, i) => latestGpRaw.axes[i] ?? -1);
      q('#simGpSpan').textContent = 'Sınır Ölçümü Bitir';
      q('#simCtrlNotice').textContent = 'Çubukları tüm köşelere dairesel hareket ettirip tekrar tıklayın.';
    } else {
      gpSpanActive = false;
      const n = Math.min(8, latestGpRaw?.axes?.length || gpMeterCount);
      for (let i = 0; i < n; i++) {
        if (gpSpanMax[i] - gpSpanMin[i] >= 0.25) {
          cfg.gamepad.cal[i].min = gpSpanMin[i];
          cfg.gamepad.cal[i].max = gpSpanMax[i];
          if (i >= 4 || i === cfg.gamepad.armAxis || i === cfg.gamepad.modeAxis) {
            cfg.gamepad.cal[i].center = 0.5 * (gpSpanMin[i] + gpSpanMax[i]);
          }
        }
      }
      q('#simGpSpan').textContent = 'Sınır Ölçümü Başlat';
      commit('Oyun kolu uç değer kalibrasyonu tamamlandı.');
      renderGp();
    }
  };

  q('#simRcCenter').onclick = () => {
    if (!latestRcRaw) {
      q('#simCtrlNotice').textContent = 'Canlı SBUS kumanda akışı bekleniyor.';
      return;
    }
    const stickChs = new Set([cfg.rc.rollCh, cfg.rc.pitchCh, cfg.rc.yawCh]);
    for (let i = 0; i < 8; i++) {
      cfg.rc.cal[i].center = stickChs.has(i) ? clamp(latestRcRaw[i], -400, 400) : 0;
    }
    commit('Simülasyon içi RC merkez noktaları kaydedildi.');
    renderRc();
  };
  q('#simRcSpan').onclick = () => {
    if (!rcSpanActive) {
      if (!latestRcRaw) {
        q('#simCtrlNotice').textContent = 'Canlı SBUS kumanda akışı bekleniyor.';
        return;
      }
      rcSpanActive = true;
      rcSpanMin = latestRcRaw.slice(0, 8);
      rcSpanMax = latestRcRaw.slice(0, 8);
      q('#simRcSpan').textContent = 'Sınır Ölçümü Bitir';
      q('#simCtrlNotice').textContent = 'Kumanda çubuklarını tüm yönlere hareket ettirip bitirin (yalnızca simülasyon).';
    } else {
      rcSpanActive = false;
      for (let i = 0; i < 8; i++) {
        cfg.rc.cal[i].min = Math.min(-300, rcSpanMin[i]);
        cfg.rc.cal[i].max = Math.max(300, rcSpanMax[i]);
      }
      q('#simRcSpan').textContent = 'Sınır Ölçümü Başlat';
      commit('Simülasyon içi RC uç değer kalibrasyonu tamamlandı.');
      renderRc();
    }
  };

  renderAll();

  return {
    selectTab(tabId) {
      setActiveSubTab(tabId);
    },
    handleCaptureKey(e) {
      if (detectState && e.code === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        detectState = null;
        q('#simCtrlNotice').textContent = 'Kanal / tuş algılama iptal edildi.';
        syncDetectButtons();
        return true;
      }
      if (!capturingKeyField) return false;
      e.preventDefault();
      e.stopPropagation();
      if (e.code === 'Escape') {
        capturingKeyField = null;
        q('#simCtrlNotice').textContent = 'Tuş atama iptal edildi.';
        renderKb();
        return true;
      }
      cfg.keyboard[capturingKeyField] = e.code;
      const lbl = KB_FIELDS.find(([k]) => k === capturingKeyField)?.[1] || capturingKeyField;
      capturingKeyField = null;
      commit(`${lbl} için yeni tuş: ${formatKeyCode(e.code)}`);
      renderKb();
      return true;
    },
    sampleUsbRc(raw) {
      latestUsbRcRaw = raw;
      if (!usbRcSpanActive) return;
      if (!raw || raw.id !== usbRcSpanStart.id || raw.index !== usbRcSpanStart.index || raw.axes.length !== usbRcSpanStart.axes.length) {
        usbRcSpanActive = false;
        q('#simUsbRcSpan').textContent = 'Sınır Ölçümü Başlat';
        q('#simCtrlNotice').textContent = 'Kumanda bağlantısı değişti. Sınır ölçümünü yeniden başlatın.';
        return;
      }
      raw.axes.forEach((v, i) => {
        usbRcSpanMin[i] = Math.min(usbRcSpanMin[i], v);
        usbRcSpanMax[i] = Math.max(usbRcSpanMax[i], v);
      });
    },
    updateLiveMeters(gpRaw, rcCh, usbRcRaw = null) {
      latestGpRaw = gpRaw;
      latestRcRaw = rcCh;
      const sticks = usbRcRaw?.sticks;
      q('#simUsbRcCommands').textContent = sticks
        ? `Çubuk komutu · Yatış %${Math.round(sticks.roll * 100)} · Burun %${Math.round(sticks.pitch * 100)} · Dümen %${Math.round(sticks.yaw * 100)}`
        : '';
      if (usbRcRaw?.axes) {
        const nextUsbCount = Math.max(4, Math.min(8, usbRcRaw.axes.length));
        const nextSwCount = Math.min(8, usbRcRaw.buttons?.length || 0);
        if (nextUsbCount !== usbRcMeterCount || nextSwCount !== usbRcSwitchCount) {
          usbRcMeterCount = nextUsbCount;
          usbRcSwitchCount = nextSwCount;
          renderUsbRc();
        }
        if (detectState?.tab === 'usb_rc') {
          const f = detectState.field;
          const allowAxis = f !== 'modeAlt' && f !== 'camera' && f !== 'reset';
          const allowBtn = f === 'arm' || f === 'mode' || f === 'modeAlt' || f === 'brake' || f === 'camera' || f === 'reset';
          let bestAx = -1;
          let bestDelta = 0.35;
          if (allowAxis) {
            for (let i = 0; i < usbRcRaw.axes.length && i < 8; i++) {
              const d = Math.abs((usbRcRaw.axes[i] ?? 0) - (detectState.snapAxes[i] ?? 0));
              if (d > bestDelta) {
                bestDelta = d;
                bestAx = i;
              }
            }
          }
          let changedBtn = -1;
          if (allowBtn && bestAx < 0) {
            for (let b = 0; b < (usbRcRaw.buttons?.length || 0) && b < 8; b++) {
              const pressed = (usbRcRaw.buttons[b] ?? 0) > 0.5;
              if (pressed !== Boolean(detectState.snapBtns[b])) {
                changedBtn = b;
                break;
              }
            }
          }
          if (bestAx >= 0) {
            detectState = null;
            if (f === 'roll') cfg.usbRc.rollAxis = bestAx;
            else if (f === 'pitch') cfg.usbRc.pitchAxis = bestAx;
            else if (f === 'throttle') { cfg.usbRc.throttleAxis = bestAx; cfg.usbRc.throttleIndex = bestAx; }
            else if (f === 'yaw') cfg.usbRc.yawAxis = bestAx;
            else if (f === 'arm') { cfg.usbRc.armType = 'axis'; cfg.usbRc.armAxis = bestAx; cfg.usbRc.armButton = -1; }
            else if (f === 'mode') { cfg.usbRc.modeType = 'axis'; cfg.usbRc.modeAxis = bestAx; cfg.usbRc.modeCycleButton = -1; cfg.usbRc.modeAltButton = -1; }
            else if (f === 'brake') { cfg.usbRc.brakeType = 'axis'; cfg.usbRc.brakeIndex = bestAx; }
            commit(`${DETECT_LABELS[f] || f} için CH${bestAx + 1} (Eksen ${bestAx}) algılandı ve atandı.`);
            renderUsbRc();
          } else if (changedBtn >= 0) {
            detectState = null;
            if (f === 'arm') { cfg.usbRc.armType = 'button'; cfg.usbRc.armButton = changedBtn; cfg.usbRc.armAxis = -1; }
            else if (f === 'mode') { cfg.usbRc.modeType = 'button'; cfg.usbRc.modeCycleButton = changedBtn; cfg.usbRc.modeAxis = -1; }
            else if (f === 'modeAlt') {
              cfg.usbRc.modeAltButton = changedBtn;
              if (cfg.usbRc.modeType === 'axis') { cfg.usbRc.modeType = 'button'; cfg.usbRc.modeAxis = -1; }
            }
            else if (f === 'brake') { cfg.usbRc.brakeType = 'button'; cfg.usbRc.brakeIndex = changedBtn; }
            else if (f === 'camera') { cfg.usbRc.cameraCycleButton = changedBtn; }
            else if (f === 'reset') { cfg.usbRc.resetButton = changedBtn; }
            const extraHint = f === 'mode' ? ' (3 konumlu anahtarın diğer ucu ayrı bir SW yakıyorsa "Mod 3. Konum" için de Algıla\'ya basın.)' : '';
            commit(`${DETECT_LABELS[f] || f} için HID Anahtar ${changedBtn + 1} (SW${changedBtn + 1}) algılandı.${extraHint}`);
            renderUsbRc();
          }
        }
        const liveUsbEl = q('#simUsbRcLive');
        if (liveUsbEl) {
          const activeSw = (usbRcRaw.buttons || [])
            .slice(0, 8)
            .map((v, idx) => (v > 0.5 ? `SW${idx + 1}` : null))
            .filter(Boolean);
          let modeTag = '';
          const u = cfg.usbRc;
          if (u.modeType === 'axis' && u.modeAxis >= 0 && u.modeAxis < usbRcRaw.axes.length) {
            const mv = applyAxisCalibration(usbRcRaw.axes[u.modeAxis], u.cal[u.modeAxis], { deadzone: 0, expo: 0, invert: u.modeInvert });
            const mp = mv < -0.45 ? 0 : mv > 0.45 ? 2 : 1;
            modeTag = ` · Mod: ${MODE_POS_LABELS[mp]}`;
          } else if (u.modeType === 'button' && u.modeCycleButton >= 0 && u.modeAltButton >= 0 && u.modeAltButton !== u.modeCycleButton) {
            const a = (usbRcRaw.buttons?.[u.modeCycleButton] ?? 0) > 0.5;
            const b = (usbRcRaw.buttons?.[u.modeAltButton] ?? 0) > 0.5;
            const mp = a && !b ? (u.modeInvert ? 2 : 0) : b && !a ? (u.modeInvert ? 0 : 2) : 1;
            modeTag = ` · Mod: ${MODE_POS_LABELS[mp]}`;
          }
          liveUsbEl.textContent = `Algılandı: ${usbRcRaw.id || 'USB RC Kumanda'} (${usbRcRaw.axisCount ?? usbRcRaw.axes.length} kanal, ${usbRcRaw.buttonCount ?? (usbRcRaw.buttons?.length || 0)} anahtar)` +
            (activeSw.length ? ` · Aktif: ${activeSw.join(', ')}` : '') + modeTag;
        }
        for (let i = 0; i < usbRcMeterCount; i++) {
          const v = usbRcRaw.axes[i] ?? 0;
          const lblEl = q(`#simUsbRcAxVal${i}`);
          const barEl = q(`#simUsbRcAxBar${i}`);
          const pwmUs = Math.round(1500 + clamp(v, -1, 1) * 500);
          if (lblEl) lblEl.textContent = `${pwmUs} µs (${v.toFixed(2)})`;
          if (barEl) barEl.style.width = `${clamp((v + 1) * 50, 0, 100)}%`;
        }
        for (let b = 0; b < usbRcSwitchCount; b++) {
          const swEl = q(`#simUsbRcSw${b}`);
          if (swEl) {
            const on = (usbRcRaw.buttons?.[b] ?? 0) > 0.5;
            swEl.textContent = `SW${b + 1}: ${on ? 'AÇIK' : 'KAPALI'}`;
            swEl.style.borderColor = on ? '#22c55e' : '#334155';
            swEl.style.color = on ? '#86efac' : '#94a3b8';
          }
        }
      }
      if (gpRaw?.axes) {
        const nextCount = Math.max(4, Math.min(8, gpRaw.axes.length));
        if (nextCount !== gpMeterCount) {
          gpMeterCount = nextCount;
          renderGp();
        }
        if (detectState?.tab === 'gp') {
          const f = detectState.field;
          const allowAxis = f !== 'camera' && f !== 'reset';
          const allowBtn = f === 'throttle' || f === 'brake' || f === 'arm' || f === 'mode' || f === 'camera' || f === 'reset';
          let bestBtn = -1;
          let bestBtnDelta = 0.35;
          if (allowBtn) {
            for (let b = 0; b < (gpRaw.buttons?.length || 0) && b < 16; b++) {
              const v = Number(gpRaw.buttons[b]) || 0;
              const pressed = v > 0.5;
              const d = Math.abs(v - (detectState.snapBtnVals[b] ?? 0));
              if ((f === 'throttle' || f === 'brake') ? d > bestBtnDelta : (pressed && !detectState.snapBtns[b])) {
                bestBtnDelta = d;
                bestBtn = b;
                if (f !== 'throttle' && f !== 'brake') break;
              }
            }
          }
          let bestAx = -1;
          let bestAxDelta = 0.35;
          if (allowAxis && bestBtn < 0) {
            for (let i = 0; i < gpRaw.axes.length && i < 8; i++) {
              const d = Math.abs((gpRaw.axes[i] ?? 0) - (detectState.snapAxes[i] ?? 0));
              if (d > bestAxDelta) {
                bestAxDelta = d;
                bestAx = i;
              }
            }
          }
          if (bestBtn >= 0) {
            detectState = null;
            if (f === 'throttle') { cfg.gamepad.throttleType = 'button'; cfg.gamepad.throttleIndex = bestBtn; }
            else if (f === 'brake') { cfg.gamepad.brakeType = 'button'; cfg.gamepad.brakeIndex = bestBtn; }
            else if (f === 'arm') { cfg.gamepad.armType = 'button'; cfg.gamepad.armButton = bestBtn; cfg.gamepad.armAxis = -1; }
            else if (f === 'mode') { cfg.gamepad.modeType = 'button'; cfg.gamepad.modeCycleButton = bestBtn; cfg.gamepad.modeAxis = -1; }
            else if (f === 'camera') { cfg.gamepad.cameraCycleButton = bestBtn; }
            else if (f === 'reset') { cfg.gamepad.resetButton = bestBtn; }
            const lbl = GAMEPAD_BUTTON_LABELS[bestBtn] || `Tuş ${bestBtn}`;
            commit(`${DETECT_LABELS[f] || f} için ${lbl} algılandı ve atandı.`);
            renderGp();
            syncDetectButtons();
          } else if (bestAx >= 0) {
            detectState = null;
            if (f === 'roll') cfg.gamepad.rollAxis = bestAx;
            else if (f === 'pitch') cfg.gamepad.pitchAxis = bestAx;
            else if (f === 'yaw') cfg.gamepad.yawAxis = bestAx;
            else if (f === 'throttle') { cfg.gamepad.throttleType = 'axis'; cfg.gamepad.throttleIndex = bestAx; }
            else if (f === 'brake') { cfg.gamepad.brakeType = 'axis'; cfg.gamepad.brakeIndex = bestAx; }
            else if (f === 'arm') { cfg.gamepad.armType = 'axis'; cfg.gamepad.armAxis = bestAx; cfg.gamepad.armButton = -1; }
            else if (f === 'mode') { cfg.gamepad.modeType = 'axis'; cfg.gamepad.modeAxis = bestAx; cfg.gamepad.modeCycleButton = -1; }
            const lbl = GAMEPAD_AXIS_LABELS[bestAx] || `Eksen ${bestAx}`;
            commit(`${DETECT_LABELS[f] || f} için ${lbl} algılandı ve atandı.`);
            renderGp();
            syncDetectButtons();
          }
        }
        const liveBtnEl = q('#simGpBtnLive');
        if (liveBtnEl) {
          const pressed = (gpRaw.buttons || [])
            .map((v, idx) => (v > 0.5 ? `B${idx}` : null))
            .filter(Boolean);
          const profTag = gpRaw.profile === 'usb_rc_auto' ? ' · USB RC (AETR oto)' : '';
          liveBtnEl.textContent = `Algılandı: ${gpRaw.id || 'USB Kumanda'} (${gpRaw.axisCount ?? gpRaw.axes.length} eksen, ${gpRaw.buttonCount ?? (gpRaw.buttons?.length || 0)} tuş${profTag})` +
            (pressed.length ? ` · Basılı: ${pressed.join(', ')}` : '');
        }
        for (let i = 0; i < gpMeterCount; i++) {
          const v = gpRaw.axes[i] ?? 0;
          if (gpSpanActive) {
            gpSpanMin[i] = Math.min(gpSpanMin[i], v);
            gpSpanMax[i] = Math.max(gpSpanMax[i], v);
          }
          const lblEl = q(`#simGpAxVal${i}`);
          const barEl = q(`#simGpAxBar${i}`);
          if (lblEl) lblEl.textContent = v.toFixed(2);
          if (barEl) barEl.style.width = `${clamp((v + 1) * 50, 0, 100)}%`;
        }
      }
      if (rcCh) {
        if (detectState?.tab === 'rc') {
          let bestCh = -1;
          let bestDelta = 350;
          for (let i = 0; i < 8; i++) {
            const d = Math.abs((Number(rcCh[i]) || 0) - (detectState.snapRc[i] ?? 0));
            if (d > bestDelta) {
              bestDelta = d;
              bestCh = i;
            }
          }
          if (bestCh >= 0) {
            const f = detectState.field;
            detectState = null;
            const mapProp = { roll: 'rollCh', pitch: 'pitchCh', throttle: 'throttleCh', yaw: 'yawCh', mode: 'modeCh', arm: 'armCh' }[f];
            if (mapProp) cfg.rc[mapProp] = bestCh;
            commit(`${DETECT_LABELS[f] || f} için CH${bestCh + 1} algılandı ve atandı.`);
            renderRc();
          }
        }
        for (let i = 0; i < 8; i++) {
          const v = rcCh[i] ?? 0;
          if (rcSpanActive) {
            rcSpanMin[i] = Math.min(rcSpanMin[i], v);
            rcSpanMax[i] = Math.max(rcSpanMax[i], v);
          }
          const lblEl = q(`#simRcChVal${i}`);
          const barEl = q(`#simRcChBar${i}`);
          if (lblEl) lblEl.textContent = String(Math.round(v));
          if (barEl) barEl.style.width = `${clamp(((v + 1024) / 2048) * 100, 0, 100)}%`;
        }
      }
    },
  };
}
