// Generador del video de recuerdo de Grados 2026.
// Todo ocurre en el navegador: dibuja cada cuadro en un canvas, le agrega música y lo graba.
(() => {
  const API = ((window.CONFIG || {}).API_URL || "").replace(/\/+$/, "");
  const $ = (id) => document.getElementById(id);
  const W = 1280, H = 720, FPS = 30, FUNDIDO = 0.9;
  const CLAVE_TOKEN = "grados2026_video";

  const FRASES = [
    "Cada día en estas aulas\nnos hizo un poco más grandes.",
    "Gracias por las risas, los retos\ny los sueños compartidos.",
    "Hoy cerramos un capítulo;\nmañana empieza nuestra historia.",
    "Lo que aprendimos juntos\nnos acompañará siempre.",
    "Que nunca se apague la luz\nque encendimos aquí.",
    "Familia, profes y amigos:\neste logro también es de ustedes.",
  ];

  let token = null;
  try { token = sessionStorage.getItem(CLAVE_TOKEN); } catch {}
  let cancelado = false;
  let urlVideo = null;

  // ---------- Acceso con código ----------
  function mostrarEstado() {
    $("vBloqueado").hidden = !!token;
    $("vAbierto").hidden = !token;
    if (token) contarFotos();
  }
  $("vFormCodigo").onsubmit = async (e) => {
    e.preventDefault();
    const m = $("vMsgCodigo"); m.className = "msg"; m.textContent = "Verificando…";
    try {
      const r = await fetch(API + "/api/video/acceso", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ codigo: $("vCodigo").value }) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.mensaje || "No se pudo verificar");
      token = d.token; try { sessionStorage.setItem(CLAVE_TOKEN, token); } catch {}
      m.textContent = ""; $("vCodigo").value = ""; mostrarEstado();
    } catch (err) { m.className = "msg"; m.textContent = err.message; }
  };
  $("vVerCodigo").onclick = () => { const i = $("vCodigo"); i.type = i.type === "password" ? "text" : "password"; };
  $("vOlvide").onclick = async () => {
    const m = $("vMsgCodigo"); m.className = "msg ok"; m.textContent = "Enviando…";
    try {
      const r = await fetch(API + "/api/video/recuperar", { method: "POST" });
      const d = await r.json().catch(() => ({}));
      m.className = r.ok ? "msg ok" : "msg";
      m.textContent = d.mensaje || (r.ok ? "Listo." : "No se pudo enviar.");
    } catch { m.className = "msg"; m.textContent = "No hay conexión con el servidor."; }
  };
  $("vCerrarAcceso").onclick = () => { token = null; try { sessionStorage.removeItem(CLAVE_TOKEN); } catch {} mostrarEstado(); };

  // ---------- Opciones ----------
  let fotosVideo = [];
  async function traerFotos() {
    const r = await fetch(API + "/api/video/fotos", { headers: { Authorization: "Bearer " + token } });
    if (r.status === 401 || r.status === 403) { token = null; try { sessionStorage.removeItem(CLAVE_TOKEN); } catch {} mostrarEstado(); throw new Error("El acceso venció. Escribe el código de nuevo."); }
    const d = await r.json();
    return d.fotos || [];
  }
  async function contarFotos() {
    try { fotosVideo = await traerFotos(); actualizarResumen(); } catch (e) { $("vResumen").textContent = e.message; }
  }
  function plan(n, seg) {
    const partes = [{ tipo: "intro", dur: 5.5 }];
    let f = 0;
    for (let i = 0; i < n; i++) {
      partes.push({ tipo: "foto", dur: seg, i });
      if ((i + 1) % 8 === 0 && i < n - 1) partes.push({ tipo: "frase", dur: 4, frase: FRASES[f++ % FRASES.length] });
    }
    partes.push({ tipo: "creditos", dur: 8 });
    let t = 0;
    for (const p of partes) { p.ini = t; t += p.dur; }
    return { partes, total: t };
  }
  const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
  function actualizarResumen() {
    const n = fotosVideo.length;
    if (!n) { $("vResumen").textContent = "Todavía no hay fotos en la galería. Sube algunas para crear el video."; $("vGenerar").disabled = true; return; }
    const { total } = plan(n, +$("vSeg").value);
    $("vResumen").textContent = `${n} ${n === 1 ? "foto" : "fotos"} · el video durará unos ${mmss(total)} y tarda ese mismo tiempo en crearse.`;
    $("vGenerar").disabled = false;
  }
  $("vSeg").onchange = actualizarResumen;
  document.querySelectorAll("input[name=vMusica]").forEach((r) => (r.onchange = () => ($("vArchivoMusica").hidden = !$("vMusicaPropia").checked)));

  // ---------- Carga de imágenes ----------
  function cargarImagen(src) {
    return new Promise((ok) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => ok(img);
      img.onerror = () => ok(null);
      img.src = src;
    });
  }
  async function cargarTodas(lista, alAvanzar) {
    const res = new Array(lista.length);
    let hechas = 0, sig = 0;
    async function trabajador() {
      while (sig < lista.length) {
        const k = sig++;
        res[k] = await cargarImagen(lista[k].hd);
        alAvanzar(++hechas, lista.length);
        if (cancelado) return;
      }
    }
    await Promise.all(Array.from({ length: 6 }, trabajador));
    return res;
  }

  // ---------- Música ----------
  function musicaIncluida(ac, destino, total) {
    const maestro = ac.createGain();
    const t0 = ac.currentTime + 0.1;
    maestro.gain.setValueAtTime(0, t0);
    maestro.gain.linearRampToValueAtTime(1.3, t0 + 2.5);
    maestro.gain.setValueAtTime(1.3, Math.max(t0 + 2.6, t0 + total - 4));
    maestro.gain.linearRampToValueAtTime(0, t0 + total);
    // Reverberación sencilla
    const rev = ac.createConvolver();
    const largo = ac.sampleRate * 3.2, ir = ac.createBuffer(2, largo, ac.sampleRate);
    for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < largo; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / largo, 2.6); }
    rev.buffer = ir;
    const seco = ac.createGain(); seco.gain.value = 0.7;
    const humedo = ac.createGain(); humedo.gain.value = 0.45;
    maestro.connect(seco); maestro.connect(rev); rev.connect(humedo);
    seco.connect(destino); humedo.connect(destino);

    const hz = (m) => 440 * Math.pow(2, (m - 69) / 12);
    // Progresión emotiva: C – G – Am – F (cada acorde 4 tiempos a 66 bpm)
    const acordes = [[48, 60, 64, 67], [43, 59, 62, 67], [45, 60, 64, 69], [41, 60, 65, 69]];
    const tiempo = 60 / 66, dur = tiempo * 4;
    const patron = [1, 2, 3, 2, 1, 2, 3, 2];
    for (let k = 0, t = t0; t < t0 + total; k++, t += dur) {
      const ac4 = acordes[k % 4];
      // Colchón (pad)
      ac4.forEach((m, j) => {
        const o = ac.createOscillator(), g = ac.createGain(), f = ac.createBiquadFilter();
        o.type = j === 0 ? "sine" : "triangle"; o.frequency.value = hz(m); o.detune.value = (j % 2 ? 4 : -4);
        f.type = "lowpass"; f.frequency.value = 1200;
        g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(j === 0 ? 0.08 : 0.035, t + 1.2);
        g.gain.setValueAtTime(j === 0 ? 0.08 : 0.035, t + dur - 0.4); g.gain.linearRampToValueAtTime(0, t + dur + 0.6);
        o.connect(f); f.connect(g); g.connect(maestro); o.start(t); o.stop(t + dur + 0.7);
      });
      // Arpegio tipo piano (corcheas)
      patron.forEach((idx, n) => {
        const tn = t + n * (tiempo / 2);
        if (tn > t0 + total) return;
        const m = ac4[idx] + 12;
        [["sine", 1, 0.11], ["triangle", 2, 0.025]].forEach(([tipo, mult, vol]) => {
          const o = ac.createOscillator(), g = ac.createGain();
          o.type = tipo; o.frequency.value = hz(m) * mult;
          g.gain.setValueAtTime(0, tn); g.gain.linearRampToValueAtTime(vol, tn + 0.012); g.gain.exponentialRampToValueAtTime(0.0008, tn + 1.8);
          o.connect(g); g.connect(maestro); o.start(tn); o.stop(tn + 1.9);
        });
      });
    }
  }
  async function musicaPropia(ac, destino, total, archivo) {
    const buf = await ac.decodeAudioData(await archivo.arrayBuffer());
    const src = ac.createBufferSource(); src.buffer = buf; src.loop = buf.duration < total;
    const g = ac.createGain(); const t0 = ac.currentTime + 0.1;
    g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(1, t0 + 1.5);
    g.gain.setValueAtTime(1, Math.max(t0 + 1.6, t0 + total - 4)); g.gain.linearRampToValueAtTime(0, t0 + total);
    src.connect(g); g.connect(destino); src.start(t0); src.stop(t0 + total + 0.2);
  }

  // ---------- Dibujo ----------
  const ctxOf = (c) => c.getContext("2d");
  function azar(semilla) { let s = semilla >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296); }
  const facil = (x) => x * x * (3 - 2 * x);
  const lim = (x) => Math.max(0, Math.min(1, x));

  function fondoAzul(c, t) {
    const g = c.createRadialGradient(W / 2, H * 0.3, 50, W / 2, H / 2, W * 0.8);
    g.addColorStop(0, "#1d4f86"); g.addColorStop(0.5, "#123d6b"); g.addColorStop(1, "#08162b");
    c.fillStyle = g; c.fillRect(0, 0, W, H);
    // Partículas doradas que suben
    const r = azar(7);
    for (let i = 0; i < 70; i++) {
      const x = r() * W, vel = 12 + r() * 30, tam = 1 + r() * 2.6, fase = r() * H;
      const y = H - ((fase + t * vel) % (H + 40)) + 20;
      c.globalAlpha = 0.25 + 0.5 * Math.abs(Math.sin(t * (0.6 + r()) + i));
      c.fillStyle = i % 3 ? "#e3b23c" : "#f6dc8a";
      c.beginPath(); c.arc(x + Math.sin(t * 0.5 + i) * 10, y, tam, 0, Math.PI * 2); c.fill();
    }
    c.globalAlpha = 1;
  }
  function textoCentrado(c, texto, y, tam, color, peso = "800", alpha = 1, fuente = "Segoe UI, Roboto, Arial, sans-serif") {
    c.save(); c.globalAlpha = alpha; c.fillStyle = color; c.textAlign = "center"; c.textBaseline = "middle";
    c.font = `${peso} ${tam}px ${fuente}`; c.shadowColor = "rgba(0,0,0,0.45)"; c.shadowBlur = 18;
    texto.split("\n").forEach((l, k, arr) => c.fillText(l, W / 2, y + (k - (arr.length - 1) / 2) * tam * 1.25));
    c.restore();
  }
  function dibujarIntro(c, lt, o, escudo) {
    fondoAzul(c, lt);
    const a1 = facil(lim(lt / 1.4)), a2 = facil(lim((lt - 1) / 1.2)), a3 = facil(lim((lt - 1.8) / 1.2));
    if (escudo) {
      const s = 150 * (0.85 + 0.15 * a1);
      c.save(); c.globalAlpha = a1;
      c.beginPath(); c.arc(W / 2, 190, s * 0.62, 0, Math.PI * 2); c.fillStyle = "#fff"; c.fill();
      c.lineWidth = 5; c.strokeStyle = "#e3b23c"; c.stroke(); c.clip();
      const r = escudo.width / escudo.height, h = s * 1.05, w = h * r;
      c.drawImage(escudo, W / 2 - w / 2, 190 - h / 2, w, h); c.restore();
    }
    textoCentrado(c, o.titulo, 365, 92, "#ffffff", "800", a2);
    textoCentrado(c, o.subtitulo, 455, 38, "#f6dc8a", "600", a3);
    c.save(); c.globalAlpha = a3; c.strokeStyle = "#e3b23c"; c.lineWidth = 2;
    c.beginPath(); c.moveTo(W / 2 - 160 * a3, 505); c.lineTo(W / 2 + 160 * a3, 505); c.stroke(); c.restore();
    textoCentrado(c, "Institución Educativa Rural Santiago de la Selva", 545, 24, "#ffffff", "500", a3 * 0.85);
  }
  function dibujarFoto(c, lt, dur, img, info, indice, conAutor) {
    c.fillStyle = "#000"; c.fillRect(0, 0, W, H);
    if (!img) return;
    const p = lt / dur;
    // Fondo: la misma foto ampliada y desenfocada
    const cov = Math.max(W / img.width, H / img.height) * 1.1;
    c.save(); c.filter = "blur(28px) brightness(0.45)";
    c.drawImage(img, (W - img.width * cov) / 2, (H - img.height * cov) / 2, img.width * cov, img.height * cov);
    c.restore(); c.filter = "none";
    // Foto principal con zoom suave (efecto Ken Burns)
    const cont = Math.min((W * 0.92) / img.width, (H * 0.88) / img.height);
    const zoom = indice % 2 ? 1.1 - 0.1 * p : 1 + 0.1 * p;
    const w = img.width * cont * zoom, h = img.height * cont * zoom;
    const dx = (indice % 3 - 1) * 18 * (p - 0.5);
    c.save(); c.shadowColor = "rgba(0,0,0,0.55)"; c.shadowBlur = 40;
    c.drawImage(img, (W - w) / 2 + dx, (H - h) / 2, w, h); c.restore();
    // Viñeta
    const v = c.createRadialGradient(W / 2, H / 2, H * 0.45, W / 2, H / 2, W * 0.75);
    v.addColorStop(0, "rgba(0,0,0,0)"); v.addColorStop(1, "rgba(0,0,0,0.45)");
    c.fillStyle = v; c.fillRect(0, 0, W, H);
    if (conAutor) {
      const a = facil(lim((lt - 0.6) / 0.8)) * (1 - facil(lim((lt - dur + 0.8) / 0.6)));
      const txt = `📸 ${info.autor}${info.descripcion ? "  ·  " + info.descripcion : ""}`;
      c.save(); c.globalAlpha = a; c.font = "600 24px Segoe UI, Roboto, Arial, sans-serif";
      const tw = Math.min(c.measureText(txt).width, W - 120);
      c.fillStyle = "rgba(8, 22, 43, 0.72)"; c.beginPath(); c.roundRect(40, H - 86, tw + 40, 50, 25); c.fill();
      c.fillStyle = "#fff"; c.textBaseline = "middle"; c.fillText(txt, 60, H - 61, W - 120); c.restore();
    }
  }
  function dibujarFrase(c, lt, dur, frase) {
    fondoAzul(c, lt + 20);
    const a = facil(lim((lt - 0.3) / 1)) * (1 - facil(lim((lt - dur + 0.6) / 0.6)));
    textoCentrado(c, "“", 250, 120, "#e3b23c", "700", a * 0.8, "Georgia, serif");
    textoCentrado(c, frase, 380, 52, "#ffffff", "500", a, "Georgia, 'Times New Roman', serif");
  }
  function dibujarCreditos(c, lt, dur, o, autores, escudo) {
    fondoAzul(c, lt + 40);
    const a = facil(lim(lt / 1.2));
    textoCentrado(c, o.final, 150, 62, "#e3b23c", "800", a);
    textoCentrado(c, "Fotos compartidas por", 250, 28, "#f6dc8a", "600", facil(lim((lt - 1) / 1)));
    c.save(); c.globalAlpha = facil(lim((lt - 1.4) / 1.2)); c.fillStyle = "#fff"; c.textAlign = "center";
    let tam = 30; c.font = `500 ${tam}px Segoe UI, Roboto, Arial, sans-serif`;
    // Repartir los nombres en líneas
    const palabras = autores.slice(); const lineas = []; let actual = "";
    palabras.forEach((nm) => { const prueba = actual ? actual + "   ·   " + nm : nm; if (c.measureText(prueba).width > W - 200 && actual) { lineas.push(actual); actual = nm; } else actual = prueba; });
    if (actual) lineas.push(actual);
    if (lineas.length > 6) { tam = 22; c.font = `500 ${tam}px Segoe UI, Roboto, Arial, sans-serif`; }
    lineas.slice(0, 9).forEach((l, k) => c.fillText(l, W / 2, 310 + k * tam * 1.5));
    c.restore();
    if (escudo) {
      c.save(); c.globalAlpha = facil(lim((lt - 2) / 1));
      const h = 90, w = h * (escudo.width / escudo.height); c.drawImage(escudo, W / 2 - w / 2, H - 150, w, h); c.restore();
    }
    textoCentrado(c, "IERSS · Grados 2026", H - 40, 22, "#ffffff", "500", facil(lim((lt - 2) / 1)) * 0.8);
    // Fundido a negro final
    const n = facil(lim((lt - dur + 1.6) / 1.5));
    if (n > 0) { c.fillStyle = `rgba(0,0,0,${n})`; c.fillRect(0, 0, W, H); }
  }

  // ---------- Generación ----------
  function elegirFormato() {
    const op = ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4;codecs=avc1.4D401F,mp4a.40.2", "video/mp4;codecs=avc1,mp4a.40.2", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm", "video/mp4"];
    return op.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || "";
  }

  $("vGenerar").onclick = async () => {
    if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream) {
      alert("Este navegador no puede crear videos. Usa Google Chrome o Microsoft Edge en un computador.");
      return;
    }
    const musica = document.querySelector("input[name=vMusica]:checked").value;
    const archivoMusica = $("vArchivoMusica").files[0];
    if (musica === "propia" && !archivoMusica) { alert("Elige el archivo de tu canción o cambia la opción de música."); return; }
    cancelado = false;
    $("vOpciones").hidden = true; $("vListo").hidden = true; $("vProceso").hidden = false;
    const estado = (t, p) => { $("vEstado").textContent = t; if (p != null) $("vBarra").style.width = Math.round(p * 100) + "%"; };
    let ac = null, grabador = null, intervalo = null;
    try {
      estado("Preparando las fotos…", 0);
      fotosVideo = await traerFotos();
      if (!fotosVideo.length) throw new Error("No hay fotos en la galería.");
      const imgs = await cargarTodas(fotosVideo, (h, n) => estado(`Cargando fotos ${h} de ${n}…`, (h / n) * 0.15));
      if (cancelado) throw new Error("cancelado");
      const validas = fotosVideo.map((f, k) => ({ f, img: imgs[k] })).filter((x) => x.img);
      if (!validas.length) throw new Error("No se pudieron cargar las fotos.");
      const escudo = await cargarImagen("../img/escudo.png");
      const o = {
        titulo: $("vTitulo").value.trim() || "Grados 2026",
        subtitulo: $("vSubtitulo").value.trim() || "Promoción Once",
        final: $("vFinal").value.trim() || "¡Felicitaciones, Promoción 2026!",
      };
      const conAutor = $("vAutores").checked;
      const autores = [...new Set(validas.map((x) => x.f.autor.trim()))];
      const { partes, total } = plan(validas.length, +$("vSeg").value);

      const lienzo = $("vLienzo"); lienzo.width = W; lienzo.height = H;
      const c = ctxOf(lienzo);
      ac = new (window.AudioContext || window.webkitAudioContext)();
      await ac.resume();
      const destino = ac.createMediaStreamDestination();
      if (musica === "incluida") musicaIncluida(ac, destino, total);
      else if (musica === "propia") await musicaPropia(ac, destino, total, archivoMusica);

      const stream = lienzo.captureStream(FPS);
      if (musica !== "ninguna") destino.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
      const tipo = elegirFormato();
      grabador = new MediaRecorder(stream, { mimeType: tipo || undefined, videoBitsPerSecond: 6_000_000, audioBitsPerSecond: 160_000 });
      const trozos = [];
      grabador.ondataavailable = (e) => e.data.size && trozos.push(e.data);
      const terminado = new Promise((ok) => (grabador.onstop = ok));

      const dibujar = (t) => {
        let k = partes.findIndex((p) => t < p.ini + p.dur); if (k < 0) k = partes.length - 1;
        const pinta = (idx, lt) => {
          const p = partes[idx];
          if (p.tipo === "intro") dibujarIntro(c, lt, o, escudo);
          else if (p.tipo === "foto") dibujarFoto(c, lt, p.dur, validas[p.i].img, validas[p.i].f, p.i, conAutor);
          else if (p.tipo === "frase") dibujarFrase(c, lt, p.dur, p.frase);
          else dibujarCreditos(c, lt, p.dur, o, autores, escudo);
        };
        const lt = t - partes[k].ini;
        if (k > 0 && lt < FUNDIDO) {
          pinta(k - 1, partes[k - 1].dur + lt);
          c.save(); c.globalAlpha = facil(lt / FUNDIDO); pinta(k, lt); c.restore();
        } else pinta(k, lt);
        // Escudo fijo arriba a la derecha durante fotos y frases (en intro y créditos ya aparece grande)
        const tipo = partes[k].tipo;
        if (escudo && (tipo === "foto" || tipo === "frase")) {
          const h = 92, w = h * (escudo.width / escudo.height);
          const prev = partes[k - 1], entrando = prev && (prev.tipo === "intro") && lt < FUNDIDO;
          const sig = partes[k + 1], saliendo = sig && sig.tipo === "creditos" && lt > partes[k].dur - FUNDIDO;
          c.save();
          c.globalAlpha = 0.92 * (entrando ? facil(lt / FUNDIDO) : 1) * (saliendo ? 1 - facil((lt - partes[k].dur + FUNDIDO) / FUNDIDO) : 1);
          c.shadowColor = "rgba(0,0,0,0.6)"; c.shadowBlur = 14;
          c.drawImage(escudo, W - w - 28, 24, w, h);
          c.restore();
        }
      };

      dibujar(0);
      const inicio = ac.currentTime + 0.1;
      grabador.start(1000);
      await new Promise((ok) => {
        intervalo = setInterval(() => {
          const t = ac.currentTime - inicio;
          if (cancelado || t >= total) { clearInterval(intervalo); ok(); return; }
          dibujar(Math.max(0, t));
          estado(`Creando el video… ${mmss(t)} de ${mmss(total)}`, 0.15 + 0.85 * (t / total));
        }, 1000 / FPS);
      });
      grabador.stop();
      await terminado;
      if (cancelado) throw new Error("cancelado");
      const blob = new Blob(trozos, { type: (tipo || "video/webm").split(";")[0] });
      const ext = blob.type.includes("mp4") ? "mp4" : "webm";
      if (urlVideo) URL.revokeObjectURL(urlVideo);
      urlVideo = URL.createObjectURL(blob);
      $("vResultado").src = urlVideo;
      const a = $("vDescargar"); a.href = urlVideo; a.download = `Grados-2026-Promocion-Once.${ext}`;
      const mb = (blob.size / 1048576).toFixed(1);
      $("vFormato").textContent = tipo.includes("avc1")
        ? `Video MP4 · ${mb} MB. Se puede compartir por WhatsApp, Facebook o proyectar.`
        : `Video ${ext.toUpperCase()} · ${mb} MB. Se ve en el computador y en YouTube; si WhatsApp no lo acepta, créalo desde Google Chrome actualizado.`;
      $("vProceso").hidden = true; $("vListo").hidden = false; $("vOpciones").hidden = false;
    } catch (e) {
      if (grabador && grabador.state !== "inactive") grabador.stop();
      clearInterval(intervalo);
      $("vProceso").hidden = true; $("vOpciones").hidden = false;
      if (e.message !== "cancelado") alert("No se pudo crear el video: " + e.message);
    } finally {
      if (ac) ac.close().catch(() => {});
    }
  };
  $("vCancelar").onclick = () => { cancelado = true; };
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && !$("vProceso").hidden) $("vAvisoPestana").hidden = false;
  });

  mostrarEstado();
})();
