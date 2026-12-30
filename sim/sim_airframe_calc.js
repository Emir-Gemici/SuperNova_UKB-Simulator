/**
 * First-Principles Airframe Aerodynamics, ISA Atmosphere & Brushless Motor-Prop-Battery Solver
 * Pure ES Module — zero DOM / browser global dependencies.
 */

const DEG2RAD = Math.PI / 180;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function ownLookup(map, key, fallback) {
  return typeof key === 'string' && Object.hasOwn(map, key) ? map[key] : fallback;
}

export const AIRFOIL_LIBRARY = Object.freeze({
  naca_2412: Object.freeze({
    id: 'naca_2412',
    label: 'NACA 2412 (Yarı-Kamburlu · Varsayılan)',
    cl0: 0.22,
    clMax: 1.28,
    stallAlphaDeg: 15.0,
    cd0Wing: 0.011,
  }),
  naca_4412: Object.freeze({
    id: 'naca_4412',
    label: 'NACA 4412 (Yüksek Kaldırma · SuperNova / Teknofest)',
    cl0: 0.38,
    clMax: 1.48,
    stallAlphaDeg: 15.5,
    cd0Wing: 0.0115,
  }),
  clark_y: Object.freeze({
    id: 'clark_y',
    label: 'Clark Y (Eğitim / Yüksek Kaldırma)',
    cl0: 0.28,
    clMax: 1.38,
    stallAlphaDeg: 15.0,
    cd0Wing: 0.012,
  }),
  naca_4415: Object.freeze({
    id: 'naca_4415',
    label: 'NACA 4415 (Yüksek Yük / Teknofest)',
    cl0: 0.42,
    clMax: 1.55,
    stallAlphaDeg: 16.0,
    cd0Wing: 0.013,
  }),
  naca_0012: Object.freeze({
    id: 'naca_0012',
    label: 'NACA 0012 (Simetrik · Akrobasi)',
    cl0: 0.0,
    clMax: 1.15,
    stallAlphaDeg: 13.5,
    cd0Wing: 0.010,
  }),
  mh_45: Object.freeze({
    id: 'mh_45',
    label: 'MH 45 (Uçan Kanat / S-Refleks)',
    cl0: 0.14,
    clMax: 1.12,
    stallAlphaDeg: 13.0,
    cd0Wing: 0.0085,
  }),
  custom: Object.freeze({
    id: 'custom',
    label: 'Özel Profil (Elle Katsayı)',
    cl0: 0.22,
    clMax: 1.28,
    stallAlphaDeg: 15.0,
    cd0Wing: 0.011,
  }),
});

export const TAIL_TYPES = Object.freeze({
  v_tail: Object.freeze({
    id: 'v_tail',
    label: 'V-Kuyruk (Taileron Miks)',
    cd0Tail: 0.005,
    baseStaticMargin: 0.14,
    firmwareModelType: 'PLANE_FULL_HOUSE_V_TAIL',
    endPlateFactor: 1.0,
    cmqFactor: 1.0,
    tailArmScale: 1.0,
  }),
  t_tail: Object.freeze({
    id: 't_tail',
    label: 'T-Kuyruk (Yüksek Yatay + Deep Stall)',
    cd0Tail: 0.0055,
    baseStaticMargin: 0.15,
    firmwareModelType: 'PLANE_FULL_HOUSE',
    endPlateFactor: 1.18,
    cmqFactor: 1.05,
    tailArmScale: 1.02,
  }),
  conventional: Object.freeze({
    id: 'conventional',
    label: 'Konvansiyonel (+) Kuyruk',
    cd0Tail: 0.0052,
    baseStaticMargin: 0.15,
    firmwareModelType: 'PLANE_FULL_HOUSE',
    endPlateFactor: 1.0,
    cmqFactor: 1.0,
    tailArmScale: 1.0,
  }),
  cruciform: Object.freeze({
    id: 'cruciform',
    label: 'Haç Kuyruk (Cruciform)',
    cd0Tail: 0.0054,
    baseStaticMargin: 0.145,
    firmwareModelType: 'PLANE_FULL_HOUSE',
    endPlateFactor: 1.08,
    cmqFactor: 1.02,
    tailArmScale: 1.0,
  }),
  twin_boom: Object.freeze({
    id: 'twin_boom',
    label: 'Çift Bomlu H-Kuyruk (İtici İHA)',
    cd0Tail: 0.0072,
    baseStaticMargin: 0.16,
    firmwareModelType: 'PLANE_FULL_HOUSE',
    endPlateFactor: 1.28,
    cmqFactor: 1.12,
    tailArmScale: 1.08,
  }),
  flying_wing: Object.freeze({
    id: 'flying_wing',
    label: 'Uçan Kanat / Delta (Elevon)',
    cd0Tail: 0.0018,
    baseStaticMargin: 0.08,
    firmwareModelType: 'PLANE_FLYING_WING',
    endPlateFactor: 0.65,
    cmqFactor: 0.42,
    tailArmScale: 0.45,
  }),
  inverted_v_tail: Object.freeze({
    id: 'inverted_v_tail',
    label: 'Ters V-Kuyruk (TB2 / Çift Bom)',
    cd0Tail: 0.0065,
    baseStaticMargin: 0.15,
    firmwareModelType: 'PLANE_FULL_HOUSE_V_TAIL',
    endPlateFactor: 1.08,
    cmqFactor: 1.05,
    tailArmScale: 1.05,
  }),
});

export const WING_PLANFORMS = Object.freeze({
  tapered: Object.freeze({
    id: 'tapered',
    label: 'Trapez / Daralan Kanat (Varsayılan)',
    oswaldScale: 1.0,
    stallAlphaBonusDeg: 0,
    ixxScale: 1.0,
    chordWeights: Object.freeze([0.82, 0.94, 1.04, 1.10, 1.10, 1.10, 1.10, 1.04, 0.94, 0.82]),
  }),
  rectangular: Object.freeze({
    id: 'rectangular',
    label: 'Dikdörtgen / Eğitim Kanadı',
    oswaldScale: 0.96,
    stallAlphaBonusDeg: 0.5,
    ixxScale: 1.08,
    chordWeights: Object.freeze([1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0]),
  }),
  elliptical: Object.freeze({
    id: 'elliptical',
    label: 'Eliptik / Yüksek Verimli Kompozit',
    oswaldScale: 1.08,
    stallAlphaBonusDeg: -0.5,
    ixxScale: 0.94,
    chordWeights: Object.freeze([0.46, 0.75, 0.96, 1.13, 1.24, 1.24, 1.13, 0.96, 0.75, 0.46]),
  }),
  delta: Object.freeze({
    id: 'delta',
    label: 'Delta / Yüksek Ok Açılı Kanat',
    oswaldScale: 0.88,
    stallAlphaBonusDeg: 4.5,
    ixxScale: 0.86,
    chordWeights: Object.freeze([0.36, 0.58, 0.84, 1.12, 1.40, 1.40, 1.12, 0.84, 0.58, 0.36]),
  }),
});

export const WINGTIP_TYPES = Object.freeze({
  standard: Object.freeze({ id: 'standard', label: 'Standart Düz Kanat Ucu', arBonus: 0, cd0Tip: 0, clBetaBonus: 0, cnBetaBonus: 0 }),
  winglet: Object.freeze({ id: 'winglet', label: 'Yukarı Kıvrık Winglet', arBonus: 0.08, cd0Tip: 0.0008, clBetaBonus: -0.012, cnBetaBonus: 0.006 }),
  hoerner: Object.freeze({ id: 'hoerner', label: 'Hoerner Aerodinamik Uç', arBonus: 0.04, cd0Tip: 0.0002, clBetaBonus: -0.004, cnBetaBonus: 0.002 }),
  endplate: Object.freeze({ id: 'endplate', label: 'Uç Plakası (Endplate)', arBonus: 0.10, cd0Tip: 0.0014, clBetaBonus: -0.010, cnBetaBonus: 0.014 }),
});

export const FUSELAGE_TYPES = Object.freeze({
  streamlined: Object.freeze({ id: 'streamlined', label: 'Aerodinamik Kompozit Gövde', cd0Fuse: 0.004, sideForceScale: 1.0, inertiaScale: 1.0 }),
  boxy_trainer: Object.freeze({ id: 'boxy_trainer', label: 'Kutu / Köpük / Görev Yükü Gövdesi', cd0Fuse: 0.0095, sideForceScale: 1.35, inertiaScale: 1.08 }),
  pod_boom: Object.freeze({ id: 'pod_boom', label: 'İnce Pod + Karbon Bom', cd0Fuse: 0.0025, sideForceScale: 0.72, inertiaScale: 0.88 }),
  blended_body: Object.freeze({ id: 'blended_body', label: 'Gövde-Kanat Bütünleşik (BWB)', cd0Fuse: 0.0015, sideForceScale: 0.60, inertiaScale: 0.90 }),
});

