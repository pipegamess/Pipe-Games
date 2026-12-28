// Sincronización de stock Excel → Mercado Libre.
// MODO=prueba (por defecto): solo informe. MODO=real: cambia la cantidad disponible en Mercado Libre.
// Stock a publicar = stock del Excel − pedidos de Mercado Libre y Falabella que el Excel todavía no anotó.
// Enlace por NOMBRE y CONSOLA (no por código de barras). Enlaces confirmados a mano: marketplaces/mapa-ml.json ("NO" = nunca se toca).
// Nunca toca: publicaciones pausadas por el vendedor, en revisión, cerradas, con variantes, o sin enlace.
// Subidas: se envían salvo (1) llegada de importación/devolución: espera a que tenga precio en LISTADO; con precio,
//          se reactiva sola con un precio que deja NETO el de LISTADO (precios.js); si algo no cuadra se avisa por ntfy
//          (o se aprueba a mano en aprobados-ml.json), o (2) hay una venta sin anotar o la diferencia
//          aún no se confirma en dos revisiones (motivoEspera en comun.js, 28-dic-2026: el Excel manda también al subir).
const fs = require("fs");
const path = require("path");
const { RAIZ, leer, stock, ml, platDe, enlazarML, pedidosSinAnotar, motivoEspera } = require("./comun");
const { llegados, muyDistinto, precioMercadoLibre, avisar } = require("./precios");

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

// precio con reintento: dos publicaciones del mismo producto (catálogo y tradicional) cambiadas seguidas dan 409 "conflict"
async function ponerPrecio(id, precio) {
  for (let i = 0; ; i++) {
    try { return await ml("/items/" + id, "PUT", { price: precio }); }
    catch (e) { if (i >= 3 || !/409|conflict/i.test(e.message)) throw e; await new Promise(r => setTimeout(r, 4000 * (i + 1))); }
  }
}

