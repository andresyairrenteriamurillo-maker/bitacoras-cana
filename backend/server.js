// Portal de bitácoras — Proyecto productivo Cultivo de Caña
// Backend: Express + PostgreSQL (Neon) + Cloudinary
const express = require("express");
const cors = require("cors");
const multer = require("multer");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const { Pool } = require("pg");
const cloudinary = require("cloudinary").v2;
const ESTUDIANTES = require("./estudiantes");

// ---------- Configuración ----------
const REQUERIDAS = [
  "DATABASE_URL",
  "JWT_SECRET",
  "CLOUDINARY_CLOUD_NAME",
  "CLOUDINARY_API_KEY",
  "CLOUDINARY_API_SECRET",
  "DOCENTE_USUARIO",
  "DOCENTE_CLAVE",
];
const faltan = REQUERIDAS.filter((k) => !process.env[k]);
if (faltan.length) {
  console.error("Faltan variables de entorno: " + faltan.join(", "));
  process.exit(1);
}

const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET;
const TAM_MAX_MB = 10; // límite del plan gratis de Cloudinary
const CARPETA = "bitacoras-cana";

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true,
});

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === "false" ? false : { rejectUnauthorized: false },
});

const EXT_DOCS = ["pdf", "doc", "docx", "odt", "rtf", "txt", "xls", "xlsx", "ods", "ppt", "pptx", "odp"];
const EXT_FOTOS = ["jpg", "jpeg", "png", "gif", "webp", "heic", "heif", "bmp"];
const FORMATOS_WEB = ["jpg", "jpeg", "png", "gif", "webp"];
const EXT_VIDEOS = ["mp4", "mov", "m4v", "webm", "3gp", "avi", "mkv"];
const VIDEO_MAX_MB = 100; // límite por video del plan gratis de Cloudinary
// Versión liviana para ver en la web y miniatura; Cloudinary las prepara apenas se sube el video
const VIDEO_WEB = [{ width: 1280, crop: "limit", quality: "auto", video_codec: "h264", format: "mp4" }];
const VIDEO_POSTER = [{ width: 640, crop: "limit", start_offset: 1, format: "jpg" }];

// ---------- App ----------
const app = express();
app.set("trust proxy", 1);
const origenes = (process.env.FRONTEND_ORIGIN || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
app.use(cors({ origin: origenes.length ? origenes : "*" }));
app.use(express.json({ limit: "100kb" }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: TAM_MAX_MB * 1024 * 1024, files: 1 },
});

// ---------- Utilidades ----------
const firmar = (datos) => jwt.sign(datos, JWT_SECRET, { expiresIn: "8h" });

function auth(roles) {
  return (req, res, next) => {
    const h = req.headers.authorization || "";
    const token = h.startsWith("Bearer ") ? h.slice(7) : null;
    if (!token) return res.status(401).json({ mensaje: "Debes iniciar sesión." });
    try {
      req.user = jwt.verify(token, JWT_SECRET);
    } catch {
      return res.status(401).json({ mensaje: "Tu sesión venció. Entra de nuevo." });
    }
    if (roles && !roles.includes(req.user.rol)) {
      return res.status(403).json({ mensaje: "No tienes permiso para esto." });
    }
    next();
  };
}

// Límite de intentos fallidos de ingreso por IP (10 en 15 minutos)
const intentos = new Map();
function bloqueado(ip) {
  const r = intentos.get(ip);
  return r && r.bloqueadoHasta > Date.now();
}
function registrarFallo(ip) {
  const ahora = Date.now();
  let r = intentos.get(ip);
  if (!r || r.desde < ahora - 15 * 60e3) r = { n: 0, desde: ahora, bloqueadoHasta: 0 };
  r.n++;
  if (r.n >= 10) r.bloqueadoHasta = ahora + 15 * 60e3;
  intentos.set(ip, r);
}

