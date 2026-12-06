// Diagnóstico de pedidos de Mercado Libre (solo estado, fechas y etiquetas; sin datos de clientes)
const { ml } = require("./comun");
(async () => {
  const yo = await ml("/users/me");
  for (const id of (process.env.IDS || "").split(/[ ,]+/).filter(Boolean)) {
    for (const q of [`/orders/search?seller=${yo.id}&q=${id}`, `/orders/search?seller=${yo.id}&pack_id=${id}`]) {
      try {
        const r = await ml(q);
        for (const o of r.results || []) console.log(id, "→ pedido", o.id, "pack", o.pack_id, "creado", o.date_created, "estado", o.status, "etiquetas", (o.tags || []).join(","), "envío", o.shipping && o.shipping.id);
        if ((r.results || []).length) break; else console.log(id, "sin resultados con", q.split("&")[1].split("=")[0]);
      } catch (e) { console.log(id, "error", e.message.slice(0, 120)); }
    }
  }
})();
