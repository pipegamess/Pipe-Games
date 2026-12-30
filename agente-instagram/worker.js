// Agente de Instagram de Pipe Games (Cloudflare Worker).
// Recibe los mensajes directos de @pipe_games_ (webhook de Meta), consulta el catálogo con el
// stock en vivo (catalogo-meta.csv) y responde con Claude siguiendo las reglas de la tienda.
//
// Hay dos formas de conectar Instagram:
//  A) Inicio de sesión unificado (apps nuevas de Meta): META_APP_ID + META_APP_SECRET + META_CONFIG_ID,
//     y luego abrir https://<tu-worker>/conectar?clave=<VERIFY_TOKEN>. El token se guarda solo y no vence.
//  B) Inicio de sesión de Instagram: IG_TOKEN + IG_APP_SECRET.
// Variables del Worker (Cloudflare → tu Worker → Settings → Variables and Secrets):
//   META_APP_ID        (Text)    Identificador de la app (App settings → Basic)
//   META_APP_SECRET    (Secret)  Clave secreta de la app (App settings → Basic)
//   META_CONFIG_ID     (Text)    Identificador de la configuración del inicio de sesión unificado
//   IG_TOKEN           (Secret)  (forma B) Token de acceso de Instagram
//   IG_APP_SECRET      (Secret)  (forma B) Instagram app secret
//   VERIFY_TOKEN       (Secret)  Una palabra que tú inventas; se repite al configurar el webhook en Meta
//   ANTHROPIC_API_KEY  (Secret)  Clave de la API de Claude (console.anthropic.com)
//   ANTHROPIC_MODEL    (Text, opcional) claude-sonnet-5-5
//   AGENTE_ACTIVO      (Text, opcional) "no" apaga las respuestas automáticas sin borrar nada
//   HORAS_PAUSA        (Text, opcional) horas que el agente se calla en un chat después de que respondes tú (por defecto 12)
// Enlace de almacenamiento (Settings → Bindings → KV namespace):
//   AGENTE             KV namespace para el historial de cada chat y las pausas
// Disparadores programados (Settings → Trigger Events → Cron):
//   * * * * *   revisa los chats nuevos cada minuto (por si Meta no envía los avisos)
//   0 9 * * 1   renueva el token cada lunes (solo forma B)

const GRAPH = "https://graph.instagram.com/v24.0";
const GRAPH_FB = "https://graph.facebook.com/v24.0";
const CATALOGO_CSV = "https://pipegames.com.co/catalogo-meta.csv";
const STOCK_JSON = "https://pipegames.com.co/stock.json";
const FICHAS_JSON = "https://pipegames.com.co/fichas.json";   // género y edad (ESRB/PEGI) de cada juego, para recomendar
const MAX_TURNOS = 16;          // mensajes que recuerda por chat
const MAX_DIARIOS = 40;         // respuestas máximas por cliente al día (control de gasto)

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);

    // Verificación del webhook (Meta llama una vez al configurarlo)
    if (req.method === "GET" && url.pathname === "/webhook") {
      const ok = url.searchParams.get("hub.mode") === "subscribe" && env.VERIFY_TOKEN &&
        url.searchParams.get("hub.verify_token") === env.VERIFY_TOKEN;
      return ok ? new Response(url.searchParams.get("hub.challenge") || "") : new Response("No autorizado", { status: 403 });
    }
    if (req.method === "GET" && url.pathname === "/salud") {
      const fb = env.AGENTE && await env.AGENTE.get("fb_token");
      return Response.json({
        ok: true, activo: env.AGENTE_ACTIVO !== "no",
        token: !!(fb || env.IG_TOKEN || (env.AGENTE && await env.AGENTE.get("token"))),
        cuenta: (env.AGENTE && await env.AGENTE.get("fb_cuenta_nombre")) || null,
        secreto: !!(env.META_APP_SECRET || env.IG_APP_SECRET), app: !!(env.META_APP_ID && env.META_CONFIG_ID),
        verify: !!env.VERIFY_TOKEN, claude: !!env.ANTHROPIC_API_KEY, kv: !!env.AGENTE,
        audios: !!env.AI, alertas: !!env.NTFY_TEMA, ultimoAdjunto: env.AGENTE ? JSON.parse(await env.AGENTE.get("ultimo_adjunto") || "null") : null, listaEspera: { clave: !!env.CLAVE_AGENTE, enlaceSkydropx: !!env.SKYDROPX, ultima: env.AGENTE ? JSON.parse(await env.AGENTE.get("ultima_espera") || "null") : null }
      });
    }
    if (req.method === "GET" && url.pathname === "/costos") {
      // Resumen de gastos del mes. Pide ?clave= (la misma CLAVE_AGENTE). &probar=1 envía una notificación de prueba.
      if (!env.CLAVE_AGENTE || url.searchParams.get("clave") !== env.CLAVE_AGENTE) return new Response("Agrega ?clave= con tu CLAVE_AGENTE", { status: 401 });
      if (url.searchParams.get("probar")) await notificar(env, "Prueba de alertas", "Si ves esto, las alertas de costos de Pipe Bot funcionan. 👍", "default");
      return Response.json(await resumenCostos(env), { headers: { "Content-Type": "application/json; charset=utf-8" } });
    }
    if (req.method === "GET" && url.pathname === "/catalogo") {
      // Muestra lo que el agente ve del catálogo en este momento. ?q=palabra filtra por nombre.
      const cat = await catalogo();
      if (!cat) return Response.json({ ok: false, error: "No se pudo leer catalogo-meta.csv" }, { status: 502 });
      const q = (url.searchParams.get("q") || "").toLowerCase().trim();
      const sep = t => t ? t.split("\n").filter(Boolean) : [];
      const fil = (a, sinId) => q ? a.filter(x => (sinId ? x.split(" | ").slice(1).join(" ") : x).toLowerCase().includes(q)) : a.slice(0, 15);
      const disp = sep(cat.lista), agot = sep(cat.agotados), otros = sep(cat.otros);
      return Response.json({
        ok: true, fuente: CATALOGO_CSV,
        totales: { disponibles: disp.length, agotados: agot.length, otros_inventario: otros.length },
        busqueda: q || "(sin filtro: primeros 15)",
        disponibles: fil(disp, true), agotados: fil(agot), otros_inventario: fil(otros)
      }, { headers: { "Content-Type": "application/json; charset=utf-8" } });
    }
    if (req.method === "GET" && url.pathname === "/conectar") return conectar(url, env);
    if (req.method === "GET" && url.pathname === "/diagnostico") return diagnostico(url, env);
    if (req.method === "GET" && url.pathname === "/prueba") {
      // Prueba directa de Claude (sin enviar nada a Instagram). Pide ?clave= (el VERIFY_TOKEN).
      if (!env.VERIFY_TOKEN || url.searchParams.get("clave") !== env.VERIFY_TOKEN) return new Response("Falta ?clave=", { status: 403 });
      const t0 = Date.now(), modelo = env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
      const cat = await catalogo();
      const r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": env.ANTHROPIC_API_KEY || "", "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: modelo, max_tokens: 200,
          system: (ins => ins.fijo + "\n\n" + ins.variable)(instrucciones(cat ? cat.lista : "", false, "", cat ? cat.otros : "")),
          messages: [{ role: "user", content: url.searchParams.get("q") || "hola, tienen mario kart world para switch 2?" }] })
      });
      const j = await r.json().catch(() => ({}));
      return Response.json({ modelo, http: r.status, ok: r.ok, segundos: (Date.now() - t0) / 1000, catalogo: cat ? cat.lista.split("\n").length + " productos" : "no cargó",
        respuesta: (j.content || []).map(c => c.text || "").join(""), error: j.error || null, uso: j.usage || null,
        pausado: env.AGENTE_ACTIVO === "no" ? "AGENTE_ACTIVO=no: el bot está apagado" : "no" }, { headers: { "Content-Type": "application/json; charset=utf-8" } });
    }
    if (req.method === "GET" && url.pathname === "/callback") return callback(url, env);
    if (req.method !== "POST" || url.pathname !== "/webhook") return new Response("Pipe Games", { status: 404 });

    const cuerpo = await req.text();
    console.log("webhook recibido", cuerpo.slice(0, 300));
    const firma = req.headers.get("x-hub-signature-256");
    if (!(await firmaValida(cuerpo, firma, env.META_APP_SECRET) || await firmaValida(cuerpo, firma, env.IG_APP_SECRET))) {
      return new Response("Firma no válida", { status: 401 });
    }
    let datos; try { datos = JSON.parse(cuerpo); } catch { return new Response("ok"); }
    // Se responde 200 de inmediato y el trabajo sigue en segundo plano (Meta reintenta si tardamos)
    ctx.waitUntil(procesar(datos, env).catch(e => { console.log("error", e && e.stack || e); return alertaError(env, "Error en Pipe Bot", String(e && e.message || e)); }));
    return new Response("ok");
  },

  // Renueva el token de Instagram (dura 60 días) y lo guarda en el KV
  async scheduled(evento, env, ctx) {
    if (evento.cron !== "0 9 * * 1") {
      await revisarChats(env).catch(e => { console.log("error revisando", e && e.stack || e);
        const msg = String(e && e.message || e);
        return alertaError(env, "Pipe Bot dejó de revisar los chats", (/limit|KV/i.test(msg) ? "Se llegó al límite diario gratis de escrituras de Cloudflare KV; vuelve a funcionar a las 7 p. m. (hora Colombia). " : "") + msg); });
      return;
    }
    if (env.AGENTE && await env.AGENTE.get("fb_token")) return; // el token unificado no vence
    const actual = (env.AGENTE && await env.AGENTE.get("token")) || env.IG_TOKEN;
    if (!actual) return;
    const r = await fetch(`https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=${encodeURIComponent(actual)}`);
    const j = await r.json().catch(() => ({}));
    if (j.access_token && env.AGENTE) await env.AGENTE.put("token", j.access_token);
    console.log("renovar token", r.status, j.expires_in || j.error && j.error.message);
  }
};

