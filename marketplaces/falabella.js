// Sincroniza el STOCK del Excel (stock.json) con Falabella Seller Center (Colombia).
// Solo cambia la cantidad disponible; los precios no se tocan.
//
// Uso (GitHub Actions):  MODO=prueba node marketplaces/falabella.js   → solo informe, no cambia nada
//                        MODO=real   node marketplaces/falabella.js   → envía los cambios de stock
// Secretos: FALABELLA_USER_ID (correo del usuario de Seller Center) y FALABELLA_API_KEY.
//
// Cómo se enlaza cada producto de Falabella con el Excel (en este orden):
//   1. marketplaces/mapa-falabella.json  { "SELLERSKU": "LLAVE|CONSOLA" }  (manual; manda sobre todo)
//      "CERO" = Felipe confirmó que no lo tiene: se publica en 0
//   2. Código de barras: el EAN/UPC del producto en Falabella = código de barras del Excel (codigos.json)
//   3. Sugerencia por nombre y consola: NO se sincroniza, solo aparece en el informe para confirmarla
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const RAIZ = path.join(__dirname, "..");
const API = "https://sellercenter-api.falabella.com/";
const PAIS = "FACO";
const MODO = (process.env.MODO || "prueba").toLowerCase();
const USER = process.env.FALABELLA_USER_ID || "";
const KEY = process.env.FALABELLA_API_KEY || "";

const leer = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(RAIZ, f), "utf8")); } catch { return d; } };
const actual = leer("stock.json", {});
const stock = actual.productos || {};
// versión anterior de stock.json (el guardado anterior del Excel), para saber qué cambió en el Excel
let previo = {};
try {
  const h = require("child_process").execSync("git log -2 --format=%H -- stock.json", { cwd: RAIZ }).toString().trim().split("\n")[1];
  if (h) previo = JSON.parse(require("child_process").execSync(`git show ${h}:stock.json`, { cwd: RAIZ, maxBuffer: 1e8 }).toString());
} catch { previo = {}; }
const stockPrevio = previo.productos || null;
const llaves = l => new Set((l || []).map(x => x[0]));
const llegadosAntes = llaves(previo.llegados), llegadosAhora = llaves(actual.llegados);
const codigos = leer("marketplaces/codigos.json", {});
const mapa = leer("marketplaces/mapa-falabella.json", {});
// subidas de stock aprobadas juntos (precio revisado): { "SKU Falabella": { "stock": n, "vence": "aaaa-mm-dd" } }
const aprobados = leer("marketplaces/aprobados-falabella.json", {});
const HOY = new Date().toISOString().slice(0, 10);
const aprobada = (sku, n) => { const a = aprobados[sku]; return !!a && n <= Number(a.stock) && (!a.vence || a.vence >= HOY); };

