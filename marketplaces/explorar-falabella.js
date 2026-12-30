// Solo lectura: categorías, marcas y atributos de Falabella para preparar una publicación nueva.
const { llamar, lista } = require("./falabella");
const CATS = new RegExp(process.env.CATEGORIAS || "llavero", "i"), CAT = String(process.env.CAT || "").trim(), MARCAS = new RegExp(process.env.MARCAS || "gen[eé]ric", "i"), PRE = process.env.PREFIJO || "";
(async () => {
  if (!CAT) {
    const j = await llamar("GetCategoryTree", {}); const rec = (n, r) => { for (const c of lista(n && (n.Category || n))) { const ru = r + " > " + c.Name; if (CATS.test(c.Name)) console.log("CAT", c.CategoryId, ru); if (c.Children && c.Children.Category) rec(c.Children, ru); } };
    rec(j.SuccessResponse.Body.Categories, "");
    const b = await llamar("GetBrands", {}); console.log("MUESTRA", JSON.stringify(b).slice(0, 400)); const bb = b.SuccessResponse.Body.Brands; for (const m of lista(bb && (bb.Brand || bb)).flatMap(z => z.Brand ? lista(z.Brand) : [z])) if (MARCAS.test(m.Name)) console.log("MARCA", m.BrandId, m.Name, m.GlobalIdentifier);
  } else {
    const a = await llamar("GetCategoryAttributes", { PrimaryCategory: CAT });
    for (const t of lista(a.SuccessResponse.Body.Attribute)) { const o = lista(t.Options && t.Options.Option).map(o => o.Name); console.log("ATR", t.FeedName || t.Name, "|", t.Label, "| obl", t.isMandatory, "|", t.InputType || t.AttributeType, "|", o.length > 40 ? o.filter(z => /negr|blanc|roj|azul|llaver|silic|nuev|gen[eé]r|unis|^0|uni/i.test(z)).slice(0, 25).join("/") + " …" + o.length : o.join("/")); }
  }
  if (PRE) { const p = await llamar("GetProducts", { Filter: "all", Search: PRE, Limit: 100 }); const b = p.SuccessResponse.Body; console.log("SKUS", lista(b.Products && (b.Products.Product || b.Products)).map(z => z.SellerSku).join(" ")); }
})().catch(e => { console.error("ERROR", e.message); process.exit(1); });
