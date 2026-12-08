// Diagnóstico (cifrado): ventas de ML y Falabella de los últimos N días vs. lo que tiene el Worker (y si el Excel las anotó)
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { ml } = require("./comun");
const { llamar, lista } = require("./falabella");
const DIAS = Number(process.env.DIAS || 3);
(async () => {
  const out = [];
  const r = await fetch("https://skydropx-pipegames.pipe-games22.workers.dev/sync/pedidos?para=sync", { headers: { "X-Clave": process.env.ML_WORKER_CLAVE } });
  const d = await r.json();
  const w = {}; for (const p of d.pedidos || []) w[p.id] = p;
  const bog = t => new Date(Date.parse(t) - 5 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
  const fila = (id, fecha, estado, tit, extra) => { const p = w[id]; return `${bog(fecha)} | ${id} | ${estado} | ${tit.slice(0, 45)} | ${!p ? "NO ESTÁ EN EL WORKER" : p.anotado ? "anotada" : (p.llaves || []).every(x => x) ? "SIN ANOTAR (con llave)" : "SIN ANOTAR (sin llave: " + JSON.stringify(p.llaves) + ")"}${extra || ""}`; };
  try {
    const yo = await ml("/users/me");
    const desde = new Date(Date.now() - DIAS * 864e5).toISOString().slice(0, 19) + ".000-00:00";
    for (let off = 0; off < 300; off += 50) {
      const s = await ml(`/orders/search?seller=${yo.id}&sort=date_desc&limit=50&offset=${off}&order.date_created.from=${encodeURIComponent(desde)}`);
      for (const o of s.results || []) out.push("ML " + fila("ML-" + o.id, o.date_created, o.status, o.order_items.map(x => x.item.title).join(" + "), o.pack_id ? " pack " + o.pack_id : ""));
      if (!s.results || s.results.length < 50) break;
    }
  } catch (e) { out.push("ML error " + e.message); }
  try {
    const iso = t => new Date(t).toISOString().replace(/\.\d{3}Z$/, "+00:00");
    const b = (await llamar("GetOrders", { CreatedAfter: iso(Date.now() - DIAS * 864e5), Limit: "100" })).SuccessResponse.Body || {};
    for (const o of lista(b.Orders && (b.Orders.Order || b.Orders)).map(x => (x && x.Order) || x)) {
      const bi = (await llamar("GetOrderItems", { OrderId: String(o.OrderId) })).SuccessResponse.Body || {};
      const its = lista(bi.OrderItems && (bi.OrderItems.OrderItem || bi.OrderItems)).map(x => (x && x.OrderItem) || x);
      out.push("FA " + fila("FA-" + o.OrderId, String(o.CreatedAt).replace(" ", "T") + "-05:00", lista(o.Statuses && (o.Statuses.Status || o.Statuses)).map(x => typeof x === "object" ? Object.values(x).join() : x).join(), its.map(x => x.Name).join(" + "), " #" + o.OrderNumber));
    }
  } catch (e) { out.push("FA error " + e.message); }
  out.sort();
  const txt = out.join("\n");
  const k = crypto.randomBytes(32), iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", k, iv);
  const dd = Buffer.concat([c.update(txt, "utf8"), c.final()]);
  const sobre = { k: crypto.publicEncrypt({ key: fs.readFileSync(path.join(__dirname, "clave-informes.pub.pem")), oaepHash: "sha256" }, k).toString("base64"), iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), d: dd.toString("base64") };
  console.log("INFORME_CIFRADO " + Buffer.from(JSON.stringify(sobre)).toString("base64"));
})().catch(e => { console.error("ERROR:", e.message); process.exit(1); });
