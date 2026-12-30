import { blackboxCsv } from './sim_blackbox.js';
import {
  parseFlightRecord,
  createPlaybackTrack,
  samplePlaybackAt,
  extractPlaybackEvents,
} from './sim_session.js';

export function loadDebriefRecord(raw) {
  const parsed = parseFlightRecord(raw);
  return {
    parsed,
    playback: createPlaybackTrack(parsed),
  };
}

const traces = [
  ['tasMs', 'TAS (m/s)', '#79dfc1'],
  ['altitudeM', 'Yerel irtifa (m)', '#8fbafa'],
  ['aoaDeg', 'AoA (°)', '#ffbf73'],
  ['packVoltageV', 'Pil (V)', '#e5df79'],
  ['currentA', 'Paket akımı (A)', '#d5adfc'],
  ['escTemp', 'En sıcak ESC (°C)', '#ff9393'],
  ['aglM', 'Yerden yükseklik (m)', '#98e6a7'],
  ['altitudeMslM', 'Deniz seviyesinden yükseklik (m)', '#91ceff'],
  ['casMs', 'CAS (m/s)', '#d3b8ff'],
  ['airDensityKgM3', 'Hava yoğunluğu (kg/m³)', '#a4d2f0'],
  ['dynamicPressurePa', 'Dinamik basınç (Pa)', '#f1d898'],
  ['rotorRpmL', 'Sol / tek motor (dev/dk)', '#79dfc1'],
  ['rotorRpmR', 'Sağ motor (dev/dk)', '#ffbf73'],
];

function fmtVal(v, digits = 2, unit = '') {
  if (!Number.isFinite(v)) return 'Veri yok';
  return v.toFixed(digits) + (unit ? ' ' + unit : '');
}

