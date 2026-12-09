// Verificación (8-dic-2026): TODAS las llegadas con precio en LISTADO (stock.json → llegados) que están activas con stock
// en Mercado Libre o Falabella → lo que realmente queda vs el precio de LISTADO. Solo lee: no cambia nada.
const { leer, ml, platDe, enlazarML } = require("./comun");
const { llegados, precioFalabella } = require("./precios");
const { llamar, lista } = require("./falabella");
(async () => {
  const mapaML = leer("marketplaces/mapa-ml.json", {}), mapaFA = leer("marketplaces/mapa-falabella.json", {});
  const yo = await ml("/users/me");
  console.log("=== MERCADO LIBRE ===");
  const ids = []; let scroll = "";
  for (let i = 0; i < 50; i++) {
    const d = await ml(`/users/${yo.id}/items/search?search_type=scan&status=active&limit=100` + (scroll ? `&scroll_id=${encodeURIComponent(scroll)}` : ""));
    const r = d.results || []; ids.push(...r); scroll = d.scroll_id;
    if (!r.length || !scroll) break;
  }
  for (let i = 0; i < ids.length; i += 6) {
    const lote = await Promise.all(ids.slice(i, i + 6).map(id => ml("/items/" + id).catch(() => null)));
    for (const it of lote) {
      if (!it || !it.id || it.status !== "active" || !(it.available_quantity > 0)) continue;
      const m = mapaML[it.id];
      const atr = (it.attributes || []).filter(a => /PLATFORM|CONSOLE/.test(a.id || "")).map(a => a.value_name || "").join(" ");
      const k = m && m !== "NO" ? m : (m === "NO" ? null : enlazarML(it.title, platDe(it.title) || platDe(atr)).k);
      if (!k || !llegados[k]) continue;
      try {
        const p = Number(it.price);
        const d = await ml(`/sites/MCO/listing_prices?price=${p}&listing_type_id=${it.listing_type_id}&category_id=${it.category_id}`);
        const x = Array.isArray(d) ? (d.find(y => y.listing_type_id === it.listing_type_id) || d[0]) : d;
        const cargo = Number(x.sale_fee_amount);
        let envio = 0;
        if (p >= 60000) { const s = await ml(`/users/${yo.id}/shipping_options/free?item_id=${it.id}&item_price=${p}&verbose=true`); envio = Number(s.coverage.all_country.list_cost); }
        const ret = Math.round(p * 0.02), queda = Math.round(p - cargo - envio - ret), neto = llegados[k].precio;
        console.log(`PML\t${it.id}\t${k}\t${it.title.slice(0, 45)}\tstock ${it.available_quantity}\tprecio ${p}\tqueda ${queda}\tLISTADO ${neto}\t${queda >= neto - 500 ? "OK" : "FALTA " + (neto - queda)}`);
      } catch (err) { console.log(`PML\t${it.id}\t${k}\tERROR ${err.message.slice(0, 120)}`); }
    }
  }
  console.log("=== FALABELLA ===");
  for (const [sku, k] of Object.entries(mapaFA)) {
    if (!llegados[k]) continue;
    try {
      const j = await llamar("GetProducts", { SkuSellerList: JSON.stringify([sku]) });
      const p0 = lista(j.SuccessResponse.Body.Products && (j.SuccessResponse.Body.Products.Product || j.SuccessResponse.Body.Products))[0] || {};
      const bu = lista(p0.BusinessUnits && (p0.BusinessUnits.BusinessUnit || p0.BusinessUnits))[0] || {};
      const precio = Number(bu.Price || p0.Price), oferta = Number(bu.SpecialPrice || p0.SpecialPrice) || 0;
      const hoy = new Date().toISOString().slice(0, 10);
      const vigente = oferta && oferta < precio && (!bu.SpecialFromDate || String(bu.SpecialFromDate).slice(0, 10) <= hoy) && (!bu.SpecialToDate || String(bu.SpecialToDate).slice(0, 10) >= hoy);
      const vende = vigente ? oferta : precio, stock = Number(bu.Stock ?? p0.Quantity) || 0, estado = bu.Status || p0.Status;
      if (!/active/i.test(estado) || !stock) continue;
      const r = precioFalabella(k, llegados[k].precio);
      const queda = Math.round(vende - vende * 0.02 - vende * (r.detalle.startsWith("comisión 10") ? 0.10 : 0.15) - (/25\.200/.test(r.detalle) ? 25200 : 8800));
      console.log(`PFA\t${sku}\t${k}\t${String(p0.Name || "").slice(0, 45)}\tstock ${stock}\tvende ${vende}\tqueda ${queda}\tLISTADO ${llegados[k].precio}\tcalculado ${r.precio}\t${queda >= llegados[k].precio - 500 ? "OK" : "FALTA " + (llegados[k].precio - queda)}`);
    } catch (err) { console.log(`PFA\t${sku}\t${k}\tERROR ${err.message.slice(0, 120)}`); }
  }
})().catch(e => { console.error("ERROR:", e.message); process.exit(1); });
