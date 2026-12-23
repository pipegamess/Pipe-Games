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

export async function cargarFuentes() {
  try { await Promise.all(["700 100px Rajdhani", "600 40px Rajdhani", "500 38px Barlow"].map(f => document.fonts.load(f, "Bono $1ñ"))); } catch {}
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

// Dibuja el bono (1080 × 1440) en un <canvas>
export async function dibujarBono(canvas, d) {
  const turno = canvas._turno = (canvas._turno || 0) + 1;
  const [logo, fondo] = await Promise.all([cargarImagen("../portadas/sitio/logo.webp"), cargarImagen("fondo.webp"), cargarFuentes()]);
  if (turno !== canvas._turno) return;
  canvas.width = 1080; canvas.height = 1440;
  const c = canvas.getContext("2d");
  c.fillStyle = "#08080b"; c.fillRect(0, 0, 1080, 1440);
  if (fondo) c.drawImage(fondo, 0, 0, 1080, 1440);
  const txt = (t, x, y, fuente, color, alin = "left", esp = "0px") => { c.font = fuente; c.fillStyle = color; c.textAlign = alin; if ("letterSpacing" in c) c.letterSpacing = esp; c.fillText(t, x, y); if ("letterSpacing" in c) c.letterSpacing = "0px"; };
  // Encabezado
  if (logo) { c.save(); c.beginPath(); c.arc(116, 104, 52, 0, 7); c.clip(); c.drawImage(logo, 64, 52, 104, 104); c.restore(); }
  txt("PIPE GAMES", 190, 120, "700 52px Rajdhani", "#ffffff", "left", "3px");
  txt("Bono de Regalo", 1016, 116, "700 38px Rajdhani", "#ffffff", "right");
  // Valor y mensaje
  c.font = "500 38px Barlow";
  const men = d.mensaje ? lineas(c, d.mensaje, 952).slice(0, 2) : [], sube = men.length > 1 ? 49 : 0;
  let tam = 216; c.font = `700 ${tam}px Rajdhani`; while (c.measureText(d.valor).width > 952) c.font = `700 ${tam -= 4}px Rajdhani`;
  txt(d.valor, 62, 934 - sube, `700 ${tam}px Rajdhani`, "#ffffff", "left", "-5px");
  men.forEach((l, i) => txt(l, 64, 1027 - sube + i * 49, "500 38px Barlow", "#d0d0dc"));
  // Para / De
  [["Para", d.para, 64], ["De", d.de, 556]].forEach(([k, v, x]) => {
    if (!v) return;
    txt(k, x, 1092, "500 28px Barlow", "#a5a5b8");
    c.font = "700 48px Rajdhani"; txt(recorta(c, v, 460), x, 1139, "700 48px Rajdhani", "#ffffff");
  });
  // Placa del código y vencimiento
  c.beginPath(); c.fillStyle = "#e8e8f0"; [[64, 1179], [986, 1179], [1016, 1209], [1016, 1318], [94, 1318], [64, 1288]].forEach(p => c.lineTo(...p)); c.fill();
  txt("Código", 98, 1231, "500 28px Barlow", "#45455c"); txt(d.codigo, 98, 1284, "700 54px Rajdhani", "#08080b");
  txt("Válido hasta", 982, 1231, "500 28px Barlow", "#45455c", "right"); txt(d.vence, 982, 1281, "700 44px Rajdhani", "#08080b", "right");
  txt("pipegames.com.co", 64, 1378, "500 31px Barlow", "#c4c4d0"); txt("WhatsApp 311 883 6995", 1016, 1378, "500 31px Barlow", "#c4c4d0", "right");
}