function draw(canvas, samples, selected, { cursorTimeS = null, compareSamples = null, startS = null, endS = null } = {}) {
  const ctx = canvas.getContext('2d');
  const width = Math.round(canvas.getBoundingClientRect().width);
  if (!ctx || width < 1 || !samples.length) return;
  const height = selected.length ? selected.length * 74 + 30 : 24;
  const ratio = window.devicePixelRatio || 1;
  canvas.style.height = height + 'px';
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect?.(0, 0, width, height);
  ctx.font = '12px sans-serif';

  const start = Number.isFinite(startS) ? startS : samples[0].timeS;
  const end = Number.isFinite(endS) ? endS : samples.at(-1).timeS;
  const span = Math.max(0.01, end - start);
  const plotL = 62;
  const plotW = Math.max(20, width - 72);
  const x = t => plotL + plotW * (t - start) / span;

  // Overlap bounds for optional 2nd comparison record (never extend past common window)
  let ovStart = null;
  let ovEnd = null;
  if (Array.isArray(compareSamples) && compareSamples.length > 0) {
    ovStart = Math.max(start, compareSamples[0].timeS);
    ovEnd = Math.min(end, compareSamples.at(-1).timeS);
    if (!(ovEnd >= ovStart)) { ovStart = null; ovEnd = null; }
  }

  for (const [i, [key, name, color]] of selected.entries()) {
    const value = row => key === 'packVoltageV' ? (row.packVoltageV ?? row.voltageV) : row[key];
    let min = Infinity;
    let max = -Infinity;
    for (const row of samples) {
      const v = value(row);
      if (Number.isFinite(v)) { min = Math.min(min, v); max = Math.max(max, v); }
    }
    if (ovStart !== null && ovEnd !== null) {
      for (const row of compareSamples) {
        if (row.timeS < ovStart || row.timeS > ovEnd) continue;
        const v = value(row);
        if (Number.isFinite(v)) { min = Math.min(min, v); max = Math.max(max, v); }
      }
    }
    const top = i * 74 + 20;
    ctx.fillStyle = color;
    ctx.fillText(name, 4, top - 5);
    if (!Number.isFinite(min)) {
      ctx.strokeStyle = '#455464';
      ctx.strokeRect(plotL, top, plotW, 50);
      ctx.fillStyle = '#9db6ca';
      ctx.fillText('Veri yok', plotL + 8, top + 28);
      continue;
    }
    const low = Math.floor(min);
    const high = Math.max(low + 1, Math.ceil(max));
    ctx.fillStyle = '#c4d3e1';
    ctx.fillText(String(high), 6, top + 11);
    ctx.fillText(String(low), 6, top + 50);
    ctx.strokeStyle = '#455464';
    ctx.strokeRect(plotL, top, plotW, 50);

    // Optional comparison trace (dashed, strictly inside overlap window)
    if (ovStart !== null && ovEnd !== null) {
      ctx.save?.();
      ctx.setLineDash?.([4, 3]);
      ctx.strokeStyle = 'rgba(248, 250, 252, 0.55)';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      let conn2 = false;
      for (const row of compareSamples) {
        if (row.timeS < ovStart || row.timeS > ovEnd) { conn2 = false; continue; }
        const v = value(row);
        if (!Number.isFinite(v)) { conn2 = false; continue; }
        const y = top + 50 * (1 - (v - low) / (high - low));
        if (conn2) ctx.lineTo(x(row.timeS), y);
        else ctx.moveTo(x(row.timeS), y);
        conn2 = true;
      }
      ctx.stroke();
      ctx.restore?.();
    }

    // Primary trace with explicit gap breaks on null/non-finite samples
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    let connected = false;
    for (const row of samples) {
      const v = value(row);
      if (!Number.isFinite(v)) { connected = false; continue; }
      const y = top + 50 * (1 - (v - low) / (high - low));
      if (connected) ctx.lineTo(x(row.timeS), y);
      else ctx.moveTo(x(row.timeS), y);
      connected = true;
    }
    ctx.stroke();

    // Small measured-sample markers when density allows (clearly distinguishes measured vs visual line)
    if (samples.length <= 240 && typeof ctx.fillRect === 'function') {
      ctx.fillStyle = color;
      for (const row of samples) {
        const v = value(row);
        if (!Number.isFinite(v)) continue;
        const y = top + 50 * (1 - (v - low) / (high - low));
        ctx.fillRect(x(row.timeS) - 1.5, y - 1.5, 3, 3);
      }
    }

    // Synchronized vertical cursor line
    if (Number.isFinite(cursorTimeS)) {
      const cx = Math.max(plotL, Math.min(plotL + plotW, x(cursorTimeS)));
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, top - 2);
      ctx.lineTo(cx, top + 52);
      ctx.stroke();
    }
  }

  ctx.fillStyle = '#e6f0f5';
  if (!selected.length) {
    ctx.fillText('Grafik için bir veri seçin.', 4, 16);
    return;
  }
  ctx.fillText(start.toFixed(1) + ' sn', plotL, height - 10);
  const endLbl = end.toFixed(1) + ' sn';
  ctx.fillText(endLbl, width - ctx.measureText(endLbl).width - 8, height - 10);
  if (ovStart !== null && ovEnd !== null) {
    ctx.fillStyle = 'rgba(248, 250, 252, 0.72)';
    const cmpLbl = `Karşılaştırma ortak aralık: ${ovStart.toFixed(1)}–${ovEnd.toFixed(1)} sn`;
    ctx.fillText(cmpLbl, plotL + 68, height - 10);
  }
}

