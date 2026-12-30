import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { AIRFRAME_TEMPLATES } from './sim_airframe_calc.js';
import { VTailFlightSim } from './sim_physics.js';
import { FlightLesson } from './sim_scenarios.js';
import { FIXED_PHYSICS_DT, FIXED_PHYSICS_HZ } from './sim_clock.js';
import { blackboxCsv, parseBlackboxCsv } from './sim_blackbox.js';
import { loadDebriefRecord } from './sim_debrief.js';
import {
  FLIGHT_SESSION_SCHEMA,
  FLIGHT_SESSION_VERSION,
  SUPPORTED_SESSION_VERSIONS,
  ENGINE_VERSION,
  DETERMINISM_BOUNDARY,
  UnsupportedFlightRecordError,
  parseFlightRecord,
  createPlaybackTrack,
  samplePlaybackAt,
  extractPlaybackEvents,
  SessionRecorder,
  recomputeFlightSession,
  computeRtePhysicsDataSha256,
  createRteTerrainContextFromData,
} from './sim_session.js';

const SIM_DIR = path.dirname(fileURLToPath(import.meta.url));
const SESSION_MODULE_URL = pathToFileURL(path.join(SIM_DIR, 'sim_session.js')).href;
const BLACKBOX_MODULE_URL = pathToFileURL(path.join(SIM_DIR, 'sim_blackbox.js')).href;

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text).digest('hex');
}

function makeSuperNovaPilotParams() {
  return {
    ...AIRFRAME_TEMPLATES.supernova.params,
    propulsionMode: 'hardware',
    aeroMode: 'auto',
    realismMode: 'pilot',
    failuresEnabled: false,
  };
}

/**
 * Records a full 30 s civil approach + landing flight in `pilot` mode under crosswind + gusts,
 * custom atmosphere/IMU seeds, tick-stamped pitch/throttle inputs, a mid-flight wind change,
 * a pause event, and a source switch event.
 */
function recordCivilApproachSession({
  atmosphereSeed = 0x13579BDF,
  imuSeed = 0x2468ACE0,
  totalTicks = 30 * FIXED_PHYSICS_HZ,
} = {}) {
  const sim = new VTailFlightSim('runway', makeSuperNovaPilotParams());
  const initialWind = {
    preset: 'custom',
    speedMs: 2.0,
    dirDeg: 190,
    gustEnabled: true,
    shear: false,
    thermal: false,
  };
  sim.setWind(initialWind);
  sim.reset('approach', { atmosphereSeed, imuSeed });

  const params = sim.getAircraftParams();
  const lesson = new FlightLesson('landing', sim.getState(), undefined, params.cruiseSpeedMs);
  const recorder = new SessionRecorder();
  recorder.start({
    preset: 'approach',
    lessonId: 'landing',
    profileName: 'SuperNova',
    resolvedParams: params,
    resetOptions: {},
    wind: sim.getWindConfig(),
    seeds: sim.getSeeds(),
    source: 'virtual',
    fixedDt: FIXED_PHYSICS_DT,
  });

  let currentSource = 'virtual';
  for (let tick = 0; tick < totalTicks; tick++) {
    // Mid-flight wind shift at t = 5.0 s
    if (tick === 300) {
      sim.setWind({
        preset: 'custom',
        speedMs: 1.5,
        dirDeg: 175,
        gustEnabled: true,
        shear: false,
        thermal: false,
      });
      recorder.recordWindChange(tick, sim.getWindConfig());
    }

    // Wall-clock tab pause marker at t = 7.0 s (must not advance sim time)
    if (tick === 420) {
      recorder.recordPause(tick, 'hidden');
    }

    // Mid-flight source switch at t = 8.0 s (disarm -> low-throttle re-arm on new source)
    if (tick === 480) {
      sim.disarm();
      currentSource = 'rc';
      recorder.recordSourceChange(tick, currentSource);
    }

    const tS = tick * FIXED_PHYSICS_DT;
    let throttle = 0.0;
    let pitch = 0.04;
    if (tick >= 480 && tick < 483) {
      // PlainFlightController throttle-low arming interlock after disarm
      throttle = 0.0;
      pitch = 0.02;
    } else if (tS < 10 - 1e-9) {
      throttle = 0.22;
      pitch = 0.02;
    } else if (tS < 19 - 1e-9) {
      throttle = 0.0;
      pitch = 0.04;
    } else if (tS < 21 - 1e-9) {
      throttle = 0.0;
      pitch = -0.18;
    } else {
      throttle = 0.0;
      pitch = -0.12;
    }

    const input = {
      roll: 0,
      pitch,
      yaw: 0,
      throttle,
      brake: 0,
      flapPos: 0,
      armedSwitch: true,
      modePos: 2,
      failsafe: false,
      lostComms: false,
      pitchInverted: false,
    };

    recorder.recordInput(tick, currentSource, input);
    sim.setInput(input);
    sim.step(FIXED_PHYSICS_DT);
    lesson.step(sim.getState(), FIXED_PHYSICS_DT);
  }

  recorder.setTotalTicks(totalTicks);
  const blackbox = sim.getBlackbox();
  const debrief = sim.getDebrief();
  const envelope = recorder.buildEnvelope({ debrief, samples: blackbox, lesson });
  const json = JSON.stringify(envelope);

  return {
    envelope,
    json,
    totalTicks,
    debrief,
    blackbox,
    lesson: { score: lesson.score, summary: lesson.summary },
    blackboxJsonSha256: sha256Hex(JSON.stringify(blackbox)),
    blackboxCsvSha256: sha256Hex(blackboxCsv(blackbox)),
  };
}

test('New CSV and session samples retain signed altitude, actuator state and atmospheric values in review', () => {
  const samples = [
    { timeS: 0, altitudeM: -15, aglM: 12, altitudeMslM: 85, airDensityKgM3: 1.21,
      dynamicPressurePa: 242, rotorRpmL: 0, rotorRpmR: 4800, leftTaileron: -0.5, windDirDeg: 355 },
    { timeS: 1, altitudeM: -10, aglM: 8, altitudeMslM: 90, airDensityKgM3: 1.20,
      dynamicPressurePa: 268, rotorRpmL: 0, rotorRpmR: 5300, leftTaileron: 0.5, windDirDeg: 5 },
  ];
  for (const source of [blackboxCsv(samples), { format: 'json', samples }]) {
    const track = createPlaybackTrack(source);
    const mid = samplePlaybackAt(track, 0.5);
    assert.equal(mid.altitudeM, -12.5);
    assert.equal(mid.aglM, 10);
    assert.equal(mid.altitudeMslM, 87.5);
    assert.equal(mid.rotorRpmL, 0);
    assert.equal(mid.rotorRpmR, 5050);
    assert.equal(mid.leftTaileron, 0);
    assert.equal(mid.dynamicPressurePa, 255);
    assert.equal(mid.windDirDeg, 0);
    assert.ok(mid.missingFields.includes('flapPos'));
  }
});

