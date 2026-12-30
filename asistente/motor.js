// Motor de Pipe Bot: responde con el catálogo (stock en vivo), las tarifas de envío y las fórmulas de pago y plataformas.
// Lo usan el asistente del Centro de Mando (burbuja abajo a la derecha) y la página asistente/.
import { METODOS_PAGO } from "../mensajeria/comun.js";
import * as T from "../mensajeria/tarifas-envio.js";
import { esNavidad } from "../bonos/bono.js?v=5";
import { PRODUCTOS as PRODUCTOS_BASE } from "../mensajeria/productos-catalogo.js";
/* Buscar por siglas: "GTA", "GTA V" o "GTA 6" encuentran Grand Theft Auto (también si el nombre dice "Grand Thef") */
function pgSiglas(nombre) {
  const m = /GRAND THEFT? AUTO:?\s*(.*)$/i.exec(nombre || ""); if (!m) return "";
  const num = { III: 3, IV: 4, V: 5, VI: 6 }[(m[1].match(/^[IV]+\b/i) || [""])[0].toUpperCase()];
  return ` grand theft auto ${m[1]} gta ${m[1]}${num ? " gta " + num : ""}`;
}
const esc = t => String(t ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const cop = n => "$" + Math.round(n).toLocaleString("es-CO");
const norm = t => String(t || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9ñ ]+/g, " ").replace(/\s+/g, " ").trim();
const METODOS = METODOS_PAGO.filter(m => m.id !== "contraentrega");
const MET = Object.fromEntries(METODOS.map(m => [m.id, m]));
const TOPE_CUOTAS = 1000000;

// ── Datos: catálogo con el stock en vivo (misma regla del catálogo y del panel) ──
let PROD = [], cargado = 0, FICHAS = { juegos: {}, consolas: {} };
async function cargar() {
  let lista = PRODUCTOS_BASE, st = null;
  try { lista = (await import(`../mensajeria/productos-catalogo.js?t=${Date.now()}`)).PRODUCTOS || lista; } catch {}
  try { const r = await fetch(`../stock.json?_=${Date.now()}`, { cache: "no-store" }); if (r.ok) st = await r.json(); } catch {}
  try { const r = await fetch(`../fichas.json?_=${Math.floor(Date.now() / 600000)}`); if (r.ok) FICHAS = await r.json(); } catch {}
  const prod = st?.productos || {}, usar = Object.keys(prod).length >= 50;
  PROD = lista.map(p => {
    let disp = p.a;
    if (usar && p.k) { let c = Array.isArray(p.k) ? (v => v.length ? (v.some(x => x > 0) ? v.filter(x => x > 0).reduce((a, x) => a + x, 0) : (v.some(x => x < 0) ? -1 : 0)) : undefined)(p.k.map(x => prod[x]).filter(x => x !== undefined)) : prod[p.k]; if (c === undefined && p.e) c = 0; if (c !== undefined && c >= 0) disp = c > 0; }
    const f = fichaJuego(p);
    return { ...p, disp, t: norm(p.n + pgSiglas(p.n)), tp: norm(p.p).replace(/\s/g, ""), g: f && f.g, edad: f && f.e, b: f && (f.b || f.d) };
  });
  cargado = Date.now();
  return PROD.filter(p => p.disp).length;
}

// ── Plataformas: fórmulas del Excel CALCULADORAS_PRECIOS (las mismas de Calculadoras) ──
const PLAT = {
  ml: { n: "Mercado Libre", precio: N => (N + 9600) / 0.82, neto: P => P - P * 0.16 - P * 0.16 * 0.15 - 9600 },
  fa: { n: "Falabella", precio: N => (N + 8800) / 0.83, neto: P => P - P * 0.02 - P * 0.15 - 8800 },
  ex: { n: "Éxito", precio: N => N / 0.881, neto: P => P - P * 0.10 - P * 0.10 * 0.19 }
};