export const SURFACE_FINISHES = Object.freeze({
  monokote_film: Object.freeze({ id: 'monokote_film', label: 'Kaplama Filmi / Standart', frictionScale: 1.00 }),
  composite_smooth: Object.freeze({ id: 'composite_smooth', label: 'Pürüzsüz Karbon / Fiberglas Kalıp', frictionScale: 0.90 }),
  epo_foam: Object.freeze({ id: 'epo_foam', label: 'EPO / EPP Köpük Gövde', frictionScale: 1.18 }),
  eps_foam: Object.freeze({ id: 'eps_foam', label: 'EPS Köpük Gövde (Strafor)', frictionScale: 1.24 }),
});

export const MOTOR_LAYOUTS = Object.freeze({
  twin_wing: Object.freeze({
    id: 'twin_wing',
    label: 'Çift Motor · Kanat Üstü (Ters Dönen)',
    motorCount: 2,
    pos: 'wing_tractor',
    cd0Nacelle: 0.004,
  }),
  single_tractor: Object.freeze({
    id: 'single_tractor',
    label: 'Tek Motor · Burun Çekici (Tractor)',
    motorCount: 1,
    pos: 'nose_tractor',
    cd0Nacelle: 0.001,
  }),
  single_pusher: Object.freeze({
    id: 'single_pusher',
    label: 'Tek Motor · Arka İtici (Pusher)',
    motorCount: 1,
    pos: 'aft_pusher',
    cd0Nacelle: 0.0015,
  }),
  twin_pusher: Object.freeze({
    id: 'twin_pusher',
    label: 'Çift Motor · Arka İtici (Ters Dönen)',
    motorCount: 2,
    pos: 'wing_pusher',
    cd0Nacelle: 0.0035,
  }),
});

export const WING_MOUNTS = Object.freeze({
  high: Object.freeze({ id: 'high', label: 'Üstten Kanat (High-Wing)', clBetaBonus: -0.025, verticalOffsetM: 0.055 }),
  mid: Object.freeze({ id: 'mid', label: 'Orta Kanat (Mid-Wing)', clBetaBonus: 0.0, verticalOffsetM: 0.020 }),
  low: Object.freeze({ id: 'low', label: 'Alttan Kanat (Low-Wing)', clBetaBonus: 0.020, verticalOffsetM: -0.025 }),
});

export const GEAR_TYPES = Object.freeze({
  tricycle: Object.freeze({ id: 'tricycle', label: 'Burun Tekerlekli (Tricycle)', cd0Gear: 0.008, gearHeightM: 0.18 }),
  taildragger: Object.freeze({ id: 'taildragger', label: 'Kuyruk Tekerlekli (Taildragger)', cd0Gear: 0.007, gearHeightM: 0.19 }),
  belly_handlaunch: Object.freeze({ id: 'belly_handlaunch', label: 'İniş Takımsız · Gövde / El Fırlatma', cd0Gear: 0.0, gearHeightM: 0.08 }),
});

export const VISUAL_MODELS = Object.freeze({
  classic: Object.freeze({ id: 'classic', label: 'Klasik SuperNova (Beyaz-Mavi / Turuncu Burun)' }),
  supernova_v2: Object.freeze({ id: 'supernova_v2', label: 'SuperNova v2 CAD (Beyaz-Siyah BWB · Winglet · V-Kuyruk)' }),
  supernova_v3: Object.freeze({ id: 'supernova_v3', label: 'SuperNova v3 CAD (Mat Gri Kompozit · İleri Motor Bomlu V-Kuyruk)' }),
});

