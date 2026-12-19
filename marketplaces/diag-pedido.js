// Diagnóstico de pedidos de Mercado Libre (solo estado, fechas y etiquetas; sin datos de clientes)
// Con ENVIOS=1 muestra también las fechas del envío (límite de despacho, entrega, etiqueta) sin direcciones.
const { ml } = require("./comun");
const PRIVADO = /address|receiver|sender|destination|origin|buyer|phone|name|comments|zip|city|street|geolocation/i;
const limpiar = o => JSON.parse(JSON.stringify(o, (k, v) => (k && PRIVADO.test(k)) ? undefined : v));
(async () => {
  const yo = await ml("/users/me");
  for (const id of (process.env.IDS || "").split(/[ ,]+/).filter(Boolean)) {
    for (const q of [`/orders/search?seller=${yo.id}&q=${id}`, `/orders/search?seller=${yo.id}&pack_id=${id}`]) {
      try {
        const r = await ml(q);
        for (const o of r.results || []) {
          console.log(id, "→ pedido", o.id, "pack", o.pack_id, "creado", o.date_created, "estado", o.status, "etiquetas", (o.tags || []).join(","), "envío", o.shipping && o.shipping.id);
          if (process.env.ENVIOS && o.shipping && o.shipping.id) {
            try { console.log("ENVIO", id, JSON.stringify(limpiar(await ml("/shipments/" + o.shipping.id)))); } catch (e) { console.log("ENVIO", id, "error", e.message.slice(0, 200)); }
          }
        }
        if ((r.results || []).length) break; else console.log(id, "sin resultados con", q.split("&")[1].split("=")[0]);
      } catch (e) { console.log(id, "error", e.message.slice(0, 120)); }
    }
  }
})();
