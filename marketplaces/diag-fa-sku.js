// Diagnóstico temporal (solo lectura): publicaciones de iPad en Falabella
const { llamar, lista } = require("./falabella");
(async () => {
  const j = await llamar("GetProducts", { Filter: "all", SkuSellerList: JSON.stringify(["0641"]), Limit: "100" });
  const b = (j.SuccessResponse && j.SuccessResponse.Body) || {};
  for (const p of lista(b.Products && (b.Products.Product || b.Products))) console.log("DV", p.SellerSku, "|", p.Name, "|", p.QCStatus, "|", p.PrimaryCategory, "|", JSON.stringify(p.BusinessUnits));
})().catch(e => { console.error("ERROR", e.message); process.exit(1); });
