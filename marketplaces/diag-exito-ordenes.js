// Diagnóstico (solo lectura) de la API de órdenes de Éxito: cuenta pedidos por estado y muestra
// número de orden, fecha, estado, EAN, cantidad y enlace con el Excel. NO muestra datos de clientes.
const fs = require("fs"), path = require("path");
const RAIZ = path.join(__dirname, "..");
const LOGIN = "https://chtu7brjqk.execute-api.us-east-1.amazonaws.com/prod/AuthAPI";
const ORDENES = "https://cl9k3h7xr4.execute-api.us-east-1.amazonaws.com/orders-pdn/api/orders";
const U = String(process.env.EXITO_USERNAME || "").trim(), C = String(process.env.EXITO_PASSWORD || "").trim(), K = String(process.env.EXITO_API_KEY || "").trim();
const codigos = JSON.parse(fs.readFileSync(path.join(RAIZ, "marketplaces/codigos.json"), "utf8"));
const sinCeros = c => String(c || "").replace(/\D/g, "").replace(/^0+/, "");
const porCodigo = {}; for (const [k, cs] of Object.entries(codigos)) for (const c of cs) porCodigo[sinCeros(c)] = k;
(async () => {
  const r = await fetch(LOGIN, { method: "POST", headers: { "Content-Type": "application/json", "x-api-key": K }, body: JSON.stringify({ Email: U, Password: C }) });
  const tk = ((await r.json()).Data || {}).IdToken; if (!tk) throw new Error("sin token " + r.status);
  const hoy = new Date(Date.now() - 5 * 3600e3), ini = new Date(hoy - 20 * 864e5);
  const f = d => d.toISOString().slice(0, 10).replace(/-/g, "/");
  for (const q of [`idStatusOrder=35`, `dateOrderInitial=${f(ini)}&dateOrderFinal=${f(hoy)}`]) {
    const u = `${ORDENES}?culture=es-CO&limit=100&${q}`;
    const x = await fetch(u, { headers: { Authorization: tk, "x-api-key": K } });
    const t = await x.text(); let j; try { j = JSON.parse(t); } catch { j = {}; }
    console.log(`\n== ${q} → HTTP ${x.status} · claves ${Object.keys(j).join(",")}`);
    if (!x.ok) { console.log(t.slice(0, 400)); continue; }
    const d = j; const l = Array.isArray(j.viewModel) ? j.viewModel : []; console.log("count", j.count, "· paginationToken", j.paginationToken ? "sí" : "no");
    console.log("data:", Array.isArray(d) ? "lista" : Object.keys(d || {}).join(","), "· pedidos:", l.length, "· total:", d.total ?? d.Total ?? "?");
    if (l[0]) { const o0 = l[0], p0 = (o0.products || [])[0] || {}; const priv = /client|identification|address|phone|email|cell|city|depart|name$/i;
      console.log("PRODUCTO campos:", JSON.stringify(Object.fromEntries(Object.entries(p0).filter(([k]) => !priv.test(k) || k === "nameProduct"))).slice(0, 900));
      console.log("PEDIDO campos:", Object.keys(o0).join(","));
      for (const o of l.slice(0, 12)) console.log("MONTOS", o.orderNumber, "total", o.costTotalOrder, "envio", o.costTotalShipping, "comision", o.costTotalCommission, "tipo", o.typeDespatchOrder, "items", (o.products || []).map(p => [p.ean, p.quantity, p.price, p.unitPrice, p.costProduct, p.priceProduct, p.commission, p.costCommission].join("/")).join(" ; ")); }
    if (l[0]) console.log("campos de un pedido:", Object.keys(l[0]).join(","), "· campos de un producto:", Object.keys((l[0].products || [])[0] || {}).join(","));
    if (false) for (const p of o.products || [])
      console.log(o.orderNumber, "|", o.dateOrder, "|", o.idStatusOrder, o.statusOrder, "|", o.channel, "|", p.ean, "x", p.quantity, "|", p.idStatusProduct, p.statusProduct, "|", String(p.nameProduct || "").slice(0, 60), "| Excel:", porCodigo[sinCeros(p.ean)] || "-", "| total", o.costTotalOrder);
  }
})().catch(e => { console.error("ERROR:", e.message); process.exit(1); });