function iguales(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

const soloDigitos = (v) => String(v || "").replace(/\D/g, "");

function urlFirmada(a, extra = {}) {
  const opciones = {
    resource_type: a.resource_type,
    type: "authenticated",
    sign_url: true,
    secure: true,
    ...extra,
  };
  if (a.resource_type === "image" && !opciones.format) {
    opciones.format = FORMATOS_WEB.includes(a.formato) ? a.formato : "jpg";
  }
  return cloudinary.url(a.public_id, opciones);
}

function aJSON(a) {
  const o = {
    id: a.id,
    tipo: a.tipo,
    nombre: a.nombre,
    formato: a.formato,
    bytes: a.bytes,
    creado: a.creado,
    url: urlFirmada(a),
  };
  if (a.resource_type === "image") {
    o.miniatura = urlFirmada(a, {
      format: "jpg",
      transformation: [{ width: 480, height: 360, crop: "fill", gravity: "auto", quality: "auto" }],
    });
  }
  return o;
}

async function archivosDe(documento) {
  const { rows } = await pool.query(
    "SELECT * FROM archivos WHERE documento = $1 ORDER BY creado DESC",
    [documento]
  );
  const ids = rows.map((r) => r.id);
  const porArchivo = {};
  if (ids.length) {
    const c = await pool.query(
      "SELECT id, archivo_id, texto, creado FROM comentarios WHERE archivo_id = ANY($1) ORDER BY creado",
      [ids]
    );
    for (const k of c.rows) (porArchivo[k.archivo_id] ||= []).push({ id: k.id, texto: k.texto, creado: k.creado });
  }
  const conComentarios = (r) => ({ ...aJSON(r), comentarios: porArchivo[r.id] || [] });
  return {
    bitacoras: rows.filter((r) => r.tipo === "bitacora").map(conComentarios),
    fotos: rows.filter((r) => r.tipo === "foto").map(conComentarios),
  };
}

function nombreSeguro(nombre) {
  return (
    nombre
      .replace(/\.[^.]+$/, "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-zA-Z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 60) || "archivo"
  );
}
const extDe = (nombre) => (nombre.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase() || "";
const nombreUtf8 = (f) => Buffer.from(f.originalname, "latin1").toString("utf8");

function subirACloudinary(buffer, opciones) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(opciones, (err, r) => (err ? reject(err) : resolve(r)));
    stream.end(buffer);
  });
}

const envolver = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ---------- Rutas ----------
app.get("/", (req, res) => res.json({ ok: true, servicio: "Bitácoras Cultivo de Caña" }));

app.post(
  "/api/login/estudiante",
  envolver(async (req, res) => {
    if (bloqueado(req.ip)) {
      return res.status(429).json({ mensaje: "Demasiados intentos. Espera 15 minutos." });
    }
    const documento = soloDigitos(req.body.documento);
    if (!documento) return res.status(400).json({ mensaje: "Escribe tu número de documento." });
    const { rows } = await pool.query("SELECT documento, nombre FROM estudiantes WHERE documento = $1", [documento]);
    if (!rows.length) {
      registrarFallo(req.ip);
      return res.status(401).json({ mensaje: "Ese documento no está registrado. Pregúntale a tu docente." });
    }
    const e = rows[0];
    res.json({
      token: firmar({ rol: "estudiante", documento: e.documento }),
      rol: "estudiante",
      documento: e.documento,
      nombre: e.nombre,
    });
  })
);

app.post("/api/login/docente", (req, res) => {
  if (bloqueado(req.ip)) {
    return res.status(429).json({ mensaje: "Demasiados intentos. Espera 15 minutos." });
  }
  const { usuario, clave } = req.body || {};
  const ok =
    iguales(String(usuario || "").trim().toLowerCase(), process.env.DOCENTE_USUARIO.trim().toLowerCase()) &&
    iguales(clave || "", process.env.DOCENTE_CLAVE);
  if (!ok) {
    registrarFallo(req.ip);
    return res.status(401).json({ mensaje: "Usuario o clave incorrectos." });
  }
  res.json({
    token: firmar({ rol: "docente" }),
    rol: "docente",
    nombre: process.env.DOCENTE_NOMBRE || "Docente",
  });
});

// Archivos: el estudiante solo ve los suyos; la docente indica ?documento=
app.get(
  "/api/archivos",
  auth(["estudiante", "docente"]),
  envolver(async (req, res) => {
    const documento = req.user.rol === "estudiante" ? req.user.documento : soloDigitos(req.query.documento);
    if (!documento) return res.status(400).json({ mensaje: "Falta el documento del estudiante." });
    res.json(await archivosDe(documento));
  })
);

