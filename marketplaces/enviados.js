// Revisión diaria (8 p. m.): ventas de Mercado Libre y Falabella ENVIADAS que aún no figuran entregadas.
// 1) actualiza la lista de entregados en el Worker (el Excel pasa ENVIADO → ENTREGADO al abrir / cada hora)
// 2) envía al celular (ntfy) las que llevan más de 5 días en camino o tuvieron problema (devolución, no entregado)
// En el registro de GitHub solo salen cantidades: el detalle va únicamente al celular.
const { enviarEntregas, llamar, lista } = require("./falabella");
const { ml } = require("./comun");
const dia = iso => new Date(Date.parse(iso) - 5 * 3600e3).toISOString().slice(0, 10);
const LIMITE = Date.now() - 5 * 864e5;
// Flex (los entrega Felipe): vendido antes de la hora de corte se entrega ese mismo día; después, al día siguiente
// 14-dic-2026: por temporada el corte pasó de las 3 p. m. a las 2 p. m. (para volver a las 3 p. m., poner 15)
const CORTE_FLEX = 14;
const bog = t => new Date(t - 5 * 3600e3);
const entregaFlex = iso => { const d = bog(Date.parse(iso)); if (d.getUTCHours() >= CORTE_FLEX) d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
const HOY = bog(Date.now()).toISOString().slice(0, 10);
// 23-dic-2026 (Felipe): la fecha de entrega del Flex es la que Mercado Libre programó para el envío
// (shipping_option.estimated_delivery_time.date, la misma regla del Worker y del Excel); la hora de corte queda solo de respaldo
const fechaFlex = (sh, iso) => { const so = (sh && sh.shipping_option) || {}, et = so.estimated_delivery_time || {}, buf = so.buffering && so.buffering.date ? String(so.buffering.date).slice(0, 10) : "";
  let f = et.date ? String(et.date).slice(0, 10) : ""; if (buf && (!f || buf > f)) f = buf; return f || entregaFlex(iso); };   // si ML retiene la etiqueta (buffering) hasta otro día, ese día
const LIMITE_FLEX = Date.now() + 864e5;
(async () => {
  const r = await enviarEntregas().catch(e => ({ error: e.message }));
  const malML = [], malFA = [], flex = [];
  const enviados = {};   // despachados sin entregar → Worker (el Excel pasa PEND ENVIO / PEND IMPRESION → ENVIADO)
  // Mercado Libre: pedidos pagados de los últimos 45 días sin etiqueta "delivered"
  try {
    const yo = await ml("/users/me");
    const desde = new Date(Date.now() - 45 * 864e5).toISOString().slice(0, 10) + "T00:00:00.000-05:00";
    for (let off = 0; off < 2000; off += 50) {
      const res = await ml(`/orders/search?seller=${yo.id}&order.date_created.from=${encodeURIComponent(desde)}&sort=date_desc&limit=50&offset=${off}`);
      for (const o of res.results || []) {
        const t = o.tags || [];
        if (o.status !== "paid" || t.includes("delivered") || Date.parse(o.date_created) > LIMITE_FLEX || !(o.shipping && o.shipping.id)) continue;
        let st = "?", tipo = "", quien = "", sh = null;
        try { sh = await ml("/shipments/" + o.shipping.id); st = [sh.status, sh.substatus].filter(Boolean).join("/"); tipo = sh.logistic_type || ""; quien = (sh.receiver_address && sh.receiver_address.receiver_name) || ""; } catch {}
        // 14-dic-2026: también cuenta como despachado lo que ya dejó en la agencia o recogió la transportadora
        // (ML lo muestra "ready_to_ship/dropped_off" o "picked_up" hasta que la transportadora lo escanea en ruta)
        if (/^shipped|^ready_to_ship\/(dropped_off|picked_up|in_hub|in_packing_list|in_warehouse)/.test(st)) enviados["ML-" + o.id] = { c: "ML", f: dia(o.date_created), n: quien + " | PRODUCTO " + (o.order_items || []).map(x => x.item && x.item.title).join(" + ").toUpperCase().slice(0, 100) };
        if (/^(delivered|cancelled)/.test(st)) continue;
        const linea = `• ${dia(o.date_created)} ${(o.order_items || []).map(x => x.item && x.item.title).join(" + ").slice(0, 45)} — ${st} — #${o.id}`;
        if (tipo === "self_service") { const fe = fechaFlex(sh, o.date_created); if (fe <= HOY) flex.push(linea + (fe < HOY ? " ⚠️ atrasado" : "")); continue; }   // Mercado Flex: lo entrega Felipe
        if (Date.parse(o.date_created) > LIMITE) continue;
        if (/^(ready_to_ship|handling|pending)/.test(st)) continue;          // aún no despachado: lo ves en el Excel como PEND ENVÍO
        malML.push(linea);
      }
      if ((res.results || []).length < 50) break;
    }
  } catch (e) { malML.push("⚠️ error: " + e.message.slice(0, 80)); }
  // Falabella: pedidos de los últimos 45 días en estado shipped / failed / returned
  try {
    const iso = t => new Date(t).toISOString().replace(/\.\d{3}Z$/, "+00:00");
    for (let fin = Date.now(); fin > Date.now() - 45 * 864e5; fin -= 7 * 864e5) {
      const b = (await llamar("GetOrders", { CreatedAfter: iso(fin - 7 * 864e5), CreatedBefore: iso(fin), Limit: "100" })).SuccessResponse.Body || {};
      for (const o of lista(b.Orders && (b.Orders.Order || b.Orders)).map(x => (x && x.Order) || x)) {
        const st = lista(o.Statuses && (o.Statuses.Status || o.Statuses)).map(x => x && typeof x === "object" ? Object.values(x).join(",") : String(x)).join(",");
        if (/shipped/i.test(st) && !/delivered/i.test(st)) enviados["FA-" + o.OrderId] = { c: "FA", f: String(o.CreatedAt).slice(0, 10), n: [o.CustomerFirstName, o.CustomerLastName].filter(Boolean).join(" ") };
        if (!/shipped|failed|returned/i.test(st) || /delivered/i.test(st) || Date.parse(o.CreatedAt) > LIMITE) continue;
        malFA.push(`• ${String(o.CreatedAt).slice(0, 10)} — ${st} — #${o.OrderId}`);
      }
    }
  } catch (e) { malFA.push("⚠️ error: " + e.message.slice(0, 80)); }
  try {
    const j = await (await fetch("https://skydropx-pipegames.pipe-games22.workers.dev/sync/entregados", { method: "POST", headers: { "Content-Type": "application/json", "X-Clave": process.env.ML_WORKER_CLAVE || "" }, body: JSON.stringify({ enviados }) })).json();
    console.log("Despachados sin entregar enviados al Worker: " + Object.keys(enviados).length + (j.ok ? "" : " (error)"));
  } catch (e) { console.log("No se pudieron enviar los despachados: " + e.message); }
  console.log(`Revisión: entregados nuevos ML ${r.ml ?? "?"} FA ${r.fa ?? "?"} · Flex sin entregar ${flex.length} · ML en camino >5 días ${malML.length} · Falabella ${malFA.length}`);
  // 15-dic-2026: la revisión de la noche deja la cantidad de Flex pendientes para que el flujo arranque la vigilancia (aviso uno a uno)
  if (process.env.GITHUB_OUTPUT) require("fs").appendFileSync(process.env.GITHUB_OUTPUT, `flex=${flex.length}\n`);
  if (!process.env.NTFY_TEMA || process.env.SIN_AVISO) return;   // corridas del día: solo actualizan el Excel, sin aviso al celular
  const msg = (flex.length ? `🛵 MERCADO FLEX — los entregas tú y siguen SIN ENTREGAR (${flex.length}):\n${flex.slice(0, 15).join("\n")}\n👀 Te aviso una por una apenas Mercado Libre las marque entregadas (hasta las 11:59 p. m.).\n\n` : "🛵 Mercado Flex: todos entregados ✅\n\n") + `Entregados nuevos cargados: ML ${r.ml ?? 0} · Falabella ${r.fa ?? 0} (el Excel los pasa a ENTREGADO al abrirlo).\n\n` +
    `MERCADO LIBRE — enviados hace más de 5 días sin entregar (${malML.length}):\n${malML.slice(0, 15).join("\n") || "ninguno"}\n\n` +
    `FALABELLA — enviados/novedad hace más de 5 días (${malFA.length}):\n${malFA.slice(0, 15).join("\n") || "ninguno"}`;
  await fetch("https://ntfy.sh/", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ topic: process.env.NTFY_TEMA, title: (flex.length ? `🛵 ${flex.length} Flex sin entregar · ` : "") + "📦 Revisión de ventas enviadas", message: msg.slice(0, 3800), priority: flex.length ? 4 : 3, tags: ["package"] }) });
})().catch(e => { console.error("ERROR:", e.message); process.exit(1); });
