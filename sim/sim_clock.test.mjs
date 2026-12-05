import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { AIRFRAME_TEMPLATES } from './sim_airframe_calc.js';
import { VTailFlightSim } from './sim_physics.js';
import { FlightLesson } from './sim_scenarios.js';
import { blackboxCsv } from './sim_blackbox.js';
import {
  FIXED_PHYSICS_HZ,
  FIXED_PHYSICS_DT,
  MAX_FRAME_DT,
  RC_FRESHNESS_MS,
  ACCUMULATOR_EPSILON,
  isRcPacketFresh,
  SimClock,
  stepFixedFrame,
} from './sim_clock.js';

const START_MS = 1000;
const DURATION_S = 30;
const EXPECTED_TICKS = DURATION_S * FIXED_PHYSICS_HZ; // 1800

function makeSuperNovaParams(realismMode) {
  return {
    ...AIRFRAME_TEMPLATES.supernova.params,
    propulsionMode: 'hardware',
    aeroMode: 'auto',
    realismMode,
    failuresEnabled: false,
  };
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function uniformScheduleMs(hz, durationS = DURATION_S, startMs = START_MS) {
  const frameCount = Math.round(durationS * hz);
  const frames = new Array(frameCount + 1);
  for (let i = 0; i <= frameCount; i++) {
    frames[i] = i === frameCount ? startMs + durationS * 1000 : startMs + (i * 1000) / hz;
  }
  return frames;
}

function irregularScheduleMs(durationS = DURATION_S, startMs = START_MS) {
  const patternMs = [7.1, 21.4, 11.3, 39.2, 6.9, 16.7, 52.0, 8.3, 13.8, 29.5, 9.4, 44.6, 15.2, 63.1, 10.7];
  const endMs = startMs + durationS * 1000;
  const frames = [startMs];
  let cur = startMs;
  let idx = 0;
  while (cur < endMs) {
    const step = patternMs[idx % patternMs.length];
    idx++;
    cur = Math.min(endMs, cur + step);
    frames.push(cur);
  }
  return frames;
}

/**
 * Deterministic civil approach + mid-flight throttle/pitch maneuver keyed on sim time.
 * Transitions align on exact integer seconds so 1/60, 1/120, and 1/240 all sample the
 * exact same control history.
 */
function approachControlAtTime(simTimeS) {
  const base = {
    roll: 0,
    yaw: 0,
    brake: 0,
    flapPos: 0,
    armedSwitch: true,
    modePos: 2, // SELF_LEVELLED
    failsafe: false,
    lostComms: false,
    pitchInverted: false,
  };
  if (simTimeS < 10 - 1e-9) {
    return { ...base, throttle: 0.22, pitch: 0.02 };
  }
  if (simTimeS < 19 - 1e-9) {
    return { ...base, throttle: 0.0, pitch: 0.04 };
  }
  if (simTimeS < 21 - 1e-9) {
    return { ...base, throttle: 0.0, pitch: -0.18 };
  }
  return { ...base, throttle: 0.0, pitch: -0.12 };
}

function approachTickInput(tick, fixedDt = FIXED_PHYSICS_DT) {
  return approachControlAtTime(tick * fixedDt);
}

function runFixedApproachScenario({
  realismMode,
  framesMs,
  fixedDt = FIXED_PHYSICS_DT,
  readTickInput = (tick, dt) => approachTickInput(tick, dt),
}) {
  const sim = new VTailFlightSim('approach', makeSuperNovaParams(realismMode));
  const initState = sim.getState();
  const lesson = new FlightLesson('landing', initState);
  const clock = new SimClock({ fixedDt });
  let alt8 = null;
  const targetTick8 = Math.round(8 / fixedDt);

  for (const nowMs of framesMs) {
    stepFixedFrame(clock, nowMs, {
      sim,
      lesson,
      readTickInput,
      onAfterTick(state, tick) {
        if (tick + 1 === targetTick8) {
          alt8 = state.pose.up;
        }
      },
    });
  }

  const rows = sim.getBlackbox();
  const debrief = sim.getDebrief();
  const csv = blackboxCsv(rows);
  return {
    tickIndex: clock.tickIndex,
    simTimeS: clock.simTimeS,
    droppedWallS: clock.droppedWallS,
    alt8,
    contactTime: sim.getDebriefTime(),
    grade: debrief?.reason ?? null,
    score: lesson.score,
    summary: lesson.summary,
    rows,
    blackboxSha256: sha256Hex(JSON.stringify(rows)),
    csvSha256: sha256Hex(csv),
  };
}

function runLegacyCadenceSplitter({ realismMode, framesMs }) {
  const sim = new VTailFlightSim('approach', makeSuperNovaParams(realismMode));
  const lesson = new FlightLesson('landing', sim.getState());
  let prevMs = null;
  let simTimeS = 0;

  for (const nowMs of framesMs) {
    const dt = prevMs === null ? 0 : Math.min(0.1, Math.max(0, (nowMs - prevMs) / 1000));
    prevMs = nowMs;
    const count = Math.ceil(dt * 60);
    if (count > 0) {
      const stepDt = dt / count;
      for (let i = 0; i < count; i++) {
        sim.setInput(approachControlAtTime(simTimeS));
        sim.step(stepDt);
        simTimeS += stepDt;
        lesson.step(sim.getState(), stepDt);
      }
    }
  }

  const rows = sim.getBlackbox();
  return {
    contactTime: sim.getDebriefTime(),
    score: lesson.score,
    rowsLength: rows.length,
    blackboxSha256: sha256Hex(JSON.stringify(rows)),
  };
}

// ---------------------------------------------------------------------------
// 1. Cadence determinism across 30 / 60 / 144 Hz & irregular (standard + pilot)
// ---------------------------------------------------------------------------

for (const realismMode of ['standard', 'pilot']) {
  test(`[Clock] Cadence determinism (${realismMode}): 30/60/144 Hz & irregular produce bit-identical blackbox SHA-256`, () => {
    const schedules = {
      hz30: uniformScheduleMs(30),
      hz60: uniformScheduleMs(60),
      hz144: uniformScheduleMs(144),
      irregular: irregularScheduleMs(),
    };

    const results = Object.fromEntries(
      Object.entries(schedules).map(([name, framesMs]) => [
        name,
        runFixedApproachScenario({ realismMode, framesMs }),
      ])
    );

    const ref = results.hz60;
    assert.strictEqual(ref.tickIndex, EXPECTED_TICKS);
    assert.ok(Math.abs(ref.simTimeS - DURATION_S) < 1e-9, `simTimeS=${ref.simTimeS}`);
    assert.strictEqual(ref.droppedWallS, 0);
    assert.ok(Number.isFinite(ref.alt8) && ref.alt8 > 10 && ref.alt8 < 60, `unexpected alt8=${ref.alt8}`);
    assert.ok(Number.isFinite(ref.contactTime) && ref.contactTime > 10 && ref.contactTime < DURATION_S,
      `expected landing before ${DURATION_S}s, got contactTime=${ref.contactTime}`);
    assert.ok(ref.score > 0, `expected positive landing score, got ${ref.score}`);
    assert.ok(ref.summary.length > 0, 'expected non-empty landing summary');
    assert.ok(ref.rows.length >= 250, `unexpected row count ${ref.rows.length}`);

    for (const name of ['hz30', 'hz144', 'irregular']) {
      const cur = results[name];
      assert.strictEqual(cur.tickIndex, ref.tickIndex, `${realismMode}/${name} tickIndex mismatch`);
      assert.strictEqual(cur.droppedWallS, 0, `${realismMode}/${name} droppedWallS must be 0`);
      assert.strictEqual(cur.alt8, ref.alt8, `${realismMode}/${name} alt8 mismatch`);
      assert.strictEqual(cur.contactTime, ref.contactTime, `${realismMode}/${name} contactTime mismatch`);
      assert.strictEqual(cur.score, ref.score, `${realismMode}/${name} lesson.score mismatch`);
      assert.strictEqual(cur.summary, ref.summary, `${realismMode}/${name} lesson.summary mismatch`);
      assert.strictEqual(cur.rows.length, ref.rows.length, `${realismMode}/${name} rows.length mismatch`);
      assert.strictEqual(cur.blackboxSha256, ref.blackboxSha256, `${realismMode}/${name} blackbox SHA-256 mismatch`);
      assert.strictEqual(cur.csvSha256, ref.csvSha256, `${realismMode}/${name} blackbox CSV SHA-256 mismatch`);
    }
  });
}

test('[Clock] Contrast: legacy Math.ceil(dt * 60) splitter diverges across 30/60/144 Hz while SimClock stays identical', () => {
  const hz60 = uniformScheduleMs(60);
  const hz144 = uniformScheduleMs(144);
  const irregular = irregularScheduleMs();

  const legacy60 = runLegacyCadenceSplitter({ realismMode: 'pilot', framesMs: hz60 });
  const legacy144 = runLegacyCadenceSplitter({ realismMode: 'pilot', framesMs: hz144 });
  const legacyIrr = runLegacyCadenceSplitter({ realismMode: 'pilot', framesMs: irregular });

  assert.notStrictEqual(
    legacy144.blackboxSha256,
    legacy60.blackboxSha256,
    'Expected legacy Math.ceil(dt * 60) splitter to diverge between 60 Hz and 144 Hz'
  );
  assert.notStrictEqual(
    legacyIrr.blackboxSha256,
    legacy60.blackboxSha256,
    'Expected legacy Math.ceil(dt * 60) splitter to diverge under irregular cadence'
  );

  const fixed60 = runFixedApproachScenario({ realismMode: 'pilot', framesMs: hz60 });
  const fixed144 = runFixedApproachScenario({ realismMode: 'pilot', framesMs: hz144 });
  const fixedIrr = runFixedApproachScenario({ realismMode: 'pilot', framesMs: irregular });
  assert.strictEqual(fixed144.blackboxSha256, fixed60.blackboxSha256);
  assert.strictEqual(fixedIrr.blackboxSha256, fixed60.blackboxSha256);
});

// ---------------------------------------------------------------------------
// 2. Lifecycle & edge cases in BOTH standard and pilot modes
// ---------------------------------------------------------------------------

for (const realismMode of ['standard', 'pilot']) {
  test(`[Clock] First frame (${realismMode}): dt=0, steps=0, renderDt=0, flightTimeS=0, readTickInput not invoked`, () => {
    const sim = new VTailFlightSim('approach', makeSuperNovaParams(realismMode));
    const lesson = new FlightLesson('landing', sim.getState());
    const clock = new SimClock();
    let inputCalls = 0;

    const { frame, state, lastInput } = stepFixedFrame(clock, 5000, {
      sim,
      lesson,
      readTickInput() {
        inputCalls++;
        return approachTickInput(0);
      },
    });

    assert.strictEqual(frame.rawDt, 0);
    assert.strictEqual(frame.clampedDt, 0);
    assert.strictEqual(frame.renderDt, 0);
    assert.strictEqual(frame.droppedDt, 0);
    assert.strictEqual(frame.steps, 0);
    assert.strictEqual(frame.startTick, 0);
    assert.strictEqual(frame.endTick, 0);
    assert.strictEqual(lastInput, null);
    assert.strictEqual(inputCalls, 0);
    assert.strictEqual(clock.tickIndex, 0);
    assert.strictEqual(clock.simTimeS, 0);
    assert.strictEqual(state.status.flightTimeS, 0);
  });

  test(`[Clock] pause() / hide-show (${realismMode}): 5.0 s hidden gap injects 0 ticks and matches uninterrupted run bit-for-bit`, () => {
    const baseline = runFixedApproachScenario({
      realismMode,
      framesMs: uniformScheduleMs(60, DURATION_S, START_MS),
    });

    const sim = new VTailFlightSim('approach', makeSuperNovaParams(realismMode));
    const lesson = new FlightLesson('landing', sim.getState());
    const clock = new SimClock();

    // Part 1: 0 .. 12.0 s at 144 Hz (with non-zero residual accumulator before pause if mid-tick)
    const part1 = uniformScheduleMs(144, 12, START_MS);
    for (const nowMs of part1) {
      stepFixedFrame(clock, nowMs, { sim, lesson, readTickInput: approachTickInput });
    }
    const ticksBeforePause = clock.tickIndex;
    const flightTimeBeforePause = sim.getState().status.flightTimeS;
    assert.strictEqual(ticksBeforePause, 12 * FIXED_PHYSICS_HZ);

    // Tab hidden for 5.0 s wall time
    clock.pause();
    assert.strictEqual(clock.previousNowMs, null);
    assert.strictEqual(clock.accumulatorS, 0);

    // First resumed frame after 5.0 s gap must inject 0 ticks and 0 renderDt
    const resumeStartMs = START_MS + 12_000 + 5_000;
    const resumedFirst = stepFixedFrame(clock, resumeStartMs, {
      sim,
      lesson,
      readTickInput: approachTickInput,
    });
    assert.strictEqual(resumedFirst.frame.steps, 0);
    assert.strictEqual(resumedFirst.frame.renderDt, 0);
    assert.strictEqual(resumedFirst.frame.droppedDt, 0);
    assert.strictEqual(clock.tickIndex, ticksBeforePause);
    assert.strictEqual(sim.getState().status.flightTimeS, flightTimeBeforePause);

    // Part 2: remaining 18.0 s at 30 Hz
    const part2 = uniformScheduleMs(30, 18, resumeStartMs).slice(1);
    for (const nowMs of part2) {
      stepFixedFrame(clock, nowMs, { sim, lesson, readTickInput: approachTickInput });
    }

    const rows = sim.getBlackbox();
    assert.strictEqual(clock.tickIndex, EXPECTED_TICKS);
    assert.strictEqual(clock.droppedWallS, 0);
    assert.strictEqual(sim.getDebriefTime(), baseline.contactTime);
    assert.strictEqual(lesson.score, baseline.score);
    assert.strictEqual(lesson.summary, baseline.summary);
    assert.strictEqual(rows.length, baseline.rows.length);
    assert.strictEqual(sha256Hex(JSON.stringify(rows)), baseline.blackboxSha256);
  });

  test(`[Clock] reset() mid-flight (${realismMode}): clears clock state and replays identically to fresh baseline`, () => {
    const baseline = runFixedApproachScenario({
      realismMode,
      framesMs: uniformScheduleMs(60, DURATION_S, START_MS),
    });

    const sim = new VTailFlightSim('approach', makeSuperNovaParams(realismMode));
    let lesson = new FlightLesson('landing', sim.getState());
    const clock = new SimClock();

    // Dirty the clock with 10 s of 144 Hz flight + an intentional 0.5 s hitch + fractional residual
    const dirtyFrames = uniformScheduleMs(144, 10, START_MS);
    dirtyFrames.push(dirtyFrames[dirtyFrames.length - 1] + 500); // triggers droppedWallS = 0.4
    dirtyFrames.push(dirtyFrames[dirtyFrames.length - 1] + 7.5); // leaves non-zero accumulatorS
    for (const nowMs of dirtyFrames) {
      stepFixedFrame(clock, nowMs, { sim, lesson, readTickInput: approachTickInput });
    }
    assert.ok(clock.tickIndex > 600);
    assert.ok(clock.droppedWallS > 0.39);
    assert.ok(clock.accumulatorS > 0);

    // Reset mid-flight
    clock.reset();
    assert.strictEqual(clock.previousNowMs, null);
    assert.strictEqual(clock.accumulatorS, 0);
    assert.strictEqual(clock.tickIndex, 0);
    assert.strictEqual(clock.droppedWallS, 0);
    assert.strictEqual(clock.frameCount, 0);

    sim.reset('approach');
    lesson = new FlightLesson('landing', sim.getState());

    for (const nowMs of uniformScheduleMs(144, DURATION_S, 90_000)) {
      stepFixedFrame(clock, nowMs, { sim, lesson, readTickInput: approachTickInput });
    }

    const rows = sim.getBlackbox();
    assert.strictEqual(clock.tickIndex, EXPECTED_TICKS);
    assert.strictEqual(clock.droppedWallS, 0);
    assert.strictEqual(sim.getDebriefTime(), baseline.contactTime);
    assert.strictEqual(lesson.score, baseline.score);
    assert.strictEqual(rows.length, baseline.rows.length);
    assert.strictEqual(sha256Hex(JSON.stringify(rows)), baseline.blackboxSha256);
  });

  test(`[Clock] Input source switch (${realismMode}): RC lostComms -> disarm -> virtual -> RC leaves zero stale RcLinkBuffer`, () => {
    const sim = new VTailFlightSim('airborne', makeSuperNovaParams(realismMode));
    const clock = new SimClock();

    // Phase 1: RC source with lostComms=true for 0.30 s (18 ticks) -> enters FAILSAFE
    const rcLostInput = {
      roll: 0,
      pitch: 0,
      yaw: 0,
      throttle: 0,
      brake: 0,
      flapPos: 0,
      armedSwitch: false,
      modePos: 2,
      failsafe: true,
      lostComms: true,
      pitchInverted: false,
    };
    for (const nowMs of uniformScheduleMs(60, 0.3, 1000)) {
      stepFixedFrame(clock, nowMs, { sim, readTickInput: () => rcLostInput });
    }
    assert.strictEqual(sim.getState().fc.stateName, 'FAILSAFE');

    // Phase 2: Source switch to virtual (mirrors sim_ui.js configureSource -> sim.disarm()).
    // PlainFlightController requires low throttle to transition DISARMED -> armed before raising thrust.
    sim.disarm();
    assert.strictEqual(sim.getState().fc.stateName, 'DISARMED');

    const virtualStartTick = clock.tickIndex;
    const virtualInput = tick => ({
      roll: 0,
      pitch: -0.02,
      yaw: 0,
      throttle: tick - virtualStartTick < 3 ? 0.0 : 0.65,
      brake: 0,
      flapPos: 0,
      armedSwitch: true,
      modePos: 2,
      failsafe: false,
      lostComms: false,
      pitchInverted: false,
    });
    for (const nowMs of uniformScheduleMs(144, 2.0, 1300).slice(1)) {
      stepFixedFrame(clock, nowMs, { sim, readTickInput: virtualInput });
    }
    const stVirtual = sim.getState();
    assert.strictEqual(stVirtual.fc.stateName, 'SELF_LEVELLED');
    assert.strictEqual(stVirtual.fc.armed, true);
    assert.strictEqual(stVirtual.fc.lostComms, false);
    assert.strictEqual(stVirtual.fc.failsafe, false);
    assert.strictEqual(stVirtual.status.crashed, false);
    assert.ok(stVirtual.velocity.airspeedMs > 15, `expected airspeed > 15, got ${stVirtual.velocity.airspeedMs}`);
    assert.ok(stVirtual.propulsion.totalThrustN > 5, `expected active thrust, got ${stVirtual.propulsion.totalThrustN}`);

    // Phase 3: Switch back to healthy RC via disarm -> low-throttle arm -> cruise RC stream
    sim.disarm();
    const rcResumeTick = clock.tickIndex;
    const healthyRcInput = tick => ({
      roll: 0.05,
      pitch: 0,
      yaw: 0,
      throttle: tick - rcResumeTick < 3 ? 0.0 : 0.60,
      brake: 0,
      flapPos: 0,
      armedSwitch: true,
      modePos: 2,
      failsafe: false,
      lostComms: false,
      pitchInverted: false,
    });
    for (const nowMs of uniformScheduleMs(60, 1.0, 3300).slice(1)) {
      stepFixedFrame(clock, nowMs, { sim, readTickInput: healthyRcInput });
    }
    const stRc = sim.getState();
    assert.strictEqual(stRc.fc.stateName, 'SELF_LEVELLED');
    assert.strictEqual(stRc.fc.armed, true);
    assert.strictEqual(stRc.fc.lostComms, false);
    assert.strictEqual(stRc.status.crashed, false);
  });
}

test('[Clock] Long frame clamping (0.5 s -> 0.1 s, 6 ticks, 0.4 s dropped) + backward/NaN timestamps & constructor bounds', () => {
  assert.strictEqual(FIXED_PHYSICS_HZ, 60);
  assert.strictEqual(FIXED_PHYSICS_DT, 1 / 60);
  assert.strictEqual(MAX_FRAME_DT, 0.1);
  assert.strictEqual(ACCUMULATOR_EPSILON, 1e-9);

  assert.throws(() => new SimClock({ fixedDt: 0 }), RangeError);
  assert.throws(() => new SimClock({ fixedDt: -1 / 60 }), RangeError);
  assert.throws(() => new SimClock({ fixedDt: Number.NaN }), RangeError);
  assert.throws(() => new SimClock({ fixedDt: 1 / 60, maxFrameDt: 0.01 }), RangeError);

  const clock = new SimClock();
  const f0 = clock.advance(1000);
  assert.strictEqual(f0.steps, 0);
  assert.strictEqual(f0.renderDt, 0);

  // 0.5 s hitch -> clamped to MAX_FRAME_DT (0.1 s = 6 ticks), droppedWallS += 0.4 s
  const fLong = clock.advance(1500);
  assert.ok(Math.abs(fLong.rawDt - 0.5) < 1e-12);
  assert.strictEqual(fLong.clampedDt, 0.1);
  assert.strictEqual(fLong.renderDt, 0.1);
  assert.ok(Math.abs(fLong.droppedDt - 0.4) < 1e-12);
  assert.strictEqual(fLong.steps, 6);
  assert.strictEqual(clock.tickIndex, 6);
  assert.ok(Math.abs(clock.droppedWallS - 0.4) < 1e-12);

  // Backward timestamp (1400 < 1500) produces 0 steps and does not move previousNowMs backward
  const fBack = clock.advance(1400);
  assert.strictEqual(fBack.steps, 0);
  assert.strictEqual(fBack.rawDt, 0);
  assert.strictEqual(fBack.renderDt, 0);
  assert.strictEqual(clock.previousNowMs, 1500);
  assert.strictEqual(clock.tickIndex, 6);

  // Non-finite timestamps produce 0 steps safely without corrupting state
  for (const badNow of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, undefined]) {
    const fBad = clock.advance(badNow);
    assert.strictEqual(fBad.steps, 0);
    assert.strictEqual(fBad.renderDt, 0);
    assert.strictEqual(clock.tickIndex, 6);
    assert.strictEqual(clock.previousNowMs, 1500);
  }
});

