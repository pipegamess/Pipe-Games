// Pedidos de Éxito → Worker (15-dic-2026). Lee las órdenes recientes con la API de órdenes de Éxito y las envía al
// Worker (/sync/pedidos-ex) como canal "EX". Así una venta en Éxito se descuenta de inmediato en Mercado Libre y
// Falabella (mientras el Excel no la anota) y la macro del Excel la anota sola (ÉXITO COORDINADORA, PEND IMPRESION).
// Neto (regla de Felipe): precio − comisión − IVA de la comisión (19 %). El envío lo asume Éxito (Envíos Éxito).
// 23-dic-2026: los DESCUENTOS al cliente los asume Éxito, así que el neto sale siempre del precio COMPLETO del artículo
// (no del total rebajado que trae la orden). Éxito cobra la comisión sobre el precio completo: de ahí se deduce.
// Enlace con el Excel: 1) marketplaces/mapa-exito.json { "EAN": "LLAVE|CONSOLA" }  2) código de barras (codigos.json)
//                      3) nombre y consola (igual que Mercado Libre).
// Este registro es PÚBLICO (repositorio público): no se imprimen nombres de clientes ni direcciones.
const fs = require("fs"), path = require("path");
const { enlazarML } = require("./comun");
const RAIZ = path.join(__dirname, "..");
const LOGIN = "https://chtu7brjqk.execute-api.us-east-1.amazonaws.com/prod/AuthAPI";
const ORDENES = "https://cl9k3h7xr4.execute-api.us-east-1.amazonaws.com/orders-pdn/api/orders";
const WORKER = "https://skydropx-pipegames.pipe-games22.workers.dev";
// Inicio de la anotación automática de Éxito: las ventas anteriores ya las anotó Felipe a mano.
const DESDE = Date.parse("2026-12-15T15:00:00Z");
const IVA = 0.19;
// Órdenes de Éxito que quedaron sin enlazar y Felipe anotó a mano (números de orden): no se vuelven a anotar
const YA_ANOTADAS = new Set([]);
const U = String(process.env.EXITO_USERNAME || "").trim(), C = String(process.env.EXITO_PASSWORD || "").trim(), K = String(process.env.EXITO_API_KEY || "").trim();
const CLAVE = process.env.ML_WORKER_CLAVE || "";
const leer = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(RAIZ, f), "utf8")); } catch { return d; } };
const codigos = leer("marketplaces/codigos.json", {}), mapa = leer("marketplaces/mapa-exito.json", {});
const stock = (leer("stock.json", {}).productos) || {};
const vigentes = new Set(((leer("stock.json", {}).listado) || []).map(x => x[0]));   // nombres actuales (hoja LISTADO)
const sinCeros = c => String(c || "").replace(/\D/g, "").replace(/^0+/, "");
const porCodigo = {}; for (const [k, cs] of Object.entries(codigos)) for (const c of cs) porCodigo[sinCeros(c)] = k;
// 16-dic-2026: la API de órdenes a veces trae el EAN sin los ceros iniciales (45496597825 en vez de 0045496597825);
// el mapa se busca también sin ceros (pasó con Pokémon Brilliant Diamond: quedó sin enlazar y sin anotar)
const mapaSinCeros = {}; for (const [e, k] of Object.entries(mapa)) mapaSinCeros[sinCeros(e)] = k;
function llave(ean, titulo) {
  const m = mapa[ean] || mapaSinCeros[sinCeros(ean)];
  if (m && m !== "CERO") return { k: m, como: "mapa" };
  const c = porCodigo[sinCeros(ean)];
  if (c && vigentes.has(c)) return { k: c, como: "código" };
  const e = enlazarML(titulo);
  if (e.k) return { k: e.k, como: "nombre" };
  return { k: "", porque: e.porque, sugerido: e.sugerido };
}
// Comisiones de Éxito: 15 % accesorios (estuches, bases de carga...), 10 % videojuegos, 8 % consolas y tecnología.
const TASAS = [0.15, 0.10, 0.08];
// Precio completo de una línea del pedido: con descuento, el costo es menor que el precio sobre el que se cobró la comisión.
function precioCompleto(costo, comision) {
  if (!(costo > 0) || !(comision > 0)) return costo;
  const bases = TASAS.map(t => Math.round(comision / t / 10) * 10).filter(b => b >= costo - 20);
  if (!bases.length || bases.some(b => Math.abs(b - costo) <= 20)) return costo;      // sin descuento
  const b = bases.find(x => x % 1000 === 990) || 0;                                   // los precios de Felipe terminan en 990
  return b || costo;                                                                  // si no se puede deducir, queda como antes
}
const fmt = n => "$" + Math.round(n).toLocaleString("es-CO");

