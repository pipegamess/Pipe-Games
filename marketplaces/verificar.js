// Verificación (a pedido): ventas de hoy en Mercado Libre y Falabella y stock de cada producto vendido en
// Excel / Mercado Libre / Falabella. El informe sale CIFRADO (el repositorio es público): solo se lee con la llave privada.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { RAIZ, leer, stock, ml, platDe, enlazarML } = require("./comun");
const WORKER = "https://skydropx-pipegames.pipe-games22.workers.dev";
const CLAVE = process.env.ML_WORKER_CLAVE || "";
const mapa = leer("marketplaces/mapa-ml.json", {});
const precFA = leer("marketplaces/precios-falabella.json", {});

(async () => {
  const r = await fetch(WORKER + "/sync/pedidos?para=sync", { headers: { "X-Clave": CLAVE } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok || !d.ok) throw new Error("pedidos " + r.status + " " + JSON.stringify(d).slice(0, 200));
  const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
  const deHoy = (d.pedidos || []).filter(p => new Date(Date.parse(p.fecha) - 5 * 3600e3).toISOString().slice(0, 10) === hoy);
  const pend = {};
  for (const p of d.pedidos || []) if (!p.anotado && p.estado !== "cancelled") p.items.forEach((it, i) => { const k = p.llaves[i]; if (k) pend[k] = (pend[k] || 0) + (it.cant || 1); });
  const llaves = new Set();
  for (const p of deHoy) p.llaves.forEach(k => k && llaves.add(k));
  // Mercado Libre: todas las publicaciones (para encontrar las de cada producto)
  const yo = await ml("/users/me");
  const ids = []; let scroll = "";
  for (let i = 0; i < 100; i++) { const x = await ml(`/users/${yo.id}/items/search?search_type=scan&limit=100` + (scroll ? `&scroll_id=${encodeURIComponent(scroll)}` : "")); ids.push(...(x.results || [])); scroll = x.scroll_id; if (!(x.results || []).length || !scroll) break; }
  const porK = {};
  for (let i = 0; i < ids.length; i += 6) {
    const lote = await Promise.all(ids.slice(i, i + 6).map(id => ml(`/items/${id}`).catch(() => null)));
    for (const it of lote) {
      if (!it || !it.id || it.status === "closed") continue;
      const m = mapa[it.id];
      const atr = (it.attributes || []).filter(a => /PLATFORM|CONSOLE/.test(a.id || "")).map(a => a.value_name || "").join(" ");
      const k = m === "NO" ? null : m || enlazarML(it.title, platDe(it.title) || platDe(atr)).k;
      if (k && llaves.has(k)) (porK[k] = porK[k] || []).push(`${it.id} ${it.status}${(it.sub_status || []).length ? "(" + it.sub_status.join(",") + ")" : ""} = ${it.available_quantity}`);
    }
  }
  let txt = `VERIFICACIÓN ${new Date().toISOString()} · pedidos registrados desde ${new Date(d.desde).toISOString()}\n\nVENTAS DE HOY (${deHoy.length}):\n`;
  for (const p of deHoy) txt += `- ${p.id} · ${new Date(Date.parse(p.fecha) - 5 * 3600e3).toISOString().slice(11, 16)} · ${p.estado} · ${p.anotado ? "ANOTADA en Excel" : "sin anotar"} · ` + p.items.map((it, i) => `${it.cant}× ${it.titulo} → ${p.llaves[i] || "SIN ENLACE"}`).join(" | ") + "\n";
  const viejos = (d.pedidos || []).filter(p => Date.parse(p.fecha) < Number(d.desde));
  txt += `\nPEDIDOS ANTERIORES AL INICIO (${new Date(Number(d.desde) - 5 * 3600e3).toISOString().slice(0, 16)}) QUE ENTRARON POR ERROR (${viejos.length}):\n`;
  for (const p of viejos) txt += `- ${p.id} · fecha ${new Date(Date.parse(p.fecha) - 5 * 3600e3).toISOString().slice(0, 16)} · ${p.estado} · ${p.anotado ? "ANOTADA en Excel" : "sin anotar"} · ` + p.items.map((it, i) => `${it.cant}× ${it.titulo} → ${p.llaves[i] || "SIN ENLACE"}`).join(" | ") + "\n";
  if (process.env.PROBAR_ENTREGAS) try {
    const desde = new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10) + "T00:00:00.000-05:00";
    const tags = {}, envios = {}; let n = 0, conNombre = 0, ejemplo = null;
    for (let off = 0; off < 1000; off += 50) {
      const r = await ml(`/orders/search?seller=${yo.id}&order.date_created.from=${encodeURIComponent(desde)}&sort=date_desc&limit=50&offset=${off}`);
      for (const o of r.results || []) { n++; for (const t of o.tags || []) tags[t] = (tags[t] || 0) + 1; if (o.buyer && o.buyer.first_name) conNombre++; if (!ejemplo) ejemplo = Object.keys(o).join(","); }
      if ((r.results || []).length < 50) break;
    }
    txt += `\nPRUEBA ENTREGAS ML (45 días): ${n} pedidos · con nombre de comprador ${conNombre} · etiquetas ${JSON.stringify(tags)} · campos: ${ejemplo}\n`;
  } catch (e) { txt += "\nPRUEBA ENTREGAS ML error: " + e.message + "\n"; }
  if (process.env.VER_ENTREGADOS) try {
    const ex = await (await fetch(WORKER + "/sync/pedidos?para=excel", { headers: { "X-Clave": CLAVE } })).text();
    const E = ex.split("\n").filter(l => l.startsWith("E\t"));
    txt += `\nENTREGADOS (${E.length}):\n` + E.join("\n") + "\n";
  } catch (e) { txt += "\nENTREGADOS error: " + e.message + "\n"; }
  txt += `\nSTOCK POR PRODUCTO VENDIDO HOY:\n`;
  for (const k of llaves) {
    const ex = stock[k], obj = ex === undefined ? "?" : Math.max(0, (Number(ex) || 0) - (pend[k] || 0));
    const fa = (precFA.productos && precFA.productos[k] || []).map(x => `${x.sku} ${x.estado} = ${x.stock}`).join(" ; ") || "sin publicación";
    txt += `\n* ${k}\n   Excel ${ex} − sin anotar ${pend[k] || 0} = DEBE QUEDAR ${obj}\n   Mercado Libre: ${(porK[k] || ["sin publicación activa/pausada"]).join(" ; ")}\n   Falabella (lectura ${precFA.actualizado || "?"}): ${fa}\n`;
  }
  // cifrado: AES-256-GCM con llave al azar, la llave va cifrada con RSA (clave-informes.pub.pem)
  const pub = fs.readFileSync(path.join(__dirname, "clave-informes.pub.pem"));
  const k = crypto.randomBytes(32), iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", k, iv);
  const datos = Buffer.concat([c.update(txt, "utf8"), c.final()]);
  const sobre = { k: crypto.publicEncrypt({ key: pub, oaepHash: "sha256" }, k).toString("base64"), iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), d: datos.toString("base64") };
  console.log("INFORME_CIFRADO " + Buffer.from(JSON.stringify(sobre)).toString("base64"));
})().catch(e => { console.error("ERROR:", e.message); process.exit(1); });
