// Diagnóstico (cifrado): campos de comisión en GetOrderItems de Falabella para ventas recientes
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { llamar, lista } = require("./falabella");
(async () => {
  const iso = t => new Date(t).toISOString().replace(/\.\d{3}Z$/, "+00:00");
  const out = []; let claves = null;
  for (let fin = Date.now(); fin > Date.now() - 90 * 864e5; fin -= 7 * 864e5) {
    const b = (await llamar("GetOrders", { CreatedAfter: iso(fin - 7 * 864e5), CreatedBefore: iso(fin), Limit: "100" })).SuccessResponse.Body || {};
    for (const o of lista(b.Orders && (b.Orders.Order || b.Orders)).map(x => (x && x.Order) || x)) {
      let its = [];
      try { const r = (await llamar("GetOrderItems", { OrderId: String(o.OrderId) })).SuccessResponse.Body || {}; its = lista(r.OrderItems && (r.OrderItems.OrderItem || r.OrderItems)).map(x => (x && x.OrderItem) || x); } catch (e) { continue; }
      for (const it of its) {
        if (!claves) claves = Object.keys(it);
        if (!/consola|play ?station 5|switch 2|xbox|ipad/i.test(it.Name || "")) continue;
        const extra = Object.fromEntries(Object.entries(it).filter(([k]) => /commis|fee|price|amount|tax|discount|voucher|shipping/i.test(k)));
        out.push(`${String(o.CreatedAt).slice(0, 10)} | #${o.OrderNumber} | ${String(it.Name).slice(0, 60)} | ${it.ItemPrice}`);
      }
    }
  }
  const txt = "CAMPOS: " + JSON.stringify(claves) + "\n" + out.join("\n");
  const k = crypto.randomBytes(32), iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", k, iv);
  const d = Buffer.concat([c.update(txt, "utf8"), c.final()]);
  const sobre = { k: crypto.publicEncrypt({ key: fs.readFileSync(path.join(__dirname, "clave-informes.pub.pem")), oaepHash: "sha256" }, k).toString("base64"), iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), d: d.toString("base64") };
  console.log("Consolas encontradas: " + out.length);
  console.log("INFORME_CIFRADO " + Buffer.from(JSON.stringify(sobre)).toString("base64"));
})().catch(e => { console.error("ERROR:", e.message); process.exit(1); });
