// Sincroniza el STOCK del Excel (stock.json) con el Marketplace Éxito (Seller Center, API developers.exito.com).
// Solo cambia la cantidad; Éxito exige mandar el precio en cada envío, así que se reenvía EL MISMO precio
// (y precio con descuento) que ya tiene la oferta en Éxito.
//
// Uso (GitHub Actions):  MODO=prueba node marketplaces/exito.js   → solo informe, no cambia nada
//                        MODO=real   node marketplaces/exito.js   → envía los cambios de stock
//                        SOLO_EAN=770...  → (opcional) en modo real envía solo ese producto (primera prueba)
// Secretos: EXITO_USERNAME, EXITO_PASSWORD, EXITO_API_KEY (los entrega Éxito; no son públicos). EXITO_LOGIN_URL es opcional.
//
// Enlace con el Excel: 1) marketplaces/mapa-exito.json { "EAN": "LLAVE|CONSOLA" | "CERO" }  2) código de barras.
// Reglas (iguales a Falabella): bajadas siempre; subidas solas si son una corrección del Excel;
// lo que llega de importación/devuelto espera revisión (marketplaces/aprobados-exito.json).
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const RAIZ = path.join(__dirname, "..");
const PRODUCTOS = "https://rbrefxe0d8.execute-api.us-east-1.amazonaws.com/External-pdn/products";
const OFERTAS = "https://af2jnwlpmg.execute-api.us-east-1.amazonaws.com/OfferExternal-pdn?culture=es-CO";
const MODO = (process.env.MODO || "prueba").toLowerCase();
const { EXITO_USERNAME: USUARIO, EXITO_PASSWORD: CLAVE, EXITO_API_KEY: APIKEY } = process.env;
// Servicio de token de producción según el instructivo de Éxito ("Generación Token API Seller"): POST con Email y Password + x-api-key.
// EXITO_LOGIN_URL solo se usa si es una dirección de ese mismo tipo (execute-api …/AuthAPI).
const LOGIN_PDN = "https://chtu7brjqk.execute-api.us-east-1.amazonaws.com/prod/AuthAPI";
const LOGIN = /execute-api.*\/AuthAPI\/?$/i.test(process.env.EXITO_LOGIN_URL || "") ? process.env.EXITO_LOGIN_URL.trim() : LOGIN_PDN;
const SOLO = String(process.env.SOLO_EAN || "").replace(/\D/g, "");

const leer = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(RAIZ, f), "utf8")); } catch { return d; } };
const actual = leer("stock.json", {});
const stock = actual.productos || {};
const codigos = leer("marketplaces/codigos.json", {});
const mapa = leer("marketplaces/mapa-exito.json", {});
const aprobados = leer("marketplaces/aprobados-exito.json", {});
const HOY = new Date().toISOString().slice(0, 10);
const aprobada = (ean, n) => { const a = aprobados[ean]; return !!a && n <= Number(a.stock) && (!a.vence || a.vence >= HOY); };

// versión anterior de stock.json (guardado anterior del Excel)
let previo = {};
try {
  const h = execSync("git log -2 --format=%H -- stock.json", { cwd: RAIZ }).toString().trim().split("\n")[1];
  if (h) previo = JSON.parse(execSync(`git show ${h}:stock.json`, { cwd: RAIZ, maxBuffer: 1e8 }).toString());
} catch { previo = {}; }
const stockPrevio = previo.productos || null;
const llaves = l => new Set((l || []).map(x => x[0]));
const llegadosAntes = llaves(previo.llegados), llegadosAhora = llaves(actual.llegados);

