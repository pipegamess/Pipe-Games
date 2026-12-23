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
let logoP = null;
const cargarLogo = () => logoP ||= new Promise(ok => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = new URL("../portadas/sitio/logo.webp", import.meta.url).href; });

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
  const [logo] = await Promise.all([cargarLogo(), cargarFuentes()]);
  if (turno !== canvas._turno) return;
  canvas.width = 1080; canvas.height = 1440;
  const c = canvas.getContext("2d"), CL = "#e8e8f0";
  c.fillStyle = "#0a0a0f"; c.fillRect(0, 0, 1080, 1440);
  const txt = (t, x, y, fuente, color, alin = "left", esp = "0px") => { c.font = fuente; c.fillStyle = color; c.textAlign = alin; if ("letterSpacing" in c) c.letterSpacing = esp; c.fillText(t, x, y); if ("letterSpacing" in c) c.letterSpacing = "0px"; };
  // Encabezado
  if (logo) { c.save(); c.beginPath(); c.arc(118, 110, 54, 0, 7); c.clip(); c.drawImage(logo, 64, 56, 108, 108); c.restore(); }
  txt("PIPE GAMES", 196, 127, "700 52px Rajdhani", CL, "left", "3px");
  txt("Bono de Regalo", 1016, 123, "600 40px Rajdhani", CL, "right");
  // Control con el cable en forma de lazo
  c.save(); c.translate(0, 100); c.lineCap = c.lineJoin = "round"; c.strokeStyle = CL;
  const traza = (p, g, f) => { const q = new Path2D(p); if (f) { c.fillStyle = f; c.fill(q); } if (g) { c.lineWidth = g; c.stroke(q); } };
  traza("M-20 402H1100", 14);
  c.translate(540, 402); c.scale(.88, .88); c.translate(-540, -402);
  traza("M540 290C480 150 330 20 205 66 90 112 180 292 540 290", 16);
  traza("M540 290C600 150 750 20 875 66 990 112 900 292 540 290", 16);
  traza("M400 282H680C764 282 796 336 812 420 830 506 838 584 784 604 730 620 700 552 664 506H416C380 552 350 620 296 604 242 584 250 506 268 420 284 336 316 282 400 282Z", 10, "#1a1a26");
  traza("M514 262h52a10 10 0 0 1 10 10v20a10 10 0 0 1-10 10h-52a10 10 0 0 1-10-10v-20a10 10 0 0 1 10-10Z", 0, CL);
  traza("M356 354h32v28h28v32h-28v28h-32v-28h-28v-32h28Z", 0, CL);
  traza("M512 362h56", 10);
  const circ = (x, y, r, f, g) => { c.beginPath(); c.arc(x, y, r, 0, 7); c.fillStyle = f; c.fill(); if (g) { c.lineWidth = g; c.stroke(); } };
  circ(462, 452, 36, "#0a0a0f", 8); circ(618, 452, 36, "#0a0a0f", 8);
  circ(708, 354, 17, CL); circ(708, 442, 17, "#3a7bd5"); circ(664, 398, 17, "#00c896"); circ(752, 398, 17, "#e84040");
  c.restore();
  // Valor y mensaje
  c.font = "500 38px Barlow";
  const men = d.mensaje ? lineas(c, d.mensaje, 952).slice(0, 2) : [], sube = men.length > 1 ? 49 : 0;
  let tam = 196; c.font = `700 ${tam}px Rajdhani`; while (c.measureText(d.valor).width > 952) c.font = `700 ${tam -= 4}px Rajdhani`;
  txt(d.valor, 62, 931 - sube, `700 ${tam}px Rajdhani`, "#ffffff", "left", "-4px");
  men.forEach((l, i) => txt(l, 64, 1010 - sube + i * 49, "500 38px Barlow", "#c9c9da"));
  // Para / De
  [["Para", d.para, 64], ["De", d.de, 556]].forEach(([k, v, x]) => {
    if (!v) return;
    txt(k, x, 1082, "500 30px Barlow", "#a5a5bf");
    c.font = "700 50px Rajdhani"; txt(recorta(c, v, 460), x, 1134, "700 50px Rajdhani", CL);
  });
  // Código y vencimiento
  c.beginPath(); c.fillStyle = CL; if (c.roundRect) c.roundRect(64, 1174, 952, 138, 20); else c.rect(64, 1174, 952, 138); c.fill();
  txt("Código", 96, 1224, "500 28px Barlow", "#45455c"); txt(d.codigo, 96, 1279, "700 54px Rajdhani", "#0a0a0f", "left", "1.6px");
  txt("Válido hasta", 984, 1224, "500 28px Barlow", "#45455c", "right"); txt(d.vence, 984, 1276, "700 44px Rajdhani", "#0a0a0f", "right");
  txt("pipegames.com.co", 64, 1374, "500 32px Barlow", "#c9c9da"); txt("WhatsApp 311 883 6995", 1016, 1374, "500 32px Barlow", "#c9c9da", "right");
}
