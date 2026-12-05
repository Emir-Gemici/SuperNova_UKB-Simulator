import { blackboxCsv } from './sim_blackbox.js';
import { parseFlightRecord, createPlaybackTrack } from './sim_session.js';

export function loadDebriefRecord(raw) {
  const parsed = parseFlightRecord(raw);
  return {
    parsed,
    playback: createPlaybackTrack(parsed),
  };
}

const traces = [
  ['tasMs', 'TAS (m/s)', '#79dfc1'],
  ['altitudeM', 'İrtifa (m)', '#8fbafa'],
  ['aoaDeg', 'AoA (°)', '#ffbf73'],
  ['packVoltageV', 'Pil (V)', '#e5df79'],
  ['currentA', 'Paket akımı (A)', '#d5adfc'],
  ['escTemp', 'En sıcak ESC (°C)', '#ff9393'],
];

function draw(canvas, samples, selected) {
  const ctx = canvas.getContext('2d');
  const width = Math.round(canvas.getBoundingClientRect().width);
  if (!ctx || width < 1) return;
  const height = selected.length * 74 + 24, ratio = window.devicePixelRatio || 1;
  canvas.style.height = height + 'px';
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.font = '12px sans-serif';
  const start = samples[0].timeS, end = samples.at(-1).timeS;
  const x = t => 60 + (width - 68) * (t - start) / Math.max(0.01, end - start);
  for (const [i, [key, name, color]] of selected.entries()) {
    const value = row => key === 'packVoltageV' ? (row.packVoltageV ?? row.voltageV) : row[key];
    let min = Infinity, max = -Infinity;
    for (const row of samples) {
      const v = value(row);
      if (Number.isFinite(v)) { min = Math.min(min, v); max = Math.max(max, v); }
    }
    const top = i * 74 + 20;
    ctx.fillStyle = color;
    ctx.fillText(name, 4, top - 5);
    if (!Number.isFinite(min)) { ctx.fillText('Veri yok', 60, top + 28); continue; }
    const low = Math.floor(min), high = Math.max(low + 1, Math.ceil(max));
    ctx.fillText(String(high), 8, top + 11);
    ctx.fillText(String(low), 8, top + 50);
    ctx.strokeStyle = '#455464';
    ctx.strokeRect(60, top, width - 68, 50);
    ctx.strokeStyle = color;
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
  }
  ctx.fillStyle = '#e6f0f5';
  if (!selected.length) { ctx.fillText('Grafik için bir veri seçin.', 4, 16); return; }
  ctx.fillText(start.toFixed(1) + ' sn', 60, height - 7);
  const label = end.toFixed(1) + ' sn';
  ctx.fillText(label, width - ctx.measureText(label).width - 8, height - 7);
}

export function mountDebrief(panel) {
  const canvas = panel.querySelector('canvas');
  canvas.getContext('2d');
  const controls = panel.querySelector('fieldset');
  controls.insertAdjacentHTML('beforeend', traces.map(([key, name], i) =>
    `<label class="sim-check"><input type="checkbox" value="${key}" ${i < 3 ? 'checked' : ''}>${name}</label>`).join(''));
  let flight = null;
  const repaint = () => {
    if (!flight) return;
    const keys = new Set(Array.from(controls.querySelectorAll('input:checked'), input => input.value));
    draw(canvas, flight.samples, traces.filter(([key]) => keys.has(key)));
  };
  controls.onchange = repaint;
  new ResizeObserver(repaint).observe(panel);
  for (const button of panel.querySelectorAll('button[data-format]')) {
    button.onclick = () => {
      if (!flight) return;
      const csv = button.dataset.format === 'csv';
      const blob = new Blob([csv ? blackboxCsv(flight.samples) : JSON.stringify(flight)], {
        type: csv ? 'text/csv;charset=utf-8' : 'application/json',
      });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = 'SuperNova-ucus-' + flight.contactTime.toFixed(1) + (csv ? '.csv' : '.json');
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    };
  }
  return event => {
    flight = event?.samples?.length ? event : null;
    panel.hidden = !flight;
    if (!flight) return;
    const last = event.samples.at(-1);
    const kind = event.kind === 'crash' ? ['Kırım', event.reason].filter(Boolean).join(' · ') : event.reason === 'soft' ? 'Yumuşak iniş' : 'Sert iniş';
    panel.querySelector('output').textContent = kind + ' · ' + event.contactTime.toFixed(1) +
      ' sn · Dikey temas hızı ' + (last.contactSinkMs ?? 0).toFixed(2) + ' m/s · ' + event.samples.length + ' örnek';
    repaint();
  };
}
