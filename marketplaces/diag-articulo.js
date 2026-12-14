// Diagnóstico de un artículo (sin datos de clientes ni precios): todos los pedidos de Mercado Libre y Falabella
// de los últimos N días cuyo título contiene TODAS las palabras de Q (separadas por espacio) y, si se da, la consola.
// Muestra: canal, pedido, pack, fecha Bogotá, estado, cantidad, título, envío y si el Worker lo tiene anotado.
const { ml } = require("./comun");
const { llamar, lista } = require("./falabella");
const DIAS = Number(process.env.DIAS || 40);
const PALABRAS = String(process.env.Q || "").toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "").split(/\s+/).filter(Boolean);
const norm = t => String(t || "").toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const coincide = t => PALABRAS.every(p => norm(t).includes(p));
const bog = t => new Date(Date.parse(t) - 5 * 3600e3).toISOString().slice(0, 16).replace("T", " ");
(async () => {
  const out = [];
  let w = {};
  try {
    const r = await fetch("https://skydropx-pipegames.pipe-games22.workers.dev/sync/pedidos?para=sync", { headers: { "X-Clave": process.env.ML_WORKER_CLAVE } });
    const d = await r.json(); for (const p of d.pedidos || []) w[p.id] = p;
    console.log("Worker: " + Object.keys(w).length + " pedidos (desde " + (d.desde ? new Date(Number(d.desde)).toISOString().slice(0, 10) : "?") + ")");
  } catch (e) { console.log("Worker error " + e.message); }
  const worker = id => { const p = w[id]; return !p ? "no está en el Worker" : (p.anotado ? "ANOTADO " + new Date(Number(p.anotado) - 5 * 3600e3).toISOString().slice(0, 16).replace("T", " ") : "SIN ANOTAR") + " · llaves " + JSON.stringify(p.llaves || []); };
  // Mercado Libre
  try {
    const yo = await ml("/users/me");
    const desde = new Date(Date.now() - DIAS * 864e5).toISOString().slice(0, 19) + ".000-00:00";
    for (let off = 0; off < 2000; off += 50) {
      const s = await ml(`/orders/search?seller=${yo.id}&sort=date_desc&limit=50&offset=${off}&order.date_created.from=${encodeURIComponent(desde)}`);
      for (const o of s.results || []) for (const it of o.order_items || []) {
        if (!coincide(it.item.title)) continue;
        out.push([bog(o.date_created), "ML", "ML-" + o.id, o.pack_id ? "pack " + o.pack_id : "", o.status, "cant " + it.quantity, it.item.id, it.item.title.slice(0, 70),
          "envío " + ((o.shipping && o.shipping.id) || ""), (o.order_items.length > 1 ? o.order_items.length + " artículos en el pedido" : ""), worker("ML-" + o.id)].join(" | "));
      }
      if (!s.results || s.results.length < 50) break;
    }
  } catch (e) { out.push("ML error " + e.message); }
  // Falabella
  try {
    const iso = t => new Date(t).toISOString().replace(/\.\d{3}Z$/, "+00:00");
    for (let fin = Date.now(); fin > Date.now() - DIAS * 864e5; fin -= 7 * 864e5) {
      for (let off = 0; off < 1000; off += 100) {
        const b = (await llamar("GetOrders", { CreatedAfter: iso(fin - 7 * 864e5), CreatedBefore: iso(fin), Limit: "100", Offset: String(off) })).SuccessResponse.Body || {};
        const os = lista(b.Orders && (b.Orders.Order || b.Orders)).map(x => (x && x.Order) || x);
        for (let i = 0; i < os.length; i += 50) {
          const grupo = os.slice(i, i + 50);
          const j = await llamar("GetMultipleOrderItems", { OrderIdList: "[" + grupo.map(o => o.OrderId).join(",") + "]" });
          const bb = (j.SuccessResponse && j.SuccessResponse.Body) || {};
          for (const o of lista(bb.Orders && (bb.Orders.Order || bb.Orders))) {
            const base = grupo.find(g => String(g.OrderId) === String(o.OrderId)) || {};
            const its = lista(o.OrderItems && (o.OrderItems.OrderItem || o.OrderItems));
            const mios = its.filter(it => coincide(it.Name));
            if (!mios.length) continue;
            const est = lista(base.Statuses && (base.Statuses.Status || base.Statuses)).map(x => typeof x === "object" ? Object.values(x).join() : x).join();
            out.push([String(base.CreatedAt || "").slice(0, 16), "FA", "FA-" + o.OrderId, "orden " + (base.OrderNumber || ""), est, "cant " + mios.length + " (de " + its.length + " ítems)",
              mios.map(m => m.Sku).join(","), String(mios[0].Name).slice(0, 70), mios.map(m => m.Status).join(","), "", worker("FA-" + o.OrderId)].join(" | "));
          }
        }
        if (os.length < 100) break;
      }
    }
  } catch (e) { out.push("FA error " + e.message); }
  out.sort();
  console.log(`Pedidos con «${PALABRAS.join(" ")}» en ${DIAS} días: ${out.length}`);
  for (const l of out) console.log("PEDIDO | " + l);
})().catch(e => { console.error("ERROR:", e.message); process.exit(1); });