app.post(
  "/api/archivos",
  auth(["estudiante"]),
  upload.single("archivo"),
  envolver(async (req, res) => {
    const tipo = req.body.tipo;
    if (!["bitacora", "foto"].includes(tipo)) return res.status(400).json({ mensaje: "Tipo de archivo no válido." });
    if (!req.file) return res.status(400).json({ mensaje: "No llegó ningún archivo." });

    // multer entrega el nombre en latin1; lo pasamos a UTF-8 para conservar tildes y ñ
    const nombre = nombreUtf8(req.file);
    const ext = extDe(nombre);
    const permitidas = tipo === "foto" ? EXT_FOTOS : EXT_DOCS;
    if (!permitidas.includes(ext)) {
      return res.status(400).json({
        mensaje:
          tipo === "foto"
            ? "Solo se aceptan imágenes (JPG, PNG, WEBP, HEIC)."
            : "Solo se aceptan documentos (PDF, Word, Excel, PowerPoint o texto).",
      });
    }

    const base = nombreSeguro(nombre);
    const sufijo = crypto.randomBytes(4).toString("hex");
    const esFoto = tipo === "foto";
    const documento = req.user.documento;

    const r = await subirACloudinary(req.file.buffer, {
      folder: `${CARPETA}/${documento}/${tipo}`,
      public_id: esFoto ? `${base}_${sufijo}` : `${base}_${sufijo}.${ext}`,
      resource_type: esFoto ? "image" : "raw",
      type: "authenticated",
      overwrite: false,
    });

    const { rows } = await pool.query(
      `INSERT INTO archivos (documento, tipo, nombre, public_id, resource_type, formato, bytes)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [documento, tipo, nombre, r.public_id, r.resource_type, (r.format || ext).toLowerCase(), r.bytes || req.file.size]
    );
    res.json({ ok: true, archivo: aJSON(rows[0]) });
  })
);

app.delete(
  "/api/archivos/:id",
  auth(["estudiante", "docente"]),
  envolver(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!id) return res.status(400).json({ mensaje: "Archivo no válido." });
    const { rows } = await pool.query("SELECT * FROM archivos WHERE id = $1", [id]);
    const a = rows[0];
    if (!a || (req.user.rol === "estudiante" && a.documento !== req.user.documento)) {
      return res.status(404).json({ mensaje: "Ese archivo no existe." });
    }
    try {
      await cloudinary.uploader.destroy(a.public_id, {
        resource_type: a.resource_type,
        type: "authenticated",
        invalidate: true,
      });
    } catch (e) {
      console.error("No se pudo borrar en Cloudinary:", a.public_id, e.message);
    }
    await pool.query("DELETE FROM archivos WHERE id = $1", [id]);
    res.json({ ok: true });
  })
);

// Estudiantes (solo docente)
app.get(
  "/api/estudiantes",
  auth(["docente"]),
  envolver(async (req, res) => {
    const { rows } = await pool.query(`
      SELECT e.documento, e.nombre,
        COUNT(a.id) FILTER (WHERE a.tipo = 'bitacora')::int AS bitacoras,
        COUNT(a.id) FILTER (WHERE a.tipo = 'foto')::int AS fotos,
        MAX(a.creado) AS ultimo
      FROM estudiantes e LEFT JOIN archivos a ON a.documento = e.documento
      GROUP BY e.documento, e.nombre
      ORDER BY e.nombre`);
    res.json({ estudiantes: rows });
  })
);

app.post(
  "/api/estudiantes",
  auth(["docente"]),
  envolver(async (req, res) => {
    const documento = soloDigitos(req.body.documento);
    const nombre = String(req.body.nombre || "").trim().replace(/\s+/g, " ").toUpperCase();
    if (documento.length < 5 || nombre.length < 3) {
      return res.status(400).json({ mensaje: "Escribe un documento y un nombre válidos." });
    }
    const r = await pool.query(
      "INSERT INTO estudiantes (documento, nombre) VALUES ($1,$2) ON CONFLICT (documento) DO NOTHING RETURNING *",
      [documento, nombre]
    );
    if (!r.rows.length) return res.status(409).json({ mensaje: "Ya existe un estudiante con ese documento." });
    res.json({ ok: true, estudiante: r.rows[0] });
  })
);

// ---------- Comentarios de la docente ----------
app.post(
  "/api/archivos/:id/comentarios",
  auth(["docente"]),
  envolver(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const texto = String(req.body.texto || "").trim().slice(0, 2000);
    if (!id || !texto) return res.status(400).json({ mensaje: "Escribe el comentario." });
    const existe = await pool.query("SELECT 1 FROM archivos WHERE id = $1", [id]);
    if (!existe.rows.length) return res.status(404).json({ mensaje: "Ese archivo no existe." });
    const { rows } = await pool.query(
      "INSERT INTO comentarios (archivo_id, texto) VALUES ($1,$2) RETURNING id, texto, creado",
      [id, texto]
    );
    res.json({ ok: true, comentario: rows[0] });
  })
);

app.delete(
  "/api/comentarios/:id",
  auth(["docente"]),
  envolver(async (req, res) => {
    await pool.query("DELETE FROM comentarios WHERE id = $1", [parseInt(req.params.id, 10) || 0]);
    res.json({ ok: true });
  })
);

// ---------- Galería pública de grados (graduación) ----------
// Cualquiera ve y sube fotos indicando su nombre. Solo la docente puede borrar.
const CARPETA_GALERIA = "galeria-grados-2026";
const subidasPorIp = new Map();
function limiteSubidas(req, res, next) {
  const ahora = Date.now();
  let r = subidasPorIp.get(req.ip);
  if (!r || r.desde < ahora - 60 * 60e3) r = { n: 0, desde: ahora };
  r.n++;
  subidasPorIp.set(req.ip, r);
  if (r.n > 60) return res.status(429).json({ mensaje: "Subiste muchas fotos seguidas. Espera un rato e intenta de nuevo." });
  next();
}
const urlVideo = (r, [{ format, ...t }]) =>
  cloudinary.url(r.public_id, { resource_type: "video", type: "authenticated", sign_url: true, secure: true, format, transformation: [t] });
const fotoGaleria = (r) => {
  if (r.tipo === "video") {
    return {
      id: r.id,
      tipo: "video",
      nombre: r.nombre,
      bytes: r.bytes,
      duracion: r.duracion,
      creado: r.creado,
      autor: r.autor,
      descripcion: r.descripcion || "",
      url: urlVideo(r, VIDEO_WEB),
      vista: urlVideo(r, VIDEO_POSTER),
    };
  }
  const a = { ...r, tipo: "foto", resource_type: "image" };
  return {
    ...aJSON(a),
    vista: urlFirmada(a, { format: "jpg", transformation: [{ width: 640, crop: "limit", quality: "auto" }] }),
    autor: r.autor,
    descripcion: r.descripcion || "",
  };
};

app.get(
  "/api/galeria",
  envolver(async (req, res) => {
    const { rows } = await pool.query("SELECT * FROM galeria_fotos ORDER BY creado DESC LIMIT 1000");
    res.json({ fotos: rows.map(fotoGaleria) });
  })
);

app.post(
  "/api/galeria",
  limiteSubidas,
  upload.single("archivo"),
  envolver(async (req, res) => {
    const autor = String(req.body.autor || "").trim().replace(/\s+/g, " ").slice(0, 60);
    if (autor.length < 2) return res.status(400).json({ mensaje: "Escribe tu nombre para saber quién sube la foto." });
    if (!req.file) return res.status(400).json({ mensaje: "No llegó ninguna foto." });
    const nombre = nombreUtf8(req.file);
    if (!EXT_FOTOS.includes(extDe(nombre))) {
      return res.status(400).json({ mensaje: "Solo se aceptan imágenes (JPG, PNG, WEBP, HEIC)." });
    }
    const r = await subirACloudinary(req.file.buffer, {
      folder: CARPETA_GALERIA,
      public_id: `${nombreSeguro(nombre)}_${crypto.randomBytes(4).toString("hex")}`,
      resource_type: "image",
      type: "authenticated",
      overwrite: false,
    });
    const descripcion = String(req.body.descripcion || "").trim().slice(0, 300);
    await pool.query(
      "INSERT INTO galeria_fotos (autor, descripcion, nombre, public_id, formato, bytes) VALUES ($1,$2,$3,$4,$5,$6)",
      [autor, descripcion, nombre, r.public_id, (r.format || extDe(nombre)).toLowerCase(), r.bytes || req.file.size]
    );
    res.json({ ok: true });
  })
);

// Videos: el navegador los sube directo a Cloudinary (pesan mucho para pasar por Render).
// 1) Pedimos permiso firmado, 2) el navegador sube, 3) registramos el video en la galería.
const autorValido = (v) => String(v || "").trim().replace(/\s+/g, " ").slice(0, 60);

app.post(
  "/api/galeria/video/firma",
  limiteSubidas,
  (req, res) => {
    const autor = autorValido(req.body.autor);
    if (autor.length < 2) return res.status(400).json({ mensaje: "Escribe tu nombre para saber quién sube el video." });
    const nombre = String(req.body.nombre || "video").slice(0, 200);
    if (!EXT_VIDEOS.includes(extDe(nombre))) {
      return res.status(400).json({ mensaje: "Solo se aceptan videos (MP4, MOV, WEBM, 3GP)." });
    }
    const bytes = Number(req.body.bytes) || 0;
    if (bytes > VIDEO_MAX_MB * 1048576) return res.status(413).json({ mensaje: `El video pesa más de ${VIDEO_MAX_MB} MB.` });
    const base = `${nombreSeguro(nombre)}_${crypto.randomBytes(5).toString("hex")}`;
    const campos = {
      timestamp: Math.floor(Date.now() / 1000),
      folder: CARPETA_GALERIA,
      public_id: base,
      type: "authenticated",
      overwrite: "false",
      eager: cloudinary.utils.build_eager([...VIDEO_WEB, ...VIDEO_POSTER]),
      eager_async: "true",
    };
    campos.signature = cloudinary.utils.api_sign_request(campos, process.env.CLOUDINARY_API_SECRET);
    campos.api_key = process.env.CLOUDINARY_API_KEY;
    res.json({
      url: `https://api.cloudinary.com/v1_1/${process.env.CLOUDINARY_CLOUD_NAME}/video/upload`,
      campos,
      ticket: jwt.sign({ base, autor, nombre }, JWT_SECRET, { expiresIn: "3h" }),
    });
  }
);

