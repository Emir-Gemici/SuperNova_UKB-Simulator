import { RUNWAY_SPEC } from './sim_airfield.js';
import { GEAR_TYPES, computeIsaAtmosphere } from './sim_airframe_calc.js';

const shortRunwayStart = RUNWAY_SPEC.departureNorth - 80;
export const SCENARIOS = [
  { id: 'free', scope: 'civil', label: 'Serbest Uçuş', preset: 'runway', brief: 'Pistte veya havada başlayın. İnişte uçuş özetinizi inceleyin.' },
  { id: 'takeoff', scope: 'civil', label: 'Kalkış & Güvenli Tırmanış', preset: 'runway', brief: 'Gaz sıfırken ARM seçin. Pist ekseninde hızlanıp kanatlar yataya yakınken 30 m üzerine tırmanın.' },
  { id: 'eight', scope: 'civil', label: 'Yer Gözlemcisi (LOS) · Sekiz Çizme', preset: 'los_fig8', brief: 'Renkli kapılardan sırayla geçin. Uçak size döndüğünde kanat uçlarını izleyin.' },
  { id: 'stall', scope: 'civil', label: 'Stall & CH5 Stabilize Kurtarma', preset: 'stall_drill', brief: 'Gazı azaltıp burnu çekin. Stall uyarısında burnu indirin, gaz verin ve CH5 ile SELF_LEVELLED seçin.' },
  { id: 'landing', scope: 'civil', label: 'Pist Yaklaşması & Yumuşak İniş', preset: 'approach', brief: 'Pist orta çizgisini izleyin. Teker koyarken alçalma hızını azaltın.' },
  { id: 'combat', scope: 'legacy_competition', label: 'Teknofest Savaşan İHA · Hedef Takip & Kilitlenme', preset: 'combat_lock', brief: 'Kaçınan rakip İHA\'yı HUD Kilit kutusunda kesintisiz 4,0 saniye tutun. Mesafe 20–130 m, görüş açısı ±10° yanal / ±8° düşey.' },
  { id: 'level', scope: 'civil', label: 'İrtifa ve İstikamet Koruma', preset: 'airborne', brief: 'Sabit kapıların gösterdiği kuzey koridorunda 4 saniye uçun. Hedef irtifa 60 m, yanal ve düşey tolerans 5 m, istikamet toleransı 8°.' },
  { id: 'dead_stick', scope: 'civil', field: true, label: 'Motorsuz Acil İniş', preset: 'approach', fault: '0,0', brief: 'Motorlar kesildi. Süzülüş hızını tutup piste inin.' },
  { id: 'hand_launch_drill', scope: 'civil', field: true, label: 'Elden Fırlatma ve Tırmanış', preset: 'hand_launch_drill', brief: 'Stall olmadan kuzey doğrultusunda 20 metreye tırmanın.' },
  { id: 'deep_stall_recovery', scope: 'civil', field: true, label: 'T-Kuyruk Derin Stall Kurtarması', preset: 'deep_stall', tailType: 't_tail', brief: 'Kuyruk gölgelenmesinden çıkın, hız ve kanat seviyesini geri kazanın.' },
  { id: 'single_engine_circuit', scope: 'civil', field: true, label: 'Tek Motorla Meydan Turu', preset: 'airborne', twin: true, fault: '0,1', brief: 'Sol motor kesildi. Kapıları sırayla geçip piste inin.' },
  { id: 'single_engine_approach', scope: 'civil', field: true, label: 'Motor Arızası — Tek Motor Yaklaşma', preset: 'approach',
    twin: true, tailType: 'v_tail', brokenLeftProp: true,
    brief: 'Sol pervane kırık. Yön trimini ayarlayıp tek motorla pist ekseninde alçalın.' },
  { id: 'short_field_rto', scope: 'civil', field: true, label: 'Yüksek İrtifa Kısa Pist Kalkışı & İptal (RTO)',
    preset: { north: shortRunwayStart, padSpawn: true }, weather: { fieldElevationM: 1800, airTempC: 35 },
    brief: '80 m pist mevcut. Gaz sıfırken ARM edin. Hız yetersizse gazı kesip pistte durun.' },
];

export const CIVIL_SCENARIOS = Object.freeze(SCENARIOS.filter(s => s.scope === 'civil'));

export function getScenariosForScope(scope = 'all') {
  return scope === 'civil' ? CIVIL_SCENARIOS : SCENARIOS;
}

/**
 * Reconciled stall recovery completion & training rubric criteria (VALIDATION_REPORT.md §4).
 * Technical/educational rationale:
 *  - holdSeconds (1.5 s = 90 fixed 60 Hz ticks): >3x longitudinal short-period oscillation
 *    for a 1.4 m / 5.5 kg UAV, rejecting 1-tick zero-crossing transients while remaining
 *    distinct from T-tail deep_stall_recovery's 3.0 s deep-wake exit requirement.
 *  - maxBankDeg (20°): wings-level controlled recovery (consistent with deep_stall_recovery).
 *  - minVerticalSpeedMs (0.25 m/s): strictly positive climb, rejecting 0 m/s marginal bounces.
 *  - maxTrainingAltLossM (< 60 m) & minTrainingPassScore (>= 80): separates physical airborne
 *    recovery from meeting the civil training rubric.
 */
