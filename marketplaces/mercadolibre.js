// Sincronización de stock Excel → Mercado Libre.
// MODO=prueba (por defecto): solo informe. MODO=real: cambia la cantidad disponible en Mercado Libre.
// Stock a publicar = stock del Excel − pedidos de Mercado Libre y Falabella que el Excel todavía no anotó.
// Enlace por NOMBRE y CONSOLA (no por código de barras). Enlaces confirmados a mano: marketplaces/mapa-ml.json ("NO" = nunca se toca).
// Nunca toca: publicaciones en revisión, cerradas, con variantes, o sin enlace. Las pausadas a mano siguen pausadas;
// solo se les BAJA la cantidad si tienen más unidades que el Excel (nunca se reactivan ni se les suben unidades).
// Subidas: se envían salvo (1) llegada de importación/devolución sin revisar precio (aprobar en aprobados-ml.json)
//          o (2) Mercado Libre bajó por su cuenta desde lo que le enviamos (venta sin registrar).
const fs = require("fs");
const path = require("path");
const { RAIZ, leer, stock, ml, platDe, enlazarML, pedidosSinAnotar } = require("./comun");

const MODO = (process.env.MODO || "prueba").toLowerCase();
const mapa = leer("marketplaces/mapa-ml.json", {});
const aprobados = leer("marketplaces/aprobados-ml.json", {});
const HOY = new Date().toISOString().slice(0, 10);
const aprobada = (id, n) => { const a = aprobados[id]; return !!a && n <= Number(a.stock) && (!a.vence || a.vence >= HOY); };
// llaves de Falabella por SKU (para los pedidos de Falabella): las publica la sincronización de Falabella
const skuFA = {};
for (const [k, v] of Object.entries(leer("marketplaces/precios-falabella.json", {}).productos || {})) for (const x of v) skuFA[x.sku] = k;
for (const [sku, k] of Object.entries(leer("marketplaces/mapa-falabella.json", {}))) if (k && k !== "CERO") skuFA[sku] = k;

// Cambia la cantidad: cuentas multi-depósito (Colombia) → stock del "user product" en su depósito; si no, /items
let mostrado = false, deposito = null;
const hechosUP = {};
async function cambiarStock(c) {
  if (!c.up) return ml("/items/" + c.id, "PUT", { available_quantity: c.nuevo });
  if (hechosUP[c.up] === c.nuevo) return;   // publicaciones del mismo producto comparten el stock del user product
  const st = await ml(`/user-products/${c.up}/stock`);
  const locs = st.locations || [];
  if (!mostrado) { mostrado = true; console.log("STOCK_UP_EJEMPLO " + JSON.stringify({ tipos: locs.map(l => l.type), version: st.x_version })); }
  let dep = locs.filter(l => l.type === "seller_warehouse");
  if (dep.length === 1 && !deposito) deposito = { store_id: dep[0].store_id, network_node_id: dep[0].network_node_id };
  // sin unidades el producto puede no tener todavía su depósito: se usa el único depósito de la cuenta
  if (!dep.length && deposito && !locs.some(l => l.type === "selling_address")) dep = [deposito];
  if (dep.length) {
    if (dep.length > 1) throw new Error("tiene " + dep.length + " depósitos: se cambia a mano");
    await ml(`/user-products/${c.up}/stock/type/seller_warehouse`, "PUT", { locations: [{ store_id: dep[0].store_id, network_node_id: dep[0].network_node_id, quantity: c.nuevo }] }, st.x_version);
  } else if (locs.some(l => l.type === "selling_address")) {
    await ml(`/user-products/${c.up}/stock/type/selling_address`, "PUT", { quantity: c.nuevo }, st.x_version);
  } else throw new Error("sin depósito conocido todavía (ubicaciones: " + (locs.map(l => l.type).join(",") || "ninguna") + "); se reintenta en la próxima corrida");
  hechosUP[c.up] = c.nuevo;
}