app.post(
  "/api/galeria/video",
  envolver(async (req, res) => {
    let t;
    try {
      t = jwt.verify(String(req.body.ticket || ""), JWT_SECRET);
    } catch {
      return res.status(400).json({ mensaje: "El permiso de subida venció. Sube el video de nuevo." });
    }
    const publicId = String(req.body.public_id || "");
    if (!t.base || (publicId !== t.base && !publicId.endsWith("/" + t.base))) {
      return res.status(400).json({ mensaje: "El video no coincide con el permiso de subida." });
    }
    let info;
    try {
      info = await cloudinary.api.resource(publicId, { resource_type: "video", type: "authenticated" });
    } catch {
      return res.status(404).json({ mensaje: "No encontramos el video subido. Intenta de nuevo." });
    }
    const ya = await pool.query("SELECT 1 FROM galeria_fotos WHERE public_id = $1", [publicId]);
    if (ya.rows.length) return res.json({ ok: true });
    const descripcion = String(req.body.descripcion || "").trim().slice(0, 300);
    await pool.query(
      "INSERT INTO galeria_fotos (autor, descripcion, nombre, public_id, formato, bytes, tipo, duracion) VALUES ($1,$2,$3,$4,$5,$6,'video',$7)",
      [t.autor, descripcion, t.nombre, publicId, (info.format || extDe(t.nombre)).toLowerCase(), info.bytes || null, info.duration || null]
    );
    res.json({ ok: true });
  })
);

