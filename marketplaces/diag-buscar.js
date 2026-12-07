// Diagnóstico (cifrado): busca una venta reciente por texto en el Worker, Falabella (2 cuentas no: la principal) y Mercado Libre
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { ml } = require("./comun");
const { llamar, lista } = require("./falabella");
const Q = (process.env.Q || "").toUpperCase(), N = t => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase();
(async () => {
  const out = [];
  try {
    const r = await fetch("https://skydropx-pipegames.pipe-games22.workers.dev/sync/pedidos?para=sync", { headers: { "X-Clave": process.env.ML_WORKER_CLAVE } });
    const d = await r.json();
    out.push("WORKER desde=" + (d.desde ? new Date(Number(d.desde)).toISOString() : "-") + " total=" + (d.pedidos || []).length);
    for (const p of d.pedidos || []) if (N(JSON.stringify(p)).includes(Q)) out.push("WORKER " + JSON.stringify(p));
  } catch (e) { out.push("WORKER error " + e.message); }
  try {
    const iso = t => new Date(t).toISOString().replace(/\.\d{3}Z$/, "+00:00");
    const b = (await llamar("GetOrders", { CreatedAfter: iso(Date.now() - 5 * 864e5), Limit: "100" })).SuccessResponse.Body || {};
    for (const o of lista(b.Orders && (b.Orders.Order || b.Orders)).map(x => (x && x.Order) || x)) {
      const bi = (await llamar("GetOrderItems", { OrderId: String(o.OrderId) })).SuccessResponse.Body || {};
      const its = lista(bi.OrderItems && (bi.OrderItems.OrderItem || bi.OrderItems)).map(x => (x && x.OrderItem) || x);
      if (its.some(x => N(x.Name).includes(Q))) out.push(`FALABELLA #${o.OrderNumber} id ${o.OrderId} creado ${o.CreatedAt} estados ${JSON.stringify(o.Statuses)} items ${JSON.stringify(its.map(x => ({ sku: x.Sku, name: x.Name, st: x.Status, p: x.PaidPrice })))}`);
    }
  } catch (e) { out.push("FALABELLA error " + e.message); }
  try {
    const yo = await ml("/users/me");
    const r = await ml(`/orders/search?seller=${yo.id}&sort=date_desc&limit=50`);
    for (const o of r.results || []) if (N(JSON.stringify(o.order_items)).includes(Q)) out.push(`ML pedido ${o.id} pack ${o.pack_id} creado ${o.date_created} estado ${o.status} items ${JSON.stringify(o.order_items.map(x => ({ id: x.item.id, t: x.item.title, var: x.item.variation_id, q: x.quantity })))}`);
  } catch (e) { out.push("ML error " + e.message); }
  const txt = out.join("\n");
  const k = crypto.randomBytes(32), iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", k, iv);
  const d = Buffer.concat([c.update(txt, "utf8"), c.final()]);
  const sobre = { k: crypto.publicEncrypt({ key: fs.readFileSync(path.join(__dirname, "clave-informes.pub.pem")), oaepHash: "sha256" }, k).toString("base64"), iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), d: d.toString("base64") };
  console.log("Líneas: " + out.length);
  console.log("INFORME_CIFRADO " + Buffer.from(JSON.stringify(sobre)).toString("base64"));
})().catch(e => { console.error("ERROR:", e.message); process.exit(1); });