// PAREJAS (22-dic-2026): la publicación de catálogo y la tradicional de un mismo producto comparten el stock, pero no el
// precio. Cuando la sincronización pone precio en una, pone el mismo en su pareja, aunque esa no esté enlazada con el Excel.
// Solo si es el mismo producto (user product), el mismo tipo de publicación y está activa o pausada.
const hermanas = (filas, c, precio) => filas.filter(f => c.up && f.up === c.up && f.id !== c.id && f.lt === c.lt && !f.conVariantes && (f.status === "active" || f.status === "paused") && f.precio !== precio);
async function igualarPareja(filas, c, precio, duda) {
  let bien = true;
  for (const h of hermanas(filas, c, precio)) {
    try { await ponerPrecio(h.id, precio); console.log(`PAREJA ${c.id} → ${h.id}: ${h.precio} → ${precio}`); h.precio = precio; }
    catch (err) { bien = false; duda(h, `no se pudo igualar el precio con su otra publicación ${c.id} (${err.message.slice(0, 100)})`, "pareja" + precio); }
  }
  return bien;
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
    const base = { id: it.id, up: it.user_product_id || "", lt: it.listing_type_id, cat: it.category_id, precio: Number(it.price) || 0, envTags: (it.shipping && it.shipping.tags) || [], gratis: !!(it.shipping && it.shipping.free_shipping), titulo: it.title, status: it.status, sub: it.sub_status || [], estado: it.status + (it.sub_status && it.sub_status.length ? " (" + it.sub_status.join(",") + ")" : "") };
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

  if (process.env.DIAG_FILAS) for (const f of filas) console.log("FILA\t" + [f.id + (f.var ? "/" + f.var : ""), f.titulo, f.estado, f.stock, f.k || "", f.sugerido || "", f.precio].join("\t"));
  // pedidos sin anotar (Mercado Libre y Falabella) → se restan del Excel
  const enlaceML = (ref, v, titulo) => { const m = mapa[ref + "/" + v] || mapa[ref]; if (m === "NO") return null; if (m) return m; const f = porId[ref]; return (f && f.k) || enlazarML(titulo).k; };
  const enlaceFA = sku => skuFA[sku] || null;
  const ped = await pedidosSinAnotar({ enlaceML, enlaceFA });
  const objetivo = k => { if (k === "CERO") return 0; const v = stock[k]; if (v === undefined) return null; return Math.max(0, (Number(v) || 0) - (ped.pend[k] || 0)); };

  // decisiones
  const est = leer("marketplaces/estado-ml.json", {});
  if (est._deposito) deposito = est._deposito;
  // ventas sin anotar de publicaciones que no están enlazadas con el Excel: comparten el stock con su pareja (mismo user product)
  const upVendidos = new Set();
  for (const p of ped.pedidos || []) if (p.canal === "ML" && !p.anotado && p.estado !== "cancelled")
    for (const it of p.items) { const f = porId[it.ref]; if (f && f.up && !f.k) upVendidos.add(f.up); }
  // publicaciones que comparten el stock pero están enlazadas con productos distintos del Excel (ej. Switch y Switch 2):
  // se usa la cantidad menor, para no vender de más ni subir y bajar el stock en cada revisión
  const llavesUp = {}, menorUp = {};
  for (const f of filas) if (f.up && f.k && f.status !== "closed") (llavesUp[f.up] = llavesUp[f.up] || new Set()).add(f.k);
  for (const [up, ks] of Object.entries(llavesUp)) if (ks.size > 1) {
    const v = [...ks].map(objetivo).filter(x => x !== null);
    if (v.length) { menorUp[up] = Math.min(...v); console.log(`STOCK COMPARTIDO entre productos distintos: ${filas.filter(f => f.up === up).map(f => f.id).join(", ")} → ${[...ks].join(" y ")} → se usa ${menorUp[up]}`); }
  }
  const cambios = [], iguales = [], retenidos = [], quietas = [], candidatos = [], dudas = [], activados = [];
  const duda = (f, motivo, tipo) => dudas.push({ clave: `${f.id || f.k}:${tipo}`, nombre: (llegados[f.k] && llegados[f.k].nombre) || f.titulo || f.k, motivo });
  for (const f of filas) {
    if (!f.k) continue;
    let o = objetivo(f.k);
    if (o === null) continue;
    if (menorUp[f.up] !== undefined) o = Math.min(o, menorUp[f.up]);
    const manual = f.sub.includes("paused_by_seller") || (f.status === "paused" && !f.sub.includes("out_of_stock"));
    // pausada a mano + LLEGÓ de importación/devolución (regla de Felipe, 8-dic-2026): también se reactiva sola con precio neto
    if (manual && f.status === "paused" && !f.conVariantes) {
      const e = est[f.id] = est[f.id] || {};
      if (o > 0 && e.x !== undefined && e.x < 0) e.revm = true;
      if (o <= 0) delete e.revm;
      e.x = Number(stock[f.k]);
      if (e.revm) {
        if (llegados[f.k]) candidatos.push({ ...f, nuevo: o, neto: llegados[f.k].precio, e, activar: true });
        else retenidos.push({ ...f, nuevo: o, porque: "llegó (pausada a mano): falta el precio en LISTADO" });
        continue;
      }
    }
    if (f.status === "closed" || f.status === "under_review" || manual || f.conVariantes) {
      if (o !== f.stock && f.status !== "closed") quietas.push({ ...f, nuevo: o, porque: f.conVariantes ? "tiene variantes (se cambia a mano)" : manual ? "pausada a mano" : f.estado });
      if (llegados[f.k] && o > (f.stock || 0)) duda(f, f.status === "closed" ? `la publicación ${f.id} está finalizada: hay que republicarla` : f.conVariantes ? `la publicación ${f.id} tiene variantes: precio y stock a mano` : manual ? `la publicación ${f.id} está pausada a mano: actívala tú` : `la publicación ${f.id} está ${f.estado}`, "quieta");
      continue;
    }
    const clave = f.id;
    const e = est[clave] = est[clave] || {};
    const xRaw = Number(stock[f.k]);
    const cur = Math.max(0, f.stock || 0);
    if (o > 0 && e.x !== undefined && e.x < 0) e.rev = true;          // llegó de importación o devolución
    if (o <= cur) e.rev = false;
    const subio = e.x !== undefined && e.x >= 0 && xRaw > e.x;   // la cantidad del Excel subió desde la última revisión
    e.x = xRaw;
    if (o <= cur) { delete e.b; delete e.s; }
    if (o === cur) { iguales.push(f); e.f = e.f === undefined ? cur : Math.min(e.f, cur); continue; }
    if (o < cur || aprobada(f.id, o)) { cambios.push({ ...f, nuevo: o }); e.f = o; if (aprobada(f.id, o)) e.rev = false; continue; }
    if (e.rev) {
      if (llegados[f.k]) candidatos.push({ ...f, nuevo: o, neto: llegados[f.k].precio, e });
      else retenidos.push({ ...f, nuevo: o, porque: "llegó (importación o devuelto): falta el precio en LISTADO" });
      continue;
    }
    const espera = motivoEspera(e, { cur, obj: o, subio, bloqueo: ped.error ? "no se pudieron leer los pedidos" : upVendidos.has(f.up) ? "hay una venta de Mercado Libre sin anotar en su otra publicación" : "" });
    if (espera) { retenidos.push({ ...f, nuevo: o, porque: espera }); continue; }
    cambios.push({ ...f, nuevo: o }); e.f = o;
  }

  // llegadas con precio en LISTADO: precio que deja el neto + stock; si algo no cuadra, duda (no se toca)
  if (candidatos.length) {
    for (const c of candidatos) {
      try {
        const r = await precioMercadoLibre(ml, uid, c, c.neto);
        if (!(est[c.id] && est[c.id].okDif) && muyDistinto(r.precio, c.precio)) { duda(c, `precio calculado $${r.precio.toLocaleString("es-CO")} muy distinto del actual $${c.precio.toLocaleString("es-CO")} (${c.id})`, "dif"); retenidos.push({ ...c, porque: "precio calculado muy distinto del actual" }); continue; }
        cambios.push({ ...c, precioNuevo: r.precio, queda: r.queda, detalle: r.detalle });
      } catch (err) { duda(c, `no se pudo calcular el precio (${err.message})`, "calc"); retenidos.push({ ...c, porque: "no se pudo calcular el precio" }); }
    }
  }
  // diagnóstico (MODO=prueba DIAG_PRECIO=1): umbral del envío gratis obligatorio y cálculo de precio en 3 publicaciones activas
  if (process.env.DIAG_PRECIO) {
    const act = filas.filter(f => f.status === "active" && !f.conVariantes);
    const obl = act.filter(f => f.envTags.includes("mandatory_free_shipping")).map(f => f.precio), noObl = act.filter(f => !f.envTags.includes("mandatory_free_shipping")).map(f => f.precio);
    console.log("DIAG umbral: obligatorio desde " + Math.min(...obl) + " · sin obligación hasta " + Math.max(...noObl) + ` (${obl.length}/${noObl.length})`);
    for (const f of [act.find(f => f.precio < 60000), act.find(f => f.precio > 100000 && f.precio < 300000), act.find(f => f.precio > 1000000)].filter(Boolean)) {
      try { const d = await ml(`/users/${uid}/shipping_options/free?item_id=${f.id}&item_price=${f.precio}&verbose=true`); console.log("DIAG envio " + f.id + " " + JSON.stringify(d).slice(0, 600)); } catch (e) { console.log("DIAG envio error " + e.message); }
      try { const d = await ml(`/sites/MCO/listing_prices?price=${f.precio}&listing_type_id=${f.lt}&category_id=${f.cat}`); console.log("DIAG cargo " + f.id + " " + JSON.stringify(d).slice(0, 600)); } catch (e) { console.log("DIAG cargo error " + e.message); }
      try { const r = await precioMercadoLibre(ml, uid, f, Math.round(f.precio * 0.8)); console.log(`DIAG ${f.id} ${f.titulo.slice(0, 40)} actual ${f.precio} gratis=${f.gratis} → neto ${Math.round(f.precio * 0.8)} → precio ${r.precio} (${r.detalle}, queda ${r.queda})`); } catch (e) { console.log("DIAG calc error " + e.message); }
    }
  }
  // corrección del precio en LISTADO dentro de los 3 días siguientes a la llegada (regla de Felipe, 8-dic-2026):
  // si cambió el precio de LISTADO, se recalcula y se cambia SOLO el precio (el stock sigue su curso)
  const repreciar = [];
  for (const f of filas) {
    const e = est[f.id];
    if (!e || !e.pa || !f.k || !llegados[f.k] || f.status !== "active" || f.conVariantes) continue;
    if ((Date.parse(HOY) - Date.parse(e.pa.d)) / 864e5 > 3) continue;
    if (llegados[f.k].precio === e.pa.n || cambios.some(c => c.id === f.id && c.precioNuevo)) continue;
    try {
      const r = await precioMercadoLibre(ml, uid, f, llegados[f.k].precio);
      if (r.precio !== f.precio) repreciar.push({ ...f, neto: llegados[f.k].precio, precioNuevo: r.precio, queda: r.queda, detalle: r.detalle });
      else e.pa.n = llegados[f.k].precio;
    } catch (err) { duda(f, `no se pudo recalcular el precio corregido (${err.message})`, "recalc" + llegados[f.k].precio); }
  }
  if (MODO === "real") for (const c of repreciar) {
    try {
      await ponerPrecio(c.id, c.precioNuevo);
      est[c.id].pa = { p: c.precioNuevo, n: c.neto, d: est[c.id].pa.d };
      if (await igualarPareja(filas, c, c.precioNuevo, duda)) est[c.id].pa.h = 1;
      activados.push({ nombre: ((llegados[c.k] || {}).nombre || c.titulo) + " (precio corregido)", precio: c.precioNuevo, stock: c.stock, queda: c.queda });
    } catch (err) { duda(c, `Mercado Libre no aceptó el precio corregido (${err.message.slice(0, 120)})`, "putc" + c.neto); }
  }

  // llegadas de los últimos 3 días cuya pareja quedó con otro precio: se iguala UNA sola vez (marca h), así un precio
  // que Felipe cambie después a mano no se vuelve a tocar
  if (MODO === "real") for (const f of filas) {
    const pa = est[f.id] && est[f.id].pa;
    if (!pa || pa.h || f.status !== "active" || f.conVariantes || f.precio !== pa.p || (Date.parse(HOY) - Date.parse(pa.d)) / 864e5 > 3) continue;
    if (cambios.some(c => c.precioNuevo && c.up && c.up === f.up)) continue;
    if (await igualarPareja(filas, f, pa.p, duda)) pa.h = 1;
  }

  // llegadas con precio que no tienen ninguna publicación en Mercado Libre
  const conPub = new Set(filas.filter(f => f.k).map(f => f.k));
  const primeraVez = !est._avisos;
  for (const k of Object.keys(llegados)) if (!conPub.has(k) && (Number(stock[k]) || 0) > 0) duda({ k }, "no tiene publicación en Mercado Libre", "sinpub");
  if (primeraVez) { est._avisos = {}; for (const d of dudas.filter(d => d.clave.endsWith(":sinpub"))) est._avisos[d.clave] = "inicio"; }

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
      try {
        if (c.precioNuevo) {
          try { await ponerPrecio(c.id, c.precioNuevo); }
          catch (err) { duda(c, `Mercado Libre no aceptó el precio nuevo (${err.message.slice(0, 120)})`, "put"); throw err; }
        }
        await cambiarStock(c); ok++;
        if (c.activar) {
          try { await ml("/items/" + c.id, "PUT", { status: "active" }); if (est[c.id]) delete est[c.id].revm; }
          catch (err) { duda(c, `se cargó stock y precio pero Mercado Libre no dejó reactivarla (${err.message.slice(0, 100)}): actívala tú`, "act"); }
        }
        if (c.precioNuevo) { activados.push({ nombre: (llegados[c.k] || {}).nombre || c.titulo, precio: c.precioNuevo, stock: c.nuevo, queda: c.queda }); est[c.id].rev = false; delete est[c.id].okDif; est[c.id].f = c.nuevo; est[c.id].pa = { p: c.precioNuevo, n: c.neto, d: HOY }; if (await igualarPareja(filas, c, c.precioNuevo, duda)) est[c.id].pa.h = 1; if (est._avisos) for (const q of Object.keys(est._avisos)) if (q.startsWith(c.id + ":")) delete est._avisos[q]; }
      }
      catch (e) { errores.push(`${c.id}: ${e.message}`); if (est[c.id]) delete est[c.id].f; }
    }
    envio = `Enviados ${ok} de ${cambios.length} cambios a Mercado Libre.` + (errores.length ? "\n\nErrores:\n" + errores.map(x => "- " + x).join("\n") : "");
  }
  try { await avisar("Mercado Libre", est, activados, dudas, MODO === "real"); } catch (e) { console.log("No se pudo avisar: " + e.message); }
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
  const conPrecio = cambios.filter(c => c.precioNuevo);
  if (conPrecio.length) md += `## Llegadas reactivadas con precio nuevo (${conPrecio.length})\n\n| Publicación | Título | Precio actual | Precio nuevo | Neto LISTADO | Cálculo |\n|---|---|---|---|---|---|\n` +
    conPrecio.map(c => `| ${c.id} | ${t(c.titulo)} | ${c.precio} | **${c.precioNuevo}** | ${c.neto} | ${t(c.detalle)} |`).join("\n") + "\n\n";
  if (repreciar.length) md += `## Precio corregido en LISTADO (llegadas de los últimos 3 días) (${repreciar.length})\n\n| Publicación | Título | Precio actual | Precio nuevo | Neto LISTADO |\n|---|---|---|---|---|\n` +
    repreciar.map(c => `| ${c.id} | ${t(c.titulo)} | ${c.precio} | **${c.precioNuevo}** | ${c.neto} |`).join("\n") + "\n\n";
  if (dudas.length) md += `## ⚠️ Llegadas por revisar (${dudas.length})\n\n` + dudas.map(d => `- ${t(d.nombre)}: ${t(d.motivo)}`).join("\n") + "\n\n";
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
