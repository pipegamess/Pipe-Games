// Fotos de Falabella para el catálogo: trae la foto principal de cada publicación de Falabella Seller Center
// y la guarda por producto del Excel (misma llave que usa el stock) en stock/imagenes-falabella.json.
// Después, mensajeria/scripts/portadas.js usa esa foto como portada del producto en el catálogo.
// Enlace Falabella → Excel: marketplaces/mapa-falabella.json y códigos de barras (marketplaces/codigos.json), igual que falabella.js.
// Para que un producto NO use la foto de Falabella, agrega su llave en "omitir" dentro de stock/imagenes-falabella.json.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const RAIZ = path.join(__dirname, "..");
const API = "https://sellercenter-api.falabella.com/", PAIS = "FACO";
const USER = process.env.FALABELLA_USER_ID || "", KEY = process.env.FALABELLA_API_KEY || "";
if (!USER || !KEY) { console.log("Faltan FALABELLA_USER_ID / FALABELLA_API_KEY"); process.exit(0); }
const leer = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(RAIZ, f), "utf8")); } catch { return d; } };
const enc = s => encodeURIComponent(s).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
function url(accion, extra = {}) {
  const p = { Action: accion, Format: "JSON", Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00"), UserID: USER, Version: "1.0", ...extra };
  const cadena = Object.keys(p).sort().map(k => enc(k) + "=" + enc(String(p[k]))).join("&");
  return API + "?" + cadena + "&Signature=" + crypto.createHmac("sha256", KEY).update(cadena).digest("hex");
}
async function llamar(accion, extra) {
  const r = await fetch(url(accion, extra), { headers: { "User-Agent": "PIPEGAMES/Node/22/PROPIA/" + PAIS, Accept: "application/json" } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ErrorResponse) throw new Error("Falabella " + accion + " HTTP " + r.status + " " + JSON.stringify(j.ErrorResponse || {}).slice(0, 300));
  return j;
}
const lista = x => Array.isArray(x) ? x : x ? [x] : [];
const sinCeros = c => String(c || "").replace(/\D/g, "").replace(/^0+/, "");
function fotos(p) {
  const out = [];
  const add = v => { for (const x of lista(v)) { const u = typeof x === "string" ? x : (x && (x.Url || x.url || x.Image || x.image)); if (u && /^https?:\/\//.test(u)) out.push(String(u).trim()); } };
  add(p.MainImage); add(p.Images && (p.Images.Image || p.Images)); add(p.Image);
  for (const bu of lista(p.BusinessUnits && (p.BusinessUnits.BusinessUnit || p.BusinessUnits))) { add(bu.MainImage); add(bu.Images && (bu.Images.Image || bu.Images)); }
  return [...new Set(out)];
}
(async () => {
  const mapa = leer("marketplaces/mapa-falabella.json", {}), codigos = leer("marketplaces/codigos.json", {});
  const porCodigo = {}; for (const [k, cs] of Object.entries(codigos)) for (const c of cs) porCodigo[sinCeros(c)] = k;
  const destino = "stock/imagenes-falabella.json", previo = leer(destino, {});
  const salida = { actualizado: new Date().toISOString(), omitir: previo.omitir || [], elegir: previo.elegir || {}, fotos: {}, todas: {} };
  let n = 0, conFoto = 0, ejemplo = false;
  for (let off = 0; off < 20000; off += 500) {
    const j = await llamar("GetProducts", { Filter: "all", Limit: "500", Offset: String(off) });
    const ps = lista((j.SuccessResponse && j.SuccessResponse.Body && j.SuccessResponse.Body.Products) ? (j.SuccessResponse.Body.Products.Product || j.SuccessResponse.Body.Products) : []);
    for (const p of ps) {
      n++;
      if (!ejemplo) { ejemplo = true; console.log("CAMPOS_EJEMPLO " + Object.keys(p).join(",")); }
      const sku = String(p.SellerSku || ""), ean = String(p.ProductId || p.Ean || p.GlobalIdentifier || "");
      const k = mapa[sku] && mapa[sku] !== "CERO" ? mapa[sku] : (porCodigo[sinCeros(ean)] || porCodigo[sinCeros(sku)]);
      const f = fotos(p);
      if (!k || !f.length) continue;
      if (!salida.todas[k]) {
        salida.todas[k] = f;
        // "elegir": { "LLAVE|CONSOLA": n } usa la foto número n (1 = la principal) en vez de la principal
        const n = Number(salida.elegir[k] || 1);
        salida.fotos[k] = f[Math.min(Math.max(n, 1), f.length) - 1]; conFoto++;
      }
    }
    if (ps.length < 500) break;
  }
  fs.writeFileSync(path.join(RAIZ, destino), JSON.stringify(salida, null, 1) + "\n");
  console.log(`Falabella: ${n} publicaciones · ${conFoto} productos del Excel con foto`);
})().catch(e => { console.error(e.message); process.exit(1); });
