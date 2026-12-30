// Crea en Falabella una publicación nueva (con sus variantes) descrita en marketplaces/nuevos-falabella.json.
// Nunca toca un SKU que ya exista. MODO=prueba (por defecto): muestra lo que enviaría. MODO=real: lo envía.
const fs = require("fs"), path = require("path");
const { llamar, lista } = require("./falabella");
const LLAVE = String(process.env.LLAVE || "").trim(), REAL = process.env.MODO === "real";
const N = JSON.parse(fs.readFileSync(path.join(__dirname, "nuevos-falabella.json"), "utf8"))[LLAVE];
const x = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const esperar = ms => new Promise(r => setTimeout(r, ms));
async function enviar(accion, cuerpo) {
  const j = await llamar(accion, {}, '<?xml version="1.0" encoding="UTF-8" ?>\n<Request>' + cuerpo + "</Request>");
  const h = (j.SuccessResponse && j.SuccessResponse.Head) || {}, feed = h.RequestId || h.FeedId;
  console.log(accion, "aceptado, feed", feed);
  for (let i = 0; feed && i < 12; i++) {
    await esperar(15000);
    try {
      const st = await llamar("FeedStatus", { FeedID: feed }), t = JSON.stringify((st.SuccessResponse && st.SuccessResponse.Body) || st);
      if (i === 11 || /"Status":"(Finished|Error|Canceled)"/i.test(t)) { console.log(accion, "estado", t.slice(0, 2500)); return; }
    } catch (e) { console.log("FeedStatus:", e.message); }
  }
}
(async () => {
  if (!N) throw new Error("no hay publicación nueva con la llave " + LLAVE);
  const skus = N.variantes.map(v => v.sku);
  const leer = async () => { const j = await llamar("GetProducts", { Filter: "all", SkuSellerList: JSON.stringify(skus) }); const b = j.SuccessResponse.Body; return lista(b.Products && (b.Products.Product || b.Products)).filter(p => skus.includes(String(p.SellerSku))); };
  const ya = (await leer()).map(p => p.SellerSku + " " + p.Name);
  if (ya.length) throw new Error("ya existen: " + ya.join(" | "));
  for (const f of N.variantes.flatMap(v => v.fotos)) { const r = await fetch(f); if (!r.ok || !/image/.test(r.headers.get("content-type") || "")) throw new Error("la foto no abre: " + f); }
  const xml = N.variantes.map(v => `<Product><SellerSku>${x(v.sku)}</SellerSku><ParentSku>${x(N.padre)}</ParentSku><Name>${x(N.nombre)}</Name><Variation>${x(v.color)}</Variation><Color>${x(v.color)}</Color><PrimaryCategory>${x(N.categoria)}</PrimaryCategory><Description><![CDATA[${N.descripcion}]]></Description><Brand>${x(N.marca)}</Brand>`
    + `<BusinessUnits><BusinessUnit><OperatorCode>faco</OperatorCode><Price>${N.precio}</Price><SpecialPrice>${N.oferta}</SpecialPrice><SpecialFromDate>${N.ofertaDesde}</SpecialFromDate><SpecialToDate>${N.ofertaHasta}</SpecialToDate><Stock>${v.stock}</Stock><Status>active</Status></BusinessUnit></BusinessUnits>`
    + `<ProductData>${Object.entries(N.atributos).map(([k, a]) => `<${k}>${x(a)}</${k}>`).join("")}</ProductData></Product>`).join("");
  console.log(xml.slice(0, 1800));
  if (!REAL) return console.log("MODO prueba: no se envió nada");
  await enviar("ProductCreate", xml);
  await esperar(20000);
  const creados = (await leer()).map(p => String(p.SellerSku)); console.log("CREADOS", creados.join(" ") || "(ninguno)");
  const con = N.variantes.filter(v => creados.includes(v.sku));
  if (con.length) await enviar("Image", con.map(v => `<ProductImage><SellerSku>${x(v.sku)}</SellerSku><Images>${v.fotos.map(f => `<Image>${x(f)}</Image>`).join("")}</Images></ProductImage>`).join(""));
  for (const p of await leer()) console.log("QUEDÓ", JSON.stringify({ sku: p.SellerSku, nombre: p.Name, var: p.Variation, padre: p.ParentSku, qc: p.QCStatus, bu: p.BusinessUnits, fotos: p.Images }));
})().catch(e => { console.error("ERROR", e.message); process.exit(1); });