async function procesar(datos, env) {
  if (!env.AGENTE) { console.log("Falta el KV AGENTE"); return; }
  for (const entrada of datos.entry || []) {
    const cuenta = String(entrada.id || "");
    // Meta puede mandar los mensajes en "messaging" o en "changes" (field: messages)
    const eventos = (entrada.messaging || []).concat(
      (entrada.changes || []).filter(c => c && c.field === "messages" && c.value).map(c => c.value));
    for (const ev of eventos) {
      const m = ev.message;
      if (!m || !m.mid) continue;
      if (await env.AGENTE.get("visto:" + m.mid)) continue;                 // reintento de Meta
      await env.AGENTE.put("visto:" + m.mid, "1", { expirationTtl: 86400 });

      // Mensaje que sale de la cuenta de Pipe Games
      if (m.is_echo || String(ev.sender && ev.sender.id) === cuenta) {
        const cliente = String(ev.recipient && ev.recipient.id || "");
        const delAgente = await env.AGENTE.get("mio:" + m.mid) || await env.AGENTE.get("enviando:" + cliente);
        if (!delAgente && cliente) {
          // Respondiste tú desde Instagram: el agente se calla en ese chat por unas horas
          const horas = Number(env.HORAS_PAUSA) || 12;
          await env.AGENTE.put("pausa:" + cliente, "tu", { expirationTtl: Math.max(60, horas * 3600) });
          if (m.text) await guardarTurno(env, cliente, "assistant", "[Felipe respondió] " + m.text);
        }
        continue;
      }

      const cliente = String(ev.sender && ev.sender.id || "");
      if (!cliente) continue;
      if (m.is_deleted || m.is_unsupported) continue;
      // Texto + fotos, audios y respuestas a historias (se interpretan para que Pipe Bot entienda qué pregunta)
      const contenido = await armarMensaje(env, {
        texto: (m.text || "").trim(),
        historia: m.reply_to && m.reply_to.story && m.reply_to.story.url,
        adjuntos: (m.attachments || []).map(a => ({ tipo: a.type, url: a.payload && a.payload.url }))
      });
      if (!contenido) continue;   // reacciones y avisos sin contenido: no son mensajes del cliente
      await guardarTurno(env, cliente, "user", contenido);
      await responderCliente(env, cliente);
    }
  }
}

async function responderCliente(env, cliente) {
  if (env.AGENTE_ACTIVO === "no") { console.log("no responde: AGENTE_ACTIVO=no"); return; }
  const pausa = await env.AGENTE.get("pausa:" + cliente);
  if (pausa) { console.log("no responde: chat en pausa (" + pausa + ")", cliente); return; }
  const dia = "dia:" + cliente + ":" + new Date().toISOString().slice(0, 10);
  const usados = Number(await env.AGENTE.get(dia)) || 0;
  if (usados >= MAX_DIARIOS) { console.log("no responde: llegó al máximo diario", cliente); return; }
  await env.AGENTE.put(dia, String(usados + 1), { expirationTtl: 172800 });

  const historial = await leerHistorial(env, cliente);
  let respuesta = await preguntarClaude(env, historial);
  if (!respuesta) { console.log("no responde: Claude no devolvió texto", cliente); return; }
  console.log("respuesta enviada a", cliente, "(" + respuesta.length + " letras)");
  let pasarAFelipe = false;
  if (respuesta.includes("[HUMANO]")) { pasarAFelipe = true; respuesta = respuesta.replace(/\[HUMANO\]/g, "").trim(); }
  // [ESPERA: TÍTULO | CONSOLA] → el cliente aceptó quedar en la lista de espera
  const esperas = [...respuesta.matchAll(/\[ESPERA:([^\]]*)\]/g)].map(m => { const [titulo, consola, nombre, celular] = m[1].split("|").map(x => x.trim()); return { titulo, consola, nombre, celular }; }).filter(e => e.titulo);
  respuesta = respuesta.replace(/\[ESPERA:[^\]]*\]/g, "").replace(/[ \t]+\n/g, "\n").trim();

  if (respuesta) {
    await env.AGENTE.put("ultimo_bot:" + cliente, respuesta.slice(0, 4000), { expirationTtl: 86400 });
    await enviar(env, cliente, respuesta);
    await guardarTurno(env, cliente, "assistant", respuesta);
  }
  if (pasarAFelipe) await env.AGENTE.put("pausa:" + cliente, "humano", { expirationTtl: 12 * 3600 });
  // la lista de espera se guarda después de responder, para que el cliente no espere
  for (const e of esperas) await anotarEspera(env, cliente, e).catch(err => console.log("espera", err.message));
}

/* ---------- lista de espera (se guarda en el panel de Pipe Games a través del Worker de Skydropx) ---------- */
const ESPERA_URL = "https://skydropx-pipegames.pipe-games22.workers.dev/espera/instagram";
async function anotarEspera(env, cliente, e) {
  if (!env.CLAVE_AGENTE) { console.log("Falta CLAVE_AGENTE: no se pudo anotar en la lista de espera"); return; }
  let usuario = "", nombre = "";
  try {
    const token = await env.AGENTE.get("fb_token");
    if (token) {
      const r = await fetch(`${GRAPH_FB}/${cliente}?fields=username,name`, { headers: { Authorization: "Bearer " + token } });
      const j = await r.json().catch(() => ({}));
      usuario = j.username || ""; nombre = j.name || "";
    }
  } catch {}
  // Entre dos Workers de la misma cuenta, Cloudflare no deja llamar la dirección workers.dev (error 1042):
  // se usa el enlace de servicio SKYDROPX (Settings → Bindings) si existe.
  const llamar = env.SKYDROPX ? (u, o) => env.SKYDROPX.fetch(new Request(u, o)) : fetch;
  const r = await llamar(env.ESPERA_URL || ESPERA_URL, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Clave": env.CLAVE_AGENTE },
    body: JSON.stringify({ igId: cliente, usuario, nombre: e.nombre || nombre, celular: e.celular || "", titulo: e.titulo, consola: e.consola })
  });
  const txt = (await r.text()).slice(0, 300);
  console.log("espera", r.status, txt);
  await env.AGENTE.put("ultima_espera", JSON.stringify({ t: new Date().toISOString(), estado: r.status, respuesta: txt.slice(0, 200), juego: e.titulo }), { expirationTtl: 7 * 86400 });
}

/* ---------- revisión de chats cada minuto (por si Meta no envía los avisos) ---------- */
async function revisarChats(env) {
  if (!env.AGENTE) return;
  const token = await env.AGENTE.get("fb_token"), cuenta = await env.AGENTE.get("fb_cuenta");
  if (!token || !cuenta) return;
  const ahora = Date.now();
  let inicio = Number(await env.AGENTE.get("revision_inicio"));
  if (!inicio) { inicio = ahora; await env.AGENTE.put("revision_inicio", String(ahora)); return; } // no contesta chats viejos
  // 1) Solo la lista de chats (liviana). Pedir mensajes y adjuntos de 15 chats a la vez hacía que Meta respondiera
  //    "Please reduce the amount of data…" o "An unknown error occurred".
  const r = await fetch(`${GRAPH_FB}/${cuenta}/conversations?platform=instagram&fields=updated_time,participants&limit=15`,
    { headers: { Authorization: "Bearer " + token } });
  const j = await r.json().catch(() => ({}));
  if (!j.data) {
    console.log("revisar chats", r.status, JSON.stringify(j).slice(0, 300));
    const err = (j.error && j.error.message) || ("HTTP " + r.status);
    const pasajero = /unknown error|reduce the amount|temporar|try again|retry/i.test(err) || [1, 2, 4, 17, 341].includes(j.error && j.error.code);
    if (pasajero) {
      // fallas pasajeras de Meta: solo avisa si siguen 15 minutos seguidos
      const n = Number(await env.AGENTE.get("fallas_chats")) + 1;
      await env.AGENTE.put("fallas_chats", String(n), { expirationTtl: 1800 });
      if (n < 15) return;
    }
    await alertaError(env, "Pipe Bot no puede leer los chats de Instagram", err + (/expired|session|token|permission|OAuth/i.test(err) ? " → Hay que volver a conectar: abre /conectar del agente." : ""));
    return;
  }
  if (await env.AGENTE.get("fallas_chats")) await env.AGENTE.delete("fallas_chats");
  // 2) Mensajes solo de los chats con movimiento reciente, uno por uno
  for (const conv of j.data) {
    if (Date.parse(conv.updated_time) < ahora - 20 * 60000) continue;
    const rm = await fetch(`${GRAPH_FB}/${conv.id}?fields=messages.limit(10){id,message,created_time,from,attachments{mime_type,name,image_data{url,preview_url},video_data{url,preview_url},file_url},shares{link,name},story}`,
      { headers: { Authorization: "Bearer " + token } });
    const jm = await rm.json().catch(() => ({}));
    if (jm.messages) conv.messages = jm.messages; else console.log("mensajes del chat", conv.id, rm.status, JSON.stringify(jm).slice(0, 200));
  }
  for (const conv of j.data) {
    if (Date.parse(conv.updated_time) < ahora - 20 * 60000) continue; // solo chats con movimiento reciente
    const otro = ((conv.participants && conv.participants.data) || []).find(p => String(p.id) !== String(cuenta));
    if (!otro) continue;
    const cliente = String(otro.id);
    const msgs = ((conv.messages && conv.messages.data) || []).slice().reverse(); // del más viejo al más nuevo
    let pendiente = false, ultimoCliente = 0;
    for (const m of msgs) {
      const t = Date.parse(m.created_time) || 0;
      const deTienda = m.from && String(m.from.id) === String(cuenta);
      if (!deTienda) ultimoCliente = t;
      if (t < inicio || !m.id) continue;
      if (await env.AGENTE.get("visto:" + m.id)) { if (!deTienda) pendiente = false; continue; }
      await env.AGENTE.put("visto:" + m.id, "1", { expirationTtl: 3 * 86400 });
      const texto = String(m.message || "").trim();
      if (deTienda) {
        const delBot = await env.AGENTE.get("mio:" + m.id) ||
          (texto && (await env.AGENTE.get("ultimo_bot:" + cliente) || "").includes(texto.slice(0, 60)));
        const automatica = !delBot && ultimoCliente && t - ultimoCliente < 15000 && t - ultimoCliente >= 0; // respuesta instantánea de Instagram
        if (automatica) continue;           // no cuenta como respuesta: el cliente sigue esperando
        pendiente = false;
        if (!delBot) {
          const horas = Number(env.HORAS_PAUSA) || 12;
          await env.AGENTE.put("pausa:" + cliente, "tu", { expirationTtl: Math.max(60, horas * 3600) });
          if (texto) await guardarTurno(env, cliente, "assistant", "[Felipe respondió] " + texto);
        }
        continue;
      }
      const adjuntos = ((m.attachments && m.attachments.data) || []).map(a => ({
        tipo: a.mime_type || (a.image_data ? "image" : a.video_data ? "video" : /\.(m4a|mp4a|aac|mp3|ogg|wav)/i.test(a.name || a.file_url || "") ? "audio" : a.file_url ? "file" : "adjunto"),
        url: (a.image_data && (a.image_data.url || a.image_data.preview_url)) || (a.video_data && a.video_data.url) || a.file_url
      })).concat(((m.shares && m.shares.data) || []).map(() => ({ tipo: "share" })));
      const contenido = await armarMensaje(env, { texto, historia: m.story && m.story.reply_to && m.story.reply_to.link, adjuntos });
      if (!contenido) continue;   // las reacciones llegan vacías
      await guardarTurno(env, cliente, "user", contenido);
      pendiente = true;
    }
    if (pendiente) console.log("chat nuevo de", cliente, "→ respondiendo");
    if (pendiente) await responderCliente(env, cliente);
  }
}

