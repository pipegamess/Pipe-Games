// Piezas compartidas por la sincronización de Falabella y de Mercado Libre.
// - Acceso a la API de Mercado Libre y a los pedidos a través del Worker de Cloudflare (secreto ML_WORKER_CLAVE = CLAVE_AGENTE).
// - Enlace de títulos de Mercado Libre con el Excel (por nombre y consola).
// - Pedidos de Mercado Libre y Falabella que el Excel todavía no anotó: se restan del stock del Excel
//   para publicar el "stock real" en las dos plataformas (así una venta en una baja la otra de inmediato).
const fs = require("fs");
const path = require("path");

const RAIZ = path.join(__dirname, "..");
const WORKER = "https://skydropx-pipegames.pipe-games22.workers.dev";
const CLAVE = process.env.ML_WORKER_CLAVE || "";
const leer = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(RAIZ, f), "utf8")); } catch { return d; } };
const actual = leer("stock.json", {});
const stock = actual.productos || {};

async function ml(ruta, metodo = "GET", cuerpo, version) {
  if (!CLAVE) throw new Error("Falta el secreto ML_WORKER_CLAVE en GitHub (el valor de CLAVE_AGENTE del Worker)");
  for (let i = 0; i < 3; i++) {
    const r = await fetch(WORKER + "/ml/api", { method: "POST", headers: { "Content-Type": "application/json", "X-Clave": CLAVE }, body: JSON.stringify({ metodo, ruta, cuerpo, version }) });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.ok) return j.datos;
    if (r.status === 401 || r.status === 403 || (r.status === 502 && metodo !== "GET")) throw new Error(`Mercado Libre ${metodo} ${ruta}: ${j.status || r.status} ${JSON.stringify(j.datos || j.error || "").slice(0, 300)}`);
    if (i === 2) throw new Error(`Mercado Libre ${ruta}: ${j.status || r.status} ${JSON.stringify(j.datos || j.error || "").slice(0, 300)}`);
    await new Promise(s => setTimeout(s, 2000 * (i + 1)));
  }
}