// ── Lectura de la pregunta ──
const PLATAF = [["switch2", /\b(switch ?2|sw2|ns2)\b/], ["ps5", /\bps ?5\b|play ?5|playstation ?5/], ["ps4", /\bps ?4\b|play ?4|playstation ?4/], ["switch", /\b(switch|nintendo|sw|ns)\b/]];
const VACIAS = new Set("el la los las de del y o a en para por con que cual cuanto cuanta cuantos vale cuesta precio precios hay tienes tiene tenemos disponible disponibles stock juego juegos me un una dame dime quiero saber sobre envio envios domicilio flete costo valor al lo le se es mi su sus ps4 ps5 switch nintendo play playstation sw ns ns2 sw2 addi siste sistecredito tarjeta credito cuotas bold cobrar cobro total con mercado libre falabella exito ml publicar publico recibir neto ciudad municipio llega llegan enviar mandan mandar hacia hasta todos todo toda todas lista catalogo tienen tienes venden manejan videojuegos videojuego titulos ver muestrame mostrar pagar pago pagos pagan medios medio formas forma metodos aceptan reciben puedo puede puedes como hora horas horario horarios atienden atencion abren cierran domingo domingos festivo festivos sabado sabados demora demoran tarda tardan tiempo tiempos entrega entregas llega llegaria cuando habiles dias mismo hoy guia guias rastreo rastrear seguimiento estado pedido pedidos contacto telefono celular correo numero llamar escribir garantia original originales nuevo nuevos nueva nuevas sellado sellados usado usados transferencia nequi daviplata efectivo contraentrega contra bancolombia pse tienen tiene es son pais colombia nacional nacionales hacen hace fisicos fisico digitales digital disco cartucho llegue llegué recibo reciba recibirlo recibir reciban".split(" "));
function leer(q) {
  const n = norm(q), r = { n };
  r.plat = (PLATAF.find(([, rx]) => rx.test(n)) || [])[0] || null;
  if (/\baddi\b/.test(n)) r.metodo = "addi"; else if (/siste/.test(n)) r.metodo = "siste"; else if (/tarjeta|bold|credito/.test(n)) r.metodo = "tarjeta";
  if (/mercado ?libre|\bml\b/.test(n)) r.mk = "ml"; else if (/falabella/.test(n)) r.mk = "fa"; else if (/\bexito\b/.test(n)) r.mk = "ex";
  const montos = (q.match(/\$?\s?\d{1,3}(?:[.,]\d{3})+|\$?\s?\d{4,}/g) || []).map(x => parseInt(x.replace(/\D/g, ""), 10)).filter(v => v >= 1000 && !(v >= 1980 && v <= 2099)); // un año (God of War 2018) no es un valor
  r.monto = montos[0] || null;
  r.ciudad = ciudadEn(n, q);
  r.envio = /envi|domicil|flete|llega|mandan|despach|transportadora/.test(n);
  r.fisica = /tienda fisica|local fisico|punto fisico|tienen (tienda|local)|donde (estan|quedan|queda|se ubican|los encuentro|estan ubicados)|ubicad|direccion de (la )?tienda|recog|retir|punto de (retiro|venta|entrega)|visitar|ir a la tienda|pasar por|ir personalmente/.test(n);
  // Temas: varias formas de preguntar lo mismo
  const TEMAS = [
    ["pagos", /\bpag(o|os|ar|an|ue|aria)\b|medios? de pago|formas? de pago|metodos? de pago|aceptan|reciben|transferencia|nequi|daviplata|\bbre ?b\b|\bllave\b|efectivo|contra ?entrega|\bpse\b|bancolombia|a cuotas|financ/],
    ["horario", /horario|\bhoras?\b|atienden|atencion|abren|cierran|domingos?|festivos?|sabados?/],
    ["tiempos", /demora|tarda|tiempo de entrega|cuando (me )?llega|en cuanto tiempo|dias habiles|mismo dia|hoy mismo|cuanto se demora/],
    ["rastreo", /\bguias?\b|rastre|seguimiento|(donde|como) (va|esta|veo) mi pedido|estado de(l| mi) pedido/],
    ["garantia", /garantia|originales?|nuevos?|sellados?|usados?|piratas?|genericos?|fisicos?|digitales?|discos?|cartuchos?/],
    ["contacto", /contacto|whatsapp|telefono|\bcelular\b|correo|numero|llamar|escribirles|hablar/]
  ];
  r.tema = (TEMAS.find(([, rx]) => rx.test(n)) || [])[0] || null;

  // Un número suelto cuenta (UFC 6, Mario Kart 8), salvo el 2 de "Switch 2"
  const tokens = n.split(" ").filter(w => (w.length >= 2 || /^\d$/.test(w)) && !VACIAS.has(w) && (!/^\d{4,}$/.test(w) || /^(19[89]\d|20\d\d)$/.test(w)) && !(w === "2" && r.plat === "switch2"));
  // "addi 180000" o "mario kart con addi" no son preguntas de medios de pago
  if (r.tema === "pagos" && (r.monto || tokens.some(w => !(r.ciudad && r.ciudad.palabras.includes(w))))) r.tema = null;
  r.tokens = tokens.filter(w => !(r.ciudad && r.ciudad.palabras.includes(w)));
  return r;
}
// Municipio escrito en la pregunta: el nombre más largo que aparezca completo
function ciudadEn(n, q) {
  let mejor = null;
  for (const m of T.ENVIO_MUNI) {
    const k = m.k; if (!k || k.length < 4) continue;
    if ((" " + n + " ").includes(" " + k + " ") && (!mejor || k.length > mejor.k.length)) mejor = m;
  }
  if (!mejor) {
    for (const [alias, real] of Object.entries(T.ENVIO_ALIAS || {})) if (alias.length >= 3 && (" " + n + " ").includes(" " + alias + " ")) { const m = T.ENVIO_MUNI.find(x => x.k === real); if (m) { mejor = m; break; } }
  }
  if (!mejor) return null;
  const dup = T.ENVIO_MUNI.filter(x => x.k === mejor.k);
  const porDepto = dup.find(x => x.kd && (" " + n + " ").includes(" " + x.kd + " "));
  const elegido = porDepto || dup.sort((a, b) => (a.tar ? 0 : 1) - (b.tar ? 0 : 1))[0];
  return { m: elegido, varios: dup.length > 1 && !porDepto, palabras: [...mejor.k.split(" "), ...(porDepto ? porDepto.kd.split(" ") : [])] };
}
function buscarProductos(r) {
  if (!r.tokens.length) return [];
  let l = PROD.map(p => {
    const pal = p.t.split(" "), junto = p.t.replace(/ /g, "");
    let s = 0, palabra = false;
    for (const w of r.tokens) {
      let v = 0;
      if (pal.includes(w)) v = 2; else if (/^\d$/.test(w)) v = 0; else if (junto.includes(w)) v = 1.5; else if (p.t.includes(w)) v = 1; else if (w.length >= 5 && pal.some(x => x.startsWith(w.slice(0, 4)))) v = 0.5;
      if (v && !/^\d+$/.test(w)) palabra = true;
      s += v;
    }
    // Si se escribió alguna palabra, al menos una tiene que coincidir (un número solo no basta)
    if (r.tokens.some(w => !/^\d+$/.test(w)) && !palabra) s = 0;
    return { p, s };
  }).filter(x => x.s > 0);
  if (r.plat) l = l.filter(x => x.p.tp.replace(/\s/g, "") === r.plat || (r.plat === "switch" && x.p.tp === "switch"));
  if (!l.length) return [];
  const max = Math.max(...l.map(x => x.s));
  // Si algún producto tiene todas las palabras escritas, solo esos
  if (max >= 2 * r.tokens.length) l = l.filter(x => x.s >= max);
  return l.filter(x => x.s >= Math.max(max * 0.75, r.tokens.length >= 2 ? 2 : 1)).sort((a, b) => b.s - a.s || (b.p.disp - a.p.disp) || a.p.v - b.p.v).slice(0, 6).map(x => x.p);
}


