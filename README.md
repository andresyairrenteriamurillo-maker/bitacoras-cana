# Portal de Bitácoras · Cultivo de Caña

Cada estudiante entra con su número de documento y sube sus bitácoras (PDF, Word, Excel o PowerPoint) y sus fotos del cultivo. Solo ve lo suyo. La docente entra con usuario y clave y ve lo de todo el grupo.

```
backend/   → servidor (se publica en Render)
docs/      → la página (se publica con GitHub Pages)
docs/img/  → aquí van escudo.png y sena.png
```

## 1. Servidor en Render

1. En https://dashboard.render.com → **New → Web Service** → elige este repositorio.
2. Configura:
   - **Root Directory:** `backend`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Plan:** Free
3. En **Environment** agrega:

   | Variable | Valor |
   |---|---|
   | `DATABASE_URL` | Connection string de Neon (crea un proyecto nuevo en https://console.neon.tech) |
   | `JWT_SECRET` | Un texto largo inventado (40 letras y números al azar) |
   | `CLOUDINARY_CLOUD_NAME` | De Cloudinary → Configuración → API Keys |
   | `CLOUDINARY_API_KEY` | Ídem |
   | `CLOUDINARY_API_SECRET` | Ídem |
   | `DOCENTE_USUARIO` | Usuario de la docente, por ejemplo `docente` |
   | `DOCENTE_CLAVE` | Clave de la docente |
   | `DOCENTE_NOMBRE` | Nombre que se muestra en el panel |
   | `FRONTEND_ORIGIN` | `https://andresyairrenteriamurillo-maker.github.io` |

4. Cuando esté en verde, copia la dirección del servicio (algo como `https://bitacoras-cana.onrender.com`). Al abrirla debe mostrar `{"ok":true,...}`. Las tablas y los 13 estudiantes se crean solos la primera vez.

## 2. Página en GitHub Pages

1. Edita `docs/config.js` y cambia `API_URL` por la dirección de Render.
2. Sube los logos a `docs/img/` con estos nombres exactos: `escudo.png` y `sena.png`.
3. En este repositorio → **Settings → Pages** → Source: **Deploy from a branch** → rama `main`, carpeta **`/docs`** → Save.
4. La página queda en **https://andresyairrenteriamurillo-maker.github.io/bitacoras-cana/**

## Galería de Grados 2026 (Promoción Once)

Página pública, sin nada del SENA, que usa el mismo servidor, la misma base de datos y el mismo Cloudinary:
**https://andresyairrenteriamurillo-maker.github.io/bitacoras-cana/grados/**

- Cualquiera con el enlace ve la galería y puede subir fotos. No hay códigos ni ingreso.
- Al subir se pide el nombre de quien sube; aparece debajo de cada foto ("📸 Profe Jair").
- Abajo, en "Acceso docente", la docente entra con su usuario y clave solo para borrar fotos que no deban estar.
- Límite: 60 fotos por hora desde un mismo equipo y 10 MB por foto.

### Video de recuerdo

En la misma página, "Crear video de recuerdo" arma un video con todas las fotos (intro con el escudo, fotos con movimiento suave, frases, música y créditos con los nombres de quienes subieron fotos). Se crea en el navegador (mejor en Chrome o Edge de computador) y se descarga.

- Solo se abre con el código guardado en Render → Environment → `VIDEO_CODIGO` (no está en este repositorio).
- "¿Olvidaste el código?" lo envía al correo de `RECUPERAR_CORREO` usando Resend (`RESEND_API_KEY`). Máximo un correo cada 10 minutos.

## Uso

- **Estudiante:** escribe su documento → sube bitácoras y fotos (varias a la vez, máximo 10 MB cada una) → puede abrir y borrar las suyas.
- **Docente:** pestaña "Soy docente" → ve el grupo con el conteo de cada estudiante → clic en uno para abrir, borrar o **comentar** sus bitácoras y fotos (el estudiante ve los comentarios debajo de cada archivo). Con "Agregar estudiante" suma estudiantes nuevos.

## Para tener en cuenta

- El estudiante entra solo con su documento: quien conozca el documento de otro podría entrar como él. El servidor bloquea 15 minutos después de 10 intentos fallidos.
- El plan gratis de Render se duerme sin uso: la primera visita del día puede tardar hasta un minuto.
- Máximo 10 MB por archivo (límite del plan gratis de Cloudinary).
- Los archivos quedan privados en Cloudinary, en la carpeta `bitacoras-cana/<documento>/`.
- Para agregar estudiantes por código, edita `backend/estudiantes.js`.
