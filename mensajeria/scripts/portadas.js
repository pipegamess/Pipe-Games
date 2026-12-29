// Portadas del catálogo como archivos aparte (portadas/<id>.webp) en vez de imágenes metidas dentro de index.html.
// - Toma cada foto de producto (img e imgs[].src) que venga como data:image/... o como enlace externo (http/https).
// - Le quita el fondo blanco de los bordes (solo el margen liso alrededor de la caja; no toca la caja),
//   la reduce a un tamaño liviano y la guarda en WebP.
// - Cambia la foto del producto por la ruta del archivo ("portadas/xxxx.webp").
// - Vacía las listas de productos que quedaron "congeladas" dentro de index.html (el catálogo las vuelve a armar al abrir).
// - Borra las portadas que ya no usa ningún producto.
// Lo corre GitHub Actions (tarifas-envio.yml) cada vez que cambia el catálogo. Si una foto externa no se puede bajar,
// se deja el enlace original y se intenta de nuevo la próxima vez.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const RAIZ = path.join(__dirname, "..", "..");
const DIR = path.join(RAIZ, "portadas");
const RUTA = "portadas/";
let sharp;
try { sharp = require("sharp"); } catch { console.log("Sin sharp: no se procesan portadas"); process.exit(0); }

const archivoCat = path.join(RAIZ, "index.html");
let html = fs.readFileSync(archivoCat, "utf8");
const original = html;