app.delete(
  "/api/galeria/:id",
  auth(["docente"]),
  envolver(async (req, res) => {
    const id = parseInt(req.params.id, 10) || 0;
    const { rows } = await pool.query("SELECT * FROM galeria_fotos WHERE id = $1", [id]);
    if (!rows.length) return res.status(404).json({ mensaje: "Esa foto no existe." });
    try {
      const resource_type = rows[0].tipo === "video" ? "video" : "image";
      await cloudinary.uploader.destroy(rows[0].public_id, { resource_type, type: "authenticated", invalidate: true });
    } catch (e) {
      console.error("No se pudo borrar en Cloudinary:", rows[0].public_id, e.message);
    }
    await pool.query("DELETE FROM galeria_fotos WHERE id = $1", [id]);
    res.json({ ok: true });
  })
);

// ---------- Video de recuerdo (solo con código) ----------
// El código vive en la variable de entorno VIDEO_CODIGO (no en el repositorio, que es público).
app.post("/api/video/acceso", (req, res) => {
  if (!process.env.VIDEO_CODIGO) return res.status(503).json({ mensaje: "El acceso al video todavía no está configurado." });
  if (bloqueado(req.ip)) return res.status(429).json({ mensaje: "Demasiados intentos. Espera 15 minutos." });
  const codigo = String((req.body || {}).codigo || "");
  if (!iguales(codigo.trim(), process.env.VIDEO_CODIGO.trim())) {
    registrarFallo(req.ip);
    return res.status(401).json({ mensaje: "Código incorrecto." });
  }
  res.json({ ok: true, token: firmar({ rol: "video" }) });
});