export const AIRFRAME_TEMPLATES = Object.freeze({
  supernova: Object.freeze({
    id: 'supernova',
    label: 'SuperNova (5.5 kg · NACA 4412 · 4S 8000 · 3115 900KV 11×8.5)',
    params: Object.freeze({
      massKg: 5.5,
      payloadMassKg: 0,
      wingspanM: 1.4,
      wingAreaM2: 0.35,
      tailType: 'v_tail',
      motorLayout: 'twin_wing',
      wingMount: 'high',
      airfoilType: 'naca_4412',
      wingPlanform: 'rectangular',
      wingtipType: 'standard',
      fuselageType: 'streamlined',
      surfaceFinish: 'eps_foam',
      gearType: 'tricycle',
      wingDihedralDeg: 15,
      wingSweepDeg: 0,
      wingWashoutDeg: 0,
      tailArmRatio: 1.0,
      aileronDiffPct: 0,
      hasFlaps: false,
      externalPodDrag: false,
      cgOffsetMacPct: 0,
      vTailDihedralDeg: 45,
      vTailElevatorMix: 0.5,
      vTailRudderMix: 0.5,
      fieldElevationM: 0,
      airTempC: 15,
      batteryCellsS: 4,
      batteryCapacityMah: 8000,
      motorKv: 900,
      motorRmOhm: 0.060,
      escMaxCurrentA: 60,
      propDiameterIn: 11,
      propPitchInHw: 8.5,
      propBlades: 2,
      gravity: 9.80665,
    }),
  }),
  supernova_v2: Object.freeze({
    id: 'supernova_v2',
    label: 'SuperNova v2 (3.2 kg · BWB Kompozit · NACA 2412 · 4S 6000 · 1100KV 9×6)',
    params: Object.freeze({
      massKg: 3.2,
      payloadMassKg: 0,
      wingspanM: 1.45,
      wingAreaM2: 0.35,
      tailType: 'v_tail',
      motorLayout: 'twin_wing',
      wingMount: 'mid',
      airfoilType: 'naca_2412',
      wingPlanform: 'tapered',
      wingtipType: 'winglet',
      fuselageType: 'blended_body',
      surfaceFinish: 'composite_smooth',
      gearType: 'belly_handlaunch',
      visualModel: 'supernova_v2',
      wingDihedralDeg: 1.5,
      wingSweepDeg: 14,
      wingWashoutDeg: 2.0,
      tailArmRatio: 0.72,
      aileronDiffPct: 25,
      hasFlaps: false,
      externalPodDrag: false,
      cgOffsetMacPct: 0,
      vTailDihedralDeg: 42,
      vTailElevatorMix: 0.5,
      vTailRudderMix: 0.5,
      fieldElevationM: 0,
      airTempC: 15,
      batteryCellsS: 4,
      batteryCapacityMah: 6000,
      motorKv: 1100,
      motorRmOhm: 0.055,
      escMaxCurrentA: 55,
      propDiameterIn: 9,
      propPitchInHw: 6,
      propBlades: 2,
      gravity: 9.80665,
    }),
  }),
  supernova_v3: Object.freeze({
    id: 'supernova_v3',
    label: 'SuperNova v3 (4.5 kg · Uzun Menzil Kompozit · NACA 4412 · 6S 8000 · 525KV 11×7)',
    params: Object.freeze({
      massKg: 4.5,
      payloadMassKg: 0,
      wingspanM: 1.80,
      wingAreaM2: 0.43,
      tailType: 'v_tail',
      motorLayout: 'twin_wing',
      wingMount: 'mid',
      airfoilType: 'naca_4412',
      wingPlanform: 'tapered',
      wingtipType: 'hoerner',
      fuselageType: 'streamlined',
      surfaceFinish: 'composite_smooth',
      gearType: 'belly_handlaunch',
      visualModel: 'supernova_v3',
      wingDihedralDeg: 2.5,
      wingSweepDeg: 3.5,
      wingWashoutDeg: 2.0,
      tailArmRatio: 1.05,
      aileronDiffPct: 25,
      hasFlaps: false,
      externalPodDrag: true,
      cgOffsetMacPct: 0,
      vTailDihedralDeg: 38,
      vTailElevatorMix: 0.5,
      vTailRudderMix: 0.5,
      fieldElevationM: 0,
      airTempC: 15,
      batteryCellsS: 6,
      batteryCapacityMah: 8000,
      motorKv: 525,
      motorRmOhm: 0.050,
      escMaxCurrentA: 60,
      propDiameterIn: 11,
      propPitchInHw: 7,
      propBlades: 2,
      gravity: 9.80665,
    }),
  }),
  supernova_vtail: Object.freeze({
    id: 'supernova_vtail',
    label: 'Referans Çift Motor V-Tail (6 kg · NACA 2412)',
    params: Object.freeze({
      massKg: 6.0,
      wingspanM: 1.4,
      wingAreaM2: 0.35,
      tailType: 'v_tail',
      motorLayout: 'twin_wing',
      wingMount: 'mid',
      airfoilType: 'naca_2412',
      gearType: 'tricycle',
      wingDihedralDeg: 0,
      wingSweepDeg: 0,
      hasFlaps: false,
      cgOffsetMacPct: 0,
      vTailDihedralDeg: 45,
      vTailElevatorMix: 0.5,
      vTailRudderMix: 0.5,
      fieldElevationM: 0,
      airTempC: 15,
      batteryCellsS: 6,
      batteryCapacityMah: 6000,
      motorKv: 525,
      motorRmOhm: 0.050,
      escMaxCurrentA: 80,
      propDiameterIn: 11,
      propPitchInHw: 9,
      propBlades: 2,
      gravity: 9.80665,
    }),
  }),
  teknofest_twin_boom: Object.freeze({
    id: 'teknofest_twin_boom',
    label: 'Teknofest Çift Bomlu İtici İHA (4.2 kg)',
    params: Object.freeze({
      massKg: 4.2,
      wingspanM: 1.8,
      wingAreaM2: 0.42,
      tailType: 'twin_boom',
      motorLayout: 'single_pusher',
      wingMount: 'high',
      airfoilType: 'clark_y',
      gearType: 'tricycle',
      wingDihedralDeg: 2.0,
      wingSweepDeg: 0,
      hasFlaps: true,
      cgOffsetMacPct: 0,
      vTailDihedralDeg: 45,
      vTailElevatorMix: 0.5,
      vTailRudderMix: 0.5,
      fieldElevationM: 0,
      airTempC: 15,
      batteryCellsS: 6,
      batteryCapacityMah: 6000,
      motorKv: 580,
      motorRmOhm: 0.045,
      escMaxCurrentA: 80,
      propDiameterIn: 13,
      propPitchInHw: 8,
      propBlades: 2,
      gravity: 9.80665,
    }),
  }),
  ttail_trainer: Object.freeze({
    id: 'ttail_trainer',
    label: 'Üstten Kanat T-Kuyruk Trainer (2.8 kg)',
    params: Object.freeze({
      massKg: 2.8,
      wingspanM: 1.6,
      wingAreaM2: 0.38,
      tailType: 't_tail',
      motorLayout: 'single_tractor',
      wingMount: 'high',
      airfoilType: 'clark_y',
      gearType: 'tricycle',
      wingDihedralDeg: 3.0,
      wingSweepDeg: 0,
      hasFlaps: true,
      cgOffsetMacPct: 0,
      vTailDihedralDeg: 45,
      vTailElevatorMix: 0.5,
      vTailRudderMix: 0.5,
      fieldElevationM: 0,
      airTempC: 15,
      batteryCellsS: 4,
      batteryCapacityMah: 4000,
      motorKv: 850,
      motorRmOhm: 0.048,
      escMaxCurrentA: 60,
      propDiameterIn: 11,
      propPitchInHw: 7,
      propBlades: 2,
      gravity: 9.80665,
    }),
  }),
  classic_trainer: Object.freeze({
    id: 'classic_trainer',
    label: 'Klasik Konvansiyonel Trainer (3.2 kg)',
    params: Object.freeze({
      massKg: 3.2,
      wingspanM: 1.8,
      wingAreaM2: 0.46,
      tailType: 'conventional',
      motorLayout: 'single_tractor',
      wingMount: 'high',
      airfoilType: 'naca_4415',
      gearType: 'tricycle',
      wingDihedralDeg: 3.5,
      wingSweepDeg: 0,
      hasFlaps: true,
      cgOffsetMacPct: 0,
      vTailDihedralDeg: 45,
      vTailElevatorMix: 0.5,
      vTailRudderMix: 0.5,
      fieldElevationM: 0,
      airTempC: 15,
      batteryCellsS: 4,
      batteryCapacityMah: 4500,
      motorKv: 760,
      motorRmOhm: 0.050,
      escMaxCurrentA: 60,
      propDiameterIn: 11,
      propPitchInHw: 8.5,
      propBlades: 2,
      gravity: 9.80665,
    }),
  }),
  flying_wing_delta: Object.freeze({
    id: 'flying_wing_delta',
    label: 'Uçan Kanat / Delta · El Fırlatma (1.8 kg)',
    params: Object.freeze({
      massKg: 1.8,
      wingspanM: 1.2,
      wingAreaM2: 0.30,
      tailType: 'flying_wing',
      motorLayout: 'single_pusher',
      wingMount: 'mid',
      airfoilType: 'mh_45',
      gearType: 'belly_handlaunch',
      wingDihedralDeg: 0,
      wingSweepDeg: 24,
      hasFlaps: false,
      cgOffsetMacPct: 0,
      vTailDihedralDeg: 45,
      vTailElevatorMix: 0.5,
      vTailRudderMix: 0.5,
      fieldElevationM: 0,
      airTempC: 15,
      batteryCellsS: 4,
      batteryCapacityMah: 3300,
      motorKv: 1250,
      motorRmOhm: 0.042,
      escMaxCurrentA: 60,
      propDiameterIn: 9,
      propPitchInHw: 6,
      propBlades: 2,
      gravity: 9.80665,
    }),
  }),
  acro_taildragger: Object.freeze({
    id: 'acro_taildragger',
    label: 'Alttan Kanat Akrobasi Taildragger (3.0 kg)',
    params: Object.freeze({
      massKg: 3.0,
      wingspanM: 1.5,
      wingAreaM2: 0.34,
      tailType: 'conventional',
      motorLayout: 'single_tractor',
      wingMount: 'low',
      airfoilType: 'naca_0012',
      gearType: 'taildragger',
      wingDihedralDeg: 1.5,
      wingSweepDeg: 2,
      hasFlaps: false,
      cgOffsetMacPct: 1.5,
      vTailDihedralDeg: 45,
      vTailElevatorMix: 0.5,
      vTailRudderMix: 0.5,
      fieldElevationM: 0,
      airTempC: 15,
      batteryCellsS: 6,
      batteryCapacityMah: 4000,
      motorKv: 620,
      motorRmOhm: 0.045,
      escMaxCurrentA: 80,
      propDiameterIn: 13,
      propPitchInHw: 7,
      propBlades: 2,
      gravity: 9.80665,
    }),
  }),
  tb2_inverted_v: Object.freeze({
    id: 'tb2_inverted_v',
    label: 'Ters-V Çift Bom İtici İHA · TB2 Tarzı (5.0 kg)',
    params: Object.freeze({
      massKg: 5.0,
      payloadMassKg: 0,
      wingspanM: 2.0,
      wingAreaM2: 0.46,
      tailType: 'inverted_v_tail',
      motorLayout: 'single_pusher',
      wingMount: 'low',
      airfoilType: 'clark_y',
      wingPlanform: 'tapered',
      wingtipType: 'winglet',
      fuselageType: 'streamlined',
      surfaceFinish: 'composite_smooth',
      gearType: 'tricycle',
      wingDihedralDeg: 1.5,
      wingSweepDeg: 0,
      wingWashoutDeg: 2.0,
      tailArmRatio: 1.12,
      aileronDiffPct: 30,
      hasFlaps: true,
      externalPodDrag: false,
      cgOffsetMacPct: 0,
      vTailDihedralDeg: 40,
      vTailElevatorMix: 0.5,
      vTailRudderMix: 0.5,
      fieldElevationM: 0,
      airTempC: 15,
      batteryCellsS: 6,
      batteryCapacityMah: 6000,
      motorKv: 550,
      motorRmOhm: 0.045,
      escMaxCurrentA: 80,
      propDiameterIn: 13,
      propPitchInHw: 8,
      propBlades: 2,
      gravity: 9.80665,
    }),
  }),
});

/** ISA troposphere density, pressure, speed of sound, and density altitude. */
export function computeIsaAtmosphere(elevationM = 0, tempC = 15) {
  const h = clamp(Number.isFinite(elevationM) ? elevationM : 0, -500, 8000);
  const tC = clamp(Number.isFinite(tempC) ? tempC : 15, -40, 55);
  const tK = tC + 273.15;
  const p0 = 101325.0;
  const t0 = 288.15;
  const L = 0.0065;
  const g0 = 9.80665;
  const R = 287.058;
  const tStdAtElev = Math.max(200, t0 - L * h);
  const pressurePa = p0 * Math.pow(tStdAtElev / t0, g0 / (R * L));
  const rho = pressurePa / (R * tK);
  const speedOfSoundMs = Math.sqrt(1.4 * R * tK);
  const densityRatio = clamp(rho / 1.225, 0.1, 1.5);
  const densityAltitudeM = (t0 / L) * (1 - Math.pow(densityRatio, 1 / (g0 / (R * L) - 1)));
  return {
    elevationM: h,
    tempC: tC,
    pressurePa,
    rho,
    speedOfSoundMs,
    densityAltitudeM,
  };
}

export const BATTERY_CHEMISTRIES = Object.freeze({
  lipo: Object.freeze({
    id: 'lipo',
    label: 'LiPo (3.7 V nom / 4.20 V dolu)',
    nomV: 3.70,
    fullV: 4.18,
    minV: 3.10,
    emptyV: 3.20,
    defaultIrScale: 1.0,
    whPerKg: 175,
  }),
  lihv: Object.freeze({
    id: 'lihv',
    label: 'LiHV (3.8 V nom / 4.35 V dolu)',
    nomV: 3.80,
    fullV: 4.35,
    minV: 3.15,
    emptyV: 3.25,
    defaultIrScale: 0.95,
    whPerKg: 190,
  }),
  liion: Object.freeze({
    id: 'liion',
    label: 'Li-Ion (3.6 V nom / 4.20 V dolu · Uzun Menzil)',
    nomV: 3.60,
    fullV: 4.18,
    minV: 2.80,
    emptyV: 2.90,
    defaultIrScale: 1.85,
    whPerKg: 235,
  }),
  lifepo4: Object.freeze({
    id: 'lifepo4',
    label: 'LiFePO4 (3.25 V nom / 3.60 V dolu)',
    nomV: 3.25,
    fullV: 3.60,
    minV: 2.50,
    emptyV: 2.65,
    defaultIrScale: 1.35,
    whPerKg: 120,
  }),
});

