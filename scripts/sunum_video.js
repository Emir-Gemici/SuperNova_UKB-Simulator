// Playwright evaluates this function on our local civil origin. Each video
// frame is drawn from the same mesh, map and physics modules as the UI.
async () => {
  const { VTailRenderer } = await import('/sim/sim_renderer.js');
  const { VTailFlightSim } = await import('/sim/sim_physics.js');
  const { AIRFRAME_TEMPLATES } = await import('/sim/sim_airframe_calc.js');
  const { createRteTerrainContextFromData, computeRtePhysicsDataSha256 } = await import('/sim/sim_session.js');
  const { campusTourInput } = await import('/sim/sim_controls.js');
  const gl = document.querySelector('canvas');
  const r = new VTailRenderer(gl, null);
  if (!r.glAvailable) throw Error(String(r.glError || 'WebGL2'));
  const sim = new VTailFlightSim('runway', {
    ...AIRFRAME_TEMPLATES.supernova.params, realismMode: 'pilot', propulsionMode: 'hardware', aeroMode: 'auto',
  });
  r.setResolutionTarget({ width: innerWidth, height: innerHeight });
  r.setGraphicsQuality('advanced');
  r.setAircraftGeometry(sim.getAircraftParams());
  if (!await r.loadRteCampusData()) throw Error(r._rteWarningMsg || 'RTE');
  r.setMap('rte_kulliyesi');
  const deadline = performance.now() + 20000;
  while (!r._rteOrthoTex) {
    if (performance.now() > deadline) throw Error('RTE ground texture');
    await new Promise(requestAnimationFrame);
  }
  const bundle = r.getRtePhysicsDataBundle(), map = r.getRteMapDataDescriptor();
  if (computeRtePhysicsDataSha256({ ...bundle, dataVersion: map.dataVersion }) !== map.physicsDataSha256) {
    throw Error('RTE map integrity');
  }
  sim.setTerrainContext(createRteTerrainContextFromData(bundle));
  sim.reset('runway');
  const canvas = document.createElement('canvas');
  canvas.width = innerWidth;
  canvas.height = innerHeight;
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.scale(innerWidth / 1920, innerHeight / 1080);
  const light = '#f3fbff', mint = '#77f4d6';
  function label(value, x, y, size, weight = 600, color = light, align = 'left') {
    ctx.font = weight + ' ' + size + 'px "Segoe UI", sans-serif';
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(value, x, y);
  }
  const title = {
    A: ['SuperNova', 'Marmara Üniversitesi  /  Recep Tayyip Erdoğan Külliyesi'],
    B: ['Kampüs modeli', map.buildingCount.toLocaleString('tr-TR') + ' bina  •  ' +
      map.obstacleCount.toLocaleString('tr-TR') + ' engel  •  ' + bundle.meta.gridStepM + ' m arazi ızgarası'],
    E: ['Fakülte yerleşkesi', 'Yapı geometrisi ve çevre ayrıntıları'],
    C: ['Kalkış alanı', 'Arazi eğimine göre tekerlek teması'],
    follow: ['Kampüs üzerinde uçuş', 'Sanal pilot  /  Takip kamerası'],
    fpv: ['Pilot görüşü', 'Sanal pilot  /  FPV'],
    wing: ['Kampüs dönüşü', 'Sanal pilot  /  Dış kamera'],
    D: ['SuperNova', 'Sivil uçuş simülatörü  /  v2.0'],
  };
  let lastShot, saved, tick = 0;
  const decimal = value => value.toFixed(1).replace('.', ',');
  window.captureFrame = ({ shot, u, seconds, flightTime }) => {
    const changed = lastShot !== shot;
    const flying = flightTime != null;
    if (changed) {
      r.resetTemporalState();
      r.setDebugCamera(null);
      r.setCameraMode(shot === 'fpv' ? 'fpv' : 'chase');
      if (!flying) {
        if (lastShot === 'wing') sim.reset('runway');
        r.setRteCameraPreset(shot, { frameCampus: true });
        saved = structuredClone(r._debugCamera);
      } else if (shot === 'follow') {
        sim.reset('airborne');
      }
      lastShot = shot;
    }
    if (flying) {
      while (tick < Math.round(flightTime * 60)) {
        sim.setInput(campusTourInput(sim.getState()));
        sim.step(1 / 60);
        tick++;
      }
    }
    const state = sim.getState();
    if (state.status.crashed) throw Error(state.status.crashReason);
    const p = state.pose, pos = p.webglPos;
    if (!flying) {
      const { eye, target, fovDeg } = saved;
      const a = (u - 0.5) * ({ A: 0.27, B: -0.25, E: 0.18, C: -0.26, D: -0.23 })[shot];
      const k = 1 - (u - 0.5) * (shot === 'C' ? 0.04 : 0.13);
      const dx = eye[0] - target[0], dz = eye[2] - target[2];
      r.setDebugCamera({
        eye: [target[0] + k * (dx * Math.cos(a) - dz * Math.sin(a)),
          eye[1], target[2] + k * (dz * Math.cos(a) + dx * Math.sin(a))],
        target, fovDeg,
      });
    } else if (shot !== 'fpv') {
      const h = p.yawDeg * Math.PI / 180;
      const a = shot === 'follow' ? h + 0.38 * (1 - u) : h - 0.58 - 1.55 * u;
      const dist = shot === 'follow' ? 3.1 + 1.0 * u : 3.5;
      r.setDebugCamera({
        eye: [pos[0] - Math.sin(a) * dist, pos[1] + (shot === 'follow' ? 1.15 : 1.55),
          pos[2] + Math.cos(a) * dist],
        target: [pos[0], pos[1] - 0.15, pos[2]], fovDeg: 47,
      });
    }
    if (changed) for (let i = 0; i < 4; i++) r.render(state, 1 / 60, { sceneTimeS: seconds });
    r.render(state, 1 / 30, { sceneTimeS: seconds });
    ctx.drawImage(gl, 0, 0, 1920, 1080);
    const shade = ctx.createLinearGradient(0, 770, 0, 1080);
    shade.addColorStop(0, 'rgba(4,14,26,0)');
    shade.addColorStop(0.78, 'rgba(4,14,26,0.90)');
    shade.addColorStop(1, 'rgba(4,14,26,0.96)');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 770, 1920, 310);
    ctx.fillStyle = '#061829dd';
    ctx.beginPath();
    ctx.roundRect(64, 52, 354, 56, 10);
    ctx.fill();
    label('SUPERNOVA', 88, 89, 24, 750);
    label('SİMÜLASYON', 243, 88, 21, 650, mint);
    const [heading, sub] = title[shot];
    label(heading, 68, 936, 61, 700);
    label(sub, 70, 992, 31, 500, mint);
    if (flying) {
      const data = [
        ['Hava hızı', decimal(state.velocity.airspeedMs) + ' m/s'],
        ['İrtifa (AGL)', decimal(p.agl) + ' m'],
        ['Yatış', decimal(p.rollDeg) + '°'],
        ['Devir', Math.round(state.surfaces.propRpm) + ' dev/dk'],
      ];
      data.forEach(([key, value], i) => {
        const x = 1050 + i * 215;
        label(key, x, 933, 24, 500, mint);
        label(value, x, 979, 33, 650);
      });
    }
    label('© OpenStreetMap contributors (ODbL)  ·  AWS Terrain Tiles  ·  EOX S2 Cloudless 2024 (CC BY 4.0)',
      1852, 1054, 19, 400, '#c5d3e2', 'right');
    return canvas.toDataURL('image/jpeg', 0.955).split(',')[1];
  };
}