function runFreshChildRecompute(sessionJson) {
  const childScript = `
    import crypto from 'node:crypto';
    import fs from 'node:fs';
    import { recomputeFlightSession } from ${JSON.stringify(SESSION_MODULE_URL)};
    import { blackboxCsv } from ${JSON.stringify(BLACKBOX_MODULE_URL)};

    const raw = fs.readFileSync(0, 'utf8');
    const result = recomputeFlightSession(raw);
    const jsonSha = crypto.createHash('sha256').update(JSON.stringify(result.blackbox)).digest('hex');
    const csvSha = crypto.createHash('sha256').update(blackboxCsv(result.blackbox)).digest('hex');
    process.stdout.write(JSON.stringify({
      pid: process.pid,
      totalTicks: result.totalTicks,
      contactTime: result.debrief?.contactTime ?? null,
      reason: result.debrief?.reason ?? null,
      score: result.lesson?.score ?? null,
      summary: result.lesson?.summary ?? null,
      rowCount: result.blackbox.length,
      blackboxJsonSha256: jsonSha,
      blackboxCsvSha256: csvSha,
    }));
  `;
  const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', childScript], {
    input: sessionJson,
    encoding: 'utf8',
    timeout: 30_000,
  });
  return JSON.parse(stdout);
}

// ---------------------------------------------------------------------------
// 1. Two fresh Node processes recompute identical civil lesson results
// ---------------------------------------------------------------------------

test('[Session] Two fresh Node processes recompute identical pilot civil approach+landing session-v1 results', () => {
  const recorded = recordCivilApproachSession();

  assert.strictEqual(recorded.envelope.schema, FLIGHT_SESSION_SCHEMA);
  assert.strictEqual(recorded.envelope.schemaVersion, FLIGHT_SESSION_VERSION);
  assert.strictEqual(recorded.envelope.engineVersion, ENGINE_VERSION);
  assert.strictEqual(recorded.envelope.initial.seeds.atmosphere, 0x13579BDF);
  assert.strictEqual(recorded.envelope.initial.seeds.imu, 0x2468ACE0);
  assert.ok(recorded.envelope.events.some(e => e.type === 'wind'), 'expected mid-flight wind event');
  assert.ok(recorded.envelope.events.some(e => e.type === 'pause'), 'expected pause event');
  assert.ok(recorded.envelope.events.some(e => e.type === 'source'), 'expected source switch event');
  assert.ok(recorded.envelope.events.some(e => e.type === 'input'), 'expected input events');
  assert.ok(Number.isFinite(recorded.debrief?.contactTime) && recorded.debrief.contactTime < 30,
    `expected landing contactTime < 30 s, got ${recorded.debrief?.contactTime}`);
  assert.ok(recorded.lesson.score > 0, `expected positive lesson score, got ${recorded.lesson.score}`);
  assert.ok(recorded.lesson.summary.length > 0, 'expected non-empty lesson summary');

  const parsed = parseFlightRecord(recorded.json);
  assert.strictEqual(parsed.format, 'session-v1');
  assert.strictEqual(parsed.schemaVersion, 1);
  assert.strictEqual(parsed.playable, true);
  assert.strictEqual(parsed.recomputable, true);
  assert.deepStrictEqual(parsed.warnings, []);

  // Spawn two completely fresh Node child processes
  const proc1 = runFreshChildRecompute(recorded.json);
  const proc2 = runFreshChildRecompute(recorded.json);

  assert.notStrictEqual(proc1.pid, process.pid);
  assert.notStrictEqual(proc2.pid, process.pid);
  assert.notStrictEqual(proc1.pid, proc2.pid);

  for (const [label, proc] of [['proc1', proc1], ['proc2', proc2]]) {
    assert.strictEqual(proc.totalTicks, recorded.totalTicks, `${label} totalTicks mismatch`);
    assert.strictEqual(proc.contactTime, recorded.debrief.contactTime, `${label} contactTime mismatch`);
    assert.strictEqual(proc.reason, recorded.debrief.reason, `${label} reason mismatch`);
    assert.strictEqual(proc.score, recorded.lesson.score, `${label} lesson.score mismatch`);
    assert.strictEqual(proc.summary, recorded.lesson.summary, `${label} lesson.summary mismatch`);
    assert.strictEqual(proc.rowCount, recorded.blackbox.length, `${label} rowCount mismatch`);
    assert.strictEqual(proc.blackboxJsonSha256, recorded.blackboxJsonSha256, `${label} blackbox JSON SHA-256 mismatch`);
    assert.strictEqual(proc.blackboxCsvSha256, recorded.blackboxCsvSha256, `${label} blackbox CSV SHA-256 mismatch`);
  }

  assert.strictEqual(proc1.blackboxJsonSha256, proc2.blackboxJsonSha256);
  assert.strictEqual(proc1.blackboxCsvSha256, proc2.blackboxCsvSha256);

  console.log(
    `[Two-Process Proof] pid1=${proc1.pid} pid2=${proc2.pid} | ticks=${proc1.totalTicks} | ` +
    `contact=${proc1.contactTime.toFixed(6)}s | score=${proc1.score} (${proc1.reason}) | ` +
    `jsonSha256=${proc1.blackboxJsonSha256.slice(0, 16)} | csvSha256=${proc1.blackboxCsvSha256.slice(0, 16)}`
  );
});

test('[Session] Changing atmosphere or IMU seed in session-v1 produces a distinct recomputed trajectory', () => {
  const base = recordCivilApproachSession({ atmosphereSeed: 0x13579BDF, imuSeed: 0x2468ACE0, totalTicks: 600 });
  const altEnv = JSON.parse(base.json);
  altEnv.initial.seeds.atmosphere = 0xCAFEBABE;
  altEnv.initial.seeds.imu = 0xDEADBEEF;

  const rBase = recomputeFlightSession(base.json);
  const rAlt = recomputeFlightSession(altEnv);
  assert.strictEqual(sha256Hex(JSON.stringify(rBase.blackbox)), base.blackboxJsonSha256);
  assert.notStrictEqual(
    sha256Hex(JSON.stringify(rAlt.blackbox)),
    base.blackboxJsonSha256,
    'Custom atmosphere/IMU seeds must materially affect pilot-mode recomputation'
  );
});

// ---------------------------------------------------------------------------
// 2. Separate playback consumer contract (session-v1, legacy JSON, CSV)
// ---------------------------------------------------------------------------