export function computeBatteryCellVoc(socFrac = 0.5, chemistry = 'lipo') {
  const s = clamp(Number.isFinite(Number(socFrac)) ? Number(socFrac) : 0.5, 0, 1);
  const curves = {
    lipo: [
      [0.00, 3.20], [0.05, 3.48], [0.20, 3.68], [0.50, 3.82], [0.85, 3.98], [1.00, 4.18],
    ],
    lihv: [
      [0.00, 3.25], [0.05, 3.54], [0.20, 3.75], [0.50, 3.92], [0.85, 4.12], [1.00, 4.35],
    ],
    liion: [
      [0.00, 2.90], [0.05, 3.20], [0.20, 3.46], [0.50, 3.68], [0.85, 3.96], [1.00, 4.18],
    ],
    lifepo4: [
      [0.00, 2.65], [0.05, 3.05], [0.20, 3.20], [0.50, 3.27], [0.85, 3.33], [1.00, 3.60],
    ],
  };
  const pts = Object.hasOwn(curves, chemistry) ? curves[chemistry] : curves.lipo;
  for (let i = 1; i < pts.length; i++) {
    const [s1, v1] = pts[i];
    if (s <= s1) {
      const [s0, v0] = pts[i - 1];
      const u = (s - s0) / Math.max(1e-6, s1 - s0);
      return v0 + u * (v1 - v0);
    }
  }
  return pts[pts.length - 1][1];
}

export function computeLipoCellVoc(socFrac = 0.5) {
  return computeBatteryCellVoc(socFrac, 'lipo');
}

export function estimateBatteryMassKg(cells, capacityMah, chemistry = 'lipo') {
  const c = clamp(Number(cells) || 4, 2, 14);
  const mah = clamp(Number(capacityMah) || 6000, 500, 40000);
  const chem = ownLookup(BATTERY_CHEMISTRIES, chemistry, BATTERY_CHEMISTRIES.lipo);
  const wh = c * chem.nomV * (mah / 1000);
  return Number((wh / chem.whPerKg).toFixed(3));
}

/**
 * Shared UIUC/APC-E calibrated dimensionless propeller coefficients (CT, CP, windmilling drag, tip Mach).
 * Used identically by steady BEMT equilibrium solver and time-domain rotor inertia dynamics.
 */
export function evalPropAerodynamics(dIn, pIn, blades, nRevS, forwardSpeedMs, speedOfSoundMs = 340.3) {
  const D = clamp(dIn, 3, 36) * 0.0254;
  const P = clamp(pIn, 2, 30) * 0.0254;
  const pd = clamp(P / D, 0.25, 1.8);
  const ct0 = Math.pow(blades / 2, 0.72) * (0.089 + 0.044 * pd - 0.014 * Math.pow(Math.max(0, pd - 0.65), 1.5));
  const cp0 = Math.pow(blades / 2, 0.78) * (0.018 + 0.072 * Math.pow(pd, 1.35));
  const j0 = 1.16 * pd;
  const J = nRevS > 1e-4 ? Math.max(0, forwardSpeedMs) / (nRevS * D) : 99;
  const x = clamp(J / j0, 0, 2.0);
  const tipMach = (nRevS * Math.PI * D) / Math.max(100, speedOfSoundMs);
  const transonicCp = tipMach > 0.72 ? 1 + 2.8 * Math.pow(tipMach - 0.72, 2) : 1;
  const cpBase = x <= 1.0
    ? cp0 * Math.max(0.11, 1 + 0.12 * pd * x * (1 - x) - 0.87 * Math.pow(x, 2.35))
    : cp0 * Math.max(0, 0.11 * (1 - (x - 1.0) / 0.25));
  const cp = cpBase * transonicCp;
  const ctSigned = x <= 1.0
    ? ct0 * (1 - Math.pow(x, 1.68))
    : -0.095 * Math.pow(blades / 2, 0.72) * clamp(x - 1.0, 0, 1.0);
  return { D, P, pd, ct0, cp0, j0, J, x, ct: Math.max(0, ctSigned), ctSigned, cp, tipMach };
}

/** Pack resistance used when a bench row gives open-circuit voltage. */
export function staticPackResistanceOhm(cfg) {
  const cells = clamp(Number(cfg?.batteryCellsS) || 6, 2, 14);
  const mAh = clamp(Number(cfg?.batteryCapacityMah) || 6000, 500, 40000);
  const chem = ownLookup(BATTERY_CHEMISTRIES, cfg?.batteryChemistry, BATTERY_CHEMISTRIES.lipo);
  const soh = clamp((Number.isFinite(cfg?.batterySohPct) ? cfg.batterySohPct : 100) / 100, 0.4, 1.0);
  return cfg?.batteryCellIrMohm > 0
    ? (cells * (cfg.batteryCellIrMohm * 0.001) + 0.003) / soh
    : (cells * 0.004 * (5000 / mAh) * chem.defaultIrScale) / soh;
}

export function motorNoLoadCurrentA(cfg, kv) {
  const noLoad = cfg?.motorNoLoadCurrentA ?? cfg?.calibrationSummary?.noLoadCurrentA;
  return Number(noLoad) > 0 ? clamp(Number(noLoad), 0.1, 20) : 1.2 * Math.sqrt(kv / 600);
}

/**
 * Solve steady torque-balance operating point (motor + LiPo + ESC + UIUC/APC prop)
 * for one active motor in a multi-motor pack at throttle [0..1] and forwardSpeedMs.
 */
