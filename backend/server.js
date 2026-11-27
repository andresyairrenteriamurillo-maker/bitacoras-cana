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

// ---------- Galería por grados ----------
// Cada grado entra con un código. Solo ve y sube sus fotos. La docente ve y administra todo.
const CARPETA_GRADOS = "galeria-grados";
const limpiarCodigo = (c) => String(c || "").trim().toUpperCase().replace(/\s+/g, "");
function codigoNuevo(nombre) {
  const base = nombreSeguro(nombre).toUpperCase().replace(/_/g, "").slice(0, 8) || "GRADO";
  return `${base}-${crypto.randomInt(1000, 10000)}`;
}

async function fotosDeGrado(gradoId) {
  const { rows } = await pool.query("SELECT * FROM fotos_grado WHERE grado_id = $1 ORDER BY creado DESC", [gradoId]);
  return rows.map((r) => ({ ...aJSON({ ...r, tipo: "foto", resource_type: "image" }), descripcion: r.descripcion || "" }));
}

app.post(
  "/api/grados/login",
  envolver(async (req, res) => {
    if (bloqueado(req.ip)) return res.status(429).json({ mensaje: "Demasiados intentos. Espera 15 minutos." });
    const codigo = limpiarCodigo(req.body.codigo);
    if (!codigo) return res.status(400).json({ mensaje: "Escribe el código del grado." });
    const { rows } = await pool.query("SELECT id, nombre FROM grados WHERE codigo = $1", [codigo]);
    if (!rows.length) {
      registrarFallo(req.ip);
      return res.status(401).json({ mensaje: "Ese código no existe. Pídeselo a tu docente." });
    }
    res.json({ token: firmar({ rol: "grado", grado: rows[0].id }), rol: "grado", grado: rows[0].id, nombre: rows[0].nombre });
  })
);

app.get(
  "/api/grados/fotos",
  auth(["grado", "docente"]),
  envolver(async (req, res) => {
    const gradoId = req.user.rol === "grado" ? req.user.grado : parseInt(req.query.grado, 10);
    if (!gradoId) return res.status(400).json({ mensaje: "Falta el grado." });
    const g = await pool.query("SELECT id, nombre FROM grados WHERE id = $1", [gradoId]);
    if (!g.rows.length) return res.status(404).json({ mensaje: "Ese grado ya no existe." });
    res.json({ grado: g.rows[0], fotos: await fotosDeGrado(gradoId) });
  })
);

app.post(
  "/api/grados/fotos",
  auth(["grado", "docente"]),
  upload.single("archivo"),
  envolver(async (req, res) => {
    const gradoId = req.user.rol === "grado" ? req.user.grado : parseInt(req.body.grado, 10);
    if (!gradoId) return res.status(400).json({ mensaje: "Falta el grado." });
    if (!req.file) return res.status(400).json({ mensaje: "No llegó ningún archivo." });
    const g = await pool.query("SELECT id FROM grados WHERE id = $1", [gradoId]);
    if (!g.rows.length) return res.status(404).json({ mensaje: "Ese grado ya no existe." });
    const nombre = nombreUtf8(req.file);
    if (!EXT_FOTOS.includes(extDe(nombre))) {
      return res.status(400).json({ mensaje: "Solo se aceptan imágenes (JPG, PNG, WEBP, HEIC)." });
    }
    const r = await subirACloudinary(req.file.buffer, {
      folder: `${CARPETA_GRADOS}/${gradoId}`,
      public_id: `${nombreSeguro(nombre)}_${crypto.randomBytes(4).toString("hex")}`,
      resource_type: "image",
      type: "authenticated",
      overwrite: false,
    });
    const descripcion = String(req.body.descripcion || "").trim().slice(0, 300);
    await pool.query(
      `INSERT INTO fotos_grado (grado_id, nombre, descripcion, public_id, formato, bytes) VALUES ($1,$2,$3,$4,$5,$6)`,
      [gradoId, nombre, descripcion, r.public_id, (r.format || extDe(nombre)).toLowerCase(), r.bytes || req.file.size]
    );
    res.json({ ok: true });
  })
);

app.delete(
  "/api/grados/fotos/:id",
  auth(["grado", "docente"]),
  envolver(async (req, res) => {
    const id = parseInt(req.params.id, 10) || 0;
    const { rows } = await pool.query("SELECT * FROM fotos_grado WHERE id = $1", [id]);
    const f = rows[0];
    if (!f || (req.user.rol === "grado" && f.grado_id !== req.user.grado)) {
      return res.status(404).json({ mensaje: "Esa foto no existe." });
    }
    try {
      await cloudinary.uploader.destroy(f.public_id, { resource_type: "image", type: "authenticated", invalidate: true });
    } catch (e) {
      console.error("No se pudo borrar en Cloudinary:", f.public_id, e.message);
    }
    await pool.query("DELETE FROM fotos_grado WHERE id = $1", [id]);
    res.json({ ok: true });
  })
);