test('[Session] Playback track on session-v1 exposes full 6DOF pose, midpoint interpolation, and shortest-arc yaw wrap', () => {
  const recorded = recordCivilApproachSession({ totalTicks: 300 });
  const track = createPlaybackTrack(recorded.json);

  assert.strictEqual(track.format, 'session-v1');
  assert.strictEqual(track.schemaVersion, 1);
  assert.strictEqual(track.hasFullPose, true);
  assert.strictEqual(track.frameCount, recorded.envelope.samples.length);
  assert.deepStrictEqual(track.warnings, []);
  assert.ok(track.durationS > 4.5);

  for (const f of track.frames) {
    for (const key of ['northM', 'eastM', 'altitudeM', 'rollDeg', 'pitchDeg', 'yawDeg']) {
      assert.ok(Number.isFinite(f[key]), `Expected finite ${key} in session-v1 frame, got ${f[key]}`);
    }
  }

  // Midpoint interpolation between two consecutive recorded frames
  const a = track.frames[5];
  const b = track.frames[6];
  const midT = (a.timeS + b.timeS) / 2;
  const mid = samplePlaybackAt(track, midT);
  assert.ok(Math.abs(mid.northM - (a.northM + b.northM) / 2) < 1e-9);
  assert.ok(Math.abs(mid.eastM - (a.eastM + b.eastM) / 2) < 1e-9);
  assert.ok(Math.abs(mid.altitudeM - (a.altitudeM + b.altitudeM) / 2) < 1e-9);
  assert.ok(Math.abs(mid.pitchDeg - (a.pitchDeg + b.pitchDeg) / 2) < 1e-9);

  // Endpoint clamping & null on empty track
  assert.strictEqual(samplePlaybackAt(track, -5).timeS, track.frames[0].timeS);
  assert.strictEqual(samplePlaybackAt(track, 999).timeS, track.frames.at(-1).timeS);
  assert.strictEqual(samplePlaybackAt(track, Number.NaN).timeS, track.frames[0].timeS);
  assert.strictEqual(samplePlaybackAt({ frames: [] }, 0), null);

  // Shortest-arc yaw wrap: 355° -> 5° midpoint MUST be 0° (never 180°)
  const wrapRecord = {
    schema: FLIGHT_SESSION_SCHEMA,
    schemaVersion: 1,
    samples: [
      { timeS: 0, northM: 0, eastM: 0, altitudeM: 50, rollDeg: 175, pitchDeg: 0, yawDeg: 355 },
      { timeS: 1, northM: 20, eastM: 0, altitudeM: 50, rollDeg: -175, pitchDeg: 0, yawDeg: 5 },
      { timeS: 2, northM: 40, eastM: 0, altitudeM: 50, rollDeg: 175, pitchDeg: 0, yawDeg: 355 },
    ],
  };
  const wrapTrack = createPlaybackTrack(wrapRecord);
  assert.strictEqual(wrapTrack.hasFullPose, true);

  const midForward = samplePlaybackAt(wrapTrack, 0.5);
  assert.ok(Math.abs(midForward.yawDeg) < 1e-9 || Math.abs(midForward.yawDeg - 360) < 1e-9,
    `Expected yaw wrap midpoint 0°, got ${midForward.yawDeg}`);
  assert.ok(Math.abs(Math.abs(midForward.rollDeg) - 180) < 1e-9,
    `Expected roll wrap midpoint ±180°, got ${midForward.rollDeg}`);

  const midReverse = samplePlaybackAt(wrapTrack, 1.5);
  assert.ok(Math.abs(midReverse.yawDeg) < 1e-9 || Math.abs(midReverse.yawDeg - 360) < 1e-9,
    `Expected reverse yaw wrap midpoint 0°, got ${midReverse.yawDeg}`);
});

test('[Session] Legacy unversioned debrief JSON is playable without faking 6DOF pose and rejects recompute', () => {
  const legacyDebrief = {
    kind: 'landing',
    contactTime: 1.0,
    reason: 'soft',
    samples: [
      { timeS: 0.0, altitudeM: 20.0, rollDeg: 2.0, pitchDeg: -3.0, tasMs: 22.0, aoaDeg: 4.0, nZ: 1.0, packVoltageV: 15.2, currentA: 12.0, escTemp: 38.0, throttle: 0.2 },
      { timeS: 1.0, altitudeM: 0.2, rollDeg: 0.0, pitchDeg: 4.0, tasMs: 14.0, aoaDeg: 8.0, nZ: 1.1, packVoltageV: 15.4, currentA: 0.5, escTemp: 37.0, throttle: 0.0 },
    ],
  };

  const parsed = parseFlightRecord(JSON.stringify(legacyDebrief));
  assert.strictEqual(parsed.format, 'legacy-debrief-json');
  assert.strictEqual(parsed.schema, null);
  assert.strictEqual(parsed.schemaVersion, 0);
  assert.strictEqual(parsed.playable, true);
  assert.strictEqual(parsed.recomputable, false);
  assert.strictEqual(parsed.debrief.contactTime, 1.0);
  assert.strictEqual(parsed.debrief.reason, 'soft');
  assert.ok(parsed.warnings.length >= 1);

  const track = createPlaybackTrack(parsed);
  assert.strictEqual(track.format, 'legacy-debrief-json');
  assert.strictEqual(track.schemaVersion, 0);
  assert.strictEqual(track.hasFullPose, false);
  assert.ok(track.warnings.some(w => /6DOF|northM/i.test(w)), `Expected 6DOF warning, got ${track.warnings}`);

  for (const sample of [track.frames[0], track.frames[1], samplePlaybackAt(track, 0.5)]) {
    assert.strictEqual(sample.northM, null, 'Missing northM must stay null, never 0');
    assert.strictEqual(sample.eastM, null, 'Missing eastM must stay null, never 0');
    assert.strictEqual(sample.yawDeg, null, 'Missing yawDeg must stay null, never 0');
  }
  const mid = samplePlaybackAt(track, 0.5);
  assert.ok(Math.abs(mid.altitudeM - 10.1) < 1e-9);
  assert.ok(Math.abs(mid.tasMs - 18.0) < 1e-9);

  assert.throws(
    () => recomputeFlightSession(legacyDebrief),
    err => err instanceof UnsupportedFlightRecordError &&
      err.code === 'INVALID_RECORD' &&
      err.foundVersion === 0 &&
      JSON.stringify(err.supportedVersions) === JSON.stringify([1])
  );
});

