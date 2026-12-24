// Diagnóstico (solo lectura, sin datos de clientes): ventas de Mercado Libre de los últimos DIAS días (60 por defecto)
// con devolución, no entregadas, en regreso o con reclamo/mediación. Muestra fecha, producto, estados y número de venta.
const { ml } = require("./comun");
const dia = iso => new Date(Date.parse(iso) - 5 * 3600e3).toISOString().slice(0, 10);
(async () => {
  const yo = await ml("/users/me");
  const dias = Number(process.env.DIAS) || 60;
  const desde = new Date(Date.now() - dias * 864e5).toISOString().slice(0, 10) + "T00:00:00.000-05:00";
  const out = [];
  let n = 0;
  for (let off = 0; off < 3000; off += 50) {
    const res = await ml(`/orders/search?seller=${yo.id}&order.date_created.from=${encodeURIComponent(desde)}&sort=date_desc&limit=50&offset=${off}`);
    for (const o of res.results || []) {
      n++;
      const t = (o.tags || []).join(","), med = (o.mediations || []).length;
      let st = "";
      if (o.shipping && o.shipping.id && !(o.tags || []).includes("delivered") || med || /return|not_delivered/.test(t)) {
        try { const sh = await ml("/shipments/" + o.shipping.id); st = [sh.status, sh.substatus].filter(Boolean).join("/"); } catch {}
      }
      if (!(med || /return|not_delivered/.test(t) || /not_delivered|return/.test(st))) continue;
      out.push(`DEV ${dia(o.date_created)} | venta #${o.id} | pedido ${o.status} | envío ${st || "-"} | etiquetas ${t} | reclamos ${med} | ${(o.order_items || []).map(x => x.item && x.item.title).join(" + ").slice(0, 60)}`);
    }
    if ((res.results || []).length < 50) break;
  }
  try {
    const c = await ml(`/post-purchase/v1/claims/search?player_role=respondent&player_user_id=${yo.id}&limit=50&sort=last_updated:desc`);
    for (const x of c.data || []) if (Date.parse(x.date_created) > Date.now() - dias * 864e5)
      out.push(`RECLAMO ${dia(x.date_created)} | venta #${x.resource_id} | ${x.type} ${x.stage || ""} ${x.status} | motivo ${x.reason_id || "-"}`);
  } catch (e) { out.push("RECLAMOS no disponibles: " + e.message.slice(0, 120)); }
  console.log(`ventas revisadas ${n} · con devolución/novedad ${out.filter(l => l.startsWith("DEV")).length}`);
  for (const l of out) console.log(l);
})().catch(e => { console.error("ERROR", e.message); process.exit(1); });
