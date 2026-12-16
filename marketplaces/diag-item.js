// Datos públicos de una publicación de ML (título, plataforma, estado, stock, producto de usuario)
const { ml } = require("./comun");
(async () => {
  for (const id of (process.env.IDS || "").split(",").map(x => x.trim()).filter(Boolean)) {
    const it = await ml("/items/" + id);
    const at = (it.attributes || []).filter(a => /PLATFORM|VERSION|EDITION|GAME_TITLE/i.test(a.id)).map(a => a.id + "=" + a.value_name);
    console.log(`ITEM ${id} | ${it.title} | condición ${it.condition} | ${it.listing_type_id} | catálogo ${it.catalog_listing} | ${it.status} ${JSON.stringify(it.sub_status)} | stock ${it.available_quantity} | precio ${it.price} | up ${it.user_product_id} | ${at.join("; ")}`);
  }
})().catch(e => { console.error("ERROR", e.message); process.exit(1); });