test('[Session] Legacy and new 6DOF blackbox CSV (including quoted/escaped cells) parse for playback and reject recompute', () => {
  // 1. New 6DOF CSV generated by blackboxCsv
  const recorded = recordCivilApproachSession({ totalTicks: 180 });
  const newCsv = blackboxCsv(recorded.blackbox);
  const parsedNew = parseFlightRecord(newCsv);
  assert.strictEqual(parsedNew.format, 'blackbox-csv');
  assert.strictEqual(parsedNew.schemaVersion, 0);
  assert.strictEqual(parsedNew.playable, true);
  assert.strictEqual(parsedNew.recomputable, false);

  const newTrack = createPlaybackTrack(newCsv);
  assert.strictEqual(newTrack.hasFullPose, true);
  assert.strictEqual(newTrack.frameCount, recorded.blackbox.length);
  const midNew = samplePlaybackAt(newTrack, 1.0);
  assert.ok(Number.isFinite(midNew.northM) && Number.isFinite(midNew.eastM) && Number.isFinite(midNew.yawDeg));

  assert.throws(
    () => recomputeFlightSession(newCsv),
    err => err instanceof UnsupportedFlightRecordError && err.code === 'INVALID_RECORD'
  );

  // 2. Legacy CSV (no northM/eastM/yawDeg) with RFC-4180 quoted/escaped cells
  const legacyCsv = [
    'timeS,altitudeM,rollDeg,pitchDeg,tasMs,note',
    '0,30.5,-1.5,2.0,21.0,"approach, ""steady"" glide"',
    '1,24.5,0.5,3.0,19.0,"flare, ""ok"""',
  ].join('\r\n');

  const rawParsed = parseBlackboxCsv(legacyCsv);
  assert.strictEqual(rawParsed.samples.length, 2);
  assert.strictEqual(rawParsed.samples[0].note, 'approach, "steady" glide');
  assert.strictEqual(rawParsed.samples[1].note, 'flare, "ok"');

  const parsedLegacyCsv = parseFlightRecord(legacyCsv);
  assert.strictEqual(parsedLegacyCsv.format, 'blackbox-csv');
  assert.strictEqual(parsedLegacyCsv.playable, true);
  assert.strictEqual(parsedLegacyCsv.recomputable, false);

  const legacyTrack = createPlaybackTrack(parsedLegacyCsv);
  assert.strictEqual(legacyTrack.hasFullPose, false);
  const midLegacy = samplePlaybackAt(legacyTrack, 0.5);
  assert.strictEqual(midLegacy.northM, null);
  assert.strictEqual(midLegacy.eastM, null);
  assert.strictEqual(midLegacy.yawDeg, null);
  assert.ok(Math.abs(midLegacy.altitudeM - 27.5) < 1e-9);
});

// ---------------------------------------------------------------------------
// 3. Unsupported / ambiguous version & malformed record rejection
// ---------------------------------------------------------------------------

test('[Session] Rejects unsupported schemaVersion, unknown schema, empty input, and malformed JSON with exact codes', () => {
  const cases = [
    ['schemaVersion 2', { schema: FLIGHT_SESSION_SCHEMA, schemaVersion: 2, samples: [] }, 'UNSUPPORTED_SCHEMA_VERSION', 2],
    ['schemaVersion 99', { schema: FLIGHT_SESSION_SCHEMA, schemaVersion: 99, samples: [] }, 'UNSUPPORTED_SCHEMA_VERSION', 99],
    ['schemaVersion "1" string', { schema: FLIGHT_SESSION_SCHEMA, schemaVersion: '1', samples: [] }, 'UNSUPPORTED_SCHEMA_VERSION', '1'],
    ['schemaVersion null', { schema: FLIGHT_SESSION_SCHEMA, schemaVersion: null, samples: [] }, 'UNSUPPORTED_SCHEMA_VERSION', null],
    ['missing schemaVersion when schema set', { schema: FLIGHT_SESSION_SCHEMA, samples: [] }, 'UNSUPPORTED_SCHEMA_VERSION', null],
    ['unknown schema', { schema: 'other.schema', schemaVersion: 1, samples: [] }, 'UNKNOWN_SCHEMA', 1],
    ['schemaVersion without schema', { schemaVersion: 1, samples: [] }, 'UNKNOWN_SCHEMA', 1],
    ['empty string', '', 'INVALID_RECORD', null],
    ['whitespace string', '   \r\n\t  ', 'INVALID_RECORD', null],
    ['malformed JSON object', '{broken json', 'INVALID_RECORD', null],
    ['JSON array string', '[1, 2, 3]', 'INVALID_RECORD', null],
    ['object missing samples', { kind: 'landing' }, 'INVALID_RECORD', null],
    ['CSV missing timeS column', 'alt,speed\r\n10,20', 'INVALID_RECORD', null],
  ];

  for (const [label, input, expectedCode, expectedFoundVersion] of cases) {
    assert.throws(
      () => parseFlightRecord(input),
      err => {
        assert.ok(err instanceof UnsupportedFlightRecordError, `${label}: expected UnsupportedFlightRecordError`);
        assert.strictEqual(err.code, expectedCode, `${label}: wrong error code`);
        assert.strictEqual(err.foundVersion, expectedFoundVersion, `${label}: wrong foundVersion`);
        assert.deepStrictEqual(err.supportedVersions, [1], `${label}: wrong supportedVersions`);
        return true;
      },
      `${label}: did not throw`
    );
  }
});

// ---------------------------------------------------------------------------
// 4. Determinism boundary, v2.0 contract, and sim_debrief loadDebriefRecord
// ---------------------------------------------------------------------------

test('[Session] Determinism boundary, v2.0 contract, and sim_debrief.loadDebriefRecord integration', () => {
  assert.strictEqual(FLIGHT_SESSION_SCHEMA, 'supernova.flight_session');
  assert.strictEqual(FLIGHT_SESSION_VERSION, 1);
  assert.deepStrictEqual(SUPPORTED_SESSION_VERSIONS, [1]);
  assert.strictEqual(ENGINE_VERSION, 'v2.0');

  assert.strictEqual(DETERMINISM_BOUNDARY.level, 'same-engine-fixed-tick');
  assert.strictEqual(DETERMINISM_BOUNDARY.fixedDt, FIXED_PHYSICS_DT);
  assert.strictEqual(DETERMINISM_BOUNDARY.fixedHz, FIXED_PHYSICS_HZ);
  assert.ok(typeof DETERMINISM_BOUNDARY.guarantees === 'string' && DETERMINISM_BOUNDARY.guarantees.length > 20);
  assert.ok(typeof DETERMINISM_BOUNDARY.limitations === 'string' && DETERMINISM_BOUNDARY.limitations.length > 20);

  // loadDebriefRecord on session-v1
  const recorded = recordCivilApproachSession({ totalTicks: 120 });
  const loadedV1 = loadDebriefRecord(recorded.json);
  assert.strictEqual(loadedV1.parsed.format, 'session-v1');
  assert.strictEqual(loadedV1.parsed.recomputable, true);
  assert.strictEqual(loadedV1.parsed.engineVersion, 'v2.0');
  assert.strictEqual(loadedV1.playback.hasFullPose, true);
  assert.strictEqual(loadedV1.playback.frameCount, recorded.blackbox.length);

  // loadDebriefRecord on legacy debrief JSON
  const loadedLegacy = loadDebriefRecord({
    kind: 'crash',
    contactTime: 2.0,
    reason: 'hard_impact',
    samples: [
      { timeS: 0, altitudeM: 12, rollDeg: 0, pitchDeg: -5, tasMs: 18 },
      { timeS: 2, altitudeM: 0, rollDeg: 10, pitchDeg: -15, tasMs: 12 },
    ],
  });
  assert.strictEqual(loadedLegacy.parsed.format, 'legacy-debrief-json');
  assert.strictEqual(loadedLegacy.parsed.recomputable, false);
  assert.strictEqual(loadedLegacy.playback.hasFullPose, false);
  assert.strictEqual(loadedLegacy.playback.frames[0].northM, null);

  // loadDebriefRecord on CSV
  const loadedCsv = loadDebriefRecord(blackboxCsv(recorded.blackbox));
  assert.strictEqual(loadedCsv.parsed.format, 'blackbox-csv');
  assert.strictEqual(loadedCsv.parsed.recomputable, false);
  assert.strictEqual(loadedCsv.playback.hasFullPose, true);

  // loadDebriefRecord propagates UnsupportedFlightRecordError on unsupported version
  assert.throws(
    () => loadDebriefRecord({ schema: FLIGHT_SESSION_SCHEMA, schemaVersion: 2, samples: [] }),
    err => err instanceof UnsupportedFlightRecordError && err.code === 'UNSUPPORTED_SCHEMA_VERSION'
  );
});