(async () => {
  if (!U || !C || !K) { console.log("Faltan los secretos de Éxito. No se hizo nada."); return; }
  if (!CLAVE) throw new Error("Falta el secreto ML_WORKER_CLAVE");
  const r = await fetch(LOGIN, { method: "POST", headers: { "Content-Type": "application/json", "x-api-key": K }, body: JSON.stringify({ Email: U, Password: C }) });
  const tk = ((await r.json().catch(() => ({}))).Data || {}).IdToken;
  if (!tk) throw new Error("No se pudo iniciar sesión en Éxito (HTTP " + r.status + ")");
  const f = d => new Date(d - 5 * 3600e3).toISOString().slice(0, 10).replace(/-/g, "/");
  const ordenes = [];
  let pag = "";
  for (let i = 0; i < 10; i++) {
    const u = `${ORDENES}?culture=es-CO&limit=100&dateOrderInitial=${f(Date.now() - 4 * 864e5)}&dateOrderFinal=${f(Date.now())}` + (pag ? "&paginationToken=" + encodeURIComponent(pag) : "");
    const x = await fetch(u, { headers: { Authorization: tk, "x-api-key": K } });
    const j = await x.json().catch(() => ({}));
    if (!x.ok) throw new Error("Órdenes de Éxito HTTP " + x.status);
    ordenes.push(...(j.viewModel || []));
    if (!j.paginationToken || !(j.viewModel || []).length || j.paginationToken === pag) break;
    pag = j.paginationToken;
  }
  const vistos = new Set(), pedidos = [], informe = [];
  for (const o of ordenes) {
    const num = String(o.orderNumber || "").replace(/\D/g, "");
    if (!num || vistos.has(num)) continue; vistos.add(num);
    if (Date.parse(o.dateOrder) < DESDE) continue;
    const prods = o.products || [];
    const cobrado = Number(o.costTotalOrder) || prods.reduce((a, p) => a + (Number(p.costProduct) || 0), 0);
    const comisiones = prods.map(p => Number(p.commission) || (prods.length === 1 ? Number(o.costTotalCommission) || 0 : 0));
    const llenos = prods.map((p, i) => precioCompleto(Number(p.costProduct) || 0, comisiones[i]));
    // El descuento puede venir en el artículo (costo rebajado) o solo en el total de la orden (artículo a precio completo)
    const total = Math.max(cobrado, llenos.reduce((a, x) => a + x, 0)), descuento = total - cobrado;
    const comision = Number(o.costTotalCommission) || prods.reduce((a, p) => a + (Number(p.commission) || 0), 0);
    const ivaCom = Math.round(comision * IVA), neto = Math.round(total - comision - ivaCom);
    // Neto de cada artículo (su propia comisión): el Worker reparte el neto del pedido con este peso
    const netos = llenos.map((x, i) => Math.max(0, x - comisiones[i] * (1 + IVA)));
    // Ventas que Felipe ya anotó a mano antes de que quedaran enlazadas: no se envían con llave (si no, se anotarían dos veces)
    const enl = YA_ANOTADAS.has(num) ? prods.map(() => ({ k: "", porque: "ya anotada a mano" })) : prods.map(p => llave(p.ean, p.nameProduct));
    const cancelado = Number(o.idStatusOrder) === 80 || /cancel/i.test(o.statusOrder || "");
    pedidos.push({ id: "EX-" + num, fecha: new Date(Date.parse(o.dateOrder)).toISOString(), estado: cancelado ? "cancelled" : String(o.statusOrder || o.idStatusOrder),
      items: prods.map((p, i) => ({ ref: p.ean, titulo: p.nameProduct, cant: Number(p.quantity) || 1, unit: netos[i] / (Number(p.quantity) || 1) })),
      llaves: enl.map(e => e.k), cliente: o.clientName || "", neto, guia: (prods.find(p => p.tracking) || {}).tracking || "",
      detalle: `Éxito: total ${fmt(total)} − comisión ${fmt(comision)} − IVA comisión ${fmt(ivaCom)} = ${fmt(neto)} · orden ${num}` + (descuento > 0 ? ` · el cliente pagó ${fmt(cobrado)}: el descuento de ${fmt(descuento)} lo asume Éxito` : "") });
    informe.push(`| ${num} | ${o.dateOrder} | ${cancelado ? "CANCELADO" : o.statusOrder} | ` + prods.map((p, i) => `${p.nameProduct} x${p.quantity} [EAN ${p.ean || "?"}${p.sku && p.sku !== p.ean ? " · SKU " + p.sku : ""}] → ${enl[i].k ? enl[i].k + " (" + enl[i].como + ")" : "⚠️ SIN ENLACE" + (enl[i].sugerido ? " (¿" + enl[i].sugerido + "?)" : "")}`).join("<br>") + ` | ${fmt(neto)} |`);
  }
  let resp = { ok: true, nuevos: 0, cambios: 0 };
  if (pedidos.length) {
    const w = await fetch(WORKER + "/sync/pedidos-ex", { method: "POST", headers: { "Content-Type": "application/json", "X-Clave": CLAVE }, body: JSON.stringify({ pedidos }) });
    resp = await w.json().catch(() => ({ ok: false, error: "HTTP " + w.status }));
    if (w.status === 404 || /no encontrad|not found/i.test(JSON.stringify(resp))) resp.error = "El Worker aún no tiene la ruta /sync/pedidos-ex (falta pegar el Worker nuevo en Cloudflare)";
  }
  const md = `# Éxito · pedidos → Mercado Libre, Falabella y Excel\n\nÓrdenes leídas (últimos 4 días): **${ordenes.length}** · desde el inicio de la anotación automática: **${pedidos.length}** · Worker: ${resp.ok ? `nuevos ${resp.nuevos}, cambios ${resp.cambios}` : "⚠️ " + (resp.error || JSON.stringify(resp).slice(0, 200))}\n\n| Orden | Fecha | Estado | Artículos → Excel | Neto |\n|---|---|---|---|---|\n${informe.join("\n")}\n`;
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  console.log(md);
  if (!resp.ok && !/aún no tiene la ruta/.test(resp.error || "")) process.exit(1);
})().catch(e => { console.error("ERROR:", e.message); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, "# Éxito · pedidos · ERROR\n\n" + e.message + "\n"); process.exit(1); });
