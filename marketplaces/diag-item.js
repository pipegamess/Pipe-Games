// Datos públicos de una publicación de ML (título, plataforma, estado, stock, producto de usuario)
const { ml } = require("./comun");
(async () => {
  for (const id of (process.env.IDS || "").split(",").map(x => x.trim()).filter(Boolean)) {
    const it = await ml("/items/" + id);
    const at = (it.attributes || []).filter(a => /PLATFORM|VERSION|EDITION|GAME_TITLE/i.test(a.id)).map(a => a.id + "=" + a.value_name);
    console.log(`ITEM ${id} | ${it.title} | condición ${it.condition} | ${it.listing_type_id} | catálogo ${it.catalog_listing} | ${it.status} ${JSON.stringify(it.sub_status)} | stock ${it.available_quantity} | precio ${it.price} | up ${it.user_product_id} | ${at.join("; ")}`);
    if (process.env.DETALLE === "1") {   // ficha completa: fotos, atributos, descripción y producto de catálogo (datos públicos)
      console.log("  VENTAS " + it.sold_quantity + " | categoría " + it.category_id + " | catálogo " + it.catalog_product_id + " | enlace " + it.permalink);
      for (const f of it.pictures || []) console.log("  FOTO " + f.id + " " + f.max_size + " " + f.secure_url);
      for (const a of it.attributes || []) console.log("  ATR " + a.id + " (" + a.name + ") = " + a.value_name);
      for (const v of it.variations || []) console.log("  VAR " + v.id + " " + JSON.stringify([v.attribute_combinations, v.attributes, v.picture_ids, v.available_quantity]));
      try { console.log("  DESC " + JSON.stringify((await ml("/items/" + id + "/description")).plain_text)); } catch (e) { console.log("  DESC error " + e.message); }
      if (it.catalog_product_id) try {
        const p = await ml("/products/" + it.catalog_product_id);
        console.log("  PROD " + p.name + " | " + p.status);
        for (const f of p.pictures || []) console.log("  PFOTO " + f.url);
        for (const a of p.attributes || []) console.log("  PATR " + a.id + " (" + a.name + ") = " + a.value_name);
      } catch (e) { console.log("  PROD error " + e.message); }
    }
  }
})().catch(e => { console.error("ERROR", e.message); process.exit(1); });
