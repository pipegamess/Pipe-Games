// Deja en 0 las unidades de publicaciones PAUSADAS de Mercado Libre (IDS separados por coma). No toca activas ni precios.
const { ml } = require("./comun");
const ver = async id => { const i = await ml("/items/" + id); return { t: i.title, s: i.status, ss: i.sub_status, q: i.available_quantity, p: i.price, v: (i.variations || []).length, up: i.user_product_id || "" }; };
// cuentas multi-depósito (Colombia): el stock vive en el "user product", igual que en mercadolibre.js
async function cero(id, up) {
  if (!up) return ml("/items/" + id, "PUT", { available_quantity: 0 });
  const st = await ml(`/user-products/${up}/stock`), locs = st.locations || [], dep = locs.filter(l => l.type === "seller_warehouse");
  if (dep.length) return ml(`/user-products/${up}/stock/type/seller_warehouse`, "PUT", { locations: dep.map(l => ({ store_id: l.store_id, network_node_id: l.network_node_id, quantity: 0 })) }, st.x_version);
  return ml(`/user-products/${up}/stock/type/selling_address`, "PUT", { quantity: 0 }, st.x_version);
}
(async () => {
  let mal = 0;
  for (const id of String(process.env.IDS || "").split(",").map(x => x.trim()).filter(x => /^MCO\d+$/.test(x))) {
    try {
      const a = await ver(id); console.log("ANTES", id, JSON.stringify(a));
      if (a.s !== "paused" || a.v) { console.log("NO SE TOCA", id, "(no está pausada o tiene variantes)"); mal++; continue; }
      if (a.q !== 0) await cero(id, a.up);
      await new Promise(r => setTimeout(r, 4000));
      const d = await ver(id); console.log("DESPUES", id, JSON.stringify(d)); if (d.q !== 0 || d.s === "active") mal++;
    } catch (e) { mal++; console.log("ERROR", id, e.message.slice(0, 300)); }
  }
  process.exit(mal ? 1 : 0);
})();
