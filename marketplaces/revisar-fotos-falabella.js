// Hoja de revisión: baja TODAS las fotos de Falabella de los productos cuya llave contenga el texto de FILTRO
// y arma una sola imagen numerada (stock/revision-fotos.jpg) para escoger cuál usar en el catálogo.
const fs = require("fs"), path = require("path"), sharp = require("sharp");
const RAIZ = path.join(__dirname, "..");
const d = JSON.parse(fs.readFileSync(path.join(RAIZ, "stock", "imagenes-falabella.json"), "utf8"));
const filtros = (process.env.FILTRO || "CONTROL").split(",").map(x => x.trim().toUpperCase()).filter(Boolean);
(async () => {
  const filas = [];
  for (const [k, urls] of Object.entries(d.todas || {})) {
    if (!filtros.some(f => k.includes(f))) continue;
    const celdas = [];
    for (let i = 0; i < urls.length && i < 8; i++) {
      try {
        const r = await fetch(urls[i], { headers: { "User-Agent": "Mozilla/5.0" } }); if (!r.ok) continue;
        const img = await sharp(Buffer.from(await r.arrayBuffer())).resize(220, 220, { fit: "contain", background: "#ffffff" }).flatten({ background: "#ffffff" })
          .composite([{ input: Buffer.from(`<svg width="220" height="220"><rect x="0" y="0" width="44" height="34" fill="#d10011"/><text x="22" y="25" font-size="22" font-family="sans-serif" font-weight="700" fill="#fff" text-anchor="middle">${i + 1}</text></svg>`), top: 0, left: 0 }]).png().toBuffer();
        celdas.push(img);
      } catch {}
    }
    if (!celdas.length) continue;
    const titulo = Buffer.from(`<svg width="1800" height="30"><rect width="1800" height="30" fill="#111"/><text x="8" y="21" font-size="18" font-family="sans-serif" fill="#fff">${k.replace(/&/g, "&amp;")}</text></svg>`);
    const fila = await sharp({ create: { width: 1800, height: 254, channels: 3, background: "#eeeeee" } })
      .composite([{ input: titulo, top: 0, left: 0 }, ...celdas.map((c, i) => ({ input: c, top: 32, left: i * 224 }))]).jpeg().toBuffer();
    filas.push(fila);
  }
  if (!filas.length) { console.log("Nada con ese filtro"); return; }
  const hoja = await sharp({ create: { width: 1800, height: filas.length * 256, channels: 3, background: "#ffffff" } })
    .composite(filas.map((f, i) => ({ input: f, top: i * 256, left: 0 }))).jpeg({ quality: 70 }).toBuffer();
  fs.writeFileSync(path.join(RAIZ, "stock", "revision-fotos.jpg"), hoja);
  console.log("Hoja con " + filas.length + " productos");
})();
