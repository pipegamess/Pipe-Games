// Vigilancia de entregas Mercado Flex (a pedido de Felipe, 14-dic-2026).
// Toma los Flex pendientes de entregar hoy (misma regla que enviados.js: fecha de entrega que programó Mercado Libre) y revisa cada 2 minutos.
// Apenas Mercado Libre marca uno como entregado, manda un aviso al celular (ntfy). Termina cuando se entregan todos
// o a la hora límite (HASTA, hora Bogotá; por defecto 23:59), y entonces avisa cuáles quedaron pendientes.
// En el registro de GitHub solo salen cantidades: el detalle va únicamente al celular.
const { ml } = require("./comun");
const CORTE_FLEX = 14;
const bog = t => new Date(t - 5 * 3600e3);
const HOY = bog(Date.now()).toISOString().slice(0, 10);
const entregaFlex = iso => { const d = bog(Date.parse(iso)); if (d.getUTCHours() >= CORTE_FLEX) d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
// 23-dic-2026 (Felipe): manda la fecha de entrega que Mercado Libre programó para el envío (igual que enviados.js y el Excel)
const fechaFlex = (sh, iso) => { const so = (sh && sh.shipping_option) || {}, et = so.estimated_delivery_time || {}, buf = so.buffering && so.buffering.date ? String(so.buffering.date).slice(0, 10) : "";
  let f = et.date ? String(et.date).slice(0, 10) : ""; if (buf && (!f || buf > f)) f = buf; return f || entregaFlex(iso); };   // si ML retiene la etiqueta (buffering) hasta otro día, ese día
const [hh, mm] = String(process.env.HASTA || "23:59").split(":").map(Number);
const FIN = Date.parse(`${HOY}T${String(hh).padStart(2, "0")}:${String(mm || 0).padStart(2, "0")}:00-05:00`);
const hora = () => bog(Date.now()).toISOString().slice(11, 16);
const avisar = (title, message, priority = 4, tags = ["white_check_mark"]) => fetch("https://ntfy.sh/", { method: "POST", headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ topic: process.env.NTFY_TEMA, title, message, priority, tags }) }).catch(() => {});
const espera = ms => new Promise(s => setTimeout(s, ms));

(async () => {
  const yo = await ml("/users/me");
  const desde = new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10) + "T00:00:00.000-05:00";
  const pend = {};   // envío → { titulo, quien, pedido }
  for (let off = 0; off < 2000; off += 50) {
    const res = await ml(`/orders/search?seller=${yo.id}&order.date_created.from=${encodeURIComponent(desde)}&sort=date_desc&limit=50&offset=${off}`);
    for (const o of res.results || []) {
      if (o.status !== "paid" || (o.tags || []).includes("delivered") || !(o.shipping && o.shipping.id)) continue;
      try {
        const sh = await ml("/shipments/" + o.shipping.id);
        if (sh.logistic_type !== "self_service" || /^(delivered|cancelled)/.test(sh.status) || fechaFlex(sh, o.date_created) > HOY) continue;
        const e = pend[o.shipping.id] || (pend[o.shipping.id] = { titulo: [], quien: (sh.receiver_address && sh.receiver_address.receiver_name) || "", pedido: o.id });
        e.titulo.push(...(o.order_items || []).map(x => x.item && x.item.title));
      } catch {}
    }
    if ((res.results || []).length < 50) break;
  }
  const ids = Object.keys(pend);
  const nombre = id => `${pend[id].titulo.join(" + ").slice(0, 60)}${pend[id].quien ? " — " + pend[id].quien : ""} (envío ${id})`;
  console.log(`Flex pendientes vigilados: ${ids.length}`);
  if (!ids.length) return avisar("🛵 Mercado Flex: todos entregados ✅", "No queda ningún Flex pendiente de entregar hoy.", 3);
  await avisar(`👀 Vigilando ${ids.length} entregas Flex`, `Te aviso apenas Mercado Libre marque cada una como entregada (reviso cada 2 min hasta las ${process.env.HASTA || "23:59"}):\n` + ids.map(id => "• " + nombre(id)).join("\n"), 3, ["eyes"]);
  const quedan = new Set(ids);
  while (quedan.size && Date.now() < FIN) {
    await espera(120e3);
    for (const id of [...quedan]) {
      let sh; try { sh = await ml("/shipments/" + id); } catch { continue; }
      const st = [sh.status, sh.substatus].filter(Boolean).join("/");
      if (/^delivered/.test(st)) { quedan.delete(id); await avisar(`✅ Flex entregado (${ids.length - quedan.size}/${ids.length})`, `${nombre(id)}\nMarcado entregado a las ${hora()}.` + (quedan.size ? `\nQuedan ${quedan.size}.` : "\n🎉 Ya se entregaron todos.")); }
      else if (/^(cancelled|not_delivered)/.test(st) || /returning|not_delivered/.test(st)) { quedan.delete(id); await avisar("⚠️ Flex con novedad", `${nombre(id)}\nEstado en Mercado Libre: ${st} (${hora()}).`, 5, ["warning"]); }
    }
    console.log(`${hora()} · quedan ${quedan.size}`);
  }
  if (quedan.size) await avisar(`⏰ ${quedan.size} Flex siguen sin entregar`, "Terminó la vigilancia y estos siguen pendientes en Mercado Libre:\n" + [...quedan].map(id => "• " + nombre(id)).join("\n"), 4, ["hourglass"]);
})().catch(async e => { console.error("ERROR:", e.message); await avisar("⚠️ Falló la vigilancia de Flex", e.message.slice(0, 200), 3, ["warning"]); process.exit(1); });