async function bajar(src) {
  if (src.startsWith("data:image/")) return Buffer.from(src.slice(src.indexOf(",") + 1), "base64");
  try {
    const r = await fetch(src, { headers: { "User-Agent": "Mozilla/5.0 (PipeGames portadas)" }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) return null;
    return Buffer.from(await r.arrayBuffer());
  } catch { return null; }
}

// Quita solo el margen blanco liso de los bordes. Si el recorte se come casi toda la foto
// (por ejemplo una foto de producto con fondo blanco y poco contraste), se deja la foto completa.
async function procesar(buf, juego) {
  const base = sharp(buf, { failOn: "none" }).rotate().flatten({ background: "#ffffff" });
  const { data, info } = await base.clone().png().toBuffer({ resolveWithObject: true });
  let img = sharp(data);
  try {
    const rec = await sharp(data).trim({ background: "#ffffff", threshold: 18 }).png().toBuffer({ resolveWithObject: true });
    const w = rec.info.width, h = rec.info.height;
    const sigue = w >= info.width * 0.3 && h >= info.height * 0.3;
    if (sigue) img = sharp(rec.data);
  } catch { /* foto sin margen que recortar */ }
  if (juego) img = await bordesClaros(await img.png().toBuffer()); // solo cajas de juegos (no consolas ni accesorios blancos)
  return img.resize(600, 800, { fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
}

// Segunda pasada: franjas claras a los lados que no son blanco puro (sombras, compresión, fondo gris claro).
// Quita columnas de los costados mientras casi toda la columna sea gris claro o blanco. Arriba y abajo no se toca
// para no comerse la franja blanca de las cajas de PS5.
async function bordesClaros(png) {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: W, height: H } = info, c = info.channels;
  const claro = (x, y) => { const i = (y * W + x) * c, r = data[i], g = data[i + 1], b = data[i + 2];
    return Math.min(r, g, b) > 205 && Math.max(r, g, b) - Math.min(r, g, b) < 28; };
  const colClara = x => { let n = 0; for (let y = 0; y < H; y++) if (claro(x, y)) n++; return n / H >= 0.88; };
  let izq = 0, der = W - 1;
  while (izq < W * 0.3 && colClara(izq)) izq++;
  while (der > W * 0.7 && colClara(der)) der--;
  const ancho = der - izq + 1;
  if (izq === 0 && der === W - 1) return sharp(png);
  return sharp(png).extract({ left: izq, top: 0, width: ancho, height: H });
}

const NO_JUEGO = /CONSOLA|CONTROL|DUALSENSE|DUALSHOCK|AUD[IÍ]FON|HEADSET|MEMORIA|TARJETA|BASE|CARGADOR|ESTUCHE|FUNDA|VOLANTE|UNIDAD DE DISCO/i;
const enCurso = new Map();
async function portada(src, juego) {
  src = String(src || "");
  if (!src || src.startsWith(RUTA) || !(src.startsWith("data:image/") || /^https?:\/\//.test(src))) return src;
  const h = crypto.createHash("sha1").update(src).digest("hex").slice(0, 16);
  const nombre = h + ".webp", archivo = path.join(DIR, nombre);
  if (fs.existsSync(archivo)) return RUTA + nombre;
  if (!enCurso.has(h)) enCurso.set(h, (async () => {
    const buf = await bajar(src);
    if (!buf) return null;
    try {
      const out = await procesar(buf, juego);
      fs.mkdirSync(DIR, { recursive: true });
      fs.writeFileSync(archivo, out);
      return RUTA + nombre;
    } catch (e) { console.log("No se pudo procesar una foto:", e.message); return null; }
  })());
  return (await enCurso.get(h)) || src;
}

// Fotos de Falabella (marketplaces/imagenes-falabella.js): se prefieren a la foto del catálogo
let FALA = { fotos: {}, omitir: [] };
try { FALA = Object.assign(FALA, JSON.parse(fs.readFileSync(path.join(RAIZ, "stock", "imagenes-falabella.json"), "utf8"))); } catch {}
const mMapa = html.match(/^const PG_STOCK_MAP = (\{.*\});\s*$/m);
const STOCK_MAP = mMapa ? JSON.parse(mMapa[1]) : {};
const llave = v => String(v || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const llavePlat = v => { const x = llave(v); return ({ SW2: "SWITCH2", NS2: "SWITCH2", SW: "SWITCH", NS: "SWITCH" })[x] || x; };
function fotoFalabella(x) {
  const nk = x.name + "|" + x.platform;
  const ks = [].concat(Object.prototype.hasOwnProperty.call(STOCK_MAP, nk) ? STOCK_MAP[nk] : llave(x.name) + "|" + llavePlat(x.platform));
  if (ks.some(k => FALA.omitir.includes(k))) return null;
  for (const k of ks) if (FALA.fotos[k]) return FALA.fotos[k];
  return null;
}
const rutaDe = src => RUTA + crypto.createHash("sha1").update(src).digest("hex").slice(0, 16) + ".webp";
let deFalabella = 0;

(async () => {
  const usadas = new Set();
  let nuevas = 0, pendientes = 0;
  const marcar = r => { if (r.startsWith(RUTA)) usadas.add(r.slice(RUTA.length)); };
  for (const lista of ["ps4", "ps5", "sw", "acc"]) {
    const re = new RegExp("^const " + lista + " = (\\[.*\\]);\\s*$", "m");
    const m = html.match(re);
    if (!m) { console.error("No encontré la lista " + lista); process.exit(1); }
    const arr = JSON.parse(m[1]);
    for (const x of arr) {
      const juego = lista !== "acc" && !NO_JUEGO.test(x.name || "");
      const fa = (!Array.isArray(x.imgs) || x.imgs.length < 2) ? fotoFalabella(x) : null;
      if (fa && x.img !== rutaDe(fa)) {
        const r = await portada(fa, juego);
        if (r.startsWith(RUTA)) { x.img = r; deFalabella++; }
      }
      if (x.img) {
        const antes = x.img; x.img = await portada(x.img, juego);
        if (x.img !== antes) nuevas++; else if (!x.img.startsWith(RUTA) && /^(data:|https?:)/.test(x.img)) pendientes++;
        marcar(x.img);
      }
      if (Array.isArray(x.imgs)) for (const it of x.imgs) {
        if (it && typeof it === "object" && it.src) {
          const antes = it.src; it.src = await portada(it.src, juego);
          if (it.src !== antes) nuevas++; else if (!it.src.startsWith(RUTA) && /^(data:|https?:)/.test(it.src)) pendientes++;
          marcar(it.src);
        }
      }
    }
    html = html.replace(re, () => "const " + lista + " = " + JSON.stringify(arr) + ";");
  }

  // Listas congeladas: el catálogo las arma de nuevo al abrir, así que se dejan vacías
  html = html.replace(/(<div class="game-list[^"]*" id="list-([a-z0-9]+)">)([\s\S]*?)(<\/div><div class="no-results" id="no-\2")/g,
    (t, abre, id, dentro, cierra) => abre + cierra);

  if (html !== original) fs.writeFileSync(archivoCat, html);

  // Portadas que ya no usa ningún producto
  let borradas = 0;
  if (fs.existsSync(DIR)) for (const f of fs.readdirSync(DIR)) {
    if (f.endsWith(".webp") && !usadas.has(f)) { fs.unlinkSync(path.join(DIR, f)); borradas++; }
  }
  console.log(`Portadas: ${deFalabella} cambiadas por la foto de Falabella · ${usadas.size} en uso · ${nuevas} convertidas ahora · ${pendientes} externas sin poder bajar · ${borradas} borradas · index.html ${(html.length / 1048576).toFixed(2)} MB`);
})();