app.get(
  "/api/grados",
  auth(["docente"]),
  envolver(async (req, res) => {
    const { rows } = await pool.query(`
      SELECT g.id, g.nombre, g.codigo, COUNT(f.id)::int AS fotos, MAX(f.creado) AS ultimo
      FROM grados g LEFT JOIN fotos_grado f ON f.grado_id = g.id
      GROUP BY g.id ORDER BY g.orden, g.nombre`);
    res.json({ grados: rows });
  })
);

app.post(
  "/api/grados",
  auth(["docente"]),
  envolver(async (req, res) => {
    const nombre = String(req.body.nombre || "").trim().replace(/\s+/g, " ").slice(0, 40);
    if (nombre.length < 1) return res.status(400).json({ mensaje: "Escribe el nombre del grado." });
    const codigo = limpiarCodigo(req.body.codigo) || codigoNuevo(nombre);
    if (codigo.length < 4) return res.status(400).json({ mensaje: "El código debe tener al menos 4 caracteres." });
    const r = await pool.query(
      `INSERT INTO grados (nombre, codigo, orden) VALUES ($1,$2,(SELECT COALESCE(MAX(orden),0)+1 FROM grados))
       ON CONFLICT (codigo) DO NOTHING RETURNING *`,
      [nombre, codigo]
    );
    if (!r.rows.length) return res.status(409).json({ mensaje: "Ese código ya lo usa otro grado." });
    res.json({ ok: true, grado: r.rows[0] });
  })
);

app.put(
  "/api/grados/:id",
  auth(["docente"]),
  envolver(async (req, res) => {
    const id = parseInt(req.params.id, 10) || 0;
    const nombre = String(req.body.nombre || "").trim().replace(/\s+/g, " ").slice(0, 40);
    const codigo = limpiarCodigo(req.body.codigo);
    if (!nombre || codigo.length < 4) return res.status(400).json({ mensaje: "Escribe un nombre y un código de al menos 4 caracteres." });
    const choque = await pool.query("SELECT 1 FROM grados WHERE codigo = $1 AND id <> $2", [codigo, id]);
    if (choque.rows.length) return res.status(409).json({ mensaje: "Ese código ya lo usa otro grado." });
    const r = await pool.query("UPDATE grados SET nombre = $1, codigo = $2 WHERE id = $3 RETURNING *", [nombre, codigo, id]);
    if (!r.rows.length) return res.status(404).json({ mensaje: "Ese grado no existe." });
    res.json({ ok: true, grado: r.rows[0] });
  })
);

app.delete(
  "/api/grados/:id",
  auth(["docente"]),
  envolver(async (req, res) => {
    const id = parseInt(req.params.id, 10) || 0;
    const n = await pool.query("SELECT COUNT(*)::int AS n FROM fotos_grado WHERE grado_id = $1", [id]);
    if (n.rows[0].n) return res.status(409).json({ mensaje: "Primero borra las fotos de este grado." });
    await pool.query("DELETE FROM grados WHERE id = $1", [id]);
    res.json({ ok: true });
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
    CREATE TABLE IF NOT EXISTS grados (
      id SERIAL PRIMARY KEY,
      nombre TEXT NOT NULL,
      codigo TEXT NOT NULL UNIQUE,
      orden INTEGER NOT NULL DEFAULT 0,
      creado TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS fotos_grado (
      id SERIAL PRIMARY KEY,
      grado_id INTEGER NOT NULL REFERENCES grados(id) ON DELETE CASCADE,
      nombre TEXT NOT NULL,
      descripcion TEXT,
      public_id TEXT NOT NULL,
      formato TEXT,
      bytes INTEGER,
      creado TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS fotos_grado_grado ON fotos_grado (grado_id, creado DESC);
  `);
  // Grados iniciales (solo la primera vez): la docente ve los códigos en su panel y puede cambiarlos
  const hay = await pool.query("SELECT COUNT(*)::int AS n FROM grados");
  if (!hay.rows[0].n) {
    const iniciales = ["Sexto", "Séptimo", "Octavo", "Noveno", "Décimo", "Once"];
    for (let i = 0; i < iniciales.length; i++) {
      await pool.query("INSERT INTO grados (nombre, codigo, orden) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [
        iniciales[i],
        codigoNuevo(iniciales[i]),
        i + 1,
      ]);
    }
  }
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
