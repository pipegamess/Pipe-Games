// Diagnóstico (solo lectura): datos de stock de unos SKU de Falabella (BusinessUnits completos)
const { llamar, lista } = require("./falabella");
(async () => {
  const skus = String(process.env.SKUS || "").split(",").map(s => s.trim()).filter(Boolean);
  const j = await llamar("GetProducts", { Filter: "all", SkuSellerList: JSON.stringify(skus), Limit: "100" });
  const b = (j.SuccessResponse && j.SuccessResponse.Body) || {};
  for (const p of lista(b.Products && (b.Products.Product || b.Products)))
    console.log("SKU", p.SellerSku, "|", String(p.Name).slice(0, 40), "| Quantity", p.Quantity, "| BU", JSON.stringify(p.BusinessUnits).slice(0, 600));
})().catch(e => { console.error("ERROR", e.message); process.exit(1); });