// --- nombres de Mercado Libre ---
const norm = t => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/&/g, " AND ").replace(/[^A-Z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
function platDe(t) {
  const n = " " + norm(t) + " ";
  if (/ (SWITCH 2|SW2|NS2|NINTENDO SWITCH 2) /.test(n)) return "SWITCH2";
  if (/ (SWITCH|NINTENDO SWITCH|NSW) /.test(n)) return "SWITCH";
  if (/ (PS5|PLAYSTATION 5|PLAY STATION 5|PLAY 5) /.test(n)) return "PS5";
  if (/ (PS4|PLAYSTATION 4|PLAY STATION 4|PLAY 4) /.test(n)) return "PS4";
  return "";
}
const RELLENO = new Set(("JUEGO JUEGOS VIDEOJUEGO VIDEO GAME FISICO FISICA FORMATO NUEVO NUEVA SELLADO SELLADA ORIGINAL ORIGINALES PARA DE DEL EL LA LOS " +
  "PLAYSTATION PLAY STATION PS4 PS5 NINTENDO SWITCH NSW NS2 SW2 CONSOLA STANDARD ESTANDAR EDICION EDITION ESPANOL LATAM COLOMBIA DISCO CD " +
  "ENVIO GRATIS ENTREGA INMEDIATA STOCK DISPONIBLE OFERTA PROMO Y CON EN SONY UBISOFT VERSION FISICOS EA BANDAI NAMCO SEGA CAPCOM SQUARE ENIX WARNER BROS").split(" "));
const quitarPlat = t => (" " + norm(t) + " ").replace(/ (NINTENDO SWITCH 2|SWITCH 2|PLAYSTATION 5|PLAYSTATION 4|PLAY STATION 5|PLAY STATION 4) /g, " ")
  .replace(/ THE LEGEND OF ZELDA /g, " ZELDA ").replace(/ STANDARD EDITION | EDICION ESTANDAR /g, " ").trim();
const significativas = t => quitarPlat(t).split(" ").filter(w => w && !RELLENO.has(w));
const nombres = {};   // llave → nombre legible (del LISTADO)
for (const x of actual.listado || []) nombres[x[0]] = x[1];
const claves = Object.keys(stock);
function enlazarML(titulo, platVar) {
  const pl = platVar || platDe(titulo);
  const junto = significativas(titulo).join("");
  if (!pl) return { k: null, porque: "no se reconoce la consola en el título" };
  let mejor = null;
  for (const k of claves) {
    const [n, kp] = k.split("|");
    if (kp !== pl || n.length < 3) continue;
    const nn = significativas(nombres[k] || n).join("") || n;
    let s = 0, sobra = "";
    if (junto === nn || junto === n) s = 1;
    else if (junto.includes(nn) && nn.length >= 5) { s = 0.6 + nn.length / junto.length * 0.39; sobra = junto.replace(nn, ""); }
    else if (nn.includes(junto) && junto.length >= 6) { s = 0.5 + junto.length / nn.length * 0.39; sobra = "(al título le falta: " + nn.replace(junto, "") + ")"; }
    if (s && (!mejor || s > mejor.s)) mejor = { k, s, sobra };
  }
  if (!mejor) return { k: null, porque: "sin coincidencia en el Excel" };
  if (mejor.s === 1) return { k: mejor.k, como: "nombre exacto" };
  return { k: null, sugerido: mejor.k, porque: `sobra en el título: «${mejor.sobra.slice(0, 40)}»` };
}

// --- pedidos sin anotar en el Excel ---
// enlaceML(ref, var, titulo) y enlaceFA(sku) devuelven la llave del Excel (o null). Devuelve { pend: { llave: unidades }, pedidos, sinEnlace }.
async function pedidosSinAnotar({ enlaceML, enlaceFA }) {
  if (!CLAVE) return { pend: {}, pedidos: [], sinEnlace: [], error: "sin ML_WORKER_CLAVE" };
  let d;
  try {
    const r = await fetch(WORKER + "/sync/pedidos?para=sync", { headers: { "X-Clave": CLAVE } });
    d = await r.json();
    if (!r.ok || !d.ok) throw new Error((d && d.error) || r.status);
  } catch (e) { return { pend: {}, pedidos: [], sinEnlace: [], error: "no se pudieron leer los pedidos: " + e.message }; }
  const pend = {}, pendCanal = { ML: {}, FA: {} }, cambios = {}, sinEnlace = [];
  // ventas de publicaciones de marketplaces/ignorar.json (tienda de herramientas): se marcan como anotadas para que el
  // Excel no las pida ni avise (regla de Felipe, 28-dic-2026). Solo si TODOS los artículos del pedido son ignorados.
  const ignorar = leer("marketplaces/ignorar.json", {}), ignorados = [];
  for (const p of d.pedidos || []) {
    if (!p.anotado && p.estado !== "cancelled" && p.items.length && p.items.every(it => (ignorar[p.canal] || {})[it.ref])) { ignorados.push(p.id); continue; }
    const llaves = p.items.map((it, i) => {
      const k = p.canal === "ML" ? enlaceML(it.ref, it.var, it.titulo) : p.canal === "FA" ? enlaceFA(it.ref, it.titulo) : null;   // Éxito (EX): llaves ya calculadas por exito-pedidos.js
      return k || p.llaves[i] || "";
    });
    if (JSON.stringify(llaves) !== JSON.stringify(p.llaves)) cambios[p.id] = llaves;
    if (p.anotado || p.estado === "cancelled") continue;
    if (d.desde && Date.parse(p.fecha) < Number(d.desde)) continue;   // venta anterior al inicio del sistema (ya está en el Excel)
    p.items.forEach((it, i) => {
      if (llaves[i]) {
        pend[llaves[i]] = (pend[llaves[i]] || 0) + (it.cant || 1);
        const pc = pendCanal[p.canal] || (pendCanal[p.canal] = {});
        pc[llaves[i]] = (pc[llaves[i]] || 0) + (it.cant || 1);
      }
      else sinEnlace.push(`${p.id} · ${it.titulo}`);
    });
  }
  if (ignorados.length) {
    console.log("Ventas ignoradas (no son de Pipe Games): " + ignorados.join(", "));
    if ((process.env.MODO || "").toLowerCase() === "real")
      await fetch(WORKER + "/sync/anotados", { method: "POST", headers: { "Content-Type": "application/json", "X-Clave": CLAVE }, body: JSON.stringify({ ids: ignorados }) }).catch(() => {});
  }
  if (Object.keys(cambios).length) {
    await fetch(WORKER + "/sync/llaves", { method: "POST", headers: { "Content-Type": "application/json", "X-Clave": CLAVE }, body: JSON.stringify(cambios) }).catch(() => {});
  }
  return { pend, pendCanal, pedidos: d.pedidos || [], sinEnlace };
}

// SUBIDAS DE STOCK (regla de Felipe, 28-dic-2026: "cuando yo modifique cantidades manualmente deben reflejarse en las
// plataformas"): el Excel manda también cuando la plataforma tiene MENOS unidades. Antes esas subidas quedaban retenidas.
//  - si la cantidad del Excel subió (cambio a mano, devolución), se envía de inmediato;
//  - si el Excel no cambió pero la plataforma quedó por debajo, se envía cuando la diferencia se repite en dos revisiones
//    (así una venta que está entrando en ese momento alcanza a registrarse);
//  - no se envía si hay una venta de ese producto sin anotar o no se pudieron leer los pedidos (bloqueo).
// e = estado guardado de esa publicación (guarda b = diferencia vista, s = subida enviada). Devuelve "" si se puede enviar, o el motivo.
function motivoEspera(e, { cur, obj, subio, bloqueo, ahora = Date.now() }) {
  if (bloqueo) return bloqueo;
  if (!subio) {
    if (e.s && e.s.n === obj && e.s.c === cur && ahora - e.s.t < 6 * 3600e3) return "ya se envió: la plataforma todavía no la muestra";
    if (!e.b || e.b.c !== cur || e.b.n !== obj) { e.b = { c: cur, n: obj, t: ahora }; return "se confirma en la próxima revisión"; }
    if (ahora - e.b.t < 4 * 60e3) return "se confirma en la próxima revisión";
  }
  delete e.b; e.s = { n: obj, c: cur, t: ahora };
  return "";
}

module.exports = { motivoEspera, RAIZ, leer, actual, stock, ml, norm, platDe, enlazarML, pedidosSinAnotar };
