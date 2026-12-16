// Diagnóstico (solo lectura): nombre de cada oferta de Éxito por EAN (API de productos), para enlazarlas con el Excel.
const fs = require("fs"), path = require("path");
const LOGIN = "https://chtu7brjqk.execute-api.us-east-1.amazonaws.com/prod/AuthAPI";
const PRODUCTOS = "https://rbrefxe0d8.execute-api.us-east-1.amazonaws.com/External-pdn/products";
const U = String(process.env.EXITO_USERNAME || "").trim(), C = String(process.env.EXITO_PASSWORD || "").trim(), K = String(process.env.EXITO_API_KEY || "").trim();
const of = JSON.parse(fs.readFileSync(path.join(__dirname, "precios-exito.json"), "utf8")).ofertas;
(async () => {
  const r = await fetch(LOGIN, { method: "POST", headers: { "Content-Type": "application/json", "x-api-key": K }, body: JSON.stringify({ Email: U, Password: C }) });
  const tk = ((await r.json()).Data || {}).IdToken;
  const out = [];
  const uno = async o => {
    for (let i = 0; i < 3; i++) {
      try {
        const x = await fetch(`${PRODUCTOS}?culture=es-CO&limit=5&page=0&ean=${encodeURIComponent(o.ean)}`, { headers: { Authorization: tk, "x-api-key": K } });
        const j = await x.json(); const l = (j.data && j.data.list) || [];
        const p = l.find(p => String(p.ean).replace(/^0+/, "") === String(o.ean).replace(/^0+/, "")) || l[0];
        return out.push(`NOMBRE|${o.ean}|${p ? p.name : "?"}`);
      } catch { await new Promise(s => setTimeout(s, 1000)); }
    }
    out.push(`NOMBRE|${o.ean}|?`);
  };
  for (let i = 0; i < of.length; i += 8) await Promise.all(of.slice(i, i + 8).map(uno));
  console.log(out.join("\n"));
})().catch(e => { console.error("ERROR:", e.message); process.exit(1); });
