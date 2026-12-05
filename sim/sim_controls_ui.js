import {
  GAMEPAD_AXIS_LABELS,
  GAMEPAD_BUTTON_LABELS,
  cloneDefaultControls,
  formatKeyCode,
  normalizeSimControls,
  saveSimControls,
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
  ['axis:1', 'Çubuk Ekseni 1 (Sol Dikey)'],
  ['axis:3', 'Çubuk Ekseni 3 (Sağ Dikey)'],
  ['button:5', 'R1 / RB'],
  ['button:4', 'L1 / LB'],
].map(([v, lbl]) => `<option value="${v}">${lbl}</option>`).join('');

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export function mountSimControlsPanel(container, initialCfg, onChange, options = {}) {
  const simOnly = Boolean(options?.simOnly);
  let cfg = normalizeSimControls(initialCfg);
  let activeSubTab = 'kb';
  let capturingKeyField = null;
  let gpSpanActive = false;
  let gpSpanMin = [1, 1, 1, 1];
  let gpSpanMax = [-1, -1, -1, -1];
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
      <button type="button" data-ctrltab="gp" aria-pressed="false">Oyun Kolu</button>
      <button type="button" data-ctrltab="rc" aria-pressed="false"${simOnly ? ' hidden' : ''}>RC Kanal Eşleme</button>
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

    <div data-ctrlpane="gp" hidden>
      <div class="sim-ctrl-grid">
        <label>Yatış (Roll) Ekseni<select id="simGpRollAxis">${GP_AXIS_OPTS}</select></label>
        <label class="sim-check"><input type="checkbox" id="simGpRollInv">Yatış Yönünü Çevir</label>
        <label>Yunuslama (Pitch) Ekseni<select id="simGpPitchAxis">${GP_AXIS_OPTS}</select></label>
        <label class="sim-check"><input type="checkbox" id="simGpPitchInv">Yunuslama Yönünü Çevir</label>
        <label>Dümen (Yaw) Ekseni<select id="simGpYawAxis">${GP_AXIS_OPTS}</select></label>
        <label class="sim-check"><input type="checkbox" id="simGpYawInv">Dümen Yönünü Çevir</label>
        <label>Gaz Kaynağı<select id="simGpThrSrc">${GP_THR_OPTS}</select></label>
        <label class="sim-check"><input type="checkbox" id="simGpThrInv">Gaz Yönünü Çevir</label>
        <label>Fren Kaynağı<select id="simGpBrkSrc">${GP_THR_OPTS}</select></label>
        <label>Motor Kilidi Tuşu<select id="simGpArmBtn">${GP_BTN_OPTS}</select></label>
        <label>Uçuş Modu Değiştir<select id="simGpModeBtn">${GP_BTN_OPTS}</select></label>
        <label>Kamera Değiştir<select id="simGpCamBtn">${GP_BTN_OPTS}</select></label>
        <label>Yeniden Başlat Tuşu<select id="simGpResetBtn">${GP_BTN_OPTS}</select></label>
      </div>
      <div class="sim-row">
        <label><span>Ölü Bölge (<output id="simGpDzOut"></output>%)</span><input id="simGpDz" type="range" min="0" max="30" step="1"></label>
        <label><span>Üstel Yumuşatma / Expo (<output id="simGpExpoOut"></output>%)</span><input id="simGpExpo" type="range" min="0" max="75" step="5"></label>
      </div>
      <div class="sim-ctrl-grid" id="simGpMeters"></div>
      <div class="sim-row">
        <button type="button" id="simGpCenter">Merkez Noktayı Al</button>
        <button type="button" id="simGpSpan">Sınır Ölçümü Başlat</button>
        <button type="button" id="simGpDefaults">Varsayılan Kol</button>
      </div>
    </div>

    <div data-ctrlpane="rc" hidden>
      <div class="sim-ctrl-grid">
        <label>Yatış (Roll) Kanalı<select id="simRcRollCh">${RC_CHANNEL_OPTS}</select></label>
        <label class="sim-check"><input type="checkbox" id="simRcRollInv">Roll Kanalını Çevir</label>
        <label>Yunuslama (Pitch) Kanalı<select id="simRcPitchCh">${RC_CHANNEL_OPTS}</select></label>
        <label class="sim-check"><input type="checkbox" id="simRcPitchInv">Pitch Kanalını Çevir</label>
        <label>Gaz (Throttle) Kanalı<select id="simRcThrCh">${RC_CHANNEL_OPTS}</select></label>
        <label class="sim-check"><input type="checkbox" id="simRcThrInv">Gaz Kanalını Çevir</label>
        <label>Dümen (Yaw) Kanalı<select id="simRcYawCh">${RC_CHANNEL_OPTS}</select></label>
        <label class="sim-check"><input type="checkbox" id="simRcYawInv">Yaw Kanalını Çevir</label>
        <label>Uçuş Modu Seçim Kanalı<select id="simRcModeCh">${RC_CHANNEL_OPTS}</select></label>
        <label>Motor Kilidi Anahtar Kanalı<select id="simRcArmCh">${RC_CHANNEL_OPTS}</select></label>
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
    q('#simGpArmBtn').value = String(gp.armButton);
    q('#simGpModeBtn').value = String(gp.modeCycleButton);
    q('#simGpCamBtn').value = String(gp.cameraCycleButton);
    q('#simGpResetBtn').value = String(gp.resetButton);
    const dz = Math.round(gp.deadzone * 100);
    q('#simGpDz').value = dz;
    q('#simGpDzOut').textContent = String(dz);
    const expo = Math.round(gp.expo * 100);
    q('#simGpExpo').value = expo;
    q('#simGpExpoOut').textContent = String(expo);
    q('#simGpMeters').innerHTML = [0, 1, 2, 3].map(i => `
      <div class="sim-ctrl-row" style="display:block">
        <div style="display:flex;justify-content:space-between"><span>Eksen ${i}</span><output id="simGpAxVal${i}">0.00</output></div>
        <div class="sim-meter-track"><div class="sim-meter-fill" id="simGpAxBar${i}"></div></div>
        <small style="color:#93a4b8">Min ${gp.cal[i].min.toFixed(2)} · Mrk ${gp.cal[i].center.toFixed(2)} · Max ${gp.cal[i].max.toFixed(2)}</small>
      </div>
    `).join('');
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
    q('#simRcMeters').innerHTML = [0, 1, 2, 3].map(i => `
      <div class="sim-ctrl-row" style="display:block">
        <div style="display:flex;justify-content:space-between"><span>CH${i + 1}</span><output id="simRcChVal${i}">0</output></div>
        <div class="sim-meter-track"><div class="sim-meter-fill" id="simRcChBar${i}"></div></div>
        <small style="color:#93a4b8">[${Math.round(rc.cal[i].min)} .. ${Math.round(rc.cal[i].center)} .. ${Math.round(rc.cal[i].max)}]</small>
      </div>
    `).join('');
  }

  function renderAll() {
    renderKb();
    renderGp();
    renderRc();
  }

  for (const btn of container.querySelectorAll('[data-ctrltab]')) {
    btn.onclick = () => {
      activeSubTab = btn.dataset.ctrltab;
      for (const b of container.querySelectorAll('[data-ctrltab]')) {
        b.setAttribute('aria-pressed', String(b.dataset.ctrltab === activeSubTab));
      }
      for (const pane of container.querySelectorAll('[data-ctrlpane]')) {
        pane.hidden = pane.dataset.ctrlpane !== activeSubTab;
      }
    };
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
  bindGpSelect('#simGpArmBtn', 'armButton');
  bindGpSelect('#simGpModeBtn', 'modeCycleButton');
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

  const bindRcSel = (sel, prop) => {
    q(sel).onchange = e => { cfg.rc[prop] = +e.target.value; commit('Simülasyon RC kanalı güncellendi.'); };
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
  let latestRcRaw = null;

  q('#simGpCenter').onclick = () => {
    if (!latestGpRaw?.axes?.length) {
      q('#simCtrlNotice').textContent = 'Merkez almak için önce Kaynak olarak oyun kolunu seçip bir tuşa basın.';
      return;
    }
    latestGpRaw.axes.forEach((v, i) => {
      if (i < 4 && Number.isFinite(v)) cfg.gamepad.cal[i].center = clamp(v, -0.5, 0.5);
    });
    commit('Oyun kolu merkez noktaları kaydedildi.');
    renderGp();
  };
  q('#simGpSpan').onclick = () => {
    if (!gpSpanActive) {
      if (!latestGpRaw?.axes?.length) {
        q('#simCtrlNotice').textContent = 'Ölçüm için önce Kaynak olarak oyun kolunu seçip kolu bağlayın.';
        return;
      }
      gpSpanActive = true;
      gpSpanMin = latestGpRaw.axes.slice(0, 4).map(v => v);
      gpSpanMax = latestGpRaw.axes.slice(0, 4).map(v => v);
      q('#simGpSpan').textContent = 'Sınır Ölçümü Bitir';
      q('#simCtrlNotice').textContent = 'Çubukları tüm köşelere dairesel hareket ettirip tekrar tıklayın.';
    } else {
      gpSpanActive = false;
      for (let i = 0; i < 4; i++) {
        cfg.gamepad.cal[i].min = Math.min(-0.3, gpSpanMin[i]);
        cfg.gamepad.cal[i].max = Math.max(0.3, gpSpanMax[i]);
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
    for (let i = 0; i < 8; i++) {
      cfg.rc.cal[i].center = i === cfg.rc.throttleCh ? 0 : clamp(latestRcRaw[i], -400, 400);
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
    handleCaptureKey(e) {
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
    updateLiveMeters(gpRaw, rcCh) {
      latestGpRaw = gpRaw;
      latestRcRaw = rcCh;
      if (gpRaw?.axes) {
        for (let i = 0; i < 4; i++) {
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
        for (let i = 0; i < 4; i++) {
          const v = rcCh[i] ?? 0;
          if (rcSpanActive) {
            for (let k = 0; k < 8; k++) {
              rcSpanMin[k] = Math.min(rcSpanMin[k], rcCh[k] ?? 0);
              rcSpanMax[k] = Math.max(rcSpanMax[k], rcCh[k] ?? 0);
            }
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