// ---------------------------------------------------------------------------
// 5. B1 Regression: Mid-flight realism, failures, and params mutations
// ---------------------------------------------------------------------------

test('[Session B1] Mid-flight pilot -> standard realism toggle in landing recomputes bit-identically across two fresh processes', () => {
  const sim = new VTailFlightSim('runway', makeSuperNovaPilotParams());
  sim.reset('approach', { atmosphereSeed: 0x20261204, imuSeed: 0x11223344 });
  const initialParams = sim.getAircraftParams();
  const lesson = new FlightLesson('landing', sim.getState(), undefined, initialParams.cruiseSpeedMs);
  const recorder = new SessionRecorder();
  recorder.start({
    preset: 'approach',
    lessonId: 'landing',
    profileName: 'SuperNova',
    resolvedParams: initialParams,
    resetOptions: {},
    wind: sim.getWindConfig(),
    seeds: sim.getSeeds(),
    source: 'virtual',
    fixedDt: FIXED_PHYSICS_DT,
  });

  // 25 s approach with realism toggled from pilot -> standard at tick 138 (~2.3 s)
  const totalTicks = 25 * FIXED_PHYSICS_HZ;
  for (let tick = 0; tick < totalTicks; tick++) {
    if (tick === 138) {
      sim.setRealismMode('standard');
      recorder.recordRealismChange(tick, 'standard');
    }
    const input = {
      roll: 0,
      pitch: 0.02,
      yaw: 0,
      throttle: 0.0,
      brake: 0,
      flapPos: 0,
      armedSwitch: true,
      modePos: 2,
      failsafe: false,
      lostComms: false,
      pitchInverted: false,
    };
    recorder.recordInput(tick, 'virtual', input);
    sim.setInput(input);
    sim.step(FIXED_PHYSICS_DT);
    lesson.step(sim.getState(), FIXED_PHYSICS_DT);
  }

  recorder.setTotalTicks(totalTicks);
  const blackbox = sim.getBlackbox();
  const debrief = sim.getDebrief();
  const envelope = recorder.buildEnvelope({ debrief, samples: blackbox, lesson });
  const jsonText = JSON.stringify(envelope);

  assert.ok(envelope.events.some(ev => ev.type === 'realism' && ev.tick === 138 && ev.realismMode === 'standard'));
  assert.strictEqual(parseFlightRecord(jsonText).recomputable, true);

  // Recompute in-process first
  const localRec = recomputeFlightSession(envelope);
  assert.strictEqual(localRec.blackbox.length, blackbox.length);
  assert.strictEqual(localRec.lesson.score, lesson.score);
  assert.strictEqual(localRec.lesson.summary, lesson.summary);
  assert.strictEqual(localRec.debrief?.contactTime ?? null, debrief?.contactTime ?? null);
  assert.strictEqual(JSON.stringify(localRec.blackbox), JSON.stringify(blackbox));

  // Recompute in two independent fresh Node child processes
  const r1 = runFreshChildRecompute(jsonText);
  const r2 = runFreshChildRecompute(jsonText);
  assert.notStrictEqual(r1.pid, r2.pid);
  assert.strictEqual(r1.blackboxJsonSha256, r2.blackboxJsonSha256);
  assert.strictEqual(r1.blackboxCsvSha256, r2.blackboxCsvSha256);
  assert.strictEqual(r1.blackboxJsonSha256, sha256Hex(JSON.stringify(blackbox)));
  assert.strictEqual(r1.blackboxCsvSha256, sha256Hex(blackboxCsv(blackbox)));
  assert.strictEqual(r1.score, lesson.score);
  assert.strictEqual(r1.summary, lesson.summary);
  assert.strictEqual(r1.contactTime, debrief?.contactTime ?? null);
});

test('[Session B1] Mid-flight standard -> pilot, failures toggle, and params update recompute deterministically', () => {
  const sim = new VTailFlightSim('runway', {
    ...makeSuperNovaPilotParams(),
    realismMode: 'standard',
    failuresEnabled: false,
  });
  sim.reset('cruise', { atmosphereSeed: 0xABCDEF01, imuSeed: 0x01020304 });
  const initialParams = sim.getAircraftParams();
  const recorder = new SessionRecorder();
  recorder.start({
    preset: 'cruise',
    lessonId: 'free',
    profileName: 'SuperNova',
    resolvedParams: initialParams,
    resetOptions: {},
    wind: sim.getWindConfig(),
    seeds: sim.getSeeds(),
    source: 'virtual',
    fixedDt: FIXED_PHYSICS_DT,
  });

  const totalTicks = 180; // 3.0 s
  for (let tick = 0; tick < totalTicks; tick++) {
    if (tick === 30) {
      sim.setRealismMode('pilot');
      recorder.recordRealismChange(tick, 'pilot');
    }
    if (tick === 60) {
      sim.setFailuresEnabled(true);
      recorder.recordFailuresChange(tick, true);
    }
    if (tick === 90) {
      sim.setAircraftParams({ ...sim.getAircraftParams(), payloadMassKg: 0.4 });
      recorder.recordParamsChange(tick, sim.getAircraftParams());
    }
    const input = {
      roll: 0,
      pitch: 0,
      yaw: 0,
      throttle: 0.55,
      brake: 0,
      flapPos: 0,
      armedSwitch: true,
      modePos: 2,
      failsafe: false,
      lostComms: false,
      pitchInverted: false,
    };
    recorder.recordInput(tick, 'virtual', input);
    sim.setInput(input);
    sim.step(FIXED_PHYSICS_DT);
  }

  recorder.setTotalTicks(totalTicks);
  const blackbox = sim.getBlackbox();
  const envelope = recorder.buildEnvelope({ debrief: sim.getDebrief(), samples: blackbox, lesson: null });
  const rec = recomputeFlightSession(envelope);
  assert.strictEqual(rec.blackbox.length, blackbox.length);
  assert.strictEqual(JSON.stringify(rec.blackbox), JSON.stringify(blackbox));
  assert.strictEqual(sha256Hex(blackboxCsv(rec.blackbox)), sha256Hex(blackboxCsv(blackbox)));
});