// --- acceso: token de Cognito (la dirección y el formato los da Éxito en instrucciones privadas) ---
async function token() {
  const u = String(USUARIO || "").trim(), c = String(CLAVE || "").trim();
  console.log(`Usuario: ${u.length} caracteres${u.includes("@") ? ", es un correo" : ", NO parece un correo"}; clave: ${c.length} caracteres; api key: ${String(APIKEY || "").trim().length} caracteres`);
  const intentos = [{ Email: u, Password: c }, { username: u, password: c }];
  let ultimo = "";
  for (const cuerpo of intentos) {
    const r = await fetch(LOGIN, { method: "POST", headers: { "Content-Type": "application/json", "x-api-key": String(APIKEY || "").trim() }, body: JSON.stringify(cuerpo) });
    const t = await r.text();
    let j; try { j = JSON.parse(t); } catch { j = {}; }
    const buscar = o => { if (!o || typeof o !== "object") return null;
      for (const k of ["IdToken", "idToken", "id_token", "AccessToken", "accessToken", "access_token", "token", "Token"]) if (typeof o[k] === "string" && o[k].length > 20) return o[k];
      for (const v of Object.values(o)) { const x = buscar(v); if (x) return x; } return null; };
    const tk = buscar(j);
    if (r.ok && tk) return tk;
    ultimo += `[${Object.keys(cuerpo)[0]}] HTTP ${r.status}: ${t.slice(0, 200)} `;
  }
  throw new Error("No se pudo iniciar sesión en Éxito (" + ultimo + ")");
}
async function llamar(url, tk, opciones = {}) {
  const r = await fetch(url, { ...opciones, headers: { "Content-Type": "application/json", Authorization: tk, "x-api-key": APIKEY, ...(opciones.headers || {}) } });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { j = { texto: t.slice(0, 500) }; }
  if (!r.ok) throw new Error(`Éxito HTTP ${r.status}: ${t.slice(0, 400)}`);
  return j;
}
const numero = v => { const n = Number(String(v ?? "").replace(/\./g, "").replace(",", ".")); return isFinite(n) ? n : 0; };
// "45000,0" → 45000 ; "16000.00" → 16000 (el GET usa coma decimal)
const precio = v => { const s = String(v ?? "").trim(); return s.includes(",") ? numero(s) : Number(s) || 0; };

async function productos(tk) {
  const todos = [];
  for (let page = 1; page <= 200; page++) {
    const j = await llamar(`${PRODUCTOS}?culture=es-CO&limit=100&page=${page}&myProducts=true`, tk);
    if (page === 1) { const d = j.data ?? j.Data; console.log("Respuesta productos (pág. 1): claves", Object.keys(j || {}).join(","), "· data:", Array.isArray(d) ? "lista de " + d.length : Object.keys(d || {}).join(","), "·", JSON.stringify(j).slice(0, 700)); }
    const lista = (j.data && j.data.list) || [];
    todos.push(...lista);
    const total = Number(j.data && j.data.total) || 0;
    if (!lista.length || todos.length >= total) break;
  }
  return todos.map(p => ({
    ean: String(p.ean || "").trim(), nombre: String(p.name || ""),
    stock: p.inventoryQuantity === undefined || p.inventoryQuantity === "" ? null : Math.round(numero(p.inventoryQuantity)),
    precio: precio(p.price), descuento: precio(p.salePrice), plu: p.pluVtex
  }));
}

const sinCeros = c => String(c || "").replace(/\D/g, "").replace(/^0+/, "");
const porCodigo = {};
for (const [k, cs] of Object.entries(codigos)) for (const c of cs) porCodigo[sinCeros(c)] = k;
const norm = t => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase();
function enlazar(p) {
  const m = mapa[p.ean] || mapa[sinCeros(p.ean)];
  if (m === "CERO") return { k: "CERO", como: "no lo tengo" };
  if (m) return { k: m, como: "mapa" };
  const c = porCodigo[sinCeros(p.ean)];
  if (c && /CONSOLA/.test(norm(p.nombre)) !== /^CONSOLA/.test(c)) return { k: null, sugerido: c, dudoso: true };
  if (c) return { k: c, como: "código" };
  return { k: null };
}
const objetivo = k => { if (k === "CERO") return 0; const v = stock[k]; return v === undefined ? null : Math.max(0, Number(v) || 0); };