// ── Fichas técnicas (fichas.json): género y edad de cada juego, para recomendar ──
const llaveF = t => String(t || "").toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Z0-9]/g, "");
const baseF = n => String(n || "").replace(/\s*\((C[ÓO]DIGO EN CAJA|OPEN ?BOX|EUR|JPN|CAJA ABIERTA)\)/gi, "").replace(/\s+OPEN ?BOX\b/gi, "").trim();
function fichaJuego(p) {
  if (/^\s*consola\b/i.test(p.n)) return null;
  const J = FICHAS.juegos || {};
  return J[llaveF(p.n)] || J[llaveF(baseF(p.n))] || null;
}
// Edad mínima de cada clasificación (ESRB o PEGI, la que trae la carátula)
const EDAD_MIN = { "E": 0, "E10+": 10, "T": 13, "M": 17, "E-T": 13, "PEGI 3": 3, "PEGI 7": 7, "PEGI 12": 12, "PEGI 16": 16, "PEGI 18": 18 };
const EDAD_TXT = { "E": "Todas las edades", "E10+": "+10 años", "T": "+13 años", "M": "+17 años", "E-T": "+13 años", "PEGI 3": "Todas las edades", "PEGI 7": "+7 años", "PEGI 12": "+12 años", "PEGI 16": "+16 años", "PEGI 18": "+18 años" };
const GENEROS = [
  [/carrera|kart|autos?|carros?|velocidad|rally|motos?/, /carrera|rally|simulador/],
  [/futbol|fifa|\bfc\b|soccer/, /futbol/],
  [/deport|basket|baloncesto|tenis|ufc|lucha libre|boxeo|nba|skate/, /futbol|deporte|baloncesto|lucha|pelea \(deportes\)/],
  [/terror|miedo|horror|zombi/, /terror/],
  [/pelea|lucha|combate|peleas/, /pelea/],
  [/rpg|rol\b|role/, /rpg|rol/],
  [/plataforma|mario|saltos/, /plataforma/],
  [/fiesta|party|grupo|amigos|familia|familiar|en casa|cooperativ|multijugador|varios jugadores|de a dos/, /party|cooperativ|deporte|baile|carrera|plataforma|simulacion de vida/],
  [/disparo|shooter|guerra|armas|fps/, /disparo/],
  [/mundo abierto|explorar|aventura/, /aventura|mundo abierto/],
  [/estrategia|pensar|tactic/, /estrategia/],
  [/baile|bailar|musica/, /baile/],
  [/construir|construccion|crear|minecraft|simulacion|granja|vida/, /construccion|simulacion/]
];
function pideRecomendacion(n) {
  if (/\bjuegos\b|\bjuego de\b|\balgun juego\b/.test(n) && GENEROS.some(([rx]) => rx.test(n)) && !/\b(mario kart|fifa|fc \d|gta|zelda|pokemon|minecraft)\b/.test(n)) return true;
  return /recomiend|recomenda|sugier|sugerenc|que me (aconsejas|sugieres)|que juego (me|le|les) (compro|regalo|recomiendas|sirve)|cual(es)? (juego|me) recomiend|regal|para (un|una|mi|mis) (nino|nina|hijo|hija|hijos|sobrin|niet|primo|hermano|novi)|\bninos?\b|\bninas?\b|infantil|para (la )?familia|familiar|juegos? para (jugar|ninos|toda)|de \d{1,2} (anos|anitos)|\d{1,2} anos|adolescente|algo (bueno|divertido)|que hay (bueno|nuevo)|lo mas (nuevo|vendido|popular)/.test(n);
}
function recomendar(r, cli) {
  const n = r.n;
  let edad = null;
  const me = n.match(/(\d{1,2})\s*(anos|anitos|ano)\b/); if (me) edad = parseInt(me[1], 10);
  else if (/adolescente|joven/.test(n)) edad = 13;
  else if (/\b(nino|nina|ninos|ninas|hijo|hija|infantil|pequeno|pequena|chiquito|bebe)\b/.test(n)) edad = 8;
  else if (/adulto|mayor de edad/.test(n)) edad = 18;
  const generos = GENEROS.filter(([rx]) => rx.test(n)).map(([, g]) => g);
  // Consolas compatibles: PS5 lee PS4; Switch 2 lee Switch 1; "Nintendo" sin número: ambas Switch
  let plats = null, notaPlat = "";
  if (r.plat === "ps4") plats = ["ps4"];
  else if (r.plat === "ps5") { plats = ["ps5", "ps4"]; notaPlat = "La PS5 también lee los juegos físicos de PS4."; }
  else if (r.plat === "switch2") { plats = ["switch2", "switch"]; notaPlat = "La Switch 2 también lee los juegos de Switch 1."; }
  else if (r.plat === "switch") {
    if (/\bnintendo\b/.test(n) && !/\bswitch\b|\bsw\b|\bns\b/.test(n)) { plats = ["switch", "switch2"]; notaPlat = "Ojo: los juegos de Switch 2 solo funcionan en la Switch 2; los de Switch 1 sirven en ambas."; }
    else { plats = ["switch"]; notaPlat = "Solo juegos de Switch 1 (los de Switch 2 no funcionan en la Switch 1)."; }
  }
  let l = PROD.filter(p => p.disp && p.g && p.edad in EDAD_MIN);
  if (plats) l = l.filter(p => plats.includes(p.tp));
  if (edad != null) l = l.filter(p => EDAD_MIN[p.edad] <= edad);
  if (generos.length) { const conG = l.filter(p => generos.some(g => g.test(norm(p.g)))); if (conG.length) l = conG; }
  // Primero la consola pedida, luego lo más nuevo (precio más alto suele ser lanzamiento) sin repetir el mismo juego
  const vistos = new Set();
  l = l.sort((a, b) => (plats ? plats.indexOf(a.tp) - plats.indexOf(b.tp) : 0) || b.v - a.v)
    .filter(p => { const k = llaveF(baseF(p.n)); if (vistos.has(k)) return false; vistos.add(k); return true; });
  // "Nintendo" sin número: alternar Switch 1 y Switch 2 para mostrar de las dos
  if (plats && plats.length === 2 && r.plat === "switch") { const a1 = l.filter(p => p.tp === "switch"), a2 = l.filter(p => p.tp === "switch2"); l = []; for (let i = 0; l.length < 6 && (i < a1.length || i < a2.length); i++) { if (a2[i]) l.push(a2[i]); if (a1[i] && l.length < 6) l.push(a1[i]); } }
  l = l.slice(0, 6);
  const quien = edad != null ? (edad >= 18 ? " para adultos" : ` para ${edad === 8 && !me ? "niños" : edad + " años"}`) : "";
  const donde = plats ? " en " + (r.plat === "switch" && plats.length === 2 ? "Nintendo Switch" : { ps4: "PS4", ps5: "PS5", switch: "Nintendo Switch", switch2: "Nintendo Switch 2" }[r.plat]) : "";
  if (!l.length) return `<h3>Recomendaciones${esc(quien + donde)}</h3><p>En este momento no tengo juegos disponibles que cumplan todo eso. Escríbenos por <a href="${WA}" target="_blank" rel="noopener">WhatsApp</a> y te ayudamos a escoger.</p>`;
  return `<h3>Te recomiendo${esc(quien + donde)} 🎮</h3>` + l.map(p => `<div class="prod" role="button" tabindex="0" data-ver="${esc(p.n)}|${esc(p.p)}"><b>${esc(p.n)} · ${esc(p.p)}</b><span class="pr">${cop(p.v)}</span><span class="sub">${esc(p.g)} · ${esc(EDAD_TXT[p.edad] || p.edad)}${p.b ? " — " + esc(String(p.b).slice(0, 110)) : ""}</span></div>`).join("")
    + `<p class="nota">${notaPlat ? esc(notaPlat) + " " : ""}La edad es la clasificación oficial (ESRB o PEGI) que trae la carátula.${!plats ? " Dime la consola (PS4, PS5, Switch o Switch 2) para afinar la búsqueda." : ""}${edad == null ? " También puedo filtrar por edad, por ejemplo: <i>para niños de 10 años</i>." : ""} Toca uno para verlo${cli ? " y pedirlo" : ""}.</p>`;
}