test('[Clock] isRcPacketFresh enforces 750 ms boundary and packet validity', () => {
  assert.strictEqual(RC_FRESHNESS_MS, 750);
  const validPkt = { connected: true, has_rc: true, seq: 42, ch: [0, 0, -1024, 0, 1024, 0, -1024, 0] };

  assert.strictEqual(isRcPacketFresh(validPkt, 1000, 1000), true);
  assert.strictEqual(isRcPacketFresh(validPkt, 1000, 1749), true);
  assert.strictEqual(isRcPacketFresh(validPkt, 1000, 1749.999), true);
  assert.strictEqual(isRcPacketFresh(validPkt, 1000, 1750), false);
  assert.strictEqual(isRcPacketFresh(validPkt, 1000, 1751), false);
  assert.strictEqual(isRcPacketFresh(validPkt, 1000, 3000), false);
  // Small monotonic clock rounding where RAF nowMs slightly precedes stamped lastPacketAt
  assert.strictEqual(isRcPacketFresh(validPkt, 1000, 999.5), true);

  assert.strictEqual(isRcPacketFresh({ ...validPkt, connected: false }, 1000, 1100), false);
  assert.strictEqual(isRcPacketFresh({ ...validPkt, has_rc: false }, 1000, 1100), false);
  assert.strictEqual(isRcPacketFresh(null, 1000, 1100), false);
  assert.strictEqual(isRcPacketFresh(undefined, 1000, 1100), false);
  assert.strictEqual(isRcPacketFresh({ ...validPkt, ch: [0, 0, 0, 0, 0, 0, 0] }, 1000, 1100), false);
  assert.strictEqual(isRcPacketFresh({ ...validPkt, ch: [0, Number.NaN, 0, 0, 0, 0, 0, 0] }, 1000, 1100), false);
  assert.strictEqual(isRcPacketFresh({ ...validPkt, seq: Number.NaN }, 1000, 1100), false);
  assert.strictEqual(isRcPacketFresh(validPkt, Number.NaN, 1100), false);
  assert.strictEqual(isRcPacketFresh(validPkt, 1000, Number.POSITIVE_INFINITY), false);
  assert.strictEqual(isRcPacketFresh(validPkt, 1000, 1100, 0), false);
  assert.strictEqual(isRcPacketFresh(validPkt, 1000, 1100, -100), false);
});