export const STALL_RECOVERY_CRITERIA = Object.freeze({
  requiredFcState: 2,
  minStallMarginMs: 3.0,
  minVerticalSpeedMs: 0.25,
  maxBankDeg: 20,
  holdSeconds: 1.5,
  maxTrainingAltLossM: 60,
  minTrainingPassScore: 80,
});

/**
 * Single source of truth for stall & deep-stall educational guidance shared by
 * HUD (sim_renderer.js) and flight coach (sim_scenarios.js / sim_ui.js).
 * Respects angle-of-attack sign (positive vs negative stall) and live thrust availability.
 */
export function evaluateStallWarning(simState, { scenarioId = null } = {}) {
  const status = simState?.status || {};
  const vel = simState?.velocity || {};
  const aero = simState?.aero || {};
  const prop = simState?.propulsion || {};
  const dmg = simState?.damage || {};
  const fc = simState?.fc || {};

  const onGround = Boolean(status.onGround);
  const crashed = Boolean(status.crashed);
  const stalled = Boolean(status.stalled);
  const deepStall = !onGround && !crashed && Number(aero.deepStallFactor ?? 0) > 0.35;

  const fcState = Number.isFinite(Number(fc.state)) ? Number(fc.state) : null;
  const fcStateName = typeof fc.stateName === 'string' ? fc.stateName : '';
  const isFailsafe = fc.failsafe === true || fc.lostComms === true || fcState === 10 || fcStateName === 'FAILSAFE';
  const isWaitingToDisarm = !isFailsafe && (fcState === 5 || fcStateName === 'WAITING_TO_DISARM');
  const isDisarmed = !isFailsafe && !isWaitingToDisarm && (
    fcState === 9 ||
    fcStateName === 'DISARMED' ||
    (fcState === null && fc.armed === false)
  );
  const fcLockedOut = isFailsafe || isWaitingToDisarm || isDisarmed || (fcState !== null && fcState >= 5);

  let hardwareMotorsAvailable;
  if (scenarioId === 'dead_stick' || prop.batteryDepleted === true || dmg.battery === 'depleted') {
    hardwareMotorsAvailable = false;
  } else if (Array.isArray(prop.effectiveMotorFactors)) {
    hardwareMotorsAvailable = prop.effectiveMotorFactors.some(f => Number(f) > 0.001);
  } else if (Array.isArray(prop.motorFactors)) {
    const count = prop.motorCount === 1 ? 1 : prop.motorFactors.length;
    const factorsOk = prop.motorFactors.slice(0, count).some(f => Number(f) > 0.001);
    const motorsDestroyed = prop.motorCount === 1
      ? (dmg.motorL !== undefined && dmg.motorL !== 'ok')
      : (dmg.motorL !== undefined && dmg.motorL !== 'ok' && dmg.motorR !== undefined && dmg.motorR !== 'ok');
    hardwareMotorsAvailable = factorsOk && !motorsDestroyed;
  } else if (typeof prop.thrustAvailable === 'boolean') {
    hardwareMotorsAvailable = prop.thrustAvailable;
  } else {
    hardwareMotorsAvailable = true;
  }

  let thrustAvailable;
  if (fcLockedOut || !hardwareMotorsAvailable) {
    thrustAvailable = false;
  } else if (typeof prop.thrustAvailable === 'boolean') {
    thrustAvailable = prop.thrustAvailable;
  } else {
    thrustAvailable = true;
  }

  const powerLockReason = thrustAvailable
    ? 'powered'
    : (!hardwareMotorsAvailable || isFailsafe)
      ? 'unpowered'
      : isWaitingToDisarm
        ? 'waiting_to_disarm'
        : isDisarmed
          ? 'disarmed'
          : 'unpowered';

  if (onGround || crashed || (!stalled && !deepStall)) {
    return {
      active: false,
      kind: 'none',
      direction: 0,
      thrustAvailable,
      powerLockReason,
      hudText: '',
      coachText: '',
    };
  }

  const rawDir = status.stallDir;
  const aoaDeg = Number(vel.aoaDeg);
  const direction = (rawDir === -1 || rawDir === 1)
    ? rawDir
    : (Number.isFinite(aoaDeg) && aoaDeg < 0 ? -1 : 1);

  let kind;
  let text;
  if (deepStall && direction >= 0) {
    kind = thrustAvailable ? 'deep_stall' : 'deep_stall_unpowered';
    if (thrustAvailable) {
      text = 'DERİN STALL (T-KUYRUK) — BURNU İNDİR + GAZ VER!';
    } else if (powerLockReason === 'waiting_to_disarm') {
      text = 'DERİN STALL (T-KUYRUK · GAZ KİLİDİ) — BURNU İNDİR (DISARM + GAZ %0)!';
    } else if (powerLockReason === 'disarmed') {
      text = 'DERİN STALL (T-KUYRUK · DISARMED) — BURNU İNDİR, SÜZÜLÜŞE DÖN!';
    } else {
      text = 'DERİN STALL (T-KUYRUK · MOTORSUZ) — BURNU İNDİR, SÜZÜLÜŞ HIZINA DÖN!';
    }
  } else if (direction < 0) {
    kind = thrustAvailable ? 'negative_powered' : 'negative_unpowered';
    if (thrustAvailable) {
      text = 'NEGATİF STALL UYARISI — İTİŞİ BIRAK / BURNU TOPLA + GAZ VER!';
    } else if (powerLockReason === 'waiting_to_disarm') {
      text = 'NEGATİF STALL UYARISI (GAZ KİLİDİ) — İTİŞİ BIRAK / BURNU TOPLA (DISARM + GAZ %0)!';
    } else if (powerLockReason === 'disarmed') {
      text = 'NEGATİF STALL UYARISI (DISARMED) — İTİŞİ BIRAK / BURNU TOPLA, SÜZÜLÜŞE DÖN!';
    } else {
      text = 'NEGATİF STALL UYARISI (MOTORSUZ) — İTİŞİ BIRAK / BURNU TOPLA, SÜZÜLÜŞE DÖN!';
    }
  } else {
    kind = thrustAvailable ? 'positive_powered' : 'positive_unpowered';
    if (thrustAvailable) {
      text = 'STALL UYARISI — BURNU İNDİR + GAZ VER!';
    } else if (powerLockReason === 'waiting_to_disarm') {
      text = 'STALL UYARISI (GAZ KİLİDİ) — BURNU İNDİR, SÜZÜLÜŞE DÖN (DISARM + GAZ %0)!';
    } else if (powerLockReason === 'disarmed') {
      text = 'STALL UYARISI (DISARMED) — BURNU İNDİR, SÜZÜLÜŞE DÖN!';
    } else {
      text = 'STALL UYARISI (MOTORSUZ) — BURNU İNDİR, SÜZÜLÜŞ HIZINA DÖN!';
    }
  }

  return {
    active: true,
    kind,
    direction,
    thrustAvailable,
    powerLockReason,
    hudText: text,
    coachText: text,
  };
}

