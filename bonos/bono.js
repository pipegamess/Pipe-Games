// Bono de Regalo: reglas y dibujo de la imagen. Lo usan la página de clientes (bonos/) y el panel (bonos/panel/).
export const MINIMO = 50000, MAXIMO = 1000000, MESES = 3, MAX_MENSAJE = 90, MAX_NOMBRE = 18;
export const pesos = n => "$" + String(Math.round(n || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
export const aNumero = t => Number(String(t ?? "").replace(/\D/g, "").slice(0, 7)) || 0;
const MES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
const BOG = 5 * 3600000;   // Bogotá: UTC-5 todo el año

// Último instante válido: el mismo día, 3 meses después, a las 11:59 p. m. de Bogotá
export function vencimiento(desde = Date.now()) {
  const d = new Date(desde - BOG), a = d.getUTCFullYear(), m = d.getUTCMonth() + MESES;
  const ultimo = new Date(Date.UTC(a, m + 1, 0)).getUTCDate();
  return Date.UTC(a, m, Math.min(d.getUTCDate(), ultimo), 23, 59, 59) + BOG;
}
export function fechaCorta(t) { const d = new Date(t - BOG); return `${d.getUTCDate()} ${MES[d.getUTCMonth()]} ${d.getUTCFullYear()}`; }

/* Buscar por siglas: "GTA", "GTA V" o "GTA 6" encuentran Grand Theft Auto (también si el nombre dice "Grand Thef") */
export function pgSiglas(nombre) {
  const m = /GRAND THEFT? AUTO:?\s*(.*)$/i.exec(nombre || ""); if (!m) return "";
  const num = { III: 3, IV: 4, V: 5, VI: 6 }[(m[1].match(/^[IV]+\b/i) || [""])[0].toUpperCase()];
  return ` grand theft auto ${m[1]} gta ${m[1]}${num ? " gta " + num : ""}`;
}

// El Bono Navideño (con un juego escogido) solo se ofrece del 15 de noviembre al 6 de enero
export function esNavidad(t = Date.now()) { const d = new Date(t - BOG), m = d.getUTCMonth() + 1, dia = d.getUTCDate(); return m === 12 || (m === 11 && dia >= 15) || (m === 1 && dia <= 6); }

// Juegos que se pueden escoger aunque sigan EN IMPORTACION en el Excel (salen con el aviso "En camino").
// Al llegar, el aviso se quita solo; si se agotan, dejan de salir. Formato: "NOMBRE DEL CATÁLOGO|CONSOLA"
const EN_CAMINO = ["GRAND THEF AUTO VI (CÓDIGO EN CAJA) LATAM|PS5"];

// Juegos disponibles hoy (catálogo + stock.json, misma regla del catálogo). Sin accesorios ni consolas.
export async function cargarJuegos() {
  const { PRODUCTOS } = await import(`../mensajeria/productos-catalogo.js?t=${Date.now()}`);
  let prod = {};
  try { const r = await fetch(new URL("../stock.json?_=" + Date.now(), import.meta.url), { cache: "no-store" }); if (r.ok) prod = (await r.json()).productos || {}; } catch {}
  const usar = Object.keys(prod).length >= 50;
  const cantidades = p => [].concat(p.k || []).map(k => prod[k]).filter(x => x !== undefined);
  const enCamino = p => usar && EN_CAMINO.includes(p.n + "|" + p.p) && !cantidades(p).some(x => x > 0) && cantidades(p).some(x => x < 0);
  return PRODUCTOS.filter(p => {
    if (p.l === "acc" || p.v > MAXIMO || /^consola\b/i.test(p.n)) return false;
    if (enCamino(p)) return true;
    if (!usar || !p.k) return p.a;
    const v = cantidades(p);
    return v.length ? v.some(x => x > 0) : (p.e ? false : p.a);
  }).map(p => ({ n: p.n.replace(/\bTHEF\b/, "THEFT"), p: p.p, v: p.v, img: p.i || "", ...(enCamino(p) ? { camino: true } : {}) })).sort((a, b) => a.n.localeCompare(b.n, "es"));
}

export async function cargarFuentes() {
  try { await Promise.all(["700 100px Rajdhani", "600 40px Rajdhani", "500 38px Barlow", "600 33px Barlow"].map(f => document.fonts.load(f, "Bono $1ñ"))); } catch {}
}
const imagenes = {};
const cargarImagen = ruta => imagenes[ruta] ||= new Promise(ok => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => { delete imagenes[ruta]; ok(null); }; i.src = new URL(ruta, import.meta.url).href; });

function lineas(c, texto, ancho) {
  const l = [""];
  for (const palabra of String(texto).trim().split(/\s+/)) {
    let resto = palabra;
    while (true) {
      const i = l.length - 1, prueba = l[i] ? l[i] + " " + resto : resto;
      if (c.measureText(prueba).width <= ancho) { l[i] = prueba; break; }
      if (l[i]) { l.push(""); continue; }
      let n = resto.length; while (n > 1 && c.measureText(resto.slice(0, n)).width > ancho) n--;
      l[i] = resto.slice(0, n); resto = resto.slice(n); if (!resto) break; l.push("");
    }
  }
  return l;
}
function recorta(c, t, ancho) { t = String(t); if (c.measureText(t).width <= ancho) return t; while (t && c.measureText(t + "…").width > ancho) t = t.slice(0, -1); return t + "…"; }

// ── Bono Navideño: noche verde con pinos y nieve en píxeles, y luces que son los botones de un control ──
const VERDE = "#0a2118", ROJO = "#7f0f1a", NIEVE = "#e8e8f0";
function escenaNavidad(c) {
  c.fillStyle = VERDE; c.fillRect(0, 0, 1080, 900);
  c.fillStyle = "#8fb3a1"; [[40, 330], [150, 262], [610, 262], [760, 290], [905, 268], [1040, 330], [1044, 560], [22, 520], [26, 420], [1048, 450]].forEach(([x, y], i) => c.fillRect(x, y, i % 3 ? 8 : 12, i % 3 ? 8 : 12));
  const pino = (cx, base, u, color) => {
    const filas = [1, 3, 5, 3, 5, 7, 5, 7, 9, 11]; let y = base - (filas.length + 1) * u;
    filas.forEach((n, i) => { c.fillStyle = color; c.fillRect(cx - n * u / 2, y, n * u, u + 1); if (i === 0 || i === 3 || i === 6) { c.fillStyle = "#24573f"; c.fillRect(cx - Math.min(n, 3) * u / 2, y, Math.min(n, 3) * u, u / 2); } y += u; });
    c.fillStyle = "#06140e"; c.fillRect(cx - u, y, 2 * u, u + 2);
  };
  pino(560, 890, 26, "#103222"); pino(960, 890, 34, "#123a28"); pino(760, 890, 20, "#164530"); pino(30, 890, 30, "#123a28");
  // Cable de luces
  const P = [[-20, 196], [340, 196], [700, 196], [1100, 196]], COL = ["#e84040", "#00c896", "#e8e8f0", "#3a7bd5"]; let k = 0;
  c.strokeStyle = "#050d09"; c.lineWidth = 7; c.beginPath(); c.moveTo(...P[0]);
  for (let i = 1; i < P.length; i++) c.quadraticCurveTo((P[i - 1][0] + P[i][0]) / 2, 282, ...P[i]); c.stroke();
  for (let i = 1; i < P.length; i++) for (const t of [.14, .38, .62, .86]) {
    const [x0, y0] = P[i - 1], [x1] = P[i], x = (1 - t) ** 2 * x0 + 2 * t * (1 - t) * (x0 + x1) / 2 + t * t * x1, y = ((1 - t) ** 2 + t * t) * y0 + 2 * t * (1 - t) * 282 + 20;
    c.beginPath(); c.arc(x, y, 18, 0, 7); c.fillStyle = "#08080b"; c.fill(); c.lineWidth = 6; c.strokeStyle = COL[k++ % 4]; c.stroke();
  }
  // Nieve y zona roja
  c.fillStyle = ROJO; c.fillRect(0, 900, 1080, 540);
  c.fillStyle = NIEVE; c.fillRect(0, 878, 1080, 26);
  [[0, 5], [9, 4], [17, 6], [29, 5], [38, 4], [47, 7]].forEach(([x, n]) => c.fillRect(x * 20, 866, n * 20, 14));
  [[3, 3], [12, 2], [21, 5], [33, 3], [44, 4]].forEach(([x, n]) => c.fillRect(x * 20, 902, n * 20, 14));
}
function juegoNavidad(c, txt, j, foto) {
  // Carátula apoyada en la nieve
  let w = 400, h = 540;
  if (foto) { const e = Math.min(430 / foto.naturalWidth, 560 / foto.naturalHeight); w = Math.round(foto.naturalWidth * e); h = Math.round(foto.naturalHeight * e); }
  const x = 64, y = 884 - h;
  c.fillStyle = "#050d09"; c.fillRect(x + 14, y + 14, w, h - 14);
  c.fillStyle = "#ffffff"; c.fillRect(x - 5, y - 5, w + 10, h + 10);
  if (foto) c.drawImage(foto, x, y, w, h);
  else { c.fillStyle = "#12121a"; c.fillRect(x, y, w, h); c.textBaseline = "middle"; txt("PIPE GAMES", x + w / 2, y + h / 2, "700 54px Rajdhani", "#ffffff", "center"); c.textBaseline = "alphabetic"; }
  // Título: el tamaño más grande que quepa sin partir palabras
  const tx = x + w + 48, ancho = 1016 - tx; let t = 92, l;
  do { t -= 2; c.font = `700 ${t}px Rajdhani`; l = lineas(c, j.n, ancho); } while (t > 38 && (l.length * t * .94 > 380 || String(j.n).split(/\s+/).some(p => c.measureText(p).width > ancho)));
  const alto = 66 + l.length * t * .94 + 74; let ty = 318 + Math.max(0, (540 - alto) / 2);
  txt("Este juego es tuyo", tx, ty + 36, "600 40px Rajdhani", "#d5e6dd"); ty += 66;
  l.forEach((s, i) => txt(s, tx, ty + t * .74 + i * t * .94, `700 ${t}px Rajdhani`, "#ffffff"));
  ty += l.length * t * .94 + 14; c.font = "700 38px Rajdhani"; const pw = c.measureText(j.p).width + 40;
  c.fillStyle = "#ffffff"; c.fillRect(tx, ty, pw, 54); txt(j.p, tx + 20, ty + 40, "700 38px Rajdhani", "#08080b");
}

// Los juegos "Código en Caja" son físicos, pero traen un código de descarga adentro en vez del disco o cartucho
export const enCaja = n => /c[oó]digo en caja/i.test(String(n || ""));

// Dibuja el bono (1080 × 1440) en un <canvas>
export async function dibujarBono(canvas, d) {
  const turno = canvas._turno = (canvas._turno || 0) + 1;
  const nav = !!d.juego;
  const [logo, fondo] = await Promise.all([cargarImagen("../portadas/sitio/logo.webp"), nav ? (d.juego.img ? cargarImagen("../" + d.juego.img) : null) : cargarImagen("fondo.webp"), cargarFuentes()]);
  if (turno !== canvas._turno) return;
  canvas.width = 1080; canvas.height = 1440;
  const c = canvas.getContext("2d");
  c.fillStyle = "#08080b"; c.fillRect(0, 0, 1080, 1440);
  if (nav) escenaNavidad(c); else if (fondo) c.drawImage(fondo, 0, 0, 1080, 1440);
  const txt = (t, x, y, fuente, color, alin = "left", esp = "0px") => { c.font = fuente; c.fillStyle = color; c.textAlign = alin; if ("letterSpacing" in c) c.letterSpacing = esp; c.fillText(t, x, y); if ("letterSpacing" in c) c.letterSpacing = "0px"; };
  // Encabezado
  if (logo) { c.save(); c.beginPath(); c.arc(116, 104, 52, 0, 7); c.clip(); c.drawImage(logo, 64, 52, 104, 104); c.restore(); }
  txt("PIPE GAMES", 190, 120, "700 52px Rajdhani", "#ffffff", "left", "3px");
  txt(nav ? "Bono Navideño" : "Bono de Regalo", 1016, 116, "700 38px Rajdhani", "#ffffff", "right");
  // Valor y mensaje
  c.font = "500 38px Barlow";
  const men = d.mensaje ? lineas(c, d.mensaje, 952).slice(0, 2) : [], sube = men.length > 1 ? 49 : 0;
  if (nav) juegoNavidad(c, txt, d.juego, fondo);
  else {
  let tam = 216; c.font = `700 ${tam}px Rajdhani`; while (c.measureText(d.valor).width > 952) c.font = `700 ${tam -= 4}px Rajdhani`;
  txt(d.valor, 62, 934 - sube, `700 ${tam}px Rajdhani`, "#ffffff", "left", "-5px");
  }
  men.forEach((l, i) => txt(l, 64, (nav ? 1010 - sube / 2 : 1016 - sube) + i * 49, "500 38px Barlow", nav ? "#ffffff" : "#d0d0dc"));
  // Para / De
  c.save(); c.translate(0, -18);
  [["Para", d.para, 64], ["De", d.de, 556]].forEach(([k, v, x]) => {
    if (!v) return;
    txt(k, x, 1092, "500 28px Barlow", nav ? "#f3c6c9" : "#a5a5b8");
    c.font = "700 48px Rajdhani"; txt(recorta(c, v, 460), x, 1139, "700 48px Rajdhani", "#ffffff");
  });
  // Placa del código y vencimiento
  c.beginPath(); c.fillStyle = "#e8e8f0"; [[64, 1179], [986, 1179], [1016, 1209], [1016, 1318], [94, 1318], [64, 1288]].forEach(p => c.lineTo(...p)); c.fill();
  txt("Código", 98, 1231, "500 28px Barlow", "#45455c"); txt(d.codigo, 98, 1284, "700 54px Rajdhani", "#08080b");
  txt("Válido hasta", 982, 1231, "500 28px Barlow", "#45455c", "right"); txt(d.vence, 982, 1281, "700 44px Rajdhani", "#08080b", "right");
  c.restore();
  txt("pipegames.com.co", 64, 1341, "500 29px Barlow", nav ? "#ffffff" : "#c4c4d0"); txt("WhatsApp 311 883 6995", 1016, 1341, "500 29px Barlow", nav ? "#ffffff" : "#c4c4d0", "right");
  txt(!nav ? "Para juegos y productos físicos, no digitales." : enCaja(d.juego.n) ? "Se entrega en su caja física, con el código adentro." : "Es para recibir el juego físico, no digital.", 540, 1386, "600 33px Barlow", "#ffffff", "center");
  txt("Se redime solo con Pipe Games. No sirve en PlayStation Store.", 540, 1420, "500 28px Barlow", nav ? "#ffffff" : "#d0d0dc", "center");
}