(async () => {
  const t = s => String(s).replace(/\|/g, "/");
  if (!USUARIO || !CLAVE || !APIKEY || !LOGIN) {
    const md = "# Éxito · pendiente\n\nFaltan los secretos EXITO_USERNAME, EXITO_PASSWORD o EXITO_API_KEY en GitHub (los entrega Éxito). No se hizo nada.\n";
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
    console.log(md); return;
  }
  const tk = await token();
  if (process.env.DIAG_EXITO !== "0") {
    const OF = "https://af2jnwlpmg.execute-api.us-east-1.amazonaws.com/OfferExternal-pdn";
    const pruebas = [`${OF}?culture=es-CO&page=0&limit=100`, `${OF}?culture=es-CO`, `${OF}?culture=es-CO&page=0&limit=100&myProducts=true`,
      `${PRODUCTOS}?culture=es-CO&limit=100&page=0&myProducts=true&withOffer=true`, `${PRODUCTOS}/offers?culture=es-CO&page=0&limit=100`];
    for (const u of pruebas) {
      try { const j = await llamar(u, tk); const d = j.data ?? j.Data ?? j; const l = Array.isArray(d) ? d : (d.list || d.List || d.offers || d.Offers || []);
        console.log("DIAG", u.replace(/https:\/\/[^/]+/, ""), "→ claves", Object.keys(d || {}).slice(0, 12).join(","), "· total", d.total ?? d.Total, "· lista", l.length, "·", JSON.stringify(l.slice(0, 1)).slice(0, 500)); }
      catch (e) { console.log("DIAG", u.replace(/https:\/\/[^/]+/, ""), "→", e.message.slice(0, 250)); }
    }
    const j = await llamar(`${PRODUCTOS}?culture=es-CO&limit=100&page=0&myProducts=true`, tk);
    console.log("DIAG ejemplo producto propio:", JSON.stringify((j.data.list || [])[0]).slice(0, 900));
  }
  const ps = await productos(tk);
  const filas = ps.map(p => ({ ...p, ...enlazar(p) }));
  const cambios = [], iguales = [], sinExcel = [], sinEnlace = [], retenidos = [];
  for (const f of filas) {
    if (!f.k) { sinEnlace.push(f); continue; }
    const o = objetivo(f.k);
    if (o === null) { sinExcel.push(f); continue; }
    if (f.stock === o) { iguales.push(f); continue; }
    if (o < (f.stock || 0) || aprobada(f.ean, o)) { cambios.push({ ...f, nuevo: o }); continue; }
    const antes = stockPrevio && f.k !== "CERO" ? stockPrevio[f.k] : undefined;
    const llego = (llegadosAhora.has(f.k) && !llegadosAntes.has(f.k)) || (antes !== undefined && Number(antes) < 0);
    const corrigio = antes !== undefined && Math.max(0, Number(antes) || 0) === (f.stock || 0);
    if (corrigio && !llego) cambios.push({ ...f, nuevo: o });
    else retenidos.push({ ...f, nuevo: o, porque: llego ? "llegó (importación o devuelto)" : "Éxito tiene menos: ¿venta de Éxito sin anotar?" });
  }
  // sin precio no se puede enviar (Éxito lo exige): se deja en el informe
  const sinPrecio = cambios.filter(c => !(c.precio > 0));
  let enviar = cambios.filter(c => c.precio > 0);
  if (SOLO) enviar = enviar.filter(c => sinCeros(c.ean) === sinCeros(SOLO));
  let envio = "";
  if (MODO === "real" && enviar.length) {
    const oferta = c => {
      const o = { EAN: c.ean, Stock: String(c.nuevo), Price: c.precio.toFixed(2), IsUpdatedStock: 1 };
      if (c.descuento > 0 && c.descuento < c.precio) o.DiscountPrice = c.descuento.toFixed(2);
      return o;
    };
    for (let i = 0; i < enviar.length; i += 100) {
      const j = await llamar(OFERTAS, tk, { method: "PATCH", body: JSON.stringify({ PriceApproval: 0, ListOffers: enviar.slice(i, i + 100).map(oferta) }) });
      envio += `Enviados ${Math.min(100, enviar.length - i)} cambios. Respuesta de Éxito: ${JSON.stringify(j).slice(0, 600)}\n`;
    }
    envio += "Éxito procesa por lotes: puede tardar hasta 4 horas en verse en la tienda.";
  }
  let md = `# Éxito · ${MODO === "real" ? "SINCRONIZACIÓN" : "PRUEBA (no se cambió nada)"}${SOLO ? " · solo EAN " + SOLO : ""}\n\n`;
  md += `Productos en Éxito: **${ps.length}** · enlazados con el Excel: **${cambios.length + iguales.length + sinExcel.length + retenidos.length}** · sin enlazar: **${sinEnlace.length}**\n\n`;
  if (envio) md += envio.replace(/\n/g, "\n\n") + "\n\n";
  md += `## Stock que ${MODO === "real" ? "se cambió" : "cambiaría"} (${enviar.length})\n\n| EAN | Producto | Excel | Stock Éxito | Stock nuevo | Precio que se reenvía | Precio descuento |\n|---|---|---|---|---|---|---|\n`;
  md += enviar.map(c => `| ${c.ean} | ${t(c.nombre)} | ${t(c.k)} (${c.como}) | ${c.stock ?? "?"} | **${c.nuevo}** | ${c.precio} | ${c.descuento > 0 && c.descuento < c.precio ? c.descuento : "—"} |`).join("\n") + "\n\n";
  if (sinPrecio.length) md += `## Sin precio en Éxito (${sinPrecio.length}) — no se pueden enviar\n\n` + sinPrecio.map(c => `- ${c.ean} · ${t(c.nombre)}`).join("\n") + "\n\n";
  md += `## ⏸️ Subidas de stock en espera de revisión (${retenidos.length}) — no se enviaron\n\n| EAN | Producto | Excel | Stock Éxito | Stock Excel | Motivo |\n|---|---|---|---|---|---|\n`;
  md += retenidos.map(c => `| ${c.ean} | ${t(c.nombre)} | ${t(c.k)} | ${c.stock ?? "?"} | **${c.nuevo}** | ${c.porque} |`).join("\n") + "\n\n";
  md += `## Sin enlazar (${sinEnlace.length}) — no se tocan\n\n| EAN | Producto | Stock | Precio | Sugerencia |\n|---|---|---|---|---|\n`;
  md += sinEnlace.map(c => `| ${c.ean} | ${t(c.nombre)} | ${c.stock ?? "?"} | ${c.precio} | ${c.sugerido ? t(c.sugerido) + " (dudoso)" : "—"} |`).join("\n") + "\n\n";
  if (sinExcel.length) md += `## Enlazados pero ya no están en el Excel (${sinExcel.length}) — no se tocan\n\n` + sinExcel.map(c => `- ${c.ean} · ${t(c.nombre)} → ${t(c.k)}`).join("\n") + "\n\n";
  md += `## Ya iguales (${iguales.length})\n\n` + iguales.map(c => `- ${t(c.nombre)}: ${c.stock}`).join("\n") + "\n";
  fs.mkdirSync(path.join(RAIZ, "marketplaces", "informes"), { recursive: true });
  fs.writeFileSync(path.join(RAIZ, "marketplaces", "informes", "exito.md"), md);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  console.log(md);
  console.log("DATOS_EXITO " + JSON.stringify(filas.map(c => [c.ean, c.nombre, c.stock, c.precio, c.descuento, c.k || null, c.sugerido || null])));
})().catch(e => { console.error("ERROR:", e.message); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, "# Éxito · ERROR\n\n" + e.message + "\n"); process.exit(1); });
