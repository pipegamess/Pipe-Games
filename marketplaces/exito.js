// Sincroniza el STOCK del Excel (stock.json) con el Marketplace Éxito (Seller Center, API developers.exito.com).
// Solo cambia la cantidad; Éxito exige mandar el precio en cada envío, así que se reenvía EL MISMO precio
// (y precio con descuento) que tiene la oferta en Éxito.
// OFERTAS (15-dic-2026): la API de Éxito no deja consultar las ofertas puestas sobre productos de otros vendedores.
//   Sus precios salen de marketplaces/precios-exito.json (leído del Seller Center); los 25 productos propios se leen
//   en vivo por la API. El último stock enviado a cada oferta queda en marketplaces/estado-exito.json.
//   Se resta lo vendido en cualquier plataforma que el Excel aún no anotó (pedidos del Worker, como ML y Falabella).
//   Si un producto del Excel tiene varias ofertas en Éxito, se ajusta la que tiene unidades (o la primera) y las demás
//   quedan en 0 (regla de Felipe: la oferta en 0 se deja quieta).
//
// Uso (GitHub Actions):  MODO=prueba node marketplaces/exito.js   → solo informe, no cambia nada
//                        MODO=real   node marketplaces/exito.js   → envía los cambios de stock
//                        SOLO_EAN=770...  → (opcional) en modo real envía solo ese producto (primera prueba)
// Secretos: EXITO_USERNAME, EXITO_PASSWORD, EXITO_API_KEY (los entrega Éxito; no son públicos). EXITO_LOGIN_URL es opcional.
//
// Enlace con el Excel: 1) marketplaces/mapa-exito.json { "EAN": "LLAVE|CONSOLA" | "CERO" | "NO" (no se toca) }  2) código de barras.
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
const vigentes = new Set((actual.listado || []).map(x => x[0]));   // nombres actuales (hoja LISTADO)
const codigos = leer("marketplaces/codigos.json", {});
const mapa = leer("marketplaces/mapa-exito.json", {});
const preciosArchivo = leer("marketplaces/precios-exito.json", { ofertas: [] }).ofertas || [];
const estado = leer("marketplaces/estado-exito.json", {});
const aprobados = leer("marketplaces/aprobados-exito.json", {});
const HOY = new Date().toISOString().slice(0, 10);
// 22-dic-2026 (Felipe): Éxito también se descuenta con cada venta de Mercado Libre / Falabella, sin esperar a que se guarde
// el Excel. En esas corridas (aviso "pedido-nuevo" del Worker) SOLO se baja stock; las subidas esperan al Excel.
const POR_PEDIDO = process.env.EVENTO === "repository_dispatch";
// lo que se bajó por una venta sin anotar: { EAN: { de, a, f } }. Si esa venta se cancela, al guardar el Excel vuelve a su stock.
const porVenta = estado._porVenta || {};
const porVentaAntes = JSON.stringify(porVenta);
const estadoAntes = JSON.stringify(estado);
// 28-dic-2026: último stock del Excel visto (_x) y subidas en espera (_sub), para que el Excel mande también al subir
const xVisto = estado._x || {}, subidas = estado._sub || {};
const vendidosSinEnlace = new Set();   // EAN con una venta de Éxito sin anotar y sin enlazar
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
  for (let page = 0; page < 200; page++) {   // Éxito numera las páginas desde 0
    const j = await llamar(`${PRODUCTOS}?culture=es-CO&limit=100&page=${page}&myProducts=true`, tk);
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
  const m = mapa[p.ean] || mapa[sinCeros(p.ean)] || mapa[String(sinCeros(p.ean)).padStart(13, "0")];
  if (m === "NO") return { k: null, porque: "marcado NO en mapa-exito.json (no se toca)" };
  if (m === "CERO") return { k: "CERO", como: "no lo tengo" };
  if (m) return { k: m, como: "mapa" };
  const c = porCodigo[sinCeros(p.ean)];
  if (c && /CONSOLA/.test(norm(p.nombre)) !== /^CONSOLA/.test(c)) return { k: null, sugerido: c, dudoso: true };
  if (c && !vigentes.has(c)) return { k: null, sugerido: c, porque: "el código de barras apunta a un nombre que ya no está en LISTADO" };
  if (c) return { k: c, como: "código" };
  return { k: null };
}
let pend = {};
const objetivo = k => { if (k === "CERO") return 0; const v = stock[k]; return v === undefined ? null : Math.max(0, (Number(v) || 0) - (pend[k] || 0)); };

