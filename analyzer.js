/* analyzer.js — akoestische flow-analyse
 *
 * Meetprincipe (zelfde als Bladderly/proudP): de geluidsenergie van de
 * urinestraal in het water correleert met de momentane flow. We meten de
 * energie in de band 300–5000 Hz (daar zit het straalgeluid, en we filteren
 * zo laagfrequent gerommel en hoogfrequente ruis weg), trekken de
 * achtergrondruis eraf en schalen met een kalibratiefactor naar ml/s.
 */

const MixieAnalyzer = (() => {
  const SAMPLE_INTERVAL_MS = 50;     // 20 metingen per seconde
  const BAND_LOW_HZ = 300;
  const BAND_HIGH_HZ = 5000;
  const SMOOTH_WINDOW = 5;           // ~250 ms voortschrijdend gemiddelde
  const AUTO_STOP_SILENCE_S = 6;     // stop vanzelf na 6 s stilte ná activiteit
  const MAX_DURATION_S = 120;
  const GAP_MIN_S = 1.0;             // pauze > 1 s telt als onderbreking

  let audioCtx = null;
  let analyser = null;
  let mediaStream = null;
  let timer = null;
  let samples = [];                  // { t (s), power (lineair) }
  let startedAt = 0;
  let freqData = null;
  let binLow = 0, binHigh = 0;
  let callbacks = {};
  let sawActivity = false;
  let silenceSince = null;
  let liveBaseline = null;
  let liveIntegral = 0;

  /* ---------- opname ---------- */

  async function start(cb) {
    callbacks = cb || {};
    samples = [];
    sawActivity = false;
    silenceSince = null;
    liveBaseline = null;
    liveIntegral = 0;

    // iOS: de AudioContext móét synchroon binnen de tik worden aangemaakt en
    // geactiveerd; ná een await (toestemmingsdialoog) is het gebaar "op" en
    // blijft de context anders stilletjes suspended → alleen stilte meten.
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') await audioCtx.resume();

    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,   // ruisonderdrukking zou juist ons signaal wegfilteren
          autoGainControl: false,
        },
      });
    } catch (err) {
      audioCtx.close();
      audioCtx = null;
      throw err;
    }
    if (audioCtx.state === 'suspended') await audioCtx.resume();

    const source = audioCtx.createMediaStreamSource(mediaStream);
    analyser = audioCtx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0;
    source.connect(analyser);

    const binHz = audioCtx.sampleRate / analyser.fftSize;
    binLow = Math.max(1, Math.floor(BAND_LOW_HZ / binHz));
    binHigh = Math.min(analyser.frequencyBinCount - 1, Math.ceil(BAND_HIGH_HZ / binHz));
    freqData = new Float32Array(analyser.frequencyBinCount);

    startedAt = performance.now();
    timer = setInterval(tick, SAMPLE_INTERVAL_MS);
  }

  function tick() {
    if (!analyser) return;
    analyser.getFloatFrequencyData(freqData);

    // dB → lineair vermogen, gesommeerd over de band
    let power = 0;
    for (let i = binLow; i <= binHigh; i++) {
      if (freqData[i] > -Infinity) power += Math.pow(10, freqData[i] / 10);
    }

    const t = (performance.now() - startedAt) / 1000;
    samples.push({ t, power });

    // live-baseline: eerste seconde is per definitie achtergrond
    if (liveBaseline === null && t >= 1.0) {
      const first = samples.filter((s) => s.t < 1.0).map((s) => s.power);
      liveBaseline = percentile(first, 50);
    }

    // live flow + lopend volume (integraal), voor directe feedback op het scherm
    let flow = 0;
    if (liveBaseline !== null) {
      flow = Math.max(0, power - liveBaseline);
      liveIntegral += flow * (SAMPLE_INTERVAL_MS / 1000);
    }

    // activiteit / stilte bijhouden voor auto-stop
    if (liveBaseline !== null) {
      const active = power > liveBaseline * 4 + 1e-12;
      if (active) {
        sawActivity = true;
        silenceSince = null;
      } else if (sawActivity && silenceSince === null) {
        silenceSince = t;
      }
      if (sawActivity && silenceSince !== null && t - silenceSince > AUTO_STOP_SILENCE_S) {
        if (callbacks.onAutoStop) callbacks.onAutoStop();
        return;
      }
    }
    if (t > MAX_DURATION_S && callbacks.onAutoStop) callbacks.onAutoStop();

    if (callbacks.onSample) {
      callbacks.onSample({ t, power, flow, baseline: liveBaseline, active: sawActivity, integral: liveIntegral });
    }
  }

  function stop() {
    if (timer) { clearInterval(timer); timer = null; }
    if (mediaStream) { mediaStream.getTracks().forEach((tr) => tr.stop()); mediaStream = null; }
    if (audioCtx) { audioCtx.close(); audioCtx = null; }
    analyser = null;
    return samples.slice();
  }

  /* ---------- analyse ---------- */

  function percentile(arr, p) {
    if (!arr.length) return 0;
    const sorted = arr.slice().sort((a, b) => a - b);
    const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
    return sorted[idx];
  }

  function movingAverage(arr, win) {
    const out = new Array(arr.length);
    for (let i = 0; i < arr.length; i++) {
      let sum = 0, n = 0;
      for (let j = Math.max(0, i - win + 1); j <= i; j++) { sum += arr[j]; n++; }
      out[i] = sum / n;
    }
    return out;
  }

  /**
   * Analyseer ruwe samples → flowcurve + maten.
   * @param rawSamples [{t, power}]
   * @param calibrationK schaal van (vermogen·s) naar ml — uit kalibratie
   */
  function analyze(rawSamples, calibrationK) {
    if (!rawSamples || rawSamples.length < 10) return null;

    const powers = rawSamples.map((s) => s.power);
    // robuuste baseline: 20e percentiel van de hele opname (stilte vóór/na)
    const baseline = percentile(powers, 20);

    let flow = powers.map((p) => Math.max(0, p - baseline));
    flow = movingAverage(flow, SMOOTH_WINDOW);

    const peak = Math.max(...flow);
    if (peak <= 0) return null;

    // actief = boven 10% van de piek
    const threshold = peak * 0.1;
    const activeIdx = [];
    flow.forEach((f, i) => { if (f > threshold) activeIdx.push(i); });
    if (activeIdx.length < 5) return null;

    const startI = activeIdx[0];
    const endI = activeIdx[activeIdx.length - 1];
    const t0 = rawSamples[startI].t;
    const t1 = rawSamples[endI].t;
    const voidingTime = t1 - t0; // totale plastijd incl. pauzes

    // onderbrekingen (gaps > 1 s binnen de plas)
    let interruptions = 0;
    let flowTime = 0; // tijd dat er écht flow is
    let gapStart = null;
    for (let i = startI; i <= endI; i++) {
      const dt = i > 0 ? rawSamples[i].t - rawSamples[i - 1].t : SAMPLE_INTERVAL_MS / 1000;
      if (flow[i] > threshold) {
        flowTime += dt;
        if (gapStart !== null && rawSamples[i].t - gapStart > GAP_MIN_S) interruptions++;
        gapStart = null;
      } else if (gapStart === null) {
        gapStart = rawSamples[i].t;
      }
    }

    // integraal van de flow (vermogen·s) → volume via kalibratie
    let integral = 0;
    for (let i = startI + 1; i <= endI; i++) {
      const dt = rawSamples[i].t - rawSamples[i - 1].t;
      integral += ((flow[i] + flow[i - 1]) / 2) * dt;
    }
    const volumeMl = integral * calibrationK;
    const mlPerPower = calibrationK; // ml per (vermogen·s)

    const qmax = peak * mlPerPower;            // ml/s
    const qavg = flowTime > 0 ? volumeMl / flowTime : 0;

    // variabiliteit binnen het actieve deel (voor patroonherkenning)
    const activeFlow = activeIdx.map((i) => flow[i]);
    const mean = activeFlow.reduce((a, b) => a + b, 0) / activeFlow.length;
    const sd = Math.sqrt(activeFlow.reduce((a, b) => a + (b - mean) ** 2, 0) / activeFlow.length);
    const cv = mean > 0 ? sd / mean : 0;

    const pattern = classifyPattern({ interruptions, cv, qmax, qavg });

    // curve terugbrengen tot max 120 punten (genormaliseerd op tijd t0..t1)
    const curve = downsampleCurve(rawSamples, flow, startI, endI, mlPerPower, 120);

    return {
      voidingTime: round1(voidingTime),
      flowTime: round1(flowTime),
      volumeMl: Math.round(volumeMl),
      qmax: round1(qmax),
      qavg: round1(qavg),
      interruptions,
      pattern,
      curve,            // [{t, q}] in s en ml/s
      integral,         // bewaren zodat herkalibratie achteraf kan
    };
  }

  function classifyPattern({ interruptions, cv, qmax, qavg }) {
    if (interruptions >= 2) return 'intermitterend';
    if (interruptions === 1) return 'onderbroken';
    if (cv > 0.6) return 'fluctuerend';
    if (qavg > 0 && qmax / qavg < 1.4) return 'plateau (afgevlakt)';
    return 'klokvormig (normaal)';
  }

  function downsampleCurve(rawSamples, flow, startI, endI, mlPerPower, maxPoints) {
    const n = endI - startI + 1;
    const step = Math.max(1, Math.floor(n / maxPoints));
    const curve = [];
    for (let i = startI; i <= endI; i += step) {
      curve.push({
        t: round2(rawSamples[i].t - rawSamples[startI].t),
        q: round2(flow[i] * mlPerPower),
      });
    }
    return curve;
  }

  const round1 = (x) => Math.round(x * 10) / 10;
  const round2 = (x) => Math.round(x * 100) / 100;

  /* ---------- demo (synthetische meting, voor test zonder microfoon) ---------- */

  function demoSamples(kind) {
    const samples = [];
    const dur = 28;
    for (let t = 0; t < dur + 4; t += 0.05) {
      let p = 0.002 + Math.random() * 0.001; // achtergrond
      const tt = t - 2; // plas begint na 2 s
      if (tt > 0 && tt < dur - 2) {
        const x = tt / (dur - 2);
        let env = Math.exp(-(((x - 0.35) / 0.32) ** 2)); // klokvorm
        if (kind === 'intermitterend') {
          env *= (Math.sin(tt * 1.1) > -0.3) ? 1 : 0.02;
        } else if (kind === 'plateau') {
          env = Math.min(1, x * 8) * Math.min(1, (1 - x) * 8) * 0.55;
        }
        p += env * 0.25 * (0.9 + Math.random() * 0.2);
      }
      samples.push({ t, power: p });
    }
    return samples;
  }

  return { start, stop, analyze, demoSamples };
})();