// ── Respuestas ──
const fila = (k, v) => `<tr><td>${k}</td><td>${v}</td></tr>`;
function preciosPago(base) {
  return METODOS.map(m => (m.credito && base >= TOPE_CUOTAS) ? fila(m.t.split(" · ")[0], "No aplica (desde $1.000.000)") : fila(m.t.split(" · ")[0], cop(m.calc(base)))).join("");
}
function envioTexto(m, esGrande, cli) {
  const e = T.envioDeCiudad(T.envEtiqueta(m));
  if (e.tipo === "local") return { valor: e.valor, html: `<p><b>${esc(e.ciudad)}</b>: domicilio <b>${cop(e.valor)}</b> con nuestro mensajero. Mismo día si compra antes de las 2:00 p. m.</p>` };
  if (esGrande && (e.tipo === "nacional" || e.tipo === "otro")) return { valor: null, html: cli ? `<p><b>${esc(e.ciudad)}</b>: para consolas, parlantes, iPads y Ring Fit fuera de Bogotá, Chía y Soacha te confirmamos el valor del envío por <a href="${WA}" target="_blank" rel="noopener">WhatsApp</a>.</p>` : `<p><b>${esc(e.ciudad)}</b>: consolas, parlantes, iPads y Ring Fit fuera de Bogotá se cotizan en Skydropx (tarifa + $2.000, redondeado a los mil de arriba).</p>` };
  if (e.tipo === "nacional") {
    const ops = (e.opciones || []).filter(o => o.v).sort((a, b) => a.v - b.v);
    if (ops.length) return { valor: ops[0].v, html: `<p><b>${esc(e.ciudad)}</b>: ${ops.map(o => `${esc(o.n)} <b>${cop(o.v)}</b>`).join(" · ")}. Entrega en 1 a 3 días hábiles.</p>` };
  }
  return { valor: null, html: cli ? `<p><b>${esc(e.ciudad)}</b>: sí enviamos. Te confirmamos el valor del envío por <a href="${WA}" target="_blank" rel="noopener">WhatsApp</a>.</p>` : `<p><b>${esc(e.ciudad)}</b>: sí enviamos, pero no tiene tarifa fija. Cotízalo en Skydropx.</p>` };
}
// Garantía según el tipo de producto
function garantiaDe(p) {
  const t = norm(p.n);
  if (/\b(ipad|macbook)\b/.test(t)) return "1 año directamente con la marca";
  if (/\bconsola\b|game and watch|oculus|meta quest/.test(t)) return "6 meses por defectos de fábrica";
  if (/\b(control|controles|joy ?cons?|joycons|base de carga|camara|auriculares?|estuche|maleta|memoria|ssd|adaptador|cargador)\b/.test(t)) return "3 meses por defectos de fábrica";
  if (/\b(trofeo|gorra|parlante|echo dot|multi toma)\b/.test(t)) return null; // sin garantía definida
  if (!p.l || /\|(PS\d|SWITCH\d?|XBOX)/i.test(p.k || "")) return "1 mes por defectos de fábrica"; // videojuegos // juegos de PS4, PS5 y Switch
  return null;
}
// Lista de espera: en el catálogo lo usa el cliente; en el Centro de Mando, Felipe anota a un cliente
const botonEspera = (p, cli) => `<p><button type="button" class="pb-cta" data-espera="${esc(p.n)}|${esc(p.p)}">🔔 ${cli ? "Avísame cuando llegue" : "Anotar a un cliente en la lista de espera"}</button></p>`;
// Ficha de un producto: precio con cada medio de pago y, para clientes, el botón para pedirlo
function ficha(p, cli) {
  // Al cliente no se le muestra precio de lo agotado
  if (cli && !p.disp) return `<h3>${esc(p.n)} · ${esc(p.p)} <span class="chip no">AGOTADO</span></h3><p>Actualmente está agotado. Si quieres, te anotamos en la lista de espera y te avisamos por WhatsApp apenas llegue.</p>${botonEspera(p, true)}`;
  return `<h3>${esc(p.n)} · ${esc(p.p)} <span class="chip ${p.disp ? "ok" : "no"}">${p.disp ? "DISPONIBLE" : "AGOTADO"}</span></h3>
      <table>${fila("Precio (transferencia)", `<b>${cop(p.v)}</b>`)}${preciosPago(p.v).split("</tr>").slice(1).join("</tr>")}${garantiaDe(p) ? fila("Garantía", esc(garantiaDe(p))) : ""}</table>${cli && p.disp ? `<p><button type="button" class="pb-cta" data-pedir="${esc(p.n)}|${esc(p.p)}">🛒 Agregar al pedido</button></p>` : ""}${!p.disp ? botonEspera(p, cli) : ""}`;
}
// opts.modo === "cliente": versión para el catálogo; solo precios, disponibilidad, envíos, pagos, horario y contacto
const WA = "https://wa.me/573118836995";
// ── Bonos de regalo (reglas completas en terminos.html#bonos) ──
const CODIGO_BONO = /\bPIPE[\s-]?[A-Z0-9]{4}[\s-]?[A-Z0-9]{4}\b/i;
const pideBono = (q, n) => CODIGO_BONO.test(q) && /\d|-/.test(q.match(CODIGO_BONO)[0]) ? "codigo"
  : !/\bbonos?\b/.test(n) && /\b(tarjetas?|gift ?cards?|saldo|recargas?|codigos?)\b.*\b(psn|playstation|play|nintendo|eshop|xbox)\b/.test(n) && !/\b(pagar|credito|caja|memoria)\b/.test(n) ? "tienda"
  : /\bbonos?\b|\bgift ?cards?\b|tarjetas? de regalo/.test(n) ? "info" : null;
