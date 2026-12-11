// Revisión general del ecosistema: páginas públicas, Workers (salud) y cotizador. No cambia nada.
const SITIO = "https://pipegames.com.co";
const SKY = "https://skydropx-pipegames.pipe-games22.workers.dev", IG = "https://agente-instagram.pipe-games22.workers.dev";
const paginas = ["/", "/inicio/", "/mensajeria/", "/mensajeria/envio.html", "/mensajeria/saldo.html", "/mensajeria/rastreo.html", "/opiniones/", "/opinar.html",
  "/garantias.html", "/terminos.html", "/privacidad.html", "/stock/", "/marketplace/", "/calculadoras/", "/equipo/", "/publicaciones/", "/espera/",
  "/stock.json", "/mensajeria/tarifas-envio.js", "/mensajeria/productos-catalogo.js", "/catalogo-meta.csv", "/asistente/widget.js", "/portadas/sitio/logo.webp"];
const t0 = () => Date.now();
async function get(u, opt) { const a = t0(); try { const r = await fetch(u, { ...(opt || {}), signal: AbortSignal.timeout(60000) }); const txt = await r.text(); return { s: r.status, ms: t0() - a, txt }; } catch (e) { return { s: 0, ms: t0() - a, txt: e.message }; } }
(async () => {
  const out = [];
  for (const p of paginas) { const r = await get(SITIO + p); out.push(`${r.s === 200 ? "✅" : "❌"} ${p} · ${r.s} · ${r.ms} ms · ${(r.txt.length / 1024).toFixed(0)} KB`); }
  const s1 = await get(SKY + "/salud"); out.push((s1.s === 200 ? "✅" : "❌") + " Worker Skydropx /salud: " + s1.txt.slice(0, 900));
  const s2 = await get(IG + "/salud"); out.push((s2.s === 200 ? "✅" : "❌") + " Worker Instagram /salud: " + s2.txt.replace(/"cuenta":"[^"]*"/, '"cuenta":"(oculta)"').slice(0, 900));
  for (const [c, d] of [["Medellín", "Antioquia"], ["Cali", "Valle del Cauca"], ["Leticia", "Amazonas"], ["Girardot", "Cundinamarca"]]) {
    const r = await get(SKY + "/cotizar", { method: "POST", headers: { "Content-Type": "application/json", "Origin": "https://pipegames.com.co" }, body: JSON.stringify({ ciudad: c, depto: d }) });
    out.push(`${/tarifas/.test(r.txt) && !/error/.test(r.txt) ? "✅" : "❌"} Cotizar ${c}: ${r.txt.slice(0, 160)} · ${r.ms} ms`);
  }
  const op = await get(SKY + "/opiniones"); out.push((op.s === 200 ? "✅" : "❌") + " Opiniones públicas: " + op.s + " · " + op.txt.slice(0, 120));
  const txt = out.join("\n"); console.log(txt);
  if (process.env.GITHUB_STEP_SUMMARY) require("fs").appendFileSync(process.env.GITHUB_STEP_SUMMARY, "## Revisión del ecosistema\n\n" + out.map(x => "- " + x).join("\n") + "\n");
})();
