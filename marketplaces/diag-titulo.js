// Diagnóstico (solo lectura): publicaciones propias cuyo título cumple RX, en cualquier estado, con su stock.
// Mercado Libre (todas las publicaciones de la cuenta) y Falabella (por título). No muestra clientes ni ventas.
const { ml } = require("./comun");
const { llamar, lista } = require("./falabella");
const RX = new RegExp(process.env.RX || "GTA ?(VI|6)\\b|THEFT? AUTO:? ?(VI|6)\\b", "i");
(async () => {
  if (process.env.CANAL !== "falabella") try {
    const yo = await ml("/users/me"), ids = new Set(String(process.env.IDS || "MCO4482125258,MCO4584805378,MCO4482125260").split(",").filter(Boolean));
    for (const q of String(process.env.Q || "gta,gta vi,gta 6,grand theft auto,grand theft auto vi").split(",")) for (const st of ["", "active", "paused", "under_review"]) for (let off = 0; off < 200; off += 50) {
      const d = await ml(`/users/${yo.id}/items/search?q=${encodeURIComponent(q)}${st ? "&status=" + st : ""}&limit=50&offset=${off}`).catch(e => { console.log("ML aviso", q, st, e.message.slice(0, 120)); return {}; });
      (d.results || []).forEach(x => ids.add(x)); if ((d.results || []).length < 50) break;
    }
    let n = 0; console.log("ML publicaciones revisadas:", ids.size);
    for (const id of ids) {
      const it = await ml("/items/" + id).catch(e => { console.log("ML sin leer", id, e.message.slice(0, 80)); return {}; });
      if (RX.test(it.title || "")) { n++; console.log(`ML ${it.id} | ${it.title} | ${it.status} ${JSON.stringify(it.sub_status)} | stock ${it.available_quantity} | precio ${it.price} | catálogo ${it.catalog_listing} | tiendas ${(it.variations || []).length} var`); }
      else console.log(`ML otro ${id} | ${it.title}`);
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