function bonos(tipo, q, cli) {
  const base = new URL("../bonos/", import.meta.url).href, nav = esNavidad();
  if (!cli) return `<h3>Bonos de regalo</h3><p>Créalos, busca un código o descuenta saldo en el <a href="${base}panel/">Panel de Bonos</a>.</p>`;
  if (tipo === "codigo") { const c = q.match(CODIGO_BONO)[0].toUpperCase();
    return `<h3>¡Tienes un bono! 🎁</h3><p>Por aquí no puedo revisar el saldo ni la vigencia. Escríbenos por WhatsApp con tu código y te ayudamos a usarlo.</p><p><a class="pb-cta" href="${WA}?text=${encodeURIComponent("Hola, quiero usar mi bono de Pipe Games. Código: " + c)}" target="_blank" rel="noopener">Usar mi Bono por WhatsApp</a></p>`; }
  if (tipo === "tienda") return `<h3>No vendemos tarjetas ni saldo digital</h3><p>No manejamos tarjetas, saldo ni códigos de PlayStation Store, Nintendo eShop o Xbox.</p><p>Si es para regalar, tenemos <b>bonos de Pipe Games</b>: quien lo recibe lo usa aquí para juegos físicos, consolas o accesorios.</p><p><a class="pb-cta" href="${base}">Ver Bonos de Regalo</a></p>`;
  return `<h3>Sí, tenemos bonos de regalo 🎁</h3><p><b>Por valor:</b> de $50.000 a $1.000.000. Quien lo recibe elige lo que quiera del catálogo; también cubre el envío y, si sobra saldo, le queda a favor.</p>
    ${nav ? `<p><b>Navideño con juego:</b> tú escoges el título y nosotros lo apartamos. Pagas el juego y el envío, y quien lo recibe no paga nada.</p>` : ""}
    <p>Duran 3 meses y se pagan con Llave Bre-B o tarjeta de crédito. Te enviamos la imagen con su código por WhatsApp al confirmar el pago.</p>
    <p><b>Son para recibir el juego físico, no digital.</b> Llega a domicilio; no son descargas ni códigos para la consola.</p>
    <p><b>Se redimen solo con Pipe Games</b>, por WhatsApp, Instagram o Facebook. No funcionan en PlayStation Store ni en otras tiendas digitales.</p>
    <p><a class="pb-cta" href="${base}${nav ? "?tipo=navidad" : ""}">Crear un Bono</a></p>`;
}
// Cierre de fin de año 2026: hasta el 3 de enero, al cliente no se le promete entrega el mismo día. El 4 de enero de 2027 se quita solo.
const enCierre = () => Date.now() < Date.parse("2027-01-04T00:00:00-05:00");
const NOTA_CIERRE = `<p><b>📢 Cierre de fin de año:</b> despachamos hasta el miércoles 30 de diciembre, con pago antes de las 2:00 p. m. en Bogotá, Chía y Soacha, y antes de las 3:00 p. m. para el resto del país. Del 31 de diciembre al 3 de enero no respondemos mensajes ni realizamos ventas; retomamos el lunes 4 de enero.</p><p>Puedes dejar tu pedido en la página y el lunes te escribimos por WhatsApp para el cobro.</p>`;
function responder(q, opts = {}) {
  const h = responderBase(q, opts);
  if (opts.modo !== "cliente" || !enCierre()) return h;
  const t = h.replace("Bogotá, Chía y Soacha: mismo día si compra antes de las 2:00 p. m. Otras ciudades: despacho el mismo día si compra antes de las 3:30 p. m. y llega en 1 a 3 días hábiles por Interrapidísimo.", "Otras ciudades: llega en 1 a 3 días hábiles después del despacho, por Interrapidísimo.")
    .replace(/,? ?\(?(el )?mismo día si compras? antes de las 2:00 p\. m\.\)?/gi, "");
  return t !== h || /<h3>(Horario|Envío|Contacto|Tiempos de entrega|¡Claro!|Sí, enviamos|Somos una tienda)/.test(h) ? t + NOTA_CIERRE : t;
}
function responderBase(q, opts = {}) {
  const cli = opts.modo === "cliente";
  const r = leer(q), partes = [];
  const bono = pideBono(q, r.n); if (bono) return bonos(bono, q, cli);
  if (pideRecomendacion(r.n) && !r.ciudad && !r.monto) return recomendar(r, cli);
  if (r.fisica) return `<h3>Somos una tienda 100% virtual 🎮</h3><p>Estamos ubicados en <b>Bogotá</b>, pero no tenemos tienda física ni punto de retiro.</p><p>Entregamos a domicilio en Bogotá, Chía y Soacha (mismo día si compras antes de las 2:00 p. m.) y hacemos envíos a todo el país por Interrapidísimo.</p>${cli ? `<p class="nota">Pregúntame el envío a tu ciudad, por ejemplo: <i>envío a Medellín</i>.</p>` : ""}`;
  if (cli) {
    r.mk = null; // los precios de otras plataformas son internos
    // "juegos de ps5": en vez de una lista larga, la sección del catálogo de esa consola
    const SECC = { ps4: ["ps4", "PS4"], ps5: ["ps5", "PS5"], switch: ["switch", "Nintendo Switch"], switch2: ["switch", "Nintendo Switch 2"] };
    const generico = !r.tokens.length || r.tokens.every(w => /^(consolas?|accesorios?|controles?|mandos?)$/.test(w));
    if (generico && !r.ciudad && !r.monto && !r.tema && (r.plat || r.tokens.length)) {
      const [tab, nom] = r.plat && !r.tokens.length ? SECC[r.plat] : ["acc", "consolas y accesorios"];
      return `<h3>${tab === "acc" ? "Consolas y accesorios" : "Videojuegos de " + esc(nom)}</h3><p>Aquí puedes consultar todo lo que tenemos disponible ${tab === "acc" ? "en consolas y accesorios" : "para " + esc(nom)}, con precios al día.</p><p><button type="button" class="pb-cta" data-seccion="${tab}">Ver ${tab === "acc" ? "consolas y accesorios" : "juegos de " + esc(nom)} →</button></p><p class="nota">O escríbeme el nombre de un juego y te doy su precio y disponibilidad.</p>`;
    }
    if (/^\s*(pipe|asesor|humano|persona|felipe|hablar con alguien)\s*$/i.test(q) || /\b(asesor|humano|hablar con)\b/.test(r.n))
      return `<h3>¡Claro!</h3><p>Escríbenos por WhatsApp y te atendemos personalmente.</p><p><a class="pb-cta" href="${WA}" target="_blank" rel="noopener">Hablar por WhatsApp · 311 883 6995</a></p><p class="nota">Lunes a sábado de 9:30 a. m. a 7:00 p. m.</p>`;
  }
  // Temas generales
  if (r.tema === "horario") partes.push(`<h3>Horario</h3><p>Lunes a sábado de 9:30 a. m. a 7:00 p. m. Domingos y festivos no hay atención.</p>`);
  if (r.tema === "pagos" && cli && /contra ?entrega|efectivo|al recibir|cuando (me )?(llegue|lo reciba|reciba)|(llegue|reciba|recibo) (el|mi )?(pedido|producto|juego)/.test(r.n)) partes.push(`<h3>No manejamos pago contra entrega</h3><p>Todos los pedidos se despachan <b>con pago previo</b>. Estos son los medios de pago:</p>`);
  if (r.tema === "pagos") partes.push(`<h3>Medios de pago</h3><table>${METODOS.map(m => fila(esc(m.t), esc(m.d))).join("")}</table>${cli ? `<p><b>No manejamos pago contra entrega:</b> todos los pedidos se despachan con pago previo. Con la llave Bre-B puedes pagar desde Nequi, Daviplata o cualquier banco.</p>` : ""}<p class="nota">Addi y Sistecrédito no aplican desde $1.000.000.</p>`);
  if (r.tema === "tiempos") partes.push(`<h3>Tiempos de entrega</h3><p>Bogotá, Chía y Soacha: mismo día si compra antes de las 2:00 p. m. Otras ciudades: despacho el mismo día si compra antes de las 3:30 p. m. y llega en 1 a 3 días hábiles por Interrapidísimo.</p>`);
  if (r.tema === "rastreo" && cli) partes.push(`<h3>Rastreo de tu pedido</h3><p>Consulta tu pedido con tu número de guía en <a href="https://pipegames.com.co/mensajeria/rastreo.html" target="_blank" rel="noopener">pipegames.com.co/mensajeria/rastreo.html</a>. Si tu envío es fuera de Bogotá, usa el número de guía de la transportadora que te enviamos.</p>`);
  else if (r.tema === "rastreo") partes.push(`<h3>Rastreo</h3><p>El cliente consulta su guía en <a href="https://pipegames.com.co/mensajeria/rastreo.html" target="_blank" rel="noopener">pipegames.com.co/mensajeria/rastreo.html</a>. Las guías nacionales se ven en Skydropx.</p>`);
  if (r.tema === "garantia") partes.push(`<h3>Juegos físicos, nuevos y originales</h3><p>Todos nuestros juegos son <b>físicos</b> (disco o cartucho), <b>nuevos, originales y sellados de fábrica</b>. No vendemos juegos digitales ni usados.</p><h3>Garantía</h3><table>${fila("Videojuegos", "1 mes por defectos de fábrica")}${fila("Consolas", "6 meses")}${fila("Accesorios (controles, cámara, base de carga…)", "3 meses")}${fila("iPad y MacBook", "1 año con la marca")}</table>`);
  if (r.tema === "contacto") partes.push(cli ? `<h3>Contacto</h3><p><a class="pb-cta" href="${WA}" target="_blank" rel="noopener">WhatsApp 311 883 6995</a></p><p class="nota">Somos tienda 100% virtual: entregamos a domicilio en Bogotá, Chía y Soacha y enviamos a todo el país.</p>` : `<h3>Contacto</h3><p>WhatsApp 311 883 6995 · ventas@pipegames.com.co · Catálogo: <a href="https://pipegames.com.co/" target="_blank" rel="noopener">pipegames.com.co</a></p>`);

  // Productos
  const prods = (r.tema && !r.tokens.length) ? [] : buscarProductos(r);
  const grande = prods.some(p => /\b(consola|parlante|ipad|ring fit)\b/.test(p.t));
  if (prods.length === 1) {
    partes.push(ficha(prods[0], cli));
  } else if (prods.length > 1) {
    partes.push(`<h3>Encontré ${prods.length}${prods.length === 6 ? " o más" : ""}</h3>` + prods.map(p => (cli && !p.disp) ? `<div class="prod" role="button" tabindex="0" data-ver="${esc(p.n)}|${esc(p.p)}"><b>${esc(p.n)} · ${esc(p.p)}<span class="chip no">AGOTADO</span></b><span class="sub">Agotado · toca para que te avisemos cuando llegue.</span></div>` : `<div class="prod" role="button" tabindex="0" data-ver="${esc(p.n)}|${esc(p.p)}"><b>${esc(p.n)} · ${esc(p.p)}<span class="chip ${p.disp ? "ok" : "no"}">${p.disp ? "DISPONIBLE" : "AGOTADO"}</span></b><span class="pr">${cop(p.v)}</span><span class="sub">Addi ${p.v >= TOPE_CUOTAS ? "no aplica" : cop(MET.addi.calc(p.v))} · Sistecrédito ${p.v >= TOPE_CUOTAS ? "no aplica" : cop(MET.siste.calc(p.v))} · Tarjeta ${cop(MET.tarjeta.calc(p.v))}</span></div>`).join("")
      + `<p class="nota">Toca uno para ver todos sus precios${cli ? " y pedirlo" : ""}.</p>`);
  }

  if (!prods.length && !r.tema && !r.mk && r.tokens.length && (r.ciudad || r.metodo || r.envio))
    partes.push(`<p>No encontré “${esc(r.tokens.join(" "))}”${r.plat ? " para " + esc(r.plat.toUpperCase()) : ""} en el catálogo.</p>`);

  // Envío
  let env = null;
  if (r.ciudad) {
    env = envioTexto(r.ciudad.m, grande, cli);
    partes.push(`<h3>Envío</h3>${env.html}${r.ciudad.varios ? `<p class="nota">Hay varios municipios con ese nombre; tomé ${esc(T.envEtiqueta(r.ciudad.m))}. Escribe el departamento si es otro.</p>` : ""}`);
  } else if (r.envio && !r.tema && !prods.length) {
    partes.push(cli ? `<h3>Sí, enviamos a todo el país 🚚</h3><p>Bogotá, Chía y Soacha: domicilio de ${cop(T.ENVIO_LOCAL_VALOR)}, el mismo día si compras antes de las 2:00 p. m.</p><p>Resto de Colombia: por Interrapidísimo, en 1 a 3 días hábiles. Ciudades principales desde $18.000.</p><p class="nota">Escríbeme tu ciudad o municipio (por ejemplo <i>envío a Pasto</i>) y te digo el valor exacto.</p>`
      : `<h3>Envío</h3><p>Dime la ciudad o el municipio. Bogotá, Chía y Soacha: ${cop(T.ENVIO_LOCAL_VALOR)}. Ciudades principales: $18.000 por Interrapidísimo (Envía en pausa).</p>`);
  }

  // Total del pedido con envío y medio de pago
  const base = prods.length === 1 ? ((cli && !prods[0].disp) ? null : prods[0].v) : (r.monto && !r.mk ? r.monto : null);
  if (base && (r.metodo || (env && env.valor))) {
    const envio = env?.valor || 0, m = MET[r.metodo || "transf"];
    const tot = (m.credito && base >= TOPE_CUOTAS) ? null : m.calc(base + envio);
    partes.push(`<h3>Total ${m.id === "transf" ? "por transferencia" : "con " + esc(m.t.split(" · ")[0])}</h3><table>${fila(prods.length === 1 ? "Producto" : "Valor", cop(base))}${envio ? fila("Envío", cop(envio)) : ""}${tot != null && tot !== base + envio ? fila("Recargo", cop(tot - base - envio)) : ""}${fila("<b>Total a cobrar</b>", tot == null ? "No aplica desde $1.000.000" : `<b>${cop(tot)}</b>`)}</table>`);
  } else if (r.monto && !prods.length && !r.mk && !r.ciudad) {
    partes.push(`<h3>${cop(r.monto)} con cada medio de pago</h3><table>${preciosPago(r.monto)}</table>`);
  }

  // Plataformas (Mercado Libre, Falabella, Éxito)
  const mkBase = r.mk ? (prods.length === 1 ? prods[0].v : r.monto) : null;
  if (r.mk && mkBase) {
    const pl = PLAT[r.mk], publicar = /publico|publicad|vend[oi]|precio de venta/.test(r.n);
    if (publicar && !prods.length) partes.push(`<h3>${pl.n}</h3><table>${fila("Publicado a", cop(mkBase))}${fila("<b>Te queda</b>", `<b>${cop(pl.neto(mkBase))}</b>`)}</table>`);
    else partes.push(`<h3>${pl.n}</h3><table>${fila(prods.length === 1 ? "Para recibir el precio de la tienda" : "Para recibir", cop(mkBase))}${fila("<b>Publica a</b>", `<b>${cop(pl.precio(mkBase))}</b>`)}</table><p class="nota">Fórmula de tu Excel. Para el desglose completo abre <a href="../calculadoras/">Calculadoras</a>.</p>`);
  } else if (r.mk) partes.push(`<p>¿Con qué valor? Ejemplo: “mercado libre 110000” (lo que quieres recibir) o “publico en falabella a 184990”.</p>`);

  if (!partes.length) {
    if (r.tokens.length) partes.push(`<p>No encontré “${esc(r.tokens.join(" "))}” en el catálogo${r.plat ? " para " + esc(r.plat.toUpperCase()) : ""}. Prueba con otra parte del nombre${cli ? `, o pregúntanos por <a href="${WA}" target="_blank" rel="noopener">WhatsApp</a>` : ""}.</p>`);
    else partes.push(`<p>Pregúntame por un juego, un precio, un envío o un medio de pago.</p>`);
  }
  return partes.join("");
}