app.get(
  "/api/video/fotos",
  auth(["video", "docente"]),
  envolver(async (req, res) => {
    const { rows } = await pool.query("SELECT * FROM galeria_fotos WHERE tipo = 'foto' ORDER BY creado ASC LIMIT 1000");
    res.json({
      fotos: rows.map((r) => {
        const a = { ...r, tipo: "foto", resource_type: "image" };
        return {
          id: r.id,
          autor: r.autor,
          descripcion: r.descripcion || "",
          hd: urlFirmada(a, { format: "jpg", transformation: [{ width: 1600, height: 1600, crop: "limit", quality: "auto:good" }] }),
        };
      }),
    });
  })
);

let ultimoCorreo = 0;
app.post(
  "/api/video/recuperar",
  envolver(async (req, res) => {
    const respuesta = { ok: true, mensaje: "Si el correo de recuperación está configurado, el código llegará en unos minutos." };
    const { RESEND_API_KEY, RECUPERAR_CORREO, VIDEO_CODIGO } = process.env;
    if (!RESEND_API_KEY || !RECUPERAR_CORREO || !VIDEO_CODIGO) {
      return res.status(503).json({ mensaje: "La recuperación por correo todavía no está configurada." });
    }
    if (Date.now() - ultimoCorreo < 10 * 60e3) return res.json(respuesta); // máximo un correo cada 10 minutos
    ultimoCorreo = Date.now();
    const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: process.env.CORREO_REMITENTE || "Grados IERSS <onboarding@resend.dev>",
        to: [RECUPERAR_CORREO],
        subject: "Código para crear el video de Grados 2026",
        html: `<p>Alguien pidió recuperar el código del video de <b>Grados 2026 · Promoción Once</b>.</p>
               <p>Tu código es: <b style="font-size:18px">${esc(VIDEO_CODIGO)}</b></p>
               <p>Si no fuiste tú, puedes ignorar este correo.</p>`,
      }),
    });
    if (!r.ok) {
      console.error("No se pudo enviar el correo de recuperación:", r.status, await r.text().catch(() => ""));
      ultimoCorreo = 0;
      return res.status(502).json({ mensaje: "No se pudo enviar el correo. Intenta más tarde." });
    }
    res.json(respuesta);
  })
);

// Errores
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({ mensaje: `El archivo pesa más de ${TAM_MAX_MB} MB.` });
  }
  console.error(err);
  res.status(500).json({ mensaje: "Ocurrió un error en el servidor. Intenta de nuevo." });
});

// ---------- Arranque ----------
async function iniciar() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS estudiantes (
      documento TEXT PRIMARY KEY,
      nombre TEXT NOT NULL,
      creado TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS archivos (
      id SERIAL PRIMARY KEY,
      documento TEXT NOT NULL REFERENCES estudiantes(documento) ON DELETE CASCADE,
      tipo TEXT NOT NULL CHECK (tipo IN ('bitacora','foto')),
      nombre TEXT NOT NULL,
      public_id TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      formato TEXT,
      bytes INTEGER,
      creado TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS archivos_documento ON archivos (documento, creado DESC);
    CREATE TABLE IF NOT EXISTS comentarios (
      id SERIAL PRIMARY KEY,
      archivo_id INTEGER NOT NULL REFERENCES archivos(id) ON DELETE CASCADE,
      texto TEXT NOT NULL,
      creado TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS comentarios_archivo ON comentarios (archivo_id);
    CREATE TABLE IF NOT EXISTS galeria_fotos (
      id SERIAL PRIMARY KEY,
      autor TEXT NOT NULL,
      descripcion TEXT,
      nombre TEXT NOT NULL,
      public_id TEXT NOT NULL,
      formato TEXT,
      bytes INTEGER,
      creado TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS galeria_fotos_creado ON galeria_fotos (creado DESC);
    ALTER TABLE galeria_fotos ADD COLUMN IF NOT EXISTS tipo TEXT NOT NULL DEFAULT 'foto';
    ALTER TABLE galeria_fotos ADD COLUMN IF NOT EXISTS duracion REAL;
  `);
  for (const e of ESTUDIANTES) {
    await pool.query(
      "INSERT INTO estudiantes (documento, nombre) VALUES ($1,$2) ON CONFLICT (documento) DO NOTHING",
      [e.documento, e.nombre]
    );
  }
  app.listen(PORT, () => console.log(`Servidor de bitácoras escuchando en el puerto ${PORT}`));
}

iniciar().catch((e) => {
  console.error("No se pudo iniciar:", e);
  process.exit(1);
});