// --- firma de Falabella: HMAC-SHA256 de los parámetros ordenados por nombre y codificados ---
const enc = s => encodeURIComponent(s).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
function url(accion, extra = {}) {
  const p = { Action: accion, Format: "JSON", Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00"), UserID: USER, Version: "1.0", ...extra };
  const cadena = Object.keys(p).sort().map(k => enc(k) + "=" + enc(String(p[k]))).join("&");
  return API + "?" + cadena + "&Signature=" + crypto.createHmac("sha256", KEY).update(cadena).digest("hex");
}
async function llamar(accion, extra, cuerpo) {
  const r = await fetch(url(accion, extra), {
    method: cuerpo ? "POST" : "GET",
    headers: { "User-Agent": "PIPEGAMES/Node/20/PROPIA/" + PAIS, Accept: "application/json", ...(cuerpo ? { "Content-Type": "text/xml; charset=utf-8" } : {}) },
    body: cuerpo
  });
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { j = { texto: t.slice(0, 500) }; }
  if (!r.ok || j.ErrorResponse) {
    const e = j.ErrorResponse && j.ErrorResponse.Head;
    throw new Error(`Falabella ${accion} HTTP ${r.status}: ` + (e ? `${e.ErrorCode || ""} ${e.ErrorMessage || ""}` : JSON.stringify(j).slice(0, 300)));
  }
  return j;
}
const lista = x => Array.isArray(x) ? x : x ? [x] : [];

// precio publicado: el especial (oferta) si esta vigente hoy; si no, el normal
function precioDe(bu) {
  const n = v => { const x = Number(String(v ?? "").replace(/[^0-9.]/g, "")); return isFinite(x) && x > 0 ? Math.round(x) : null; };
  const precio = n(bu.Price);
  const oferta = n(bu.SpecialPrice);
  const hoy = new Date().toISOString().slice(0, 10);
  const desde = String(bu.SpecialFromDate || "").slice(0, 10), hasta = String(bu.SpecialToDate || "").slice(0, 10);
  const vigente = oferta && (!desde || desde <= hoy) && (!hasta || hasta >= hoy);
  return { precio, oferta: vigente ? oferta : null, publicado: vigente ? oferta : precio };
}
let ejemploBU = false;

// --- productos de Falabella ---
async function productos() {
  const todos = [];
  for (let off = 0; off < 20000; off += 500) {
    const j = await llamar("GetProducts", { Filter: "all", Limit: "500", Offset: String(off) });
    const body = (j.SuccessResponse && j.SuccessResponse.Body) || {};
    const ps = lista(body.Products && (body.Products.Product || body.Products));
    todos.push(...ps);
    if (ps.length < 500) break;
  }
  return todos.map(p => {
    const bus = lista(p.BusinessUnits && (p.BusinessUnits.BusinessUnit || p.BusinessUnits));
    const bu = bus.find(b => String(b.OperatorCode || "").toUpperCase() === PAIS) || bus[0] || {};
    if (!ejemploBU) { ejemploBU = true; console.log("BU_EJEMPLO " + JSON.stringify(bu)); }
    const num = v => (v === undefined || v === null || v === "") ? null : Number(v);
    return {
      sku: String(p.SellerSku || ""), nombre: String(p.Name || ""),
      ean: String(p.ProductId || p.Ean || p.GlobalIdentifier || "").replace(/\D/g, ""),
      stock: num(bu.Stock !== undefined ? bu.Stock : (bu.Quantity !== undefined ? bu.Quantity : p.Quantity)),
      estado: String(bu.Status || p.Status || ""),
      ...precioDe(bu)
    };
  });
}

// --- enlace con el Excel ---
const sinCeros = c => String(c || "").replace(/\D/g, "").replace(/^0+/, "");
const porCodigo = {};
for (const [k, cs] of Object.entries(codigos)) for (const c of cs) porCodigo[sinCeros(c)] = k;
const norm = t => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/[^A-Z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
const platDe = t => { const n = " " + norm(t) + " "; return / (SWITCH 2|SW2|NS2) /.test(n) ? "SWITCH2" : / (SWITCH|NINTENDO SWITCH) /.test(n) ? "SWITCH" : / PS5 |PLAYSTATION 5/.test(n) ? "PS5" : / PS4 |PLAYSTATION 4/.test(n) ? "PS4" : ""; };
const RUIDO = new Set(["PS4", "PS5", "PLAYSTATION", "NINTENDO", "SWITCH", "2", "4", "5", "JUEGO", "VIDEOJUEGO", "FISICO", "NUEVO", "SELLADO", "PARA", "DE", "EL", "LA", "THE", "EDICION", "EDITION", "STANDARD", "ESTANDAR"]);
const tokens = t => new Set(norm(t).split(" ").filter(w => w && !RUIDO.has(w)));
const claves = Object.keys(stock);
function sugerir(p) {
  const pl = platDe(p.nombre), a = tokens(p.nombre);
  let mejor = null;
  for (const k of claves) {
    const [n, kp] = k.split("|");
    if (pl && kp !== pl) continue;
    // la llave del Excel no tiene espacios: se compara contra el nombre de Falabella sin espacios
    const junto = norm(p.nombre).replace(/ /g, "");
    let s = 0;
    if (n.length >= 6 && junto.includes(n)) s = 0.9 + Math.min(n.length, 40) / 400;
    else { const b = [...a].filter(w => n.includes(w)).length; s = a.size ? b / a.size * 0.8 : 0; }
    if (!mejor || s > mejor.s) mejor = { k, s };
  }
  return mejor && mejor.s >= 0.6 ? mejor.k : null;
}
function enlazar(p) {
  if (mapa[p.sku] === "CERO") return { k: "CERO", como: "no lo tengo" };   // confirmado: no hay unidades → stock 0
  if (mapa[p.sku]) return { k: mapa[p.sku], como: "mapa" };
  const c = porCodigo[sinCeros(p.ean)] || porCodigo[sinCeros(p.sku)];
  // protección: un combo de consola puede traer el código del juego incluido (o al revés): no se enlaza solo
  if (c && /CONSOLA/.test(norm(p.nombre)) !== /^CONSOLA/.test(c)) return { k: null, sugerido: c, dudoso: true };
  if (c) return { k: c, como: "código" };
  return { k: null, sugerido: sugerir(p) };
}
// stock a publicar: todo el stock del Excel (en importación o devuelto = 0).
// Bajadas: siempre. Subidas: el Excel manda, salvo lo que llega (importación/devuelto), que espera revisión de precio,
// y una venta de Falabella que todavía no está anotada en el Excel (Falabella bajó sola).
// pedidos de Mercado Libre y Falabella que el Excel aún no anotó: se restan (stock real) para no vender dos veces la misma unidad
let pendientes = { pend: {}, sinEnlace: [] };
const objetivo = k => { if (k === "CERO") return 0; const v = stock[k]; return v === undefined ? null : Math.max(0, (Number(v) || 0) - (pendientes.pend[k] || 0)); };

// Pedidos de Falabella de los últimos 2 días con lo que te queda (−2% impuesto, −15% comisión, −envío)
async function enviarPedidosFA() {
  const CLAVE = process.env.ML_WORKER_CLAVE || "";
  if (!CLAVE) return "sin ML_WORKER_CLAVE";
  const desde = new Date(Date.now() - 2 * 864e5).toISOString().replace(/\.\d{3}Z$/, "+00:00");
  const b = (await llamar("GetOrders", { CreatedAfter: desde, Limit: "100" })).SuccessResponse.Body || {};
  const os = lista(b.Orders && (b.Orders.Order || b.Orders)).map(x => (x && x.Order) || x);
  if (!os.length) return "sin pedidos";
  const items = {};
  for (const o of os) {   // de a un pedido (GetOrderItems)
    const bi = (await llamar("GetOrderItems", { OrderId: String(o.OrderId) })).SuccessResponse.Body || {};
    items[o.OrderId] = lista(bi.OrderItems && (bi.OrderItems.OrderItem || bi.OrderItems)).map(x => (x && x.OrderItem) || x);
  }
  const N = t => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();
  const pedidos = os.map(o => {
    const its = items[o.OrderId] || [];
    // transportadora del pedido: ibis / servientrega; cualquier otra = Falabella Directo (lo lleva Esneyder)
    const prov = N(its.map(x => x.ShipmentProvider).join(" "));
    const plataforma = /SERVIENTREGA/.test(prov) ? "FALABELLA SERVIENTREGA" : /IBIS/.test(prov) ? "FALABELLA IBIS" : "FALABELLA DIRECTO ESNEYDER";
    const envio = /DIRECTO/.test(plataforma) ? 10000 : 8800;
    const lineas = its.filter(x => !/CANCEL/.test(N(x.Status))).map(x => ({ ref: String(x.Sku || ""), titulo: x.Name, cant: 1, unit: Number(x.PaidPrice || x.ItemPrice) || 0 }));
    const bruto = lineas.reduce((a, x) => a + x.unit, 0);
    const neto = Math.round(bruto - bruto * 0.02 - bruto * 0.15 - (lineas.length ? envio : 0));
    const estados = lista(o.Statuses && (o.Statuses.Status || o.Statuses)).map(x => x && typeof x === "object" ? Object.values(x).join(",") : String(x)).join(",");
    return { id: "FA-" + o.OrderId, fecha: new Date(String(o.CreatedAt).replace(" ", "T") + "-05:00").toISOString(),
      estado: !lineas.length ? "cancelled" : estados || "pending", items: lineas,
      cliente: [o.CustomerFirstName, o.CustomerLastName].filter(Boolean).join(" "), plataforma, neto,
      detalle: `Falabella pedido ${o.OrderNumber || o.OrderId}: venta $${bruto} − impuesto 2% − comisión 15% − envío $${envio} = $${neto}` };
  });
  if (!enviarPedidosFA.mostrado) { enviarPedidosFA.mostrado = true; console.log("ENVIO_FA_EJEMPLO " + JSON.stringify(its0(items))); }
  const r = await fetch("https://skydropx-pipegames.pipe-games22.workers.dev/sync/pedidos-fa", { method: "POST", headers: { "Content-Type": "application/json", "X-Clave": CLAVE }, body: JSON.stringify({ pedidos }) });
  const j = await r.json().catch(() => ({}));
  return { pedidos: pedidos.length, nuevos: j.nuevos, error: j.error };
}
// campos de envío del primer ítem (para confirmar cómo Falabella dice Ibis / Servientrega / Directo; sin datos del cliente)
const its0 = items => { const x = Object.values(items)[0]; const i = x && x[0] || {}; return { ShipmentProvider: i.ShipmentProvider, ShippingProviderType: i.ShippingProviderType, ShippingType: i.ShippingType, DeliveryType: i.DeliveryType, Status: i.Status }; };

// Pedidos ENTREGADOS de Mercado Libre y Falabella (últimos 45 días) → Worker (privado/entregados).
// La macro del Excel los usa para pasar ENVIADO → ENTREGADO. En el registro solo se muestran cantidades.
async function enviarEntregas() {
  const CLAVE = process.env.ML_WORKER_CLAVE || "";
  if (!CLAVE) return "sin ML_WORKER_CLAVE";
  const W = "https://skydropx-pipegames.pipe-games22.workers.dev/sync/entregados";
  const g = await (await fetch(W, { headers: { "X-Clave": CLAVE } })).json();
  const conocidos = new Set(g.ids || []);
  const sinComprador = g.sinComprador || [];
  const dia = iso => new Date(Date.parse(iso) - 5 * 3600e3).toISOString().slice(0, 10);   // fecha en hora Colombia
  const nuevos = {}; const res = { ml: 0, fa: 0, errores: [], conocidos: conocidos.size, vistosML: 0, entregadosML: 0, vistosFA: 0 };
  // Mercado Libre: etiqueta "delivered" del pedido; el nombre sale del envío (quien recibe)
  try {
    const { ml } = require("./comun");
    const yo = await ml("/users/me");
    const desde = new Date(Date.now() - 75 * 864e5).toISOString().slice(0, 10) + "T00:00:00.000-05:00";
    for (let off = 0; off < 2000; off += 50) {
      const r = await ml(`/orders/search?seller=${yo.id}&order.date_created.from=${encodeURIComponent(desde)}&sort=date_desc&limit=50&offset=${off}`);
      if (off === 0) res.totalML = r.paging && r.paging.total;
      for (const o of r.results || []) {
        res.vistosML++; if ((o.tags || []).includes("delivered")) res.entregadosML++;
        const id = "ML-" + o.id;
        if (conocidos.has(id) || nuevos[id] || !(o.tags || []).includes("delivered")) continue;
        let n = "";
        if (o.shipping && o.shipping.id) try { const sh = await ml("/shipments/" + o.shipping.id); n = (sh.destination && sh.destination.receiver_name) || (sh.receiver_address && sh.receiver_address.receiver_name) || ""; } catch {}
        nuevos[id] = { c: "ML", f: dia(o.date_created), n }; res.ml++;
      }
      if ((r.results || []).length < 50) break;
    }
  } catch (e) { res.errores.push("ML: " + e.message); }
  // Falabella: pedidos entregados, por tramos de 7 días (con un rango largo Falabella devuelve solo una parte)
  try {
    const iso = t => new Date(t).toISOString().replace(/\.\d{3}Z$/, "+00:00");
    for (let fin = Date.now(); fin > Date.now() - 75 * 864e5; fin -= 7 * 864e5) {
      const ini = fin - 7 * 864e5;
      for (let off = 0; off < 1000; off += 100) {
        const b = (await llamar("GetOrders", { CreatedAfter: iso(ini), CreatedBefore: iso(fin), Limit: "100", Offset: String(off) })).SuccessResponse.Body || {};
        const todos = lista(b.Orders && (b.Orders.Order || b.Orders)).map(x => (x && x.Order) || x);
        res.vistosFA += todos.length;
        for (const o of todos) {
          const st = lista(o.Statuses && (o.Statuses.Status || o.Statuses)).map(x => x && typeof x === "object" ? Object.values(x).join(",") : String(x)).join(",");
          if (!/delivered/i.test(st)) continue;
          const id = "FA-" + o.OrderId;
          if (conocidos.has(id) || nuevos[id]) continue;
          nuevos[id] = { c: "FA", f: String(o.CreatedAt).slice(0, 10), n: [o.CustomerFirstName, o.CustomerLastName].filter(Boolean).join(" ") }; res.fa++;
        }
        if (todos.length < 100) break;
      }
    }
  } catch (e) { res.errores.push("Falabella: " + e.message); }
  // nombre del comprador en Mercado Libre (datos de facturación del pedido): para los ya guardados y los nuevos
  const compradores = {}; res.compradores = 0;
  try {
    const { ml } = require("./comun");
    const ids = [...new Set([...sinComprador, ...Object.keys(nuevos).filter(id => id.startsWith("ML-"))])].slice(0, 400);
    for (const id of ids) {
      let nom = "";
      try {
        const bi = await ml(`/orders/${id.slice(3)}/billing_info`);
        const x = bi.billing_info || (bi.buyer && bi.buyer.billing_info) || bi;
        const ad = {}; for (const a of x.additional_info || []) ad[a.type] = a.value;
        nom = [ad.FIRST_NAME || x.name || "", ad.LAST_NAME || x.last_name || ""].join(" ").trim() || ad.BUSINESS_NAME || "";
      } catch (e) { if (!res.errorComprador) res.errorComprador = e.message.slice(0, 120); }
      if (nom) { compradores[id] = nom; res.compradores++; }
    }
  } catch (e) { res.errores.push("compradores: " + e.message); }
  if (Object.keys(nuevos).length || Object.keys(compradores).length) {
    const j = await (await fetch(W, { method: "POST", headers: { "Content-Type": "application/json", "X-Clave": CLAVE }, body: JSON.stringify({ nuevos, compradores }) })).json().catch(() => ({}));
    res.total = j.total; if (j.error) res.errores.push(j.error);
  }
  return res;
}

async function avisarAgotados() {
  const f = path.join(RAIZ, "marketplaces", "estado-agotados.json");
  let antes = null; try { antes = JSON.parse(fs.readFileSync(f, "utf8")); } catch {}
  const nombres = {}; for (const l of (actual.listado || []).concat(actual.llegados || [])) nombres[l[0]] = `${l[1]} (${l[2]})`;
  const ahora = {}, agotados = [];
  for (const k of Object.keys(stock)) {
    if (Number(stock[k]) < 0) continue;                 // en importación / devuelto: no cuenta
    const o = objetivo(k);
    ahora[k] = o;
    if (antes && antes[k] > 0 && o <= 0) agotados.push(k);
  }
  fs.writeFileSync(f, "{\n" + Object.keys(ahora).sort().map(k => JSON.stringify(k) + ":" + ahora[k]).join(",\n") + "\n}\n");
  // Lista para Claude Desktop (deja en 0 en Éxito los agotados): pendientes-exito.json lo escribe GitHub,
  // hechos-exito.json lo escribe Claude al terminar cada uno. Si el artículo vuelve a tener stock, sale de la lista.
  const fp = path.join(RAIZ, "marketplaces", "pendientes-exito.json");
  let pend = {}; try { pend = JSON.parse(fs.readFileSync(fp, "utf8")); } catch {}
  for (const k of Object.keys(pend)) if (!(k in ahora) || ahora[k] > 0) delete pend[k];
  if (antes) for (const k of Object.keys(ahora)) if (antes[k] > 0 && ahora[k] <= 0)
    pend[k] = { nombre: nombres[k] || k, ean: (leer("marketplaces/codigos.json", {})[k] || []).join(", "), desde: new Date().toISOString() };
  fs.writeFileSync(fp, JSON.stringify(pend, null, 1) + "\n");
  if (!antes) { console.log("Agotados: primera revisión, solo se guarda el estado."); return; }
  console.log("Agotados ahora: " + (agotados.length || "ninguno"));
  if (!agotados.length || !process.env.NTFY_TEMA) return;
  const texto = agotados.map(k => "• " + (nombres[k] || k) + ((pendientes.pend[k] || 0) > 0 ? " — vendido en Mercado Libre/Falabella" : "")).join("\n") + "\n\nPausarlo en Éxito.";
  await fetch("https://ntfy.sh/", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ topic: process.env.NTFY_TEMA, title: agotados.length === 1 ? "🔴 Agotado: pausar en Éxito" : `🔴 ${agotados.length} agotados: pausar en Éxito`,
      message: texto.slice(0, 900), priority: 4, tags: ["red_circle"]}) }).catch(() => {});
}

