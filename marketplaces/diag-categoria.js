// Diagnóstico (solo lectura): categoría sugerida por Mercado Libre para un título, sus atributos obligatorios y el cargo por venta.
const { ml } = require("./comun");
(async () => {
  const q = encodeURIComponent(process.env.TITULO || ""), precios = String(process.env.PRECIOS || "").split(/[ ,]+/).filter(x => /^\d+$/.test(x));
  const d = await ml(`/sites/MCO/domain_discovery/search?limit=3&q=${q}`);
  for (const x of d) console.log("CAT", x.category_id, x.category_name, "|", x.domain_name);
  const cat = d[0] && d[0].category_id; if (!cat) return;
  for (const p of precios) for (const lt of ["gold_special", "gold_pro"]) {
    const r = await ml(`/sites/MCO/listing_prices?price=${p}&listing_type_id=${lt}&category_id=${cat}`), y = Array.isArray(r) ? r[0] : r;
    console.log("CARGO", p, lt, y.listing_type_name, y.sale_fee_amount, JSON.stringify(y.sale_fee_details || {}));
  }
  const at = await ml(`/categories/${cat}/attributes`);
  for (const a of at) { const t = a.tags || {}; if (t.required || t.catalog_required || t.conditional_required || t.allow_variations || t.new_required) console.log("ATR", a.id, a.name, Object.keys(t).join(","), (a.values || []).slice(0, 8).map(v => v.name).join("/")); }
})().catch(e => { console.error("ERROR", e.message); process.exit(1); });
