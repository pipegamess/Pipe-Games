// Diagnóstico (cifrado): cómo calcula Mercado Libre lo que te queda, comparado con lo que anotó el sistema
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { ml } = require("./comun");
(async () => {
  const out = [];
  const r = await fetch("https://skydropx-pipegames.pipe-games22.workers.dev/sync/pedidos?para=sync", { headers: { "X-Clave": process.env.ML_WORKER_CLAVE } });
  const d = await r.json();
  const anot = {}; for (const p of d.pedidos || []) if (p.canal === "ML") anot[p.id.slice(3)] = p;
  const yo = await ml("/users/me");
  const s = await ml(`/orders/search?seller=${yo.id}&sort=date_desc&limit=12`);
  for (const o of s.results || []) {
    const p = anot[o.id] || {};
    out.push(JSON.stringify({ id: o.id, fecha: o.date_created, total: o.total_amount, paid: o.paid_amount, taxes: o.taxes, items: o.order_items.map(x => ({ q: x.quantity, unit: x.unit_price, fee: x.sale_fee, lt: x.listing_type_id })),
      pagos: (o.payments || []).map(x => ({ t: x.transaction_amount, ship: x.shipping_cost, mfee: x.marketplace_fee, tax: x.taxes_amount, tot: x.total_paid_amount, ov: x.overpaid_amount, st: x.status, cupon: x.coupon_amount })),
      envio: o.shipping && o.shipping.id, worker_neto: p.neto, worker_det: p.detalle }));
    if (o.shipping && o.shipping.id && out.length <= 4) {
      try { const sh = await ml("/shipments/" + o.shipping.id); out.push("SHIP " + JSON.stringify({ cost: sh.shipping_option && sh.shipping_option.cost, list: sh.shipping_option && sh.shipping_option.list_cost, base: sh.base_cost, mode: sh.mode, log: sh.logistic_type, costs: sh.cost_components })); } catch (e) { out.push("SHIP err " + e.message.slice(0, 100)); }
    }
  }
  const txt = out.join("\n");
  const k = crypto.randomBytes(32), iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", k, iv);
  const dd = Buffer.concat([c.update(txt, "utf8"), c.final()]);
  const sobre = { k: crypto.publicEncrypt({ key: fs.readFileSync(path.join(__dirname, "clave-informes.pub.pem")), oaepHash: "sha256" }, k).toString("base64"), iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), d: dd.toString("base64") };
  console.log("INFORME_CIFRADO " + Buffer.from(JSON.stringify(sobre)).toString("base64"));
})().catch(e => { console.error("ERROR:", e.message); process.exit(1); });
