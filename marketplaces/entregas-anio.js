// Revisión de TODO EL AÑO (una vez, a mano): pedidos ENTREGADOS de Mercado Libre y Falabella desde el 1 de enero.
// No se guarda en el Worker (sería muy grande para la consulta del Excel cada 5 minutos): sale en un informe CIFRADO.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { llamar, lista } = require("./falabella");
const { ml } = require("./comun");

const dia = iso => new Date(Date.parse(iso) - 5 * 3600e3).toISOString().slice(0, 10);
(async () => {
  const anio = new Date().getUTCFullYear();
  const lin = []; const res = { ml: 0, fa: 0, vistosML: 0, vistosFA: 0, errores: [] };
  // Mercado Libre, mes por mes (se salta con SOLO_FALABELLA=1: otra cuenta de Falabella)
  const yo = process.env.SOLO_FALABELLA === "1" ? null : await ml("/users/me");
  for (let m = 0; yo && m < 12; m++) {
    const ini = new Date(Date.UTC(anio, m, 1)), fin = new Date(Date.UTC(anio, m + 1, 1));
    if (ini > new Date()) break;
    const pedidos = [];
    for (let off = 0; off < 5000; off += 50) {
      let r;
      try { r = await ml(`/orders/search?seller=${yo.id}&order.date_created.from=${encodeURIComponent(ini.toISOString().slice(0, 10) + "T00:00:00.000-05:00")}&order.date_created.to=${encodeURIComponent(new Date(fin - 864e5).toISOString().slice(0, 10) + "T23:59:59.999-05:00")}&sort=date_asc&limit=50&offset=${off}`); }
      catch (e) { res.errores.push(`ML mes ${m + 1}: ${e.message.slice(0, 100)}`); break; }
      for (const o of r.results || []) { res.vistosML++; if ((o.tags || []).includes("delivered")) pedidos.push(o); }
      if ((r.results || []).length < 50) break;
    }
    for (let i = 0; i < pedidos.length; i += 6) await Promise.all(pedidos.slice(i, i + 6).map(async o => {
      let n = "";
      if (o.shipping && o.shipping.id) try { const sh = await ml("/shipments/" + o.shipping.id); n = (sh.destination && sh.destination.receiver_name) || (sh.receiver_address && sh.receiver_address.receiver_name) || ""; } catch {}
      const t = (o.order_items || []).map(x => x.item && x.item.title).filter(Boolean).join(" + ").toUpperCase().slice(0, 120);
      lin.push(["E", "ML", "ML-" + o.id, dia(o.date_created), (n.toUpperCase() + (t ? " | PRODUCTO " + t : "")).replace(/[\t\r\n]+/g, " ")].join("\t"));
      res.ml++;
    }));
  }
  // Falabella, por semanas
  const iso = t => new Date(t).toISOString().replace(/\.\d{3}Z$/, "+00:00");
  const inicio = Date.UTC(anio, 0, 1) - 7 * 864e5;
  for (let fin = Date.now(); fin > inicio; fin -= 7 * 864e5) {
    for (let off = 0; off < 1000; off += 100) {
      let b;
      try { b = (await llamar("GetOrders", { CreatedAfter: iso(fin - 7 * 864e5), CreatedBefore: iso(fin), Limit: "100", Offset: String(off) })).SuccessResponse.Body || {}; }
      catch (e) { res.errores.push("FA: " + e.message.slice(0, 100)); break; }
      const todos = lista(b.Orders && (b.Orders.Order || b.Orders)).map(x => (x && x.Order) || x);
      res.vistosFA += todos.length;
      for (const o of todos) {
        const st = lista(o.Statuses && (o.Statuses.Status || o.Statuses)).map(x => x && typeof x === "object" ? Object.values(x).join(",") : String(x)).join(",");
        if (!/delivered/i.test(st)) continue;
        lin.push(["E", "FA", (process.env.SOLO_FALABELLA === "1" ? "FA2-" : "FA-") + o.OrderId, String(o.CreatedAt).slice(0, 10), [o.CustomerFirstName, o.CustomerLastName].filter(Boolean).join(" ").toUpperCase().replace(/[\t\r\n]+/g, " ")].join("\t"));
        res.fa++;
      }
      if (todos.length < 100) break;
    }
  }
  console.log("Resumen (sin datos de clientes): " + JSON.stringify(res));
  const txt = [...new Set(lin)].join("\n");
  const pub = fs.readFileSync(path.join(__dirname, "clave-informes.pub.pem"));
  const k = crypto.randomBytes(32), iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", k, iv);
  const datos = Buffer.concat([c.update(txt, "utf8"), c.final()]);
  const sobre = { k: crypto.publicEncrypt({ key: pub, oaepHash: "sha256" }, k).toString("base64"), iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), d: datos.toString("base64") };
  const b64 = Buffer.from(JSON.stringify(sobre)).toString("base64");
  for (let i = 0; i < b64.length; i += 60000) console.log("INFORME_CIFRADO_" + String(i / 60000).padStart(3, "0") + " " + b64.slice(i, i + 60000));
})().catch(e => { console.error("ERROR:", e.message); process.exit(1); });