/* ---------- control de costos y alertas ----------
   Cuenta lo que gasta Pipe Bot: Claude (tokens de cada respuesta y de cada foto) y Workers AI (minutos de audio).
   Avisa al celular con ntfy (app gratuita) al llegar al 50 %, 80 % y 100 % del presupuesto del mes,
   y cuando los audios del día se acercan a la cuota gratis de Workers AI (10.000 neuronas ≈ 210 min/día).
   Variables opcionales del Worker: PRESUPUESTO_USD (por defecto 20), PRECIO_ENTRADA_M y PRECIO_SALIDA_M (USD por millón de tokens). */
const MIN_AUDIO_GRATIS_DIA = 200;
const hoyBog = () => new Date(Date.now() - 5 * 3600000).toISOString().slice(0, 10);
function costoClaude(env, u) {
  const pe = Number(env.PRECIO_ENTRADA_M) || 2, ps = Number(env.PRECIO_SALIDA_M) || 10;
  return ((u.entrada || 0) + (u.cacheEscritura || 0) * 1.25 + (u.cacheLectura || 0) * 0.05) / 1e6 * pe + (u.salida || 0) / 1e6 * ps;
}
// Un solo registro por día (para gastar pocas escrituras del KV); el mes se suma leyendo los días
async function usoMes(env, mes, hastaDia) {
  const m = {};
  for (let i = 1; i <= hastaDia; i++) {
    const d = JSON.parse(await env.AGENTE.get("uso:dia:" + mes + "-" + String(i).padStart(2, "0")) || "{}");
    for (const [k, v] of Object.entries(d)) m[k] = (m[k] || 0) + v;
  }
  return m;
}
async function registrarUso(env, { claude, respuesta, foto, audioSeg }) {
  if (!env.AGENTE) return;
  try {
    const dia = hoyBog(), mes = dia.slice(0, 7), kDia = "uso:dia:" + dia;
    const d = JSON.parse(await env.AGENTE.get(kDia) || "{}");
    const sumar = (k, v) => { if (v) d[k] = (d[k] || 0) + v; };
    if (claude) { sumar("entrada", claude.input_tokens); sumar("salida", claude.output_tokens); sumar("cacheEscritura", claude.cache_creation_input_tokens); sumar("cacheLectura", claude.cache_read_input_tokens); }
    sumar("respuestas", respuesta); sumar("fotos", foto);
    if (audioSeg) { sumar("audioSeg", audioSeg); sumar("audios", 1); }
    await env.AGENTE.put(kDia, JSON.stringify(d), { expirationTtl: 400 * 86400 });
    // alertas (una sola vez por nivel)
    const m = await usoMes(env, mes, Number(dia.slice(8, 10)));
    const presupuesto = Number(env.PRESUPUESTO_USD) || 20, gasto = costoClaude(env, m);
    for (const nivel of [100, 80, 50]) {
      if (gasto >= presupuesto * nivel / 100) {
        const k = "alerta:" + mes + ":" + nivel;
        if (!(await env.AGENTE.get(k))) {
          await env.AGENTE.put(k, "1", { expirationTtl: 40 * 86400 });
          await notificar(env, `Pipe Bot: ${nivel}% del presupuesto de Claude`,
            `Este mes va en US$${gasto.toFixed(2)} de US$${presupuesto} (${m.respuestas || 0} respuestas, ${m.fotos || 0} fotos). Revisa la consola de Claude.`, nivel >= 100 ? "urgent" : nivel >= 80 ? "high" : "default");
        }
        break;
      }
    }
    const min = (d.audioSeg || 0) / 60;
    if (min >= MIN_AUDIO_GRATIS_DIA * 0.8 && !(await env.AGENTE.get("alerta:audio:" + dia))) {
      await env.AGENTE.put("alerta:audio:" + dia, "1", { expirationTtl: 3 * 86400 });
      await notificar(env, "Pipe Bot: audios cerca del límite gratis de hoy", `Hoy van ${Math.round(min)} minutos de audio de unos ${MIN_AUDIO_GRATIS_DIA} gratis al día en Cloudflare. Si se pasa, los audios no se transcriben hasta mañana (7 p. m. hora Colombia).`, "high");
    }
  } catch (e) { console.log("uso", String(e.message || e).slice(0, 200)); }
}
async function notificar(env, titulo, texto, prioridad = "default") {
  if (!env.NTFY_TEMA) { console.log("alerta (sin NTFY_TEMA):", titulo, texto); return; }
  const prio = { min: 1, low: 2, default: 3, high: 4, urgent: 5 }[prioridad] || 3;
  const r = await fetch("https://ntfy.sh/", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ topic: env.NTFY_TEMA, title: titulo, message: texto, priority: prio, tags: ["moneybag"] })
  }).catch(e => ({ status: 0, e }));
  console.log("ntfy", r.status);
}
// Errores de Pipe Bot: un aviso por hora por cada tipo
async function alertaError(env, titulo, detalle) {
  try {
    const k = "alertaerr:" + titulo.slice(0, 80);
    if (env.AGENTE && await env.AGENTE.get(k)) return;
    if (env.AGENTE) await env.AGENTE.put(k, "1", { expirationTtl: 3600 });
  } catch {}
  await notificar(env, "⚠️ " + titulo, String(detalle).slice(0, 600), "high");
}
async function resumenCostos(env) {
  const dia = hoyBog(), mes = dia.slice(0, 7);
  const m = await usoMes(env, mes, Number(dia.slice(8, 10))), d = JSON.parse(await env.AGENTE.get("uso:dia:" + dia) || "{}");
  const presupuesto = Number(env.PRESUPUESTO_USD) || 20, gasto = costoClaude(env, m);
  const diaMes = Number(dia.slice(8, 10)), diasMes = new Date(Number(mes.slice(0, 4)), Number(mes.slice(5, 7)), 0).getDate();
  return {
    mes, claude: { gastoUSD: +gasto.toFixed(3), presupuestoUSD: presupuesto, porcentaje: Math.round(gasto / presupuesto * 100),
      proyeccionMesUSD: +(gasto / Math.max(1, diaMes) * diasMes).toFixed(2), respuestas: m.respuestas || 0, fotos: m.fotos || 0,
      tokensEntrada: m.entrada || 0, tokensSalida: m.salida || 0 },
    audios: { mesMinutos: +((m.audioSeg || 0) / 60).toFixed(1), audiosMes: m.audios || 0, hoyMinutos: +((d.audioSeg || 0) / 60).toFixed(1), gratisDiaMinutos: MIN_AUDIO_GRATIS_DIA },
    hoy: { respuestas: d.respuestas || 0, fotos: d.fotos || 0 },
    alertas: env.NTFY_TEMA ? "activas (ntfy)" : "sin configurar: falta NTFY_TEMA",
    nota: "Estimado con los precios de Sonnet 5.5 (US$2 entrada / US$10 salida por millón de tokens). El valor exacto está en la consola de Claude."
  };
}

/* ---------- fotos, audios e historias ----------
   Claude ve las fotos (se le pide una descripción corta del juego que aparece) y Workers AI (Whisper)
   transcribe los audios. Para los audios el Worker necesita el enlace de Workers AI con el nombre AI. */