test('[Session B1] Unknown event type or recomputable=false stays playback-only and rejects recomputation cleanly', () => {
  const recorded = recordCivilApproachSession({ totalTicks: 60 });
  const withUnknownEvent = structuredClone(recorded.envelope);
  withUnknownEvent.events.push({ tick: 10, type: 'future_unreplayable_mutation', value: 1 });

  const parsedUnknown = parseFlightRecord(withUnknownEvent);
  assert.strictEqual(parsedUnknown.format, 'session-v1');
  assert.strictEqual(parsedUnknown.recomputable, false);
  const track = createPlaybackTrack(parsedUnknown);
  assert.strictEqual(track.frameCount, withUnknownEvent.samples.length);
  assert.throws(
    () => recomputeFlightSession(withUnknownEvent),
    err => err instanceof UnsupportedFlightRecordError && err.code === 'NOT_RECOMPUTABLE'
  );

  const explicitNonRecomp = structuredClone(recorded.envelope);
  explicitNonRecomp.recomputable = false;
  const parsedFlag = parseFlightRecord(explicitNonRecomp);
  assert.strictEqual(parsedFlag.recomputable, false);
  assert.throws(
    () => recomputeFlightSession(explicitNonRecomp),
    err => err instanceof UnsupportedFlightRecordError && err.code === 'NOT_RECOMPUTABLE'
  );
});

test('[SN03] Playback preserves null gaps, real zeros, shortest-arc yaw wraparound, and edge cases', () => {
  const track = createPlaybackTrack({
    format: 'legacy-debrief-json',
    samples: [
      { timeS: 10, tasMs: 8, yawDeg: 359 },
      { timeS: 10.1, tasMs: null, yawDeg: 1 },
      { timeS: 10.2, tasMs: 42, yawDeg: 3 },
    ],
  });
  const atGap = samplePlaybackAt(track, 10.1);
  assert.strictEqual(atGap.tasMs, null, 'Gap at 10.1s must remain null, never bridged');
  assert.strictEqual(atGap.sampleKind, 'measured');
  assert.strictEqual(atGap.isInterpolated, false);
  assert.ok(atGap.missingFields.includes('tasMs'));

  const atLeft = samplePlaybackAt(track, 10.05);
  assert.strictEqual(atLeft.tasMs, null, 'Interval touching null gap (10.05s) must return null');
  assert.strictEqual(atLeft.sampleKind, 'interpolated');
  assert.strictEqual(atLeft.isInterpolated, true);
  assert.ok(atLeft.yawDeg < 0.01 || atLeft.yawDeg > 359.99, `Expected yaw ~0 deg across 359->1 wrap, got ${atLeft.yawDeg}`);

  const atRight = samplePlaybackAt(track, 10.15);
  assert.strictEqual(atRight.tasMs, null, 'Interval touching null gap (10.15s) must return null');

  // Real numeric zero MUST remain 0 (not treated as missing/null).
  const zeroTrack = createPlaybackTrack({
    format: 'legacy-debrief-json',
    samples: [
      { timeS: 5.0, tasMs: 0, altitudeM: 0 },
      { timeS: 5.2, tasMs: 10, altitudeM: 20 },
    ],
  });
  assert.strictEqual(samplePlaybackAt(zeroTrack, 5.0).tasMs, 0);
  assert.strictEqual(samplePlaybackAt(zeroTrack, 5.0).altitudeM, 0);
  assert.ok(Math.abs(samplePlaybackAt(zeroTrack, 5.1).tasMs - 5) < 1e-9);
  assert.strictEqual(samplePlaybackAt(zeroTrack, 4.0).sampleKind, 'clamped');
  assert.strictEqual(samplePlaybackAt(zeroTrack, 9.0).sampleKind, 'clamped');

  // Circular buffer non-zero start, single sample, empty, duplicate timestamps, rewind.
  assert.strictEqual(zeroTrack.startTimeS, 5.0);
  assert.strictEqual(zeroTrack.endTimeS, 5.2);
  assert.strictEqual(samplePlaybackAt(createPlaybackTrack({ format: 'legacy-debrief-json', samples: [] }), 1), null);
  const single = createPlaybackTrack({ format: 'legacy-debrief-json', samples: [{ timeS: 42.5, tasMs: 12 }] });
  assert.strictEqual(samplePlaybackAt(single, 42.5).tasMs, 12);
  assert.strictEqual(samplePlaybackAt(single, 0).sampleKind, 'clamped');

  const dup = createPlaybackTrack({
    format: 'legacy-debrief-json',
    samples: [
      { timeS: 1, tasMs: 10 },
      { timeS: 1, tasMs: 14 },
      { timeS: 2, tasMs: 20 },
    ],
  });
  const atDup = samplePlaybackAt(dup, 1.0);
  assert.ok(Number.isFinite(atDup.tasMs));
  assert.strictEqual(atDup.sampleKind, 'measured');

  // Rewind consistency A -> B -> A
  const sA1 = samplePlaybackAt(zeroTrack, 5.1);
  samplePlaybackAt(zeroTrack, 5.2);
  const sA2 = samplePlaybackAt(zeroTrack, 5.1);
  assert.deepStrictEqual(sA1, sA2);

  // Missing contactTime yields disabled event marker with explanation
  const noTimeTrack = createPlaybackTrack({
    kind: 'crash',
    reason: 'stall',
    contactTime: null,
    samples: [{ timeS: 1, tasMs: 12, aoaDeg: 14 }],
  });
  const evs = extractPlaybackEvents(noTimeTrack);
  const contactEv = evs.find(e => e.id === 'contact');
  assert.ok(contactEv);
  assert.strictEqual(contactEv.available, false);
  assert.strictEqual(contactEv.timeS, null);
  assert.ok(contactEv.reason);

  // Corrupt/invalid record raises UnsupportedFlightRecordError
  assert.throws(() => parseFlightRecord('{broken json'), UnsupportedFlightRecordError);
  assert.throws(() => parseFlightRecord({ notSamples: 1 }), UnsupportedFlightRecordError);
});