(async () => {
  const t = s => String(s).replace(/\|/g, "/");
  if (!USUARIO || !CLAVE || !APIKEY || !LOGIN) {
    const md = "# Éxito · pendiente\n\nFaltan los secretos EXITO_USERNAME, EXITO_PASSWORD o EXITO_API_KEY en GitHub (los entrega Éxito). No se hizo nada.\n";
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
    console.log(md); return;
  }
  const tk = await token();
  const propios = await productos(tk);
  // pedidos sin anotar en el Excel (Mercado Libre, Falabella y Éxito): se restan, como en las otras plataformas
  let avisoPend = "";
  try {
    const { enlazarML, pedidosSinAnotar } = require("./comun");
    // enlaza aquí mismo los pedidos nuevos (mismas reglas que falabella.js), sin depender de que otra corrida los enlace antes
    const mapaML = leer("marketplaces/mapa-ml.json", {}), mapaFA = leer("marketplaces/mapa-falabella.json", {});
    const porSku = {};
    for (const [k, l] of Object.entries(leer("marketplaces/precios-falabella.json", {}).productos || {})) for (const x of l) porSku[x.sku] = k;
    for (const [s, k] of Object.entries(mapaFA)) if (k === "CERO") delete porSku[s]; else porSku[s] = k;
    const r = await pedidosSinAnotar({
      enlaceML: (ref, v, titulo) => { const m = mapaML[ref + "/" + v] || mapaML[ref]; return m === "NO" ? null : m || enlazarML(titulo).k; },
      enlaceFA: sku => porSku[sku] || null });
    pend = r.pend || {}; if (r.error) avisoPend = r.error;
    for (const p of r.pedidos || []) if (p.canal === "EX" && !p.anotado && p.estado !== "cancelled") p.items.forEach((it, i) => { if (!(p.llaves || [])[i]) vendidosSinEnlace.add(sinCeros(it.ref)); });
  } catch (e) { avisoPend = e.message; }
  // todas las ofertas: las del archivo de precios + las propias (en vivo: stock y precio reales)
  const porEan = {};
  for (const o of preciosArchivo) porEan[sinCeros(o.ean)] = { ean: o.ean, nombre: o.nombre || "", precio: Number(o.p) || 0, descuento: Number(o.d) || 0,
    stock: estado[o.ean] !== undefined ? Number(estado[o.ean]) : Number(o.stock), enVivo: false };
  for (const p of propios) porEan[sinCeros(p.ean)] = { ...p, precio: p.precio || (porEan[sinCeros(p.ean)] || {}).precio || 0,
    descuento: p.descuento || (porEan[sinCeros(p.ean)] || {}).descuento || 0, enVivo: p.stock !== null };
  const ps = Object.values(porEan);
  let filas = ps.map(p => ({ ...p, ...enlazar(p) }));
  // varias ofertas del mismo producto del Excel: solo una lleva el stock (la que tiene unidades); las demás, a 0
  // Excepción (20-dic-2026, Felipe): productos que deben quedar con TODAS sus ofertas activas, cada una con el stock del Excel
  const AMBAS_OFERTAS = new Set(["CONSOLASWITCH2SPORTSRESORT3MESESONLINE|SWITCH2"]);
  const grupos = {};
  for (const f of filas) if (f.k && f.k !== "CERO") (grupos[f.k] = grupos[f.k] || []).push(f);
  for (const g of Object.values(grupos)) if (g.length > 1) {
    g.sort((a, b) => (b.stock || 0) - (a.stock || 0) || (b.enVivo - a.enVivo));
    for (const f of g.slice(1)) { f.secundaria = true; if (!(f.stock > 0)) { f.k = null; f.quieta = true; } }
  }
  const quietas = filas.filter(f => f.quieta).length;
  filas = filas.filter(f => !f.quieta);
  // PROTECCIÓN DE PRECIO (20-dic-2026, Felipe: "eso no debe volver a pasar"): si un producto del Excel tiene varias
  // ofertas en Éxito y una está más barata que la más cara (más de 3 %), esa oferta queda en 0 unidades hasta que
  // Felipe iguale el precio, y se avisa por ntfy. Pasó con la Switch 2 Sports Resort: una oferta a $1.959.990 y la
  // otra a $2.375.990; se vendió la barata.
  const precioReal = f => (f.descuento > 0 && f.descuento < f.precio ? f.descuento : f.precio) || 0;
  const bloqueoPrecio = new Set(), avisosPrecio = [];
  let avisosAntes = {}; try { avisosAntes = JSON.parse(fs.readFileSync(path.join(RAIZ, "marketplaces", "avisos-exito.json"), "utf8")); } catch {}
  const bloqueadosAntes = new Set(avisosAntes.bloqueados || []);   // al igualar el precio, vuelven solas a su stock
  const gruposVivos = {};
  for (const f of filas) if (f.k && f.k !== "CERO") (gruposVivos[f.k] = gruposVivos[f.k] || []).push(f);
  for (const [k, g] of Object.entries(gruposVivos)) if (g.length > 1) {
    const mayor = Math.max(...g.map(precioReal));
    for (const f of g) if (mayor > 0 && precioReal(f) > 0 && precioReal(f) < mayor * 0.97) {
      bloqueoPrecio.add(f.ean);
      avisosPrecio.push(`${f.nombre} (EAN ${f.ean}): $${Math.round(precioReal(f)).toLocaleString("es-CO")} y la otra oferta está en $${Math.round(mayor).toLocaleString("es-CO")}`);
    }
  }
  const cambios = [], iguales = [], sinExcel = [], sinEnlace = [], retenidos = [];
  for (const f of filas) {
    if (!f.k) { sinEnlace.push(f); continue; }
    const o0 = f.secundaria && !AMBAS_OFERTAS.has(f.k) ? 0 : objetivo(f.k);
    const o = bloqueoPrecio.has(f.ean) && o0 !== null ? 0 : o0;
    if (o === null) { sinExcel.push(f); continue; }
    if (o <= (f.stock || 0)) delete subidas[f.ean];
    if (f.stock === o) {
      if (!POR_PEDIDO && !avisoPend && !(pend[f.k] > 0)) delete porVenta[f.ean];   // venta ya anotada en el Excel: no hay nada que devolver
      iguales.push(f); continue;
    }
    if (POR_PEDIDO && o > (f.stock || 0)) { retenidos.push({ ...f, nuevo: o, porque: "subida: espera a que se guarde el Excel" }); continue; }
    if (o < (f.stock || 0) || aprobada(f.ean, o) || (bloqueadosAntes.has(f.ean) && !bloqueoPrecio.has(f.ean))) { cambios.push({ ...f, nuevo: o }); continue; }
    const antes = stockPrevio && f.k !== "CERO" ? stockPrevio[f.k] : undefined;
    const llego = (llegadosAhora.has(f.k) && !llegadosAntes.has(f.k)) || (antes !== undefined && Number(antes) < 0);
    const corrigio = antes !== undefined && Math.max(0, Number(antes) || 0) === (f.stock || 0);
    const v = porVenta[f.ean];
    const cancelada = !!v && !avisoPend && f.stock === v.a && o <= v.de;   // se bajó por una venta que se canceló
    if ((corrigio || cancelada) && !llego) { cambios.push({ ...f, nuevo: o }); continue; }
    if (llego) { retenidos.push({ ...f, nuevo: o, porque: "llegó (importación o devuelto)" }); continue; }
    // el Excel manda también al subir (28-dic-2026): ver motivoEspera en comun.js
    const xa = xVisto[f.k] !== undefined ? xVisto[f.k] : antes;
    const e = subidas[f.ean] = subidas[f.ean] || {};
    const espera = require("./comun").motivoEspera(e, { cur: f.stock || 0, obj: o, subio: xa !== undefined && Number(xa) >= 0 && Number(stock[f.k]) > Number(xa),
      bloqueo: avisoPend ? "no se pudieron leer los pedidos" : vendidosSinEnlace.has(sinCeros(f.ean)) ? "hay una venta de Éxito sin anotar" : "" });
    if (espera) retenidos.push({ ...f, nuevo: o, porque: espera });
    else cambios.push({ ...f, nuevo: o });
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
    for (const c of enviar) {
      estado[c.ean] = c.nuevo;
      const v = porVenta[c.ean];
      if (c.k !== "CERO" && pend[c.k] > 0 && c.nuevo < c.stock) porVenta[c.ean] = { de: v && v.a === c.stock ? v.de : c.stock, a: c.nuevo, f: HOY };
      else if (v && pend[c.k] > 0) porVenta[c.ean] = { ...v, a: c.nuevo };
      else delete porVenta[c.ean];
    }
  }
  if (MODO === "real" && !SOLO) {
    if (!POR_PEDIDO) for (const f of filas) if (f.k && f.k !== "CERO" && stock[f.k] !== undefined) xVisto[f.k] = Number(stock[f.k]);
    estado._x = xVisto;
    if (Object.keys(subidas).length) estado._sub = subidas; else delete estado._sub;
  }
  if (MODO === "real" && (enviar.length || JSON.stringify(porVenta) !== porVentaAntes || JSON.stringify(estado) !== estadoAntes)) {
    if (Object.keys(porVenta).length) estado._porVenta = porVenta; else delete estado._porVenta;
    fs.writeFileSync(path.join(RAIZ, "marketplaces", "estado-exito.json"), JSON.stringify(estado, null, 1) + "\n");
  }
  let md = `# Éxito · ${MODO === "real" ? "SINCRONIZACIÓN" : "PRUEBA (no se cambió nada)"}${SOLO ? " · solo EAN " + SOLO : ""}\n\n`;
  md += `Ofertas en Éxito: **${ps.length}** (${propios.length} productos propios en vivo; el resto con los precios de precios-exito.json) · enlazadas con el Excel: **${cambios.length + iguales.length + sinExcel.length + retenidos.length}** · sin enlazar: **${sinEnlace.length}** · ofertas repetidas en 0 que se dejan quietas: ${quietas}\n\n`;
  md += `Pedidos sin anotar en el Excel que se restan: ${Object.entries(pend).map(([k, n]) => `${t(k)} −${n}`).join(", ") || "ninguno"}${avisoPend ? " (⚠️ " + avisoPend + ")" : ""}\n\n`;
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
  // Ofertas sin enlazar con el Excel que tienen unidades: la sincronización no las controla (así se vendió la Switch 2)
  const sueltas = sinEnlace.filter(f => (f.stock || 0) > 0);
  const avisosSueltas = sueltas.map(f => `${f.nombre} (EAN ${f.ean}): ${f.stock} und` + (f.sugerido ? ` · ¿es ${f.sugerido}?` : ""));
  if (avisosPrecio.length) md = md.replace("## Stock que", `## ⚠️ Ofertas repetidas con precio más bajo — quedan en 0 hasta igualar el precio (${avisosPrecio.length})\n\n` + avisosPrecio.map(x => "- " + t(x)).join("\n") + "\n\n## Stock que");
  if (avisosSueltas.length) md = md.replace("## Stock que", `## ⚠️ Ofertas sin enlazar con unidades — la sincronización no las controla (${avisosSueltas.length})\n\n` + avisosSueltas.map(x => "- " + t(x)).join("\n") + "\n\n## Stock que");
  if (MODO === "real" && process.env.NTFY_TEMA) {
    const archivo = path.join(RAIZ, "marketplaces", "avisos-exito.json");
    const antes = avisosAntes;
    const ahora = { precio: avisosPrecio.slice().sort(), sueltas: sueltas.map(f => f.ean + ":" + f.stock).sort(), bloqueados: [...bloqueoPrecio].sort() };
    const msg = [];
    if (avisosPrecio.length && JSON.stringify(ahora.precio) !== JSON.stringify(antes.precio || [])) msg.push("PRECIO MÁS BAJO en una oferta repetida (quedó en 0 und hasta que iguales el precio en Éxito):\n" + avisosPrecio.join("\n"));
    if (sueltas.length && JSON.stringify(ahora.sueltas) !== JSON.stringify(antes.sueltas || [])) msg.push("OFERTAS SIN ENLAZAR CON UNIDADES (no siguen el stock del Excel):\n" + avisosSueltas.join("\n"));
    if (msg.length) await fetch("https://ntfy.sh/", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ topic: process.env.NTFY_TEMA, title: "⚠️ Éxito: revisar ofertas", message: msg.join("\n\n").slice(0, 3800), priority: 4, tags: ["warning"] }) }).catch(() => {});
    fs.writeFileSync(archivo, JSON.stringify(ahora, null, 1) + "\n");
  }
  fs.mkdirSync(path.join(RAIZ, "marketplaces", "informes"), { recursive: true });
  fs.writeFileSync(path.join(RAIZ, "marketplaces", "informes", "exito.md"), md);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  console.log(md);
  console.log("DATOS_EXITO " + JSON.stringify(filas.map(c => [c.ean, c.nombre, c.stock, c.precio, c.descuento, c.k || null, c.sugerido || null])));
})().catch(e => { console.error("ERROR:", e.message); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, "# Éxito · ERROR\n\n" + e.message + "\n"); process.exit(1); });