(async () => {
  const yo = await ml("/users/me");
  const uid = yo.id;
  const ids = [];
  let scroll = "";
  for (let i = 0; i < 100; i++) {
    const d = await ml(`/users/${uid}/items/search?search_type=scan&limit=100` + (scroll ? `&scroll_id=${encodeURIComponent(scroll)}` : ""));
    const r = d.results || [];
    ids.push(...r);
    scroll = d.scroll_id;
    if (!r.length || !scroll) break;
  }
  console.log(`Publicaciones encontradas: ${ids.length}`);
  const items = [];
  for (let i = 0; i < ids.length; i += 6) {
    const lote = await Promise.all(ids.slice(i, i + 6).map(id => ml(`/items/${id}`).catch(e => { console.log(id + ": " + e.message); return null; })));
    for (const x of lote) if (x && x.id) items.push(x);
  }

  // filas: una por publicación (o por variante)
  const filas = [], porId = {};
  for (const it of items) {
    const atr = (it.attributes || []).filter(a => /PLATFORM|CONSOLE/.test(a.id || "")).map(a => a.value_name || "").join(" ");
    const platAtr = platDe(atr);
    const base = { id: it.id, up: it.user_product_id || "", titulo: it.title, status: it.status, sub: it.sub_status || [], estado: it.status + (it.sub_status && it.sub_status.length ? " (" + it.sub_status.join(",") + ")" : "") };
    const vars = it.variations || [];
    if (vars.length > 1) {
      for (const v of vars) {
        const desc = (v.attribute_combinations || []).map(a => a.value_name).join(" / ");
        const m = mapa[it.id + "/" + v.id];
        filas.push({ ...base, var: v.id, conVariantes: true, titulo: it.title + " — " + desc, stock: v.available_quantity, ...(m === "NO" ? { k: null, porque: "confirmado: no es del Excel" } : m ? { k: m, como: "mapa" } : enlazarML(it.title + " " + desc, platDe(desc))) });
      }
    } else {
      const m = mapa[it.id];
      filas.push({ ...base, stock: it.available_quantity, ...(m === "NO" ? { k: null, porque: "confirmado: no es del Excel" } : m ? { k: m, como: "mapa" } : enlazarML(it.title, platDe(it.title) || platAtr)) });
    }
    porId[it.id] = filas[filas.length - 1];
  }

  // pedidos sin anotar (Mercado Libre y Falabella) → se restan del Excel
  const enlaceML = (ref, v, titulo) => { const m = mapa[ref + "/" + v] || mapa[ref]; if (m === "NO") return null; if (m) return m; const f = porId[ref]; return (f && f.k) || enlazarML(titulo).k; };
  const enlaceFA = sku => skuFA[sku] || null;
  const ped = await pedidosSinAnotar({ enlaceML, enlaceFA });
  const objetivo = k => { if (k === "CERO") return 0; const v = stock[k]; if (v === undefined) return null; return Math.max(0, (Number(v) || 0) - (ped.pend[k] || 0)); };

  // decisiones
  const est = leer("marketplaces/estado-ml.json", {});
  if (est._deposito) deposito = est._deposito;
  const cambios = [], iguales = [], retenidos = [], quietas = [];
  for (const f of filas) {
    if (!f.k) continue;
    const o = objetivo(f.k);
    if (o === null) continue;
    const manual = f.sub.includes("paused_by_seller") || (f.status === "paused" && !f.sub.includes("out_of_stock"));
    // pausadas a mano: se deja la pausa como está, pero si tienen MÁS unidades que el Excel se bajan
    // (así, el día que la reactives, no vende de más); nunca se les suben unidades
    if (manual && !f.conVariantes && f.status === "paused" && o < f.stock) { cambios.push({ ...f, nuevo: o, pausada: true }); continue; }
    if (f.status === "closed" || f.status === "under_review" || manual || f.conVariantes) {
      if (o !== f.stock && f.status !== "closed") quietas.push({ ...f, nuevo: o, porque: f.conVariantes ? "tiene variantes (se cambia a mano)" : manual ? "pausada a mano" : f.estado });
      continue;
    }
    const clave = f.id;
    const e = est[clave] = est[clave] || {};
    const xRaw = Number(stock[f.k]);
    const cur = Math.max(0, f.stock || 0);
    if (o > 0 && e.x !== undefined && e.x < 0) e.rev = true;          // llegó de importación o devolución
    if (o <= cur) e.rev = false;
    e.x = xRaw;
    if (o === cur) { iguales.push(f); e.f = e.f === undefined ? cur : Math.min(e.f, cur); continue; }
    if (o < cur || aprobada(f.id, o)) { cambios.push({ ...f, nuevo: o }); e.f = o; if (aprobada(f.id, o)) e.rev = false; continue; }
    if (e.rev) { retenidos.push({ ...f, nuevo: o, porque: "llegó (importación o devuelto): revisar precio" }); continue; }
    if (e.f !== undefined && cur < e.f) { retenidos.push({ ...f, nuevo: o, porque: `Mercado Libre bajó sola (${e.f} → ${cur}): ¿venta sin registrar?` }); continue; }
    cambios.push({ ...f, nuevo: o }); e.f = o;
  }

  let envio = "";
  if (MODO === "real" && cambios.length) {
    let ok = 0; const errores = [];
    // depósito de la cuenta (para productos que aún no lo tienen): se aprende de un producto con unidades
    for (const f of filas.filter(x => !deposito && x.up && x.stock > 0 && x.status === "active").slice(0, 5)) {
      try { const st = await ml(`/user-products/${f.up}/stock`); const d = (st.locations || []).find(l => l.type === "seller_warehouse"); if (d) deposito = { store_id: d.store_id, network_node_id: d.network_node_id }; } catch {}
    }
    // los productos con depósito primero (así se conoce el depósito de la cuenta para los que no lo tienen)
    cambios.sort((a, b) => (a.nuevo === 0) - (b.nuevo === 0) || b.stock - a.stock);
    for (const c of cambios) {
      try { await cambiarStock(c); ok++; }
      catch (e) { errores.push(`${c.id}: ${e.message}`); if (est[c.id]) delete est[c.id].f; }
    }
    envio = `Enviados ${ok} de ${cambios.length} cambios a Mercado Libre.` + (errores.length ? "\n\nErrores:\n" + errores.map(x => "- " + x).join("\n") : "");
  }
  if (deposito) est._deposito = deposito;
  if (MODO === "real") fs.writeFileSync(path.join(RAIZ, "marketplaces", "estado-ml.json"), "{\n" + Object.keys(est).sort().map(k => JSON.stringify(k) + ":" + JSON.stringify(est[k])).join(",\n") + "\n}\n");

  // informe (sin datos de clientes ni precios)
  const t = s => String(s ?? "").replace(/\|/g, "/");
  const enl = filas.filter(f => f.k), dud = filas.filter(f => !f.k && f.sugerido), sin = filas.filter(f => !f.k && !f.sugerido);
  let md = `# Mercado Libre · ${MODO === "real" ? "SINCRONIZACIÓN" : "PRUEBA (no se cambió nada)"}\n\nCuenta **${t(yo.nickname)}** · publicaciones: **${items.length}** · enlazadas: **${enl.length}** · por confirmar: **${dud.length}** · sin enlace: **${sin.length}**\n\n`;
  md += `Pedidos sin anotar en el Excel que se restan: ${Object.entries(ped.pend).map(([k, n]) => `${t(k)} −${n}`).join(", ") || "ninguno"}` + (ped.error ? ` (⚠️ ${ped.error})` : "") + (ped.sinEnlace.length ? `\n\n⚠️ Pedidos sin enlace con el Excel (no se pueden restar): ${ped.sinEnlace.map(t).join(" · ")}` : "") + "\n\n";
  if (envio) md += envio + "\n\n";
  md += `## Stock que ${MODO === "real" ? "se cambió" : "cambiaría"} (${cambios.length})\n\n| Publicación | Título | Estado | Stock ML | Stock nuevo | Excel |\n|---|---|---|---|---|---|\n`;
  md += cambios.map(c => `| ${c.id} | ${t(c.titulo)} | ${t(c.estado)} | ${c.stock} | **${c.nuevo}** | ${t(c.k)} |`).join("\n") + "\n\n";
  md += `## ⏸️ Subidas en espera (${retenidos.length}) — no se enviaron\nAprobar en marketplaces/aprobados-ml.json después de revisar el precio.\n\n| Publicación | Título | Stock ML | Stock Excel | Motivo |\n|---|---|---|---|---|\n`;
  md += retenidos.map(c => `| ${c.id} | ${t(c.titulo)} | ${c.stock} | **${c.nuevo}** | ${t(c.porque)} |`).join("\n") + "\n\n";
  md += `## No se tocan aunque el stock sea distinto (${quietas.length})\n\n` + quietas.map(c => `- ${c.id} ${t(c.titulo)}: ML ${c.stock}, Excel ${c.nuevo} (${t(c.porque)})`).join("\n") + "\n\n";
  md += `## Por confirmar (${dud.length}) — se confirman en marketplaces/mapa-ml.json\n\n| Publicación | Título | Stock ML | Sugerencia del Excel | Motivo |\n|---|---|---|---|---|\n`;
  md += dud.map(f => `| ${f.id}${f.var ? "/" + f.var : ""} | ${t(f.titulo)} | ${f.stock} | ${t(f.sugerido)} (stock ${objetivo(f.sugerido)}) | ${t(f.porque)} |`).join("\n") + "\n\n";
  md += `## Sin enlace (${sin.length}) — no se tocan\n\n| Publicación | Título | Estado | Stock ML | Motivo |\n|---|---|---|---|---|\n`;
  md += sin.map(f => `| ${f.id}${f.var ? "/" + f.var : ""} | ${t(f.titulo)} | ${t(f.estado)} | ${f.stock} | ${t(f.porque)} |`).join("\n") + "\n\n";
  md += `## Iguales (${iguales.length})\n`;
  fs.mkdirSync(path.join(RAIZ, "marketplaces", "informes"), { recursive: true });
  fs.writeFileSync(path.join(RAIZ, "marketplaces", "informes", "mercadolibre.md"), md);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  console.log(md);
})().catch(e => { console.error("ERROR:", e.message); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, "# Mercado Libre · ERROR\n\n" + e.message + "\n"); process.exit(1); });
