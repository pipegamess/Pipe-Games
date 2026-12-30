// Solo lectura: estado de control de calidad (y motivo) de varios SKU de Falabella.
const { llamar, lista } = require("./falabella");
const S = String(process.env.SKUS || "").split(/[ ,]+/).filter(Boolean);
(async () => {
  try { const q = await llamar("GetQcStatus", { SkuSellerList: JSON.stringify(S) }); console.log("QC", JSON.stringify(q.SuccessResponse.Body)); } catch (e) { console.log("QC error", e.message); }
  const j = await llamar("GetProducts", { Filter: "all", SkuSellerList: JSON.stringify(S) }), b = j.SuccessResponse.Body;
  for (const p of lista(b.Products && (b.Products.Product || b.Products))) console.log("PROD", p.SellerSku, p.Variation, "qc", p.QCStatus, "fotos", JSON.stringify(p.Images), "score", p.ContentScore, "url", p.Url, JSON.stringify(p.BusinessUnits));
})().catch(e => { console.error("ERROR", e.message); process.exit(1); });
