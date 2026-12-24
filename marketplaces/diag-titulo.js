// Diagnóstico (solo lectura): publicaciones propias cuyo título cumple RX, en cualquier estado, con su stock.
// Mercado Libre (todas las publicaciones de la cuenta) y Falabella (por título). No muestra clientes ni ventas.
const { ml } = require("./comun");
const { llamar, lista } = require("./falabella");
const RX = new RegExp(process.env.RX || "GTA ?(VI|6)\\b|THEFT? AUTO:? ?(VI|6)\\b", "i");
(async () => {
  if (process.env.CANAL !== "falabella") try {
    const yo = await ml("/users/me"), ids = new Set();
    for (const st of ["active", "paused", "under_review", "inactive"]) {
      let scroll = "";
      for (let i = 0; i < 60; i++) {
        const d = await ml(`/users/${yo.id}/items/search?search_type=scan&status=${st}&limit=100` + (scroll ? `&scroll_id=${encodeURIComponent(scroll)}` : "")).catch(e => { console.log("ML", st, e.message.slice(0, 120)); return {}; });
        if (!(d.results || []).length) break;
        d.results.forEach(x => ids.add(x)); scroll = d.scroll_id; if (!scroll) break;
      }
    }
    const l = [...ids]; let n = 0; console.log("ML publicaciones revisadas:", l.length);
    for (let i = 0; i < l.length; i += 20) for (const r of await ml(`/items?ids=${l.slice(i, i + 20).join(",")}&attributes=id,title,status,sub_status,available_quantity,price,catalog_listing,variations,permalink`)) {
      const it = r.body || {}; if (r.code !== 200) { console.log("ML sin leer", r.code); continue; }
      if (RX.test(it.title || "")) { n++; console.log(`ML ${it.id} | ${it.title} | ${it.status} ${JSON.stringify(it.sub_status)} | stock ${it.available_quantity} | precio ${it.price} | catálogo ${it.catalog_listing}`); }
    }
    console.log("ML coincidencias:", n);
  } catch (e) { console.log("ML ERROR", e.message.slice(0, 200)); }
  try {
    let n = 0, t = 0;
    for (let off = 0; off < 5000; off += 100) {
      const j = await llamar("GetProducts", { Filter: "all", Limit: "100", Offset: String(off) });
      const b = (j.SuccessResponse && j.SuccessResponse.Body) || {}, l = lista(b.Products && (b.Products.Product || b.Products)).map(x => (x && x.Product) || x).filter(x => x && x.SellerSku);
      t += l.length;
      for (const p of l) if (RX.test(p.Name || "")) { n++; console.log(`FALABELLA ${p.SellerSku} | ${p.Name} | ${JSON.stringify(p.BusinessUnits).slice(0, 500)}`); }
      if (l.length < 100) break;
    }
    console.log("FALABELLA revisadas:", t, "coincidencias:", n);
  } catch (e) { console.log("FALABELLA ERROR", e.message.slice(0, 200)); }
})();