export function lessonAircraftOverrides(spec, params) {
  const changes = {};
  if (spec.tailType && params.tailType !== spec.tailType) changes.tailType = spec.tailType;
  if (spec.twin && params.motorCount !== 2) changes.motorLayout = 'twin_wing';
  if (spec.weather) {
    Object.assign(changes, spec.weather);
    if (params.gearType === 'belly_handlaunch') {
      changes.gearType = 'tricycle';
      if (params.aeroMode === 'manual') changes.gearHeightM = GEAR_TYPES.tricycle.gearHeightM;
    }
    if (params.aeroMode === 'manual') {
      changes.aeroMode = 'manual';
      changes.rho = computeIsaAtmosphere(spec.weather.fieldElevationM, spec.weather.airTempC).rho;
    }
  }
  return changes;
}

/**
 * Deterministic C^inf closed evasive figure-8 racetrack with speed modulation and
 * vertical weaving for the Teknofest opponent UAV, starting offset & climbing
 * (+21.8° az, +10.5° el, ~71 m ahead) so hands-off flight cannot lock on.
 */
function targetPosAt(tSec, refCruiseMs = 24) {
  const vBase = Math.max(16, Math.min(36, (Number(refCruiseMs) || 24) * 0.94));
  const w = vBase / 145;
  const ph = w * (tSec + (0.14 / 0.32) * (1 - Math.cos(0.32 * tSec)));
  const north = -55 + 125 * Math.sin(ph);
  const east = 26 + 68 * Math.sin(2 * ph);
  const up = 97 + 14 * Math.sin(1.5 * ph);
  return [north, east, up];
}

function evalTargetUav(tSec, refCruiseMs = 24) {
  const h = 0.02;
  const p = targetPosAt(tSec, refCruiseMs);
  const pm = targetPosAt(tSec - h, refCruiseMs);
  const pp = targetPosAt(tSec + h, refCruiseMs);
  const v = [(pp[0] - pm[0]) / (2 * h), (pp[1] - pm[1]) / (2 * h), (pp[2] - pm[2]) / (2 * h)];
  const a = [(pp[0] - 2 * p[0] + pm[0]) / (h * h), (pp[1] - 2 * p[1] + pm[1]) / (h * h), (pp[2] - 2 * p[2] + pm[2]) / (h * h)];
  const horiz = Math.hypot(v[0], v[1]);
  const yawDeg = ((Math.atan2(v[1], v[0]) * 180) / Math.PI + 360) % 360;
  const pitchDeg = (Math.atan2(v[2], Math.max(1e-3, horiz)) * 180) / Math.PI;
  // Lateral centripetal acceleration in world horizontal plane (rightward positive)
  const aLat = (v[0] * a[1] - v[1] * a[0]) / Math.max(1, horiz);
  const rollDeg = Math.max(-55, Math.min(55, (Math.atan2(aLat, 9.80665) * 180) / Math.PI));
  return { north: p[0], east: p[1], up: p[2], yawDeg, pitchDeg, rollDeg, propRpm: 6800 };
}

