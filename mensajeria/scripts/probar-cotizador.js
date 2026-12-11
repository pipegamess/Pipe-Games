// Prueba el cotizador de envíos con TODOS los municipios del país (los mismos que ofrece el catálogo).
// Lo corre a mano el workflow "Probar cotizador de envíos". Va despacio para no chocar con el límite de Skydropx,
// y de paso deja cada cotización guardada 24 horas en el Worker (los clientes ven el valor al instante).
// Resultado: stock/cotizador-prueba.json y el resumen en la página del workflow.
const fs = require("fs");
const path = require("path");
const RAIZ = path.join(__dirname, "..", "..");
const URL_COT = "https://skydropx-pipegames.pipe-games22.workers.dev/cotizar";
const PAUSA = Number(process.env.PAUSA_MS || 2500);
const SOLO = (process.env.SOLO_DEPTO || "").trim().toLowerCase();

const txt = fs.readFileSync(path.join(RAIZ, "mensajeria", "tarifas-envio.js"), "utf8");
const raw = JSON.parse(txt.match(/const ENVIO_MUNICIPIOS_RAW = (\{.*?\});/s)[1]);
const norm = s => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const LOCALES = new Set(["bogota|cundinamarca", "bogota|bogota d.c.", "chia|cundinamarca", "soacha|cundinamarca"]);
const lista = [];
for (const [d, cs] of Object.entries(raw)) for (const c of cs.split("|")) {
  if (LOCALES.has(norm(c) + "|" + norm(d))) continue;
  if (SOLO && norm(d) !== SOLO) continue;
  lista.push({ c, d });
}
const espera = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  console.log(`Probando ${lista.length} municipios (pausa ${PAUSA} ms)…`);
  const ok = [], mal = [];
  for (let i = 0; i < lista.length; i++) {
    const { c, d } = lista[i];
    let res = null, err = "";
    for (let intento = 1; intento <= 3 && !res; intento++) {
      try {
        const r = await fetch(URL_COT, { method: "POST", headers: { "Content-Type": "application/json", "Origin": "https://pipegames.com.co" }, body: JSON.stringify({ ciudad: c, depto: d }), signal: AbortSignal.timeout(90000) });
        const j = await r.json().catch(() => ({}));
        const t = j.tarifas || {};
        if (t.envia || t.inter) res = t; else { err = j.error || ("HTTP " + r.status); if (/limite|429|minuto/i.test(err)) await espera(15000); }
      } catch (e) { err = e.message; }
      if (!res && intento < 3) await espera(4000);
    }
    if (res) ok.push({ c, d, envia: res.envia || null, inter: res.inter || null }); else mal.push({ c, d, error: err });
    if ((i + 1) % 25 === 0) console.log(`${i + 1}/${lista.length} · bien ${ok.length} · fallan ${mal.length}`);
    await espera(PAUSA);
  }
  const salida = { fecha: new Date().toISOString(), total: lista.length, bien: ok.length, fallan: mal.length, fallidos: mal,
    sinEnvia: ok.filter(x => !x.envia).map(x => x.c + " - " + x.d), sinInter: ok.filter(x => !x.inter).map(x => x.c + " - " + x.d) };
  fs.writeFileSync(path.join(RAIZ, "stock", "cotizador-prueba.json"), JSON.stringify(salida, null, 1));
  const resumen = [`## Cotizador de envíos: ${ok.length} de ${lista.length} municipios cotizan`, "",
    mal.length ? "### No cotizan\n" + mal.map(x => `- ${x.c} - ${x.d}: ${x.error}`).join("\n") : "Todos los municipios cotizan. ✅",
    "", `Solo Envía (sin Interrapidísimo): ${salida.sinInter.length} · Solo Interrapidísimo (sin Envía): ${salida.sinEnvia.length}`].join("\n");
  console.log(resumen);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, resumen + "\n");
})();
