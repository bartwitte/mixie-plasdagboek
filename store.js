/* store.js — lokaal dagboek (localStorage) + instellingen + export */

const MixieStore = (() => {
  const ENTRIES_KEY = 'mixie-diary-v1';
  const SETTINGS_KEY = 'mixie-settings-v1';

  // Standaard kalibratie: gekozen zodat een gemiddelde plas (~300 ml) in de
  // demo-orde van grootte uitkomt. Echte nauwkeurigheid vereist één keer
  // kalibreren met een maatbeker (Instellingen).
  const DEFAULTS = {
    calibrationK: 90,         // ml per (vermogen·s)
    calibrated: false,
    nightStart: 22,           // 22:00
    nightEnd: 8,              // 08:00
  };

  function settings() {
    try {
      return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}) };
    } catch { return { ...DEFAULTS }; }
  }

  function saveSettings(patch) {
    const s = { ...settings(), ...patch };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    return s;
  }

  function entries() {
    try { return JSON.parse(localStorage.getItem(ENTRIES_KEY)) || []; }
    catch { return []; }
  }

  function isNight(date) {
    const { nightStart, nightEnd } = settings();
    const h = date.getHours();
    return nightStart > nightEnd ? (h >= nightStart || h < nightEnd) : (h >= nightStart && h < nightEnd);
  }

  function addEntry(entry) {
    const all = entries();
    const e = {
      id: 'e' + Date.now() + Math.random().toString(36).slice(2, 7),
      timestamp: entry.timestamp || new Date().toISOString(),
      ...entry,
    };
    e.night = isNight(new Date(e.timestamp));
    all.push(e);
    all.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
    localStorage.setItem(ENTRIES_KEY, JSON.stringify(all));
    return e;
  }

  function removeEntry(id) {
    localStorage.setItem(ENTRIES_KEY, JSON.stringify(entries().filter((e) => e.id !== id)));
  }

  /* Kalibratiepunten: metingen waarvan het échte volume bekend is (maatbeker).
     De factor wordt gefit over alle punten (kleinste kwadraten door de
     oorsprong) zodat elke extra maatbeker-meting de schatting verbetert. */
  function calibrationPoints() {
    return entries().filter((e) => e.realMl > 0 && e.integral > 0);
  }

  function fitCalibration() {
    const pts = calibrationPoints();
    if (!pts.length) return null;
    let num = 0, den = 0;
    pts.forEach((p) => { num += p.realMl * p.integral; den += p.integral ** 2; });
    return den > 0 ? num / den : null;
  }

  /* Herkalibratie: pas k aan en schaal bestaande gemeten entries mee
     (kan omdat we de ruwe integraal bewaren). */
  function recalibrate(newK) {
    const all = entries().map((e) => {
      if (e.integral) {
        const factor = newK / (e.calibrationK || settings().calibrationK);
        e.volumeMl = Math.round(e.integral * newK);
        e.qmax = Math.round(e.qmax * factor * 10) / 10;
        e.qavg = Math.round(e.qavg * factor * 10) / 10;
        if (e.curve) e.curve = e.curve.map((p) => ({ t: p.t, q: Math.round(p.q * factor * 100) / 100 }));
        e.calibrationK = newK;
      }
      return e;
    });
    localStorage.setItem(ENTRIES_KEY, JSON.stringify(all));
    saveSettings({ calibrationK: newK, calibrated: true });
  }

  /* Statistiek over de laatste `days` dagen */
  function stats(days = 7) {
    const all = entries();
    const since = new Date();
    since.setDate(since.getDate() - days);
    const recent = all.filter((e) => new Date(e.timestamp) >= since);

    const byDay = {};
    recent.forEach((e) => {
      const d = new Date(e.timestamp);
      // nachtplassen tellen bij de "nacht van" de vorige dag als het vóór 08:00 is
      const key = d.toISOString().slice(0, 10);
      byDay[key] = byDay[key] || { total: 0, night: 0, volume: 0 };
      byDay[key].total++;
      if (e.night) byDay[key].night++;
      byDay[key].volume += e.volumeMl || 0;
    });

    const dayKeys = Object.keys(byDay).sort();
    const nDays = Math.max(1, dayKeys.length);
    const totals = recent.length;
    const nights = recent.filter((e) => e.night).length;
    const vols = recent.filter((e) => e.volumeMl).map((e) => e.volumeMl);

    return {
      days: dayKeys.map((k) => ({ date: k, ...byDay[k] })),
      perDay: Math.round((totals / nDays) * 10) / 10,
      nightPerNight: Math.round((nights / nDays) * 10) / 10,
      avgVolume: vols.length ? Math.round(vols.reduce((a, b) => a + b, 0) / vols.length) : 0,
      total: totals,
      nightTotal: nights,
    };
  }

  function exportCsv() {
    const rows = [
      ['datum', 'tijd', 'nacht', 'volume_ml', 'echt_volume_ml', 'qmax_ml_s', 'qavg_ml_s', 'plastijd_s', 'flowtijd_s', 'onderbrekingen', 'patroon', 'urgentie', 'opmerking'],
    ];
    entries().forEach((e) => {
      const d = new Date(e.timestamp);
      rows.push([
        d.toLocaleDateString('nl-NL'),
        d.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' }),
        e.night ? 'ja' : 'nee',
        e.volumeMl ?? '',
        e.realMl ?? '',
        e.qmax ?? '',
        e.qavg ?? '',
        e.voidingTime ?? '',
        e.flowTime ?? '',
        e.interruptions ?? '',
        e.pattern || (e.manual ? 'handmatig' : ''),
        e.urgency ? 'ja' : 'nee',
        (e.note || '').replace(/[\r\n;]+/g, ' '),
      ]);
    });
    const csv = rows.map((r) => r.join(';')).join('\n');
    download(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }), 'mixie-plasdagboek.csv');
  }

  /* Volledige ruwe meetdata (incl. flowcurves en kalibratiepunten) — voor
     analyse en modelfitting buiten de app. */
  function exportJson() {
    const data = {
      app: 'mixie-plasdagboek',
      exported: new Date().toISOString(),
      settings: settings(),
      calibrationPoints: calibrationPoints().length,
      entries: entries(),
    };
    download(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }), 'mixie-meetdata.json');
  }

  function download(blob, filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return { settings, saveSettings, entries, addEntry, removeEntry, recalibrate, fitCalibration, calibrationPoints, stats, exportCsv, exportJson, isNight };
})();