function figureEight() {
  // Two lobes with the same intersection and opposite turn directions.
  return Array.from({ length: 12 }, (_, i) => {
    const t = (i + 1) * Math.PI / 6;
    return {
      north: -40 + 100 * Math.sin(t), east: 35 + 48 * Math.sin(2 * t),
      up: 45, yawDeg: Math.atan2(96 * Math.cos(2 * t), 100 * Math.cos(t)) * 180 / Math.PI,
      radiusM: 12, active: i === 0, passed: false,
    };
  });
}

function crossedGate(a, b, gate) {
  const angle = gate.yawDeg * Math.PI / 180;
  const n = Math.cos(angle), e = Math.sin(angle);
  const along = p => (p.north - gate.north) * n + (p.east - gate.east) * e;
  const start = along(a), end = along(b);
  if (start >= 0 || end < 0) return false;
  const t = -start / (end - start);
  const cross = -(a.north + t * (b.north - a.north) - gate.north) * e
    + (a.east + t * (b.east - a.east) - gate.east) * n;
  return Math.hypot(cross, a.up + t * (b.up - a.up) - gate.up) <= gate.radiusM;
}

function angleDiffDeg(a, b) {
  let d = ((a - b + 540) % 360) - 180;
  if (d < -180) d += 360;
  return d;
}

function lateralOffsetFromSpawn(pose, startNorth, startEast, startYawDeg) {
  const rad = (startYawDeg * Math.PI) / 180;
  const dN = pose.north - startNorth;
  const dE = pose.east - startEast;
  return -dN * Math.sin(rad) + dE * Math.cos(rad);
}

function alongOffsetFromSpawn(pose, startNorth, startEast, startYawDeg) {
  const rad = (startYawDeg * Math.PI) / 180;
  const dN = pose.north - startNorth;
  const dE = pose.east - startEast;
  return dN * Math.cos(rad) + dE * Math.sin(rad);
}

export class FlightLesson {
  constructor(id, state, bestGlideMs = state.velocity.airspeedMs, refCruiseMs = state.velocity.airspeedMs || 24) {
    this.lesson = SCENARIOS.find(s => s.id === id) || SCENARIOS[0];
    this.refCruiseMs = Number.isFinite(refCruiseMs) && refCruiseMs > 5 ? refCruiseMs : 24;
    this.gates = id === 'eight' ? figureEight() : [];
    if (id === 'level') {
      this.gates = [50, 100, 150].map((north, i) => ({north, east: 0, up: 60, yawDeg: 0, radiusM: 5, active: i === 0, passed: false}));
    }
    this.startNorth = Number.isFinite(state.pose?.north) ? state.pose.north : 0;
    this.startEast = Number.isFinite(state.pose?.east) ? state.pose.east : 0;
    this.startUp = state.pose.up;
    this.startYawDeg = Number.isFinite(state.pose?.yawDeg) ? state.pose.yawDeg : 0;
    this.startGroundUp = Number.isFinite(state.pose?.agl) ? (state.pose.up - state.pose.agl) : 0;
    this.stallMinUp = state.pose.up;
    this.outcome = '';
    this.passed = false;
    this.bestGlideMs = bestGlideMs;
    this.glideTime = this.glideInBand = 0;
    if (id === 'single_engine_circuit') {
      this.gates = [[100, 0, 55, 0], [120, -100, 55, -90], [-125, -120, 50, 180],
        [-230, -55, 32, 90], [-150, 0, 12, 0]].map(([north, east, up, yawDeg], i) =>
          ({ north, east, up, yawDeg, radiusM: 25, active: i === 0, passed: false }));
    }
    this.previous = state.pose;
    this.gate = 0;
    this.stallSeen = false;
    this.hold = 0;
    if (id === 'short_field_rto') this.takeoffPhase = 'roll';
    this.combatTimeS = 0;
    this.lockProgressS = 0;
    this.lockGraceS = 0;
    this.lockInBox = false;
    this.locked = false;
    this.targetUav = id === 'combat' ? evalTargetUav(0, this.refCruiseMs) : null;
    this.targetDistM = this.targetUav
      ? Math.hypot(
        this.targetUav.north - state.pose.north,
        this.targetUav.east - state.pose.east,
        this.targetUav.up - state.pose.up
      )
      : 75;
    this.peak = state.pose.up;
    this.score = 0;
    this.summary = '';
    this.coach = this.lesson.brief;
  }

