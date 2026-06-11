/* app.js — UI-laag: tabs, meting, dagboek, overzicht, instellingen */

(() => {
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => [...document.querySelectorAll(sel)];

  let recording = false;
  let liveSamples = [];
  let pendingResult = null; // analyse die nog opgeslagen moet worden

  /* ---------- tabs ---------- */

  $$('.tabbar button').forEach((btn) => {
    btn.addEventListener('click', () => showTab(btn.dataset.tab));
  });

  function showTab(name) {
    $$('.tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    $$('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
    if (name === 'dagboek') renderDiary();
    if (name === 'overzicht') renderStats();
    if (name === 'instellingen') renderSettings();
  }

  /* ---------- meting ---------- */

  const recordBtn = $('#record-btn');
  const liveCanvas = $('#live-canvas');
  const statusEl = $('#record-status');
  const liveStatsEl = $('#live-stats');

  /* scherm aan houden tijdens de meting — valt het scherm uit, dan stopt iOS de microfoon */
  let wakeLock = null;
  async function keepAwake() {
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* niet ondersteund: geen ramp */ }
  }
  function releaseWake() {
    try { wakeLock?.release(); } catch { /* al vrijgegeven */ }
    wakeLock = null;
  }
  document.addEventListener('visibilitychange', () => {
    if (recording && document.visibilityState === 'visible') keepAwake();
  });

  recordBtn.addEventListener('click', async () => {
    if (recording) { finishRecording(); return; }
    try {
      liveSamples = [];
      hideResult();
      await MixieAnalyzer.start({
        onSample: (s) => {
          liveSamples.push(s);
          drawLive();
          const mm = String(Math.floor(s.t / 60));
          const ss = String(Math.floor(s.t % 60)).padStart(2, '0');
          if (s.baseline === null) {
            statusEl.textContent = '🎙️ Achtergrondgeluid meten… even stil';
          } else {
            statusEl.textContent = s.active ? '💧 Plas gedetecteerd' : '🎙️ Luistert…';
          }
          const liveVol = Math.round((s.integral || 0) * MixieStore.settings().calibrationK);
          liveStatsEl.textContent = `${mm}:${ss} · ±${liveVol} ml`;
        },
        onAutoStop: () => finishRecording(),
      });
      recording = true;
      keepAwake();
      recordBtn.classList.add('recording');
      recordBtn.textContent = 'Stop';
      statusEl.textContent = '🎙️ Achtergrondgeluid meten… even stil';
      liveStatsEl.textContent = '0:00 · ±0 ml';
    } catch (err) {
      statusEl.textContent = '⚠️ Geen toegang tot de microfoon: ' + err.message;
    }
  });

  function finishRecording() {
    if (!recording) return;
    recording = false;
    releaseWake();
    const raw = MixieAnalyzer.stop();
    recordBtn.classList.remove('recording');
    recordBtn.textContent = 'Start meting';
    liveStatsEl.textContent = '';

    const k = MixieStore.settings().calibrationK;
    const result = MixieAnalyzer.analyze(raw, k);
    if (!result) {
      statusEl.textContent = diagnoseFailure(raw);
      return;
    }
    statusEl.textContent = '';
    showResult(result);
  }

  /* leg uit wáárom een meting mislukte, in plaats van alleen "niet gelukt" */
  function diagnoseFailure(raw) {
    if (!raw || raw.length < 10) {
      return '⚠️ De meting was te kort. Start de meting vóór je begint en stop pas daarna.';
    }
    const powers = raw.map((s) => s.power).sort((a, b) => a - b);
    const peak = powers[powers.length - 1];
    const median = powers[Math.floor(powers.length / 2)];
    if (peak < 1e-10) {
      return '⚠️ De microfoon leverde geen geluid. Controleer of de app microfoontoegang heeft (instellingen van je browser) en laat het scherm aan tijdens de meting.';
    }
    if (median > 0 && peak / median < 4) {
      return '⚠️ Er was wel geluid, maar geen duidelijke plas te onderscheiden van de achtergrond. Tips: leg de telefoon binnen een meter van de pot, mik in het water en zet kraan/ventilator uit.';
    }
    return '⚠️ Geen plas herkend in de opname. Probeer het opnieuw met de telefoon dichter bij het toilet.';
  }

  function drawLive() {
    const ctx = liveCanvas.getContext('2d');
    const W = liveCanvas.width, H = liveCanvas.height;
    ctx.clearRect(0, 0, W, H);
    if (liveSamples.length < 2) return;
    // teken de flow (geluid mín achtergrond), niet het ruwe geluid: dat is
    // het patroon dat je ook in het eindresultaat terugziet
    const val = (s) => (s.baseline !== null ? s.flow : s.power);
    const max = Math.max(...liveSamples.map(val), 1e-9);
    const t1 = liveSamples[liveSamples.length - 1].t;
    const window = 30; // laatste 30 s in beeld
    const t0 = Math.max(0, t1 - window);
    const pts = liveSamples.filter((s) => s.t >= t0);
    const X = (t) => ((t - t0) / window) * W;
    const Y = (v) => H - (v / max) * (H - 10) - 4;

    ctx.beginPath();
    ctx.moveTo(X(pts[0].t), H - 4);
    pts.forEach((s) => ctx.lineTo(X(s.t), Y(val(s))));
    ctx.lineTo(X(pts[pts.length - 1].t), H - 4);
    ctx.closePath();
    ctx.fillStyle = 'rgba(59,130,246,.18)';
    ctx.fill();

    ctx.beginPath();
    pts.forEach((s, i) => (i ? ctx.lineTo(X(s.t), Y(val(s))) : ctx.moveTo(X(s.t), Y(val(s)))));
    ctx.strokeStyle = '#3b82f6';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  /* ---------- resultaat + opslaan ---------- */

  function showResult(result) {
    pendingResult = result;
    $('#result-card').hidden = false;
    $('#res-volume').textContent = result.volumeMl + ' ml' + (MixieStore.settings().calibrated ? '' : ' *');
    $('#res-qmax').textContent = result.qmax + ' ml/s';
    $('#res-qavg').textContent = result.qavg + ' ml/s';
    $('#res-tijd').textContent = result.voidingTime + ' s';
    $('#res-onderbrekingen').textContent = result.interruptions;
    $('#res-patroon').textContent = result.pattern;
    $('#res-kalibratie-hint').hidden = MixieStore.settings().calibrated;
    drawCurve($('#result-canvas'), result.curve);
    $('#result-card').scrollIntoView({ behavior: 'smooth' });
  }

  function hideResult() {
    pendingResult = null;
    $('#result-card').hidden = true;
    $('#res-note').value = '';
    $('#res-urgency').checked = false;
    $('#res-calvol').value = '';
  }

  $('#save-btn').addEventListener('click', () => {
    if (!pendingResult) return;

    // kalibratie: is het échte volume bekend (maatbeker), dan rekenen we de
    // kalibratiefactor uit en worden deze én alle eerdere metingen herschaald
    const calMl = parseInt($('#res-calvol').value, 10);
    if (Number.isFinite(calMl) && calMl > 0 && pendingResult.integral > 0) {
      const oldK = MixieStore.settings().calibrationK;
      const newK = calMl / pendingResult.integral;
      MixieStore.recalibrate(newK);
      const f = newK / oldK;
      pendingResult.volumeMl = Math.round(pendingResult.integral * newK);
      pendingResult.qmax = Math.round(pendingResult.qmax * f * 10) / 10;
      pendingResult.qavg = Math.round(pendingResult.qavg * f * 10) / 10;
      pendingResult.curve = pendingResult.curve.map((p) => ({ t: p.t, q: Math.round(p.q * f * 100) / 100 }));
    }

    MixieStore.addEntry({
      ...pendingResult,
      calibrationK: MixieStore.settings().calibrationK,
      urgency: $('#res-urgency').checked,
      note: $('#res-note').value.trim(),
    });
    hideResult();
    showTab('dagboek');
  });

  $('#discard-btn').addEventListener('click', hideResult);

  /* handmatige invoer (zonder geluid, bv. onderweg) */
  $('#manual-btn').addEventListener('click', () => {
    const dlg = $('#manual-dialog');
    $('#manual-time').value = new Date().toTimeString().slice(0, 5);
    dlg.showModal();
  });

  $('#manual-save').addEventListener('click', (e) => {
    e.preventDefault();
    const time = $('#manual-time').value;
    const ts = new Date();
    if (time) {
      const [h, m] = time.split(':').map(Number);
      ts.setHours(h, m, 0, 0);
      if (ts > new Date()) ts.setDate(ts.getDate() - 1); // tijd in de toekomst → gisteren
    }
    const vol = parseInt($('#manual-volume').value, 10);
    MixieStore.addEntry({
      manual: true,
      timestamp: ts.toISOString(),
      volumeMl: Number.isFinite(vol) ? vol : null,
      urgency: $('#manual-urgency').checked,
      note: $('#manual-note').value.trim(),
    });
    $('#manual-dialog').close();
    $('#manual-volume').value = '';
    $('#manual-note').value = '';
    $('#manual-urgency').checked = false;
    showTab('dagboek');
  });

  /* ---------- flowcurve tekenen ---------- */

  function drawCurve(canvas, curve, opts = {}) {
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    if (!curve || curve.length < 2) return;
    const tMax = curve[curve.length - 1].t || 1;
    const qMax = Math.max(...curve.map((p) => p.q), 0.1);
    const pad = opts.mini ? 2 : 18;

    if (!opts.mini) {
      // assen
      ctx.strokeStyle = 'rgba(128,128,128,.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad, 4); ctx.lineTo(pad, H - pad); ctx.lineTo(W - 4, H - pad);
      ctx.stroke();
      ctx.fillStyle = 'rgba(128,128,128,.8)';
      ctx.font = '10px system-ui';
      ctx.fillText('ml/s', 2, 10);
      ctx.fillText(Math.round(tMax) + ' s', W - 26, H - 4);
    }

    const X = (t) => pad + (t / tMax) * (W - pad - 6);
    const Y = (q) => (H - pad) - (q / qMax) * (H - pad - 8);

    // vulling
    ctx.beginPath();
    ctx.moveTo(X(curve[0].t), Y(0));
    curve.forEach((p) => ctx.lineTo(X(p.t), Y(p.q)));
    ctx.lineTo(X(curve[curve.length - 1].t), Y(0));
    ctx.closePath();
    ctx.fillStyle = 'rgba(59,130,246,.18)';
    ctx.fill();

    // lijn
    ctx.beginPath();
    curve.forEach((p, i) => (i ? ctx.lineTo(X(p.t), Y(p.q)) : ctx.moveTo(X(p.t), Y(p.q))));
    ctx.strokeStyle = '#3b82f6';
    ctx.lineWidth = opts.mini ? 1.5 : 2;
    ctx.stroke();
  }

  /* ---------- dagboek ---------- */

  function renderDiary() {
    const list = $('#diary-list');
    const all = MixieStore.entries().slice().reverse();
    if (!all.length) {
      list.innerHTML = '<p class="muted">Nog geen registraties. Start een meting of voeg handmatig toe.</p>';
      return;
    }
    const byDay = {};
    all.forEach((e) => {
      const key = new Date(e.timestamp).toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long' });
      (byDay[key] = byDay[key] || []).push(e);
    });

    list.innerHTML = '';
    Object.entries(byDay).forEach(([day, items]) => {
      const h = document.createElement('h3');
      h.textContent = day;
      list.appendChild(h);
      items.forEach((e) => {
        const d = new Date(e.timestamp);
        const row = document.createElement('div');
        row.className = 'entry' + (e.night ? ' night' : '');
        row.innerHTML = `
          <div class="entry-main">
            <span class="entry-time">${e.night ? '🌙' : '☀️'} ${d.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' })}</span>
            <span class="entry-vol">${e.volumeMl != null ? e.volumeMl + ' ml' : '—'}</span>
            <span class="entry-pattern">${e.manual ? 'handmatig' : (e.pattern || '')}${e.urgency ? ' · urgentie' : ''}</span>
          </div>
          ${e.note ? `<div class="entry-note">${escapeHtml(e.note)}</div>` : ''}
        `;
        if (e.curve && e.curve.length > 1) {
          const c = document.createElement('canvas');
          c.width = 110; c.height = 34;
          c.className = 'spark';
          row.querySelector('.entry-main').appendChild(c);
          drawCurve(c, e.curve, { mini: true });
        }
        const del = document.createElement('button');
        del.className = 'entry-del';
        del.textContent = '✕';
        del.title = 'Verwijderen';
        del.addEventListener('click', () => {
          if (confirm('Deze registratie verwijderen?')) { MixieStore.removeEntry(e.id); renderDiary(); }
        });
        row.appendChild(del);
        list.appendChild(row);
      });
    });
  }

  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /* ---------- overzicht ---------- */

  function renderStats() {
    const s = MixieStore.stats(7);
    $('#stat-perday').textContent = s.perDay;
    $('#stat-night').textContent = s.nightPerNight;
    $('#stat-avgvol').textContent = s.avgVolume ? s.avgVolume + ' ml' : '—';
    $('#stat-total').textContent = s.total;

    const canvas = $('#stats-canvas');
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    if (!s.days.length) return;
    const maxN = Math.max(...s.days.map((d) => d.total), 1);
    const bw = Math.min(48, (W - 20) / s.days.length - 8);
    s.days.forEach((d, i) => {
      const x = 14 + i * (bw + 8);
      const hTot = (d.total / maxN) * (H - 34);
      const hNight = (d.night / maxN) * (H - 34);
      ctx.fillStyle = '#3b82f6';
      ctx.fillRect(x, H - 22 - hTot, bw, hTot);
      ctx.fillStyle = '#7c3aed';
      ctx.fillRect(x, H - 22 - hNight, bw, hNight);
      ctx.fillStyle = 'rgba(128,128,128,.9)';
      ctx.font = '10px system-ui';
      ctx.fillText(d.date.slice(8, 10) + '/' + d.date.slice(5, 7), x, H - 8);
    });
  }

  /* ---------- instellingen ---------- */

  function renderSettings() {
    const s = MixieStore.settings();
    $('#cal-status').textContent = s.calibrated
      ? `Gekalibreerd (factor ${Math.round(s.calibrationK)})`
      : 'Nog niet gekalibreerd — volumes zijn een grove schatting (*)';
  }

  // kalibratie verloopt via het resultaatscherm; deze knop start alleen een
  // gewone meting en brengt je daarheen
  $('#cal-btn').addEventListener('click', () => {
    showTab('meting');
    if (!recording) recordBtn.click();
  });

  $('#export-btn').addEventListener('click', () => MixieStore.exportCsv());

  $('#wipe-btn').addEventListener('click', () => {
    if (confirm('Weet je zeker dat je ALLE registraties wilt wissen?')) {
      localStorage.removeItem('mixie-diary-v1');
      renderDiary();
      alert('Dagboek gewist.');
    }
  });

  /* demo-metingen om de app zonder microfoon te proberen */
  $$('.demo-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const raw = MixieAnalyzer.demoSamples(btn.dataset.kind);
      const result = MixieAnalyzer.analyze(raw, MixieStore.settings().calibrationK);
      showTab('meting');
      showResult(result);
    });
  });

  /* ---------- init ---------- */
  showTab('meting');
})();