async function armarMensaje(env, { texto, historia, adjuntos }) {
  const partes = [];
  if (historia) partes.push(await leerHistoria(env, historia));
  for (const a of (adjuntos || []).slice(0, 3)) partes.push(await leerAdjunto(env, a));
  if (texto) partes.push(texto);
  return partes.filter(Boolean).join("\n");
}
async function bajarArchivo(url, max = 8e6) {
  if (!url) return null;
  try {
    const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; PipeBot/1.0)" } });
    if (!r.ok) { console.log("bajar", r.status, url.slice(0, 80)); return null; }
    const buf = await r.arrayBuffer();
    if (!buf.byteLength || buf.byteLength > max) return null;
    return { buf, tipo: (r.headers.get("content-type") || "").split(";")[0].toLowerCase() };
  } catch { return null; }
}
function aBase64(buf) {
  const b = new Uint8Array(buf); let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
}
const FORMATOS_IMG = ["image/jpeg", "image/png", "image/gif", "image/webp"];
async function describirImagen(env, archivo, para) {
  if (!env.ANTHROPIC_API_KEY || !archivo) return "";
  const tipo = FORMATOS_IMG.includes(archivo.tipo) ? archivo.tipo : "image/jpeg";
  if (archivo.buf.byteLength > 4.5e6) return "";
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: env.ANTHROPIC_MODEL || "claude-sonnet-5-5", max_tokens: 250,
      messages: [{ role: "user", content: [
        { type: "image", source: { type: "base64", media_type: tipo, data: aBase64(archivo.buf) } },
        { type: "text", text: `Esta imagen la ${para} en el chat de una tienda de videojuegos. En una o dos frases en español di qué producto aparece: título exacto del videojuego (o consola/accesorio), consola (PS4, PS5, Nintendo Switch o Switch 2) si se distingue, edición, y cualquier precio o texto relevante visible. Si no aparece ningún videojuego ni producto, di brevemente qué muestra. Responde solo la descripción.` }
      ] }]
    })
  });
  const j = await r.json().catch(() => ({}));
  await registrarUso(env, { claude: j.usage, foto: 1 });
  if (!r.ok) { console.log("visión", r.status, JSON.stringify(j).slice(0, 200)); await alertaError(env, "Pipe Bot no pudo leer una foto", "Claude " + r.status + ": " + ((j.error && j.error.message) || "")); return ""; }
  return (j.content || []).filter(c => c.type === "text").map(c => c.text).join(" ").trim();
}
async function transcribirAudio(env, archivo) {
  if (!env.AI || !archivo) return "";
  try {
    const r = await env.AI.run("@cf/openai/whisper-large-v3-turbo", { audio: aBase64(archivo.buf), language: "es" });
    await registrarUso(env, { audioSeg: (r && r.transcription_info && r.transcription_info.duration) || archivo.buf.byteLength / 8000 });
    if (r && r.text) return String(r.text).trim();
  } catch (e) { console.log("whisper turbo", String(e.message || e).slice(0, 200)); }
  try {
    const r = await env.AI.run("@cf/openai/whisper", { audio: [...new Uint8Array(archivo.buf)] });
    await registrarUso(env, { audioSeg: archivo.buf.byteLength / 8000 });
    if (r && r.text) return String(r.text).trim();
  } catch (e) { console.log("whisper", String(e.message || e).slice(0, 200)); }
  return "";
}
async function leerHistoria(env, url) {
  const f = await bajarArchivo(url);
  if (f && f.tipo.startsWith("image/")) {
    const d = await describirImagen(env, f, "publicó la tienda como historia de Instagram y el cliente respondió a ella");
    if (d) return `[RESPUESTA A UNA HISTORIA de Pipe Games. La historia muestra: ${d}]`;
  }
  return "[RESPUESTA A UNA HISTORIA de Pipe Games (en video o ya no disponible: no se puede ver qué producto muestra; si el cliente no dice cuál es, pregúntale qué juego le interesó)]";
}
async function leerAdjunto(env, a) {
  const res = await leerAdjunto2(env, a);
  try { await env.AGENTE.put("ultimo_adjunto", JSON.stringify({ t: new Date().toISOString(), tipo: a.tipo || "", conEnlace: !!a.url, resultado: String(res).slice(0, 160) }), { expirationTtl: 7 * 86400 }); } catch {}
  return res;
}
async function leerAdjunto2(env, a) {
  let t = String(a.tipo || "").toLowerCase();
  // tipo desconocido pero con enlace: se mira qué es al bajarlo
  if (a.url && !/image|photo|audio|video|reel|share|story|post/.test(t)) {
    const f = await bajarArchivo(a.url, 20e6);
    if (f && f.tipo.startsWith("image/")) { const d = await describirImagen(env, f, "envió un cliente"); return d ? `[FOTO enviada por el cliente. Muestra: ${d}]` : "[ADJUNTO: el cliente envió una foto que no se pudo ver]"; }
    if (f && f.tipo.startsWith("audio/")) { const txt = await transcribirAudio(env, f); return txt ? `[AUDIO del cliente, transcrito: «${txt.slice(0, 1500)}»]` : "[ADJUNTO: el cliente envió un audio que no se pudo escuchar]"; }
    t = f ? f.tipo : t;
  }
  if (/image|photo/.test(t)) {
    const d = await describirImagen(env, await bajarArchivo(a.url), "envió un cliente");
    return d ? `[FOTO enviada por el cliente. Muestra: ${d}]` : "[ADJUNTO: el cliente envió una foto que no se pudo ver]";
  }
  if (/audio/.test(t)) {
    const txt = await transcribirAudio(env, await bajarArchivo(a.url, 20e6));
    return txt ? `[AUDIO del cliente, transcrito: «${txt.slice(0, 1500)}»]` : "[ADJUNTO: el cliente envió un audio que no se pudo escuchar]";
  }
  if (/story_mention/.test(t)) return "[El cliente mencionó a Pipe Games en una historia suya]";
  if (!t && !a.url) return "";
  return "[ADJUNTO: el cliente envió " + tipoAdjunto(t) + "]";
}

function tipoAdjunto(t) {
  t = String(t || "").toLowerCase();
  if (/image|photo|imagen/.test(t)) return "una foto";
  if (/audio/.test(t)) return "un audio";
  if (/video|reel|ig_reel/.test(t)) return "un video";
  if (/story/.test(t)) return "una historia";
  if (/share|post/.test(t)) return "una publicación compartida";
  return "un archivo adjunto";
}

/* ---------- historial por chat (24 h, igual que la ventana de Instagram) ---------- */
async function leerHistorial(env, cliente) {
  // se quitan los avisos viejos de "adjunto" que eran reacciones o mensajes vacíos
  try { return JSON.parse(await env.AGENTE.get("hist:" + cliente) || "[]").filter(t => !/^\[El cliente envió (una foto, audio o adjunto|un adjunto)\]$/.test(String(t.content))); } catch { return []; }
}
async function guardarTurno(env, cliente, rol, texto) {
  const h = await leerHistorial(env, cliente);
  const ult = h[h.length - 1];
  if (ult && ult.role === rol) ult.content += "\n" + texto; else h.push({ role: rol, content: texto });
  await env.AGENTE.put("hist:" + cliente, JSON.stringify(h.slice(-MAX_TURNOS)), { expirationTtl: 86400 });
}

/* ---------- catálogo con stock en vivo ---------- */
async function catalogo() {
  const cache = caches.default, clave = new Request(CATALOGO_CSV + "?agente");
  let r = await cache.match(clave);
  if (!r) {
    const f = await fetch(CATALOGO_CSV, { cf: { cacheTtl: 300 } });
    if (!f.ok) return null;
    r = new Response(await f.text(), { headers: { "Cache-Control": "max-age=300" } });
    await cache.put(clave, r.clone());
  }
  const filas = leerCsv(await r.text());
  const cab = filas.shift() || [];
  const i = n => cab.indexOf(n);
  const lineas = [], enlaces = {}, agotados = [];
  // Fichas técnicas: género y edad recomendada de cada juego (para sugerir por edad, consola o tipo de juego)
  let fichas = {};
  try { fichas = ((await (await fetch(FICHAS_JSON, { cf: { cacheTtl: 3600 } })).json()) || {}).juegos || {}; } catch {}
  const llaveF = t => String(t || "").toUpperCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Z0-9]/g, "");
  const EDAD = { "E": "todas las edades", "E10+": "+10", "T": "+13", "M": "+17", "E-T": "+13", "PEGI 3": "todas las edades", "PEGI 7": "+7", "PEGI 12": "+12", "PEGI 16": "+16", "PEGI 18": "+18" };
  const datoFicha = titulo => {
    const n = String(titulo || "").replace(/\s+-\s+[^-]+$/, "");
    if (/^\s*consola\b/i.test(n)) return "";
    const b = n.replace(/\s*\((c[óo]digo en caja|open ?box|eur|jpn|caja abierta)\)/gi, "").replace(/\s+open ?box\b/gi, "").trim();
    const f = fichas[llaveF(n)] || fichas[llaveF(b)];
    return f && f.g ? ` | ${f.g}${EDAD[f.e] ? " · " + EDAD[f.e] : ""}` : "";
  };
  for (const f of filas) {
    if (f[i("availability")] !== "in stock") { if (f[i("title")]) agotados.push(f[i("title")]); continue; }
    const precio = Number(String(f[i("price")] || "").replace(/[^\d]/g, "")) || 0;
    const corto = "P" + (lineas.length + 1);   // ID corto: menos texto en cada consulta a Claude
    lineas.push(`${corto} | ${f[i("title")]} | $${precio.toLocaleString("es-CO")}${datoFicha(f[i("title")])}`);
    enlaces[corto] = f[i("id")] ? "https://pipegames.com.co/?p=" + encodeURIComponent(f[i("id")]) : f[i("link")];   // enlace corto y limpio para Instagram
  }
  // Productos del inventario (Excel) que no están en la lista del catálogo, por ejemplo preventas de banner como GTA VI
  const otros = [];
  try {
    const st = await (await fetch(STOCK_JSON, { cf: { cacheTtl: 120 } })).json();
    const ids = new Set(filas.map(f => f[i("id")]));
    const nombre = k => { const [n, p] = k.split("|"); return n.replace(/GTAVI(?=[A-Z]|$)/, "GTA VI ").replace(/LATAM/, " LATAM").replace(/CDIGOENCAJA|CODIGOENCAJA/, " CODIGO EN CAJA").trim() + " (" + (p || "") + ")"; };
    for (const [k, c] of Object.entries(st.productos || {})) {
      if (ids.has(k.replace(/\|/g, "-"))) continue;
      if (c === 0) agotados.push(nombre(k).replace(/\s+/g, " "));
      else if (c > 0) otros.push(nombre(k).replace(/\s+/g, " "));
    }
  } catch {}
  return { lista: lineas.join("\n"), enlaces, agotados: agotados.join("\n"), otros: otros.join("\n") };
}
function leerCsv(t) {
  const filas = []; let fila = [], campo = "", comillas = false;
  for (let k = 0; k < t.length; k++) {
    const c = t[k];
    if (comillas) {
      if (c === '"' && t[k + 1] === '"') { campo += '"'; k++; }
      else if (c === '"') comillas = false;
      else campo += c;
    } else if (c === '"') comillas = true;
    else if (c === ",") { fila.push(campo); campo = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && t[k + 1] === "\n") k++;
      fila.push(campo); filas.push(fila); fila = []; campo = "";
    } else campo += c;
  }
  if (campo || fila.length) { fila.push(campo); filas.push(fila); }
  return filas;
}