test('[Session RTE] mapId is recorded in session metadata; rte_kulliyesi sessions are playback-only while flat maps remain recomputable', () => {
  const sim = new VTailFlightSim('airborne', makeSuperNovaPilotParams());
  const params = sim.getAircraftParams();
  const recRte = new SessionRecorder();
  recRte.start({
    preset: 'airborne',
    lessonId: 'free',
    profileName: 'SuperNova',
    mapId: 'rte_kulliyesi',
    resolvedParams: params,
    wind: sim.getWindConfig(),
    seeds: sim.getSeeds(),
    source: 'virtual',
    fixedDt: FIXED_PHYSICS_DT,
  });
  for (let tick = 0; tick < 30; tick++) {
    const input = { roll: 0, pitch: 0, yaw: 0, throttle: 0.55, armedSwitch: true, modePos: 2 };
    recRte.recordInput(tick, 'virtual', input);
    sim.setInput(input);
    sim.step(FIXED_PHYSICS_DT);
  }
  recRte.setTotalTicks(30);
  const envRte = recRte.buildEnvelope({ debrief: sim.getDebrief(), samples: sim.getBlackbox(), lesson: null });

  assert.strictEqual(envRte.initial.mapId, 'rte_kulliyesi');
  assert.strictEqual(envRte.recomputable, false);
  assert.ok(typeof envRte.nonRecomputableReason === 'string' && envRte.nonRecomputableReason.length > 10);

  const parsedRte = parseFlightRecord(JSON.stringify(envRte));
  assert.strictEqual(parsedRte.format, 'session-v1');
  assert.strictEqual(parsedRte.mapId, 'rte_kulliyesi');
  assert.strictEqual(parsedRte.playable, true);
  assert.strictEqual(parsedRte.recomputable, false);
  assert.ok(parsedRte.warnings.some(w => /RTE Külliyesi|playback/i.test(w)));

  const trackRte = createPlaybackTrack(parsedRte);
  assert.strictEqual(trackRte.hasFullPose, true);
  assert.strictEqual(trackRte.frameCount, envRte.samples.length);

  assert.throws(
    () => recomputeFlightSession(envRte),
    err => err instanceof UnsupportedFlightRecordError && err.code === 'NOT_RECOMPUTABLE'
  );

  // Even if recomputable flag is stripped manually, initial.mapId === 'rte_kulliyesi' stays non-recomputable
  const strippedRte = structuredClone(envRte);
  delete strippedRte.recomputable;
  delete strippedRte.nonRecomputableReason;
  const parsedStripped = parseFlightRecord(strippedRte);
  assert.strictEqual(parsedStripped.recomputable, false);
  assert.ok(parsedStripped.warnings.some(w => /RTE Külliyesi/i.test(w)));

  // Flat map ('modern') remains recomputable=true and replays bit-identically
  const simFlat = new VTailFlightSim('airborne', makeSuperNovaPilotParams());
  const recFlat = new SessionRecorder();
  recFlat.start({
    preset: 'airborne',
    lessonId: 'free',
    profileName: 'SuperNova',
    mapId: 'modern',
    resolvedParams: simFlat.getAircraftParams(),
    wind: simFlat.getWindConfig(),
    seeds: simFlat.getSeeds(),
    source: 'virtual',
    fixedDt: FIXED_PHYSICS_DT,
  });
  for (let tick = 0; tick < 30; tick++) {
    const input = { roll: 0, pitch: 0, yaw: 0, throttle: 0.55, armedSwitch: true, modePos: 2 };
    recFlat.recordInput(tick, 'virtual', input);
    simFlat.setInput(input);
    simFlat.step(FIXED_PHYSICS_DT);
  }
  recFlat.setTotalTicks(30);
  const envFlat = recFlat.buildEnvelope({ debrief: simFlat.getDebrief(), samples: simFlat.getBlackbox(), lesson: null });
  assert.strictEqual(envFlat.initial.mapId, 'modern');
  assert.strictEqual(envFlat.recomputable, true);
  const parsedFlat = parseFlightRecord(envFlat);
  assert.strictEqual(parsedFlat.recomputable, true);
  assert.strictEqual(parsedFlat.mapId, 'modern');
  const recomputedFlat = recomputeFlightSession(envFlat);
  assert.strictEqual(JSON.stringify(recomputedFlat.blackbox), JSON.stringify(simFlat.getBlackbox()));
});

function makeSyntheticRteTerrainFixture() {
  const gridWidth = 17;
  const gridHeight = 17;
  const meta = {
    gridWidth,
    gridHeight,
    boundsLocalM: { xMin: -200, xMax: 200, zMin: -200, zMax: 200 },
    originLat: 40.94561234,
    originLon: 29.15239876,
    originElevM: 100.0625,
  };
  const heights = new Float32Array(gridWidth * gridHeight);
  for (let iy = 0; iy < gridHeight; iy++) {
    for (let ix = 0; ix < gridWidth; ix++) {
      // Gentle slope + edge-case values near 0.0625
      heights[iy * gridWidth + ix] = ix * 0.25 + iy * 0.125 - 1.0;
    }
  }
  const colliders = {
    cellSizeM: 32.0,
    buildings: [
      {
        id: 'b_edge',
        minX: 10.0625,
        maxX: 30.0625,
        minZ: -20.0,
        maxZ: -0.0,
        skirtY: -5.0,
        roofY: 22.5,
        deckY: 22.5,
        visualTopY: 23.2,
        eaveOutsetM: 0.4,
        eaveMinY: 21.0,
        eaveMaxY: 22.5,
        outer: [[10.0625, -20.0], [30.0625, -20.0], [30.0625, -0.0], [10.0625, -0.0]],
        inners: [],
      },
    ],
    grid: { '0,-1': [0], '1,-1': [0] },
    obstacles: [
      { id: 't_1', x: -12.0, z: -12.0, radiusM: 1.5, minY: -2.0, maxY: 11.0 },
    ],
    obstacleGrid: { '-1,-1': [0] },
  };
  const dataVersion = 'rte-data-1';
  const physicsDataSha256 = computeRtePhysicsDataSha256({ dataVersion, meta, heights, colliders });
  const takeoffPad = { x: 0, y: 0, z: 0, headingDeg: 0 };
  return { dataVersion, meta, heights, colliders, takeoffPad, physicsDataSha256 };
}