(async () => {
  if (!USER || !KEY) throw new Error("Faltan los secretos FALABELLA_USER_ID y FALABELLA_API_KEY en GitHub");
  const ps = await productos();
  const filas = ps.map(p => ({ ...p, ...enlazar(p) }));
  if (process.env.DIAG_ENTREGAS === "1") try {
    const desde = new Date(Date.now() - 20 * 864e5).toISOString().replace(/\.\d{3}Z$/, "+00:00");
    const cuenta = {};
    for (let off = 0; off < 1000; off += 100) {
      const b = (await llamar("GetOrders", { CreatedAfter: desde, Limit: "100", Offset: String(off) })).SuccessResponse.Body || {};
      const os = lista(b.Orders && (b.Orders.Order || b.Orders)).map(x => (x && x.Order) || x);
      for (const o of os) { const st = lista(o.Statuses && (o.Statuses.Status || o.Statuses)).map(x => x && typeof x === "object" ? Object.values(x).join(",") : String(x)).join(","); const k = String(o.CreatedAt).slice(0, 10) + " " + st; cuenta[k] = (cuenta[k] || 0) + 1; }
      if (os.length < 100) break;
    }
    console.log("DIAG_FA_ESTADOS " + JSON.stringify(Object.fromEntries(Object.entries(cuenta).sort())));
    const { ml } = require("./comun"); const yo = await ml("/users/me");
    const c2 = {}; const d2 = new Date(Date.now() - 20 * 864e5).toISOString().slice(0, 10) + "T00:00:00.000-05:00";
    for (let off = 0; off < 1000; off += 50) {
      const r = await ml(`/orders/search?seller=${yo.id}&order.date_created.from=${encodeURIComponent(d2)}&sort=date_desc&limit=50&offset=${off}`);
      for (const o of r.results || []) { const k = String(o.date_created).slice(0, 10) + " " + (o.tags || []).filter(t => /deliver|paid/.test(t)).join(","); c2[k] = (c2[k] || 0) + 1; }
      if ((r.results || []).length < 50) break;
    }
    console.log("DIAG_ML_ETIQUETAS " + JSON.stringify(Object.fromEntries(Object.entries(c2).sort())));
  } catch (e) { console.log("DIAG error " + e.message); }
  // pedidos entregados (una vez por hora: en la revisión de los primeros minutos de cada hora, o a mano)
  if (process.env.ENTREGAS === "1" || new Date().getUTCMinutes() < 6)
    try { console.log("Entregados enviados al Worker: " + JSON.stringify(await enviarEntregas())); }
    catch (e) { console.log("No se pudieron enviar los entregados: " + e.message); }
  // pedidos recientes de Falabella → al Worker (Falabella no deja consultarlos desde Cloudflare)
  try { console.log("Pedidos de Falabella enviados al Worker: " + JSON.stringify(await enviarPedidosFA())); }
  catch (e) { console.log("No se pudieron enviar los pedidos de Falabella: " + e.message); }
  {
    const { enlazarML, pedidosSinAnotar } = require("./comun");
    const mapaML = leer("marketplaces/mapa-ml.json", {});
    const porSku = {}; for (const f of filas) if (f.k && f.k !== "CERO") porSku[f.sku] = f.k;
    pendientes = await pedidosSinAnotar({
      enlaceML: (ref, v, titulo) => { const m = mapaML[ref + "/" + v] || mapaML[ref]; return m === "NO" ? null : m || enlazarML(titulo).k; },
      enlaceFA: sku => porSku[sku] || null });
  }
  // Aviso al celular cuando un artículo se AGOTA (Excel − ventas sin anotar llega a 0): para pausarlo a mano en Éxito,
  // que aún no tiene API. Estado en marketplaces/estado-agotados.json (último stock visto por artículo).
  if (MODO === "real") try { await avisarAgotados(); } catch (e) { console.log("No se pudo revisar agotados: " + e.message); }
  // precios publicados por producto del Excel (los lee el Excel para calcular el PRECIO VENTA de una venta de Falabella)
  const precios = {};
  for (const f of filas) {
    if (!f.k || f.k === "CERO" || !f.publicado) continue;
    (precios[f.k] = precios[f.k] || []).push({ sku: f.sku, publicado: f.publicado, precio: f.precio, oferta: f.oferta, estado: f.estado, stock: f.stock });
  }
  const lineas = Object.keys(precios).sort().map(k => JSON.stringify(k) + ":" + JSON.stringify(precios[k]));
  fs.writeFileSync(path.join(RAIZ, "marketplaces", "precios-falabella.json"),
    '{"actualizado":' + JSON.stringify(new Date().toISOString()) + ',"productos":{\n' + lineas.join(",\n") + "\n}}\n");
  const cambios = [], iguales = [], sinExcel = [], sinEnlace = [], retenidos = [];
  // Estado propio por SKU (no depende de qué push se procesó): f = stock que Falabella tiene por nosotros,
  // x = último stock del Excel visto, rev = subida por llegada (importación/devuelto) esperando revisión de precio.
  const est = leer("marketplaces/estado-falabella.json", {});
  let ventasRecientes = null;   // SKUs con pedidos en Falabella en los últimos 7 días (se consulta solo si hace falta)
  const huboVenta = async sku => {
    if (ventasRecientes === null) {
      ventasRecientes = new Set();
      try {
        const desde = new Date(Date.now() - 7 * 864e5).toISOString().replace(/\.\d{3}Z$/, "+00:00");
        const ids = [];
        for (let off = 0; off < 2000; off += 100) {
          const j = await llamar("GetOrders", { CreatedAfter: desde, Limit: "100", Offset: String(off) });
          const b = (j.SuccessResponse && j.SuccessResponse.Body) || {};
          const os = lista(b.Orders && (b.Orders.Order || b.Orders));
          ids.push(...os.map(o => o.OrderId).filter(Boolean));
          if (os.length < 100) break;
        }
        for (let i = 0; i < ids.length; i += 50) {
          const j = await llamar("GetMultipleOrderItems", { OrderIdList: "[" + ids.slice(i, i + 50).join(",") + "]" });
          const b = (j.SuccessResponse && j.SuccessResponse.Body) || {};
          for (const o of lista(b.Orders && (b.Orders.Order || b.Orders)))
            for (const it of lista(o.OrderItems && (o.OrderItems.OrderItem || o.OrderItems))) ventasRecientes.add(String(it.Sku || it.SellerSku || ""));
        }
        console.log(`Pedidos de Falabella (7 días): ${ids.length} · SKUs: ${[...ventasRecientes].join(", ")}`);
      } catch (e) { console.log("No se pudieron leer los pedidos de Falabella: " + e.message); ventasRecientes = "ERROR"; }
    }
    return ventasRecientes === "ERROR" ? true : ventasRecientes.has(String(sku));   // si no se pudo leer: por seguridad, se retiene
  };
  for (const f of filas) {
    if (!f.k) { sinEnlace.push(f); continue; }
    const o = objetivo(f.k);
    if (o === null) { sinExcel.push(f); continue; }
    const e = est[f.sku] = est[f.sku] || {};
    const xRaw = f.k === "CERO" ? 0 : Number(stock[f.k]);
    const fal = Math.max(0, f.stock || 0);
    // llegada: el Excel pasó de "en importación / devuelto" (-1) a tener unidades
    const xAntes = e.x !== undefined ? e.x : (stockPrevio && f.k !== "CERO" ? stockPrevio[f.k] : undefined);
    if (o > 0 && ((xAntes !== undefined && Number(xAntes) < 0) || (llegadosAhora.has(f.k) && !llegadosAntes.has(f.k) && e.x === undefined))) e.rev = true;
    if (o <= fal) e.rev = false;   // ya no hay subida pendiente
    e.x = xRaw;
    if (f.stock === o) { iguales.push(f); e.f = e.f === undefined ? fal : Math.min(e.f, fal); continue; }
    if (o < (f.stock || 0) || o === 0 || aprobada(f.sku, o)) { cambios.push({ ...f, nuevo: o }); e.f = o; if (aprobada(f.sku, o)) e.rev = false; continue; }   // bajadas: siempre
    // subida: el Excel manda, salvo (1) llegada sin revisar precio o (2) Falabella vendió sola y aún no está en el Excel
    if (e.rev) { retenidos.push({ ...f, nuevo: o, porque: "llegó (importación o devuelto): revisar precio" }); continue; }
    let vendio;
    if (e.f !== undefined) vendio = fal < e.f;                 // Falabella bajó por su cuenta desde lo que le enviamos
    else vendio = await huboVenta(f.sku);                       // sin historial: ¿hubo pedido de ese SKU en 7 días?
    if (!vendio) { cambios.push({ ...f, nuevo: o }); e.f = o; }
    else retenidos.push({ ...f, nuevo: o, porque: e.f !== undefined ? `Falabella bajó sola (${e.f} → ${fal}): ¿venta de Falabella sin anotar?` : "hubo pedido de Falabella en 7 días: ¿venta sin anotar?" });
  }
  if (MODO === "real") fs.writeFileSync(path.join(RAIZ, "marketplaces", "estado-falabella.json"),
    "{\n" + Object.keys(est).sort().map(k => JSON.stringify(k) + ":" + JSON.stringify(est[k])).join(",\n") + "\n}\n");
  let envio = "";
  if (MODO === "real" && cambios.length) {
    const xml = '<?xml version="1.0" encoding="UTF-8" ?>\n<Request>\n' + cambios.map(c =>
      `  <Product><SellerSku>${c.sku.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</SellerSku><BusinessUnits><BusinessUnit><OperatorCode>${PAIS.toLowerCase()}</OperatorCode><Stock>${c.nuevo}</Stock></BusinessUnit></BusinessUnits></Product>`).join("\n") + "\n</Request>";
    const j = await llamar("ProductUpdate", {}, xml);
    const feed = j.SuccessResponse && j.SuccessResponse.Head && (j.SuccessResponse.Head.RequestId || j.SuccessResponse.Head.FeedId);
    envio = `Enviados ${cambios.length} cambios de stock a Falabella (feed ${feed || "sin id"}).`;
    if (feed) {
      await new Promise(r => setTimeout(r, 20000));
      try { const s = await llamar("FeedStatus", { FeedID: feed }); envio += "\nEstado del feed: " + JSON.stringify((s.SuccessResponse && s.SuccessResponse.Body) || s).slice(0, 800); } catch (e) { envio += "\n(no se pudo leer el estado del feed: " + e.message + ")"; }
    }
  }
  // --- informe ---
  const t = s => String(s).replace(/\|/g, "/");
  let md = `# Falabella · ${MODO === "real" ? "SINCRONIZACIÓN" : "PRUEBA (no se cambió nada)"}\n\n`;
  md += `Productos en Falabella: **${ps.length}** · enlazados con el Excel: **${cambios.length + iguales.length + sinExcel.length + retenidos.length}** · sin enlazar: **${sinEnlace.length}**\n\n`;
  md += `Pedidos sin anotar en el Excel que se restan: ${Object.entries(pendientes.pend).map(([k, n]) => `${t(k)} −${n}`).join(", ") || "ninguno"}` + (pendientes.error ? ` (⚠️ ${pendientes.error})` : "") + (pendientes.sinEnlace.length ? `\n\n⚠️ Pedidos sin enlace con el Excel: ${pendientes.sinEnlace.map(t).join(" · ")}` : "") + "\n\n";
  if (envio) md += envio.replace(/\n/g, "\n\n") + "\n\n";
  md += `## Stock que ${MODO === "real" ? "se cambió" : "cambiaría"} (${cambios.length})\n\n| SKU Falabella | Producto | Excel | Stock Falabella | Stock nuevo |\n|---|---|---|---|---|\n`;
  md += cambios.map(c => `| ${t(c.sku)} | ${t(c.nombre)} | ${t(c.k)} (${c.como}) | ${c.stock ?? "?"} | **${c.nuevo}** |`).join("\n") + "\n\n";
  md += `## ⏸️ Subidas de stock en espera de revisión (${retenidos.length}) — no se enviaron\nRevisar precio (y activar la publicación si está inactiva) y aprobar en marketplaces/aprobados-falabella.json.\n\n| SKU Falabella | Producto | Excel | Estado | Stock Falabella | Stock Excel | Motivo |\n|---|---|---|---|---|---|---|\n`;
  md += retenidos.map(c => `| ${t(c.sku)} | ${t(c.nombre)} | ${t(c.k)} | ${c.estado} | ${c.stock ?? "?"} | **${c.nuevo}** | ${c.porque} |`).join("\n") + "\n\n";
  md += `## Sin enlazar (${sinEnlace.length}) — no se tocan\nPara enlazarlos, se agregan a marketplaces/mapa-falabella.json (las sugerencias se confirman ahí).\n\n| SKU Falabella | EAN | Producto | Stock | Sugerencia del Excel |\n|---|---|---|---|---|\n`;
  md += sinEnlace.map(c => `| ${t(c.sku)} | ${c.ean} | ${t(c.nombre)} | ${c.stock ?? "?"} | ${c.sugerido ? t(c.sugerido) : "—"} |`).join("\n") + "\n\n";
  if (sinExcel.length) md += `## Enlazados pero ya no están en el Excel (${sinExcel.length}) — no se tocan\n\n` + sinExcel.map(c => `- ${t(c.sku)} · ${t(c.nombre)} → ${t(c.k)}`).join("\n") + "\n\n";
  // un mismo producto del Excel en varias publicaciones de Falabella: todas muestran el mismo stock (riesgo de vender de más)
  const porK = {};
  for (const f of filas) if (f.k && f.k !== "CERO") (porK[f.k] = porK[f.k] || []).push(f);
  const dobles = Object.entries(porK).filter(([, v]) => v.length > 1);
  if (dobles.length) md += `## ⚠️ Un producto del Excel en varias publicaciones (${dobles.length})\nTodas muestran el mismo stock: si se venden a la vez, puedes vender de más.\n\n` + dobles.map(([k, v]) => `- ${t(k)} (stock ${objetivo(k)}): ` + v.map(f => `${t(f.sku)} «${t(f.nombre)}»`).join(" · ")).join("\n") + "\n\n";
  md += `## Ya iguales (${iguales.length})\n\n` + iguales.map(c => `- ${t(c.nombre)}: ${c.stock}`).join("\n") + "\n";
  fs.mkdirSync(path.join(RAIZ, "marketplaces", "informes"), { recursive: true });
  fs.writeFileSync(path.join(RAIZ, "marketplaces", "informes", "falabella.md"), md);
  fs.writeFileSync(path.join(RAIZ, "marketplaces", "informes", "falabella-sugerencias.json"),
    JSON.stringify(Object.fromEntries(sinEnlace.filter(c => c.sugerido).map(c => [c.sku, c.sugerido])), null, 1));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  console.log(md);
  console.log("DATOS_RETENIDOS " + JSON.stringify(retenidos.map(c => [c.sku, c.nombre, c.k, c.estado, c.stock, c.nuevo, c.porque])));
  console.log("DATOS_SIN_ENLACE " + JSON.stringify(sinEnlace.map(c => [c.sku, c.ean, c.nombre, c.stock, c.estado, c.sugerido])));
})().catch(e => { console.error("ERROR:", e.message); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, "# Falabella · ERROR\n\n" + e.message + "\n"); process.exit(1); });