export function solveBrushlessPropPoint(cfg, throttle, forwardSpeedMs, rho = 1.225, activeMotorCount = null, opts = null) {
  const cells = clamp(Number(cfg?.batteryCellsS) || 6, 2, 14);
  const kv = clamp(Number(cfg?.motorKv) || 525, 100, 5000);
  const rm = clamp(Number(cfg?.motorRmOhm) || 0.050, 0.005, 0.5);
  const escMaxA = clamp(Number(cfg?.escMaxCurrentA) || 80, 10, 300);
  const escBurstA = escMaxA * 1.20;
  const escHardA = escMaxA * 1.35;
  const allowBurst = Boolean(opts?.allowBurst);
  const escThermalScale = Number.isFinite(opts?.escThermalScale) ? clamp(opts.escThermalScale, 0, 1) : 1;
  const capA = allowBurst ? escHardA * escThermalScale : escMaxA;
  const dIn = clamp(Number(cfg?.propDiameterIn) || 11, 3, 36);
  const pIn = clamp(Number(cfg?.propPitchInHw ?? cfg?.propPitchIn) || 9, 2, 30);
  const blades = clamp(Math.round(Number(cfg?.propBlades) || 2), 2, 4);
  const layoutMeta = ownLookup(MOTOR_LAYOUTS, cfg?.motorLayout, MOTOR_LAYOUTS.twin_wing);
  const motorCount = clamp(
    Math.round(Number.isFinite(activeMotorCount) ? activeMotorCount : layoutMeta.motorCount),
    0,
    4
  );
  const rhoSafe = clamp(Number(rho) || 1.225, 0.25, 2.0);
  const th = clamp(Number(throttle) || 0, 0, 1);
  const v = Math.max(0, Number(forwardSpeedMs) || 0);
  const tempC = Number.isFinite(cfg?.airTempC) ? cfg.airTempC : 15;
  const speedOfSound = Math.sqrt(1.4 * 287.058 * (clamp(tempC, -40, 55) + 273.15));

  const chemMeta = ownLookup(BATTERY_CHEMISTRIES, cfg?.batteryChemistry, BATTERY_CHEMISTRIES.lipo);
  const cellVocDefault = cfg?.batteryChemistry && cfg.batteryChemistry !== 'lipo'
    ? computeBatteryCellVoc(0.55, chemMeta.id)
    : 3.85;
  const cellVoc = Number.isFinite(opts?.cellVocV) ? clamp(opts.cellVocV, 2.4, 4.4) : cellVocDefault;
  // Bench measurements can supply voltage at the ESC under load. That
  // voltage has already sagged, so battery resistance must not be applied twice.
  const terminalV = Number.isFinite(opts?.terminalVoltageV) && opts.terminalVoltageV > 0
    ? opts.terminalVoltageV : null;
  const voc = terminalV ?? cellVoc * cells;
  if (th <= 0.001 || motorCount <= 0 || (allowBurst && escThermalScale <= 0.001)) {
    return {
      rpm: 0,
      nRevS: 0,
      thrustPerMotorN: 0,
      totalThrustN: 0,
      currentPerMotorA: 0,
      rawCurrentPerMotorA: 0,
      totalCurrentA: 0,
      packCurrentA: 0,
      packVoltageV: voc,
      elecPowerW: 0,
      shaftPowerW: 0,
      propEfficiency: 0,
      propTorqueNm: 0,
      zeroThrustSpeedMs: 0,
      tipMach: 0,
      escLimited: allowBurst && escThermalScale <= 0.001,
      escOverloaded: false,
      escBurstCurrentA: escBurstA,
      escHardLimitA: escHardA,
      escLoadRatio: 0,
      advanceRatio: 0,
    };
  }

  const D = dIn * 0.0254;
  const P = pIn * 0.0254;
  const pd = clamp(P / D, 0.25, 1.8);
  const bladeRatio = blades / 2;
  const calCt = Number.isFinite(opts?.ctScale)
    ? clamp(opts.ctScale, 0.5, 1.7)
    : (Number.isFinite(cfg?.calibrationSummary?.ctScale) ? clamp(cfg.calibrationSummary.ctScale, 0.5, 1.7) : 1.0);
  const calCp = Number.isFinite(opts?.cpScale)
    ? clamp(opts.cpScale, 0.5, 1.7)
    : (Number.isFinite(cfg?.calibrationSummary?.cpScale) ? clamp(cfg.calibrationSummary.cpScale, 0.5, 1.7) : 1.0);
  const calRmDelta = Number.isFinite(opts?.effRmDeltaOhm)
    ? opts.effRmDeltaOhm
    : (Number.isFinite(cfg?.calibrationSummary?.effRmDeltaOhm) ? cfg.calibrationSummary.effRmDeltaOhm : 0);
  const cp0 = Math.pow(bladeRatio, 0.78) * (0.018 + 0.072 * Math.pow(pd, 1.35)) * calCp;
  const j0 = 1.16 * pd;
  const invJ0 = 1 / j0;
  const d4 = D * D * D * D;
  const d5 = d4 * D;
  const qScale = (rhoSafe * d5) / (2 * Math.PI);
  const invSpeedOfSound = 1 / Math.max(100, speedOfSound);
  const piD = Math.PI * D;
  const rBattScale = Number.isFinite(opts?.rBattScale) ? clamp(opts.rBattScale, 0.5, 4.0) : 1.0;
  const rBatt = terminalV === null ? staticPackResistanceOhm(cfg) * rBattScale : 0;
  const rmEff = Math.max(0.005, rm * (Number.isFinite(opts?.rmScale) ? clamp(opts.rmScale, 0.7, 2.5) : 1.0) + calRmDelta);
  const cfgEscR = Number(cfg?.escResistanceOhm) > 0 ? Number(cfg.escResistanceOhm) : 0;
  const rEsc = Number.isFinite(opts?.rEscOhm) ? Math.max(0, opts.rEscOhm) : cfgEscR;
  const kt = 30 / (Math.PI * kv);
  const i0 = motorNoLoadCurrentA(cfg, kv);
  const nMaxNoLoad = (voc * th * kv) / 60;
  // PWM buck-effective motor terminal voltage: V_mot = th*(Voc - rBatt*th*motorCount*iMot)
  const invREff = 1 / Math.max(1e-4, rmEff + rEsc + th * th * motorCount * rBatt);
  const thVoc = th * voc;
  const invKv60 = 60 / kv;

  let lo = 0;
  let hi = nMaxNoLoad * 1.15;
  for (let i = 0; i < 28; i++) {
    const n = 0.5 * (lo + hi);
    const J = n > 1e-4 ? v / (n * D) : 99;
    const x = clamp(J * invJ0, 0, 2.0);
    const tipMach = n * piD * invSpeedOfSound;
    const transonicCp = tipMach > 0.72 ? 1 + 2.8 * (tipMach - 0.72) * (tipMach - 0.72) : 1;
    const cpBase = x <= 1.0
      ? cp0 * Math.max(0.11, 1 + 0.12 * pd * x * (1 - x) - 0.87 * Math.pow(x, 2.35))
      : cp0 * Math.max(0, 0.11 * (1 - (x - 1.0) / 0.25));
    const qProp = qScale * n * n * cpBase * transonicCp;
    const iRaw = Math.max(0, (thVoc - n * invKv60) * invREff);
    const iMot = iRaw < capA ? iRaw : capA;
    const qMot = kt * (iMot > i0 ? iMot - i0 : 0);
    if (qMot > qProp) lo = n;
    else hi = n;
  }

  const nRevS = 0.5 * (lo + hi);
  const aero = evalPropAerodynamics(dIn, pIn, blades, nRevS, v, speedOfSound);
  const qProp = qScale * nRevS * nRevS * aero.cp * calCp;
  const iRaw = Math.max(0, (thVoc - nRevS * invKv60) * invREff);
  const escOverloaded = iRaw > escMaxA;
  const escLimited = allowBurst ? (iRaw > capA || escThermalScale < 0.995) : escOverloaded;
  const iMot = Math.min(capA, iRaw);
  const thrustPerMotorN = Math.max(0, rhoSafe * nRevS * nRevS * d4 * aero.ct * calCt);
  const totalCurrentA = iMot * motorCount;
  const packCurrentA = totalCurrentA * th;
  const packVoltageV = terminalV ?? Math.max(2.8 * cells, voc - packCurrentA * rBatt);
  const elecPowerW = packVoltageV * packCurrentA;
  const shaftPowerPerMotorW = 2 * Math.PI * nRevS * qProp;
  const shaftPowerW = shaftPowerPerMotorW * motorCount;
  const usefulPowerW = thrustPerMotorN * motorCount * v;
  const propEfficiency = v > 0.2 && shaftPowerW > 1 ? clamp(usefulPowerW / shaftPowerW, 0, 0.92) : 0;

  return {
    rpm: Math.round(nRevS * 60),
    nRevS,
    thrustPerMotorN,
    totalThrustN: thrustPerMotorN * motorCount,
    currentPerMotorA: iMot,
    rawCurrentPerMotorA: iRaw,
    totalCurrentA,
    packCurrentA,
    packVoltageV,
    elecPowerW,
    shaftPowerW,
    propEfficiency,
    propTorqueNm: qProp,
    zeroThrustSpeedMs: nRevS * D * aero.j0,
    tipMach: aero.tipMach,
    escLimited,
    escOverloaded,
    escBurstCurrentA: escBurstA,
    escHardLimitA: escHardA,
    escLoadRatio: escMaxA > 0 ? iRaw / escMaxA : 0,
    advanceRatio: aero.J,
  };
}

/**
 * Derive finite-wing & component-buildup aerodynamics from airframe geometry & airfoil choice.
 * Calibrated to exact factory SuperNova V-Tail baseline at default parameters.
 */
