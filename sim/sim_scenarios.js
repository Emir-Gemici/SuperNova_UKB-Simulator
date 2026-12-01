export const SCENARIOS = [
  { id: 'free', label: 'Serbest Uçuş', preset: 'runway', brief: 'Pistte veya havada başlayın. İnişte uçuş özetinizi inceleyin.' },
  { id: 'takeoff', label: 'Kalkış & Güvenli Tırmanış', preset: 'runway', brief: 'Gaz sıfırken ARM seçin. Pist ekseninde hızlanıp kanatlar yataya yakınken 30 m üzerine tırmanın.' },
  { id: 'eight', label: 'Yer Gözlemcisi (LOS) · Sekiz Çizme', preset: 'los_fig8', brief: 'Renkli kapılardan sırayla geçin. Uçak size döndüğünde kanat uçlarını izleyin.' },
  { id: 'stall', label: 'Stall & CH5 Stabilize Kurtarma', preset: 'stall_drill', brief: 'Gazı azaltıp burnu çekin. Stall uyarısında burnu indirin, gaz verin ve CH5 ile SELF_LEVELLED seçin.' },
  { id: 'landing', label: 'Pist Yaklaşması & Yumuşak İniş', preset: 'approach', brief: 'Pist orta çizgisini izleyin. Teker koyarken alçalma hızını azaltın.' },
  { id: 'level', label: 'İrtifa ve İstikamet Koruma', preset: 'airborne', brief: '60 ± 5 m irtifada, kuzeyden en fazla 8° saparak 4 saniye uçun.' },
];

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

export class FlightLesson {
  constructor(id, state) {
    this.lesson = SCENARIOS.find(s => s.id === id);
    this.gates = id === 'eight' ? figureEight() : [];
    this.previous = state.pose;
    this.gate = 0;
    this.stallSeen = false;
    this.hold = 0;
    this.peak = state.pose.up;
    this.score = 0;
    this.summary = '';
    this.coach = this.lesson.brief;
  }

  objects() {
    const threshold = this.lesson.id === 'landing' ? { north: -100, east: 0, up: 0 } : null;
    return { gates: this.gates, targetPoint: this.gates[this.gate] ?? threshold };
  }

  finish(message, score, s) {
    this.score = Math.max(0, Math.min(100, Math.round(score)));
    this.summary = message + ' · ' + this.score + '/100 puan · ' +
      s.status.flightTimeS.toFixed(1) + ' sn · En yüksek irtifa ' + this.peak.toFixed(1) + ' m';
    this.coach = message;
  }

  step(s, dt) {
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
    if (event && (id === 'landing' || id === 'free' || status.crashed)) {
      const label = { soft: 'YUMUŞAK İNİŞ ✓', hard: 'SERT İNİŞ ⚠', crash: 'KIRIM' }[event.grade];
      const missedRunway = id === 'landing' && !event.onRunway;
      this.finish(label + ' · ' + (event.onRunway ? 'Pist' : 'Çim · Pist dışı') + ' · Vz ' +
        event.verticalSpeedMs.toFixed(1) + ' m/s · Merkez sapması ' + event.centerlineOffsetM.toFixed(1) + ' m',
      event.grade === 'crash' || missedRunway ? 0 : 100 - 9 * event.verticalSpeedMs - event.centerlineOffsetM, s);
      return;
    }
    if (status.crashed) {
      this.finish(status.crashReason || 'KIRIM', 0, s);
      return;
    }
    this.coach = this.lesson.brief;
    if (id === 'eight') {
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
      this.score = Math.min(95, Math.floor(Math.max(0, pose.up - 0.18) * 3));
      if (pose.up >= 30 && velocity.verticalSpeedMs > 0 && Math.abs(pose.rollDeg) < 15 && performance.stallMarginMs > 2) {
        this.finish('Güvenli tırmanış tamamlandı', 100 - Math.min(25, Math.abs(pose.east)), s);
      }
    } else if (id === 'stall') {
      this.stallSeen ||= status.stalled;
      if (this.stallSeen) {
        this.score = 40;
        this.coach = 'CH5 SELF_LEVELLED seçin ve hız marjını geri kazanın.';
        if (!status.stalled && s.fc.state === 2 && performance.stallMarginMs > 3 && velocity.verticalSpeedMs >= 0) {
          this.finish('Stall kurtarması tamamlandı', 100 - Math.max(0, 120 - pose.up) / 3, s);
        }
      }
    } else if (id === 'level') {
      const inBand = Math.abs(pose.up - 60) <= 5 && Math.abs((pose.yawDeg + 540) % 360 - 180) <= 8 && !status.stalled;
      this.hold = inBand ? Math.min(4, this.hold + dt) : 0;
      this.score = Math.floor(this.hold * 25);
      this.coach = 'İrtifa ve istikamet · ' + this.hold.toFixed(1) + ' / 4,0 sn';
      if (this.hold >= 4 - 1e-9) this.finish('İrtifa ve istikamet korundu', 100, s);
    }
    this.previous = pose;
    if (this.summary) return;
    if (status.stalled) this.coach = 'STALL UYARISI — BURNU İNDİR + GAZ VER!';
    else if (!status.onGround && performance.stallMarginMs < 2) this.coach = 'HIZ DÜŞÜK · ' + this.coach;
    else if (status.headingTowardPilot && !status.onGround) this.coach = 'TERS GELİŞ (UÇAK SANA DÖNÜK) · ' + this.coach;
  }
}
