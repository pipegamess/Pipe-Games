// Revisión completa de precios de Mercado Libre (cifrada): llama al Worker de a 6 ventas hasta terminar
const fs = require("fs"), path = require("path"), crypto = require("crypto");
(async () => {
  const out = [];
  let desde = 0, total = 0, n = 0;
  for (let i = 0; i < 40 && desde !== null; i++) {
    const r = await fetch("https://skydropx-pipegames.pipe-games22.workers.dev/sync/revisar-ml?desde=" + desde + (process.env.TODAS === "1" ? "&todas=1" : ""), { method: "POST", headers: { "X-Clave": process.env.ML_WORKER_CLAVE } });
    const d = await r.json();
    if (!d.ok) { out.push("ERROR " + JSON.stringify(d)); break; }
    total = d.total;
    for (const x of d.revisadas) { n++; out.push(`OK\t${x.id}\t${new Date(Date.parse(x.fecha) - 5 * 3600e3).toISOString().slice(0, 10)}\t${String(x.titulo).slice(0, 50)}\t${x.neto}`); }
    for (const c of d.cambios) out.push(`CAMBIO\t${c.id}\t${String(c.titulo).slice(0, 50)}\t${c.cancelada ? "CANCELADA" : c.antes + " -> " + c.ahora + (c.flex ? " (FLEX)" : "")}\t${c.detalle || ""}`);
    for (const e of d.errores) out.push("ERR\t" + e);
    if (d.errorMP) out.push("MP\t" + d.errorMP);
    for (const [id, c] of Object.entries(d.costosFlex || {})) out.push("FLEXCOSTOS\t" + id + "\t" + c);
    desde = d.siguiente;
  }
  out.unshift(`TOTAL ${total} · revisadas ${n}`);
  // aviso al celular con lo que cambió (solo si hubo cambios)
  const camb = out.filter(l => l.startsWith("CAMBIO"));
  if (camb.length && process.env.NTFY_TEMA) await fetch("https://ntfy.sh/", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ topic: process.env.NTFY_TEMA, title: `💲 Mercado Libre: ${camb.length} precio${camb.length > 1 ? "s" : ""} corregido${camb.length > 1 ? "s" : ""}`, priority: 3, tags: ["moneybag"],
      message: camb.slice(0, 25).map(l => { const p = l.split("\t"); return "• " + p[2].slice(0, 38) + ": " + p[3].replace(/(\d)(?=(\d{3})+(?!\d))/g, "$1.").replace(" -> ", " → $"); }).join("\n") + "\n\nEl Excel lo corrige solo en la próxima revisión (Module4 v8)." }) }).catch(() => {});
  const txt = out.join("\n");
  const k = crypto.randomBytes(32), iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", k, iv);
  const dd = Buffer.concat([c.update(txt, "utf8"), c.final()]);
  const sobre = { k: crypto.publicEncrypt({ key: fs.readFileSync(path.join(__dirname, "clave-informes.pub.pem")), oaepHash: "sha256" }, k).toString("base64"), iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), d: dd.toString("base64") };
  console.log("INFORME_CIFRADO " + Buffer.from(JSON.stringify(sobre)).toString("base64"));
})().catch(e => { console.error("ERROR:", e.message); process.exit(1); });
