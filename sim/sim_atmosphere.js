/**
 * MIL-F-8785C Continuous Dryden Atmospheric Turbulence & Gust Model
 * Pure ES Module — deterministic PRNG for reproducible tests, zero DOM / external URLs.
 */

const DEG2RAD = Math.PI / 180;

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Deterministic Dryden linear & rotational atmospheric turbulence generator.
 * Produces spatial velocity gusts (NED) and rotational turbulence gradients (Body FRD)
 * scaled by aircraft wingspan, true airspeed and altitude above ground.
 */
export class DrydenAtmosphere {
  constructor(seed = 0x5EED1234) {
    this._seed = seed >>> 0;
    this.reset(this._seed);
  }

  reset(seed = 0x5EED1234) {
    this._rng = (seed >>> 0) || 0x5EED1234;
    this._u = 0;
    this._v1 = 0;
    this._v2 = 0;
    this._w1 = 0;
    this._w2 = 0;
    this._pg = 0;
    this._qg = 0;
    this._rg = 0;
    this._prevVg = 0;
    this._prevWg = 0;
  }

  _randUniform() {
    let t = (this._rng += 0x6D2B79F5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  _randNormal() {
    const u1 = Math.max(1e-7, this._randUniform());
    const u2 = this._randUniform();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }

  /**
   * Steady + deterministic multi-sine envelope vector used at reset() / wind initialization
   * so windVector and windDirDeg always agree on the initial frame.
   */
  evalInitial(windCfg, t = 0) {
    const base = windCfg.baseSpeedMs;
    const dirRad = windCfg.dirDeg * DEG2RAD;
    if (!windCfg.gustEnabled || windCfg.gustMs <= 0) {
      return [base * Math.cos(dirRad), base * Math.sin(dirRad), 0];
    }
    const gustFactor =
      0.55 * Math.sin(0.95 * t + 0.4) +
      0.30 * Math.sin(2.15 * t + 1.3) +
      0.15 * Math.sin(3.80 * t + 2.7);
    const speed = clamp(base + windCfg.gustMs * (0.5 + 0.5 * gustFactor), 0, base + windCfg.gustMs);
    const dirDelta = (8.0 * Math.sin(0.75 * t + 1.1)) * DEG2RAD;
    const wDir = dirRad + dirDelta;
    const wU = 0.15 * windCfg.gustMs * Math.sin(1.7 * t + 0.2);
    return [speed * Math.cos(wDir), speed * Math.sin(wDir), -wU];
  }

  /** Advance Dryden shaping filters and return { windNed, omegaGustBody }. */
  step(windCfg, t, dtSub, airspeed, altM, wingspanM) {
    const base = windCfg.baseSpeedMs;
    const dirRad = windCfg.dirDeg * DEG2RAD;
    if (!windCfg.gustEnabled || windCfg.gustMs <= 0) {
      this._u = 0;
      this._v1 = 0;
      this._v2 = 0;
      this._w1 = 0;
      this._w2 = 0;
      this._pg = 0;
      this._qg = 0;
      this._rg = 0;
      this._prevVg = 0;
      this._prevWg = 0;
      return {
        windNed: [base * Math.cos(dirRad), base * Math.sin(dirRad), 0],
        omegaGustBody: [0, 0, 0],
      };
    }

    const dt = Math.max(1e-6, dtSub);
    const h = clamp(altM, 6, 300);
    const lw = h;
    const scaleFactor = Math.pow(0.177 + 0.0027 * h, 1.2);
    const lu = h / scaleFactor;
    const lv = lu;
    const V = Math.max(airspeed, base + 2, 8);

    const sigmaW = 0.28 * windCfg.gustMs;
    const sigmaUV = sigmaW / Math.pow(0.177 + 0.0027 * h, 0.4);
    const invSqrtDt = 1 / Math.sqrt(dt);

    // 1st-order longitudinal Dryden filter
    const tauU = lu / V;
    const nU = this._randNormal() * invSqrtDt;
    const du = (-this._u / tauU + sigmaUV * Math.sqrt(2 / tauU) * nU) * dt;
    this._u = clamp(this._u + du, -3 * sigmaUV, 3 * sigmaUV);

    // 2nd-order lateral & vertical Dryden filters
    const step2nd = (s1, s2, tau, sigma, white) => {
      const k = sigma * Math.sqrt(2 / tau);
      const a1 = 1 / (tau * tau);
      const a2 = 2 / tau;
      const ds1 = s2 * dt;
      const ds2 = (-a1 * s1 - a2 * s2 + white) * dt;
      const ns1 = clamp(s1 + ds1, -20 * tau * sigma, 20 * tau * sigma);
      const ns2 = clamp(s2 + ds2, -20 * sigma, 20 * sigma);
      const out = clamp(k * (ns1 + Math.sqrt(3) * tau * ns2), -2.5 * windCfg.gustMs, 2.5 * windCfg.gustMs);
      return [ns1, ns2, out];
    };

    const nV = this._randNormal() * invSqrtDt;
    const nW = this._randNormal() * invSqrtDt;
    const [nv1, nv2, vTurb] = step2nd(this._v1, this._v2, lv / V, sigmaUV, nV);
    this._v1 = nv1;
    this._v2 = nv2;
    const [nw1, nw2, wTurb] = step2nd(this._w1, this._w2, lw / V, sigmaW, nW);
    this._w1 = nw1;
    this._w2 = nw2;

    // Rotational gust gradients (MIL-F-8785C angular filters driven by span & airspeed)
    const span = Math.max(0.4, wingspanM);
    const tauRoll = (4 * span) / (Math.PI * V);
    const tauYaw = (3 * span) / (Math.PI * V);
    const kRoll = sigmaW * Math.sqrt(0.8 / V) * Math.pow(Math.PI / (4 * span), 1 / 6);
    const nP = this._randNormal() * invSqrtDt;
    this._pg = clamp(this._pg + (-this._pg / tauRoll + (kRoll / tauRoll) * nP) * dt, -0.42, 0.42);

    const dwDt = (wTurb - this._prevWg) / dt;
    const dvDt = (vTurb - this._prevVg) / dt;
    this._prevWg = wTurb;
    this._prevVg = vTurb;
    this._qg = clamp(this._qg + ((-this._qg - dwDt / V) / tauRoll) * dt, -0.32, 0.32);
    this._rg = clamp(this._rg + ((-this._rg + dvDt / V) / tauYaw) * dt, -0.32, 0.32);

    // Combine base macro-gust envelope with zero-mean Dryden velocity turbulence,
    // strictly bounding horizontal wind speed to physical preset limits.
    const macroFactor =
      0.55 * Math.sin(0.95 * t + 0.4) +
      0.30 * Math.sin(2.15 * t + 1.3) +
      0.15 * Math.sin(3.80 * t + 2.7);
    const rawAlong = base + windCfg.gustMs * (0.45 + 0.35 * macroFactor) + 0.35 * this._u;
    const along = Math.max(0, rawAlong);
    const cross = windCfg.gustMs * (0.14 * Math.sin(0.75 * t + 1.1)) + 0.25 * vTurb;

    const dirDelta = (8.0 * Math.sin(0.75 * t + 1.1)) * DEG2RAD;
    const cosD = Math.cos(dirRad + dirDelta);
    const sinD = Math.sin(dirRad + dirDelta);
    let wN = along * cosD - cross * sinD;
    let wE = along * sinD + cross * cosD;

    const maxHoriz = base + windCfg.gustMs;
    const horizMag = Math.hypot(wN, wE);
    if (horizMag > maxHoriz && horizMag > 1e-9) {
      const s = maxHoriz / horizMag;
      wN *= s;
      wE *= s;
    }

    const wUp = clamp(
      0.15 * windCfg.gustMs * Math.sin(1.7 * t + 0.2) + 0.45 * wTurb,
      -0.65 * windCfg.gustMs,
      0.65 * windCfg.gustMs
    );

    const rotScale = clamp(windCfg.gustMs / 2.5, 0, 1.4);
    return {
      windNed: [wN, wE, -wUp],
      omegaGustBody: [this._pg * rotScale, this._qg * rotScale, this._rg * rotScale],
    };
  }
}