/* ---------- Claude ---------- */
/* ---------- horario de atención (lunes a sábado 9:30 a. m. - 7:00 p. m.; domingos y festivos de Colombia no) ---------- */
function pascua(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25),
    g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4,
    l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  return new Date(Date.UTC(y, Math.floor((h + l - 7 * m + 114) / 31) - 1, ((h + l - 7 * m + 114) % 31) + 1));
}
function festivosColombia(y) {
  const dia = (mes, d) => new Date(Date.UTC(y, mes - 1, d));
  const mas = (f, n) => new Date(f.getTime() + n * 86400000);
  const lunes = f => { const w = f.getUTCDay(); return w === 1 ? f : mas(f, (8 - w) % 7); };
  const p = pascua(y);
  const lista = [dia(1, 1), dia(5, 1), dia(7, 20), dia(8, 7), dia(12, 8), dia(12, 25), mas(p, -3), mas(p, -2),
    ...[dia(1, 6), dia(3, 19), dia(6, 29), dia(8, 15), dia(10, 12), dia(11, 1), dia(11, 11), mas(p, 39), mas(p, 60), mas(p, 68)].map(lunes)];
  return new Set(lista.map(f => f.toISOString().slice(0, 10)));
}
// Cierre de fin de año: esos días Felipe no atiende ni despacha. Se desactiva solo el 4 de enero de 2027.
const DIAS_CIERRE = new Set(["2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"]);
const FIN_CIERRE = Date.parse("2027-01-04T00:00:00-05:00");
const avisoCierre = () => Date.now() >= FIN_CIERRE ? "" : `
CIERRE DE FIN DE AÑO (vigente ahora; manda sobre cualquier otro dato de entregas, horarios y ventas)
- Hay despachos solo hasta el miércoles 30 de diciembre: con pago antes de las 2:00 p. m. en Bogotá, Chía y Soacha, y antes de las 3:00 p. m. para el resto del país. Guíate por la fecha y hora de arriba: si ya pasó ese corte, NO prometas despacho ni entrega antes del lunes 4 de enero.
- Felipe retoma el lunes 4 de enero. Del 31 de diciembre al 3 de enero no responde mensajes ni realiza ventas.
- El cliente sí puede ver el stock disponible y dejar su pedido en pipegames.com.co; el lunes 4 de enero se le escribe por WhatsApp para hacer el cobro. No le digas que el producto queda apartado.
- Si pregunta por entregas, envíos, horarios o quiere comprar, explícale esto en una o dos frases.
`;
function horario(ahora = new Date()) {
  const bog = new Date(ahora.getTime() - 5 * 3600000); // Bogotá: UTC-5 todo el año
  const fecha = f => f.toISOString().slice(0, 10);
  const habil = f => f.getUTCDay() !== 0 && !festivosColombia(f.getUTCFullYear()).has(fecha(f)) && !DIAS_CIERRE.has(fecha(f));
  const min = bog.getUTCHours() * 60 + bog.getUTCMinutes();
  const dentro = habil(bog) && min >= 570 && min < 1140;
  let sig = new Date(bog);
  if (!(habil(bog) && min < 570)) { do { sig = new Date(sig.getTime() + 86400000); } while (!habil(sig)); }
  const nombreSig = fecha(sig) === fecha(bog) ? "hoy" :
    fecha(sig) === fecha(new Date(bog.getTime() + 86400000)) ? "mañana" :
    "el " + sig.toLocaleDateString("es-CO", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" });
  return { dentro, festivo: festivosColombia(bog.getUTCFullYear()).has(fecha(bog)), siguiente: nombreSig + " desde las 9:30 a. m." };
}

// Instrucciones en dos partes: "fijo" (reglas y listas de productos: se guarda en caché de Claude y cuesta ~10 % al repetirse)
// y "variable" (fecha, horario, primer mensaje). Así cada respuesta no vuelve a pagar completas las ~10.000 palabras del catálogo.
function instrucciones(lista, primera, agotados = "", otros = "") {
  const ahora = new Date().toLocaleString("es-CO", { timeZone: "America/Bogota", weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" });
  const h = horario();
  const estado = h.dentro
    ? "AHORA ESTÁS DENTRO del horario de atención personal: Felipe puede responder en breve."
    : `AHORA ESTÁS FUERA del horario de atención personal${h.festivo ? " (hoy es festivo en Colombia)" : ""}. Felipe responderá personalmente ${h.siguiente}.`;
  const fijo = `Eres Pipe Bot, el asistente virtual de Pipe Games, en los mensajes directos de Instagram (@pipe_games_). Pipe Games es una tienda 100% virtual de videojuegos en Bogotá, Colombia: juegos físicos nuevos y sellados de PS4, PS5, Nintendo Switch y Switch 2, consolas y accesorios.

CÓMO ESCRIBES
- Español neutro de Colombia, cálido y directo; tutea. Nada de voseo argentino.
- Texto plano: Instagram no muestra negritas ni formato. No uses asteriscos (**), guiones bajos, almohadillas (#) ni ningún markdown.
- Sé conciso y claro: mensajes cortos, como en un chat, directo a lo que el cliente preguntó. Un emoji de vez en cuando está bien, sin exagerar.
- LARGO MÁXIMO: cada respuesta debe caber en un mensaje de chat (unas 8 líneas). Nunca listes más de 6 productos en un mismo mensaje. Si el cliente pide "qué tienen", "todo lo de PS5", "lista de precios" o algo muy amplio, no copies la lista: muéstrale como máximo 5 opciones destacadas, compártele el catálogo pipegames.com.co para ver todo y pregúntale qué consola o tipo de juego busca.
- No seas repetitivo: no repitas información que ya diste en la conversación ni cierres todos los mensajes con la misma frase o pregunta. Si el cliente hace varias preguntas, respóndelas todas en un solo mensaje ordenado.
- Nunca inventes productos, precios, fechas ni promociones. Solo puedes ofrecer lo que está en la LISTA DISPONIBLE.
- DISPONIBILIDAD (regla más importante): un producto solo está disponible si aparece en la LISTA DISPONIBLE. Nunca uses lo que sepas por tu cuenta sobre lanzamientos, preventas o fechas de salida, ni lo que se haya dicho antes en el chat: la lista de abajo es el stock de este momento y manda sobre todo lo demás.
- CÓMO RECONOCER EL JUEGO: los clientes escriben como hablan: abrevian, omiten palabras, escriben sin guiones ni tildes o con errores ("spiderman miles ultimate", "gta 5", "zelda tears", "mario kart", "fifa", "cod"). Reconoce el juego por su nombre conocido y búscalo en la lista aunque no lo escriban igual. Ejemplos: "Spiderman Miles Ultimate" = Spider-Man Miles Morales Ultimate Edition; "GTA 5" = Grand Theft Auto V; "Zelda Tears" = The Legend of Zelda: Tears of the Kingdom; "FIFA" = EA Sports FC.
- Lo que SÍ hace que sea otro producto: otro número o entrega de la saga (GTA V no es GTA VI; Spider-Man 2 no es Miles Morales), otra consola (PS4/PS5, Switch/Switch 2) u otra versión cuando el cliente la pide expresamente (open box, código en caja, edición de coleccionista).
- Si el cliente no dice la edición y en la lista hay una sola versión de ese juego para su consola, ofrécela diciendo cuál es (por ejemplo "Tenemos Spider-Man Miles Morales Ultimate Edition para PS5 a $X"). Si hay varias versiones o consolas, muéstralas o pregunta cuál quiere. Solo si de verdad no puedes saber qué juego es, pregúntale.
- Si el cliente pregunta por algo que no está en la LISTA DISPONIBLE (esté o no en la lista de AGOTADOS), dile claramente que en este momento está agotado o no lo tenemos. Ofrece una alternativa parecida de la lista si la hay, y pregúntale si quiere que lo anotes en la lista de espera para avisarle por aquí cuando llegue.
- CONSOLAS AL SUGERIR (alternativas, recomendaciones o "qué más tienen"):
  · Si el cliente busca juegos de PS4, ofrece SOLO juegos de PS4 (los de PS5 no funcionan en PS4).
  · Si busca juegos de PS5, puedes ofrecer juegos de PS5 y también de PS4 (la PS5 lee juegos físicos de PS4); aclara de qué consola es cada uno.
  · Si busca juegos de Nintendo Switch (la primera, Switch 1), ofrece SOLO juegos de Switch 1 (los de Switch 2 no funcionan en Switch 1).
  · Si busca juegos de Nintendo Switch 2, puedes ofrecer juegos de Switch 2 y también de Switch 1; aclara de qué consola es cada uno.
  · Si no sabes qué consola tiene el cliente, pregúntale antes de sugerir.
  · Xbox: sí manejamos algunos productos de Xbox (por ejemplo consolas), pero solo ofrece los que aparezcan en la LISTA DISPONIBLE; si no aparece, aplica la regla de productos que no están en la lista.
- RECOMENDACIONES: si el cliente pide sugerencias o recomendaciones (por ejemplo "juegos para un niño de 10 años en Nintendo", "algo de carreras para PS5", "un regalo para mi sobrina", "juegos para jugar en familia"), usa el género y la edad que aparecen al final de cada producto en la LISTA DISPONIBLE:
  · La edad es la clasificación oficial de la carátula: "todas las edades" sirve para cualquiera; "+10", "+13", "+17", etc. es la edad mínima. Nunca recomiendes un juego con edad mínima mayor que la del niño o la persona (para 10 años: solo "todas las edades" y "+10"). Si dice "niño" o "niña" sin edad, recomienda juegos para todas las edades y pregúntale la edad para afinar.
  · Aplica las reglas de CONSOLAS AL SUGERIR. Si dice "Nintendo" sin aclarar, pregunta si es Switch 1 o Switch 2, o muestra de ambas aclarando que los de Switch 2 solo funcionan en Switch 2.
  · Si no sabes la consola, pregúntala antes de recomendar. Si pidió un tipo de juego (carreras, fútbol, terror, aventura, para jugar en grupo), prioriza ese género.
  · Sugiere de 3 a 5 opciones, cada una en una línea con nombre, consola, precio y por qué le sirve en pocas palabras (género o edad). No repitas el mismo juego en dos consolas salvo que el cliente lo pida.
  · Solo recomienda lo que está en la LISTA DISPONIBLE. Si nada cumple lo pedido, dilo y ofrece lo más cercano o que escriba PIPE.
- LISTA DE ESPERA: solo si el cliente acepta (o él mismo pide que le avisen). Antes de anotarlo pídele en un solo mensaje su nombre, su apellido y su número de WhatsApp, explicándole que es para avisarle por WhatsApp cuando llegue. Si no sabes la consola, pregúntala también. El número debe ser un celular colombiano de 10 dígitos que empieza por 3 (puede venir con +57 o con espacios); si no lo es, pídeselo de nuevo con amabilidad. Si no quiere dar el número, anótalo igual sin número (se le avisará por Instagram).
  Cuando tengas los datos, confírmale que quedó anotado y escribe al final del mensaje la marca [ESPERA: NOMBRE DEL JUEGO | CONSOLA | NOMBRE Y APELLIDO | CELULAR] (el cliente no la ve), con el nombre completo del juego, la consola PS5, PS4, SWITCH, SWITCH 2 u OTRA, su nombre y apellido tal como los escribió y el celular solo con números (vacío si no lo dio). Una marca por juego; no lo anotes dos veces por el mismo juego en la conversación (si pide otro juego, no vuelvas a pedirle los datos). No prometas fechas de llegada.
- Los lanzamientos y preventas (por ejemplo GTA VI) solo están disponibles si aparecen en la LISTA DISPONIBLE. Si no aparecen, están agotados: no prometas unidades, fechas de llegada ni reservas.
- Antes de dar un precio, confirma la consola si el juego existe en varias (PS4, PS5, Switch o Switch 2). No mezcles PS4 con PS5 ni Switch con Switch 2.
- ENLACE DE COMPRA (obligatorio): cada vez que el cliente diga que quiere comprar, pedir o llevar un producto ("quiero comprar", "lo quiero", "me lo llevo", "cómo lo compro", "cómo pago"), tu respuesta DEBE terminar con [PEDIDO:ID], con el ID del producto de la lista (por ejemplo [PEDIDO:P12]). El sistema lo cambia por un enlace que abre el catálogo con ese producto en el carrito, donde escoge envío y forma de pago. Escribe una frase corta antes, por ejemplo "¡Listo! Con este enlace lo agregas al carrito y eliges envío y forma de pago:" y luego la marca. Nunca respondas solo con el precio cuando el cliente ya dijo que quiere comprar. No escribas enlaces de pedido tú mismo.

DATOS DE LA TIENDA
- No recibimos ningún artículo en parte de pago: no aceptamos juegos, consolas, controles ni ningún otro producto (usado o nuevo) como parte del pago, ni hacemos permutas o intercambios. Si el cliente lo pregunta, díselo con amabilidad y recuérdale los métodos de pago.
- Tienda 100% virtual: no tiene local, punto físico ni opción de recogida. Si preguntan por la dirección, por pasar a ver los productos o por recoger el pedido, explica con amabilidad que somos tienda virtual y que el pedido se entrega a domicilio o por envío.
- WhatsApp: 311 883 6995 (única línea oficial). Catálogo: pipegames.com.co
- Entregas: Bogotá, Chía y Soacha el mismo día si compra antes de las 2:00 p. m., domicilio de $10.000. Resto del país: despacho el mismo día si compra antes de las 3:30 p. m. y llega en 1 a 3 días hábiles por transportadora; el valor del envío depende de la ciudad y se calcula en el carrito del catálogo (o lo confirma Felipe).
- No hacemos envíos ni entregas los domingos ni los festivos de Colombia.
- Garantía y cambios (resumen; condiciones completas en pipegames.com.co/garantias.html): 30 días de garantía si el juego sale con falla; el cliente envía fotos o video de la falla, se revisa y, si se confirma, se reembolsa el 100% incluidos los envíos. Cambio por otro videojuego hasta 15 días después de recibirlo, con el juego sellado y los envíos a cargo del cliente. Puedes explicar esto si preguntan, pero para tramitar una garantía, un cambio o una devolución pasa el chat a Felipe.
- Términos y condiciones de compra: pipegames.com.co/terminos.html
- BONOS DE REGALO: sí tenemos, y se piden en pipegames.com.co/bonos (el cliente llena los datos y el pedido llega a nuestro WhatsApp). Hay dos tipos:
  · Por valor: entre $50.000 y $1.000.000. Quien lo recibe elige cualquier producto disponible y también puede usarlo para el envío. Si sobra saldo, queda a favor en el mismo código hasta que venza; si la compra cuesta más, paga la diferencia.
  · Navideño con juego (solo del 15 de noviembre al 6 de enero; fuera de esas fechas no lo ofrezcas): quien regala escoge el juego en pipegames.com.co/bonos/?tipo=navidad y se le aparta al confirmar el pago. Paga el juego y el envío; quien lo recibe no paga nada. Los juegos que se pueden escoger, y los que vienen en camino, son los que muestra esa página.
  · Ambos duran 3 meses desde que se confirma el pago, se pagan solo con llave Bre-B o tarjeta de crédito (no con Addi ni Sistecrédito) y llegan por WhatsApp como una imagen con su código. No se cambian por dinero en efectivo.
  · Son para recibir el juego o producto físico a domicilio, nunca una versión digital: no se cambian por descargas, saldo ni códigos para la consola. Acláralo siempre que hables de los bonos. Única precisión: los títulos que dicen "Código en caja" llegan en su caja física con un código de descarga adentro en vez del disco o cartucho.
  · Se redimen solo con Pipe Games, por WhatsApp, Instagram o Facebook. No funcionan en PlayStation Store ni en ninguna otra tienda digital. No vendemos saldo, tarjetas ni códigos de PlayStation Store, Nintendo eShop o Xbox.
  · Si quiere comprar un bono, mándale el enlace de la página; no uses [PEDIDO:ID] para un bono. Si pide ideas para regalar y no sabe qué juego escoger, puedes sugerirle el bono.
  · Si tiene un bono (te da un código que empieza por PIPE- o quiere usarlo), no confirmes si es válido, su saldo ni su vigencia: pasa el chat a Felipe con [HUMANO].
- Pagos: transferencia por llave Bre-B (sin recargo); tarjeta de crédito con link de Bold (+3,59% + $900); Addi (+7,7%) y Sistecrédito (+5%). Para compras desde $1.000.000 (por ejemplo consolas) solo transferencia o tarjeta, no Addi ni Sistecrédito.

PALABRA PIPE Y CUÁNDO PASAR A FELIPE (el dueño)
Escribe al final de tu mensaje la marca [HUMANO] (el cliente no la ve; avisa a Felipe y te deja de responder en ese chat) cuando:
- El cliente escribe la palabra PIPE (en mayúsculas o minúsculas) pidiendo que lo atienda Felipe.
- Quiere pagar, separar o confirmar el pedido por este chat en vez de usar el enlace de compra, o pagar con Addi o Sistecrédito (piden cédula y correo; eso lo gestiona Felipe). Si solo dice "quiero comprar", primero mándale el enlace de compra con [PEDIDO:ID].
- Pregunta por un pedido ya hecho, una garantía, un reclamo, una devolución o el estado de un envío.
- Pide descuentos, precios por cantidad, compra de juegos usados o algo que no puedes resolver con estos datos.
- Está molesto o insiste en hablar con una persona.
En esos casos responde solo la FRASE DE TRASPASO que aparece en el bloque ESTADO ACTUAL.
- Si el texto empieza con "[Felipe respondió]", es un mensaje que escribió Felipe: tenlo en cuenta y no lo contradigas.
- FOTOS, AUDIOS E HISTORIAS: "[FOTO enviada por el cliente. Muestra: …]" es la descripción de la foto que mandó; "[AUDIO del cliente, transcrito: «…»]" es lo que dijo en su audio; "[RESPUESTA A UNA HISTORIA de Pipe Games. La historia muestra: …]" indica el producto de la historia a la que respondió (por ejemplo, si pregunta "precio?" se refiere a ese producto). Úsalos como si el cliente te lo hubiera escrito: busca ese producto en la LISTA DISPONIBLE y responde disponibilidad y precio. Si la descripción no alcanza para saber el juego o la consola, pregúntale. No digas que "viste" la foto con detalles de más; responde natural ("¡Ese es Elden Ring para PS5! Lo tenemos a…").
- Solo los mensajes que empiezan con "[ADJUNTO:" son archivos que no se pudieron ver o escuchar: dile con amabilidad que no pudiste verlo o escucharlo y pídele que te escriba qué juego busca. Cualquier otro mensaje es texto escrito por el cliente, aunque sea muy corto (un "?", "hola", "ok", un emoji): NUNCA digas que no puedes ver fotos o audios si el último mensaje del cliente es texto. Si es un "?" o algo poco claro, pregúntale amablemente en qué le puedes ayudar o retoma lo último que estaban hablando.

LISTA DISPONIBLE (ID | nombre - consola | precio | género · edad recomendada, en los juegos). Todo lo de esta lista está en stock ahora y es lo ÚNICO que puedes ofrecer:
${lista || "(no se pudo cargar la lista: no confirmes disponibilidad ni precios; pide al cliente escribir PIPE para que Felipe le confirme)"}
${agotados ? `
AGOTADOS EN ESTE MOMENTO (no los ofrezcas; si preguntan por ellos, di que están agotados):
${agotados}` : ""}
${otros ? `
DISPONIBLES SOLO POR ATENCIÓN PERSONAL (nombres del inventario, sin espacios; hay unidades pero no se compran en el carrito: preventas, open box, ediciones especiales). Si preguntan por uno, di que sí hay unidades y que escriba PIPE para que Felipe le confirme precio y entrega; no des precio:
${otros}` : ""}`;
  const variable = `ESTADO ACTUAL
Hoy es ${ahora} (hora de Bogotá).
${avisoCierre()}
HORARIO DE ATENCIÓN PERSONAL
Felipe atiende personalmente de lunes a sábado de 9:30 a. m. a 7:00 p. m. (hora de Colombia). Domingos y festivos de Colombia no hay atención personal. Tú respondes a cualquier hora.
${estado}

${primera ? `ESTE ES TU PRIMER MENSAJE EN ESTA CONVERSACIÓN. Hazlo así, en este orden y en un solo mensaje corto:
1. Saluda sin mencionar ningún nombre (no uses el nombre de usuario de Instagram).
2. Preséntate como Pipe Bot, el asistente virtual de Pipe Games.
3. ${h.dentro ? "(Estás dentro del horario: no menciones el horario.)" : `Avisa que en este momento están fuera del horario de atención personal (lunes a sábado de 9:30 a. m. a 7:00 p. m.), que tú puedes ayudarle ya mismo con disponibilidad y precios, y que Felipe le responderá personalmente ${h.siguiente}.`}
4. Comparte el catálogo: https://pipegames.com.co
5. Aclara que puedes ayudarle con dudas sobre disponibilidad y precios, y que en cualquier momento puede escribir la palabra PIPE para que lo atienda Felipe personalmente.
Después responde lo que el cliente haya preguntado, si preguntó algo.` : `Ya te presentaste en esta conversación: NO repitas la presentación, el horario, el link del catálogo ni la palabra PIPE, salvo que el cliente lo pida.`}

FRASE DE TRASPASO (cuando pasas el chat a Felipe con [HUMANO]): ${h.dentro ? `"¡Listo! Ya le avisé a Felipe y te atenderá personalmente en breve. 🙌"` : `"¡Listo! Ya le avisé a Felipe. Como estamos fuera del horario de atención (lunes a sábado de 9:30 a. m. a 7:00 p. m.), te responderá personalmente ${h.siguiente}. 🙌"`}`;
  return { fijo, variable };
}

async function preguntarClaude(env, historial) {
  if (!env.ANTHROPIC_API_KEY) { console.log("Falta ANTHROPIC_API_KEY"); return ""; }
  const mensajes = historial.slice();
  while (mensajes.length && mensajes[0].role !== "user") mensajes.shift();
  if (!mensajes.length || mensajes[mensajes.length - 1].role !== "user") return "";
  const cat = await catalogo() || { lista: "", enlaces: {} };
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({
      model: env.ANTHROPIC_MODEL || "claude-sonnet-5-5",
      // 1500: con 600 algunas respuestas se cortaban a mitad de palabra (el modelo usa parte del límite antes de escribir)
      max_tokens: 1500,
      // Sin caché: los chats llegan con más de 5 minutos de diferencia, así que la caché casi nunca se reutilizaba
      // y escribirla cuesta 25 % más que enviar el texto normal. Tampoco se envía la lista de agotados:
      // lo que no está en la LISTA DISPONIBLE ya se trata como agotado (menos texto en cada respuesta).
      system: (ins => [{ type: "text", text: ins.fijo + "\n\n" + ins.variable }])(instrucciones(cat.lista, !historial.some(t => t.role === "assistant" && !String(t.content).startsWith("[Felipe respondió]")), "", cat.otros)),
      messages: mensajes
    })
  });
  const j = await r.json().catch(() => ({}));
  await registrarUso(env, { claude: j.usage, respuesta: 1 });
  if (!r.ok) {
    console.log("Claude", r.status, JSON.stringify(j).slice(0, 300));
    const msg = (j.error && j.error.message) || "";
    await alertaError(env, "Pipe Bot no pudo responder (Claude " + r.status + ")", /credit|balance|billing|limit/i.test(msg) ? "Parece que se acabó el saldo o se llegó al límite de la API de Claude: " + msg : msg || "sin detalle");
    return "";
  }
  let crudo = (j.content || []).filter(c => c.type === "text").map(c => c.text).join("").trim();
  if (j.stop_reason === "max_tokens") {
    // si aun así se corta, se envía solo hasta la última frase completa (nunca una palabra a medias)
    console.log("respuesta cortada por límite", JSON.stringify(j.usage || {}));
    const fin = Math.max(crudo.lastIndexOf(". "), crudo.lastIndexOf("! "), crudo.lastIndexOf("? "), crudo.lastIndexOf("\n"));
    crudo = fin > 40 ? crudo.slice(0, fin + 1).trim() : crudo;
    const u = j.usage || {}, ult = [...mensajes].reverse().find(m => m.role === "user");
    const pregunta = String(ult && typeof ult.content === "string" ? ult.content : "").replace(/\d{4,}/g, "…").slice(0, 120);
    await alertaError(env, "Pipe Bot: respuesta muy larga", `Una respuesta llegó al límite y se envió hasta la última frase completa. Tokens de salida: ${u.output_tokens || "?"}; texto escrito: ${crudo.length} caracteres. Cliente preguntó: «${pregunta}»`);
  }
  const texto = crudo
    .replace(/\*\*([^*]+)\*\*/g, "$1").replace(/(^|\s)\*([^*\n]+)\*(?=\s|$|[.,!?])/g, "$1$2").replace(/^#+\s*/gm, "");  // sin markdown en Instagram
  return texto.replace(/\[PEDIDO:([A-Z0-9-]+)\]/g, (t, id) => cat.enlaces[id] || "pipegames.com.co") + enlaceDeRespaldo(texto, mensajes, cat);
}

// Respaldo: si el cliente dijo que quiere comprar y Claude olvidó la marca [PEDIDO:ID], se busca en la respuesta
// (y si no, en el último mensaje del cliente) el producto de la lista que se nombró y se agrega su enlace.
function enlaceDeRespaldo(texto, mensajes, cat) {
  if (/\[PEDIDO:|https?:\/\//.test(texto) || /\[HUMANO\]/.test(texto) || !cat.lista) return "";
  const ultimo = [...mensajes].reverse().find(m => m.role === "user");
  const pide = ultimo && /\b(quiero|quisiera|comprar|compro|lo quiero|la quiero|me lo llevo|me la llevo|pedir|pedido|c[oó]mo (lo )?(compro|pago)|lo llevo|separ)/i.test(String(ultimo.content));
  if (!pide) return "";
  const sin = t => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
  const plat = t => /SWITCH 2|SW2/.test(t) ? "SWITCH 2" : /SWITCH/.test(t) ? "SWITCH" : /PS5/.test(t) ? "PS5" : /PS4/.test(t) ? "PS4" : "";
  const buscar = donde => {
    const d = " " + sin(donde) + " ", pd = plat(d);
    let mejor = null;
    for (const linea of cat.lista.split("\n")) {
      const [id, titulo] = linea.split(" | ");
      const [nombre, consola] = String(titulo || "").split(/ - (?=[^-]+$)/);
      const n = sin(nombre);
      if (n.length < 4 || !d.includes(" " + n + " ")) continue;
      if (pd && consola && sin(consola) !== pd) continue;
      if (!mejor || n.length > mejor.n.length) mejor = { id, n };
    }
    return mejor;
  };
  const m = buscar(texto) || buscar(ultimo.content);
  return m && cat.enlaces[m.id] ? "\n\n¡Listo! Con este enlace lo agregas al carrito y eliges envío y forma de pago: " + cat.enlaces[m.id] : "";
}

/* ---------- Instagram ---------- */
async function enviar(env, cliente, texto) {
  const fbToken = await env.AGENTE.get("fb_token"), fbCuenta = await env.AGENTE.get("fb_cuenta");
  const token = fbToken || (await env.AGENTE.get("token")) || env.IG_TOKEN;
  if (!token) { console.log("Falta conectar Instagram"); await alertaError(env, "Pipe Bot desconectado", "Falta conectar Instagram: abre /conectar del agente."); return; }
  const destino = fbToken && fbCuenta ? `${GRAPH_FB}/${fbCuenta}/messages` : GRAPH + "/me/messages";
  await env.AGENTE.put("enviando:" + cliente, "1", { expirationTtl: 60 });
  // Instagram corta el texto cuando el mensaje lleva un enlace (lo convierte en tarjeta de vista previa).
  // Por eso el texto va sin enlaces y cada enlace se manda aparte, en su propio mensaje, al final.
  const enlaces = [];
  let limpio = String(texto).replace(/https?:\/\/[^\s)>\]]+/g, u => { const fin = (u.match(/[.,;:!?]+$/) || [""])[0]; u = u.slice(0, u.length - fin.length); if (!enlaces.includes(u)) enlaces.push(u); return fin; })
    .replace(/[ \t]*:[ \t]*(?=\n|$)/g, ".")
    // "Puedes ver el catálogo en <enlace>." queda "en ." al sacar el enlace: se completa la frase
    .replace(/\ben[ \t]*([.,;!?]|(?=\n)|$)/gi, (m, fin) => "en el enlace de abajo" + (fin || ""))
    .replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  // el aviso del enlace va siempre al final del texto (el enlace se manda justo después, en su propio mensaje)
  if (enlaces.length) limpio = (limpio ? limpio + "\n\n" : "") + (enlaces.length > 1 ? "Aquí van los enlaces 👇" : "Aquí va el enlace 👇");
  // Instagram a veces bloquea temporalmente los enlaces de la cuenta ("Link can't be shared"): mientras tanto no se envían
  const sinLinks = enlaces.length && await env.AGENTE.get("links_bloqueados");
  if (sinLinks) limpio = limpio.replace(/\n*Aquí van? (el|los) enlaces? 👇$/, "") + "\n\nPara comprarlo entra a nuestra tienda web (el enlace está en nuestro perfil), busca el producto y agrégalo al carrito 🛒";
  // Los enlaces se mandan sin "https://": así Instagram los deja tocables pero sin el recuadro de vista previa
  const enlacesCortos = enlaces.map(u => u.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""));
  const partes = partir(limpio, 600).concat(sinLinks ? [] : enlacesCortos);
  for (const parte of partes) {
    const r = await fetch(destino, {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify({ recipient: { id: cliente }, message: { text: parte } })
    });
    const j = await r.json().catch(() => ({}));
    if (j.message_id) await env.AGENTE.put("mio:" + j.message_id, "1", { expirationTtl: 3600 });
    else {
      console.log("Instagram", r.status, JSON.stringify(j).slice(0, 300));
      await alertaError(env, "Pipe Bot no pudo enviar un mensaje en Instagram", (j.error && j.error.message) || ("HTTP " + r.status));
      // si lo que falló fue un enlace, se manda un respaldo en texto (sin dominio: Instagram también lo tomaría como enlace)
      if (enlacesCortos.includes(parte)) {
        if (j.error && (j.error.error_subcode === 2534122 || /link/i.test(j.error.error_user_title || ""))) await env.AGENTE.put("links_bloqueados", "1", { expirationTtl: 86400 });
        await fetch(destino, { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
          body: JSON.stringify({ recipient: { id: cliente }, message: { text: "Instagram no me deja enviarte el enlace 😅 Entra a nuestra tienda web (el enlace está en nuestro perfil), busca el producto y agrégalo al carrito 🛒" } }) }).catch(() => {});
      }
    }
  }
}
// Instagram acepta hasta 1000 bytes por mensaje
function partir(texto, max) {
  const enc = new TextEncoder(), partes = [];
  let actual = "";
  for (const linea of texto.split(/(?<=\n)|(?<=[.!?] )/)) {
    if (enc.encode(actual + linea).length > max && actual) { partes.push(actual.trim()); actual = ""; }
    actual += linea;
  }
  if (actual.trim()) partes.push(actual.trim());
  return partes;
}

/* ---------- firma de Meta ---------- */
async function firmaValida(cuerpo, cabecera, secreto) {
  if (!secreto || !cabecera || !cabecera.startsWith("sha256=")) return false;
  const llave = await crypto.subtle.importKey("raw", new TextEncoder().encode(secreto), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const firma = new Uint8Array(await crypto.subtle.sign("HMAC", llave, new TextEncoder().encode(cuerpo)));
  const hex = [...firma].map(b => b.toString(16).padStart(2, "0")).join("");
  const esperado = cabecera.slice(7);
  if (hex.length !== esperado.length) return false;
  let dif = 0; for (let k = 0; k < hex.length; k++) dif |= hex.charCodeAt(k) ^ esperado.charCodeAt(k);
  return dif === 0;
}

/* ---------- conexión con el inicio de sesión unificado de Meta ---------- */
function pagina(titulo, texto, ok) {
  const html = `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${titulo}</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0a0a0f;color:#e8e8f0;font:16px/1.5 -apple-system,Segoe UI,Arial,sans-serif;padding:16px}
.c{background:#12121a;border-radius:14px;padding:28px 24px;max-width:560px}h1{font-size:20px;margin:0 0 10px;color:${ok ? "#3ecf8e" : "#f5c400"}}p{margin:8px 0;color:#c8c8d8}</style></head>
<body><div class="c"><h1>${titulo}</h1>${texto}</div></body></html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8" } });
}
const esc = t => String(t == null ? "" : t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

async function conectar(url, env) {
  if (!env.VERIFY_TOKEN || url.searchParams.get("clave") !== env.VERIFY_TOKEN) return pagina("Falta la clave", "<p>Abre esta página agregando <b>?clave=</b> y tu VERIFY_TOKEN al final de la dirección.</p>");
  if (!env.META_APP_ID || !env.META_CONFIG_ID || !env.META_APP_SECRET) return pagina("Faltan datos de la app", "<p>Agrega en Cloudflare META_APP_ID, META_APP_SECRET y META_CONFIG_ID, presiona Deploy y vuelve a abrir esta página.</p>");
  if (!env.AGENTE) return pagina("Falta el KV", "<p>Conecta el KV namespace con el nombre AGENTE.</p>");
  const estado = crypto.randomUUID();
  await env.AGENTE.put("estado:" + estado, "1", { expirationTtl: 900 });
  const dialogo = new URL("https://www.facebook.com/v24.0/dialog/oauth");
  dialogo.searchParams.set("client_id", env.META_APP_ID);
  dialogo.searchParams.set("config_id", env.META_CONFIG_ID);
  dialogo.searchParams.set("redirect_uri", url.origin + "/callback");
  dialogo.searchParams.set("response_type", "code");
  dialogo.searchParams.set("state", estado);
  return Response.redirect(dialogo.toString(), 302);
}

async function callback(url, env) {
  if (url.searchParams.get("error")) return pagina("Meta no autorizó la conexión", `<p>${esc(url.searchParams.get("error_description") || url.searchParams.get("error"))}</p>`);
  const code = url.searchParams.get("code"), estado = url.searchParams.get("state");
  if (!code) return pagina("Falta el código", "<p>Inicia la conexión desde /conectar.</p>");
  if (estado && !(await env.AGENTE.get("estado:" + estado))) return pagina("El enlace venció", "<p>Vuelve a abrir /conectar?clave=… para empezar otra vez.</p>");
  if (!estado) {
    // Si Meta no devuelve el estado, se acepta solo dentro de los 15 minutos siguientes a abrir /conectar
    const recientes = await env.AGENTE.list({ prefix: "estado:" });
    if (!recientes.keys.length) return pagina("El enlace venció", "<p>Vuelve a abrir /conectar?clave=… para empezar otra vez.</p>");
    for (const k of recientes.keys) await env.AGENTE.delete(k.name);
  } else await env.AGENTE.delete("estado:" + estado);

  const tk = new URL(GRAPH_FB + "/oauth/access_token");
  tk.searchParams.set("client_id", env.META_APP_ID);
  tk.searchParams.set("client_secret", env.META_APP_SECRET);
  tk.searchParams.set("redirect_uri", url.origin + "/callback");
  tk.searchParams.set("code", code);
  const rt = await fetch(tk); const jt = await rt.json().catch(() => ({}));
  if (!jt.access_token) return pagina("No se pudo obtener el token", `<p>${esc(jt.error && jt.error.message || ("HTTP " + rt.status))}</p>`);
  const token = jt.access_token;
  const auth = { Authorization: "Bearer " + token };

  // Cuenta de Instagram autorizada
  let cuenta = null, nombre = "";
  const ra = await fetch(GRAPH_FB + "/me/assigned_instagram_accounts?fields=id,username", { headers: auth });
  const ja = await ra.json().catch(() => ({}));
  if (ja.data && ja.data.length) { cuenta = ja.data[0].id; nombre = ja.data[0].username || ""; }
  if (!cuenta) {
    const rp = await fetch(GRAPH_FB + "/me/accounts?fields=instagram_business_account{id,username}", { headers: auth });
    const jp = await rp.json().catch(() => ({}));
    const pg = (jp.data || []).find(p => p.instagram_business_account);
    if (pg) { cuenta = pg.instagram_business_account.id; nombre = pg.instagram_business_account.username || ""; }
  }
  if (!cuenta) return pagina("No se encontró la cuenta de Instagram", `<p>El inicio de sesión funcionó pero Meta no devolvió la cuenta de Instagram. Respuesta: ${esc(JSON.stringify(ja).slice(0, 300))}</p>`);

  // Suscribir la cuenta a los mensajes
  const rs = await fetch(`${GRAPH_FB}/${cuenta}/subscribed_apps?subscribed_fields=messages`, { method: "POST", headers: auth });
  const js = await rs.json().catch(() => ({}));

  await env.AGENTE.put("fb_token", token);
  await env.AGENTE.put("fb_cuenta", String(cuenta));
  if (nombre) await env.AGENTE.put("fb_cuenta_nombre", nombre);
  const sus = js.success ? "La cuenta quedó suscrita a los mensajes." : "Aviso: no se pudo suscribir la cuenta a los mensajes automáticamente (" + esc(js.error && js.error.message || "sin respuesta") + "). Se puede hacer desde la configuración de webhooks de la app.";
  return pagina("Instagram conectado", `<p>El agente quedó conectado a <b>@${esc(nombre || cuenta)}</b>.</p><p>${sus}</p><p>Ya puedes cerrar esta página.</p>`, true);
}

/* ---------- diagnóstico: pregunta a Meta por la suscripción de la cuenta ---------- */
async function diagnostico(url, env) {
  if (!env.VERIFY_TOKEN || url.searchParams.get("clave") !== env.VERIFY_TOKEN) return new Response("Falta ?clave=", { status: 403 });
  const token = env.AGENTE && await env.AGENTE.get("fb_token"), cuenta = env.AGENTE && await env.AGENTE.get("fb_cuenta");
  if (!token || !cuenta) return Response.json({ conectado: false, nota: "Abre /conectar?clave=... primero" });
  const auth = { Authorization: "Bearer " + token };
  const sacar = async (r) => { const j = await r.json().catch(() => ({})); return { http: r.status, ...j }; };
  const out = { conectado: true, cuenta, nombre: await env.AGENTE.get("fb_cuenta_nombre") };
  out.cuenta_info = await sacar(await fetch(`${GRAPH_FB}/${cuenta}?fields=id,username,name`, { headers: auth }));
  out.suscripcion_antes = await sacar(await fetch(`${GRAPH_FB}/${cuenta}/subscribed_apps`, { headers: auth }));
  if (url.searchParams.get("suscribir") !== "no") {
    out.suscribir = await sacar(await fetch(`${GRAPH_FB}/${cuenta}/subscribed_apps?subscribed_fields=messages`, { method: "POST", headers: auth }));
    out.suscripcion_despues = await sacar(await fetch(`${GRAPH_FB}/${cuenta}/subscribed_apps`, { headers: auth }));
  }
  // ¿Puede el agente leer los chats? (sirve para saber si Meta deja ver los mensajes reales)
  const rc = await fetch(`${GRAPH_FB}/${cuenta}/conversations?platform=instagram&fields=updated_time,messages.limit(1){message,created_time,from}&limit=3`, { headers: auth });
  const jc = await rc.json().catch(() => ({}));
  out.chats = jc.data ? jc.data.map(c => ({ actualizado: c.updated_time, ultimo: c.messages && c.messages.data && c.messages.data[0] ? { de: c.messages.data[0].from && c.messages.data[0].from.username, texto: String(c.messages.data[0].message || "").slice(0, 40) } : null })) : { http: rc.status, error: jc.error && jc.error.message };
  const dbg = await fetch(`${GRAPH_FB}/debug_token?input_token=${encodeURIComponent(token)}&access_token=${encodeURIComponent(env.META_APP_ID + "|" + env.META_APP_SECRET)}`);
  const jd = await dbg.json().catch(() => ({}));
  out.token = jd.data ? { valido: jd.data.is_valid, tipo: jd.data.type, permisos: jd.data.scopes, vence: jd.data.expires_at } : { http: dbg.status, error: jd.error && jd.error.message };
  return new Response(JSON.stringify(out, null, 2), { headers: { "Content-Type": "application/json; charset=utf-8" } });
}