// ---------------------------------------------------------------------------
// 3. Separate natural human wall-clock input sampling measurement
// ---------------------------------------------------------------------------

test('[Clock] Natural human wall-clock flare sampling [19.505s, 21.205s] onset quantization bounded by <= 1/renderHz', () => {
  const FLARE_START_S = 19.505;
  const FLARE_END_S = 21.205;
  const boundsMs = { 30: 33.4, 60: 16.7, 144: 7.0 };
  const measurements = [];

  for (const renderHz of [30, 60, 144]) {
    const framesMs = uniformScheduleMs(renderHz, DURATION_S, START_MS);
    const sim = new VTailFlightSim('approach', makeSuperNovaParams('pilot'));
    const lesson = new FlightLesson('landing', sim.getState());
    const clock = new SimClock();

    let firstObservedWallS = null;
    let firstAppliedSimS = null;

    for (const nowMs of framesMs) {
      const wallS = (nowMs - START_MS) / 1000;
      const flaringNow = wallS >= FLARE_START_S && wallS <= FLARE_END_S;
      if (flaringNow && firstObservedWallS === null) {
        firstObservedWallS = wallS;
      }

      const sampledInput = {
        roll: 0,
        yaw: 0,
        brake: 0,
        flapPos: 0,
        armedSwitch: true,
        modePos: 2,
        failsafe: false,
        lostComms: false,
        pitchInverted: false,
        throttle: wallS < 10 ? 0.22 : 0.0,
        pitch: flaringNow ? -0.22 : (wallS < 10 ? 0.02 : 0.04),
      };

      stepFixedFrame(clock, nowMs, {
        sim,
        lesson,
        readTickInput(tick, fixedDt) {
          if (flaringNow && firstAppliedSimS === null) {
            firstAppliedSimS = tick * fixedDt;
          }
          return sampledInput;
        },
      });
    }

    assert.ok(firstObservedWallS !== null, `${renderHz} Hz never observed flare`);
    assert.ok(firstAppliedSimS !== null, `${renderHz} Hz never applied flare to physics`);
    const onsetLatencyMs = (firstObservedWallS - FLARE_START_S) * 1000;
    const theoreticalMaxMs = 1000 / renderHz;

    assert.ok(onsetLatencyMs >= 0, `${renderHz} Hz negative onset latency: ${onsetLatencyMs}`);
    assert.ok(
      onsetLatencyMs <= theoreticalMaxMs + 1e-6 && onsetLatencyMs <= boundsMs[renderHz],
      `${renderHz} Hz onset latency ${onsetLatencyMs.toFixed(3)} ms exceeded bound ${boundsMs[renderHz]} ms`
    );

    const contactTime = sim.getDebriefTime();
    assert.ok(Number.isFinite(contactTime) && contactTime > 19 && contactTime < DURATION_S,
      `${renderHz} Hz expected landing contactTime, got ${contactTime}`);

    measurements.push({
      renderHz,
      onsetLatencyMs: Number(onsetLatencyMs.toFixed(3)),
      firstAppliedSimS: Number(firstAppliedSimS.toFixed(4)),
      contactTimeS: Number(contactTime.toFixed(6)),
      score: lesson.score,
    });
  }

  const contacts = measurements.map(m => m.contactTimeS);
  const contactSpreadMs = Number(((Math.max(...contacts) - Math.min(...contacts)) * 1000).toFixed(3));
  console.log(
    `[Human Wall-Clock Sampling] ${measurements
      .map(m => `${m.renderHz}Hz: onset=+${m.onsetLatencyMs}ms, contact=${m.contactTimeS}s (score ${m.score})`)
      .join(' | ')} | contactSpread=${contactSpreadMs}ms`
  );
  assert.ok(contactSpreadMs < 250, `unexpectedly large contactTime spread: ${contactSpreadMs} ms`);
});

