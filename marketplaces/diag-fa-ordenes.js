// Diagnóstico (solo lectura, sin datos de clientes): pedidos de Falabella desde DESDE con su estado y SKU.
const { llamar, lista } = require("./falabella");
(async () => {
  const desde = new Date(process.env.DESDE || Date.now() - 2 * 864e5).toISOString().replace(/\.\d{3}Z$/, "+00:00");
  const os = [];
  for (const q of [{ CreatedAfter: desde }, { UpdatedAfter: desde }]) for (let off = 0; off < 1000; off += 100) {
    const b = (await llamar("GetOrders", { ...q, Limit: "100", Offset: String(off) })).SuccessResponse.Body || {};
    const l = lista(b.Orders && (b.Orders.Order || b.Orders)).map(x => (x && x.Order) || x);
    for (const o of l) if (!os.some(x => x.OrderId === o.OrderId)) os.push(o);
    if (l.length < 100) break;
  }
  console.log("pedidos", os.length);
  for (const o of os) {
    let its = [];
    try { const r = (await llamar("GetOrderItems", { OrderId: String(o.OrderId) })).SuccessResponse.Body || {}; its = lista(r.OrderItems && (r.OrderItems.OrderItem || r.OrderItems)).map(x => (x && x.OrderItem) || x); } catch {}
    for (const it of its) console.log("FA", o.OrderId, "#" + o.OrderNumber, o.CreatedAt, "|", JSON.stringify(o.Statuses || o.Status), "| item", it.Status, "|", it.Sku, "|", String(it.Name).slice(0, 55));
  }
})().catch(e => { console.error("ERROR", e.message); process.exit(1); });