  objects() {
    if (this.lesson.id === 'combat') {
      return {
        gates: [],
        targetPoint: this.targetUav,
        targetUav: this.targetUav,
        lockInfo: {
          active: true,
          inBox: this.lockInBox,
          progressS: this.lockProgressS,
          requiredS: 4.0,
          distanceM: this.targetDistM,
          locked: this.locked,
        },
      };
    }
    const threshold = ['landing', 'dead_stick', 'single_engine_circuit', 'single_engine_approach'].includes(this.lesson.id) ? { north: -100, east: 0, up: 0 } : null;
    return { gates: this.gates, targetPoint: this.gates[this.gate] ?? threshold };
  }

  finish(message, score, s) {
    this.score = Math.max(0, Math.min(100, Math.round(score)));
    this.summary = message + ' · ' + this.score + '/100 puan · ' +
      s.status.flightTimeS.toFixed(1) + ' sn · En yüksek irtifa ' + this.peak.toFixed(1) + ' m';
    this.coach = message;
  }

  stepFieldLesson(s, dt) {
    const {status, pose, performance, velocity} = s;
    const {id} = this.lesson;
    const event = status.landingEvent;
    if (this.lesson.fault) {
      const factors = s.propulsion.motorFactors;
      const correct = this.lesson.twin ? s.propulsion.motorCount === 2 && factors[0] === 0 && factors[1] === 1 :
        factors.slice(0, s.propulsion.motorCount).every(factor => factor === 0);
      if (!correct) {
        this.finish('Dersin motor arızası uygulanamadı', 0, s);
        return;
      }
    }
    if (id === 'dead_stick') {
      const target = this.bestGlideMs;
      if (!status.onGround && pose.up > 6) {
        this.glideTime += dt;
        if (Math.abs(velocity.airspeedMs - target) <= 0.15 * target) this.glideInBand += dt;
      }
      this.score = Math.floor(60 * this.glideInBand / Math.max(1, this.glideTime));
      this.coach = 'Motorlar kapalı · En iyi süzülüş ' + target.toFixed(1) + ' m/s · Piste yaklaşın.';
      if (event) this.finish(event.onRunway ? 'Motorsuz pist inişi' : 'Pist dışına iniş', event.onRunway ?
        this.score + (event.grade === 'soft' ? 40 : 20) : 0, s);
    } else if (id === 'hand_launch_drill') {
      if (status.stalled || event) { this.finish('Güvenli tırmanış kesildi', 0, s); return; }
      const relAlt = pose.up - this.startGroundUp;
      const lateral = lateralOffsetFromSpawn(pose, this.startNorth, this.startEast, this.startYawDeg);
      const track = Math.abs(angleDiffDeg(velocity.groundTrackDeg, this.startYawDeg));
      const stable = !status.onGround && relAlt >= 20 && Math.abs(lateral) < 18 && track < 12 &&
        Math.abs(pose.rollDeg) < 15 && velocity.verticalSpeedMs >= 0 && performance.stallMarginMs > 1;
      this.hold = stable ? this.hold + dt : 0;
      this.score = Math.min(90, Math.floor(2 * Math.max(0, relAlt) + 15 * this.hold));
      if (this.hold >= 3) this.finish('Kalkış ve kuzey rotası tamamlandı', 100, s);
    } else if (id === 'deep_stall_recovery') {
      if (s.aero.tailType !== 't_tail') { this.finish('Bu ders T-kuyruk gerektirir', 0, s); return; }
      if (event) { this.finish('Havada kurtarma tamamlanamadı', 0, s); return; }
      this.stallSeen ||= s.aero.deepStallFactor >= 0.45;
      const recovered = this.stallSeen && !status.stalled && !status.onGround && s.aero.deepStallFactor < 0.1 &&
        performance.stallMarginMs > 2 && Math.abs(pose.rollDeg) < 20 && velocity.verticalSpeedMs > -1;
      this.hold = recovered ? this.hold + dt : 0;
      this.score = this.stallSeen ? Math.min(95, 40 + Math.floor(20 * this.hold)) : 0;
      if (this.hold >= 3) this.finish('T-kuyrukta kontrollü uçuş geri kazanıldı', 100, s);
    } else if (id === 'single_engine_approach') {
      if (s.damage.motorL !== 'prop_strike' || s.damage.motorR !== 'ok' || s.propulsion.motorCount !== 2 || s.aero.tailType !== 'v_tail') {
        this.finish('Tek motorlu V-kuyruk yaklaşması sürdürülemedi', 0, s);
        return;
      }
      if (!event) {
        const trackError = Math.abs((velocity.groundTrackDeg + 540) % 360 - 180);
        const stable = !status.onGround && !status.stalled && pose.up < 35 && Math.abs(pose.east) < 18 &&
          Math.abs(pose.rollDeg) < 12 && trackError < 10 && Math.abs(velocity.sideslipDeg) < 6 &&
          velocity.verticalSpeedMs < 0 && velocity.verticalSpeedMs > -4 && performance.stallMarginMs > 1 &&
          Math.abs(s.surfaces.yawTrim) >= 0.01 && s.surfaces.motor2ThrustN > 0.5;
        this.hold = stable ? this.hold + dt : 0;
        this.trimmedApproach ||= this.hold >= 2;
        this.coach = this.trimmedApproach ? 'Trim dengeli · Pist orta çizgisine teker koyun.' :
          'Yön trimini sağ motora doğru ayarlayın · Kayma ' + velocity.sideslipDeg.toFixed(1) + '° · 35 m altında 2 sn dengeli alçalın.';
      } else {
        const ok = this.trimmedApproach && event.onRunway;
        this.finish(ok ? 'Tek motorla dengeli yaklaşma ve iniş tamamlandı' :
          (event.onRunway ? 'İnişten önce dengeli trim kurulamadı' : 'Pist dışına iniş'), ok ? (event.grade === 'soft' ? 100 : 80) : 0, s);
      }
    } else if (id === 'short_field_rto') {
      this.stepShortField(s);
    } else if (id === 'single_engine_circuit') {
      const gate = this.gates[this.gate];
      if (gate && !status.onGround && !status.stalled && Math.abs(pose.rollDeg) < 35 &&
          Math.abs(velocity.sideslipDeg) < 15 && crossedGate(this.previous, pose, gate)) {
        gate.passed = true;
        gate.active = false;
        this.gate++;
        if (this.gates[this.gate]) this.gates[this.gate].active = true;
      }
      this.score = this.gate * 16;
      this.coach = this.gate < this.gates.length ? 'Tek motor · Koordineli uçuşla kapı ' + (this.gate + 1) + '/5' :
        'Meydan turu tamam · Pist orta çizgisine inin.';
      if (event) {
        const completed = event.onRunway && this.gate === this.gates.length;
        this.finish(completed ? 'Tek motorla meydan turu ve iniş tamamlandı' : 'Meydan turu eksik veya pist dışı',
          completed ? (event.grade === 'soft' ? 100 : 85) : 0, s);
      }
    }
  }

