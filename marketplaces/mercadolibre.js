// Sincronización de stock Excel → Mercado Libre (por ahora SOLO INFORME: no cambia nada en Mercado Libre).
// Lee stock.json (lo publica la macro del Excel) y las publicaciones de la cuenta a través del Worker de Cloudflare
// (el token de Mercado Libre vive en Firebase y solo el Worker lo usa).
// Enlace: por NOMBRE y CONSOLA (no por código de barras: cambia entre versiones).
// Secreto en GitHub: ML_WORKER_CLAVE = el mismo valor de CLAVE_AGENTE del Worker.
const fs = require("fs");
const path = require("path");

const RAIZ = path.join(__dirname, "..");
const WORKER = "https://skydropx-pipegames.pipe-games22.workers.dev/ml/api";
const CLAVE = process.env.ML_WORKER_CLAVE || "";

const leer = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(RAIZ, f), "utf8")); } catch { return d; } };
const actual = leer("stock.json", {});
const stock = actual.productos || {};
const mapa = leer("marketplaces/mapa-ml.json", {});   // { "MCO123": "LLAVE|PLAT" o "CERO" } enlaces confirmados a mano

async function ml(ruta, metodo = "GET", cuerpo) {
  for (let i = 0; i < 3; i++) {
    const r = await fetch(WORKER, { method: "POST", headers: { "Content-Type": "application/json", "X-Clave": CLAVE }, body: JSON.stringify({ metodo, ruta, cuerpo }) });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.ok) return j.datos;
    if (r.status === 401 || r.status === 403) throw new Error(`Worker ${r.status}: ${j.error || ""}`);
    if (i === 2) throw new Error(`Mercado Libre ${ruta}: ${j.status || r.status} ${JSON.stringify(j.datos || j.error || "").slice(0, 300)}`);
    await new Promise(s => setTimeout(s, 2000 * (i + 1)));
  }
}