// ---------------------------------------------------------------------------
// 4. h, h/2, h/4 fixed-step convergence (1/60, 1/120, 1/240)
// ---------------------------------------------------------------------------

for (const realismMode of ['standard', 'pilot']) {
  test(`[Clock] h, h/2, h/4 step convergence (${realismMode}): 1/60, 1/120, 1/240 converge tightly`, () => {
    const hzList = [60, 120, 240];
    const runs = hzList.map(hz =>
      runFixedApproachScenario({
        realismMode,
        framesMs: uniformScheduleMs(hz, DURATION_S, START_MS),
        fixedDt: 1 / hz,
      })
    );

    const alts = runs.map(r => r.alt8);
    const contacts = runs.map(r => r.contactTime);
    const deltaAlt8 = Math.max(...alts) - Math.min(...alts);
    const deltaContact = Math.max(...contacts) - Math.min(...contacts);

    assert.ok(deltaAlt8 < 0.01, `${realismMode} |Δalt8|=${deltaAlt8.toFixed(6)} m >= 0.01 m (${alts})`);
    assert.ok(deltaContact < 0.002, `${realismMode} |Δcontact|=${deltaContact.toFixed(6)} s >= 0.002 s (${contacts})`);

    for (let i = 1; i < runs.length; i++) {
      assert.strictEqual(runs[i].score, runs[0].score, `${realismMode} score diverged at ${hzList[i]} Hz`);
      assert.strictEqual(runs[i].grade, runs[0].grade, `${realismMode} landing grade diverged at ${hzList[i]} Hz`);
    }

    console.log(
      `[Convergence ${realismMode}] 60/120/240Hz: alt8=[${alts.map(v => v.toFixed(6)).join(', ')}] (Δ=${(deltaAlt8 * 1000).toFixed(3)}mm) | ` +
      `contact=[${contacts.map(v => v.toFixed(6)).join(', ')}] (Δ=${(deltaContact * 1000).toFixed(3)}ms) | score=${runs[0].score} (${runs[0].grade})`
    );
  });
}