  stepShortField(s) {
    const { pose, velocity, status, surfaces } = s;
    const along = alongOffsetFromSpawn(pose, this.startNorth, this.startEast, this.startYawDeg);
    const lateral = lateralOffsetFromSpawn(pose, this.startNorth, this.startEast, this.startYawDeg);
    const remaining = 80 - along;
    const relAlt = pose.up - this.startGroundUp;
    const rotation = 1.15 * status.stallSpeed1gMs;
    const airborne = !status.onGround && pose.up > this.startUp + 0.5;
    if (this.takeoffPhase !== 'climb' && (!status.onRunway || along < -1)) {
      this.finish('Kısa pist sınırı aşıldı', 0, s);
      return;
    }
    if (this.takeoffPhase === 'roll') {
      this.rollStarted ||= velocity.groundspeedMs >= 5 && surfaces.throttle > 0.2;
      if ((this.rollStarted && surfaces.throttle < 0.08) || (remaining <= 40 && velocity.airspeedMs < 0.8 * rotation)) {
        this.takeoffPhase = 'abort';
      } else if (airborne) {
        if (velocity.airspeedMs < rotation || status.stalled) {
          this.finish('Kalkış hızı kazanılmadan yerden kesilme', 0, s);
          return;
        }
        this.takeoffPhase = 'climb';
      }
    }
    if (this.takeoffPhase === 'abort') {
      this.coach = 'Kalkışı iptal edin · Gazı kesin ve frenleyin · Kalan pist ' + Math.round(remaining) + ' m';
      if (airborne) this.finish('İptal kararından sonra yerden kesilme', 0, s);
      else if (status.onGround && velocity.groundspeedMs < 0.5 && surfaces.throttle < 0.08) {
        this.finish('Kalkış iptal edildi · Pist içinde duruldu', 100, s);
      }
    } else if (this.takeoffPhase === 'climb') {
      this.coach = 'Pist doğrultusunu koruyup 15 metreye tırmanın.';
      if (status.onGround || status.landingEvent || status.stalled) this.finish('Güvenli tırmanış kesildi', 0, s);
      else if (relAlt >= 15 && velocity.verticalSpeedMs > 0 && Math.abs(pose.rollDeg) < 15 &&
        Math.abs(lateral) < 18 && s.performance.stallMarginMs > 1) this.finish('Kısa pist kalkışı tamamlandı', 100, s);
    } else if (!s.fc.armed && !this.rollStarted) {
      this.coach = this.lesson.brief;
    } else {
      this.coach = 'Kalan pist ' + Math.round(remaining) + ' m · Kalkış hızı ' + rotation.toFixed(1) +
        ' m/s · Yarı pistte ' + (0.8 * rotation).toFixed(1) + ' m/s altında iptal edin.';
    }
  }