test('[Session F5 RTE] Versioned mapData enables bit-identical in-process and two-fresh-process recomputation', () => {
  const fx = makeSyntheticRteTerrainFixture();
  const terrainData = {
    dataVersion: fx.dataVersion,
    meta: fx.meta,
    heights: fx.heights,
    colliders: fx.colliders,
    takeoffPad: fx.takeoffPad,
  };
  const sim = new VTailFlightSim('runway', makeSuperNovaPilotParams());
  sim.setTerrainContext(createRteTerrainContextFromData(terrainData));
  sim.reset('airborne', { atmosphereSeed: 0x11223344, imuSeed: 0x55667788 });

  const rec = new SessionRecorder();
  rec.start({
    preset: 'airborne',
    lessonId: 'free',
    profileName: 'SuperNova',
    mapId: 'rte_kulliyesi',
    mapData: { dataVersion: fx.dataVersion, physicsDataSha256: fx.physicsDataSha256 },
    resolvedParams: sim.getAircraftParams(),
    wind: sim.getWindConfig(),
    seeds: sim.getSeeds(),
    source: 'virtual',
    fixedDt: FIXED_PHYSICS_DT,
  });
  for (let tick = 0; tick < 90; tick++) {
    const input = { roll: tick < 45 ? 0.08 : -0.05, pitch: 0.02, yaw: 0, throttle: 0.62, armedSwitch: true, modePos: 2 };
    rec.recordInput(tick, 'virtual', input);
    sim.setInput(input);
    sim.step(FIXED_PHYSICS_DT);
  }
  rec.setTotalTicks(90);
  const env = rec.buildEnvelope({ debrief: sim.getDebrief(), samples: sim.getBlackbox(), lesson: null });
  const envJson = JSON.stringify(env);

  assert.strictEqual(env.recomputable, true);
  const parsed = parseFlightRecord(envJson);
  assert.strictEqual(parsed.recomputable, true);
  assert.strictEqual(parsed.mapData.dataVersion, 'rte-data-1');
  assert.strictEqual(parsed.mapData.physicsDataSha256, fx.physicsDataSha256);

  const expectedJsonSha = sha256Hex(JSON.stringify(sim.getBlackbox()));
  const expectedCsvSha = sha256Hex(blackboxCsv(sim.getBlackbox()));

  const inProc = recomputeFlightSession(envJson, { terrainData });
  assert.strictEqual(sha256Hex(JSON.stringify(inProc.blackbox)), expectedJsonSha);
  assert.strictEqual(sha256Hex(blackboxCsv(inProc.blackbox)), expectedCsvSha);

  // Two fresh Node child processes recomputing the exact RTE session
  const childScript = `
    import crypto from 'node:crypto';
    import fs from 'node:fs';
    import { recomputeFlightSession } from ${JSON.stringify(SESSION_MODULE_URL)};
    import { blackboxCsv } from ${JSON.stringify(BLACKBOX_MODULE_URL)};
    const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
    const td = {
      dataVersion: payload.terrainData.dataVersion,
      meta: payload.terrainData.meta,
      heights: new Float32Array(payload.terrainData.heights),
      colliders: payload.terrainData.colliders,
      takeoffPad: payload.terrainData.takeoffPad,
    };
    const r = recomputeFlightSession(payload.envJson, { terrainData: td });
    const h = s => crypto.createHash('sha256').update(s).digest('hex');
    process.stdout.write(JSON.stringify({
      pid: process.pid,
      rowCount: r.blackbox.length,
      jsonSha: h(JSON.stringify(r.blackbox)),
      csvSha: h(blackboxCsv(r.blackbox)),
    }));
  `;
  const payloadStr = JSON.stringify({
    envJson,
    terrainData: { ...terrainData, heights: Array.from(fx.heights) },
  });
  const proc1 = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', childScript], { input: payloadStr, encoding: 'utf8' }));
  const proc2 = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', childScript], { input: payloadStr, encoding: 'utf8' }));
  assert.notStrictEqual(proc1.pid, proc2.pid);
  assert.strictEqual(proc1.jsonSha, expectedJsonSha);
  assert.strictEqual(proc2.jsonSha, expectedJsonSha);
  assert.strictEqual(proc1.csvSha, expectedCsvSha);
  assert.strictEqual(proc2.csvSha, expectedCsvSha);
});

test('[Session F5 RTE] Missing, mismatched version, or mutated terrain/collider SHA-256 raises explicit error', () => {
  const fx = makeSyntheticRteTerrainFixture();
  const terrainData = {
    dataVersion: fx.dataVersion,
    meta: fx.meta,
    heights: fx.heights,
    colliders: fx.colliders,
    takeoffPad: fx.takeoffPad,
  };
  const sim = new VTailFlightSim('runway', makeSuperNovaPilotParams());
  sim.setTerrainContext(createRteTerrainContextFromData(terrainData));
  const rec = new SessionRecorder();
  rec.start({
    preset: 'airborne',
    lessonId: 'free',
    profileName: 'SuperNova',
    mapId: 'rte_kulliyesi',
    mapData: { dataVersion: fx.dataVersion, physicsDataSha256: fx.physicsDataSha256 },
    resolvedParams: sim.getAircraftParams(),
    wind: sim.getWindConfig(),
    seeds: sim.getSeeds(),
    source: 'virtual',
    fixedDt: FIXED_PHYSICS_DT,
  });
  rec.setTotalTicks(5);
  const env = rec.buildEnvelope({ debrief: sim.getDebrief(), samples: sim.getBlackbox(), lesson: null });

  assert.throws(
    () => recomputeFlightSession(env),
    err => err instanceof UnsupportedFlightRecordError && err.code === 'MAP_DATA_REQUIRED'
  );
  assert.throws(
    () => recomputeFlightSession(env, { terrainData: { ...terrainData, dataVersion: 'rte-data-999' } }),
    err => err instanceof UnsupportedFlightRecordError && err.code === 'MAP_DATA_VERSION_MISMATCH'
  );
  const mutatedHeights = new Float32Array(fx.heights);
  mutatedHeights[0] += 0.05;
  assert.throws(
    () => recomputeFlightSession(env, { terrainData: { ...terrainData, heights: mutatedHeights } }),
    err => err instanceof UnsupportedFlightRecordError && err.code === 'MAP_DATA_HASH_MISMATCH'
  );
  const mutatedColliders = structuredClone(fx.colliders);
  mutatedColliders.buildings[0].roofY += 1.0;
  assert.throws(
    () => recomputeFlightSession(env, { terrainData: { ...terrainData, colliders: mutatedColliders } }),
    err => err instanceof UnsupportedFlightRecordError && err.code === 'MAP_DATA_HASH_MISMATCH'
  );
});

test('[Session F5 RTE] Live disk parity against maps/rte_kulliyesi/data_manifest.json', (t) => {
  const dataDir = path.resolve(SIM_DIR, '..', 'maps', 'rte_kulliyesi');
  const manifestPath = path.join(dataDir, 'data_manifest.json');
  if (!fs.existsSync(manifestPath)) {
    t.skip('maps/rte_kulliyesi/data_manifest.json absent on disk (gitignored local dataset)');
    return;
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const meta = JSON.parse(fs.readFileSync(path.join(dataDir, 'meta.json'), 'utf8'));
  const hmBuf = fs.readFileSync(path.join(dataDir, meta.heightmapRawFile || 'heightmap.raw'));
  const colliders = JSON.parse(fs.readFileSync(path.join(dataDir, 'campus_colliders.json'), 'utf8'));
  const actualSha = computeRtePhysicsDataSha256({
    dataVersion: manifest.dataVersion,
    meta,
    heights: new Uint8Array(hmBuf.buffer, hmBuf.byteOffset, hmBuf.byteLength),
    colliders,
  });
  assert.strictEqual(actualSha.length, 64);
  assert.strictEqual(actualSha, String(manifest.physicsDataSha256).toLowerCase());
});