export function deriveAeroFromGeometry(raw) {
  const massKg = clamp(Number(raw?.massKg) || 6.0, 0.5, 50.0);
  const payloadMassKg = clamp(Number.isFinite(raw?.payloadMassKg) ? raw.payloadMassKg : 0, 0, 25.0);
  const effectiveMassKg = clamp(massKg + payloadMassKg, 0.5, 75.0);
  const wingspanM = clamp(Number(raw?.wingspanM) || 1.4, 0.4, 6.0);
  const wingAreaM2 = clamp(Number(raw?.wingAreaM2) || 0.35, 0.05, 5.0);
  const aspectRatio = (wingspanM * wingspanM) / wingAreaM2;
  const meanChordM = wingAreaM2 / wingspanM;

  const airfoil = ownLookup(AIRFOIL_LIBRARY, raw?.airfoilType, AIRFOIL_LIBRARY.naca_2412);
  const tailMeta = ownLookup(TAIL_TYPES, raw?.tailType, TAIL_TYPES.v_tail);
  const motorMeta = ownLookup(MOTOR_LAYOUTS, raw?.motorLayout, MOTOR_LAYOUTS.twin_wing);
  const gearMeta = ownLookup(GEAR_TYPES, raw?.gearType, GEAR_TYPES.tricycle);
  const mountMeta = ownLookup(WING_MOUNTS, raw?.wingMount, WING_MOUNTS.mid);
  const planMeta = ownLookup(WING_PLANFORMS, raw?.wingPlanform, WING_PLANFORMS.tapered);
  const tipMeta = ownLookup(WINGTIP_TYPES, raw?.wingtipType, WINGTIP_TYPES.standard);
  const fuseMeta = ownLookup(FUSELAGE_TYPES, raw?.fuselageType, FUSELAGE_TYPES.streamlined);
  const finishMeta = ownLookup(SURFACE_FINISHES, raw?.surfaceFinish, SURFACE_FINISHES.monokote_film);

  const wingDihedralDeg = clamp(Number.isFinite(raw?.wingDihedralDeg) ? raw.wingDihedralDeg : 0, -5, 20);
  const wingSweepDeg = clamp(Number.isFinite(raw?.wingSweepDeg) ? raw.wingSweepDeg : 0, 0, 35);
  const wingWashoutDeg = clamp(Number.isFinite(raw?.wingWashoutDeg) ? raw.wingWashoutDeg : 0, -2, 5);
  const tailArmRatio = clamp(Number.isFinite(raw?.tailArmRatio) ? raw.tailArmRatio : 1.0, 0.70, 1.45);
  const aileronDiffPct = clamp(Number.isFinite(raw?.aileronDiffPct) ? raw.aileronDiffPct : 0, 0, 60);
  const cgOffsetMacPct = clamp(Number.isFinite(raw?.cgOffsetMacPct) ? raw.cgOffsetMacPct : 0, -10, 12);
  const externalPodDrag = Boolean(raw?.externalPodDrag);

  const effectiveAR = aspectRatio * (1 + tipMeta.arBonus);
  const sweepRad = wingSweepDeg * DEG2RAD;
  const cosSweep = Math.max(0.3, Math.cos(sweepRad));
  // Helmbold swept finite-wing lift slope (calibrated to 4.400 /rad at AR=5.6, standard tip, sweep=0)
  const clAlpha = clamp(
    (0.9936 * 2 * Math.PI * effectiveAR) / (2 + Math.sqrt((effectiveAR / cosSweep) ** 2 + 4)),
    1.5,
    6.4
  );
  // Raymer/Shevell finite-wing Oswald efficiency factor (calibrated to 0.780 at AR=5.6, tapered, standard tip)
  const oswaldRaw = 0.8848 * (1.78 * (1 - 0.045 * Math.pow(aspectRatio, 0.68)) - 0.64) *
    Math.pow(cosSweep, 0.25) * planMeta.oswaldScale * (1 + 0.5 * tipMeta.arBonus);
  const oswaldE = clamp(oswaldRaw, 0.45, 0.96);

  // Component parasite drag buildup * surface roughness (equals 0.032 at default SuperNova V-Tail config)
  const podCd0 = externalPodDrag ? 0.006 : 0;
  const cd0Raw = (airfoil.cd0Wing + fuseMeta.cd0Fuse + tailMeta.cd0Tail + motorMeta.cd0Nacelle +
    gearMeta.cd0Gear + tipMeta.cd0Tip + podCd0) * finishMeta.frictionScale;
  const cd0 = clamp(cd0Raw, 0.010, 0.18);
  const stallAlphaDeg = clamp(airfoil.stallAlphaDeg + planMeta.stallAlphaBonusDeg, 8.0, 28.0);

  const staticMarginPct = Number(clamp(tailMeta.baseStaticMargin * tailArmRatio * 100 - cgOffsetMacPct, -12, 45).toFixed(2));
  const atmo = computeIsaAtmosphere(raw?.fieldElevationM, raw?.airTempC);

  return {
    aspectRatio,
    effectiveAR,
    meanChordM,
    cl0: airfoil.cl0,
    clAlpha,
    clMax: airfoil.clMax,
    stallAlphaDeg,
    cd0,
    oswaldE,
    rho: atmo.rho,
    densityAltitudeM: atmo.densityAltitudeM,
    gearHeightM: gearMeta.gearHeightM,
    staticMarginPct,
    tailMeta,
    motorMeta,
    mountMeta,
    gearMeta,
    planMeta,
    tipMeta,
    fuseMeta,
    finishMeta,
    airfoil,
    wingDihedralDeg,
    wingSweepDeg,
    wingWashoutDeg,
    tailArmRatio,
    aileronDiffPct,
    cgOffsetMacPct,
    massKg,
    payloadMassKg,
    effectiveMassKg,
    wingspanM,
    wingAreaM2,
    externalPodDrag,
  };
}

/**
 * Independently audit Motor, ESC, Battery C-rate, PDB, BEC, Connector, and Cable limits
 * (continuous & burst) without silent clipping hiding physical overloads.
 */
export function evaluatePowertrainLimits(p, pt) {
  const violations = [];
  const motorCount = clamp(Number.isFinite(p?.motorCount) ? p.motorCount : ownLookup(MOTOR_LAYOUTS, p?.motorLayout, MOTOR_LAYOUTS.twin_wing).motorCount, 1, 4);
  const rawMotA = Number(pt?.rawCurrentPerMotorA ?? pt?.currentPerMotorA) || 0;
  const packA = Number(pt?.rawPackCurrentA ?? (rawMotA * motorCount)) || 0;
  const packV = Number(pt?.packVoltageV) || (clamp(Number(p?.batteryCellsS) || 4, 2, 14) * 3.85);
  const perMotorElecW = rawMotA * packV;

  // 1) Motor manufacturer limits (independent of ESC!)
  const motContA = Number(p?.motorMaxCurrentA) || 0;
  const motBurstA = Number(p?.motorBurstCurrentA) || 0;
  const motMaxW = Number(p?.motorMaxPowerW) || 0;
  if (motContA > 0 && rawMotA > motContA) {
    const overBurst = motBurstA > 0 && rawMotA > motBurstA;
    violations.push({
      component: 'motor',
      severity: overBurst ? 'crit' : 'warn',
      limitType: overBurst ? 'burst' : 'continuous',
      measuredValue: Number(rawMotA.toFixed(1)),
      limitValue: overBurst ? motBurstA : motContA,
      unit: 'A',
      message: overBurst
        ? `Motor Anlık Akım Sınırı Aşıldı (${rawMotA.toFixed(1)} A > ${motBurstA.toFixed(0)} A burst / ${motContA.toFixed(0)} A sürekli): Sargı aşırı ısınma ve mıknatıs demagnetizasyonu riski.`
        : `Motor Sürekli Akım Sınırı Aşıldı (${rawMotA.toFixed(1)} A > ${motContA.toFixed(0)} A sürekli): Uzun tam gazda motor sargısı aşırı ısınabilir.`,
    });
  }
  if (motMaxW > 0 && perMotorElecW > motMaxW) {
    violations.push({
      component: 'motor',
      severity: perMotorElecW > motMaxW * 1.15 ? 'crit' : 'warn',
      limitType: 'continuous',
      measuredValue: Math.round(perMotorElecW),
      limitValue: Math.round(motMaxW),
      unit: 'W',
      message: `Motor Güç Sınırı Aşıldı (${Math.round(perMotorElecW)} W/motor > ${Math.round(motMaxW)} W üretici limiti).`,
    });
  }

  // 2) ESC limits (continuous & burst)
  const escMaxA = clamp(Number(p?.escMaxCurrentA) || 60, 10, 300);
  const escBurstA = escMaxA * 1.20;
  if (rawMotA > escMaxA) {
    const overBurst = rawMotA > escBurstA;
    violations.push({
      component: 'esc',
      severity: overBurst ? 'crit' : 'warn',
      limitType: overBurst ? 'burst' : 'continuous',
      measuredValue: Number(rawMotA.toFixed(1)),
      limitValue: overBurst ? Math.round(escBurstA) : escMaxA,
      unit: 'A',
      message: overBurst
        ? `ESC Kapasitesi Yetersiz (${rawMotA.toFixed(1)} A > ${Math.round(escBurstA)} A burst): Uzun süre veya sıcak havada termal kesme / ESC yanması riski.`
        : `ESC Burst Bölgesinde (${rawMotA.toFixed(1)} A / ${escMaxA.toFixed(0)} A sürekli, ${Math.round(escBurstA)} A burst): Kısa kalkışta serin havada tolere edebilir, uzun tam gazda ısınma/kısma riski.`,
    });
  }

  // 3) Battery C-rating (explicitly distinct from internal resistance; manufacturer label != guaranteed real capacity)
  const capAh = clamp(Number(p?.batteryCapacityMah) || 6000, 500, 40000) * 0.001;
  const contC = Number(p?.batteryContC) || 0;
  const burstC = Number(p?.batteryBurstC) || 0;
  const contBattA = contC > 0 ? contC * capAh : 0;
  const burstBattA = burstC > 0 ? burstC * capAh : 0;
  if (contBattA > 0 && packA > contBattA) {
    const overBurst = burstBattA > 0 && packA > burstBattA;
    violations.push({
      component: 'battery',
      severity: overBurst ? 'crit' : 'warn',
      limitType: overBurst ? 'burst' : 'continuous',
      measuredValue: Number(packA.toFixed(1)),
      limitValue: Number((overBurst ? burstBattA : contBattA).toFixed(1)),
      unit: 'A',
      message: overBurst
        ? `Batarya Burst C Sınırı Aşıldı (${packA.toFixed(1)} A > ${burstBattA.toFixed(0)} A · ${burstC}C): C değeri üretici etiketi olup garanti akım değildir; aşırı gerilim çökmesi/şişme riski.`
        : `Batarya Sürekli C Sınırı Aşıldı (${packA.toFixed(1)} A > ${contBattA.toFixed(0)} A · ${contC}C): C değeri iç dirençten ayrıdır; uzun tam gazda aşırı ısınma ve LVC riski.`,
    });
  }

  // 4) PDB, Connector, Cable & BEC limits (independent distribution chain)
  const pdbMaxA = Number(p?.pdbMaxCurrentA) || 0;
  if (pdbMaxA > 0 && packA > pdbMaxA) {
    violations.push({
      component: 'pdb',
      severity: 'crit',
      limitType: 'continuous',
      measuredValue: Number(packA.toFixed(1)),
      limitValue: pdbMaxA,
      unit: 'A',
      message: `PDB Akım Sınırı Aşıldı (${packA.toFixed(1)} A > ${pdbMaxA.toFixed(0)} A).`,
    });
  }
  const connMaxA = Number(p?.connectorMaxCurrentA) || 0;
  if (connMaxA > 0 && packA > connMaxA) {
    violations.push({
      component: 'connector',
      severity: 'crit',
      limitType: 'continuous',
      measuredValue: Number(packA.toFixed(1)),
      limitValue: connMaxA,
      unit: 'A',
      message: `Konnektör Akım Sınırı Aşıldı (${packA.toFixed(1)} A > ${connMaxA.toFixed(0)} A).`,
    });
  }
  const cableMaxA = Number(p?.cableMaxCurrentA) || 0;
  if (cableMaxA > 0 && packA > cableMaxA) {
    violations.push({
      component: 'cable',
      severity: 'warn',
      limitType: 'continuous',
      measuredValue: Number(packA.toFixed(1)),
      limitValue: cableMaxA,
      unit: 'A',
      message: `Kablo Akım Sınırı Aşıldı (${packA.toFixed(1)} A > ${cableMaxA.toFixed(0)} A): Aşırı kablo gerilim düşümü ve ısınma riski.`,
    });
  }
  const becMaxA = Number(p?.becMaxCurrentA) || 0;
  const railDrawA = (Number(p?.avionicsDrawA) || 0) + (Number(p?.auxDrawA) || 0);
  if (p?.avionicsPowerSource !== 'separate_pack' && becMaxA > 0 && railDrawA > becMaxA) {
    violations.push({
      component: 'bec',
      severity: 'crit',
      limitType: 'continuous',
      measuredValue: Number(railDrawA.toFixed(2)),
      limitValue: becMaxA,
      unit: 'A',
      message: `BEC Akım Sınırı Aşıldı (UKB+Yardımcı ${railDrawA.toFixed(2)} A > ${becMaxA.toFixed(1)} A BEC): Brown-out riski!`,
    });
  }

  return { ok: violations.length === 0, violations };
}