// --- nombres ---
const norm = t => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().replace(/&/g, " AND ").replace(/[^A-Z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
function platDe(t) {
  const n = " " + norm(t) + " ";
  if (/ (SWITCH 2|SW2|NS2|NINTENDO SWITCH 2) /.test(n)) return "SWITCH2";
  if (/ (SWITCH|NINTENDO SWITCH|NSW) /.test(n)) return "SWITCH";
  if (/ (PS5|PLAYSTATION 5|PLAY STATION 5|PLAY 5) /.test(n)) return "PS5";
  if (/ (PS4|PLAYSTATION 4|PLAY STATION 4|PLAY 4) /.test(n)) return "PS4";
  return "";
}
// palabras de relleno de los títulos de Mercado Libre (no cambian el producto)
const RELLENO = new Set(("JUEGO JUEGOS VIDEOJUEGO VIDEO GAME FISICO FISICA FORMATO NUEVO NUEVA SELLADO SELLADA ORIGINAL ORIGINALES PARA DE DEL EL LA LOS " +
  "PLAYSTATION PLAY STATION PS4 PS5 NINTENDO SWITCH NSW NS2 SW2 CONSOLA STANDARD ESTANDAR EDICION EDITION ESPANOL LATAM COLOMBIA DISCO CD " +
  "ENVIO GRATIS ENTREGA INMEDIATA STOCK DISPONIBLE OFERTA PROMO Y CON EN SONY UBISOFT VERSION FISICOS EA BANDAI NAMCO SEGA CAPCOM SQUARE ENIX WARNER BROS").split(" "));
const quitarPlat = t => (" " + norm(t) + " ").replace(/ (NINTENDO SWITCH 2|SWITCH 2|PLAYSTATION 5|PLAYSTATION 4|PLAY STATION 5|PLAY STATION 4) /g, " ")
  .replace(/ THE LEGEND OF ZELDA /g, " ZELDA ").replace(/ STANDARD EDITION | EDICION ESTANDAR /g, " ").trim();
const significativas = t => quitarPlat(t).split(" ").filter(w => w && !RELLENO.has(w));
const nombres = {};   // llave → nombre legible (del LISTADO)
for (const x of actual.listado || []) nombres[x[0]] = x[1];
const claves = Object.keys(stock);

function enlazar(titulo, platVar) {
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
  // sobran palabras en el título: puede ser otra versión (p. ej. "Elden Ring Nightreign" vs "Elden Ring") → hay que confirmarlo
  return { k: null, sugerido: mejor.k, porque: `sobra en el título: «${mejor.sobra.slice(0, 40)}»` };
}

(async () => {
  if (!CLAVE) throw new Error("Falta el secreto ML_WORKER_CLAVE en GitHub (el valor de CLAVE_AGENTE del Worker)");
  const yo = await ml("/users/me");
  const uid = yo.id;
  // todas las publicaciones (activas, pausadas y cerradas recientes) con scroll
  const ids = [];
  let scroll = "";
  for (let i = 0; i < 100; i++) {
    const d = await ml(`/users/${uid}/items/search?search_type=scan&limit=100` + (scroll ? `&scroll_id=${encodeURIComponent(scroll)}` : ""));
    const r = d.results || [];
    ids.push(...r);
    scroll = d.scroll_id;
    if (!r.length || !scroll) break;
  }
  const items = [];
  // de a una publicación (Mercado Libre ya no permite la consulta múltiple /items?ids= a esta aplicación), 6 a la vez
  console.log(`Publicaciones encontradas: ${ids.length}`);
  for (let i = 0; i < ids.length; i += 6) {
    const lote = await Promise.all(ids.slice(i, i + 6).map(id => ml(`/items/${id}`).catch(e => { console.log(id + ": " + e.message); return null; })));
    for (const x of lote) if (x && x.id) items.push(x);
  }
  // ventas de Mercado Libre de los últimos 7 días (para avisar de ventas que quizá no están anotadas)
  const vendidos = {};
  try {
    const desde = new Date(Date.now() - 7 * 864e5).toISOString().replace("Z", "-00:00");
    for (let off = 0; off < 1000; off += 50) {
      const d = await ml(`/orders/search?seller=${uid}&order.date_created.from=${encodeURIComponent(desde)}&sort=date_desc&limit=50&offset=${off}`);
      for (const o of d.results || []) {
        if (o.status === "cancelled") continue;
        for (const it of o.order_items || []) { const id = it.item && it.item.id; if (id) vendidos[id] = (vendidos[id] || 0) + (it.quantity || 1); }
      }
      if (!d.results || d.results.length < 50) break;
    }
  } catch (e) { console.log("No se pudieron leer los pedidos: " + e.message); }

  let ejemploAtr = false;
  // filas: una por publicación (o por variante con consola propia)
  const filas = [];
  for (const it of items) {
    const atr = (it.attributes || []).filter(a => /PLATFORM|CONSOLE/.test(a.id || "")).map(a => a.value_name || "").join(" ");
    if (!ejemploAtr && atr) { ejemploAtr = true; console.log("ATRIBUTOS_EJEMPLO " + JSON.stringify((it.attributes || []).map(a => [a.id, a.value_name]).slice(0, 40))); }
    const platAtr = platDe(atr);
    const base = { id: it.id, titulo: it.title, estado: it.status + (it.sub_status && it.sub_status.length ? " (" + it.sub_status.join(",") + ")" : ""), precio: it.price, vendidos7: vendidos[it.id] || 0, link: it.permalink };
    const vars = it.variations || [];
    if (vars.length > 1) {
      for (const v of vars) {
        const desc = (v.attribute_combinations || []).map(a => a.value_name).join(" / ");
        filas.push({ ...base, var: v.id, titulo: it.title + " — " + desc, stock: v.available_quantity, ...(mapa[it.id + "/" + v.id] ? { k: mapa[it.id + "/" + v.id], como: "mapa" } : enlazar(it.title + " " + desc, platDe(desc))) });
      }
    } else if (mapa[it.id] === "NO") {
      filas.push({ ...base, stock: it.available_quantity, k: null, porque: "confirmado: no es un producto del Excel" });
    } else {
      filas.push({ ...base, stock: it.available_quantity, ...(mapa[it.id] ? { k: mapa[it.id], como: "mapa" } : enlazar(it.title, platDe(it.title) || platAtr)) });
    }
  }
  const objetivo = k => k === "CERO" ? 0 : (stock[k] === undefined ? null : Math.max(0, Number(stock[k]) || 0));
  const pausadaMano = f => /paused/.test(f.estado) && !/out_of_stock/.test(f.estado);
  const enl = filas.filter(f => f.k), dud = filas.filter(f => !f.k && f.sugerido), sin = filas.filter(f => !f.k && !f.sugerido);
  const dif = enl.filter(f => objetivo(f.k) !== null && objetivo(f.k) !== f.stock && !/closed/.test(f.estado));

  const t = s => String(s ?? "").replace(/\|/g, "/");
  let md = `# Mercado Libre · INFORME DE PRUEBA (no se cambió nada)\n\nCuenta **${t(yo.nickname)}** · publicaciones: **${items.length}** (filas con variantes: ${filas.length}) · enlazadas: **${enl.length}** · por confirmar: **${dud.length}** · sin enlace: **${sin.length}**\n\n`;
  md += `## Stock distinto al Excel (${dif.length})\nNo se cambió nada. "Pausada a mano" = no se tocaría (p. ej. las que pausaste por los reclamos).\n\n| Publicación | Título | Estado | Stock ML | Stock Excel | Ventas ML 7 días | Excel |\n|---|---|---|---|---|---|---|\n`;
  md += dif.map(f => `| ${f.id} | ${t(f.titulo)} | ${t(f.estado)}${pausadaMano(f) ? " · **pausada a mano**" : ""} | ${f.stock} | **${objetivo(f.k)}** | ${f.vendidos7 || ""} | ${t(f.k)} |`).join("\n") + "\n\n";
  md += `## Por confirmar (${dud.length}) — el nombre se parece pero sobran palabras\nSe confirman en marketplaces/mapa-ml.json.\n\n| Publicación | Título | Stock ML | Sugerencia del Excel | Motivo |\n|---|---|---|---|---|\n`;
  md += dud.map(f => `| ${f.id}${f.var ? "/" + f.var : ""} | ${t(f.titulo)} | ${f.stock} | ${t(f.sugerido)} (stock ${objetivo(f.sugerido)}) | ${t(f.porque)} |`).join("\n") + "\n\n";
  md += `## Sin enlace (${sin.length}) — no se tocarían\n\n| Publicación | Título | Estado | Stock ML | Motivo |\n|---|---|---|---|---|\n`;
  md += sin.map(f => `| ${f.id}${f.var ? "/" + f.var : ""} | ${t(f.titulo)} | ${t(f.estado)} | ${f.stock} | ${t(f.porque)} |`).join("\n") + "\n\n";
  const porK = {};
  for (const f of enl) if (!/closed/.test(f.estado)) (porK[f.k] = porK[f.k] || []).push(f);
  const dobles = Object.entries(porK).filter(([, v]) => v.length > 1);
  if (dobles.length) md += `## ⚠️ Un producto del Excel en varias publicaciones (${dobles.length})\n\n` + dobles.map(([k, v]) => `- ${t(k)} (stock ${objetivo(k)}): ` + v.map(f => `${f.id} «${t(f.titulo)}» (${t(f.estado)}, ${f.stock})`).join(" · ")).join("\n") + "\n\n";
  md += `## Iguales (${enl.length - dif.length})\n\n` + enl.filter(f => !dif.includes(f)).map(f => `- ${t(f.titulo)}: ${f.stock}`).join("\n") + "\n";

  fs.mkdirSync(path.join(RAIZ, "marketplaces", "informes"), { recursive: true });
  fs.writeFileSync(path.join(RAIZ, "marketplaces", "informes", "mercadolibre.md"), md);
  fs.writeFileSync(path.join(RAIZ, "marketplaces", "informes", "mercadolibre-filas.json"), JSON.stringify(filas.map(f => [f.id, f.var || "", f.titulo, f.estado, f.stock, f.k || "", f.sugerido || "", f.porque || "", f.vendidos7]), null, 0));
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  console.log(md);
})().catch(e => { console.error("ERROR:", e.message); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, "# Mercado Libre · ERROR\n\n" + e.message + "\n"); process.exit(1); });
