// Pure, zero-DOM fixed-timestep simulation clock decoupled from display/RAF cadence.
// Keeps physics, FlightLesson, and FlightRecorder advancing at a constant FIXED_PHYSICS_DT (60 Hz;
// VTailFlightSim internally substeps >= 240 Hz RK4) regardless of 30/60/144 Hz or jittery frames.

export const FIXED_PHYSICS_HZ = 60;
export const FIXED_PHYSICS_DT = 1 / FIXED_PHYSICS_HZ;
export const MAX_FRAME_DT = 0.1;
export const RC_FRESHNESS_MS = 750;
export const ACCUMULATOR_EPSILON = 1e-9;

export function isRcPacketFresh(packet, lastPacketAtMs, nowMs, maxAgeMs = RC_FRESHNESS_MS) {
  if (!packet?.connected || !packet.has_rc) return false;
  if (!Number.isFinite(lastPacketAtMs) || !Number.isFinite(nowMs) || !Number.isFinite(maxAgeMs) || maxAgeMs <= 0) {
    return false;
  }
  const ageMs = nowMs - lastPacketAtMs;
  if (ageMs >= maxAgeMs) return false;
  return Number.isFinite(packet.seq) &&
    Array.isArray(packet.ch) &&
    packet.ch.length >= 8 &&
    packet.ch.slice(0, 8).every(Number.isFinite);
}

export class SimClock {
  constructor({
    fixedDt = FIXED_PHYSICS_DT,
    maxFrameDt = MAX_FRAME_DT,
    epsilon = ACCUMULATOR_EPSILON,
  } = {}) {
    if (!Number.isFinite(fixedDt) || fixedDt <= 0) {
      throw new RangeError(`SimClock fixedDt must be finite and > 0, got ${fixedDt}`);
    }
    if (!Number.isFinite(maxFrameDt) || maxFrameDt < fixedDt) {
      throw new RangeError(`SimClock maxFrameDt must be finite and >= fixedDt, got ${maxFrameDt}`);
    }
    this.fixedDt = fixedDt;
    this.maxFrameDt = maxFrameDt;
    this.epsilon = Number.isFinite(epsilon) && epsilon >= 0 ? epsilon : ACCUMULATOR_EPSILON;
    this.reset();
  }

  reset() {
    this.previousNowMs = null;
    this.accumulatorS = 0;
    this.tickIndex = 0;
    this.droppedWallS = 0;
    this.frameCount = 0;
  }

  pause() {
    this.previousNowMs = null;
    this.accumulatorS = 0;
  }

  get simTimeS() {
    return this.tickIndex * this.fixedDt;
  }

  advance(nowMs) {
    if (!Number.isFinite(nowMs)) {
      return {
        renderDt: 0,
        rawDt: 0,
        clampedDt: 0,
        droppedDt: 0,
        steps: 0,
        fixedDt: this.fixedDt,
        alpha: this.accumulatorS / this.fixedDt,
        startTick: this.tickIndex,
        endTick: this.tickIndex,
      };
    }

    this.frameCount++;
    if (this.previousNowMs === null) {
      this.previousNowMs = nowMs;
      return {
        renderDt: 0,
        rawDt: 0,
        clampedDt: 0,
        droppedDt: 0,
        steps: 0,
        fixedDt: this.fixedDt,
        alpha: 0,
        startTick: this.tickIndex,
        endTick: this.tickIndex,
      };
    }

    const rawDt = nowMs > this.previousNowMs ? (nowMs - this.previousNowMs) / 1000 : 0;
    if (nowMs > this.previousNowMs) {
      this.previousNowMs = nowMs;
    }

    const clampedDt = Math.min(this.maxFrameDt, rawDt);
    const droppedDt = Math.max(0, rawDt - clampedDt);
    this.droppedWallS += droppedDt;
    this.accumulatorS += clampedDt;

    const startTick = this.tickIndex;
    let steps = 0;
    while (this.accumulatorS + this.epsilon >= this.fixedDt) {
      this.accumulatorS = Math.max(0, this.accumulatorS - this.fixedDt);
      steps++;
    }
    this.tickIndex += steps;

    return {
      renderDt: clampedDt,
      rawDt,
      clampedDt,
      droppedDt,
      steps,
      fixedDt: this.fixedDt,
      alpha: this.accumulatorS / this.fixedDt,
      startTick,
      endTick: this.tickIndex,
    };
  }
}

export function stepFixedFrame(clock, nowMs, { sim, lesson = null, readTickInput, onAfterTick = null } = {}) {
  const frame = clock.advance(nowMs);
  let state = sim.getState();
  let lastInput = null;
  for (let i = 0; i < frame.steps; i++) {
    const tick = frame.startTick + i;
    const input = typeof readTickInput === 'function' ? readTickInput(tick, frame.fixedDt, frame) : readTickInput;
    if (input) sim.setInput(input);
    sim.step(frame.fixedDt);
    state = sim.getState();
    if (lesson) lesson.step(state, frame.fixedDt);
    if (onAfterTick) onAfterTick(state, tick, input);
    lastInput = input;
  }
  return { frame, state, lastInput };
}