export function mountDebrief(panel, callbacks = {}) {
  const canvas = panel.querySelector('canvas');
  canvas.getContext('2d');
  const controls = panel.querySelector('fieldset');
  const summaryOut = panel.querySelector('output');
  const hasDomReview = typeof panel.insertBefore === 'function' && typeof controls?.addEventListener === 'function';

  // Ensure interactive review bar & import controls exist once (idempotent on remount)
  let reviewHost = null;
  if (hasDomReview) {
    reviewHost = panel.querySelector('.sim-review-host');
    if (!reviewHost) {
      reviewHost = document.createElement('div');
      reviewHost.className = 'sim-review-host';
      reviewHost.innerHTML = `
      <div class="sim-review-toolbar">
        <button type="button" class="sim-rv-play" aria-pressed="false">▶ Oynat</button>
        <button type="button" class="sim-rv-step-back" title="-0.1 sn">-0.1s</button>
        <button type="button" class="sim-rv-step-fwd" title="+0.1 sn">+0.1s</button>
        <select class="sim-rv-speed" aria-label="Oynatma hızı">
          <option value="0.5">0.5×</option>
          <option value="1" selected>1×</option>
          <option value="2">2×</option>
        </select>
        <input type="range" class="sim-rv-scrub" min="0" max="1" step="0.01" value="0" aria-label="Kayıt zaman imleci">
        <output class="sim-rv-time">t=0.00 sn</output>
        <span class="sim-rv-kind" data-kind="measured">Ölçüm</span>
        <button type="button" class="sim-rv-exit">Canlıya Dön</button>
      </div>
      <div class="sim-rv-events" aria-label="Kayıt olayları"></div>
      <div class="sim-rv-readout" aria-live="polite"></div>
      <div class="sim-rv-badges"></div>
      <div class="sim-rv-import-row">
        <label class="sim-rv-file-btn">Kayıt İçe Aktar (JSON/CSV)<input type="file" class="sim-rv-import" accept=".json,.csv,application/json,text/csv" hidden></label>
        <label class="sim-rv-file-btn">Karşılaştır (2. Kayıt)<input type="file" class="sim-rv-compare" accept=".json,.csv,application/json,text/csv" hidden></label>
        <button type="button" class="sim-rv-compare-clear" hidden>Karşılaştırmayı Kaldır</button>
        <span class="sim-rv-legend">■ Ölçüm · ⋯ Görsel ara değer · Boşluk = veri yok</span>
      </div>
      <p class="sim-rv-error" role="alert" hidden></p>
    `;
      panel.insertBefore(reviewHost, controls);
    }
  }

  // Add trace checkboxes only once
  if (!controls.querySelector?.('input[type="checkbox"]')) {
    controls.insertAdjacentHTML(
      'beforeend',
      traces.map(([key, name], i) =>
        `<label class="sim-check"><input type="checkbox" value="${key}" ${i < 3 ? 'checked' : ''}>${name}</label>`
      ).join('')
    );
  }

  const btnPlay = reviewHost ? reviewHost.querySelector('.sim-rv-play') : null;
  const btnBack = reviewHost ? reviewHost.querySelector('.sim-rv-step-back') : null;
  const btnFwd = reviewHost ? reviewHost.querySelector('.sim-rv-step-fwd') : null;
  const selSpeed = reviewHost ? reviewHost.querySelector('.sim-rv-speed') : null;
  const scrub = reviewHost ? reviewHost.querySelector('.sim-rv-scrub') : null;
  const outTime = reviewHost ? reviewHost.querySelector('.sim-rv-time') : null;
  const kindBadge = reviewHost ? reviewHost.querySelector('.sim-rv-kind') : null;
  const btnExit = reviewHost ? reviewHost.querySelector('.sim-rv-exit') : null;
  const eventsBox = reviewHost ? reviewHost.querySelector('.sim-rv-events') : null;
  const readoutBox = reviewHost ? reviewHost.querySelector('.sim-rv-readout') : null;
  const badgesBox = reviewHost ? reviewHost.querySelector('.sim-rv-badges') : null;
  const inpImport = reviewHost ? reviewHost.querySelector('.sim-rv-import') : null;
  const inpCompare = reviewHost ? reviewHost.querySelector('.sim-rv-compare') : null;
  const btnCmpClear = reviewHost ? reviewHost.querySelector('.sim-rv-compare-clear') : null;
  const errBox = reviewHost ? reviewHost.querySelector('.sim-rv-error') : null;

  let activeFlight = null;   // Original raw object (never mutated; used for JSON/CSV export)
  let activeParsed = null;
  let activeTrack = null;
  let compareTrack = null;
  let reviewMode = false;
  let playing = false;
  let reviewTimeS = 0;
  let pendingResetTemporal = false;
  let scrubbingCanvas = false;

  const emitChange = () => {
    if (typeof callbacks.onReviewChange === 'function') {
      callbacks.onReviewChange(getState());
    }
  };

  const showError = (msg) => {
    if (!errBox) return;
    if (!msg) {
      errBox.hidden = true;
      errBox.textContent = '';
    } else {
      errBox.hidden = false;
      errBox.textContent = '⚠ ' + msg;
    }
  };

  const updateBadges = () => {
    if (!badgesBox) return;
    if (!activeTrack) {
      badgesBox.textContent = '';
      return;
    }
    const items = [];
    items.push(`Biçim: ${activeParsed?.format || '—'}`);
    items.push(activeTrack.hasFullPose ? '3B Kamera: Açık (tam poz mevcut)' : '3B Kamera: Kapalı (tam 6DOF konum/yön eksik — yalnızca güvenilir 2B grafik)');
    items.push(activeParsed?.recomputable ? 'Tekrar Hesap: Evet (session-v1 tarif)' : 'Tekrar Hesap: Hayır (yalnız oynatma)');
    if (activeTrack.warnings?.length) {
      items.push(`Not: ${activeTrack.warnings[0]}`);
    }
    badgesBox.textContent = items.join(' · ');
  };

  const updateReadoutAt = (sample) => {
    if (!outTime || !kindBadge || !readoutBox) return;
    if (!sample) {
      outTime.textContent = 't=—';
      kindBadge.textContent = 'Veri yok';
      kindBadge.dataset.kind = 'missing';
      readoutBox.textContent = 'Gösterilecek örnek yok.';
      return;
    }
    outTime.textContent = `t=${sample.timeS.toFixed(2)} sn`;
    const k = sample.sampleKind === 'interpolated' ? 'interpolated' : sample.sampleKind === 'clamped' ? 'clamped' : 'measured';
    kindBadge.dataset.kind = k;
    kindBadge.textContent = k === 'interpolated' ? 'Görsel ara değer' : k === 'clamped' ? 'Sınır değeri' : 'Ölçüm';
    readoutBox.textContent =
      `TAS ${fmtVal(sample.tasMs, 1, 'm/s')} · CAS ${fmtVal(sample.casMs, 1, 'm/s')} · ` +
      (Number.isFinite(sample.aglM) ? `AGL ${fmtVal(sample.aglM, 1, 'm')} · ` : `Yerel irtifa ${fmtVal(sample.altitudeM, 1, 'm')} · `) +
      (Number.isFinite(sample.altitudeMslM) ? `MSL ${fmtVal(sample.altitudeMslM, 1, 'm')} · ` : '') +
      `AoA ${fmtVal(sample.aoaDeg, 1, '°')} · Yön ${fmtVal(sample.yawDeg, 1, '°')} · ` +
      `Yatış ${fmtVal(sample.rollDeg, 1, '°')} · Yunuslama ${fmtVal(sample.pitchDeg, 1, '°')} · ` +
      `Pil ${fmtVal(sample.packVoltageV, 2, 'V')} · Akım ${fmtVal(sample.currentA, 1, 'A')}`;
  };

  const renderEvents = () => {
    if (!eventsBox) return;
    eventsBox.innerHTML = '';
    if (!activeTrack) return;
    const evs = extractPlaybackEvents(activeTrack);
    for (const ev of evs) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sim-rv-event-chip';
      btn.textContent = ev.available ? `${ev.label} @ ${ev.timeS.toFixed(2)}s` : `${ev.label} (zaman yok)`;
      if (!ev.available) {
        btn.disabled = true;
        btn.title = ev.reason || 'Olay zaman damgası eksik.';
      } else {
        btn.onclick = () => {
          playing = false;
          syncPlayBtn();
          seek(ev.timeS, { resetTemporal: true });
        };
      }
      eventsBox.appendChild(btn);
    }
  };

  const syncPlayBtn = () => {
    if (!btnPlay) return;
    btnPlay.setAttribute('aria-pressed', String(playing));
    btnPlay.textContent = playing ? '❚❚ Duraklat' : '▶ Oynat';
  };

  const syncScrubRange = () => {
    if (!scrub) return;
    if (!activeTrack || !activeTrack.frameCount) {
      scrub.min = '0';
      scrub.max = '0';
      scrub.value = '0';
      scrub.disabled = true;
      return;
    }
    scrub.disabled = false;
    scrub.min = String(activeTrack.startTimeS);
    scrub.max = String(activeTrack.endTimeS);
    scrub.step = '0.01';
    scrub.value = String(reviewTimeS);
  };

  const repaint = () => {
    if (!activeTrack || !activeTrack.frameCount) return;
    const keys = new Set(Array.from(controls.querySelectorAll('input:checked'), input => input.value));
    draw(
      canvas,
      activeTrack.frames,
      traces.filter(([key]) => keys.has(key)),
      {
        cursorTimeS: reviewMode ? reviewTimeS : null,
        compareSamples: compareTrack?.frames || null,
        startS: activeTrack.startTimeS,
        endS: activeTrack.endTimeS,
      }
    );
    updateReadoutAt(samplePlaybackAt(activeTrack, reviewMode ? reviewTimeS : activeTrack.endTimeS));
  };

  const updateSummary = () => {
    if (!activeTrack || !activeFlight) {
      summaryOut.textContent = 'İncelemek için bir uçuş kaydı (JSON / CSV) içe aktarın.';
      return;
    }
    const rawSamples = Array.isArray(activeFlight.samples) ? activeFlight.samples : activeTrack.frames;
    const last = rawSamples.at(-1);
    const db = activeTrack.debrief || activeFlight.debrief || activeFlight;
    const kind = db?.kind === 'crash'
      ? ['Kırım', db.reason].filter(Boolean).join(' · ')
      : db?.reason === 'soft'
        ? 'Yumuşak iniş'
        : db?.kind === 'landing'
          ? 'Sert iniş'
          : 'Kayıt incelemesi';
    const ctText = Number.isFinite(db?.contactTime) ? `${db.contactTime.toFixed(1)} sn` : 'Zaman damgası yok';
    const sinkText = Number.isFinite(last?.contactSinkMs) ? `${last.contactSinkMs.toFixed(2)} m/s` : 'Veri yok';
    summaryOut.textContent = `${kind} · ${ctText} · Dikey temas hızı ${sinkText} · ${activeTrack.frameCount} örnek`;
  };

  const seek = (timeS, { resetTemporal = true } = {}) => {
    if (!activeTrack || !activeTrack.frameCount) return null;
    const clamped = Math.max(activeTrack.startTimeS, Math.min(activeTrack.endTimeS, Number.isFinite(timeS) ? timeS : activeTrack.startTimeS));
    reviewTimeS = clamped;
    reviewMode = true;
    if (resetTemporal) pendingResetTemporal = true;
    syncScrubRange();
    repaint();
    emitChange();
    return samplePlaybackAt(activeTrack, reviewTimeS);
  };

  const loadRecordInternal = (raw, { enterReview = false, preserveOnError = true } = {}) => {
    try {
      const { parsed, playback } = loadDebriefRecord(raw);
      if (!playback.frameCount) {
        throw new Error('Kayıtta geçerli zaman damgalı örnek bulunamadı.');
      }
      showError('');
      activeFlight = typeof raw === 'string'
        ? (raw.trim().startsWith('{') ? JSON.parse(raw) : { format: parsed.format, samples: parsed.samples, debrief: parsed.debrief })
        : raw;
      activeParsed = parsed;
      activeTrack = playback;
      reviewTimeS = playback.startTimeS;
      playing = false;
      syncPlayBtn();
      if (enterReview) {
        reviewMode = true;
        pendingResetTemporal = true;
      }
      panel.hidden = false;
      updateSummary();
      updateBadges();
      renderEvents();
      syncScrubRange();
      repaint();
      emitChange();
      return { ok: true, hasFullPose: playback.hasFullPose, recomputable: parsed.recomputable, startTimeS: playback.startTimeS, endTimeS: playback.endTimeS, frameCount: playback.frameCount };
    } catch (err) {
      showError(err?.message || 'Geçersiz uçuş kaydı dosyası.');
      if (!preserveOnError) {
        activeFlight = null;
        activeParsed = null;
        activeTrack = null;
        panel.hidden = true;
      } else if (activeTrack) {
        panel.hidden = false;
      } else {
        panel.hidden = false;
      }
      return { ok: false, error: err?.message || String(err) };
    }
  };

  const exitReview = () => {
    playing = false;
    reviewMode = false;
    pendingResetTemporal = false;
    syncPlayBtn();
    repaint();
    emitChange();
  };

  const getState = () => {
    const sample = activeTrack ? samplePlaybackAt(activeTrack, reviewTimeS) : null;
    return {
      reviewMode,
      playing,
      reviewTimeS,
      hasFullPose: Boolean(activeTrack?.hasFullPose),
      recomputable: Boolean(activeParsed?.recomputable),
      startTimeS: activeTrack?.startTimeS ?? 0,
      endTimeS: activeTrack?.endTimeS ?? 0,
      frameCount: activeTrack?.frameCount ?? 0,
      sample,
      pendingResetTemporal,
      format: activeParsed?.format ?? null,
    };
  };

  const consumeResetTemporal = () => {
    const v = pendingResetTemporal;
    pendingResetTemporal = false;
    return v;
  };

  const stepReview = (dtSeconds) => {
    if (!reviewMode || !playing || !activeTrack || !activeTrack.frameCount) return;
    const speed = Math.max(0.1, Number(selSpeed?.value) || 1);
    const next = reviewTimeS + Math.max(0, Number(dtSeconds) || 0) * speed;
    if (next >= activeTrack.endTimeS) {
      reviewTimeS = activeTrack.endTimeS;
      playing = false;
      syncPlayBtn();
    } else {
      reviewTimeS = next;
    }
    syncScrubRange();
    repaint();
  };

  // DOM listeners (stored so dispose() removes them cleanly)
  const onControlsChange = () => repaint();
  const onPlayClick = () => {
    if (!activeTrack || !activeTrack.frameCount) return;
    if (!reviewMode) {
      reviewMode = true;
      reviewTimeS = activeTrack.startTimeS;
      pendingResetTemporal = true;
    } else if (reviewTimeS >= activeTrack.endTimeS - 1e-6) {
      reviewTimeS = activeTrack.startTimeS;
      pendingResetTemporal = true;
    }
    playing = !playing;
    syncPlayBtn();
    emitChange();
  };
  const onBackClick = () => {
    if (!activeTrack) return;
    playing = false;
    syncPlayBtn();
    seek(reviewTimeS - 0.1, { resetTemporal: true });
  };
  const onFwdClick = () => {
    if (!activeTrack) return;
    playing = false;
    syncPlayBtn();
    seek(reviewTimeS + 0.1, { resetTemporal: true });
  };
  const onScrubInput = () => {
    playing = false;
    syncPlayBtn();
    seek(Number(scrub.value), { resetTemporal: true });
  };
  const onExitClick = () => exitReview();

  const scrubFromCanvasEvent = (ev) => {
    if (!activeTrack || !activeTrack.frameCount) return;
    const rect = canvas.getBoundingClientRect();
    const plotL = 62;
    const plotW = Math.max(20, rect.width - 72);
    const frac = Math.max(0, Math.min(1, (ev.clientX - rect.left - plotL) / plotW));
    const t = activeTrack.startTimeS + frac * (activeTrack.endTimeS - activeTrack.startTimeS);
    playing = false;
    syncPlayBtn();
    seek(t, { resetTemporal: true });
  };
  const onCanvasDown = (ev) => { scrubbingCanvas = true; scrubFromCanvasEvent(ev); };
  const onCanvasMove = (ev) => { if (scrubbingCanvas) scrubFromCanvasEvent(ev); };
  const onCanvasUp = () => { scrubbingCanvas = false; };

  const onImportChange = async () => {
    const file = inpImport.files?.[0];
    inpImport.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      loadRecordInternal(text, { enterReview: true, preserveOnError: true });
    } catch (err) {
      showError(err?.message || 'Dosya okunamadı.');
    }
  };
  const onCompareChange = async () => {
    const file = inpCompare.files?.[0];
    inpCompare.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const { playback } = loadDebriefRecord(text);
      if (!playback.frameCount) throw new Error('Karşılaştırma kaydında geçerli örnek yok.');
      compareTrack = playback;
      btnCmpClear.hidden = false;
      showError('');
      repaint();
    } catch (err) {
      showError('Karşılaştırma dosyası geçersiz: ' + (err?.message || err));
    }
  };
  const onCompareClear = () => {
    compareTrack = null;
    btnCmpClear.hidden = true;
    repaint();
  };

  const exportButtons = Array.from(panel.querySelectorAll('button[data-format]'));
  const exportHandlers = exportButtons.map(button => {
    const fn = () => {
      if (!activeFlight && !activeTrack) return;
      const rawSamples = Array.isArray(activeFlight?.samples) ? activeFlight.samples : activeTrack.frames;
      const csv = button.dataset.format === 'csv';
      // Export raw unmodified original samples only (NEVER interpolated visual values).
      const blob = new Blob([csv ? blackboxCsv(rawSamples) : JSON.stringify(activeFlight)], {
        type: csv ? 'text/csv;charset=utf-8' : 'application/json',
      });
      const ct = Number.isFinite(activeTrack?.debrief?.contactTime)
        ? activeTrack.debrief.contactTime.toFixed(1)
        : Number.isFinite(activeFlight?.contactTime)
          ? activeFlight.contactTime.toFixed(1)
          : 'kayit';
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `SuperNova-ucus-${ct}${csv ? '.csv' : '.json'}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    };
    if (typeof button.addEventListener === 'function') button.addEventListener('click', fn);
    else button.onclick = fn;
    return [button, fn];
  });

  if (typeof controls.addEventListener === 'function') controls.addEventListener('change', onControlsChange);
  else controls.onchange = onControlsChange;
  if (hasDomReview) {
    btnPlay.addEventListener('click', onPlayClick);
    btnBack.addEventListener('click', onBackClick);
    btnFwd.addEventListener('click', onFwdClick);
    scrub.addEventListener('input', onScrubInput);
    btnExit.addEventListener('click', onExitClick);
    canvas.addEventListener?.('pointerdown', onCanvasDown);
    window.addEventListener?.('pointermove', onCanvasMove);
    window.addEventListener?.('pointerup', onCanvasUp);
    inpImport.addEventListener('change', onImportChange);
    inpCompare.addEventListener('change', onCompareChange);
    btnCmpClear.addEventListener('click', onCompareClear);
  }

  const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(repaint) : null;
  resizeObserver?.observe(panel);

  const display = event => {
    if (!event || (Array.isArray(event.samples) && event.samples.length === 0)) {
      if (!reviewMode) {
        activeFlight = null;
        activeParsed = null;
        activeTrack = null;
        compareTrack = null;
        if (btnCmpClear) btnCmpClear.hidden = true;
        showError('');
        panel.hidden = true;
      }
      return;
    }
    loadRecordInternal(event, { enterReview: false, preserveOnError: true });
  };

  display.openDrawer = () => {
    panel.hidden = false;
    updateSummary();
    updateBadges();
    repaint();
  };
  display.loadFileText = (text) => loadRecordInternal(text, { enterReview: true, preserveOnError: true });
  display.openReview = (raw) => loadRecordInternal(raw, { enterReview: true, preserveOnError: true });
  display.seek = seek;
  display.exitReview = exitReview;
  display.stepReview = stepReview;
  display.getState = getState;
  display.consumeResetTemporal = consumeResetTemporal;
  display.dispose = () => {
    resizeObserver?.disconnect();
    controls.removeEventListener?.('change', onControlsChange);
    if (hasDomReview) {
      btnPlay.removeEventListener('click', onPlayClick);
      btnBack.removeEventListener('click', onBackClick);
      btnFwd.removeEventListener('click', onFwdClick);
      scrub.removeEventListener('input', onScrubInput);
      btnExit.removeEventListener('click', onExitClick);
      canvas.removeEventListener?.('pointerdown', onCanvasDown);
      window.removeEventListener?.('pointermove', onCanvasMove);
      window.removeEventListener?.('pointerup', onCanvasUp);
      inpImport.removeEventListener('change', onImportChange);
      inpCompare.removeEventListener('change', onCompareChange);
      btnCmpClear.removeEventListener('click', onCompareClear);
    }
    for (const [btn, fn] of exportHandlers) btn.removeEventListener?.('click', fn);
  };

  return display;
}
