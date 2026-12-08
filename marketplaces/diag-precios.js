// Verificación: llegadas activadas con precio (estado pa) → precio actual en ML/Falabella y lo que realmente queda vs LISTADO
const { leer, ml } = require("./comun");
const { llegados, precioFalabella } = require("./precios");
const { llamar, lista } = require("./falabella");
(async () => {
  const eml = leer("marketplaces/estado-ml.json", {}), efa = leer("marketplaces/estado-falabella.json", {});
  const mapaML = leer("marketplaces/mapa-ml.json", {});
  const yo = await ml("/users/me");
  console.log("=== MERCADO LIBRE ===");
  for (const [id, e] of Object.entries(eml)) {
    if (!e || !e.pa) continue;
    try {
      const it = await ml("/items/" + id);
      const p = Number(it.price);
      const d = await ml(`/sites/MCO/listing_prices?price=${p}&listing_type_id=${it.listing_type_id}&category_id=${it.category_id}`);
      const x = Array.isArray(d) ? (d.find(y => y.listing_type_id === it.listing_type_id) || d[0]) : d;
      const cargo = Number(x.sale_fee_amount);
      let envio = 0;
      if (p >= 60000) { const s = await ml(`/users/${yo.id}/shipping_options/free?item_id=${id}&item_price=${p}&verbose=true`); envio = Number(s.coverage.all_country.list_cost); }
      const ret = Math.round(p * 0.02), queda = Math.round(p - cargo - envio - ret);
      const k = mapaML[id] || "?"; const neto = llegados[k] ? llegados[k].precio : e.pa.n;
      console.log(`PML\t${id}\t${it.title.slice(0, 50)}\t${it.status}\t${it.available_quantity}\t${p}\t${cargo}\t${envio}\t${ret}\t${queda}\t${neto}\t${queda >= neto ? "OK" : "FALTA " + (neto - queda)}`);
    } catch (err) { console.log(`PML\t${id}\tERROR ${err.message.slice(0, 120)}`); }
  }
  console.log("=== FALABELLA ===");
  const skus = Object.entries(efa).filter(([s, e]) => e && e.pa).map(([s]) => s);
  for (const sku of skus) {
    try {
      const j = await llamar("GetProducts", { SkuSellerList: JSON.stringify([sku]) });
      const p0 = lista(j.SuccessResponse.Body.Products && (j.SuccessResponse.Body.Products.Product || j.SuccessResponse.Body.Products))[0] || {};
      const bu = lista(p0.BusinessUnits && (p0.BusinessUnits.BusinessUnit || p0.BusinessUnits))[0] || {};
      const precio = Number(bu.Price || p0.Price), oferta = Number(bu.SpecialPrice || p0.SpecialPrice) || 0;
      const vende = oferta && oferta < precio ? oferta : precio;
      const k = Object.keys(llegados).find(k => true && efa[sku].pa) ;
      const r = efa[sku].pa;
      console.log(`PFA\t${sku}\t${String(p0.Name || "").slice(0, 50)}\t${bu.Status || p0.Status}\t${bu.Stock ?? p0.Quantity}\tprecio ${precio}\toferta ${oferta}\tneto objetivo ${r.n}\tcalculado ${r.p}`);
    } catch (err) { console.log(`PFA\t${sku}\tERROR ${err.message.slice(0, 120)}`); }
  }
})().catch(e => { console.error("ERROR:", e.message); process.exit(1); });