export const disponibles = () => PROD.filter(p => p.disp).length;
export const desactualizado = () => Date.now() - cargado > 120000;
// Ficha de un producto elegido de una lista
function verProducto(n, p, opts = {}) {
  const x = PROD.find(y => y.n === n && y.p === p);
  return x ? ficha(x, opts.modo === "cliente") : "<p>Ese producto ya no está en el catálogo.</p>";
}
export { cargar, responder, verProducto };

// ── Para la compra guiada del catálogo ──
// Ciudad escrita por el cliente → etiqueta "Ciudad - Departamento" (o varias si el nombre se repite)
function ciudadCliente(texto) {
  const r = T.envBuscar(texto);
  if (r?.x) return { etiqueta: T.envEtiqueta(r.x) };
  if (r?.multi) return { multi: r.multi.slice(0, 6).map(m => T.envEtiqueta(m)) };
  const c = ciudadEn(norm(texto), texto);
  if (c && !c.varios) return { etiqueta: T.envEtiqueta(c.m) };
  if (c) return { multi: T.ENVIO_MUNI.filter(x => x.k === c.m.k).slice(0, 6).map(m => T.envEtiqueta(m)) };
  return null;
}
// Envío del pedido a esa ciudad (consolas, parlantes, iPads y Ring Fit fuera de Bogotá, Chía y Soacha: por confirmar)
function envioCliente(etiqueta, nombres) {
  const e = T.envioDeCiudad(etiqueta), grande = (nombres || []).some(n => /\b(consola|parlante|ipad|ring fit)\b/i.test(n));
  if (e.tipo === "local") return { valor: e.valor, texto: `Domicilio en ${e.ciudad}: ${cop(e.valor)} ${enCierre() ? "(despachos hasta el 30 de diciembre; retomamos el lunes 4 de enero)" : "(mismo día si compras antes de las 2:00 p. m.)"}` };
  if (e.tipo === "nacional" && !grande) { const o = (e.opciones || []).filter(x => x.v).sort((a, b) => a.v - b.v)[0]; return { valor: o.v, texto: `Envío a ${e.ciudad} por ${o.n}: ${cop(o.v)} (1 a 3 días hábiles)` }; }
  return { valor: 0, porConfirmar: true, texto: `Envío a ${e.ciudad}: te confirmamos el valor por WhatsApp` };
}
// Productos que coinciden con un texto (para la factura y las publicaciones)
function buscar(texto, max = 6) { return buscarProductos(leer(texto)).slice(0, max); }
const productos = () => PROD;
export { ciudadCliente, envioCliente, METODOS, TOPE_CUOTAS, cop as formatoPesos, esc as escapar, garantiaDe, buscar, productos, leer };
