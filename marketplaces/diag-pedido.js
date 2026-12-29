// Diagnóstico de pedidos de Mercado Libre (solo estado, fechas y etiquetas; sin datos de clientes)
// Con ENVIOS=1 muestra también las fechas del envío (límite de despacho, entrega, etiqueta) sin direcciones.
const { ml } = require("./comun");
const PRIVADO = /address|receiver|sender|destination|origin|buyer|phone|name|comments|zip|city|street|geolocation/i;
const limpiar = o => JSON.parse(JSON.stringify(o, (k, v) => (k && PRIVADO.test(k)) ? undefined : v));
// misma regla que el Worker (/sync/anotados → despachos)
function fechaDespachoML(s) {
  const so = s.shipping_option || {}, et = so.estimated_delivery_time || {}, d = x => (x ? String(x).slice(0, 10) : "");
  const buf = d(so.buffering && so.buffering.date);
  let f = /self_service/.test(s.logistic_type || "") ? d(et.date) : d(et.pay_before);
  if (buf && (!f || buf > f)) f = buf;
  return f;
}
(async () => {
  // W + envíos (W48888814776,W...): pregunta al Worker la fecha de despacho, igual que el botón del Excel
  const w = (process.env.IDS || "").split(/[ ,]+/).filter(x => /^W\d+$/i.test(x)).map(x => x.slice(1));
  // NTFYLOG: títulos y horas de los avisos de ntfy de las últimas 2 horas (sin el texto)
  if ((process.env.IDS || "").split(/[ ,]+/).includes("NTFYLOG")) {
    const r = await fetch("https://ntfy.sh/" + process.env.NTFY_TEMA + "/json?poll=1&since=2h");
    console.log("NTFY", r.status);
    for (const l of (await r.text()).split("\n").filter(Boolean)) { try { const j = JSON.parse(l); console.log("NTFY", new Date((j.time - 5 * 3600) * 1000).toISOString().slice(11, 19), j.event, j.title || "", "|", String(j.message || "").split("\n").length, "líneas"); if (/^(⚠️ Error|🟡 Venta|🟢 Venta)/u.test(j.title || "")) console.log("NTFYTXT", String(j.message || "").slice(0, 260)); } catch {} }
    return;
  }
  // SALUD: marcas de versión del Worker publicado
  if ((process.env.IDS || "").split(/[ ,]+/).includes("SALUD")) {
    const r = await fetch("https://skydropx-pipegames.pipe-games22.workers.dev/salud"), t = await r.text();
    console.log("SALUD", r.status, (t.match(/"(ventasViejas|avisoVentasReintento|avisosRespaldo)":[^,}]+/g) || []).join(" "));
    return;
  }
  // PNTFY: manda al Worker una lista de prueba de PEND IMPRESION (igual que el botón del Excel) para probar el aviso
  if ((process.env.IDS || "").split(/[ ,]+/).includes("PNTFY")) {
    const r = await fetch("https://skydropx-pipegames.pipe-games22.workers.dev/sync/anotados", { method: "POST", headers: { "Content-Type": "application/json", "X-Clave": process.env.ML_WORKER_CLAVE },
      body: JSON.stringify({ pendImpresion: ["PRUEBA | AVISO DE PRUEBA DEL BOTON PEND IMPRESION | -"] }) });
    console.log("WORKER", r.status, (await r.text()).slice(0, 500));
    return;
  }
  if (w.length) {
    const { WORKER, CLAVE } = { WORKER: "https://skydropx-pipegames.pipe-games22.workers.dev", CLAVE: process.env.ML_WORKER_CLAVE };
    const r = await fetch(WORKER + "/sync/anotados", { method: "POST", headers: { "Content-Type": "application/json", "X-Clave": CLAVE }, body: JSON.stringify({ despachos: w }) });
    console.log("WORKER", r.status, (await r.text()).slice(0, 1500));
    return;
  }
  const yo = await ml("/users/me");
  for (const id of (process.env.IDS || "").split(/[ ,]+/).filter(Boolean)) {
    if (/^E\d+$/i.test(id)) {   // E + número de envío: solo el envío y su fecha de despacho
      try { const s = await ml("/shipments/" + id.slice(1)); const so = s.shipping_option || {}, et = so.estimated_delivery_time || {};
        console.log("DESPACHO", id, s.logistic_type, s.status, s.substatus, "buffering", (so.buffering || {}).date, "entrega", et.date, "pay_before", et.pay_before, "→", fechaDespachoML(s)); }
      catch (e) { console.log("DESPACHO", id, "error", e.message.slice(0, 200)); }
      continue;
    }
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
