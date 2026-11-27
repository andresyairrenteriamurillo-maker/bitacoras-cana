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
  return {
    bitacoras: rows.filter((r) => r.tipo === "bitacora").map(aJSON),
    fotos: rows.filter((r) => r.tipo === "foto").map(aJSON),
  };
}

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
    const nombre = Buffer.from(req.file.originalname, "latin1").toString("utf8");
    const ext = (nombre.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase() || "";
    const permitidas = tipo === "foto" ? EXT_FOTOS : EXT_DOCS;
    if (!permitidas.includes(ext)) {
      return res.status(400).json({
        mensaje:
          tipo === "foto"
            ? "Solo se aceptan imágenes (JPG, PNG, WEBP, HEIC)."
            : "Solo se aceptan documentos (PDF, Word, Excel, PowerPoint o texto).",
      });
    }

    const base =
      nombre
        .replace(/\.[^.]+$/, "")
        .normalize("NFD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/[^a-zA-Z0-9_-]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 60) || "archivo";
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
