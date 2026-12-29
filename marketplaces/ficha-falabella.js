// Cambia las FOTOS y la DESCRIPCIÓN de una publicación de Falabella (nunca precio, stock ni estado).
// Los datos salen de marketplaces/fichas-falabella.json: { "SKU": { "fotos": ["https://…"], "descripcion": "<p>…</p>" } }
// MODO=prueba (por defecto): solo comprueba que las fotos abren y muestra lo que enviaría. MODO=real: lo envía.
const fs = require("fs"), path = require("path");
const { llamar, lista } = require("./falabella");
const SKU = String(process.env.SKU || "").trim(), REAL = process.env.MODO === "real";
const ficha = JSON.parse(fs.readFileSync(path.join(__dirname, "fichas-falabella.json"), "utf8"))[SKU];
const x = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const esperar = ms => new Promise(r => setTimeout(r, ms));
async function enviar(accion, cuerpo) {
  const j = await llamar(accion, {}, '<?xml version="1.0" encoding="UTF-8" ?>\n<Request>' + cuerpo + "</Request>");
  const h = (j.SuccessResponse && j.SuccessResponse.Head) || {}, feed = h.RequestId || h.FeedId;
  console.log(accion, "aceptado, feed", feed);
  for (let i = 0; feed && i < 8; i++) {
    await esperar(15000);
    try {
      const st = await llamar("FeedStatus", { FeedID: feed }), t = JSON.stringify((st.SuccessResponse && st.SuccessResponse.Body) || st);
      if (i === 7 || /"Status":"(Finished|Error|Canceled)"/i.test(t)) { console.log(accion, "estado", t.slice(0, 1200)); return; }
    } catch (e) { console.log("FeedStatus:", e.message); }
  }
}
(async () => {
  if (!ficha) throw new Error("no hay ficha para el SKU " + SKU);
  for (const f of ficha.fotos || []) {
    const r = await fetch(f), n = (await r.arrayBuffer()).byteLength;
    console.log("FOTO", r.status, r.headers.get("content-type"), n, f);
    if (!r.ok || !/image/.test(r.headers.get("content-type") || "") || n < 5000) throw new Error("la foto no abre: " + f);
  }
  console.log("DESCRIPCION", ficha.descripcion || "(sin cambio)");
  if (!REAL) return console.log("MODO prueba: no se envió nada");
  const leerP = async () => { const j = await llamar("GetProducts", { Filter: "all", SkuSellerList: JSON.stringify([SKU]) }); const b = j.SuccessResponse.Body; return lista(b.Products && (b.Products.Product || b.Products)); };
  if (ficha.descripcion) {
    // Falabella exige BusinessUnits: se reenvía el mismo stock que tiene la publicación en este momento (precio y estado no se envían)
    const p = (await leerP())[0], bu = p && lista(p.BusinessUnits && p.BusinessUnits.BusinessUnit)[0];
    if (!bu || !/^\d+$/.test(String(bu.Stock))) throw new Error("no se pudo leer el stock actual");
    console.log("ANTES", JSON.stringify(bu));
    await enviar("ProductUpdate", `<Product><SellerSku>${x(SKU)}</SellerSku><Description><![CDATA[${ficha.descripcion}]]></Description><BusinessUnits><BusinessUnit><OperatorCode>${x(bu.OperatorCode)}</OperatorCode><Stock>${bu.Stock}</Stock></BusinessUnit></BusinessUnits></Product>`);
  }
  if ((ficha.fotos || []).length) await enviar("Image", `<ProductImage><SellerSku>${x(SKU)}</SellerSku><Images>${ficha.fotos.map(f => `<Image>${x(f)}</Image>`).join("")}</Images></ProductImage>`);
  for (const p of await leerP()) console.log("QUEDÓ", JSON.stringify({ fotos: p.Images, descripcion: p.Description, qc: p.QCStatus, bu: p.BusinessUnits }));
})().catch(e => { console.error("ERROR", e.message); process.exit(1); });