/**
 * Compute full engineering & aerodynamic summary for the profile card and comparison table,
 * works consistently in both hardware-derived propulsion mode and manual-thrust override mode.
 */
export function computeAirframeSummary(p) {
  const g = clamp(Number(p?.gravity) || 9.80665, 1, 20);
  const rho = clamp(Number(p?.rho) || 1.225, 0.25, 2.0);
  const massKg = clamp(Number(p?.massKg) || 6.0, 0.5, 50.0);
  const payloadMassKg = clamp(Number.isFinite(p?.payloadMassKg) ? p.payloadMassKg : 0, 0, 25.0);
  const effectiveMassKg = clamp(Number.isFinite(p?.totalMassKg) ? p.totalMassKg : massKg + payloadMassKg, 0.5, 75.0);
  const weightN = effectiveMassKg * g;
  const b = clamp(Number(p?.wingspanM) || 1.4, 0.4, 6.0);
  const S = clamp(Number(p?.wingAreaM2) || 0.35, 0.05, 5.0);
  const ar = (b * b) / S;
  const mac = S / b;
  const clMax = clamp(Number(p?.clMax) || 1.28, 0.4, 3.0);
  const cd0 = clamp(Number(p?.cd0) || 0.032, 0.005, 0.25);
  const e = clamp(Number(p?.oswaldE) || 0.78, 0.3, 1.0);
  const k = 1 / (Math.PI * ar * e);

  const tailMeta = ownLookup(TAIL_TYPES, p?.tailType, TAIL_TYPES.v_tail);
  const motorMeta = ownLookup(MOTOR_LAYOUTS, p?.motorLayout, MOTOR_LAYOUTS.twin_wing);
  const motorCount = clamp(Number.isFinite(p?.motorCount) ? p.motorCount : motorMeta.motorCount, 1, 4);
  const hwMode = p?.propulsionMode === 'hardware';

  const wingLoadingKgM2 = effectiveMassKg / S;
  const stallSpeed1gMs = Math.sqrt((2 * weightN) / (rho * S * clMax));
  const clMaxFlap = p?.hasFlaps ? clMax + 0.38 : clMax;
  const stallSpeedFlapMs = Math.sqrt((2 * weightN) / (rho * S * clMaxFlap));
  const stallSpeed55BankMs = stallSpeed1gMs * Math.sqrt(1 / Math.cos(55 * DEG2RAD));
  const cornerSpeedMs = stallSpeed1gMs * Math.sqrt(4.0);

  const clBestGlide = Math.min(clMax, Math.sqrt(cd0 / k));
  const maxLiftToDrag = clBestGlide / (cd0 + k * clBestGlide * clBestGlide);
  const bestGlideSpeedMs = Math.sqrt((2 * weightN) / (rho * S * clBestGlide));
  const optCruiseSpeedMs = Math.max(stallSpeed1gMs * 1.25, bestGlideSpeedMs * 1.316);

  const manualPitchSpeedMs = () => {
    const pIn = Number(p?.propPitchIn) || 0;
    const rpm = clamp(Number(p?.propMaxRpm) || 9500, 500, 60000);
    if (pIn > 0) return (pIn * 0.0254 * rpm) / 60;
    const disk = 0.06 * (S / 0.35);
    const rpmRatio = rpm / 9500;
    const vCruisePitch = 1.76 * (Number(p?.cruiseSpeedMs) || optCruiseSpeedMs) * rpmRatio;
    const tMax = clamp(Number(p?.maxThrustPerMotorN) || 29, 1, 500);
    const vEff = Math.sqrt((2 * tMax) / (rho * disk));
    return Math.max(vCruisePitch, 1.75 * vEff * rpmRatio);
  };

  const chemMeta = ownLookup(BATTERY_CHEMISTRIES, p?.batteryChemistry, BATTERY_CHEMISTRIES.lipo);
  const cells = clamp(Number(p?.batteryCellsS) || 6, 2, 14);
  const kv = clamp(Number(p?.motorKv) || 525, 100, 5000);
  const nomCellV = p?.batteryChemistry && p.batteryChemistry !== 'lipo' ? computeBatteryCellVoc(0.55, chemMeta.id) : 3.85;
  const fullCellV = chemMeta.fullV;
  const staticHw = solveBrushlessPropPoint(p, 1, 0, rho, motorCount);
  const staticHwBurst = solveBrushlessPropPoint(p, 1, 0, rho, motorCount, { allowBurst: true });
  const staticFresh = solveBrushlessPropPoint(p, 1, 0, rho, motorCount, { allowBurst: true, cellVocV: fullCellV });
  const escMaxA = clamp(Number(p?.escMaxCurrentA) || 80, 10, 300);
  const escBurstCurrentA = escMaxA * 1.20;
  const staticDemandPerMotorA = staticHwBurst.rawCurrentPerMotorA;
  const noLoadRpm = Math.round(nomCellV * cells * kv);
  const pitchSpeedMs = hwMode
    ? solveBrushlessPropPoint(p, 1, optCruiseSpeedMs, rho, motorCount).zeroThrustSpeedMs
    : manualPitchSpeedMs();

  const totalMaxThrustAt = v => {
    if (hwMode) return solveBrushlessPropPoint(p, 1, v, rho, motorCount).totalThrustN;
    const vp = pitchSpeedMs;
    const x = Math.max(0, v) / Math.max(vp, 1e-6);
    if (x >= 1) return 0;
    const tEach = clamp(Number(p?.maxThrustPerMotorN) || 29, 1, 500);
    return motorCount * tEach * (1 - Math.pow(x, 1.75));
  };

  const staticThrustPerMotorN = hwMode ? staticHw.thrustPerMotorN : clamp(Number(p?.maxThrustPerMotorN) || 29, 1, 500);
  const totalStaticThrustN = staticThrustPerMotorN * motorCount;
  const thrustToWeight = totalStaticThrustN / weightN;

  const dragAt = v => {
    const qS = 0.5 * rho * v * v * S;
    return qS * cd0 + (k * weightN * weightN) / Math.max(qS, 1e-6);
  };

  const vScanMax = Math.max(pitchSpeedMs * 1.15, stallSpeed1gMs + 5);
  let maxLevelSpeedMs = null;
  let maxClimbRateMs = 0;
  for (let v = stallSpeed1gMs; v <= vScanMax; v += 0.25) {
    const tAvail = totalMaxThrustAt(v);
    const dTotal = dragAt(v);
    const ps = ((tAvail - dTotal) * v) / weightN;
    if (ps > maxClimbRateMs) maxClimbRateMs = ps;
    if (tAvail >= dTotal) maxLevelSpeedMs = v;
  }
  if (maxLevelSpeedMs !== null) {
    let hi = Math.min(vScanMax, maxLevelSpeedMs + 0.25);
    for (let i = 0; i < 14; i++) {
      const mid = 0.5 * (maxLevelSpeedMs + hi);
      if (totalMaxThrustAt(mid) >= dragAt(mid)) maxLevelSpeedMs = mid;
      else hi = mid;
    }
  }
  const propPitchSpeedMsOut = hwMode
    ? solveBrushlessPropPoint(p, 1, maxLevelSpeedMs ?? optCruiseSpeedMs, rho, motorCount).zeroThrustSpeedMs
    : pitchSpeedMs;
  const pInUsed = hwMode
    ? clamp(Number(p?.propPitchInHw ?? p?.propPitchIn) || 9, 2, 30)
    : (Number(p?.propPitchIn) || 0);
  const staticRpmOut = hwMode ? staticHw.rpm : clamp(Number(p?.propMaxRpm) || 9500, 500, 60000);
  const geometricPitchSpeedMs = pInUsed > 0 ? (staticRpmOut / 60) * (pInUsed * 0.0254) : propPitchSpeedMsOut;

  // Cruise electrical & endurance estimate at optCruiseSpeedMs
  const targetCruise = clamp(Number(p?.cruiseSpeedMs) || optCruiseSpeedMs, stallSpeed1gMs * 1.05, Math.max(stallSpeed1gMs * 1.1, maxLevelSpeedMs ?? optCruiseSpeedMs));
  const dragCruise = dragAt(targetCruise);
  const availCruise = totalMaxThrustAt(targetCruise);
  const specificExcessPowerCruiseMs = ((availCruise - dragCruise) * targetCruise) / weightN;

  // Estimate cruise throttle current for LiPo endurance using usable %, SOH %, initial SOC & rail draw
  let cruiseLo = 0;
  let cruiseHi = 1;
  for (let i = 0; i < 18; i++) {
    const mid = 0.5 * (cruiseLo + cruiseHi);
    const tMid = hwMode
      ? solveBrushlessPropPoint(p, Math.pow(mid, 0.75), targetCruise, rho, motorCount).totalThrustN
      : motorCount * staticThrustPerMotorN * Math.pow(mid, 1.5) * Math.max(0, 1 - Math.pow(targetCruise / Math.max(1e-3, pitchSpeedMs * Math.pow(mid, 0.75)), 1.75));
    if (tMid >= dragCruise) cruiseHi = mid;
    else cruiseLo = mid;
  }
  const cruisePt = solveBrushlessPropPoint(p, Math.pow(cruiseHi, 0.75), targetCruise, rho, motorCount);
  const usableFrac = clamp((Number.isFinite(p?.batteryUsablePct) ? p.batteryUsablePct : 80) / 100, 0.2, 1.0);
  const sohFrac = clamp((Number.isFinite(p?.batterySohPct) ? p.batterySohPct : 100) / 100, 0.4, 1.0);
  const initSocFrac = clamp((Number.isFinite(p?.batteryInitialSocPct) ? p.batteryInitialSocPct : 100) / 100, 0.1, 1.0);
  const reserveFrac = clamp((Number.isFinite(p?.batteryReservePct) ? p.batteryReservePct : 20) / 100, 0, 0.6);
  const effUsableFrac = Math.min(usableFrac, Math.max(0.05, initSocFrac - reserveFrac));
  const capAh = clamp(Number(p?.batteryCapacityMah) || 6000, 500, 40000) * 0.001 * sohFrac * effUsableFrac;
  const railExtraA = p?.avionicsPowerSource === 'separate_pack'
    ? 0
    : ((Number.isFinite(p?.avionicsDrawA) ? Math.max(0, p.avionicsDrawA) : 0) + (Number.isFinite(p?.auxDrawA) ? Math.max(0, p.auxDrawA) : 0));
  const cruiseCurrentA = Math.max(1.0, (hwMode ? cruisePt.packCurrentA : (dragCruise * targetCruise) / (0.65 * nomCellV * cells)) + railExtraA);
  const estFlightTimeMin = (capAh / cruiseCurrentA) * 60;
  const estRangeKm = (estFlightTimeMin * 60 * targetCruise) / 1000;

  // Ground roll distance to 1.15 * Vstall
  const vLo = 1.15 * stallSpeed1gMs;
  const vRef = 0.7 * vLo;
  const qSRef = 0.5 * rho * vRef * vRef * S;
  const clGround = Number.isFinite(p?.cl0) ? p.cl0 : 0.22;
  const rollingDrag = 0.035 * Math.max(0, weightN - qSRef * clGround);
  const aeroDrag = qSRef * (cd0 + k * clGround * clGround);
  const aNetRoll = Math.max(0.4, (totalMaxThrustAt(vRef) - aeroDrag - rollingDrag) / effectiveMassKg);
  const takeoffDistanceM = p?.gearType === 'belly_handlaunch' ? 0 : (vLo * vLo) / (2 * aNetRoll);

  const tailArmRatio = clamp(Number.isFinite(p?.tailArmRatio) ? p.tailArmRatio : 1.0, 0.70, 1.45);
  const staticMarginPct = Number.isFinite(p?.staticMarginPct)
    ? p.staticMarginPct
    : Number(clamp(tailMeta.baseStaticMargin * tailArmRatio * 100 - (Number(p?.cgOffsetMacPct) || 0), -12, 45).toFixed(2));

  const atmo = computeIsaAtmosphere(p?.fieldElevationM, p?.airTempC);

  const limitAudit = hwMode
    ? evaluatePowertrainLimits(p, {
        rawCurrentPerMotorA: staticDemandPerMotorA,
        rawPackCurrentA: staticDemandPerMotorA * motorCount + railExtraA,
        packVoltageV: staticHwBurst.packVoltageV,
      })
    : { ok: true, violations: [] };

  const warnings = [];
  if (staticMarginPct < 3.0) {
    warnings.push(`Düşük Statik Marj (%${staticMarginPct.toFixed(1)}): Ağırlık merkezi çok geride, yunuslama kararsızlığı riski.`);
  }
  if (thrustToWeight < 0.35) {
    warnings.push(`Düşük İtki/Ağırlık (${thrustToWeight.toFixed(2)}): Yetersiz tırmanma ve uzun kalkış mesafesi.`);
  }
  if (hwMode) {
    for (const v of limitAudit.violations) {
      warnings.push(v.message);
    }
    if (!limitAudit.violations.some(v => v.component === 'esc') && staticFresh.rawCurrentPerMotorA > escMaxA) {
      warnings.push(
        `Tam dolu pilde (${fullCellV.toFixed(2)} V/hücre) statik akım ${staticFresh.rawCurrentPerMotorA.toFixed(1)} A/motor ile ESC burst bölgesine çıkar (${escMaxA.toFixed(0)} A sürekli).`
      );
    }
  }
  if (staticHw.tipMach > 0.78) {
    warnings.push(`Yüksek Pervane Uç Hızı (Mach ${staticHw.tipMach.toFixed(2)}): Ses üstü uç kaybı ve aşırı gürültü riski.`);
  }
  if (stallSpeed1gMs > targetCruise * 0.9) {
    warnings.push(`Yüksek Stall Hızı (${stallSpeed1gMs.toFixed(1)} m/s): Kanat yüklemesi yüksek veya profil kaldırması düşük.`);
  }

  return {
    motorCount,
    effectiveMassKg,
    payloadMassKg,
    staticThrustPerMotorN,
    staticThrustPerMotorKgf: staticThrustPerMotorN / g,
    totalStaticThrustN,
    totalStaticThrustKgf: totalStaticThrustN / g,
    noLoadRpm,
    staticRpm: staticRpmOut,
    cruiseRpm: hwMode ? cruisePt.rpm : staticRpmOut,
    geometricPitchSpeedMs,
    zeroThrustSpeedMs: propPitchSpeedMsOut,
    staticCurrentA: staticHw.totalCurrentA,
    staticPowerW: staticHw.elecPowerW,
    staticPackVoltageV: staticHw.packVoltageV,
    tipMach: staticHw.tipMach,
    escLimited: staticHw.escLimited,
    escBurstCurrentA,
    staticDemandPerMotorA,
    cruiseCurrentA,
    estFlightTimeMin,
    estRangeKm,
    wingLoadingKgM2,
    thrustToWeight,
    aspectRatio: ar,
    meanChordM: mac,
    stallSpeed1gMs,
    stallSpeedFlapMs,
    stallSpeed55BankMs,
    cornerSpeedMs,
    maxLiftToDrag,
    bestGlideSpeedMs,
    optCruiseSpeedMs,
    propPitchSpeedMs: propPitchSpeedMsOut,
    maxLevelSpeedMs: maxLevelSpeedMs ?? 0,
    maxClimbRateMs,
    specificExcessPowerCruiseMs,
    takeoffDistanceM,
    staticMarginPct,
    rho,
    densityAltitudeM: atmo.densityAltitudeM,
    limitAudit,
    warnings,
  };
}
