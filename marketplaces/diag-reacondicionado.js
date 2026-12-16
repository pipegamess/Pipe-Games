// Diagnóstico (solo lectura): ¿Falabella y Éxito permiten la condición "reacondicionado" en consolas y videojuegos?
const { llamar, lista } = require("./falabella");
const CLAVE = /condici|estado|reacond|refurb|usad|nuev|condition|grado|seminuev|open ?box|caja abierta/i;
async function falabella() {
  console.log("\n===== FALABELLA =====");
  // categorías de productos tuyos ya publicados (consola, juego, control) + celulares para comparar
  const j = await llamar("GetProducts", { Filter: "all", SkuSellerList: JSON.stringify(["01045", "0118", "0153", "0172", "01048"]), Limit: "10" });
  const ps = lista(((j.SuccessResponse || {}).Body || {}).Products && (j.SuccessResponse.Body.Products.Product || j.SuccessResponse.Body.Products));
  const cats = new Map();
  for (const p of ps) cats.set(String(p.PrimaryCategory), String(p.PrimaryCategory));
  // árbol: buscar celulares
  try {
    const t = await llamar("GetCategoryTree", {});
    const raiz = lista(((t.SuccessResponse || {}).Body || {}).Categories && (t.SuccessResponse.Body.Categories.Category || t.SuccessResponse.Body.Categories));
    const camino = [];
    const nombres = new Set([...cats.values()].map(v => String(v)));
    const rec = (c, ruta) => { const r = ruta + " > " + c.Name;
      if (nombres.has(String(c.Name)) || /^(celulares|smartphones?|celulares y smartphones)$/i.test(c.Name) || /reacondicionad|refurb/i.test(c.Name)) camino.push([c.CategoryId, r]);
      for (const h of lista(c.Children && (c.Children.Category || c.Children))) rec(h, r); };
    raiz.forEach(c => rec(c, ""));
    cats.clear(); for (const [id, r] of camino.slice(0, 12)) cats.set(String(id), r);
  } catch (e) { console.log("árbol:", e.message.slice(0, 150)); }
  for (const [id, nombre] of cats) {
    try {
      const a = await llamar("GetCategoryAttributes", { PrimaryCategory: id });
      const at = lista(((a.SuccessResponse || {}).Body || {}).Attribute);
      const rel = at.filter(x => CLAVE.test(`${x.Name} ${x.Label} ${x.Description}`));
      console.log(`\nCategoría ${id} (${String(nombre).slice(0, 80)}): ${at.length} atributos`);
      for (const x of rel) {
        const ops = lista(x.Options && (x.Options.Option || x.Options)).map(o => o.Name || o).join(" | ");
        console.log(`  · ${x.Name} / "${x.Label}" · obligatorio: ${x.isMandatory} · tipo: ${x.InputType} · opciones: ${ops || "(texto libre)"}`);
      }
      if (!rel.length) console.log("  (ningún atributo de condición/estado)");
    } catch (e) { console.log(`Categoría ${id}: ${e.message.slice(0, 200)}`); }
  }
}
async function exito() {
  console.log("\n===== ÉXITO =====");
  const K = String(process.env.EXITO_API_KEY || "").trim();
  const r = await fetch("https://chtu7brjqk.execute-api.us-east-1.amazonaws.com/prod/AuthAPI", { method: "POST", headers: { "Content-Type": "application/json", "x-api-key": K },
    body: JSON.stringify({ Email: String(process.env.EXITO_USERNAME || "").trim(), Password: String(process.env.EXITO_PASSWORD || "").trim() }) });
  const tk = ((await r.json()).Data || {}).IdToken;
  const cats = { 50487: "Consola", 27979: "Consolas", 28072: "Todas Las Consolas", 28097: "Playstation 4 (consolas)", 27677: "Videojuegos", 28333: "Juegos Ps4", 27975: "Controles Y Accesorios Consolas", 27412: "(comparación) Celulares" };
  for (const [id, n] of Object.entries(cats)) {
    try {
      const x = await fetch(`https://9ddwtrb7mc.execute-api.us-east-1.amazonaws.com/specs-external-pdn/getbycategoryid/${id}?culture=es-CO`, { headers: { Authorization: tk, "x-api-key": K } });
      const t = await x.text(); let j; try { j = JSON.parse(t); } catch { j = {}; }
      const d = j.data ?? j.Data ?? j;
      const plano = [];
      const rec = (o, ruta) => { if (Array.isArray(o)) o.forEach((v, i) => rec(v, ruta)); else if (o && typeof o === "object") {
        const nom = o.name || o.Name || o.specName || o.SpecName || o.label;
        if (nom) plano.push({ nom, vals: JSON.stringify(o.values || o.Values || o.listValues || o.ListValues || o.options || "").slice(0, 300), oblig: o.required ?? o.isRequired ?? o.mandatory ?? o.Required });
        for (const v of Object.values(o)) if (v && typeof v === "object") rec(v, ruta); } };
      rec(d, "");
      const rel = plano.filter(p => CLAVE.test(p.nom + " " + p.vals));
      console.log(`\nCategoría ${id} (${n}): HTTP ${x.status} · ${plano.length} atributos`);
      if (!plano.length) console.log("  respuesta:", t.slice(0, 400));
      for (const p of rel) console.log(`  · ${p.nom} · obligatorio: ${p.oblig} · valores: ${p.vals}`);
      if (plano.length && !rel.length) console.log("  (ningún atributo de condición/estado) · atributos:", plano.map(p => p.nom).slice(0, 40).join(", "));
    } catch (e) { console.log(`Categoría ${id}: ${e.message}`); }
  }
}
(async () => { await falabella().catch(e => console.log("Falabella ERROR", e.message)); if (process.env.SOLO_FA !== "1") await exito().catch(e => console.log("Éxito ERROR", e.message)); })();
