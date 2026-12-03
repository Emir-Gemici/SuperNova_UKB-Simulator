/**
 * Real-Flight UKB (PlainFlightController) Modular Configuration, Switch/Mode
 * Mapping, Pre-Flight Safety Checklist & Config.hpp Snippet Exporter.
 * Mounted inside #secRc (#ukbRealFlightCard) — strictly separate from 3D sim controls.
 */

const root = document.getElementById('ukbRealFlightCard');

if (root) {
  let meta = {
    config: null,
    allowed_models: ['PLANE_FULL_HOUSE_V_TAIL', 'PLANE_FULL_HOUSE', 'PLANE_V_TAIL', 'PLANE_FLYING_WING',
      'PLANE_RUDDER_ELEVATOR', 'PLANE_ADVANCED_RUDDER_ELEVATOR'],
    allowed_modes: ['PASS_THROUGH', 'RATE', 'SELF_LEVELLED', 'ACRO_TRAINER', 'PROP_HANG'],
    allowed_channels: ['AUX1', 'AUX2', 'AUX3', 'AUX4'],
    allowed_optional_channels: ['NONE', 'AUX1', 'AUX2', 'AUX3', 'AUX4'],
    channel_labels: {
      NONE: 'Devre Dışı (NONE)',
      AUX1: 'CH5 (AUX1)',
      AUX2: 'CH6 (AUX2)',
      AUX3: 'CH7 (AUX3)',
      AUX4: 'CH8 (AUX4)',
    },
    mode_meta: {
      PASS_THROUGH: { state_id: 0, label: 'PASS_THROUGH', desc: 'Doğrudan manuel kontrol.' },
      RATE: { state_id: 1, label: 'RATE (Acro / Gyro)', desc: 'Açısal hız sönümleme.' },
      SELF_LEVELLED: { state_id: 2, label: 'SELF_LEVELLED', desc: 'Otomatik denge (Stabilize).' },
      ACRO_TRAINER: { state_id: 3, label: 'ACRO_TRAINER', desc: 'Merkezde toplayan akrobasi eğitim modu.' },
      PROP_HANG: { state_id: 4, label: 'PROP_HANG', desc: 'Yüksek hücum açısı / askıda tutuş modu.' },
    },
    is_local_client: true,
    lan_ukb_write_allowed: true,
    allow_lan_ukb: false,
  };

  let latestTelemetry = null;

  function q(sel) {
    return root.querySelector(sel);
  }

  function channelOptions(list, selected) {
    return list
      .map(ch => `<option value="${ch}"${ch === selected ? ' selected' : ''}>${meta.channel_labels[ch] || ch}</option>`)
      .join('');
  }

  function modelOptions(selected) {
    return meta.allowed_models.map(m => `<option value="${m}"${m === selected ? ' selected' : ''}>${m}</option>`).join('');
  }

  function modeOptions(selected) {
    return meta.allowed_modes
      .map(m => `<option value="${m}"${m === selected ? ' selected' : ''}>${meta.mode_meta[m]?.label || m}</option>`)
      .join('');
  }

  function clientConflicts(cfg) {
    if (!cfg) return [];
    const errs = [];
    if (cfg.mode_channel === cfg.arm_channel) {
      errs.push('MODE_CHANNEL ve ARM_CHANNEL aynı AUX kanalına atanamaz.');
    }
    const list = [
      ['MODE_CHANNEL', cfg.mode_channel],
      ['ARM_CHANNEL', cfg.arm_channel],
    ];
    if (cfg.use_flaps) {
      if (cfg.flaps_channel === 'NONE') errs.push('USE_FLAPS etkinken geçerli bir AUX kanalı seçin.');
      else list.push(['FLAPS_CHANNEL', cfg.flaps_channel]);
    }
    if (cfg.use_heading_hold) {
      if (cfg.heading_hold_channel === 'NONE') errs.push('USE_HEADING_HOLD etkinken geçerli bir AUX kanalı seçin.');
      else list.push(['HEADING_HOLD_CHANNEL', cfg.heading_hold_channel]);
    }
    if (cfg.use_prop_hang_mode) {
      if (cfg.prop_hang_channel === 'NONE') errs.push('USE_PROP_HANG_MODE etkinken geçerli bir AUX kanalı seçin.');
      else list.push(['PROP_HANG_CHANNEL', cfg.prop_hang_channel]);
    }
    if (cfg.pass_through_out7 !== 'NONE') list.push(['OUT7_PASS_THROUGH', cfg.pass_through_out7]);
    if (cfg.pass_through_out8 !== 'NONE') list.push(['OUT8_PASS_THROUGH', cfg.pass_through_out8]);
    const seen = new Map();
    for (const [role, ch] of list) {
      if (seen.has(ch)) {
        errs.push(`Çakışma: ${meta.channel_labels[ch] || ch} hem ${seen.get(ch)} hem ${role} için seçili.`);
      } else {
        seen.set(ch, role);
      }
    }
    return errs;
  }

  function syncLegacyModeCards(cfg) {
    if (!cfg) return;
    const isFactory =
      cfg.mode_low === 'PASS_THROUGH' &&
      cfg.mode_mid === 'RATE' &&
      cfg.mode_high === 'SELF_LEVELLED' &&
      cfg.mode_channel === 'AUX1';
    const slots = [
      ['modeCard0', 'mode_low', 'LOW'],
      ['modeCard1', 'mode_mid', 'MID'],
      ['modeCard2', 'mode_high', 'HIGH'],
    ];
    const chTag = meta.channel_labels[cfg.mode_channel] || cfg.mode_channel;
    slots.forEach(([cardId, key, posName], i) => {
      const card = document.getElementById(cardId);
      if (!card) return;
      const modeName = cfg[key];
      const info = meta.mode_meta[modeName] || {};
      const titleEl = card.querySelector('.mode-title');
      const numEl = card.querySelector('.mode-num');
      const descEl = card.querySelector('.mode-desc');
      if (titleEl && info.label) titleEl.textContent = info.label;
      if (numEl) numEl.textContent = `MOD ${i + 1} • ${isFactory ? 'CH5' : chTag.split(' ')[0]} ${posName}`;
      if (descEl && !isFactory && info.desc) descEl.textContent = info.desc;
    });
  }

  function readFormConfig() {
    if (!meta.config) return null;
    return {
      model_type: q('#ukbModelType').value,
      mode_channel: q('#ukbModeCh').value,
      arm_channel: q('#ukbArmCh').value,
      flaps_channel: q('#ukbFlapsCh').value,
      heading_hold_channel: q('#ukbHhCh').value,
      prop_hang_channel: q('#ukbPhCh').value,
      pass_through_out7: q('#ukbOut7Ch').value,
      pass_through_out8: q('#ukbOut8Ch').value,
      mode_low: q('#ukbModeLow').value,
      mode_mid: q('#ukbModeMid').value,
      mode_high: q('#ukbModeHigh').value,
      arm_threshold_us: Number(q('#ukbArmThrUs').value),
      mode_low_us: Number(q('#ukbModeLowUs').value),
      mode_high_us: Number(q('#ukbModeHighUs').value),
      tx_deadband_norm: Number(q('#ukbDeadband').value),
      acro_trainer_level_rate: Number(q('#ukbAcroRate').value),
      use_flaps: q('#ukbUseFlaps').checked,
      use_differential_thrust: q('#ukbUseDiffThrust').checked,
      use_heading_hold: q('#ukbUseHh').checked,
      use_low_volts_cut_off: q('#ukbUseLowVolts').checked,
      use_acro_trainer: q('#ukbUseAcroTrainer').checked,
      use_prop_hang_mode: q('#ukbUsePropHang').checked,
      prop_hang_tail_sitter_mode: q('#ukbPropTailSitter').checked,
      extend_servo_travel_range: q('#ukbExtendTravel').checked,
    };
  }

  function updateChecklist(d, cfg) {
    const conflicts = clientConflicts(cfg);
    const linkOk = Boolean(d?.connected && d?.has_rc && !d?.lost_comms && !d?.failsafe);
    const thrOk = Boolean(d && !d.throttle_high);
    const armOk = Boolean(d && !d.armed);
    const imuOk = Boolean(d && Math.abs(Number(d.roll) || 0) < 5 && Math.abs(Number(d.pitch) || 0) < 5);
    const calOk = Boolean(d?.rc_cal_saved);

    const rows = [
      ['SBUS Alıcı Bağlantısı', linkOk ? 'Bağlı ✓' : 'Bekleniyor / Failsafe', linkOk],
      ['Gaz Güvenlik Kilidi', d ? (thrOk ? 'En Altta ✓' : 'Gaz Yüksek!') : 'Telemetri yok', thrOk],
      ['ARM Anahtarı', d ? (armOk ? 'DISARMED ✓' : 'ARMED!') : 'Telemetri yok', armOk],
      ['AUX Kanal Çakışma Kontrolü', conflicts.length === 0 ? 'Çakışma Yok ✓' : conflicts[0], conflicts.length === 0],
      ['IMU Yatay Denge (<5°)', d ? (imuOk ? 'Düz ✓' : `R:${Number(d.roll).toFixed(1)}° P:${Number(d.pitch).toFixed(1)}°`) : 'Telemetri yok', imuOk],
      ['ESP32 Flash RC Kalibrasyonu', calOk ? 'Özel Kalibrasyon ✓' : 'Varsayılan SBUS', calOk],
    ];
    const listEl = q('#ukbChecklist');
    if (listEl) {
      listEl.innerHTML = rows.map(([label, status, ok]) =>
        `<div class="safety-badge ${ok ? 'ok' : 'warn'}" style="justify-content:space-between;display:flex;width:100%;">` +
        `<span>${label}</span><strong>${status}</strong></div>`
      ).join('');
    }
    const warnEl = q('#ukbConflictBox');
    if (warnEl) {
      warnEl.hidden = conflicts.length === 0;
      warnEl.textContent = conflicts.join(' | ');
    }
  }

  let previewRevision = 0;
  async function formSnippet() {
    const cfg = readFormConfig();
    const errors = clientConflicts(cfg);
    if (errors.length) throw new Error(errors.join(' | '));
    const res = await fetch('/ukb_config/export_hpp', {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(cfg), cache: 'no-store',
    });
    if (!res.ok) {
      const data = await res.json();
      throw new Error(data.errors?.join(' | ') || 'Config.hpp oluşturulamadı.');
    }
    return res.text();
  }

  async function refreshHppPreview() {
    const pre = q('#ukbHppPreview');
    if (!pre) return;
    const revision = ++previewRevision;
    let text;
    try { text = await formSnippet(); }
    catch (error) { text = error.message; }
    if (revision === previewRevision && pre.isConnected) pre.textContent = text;
  }

  function render() {
    const cfg = meta.config;
    if (!cfg) return;
    const lockedForLan = !meta.lan_ukb_write_allowed;

    root.innerHTML = `
      <div class="card-head">
        <span><strong>GERÇEK UÇUŞ UKB YAPILANDIRMASI (PlainFlightController · ESP32-S3)</strong></span>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <span class="safety-badge ${lockedForLan ? 'warn' : 'ok'}" style="font-size:11px;padding:3px 8px;">
            ${lockedForLan ? 'LAN Salt Okunur Kilitli' : meta.is_local_client ? 'Yerel Yönetici (localhost)' : 'LAN Yazma Açık'}
          </span>
          <button id="btnUkbSave" class="small primary" ${lockedForLan ? 'disabled' : ''}>UKB Profilini Kaydet</button>
          <button id="btnUkbReset" class="small" ${lockedForLan ? 'disabled' : ''}>UKB Fabrika Ayarına Sıfırla</button>
          <button id="btnUkbExportHpp" class="small">Config.hpp İndir</button>
        </div>
      </div>
      <div class="note-banner" style="background:rgba(56,189,248,0.1);border-color:rgba(56,189,248,0.35);color:#bae6fd;">
        <strong>Eğitim vs Gerçek Uçuş Ayrımı:</strong> Simülatör içi klavye/kol tuş atamaları simülatör sekmesindedir.
        Bu panel ise gerçek uçuşta <code>ESP32-S3</code> alıcı anahtarlarını (<code>CH5–CH8 / AUX1–AUX4</code>), izin verilen tüm
        sabit kanat uçuş modlarını (<code>PASS_THROUGH, RATE, SELF_LEVELLED, ACRO_TRAINER, PROP_HANG</code>) ve uçuş öncesi güvenlik doğrulamasını yönetir.
      </div>
      <output id="ukbNotice" role="status" aria-live="polite" style="font-size:12.5px;color:#79dfc1;"></output>
      <div id="ukbConflictBox" class="note-banner" hidden></div>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:10px;font-size:12.5px;">
        <div class="card" style="background:#121923;margin:0;">
          <strong style="color:#7dd3fc;">1. Anahtar Kanalları &amp; 3-Mod Ataması</strong>
          <label>Config.hpp model tipi<select id="ukbModelType">${modelOptions(cfg.model_type)}</select></label>
          <label>MODE_CHANNEL (Uçuş Modu)<select id="ukbModeCh">${channelOptions(meta.allowed_channels, cfg.mode_channel)}</select></label>
          <label>ARM_CHANNEL (Motor Kilidi)<select id="ukbArmCh">${channelOptions(meta.allowed_channels, cfg.arm_channel)}</select></label>
          <label>LOW Pozisyon Modu (&lt;${cfg.mode_low_us} µs)<select id="ukbModeLow">${modeOptions(cfg.mode_low)}</select></label>
          <label>MID Pozisyon Modu (${cfg.mode_low_us}–${cfg.mode_high_us} µs)<select id="ukbModeMid">${modeOptions(cfg.mode_mid)}</select></label>
          <label>HIGH Pozisyon Modu (&gt;${cfg.mode_high_us} µs)<select id="ukbModeHigh">${modeOptions(cfg.mode_high)}</select></label>
        </div>

        <div class="card" style="background:#121923;margin:0;">
          <strong style="color:#fbbf24;">2. Yardımcı Kanallar &amp; Eşikler</strong>
          <label>FLAPS_CHANNEL<select id="ukbFlapsCh">${channelOptions(meta.allowed_optional_channels, cfg.flaps_channel)}</select></label>
          <label>HEADING_HOLD_CHANNEL<select id="ukbHhCh">${channelOptions(meta.allowed_optional_channels, cfg.heading_hold_channel)}</select></label>
          <label>PROP_HANG_CHANNEL<select id="ukbPhCh">${channelOptions(meta.allowed_optional_channels, cfg.prop_hang_channel)}</select></label>
          <label>OUT7 Pass-Through (İniş Takımı)<select id="ukbOut7Ch">${channelOptions(meta.allowed_optional_channels, cfg.pass_through_out7)}</select></label>
          <label>OUT8 Pass-Through (Işık / Yedek)<select id="ukbOut8Ch">${channelOptions(meta.allowed_optional_channels, cfg.pass_through_out8)}</select></label>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
            <label>ARM Eşiği (µs)<input id="ukbArmThrUs" type="number" min="1550" max="1900" value="${cfg.arm_threshold_us}"></label>
            <label>Deadband (Norm)<input id="ukbDeadband" type="number" min="0" max="50" value="${cfg.tx_deadband_norm}"></label>
            <label>MOD LOW (µs)<input id="ukbModeLowUs" type="number" min="1100" max="1450" value="${cfg.mode_low_us}"></label>
            <label>MOD HIGH (µs)<input id="ukbModeHighUs" type="number" min="1550" max="1900" value="${cfg.mode_high_us}"></label>
          </div>
          <label>Acro Trainer Toplama Hızı (°/s)<input id="ukbAcroRate" type="number" min="30" max="180" step="5" value="${cfg.acro_trainer_level_rate}"></label>
        </div>

        <div class="card" style="background:#121923;margin:0;">
          <strong style="color:#4ade80;">3. UKB Özellikleri &amp; Pre-Flight Kontrolü</strong>
          <label><input type="checkbox" id="ukbUseFlaps" ${cfg.use_flaps ? 'checked' : ''}> USE_FLAPS (Kanat Flapları)</label>
          <label><input type="checkbox" id="ukbUseDiffThrust" ${cfg.use_differential_thrust ? 'checked' : ''}> USE_DIFFERENTIAL_THRUST (Çift Motor Yaw)</label>
          <label><input type="checkbox" id="ukbUseHh" ${cfg.use_heading_hold ? 'checked' : ''}> USE_HEADING_HOLD (İstikamet Kilidi)</label>
          <label><input type="checkbox" id="ukbUseLowVolts" ${cfg.use_low_volts_cut_off ? 'checked' : ''}> USE_LOW_VOLTS_CUT_OFF (Pil Koruması)</label>
          <label><input type="checkbox" id="ukbUseAcroTrainer" ${cfg.use_acro_trainer ? 'checked' : ''}> USE_ACRO_TRAINER</label>
          <label><input type="checkbox" id="ukbUsePropHang" ${cfg.use_prop_hang_mode ? 'checked' : ''}> USE_PROP_HANG_MODE</label>
          <label><input type="checkbox" id="ukbPropTailSitter" ${cfg.prop_hang_tail_sitter_mode ? 'checked' : ''}> PROP_HANG_TAIL_SITTER_MODE</label>
          <label><input type="checkbox" id="ukbExtendTravel" ${cfg.extend_servo_travel_range ? 'checked' : ''}> EXTEND_SERVO_TRAVEL_RANGE (0.8–2.2 ms)</label>
          <div id="ukbChecklist" style="display:flex;flex-direction:column;gap:4px;margin-top:6px;"></div>
          ${meta.is_local_client ? `<label style="margin-top:6px;color:#fde68a;"><input type="checkbox" id="chkAllowLanUkb" ${meta.allow_lan_ukb ? 'checked' : ''}> LAN cihazlarının UKB ayarlarını değiştirmesine izin ver</label>` : ''}
        </div>
      </div>

      <details style="margin-top:4px;">
        <summary style="cursor:pointer;font-size:12.5px;color:#93a4b8;">PlainFlightController Config.hpp Önerilen C++ Sabitleri Önizlemesi</summary>
        <pre id="ukbHppPreview" style="margin:8px 0 0;padding:10px;background:#0b1017;border:1px solid #2b3748;border-radius:6px;overflow:auto;font-size:11.5px;color:#cbd5e1;"></pre>
      </details>
    `;

    root.querySelectorAll('select, input').forEach(el => {
      if (el.id === 'chkAllowLanUkb') return;
      const update = () => {
        updateChecklist(latestTelemetry, readFormConfig());
        refreshHppPreview();
      };
      el.addEventListener(el.type === 'number' ? 'input' : 'change', update);
    });

    q('#btnUkbSave').onclick = async () => {
      const next = readFormConfig();
      const notice = q('#ukbNotice');
      try {
        const res = await fetch('/ukb_config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(next),
          cache: 'no-store',
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          notice.textContent = (data.errors || [data.message || 'Kaydedilemedi.']).join(' | ');
          return;
        }
        meta.config = data.config;
        syncLegacyModeCards(meta.config);
        render();
        q('#ukbNotice').textContent = 'Gerçek uçuş UKB profili kaydedildi ✓';
      } catch {
        notice.textContent = 'Sunucuya erişilemedi.';
      }
    };

    q('#btnUkbReset').onclick = async () => {
      const notice = q('#ukbNotice');
      try {
        const res = await fetch('/ukb_config/reset', { method: 'POST', cache: 'no-store' });
        const data = await res.json();
        if (res.ok && data.ok) {
          meta.config = data.config;
          syncLegacyModeCards(meta.config);
          render();
          q('#ukbNotice').textContent = 'UKB fabrika ayarlarına sıfırlandı ✓';
        } else {
          notice.textContent = data.message || 'Sıfırlama engellendi.';
        }
      } catch {
        notice.textContent = 'Sunucuya erişilemedi.';
      }
    };

    q('#btnUkbExportHpp').onclick = async () => {
      try {
        const text = await formSnippet();
        const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = 'SuperNova_UKB_Config_Snippet.hpp';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (error) { q('#ukbNotice').textContent = error.message; }
    };

    const lanChk = q('#chkAllowLanUkb');
    if (lanChk) {
      lanChk.onchange = async () => {
        try {
          const res = await fetch('/lan_ukb_policy', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ allow_lan_ukb: lanChk.checked }),
            cache: 'no-store',
          });
          if (res.ok) {
            const info = await res.json();
            meta.allow_lan_ukb = info.allow_lan_ukb;
            meta.lan_ukb_write_allowed = info.lan_ukb_write_allowed;
            render();
            q('#ukbNotice').textContent = info.allow_lan_ukb
              ? 'LAN cihazları için UKB yazma izni açıldı.'
              : 'Güvenlik: LAN UKB yazma izni kapatıldı (yalnızca localhost).';
          }
        } catch (_) {}
      };
    }

    syncLegacyModeCards(cfg);
    updateChecklist(latestTelemetry, cfg);
    refreshHppPreview();
  }

  async function init() {
    try {
      const res = await fetch('/ukb_config', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        meta = { ...meta, ...data };
        render();
      }
    } catch (_) {}
  }

  window.__supernovaUkbRc = {
    onTelemetry(d) {
      latestTelemetry = d;
      if (meta.config && root.querySelector('#ukbChecklist')) {
        updateChecklist(d, readFormConfig());
      }
    },
  };

  init();
}
