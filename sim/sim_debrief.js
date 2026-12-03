import { blackboxCsv } from './sim_blackbox.js';

const traces = [
  ['tasMs', 'TAS (m/s)', '#79dfc1'],
  ['altitudeM', 'İrtifa (m)', '#8fbafa'],
  ['aoaDeg', 'AoA (°)', '#ffbf73'],
];

function draw(canvas, samples) {
  const ctx = canvas.getContext('2d');
  const width = Math.round(canvas.getBoundingClientRect().width);
  if (!ctx || width < 1) return;
  const height = 246, ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.font = '12px sans-serif';
  const start = samples[0].timeS, end = samples.at(-1).timeS;
  const x = t => 60 + (width - 68) * (t - start) / Math.max(0.01, end - start);
  for (const [i, [key, name, color]] of traces.entries()) {
    let min = Infinity, max = -Infinity;
    for (const row of samples) { min = Math.min(min, row[key]); max = Math.max(max, row[key]); }
    const low = Math.floor(min), high = Math.max(low + 1, Math.ceil(max));
    const top = i * 74 + 20;
    ctx.fillStyle = color;
    ctx.fillText(name, 4, top - 5);
    ctx.fillText(String(high), 8, top + 11);
    ctx.fillText(String(low), 8, top + 50);
    ctx.strokeStyle = '#455464';
    ctx.strokeRect(60, top, width - 68, 50);
    ctx.strokeStyle = color;
    ctx.beginPath();
    samples.forEach((row, j) => {
      const y = top + 50 * (1 - (row[key] - low) / (high - low));
      if (j) ctx.lineTo(x(row.timeS), y);
      else ctx.moveTo(x(row.timeS), y);
    });
    ctx.stroke();
  }
  ctx.fillStyle = '#e6f0f5';
  ctx.fillText(start.toFixed(1) + ' sn', 60, 239);
  const label = end.toFixed(1) + ' sn';
  ctx.fillText(label, width - ctx.measureText(label).width - 8, 239);
}

export function mountDebrief(panel) {
  const canvas = panel.querySelector('canvas');
  canvas.getContext('2d');
  let flight = null;
  const repaint = () => { if (flight) draw(canvas, flight.samples); };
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