  step(s, dt) {
    const dtSafe = Number.isFinite(dt) && dt > 0 ? dt : 0;
    dt = dtSafe;
    if (s.status.impact?.kind === 'building') {
      if (!this.buildingCrashScored) {
        this.peak = Math.max(this.peak, s.pose.up);
        this.finish(s.status.crashReason, 0, s);
        this.buildingCrashScored = true;
      }
      return;
    }
    if (this.summary) return;
    const { status, pose, performance, velocity } = s;
    this.peak = Math.max(this.peak, pose.up);
    const id = this.lesson.id;
    const event = status.landingEvent;
    if (this.lesson.field && (status.crashed || event?.grade === 'crash')) {
      this.finish(this.lesson.label + ' · KIRIM' + (status.crashReason ? ' · ' + status.crashReason : ''), 0, s);
      return;
    }
    if (event && (id === 'landing' || id === 'free' || status.crashed)) {
      const label = { soft: 'YUMUŞAK İNİŞ ✓', hard: 'SERT İNİŞ ⚠', crash: 'KIRIM' }[event.grade];
      const missedRunway = id === 'landing' && !event.onRunway;
      this.finish(label + ' · ' + (event.onRunway ? 'Pist' : 'Çim · Pist dışı') + ' · Vz ' +
        event.verticalSpeedMs.toFixed(1) + ' m/s · Merkez sapması ' + event.centerlineOffsetM.toFixed(1) + ' m',
      event.grade === 'crash' || missedRunway ? 0 : 100 - 9 * event.verticalSpeedMs - event.centerlineOffsetM, s);
      return;
    }
    if (status.crashed) {
      this.outcome = 'failed';
      this.passed = false;
      this.finish(status.crashReason || 'KIRIM', 0, s);
      return;
    }
    this.coach = this.lesson.brief;
    if (this.lesson.field) {
      this.stepFieldLesson(s, dt);
    } else if (id === 'eight') {
      const gate = this.gates[this.gate];
      if (crossedGate(this.previous, pose, gate)) {
        gate.active = false;
        gate.passed = true;
        this.gate++;
        this.score = Math.round(100 * this.gate / this.gates.length);
        if (this.gate === this.gates.length) this.finish('Sekiz çizme tamamlandı', 100, s);
        else this.gates[this.gate].active = true;
      }
      if (!this.summary) this.coach = 'Sıradaki kapı ' + (this.gate + 1) + ' / ' + this.gates.length;
    } else if (id === 'takeoff') {
      const relAlt = pose.up - this.startGroundUp;
      const lateralErr = Math.abs(lateralOffsetFromSpawn(pose, this.startNorth, this.startEast, this.startYawDeg));
      this.score = Math.min(95, Math.floor(Math.max(0, pose.up - this.startUp) * 3));
      if (relAlt >= 30 && velocity.verticalSpeedMs > 0 && Math.abs(pose.rollDeg) < 15 && performance.stallMarginMs > 2) {
        this.finish('Güvenli tırmanış tamamlandı', 100 - Math.min(25, lateralErr), s);
      }
    } else if (id === 'stall') {
      this.stallMinUp = Math.min(this.stallMinUp, pose.up);
      if (status.crashed || status.onGround || event) {
        this.outcome = 'failed';
        this.passed = false;
        this.finish(
          status.crashed
            ? 'Stall kurtarması başarısız · KIRIM'
            : 'Stall kurtarması başarısız · Yer teması',
          0,
          s
        );
        return;
      }
      this.stallSeen ||= status.stalled;
      if (this.stallSeen) {
        const c = STALL_RECOVERY_CRITERIA;
        const recoveredNow = !status.onGround && !status.crashed && !status.stalled &&
          s.fc.state === c.requiredFcState &&
          performance.stallMarginMs > c.minStallMarginMs &&
          velocity.verticalSpeedMs > c.minVerticalSpeedMs &&
          Math.abs(pose.rollDeg) < c.maxBankDeg;
        this.hold = recoveredNow ? this.hold + dt : 0;
        this.score = Math.min(79, 40 + Math.floor(25 * Math.min(1, this.hold / c.holdSeconds)));
        this.coach = recoveredNow
          ? 'Kurtarma kararlılığı doğrulanıyor · ' + this.hold.toFixed(1) + ' / ' + c.holdSeconds.toFixed(1) + ' sn · Kanatları düz ve tırmanışı pozitif tutun.'
          : 'CH5 SELF_LEVELLED seçin, kanatları düzeltin (|yatış|<20°), hız marjı >3 m/s ve pozitif tırmanış kurun.';
        if (this.hold >= c.holdSeconds - 1e-9) {
          const altLossM = Math.max(0, this.startUp - Math.min(pose.up, this.stallMinUp));
          const rawScore = Math.max(0, Math.min(100, Math.round(100 - altLossM / 3)));
          const meetsRubric = altLossM < c.maxTrainingAltLossM && rawScore >= c.minTrainingPassScore;
          if (meetsRubric) {
            this.outcome = 'passed';
            this.passed = true;
            this.finish('Stall kurtarması başarılı ✓ · İrtifa kaybı ' + altLossM.toFixed(1) + ' m (< 60 m)', rawScore, s);
          } else {
            this.outcome = 'recovered_below_rubric';
            this.passed = false;
            this.finish(
              'Fiziksel toparlanma sağlandı · Eğitim hedefi sağlanamadı (irtifa kaybı ' + altLossM.toFixed(1) + ' m ≥ 60 m)',
              rawScore,
              s
            );
          }
        }
      }
    } else if (id === 'level') {
      const headingError = Math.abs((pose.yawDeg + 540) % 360 - 180);
      const inBand = !status.onGround && !status.stalled && velocity.airspeedMs > 1 &&
        Math.hypot(pose.up - 60, pose.east) <= 5 && headingError <= 8;
      for (const gate of this.gates) gate.passed = pose.north > gate.north;
      const next = this.gates.findIndex(g => !g.passed);
      this.gate = next < 0 ? this.gates.length : next;
      this.gates.forEach((g, i) => { g.active = i === this.gate; });
      this.hold = inBand ? Math.min(4, this.hold + dt) : 0;
      this.score = Math.floor(this.hold * 25);
      const feedback = inBand ? 'Koridordasın' : headingError > 8 ? 'Kuzey istikametine dön' :
        Math.abs(pose.east) > Math.abs(pose.up - 60) ? 'Kapıların orta çizgisine dön' :
        pose.up < 60 ? '60 metreye tırman' : '60 metreye alçal';
      this.coach = feedback + ' · Hedef irtifa 60 m · ' + this.hold.toFixed(1) + ' / 4,0 sn';
      if (this.hold >= 4 - 1e-9) this.finish('İrtifa ve istikamet korundu', 100, s);
    } else if (id === 'combat') {
      this.combatTimeS += dt;
      this.targetUav = evalTargetUav(this.combatTimeS, this.refCruiseMs);
      const pPos = pose.webglPos ?? [pose.east, pose.up, -pose.north];
      const tPos = [this.targetUav.east, this.targetUav.up, -this.targetUav.north];
      const dx = tPos[0] - pPos[0];
      const dy = tPos[1] - pPos[1];
      const dz = tPos[2] - pPos[2];
      const dist = Math.hypot(dx, dy, dz);
      this.targetDistM = dist;

      const yawRad = (pose.yawDeg * Math.PI) / 180;
      const fwd = pose.forward ?? [Math.sin(yawRad), 0, -Math.cos(yawRad)];
      const rgt = pose.right ?? [Math.cos(yawRad), 0, Math.sin(yawRad)];
      const upv = pose.upVec ?? [0, 1, 0];
      const zFwd = dx * fwd[0] + dy * fwd[1] + dz * fwd[2];
      const xRgt = dx * rgt[0] + dy * rgt[1] + dz * rgt[2];
      const yUp = dx * upv[0] + dy * upv[1] + dz * upv[2];
      const azDeg = (Math.atan2(xRgt, Math.max(1e-6, zFwd)) * 180) / Math.PI;
      const elDeg = (Math.atan2(yUp, Math.max(1e-6, zFwd)) * 180) / Math.PI;

      const inBox = !status.onGround && !status.stalled &&
        zFwd > 0 && dist >= 20 && dist <= 130 && Math.abs(azDeg) <= 10 && Math.abs(elDeg) <= 8;
      this.lockInBox = inBox;
      if (inBox) {
        this.lockGraceS = 0;
        this.lockProgressS = Math.min(4.0, this.lockProgressS + dt);
      } else {
        this.lockGraceS += dt;
        if (this.lockGraceS > 0.15) this.lockProgressS = 0;
      }
      this.score = Math.min(99, Math.floor((this.lockProgressS / 4.0) * 100));
      if (inBox) {
        this.coach = 'Rakip İHA kilit kutusunda · ' + dist.toFixed(0) + ' m · Kilit ' + this.lockProgressS.toFixed(1) + ' / 4,0 sn';
      } else {
        const hint = zFwd <= 0
          ? 'arkada — dön'
          : dist > 130
            ? 'çok uzak — yaklaş'
            : dist < 20
              ? 'çok yakın — mesafe aç'
              : Math.abs(azDeg) >= Math.abs(elDeg)
                ? (azDeg > 0 ? 'sağda' : 'solda')
                : (elDeg > 0 ? 'yukarıda' : 'aşağıda');
        this.coach = 'Rakip İHA ' + hint + ' · ' + dist.toFixed(0) + ' m · Kilit ' + this.lockProgressS.toFixed(1) + ' / 4,0 sn';
      }
      if (this.lockProgressS >= 4.0 - 1e-9) {
        this.locked = true;
        this.finish('KİLİTLENDİ ✓ · Rakip İHA hedef kilidi tamamlandı', 100, s);
      }
    }
    this.previous = pose;
    if (this.summary) return;
    const stallWarn = evaluateStallWarning(s, { scenarioId: id });
    if (stallWarn.active) this.coach = stallWarn.coachText;
    else if (!status.onGround && performance.stallMarginMs < 2) this.coach = 'HIZ DÜŞÜK · ' + this.coach;
    else if (status.headingTowardPilot && !status.onGround) this.coach = 'TERS GELİŞ (UÇAK SANA DÖNÜK) · ' + this.coach;
  }
}
