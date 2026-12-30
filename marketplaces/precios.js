// Precios de lo que LLEGA (importación / devuelto) — regla de Felipe (6-dic-2026):
// al pasar a PEND VENTA y ponerle precio en LISTADO, la publicación se reactiva sola en Mercado Libre y Falabella
// con un precio calculado para que le quede NETO el precio de LISTADO. Si algo no cuadra, no se toca y se avisa por ntfy.
const { actual, norm } = require("./comun");

// llegados con precio en LISTADO: llave → { precio, nombre }
const llegados = {};
for (const x of actual.llegados || []) if (Number(x[3]) > 0) llegados[x[0]] = { precio: Number(x[3]), nombre: `${x[1]} (${x[2]})`, titulo: String(x[1] || "") };

// redondeo hacia arriba a un precio terminado en 990 (p. ej. 128.300 → 128.990)
const redondear = x => Math.ceil((x + 10) / 1000) * 1000 - 10;
// diferencia grande con el precio que ya tenía la publicación = duda (se avisa, no se cambia)
const DIF_MAX = 0.35;
const muyDistinto = (nuevo, viejo) => viejo > 0 && Math.abs(nuevo - viejo) / viejo > DIF_MAX;

// PRECIO FIJO POR PLATAFORMA (29-dic-2026, Felipe): marketplaces/precios-fijos.json { "LLAVE|CONSOLA": { neto, ml, fa } }.
// Reemplaza el calculado mientras el precio de LISTADO siga siendo ese "neto"; si Felipe cambia LISTADO, vuelve a mandar LISTADO.
let fijos = {};
try { fijos = JSON.parse(require("fs").readFileSync(require("path").join(__dirname, "precios-fijos.json"), "utf8")); } catch (e) { if (e.code !== "ENOENT") throw e; }
const precioFijo = (k, plat, neto) => { const f = k && fijos[k]; return f && Number(f.neto) === Number(neto) && Number(f[plat]) > 0 ? Number(f[plat]) : 0; };

// ---------- Falabella ----------
// publicado = (neto + envío) / (1 − impuesto 2 % − comisión); comisión 15 %, consolas 10 %; envío $8.800, consolas PS5 $25.200
function precioFalabella(k, neto) {
  const nombre = norm((llegados[k] && llegados[k].titulo) || k.split("|")[0]);
  const consola = /^CONSOLA/.test(nombre.replace(/ /g, "")) || /\bCONSOLA\b/.test(nombre);
  const ps5 = consola && (/\|PS5$/.test(k) || /PS5|PLAY ?STATION 5/.test(nombre));
  const com = consola ? 0.10 : 0.15, envio = ps5 ? 25200 : 8800;
  const fijo = precioFijo(k, "fa", neto), p = fijo || redondear((neto + envio) / (1 - 0.02 - com));
  const queda = Math.round(p - p * 0.02 - p * com - envio);
  return { precio: p, queda, detalle: `comisión ${Math.round(com * 100)} % + 2 % impuesto + envío $${envio.toLocaleString("es-CO")}` + (fijo ? " · precio fijo" : "") };
}

// ---------- Mercado Libre ----------
// precio tal que precio − cargo por venta (API listing_prices) − envío gratis (desde UMBRAL, API shipping_options)
//   − retenciones/impuestos 2 % (mismo valor que usa el Worker al anotar la venta) ≥ neto
const RET_ML = 0.02;
const UMBRAL_ENVIO_ML = Number(process.env.UMBRAL_ENVIO_ML || 60000);
async function precioMercadoLibre(ml, uid, it, neto) {
  const cargo = async p => {
    const d = await ml(`/sites/MCO/listing_prices?price=${p}&listing_type_id=${it.lt}&category_id=${it.cat}`);
    const x = Array.isArray(d) ? (d.find(y => y.listing_type_id === it.lt) || d[0]) : d;
    const v = Number(x && x.sale_fee_amount);
    if (!isFinite(v)) throw new Error("Mercado Libre no devolvió el cargo por venta");
    return v;
  };
  const envio = async p => {
    if (p < UMBRAL_ENVIO_ML) return 0;
    const d = await ml(`/users/${uid}/shipping_options/free?item_id=${it.id}&item_price=${p}&verbose=true`);
    const c = d && d.coverage && d.coverage.all_country;
    const v = Number(c && c.list_cost);
    if (!isFinite(v)) throw new Error("Mercado Libre no devolvió el costo del envío gratis");
    return v;
  };
  const fijo = precioFijo(it.k, "ml", neto);
  if (fijo) {
    const c = await cargo(fijo), e = await envio(fijo), ret = Math.round(fijo * RET_ML);
    return { precio: fijo, queda: Math.round(fijo - c - e - ret), detalle: `cargo ML $${Math.round(c).toLocaleString("es-CO")} + envío $${Math.round(e).toLocaleString("es-CO")} + impuestos 2 % $${ret.toLocaleString("es-CO")} · precio fijo` };
  }
  let p = redondear(neto / 0.8), mejor = null;
  const probados = new Set();
  for (let i = 0; i < 10 && !probados.has(p); i++) {
    probados.add(p);
    const c = await cargo(p), e = await envio(p), ret = Math.round(p * RET_ML), queda = p - c - e - ret;
    if (queda >= neto && (!mejor || p < mejor.p)) mejor = { p, queda, c, e, ret };
    let sig = redondear(p + (neto - queda));
    if (sig === p && queda < neto) sig = p + 1000;
    if (mejor && sig >= mejor.p) break;            // ya no hay un precio menor que también cubra el neto
    p = sig;
  }
  if (!mejor) throw new Error(`no se encontró un precio que deje $${neto}`);
  const { p: precio, queda, c, e, ret } = mejor;
  return { precio, queda: Math.round(queda), detalle: `cargo ML $${Math.round(c).toLocaleString("es-CO")} + envío $${Math.round(e).toLocaleString("es-CO")} + impuestos 2 % $${ret.toLocaleString("es-CO")}` };
}

// ---------- avisos (ntfy) ----------
// Un aviso por publicación y motivo (se recuerda en el estado de cada plataforma: est._avisos)
async function avisar(plataforma, est, activados, dudas, real) {
  const av = est._avisos = est._avisos || {};
  const nuevas = dudas.filter(d => !av[d.clave]);
  for (const d of nuevas) av[d.clave] = new Date().toISOString().slice(0, 10);
  if (!real || !process.env.NTFY_TEMA) return;
  const enviar = (title, message, tags, priority) => fetch("https://ntfy.sh/", { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ topic: process.env.NTFY_TEMA, title, message: message.slice(0, 3800), priority, tags }) }).catch(() => {});
  if (activados.length) await enviar(`✅ ${plataforma}: ${activados.length} reactivado${activados.length > 1 ? "s" : ""} con precio nuevo`,
    activados.map(a => `• ${a.nombre}: $${a.precio.toLocaleString("es-CO")} · stock ${a.stock} (te quedan ~$${a.queda.toLocaleString("es-CO")})`).join("\n"), ["white_check_mark"], 3);
  if (nuevas.length) await enviar(`⚠️ ${plataforma}: ${nuevas.length} llegada${nuevas.length > 1 ? "s" : ""} por revisar`,
    nuevas.map(d => `• ${d.nombre}: ${d.motivo}`).join("\n") + "\n\nNo se cambió nada en esas publicaciones.", ["warning"], 4);
}

module.exports = { precioFijo, llegados, redondear, muyDistinto, precioFalabella, precioMercadoLibre, avisar, UMBRAL_ENVIO_ML };
