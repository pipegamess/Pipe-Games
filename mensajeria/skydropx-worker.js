// Intermediario entre el panel de despacho y la API de Skydropx (Cloudflare Worker).
// Guarda en secreto las credenciales de Skydropx y solo atiende a la cuenta de despacho.
//
// Variables del Worker (Cloudflare → tu Worker → Settings → Variables and Secrets):
//   SKYDROPX_CLIENT_ID      (Secret)  Client ID de Skydropx
//   SKYDROPX_CLIENT_SECRET  (Secret)  Client Secret de Skydropx
//   SKYDROPX_BASE           (Text, opcional) https://pro.skydropx.com/api/v1  (pruebas: https://sb-pro.skydropx.com/api/v1)
//   FIREBASE_PROJECT        (Text)    mensajeria-prueba-b9198
//   ADMIN_UID               (Text)    8xMsK91tEja5hzhBtjqDIgCP0423
//   ORIGEN                  (Text, opcional) https://pipegames.com.co
//
// Addi (pago a cuotas), opcional:
//   ADDI_CLIENT_ID / ADDI_CLIENT_SECRET   (Secret)  credenciales de operación
//   ADDI_NOTI_USER / ADDI_NOTI_PASS       (Secret)  credenciales de notificación (Basic Auth del aviso de Addi)
//   ADDI_AMBIENTE                         (Text, opcional) "produccion" (por defecto) o "pruebas"
//   FIREBASE_SA                           (Secret)  JSON de la cuenta de servicio de Firebase (para marcar pagado)
// Bold (pago con tarjeta por link), opcional:
//   BOLD_API_KEY            (Secret)  Llave de identidad de Bold (Integraciones → Llaves → Botón de pagos)
//   BOLD_SECRET             (Secret)  Llave secreta de Bold (firma de los avisos del webhook)
//   ANTHROPIC_API_KEY       (Secret)  Clave de la API de Claude (console.anthropic.com) para el generador de publicaciones
//   ANTHROPIC_MODEL         (Text, opcional) claude-sonnet-5-5
//
// El panel le envía { metodo, ruta, cuerpo } y el Worker lo reenvía a Skydropx con su token.

const BASE_POR_DEFECTO = "https://pro.skydropx.com/api/v1";
const RUTAS_PERMITIDAS = /^\/(quotations|shipments|carriers|orders|labels|pickups|trackings?|addresses|packagings?|protect)(\/[A-Za-z0-9_-]+)*(\?[A-Za-z0-9_=&.%-]*)?$/;

let tokenSkydropx = { valor: "", vence: 0, base: "" };

const Manejador = {
  async fetch(req, env, ctx) {
    const origenCfg = (env.ORIGEN || "https://pipegames.com.co").replace(/\/+$/, "");
    const origenReq = req.headers.get("Origin") || "";
    const origenOk = o => !!o && (o === origenCfg || /^https:\/\/(www\.)?pipegames\.com\.co$/.test(o));
    const origen = origenOk(origenReq) ? origenReq : origenCfg;
    const cors = {
      "Access-Control-Allow-Origin": origen,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type",
      "Access-Control-Max-Age": "86400"
    };
    const responder = (datos, estado = 200) => new Response(JSON.stringify(datos), { status: estado, headers: { ...cors, "Content-Type": "application/json; charset=utf-8" } });
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    const base = (env.SKYDROPX_BASE || BASE_POR_DEFECTO).replace(/\/+$/, "");
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/salud") {
      return responder({ ok: true, base, credenciales: !!(env.SKYDROPX_CLIENT_ID && env.SKYDROPX_CLIENT_SECRET), firebase: !!env.FIREBASE_PROJECT, admin: !!env.ADMIN_UID,
        addi: !!(env.ADDI_CLIENT_ID && env.ADDI_CLIENT_SECRET), addiAvisos: !!(env.ADDI_NOTI_USER && env.ADDI_NOTI_PASS), cuentaServicio: !!env.FIREBASE_SA,
        versionCotizador: "3-dane", opiniones: 1, visitas: 1, versionMati: "26-nov-sin-importacion", versionTomi: "10", preguntas: true, esperaWeb: 2, marketplace: true, versionAnto: "2-en-pausa", mlApi: 1, pedidos: 1, avisoCanceladasML: 1, avisoVentasML: 2, avisosRespaldo: 1, ventasViejas: 1, avisoVentasReintento: 1, netoML: "mp-1", falabella: !!(env.FALABELLA_USER_ID && env.FALABELLA_API_KEY), github: !!env.GITHUB_TOKEN, informesEquipo: "sábados 5:30 p. m.", esperaInstagram: !!env.CLAVE_AGENTE, novedades: !!env.BREVO_API_KEY, resenasGoogle: !!env.GOOGLE_PLACES_KEY, alertas: !!env.NTFY_TEMA, mercadoLibre: !!(env.ML_CLIENT_ID && env.ML_CLIENT_SECRET), sistecredito: scConfig(env) ? scConfig(env).modo + " · " + scConfig(env).origen : false });
    }
    // Aviso de Addi con el resultado del crédito (no lleva token de Firebase: se valida con Basic Auth)
    if (req.method === "POST" && url.pathname === "/addi/aviso") return avisoAddi(req, env, url);
    // Aviso de Bold (webhook) con el resultado del pago con tarjeta: se valida con la firma x-bold-signature
    if (req.method === "POST" && url.pathname === "/bold/aviso") return avisoBold(req, env, ctx);
    // Link corto para el cliente: /addi/ir?c=<reserva>.<código> → página de Addi
    if (req.method === "GET" && url.pathname === "/addi/ir") return irAddi(env, url);
    // Lista de espera desde el agente de Instagram (Pipe Bot): se valida con la clave compartida CLAVE_AGENTE
    if (req.method === "POST" && url.pathname === "/espera/instagram") return esperaInstagram(req, env, responder);
    // Lista de espera desde Pipe Bot del catálogo y del Centro de Mando (público, con protecciones)
    if (req.method === "POST" && url.pathname === "/espera/web") return esperaWeb(req, env, responder);
    // Novedades por correo: suscripción, confirmación y baja
    if (url.pathname.startsWith("/novedades/")) return novedadesRuta(req, env, url, responder);
    // Reseñas de Google para el catálogo
    if (req.method === "GET" && url.pathname === "/resenas") return resenasPublicas(env, responder);
    // Contador de visitas del catálogo (privado: solo lo ve Felipe) y opiniones de compradores
    if (req.method === "POST" && url.pathname === "/visita") { ctx.waitUntil(contarVisita(env, req).catch(() => {})); return responder({ ok: true }); }
    if (req.method === "POST" && url.pathname === "/opinion") return opinionNueva(req, env, responder);
    if (req.method === "GET" && url.pathname === "/opiniones") return opinionesPublicas(env, responder);
    // Mercado Libre (OAuth): conectar la cuenta y ver el estado
    if (req.method === "GET" && url.pathname.startsWith("/ml/")) return rutasML(req, env, url, responder);
    // Avisos (notificaciones) de Mercado Libre: se responde 200 de inmediato (Mercado Libre exige respuesta rápida)
    if (req.method === "POST" && url.pathname === "/ml/notificaciones") { ctx.waitUntil(avisoML(req, env).catch(e => alertaError(env, "Aviso de Mercado Libre", String(e && e.message || e)))); return new Response("ok", { status: 200 }); }
    // Pedidos de Mercado Libre y Falabella (para la sincronización de stock y para que el Excel los anote solo)
    if (url.pathname.startsWith("/sync/")) return rutasSync(req, env, url, responder, ctx);
    // Acceso de la sincronización de stock (GitHub Actions) a la API de Mercado Libre: con la clave CLAVE_AGENTE y solo rutas permitidas
    if (req.method === "POST" && url.pathname === "/ml/api") return proxyML(req, env, responder);
    // Ventas del Excel (privadas): la macro las envía con la clave CLAVE_AGENTE y quedan solo en Firebase
    if (req.method === "POST" && url.pathname === "/equipo/ventas") {
      if (!env.CLAVE_AGENTE || req.headers.get("X-Clave") !== env.CLAVE_AGENTE) return responder({ ok: false, error: "No autorizado" }, 401);
      try { return responder(await guardarVentas(env, await req.json())); }
      catch (e) { await alertaError(env, "Ventas del Excel", String(e.message || e)); return responder({ ok: false, error: String(e.message || e) }, 500); }
    }
    // Prueba de alertas: /alertas?clave=CLAVE_AGENTE envía una notificación y corre la revisión del panel en ese momento
    if (req.method === "GET" && url.pathname === "/alertas") {
      if (!env.CLAVE_AGENTE || url.searchParams.get("clave") !== env.CLAVE_AGENTE) return responder({ ok: false, error: "Agrega ?clave= con tu CLAVE_AGENTE" }, 401);
      await notificar(env, "Prueba de alertas del panel", "Si ves esto, las notificaciones del panel de despacho funcionan. 👍", 3, ["bell"]);
      try { return responder({ ok: true, ntfy: !!env.NTFY_TEMA, revision: await revisarPanel(env) }); }
      catch (e) { return responder({ ok: false, ntfy: !!env.NTFY_TEMA, error: String(e.message || e) }, 500); }
    }
    // Sistecrédito: link corto del cliente (crea la transacción al abrirlo) y aviso de cambios de estado
    // Diagnóstico público de la galería de Amazon (solo lectura directa, sin gastar consultas de Serper): /amazon-diag?asin=B0XXXXXXXX
    if (req.method === "GET" && url.pathname === "/amazon-diag") {
      const asin = String(url.searchParams.get("asin") || "").toUpperCase();
      if (!/^[A-Z0-9]{10}$/.test(asin)) return responder({ error: "asin no válido" }, 400);
      try { const r = await galeriaAmazon({}, "https://www.amazon.com/dp/" + asin, ""); return responder({ ok: true, via: r.via, diag: r.diag, fotos: r.imagenes.length, titulo: r.titulo }); }
      catch (e) { return responder({ ok: false, error: String(e.message || e) }); }
    }
    if (req.method === "GET" && url.pathname === "/sc/ir") return irSiste(req, env, url, ctx);
    if ((req.method === "POST" || req.method === "GET") && url.pathname === "/sc/aviso") return avisoSiste(req, env, url);
    // Prueba del cotizador desde el navegador: /cotizar?c=Girardot&d=Cundinamarca (muestra el detalle de Skydropx)
    if (req.method === "GET" && url.pathname === "/cotizar") return cotizarPublico({ ciudad: url.searchParams.get("c"), depto: url.searchParams.get("d"), detalle: true }, env, base, responder);
    if (req.method !== "POST") return responder({ error: "Método no permitido" }, 405);
    // Link de pago Bold para un saldo confirmado con tarjeta (página de saldo): el valor sale del saldo guardado
    if (url.pathname === "/bold/link") {
      if (!origenOk(origenReq)) return responder({ error: "Origen no permitido: " + origenReq }, 403);
      let b; try { b = await req.json(); } catch { return responder({ error: "Cuerpo inválido" }, 400); }
      try { return responder(await linkBold(String(b.c || ""), env)); }
      catch (e) { return responder({ error: String(e.message || e).slice(0, 300) }, 400); }
    }
    // Cotizador público (catálogo, link de saldo y datos de envío): solo cotiza, nunca crea guías
    if (url.pathname === "/cotizar") {
      if (!origenOk(origenReq)) return responder({ error: "Origen no permitido: " + origenReq }, 403);
      let b; try { b = await req.json(); } catch { return responder({ error: "Cuerpo inválido" }, 400); }
      return cotizarPublico(b, env, base, responder);
    }

    // 1) Solo la cuenta de despacho (token de Firebase verificado)
    try {
      const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
      await verificarFirebase(token, env);
    } catch (e) {
      return responder({ error: "No autorizado: " + (e.message || e) }, 401);
    }

    // 2) Reenviar a Skydropx
    let pedido;
    try { pedido = await req.json(); } catch { return responder({ error: "Cuerpo inválido" }, 400); }
    // Crear la solicitud de crédito en Addi (solo desde el panel, después de autorizar por WhatsApp)
    // Sistecrédito: comprueba que las llaves funcionan (el panel lo usa antes de enviar el link al cliente)
    if (String(pedido.metodo || "").toUpperCase() === "SC_PROBAR") {
      try { const cfg = scConfig(env); if (!cfg) throw new Error("faltan las llaves de Sistecrédito en el Worker"); await scHeaders(cfg); return responder({ ok: true, modo: cfg.modo, origen: cfg.origen }); }
      catch (e) { return responder({ error: "Sistecrédito: " + (e.message || e) }, 400); }
    }
    // Equipo Pipe Games: leer los informes y pedirle a Mati uno nuevo
    if (String(pedido.metodo || "").toUpperCase() === "EQUIPO_LEER") {
      try { return responder(await leerEquipo(env)); } catch (e) { return responder({ error: String(e.message || e) }, 500); }
    }
    if (String(pedido.metodo || "").toUpperCase() === "TOMI_GENERAR") {
      try { const tarea = correrTomi(env, true); ctx.waitUntil(tarea.catch(() => {})); return responder(await tarea); } catch (e) { return responder({ error: "Tomi: " + (e.message || e) }, 500); }
    }
    if (/^(OP|VIS)_/.test(String(pedido.metodo || "").toUpperCase())) {
      try { return responder(await opinionesAdmin(env, pedido)); } catch (e) { return responder({ error: String(e.message || e) }, 500); }
    }
    if (/^MKT_/.test(String(pedido.metodo || "").toUpperCase())) {
      try { return responder(await marketplace(env, pedido)); } catch (e) { return responder({ error: String(e.message || e) }, 500); }
    }
    if (String(pedido.metodo || "").toUpperCase() === "EQUIPO_PREGUNTAR") {
      try { return responder(await preguntarEquipo(env, pedido.quien, pedido.pregunta)); } catch (e) { return responder({ error: String(e.message || e) }, 500); }
    }
    if (String(pedido.metodo || "").toUpperCase() === "ANTO_GENERAR") {
      try { const tarea = correrAnto(env, true); ctx.waitUntil(tarea.catch(() => {})); return responder(await tarea); } catch (e) { return responder({ error: "Anto: " + (e.message || e) }, 500); }
    }
    if (String(pedido.metodo || "").toUpperCase() === "ANTO_BORRAR") {
      try { return responder(await borrarInforme(env, "anto", pedido.t)); } catch (e) { return responder({ error: String(e.message || e) }, 500); }
    }
    if (String(pedido.metodo || "").toUpperCase() === "TOMI_BORRAR") {
      try { return responder(await borrarInforme(env, "tomi", pedido.t)); } catch (e) { return responder({ error: String(e.message || e) }, 500); }
    }
    if (String(pedido.metodo || "").toUpperCase() === "MATI_BORRAR") {
      try { return responder(await borrarMati(env, pedido.t)); } catch (e) { return responder({ error: String(e.message || e) }, 500); }
    }
    if (String(pedido.metodo || "").toUpperCase() === "MATI_LLEGADA") {
      try { return responder(await llegadaMati(env, pedido.producto, pedido.consola, !!pedido.hecho)); } catch (e) { return responder({ error: String(e.message || e) }, 500); }
    }
    if (String(pedido.metodo || "").toUpperCase() === "MATI_CONFIRMAR") {
      try { return responder(await confirmarMati(env, pedido.clave, pedido.destino)); } catch (e) { return responder({ error: String(e.message || e) }, 500); }
    }
    if (String(pedido.metodo || "").toUpperCase() === "MATI_MARCAR") {
      try { return responder(await marcarMati(env, pedido.clave, !!pedido.hecho, pedido.cantidad)); } catch (e) { return responder({ error: String(e.message || e) }, 500); }
    }
    if (String(pedido.metodo || "").toUpperCase() === "MATI_GENERAR") {
      try { const tarea = correrMati(env, true); ctx.waitUntil(tarea.catch(() => {})); return responder(await tarea); } catch (e) { return responder({ error: "Mati: " + (e.message || e) }, 500); }
    }
    if (String(pedido.metodo || "").toUpperCase() === "ADDI_CREAR") {
      try { return responder(await crearAddi(pedido.pedido || {}, env, url)); }
      catch (e) { return responder({ error: "Addi: " + (e.message || e) }, 400); }
    }
    // El panel revisa los pagos con tarjeta pendientes (por si Bold no avisó por webhook)
    if (String(pedido.metodo || "").toUpperCase() === "BOLD_REVISAR") {
      const tokens = (Array.isArray(pedido.tokens) ? pedido.tokens : []).filter(t => /^[A-Z0-9]{18}$/.test(t)).slice(0, 15);
      const res = {};
      for (const t of tokens) { try { res[t] = await revisarBold(env, t); } catch (e) { res[t] = "error"; } }
      return responder({ estados: res });
    }
    // Abrir un link corto de Google Maps (maps.app.goo.gl) para leer las coordenadas del punto
    if (String(pedido.metodo || "").toUpperCase() === "EXPANDIR") {
      try { return responder({ url: await expandirMaps(String(pedido.url || "")) }); }
      catch (e) { return responder({ error: "No se pudo abrir el link: " + (e.message || e) }, 400); }
    }
    // Investigar un producto antes de redactar: resultados de Google (Serper) en español y en inglés, para que la IA
    // conozca la edición exacta (DLC, contenido adicional, Game-Key Card, mejoras de la consola…)
    if (String(pedido.metodo || "").toUpperCase() === "INVESTIGAR") {
      const q = String(pedido.q || "").replace(/\s+/g, " ").trim().slice(0, 140);
      if (!q || !env.SERPER_API_KEY) return responder({ contexto: "" });
      const buscar = async (consulta, hl, gl) => {
        const r = await fetch("https://google.serper.dev/search", { method: "POST", headers: { "X-API-KEY": env.SERPER_API_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ q: consulta, hl, gl, num: 10 }) });
        return r.ok ? r.json() : {};
      };
      try {
        const [es, en] = await Promise.all([buscar(q, "es", "co"), buscar(q + " edition includes DLC content", "en", "us")]);
        const lineas = [], vistos = new Set();
        for (const j of [es, en]) {
          const kg = j.knowledgeGraph; if (kg?.description) lineas.push("- " + (kg.title ? kg.title + ": " : "") + kg.description);
          if (j.answerBox?.snippet || j.answerBox?.answer) lineas.push("- " + (j.answerBox.snippet || j.answerBox.answer));
          for (const o of (j.organic || []).slice(0, 8)) {
            const k = (o.snippet || "").slice(0, 60); if (!o.snippet || vistos.has(k)) continue; vistos.add(k);
            let dom = ""; try { dom = new URL(o.link).hostname.replace(/^www\./, ""); } catch {}
            lineas.push("- " + (o.title || "") + " (" + dom + "): " + o.snippet);
          }
        }
        return responder({ contexto: lineas.join("\n").slice(0, 5000) });
      } catch (e) { return responder({ contexto: "" }); }
    }
    // Buscar imágenes de un juego: primero en Amazon y después en toda la web (Google Imágenes por Serper.dev,
    // secreto SERPER_API_KEY). Devuelve una lista corta con la URL de la imagen en su mayor tamaño.
    if (String(pedido.metodo || "").toUpperCase() === "BUSCAR_IMAGENES") {
      const q = String(pedido.q || "").replace(/\s+/g, " ").trim().slice(0, 120);
      if (!q) return responder({ error: "Escribe qué buscar" }, 400);
      if (!env.SERPER_API_KEY) return responder({ error: "Falta conectar la búsqueda de imágenes (secreto SERPER_API_KEY en el Worker)" }, 400);
      const buscar = async consulta => {
        const r = await fetch("https://google.serper.dev/images", { method: "POST", headers: { "X-API-KEY": env.SERPER_API_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ q: consulta, gl: "us", hl: "en", num: 20 }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error("Serper " + r.status + ": " + String(j.message || "").slice(0, 120));
        return (j.images || []).map(x => ({ url: grandeAmazon(String(x.imageUrl || "")), mini: String(x.thumbnailUrl || x.imageUrl || ""), titulo: String(x.title || "").slice(0, 120), fuente: String(x.domain || x.source || ""), w: Number(x.imageWidth) || 0, h: Number(x.imageHeight) || 0, pagina: String(x.link || "") })).filter(x => /^https:\/\//.test(x.url));
      };
      try {
        const amazon = await buscar(q + " site:amazon.com").catch(() => []);
        const web = await buscar(q + " cover").catch(e => { if (!amazon.length) throw e; return []; });
        const vistos = new Set(), lista = [];
        for (const x of [...amazon.map(x => ({ ...x, amazon: true })), ...web]) { const k = x.url.split("?")[0]; if (!vistos.has(k)) { vistos.add(k); lista.push(x); } }
        return responder({ imagenes: lista.slice(0, 36) });
      } catch (e) { return responder({ error: "No se pudo buscar: " + (e.message || e) }, 502); }
    }
    // Galería de un producto de Amazon (las fotos del anuncio, en orden y en tamaño original). Recibe el enlace del
    // producto o el nombre del juego (entonces busca el producto con Serper). Si Amazon no deja leer la página
    // desde el Worker, se lee a través de Serper (scrape).
    if (String(pedido.metodo || "").toUpperCase() === "AMAZON_GALERIA") {
      try { return responder(await galeriaAmazon(env, String(pedido.url || ""), String(pedido.q || ""))); }
      catch (e) { return responder({ error: String(e.message || e) }, 502); }
    }
    // Traer una imagen de otra página (el navegador no la deja leer directo): solo imágenes, máximo 15 MB
    if (String(pedido.metodo || "").toUpperCase() === "TRAER_IMAGEN") {
      const u = String(pedido.url || "");
      if (!/^https:\/\/[^\s]+$/.test(u)) return responder({ error: "Enlace no válido" }, 400);
      try {
        const r = await fetch(u, { headers: { "User-Agent": "Mozilla/5.0 (compatible; PipeGames/1.0)", Accept: "image/*" }, redirect: "follow" });
        const tipo = r.headers.get("content-type") || "";
        if (!r.ok || !/^image\/(jpeg|png|webp|gif|avif)/i.test(tipo)) return responder({ error: "Esa dirección no entregó una imagen (" + r.status + ")" }, 502);
        const buf = await r.arrayBuffer();
        if (buf.byteLength > 15 * 1024 * 1024) return responder({ error: "La imagen pesa más de 15 MB" }, 413);
        return new Response(buf, { headers: { ...cors, "Content-Type": tipo, "Cache-Control": "no-store" } });
      } catch (e) { return responder({ error: "No se pudo traer la imagen" }, 502); }
    }
    // Redactar textos y leer fotos de etiquetas con IA (Publicaciones, Pipe Bot y el panel de despacho).
    // Usa Claude si hay ANTHROPIC_API_KEY; si no, la IA gratuita de Cloudflare (binding "AI", cupo diario gratis).
    if (String(pedido.metodo || "").toUpperCase() === "REDACTAR") {
      const texto = String(pedido.prompt || "").slice(0, 12000);
      if (!texto) return responder({ error: "Falta el texto" }, 400);
      // Fotos opcionales (etiquetas de Mercado Libre / Falabella): hasta 4 JPEG o PNG en base64, máx. ~1,5 MB cada una
      const fotos = (Array.isArray(pedido.imagenes) ? pedido.imagenes : []).slice(0, 4)
        .filter(f => f && /^image\/(jpeg|png|webp)$/.test(f.tipo) && typeof f.datos === "string" && f.datos.length < 2100000);
      if (env.ANTHROPIC_API_KEY) {
        const contenido = fotos.length ? [...fotos.map(f => ({ type: "image", source: { type: "base64", media_type: f.tipo, data: f.datos } })), { type: "text", text: texto }] : texto;
        try {
          const r = await fetch("https://api.anthropic.com/v1/messages", {
            method: "POST",
            headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
            body: JSON.stringify({ model: env.ANTHROPIC_MODEL || "claude-sonnet-5-5", max_tokens: 6000, messages: [{ role: "user", content: contenido }] })
          });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) return responder({ error: "Claude respondió " + r.status + ": " + ((j.error && j.error.message) || "") }, 502);
          return responder({ texto: (j.content || []).filter(c => c.type === "text").map(c => c.text).join(""), ia: "claude" });
        } catch (e) {
          return responder({ error: "No se pudo hablar con Claude: " + (e.message || e) }, 502);
        }
      }
      if (!env.AI) return responder({ error: "Falta conectar la IA de Cloudflare al Worker (Settings → Bindings → Workers AI, nombre AI)" }, 500);
      try {
        return responder({ texto: await iaCloudflare(env, texto, fotos[0]), ia: "cloudflare" });
      } catch (e) {
        const m = String(e.message || e);
        return responder({ error: /neuron|quota|limit|429|capacity/i.test(m) ? "Se acabó el cupo gratis de IA de hoy; mañana se renueva" : "IA de Cloudflare: " + m }, 502);
      }
    }
    const metodo = String(pedido.metodo || "GET").toUpperCase();
    const ruta = String(pedido.ruta || "");
    if (!["GET", "POST", "PATCH"].includes(metodo)) return responder({ error: "Método no permitido" }, 400);
    if (!RUTAS_PERMITIDAS.test(ruta)) return responder({ error: "Ruta no permitida: " + ruta }, 400);
    if (!env.SKYDROPX_CLIENT_ID || !env.SKYDROPX_CLIENT_SECRET) return responder({ error: "Faltan las credenciales de Skydropx en el Worker" }, 500);

    try {
      let tk = await tokenDeSkydropx(env, base);
      let r = await llamar(base, ruta, metodo, pedido.cuerpo, tk);
      if (r.status === 401) { tokenSkydropx.vence = 0; tk = await tokenDeSkydropx(env, base); r = await llamar(base, ruta, metodo, pedido.cuerpo, tk); }
      const texto = await r.text();
      let datos; try { datos = JSON.parse(texto); } catch { datos = { texto }; }
      return responder({ estado: r.status, datos }, 200);
    } catch (e) {
      return responder({ error: "Error hablando con Skydropx: " + (e.message || e) }, 502);
    }
  }
};

// Errores no previstos: se avisan al celular (ntfy) y se dejan pasar como antes.
// Revisión del panel cada 5 minutos (Triggers → Cron: */5 * * * *): avisa solicitudes nuevas, pagos, entregas y novedades.
export default {
  async fetch(req, env, ctx) {
    try { return await Manejador.fetch(req, env, ctx); }
    catch (e) { ctx.waitUntil(alertaError(env, "Worker de Skydropx", new URL(req.url).pathname + ": " + String(e && e.message || e))); throw e; }
  },
  async scheduled(evento, env, ctx) {
    ctx.waitUntil(revisarPanel(env).catch(e => alertaError(env, "Revisión del panel", String(e && e.message || e))));
    // Novedades por correo: juegos nuevos, reingresos y preventas para los suscriptores
    ctx.waitUntil(revisarNovedades(env).catch(e => alertaError(env, "Novedades por correo", String(e && e.message || e))));
    // Reseñas de Google: se actualizan una vez al día
    ctx.waitUntil(actualizarResenasGoogle(env).catch(e => alertaError(env, "Reseñas de Google", String(e && e.message || e))));
    // Pedidos nuevos de Mercado Libre y Falabella (respaldo de los avisos; la sincronización de stock los descuenta en la otra plataforma)
    // (va antes que Skydropx y no a la vez: comparten el cupo de consultas de cada corrida y el aviso de una venta se perdía)
    ctx.waitUntil(revisarPedidos(env).catch(e => alertaError(env, "Revisión de pedidos", String(e && e.message || e)))
      .then(() => revisarSkydropx(env)).catch(e => {
        const m = String(e && e.message || e), hora = new Date(Date.now() - 5 * 3600e3).getUTCHours();
        // 429 = "vas muy rápido": sigue solo en la próxima corrida; solo se avisa si a las 8 p. m. aún no ha terminado
        if (/^Skydropx 429/.test(m) && hora < 20) return;
        return alertaError(env, "Envíos de Skydropx", m.replace(/\/shipments\/[0-9a-f-]{20,}/i, "/shipments/…"));
      }));
    // Envíos nacionales de Skydropx (Envía, Interrapidísimo): despachados y entregados para el Excel (1 vez al día, 4:00 p. m.)
    // Entregas directas del panel de despacho (Bogotá, Chía y Soacha): para el Excel 1 vez al día, 9:30 p. m.
    ctx.waitUntil(revisarEntregasLocales(env).catch(e => alertaError(env, "Entregas del panel", String(e && e.message || e))));
    // Falabella no deja leer pedidos desde Cloudflare: cada 5 minutos se le pide a GitHub que los lea
    // (el horario propio de GitHub es poco confiable: a veces pasa más de una hora sin correr)
    if (env.GITHUB_TOKEN) ctx.waitUntil(fetch("https://api.github.com/repos/pipegamess/Pipe-Games/dispatches", { method: "POST",
      headers: { Authorization: "Bearer " + env.GITHUB_TOKEN, Accept: "application/vnd.github+json", "User-Agent": "pipe-games-worker" },
      body: JSON.stringify({ event_type: "revisar-falabella" }) }).catch(() => {}));
    const bog = new Date(Date.now() - 5 * 3600000);
    // Equipo: todos los informes los sábados desde las 5:30 p. m. (hora Colombia)
    const sabadoTarde = bog.getUTCDay() === 6 && bog.getUTCHours() * 60 + bog.getUTCMinutes() >= 17 * 60 + 30;
    // Anto en pausa hasta conectar Mercado Libre (para reactivarla, quitar el "false &&")
    if (false && sabadoTarde) ctx.waitUntil(correrAnto(env, false).catch(e => alertaError(env, "Informe de Anto", String(e && e.message || e))));
    // Tomi y Mati desactivados para ahorrar saldo de Claude (para reactivarlos, quitar el "false &&")
    if (false && sabadoTarde) ctx.waitUntil(correrTomi(env, false).catch(e => alertaError(env, "Informe de Tomi", String(e && e.message || e))));
    if (false && sabadoTarde) ctx.waitUntil(correrMati(env, false).catch(e => alertaError(env, "Informe de Mati", String(e && e.message || e))));
  }
};

/* ---------- Cotizador público: valor del envío a municipios sin tarifa fija ---------- */
// Remitente guardado en el panel (Conexión y datos del remitente). Se lee con la cuenta de servicio y se guarda 1 hora.
let remitenteCache = { t: 0, v: null };
async function origenesRemitente(env) {
  if (!remitenteCache.v || Date.now() - remitenteCache.t > 3600e3) {
    let rem = {}, variante = 0;
    try {
      if (env.FIREBASE_SA) {
        const tk = await tokenServicio(env);
        const ruta = "projects/" + env.FIREBASE_PROJECT + "/databases/(default)/documents/usuarios/" + env.ADMIN_UID + "?mask.fieldPaths=skydropx";
        const d = await (await fetch("https://firestore.googleapis.com/v1/" + ruta, { headers: { Authorization: "Bearer " + tk } })).json();
        const sk = d?.fields?.skydropx?.mapValue?.fields || {}, r = sk.remitente?.mapValue?.fields || {};
        const sv = k => r[k]?.stringValue || "";
        rem = { ciudad: sv("ciudad"), depto: sv("depto"), barrio: sv("barrio"), cp: sv("cp") };
        variante = Number(sk.variante?.integerValue || 0);
      }
    } catch {}
    remitenteCache = { t: Date.now(), v: { rem, variante } };
  }
  const { rem, variante } = remitenteCache.v;
  const sinT = t => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const c = sinT(rem.ciudad || "Bogota"), dp = sinT(rem.depto || "Cundinamarca"), esBog = /^bogota/i.test(c), barrio = sinT(rem.barrio), cp = String(rem.cp || "").replace(/\D/g, "");
  // Las mismas formas (y en el mismo orden) que usa el panel para cotizar
  const l = esBog ? [["Cundinamarca", "Bogota"], ["Bogota D.C.", "Bogota"], ["Bogota, D.C.", "Bogota, D.C."], ["Distrito Capital", "Bogota"], ["Bogota", "Bogota"], [dp, c]] : [[dp, c], [dp, c.split(",")[0]]];
  const vistos = new Set(), formas = l.filter(([a, b]) => { const k = a + "|" + b; if (vistos.has(k)) return false; vistos.add(k); return true; });
  const dir = (a1, a2, conCp) => ({ country_code: "co", ...(conCp ? { postal_code: cp } : {}), area_level1: a1, area_level2: a2, area_level3: barrio || a2 });
  const todas = [...(cp ? formas.map(([a, b]) => dir(a, b, true)) : []), ...formas.map(([a, b]) => dir(a, b, false)), ...(cp ? [] : formas.map(([a, b]) => ({ ...dir(a, b, false), postal_code: "110911" })))];
  // Primero la forma que ya funcionó en el panel
  const i = Math.min(Math.max(variante, 0), todas.length - 1);
  return [todas[i], ...todas.filter((_, j) => j !== i)];
}
// Cotiza un sobre de videojuego (22×19×4 cm, 1 kg, valor $50.000) desde Bogotá con Envía e Interrapidísimo.
// Devuelve la tarifa más barata de cada una; el catálogo la redondea a los mil de arriba.
const cacheCot = new Map();
let origenCotOK = null;
// Código DANE de cada municipio del catálogo ("municipio|departamento" sin tildes → código). Skydropx acepta
// el código postal DANE + "000" (ej. Bello 05088 → 05088000) cuando no reconoce el nombre (ej. San Andrés).
const DANE_MUNI = {"leticia|amazonas":"91001","puerto narino|amazonas":"91540","abejorral|antioquia":"05002","abriaqui|antioquia":"05004","alejandria|antioquia":"05021","amaga|antioquia":"05030","amalfi|antioquia":"05031","andes|antioquia":"05034","angelopolis|antioquia":"05036","angostura|antioquia":"05038","anori|antioquia":"05040","anza|antioquia":"05044","apartado|antioquia":"05045","arboletes|antioquia":"05051","argelia|antioquia":"05055","armenia|antioquia":"05059","barbosa|antioquia":"05079","bello|antioquia":"05088","belmira|antioquia":"05086","betania|antioquia":"05091","betulia|antioquia":"05093","briceno|antioquia":"05107","buritica|antioquia":"05113","caceres|antioquia":"05120","caicedo|antioquia":"05125","caldas|antioquia":"05129","campamento|antioquia":"05134","canasgordas|antioquia":"05138","caracoli|antioquia":"05142","caramanta|antioquia":"05145","carepa|antioquia":"05147","carolina del principe|antioquia":"05150","caucasia|antioquia":"05154","chigorodo|antioquia":"05172","cisneros|antioquia":"05190","ciudad bolivar|antioquia":"05101","cocorna|antioquia":"05197","concepcion|antioquia":"05206","concordia|antioquia":"05209","copacabana|antioquia":"05212","dabeiba|antioquia":"05234","donmatias|antioquia":"05237","ebejico|antioquia":"05240","el bagre|antioquia":"05250","el carmen de viboral|antioquia":"05148","el santuario|antioquia":"05697","entrerrios|antioquia":"05264","envigado|antioquia":"05266","fredonia|antioquia":"05282","frontino|antioquia":"05284","giraldo|antioquia":"05306","girardota|antioquia":"05308","gomez plata|antioquia":"05310","granada|antioquia":"05313","guadalupe|antioquia":"05315","guarne|antioquia":"05318","guatape|antioquia":"05321","heliconia|antioquia":"05347","hispania|antioquia":"05353","itagui|antioquia":"05360","ituango|antioquia":"05361","jardin|antioquia":"05364","jerico|antioquia":"05368","la ceja|antioquia":"05376","la estrella|antioquia":"05380","la pintada|antioquia":"05390","la union|antioquia":"05400","liborina|antioquia":"05411","maceo|antioquia":"05425","marinilla|antioquia":"05440","medellin|antioquia":"05001","montebello|antioquia":"05467","murindo|antioquia":"05475","mutata|antioquia":"05480","narino|antioquia":"05483","nechi|antioquia":"05495","necocli|antioquia":"05490","olaya|antioquia":"05501","peque|antioquia":"05543","pueblorrico|antioquia":"05576","puerto berrio|antioquia":"05579","puerto nare|antioquia":"05585","puerto triunfo|antioquia":"05591","remedios|antioquia":"05604","rionegro|antioquia":"05615","sabanalarga|antioquia":"05628","sabaneta|antioquia":"05631","salgar|antioquia":"05642","san andres de cuerquia|antioquia":"05647","san carlos|antioquia":"05649","san francisco|antioquia":"05652","san jeronimo|antioquia":"05656","san jose de la montana|antioquia":"05658","san juan de uraba|antioquia":"05659","san luis|antioquia":"05660","san pedro de uraba|antioquia":"05665","san pedro de los milagros|antioquia":"05664","san rafael|antioquia":"05667","san roque|antioquia":"05670","san vicente|antioquia":"05674","santa barbara|antioquia":"05679","santa fe de antioquia|antioquia":"05042","santa rosa de osos|antioquia":"05686","santo domingo|antioquia":"05690","segovia|antioquia":"05736","sonson|antioquia":"05756","sopetran|antioquia":"05761","tamesis|antioquia":"05789","taraza|antioquia":"05790","tarso|antioquia":"05792","titiribi|antioquia":"05809","toledo|antioquia":"05819","turbo|antioquia":"05837","uramita|antioquia":"05842","urrao|antioquia":"05847","valdivia|antioquia":"05854","valparaiso|antioquia":"05856","vegachi|antioquia":"05858","venecia|antioquia":"05861","vigia del fuerte|antioquia":"05873","yali|antioquia":"05885","yarumal|antioquia":"05887","yolombo|antioquia":"05890","yondo|antioquia":"05893","zaragoza|antioquia":"05895","arauca|arauca":"81001","arauquita|arauca":"81065","cravo norte|arauca":"81220","fortul|arauca":"81300","puerto rondon|arauca":"81591","saravena|arauca":"81736","tame|arauca":"81794","baranoa|atlantico":"08078","barranquilla|atlantico":"08001","campo de la cruz|atlantico":"08137","candelaria|atlantico":"08141","galapa|atlantico":"08296","juan de acosta|atlantico":"08372","luruaco|atlantico":"08421","malambo|atlantico":"08433","manati|atlantico":"08436","palmar de varela|atlantico":"08520","piojo|atlantico":"08549","polonuevo|atlantico":"08558","ponedera|atlantico":"08560","puerto colombia|atlantico":"08573","repelon|atlantico":"08606","sabanagrande|atlantico":"08634","sabanalarga|atlantico":"08638","santa lucia|atlantico":"08675","santo tomas|atlantico":"08685","soledad|atlantico":"08758","suan|atlantico":"08770","tubara|atlantico":"08832","usiacuri|atlantico":"08849","achi|bolivar":"13006","altos del rosario|bolivar":"13030","arenal|bolivar":"13042","arjona|bolivar":"13052","arroyohondo|bolivar":"13062","barranco de loba|bolivar":"13074","calamar|bolivar":"13140","cantagallo|bolivar":"13160","cartagena de indias|bolivar":"13001","cicuco|bolivar":"13188","clemencia|bolivar":"13222","cordoba|bolivar":"13212","el carmen de bolivar|bolivar":"13244","el guamo|bolivar":"13248","el penon|bolivar":"13268","hatillo de loba|bolivar":"13300","magangue|bolivar":"13430","mahates|bolivar":"13433","margarita|bolivar":"13440","maria la baja|bolivar":"13442","montecristo|bolivar":"13458","morales|bolivar":"13473","norosi|bolivar":"13490","pinillos|bolivar":"13549","regidor|bolivar":"13580","rio viejo|bolivar":"13600","san cristobal|bolivar":"13620","san estanislao|bolivar":"13647","san fernando|bolivar":"13650","san jacinto del cauca|bolivar":"13655","san jacinto|bolivar":"13654","san juan nepomuceno|bolivar":"13657","san martin de loba|bolivar":"13667","san pablo|bolivar":"13670","santa catalina|bolivar":"13673","santa rosa|bolivar":"13683","santa rosa del sur|bolivar":"13688","simiti|bolivar":"13744","soplaviento|bolivar":"13760","talaigua nuevo|bolivar":"13780","tiquisio|bolivar":"13810","turbaco|bolivar":"13836","turbana|bolivar":"13838","villanueva|bolivar":"13873","zambrano|bolivar":"13894","almeida|boyaca":"15022","aquitania|boyaca":"15047","arcabuco|boyaca":"15051","belen|boyaca":"15087","berbeo|boyaca":"15090","beteitiva|boyaca":"15092","boavita|boyaca":"15097","boyaca|boyaca":"15104","briceno|boyaca":"15106","buenavista|boyaca":"15109","busbanza|boyaca":"15114","caldas|boyaca":"15131","campohermoso|boyaca":"15135","cerinza|boyaca":"15162","chinavita|boyaca":"15172","chiquinquira|boyaca":"15176","chiquiza|boyaca":"15232","chiscas|boyaca":"15180","chita|boyaca":"15183","chitaraque|boyaca":"15185","chivata|boyaca":"15187","chivor|boyaca":"15236","cienega|boyaca":"15189","combita|boyaca":"15204","coper|boyaca":"15212","corrales|boyaca":"15215","covarachia|boyaca":"15218","cubara|boyaca":"15223","cucaita|boyaca":"15224","cuitiva|boyaca":"15226","duitama|boyaca":"15238","el cocuy|boyaca":"15244","el espino|boyaca":"15248","firavitoba|boyaca":"15272","floresta|boyaca":"15276","gachantiva|boyaca":"15293","gameza|boyaca":"15296","garagoa|boyaca":"15299","guacamayas|boyaca":"15317","guateque|boyaca":"15322","guayata|boyaca":"15325","guican|boyaca":"15332","iza|boyaca":"15362","jenesano|boyaca":"15367","jerico|boyaca":"15368","la capilla|boyaca":"15380","la uvita|boyaca":"15403","la victoria|boyaca":"15401","labranzagrande|boyaca":"15377","macanal|boyaca":"15425","maripi|boyaca":"15442","miraflores|boyaca":"15455","mongua|boyaca":"15464","mongui|boyaca":"15466","moniquira|boyaca":"15469","motavita|boyaca":"15476","muzo|boyaca":"15480","nobsa|boyaca":"15491","nuevo colon|boyaca":"15494","oicata|boyaca":"15500","otanche|boyaca":"15507","pachavita|boyaca":"15511","paez|boyaca":"15514","paipa|boyaca":"15516","pajarito|boyaca":"15518","panqueba|boyaca":"15522","pauna|boyaca":"15531","paya|boyaca":"15533","paz del rio|boyaca":"15537","pesca|boyaca":"15542","pisba|boyaca":"15550","puerto boyaca|boyaca":"15572","quipama|boyaca":"15580","ramiriqui|boyaca":"15599","raquira|boyaca":"15600","rondon|boyaca":"15621","saboya|boyaca":"15632","sachica|boyaca":"15638","samaca|boyaca":"15646","san eduardo|boyaca":"15660","san jose de pare|boyaca":"15664","san luis de gaceno|boyaca":"15667","san mateo|boyaca":"15673","san miguel de sema|boyaca":"15676","san pablo de borbur|boyaca":"15681","santa maria|boyaca":"15690","santa rosa de viterbo|boyaca":"15693","santa sofia|boyaca":"15696","santana|boyaca":"15686","sativanorte|boyaca":"15720","sativasur|boyaca":"15723","siachoque|boyaca":"15740","soata|boyaca":"15753","socha|boyaca":"15757","socota|boyaca":"15755","sogamoso|boyaca":"15759","somondoco|boyaca":"15761","sora|boyaca":"15762","soraca|boyaca":"15764","sotaquira|boyaca":"15763","susacon|boyaca":"15774","sutamarchan|boyaca":"15776","sutatenza|boyaca":"15778","tasco|boyaca":"15790","tenza|boyaca":"15798","tibana|boyaca":"15804","tibasosa|boyaca":"15806","tinjaca|boyaca":"15808","tipacoque|boyaca":"15810","toca|boyaca":"15814","togui|boyaca":"15816","topaga|boyaca":"15820","tota|boyaca":"15822","tunja|boyaca":"15001","tunungua|boyaca":"15832","turmeque|boyaca":"15835","tuta|boyaca":"15837","tutaza|boyaca":"15839","umbita|boyaca":"15842","ventaquemada|boyaca":"15861","villa de leyva|boyaca":"15407","viracacha|boyaca":"15879","zetaquira|boyaca":"15897","aguadas|caldas":"17013","anserma|caldas":"17042","aranzazu|caldas":"17050","belalcazar|caldas":"17088","chinchina|caldas":"17174","filadelfia|caldas":"17272","la dorada|caldas":"17380","la merced|caldas":"17388","manizales|caldas":"17001","manzanares|caldas":"17433","marmato|caldas":"17442","marquetalia|caldas":"17444","marulanda|caldas":"17446","neira|caldas":"17486","norcasia|caldas":"17495","pacora|caldas":"17513","palestina|caldas":"17524","pensilvania|caldas":"17541","riosucio|caldas":"17614","risaralda|caldas":"17616","salamina|caldas":"17653","samana|caldas":"17662","san jose|caldas":"17665","supia|caldas":"17777","victoria|caldas":"17867","villamaria|caldas":"17873","viterbo|caldas":"17877","albania|caqueta":"18029","belen de los andaquies|caqueta":"18094","cartagena del chaira|caqueta":"18150","curillo|caqueta":"18205","el doncello|caqueta":"18247","el paujil|caqueta":"18256","florencia|caqueta":"18001","la montanita|caqueta":"18410","milan|caqueta":"18460","morelia|caqueta":"18479","puerto rico|caqueta":"18592","san jose del fragua|caqueta":"18610","san vicente del caguan|caqueta":"18753","solano|caqueta":"18756","solita|caqueta":"18785","valparaiso|caqueta":"18860","aguazul|casanare":"85010","chameza|casanare":"85015","hato corozal|casanare":"85125","la salina|casanare":"85136","mani|casanare":"85139","monterrey|casanare":"85162","nunchia|casanare":"85225","orocue|casanare":"85230","paz de ariporo|casanare":"85250","pore|casanare":"85263","recetor|casanare":"85279","sabanalarga|casanare":"85300","sacama|casanare":"85315","san luis de palenque|casanare":"85325","tamara|casanare":"85400","tauramena|casanare":"85410","trinidad|casanare":"85430","villanueva|casanare":"85440","yopal|casanare":"85001","almaguer|cauca":"19022","argelia|cauca":"19050","balboa|cauca":"19075","bolivar|cauca":"19100","buenos aires|cauca":"19110","cajibio|cauca":"19130","caldono|cauca":"19137","caloto|cauca":"19142","corinto|cauca":"19212","el tambo|cauca":"19256","florencia|cauca":"19290","guachene|cauca":"19300","guapi|cauca":"19318","inza|cauca":"19355","jambalo|cauca":"19364","la sierra|cauca":"19392","la vega|cauca":"19397","lopez de micay|cauca":"19418","mercaderes|cauca":"19450","miranda|cauca":"19455","morales|cauca":"19473","padilla|cauca":"19513","paez|cauca":"19517","patia|cauca":"19532","piamonte|cauca":"19533","piendamo|cauca":"19548","popayan|cauca":"19001","puerto tejada|cauca":"19573","purace|cauca":"19585","rosas|cauca":"19622","san sebastian|cauca":"19693","santa rosa|cauca":"19701","santander de quilichao|cauca":"19698","silvia|cauca":"19743","sotara|cauca":"19760","suarez|cauca":"19780","sucre|cauca":"19785","timbio|cauca":"19807","timbiqui|cauca":"19809","toribio|cauca":"19821","totoro|cauca":"19824","villa rica|cauca":"19845","aguachica|cesar":"20011","agustin codazzi|cesar":"20013","astrea|cesar":"20032","becerril|cesar":"20045","bosconia|cesar":"20060","chimichagua|cesar":"20175","chiriguana|cesar":"20178","curumani|cesar":"20228","el copey|cesar":"20238","el paso|cesar":"20250","gamarra|cesar":"20295","gonzalez|cesar":"20310","la gloria cesar|cesar":"20383","la jagua de ibirico|cesar":"20400","la paz|cesar":"20621","manaure balcon del cesar|cesar":"20443","pailitas|cesar":"20517","pelaya|cesar":"20550","pueblo bello|cesar":"20570","rio de oro|cesar":"20614","san alberto|cesar":"20710","san diego|cesar":"20750","san martin|cesar":"20770","tamalameque|cesar":"20787","valledupar|cesar":"20001","acandi|choco":"27006","alto baudo|choco":"27025","bagado|choco":"27073","bahia solano|choco":"27075","bajo baudo|choco":"27077","bojaya|choco":"27099","canton de san pablo|choco":"27135","certegui|choco":"27160","condoto|choco":"27205","el carmen de atrato|choco":"27245","el carmen del darien|choco":"27150","istmina|choco":"27361","jurado|choco":"27372","litoral de san juan|choco":"27250","lloro|choco":"27413","medio atrato|choco":"27425","medio baudo|choco":"27430","medio san juan|choco":"27450","novita|choco":"27491","nuqui|choco":"27495","quibdo|choco":"27001","rio iro|choco":"27580","rio quito|choco":"27600","riosucio|choco":"27615","san jose del palmar|choco":"27660","sipi|choco":"27745","tado|choco":"27787","union panamericana|choco":"27810","unguia|choco":"27800","agua de dios|cundinamarca":"25001","alban|cundinamarca":"25019","anapoima|cundinamarca":"25035","anolaima|cundinamarca":"25040","apulo|cundinamarca":"25599","arbelaez|cundinamarca":"25053","beltran|cundinamarca":"25086","bituima|cundinamarca":"25095","bogota|cundinamarca":"11001","bojaca|cundinamarca":"25099","cabrera|cundinamarca":"25120","cachipay|cundinamarca":"25123","cajica|cundinamarca":"25126","caparrapi|cundinamarca":"25148","caqueza|cundinamarca":"25151","carmen de carupa|cundinamarca":"25154","chaguani|cundinamarca":"25168","chia|cundinamarca":"25175","chipaque|cundinamarca":"25178","choachi|cundinamarca":"25181","choconta|cundinamarca":"25183","cogua|cundinamarca":"25200","cota|cundinamarca":"25214","cucunuba|cundinamarca":"25224","el colegio|cundinamarca":"25245","el penon|cundinamarca":"25258","el rosal|cundinamarca":"25260","facatativa|cundinamarca":"25269","fomeque|cundinamarca":"25279","fosca|cundinamarca":"25281","funza|cundinamarca":"25286","fuquene|cundinamarca":"25288","fusagasuga|cundinamarca":"25290","gachala|cundinamarca":"25293","gachancipa|cundinamarca":"25295","gacheta|cundinamarca":"25297","gama|cundinamarca":"25299","girardot|cundinamarca":"25307","granada|cundinamarca":"25312","guacheta|cundinamarca":"25317","guaduas|cundinamarca":"25320","guasca|cundinamarca":"25322","guataqui|cundinamarca":"25324","guatavita|cundinamarca":"25326","guayabal de siquima|cundinamarca":"25328","guayabetal|cundinamarca":"25335","gutierrez|cundinamarca":"25339","jerusalen|cundinamarca":"25368","junin|cundinamarca":"25372","la calera|cundinamarca":"25377","la mesa|cundinamarca":"25386","la palma|cundinamarca":"25394","la pena|cundinamarca":"25398","la vega|cundinamarca":"25402","lenguazaque|cundinamarca":"25407","macheta|cundinamarca":"25426","madrid|cundinamarca":"25430","manta|cundinamarca":"25436","medina|cundinamarca":"25438","mosquera|cundinamarca":"25473","narino|cundinamarca":"25483","nemocon|cundinamarca":"25486","nilo|cundinamarca":"25488","nimaima|cundinamarca":"25489","nocaima|cundinamarca":"25491","pacho|cundinamarca":"25513","paime|cundinamarca":"25518","pandi|cundinamarca":"25524","paratebueno|cundinamarca":"25530","pasca|cundinamarca":"25535","puerto salgar|cundinamarca":"25572","puli|cundinamarca":"25580","quebradanegra|cundinamarca":"25592","quetame|cundinamarca":"25594","quipile|cundinamarca":"25596","ricaurte|cundinamarca":"25612","san antonio del tequendama|cundinamarca":"25645","san bernardo|cundinamarca":"25649","san cayetano|cundinamarca":"25653","san francisco|cundinamarca":"25658","san juan de rioseco|cundinamarca":"25662","sasaima|cundinamarca":"25718","sesquile|cundinamarca":"25736","sibate|cundinamarca":"25740","silvania|cundinamarca":"25743","simijaca|cundinamarca":"25745","soacha|cundinamarca":"25754","sopo|cundinamarca":"25758","subachoque|cundinamarca":"25769","suesca|cundinamarca":"25772","supata|cundinamarca":"25777","susa|cundinamarca":"25779","sutatausa|cundinamarca":"25781","tabio|cundinamarca":"25785","tausa|cundinamarca":"25793","tena|cundinamarca":"25797","tenjo|cundinamarca":"25799","tibacuy|cundinamarca":"25805","tibirita|cundinamarca":"25807","tocaima|cundinamarca":"25815","tocancipa|cundinamarca":"25817","topaipi|cundinamarca":"25823","ubala|cundinamarca":"25839","ubaque|cundinamarca":"25841","une|cundinamarca":"25845","utica|cundinamarca":"25851","venecia|cundinamarca":"25506","vergara|cundinamarca":"25862","viani|cundinamarca":"25867","villagomez|cundinamarca":"25871","villapinzon|cundinamarca":"25873","villeta|cundinamarca":"25875","viota|cundinamarca":"25878","yacopi|cundinamarca":"25885","zipacon|cundinamarca":"25898","zipaquira|cundinamarca":"25899","ayapel|cordoba":"23068","buenavista|cordoba":"23079","canalete|cordoba":"23090","cerete|cordoba":"23162","chima|cordoba":"23168","chinu|cordoba":"23182","cienaga de oro|cordoba":"23189","cotorra|cordoba":"23300","la apartada|cordoba":"23350","lorica|cordoba":"23417","los cordobas|cordoba":"23419","momil|cordoba":"23464","montelibano|cordoba":"23466","monteria|cordoba":"23001","monitos|cordoba":"23500","planeta rica|cordoba":"23555","pueblo nuevo|cordoba":"23570","puerto escondido|cordoba":"23574","puerto libertador|cordoba":"23580","purisima|cordoba":"23586","sahagun|cordoba":"23660","san andres de sotavento|cordoba":"23670","san antero|cordoba":"23672","san bernardo del viento|cordoba":"23675","san carlos|cordoba":"23678","san jose de ure|cordoba":"23682","san pelayo|cordoba":"23686","tierralta|cordoba":"23807","tuchin|cordoba":"23815","valencia|cordoba":"23855","inirida|guainia":"94001","calamar|guaviare":"95015","el retorno|guaviare":"95025","miraflores|guaviare":"95200","san jose del guaviare|guaviare":"95001","acevedo|huila":"41006","agrado|huila":"41013","aipe|huila":"41016","algeciras|huila":"41020","altamira|huila":"41026","baraya|huila":"41078","campoalegre|huila":"41132","colombia|huila":"41206","elias|huila":"41244","garzon|huila":"41298","gigante|huila":"41306","guadalupe|huila":"41319","hobo|huila":"41349","iquira|huila":"41357","isnos|huila":"41359","la argentina|huila":"41378","la plata|huila":"41396","nataga|huila":"41483","neiva|huila":"41001","oporapa|huila":"41503","paicol|huila":"41518","palermo|huila":"41524","palestina|huila":"41530","pitalito|huila":"41551","rivera|huila":"41615","saladoblanco|huila":"41660","san agustin|huila":"41668","santa maria|huila":"41676","suaza|huila":"41770","tarqui|huila":"41791","tello|huila":"41799","teruel|huila":"41801","tesalia|huila":"41797","timana|huila":"41807","villavieja|huila":"41872","yaguara|huila":"41885","albania|la guajira":"44035","barrancas|la guajira":"44078","dibulla|la guajira":"44090","distraccion|la guajira":"44098","el molino|la guajira":"44110","fonseca|la guajira":"44279","hatonuevo|la guajira":"44378","la jagua del pilar|la guajira":"44420","maicao|la guajira":"44430","manaure|la guajira":"44560","riohacha|la guajira":"44001","san juan del cesar|la guajira":"44650","uribia|la guajira":"44847","urumita|la guajira":"44855","villanueva|la guajira":"44874","algarrobo|magdalena":"47030","aracataca|magdalena":"47053","ariguani|magdalena":"47058","cerro de san antonio|magdalena":"47161","chibolo|magdalena":"47170","cienaga|magdalena":"47189","concordia|magdalena":"47205","el banco|magdalena":"47245","el pinon|magdalena":"47258","el reten|magdalena":"47268","fundacion|magdalena":"47288","guamal|magdalena":"47318","nueva granada|magdalena":"47460","pedraza|magdalena":"47541","pijino del carmen|magdalena":"47545","pivijay|magdalena":"47551","plato|magdalena":"47555","pueblo viejo|magdalena":"47570","remolino|magdalena":"47605","sabanas de san angel|magdalena":"47660","salamina|magdalena":"47675","san sebastian de buenavista|magdalena":"47692","san zenon|magdalena":"47703","santa ana|magdalena":"47707","santa barbara de pinto|magdalena":"47720","santa marta|magdalena":"47001","sitionuevo|magdalena":"47745","tenerife|magdalena":"47798","zapayan|magdalena":"47960","zona bananera|magdalena":"47980","acacias|meta":"50006","barranca de upia|meta":"50110","cabuyaro|meta":"50124","castilla la nueva|meta":"50150","cubarral|meta":"50223","cumaral|meta":"50226","el calvario|meta":"50245","el castillo|meta":"50251","el dorado|meta":"50270","fuente de oro|meta":"50287","granada|meta":"50313","guamal|meta":"50318","la macarena|meta":"50350","lejanias|meta":"50400","mapiripan|meta":"50325","mesetas|meta":"50330","puerto concordia|meta":"50450","puerto gaitan|meta":"50568","puerto lleras|meta":"50577","puerto lopez|meta":"50573","puerto rico|meta":"50590","restrepo|meta":"50606","san carlos de guaroa|meta":"50680","san juan de arama|meta":"50683","san juanito|meta":"50686","san martin|meta":"50689","villavicencio|meta":"50001","vista hermosa|meta":"50711","aldana|narino":"52022","ancuya|narino":"52036","arboleda|narino":"52051","barbacoas|narino":"52079","belen|narino":"52083","buesaco|narino":"52110","chachagui|narino":"52240","colon|narino":"52203","consaca|narino":"52207","contadero|narino":"52210","cordoba|narino":"52215","cuaspud|narino":"52224","cumbal|narino":"52227","cumbitara|narino":"52233","el charco|narino":"52250","el penol|narino":"52254","el rosario|narino":"52256","el tablon|narino":"52258","el tambo|narino":"52260","francisco pizarro|narino":"52520","funes|narino":"52287","guachucal|narino":"52317","guaitarilla|narino":"52320","gualmatan|narino":"52323","iles|narino":"52352","imues|narino":"52354","ipiales|narino":"52356","la cruz|narino":"52378","la florida|narino":"52381","la llanada|narino":"52385","la tola|narino":"52390","la union|narino":"52399","leiva|narino":"52405","linares|narino":"52411","los andes|narino":"52418","magui payan|narino":"52427","mallama|narino":"52435","mosquera|narino":"52473","narino|narino":"52480","olaya herrera|narino":"52490","ospina|narino":"52506","pasto|narino":"52001","policarpa|narino":"52540","potosi|narino":"52560","providencia|narino":"52565","puerres|narino":"52573","pupiales|narino":"52585","ricaurte|narino":"52612","roberto payan|narino":"52621","samaniego|narino":"52678","san bernardo|narino":"52685","san lorenzo|narino":"52687","san pablo|narino":"52693","san pedro de cartago|narino":"52694","sandona|narino":"52683","santa barbara|narino":"52696","santacruz|narino":"52699","sapuyes|narino":"52720","taminango|narino":"52786","tangua|narino":"52788","tuquerres|narino":"52838","yacuanquer|narino":"52885","abrego|norte de santander":"54003","arboledas|norte de santander":"54051","bochalema|norte de santander":"54099","bucarasica|norte de santander":"54109","cachira|norte de santander":"54128","cacota|norte de santander":"54125","chinacota|norte de santander":"54172","chitaga|norte de santander":"54174","convencion|norte de santander":"54206","cucutilla|norte de santander":"54223","durania|norte de santander":"54239","el carmen|norte de santander":"54245","el tarra|norte de santander":"54250","el zulia|norte de santander":"54261","gramalote|norte de santander":"54313","hacari|norte de santander":"54344","herran|norte de santander":"54347","la esperanza|norte de santander":"54385","la playa de belen|norte de santander":"54398","labateca|norte de santander":"54377","los patios|norte de santander":"54405","lourdes|norte de santander":"54418","mutiscua|norte de santander":"54480","ocana|norte de santander":"54498","pamplona|norte de santander":"54518","pamplonita|norte de santander":"54520","puerto santander|norte de santander":"54553","ragonvalia|norte de santander":"54599","salazar de las palmas|norte de santander":"54660","san calixto|norte de santander":"54670","san cayetano|norte de santander":"54673","santiago|norte de santander":"54680","sardinata|norte de santander":"54720","teorama|norte de santander":"54800","tibu|norte de santander":"54810","toledo|norte de santander":"54820","villa caro|norte de santander":"54871","villa del rosario|norte de santander":"54874","colon|putumayo":"86219","mocoa|putumayo":"86001","orito|putumayo":"86320","puerto asis|putumayo":"86568","puerto caicedo|putumayo":"86569","puerto guzman|putumayo":"86571","puerto leguizamo|putumayo":"86573","san francisco|putumayo":"86755","san miguel|putumayo":"86757","santiago|putumayo":"86760","sibundoy|putumayo":"86749","valle del guamuez|putumayo":"86865","villagarzon|putumayo":"86885","armenia|quindio":"63001","buenavista|quindio":"63111","calarca|quindio":"63130","circasia|quindio":"63190","cordoba|quindio":"63212","filandia|quindio":"63272","genova|quindio":"63302","la tebaida|quindio":"63401","montenegro|quindio":"63470","pijao|quindio":"63548","quimbaya|quindio":"63594","salento|quindio":"63690","apia|risaralda":"66045","balboa|risaralda":"66075","belen de umbria|risaralda":"66088","dosquebradas|risaralda":"66170","guatica|risaralda":"66318","la celia|risaralda":"66383","la virginia|risaralda":"66400","marsella|risaralda":"66440","mistrato|risaralda":"66456","pereira|risaralda":"66001","pueblo rico|risaralda":"66572","quinchia|risaralda":"66594","santa rosa de cabal|risaralda":"66682","santuario|risaralda":"66687","providencia y santa catalina islas|san andres y providencia":"88564","san andres|san andres y providencia":"88001","aguada|santander":"68013","albania|santander":"68020","aratoca|santander":"68051","barbosa|santander":"68077","barichara|santander":"68079","barrancabermeja|santander":"68081","betulia|santander":"68092","bolivar|santander":"68101","bucaramanga|santander":"68001","cabrera|santander":"68121","california|santander":"68132","capitanejo|santander":"68147","carcasi|santander":"68152","cepita|santander":"68160","cerrito|santander":"68162","charala|santander":"68167","charta|santander":"68169","chima|santander":"68176","chipata|santander":"68179","cimitarra|santander":"68190","concepcion|santander":"68207","confines|santander":"68209","contratacion|santander":"68211","coromoro|santander":"68217","curiti|santander":"68229","el carmen de chucuri|santander":"68235","el guacamayo|santander":"68245","el penon|santander":"68250","el playon|santander":"68255","encino|santander":"68264","enciso|santander":"68266","florian|santander":"68271","floridablanca|santander":"68276","galan|santander":"68296","gambita|santander":"68298","giron|santander":"68307","guaca|santander":"68318","guadalupe|santander":"68320","guapota|santander":"68322","guavata|santander":"68324","guepsa|santander":"68327","hato|santander":"68344","jesus maria|santander":"68368","jordan|santander":"68370","la belleza|santander":"68377","la paz|santander":"68397","landazuri|santander":"68385","lebrija|santander":"68406","los santos|santander":"68418","macaravita|santander":"68425","malaga|santander":"68432","matanza|santander":"68444","mogotes|santander":"68464","molagavita|santander":"68468","ocamonte|santander":"68498","oiba|santander":"68500","onzaga|santander":"68502","palmar|santander":"68522","palmas del socorro|santander":"68524","paramo|santander":"68533","piedecuesta|santander":"68547","pinchote|santander":"68549","puente nacional|santander":"68572","puerto parra|santander":"68573","puerto wilches|santander":"68575","rionegro|santander":"68615","sabana de torres|santander":"68655","san andres|santander":"68669","san benito|santander":"68673","san gil|santander":"68679","san joaquin|santander":"68682","san jose de miranda|santander":"68684","san miguel|santander":"68686","san vicente de chucuri|santander":"68689","santa barbara|santander":"68705","santa helena del opon|santander":"68720","simacota|santander":"68745","suaita|santander":"68770","sucre|santander":"68773","surata|santander":"68780","tona|santander":"68820","valle de san jose|santander":"68855","velez|santander":"68861","vetas|santander":"68867","villanueva|santander":"68872","zapatoca|santander":"68895","buenavista|sucre":"70110","caimito|sucre":"70124","chalan|sucre":"70230","coloso|sucre":"70204","corozal|sucre":"70215","covenas|sucre":"70221","el roble|sucre":"70233","galeras|sucre":"70235","guaranda|sucre":"70265","la union|sucre":"70400","los palmitos|sucre":"70418","majagual|sucre":"70429","morroa|sucre":"70473","ovejas|sucre":"70508","sampues|sucre":"70670","san benito abad|sucre":"70678","san juan de betulia|sucre":"70702","san marcos|sucre":"70708","san onofre|sucre":"70713","san pedro|sucre":"70717","sincelejo|sucre":"70001","sucre|sucre":"70771","alpujarra|tolima":"73024","alvarado|tolima":"73026","ambalema|tolima":"73030","anzoategui|tolima":"73043","armero|tolima":"73055","ataco|tolima":"73067","cajamarca|tolima":"73124","carmen de apicala|tolima":"73148","casabianca|tolima":"73152","chaparral|tolima":"73168","coello|tolima":"73200","coyaima|tolima":"73217","cunday|tolima":"73226","dolores|tolima":"73236","falan|tolima":"73270","flandes|tolima":"73275","fresno|tolima":"73283","guamo|tolima":"73319","herveo|tolima":"73347","honda|tolima":"73349","ibague|tolima":"73001","icononzo|tolima":"73352","lerida|tolima":"73408","libano|tolima":"73411","melgar|tolima":"73449","murillo|tolima":"73461","natagaima|tolima":"73483","ortega|tolima":"73504","palocabildo|tolima":"73520","piedras|tolima":"73547","planadas|tolima":"73555","prado|tolima":"73563","purificacion|tolima":"73585","rioblanco|tolima":"73616","roncesvalles|tolima":"73622","rovira|tolima":"73624","saldana|tolima":"73671","san antonio|tolima":"73675","san luis|tolima":"73678","santa isabel|tolima":"73686","suarez|tolima":"73770","valle de san juan|tolima":"73854","venadillo|tolima":"73861","villahermosa|tolima":"73870","villarrica|tolima":"73873","alcala|valle del cauca":"76020","andalucia|valle del cauca":"76036","ansermanuevo|valle del cauca":"76041","argelia|valle del cauca":"76054","bolivar|valle del cauca":"76100","buenaventura|valle del cauca":"76109","bugalagrande|valle del cauca":"76113","caicedonia|valle del cauca":"76122","cali|valle del cauca":"76001","calima|valle del cauca":"76126","candelaria|valle del cauca":"76130","cartago|valle del cauca":"76147","dagua|valle del cauca":"76233","el aguila|valle del cauca":"76243","el cairo|valle del cauca":"76246","el cerrito|valle del cauca":"76248","el dovio|valle del cauca":"76250","florida|valle del cauca":"76275","ginebra|valle del cauca":"76306","guacari|valle del cauca":"76318","la cumbre|valle del cauca":"76377","la union|valle del cauca":"76400","la victoria|valle del cauca":"76403","obando|valle del cauca":"76497","palmira|valle del cauca":"76520","pradera|valle del cauca":"76563","restrepo|valle del cauca":"76606","riofrio|valle del cauca":"76616","roldanillo|valle del cauca":"76622","san pedro|valle del cauca":"76670","sevilla|valle del cauca":"76736","toro|valle del cauca":"76823","trujillo|valle del cauca":"76828","tulua|valle del cauca":"76834","ulloa|valle del cauca":"76845","versalles|valle del cauca":"76863","vijes|valle del cauca":"76869","yotoco|valle del cauca":"76890","yumbo|valle del cauca":"76892","zarzal|valle del cauca":"76895","caruru|vaupes":"97161","mitu|vaupes":"97001","taraira|vaupes":"97666","cumaribo|vichada":"99773","la primavera|vichada":"99524","puerto carreno|vichada":"99001","santa rosalia|vichada":"99624","el penol|antioquia":"05541","el retiro|antioquia":"05607","mompos|bolivar":"13468","el atrato|choco":"27050","ubate|cundinamarca":"25843","el pital|huila":"41548","la uribe|meta":"50370","san jose de alban|narino":"52019","tumaco|narino":"52835","cucuta|norte de santander":"54001","santo domingo de silos|norte de santander":"54743","el socorro|santander":"68755","san antonio de palmito|sucre":"70523","since|sucre":"70742","tolu|sucre":"70820","tolu viejo|sucre":"70823","el espinal|tolima":"73268","mariquita|tolima":"73443","buga|valle del cauca":"76111","jamundi|valle del cauca":"76364"};
const claveDane = (c, d) => [c, d].map(v => String(v || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim()).join("|");   // la forma de la dirección de recogida que Skydropx ya aceptó (evita gastar intentos en cada cotización)
const CACHE_COT_URL = "https://cache.pipegames.local/cotizar/";
const ALIAS_DEPTO_W = { "valle del cauca": ["Valle"], "la guajira": ["Guajira"], "san andres y providencia": ["San Andres", "Archipielago de San Andres"], "norte de santander": ["N. de Santander"] };
async function cotizarPublico(b, env, base, responder) {
  const traza = [];
  const limpio = v => String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z .,()'-]/g, "").replace(/\s+/g, " ").trim().slice(0, 60);
  const ciudad = limpio(b.ciudad), depto = limpio(b.depto);
  if (ciudad.length < 2 || depto.length < 2) return responder({ error: "Falta la ciudad" }, 400);
  const k = (ciudad + "|" + depto).toLowerCase();
  const c = cacheCot.get(k); if (c && !b.detalle && Date.now() - c.t < 24 * 3600e3) return responder(c.r);
  // Caché compartido entre todas las copias del Worker (24 horas): Skydropx limita las cotizaciones por minuto
  const claveCache = new Request(CACHE_COT_URL + encodeURIComponent(k));
  if (!b.detalle) { try { const h = await caches.default.match(claveCache); if (h) { const r = await h.json(); cacheCot.set(k, { t: Date.now(), r }); return responder(r); } } catch {} }
  if (!env.SKYDROPX_CLIENT_ID || !env.SKYDROPX_CLIENT_SECRET) return responder({ error: "Faltan las credenciales de Skydropx en el Worker" }, 500);
  // Origen: el mismo remitente del panel (Firestore → skydropx.remitente), con las mismas formas que prueba el panel
  // Con código postal Skydropx reconoce Bogotá a la primera; sin él rechaza casi todas las formas
  const origenes0 = (await origenesRemitente(env)).sort((x, y) => (y.postal_code ? 1 : 0) - (x.postal_code ? 1 : 0));
  const igual = (a, b) => a && b && JSON.stringify(a) === JSON.stringify(b);
  const origenes = origenCotOK ? [origenCotOK, ...origenes0.filter(o => !igual(o, origenCotOK))] : origenes0;
  const deptos = [depto, ...(ALIAS_DEPTO_W[depto.toLowerCase()] || [])];
  const ciudades = [...new Set([ciudad, ciudad.replace(/\s*\(.*\)/, ""), ciudad.split(",")[0].trim()])];
  const destinos = []; deptos.forEach(d => ciudades.forEach(cc => destinos.push([d, cc])));
  // Si Skydropx no reconoce el nombre, se reintenta con el código postal DANE del municipio
  const dane = DANE_MUNI[claveDane(b.ciudad, b.depto)];
  if (dane) destinos.push([depto, ciudad, dane + "000"]);
  const paquete = { length: 22, width: 19, height: 4, weight: 1 }, valor = 50000;
  try {
    let tk = await tokenDeSkydropx(env, base), iO = 0, iD = 0, conCarriers = true, q = null;
    for (let intento = 0; intento < 24 && !q; intento++) {
      const of = origenes[Math.min(iO, origenes.length - 1)], [d1, d2, cpD] = destinos[Math.min(iD, destinos.length - 1)];
      const cuerpo = { quotation: { address_from: of, address_to: { country_code: "co", ...(cpD ? { postal_code: cpD } : {}), area_level1: d1, area_level2: d2, area_level3: d2 },
        parcels: [{ ...paquete, declared_amount: valor }], declared_amount: valor, ...(conCarriers ? { requested_carriers: ["envia", "interrapidisimo"] } : {}) } };
      let r = await llamar(base, "/quotations", "POST", cuerpo, tk);
      if (r.status === 401) { tokenSkydropx.vence = 0; tk = await tokenDeSkydropx(env, base); r = await llamar(base, "/quotations", "POST", cuerpo, tk); }
      // 429 = límite de solicitudes de Skydropx: se espera un momento y se reintenta (no cuenta como intento fallido)
      for (let espera = 1; r.status === 429 && espera <= 4; espera++) {
        traza.push({ intento, estado: 429, espera: espera * 2 });
        await new Promise(ok => setTimeout(ok, espera * 2000));
        r = await llamar(base, "/quotations", "POST", cuerpo, tk);
      }
      const j = await r.json().catch(() => ({}));
      const msg = JSON.stringify(j);
      traza.push({ intento, origen: [of.postal_code, of.area_level1, of.area_level2, of.area_level3].filter(Boolean).join("/"), destino: (cpD ? cpD + "/" : "") + d1 + "/" + d2, carriers: conCarriers, estado: r.status, respuesta: r.ok ? undefined : msg.slice(0, 300) });
      if (r.ok) { q = j; origenCotOK = of; break; }
      if (r.status !== 422) throw new Error("Skydropx respondió " + r.status);
      if (/requested_carriers/.test(msg) && conCarriers) { conCarriers = false; continue; }
      let avanzo = false;
      if (/address_from/.test(msg) && iO < origenes.length - 1) { iO++; avanzo = true; }
      else if (/address_from/.test(msg)) throw new Error("Skydropx no acepta la dirección de recogida: revisa ciudad, departamento y código postal del remitente en el panel");
      if (/address_to/.test(msg) && iD < destinos.length - 1) { iD++; avanzo = true; }
      if (!avanzo) throw new Error("Skydropx no reconoce " + ciudad + " - " + depto);
    }
    if (!q) throw new Error("Skydropx no aceptó la cotización");
    const id = q.id || q.data?.id;
    for (let i = 0; i < 12 && id && !(q.is_completed ?? q.data?.is_completed); i++) {
      await new Promise(ok => setTimeout(ok, 1200));
      const r = await llamar(base, "/quotations/" + id, "GET", null, tk);
      if (r.status === 429) { await new Promise(ok => setTimeout(ok, 2000)); continue; }
      q = await r.json().catch(() => q);
    }
    let rates = (q.rates || q.data?.rates || []).filter(x => x && +(x.total || x.amount) > 0 && !/no_coverage|not_applicable|error/i.test(x.status || ""));
    const de = x => String(x.provider_name || x.provider_display_name || "").toLowerCase().normalize("NFD").replace(/[^a-z]/g, "");
    // Por transportadora: las tarifas con "success: true" si las hay; si no, las que traen precio
    // (Interrapidísimo suele venir con precio y "success: false")
    const minimo = pref => { let l = rates.filter(x => de(x).startsWith(pref)); if (l.some(x => x.success === true)) l = l.filter(x => x.success === true);
      const v = l.map(x => Math.ceil(+(x.total || x.amount))); return v.length ? Math.min(...v) : null; };
    const res = { tarifas: { envia: minimo("envia"), inter: minimo("inter") } };
    if (res.tarifas.envia || res.tarifas.inter) {
      cacheCot.set(k, { t: Date.now(), r: res });
      try { await caches.default.put(claveCache, new Response(JSON.stringify(res), { headers: { "Content-Type": "application/json", "Cache-Control": "max-age=86400" } })); } catch {}
    }
    if (b.detalle) return responder({ ...res, completa: !!(q.is_completed ?? q.data?.is_completed), traza,
      tarifasSkydropx: (q.rates || q.data?.rates || []).map(x => ({ transportadora: x.provider_name || x.provider_display_name, servicio: x.provider_service_name, total: x.total || x.amount, estado: x.status, success: x.success })) });
    return responder(res);
  } catch (e) {
    return responder({ error: String(e.message || e).slice(0, 200), ...(b.detalle ? { traza } : {}) }, 502);
  }
}

// IA gratuita de Cloudflare (Workers AI). Con foto: modelo de visión; sin foto: modelo de texto.
const MODELO_VISION = "@cf/meta/llama-3.2-11b-vision-instruct";
const MODELO_TEXTO = "@cf/meta/llama-3.3-70b-instruct-fp8-fast";
async function galeriaAmazon(env, enlace, nombre) {
  let asin = (enlace.match(/\/(?:dp|gp\/product|product)\/([A-Z0-9]{10})(?:[/?]|$)/i) || [])[1];
  let titulo = "";
  if (!asin) {
    const q = (nombre || enlace).replace(/\s+/g, " ").trim().slice(0, 120);
    if (!q) throw new Error("Pega el enlace del producto de Amazon o escribe el juego");
    if (!env.SERPER_API_KEY) throw new Error("Para buscar por nombre falta el secreto SERPER_API_KEY; mientras tanto pega el enlace del producto de Amazon");
    const r = await fetch("https://google.serper.dev/search", { method: "POST", headers: { "X-API-KEY": env.SERPER_API_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ q: q + " site:amazon.com", gl: "us", hl: "en", num: 10 }) });
    const j = await r.json().catch(() => ({}));
    // Se escoge el resultado cuyo título (y enlace) se parece más a lo escrito, no simplemente el primero:
    // Google a veces pone primero otro juego de la misma consola
    const plano = t => String(t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ");
    const comunes = new Set("the and for with edition edicion nintendo switch playstation ps4 ps5 xbox series standard estandar juego game video videojuego version de del la el".split(" "));
    const claves = [...new Set(plano(q).split(" ").filter(w => w.length >= 2 && !comunes.has(w)))];
    const consola = /switch\s*2/i.test(q) ? /switch\s*2|switch-2/i : /switch/i.test(q) ? /switch/i : /ps5|playstation\s*5/i.test(q) ? /ps5|playstation[\s-]*5/i : /ps4|playstation\s*4/i.test(q) ? /ps4|playstation[\s-]*4/i : null;
    const candidatos = (j.organic || []).filter(x => /amazon\.com\/(?:.*\/)?dp\/[A-Z0-9]{10}/i.test(x.link || "")).map(x => {
      const t = plano(x.title + " " + decodeURIComponent(String(x.link).split("/dp/")[0]));
      const hechas = claves.filter(w => new RegExp("\\b" + w + "\\b").test(t)).length;
      return { x, hechas, puntos: hechas / Math.max(1, claves.length) + (consola && consola.test(x.title + " " + x.link) ? 0.25 : 0) };
    }).sort((a, b) => b.puntos - a.puntos);
    // Si se escribió la consola, el producto tiene que ser de esa consola
    const mejor = candidatos.find(c => !consola || consola.test(c.x.title + " " + c.x.link));
    if (!mejor || mejor.hechas < Math.min(claves.length, Math.max(1, Math.ceil(claves.length * 0.6)))) throw new Error("No encontré ese juego exacto en Amazon. Pega el enlace del producto de Amazon.");
    const hit = mejor.x;
    asin = hit.link.match(/\/dp\/([A-Z0-9]{10})/i)[1]; titulo = String(hit.title || "");
  }
  asin = asin.toUpperCase();
  const url = "https://www.amazon.com/dp/" + asin;
  // Extrae las fotos del anuncio: el bloque "colorImages" trae cada foto con su versión "hiRes" (la más grande)
  const deHtml = html => {
    const t = (html.match(/<span id="productTitle"[^>]*>([^<]+)</) || [])[1];
    if (t) titulo = t.trim();
    // Amazon lo escribe con comillas simples o dobles según la página: 'colorImages': { 'initial': [...] } o "colorImages":{"initial":[...]}
    const bloque = (html.match(/["']colorImages["']\s*:\s*\{\s*["']initial["']\s*:\s*(\[[\s\S]*?\])\s*\}/) || [])[1] || "";
    // Cada foto es un objeto {"hiRes": url|null, "thumb": …, "large": url}: se toma hiRes y, si no hay, large
    let fotos = bloque.split(/(?=\{\s*"hiRes")/).map(o => (o.match(/"hiRes"\s*:\s*"(https:[^"]+)"/) || o.match(/"large"\s*:\s*"(https:[^"]+)"/) || [])[1]).filter(Boolean);
    if (!fotos.length) fotos = [...html.matchAll(/"mainUrl"\s*:\s*"(https:[^"]+)"/g)].map(m => m[1]); // página móvil (imageGalleryData)
    if (!fotos.length) fotos = [...html.matchAll(/data-old-hires="(https:[^"]+)"/g)].map(m => m[1]);
    return fotos;
  };
  const limpiar = lista => {
    const vistas = new Set(), out = [];
    for (const u of lista) {
      const id = (u.match(/\/images\/I\/([A-Za-z0-9+%-]{8,})[._]/) || [])[1];
      if (!id || vistas.has(id)) continue; vistas.add(id);
      out.push({ url: grandeAmazon(u.replace(/\\u002F/g, "/")), mini: u.replace(/\._[A-Z0-9_,]+_\.(jpg|jpeg|png)$/i, "._AC_SX300_.$1"), titulo: titulo.slice(0, 120), fuente: "amazon.com", amazon: true });
    }
    return out;
  };
  let fotos = [], bloqueado = false, via = "amazon";
  const diag = [];
  const navegador = { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36", "Accept-Language": "en-US,en;q=0.9", Accept: "text/html,application/xhtml+xml" };
  const movil = { ...navegador, "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1" };
  // 1) Página de escritorio y 2) página móvil de Amazon, directo desde el Worker
  for (const [nombre, u, h] of [["escritorio", url + "?th=1&psc=1", navegador], ["movil", "https://www.amazon.com/gp/aw/d/" + asin, movil]]) {
    if (fotos.length) break;
    try {
      const r = await fetch(u, { headers: h, redirect: "follow" });
      const html = await r.text();
      const capt = /captcha|api-services-support@amazon\.com|Robot Check/i.test(html);
      if (!capt && r.ok) { fotos = limpiar(deHtml(html)); via = nombre; }
      diag.push(nombre + ": " + r.status + (capt ? " captcha" : "") + " · " + fotos.length + " fotos");
      if (capt || !r.ok) bloqueado = true;
    } catch (e) { diag.push(nombre + ": error " + String(e.message || e).slice(0, 60)); bloqueado = true; }
  }
  if (!fotos.length && env.SERPER_API_KEY) {
    // 3) Amazon suele bloquear lecturas automáticas: se intenta con el lector de páginas de Serper
    try {
      const r = await fetch("https://scrape.serper.dev", { method: "POST", headers: { "X-API-KEY": env.SERPER_API_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ url, includeMarkdown: true }) });
      const j = await r.json().catch(() => ({}));
      const texto = [j.text, j.markdown, JSON.stringify(j.metadata || {})].join("\n");
      if (!titulo) titulo = String(j.metadata?.title || j.metadata?.["og:title"] || "").replace(/^Amazon\.com:\s*/i, "");
      // Solo fotos de la galería del producto: el bloque colorImages o las miniaturas de la galería (…_AC_US40_ / _SR38,50_).
      // Las demás imágenes de la página son de otros productos (patrocinados, "también compraron"…) y se descartan.
      let lista = deHtml(texto);
      if (!lista.length) lista = [...texto.matchAll(/https:\/\/m\.media-amazon\.com\/images\/I\/[A-Za-z0-9+%-]{9,}\._(?:AC_)?(?:US40|SR38,50|SS40|US100)_\.(?:jpg|jpeg|png)/g)].map(m => m[0]);
      fotos = limpiar(lista); if (fotos.length) via = "lector";
      diag.push("lector: " + r.status + " · " + fotos.length + " fotos");
    } catch (e) { diag.push("lector: error"); }
  }
  if (!fotos.length && env.SERPER_API_KEY) {
    // 4) Último recurso: Google Imágenes con el código del producto (ASIN); solo se aceptan fotos alojadas en Amazon
    try {
      const r = await fetch("https://google.serper.dev/images", { method: "POST", headers: { "X-API-KEY": env.SERPER_API_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ q: asin, gl: "us", hl: "en", num: 20 }) });
      const j = await r.json().catch(() => ({}));
      const propias = (j.images || []).filter(x => /amazon\./i.test(x.link || x.domain || "") && new RegExp(asin, "i").test(x.link || "") && /media-amazon\.com\/images\/I\//.test(x.imageUrl || ""));
      fotos = limpiar(propias.map(x => x.imageUrl)); if (fotos.length) via = "google";
      diag.push("google: " + r.status + " · " + fotos.length + " fotos");
    } catch (e) { diag.push("google: error"); }
  }
  if (!fotos.length) {
    const e = new Error((bloqueado ? "Amazon no dejó leer la página en este momento" + (env.SERPER_API_KEY ? "" : " (con el secreto SERPER_API_KEY se puede leer por otro camino)") + "." : "Esa página de Amazon no tiene fotos que se puedan leer.") + " Usa la franja para pegar. [" + diag.join(" | ") + "]");
    throw e;
  }
  return { asin, titulo, url, via, diag, imagenes: fotos.slice(0, 12) };
}
// Amazon guarda cada imagen en varios tamaños (…_AC_SL500_.jpg): quitando el sufijo se obtiene la original, la más grande
function grandeAmazon(u) { return /media-amazon\.com|images-amazon\.com|ssl-images-amazon/.test(u) ? u.replace(/\._[A-Z0-9_,]+_\.(jpg|jpeg|png)$/i, ".$1") : u; }
async function iaCloudflare(env, texto, foto) {
  const correr = () => foto
    ? env.AI.run(MODELO_VISION, { messages: [{ role: "user", content: texto }], image: "data:" + foto.tipo + ";base64," + foto.datos, max_tokens: 900, temperature: 0.1 })
    : env.AI.run(MODELO_TEXTO, { messages: [{ role: "user", content: texto }], max_tokens: 3500, temperature: 0.6 });
  let r;
  try { r = await correr(); }
  catch (e) {
    // El modelo de visión de Meta pide aceptar su licencia una sola vez
    if (foto && /agree|licen/i.test(String(e.message || e))) { await env.AI.run(MODELO_VISION, { prompt: "agree" }).catch(() => {}); r = await correr(); }
    else throw e;
  }
  const t = r && (r.response ?? r.result?.response ?? r.text);
  return typeof t === "string" ? t : JSON.stringify(t ?? "");
}

function llamar(base, ruta, metodo, cuerpo, token) {
  return fetch(base + ruta, {
    method: metodo,
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json" },
    body: metodo === "GET" ? undefined : JSON.stringify(cuerpo || {})
  });
}

async function tokenDeSkydropx(env, base) {
  if (tokenSkydropx.valor && tokenSkydropx.base === base && Date.now() < tokenSkydropx.vence - 60000) return tokenSkydropx.valor;
  const pedir = extra => fetch(base + "/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: env.SKYDROPX_CLIENT_ID, client_secret: env.SKYDROPX_CLIENT_SECRET, ...extra })
  });
  let r = await pedir({ redirect_uri: "urn:ietf:wg:oauth:2.0:oob", scope: "default orders.create" });
  if (!r.ok) r = await pedir({}); // si la cuenta no acepta ese alcance, sin alcance
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error("Skydropx no entregó token (" + r.status + "): " + JSON.stringify(j).slice(0, 200));
  tokenSkydropx = { valor: j.access_token, vence: Date.now() + (Number(j.expires_in) || 7200) * 1000, base };
  return tokenSkydropx.valor;
}

/* ---------- verificación del token de Firebase (RS256) ---------- */
let llavesGoogle = { llaves: null, vence: 0 };
const b64u = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), c => c.charCodeAt(0));
async function verificarFirebase(token, env) {
  if (!token) throw new Error("falta el token");
  const partes = token.split(".");
  if (partes.length !== 3) throw new Error("token mal formado");
  const [h, p, f] = partes;
  const cab = JSON.parse(new TextDecoder().decode(b64u(h)));
  const datos = JSON.parse(new TextDecoder().decode(b64u(p)));
  const ahora = Date.now() / 1000;
  if (cab.alg !== "RS256") throw new Error("algoritmo no válido");
  if (datos.aud !== env.FIREBASE_PROJECT || datos.iss !== "https://securetoken.google.com/" + env.FIREBASE_PROJECT) throw new Error("proyecto no válido");
  if (!(datos.exp > ahora) || datos.iat > ahora + 300) throw new Error("token vencido");
  if (datos.sub !== env.ADMIN_UID) throw new Error("solo la cuenta de despacho");
  if (!llavesGoogle.llaves || Date.now() > llavesGoogle.vence) {
    const r = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com");
    llavesGoogle = { llaves: (await r.json()).keys || [], vence: Date.now() + 3600000 };
  }
  const jwk = llavesGoogle.llaves.find(k => k.kid === cab.kid);
  if (!jwk) throw new Error("llave desconocida");
  const llave = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", llave, b64u(f), new TextEncoder().encode(h + "." + p));
  if (!ok) throw new Error("firma no válida");
}

/* ---------- links cortos de Google Maps ---------- */
const HOSTS_MAPS = /^(maps\.app\.goo\.gl|goo\.gl|g\.co|maps\.google\.[a-z.]+|www\.google\.[a-z.]+|google\.[a-z.]+)$/i;
async function expandirMaps(enlace) {
  let u = new URL(enlace.trim());
  for (let i = 0; i < 6; i++) {
    if (u.protocol !== "https:" || !HOSTS_MAPS.test(u.hostname)) throw new Error("solo links de Google Maps");
    const r = await fetch(u.toString(), { redirect: "manual", headers: { "User-Agent": "Mozilla/5.0" } });
    const sig = r.headers.get("location");
    if (r.status >= 300 && r.status < 400 && sig) { u = new URL(sig, u); continue; }
    // Algunas páginas traen las coordenadas en el HTML (por ejemplo /@4.6,-74.1 o center=4.6%2C-74.1)
    if (!/@-?\d|[?&](q|ll|center|query)=-?\d|!3d-?\d|\/(search|place)\/-?\d/.test(u.toString())) {
      const html = (await r.text()).slice(0, 300000);
      const m = html.match(/@(-?\d{1,2}\.\d{4,}),(-?\d{1,3}\.\d{4,})/) || html.match(/center=(-?\d{1,2}\.\d{4,})%2C(-?\d{1,3}\.\d{4,})/) || html.match(/\[null,null,(-?\d{1,2}\.\d{4,}),(-?\d{1,3}\.\d{4,})\]/);
      if (m) return "https://www.google.com/maps/@" + m[1] + "," + m[2] + ",17z";
    }
    return u.toString();
  }
  return u.toString();
}

/* ---------- Addi: pago a cuotas ---------- */
function addiUrls(env) {
  const pruebas = String(env.ADDI_AMBIENTE || "").toLowerCase().startsWith("prueba");
  return {
    auth: env.ADDI_AUTH_URL || (pruebas ? "https://auth.addi-staging.com/oauth/token" : "https://auth.addi.com/oauth/token"),
    audience: env.ADDI_AUDIENCE || (pruebas ? "https://api.staging.addi.com" : "https://api.addi.com"),
    api: env.ADDI_API_URL || (pruebas ? "https://api.addi-staging.com" : "https://api.addi.com")
  };
}
async function crearAddi(p, env, url) {
  if (!env.ADDI_CLIENT_ID || !env.ADDI_CLIENT_SECRET) throw new Error("faltan ADDI_CLIENT_ID y ADDI_CLIENT_SECRET en el Worker");
  const u = addiUrls(env);
  // Token nuevo en cada intento (así lo pide Addi)
  const rt = await fetch(u.auth, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ audience: u.audience, grant_type: "client_credentials", client_id: env.ADDI_CLIENT_ID, client_secret: env.ADDI_CLIENT_SECRET }) });
  const jt = await rt.json().catch(() => ({}));
  if (!rt.ok || !jt.access_token) throw new Error("no entregó token (" + rt.status + "): " + JSON.stringify(jt).slice(0, 200));
  const limpiar = (t, n) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9 #\-.,]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
  // Nombres y apellidos del titular como aparecen en la cédula (el cliente los escribe por separado en el link de saldo).
  // Pedidos viejos solo traen el nombre completo: se reparte (2 palabras: 1+1; 3: 1 nombre + 2 apellidos; 4 o más: los 2 últimos son apellidos).
  let nombre = String(p.nombres || "").trim(), apellido = String(p.apellidos || "").trim();
  if (!nombre || !apellido) {
    const partes = String(p.nombre || "").trim().split(/\s+/);
    nombre = partes.length > 2 ? partes.slice(0, partes.length - 2).join(" ") : partes[0] || "";
    apellido = partes.length > 2 ? partes.slice(-2).join(" ") : partes.slice(1).join(" ") || partes[0] || "";
  }
  const total = Math.round(Number(p.total) || 0), envio = Math.round(Number(p.envio) || 0);
  if (total < 1000) throw new Error("total no válido");
  const dir = { lineOne: limpiar(p.direccion, 100), city: limpiar(p.ciudad, 50), country: "CO" };
  const items = (p.items || []).map((x, i) => ({ sku: "PG" + (i + 1), name: limpiar(x.n, 100), quantity: String(x.q || 1), unitPrice: Math.round(x.v || 0), tax: 0, pictureUrl: "https://pipegames.com.co/mensajeria/logo-pipegames.jpg", category: "videojuegos" }));
  const propio = url.origin;
  const cuerpo = {
    orderId: String(p.orderId), totalAmount: String(total), shippingAmount: String(envio), totalTaxesAmount: "0", currency: "COP",
    items: items.length ? items : [{ sku: "PG1", name: "Pedido Pipe Games", quantity: "1", unitPrice: total - envio, tax: 0, pictureUrl: "https://pipegames.com.co/mensajeria/logo-pipegames.jpg", category: "videojuegos" }],
    client: { idType: "CC", idNumber: String(p.cedula || "").replace(/\D/g, ""), firstName: limpiar(nombre, 50), lastName: limpiar(apellido, 50), email: String(p.correo || "").trim(),
      cellphone: String(p.telefono || "").replace(/\D/g, "").slice(-10), cellphoneCountryCode: "+57", address: dir },
    shippingAddress: dir, billingAddress: dir,
    allyUrlRedirection: { logoUrl: "https://pipegames.com.co/mensajeria/logo-pipegames.jpg",
      callbackUrl: propio + "/addi/aviso?r=" + encodeURIComponent(p.reserva || "") + "&o=" + encodeURIComponent(p.orderId),
      redirectionUrl: "https://pipegames.com.co/mensajeria/saldo.html?addi=1" }
  };
  const r = await fetch(u.api + "/v1/online-applications", { method: "POST", redirect: "manual",
    headers: { Authorization: "Bearer " + jt.access_token, "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(cuerpo) });
  const destino = r.headers.get("location");
  if ((r.status === 301 || r.status === 302 || r.status === 303) && destino) return { url: destino, orderId: cuerpo.orderId };
  const txt = await r.text().catch(() => "");
  throw new Error("respondió " + r.status + ": " + txt.slice(0, 400));
}
async function avisoAddi(req, env, url) {
  const cuerpoTxt = await req.text();
  const json = (d, st = 200) => new Response(d, { status: st, headers: { "Content-Type": "application/json" } });
  // Basic Auth con las credenciales de notificación de Addi
  const esperado = "Basic " + btoa((env.ADDI_NOTI_USER || "") + ":" + (env.ADDI_NOTI_PASS || ""));
  if (!env.ADDI_NOTI_USER || req.headers.get("Authorization") !== esperado) return json('{"error":"no autorizado"}', 401);
  let d = {}; try { d = JSON.parse(cuerpoTxt || "{}"); } catch {}
  const reserva = url.searchParams.get("r") || "";
  const estado = String(d.status || d.applicationStatus || "").toLowerCase();
  if (reserva && /^[A-Za-z0-9_-]{1,60}$/.test(reserva) && env.FIREBASE_SA) {
    // Solo se actualizan estos campos del crédito: el link (url, codigo, t) que creó el panel se conserva
    // Al renovar la página de pago se crean solicitudes nuevas: los avisos de una solicitud vieja (vencida o abandonada)
    // no deben tapar el estado de la actual. Un aprobado siempre cuenta.
    // Un "no aprobado" solo cuenta si es de la solicitud vigente. Si no se puede comprobar (falla al leer), se responde error
    // para que Addi reintente, en vez de bloquear el link del cliente con el aviso de una solicitud vieja o abandonada.
    const orden = url.searchParams.get("o") || "";
    if (estado !== "approved") {
      let c;
      try { c = await leerCredito(env, reserva); } catch (e) { return json('{"error":"no se pudo comprobar la solicitud"}', 500); }
      if (!c || !c.orden || !orden || c.orden !== orden) {
        await notificar(env, "ℹ️ Addi: aviso ignorado", `Reserva ${reserva} · estado ${estado || "?"} de una solicitud que ya no es la vigente (${orden || "sin orden"})`, 2, ["information_source"]);
        return json(cuerpoTxt || "{}");
      }
    }
    const credito = { estado, monto: Number(d.approvedAmount) || 0, solicitud: String(d.applicationId || ""), tAviso: Date.now(), ordenAviso: orden };
    const campos = { credito: { mapValue: { fields: aCamposFS(credito) } } };
    const mascara = Object.keys(credito).map(k => "credito." + k);
    if (estado === "approved") { campos.pagado = { integerValue: String(Date.now()) }; mascara.push("pagado"); }
    if (["approved", "rejected", "declined"].includes(estado)) await notificar(env, estado === "approved" ? "✅ Addi aprobó un crédito" : "❌ Addi rechazó un crédito", `Reserva ${reserva}${credito.monto ? " · " + pesos(credito.monto) : ""}`, 4, ["moneybag"]);
    try { await escribirReserva(env, reserva, campos, mascara); } catch (e) { await alertaError(env, "Aviso de Addi", "No se pudo guardar el resultado del crédito: " + String(e.message || e)); return json('{"error":"no se pudo guardar"}', 500); } // Addi reintenta
  }
  return json(cuerpoTxt || "{}"); // Addi espera la misma respuesta que envió
}
const aCamposFS = o => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "number" ? (Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }) : { stringValue: String(v) }]));
/* ---------- Bold: link de pago con tarjeta y aviso de pago ---------- */
const BOLD_API = "https://integrations.api.bold.co";
// Valor de Firestore (REST) a JavaScript
const deFS = v => !v ? null : "stringValue" in v ? v.stringValue : "integerValue" in v ? Number(v.integerValue) : "doubleValue" in v ? v.doubleValue : "booleanValue" in v ? v.booleanValue
  : "mapValue" in v ? Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, deFS(x)])) : "arrayValue" in v ? (v.arrayValue.values || []).map(deFS) : null;
const rutaSaldo = (env, token) => "https://firestore.googleapis.com/v1/projects/" + env.FIREBASE_PROJECT + "/databases/(default)/documents/saldos/" + token;
async function leerSaldo(env, token) {
  const r = await fetch(rutaSaldo(env, token), { headers: { Authorization: "Bearer " + await tokenServicio(env) } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("No se pudo leer el pedido (" + r.status + ")");
  const d = await r.json();
  return Object.fromEntries(Object.entries(d.fields || {}).map(([k, v]) => [k, deFS(v)]));
}
async function guardarBoldEnSaldo(env, token, bold) {
  const qs = Object.keys(bold).map(k => "updateMask.fieldPaths=" + encodeURIComponent("bold." + k)).join("&");
  const r = await fetch(rutaSaldo(env, token) + "?" + qs + "&currentDocument.exists=true", { method: "PATCH", headers: { Authorization: "Bearer " + await tokenServicio(env), "Content-Type": "application/json" },
    body: JSON.stringify({ fields: { bold: { mapValue: { fields: aCamposFS(bold) } } } }) });
  if (!r.ok) throw new Error("Firestore " + r.status + ": " + (await r.text()).slice(0, 200));
}
async function linkBold(token, env) {
  if (!/^[A-Z0-9]{18}$/.test(token)) throw new Error("Pedido no válido");
  if (!env.BOLD_API_KEY) throw new Error("Falta BOLD_API_KEY en el Worker");
  if (!env.FIREBASE_SA) throw new Error("Falta FIREBASE_SA en el Worker");
  const sd = await leerSaldo(env, token);
  if (!sd) throw new Error("Pedido no encontrado");
  const rsp = sd.respuesta || {};
  if (!["confirmado", "recibido"].includes(sd.estado) || rsp.metodo !== "tarjeta") throw new Error("Este pedido no es para pagar con tarjeta");
  if (rsp.envioPorConfirmar) throw new Error("El envío aún no tiene valor: te escribimos por WhatsApp");
  const bold = sd.bold || {};
  if (bold.estado === "pagado") return { pagado: true };
  if (bold.link) { try { if (await revisarBold(env, token, sd) === "pagado") return { pagado: true }; } catch {} }
  if (bold.url && bold.total === Math.round(rsp.total) && Date.now() - (bold.t || 0) < 20 * 3600e3) return { url: bold.url };
  const total = Math.round(Number(rsp.total) || 0);
  if (total < 1000 || total > 50000000) throw new Error("Total no válido");
  const referencia = ("PG-" + token + "-" + Date.now().toString(36)).toUpperCase().slice(0, 60);
  const cuerpo = {
    amount_type: "CLOSE", amount: { currency: "COP", total_amount: total, tip_amount: 0, taxes: [] },
    reference: referencia, description: ("Pipe Games · " + String(sd.producto || "Pedido")).replace(/[^\p{L}\p{N} .,·#()\-+]/gu, " ").slice(0, 100),
    callback_url: "https://pipegames.com.co/mensajeria/saldo.html?c=" + token + "&bold=1",
    payment_methods: ["CREDIT_CARD"], image_url: "https://pipegames.com.co/mensajeria/logo-pipegames.jpg",
    ...(/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rsp.correo || "") ? { payer_email: rsp.correo } : {})
  };
  const r = await fetch(BOLD_API + "/online/link/v1", { method: "POST", headers: { Authorization: "x-api-key " + env.BOLD_API_KEY, "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(cuerpo) });
  const j = await r.json().catch(() => ({}));
  const url = j?.payload?.url, link = j?.payload?.payment_link;
  if (!r.ok || !url) throw new Error("Bold respondió " + r.status + ": " + JSON.stringify(j.errors || j).slice(0, 200));
  await guardarBoldEnSaldo(env, token, { url, link: link || "", referencia, total, t: Date.now(), estado: "creado" });
  return { url };
}
// Pago confirmado (por el webhook o consultando el link): saldo y reserva quedan pagados
async function marcarPagadoBold(env, token, pago, monto) {
  await guardarBoldEnSaldo(env, token, { estado: "pagado", pago: String(pago || ""), monto: Number(monto) || 0, tPago: Date.now() });
  const sd = await leerSaldo(env, token);
  await notificar(env, "💳 Pago con tarjeta aprobado (Bold)", `${(sd && (sd.nombre || sd.cliente)) || "Cliente"} · ${pesos(monto)}`, 4, ["credit_card"]);
  if (sd?.reservaId) await escribirReserva(env, sd.reservaId, { pagado: { integerValue: String(Date.now()) }, pagoBold: { mapValue: { fields: aCamposFS({ pago: String(pago || ""), monto: Number(monto) || 0, t: Date.now() }) } } }, ["pagado", "pagoBold"]);
}
// Consulta el estado del link en Bold (sirve aunque no esté configurado el webhook)
async function revisarBold(env, token, sd) {
  sd = sd || await leerSaldo(env, token);
  const b = sd?.bold || {};
  if (!b.link || b.estado === "pagado" || !env.BOLD_API_KEY) return b.estado || "";
  const r = await fetch(BOLD_API + "/online/link/v1/" + encodeURIComponent(b.link), { headers: { Authorization: "x-api-key " + env.BOLD_API_KEY, Accept: "application/json" } });
  const txt = await r.text();
  if (!r.ok) return b.estado || "";
  if (/"(status|payment_status|state)"\s*:\s*"PAID"/i.test(txt)) {
    let monto = b.total; try { const j = JSON.parse(txt); monto = Number(j?.payload?.total || j?.payload?.amount?.total_amount || j?.payload?.amount || j?.total) || b.total; } catch {}
    await marcarPagadoBold(env, token, b.link, monto);
    return "pagado";
  }
  return b.estado || "";
}
async function firmaBold(texto, secreto) {
  const bytes = new TextEncoder().encode(texto);
  let bin = ""; for (const b of bytes) bin += String.fromCharCode(b);
  const llave = await crypto.subtle.importKey("raw", new TextEncoder().encode(secreto), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const f = await crypto.subtle.sign("HMAC", llave, new TextEncoder().encode(btoa(bin)));
  return [...new Uint8Array(f)].map(b => b.toString(16).padStart(2, "0")).join("");
}
async function avisoBold(req, env, ctx) {
  const crudo = await req.text();
  const firma = (req.headers.get("x-bold-signature") || "").toLowerCase();
  if (!firma || firma !== await firmaBold(crudo, env.BOLD_SECRET || "")) return new Response('{"error":"firma no válida"}', { status: 401 });
  let d = {}; try { d = JSON.parse(crudo); } catch {}
  const m = /^PG-([A-Z0-9]{18})-/.exec(String(d?.data?.metadata?.reference || "").toUpperCase());
  const tipo = String(d.type || "");
  if (m && env.FIREBASE_SA && /^SALE_(APPROVED|REJECTED)$/.test(tipo)) {
    const trabajo = (tipo === "SALE_APPROVED"
      ? marcarPagadoBold(env, m[1], String(d.data?.payment_id || ""), Number(d.data?.amount?.total) || 0)
      : guardarBoldEnSaldo(env, m[1], { estado: "rechazado", tRechazo: Date.now() })).catch(e => console.warn("aviso Bold", e));
    if (ctx?.waitUntil) ctx.waitUntil(trabajo); else await trabajo;
  }
  return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }); // Bold espera 200 en menos de 2 segundos
}

/* ---------- escritura en Firestore con la cuenta de servicio ---------- */
let tokenGoogle = { valor: "", vence: 0 };
async function tokenServicio(env) {
  if (tokenGoogle.valor && Date.now() < tokenGoogle.vence - 60000) return tokenGoogle.valor;
  const sa = JSON.parse(env.FIREBASE_SA);
  const ahora = Math.floor(Date.now() / 1000);
  const b64 = o => btoa(typeof o === "string" ? o : JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const sinFirma = b64({ alg: "RS256", typ: "JWT" }) + "." + b64({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/datastore", aud: "https://oauth2.googleapis.com/token", iat: ahora, exp: ahora + 3600 });
  const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const llave = await crypto.subtle.importKey("pkcs8", Uint8Array.from(atob(pem), c => c.charCodeAt(0)), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const firma = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", llave, new TextEncoder().encode(sinFirma)));
  const jwt = sinFirma + "." + btoa(String.fromCharCode(...firma)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }) });
  const j = await r.json();
  if (!j.access_token) throw new Error("Google no entregó token");
  tokenGoogle = { valor: j.access_token, vence: Date.now() + (j.expires_in || 3600) * 1000 };
  return tokenGoogle.valor;
}
async function escribirReserva(env, reserva, campos, mascara) {
  const tk = await tokenServicio(env);
  const ruta = "projects/" + env.FIREBASE_PROJECT + "/databases/(default)/documents/usuarios/" + env.ADMIN_UID;
  const campo = /^[A-Za-z_][A-Za-z0-9_]*$/.test(reserva) ? reserva : "`" + reserva + "`";
  const qs = mascara.map(m => "updateMask.fieldPaths=" + encodeURIComponent("reservas." + campo + "." + m)).join("&");
  const r = await fetch("https://firestore.googleapis.com/v1/" + ruta + "?" + qs, { method: "PATCH", headers: { Authorization: "Bearer " + tk, "Content-Type": "application/json" },
    body: JSON.stringify({ fields: { reservas: { mapValue: { fields: { [reserva]: { mapValue: { fields: campos } } } } } } }) });
  if (!r.ok) throw new Error("Firestore " + r.status + ": " + (await r.text()).slice(0, 200));
}

// Agrega a la lista de espera (usuarios/{ADMIN}.espera) a un cliente de Instagram que preguntó por un producto agotado
async function esperaInstagram(req, env, responder) {
  if (!env.CLAVE_AGENTE || req.headers.get("X-Clave") !== env.CLAVE_AGENTE) return responder({ ok: false, error: "No autorizado" }, 401);
  if (!env.FIREBASE_SA) return responder({ ok: false, error: "Falta FIREBASE_SA" }, 500);
  const b = await req.json().catch(() => ({}));
  const limpio = (v, n) => String(v || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
  const titulo = limpio(b.titulo, 120).toUpperCase(), usuario = limpio(b.usuario, 60).replace(/^@/, ""), igId = limpio(b.igId, 40);
  const consola = ["PS5", "PS4", "SWITCH 2", "SWITCH"].includes(String(b.consola || "").toUpperCase()) ? String(b.consola).toUpperCase() : "OTRA";
  if (!titulo || (!usuario && !igId)) return responder({ ok: false, error: "Faltan datos" }, 400);
  try {
    const tk = await tokenServicio(env);
    const doc = "projects/" + env.FIREBASE_PROJECT + "/databases/(default)/documents/usuarios/" + env.ADMIN_UID;
    // no se repite: mismo cliente, mismo juego y misma consola que siga esperando
    const r0 = await fetch("https://firestore.googleapis.com/v1/" + doc + "?mask.fieldPaths=espera", { headers: { Authorization: "Bearer " + tk } });
    const actual = ((await r0.json().catch(() => ({}))).fields?.espera?.mapValue?.fields) || {};
    const s = v => v?.stringValue || "";
    for (const [id, v] of Object.entries(actual)) {
      const f = v.mapValue?.fields || {};
      if (s(f.estado) !== "avisado" && (s(f.igId) === igId || s(f.contacto) === "@" + usuario) && s(f.titulo) === titulo && s(f.consola) === consola) return responder({ ok: true, repetido: id });
    }
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    // celular de WhatsApp (Colombia): si lo dio, el aviso va por WhatsApp; si no, por Instagram
    let cel = String(b.celular || "").replace(/\D/g, "");
    if (cel.startsWith("0057")) cel = cel.slice(2);
    if (cel.length === 10 && cel.startsWith("3")) cel = "57" + cel;
    const conWA = /^573\d{9}$/.test(cel);
    const campos = {
      nombre: { stringValue: limpio(b.nombre, 80).toUpperCase() || (usuario ? "@" + usuario : "Cliente de Instagram") },
      contacto: { stringValue: conWA ? cel : (usuario ? "@" + usuario : "") }, canal: { stringValue: conWA ? "whatsapp" : "instagram" },
      igId: { stringValue: igId }, instagram: { stringValue: usuario ? "@" + usuario : "" },
      titulo: { stringValue: titulo }, consola: { stringValue: consola }, k: { stringValue: "" },
      notas: { stringValue: limpio("Anotado por Pipe Bot desde Instagram" + (usuario ? " (@" + usuario + ")" : "") + ". " + limpio(b.notas, 200), 300) },
      creado: { integerValue: String(Date.now()) }, estado: { stringValue: "esperando" }
    };
    const r = await fetch("https://firestore.googleapis.com/v1/" + doc + "?updateMask.fieldPaths=" + encodeURIComponent("espera." + id), {
      method: "PATCH", headers: { Authorization: "Bearer " + tk, "Content-Type": "application/json" },
      body: JSON.stringify({ fields: { espera: { mapValue: { fields: { [id]: { mapValue: { fields: campos } } } } } } }) });
    if (!r.ok) throw new Error("Firestore " + r.status + ": " + (await r.text()).slice(0, 200));
    await notificar(env, "🆕 Nuevo en lista de espera (Instagram)", `${campos.nombre.stringValue} quiere ${titulo}${consola !== "OTRA" ? " (" + consola + ")" : ""}`, 3, ["video_game"]);
    return responder({ ok: true, id });
  } catch (e) { await alertaError(env, "Lista de espera desde Instagram", String(e.message || e)); return responder({ ok: false, error: String(e.message || e) }, 500); }
}

// Lista de espera desde Pipe Bot del catálogo y del Centro de Mando (público: sin clave).
// Protecciones: el producto debe existir en el catálogo, WhatsApp colombiano válido, campo trampa para robots,
// máximo 6 anotaciones por hora desde la misma conexión y sin repetir (mismo número, juego y consola).
async function esperaWeb(req, env, responder) {
  if (!env.FIREBASE_SA) return responder({ ok: false, error: "Falta FIREBASE_SA" }, 500);
  const b = await req.json().catch(() => ({}));
  if (b.website) return responder({ ok: true });   // campo trampa: solo lo llenan los robots
  const limpio = (v, n) => String(v || "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
  const nombre = limpio(b.nombre, 60), apellido = limpio(b.apellido, 60);
  let cel = String(b.celular || "").replace(/\D/g, "");
  if (cel.startsWith("0057")) cel = cel.slice(2);
  if (cel.length === 10 && cel.startsWith("3")) cel = "57" + cel;
  if (nombre.length < 2) return responder({ ok: false, error: "Escribe tu nombre." }, 400);
  if (!/^573\d{9}$/.test(cel)) return responder({ ok: false, error: "El WhatsApp debe ser un celular de Colombia de 10 dígitos (empieza por 3)." }, 400);
  // límite por conexión
  const ip = req.headers.get("CF-Connecting-IP") || "x";
  const llaveRL = new Request("https://limite.pipegames/espera/" + encodeURIComponent(ip));
  const previo = await caches.default.match(llaveRL).then(r => r ? r.json() : null).catch(() => null);
  const ahora = Date.now(), intentos = (previo || []).filter(t => ahora - t < 3600000);
  if (intentos.length >= 6) return responder({ ok: false, error: "Ya anotaste varios productos. Intenta más tarde o escríbenos por WhatsApp." }, 429);
  await caches.default.put(llaveRL, new Response(JSON.stringify([...intentos, ahora]), { headers: { "Cache-Control": "max-age=3600" } })).catch(() => {});
  // el producto tiene que estar en el catálogo
  const txt = await (await fetch("https://pipegames.com.co/mensajeria/productos-catalogo.js?t=" + Date.now())).text();
  const catalogo = JSON.parse(txt.slice(txt.indexOf("["), txt.lastIndexOf("]") + 1));
  let prod = catalogo.find(p => claveNombre(p.n, p.p) === claveNombre(b.titulo, b.consola));
  if (!prod && b.libre) {
    // producto que no está en el catálogo (lo pide el cliente o lo anota Felipe): se anota con el nombre escrito
    const t = limpio(b.titulo, 80).toUpperCase();
    if (t.length < 3) return responder({ ok: false, error: "Escribe el nombre del juego o producto." }, 400);
    prod = { n: t, p: String(b.consola || "OTRA").toUpperCase(), k: "" };
  }
  if (!prod) return responder({ ok: false, error: "No encontré ese producto en el catálogo." }, 400);
  const consola = ["PS5", "PS4", "SWITCH 2", "SWITCH"].includes(String(prod.p).toUpperCase()) ? String(prod.p).toUpperCase() : "OTRA";
  const titulo = String(prod.n).toUpperCase(), origen = b.origen === "centro" ? "Centro de Mando" : "catálogo";
  try {
    const tk = await tokenServicio(env);
    const doc = "projects/" + env.FIREBASE_PROJECT + "/databases/(default)/documents/usuarios/" + env.ADMIN_UID;
    const r0 = await fetch("https://firestore.googleapis.com/v1/" + doc + "?mask.fieldPaths=espera", { headers: { Authorization: "Bearer " + tk } });
    const actual = ((await r0.json().catch(() => ({}))).fields?.espera?.mapValue?.fields) || {};
    const s = v => v?.stringValue || "";
    for (const [id, v] of Object.entries(actual)) {
      const f = v.mapValue?.fields || {};
      if (s(f.estado) !== "avisado" && s(f.contacto) === cel && s(f.titulo) === titulo && s(f.consola) === consola) return responder({ ok: true, repetido: id });
    }
    const id = ahora.toString(36) + Math.random().toString(36).slice(2, 6);
    const campos = {
      nombre: { stringValue: (nombre + " " + apellido).trim().toUpperCase() }, contacto: { stringValue: cel }, canal: { stringValue: "whatsapp" },
      igId: { stringValue: "" }, instagram: { stringValue: "" },
      titulo: { stringValue: titulo }, consola: { stringValue: consola }, k: { stringValue: [].concat(prod.k || [])[0] || "" },
      notas: { stringValue: "Anotado por Pipe Bot desde el " + origen + "." },
      creado: { integerValue: String(ahora) }, estado: { stringValue: "esperando" }
    };
    const r = await fetch("https://firestore.googleapis.com/v1/" + doc + "?updateMask.fieldPaths=" + encodeURIComponent("espera." + id), {
      method: "PATCH", headers: { Authorization: "Bearer " + tk, "Content-Type": "application/json" },
      body: JSON.stringify({ fields: { espera: { mapValue: { fields: { [id]: { mapValue: { fields: campos } } } } } } }) });
    if (!r.ok) throw new Error("Firestore " + r.status + ": " + (await r.text()).slice(0, 200));
    await notificar(env, "🆕 Nuevo en lista de espera (" + origen + ")", `${campos.nombre.stringValue} quiere ${titulo}${consola !== "OTRA" ? " (" + consola + ")" : ""}`, 3, ["video_game"]);
    return responder({ ok: true, id });
  } catch (e) { await alertaError(env, "Lista de espera desde el " + origen, String(e.message || e)); return responder({ ok: false, error: "No se pudo anotar. Escríbenos por WhatsApp." }, 500); }
}

/* ---------- Novedades por correo (suscripción desde el catálogo) ----------
   El cliente se suscribe en el catálogo con su nombre, correo y consolas que le interesan; le llega un correo
   para confirmar (así nadie puede suscribir a otra persona). Cada 5 minutos la revisión programada compara
   pipegames.com.co/novedades/productos.json con lo último que vio y, cuando hay juegos nuevos, reingresos o
   preventas, espera 15 minutos sin cambios (por si se publican varios seguidos) y manda UN correo con todo.
   No se envía de 9:00 p. m. a 7:00 a. m. (hora Colombia): queda para la mañana.
   Secretos del Worker: BREVO_API_KEY (obligatorio) · NOVEDADES_REMITENTE (correo del dominio verificado en Brevo,
   por defecto novedades@pipegames.com.co) · NOVEDADES_RESPONDER (opcional: a dónde llegan las respuestas; por defecto ventas@pipegames.com.co)
   · NOVEDADES_LIMITE_DIA (opcional, por defecto 280: el plan gratis de Brevo permite 300 correos al día).
   Datos en Firestore: colección "suscriptores" (un documento por correo) y documento "novedades/estado". */
const NOV_SITIO = "https://pipegames.com.co";
const NOV_WORKER = "https://skydropx-pipegames.pipe-games22.workers.dev";
const NOV_WA = "573118836995";
const NOV_INTERESES = { ps5: "PS5", ps4: "PS4", sw: "Nintendo Switch y Switch 2", acc: "Consolas y accesorios" };
const novFS = env => "https://firestore.googleapis.com/v1/projects/" + env.FIREBASE_PROJECT + "/databases/(default)/documents/";
const novEsc = t => String(t == null ? "" : t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const novPesos = v => "$" + Number(v || 0).toLocaleString("es-CO");
const NOV_CADA_DIAS = 2, NOV_HORA_ENVIO = 18;   // novedades por correo: un correo cada 2 días, desde las 6 p. m.
const novDia = () => new Date(Date.now() - 5 * 3600000).toISOString().slice(0, 10);
const novHora = () => new Date(Date.now() - 5 * 3600000).getUTCHours();
async function novHuella(t) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t)));
  return [...h].map(b => b.toString(16).padStart(2, "0")).join("");
}
function novAzar(n = 24) { const a = new Uint8Array(n); crypto.getRandomValues(a); return [...a].map(b => b.toString(16).padStart(2, "0")).join("").slice(0, n); }
// Firestore: valores simples <-> formato de la API
function novAFS(v) {
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(novAFS) } };
  return { stringValue: String(v == null ? "" : v) };
}
function novDeFS(f) {
  const o = {};
  for (const [k, v] of Object.entries(f || {})) {
    if ("stringValue" in v) o[k] = v.stringValue; else if ("integerValue" in v) o[k] = Number(v.integerValue);
    else if ("booleanValue" in v) o[k] = v.booleanValue; else if ("doubleValue" in v) o[k] = v.doubleValue;
    else if ("arrayValue" in v) o[k] = (v.arrayValue.values || []).map(x => x.stringValue ?? x.integerValue ?? x.booleanValue);
  }
  return o;
}
async function novLeer(env, ruta) {
  const r = await fetch(novFS(env) + ruta, { headers: { Authorization: "Bearer " + await tokenServicio(env) } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("Firestore " + r.status + " al leer " + ruta);
  return novDeFS((await r.json()).fields);
}
async function novGuardar(env, ruta, datos) {
  const qs = Object.keys(datos).map(k => "updateMask.fieldPaths=" + encodeURIComponent(k)).join("&");
  const fields = {}; for (const [k, v] of Object.entries(datos)) fields[k] = novAFS(v);
  const r = await fetch(novFS(env) + ruta + "?" + qs, { method: "PATCH", headers: { Authorization: "Bearer " + await tokenServicio(env), "Content-Type": "application/json" }, body: JSON.stringify({ fields }) });
  if (!r.ok) throw new Error("Firestore " + r.status + " al guardar " + ruta + ": " + (await r.text()).slice(0, 150));
}
async function novBorrar(env, ruta) {
  await fetch(novFS(env) + ruta, { method: "DELETE", headers: { Authorization: "Bearer " + await tokenServicio(env) } });
}
async function novSuscriptores(env) {
  const lista = []; let pagina = "";
  do {
    const r = await fetch(novFS(env) + "suscriptores?pageSize=300" + (pagina ? "&pageToken=" + encodeURIComponent(pagina) : ""), { headers: { Authorization: "Bearer " + await tokenServicio(env) } });
    if (!r.ok) throw new Error("Firestore " + r.status + " al listar suscriptores");
    const j = await r.json();
    for (const d of j.documents || []) lista.push({ id: d.name.split("/").pop(), ...novDeFS(d.fields) });
    pagina = j.nextPageToken || "";
  } while (pagina);
  return lista;
}
// Cupo diario de Brevo (se comparte entre confirmaciones y novedades)
async function novCupo(env, gastar) {
  const limite = Number(env.NOVEDADES_LIMITE_DIA) || 280, est = await novLeer(env, "novedades/cupo") || {};
  const usados = est.dia === novDia() ? (est.usados || 0) : 0;
  if (gastar === undefined) return Math.max(0, limite - usados);
  await novGuardar(env, "novedades/cupo", { dia: novDia(), usados: usados + gastar });
}
async function novEnviar(env, versiones, asunto, html) {
  // versiones: [{ correo, nombre, asunto?, html?, baja? }] → una sola llamada a Brevo (hasta 1000 por llamada)
  const remitente = env.NOVEDADES_REMITENTE || "novedades@pipegames.com.co";
  const cuerpo = {
    sender: { email: remitente, name: "Pipe Games" }, subject: asunto, htmlContent: html, tags: ["novedades"],
    messageVersions: versiones.map(v => ({ to: [{ email: v.correo, name: v.nombre || undefined }], ...(v.asunto ? { subject: v.asunto } : {}), ...(v.html ? { htmlContent: v.html } : {}),
      ...(v.baja ? { headers: { "List-Unsubscribe": "<" + v.baja + ">", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } } : {}) }))
  };
  cuerpo.replyTo = { email: env.NOVEDADES_RESPONDER || "ventas@pipegames.com.co", name: "Pipe Games" };
  const r = await fetch("https://api.brevo.com/v3/smtp/email", { method: "POST", headers: { "api-key": env.BREVO_API_KEY, "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(cuerpo) });
  if (!r.ok) throw new Error("Brevo " + r.status + ": " + (await r.text()).slice(0, 200));
  await novCupo(env, versiones.length);
}
// Diseño base de los correos (tablas y estilos en línea: así se ve bien en Gmail, Outlook y el celular)
function novCorreo(contenido, pie) {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"></head>
<body style="margin:0;padding:0;background:#eef0f5;font-family:Arial,Helvetica,sans-serif;color:#1d1f2b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef0f5"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:14px;overflow:hidden">
<tr><td style="background:#0d0f1a;padding:18px 22px"><a href="${NOV_SITIO}" style="text-decoration:none"><img src="${NOV_SITIO}/apple-touch-icon.png" width="40" height="40" alt="" style="vertical-align:middle;border-radius:8px;border:0"> <span style="color:#ffffff;font-size:20px;font-weight:bold;vertical-align:middle;letter-spacing:.5px">&nbsp;PIPE GAMES</span></a></td></tr>
<tr><td style="padding:22px 22px 8px">${contenido}</td></tr>
<tr><td style="padding:16px 22px 22px;font-size:12px;line-height:1.5;color:#6b6f80;border-top:1px solid #e6e8ef">${pie}</td></tr>
</table></td></tr></table></body></html>`;
}
const novBoton = (txt, href, fondo = "#1f6feb") => `<a href="${novEsc(href)}" style="display:inline-block;background:${fondo};color:#ffffff;text-decoration:none;font-weight:bold;font-size:14px;padding:10px 16px;border-radius:9px">${txt}</a>`;

async function novedadesRuta(req, env, url, responder) {
  const p = url.pathname;
  if (req.method === "POST" && p === "/novedades/suscribir") return novSuscribir(req, env, responder);
  if (p === "/novedades/confirmar" || p === "/novedades/baja") return novEnlace(req, env, url);
  return responder({ ok: false, error: "No encontrado" }, 404);
}
async function novSuscribir(req, env, responder) {
  if (!env.FIREBASE_SA || !env.BREVO_API_KEY) return responder({ ok: false, error: "La suscripción aún no está activa. Escríbeme por WhatsApp." }, 503);
  const b = await req.json().catch(() => ({}));
  if (b.website) return responder({ ok: true });   // campo trampa: solo lo llenan los robots
  const nombre = String(b.nombre || "").replace(/[\u0000-\u001f<>"]/g, " ").replace(/\s+/g, " ").trim().slice(0, 50);
  const correo = String(b.correo || "").trim().toLowerCase().slice(0, 120);
  const intereses = [...new Set([].concat(b.intereses || []).filter(x => x in NOV_INTERESES))];
  if (nombre.length < 2) return responder({ ok: false, error: "Escribe tu nombre." }, 400);
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(correo)) return responder({ ok: false, error: "Revisa tu correo: parece que está mal escrito." }, 400);
  if (!intereses.length) return responder({ ok: false, error: "Elige al menos una consola." }, 400);
  if (b.acepto !== true) return responder({ ok: false, error: "Para suscribirte debes aceptar la Política de Privacidad." }, 400);
  // límite por conexión: 4 intentos por hora
  const ip = req.headers.get("CF-Connecting-IP") || "x", ahora = Date.now();
  const llaveRL = new Request("https://limite.pipegames/novedades/" + encodeURIComponent(ip));
  const previo = await caches.default.match(llaveRL).then(r => r ? r.json() : null).catch(() => null);
  const intentos = (previo || []).filter(t => ahora - t < 3600000);
  if (intentos.length >= 4) return responder({ ok: false, error: "Hiciste varios intentos seguidos. Intenta de nuevo en un rato." }, 429);
  await caches.default.put(llaveRL, new Response(JSON.stringify([...intentos, ahora]), { headers: { "Cache-Control": "max-age=3600" } })).catch(() => {});
  try {
    const id = (await novHuella("pg-correo:" + correo)).slice(0, 24), ruta = "suscriptores/" + id;
    const actual = await novLeer(env, ruta);
    if (actual && actual.estado === "activo") {
      await novGuardar(env, ruta, { nombre, intereses });   // ya estaba: solo se actualizan sus consolas
      return responder({ ok: true, yaActivo: true });
    }
    if (actual && actual.enviado && ahora - actual.enviado < 10 * 60000) return responder({ ok: true, pendiente: true });   // no reenviar la confirmación tan seguido
    if (await novCupo(env) < 1) return responder({ ok: false, error: "Hoy ya no puedo enviar más correos. Intenta mañana, por favor." }, 503);
    const token = actual?.token || novAzar();
    await novGuardar(env, ruta, { correo, nombre, intereses, estado: "pendiente", token, creado: actual?.creado || ahora, enviado: ahora, acepto: new Date(ahora).toISOString() });
    const enlace = NOV_WORKER + "/novedades/confirmar?id=" + id + "&t=" + token;
    const html = novCorreo(`<h1 style="margin:0 0 10px;font-size:22px">¡Hola, ${novEsc(nombre.split(" ")[0])}!</h1>
<p style="margin:0 0 16px;font-size:15px;line-height:1.55">Confirma tu correo para recibir las novedades de Pipe Games: juegos nuevos, reingresos y preventas de <b>${novEsc(intereses.map(i => NOV_INTERESES[i]).join(", "))}</b>.</p>
<p style="margin:0 0 18px">${novBoton("Confirmar mi suscripción", enlace)}</p>
<p style="margin:0;font-size:13px;color:#6b6f80;line-height:1.5">Si no fuiste tú, ignora este correo: no te llegará nada más.</p>`,
      `Pipe Games · Tienda Virtual de videojuegos físicos · Bogotá, Colombia<br><a href="${NOV_SITIO}/privacidad.html" style="color:#6b6f80">Política de Privacidad</a>`);
    await novEnviar(env, [{ correo, nombre }], "Confirma tu suscripción a las novedades de Pipe Games", html);
    return responder({ ok: true, pendiente: true });
  } catch (e) { await alertaError(env, "Suscripción a novedades", String(e.message || e)); return responder({ ok: false, error: "No se pudo completar. Intenta de nuevo o escríbeme por WhatsApp." }, 500); }
}
function novPagina(titulo, texto, estado = 200) {
  const html = `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${novEsc(titulo)} · Pipe Games</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d0f1a;color:#e8e8f0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:20px;box-sizing:border-box}
.c{max-width:420px;background:#171a2b;border:1px solid #2a2e45;border-radius:16px;padding:28px;text-align:center}h1{font-size:22px;margin:0 0 10px}p{line-height:1.55;color:#b9bdd0;margin:0 0 18px}
a{display:inline-block;background:#fff;color:#0d0f1a;text-decoration:none;font-weight:700;padding:11px 18px;border-radius:10px}</style></head>
<body><div class="c"><h1>${novEsc(titulo)}</h1><p>${texto}</p><a href="${NOV_SITIO}">Ir al catálogo</a></div></body></html>`;
  return new Response(html, { status: estado, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}
async function novEnlace(req, env, url) {
  const id = String(url.searchParams.get("id") || "").replace(/[^a-f0-9]/g, "").slice(0, 24), t = String(url.searchParams.get("t") || "");
  const confirmar = url.pathname === "/novedades/confirmar";
  const sub = id && t ? await novLeer(env, "suscriptores/" + id).catch(() => null) : null;
  const valido = sub && sub.token && sub.token === t;
  if (confirmar) {
    if (!valido) return novPagina("Enlace no válido", "Este enlace venció o ya no existe. Puedes suscribirte de nuevo desde el catálogo.", 404);
    if (sub.estado !== "activo") {
      await novGuardar(env, "suscriptores/" + id, { estado: "activo", confirmado: Date.now() });
      await notificar(env, "🔔 Nuevo suscriptor de novedades", (sub.nombre || "") + " · " + (sub.intereses || []).map(i => NOV_INTERESES[i]).join(", "), 2, ["bell"]);
    }
    return novPagina("¡Listo, " + String(sub.nombre || "").split(" ")[0] + "!", "Tu suscripción quedó activa. Cada 2 días te escribiré con los juegos nuevos, reingresos y preventas de lo que elegiste (solo si hay novedades).");
  }
  // Baja: con GET se muestra un botón (los revisores de enlaces de los correos abren los links solos);
  // con POST (el botón o la baja de un clic de Gmail) se borra el registro
  if (req.method === "POST") {
    if (valido) await novBorrar(env, "suscriptores/" + id);
    return novPagina("Suscripción cancelada", "Ya no te llegarán correos de novedades. Si cambias de opinión, puedes suscribirte de nuevo desde el catálogo.");
  }
  if (!valido) return novPagina("Suscripción cancelada", "Este correo ya no está suscrito a las novedades.");
  const html = `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Cancelar suscripción · Pipe Games</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d0f1a;color:#e8e8f0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:20px;box-sizing:border-box}
.c{max-width:420px;background:#171a2b;border:1px solid #2a2e45;border-radius:16px;padding:28px;text-align:center}h1{font-size:22px;margin:0 0 10px}p{line-height:1.55;color:#b9bdd0;margin:0 0 18px}
button{font:inherit;background:#fff;color:#0d0f1a;border:0;font-weight:700;padding:11px 18px;border-radius:10px;cursor:pointer}</style></head>
<body><form class="c" method="post"><h1>¿Cancelar las novedades?</h1><p>Dejarán de llegarte los correos de juegos nuevos, reingresos y preventas a ${novEsc(sub.correo)}.</p><button type="submit">Sí, cancelar suscripción</button></form></body></html>`;
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}

// Revisión programada (cada 5 minutos desde scheduled)
async function revisarNovedades(env) {
  if (!env.FIREBASE_SA || !env.BREVO_API_KEY) return;
  const txt = await (await fetch(NOV_SITIO + "/novedades/productos.json?t=" + Math.floor(Date.now() / 60000))).text();
  const huella = (await novHuella(txt)).slice(0, 20);
  const est = await novLeer(env, "novedades/estado") || {};
  const ahora = Date.now();
  let pendientes = JSON.parse(est.pendientes || "{}"), cambio = est.cambio || 0;
  let cola = est.cola ? JSON.parse(est.cola) : null;
  const guardar = {};
  if (est.huella !== huella) {
    const productos = JSON.parse(txt);
    if (!Array.isArray(productos) || productos.length < 50) throw new Error("Lista de productos incompleta (" + (productos.length || 0) + ")");
    const vistos = JSON.parse(est.vistos || "null");
    const nuevosVistos = {};
    for (const x of productos) nuevosVistos[x.k] = (x.a ? 1 : 0) + (x.pre ? 2 : 0);
    if (vistos) {
      const cambios = [];
      for (const x of productos) {
        const antes = vistos[x.k];
        let tipo = "";
        if (x.a && x.pre && !(antes & 2 && antes & 1)) tipo = "pre";
        else if (x.a && antes === undefined) tipo = "nuevo";
        else if (x.a && antes !== undefined && !(antes & 1)) tipo = "vuelve";
        if (tipo) cambios.push({ tipo, k: x.k, c: x.c, t: x.t, p: x.p, v: x.v, img: x.img, link: x.link });
        if (!x.a && pendientes[x.k]) delete pendientes[x.k];   // se agotó antes de avisar: ya no se anuncia
      }
      if (cambios.length > 60) {
        // demasiados cambios de una vez: probablemente un error del stock, no una llegada real
        await notificar(env, "⚠️ Novedades sin enviar", cambios.length + " productos cambiaron de una vez. No se envió correo por seguridad; si fue una llegada real, avísame.", 4, ["warning"]);
      } else if (cambios.length) {
        for (const c of cambios) pendientes[c.k] = c;
        cambio = ahora;
      }
    }
    Object.assign(guardar, { huella, vistos: JSON.stringify(nuevosVistos), pendientes: JSON.stringify(pendientes), cambio });
  }
  const hora = novHora(), deDia = hora >= 7 && hora < 21;
  // Frecuencia (regla de Felipe, 18-dic-2026): UN solo correo cada NOV_CADA_DIAS días con todo lo que llegó,
  // a partir de las NOV_HORA_ENVIO (hora Bogotá) y con 15 minutos sin cambios (para no partir una carga a medias).
  const diasDesde = est.ultimoEnvio ? Math.round((Date.parse(novDia()) - Date.parse(est.ultimoEnvio)) / 864e5) : 99;
  if (!cola && Object.keys(pendientes).length && diasDesde >= NOV_CADA_DIAS && hora >= NOV_HORA_ENVIO && ahora - cambio >= 15 * 60000 && deDia) {
    // datos al día (precio, foto, nombre) y solo lo que sigue disponible: lo pendiente pudo esperar hasta 2 días
    let actuales = {};
    try { for (const x of JSON.parse(txt)) actuales[x.k] = x; } catch { actuales = {}; }
    const items = Object.values(pendientes).map(c => actuales[c.k] ? { ...c, t: actuales[c.k].t, p: actuales[c.k].p, v: actuales[c.k].v, img: actuales[c.k].img, link: actuales[c.k].link, a: actuales[c.k].a } : c)
      .filter(c => c.a !== false).map(({ a, ...c }) => c);
    pendientes = {};
    Object.assign(guardar, { pendientes: "{}" });
    if (items.length) {
      const subs = (await novSuscriptores(env)).filter(s => s.estado === "activo");
      cola = { items, ids: subs.map(s => s.id), creado: ahora };
      guardar.ultimoEnvio = novDia();
    }
  }
  if (cola && deDia) {
    const cupo = await novCupo(env);
    if (cupo > 0 && cola.ids.length) {
      const lote = cola.ids.splice(0, Math.min(cupo, 200));
      const subs = new Map((await novSuscriptores(env)).map(s => [s.id, s]));
      const versiones = [];
      for (const id of lote) {
        const s = subs.get(id);
        if (!s || s.estado !== "activo") continue;
        const intereses = new Set(s.intereses || []);
        const items = cola.items.filter(x => intereses.has(x.c === "acc" ? "acc" : x.c));
        if (!items.length) continue;
        const baja = NOV_WORKER + "/novedades/baja?id=" + id + "&t=" + s.token;
        versiones.push({ correo: s.correo, nombre: s.nombre, baja, ...novCorreoNovedades(s, items, baja) });
      }
      if (versiones.length) await novEnviar(env, versiones, versiones[0].asunto, versiones[0].html);
      if (versiones.length) await notificar(env, "📬 Novedades enviadas", versiones.length + " correos · " + cola.items.length + " productos" + (cola.ids.length ? " · faltan " + cola.ids.length + " (se envían cuando haya cupo)" : ""), 2, ["email"]);
    }
    guardar.cola = cola.ids.length ? JSON.stringify(cola) : "";
  }
  if (Object.keys(guardar).length) await novGuardar(env, "novedades/estado", guardar);
}
function novCorreoNovedades(s, items, baja) {
  const orden = { pre: 0, nuevo: 1, vuelve: 2 };
  items = items.slice().sort((a, b) => orden[a.tipo] - orden[b.tipo] || a.t.localeCompare(b.t));
  const visibles = items.slice(0, 12), resto = items.length - visibles.length;
  const etq = { pre: ["PREVENTA", "#7c3aed"], nuevo: ["NUEVO", "#1f9d55"], vuelve: ["DE VUELTA", "#1f6feb"] };
  const tarjeta = x => {
    const wa = "https://wa.me/" + NOV_WA + "?text=" + encodeURIComponent("Hola Pipe, me interesa " + x.t + " (" + x.p + ") por " + novPesos(x.v) + ". ¿Está disponible?");
    return `<tr><td style="padding:10px 0;border-bottom:1px solid #eef0f5"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
<td width="96" valign="top"><a href="${novEsc(x.link)}"><img src="${novEsc(x.img || NOV_SITIO + "/apple-touch-icon.png")}" width="88" height="88" alt="" style="display:block;border-radius:10px;border:1px solid #e6e8ef;object-fit:contain;background:#fff"></a></td>
<td valign="top" style="padding-left:12px"><span style="display:inline-block;font-size:10px;font-weight:bold;letter-spacing:.6px;color:#fff;background:${etq[x.tipo][1]};padding:3px 7px;border-radius:5px">${etq[x.tipo][0]}</span>
<div style="font-size:15px;font-weight:bold;margin:5px 0 2px;line-height:1.3"><a href="${novEsc(x.link)}" style="color:#1d1f2b;text-decoration:none">${novEsc(x.t)}</a></div>
<div style="font-size:13px;color:#6b6f80">${novEsc(x.p)} · <b style="color:#1d1f2b">${novPesos(x.v)}</b></div>
<div style="margin-top:8px"><a href="${novEsc(wa)}" style="font-size:13px;font-weight:bold;color:#1a8f4b;text-decoration:none">Pedir por WhatsApp →</a></div></td></tr></table></td></tr>`;
  };
  const primero = items[0], nombre = String(s.nombre || "").split(" ")[0];
  const asunto = (primero.tipo === "pre" ? "Preventa: " : primero.tipo === "vuelve" ? "Volvió: " : "Llegó: ") + primero.t + " (" + primero.p + ")" + (items.length > 1 ? " y " + (items.length - 1) + " más" : "");
  const html = novCorreo(`<h1 style="margin:0 0 6px;font-size:22px">¡Hola, ${novEsc(nombre)}! 🎮</h1>
<p style="margin:0 0 10px;font-size:15px;line-height:1.55">Esto acaba de llegar a Pipe Games. Todo es físico, original y sellado de fábrica.</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${visibles.map(tarjeta).join("")}</table>
${resto > 0 ? `<p style="margin:14px 0 0;font-size:14px">Y ${resto} producto${resto > 1 ? "s" : ""} más en el catálogo.</p>` : ""}
<p style="margin:18px 0 6px">${novBoton("Ver el catálogo", NOV_SITIO)}</p>
<p style="margin:10px 0 0;font-size:13px;color:#6b6f80;line-height:1.5">Las unidades son limitadas: la disponibilidad puede cambiar mientras lees este correo.</p>`,
    `Te llega este correo porque te suscribiste a las novedades en pipegames.com.co.<br><a href="${novEsc(baja)}" style="color:#6b6f80">Cancelar suscripción</a> · <a href="${NOV_SITIO}/privacidad.html" style="color:#6b6f80">Política de Privacidad</a><br>Pipe Games · Tienda Virtual · Bogotá, Colombia · WhatsApp 311 883 6995`);
  return { asunto, html };
}

/* ---------- Reseñas de Google (Perfil de Empresa) para el catálogo ----------
   Una vez al día (desde la revisión programada) se leen la calificación y hasta 5 reseñas con Places API (New)
   y se guardan en Firestore (resenas/google). El catálogo las pide en GET /resenas (con caché de 1 hora).
   Secretos del Worker: GOOGLE_PLACES_KEY (clave de Google Cloud restringida a Places API (New))
   · GOOGLE_PLACE_ID (opcional: si falta, se busca una sola vez "Pipe Games" en Bogotá y se guarda el resultado). */
const RES_CACHE = new Request("https://cache.pipegames.local/resenas-google-v1");
async function resenasBuscarLugar(env) {
  const r = await fetch("https://places.googleapis.com/v1/places:searchText", { method: "POST",
    headers: { "Content-Type": "application/json", "X-Goog-Api-Key": env.GOOGLE_PLACES_KEY, "X-Goog-FieldMask": "places.id,places.displayName" },
    body: JSON.stringify({ textQuery: "Pipe Games Bogotá videojuegos", languageCode: "es", regionCode: "CO",
      locationBias: { circle: { center: { latitude: 4.65, longitude: -74.1 }, radius: 40000 } } }) });
  if (!r.ok) throw new Error("Google Places " + r.status + ": " + (await r.text()).slice(0, 200));
  const lugar = ((await r.json()).places || []).find(p => /pipe\s*games/i.test(p.displayName?.text || ""));
  if (!lugar) throw new Error("No encontré 'Pipe Games' en Google Maps");
  return { id: lugar.id, nombre: lugar.displayName.text };
}
async function actualizarResenasGoogle(env, forzar) {
  if (!env.GOOGLE_PLACES_KEY || !env.FIREBASE_SA) return null;
  const actual = await novLeer(env, "resenas/google") || {};
  if (!forzar && actual.t && Date.now() - actual.t < 20 * 3600000) return actual;   // una vez al día
  if (!forzar && actual.intento && Date.now() - actual.intento < 6 * 3600000) return actual;   // si falló, reintenta cada 6 horas (sin llenar de alertas)
  await novGuardar(env, "resenas/google", { intento: Date.now() });
  let placeId = env.GOOGLE_PLACE_ID || actual.placeId, nombreLugar = actual.nombreLugar || "";
  if (!placeId) { const l = await resenasBuscarLugar(env); placeId = l.id; nombreLugar = l.nombre; }
  const r = await fetch("https://places.googleapis.com/v1/places/" + encodeURIComponent(placeId) + "?languageCode=es&regionCode=CO", {
    headers: { "X-Goog-Api-Key": env.GOOGLE_PLACES_KEY, "X-Goog-FieldMask": "displayName,rating,userRatingCount,googleMapsUri,reviews" } });
  if (!r.ok) throw new Error("Google Places " + r.status + ": " + (await r.text()).slice(0, 200));
  const d = await r.json();
  const lista = (d.reviews || []).map(v => ({
    autor: v.authorAttribution?.displayName || "Cliente de Google", foto: v.authorAttribution?.photoUri || "", perfil: v.authorAttribution?.uri || "",
    estrellas: v.rating || 0, texto: (v.text?.text || v.originalText?.text || "").slice(0, 1200), cuando: v.relativePublishTimeDescription || "",
    fecha: v.publishTime || "", enlace: v.googleMapsUri || ""
  }));
  const datos = { t: Date.now(), placeId, nombreLugar: d.displayName?.text || nombreLugar, rating: d.rating || 0, total: d.userRatingCount || 0,
    maps: d.googleMapsUri || "", lista: JSON.stringify(lista) };
  await novGuardar(env, "resenas/google", datos);
  await caches.default.delete(RES_CACHE).catch(() => {});
  return datos;
}
async function resenasPublicas(env, responder) {
  const enCache = await caches.default.match(RES_CACHE).catch(() => null);
  if (enCache) return responder(await enCache.json());
  let d = null;
  try { d = await novLeer(env, "resenas/google"); if (!d || !d.t) d = await actualizarResenasGoogle(env, true); }
  catch (e) { await alertaError(env, "Reseñas de Google", String(e.message || e)); }
  if (!d) return responder({ ok: false, error: "Reseñas no disponibles" }, 503);
  const salida = { ok: true, nombre: d.nombreLugar || "Pipe Games", rating: d.rating || 0, total: d.total || 0, maps: d.maps || "",
    escribir: "https://search.google.com/local/writereview?placeid=" + encodeURIComponent(d.placeId || ""), lista: JSON.parse(d.lista || "[]"), actualizado: d.t };
  await caches.default.put(RES_CACHE, new Response(JSON.stringify(salida), { headers: { "Cache-Control": "max-age=3600" } })).catch(() => {});
  return responder(salida);
}

async function leerCredito(env, reserva) {
  const campo = /^[A-Za-z_][A-Za-z0-9_]*$/.test(reserva) ? reserva : "`" + reserva + "`";
  const ruta = "projects/" + env.FIREBASE_PROJECT + "/databases/(default)/documents/usuarios/" + env.ADMIN_UID + "?mask.fieldPaths=" + encodeURIComponent("reservas." + campo + ".credito");
  const rr = await fetch("https://firestore.googleapis.com/v1/" + ruta, { headers: { Authorization: "Bearer " + await tokenServicio(env) } });
  if (!rr.ok) throw new Error("F" + rr.status);
  const d = await rr.json(), cf = d?.fields?.reservas?.mapValue?.fields?.[reserva]?.mapValue;
  return cf ? deFS({ mapValue: cf }).credito || null : null;
}
/* ---------- Sistecrédito (pasarela de pagos) ----------
   Secretos del Worker:
   - SC_SUBSCRIPTION_KEY (Ocp-Apim-Subscription-Key) y SC_ORIGEN ("Staging" para pruebas, "Production" por defecto)
   - Integración nueva (checkout, guía I-S-092-09): SC_ALLIED_KEY (alliedPublicKey)
   - Integración anterior (api.credinet.co/pay): SC_APP_KEY (ApplicationKey) y SC_APP_TOKEN (ApplicationToken)
   - SC_METODO: paymentMethodId (2 por defecto) · SC_SANDBOX: "Approved", "Rejected"… para simular sin ir a Sistecrédito
   La página de pago de Sistecrédito es de un solo uso y vence en unos 15 minutos: se crea una transacción nueva
   cada vez que el cliente abre el link corto (el link corto dura 2 días). */
function scConfig(env) {
  if (!env.SC_SUBSCRIPTION_KEY) return null;
  const origen = /^stag/i.test(env.SC_ORIGEN || "") ? "Staging" : "Production";
  if (env.SC_ALLIED_KEY) {
    const host = origen === "Staging" ? "https://api-co-stg.sistecreditocloud.com" : "https://api.sistecredito.com";
    return { modo: "checkout", origen, auth: host + "/Spay/PasCheckout/auth/authentication", crear: host + "/Spay/PasCheckout/checkout-integration/create/transaction",
      consultar: id => host + "/Spay/PasCheckout/checkout-integration/get/transaction?paymentRef=" + encodeURIComponent(id), env };
  }
  if (env.SC_APP_KEY && env.SC_APP_TOKEN) return { modo: "credinet", origen, crear: "https://api.credinet.co/pay/create",
    consultar: id => "https://api.credinet.co/pay/GetTransactionResponse?transactionId=" + encodeURIComponent(id), env };
  return null;
}
async function scHeaders(cfg) {
  const env = cfg.env, h = { "Ocp-Apim-Subscription-Key": env.SC_SUBSCRIPTION_KEY, SCLocation: "0,0", SCOrigen: cfg.origen, country: "co", "Content-Type": "application/json", Accept: "application/json" };
  if (cfg.modo === "credinet") return { ...h, ApplicationKey: env.SC_APP_KEY, ApplicationToken: env.SC_APP_TOKEN };
  const r = await fetch(cfg.auth, { headers: { "Ocp-Apim-Subscription-Key": env.SC_SUBSCRIPTION_KEY, alliedPublicKey: env.SC_ALLIED_KEY, SCOrigen: cfg.origen, country: "co" } });
  const j = await r.json().catch(() => ({}));
  const token = j?.data?.token || j?.token;
  if (!r.ok || !token) throw new Error("no entregó token (" + r.status + "): " + String(j?.message || JSON.stringify(j)).slice(0, 200));
  return { ...h, Authorization: "Bearer " + token };
}
async function scConsultar(cfg, id, h) {
  const r = await fetch(cfg.consultar(id), { headers: h || await scHeaders(cfg) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("consulta " + r.status + ": " + String(j?.message || "").slice(0, 200));
  return j.data || {};
}
const scFallido = e => ["Rejected", "Cancelled", "Expired", "Abandoned", "Failed"].includes(e);
async function crearSiste(cfg, p, extra) {
  const limpiar = (t, n) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Za-z0-9 #\-.,]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
  // Nombres y apellidos del titular como aparecen en la cédula (el cliente los escribe por separado en el link de saldo).
  // Pedidos viejos solo traen el nombre completo: se reparte (2 palabras: 1+1; 3: 1 nombre + 2 apellidos; 4 o más: los 2 últimos son apellidos).
  let nombre = String(p.nombres || "").trim(), apellido = String(p.apellidos || "").trim();
  if (!nombre || !apellido) {
    const partes = String(p.nombre || "").trim().split(/\s+/);
    nombre = partes.length > 2 ? partes.slice(0, partes.length - 2).join(" ") : partes[0] || "";
    apellido = partes.length > 2 ? partes.slice(-2).join(" ") : partes.slice(1).join(" ") || partes[0] || "";
  }
  const total = Math.round(Number(p.total) || 0);
  if (total < 1000) throw new Error("total no válido");
  const ciudad = limpiar(String(p.ciudad || "").split(" - ")[0], 50).replace(/^Bogota.*$/i, "Bogota");
  const cuerpo = {
    invoice: extra.invoice, description: limpiar(p.descripcion || "Pedido Pipe Games", 100) || "Pedido Pipe Games",
    paymentMethod: { paymentMethodId: Number(cfg.env.SC_METODO || 2), bankCode: 1, userType: 0 },
    currency: "COP", value: total, tax: 0, taxBase: total,
    sandbox: cfg.env.SC_SANDBOX ? { isActive: true, status: cfg.env.SC_SANDBOX } : { isActive: false, status: "Approved" },
    urlResponse: "https://pipegames.com.co/mensajeria/saldo.html?siste=1", urlConfirmation: extra.aviso, methodConfirmation: "POST",
    client: { docType: "CC", document: String(p.cedula || "").replace(/\D/g, ""), name: limpiar(nombre, 50), lastName: limpiar(apellido, 50), email: String(p.correo || "").trim().slice(0, 80),
      indCountry: "57", phone: String(p.telefono || "").replace(/\D/g, "").slice(-10), country: "co", city: ciudad || "Bogota", address: limpiar(p.direccion, 100), ipAddress: extra.ip || "0.0.0.0" },
    extraData: { reserva: extra.reserva }
  };
  const h = await scHeaders(cfg);
  const r = await fetch(cfg.crear, { method: "POST", headers: h, body: JSON.stringify(cuerpo) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j?.data?._id) {
    const msg = String(j?.message || ""), cod = (msg.match(/^(\d{3})\s*-/) || [])[1] || String(j?.errorCode || r.status);
    const e = new Error(cod + ": " + msg.slice(0, 200)); e.codigo = cod; throw e;
  }
  let d = j.data;
  // La página de pago puede tardar unos segundos en estar lista: se consulta hasta que aparezca
  for (let i = 0; i < 12 && !d.paymentMethodResponse?.paymentRedirectUrl && !scFallido(d.transactionStatus); i++) {
    await new Promise(ok => setTimeout(ok, 1200));
    try { d = await scConsultar(cfg, d._id, h); } catch {}
  }
  return d;
}
async function irSiste(req, env, url, ctx) {
  const html = t => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:system-ui;padding:24px;text-align:center"><h2>Pipe Games</h2><p>${t}</p></body>`, { status: 404, headers: { "Content-Type": "text/html; charset=utf-8" } });
  const [reserva, codigo] = String(url.searchParams.get("c") || "").split(".");
  if (!/^[A-Za-z0-9_-]{1,60}$/.test(reserva || "") || !/^[A-Z0-9]{6,20}$/.test(codigo || "")) return html("Este link no es válido.");
  const cfg = scConfig(env);
  if (!cfg || !env.FIREBASE_SA) return html("El pago con Sistecrédito no está disponible en este momento (código S0). Escríbenos por WhatsApp.");
  let c;
  try { c = await leerCredito(env, reserva); } catch { return html("No pudimos abrir el pago (código S1). Intenta de nuevo en un momento."); }
  if (!c || c.medio !== "siste" || !c.pedido) return html("Este link no es válido (código S2: el pago aún no está autorizado). Escríbenos por WhatsApp.");
  if (c.codigo !== codigo) return html("Este link ya no es válido (código S3: se generó uno más nuevo). Escríbenos por WhatsApp y te lo reenviamos.");
  if (c.estado === "approved") return html("¡Tu crédito con Sistecrédito ya fue aprobado! Tu pedido está pago. Pronto te escribimos por WhatsApp con el envío.");
  if (c.estado === "rejected") return html("Sistecrédito no aprobó esta solicitud. Escríbenos por WhatsApp y te ayudamos con otro medio de pago.");
  if (Date.now() - Number(c.t || 0) > 48 * 3600e3) return html("Este link venció. Escríbenos por WhatsApp y te enviamos uno nuevo.");
  try {
    const d = await crearSiste(cfg, c.pedido, { invoice: reserva + "-" + Date.now().toString(36), reserva,
      aviso: url.origin + "/sc/aviso?r=" + encodeURIComponent(reserva) + "&k=" + encodeURIComponent(codigo), ip: req.headers.get("CF-Connecting-IP") || "" });
    const destino = d.paymentMethodResponse?.paymentRedirectUrl;
    const cambios = { tx: String(d._id), estado: "pendiente", tUrl: Date.now() };
    const guardar = escribirReserva(env, reserva, { credito: { mapValue: { fields: aCamposFS(cambios) } } }, Object.keys(cambios).map(k => "credito." + k)).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(guardar); else await guardar;
    if (destino) return Response.redirect(destino, 302);
    if (scFallido(d.transactionStatus)) return html("Sistecrédito no pudo iniciar el pago" + (d.paymentMethodResponse?.description ? " (" + String(d.paymentMethodResponse.description).slice(0, 120).replace(/[<>]/g, "") + ")" : "") + ". Escríbenos por WhatsApp.");
    return html("Sistecrédito está tardando en responder. Vuelve a abrir este mismo link en un minuto.");
  } catch (e) {
    if (e.codigo === "801" || e.codigo === "738") return html("Ya tienes una solicitud abierta con Sistecrédito. Termínala en la ventana donde la abriste, o espera 15 minutos y vuelve a abrir este link.");
    if (e.codigo === "802") return html("El valor de la compra es menor al mínimo que financia Sistecrédito. Escríbenos por WhatsApp y te ayudamos con otro medio de pago.");
    return html("No pudimos abrir el pago con Sistecrédito (código S4-" + String(e.codigo || "x").slice(0, 4) + "). Intenta de nuevo en un momento o escríbenos por WhatsApp.");
  }
}
async function avisoSiste(req, env, url) {
  const ok = () => new Response('{"ok":true}', { headers: { "Content-Type": "application/json" } });
  const reserva = url.searchParams.get("r") || "", k = url.searchParams.get("k") || "";
  let d = {};
  try { const t = req.method === "POST" ? await req.text() : ""; const j = t ? JSON.parse(t) : Object.fromEntries(url.searchParams); d = j.data || j; } catch {}
  const id = String(d._id || d.transactionId || "");
  const cfg = scConfig(env);
  if (!cfg || !env.FIREBASE_SA || !/^[A-Za-z0-9_-]{1,60}$/.test(reserva) || !id) return ok();
  try {
    const c = await leerCredito(env, reserva);
    if (!c || c.medio !== "siste" || c.codigo !== k) return ok();
    // No se confía en el aviso: se consulta la transacción directamente a Sistecrédito
    const real = await scConsultar(cfg, id);
    if (String(real._id) !== id || !String(real.invoice || "").startsWith(reserva + "-")) return ok();
    const est = String(real.transactionStatus || "");
    // Un aviso de una transacción anterior (el cliente abrió el link otra vez) solo cuenta si fue aprobada
    if (est !== "Approved" && c.tx && c.tx !== id) return ok();
    const estado = est === "Approved" ? "approved" : est === "Rejected" ? "rejected" : scFallido(est) ? "abandoned" : "pendiente";
    if (c.estado === "approved") return ok();
    const credito = { estado, tx: id, monto: Number(real.value) || 0, solicitud: String(real.paymentMethodResponse?.authorizationCode || ""), detalle: String(real.paymentMethodResponse?.description || est).slice(0, 120), tAviso: Date.now() };
    const campos = { credito: { mapValue: { fields: aCamposFS(credito) } } };
    const mascara = Object.keys(credito).map(x => "credito." + x);
    if (estado === "approved") { campos.pagado = { integerValue: String(Date.now()) }; mascara.push("pagado"); }
    await escribirReserva(env, reserva, campos, mascara);
  } catch (e) { return new Response('{"error":"reintentar"}', { status: 500 }); }
  return ok();
}
async function irAddi(env, url) {
  const html = (t) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:system-ui;padding:24px;text-align:center"><h2>Pipe Games</h2><p>${t}</p></body>`, { status: 404, headers: { "Content-Type": "text/html; charset=utf-8" } });
  const [reserva, codigo] = String(url.searchParams.get("c") || "").split(".");
  if (!/^[A-Za-z0-9_-]{1,60}$/.test(reserva || "") || !/^[A-Za-z0-9]{8,40}$/.test(codigo || "") || !env.FIREBASE_SA) return html("Este link no es válido.");
  try {
    const tk = await tokenServicio(env);
    // Nombre de campo simple (letra inicial, letras y números) sin comillas; si no, entre comillas invertidas
    const campo = /^[A-Za-z_][A-Za-z0-9_]*$/.test(reserva) ? reserva : "`" + reserva + "`";
    const ruta = "projects/" + env.FIREBASE_PROJECT + "/databases/(default)/documents/usuarios/" + env.ADMIN_UID + "?mask.fieldPaths=" + encodeURIComponent("reservas." + campo + ".credito");
    const rr = await fetch("https://firestore.googleapis.com/v1/" + ruta, { headers: { Authorization: "Bearer " + tk } });
    const d = await rr.json().catch(() => ({}));
    if (!rr.ok) return html("No pudimos abrir el pago (código F" + rr.status + "). Escríbenos por WhatsApp.");
    const cf = d?.fields?.reservas?.mapValue?.fields?.[reserva]?.mapValue || null;
    const c = cf ? deFS({ mapValue: cf }).credito || {} : {};
    if (!c.url) return html("Este link no es válido (código A1: el pago aún no está autorizado). Escríbenos por WhatsApp.");
    if (c.codigo !== codigo) return html("Este link ya no es válido (código A2: se generó uno más nuevo). Escríbenos por WhatsApp y te lo reenviamos.");
    if (c.estado === "approved") return html("¡Tu crédito con Addi ya fue aprobado! Tu pedido está pago. Pronto te escribimos por WhatsApp con el envío.");
    if (["rejected", "declined"].includes(c.estado)) return html("Addi no aprobó esta solicitud. Escríbenos por WhatsApp y te ayudamos con otro medio de pago.");
    const t = Number(c.t || 0);
    // Links con los datos del pedido guardados: duran 2 días. La página de pago de Addi vence en pocos minutos,
    // así que si la que hay ya tiene más de 5 minutos se crea una nueva al abrir el link.
    if (c.pedido && c.pedido.total) {
      if (Date.now() - t > 48 * 3600e3) return html("Este link venció. Escríbenos por WhatsApp y te enviamos uno nuevo.");
      let destino = c.url;
      if (Date.now() - Number(c.tUrl || t) > 5 * 60e3) {
        const nuevo = await crearAddi({ ...c.pedido, reserva, orderId: reserva + "-" + Date.now().toString(36) }, env, url);
        destino = nuevo.url;
        const cambios = { url: nuevo.url, tUrl: Date.now(), orden: nuevo.orderId };
        await escribirReserva(env, reserva, { credito: { mapValue: { fields: aCamposFS(cambios) } } }, Object.keys(cambios).map(k => "credito." + k)).catch(() => {});
      }
      return Response.redirect(destino, 302);
    }
    if (Date.now() - t > 2 * 3600e3) return html("Este link venció (dura 2 horas). Escríbenos por WhatsApp y te enviamos uno nuevo.");
    return Response.redirect(c.url, 302);
  } catch (e) { return html("No pudimos abrir el pago (código F0" + (String(e?.message || "").startsWith("respondió") ? "-" + String(e.message).slice(9, 13).trim() : "") + "). Intenta de nuevo en un momento o escríbenos por WhatsApp."); }
}


/* ---------- Visitas del catálogo y opiniones de compradores ----------
   privado/visitas_AAAA-MM = { tDD: páginas vistas del día DD, uDD: visitantes distintos del día DD }
   privado/opiniones = { lista: JSON [{ id, nombre, estrellas, texto, fecha, estado: "pendiente"|"publicada", origen, ref }] }
   Solo compradores opinan: desde el rastreo de una guía entregada (guía + clave) o con un enlace firmado que genera Felipe. */
const diaBogota = (t = Date.now()) => new Date(t - 5 * 3600e3).toISOString().slice(0, 10);
async function contarVisita(env, req) {
  if (!env.FIREBASE_SA) return;
  const b = await req.json().catch(() => ({}));
  if (/bot|crawl|spider|preview|facebookexternalhit|whatsapp/i.test(req.headers.get("User-Agent") || "")) return;
  const d = diaBogota(), mes = d.slice(0, 7), dd = d.slice(8, 10);
  const tk = await tokenServicio(env);
  const base = "projects/" + env.FIREBASE_PROJECT + "/databases/(default)/documents/";
  const transforms = [{ fieldPath: "t" + dd, increment: { integerValue: "1" } }];
  if (b.nuevo) transforms.push({ fieldPath: "u" + dd, increment: { integerValue: "1" } });
  await fetch("https://firestore.googleapis.com/v1/" + base + ":commit", { method: "POST", headers: { Authorization: "Bearer " + tk, "Content-Type": "application/json" },
    body: JSON.stringify({ writes: [{ transform: { document: base + "privado/visitas_" + mes, fieldTransforms: transforms } }] }) });
}
async function firmaOpinion(env, id) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode("opinion:" + (env.CLAVE_AGENTE || env.ADMIN_UID || "")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const f = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(id)));
  return btoa(String.fromCharCode(...f.slice(0, 12))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const leerOpiniones = async (env, tk) => JSON.parse(((await leerDocFS(env, tk, "privado/opiniones")) || {}).lista || "[]");
const guardarOpiniones = (env, tk, lista) => escribirDocFS(env, tk, "privado/opiniones", { t: Date.now(), lista: JSON.stringify(lista) });
const CACHE_OPINIONES = new Request("https://cache.pipegames.local/opiniones-publicas");
async function opinionNueva(req, env, responder) {
  if (!env.FIREBASE_SA) return responder({ ok: false, error: "Falta FIREBASE_SA" }, 500);
  const b = await req.json().catch(() => ({}));
  if (b.website) return responder({ ok: true });   // campo trampa
  const limpio = (v, n) => String(v || "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
  const estrellas = Math.round(Number(b.estrellas));
  const texto = limpio(b.texto, 600), nombre = limpio(b.nombre, 40), compra = limpio(b.compra, 80);
  const GUSTOS = ["Atención", "Rapidez de entrega", "Precio", "Empaque", "Producto original"];
  const gustos = [].concat(b.gustos || []).map(String).filter(x => GUSTOS.includes(x)).slice(0, 5);
  if (!(estrellas >= 1 && estrellas <= 5)) return responder({ ok: false, error: "Elige de 1 a 5 estrellas." }, 400);
  if (texto.length < 5) return responder({ ok: false, error: "Cuéntanos un poco más en tu opinión." }, 400);
  if (nombre.length < 2) return responder({ ok: false, error: "Escribe tu nombre." }, 400);
  const ip = req.headers.get("CF-Connecting-IP") || "x";
  const llaveRL = new Request("https://limite.pipegames/opinion/" + encodeURIComponent(ip));
  const previo = await caches.default.match(llaveRL).then(r => r ? r.json() : null).catch(() => null);
  const ahora = Date.now(), intentos = (previo || []).filter(t => ahora - t < 3600000);
  if (intentos.length >= 5) return responder({ ok: false, error: "Intenta más tarde." }, 429);
  await caches.default.put(llaveRL, new Response(JSON.stringify([...intentos, ahora]), { headers: { "Cache-Control": "max-age=3600" } })).catch(() => {});
  const tk = await tokenServicio(env);
  let id = "", origen = "", ref = "";
  if (b.t) {
    // enlace firmado: <ref>.<firma>
    const t = String(b.t), i = t.lastIndexOf(".");
    ref = t.slice(0, i).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 60);
    if (!ref || t.slice(i + 1) !== await firmaOpinion(env, ref)) return responder({ ok: false, error: "El enlace para opinar no es válido." }, 400);
    id = "e_" + ref; origen = "enlace";
  } else if (!b.g) {
    // enlace general (pipegames.com.co/opinar.html): cualquier cliente; Felipe la aprueba antes de publicarla
    if (compra.length < 3) return responder({ ok: false, error: "Cuéntanos qué compraste." }, 400);
    id = "w_" + ahora.toString(36) + Math.random().toString(36).slice(2, 6); origen = "general";
  } else {
    // desde el rastreo: la guía tiene que existir con esa clave y estar entregada
    const g = String(b.g || "").toUpperCase().replace(/[^A-Z0-9-]/g, ""), c = String(b.c || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    const r = await leerDocFS(env, tk, "rastreo/" + g + "_" + c).catch(() => null);
    if (!r || r.estado !== "entregada") return responder({ ok: false, error: "Solo se puede opinar sobre un pedido entregado." }, 400);
    id = "g_" + g; origen = "rastreo"; ref = g;
  }
  const lista = await leerOpiniones(env, tk);
  if (lista.some(o => o.id === id)) return responder({ ok: false, error: "Ya recibimos tu opinión sobre este pedido. ¡Gracias!" }, 409);
  lista.unshift({ id, nombre, estrellas, texto, compra, gustos, fecha: ahora, estado: "pendiente", origen, ref });
  await guardarOpiniones(env, tk, lista);
  await notificar(env, "⭐ Nueva opinión (" + estrellas + "/5)", nombre + (compra ? " (" + compra + ")" : "") + ": " + texto, 3, ["star"]);
  return responder({ ok: true });
}
async function opinionesPublicas(env, responder) {
  const h = await caches.default.match(CACHE_OPINIONES).catch(() => null);
  if (h) return responder(await h.json());
  if (!env.FIREBASE_SA) return responder({ lista: [] });
  const tk = await tokenServicio(env);
  const pub = (await leerOpiniones(env, tk)).filter(o => o.estado === "publicada")
    .map(o => ({ nombre: o.nombre, estrellas: o.estrellas, texto: o.texto, compra: o.compra || "", gustos: o.gustos || [], fecha: o.fecha, verificada: o.origen !== "general" }));
  const res = { lista: pub, total: pub.length, promedio: pub.length ? Math.round(pub.reduce((a, o) => a + o.estrellas, 0) / pub.length * 10) / 10 : 0 };
  await caches.default.put(CACHE_OPINIONES, new Response(JSON.stringify(res), { headers: { "Content-Type": "application/json", "Cache-Control": "max-age=600" } })).catch(() => {});
  return responder(res);
}
async function opinionesAdmin(env, pedido) {
  const tk = await tokenServicio(env), m = String(pedido.metodo).toUpperCase();
  if (m === "VIS_LEER") {
    const meses = [], ahora = new Date(Date.now() - 5 * 3600e3);
    for (let i = 0; i < 3; i++) { const d = new Date(Date.UTC(ahora.getUTCFullYear(), ahora.getUTCMonth() - i, 1)); meses.push(d.toISOString().slice(0, 7)); }
    const dias = {};
    for (const mes of meses) {
      const doc = (await leerDocFS(env, tk, "privado/visitas_" + mes)) || {};
      for (const [k, v] of Object.entries(doc)) { const dd = k.slice(1); const f = mes + "-" + dd; dias[f] = dias[f] || { vistas: 0, visitantes: 0 }; if (k[0] === "t") dias[f].vistas = Number(v) || 0; if (k[0] === "u") dias[f].visitantes = Number(v) || 0; }
    }
    return { ok: true, hoy: diaBogota(), dias };
  }
  const lista = await leerOpiniones(env, tk);
  const limpiarCache = () => caches.default.delete(CACHE_OPINIONES).catch(() => {});
  if (m === "OP_LEER") return { ok: true, lista };
  if (m === "OP_PUBLICAR" || m === "OP_OCULTAR") {
    const ids = new Set([].concat(pedido.ids || []));
    for (const o of lista) if (ids.has(o.id)) o.estado = m === "OP_PUBLICAR" ? "publicada" : "pendiente";
    await guardarOpiniones(env, tk, lista); await limpiarCache();
    return { ok: true, lista };
  }
  if (m === "OP_BORRAR") {
    const nueva = lista.filter(o => o.id !== pedido.id);
    await guardarOpiniones(env, tk, nueva); await limpiarCache();
    return { ok: true, lista: nueva };
  }
  if (m === "OP_ENLACE") {
    const ref = (String(pedido.ref || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "p") + "-" + Date.now().toString(36);
    return { ok: true, enlace: "https://pipegames.com.co/opinar.html?t=" + ref + "." + await firmaOpinion(env, ref) };
  }
  throw new Error("Método desconocido");
}
/* ---------- Notificaciones al celular (ntfy) ----------
   Secreto NTFY_TEMA en este Worker (el mismo tema de la app ntfy). */
async function notificar(env, titulo, texto, prioridad = 3, etiquetas = []) {
  return await enviarNtfy(env, titulo, String(texto).slice(0, 900), prioridad, etiquetas);
}
// Envío con respaldo (29-dic-2026): ntfy.sh a veces rechaza lo que sale desde Cloudflare y antes ese rechazo no se
// miraba (el Excel decía "enviado" y al celular no llegaba nada). Ahora se revisa la respuesta; si ntfy no lo aceptó, el
// aviso se guarda en Firestore y GitHub (flujo enviar-avisos.yml) lo recoge con la clave y lo envía desde allá.
// A GitHub solo viaja un número al azar, nunca el texto (el repositorio es público).
// Devuelve { ok, via: "ntfy" | "github", estado: respuesta de ntfy, error }
async function enviarNtfy(env, titulo, texto, prioridad = 3, etiquetas = []) {
  if (!env.NTFY_TEMA) return { ok: false, error: "falta NTFY_TEMA" };
  // ntfy acepta hasta 4096 bytes (tildes y emojis pesan más de uno)
  let mensaje = String(texto);
  const peso = t => new TextEncoder().encode(t).length;
  if (peso(mensaje) > 3900) { while (peso(mensaje) > 3870) mensaje = mensaje.slice(0, -20); mensaje += "\n… (lista recortada)"; }
  let estado = 0;
  try {
    const r = await fetch("https://ntfy.sh/", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ topic: env.NTFY_TEMA, title: titulo, message: mensaje, priority: prioridad, tags: etiquetas }) });
    estado = r.status;
    if (r.ok) return { ok: true, via: "ntfy", estado };
  } catch {}
  console.log("ntfy no aceptó el aviso:", estado);
  try {
    if (!env.GITHUB_TOKEN) throw new Error("falta GITHUB_TOKEN");
    const id = crypto.randomUUID();
    await novGuardar(env, "avisos/" + id, { titulo, mensaje, prioridad: String(prioridad), etiquetas: etiquetas.join(","), creado: String(Date.now()) });
    const g = await fetch("https://api.github.com/repos/pipegamess/Pipe-Games/dispatches", { method: "POST",
      headers: { Authorization: "Bearer " + env.GITHUB_TOKEN, Accept: "application/vnd.github+json", "User-Agent": "pipe-games-worker" },
      body: JSON.stringify({ event_type: "enviar-aviso", client_payload: { id } }) });
    if (!g.ok) { await novBorrar(env, "avisos/" + id).catch(() => {}); throw new Error("GitHub " + g.status); }
    return { ok: true, via: "github", estado };
  } catch (e) { return { ok: false, estado, error: "ntfy " + (estado || "sin respuesta") + "; respaldo: " + String(e.message || e).slice(0, 80) }; }
}
// Aviso de VENTA CANCELADA en Mercado Libre (17-dic-2026, pedido de Felipe): llega por ntfy cada vez que Mercado Libre
// cancela una orden, esté o no anotada en el Excel. Una sola vez por pedido (se recuerda 30 días en la caché del Worker).
async function avisarCanceladaML(env, ped, anotado) {
  try {
    const cache = caches.default, clave = new Request("https://avisos-cancelada.pipegames/" + encodeURIComponent(ped.id));
    if (await cache.match(clave)) return false;
    await cache.put(clave, new Response("1", { headers: { "Cache-Control": "max-age=2592000" } }));
  } catch {}
  const its = (ped.items || []).map(x => (x.cant > 1 ? x.cant + " × " : "") + x.titulo).join(", ") || "(sin artículos)";
  const datos = [ped.cliente && "Cliente: " + ped.cliente, ped.envio && "Envío #" + ped.envio, "Pedido " + String(ped.id).replace(/^ML-/, ""), ped.plataforma].filter(Boolean).join(" · ");
  const nota = anotado ? "Ya estaba anotada en el Excel: la revisión de canceladas eliminará la fila y devolverá la unidad al stock. No imprimas la guía."
                       : "Aún no estaba anotada en el Excel: no se anotará.";
  await notificar(env, "❌ Mercado Libre canceló una venta", `${its}\n${datos}\n${nota}`, 4, ["x", "warning"]);
  return true;
}
// Aviso de venta UNA sola vez por pedido (Mercado Libre manda varios avisos casi al mismo tiempo y
// Falabella puede llegar en dos revisiones seguidas): se recuerda 2 días en la caché del Worker
// 29-dic-2026: si el aviso no salió por ninguna vía se olvida la marca, para que revisarPedidos lo reintente
async function avisarVentaUnaVez(env, id, titulo, texto) {
  const clave = new Request("https://avisos-venta.pipegames/" + encodeURIComponent(id));
  try {
    const cache = caches.default;
    if (await cache.match(clave)) return false;
    await cache.put(clave, new Response("1", { headers: { "Cache-Control": "max-age=172800" } }));
  } catch {}
  const r = await notificar(env, titulo, texto, 3, ["moneybag"]);
  if (r && r.ok === false) { try { await caches.default.delete(clave); } catch {} return false; }
  return true;
}
const textoVentaML = ped => `${ped.items.map(x => x.cant + " × " + x.titulo).join(", ")} · ${ped.plataforma}`;
// Marca en Firestore que la venta ya se avisó (av: 1). Las ventas nuevas de Mercado Libre se guardan con nv: 1 y, mientras
// no tengan av, revisarPedidos reintenta el aviso cada 5 minutos durante 24 horas.
async function marcarAvisadas(env, tk, ids) {
  if (!ids.length) return;
  try {
    const p = await leerPedidos(env, tk);
    let n = 0; for (const id of ids) if (p.lista[id] && !p.lista[id].av) { p.lista[id].av = 1; n++; }
    if (n) await guardarPedidos(env, tk, p);
  } catch {}
}
// Errores: máximo un aviso por hora por cada tipo de error
async function alertaError(env, donde, detalle) {
  try {
    const clave = new Request("https://alertas.pipegames/" + encodeURIComponent((donde + detalle).slice(0, 120)));
    if (await caches.default.match(clave)) return;
    await caches.default.put(clave, new Response("1", { headers: { "Cache-Control": "max-age=3600" } }));
  } catch {}
  await notificar(env, "⚠️ Error: " + donde, detalle, 4, ["warning"]);
}

/* ---------- Revisión del panel de despacho (cron cada 5 minutos) ---------- */
async function consultaFS(env, tk, coleccion, campo, op, valor) {
  const r = await fetch("https://firestore.googleapis.com/v1/projects/" + env.FIREBASE_PROJECT + "/databases/(default)/documents:runQuery", {
    method: "POST", headers: { Authorization: "Bearer " + tk, "Content-Type": "application/json" },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: coleccion }], where: { fieldFilter: { field: { fieldPath: campo }, op, value: valor } }, limit: 60 } })
  });
  if (!r.ok) throw new Error("consulta " + coleccion + " " + r.status + ": " + (await r.text()).slice(0, 150));
  return (await r.json()).filter(x => x.document).map(x => ({ id: x.document.name.split("/").pop(), ...Object.fromEntries(Object.entries(x.document.fields || {}).map(([k, v]) => [k, deFS(v)])) }));
}
const pesos = n => "$" + Math.round(Number(n) || 0).toLocaleString("es-CO");
async function revisarPanel(env) {
  if (!env.NTFY_TEMA || !env.FIREBASE_SA || !env.FIREBASE_PROJECT || !env.ADMIN_UID) return { error: "faltan variables", ntfy: !!env.NTFY_TEMA, cuentaServicio: !!env.FIREBASE_SA };
  const tk = await tokenServicio(env);
  const diag = {};
  const base = "https://firestore.googleapis.com/v1/projects/" + env.FIREBASE_PROJECT + "/databases/(default)/documents/";
  const rEst = await fetch(base + "sistema/notificaciones", { headers: { Authorization: "Bearer " + tk } });
  const est = rEst.ok ? Object.fromEntries(Object.entries((await rEst.json()).fields || {}).map(([k, v]) => [k, deFS(v)])) : {};
  const ahora = Date.now(), desde = Number(est.t) || 0, vistos = new Set(est.saldos || []);
  diag.revisadoDesde = desde ? new Date(desde).toISOString() : "primera vez (solo marca el inicio)";
  const avisos = [];
  if (desde) {
    // 1) Solicitudes de envío que llenó el cliente (formulario)
    const sols = await consultaFS(env, tk, "solicitudes", "creado", "GREATER_THAN", { integerValue: String(desde) });
    diag.solicitudesNuevas = sols.length;
    for (const x of sols)
      avisos.push(["📦 Nueva solicitud de envío", `${x.nombre || "Cliente"} · ${x.municipio || x.ciudad || ""}${x.pedido ? " · " + String(x.pedido).slice(0, 120) : ""}`, 4]);
    // 2) Entregas, novedades y guías creadas por el cliente
    const gs = await consultaFS(env, tk, "guias", "actualizado", "GREATER_THAN", { integerValue: String(desde) });
    diag.guiasConCambios = gs.length;
    for (const g of gs)
      for (const e of g.eventos || []) {
        if (!(e.t > desde) || e.por === "despacho") continue;
        if (e.estado === "entregada") avisos.push(["✅ Guía entregada", `${g.numero || g.id} · ${g.cliente || ""}`, 3]);
        else if (e.estado === "novedad") avisos.push(["⚠️ Novedad en una guía", `${g.numero || g.id} · ${g.cliente || ""}${e.nota ? " · " + e.nota : ""}`, 4]);
        else if (e.estado === "disponible" && e.por === "Formulario web") avisos.push(["🆕 Guía creada por el cliente", `${g.numero || g.id} · ${g.cliente || ""}`, 3]);
      }
  }
  // 3) Saldos y pagos confirmados por el cliente
  const saldos = await consultaFS(env, tk, "saldos", "estado", "EQUAL", { stringValue: "confirmado" });
  if (desde) for (const x of saldos) if (!vistos.has(x.id)) {
    const r = x.respuesta || {};
    avisos.push(["💰 Cliente confirmó el saldo", `${r.nombre || x.nombre || x.cliente || "Cliente"}${x.total || x.saldo ? " · " + pesos(x.total || x.saldo) : ""}${r.medio ? " · " + r.medio : ""}`, 4]);
  }
  // 4) Lo que vive en el documento del panel: links de pago confirmados, órdenes nacionales y juegos que llegaron
  const rA = await fetch(base + "usuarios/" + env.ADMIN_UID + "?mask.fieldPaths=reservas&mask.fieldPaths=ordenesSkydropx&mask.fieldPaths=espera", { headers: { Authorization: "Bearer " + tk } });
  const a = rA.ok ? Object.fromEntries(Object.entries((await rA.json()).fields || {}).map(([k, v]) => [k, deFS(v)])) : {};
  if (desde) {
    for (const r of Object.values(a.reservas || {})) if (r && r.confirmacion && r.confirmacion.t > desde)
      avisos.push(["🧾 Cliente confirmó ciudad y pago", `${r.nombre || "Cliente"} · ${r.producto || ""}${r.confirmacion.total ? " · total " + pesos(r.confirmacion.total) : ""}`, 4]);
    for (const o of Object.values(a.ordenesSkydropx || {})) if (o && o.t > desde)
      avisos.push(["🚚 Datos de envío nacional recibidos", `${o.cliente || "Cliente"} · ${o.ciudad || ""}${o.transportadora ? " · " + o.transportadora : ""}`, 4]);
    for (const x of Object.values(a.espera || {})) if (x && x.llego > desde && x.estado !== "avisado")
      avisos.push(["🎮 Llegó un juego que esperaban", `${x.titulo || ""} · avisar a ${x.nombre || "el cliente"}`, 3]);
  }
  // Muchos a la vez: se agrupan en un solo aviso
  if (avisos.length > 4) await notificar(env, `Panel de despacho: ${avisos.length} novedades`, avisos.map(x => x[0].replace(/^\S+\s/, "") + ": " + x[1]).join("\n"), 4, ["bell"]);
  else for (const [t, m, p] of avisos) await notificar(env, t, m, p, ["bell"]);
  // Se guarda hasta dónde se revisó
  const ids = saldos.map(x => x.id).slice(-300);
  const rG = await fetch(base + "sistema/notificaciones", { method: "PATCH", headers: { Authorization: "Bearer " + tk, "Content-Type": "application/json" },
    body: JSON.stringify({ fields: { t: { integerValue: String(ahora) }, saldos: { arrayValue: { values: ids.map(v => ({ stringValue: v })) } } } }) });
  if (!rG.ok) throw new Error("no se pudo guardar la revisión " + rG.status + ": " + (await rG.text()).slice(0, 150));
  return { ...diag, saldosConfirmados: saldos.length, avisosEnviados: avisos.length, avisos: avisos.map(x => x[0] + " · " + x[1]) };
}


/* ---------- Equipo Pipe Games · Mati (Analista de Reabastecimiento) ----------
   Ventas del Excel (privadas, en Firebase: privado/ventas_<año>) + stock + lista de espera → qué recomprar.
   Los informes quedan en privado/equipo_mati y se leen desde el panel con la cuenta de despacho. */
const docFS = (env, ruta) => "https://firestore.googleapis.com/v1/projects/" + env.FIREBASE_PROJECT + "/databases/(default)/documents/" + ruta;
async function leerDocFS(env, tk, ruta) {
  const r = await fetch(docFS(env, ruta), { headers: { Authorization: "Bearer " + tk } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("Firebase " + r.status);
  return Object.fromEntries(Object.entries((await r.json()).fields || {}).map(([k, v]) => [k, deFS(v)]));
}
async function escribirDocFS(env, tk, ruta, campos) {
  const fields = Object.fromEntries(Object.entries(campos).map(([k, v]) => [k, typeof v === "number" ? { integerValue: String(Math.round(v)) } : { stringValue: String(v) }]));
  const r = await fetch(docFS(env, ruta), { method: "PATCH", headers: { Authorization: "Bearer " + tk, "Content-Type": "application/json" }, body: JSON.stringify({ fields }) });
  if (!r.ok) throw new Error("Firebase " + r.status + ": " + (await r.text()).slice(0, 150));
}
/* ---------- Kit de Facebook Marketplace: tus fotos de cada juego, en privado (Firebase, vía este Worker) ----------
   privado/mkt_indice = { mapa: { pid: { fotos: [id, …], pub: fecha en que lo publicaste o 0 } } }
   privado/mkt_foto_<id> = { pid, datos (JPEG en base64, ya reducido en el teléfono) } */
async function borrarDocFS(env, tk, ruta) { await fetch(docFS(env, ruta), { method: "DELETE", headers: { Authorization: "Bearer " + tk } }); }
async function marketplace(env, pedido) {
  const tk = await tokenServicio(env), m = String(pedido.metodo).toUpperCase();
  const leerIndice = async () => JSON.parse(((await leerDocFS(env, tk, "privado/mkt_indice")) || {}).mapa || "{}");
  const guardarIndice = mapa => escribirDocFS(env, tk, "privado/mkt_indice", { t: Date.now(), mapa: JSON.stringify(mapa) });
  const pid = String(pedido.pid || "").slice(0, 160);
  if (m === "MKT_LEER") return { ok: true, indice: await leerIndice() };
  if (m === "MKT_FOTO") {
    const d = await leerDocFS(env, tk, "privado/mkt_foto_" + String(pedido.id || "").replace(/[^a-z0-9]/gi, ""));
    if (!d) throw new Error("foto no encontrada");
    return { ok: true, datos: d.datos };
  }
  if (!pid) throw new Error("falta el producto");
  const mapa = await leerIndice(), x = mapa[pid] ||= { fotos: [], pub: 0 };
  if (m === "MKT_FOTO_SUBIR") {
    const datos = String(pedido.datos || "");
    if (!/^[A-Za-z0-9+/=]+$/.test(datos) || datos.length > 950000) throw new Error("la foto es muy grande o no es válida");
    if (x.fotos.length >= 10) throw new Error("máximo 10 fotos por producto");
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    await escribirDocFS(env, tk, "privado/mkt_foto_" + id, { pid, datos });
    x.fotos.push(id); await guardarIndice(mapa);
    return { ok: true, id };
  }
  if (m === "MKT_FOTO_BORRAR") {
    const id = String(pedido.id || "").replace(/[^a-z0-9]/gi, "");
    x.fotos = x.fotos.filter(f => f !== id);
    await borrarDocFS(env, tk, "privado/mkt_foto_" + id);
    await guardarIndice(mapa); return { ok: true };
  }
  if (m === "MKT_MARCAR") { x.pub = pedido.publicado ? Date.now() : 0; await guardarIndice(mapa); return { ok: true }; }
  throw new Error("método desconocido");
}
async function guardarVentas(env, b) {
  const anio = Number(b.anio), filas = Array.isArray(b.ventas) ? b.ventas : [];
  if (!(anio > 2019 && anio < 2100)) throw new Error("año no válido");
  // [mes "AAAA-MM", clave, nombre, consola, unidades, ventas $, ganancia $] — sin datos de clientes
  const limpias = filas.filter(f => Array.isArray(f) && /^\d{4}-\d{2}$/.test(f[0]) && f[1]).map(f => [f[0], String(f[1]).slice(0, 80), String(f[2] || "").slice(0, 90), String(f[3] || "").slice(0, 20), Number(f[4]) || 0, Math.round(Number(f[5]) || 0), Math.round(Number(f[6]) || 0)]);
  const tk = await tokenServicio(env);
  await escribirDocFS(env, tk, "privado/ventas_" + anio, { t: Date.now(), filas: JSON.stringify(limpias) });
  return { ok: true, anio, filas: limpias.length };
}
function cantidadClaves(prod, k) {
  if (!Array.isArray(k)) return prod[k];
  const vals = k.map(x => prod[x]).filter(v => v !== undefined);
  if (!vals.length) return undefined;
  const disp = vals.filter(v => v > 0).reduce((a, v) => a + v, 0);
  return disp > 0 ? disp : (vals.some(v => v < 0) ? -1 : 0);
}
// Parecido entre dos claves del Excel (pares de letras en común), misma consola
function parecidos(k, stock) {
  const [c, cons = ""] = k.split("|");
  const pares = t => { const m = new Map(); for (let i = 0; i < t.length - 1; i++) { const p = t.slice(i, i + 2); m.set(p, (m.get(p) || 0) + 1); } return m; };
  const a = pares(c), na = Math.max(1, c.length - 1);
  const out = [];
  for (const sk of Object.keys(stock)) {
    const [sc, scons = ""] = sk.split("|");
    if (scons !== cons && !(c + cons).includes(scons) && !(sc + scons).includes(cons)) continue;
    // números distintos = otro juego (Little Nightmares 2 ≠ 3, FC 25 ≠ FC 26, 256GB ≠ 512GB)
    const ROM = { II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10 };
    const nums = t => (t.replace(/(II|III|IV|VI|VII|VIII|IX)$/, m => String(ROM[m])).match(/\d+/g) || []).join(",");
    if (nums(c) !== nums(sc)) continue;
    const b = pares(sc); let comun = 0;
    for (const [p, n] of a) comun += Math.min(n, b.get(p) || 0);
    const score = 2 * comun / (na + Math.max(1, sc.length - 1));
    if (score >= 0.6) out.push({ k: sk, score });
  }
  return out.sort((x, y) => y.score - x.score).slice(0, 3);
}
const bonito = k => { const [c, cons] = String(k).split("|"); return c + (cons ? " · " + cons : ""); };
// Nombres abreviados del Excel que son el mismo producto del catálogo (se suman juntos para Mati)
const ALIAS_VENTAS = [
  [/^(THE)?(LEGENDOF)?ZELDA(TOTK|TEARSOFTHEKINGDOM)/, "THELEGENDOFZELDATEARSOFTHEKINGDOM"],
  [/^TOTK$/, "THELEGENDOFZELDATEARSOFTHEKINGDOM"],
  // MicroSD Express 256GB (Samsung) de Switch 2: en el Excel se llama distinto que en el stock
  [/^(MEMORIA)?(SAMSUNG)?MICROSDEXPRESS(CARD)?(SAMSUNG)?256GB/, "MICROSDEXPRESSSAMSUNG256GB|SWITCH2", true],
];
function unificarClave(k) {
  const [c, cons = ""] = String(k).split("|");
  for (const [re, nuevo, entero] of ALIAS_VENTAS) if (entero && re.test(c) && /SWITCH2/.test(c + cons)) return nuevo;
  for (const [re, nuevo, entero] of ALIAS_VENTAS) if (!entero && re.test(c)) return nuevo + c.replace(re, "") + "|" + cons;
  return k;
}
async function datosMati(env, tk) {
  const bog = new Date(Date.now() - 5 * 3600000), anio = bog.getUTCFullYear(), mesN = bog.getUTCMonth() + 1;
  const mes = (a, m) => { while (m < 1) { m += 12; a--; } while (m > 12) { m -= 12; a++; } return a + "-" + String(m).padStart(2, "0"); };
  // SOLO ventas del año en curso (decisión de Felipe: las tendencias cambian, años anteriores no cuentan)
  const ventas = {}; let tVentas = 0;
  // respuestas de Felipe: "este nombre de ventas es tal producto del stock" o "sí está agotado"
  const conf = JSON.parse(((await leerDocFS(env, tk, "privado/equipo_mati_alias")) || {}).mapa || "{}");
  for (const a of [anio]) {
    const d = await leerDocFS(env, tk, "privado/ventas_" + a);
    if (!d) continue;
    tVentas = Math.max(tVentas, Number(d.t) || 0);
    for (const [m, k0, n, pl, u, v, g] of JSON.parse(d.filas || "[]")) {
      const k = (conf[k0] && conf[k0] !== "AGOTADO") ? conf[k0] : unificarClave(k0);
      const x = ventas[k] ||= { n, pl, m: {} };
      const y = x.m[m] ||= { u: 0, v: 0, g: 0 }; y.u += u; y.v += v; y.g += g;
    }
  }
  const stock = (await (await fetch("https://pipegames.com.co/stock.json?t=" + Date.now())).json()).productos || {};
  // fecha en que llegó cada producto (o subieron sus unidades): lo recién llegado no es "stock quieto"
  const llegadas = await fetch("https://pipegames.com.co/stock/llegadas.json?t=" + Date.now()).then(r => r.ok ? r.json() : {}).catch(() => ({}));
  const hoyMs = Date.UTC(bog.getUTCFullYear(), bog.getUTCMonth(), bog.getUTCDate());
  // "Llegó hace poco" marcado por Felipe en la página (nombre|consola → fecha)
  const llegManual = JSON.parse(((await leerDocFS(env, tk, "privado/equipo_mati_llegadas")) || {}).mapa || "{}");
  const diasManual = (nombre, consola) => { const t = llegManual[claveNombre(nombre, consola)]; return t ? Math.round((Date.now() - t) / 86400000) : null; };
  const diasLlegada = claves => { let d = null; for (const k of claves) { const x = llegadas[k]; if (x && x.d) { const n = Math.round((hoyMs - Date.parse(x.d)) / 86400000); d = d === null ? n : Math.min(d, n); } } return d; };
  const txt = await (await fetch("https://pipegames.com.co/mensajeria/productos-catalogo.js?t=" + Date.now())).text();
  const catalogo = JSON.parse(txt.slice(txt.indexOf("["), txt.lastIndexOf("]") + 1));
  const adm = await leerDocFS(env, tk, "usuarios/" + env.ADMIN_UID);
  const espera = Object.values((adm && adm.espera) || {}).filter(x => x && x.estado !== "avisado");
  const llave = v => String(v || "").toUpperCase().normalize("NFD").replace(/[^A-Z0-9]/g, "");
  const meses = { actual: mes(anio, mesN), ant1: mes(anio, mesN - 1), ant2: mes(anio, mesN - 2), ant3: mes(anio, mesN - 3), anio: String(anio) };
  const usadas = new Set(), filas = [];
  const sumar = (claves, m) => claves.reduce((a, k) => a + ((ventas[k] && ventas[k].m[m] && ventas[k].m[m].u) || 0), 0);
  const sumarAnio = claves => claves.reduce((a, k) => a + Object.entries((ventas[k] || {}).m || {}).reduce((b, [m, y]) => b + (m.startsWith(anio + "-") ? y.u : 0), 0), 0);
  const ganancia = claves => { let u = 0, g = 0; for (const k of claves) for (const y of Object.values((ventas[k] || {}).m || {})) { u += y.u; g += y.g; } return u ? Math.round(g / u) : null; };
  const enEspera = (claves, p) => espera.filter(x => (x.k && [].concat(x.k).some(k => claves.includes(k))) || (!x.k && llave(x.titulo) && llave(p.n).includes(llave(x.titulo)) && (x.consola === "OTRA" || llave(x.consola) === llave(p.p)))).length;
  const fila = (nombre, consola, claves, precio, p) => {
    claves.forEach(k => usadas.add(k));
    let st = cantidadClaves(stock, claves.length > 1 ? claves : claves[0]);
    if (st === undefined && (p ? p.e : true)) st = 0;   // enlazado al Excel (o solo en ventas) y ya no está: agotado
    return { producto: nombre, consola, stock: st === undefined ? null : st, precio: precio || null,
      ventas_mes_actual: sumar(claves, meses.actual), ventas_mes_pasado: sumar(claves, meses.ant1),
      ventas_ult_3_meses: sumar(claves, meses.ant1) + sumar(claves, meses.ant2) + sumar(claves, meses.ant3),
      ventas_en_el_anio: sumarAnio(claves), dias_desde_que_llego: diasManual(nombre, consola) ?? diasLlegada(claves),
      ganancia_promedio_unidad: ganancia(claves), clientes_en_espera: p ? enEspera(claves, p) : 0 };
  };
  for (const p of catalogo) filas.push(fila(p.n, p.p, [].concat(p.k || []), p.v, p));
  const dudas = [];
  const nombreDe = {}; for (const p of catalogo) for (const k of [].concat(p.k || [])) nombreDe[k] ||= p.n + (p.p ? " · " + p.p : "");
  for (const [k, x] of Object.entries(ventas)) {
    if (usadas.has(k)) continue;
    const f = fila(x.n, x.pl, [k], null, null);
    if (stock[k] === undefined && conf[k] !== "AGOTADO") {
      const cand = parecidos(k, stock);
      if (cand.length) {
        f.stock = null;   // no se sabe: Felipe lo confirma
        const recientes = f.ventas_mes_actual + f.ventas_mes_pasado + f.ventas_ult_3_meses;
        dudas.push({ clave: k, nombre: x.n, consola: x.pl, vendidas: f.ventas_en_el_anio, recientes,
          opciones: cand.map(c => ({ clave: c.k, nombre: nombreDe[c.k] || bonito(c.k), stock: stock[c.k] })) });
      }
    }
    filas.push(f);
  }
  dudas.sort((a, b) => b.recientes - a.recientes || b.vendidas - a.vendidas);
  const espSinCatalogo = espera.filter(x => !filas.some(f => f.clientes_en_espera && llave(f.producto).includes(llave(x.titulo)))).map(x => x.titulo + (x.consola !== "OTRA" ? " (" + x.consola + ")" : ""));
  // solo lo relevante para que el análisis sea corto: con movimiento, con gente esperando o quieto con plata parada
  const mov = f => f.ventas_mes_actual * 3 + f.ventas_mes_pasado * 2 + f.ventas_ult_3_meses + f.ventas_en_el_anio * 0.25;
  // lo que ya viene en importación no se le muestra a Mati: no hay nada que decidir (Felipe ya lo pidió)
  const conMov = filas.filter(f => !(f.stock < 0) && (mov(f) > 0 || f.clientes_en_espera > 0)).sort((a, b) => mov(b) + b.clientes_en_espera * 3 - mov(a) - a.clientes_en_espera * 3).slice(0, 90);
  const nuevo = f => f.dias_desde_que_llego !== null && f.dias_desde_que_llego < 30;
  const recienLlegados = filas.filter(f => mov(f) === 0 && f.stock > 0 && nuevo(f)).sort((a, b) => a.dias_desde_que_llego - b.dias_desde_que_llego).slice(0, 25);
  const quietos = filas.filter(f => mov(f) === 0 && f.stock > 0 && !nuevo(f)).sort((a, b) => b.stock * (b.precio || 0) - a.stock * (a.precio || 0)).slice(0, 25);
  return { meses, tVentas, conMov, quietos, recienLlegados, espSinCatalogo, dudas: dudas.slice(0, 40), hayVentas: Object.keys(ventas).length > 0 };
}

/* ---------- Seguimiento de Mati: números desde el último informe y "¿acerté?" ---------- */
async function contextoVentas(env, tk) {
  const anio = new Date(Date.now() - 5 * 3600000).getUTCFullYear();
  const v = await leerDocFS(env, tk, "privado/ventas_" + anio);
  const txt = await (await fetch("https://pipegames.com.co/mensajeria/productos-catalogo.js?t=" + Date.now())).text();
  const conf = JSON.parse(((await leerDocFS(env, tk, "privado/equipo_mati_alias")) || {}).mapa || "{}");
  return { filas: JSON.parse((v && v.filas) || "[]"), tVentas: v ? Number(v.t) : 0, catalogo: JSON.parse(txt.slice(txt.indexOf("["), txt.lastIndexOf("]") + 1)), conf };
}
// unidades vendidas en el año de un producto (por nombre y consola, o por sus claves del catálogo)
function unidadesDe(cv, producto, consola) {
  const kn = claveNombre(producto, consola), claves = new Set();
  for (const p of cv.catalogo) if (claveNombre(p.n, p.p) === kn) [].concat(p.k || []).forEach(k => claves.add(k));
  let u = 0;
  for (const [, k0, n, pl, uu] of cv.filas) {
    const k = (cv.conf[k0] && cv.conf[k0] !== "AGOTADO") ? cv.conf[k0] : unificarClave(k0);
    if (claves.has(k) || claveNombre(n, pl) === kn) u += Number(uu) || 0;
  }
  return u;
}
// Ventas desde el último informe: el Excel manda totales por mes, así que se compara con la foto anterior
async function numerosSemana(env, tk, cv) {
  const actual = {};
  for (const [m, k, n, pl, u, v, g] of cv.filas) { const x = actual[m + "|" + k] ||= [0, 0, 0, n, pl]; x[0] += Number(u) || 0; x[1] += Number(v) || 0; x[2] += Number(g) || 0; }
  const prevDoc = await leerDocFS(env, tk, "privado/equipo_mati_semana").catch(() => null);
  const prev = prevDoc ? JSON.parse(prevDoc.mapa || "{}") : null;
  await escribirDocFS(env, tk, "privado/equipo_mati_semana", { t: Date.now(), mapa: JSON.stringify(Object.fromEntries(Object.entries(actual).map(([k, x]) => [k, x.slice(0, 3)]))) });
  const bog = new Date(Date.now() - 5 * 3600000), mesAct = bog.toISOString().slice(0, 7);
  const tot = { unidades: 0, ventas: 0, ganancia: 0 }, porProd = {};
  for (const [k, x] of Object.entries(actual)) {
    let du, dv, dg;
    if (prev) { const p = prev[k] || [0, 0, 0]; du = x[0] - p[0]; dv = x[1] - p[1]; dg = x[2] - p[2]; if (du <= 0) continue; }
    else { if (!k.startsWith(mesAct)) continue; du = x[0]; dv = x[1]; dg = x[2]; }
    tot.unidades += du; tot.ventas += dv; tot.ganancia += dg;
    const nom = x[3] + (x[4] ? " (" + x[4] + ")" : ""); porProd[nom] = (porProd[nom] || 0) + du;
  }
  const top = Object.entries(porProd).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([producto, unidades]) => ({ producto, unidades }));
  return { desde: prev ? Number(prevDoc.t) : null, periodo: prev ? "desde el último informe" : "en lo que va del mes", ...tot, top, ventasRecibidas: cv.tVentas || null };
}
// ¿Acertó Mati? Lo que marcaste "Ya lo compré" hace 30 días o más: cuánto se vendió desde entonces
async function seguimientoCompras(env, tk, cv) {
  const d = await leerDocFS(env, tk, "privado/equipo_mati_marcas");
  const mapa = JSON.parse((d && d.mapa) || "{}"), nuevos = [];
  for (const [k, v] of Object.entries(mapa)) {
    if (!v || typeof v !== "object" || v.ev) continue;
    const dias = (Date.now() - v.t) / 86400000;
    if (dias < 30 || dias > 150) continue;
    const [, producto = "", consola = ""] = k.split("|");
    const vendidas = Math.max(0, unidadesDe(cv, producto, consola) - (v.base || 0));
    const cant = Number(v.cant) || null;
    const resultado = vendidas === 0 ? "sin ventas" : (cant ? (vendidas >= Math.ceil(cant * 0.6) ? "acierto" : "lento") : "acierto");
    nuevos.push({ producto: producto.toUpperCase(), consola: consola.toUpperCase(), comprado: new Date(v.t).toISOString().slice(0, 10), dias: Math.round(dias), cantidad: cant, vendidas, resultado });
    v.ev = true;
  }
  const hd = await leerDocFS(env, tk, "privado/equipo_mati_aciertos").catch(() => null);
  const historial = [...nuevos, ...JSON.parse((hd && hd.lista) || "[]")].slice(0, 60);
  if (nuevos.length) {
    await escribirDocFS(env, tk, "privado/equipo_mati_marcas", { t: Date.now(), mapa: JSON.stringify(mapa) });
    await escribirDocFS(env, tk, "privado/equipo_mati_aciertos", { t: Date.now(), lista: JSON.stringify(historial) });
  }
  return { nuevos, historial };
}
async function correrMati(env, forzado) {
  const QUIEN = "mati";
  if (!env.FIREBASE_SA || !env.ANTHROPIC_API_KEY) throw new Error("faltan FIREBASE_SA o ANTHROPIC_API_KEY");
  const tk = await tokenServicio(env);
  const previo = await leerDocFS(env, tk, "privado/equipo_mati");
  if (!forzado && previo && Date.now() - Number(previo.t || 0) < 12 * 3600000) return { ok: true, omitido: "ya hay informe de hoy" };
  if (!forzado && !(await primerIntento(env, tk, QUIEN))) return { ok: true, omitido: "ya se intentó hace poco" };
  const d = await datosMati(env, tk);
  const cv = await contextoVentas(env, tk);
  const semana = await numerosSemana(env, tk, cv).catch(() => null);
  const seg = await seguimientoCompras(env, tk, cv).catch(() => ({ nuevos: [], historial: [] }));
  const aprendido = seg.historial.slice(0, 25).map(x => `${x.producto} (${x.consola}): ${x.resultado} — compró ${x.cantidad || "?"} el ${x.comprado} y vendió ${x.vendidas} en ${x.dias} días`).join("\n");
  const tabla = x => x.map(f => [f.producto, f.consola, f.stock, f.precio, f.ventas_mes_actual, f.ventas_mes_pasado, f.ventas_ult_3_meses, f.ventas_en_el_anio, f.ganancia_promedio_unidad, f.clientes_en_espera, f.dias_desde_que_llego === null ? "" : f.dias_desde_que_llego].join(" | ")).join("\n");
  const prompt = `Eres Mati, el Analista de Inventario de Pipe Games, tienda virtual de videojuegos físicos en Bogotá (PS4, PS5, Nintendo Switch y Switch 2, consolas y accesorios). Felipe compra pocas unidades por producto (normalmente de 3 a 6) en Amazon o en comercio local, con importación que tarda días o semanas, así que cada peso invertido cuenta.

TU TAREA: decirle a Felipe QUÉ RECOMPRAR esta semana, cuánto, y qué NO recomprar, usando SOLO los datos de abajo. No inventes datos ni lanzamientos.

CÓMO DECIDIR:
- Prioriza lo que se vende seguido y tiene poco o nada de stock, y lo que tiene clientes en lista de espera. Pesa más lo reciente (este mes y el pasado) que lo acumulado del año.
- Analiza SOLO ${d.meses.anio}: no hay datos de años anteriores y no debes suponer ni mencionar comparaciones con otros años.
- Ten en cuenta la ganancia por unidad: mejor recomprar lo que deja más.
- Los productos que ya vienen EN IMPORTACIÓN no aparecen en tus datos: Felipe ya los pidió. NUNCA los menciones (ni en el resumen, ni en alertas, ni para decir "no los pidas otra vez"). Si sugieres comprar algo, es porque NO está en stock ni viene en camino. Los artículos en estado DEVUELTO no cuentan: no están en importación ni disponibles. Stock 0 = agotado (incluye lo que ya salió del inventario del Excel). Stock vacío = producto del catálogo web que no está enlazado al Excel, o un nombre de ventas que no coincide exactamente con el inventario y Felipe todavía debe confirmar: en ese caso NO lo des por agotado, NO lo recomiendes recomprar y NO lo menciones en alertas (Felipe ya recibe esa pregunta aparte).
- Si un producto aparece con ventas pero nombre distinto al del catálogo, trátalo como el mismo juego (por ejemplo variantes de edición o consola escritas distinto).
- Señala el inventario quieto (stock sin ventas por más de 30 días desde que llegó) que conviene impulsar con promoción en vez de recomprar. La columna "días desde que llegó" dice hace cuánto entró esa mercancía; vacía = desconocido (llegó antes del 14 de noviembre de 2026).
- Sé concreto y breve. Cantidades sugeridas realistas (1 a 6).
${d.hayVentas ? "" : "\nATENCIÓN: todavía no llegaron las ventas del Excel; decide solo con stock y lista de espera y dilo en el resumen."}

Año analizado: ${d.meses.anio}. Mes actual ${d.meses.actual} (va en curso); mes pasado ${d.meses.ant1}.

PRODUCTOS CON MOVIMIENTO O DEMANDA (producto | consola | stock | precio venta | ventas mes actual | ventas mes pasado | ventas últimos 3 meses completos | ventas acumuladas en ${d.meses.anio} | ganancia promedio por unidad | clientes en espera | días desde que llegó):
${tabla(d.conMov) || "(sin datos)"}

CÓMO TE HA IDO CON TUS RECOMENDACIONES (compras que Felipe hizo por tu consejo y cuánto se vendió después). Aprende de esto: si algo parecido quedó sin ventas, sé más prudente con la cantidad; si fue acierto, puedes confiar más en ese tipo de producto:
${aprendido || "(todavía no hay seguimiento)"}

INVENTARIO QUIETO (sin ventas recientes, con stock y con más de 30 días desde que llegó o fecha desconocida):
${tabla(d.quietos) || "(ninguno)"}

RECIÉN LLEGADOS (menos de 30 días; es normal que aún no tengan ventas): NO los pongas en "impulsar" ni sugieras descuentos ni los llames stock quieto. Solo menciónalos si hay un dato útil (por ejemplo, clientes en espera a quienes avisar):
${tabla(d.recienLlegados) || "(ninguno)"}

PEDIDOS EN LISTA DE ESPERA QUE NO ESTÁN EN EL CATÁLOGO: ${d.espSinCatalogo.join("; ") || "ninguno"}

RESPONDE SOLO con JSON válido, sin texto antes ni después, con esta forma:
{"resumen":"3 a 5 líneas, cada una empieza con \"- \" y van separadas por \\n","recomprar":[{"producto":"","consola":"","cantidad":0,"prioridad":"alta|media|baja","motivo":"frase corta con el dato que lo justifica"}],"no_recomprar":[{"producto":"","consola":"","motivo":""}],"impulsar":[{"producto":"","consola":"","idea":"promoción o acción concreta"}],"pedir_nuevo":[{"producto":"","motivo":""}],"alertas":[{"tipo":"revisar|oportunidad|evitar|ordenar","titulo":"","que_pasa":"","que_hacer":""}]}
Máximo 12 en recomprar, 6 en no_recomprar, 6 en impulsar, 5 en pedir_nuevo, 4 alertas. Cada "motivo" o "idea" de máximo 18 palabras.
CÓMO ESCRIBIR (Felipe lo lee rápido en el celular):
- Español claro y natural, frases completas, sin abreviaturas, sin siglas raras y sin jerga técnica. Nada de frases telegráficas tipo "X: 30 ventas y consola sin catálogo".
${ESTILO_RESUMEN}
- En Mati, cada línea del resumen dice el dato que lo justifica, por ejemplo: "- EA Sports FC 26 (PS5): 6 vendidos este mes y 0 en stock; recompra 4." o "- Silent Hill Townfall (PS5): llegó el 24 de noviembre con 6 unidades; aún es pronto para juzgarlo."
- Cada alerta: "tipo" = revisar (un dato que parece raro y conviene verificar), oportunidad (algo que se puede vender), evitar (un error de compra a no cometer) u ordenar (algo a corregir en el catálogo o el Excel). "titulo" = 3 a 6 palabras con el producto. "que_pasa" = una frase con el dato concreto. "que_hacer" = una frase que empiece con un verbo y diga la acción exacta.
- Si citas un número, di de qué es (por ejemplo "78 unidades vendidas en 2026 según el Excel"). No uses bloques de código ni escribas nada fuera del JSON.`;
  // Se pide el informe; si llega cortado o con texto de más, se intenta una vez más pidiendo más brevedad
  const pedir = async extra => {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST", headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: env.ANTHROPIC_MODEL || "claude-sonnet-5-5", max_tokens: 16000, messages: [{ role: "user", content: prompt + extra }] })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error("Claude " + r.status + ": " + ((j.error && j.error.message) || ""));
    const texto = (j.content || []).filter(c => c.type === "text").map(c => c.text).join("");
    try { return { informe: leerJSONFlexible(texto), j }; }
    catch { return { error: (j.stop_reason === "max_tokens" ? "respuesta cortada en " + ((j.usage && j.usage.output_tokens) || "?") + " tokens" : "formato") + ": " + texto.slice(0, 80) + " … " + texto.slice(-80), j }; }
  };
  let res = await pedir("");
  if (!res.informe) res = await pedir("\n\nIMPORTANTE: sé muy breve (motivos de máximo 12 palabras, máximo 8 en recomprar) y responde SOLO el JSON, sin ``` ni texto adicional.");
  if (!res.informe) throw new Error("Mati no devolvió un informe válido (" + res.error + ")");
  const informe = res.informe, j = res.j;
  informe.dudas = d.dudas;
  if (semana) informe.semana = semana;
  if (seg.nuevos.length) informe.aciertos = seg.nuevos;
  informe.datos = { productosAnalizados: d.conMov.length + d.quietos.length, ventasDelExcel: d.hayVentas, ventasActualizadas: d.tVentas || null, tokens: j.usage || null };
  const ahora = Date.now();
  await escribirDocFS(env, tk, "privado/equipo_mati", { t: ahora, informe: JSON.stringify(informe) });
  // historial: los últimos 8 informes
  const h = await leerDocFS(env, tk, "privado/equipo_mati_hist").catch(() => null);
  const lista = [{ t: ahora, informe }, ...JSON.parse((h && h.lista) || "[]")].slice(0, 8);
  await escribirDocFS(env, tk, "privado/equipo_mati_hist", { t: ahora, lista: JSON.stringify(lista) });
  const top = (informe.recomprar || []).filter(x => x.prioridad === "alta").slice(0, 3).map(x => `${x.producto}${x.consola ? " " + x.consola : ""} (${x.cantidad})`).join(", ");
  await notificar(env, "📦 Mati: informe de inventario listo", (informe.resumen || "") + (top ? "\nPrioridad alta: " + top : "") + "\nVer en pipegames.com.co/equipo/", 3, ["package"]);
  return { ok: true, informe, t: ahora };
}
async function leerEquipo(env) {
  const tk = await tokenServicio(env);
  const mati = await leerDocFS(env, tk, "privado/equipo_mati");
  const anio = new Date(Date.now() - 5 * 3600000).getUTCFullYear();
  const v = await leerDocFS(env, tk, "privado/ventas_" + anio);
  const h = await leerDocFS(env, tk, "privado/equipo_mati_hist");
  const marcas = await leerDocFS(env, tk, "privado/equipo_mati_marcas");
  const alias = await leerDocFS(env, tk, "privado/equipo_mati_alias");
  let historial = JSON.parse((h && h.lista) || "[]");
  if (!historial.length && mati && mati.informe) historial = [{ t: Number(mati.t), informe: JSON.parse(mati.informe || "{}") }];
  return { mati: mati && mati.informe ? { t: Number(mati.t), informe: JSON.parse(mati.informe || "{}") } : null, historial,
    tomi: await leerInformes(env, tk, "tomi"), anto: await leerInformes(env, tk, "anto"),
    llegadas: JSON.parse(((await leerDocFS(env, tk, "privado/equipo_mati_llegadas")) || {}).mapa || "{}"),
    marcas: JSON.parse((marcas && marcas.mapa) || "{}"), alias: JSON.parse((alias && alias.mapa) || "{}"), ventas: v ? { t: Number(v.t), filas: JSON.parse(v.filas || "[]").length } : null };
}

/* ---------- Tomi · Vigía de Lanzamientos ----------
   Busca en la web (Serper) qué juegos salen en los próximos 3 meses para PS4, PS5, Switch y Switch 2,
   lo cruza con tus ventas de este año, tu catálogo y la lista de espera, y te dice qué preparar. */
async function serper(env, ruta, cuerpo) {
  const r = await fetch("https://google.serper.dev/" + ruta, { method: "POST", headers: { "X-API-KEY": env.SERPER_API_KEY, "Content-Type": "application/json" }, body: JSON.stringify(cuerpo) });
  if (!r.ok) throw new Error("búsqueda " + r.status);
  return r.json();
}
const MESES_EN = ["January","February","March","April","May","June","July","August","September","October","November","December"];
const MESES_ES = ["enero","febrero","marzo","abril","mayo","junio","julio","agosto","septiembre","octubre","noviembre","diciembre"];
async function datosTomi(env, tk) {
  if (!env.SERPER_API_KEY) throw new Error("falta el secreto SERPER_API_KEY");
  const bog = new Date(Date.now() - 5 * 3600000), anio = bog.getUTCFullYear(), m0 = bog.getUTCMonth();
  const mes = i => ({ en: MESES_EN[(m0 + i) % 12], es: MESES_ES[(m0 + i) % 12], a: anio + Math.floor((m0 + i) / 12) });
  const [a, b, c] = [mes(0), mes(1), mes(2)];
  const consultas = [
    ["search", `video game release dates ${a.en} ${a.a} PS5 Switch 2`], ["search", `video game release dates ${b.en} ${b.a}`], ["search", `upcoming video games ${c.en} ${c.a} release date`],
    ["search", `Nintendo Switch 2 upcoming games release dates ${b.a}`], ["search", `PS5 upcoming games release dates ${b.a}`],
    ["search", `lanzamientos videojuegos ${b.es} ${b.a} PS5 Nintendo Switch`],
    ["news", "release date announced Nintendo Switch 2 game"], ["news", "release date announced PS5 game"], ["news", "game delayed new release date"]
  ];
  const vistos = new Set(), resultados = [];
  const res = await Promise.all(consultas.map(([t, q]) => serper(env, t, { q, gl: "us", hl: "en", num: 10, ...(t === "news" ? { tbs: "qdr:m" } : {}) }).catch(() => ({}))));
  res.forEach(j => (j.organic || j.news || []).forEach(x => {
    if (!x.link || vistos.has(x.link)) return; vistos.add(x.link);
    resultados.push({ titulo: x.title, url: x.link, fecha: x.date || "", texto: x.snippet || "" });
  }));
  // Páginas con listas de lanzamientos: se lee el texto de las 2 primeras de las búsquedas por mes
  const listas = [];
  for (const j of res.slice(0, 2)) {
    const l = (j.organic || [])[0]; if (!l) continue;
    const r = await fetch("https://scrape.serper.dev", { method: "POST", headers: { "X-API-KEY": env.SERPER_API_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ url: l.link, includeMarkdown: true }) }).then(r => r.ok ? r.json() : null).catch(() => null);
    const txt = r && (r.markdown || r.text); if (txt) listas.push({ url: l.link, texto: String(txt).replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\n{3,}/g, "\n\n").slice(0, 14000) });
  }
  // Lo de Pipe Games: lo más vendido este año, catálogo y lista de espera
  const v = await leerDocFS(env, tk, "privado/ventas_" + anio);
  const porProd = {};
  for (const [, , n, pl, u] of JSON.parse((v && v.filas) || "[]")) { const k = n + " · " + pl; porProd[k] = (porProd[k] || 0) + (Number(u) || 0); }
  const masVendidos = Object.entries(porProd).sort((x, y) => y[1] - x[1]).slice(0, 40).map(([k, u]) => k + " (" + u + ")");
  const txt = await (await fetch("https://pipegames.com.co/mensajeria/productos-catalogo.js?t=" + Date.now())).text();
  const stock = (await (await fetch("https://pipegames.com.co/stock.json?t=" + Date.now())).json()).productos || {};
  const estado = p => { const k = [].concat(p.k || []); let q = cantidadClaves(stock, k.length > 1 ? k : k[0]); if (q === undefined && p.e) q = 0;
    return q === undefined ? "sin dato de stock" : q > 0 ? q + " en stock" : q < 0 ? "en importación (aún no llega)" : "AGOTADO"; };
  const catalogo = JSON.parse(txt.slice(txt.indexOf("["), txt.lastIndexOf("]") + 1)).filter(p => /PS4|PS5|SWITCH/.test(p.p)).map(p => p.n + " · " + p.p + ": " + estado(p));
  const adm = await leerDocFS(env, tk, "usuarios/" + env.ADMIN_UID);
  const esperaRaw = Object.values((adm && adm.espera) || {}).filter(x => x && x.estado !== "avisado");
  const espera = esperaRaw.map(x => x.titulo + (x.consola && x.consola !== "OTRA" ? " (" + x.consola + ")" : ""));
  return { hoy: bog.toISOString().slice(0, 10), meses: [a, b, c].map(x => x.es + " " + x.a), resultados: resultados.slice(0, 70), listas, masVendidos, catalogo, espera, esperaRaw, yaVendidos: Object.keys(porProd).map(k => k.split(" · ")[0]) };
}
// El cron corre cada 5 minutos: si un informe automático falla, no se reintenta antes de 3 horas (cada intento cuesta)
async function primerIntento(env, tk, quien) {
  const d = await leerDocFS(env, tk, "privado/equipo_intento_" + quien).catch(() => null);
  if (d && Date.now() - Number(d.t || 0) < 3 * 3600000) return false;
  await escribirDocFS(env, tk, "privado/equipo_intento_" + quien, { t: Date.now() });
  return true;
}
// JSON del modelo: tolera saltos de línea reales dentro de los textos (el resumen va por líneas)
function leerJSONFlexible(texto) {
  const crudo = texto.slice(texto.indexOf("{"), texto.lastIndexOf("}") + 1);
  try { return JSON.parse(crudo); } catch {}
  let out = "", enTexto = false, esc = false;
  for (const ch of crudo) {
    if (enTexto) {
      if (esc) { esc = false; out += ch; continue; }
      if (ch === "\\") { esc = true; out += ch; continue; }
      if (ch === '"') enTexto = false;
      out += ch === "\n" ? "\\n" : ch === "\r" ? "" : ch === "\t" ? " " : ch;
    } else { if (ch === '"') enTexto = true; out += ch; }
  }
  return JSON.parse(out);
}
// Formato común del resumen para todo el equipo (Mati, Tomi, Anto, Luca)
const ESTILO_RESUMEN = `- "resumen": de 3 a 5 líneas cortas separadas con salto de línea (\\n dentro del JSON). Cada línea empieza con "- ", trata UN solo tema y termina en punto (punto y aparte: nunca juntes dos temas en la misma línea). Empieza por lo más urgente.
- Cada producto o juego que nombres (en el resumen y en las alertas) lleva entre paréntesis su consola o consolas, y la fecha exacta cuando aplique (llegada, lanzamiento o venta), por ejemplo "Mario Kart World (Switch 2)" o "Until Dawn 2 (PS5, 15 de enero de 2027)". Nunca digas "el juego" o "la consola" sin nombrarlos.`;
// Guardar / borrar informes de cualquier miembro del equipo (último + historial de 8)
async function guardarInforme(env, tk, quien, informe) {
  const ahora = Date.now();
  await escribirDocFS(env, tk, "privado/equipo_" + quien, { t: ahora, informe: JSON.stringify(informe) });
  const h = await leerDocFS(env, tk, "privado/equipo_" + quien + "_hist").catch(() => null);
  const lista = [{ t: ahora, informe }, ...JSON.parse((h && h.lista) || "[]")].slice(0, 8);
  await escribirDocFS(env, tk, "privado/equipo_" + quien + "_hist", { t: ahora, lista: JSON.stringify(lista) });
  return ahora;
}
async function leerInformes(env, tk, quien) {
  const ult = await leerDocFS(env, tk, "privado/equipo_" + quien);
  const h = await leerDocFS(env, tk, "privado/equipo_" + quien + "_hist");
  let historial = JSON.parse((h && h.lista) || "[]");
  if (!historial.length && ult && ult.informe) historial = [{ t: Number(ult.t), informe: JSON.parse(ult.informe) }];
  return { historial };
}
async function pedirJSON(env, prompt, extraReintento) {
  const pedir = async extra => {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST", headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: env.ANTHROPIC_MODEL || "claude-sonnet-5-5", max_tokens: 16000, messages: [{ role: "user", content: prompt + extra }] })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error("Claude " + r.status + ": " + ((j.error && j.error.message) || ""));
    const texto = (j.content || []).filter(c => c.type === "text").map(c => c.text).join("");
    try { return { informe: leerJSONFlexible(texto), j }; }
    catch { return { error: (j.stop_reason === "max_tokens" ? "respuesta cortada en " + ((j.usage && j.usage.output_tokens) || "?") + " tokens" : "formato") + ": " + texto.slice(0, 80) + " … " + texto.slice(-80), j }; }
  };
  let res = await pedir("");
  if (!res.informe) res = await pedir(extraReintento);
  if (!res.informe) throw new Error("no devolvió un informe válido (" + res.error + ")");
  return res;
}
async function correrTomi(env, forzado) {
  const QUIEN = "tomi";
  if (!env.FIREBASE_SA || !env.ANTHROPIC_API_KEY) throw new Error("faltan FIREBASE_SA o ANTHROPIC_API_KEY");
  const tk = await tokenServicio(env);
  const previo = await leerDocFS(env, tk, "privado/equipo_tomi");
  if (!forzado && previo && Date.now() - Number(previo.t || 0) < 12 * 3600000) return { ok: true, omitido: "ya hay informe de hoy" };
  if (!forzado && !(await primerIntento(env, tk, QUIEN))) return { ok: true, omitido: "ya se intentó hace poco" };
  const d = await datosTomi(env, tk);
  const prompt = `Eres Tomi, el Vigía de Lanzamientos de Pipe Games, tienda virtual de videojuegos físicos en Bogotá, Colombia. Felipe vende juegos físicos de PS4, PS5, Nintendo Switch y Switch 2, consolas y accesorios. NO vende Xbox ni juegos de PC. Compra pocas unidades (3 a 6 por juego) en Amazon o en comercio local; la importación tarda días o semanas, así que necesita saber con tiempo qué viene.

Hoy es ${d.hoy}. TU TAREA: decirle a Felipe QUÉ JUEGOS SALEN en los próximos 3 meses (${d.meses.join(", ")}) para sus consolas, cuáles le conviene tener (preventa o pedido) y a qué clientes avisar.

REGLAS:
- Usa SOLO la información de los resultados de búsqueda de abajo. No inventes juegos ni fechas. Si una fecha no está confirmada (solo "2027", "invierno", rumor), dilo con fecha_confirmada=false.
- Cada lanzamiento debe llevar en "fuente" la URL del resultado de donde sale el dato.
- Solo juegos con edición FÍSICA probable para PS4, PS5, Switch o Switch 2. Ignora lo que sea solo de Xbox, PC o móvil, y lo exclusivamente digital.
- Incluye también noticias importantes: retrasos, fechas nuevas anunciadas, ediciones especiales.
- "interes" (alta|media|baja) según lo que se vende en Pipe Games: sagas o géneros parecidos a sus más vendidos de ${d.hoy.slice(0, 4)}, juegos muy esperados en Colombia, clientes en lista de espera. Lo de Nintendo y los deportes (FC, NBA) suele venderse bien.
- Mira el catálogo con su STOCK: "X en stock", "AGOTADO" o "en importación". Si un juego está AGOTADO, dilo así (nunca digas que lo tienes) y la acción es abrir preventa o pedirlo, no avisar ni promocionar (solo aplica a lanzamientos). Si tiene stock, dilo con la cantidad.
- NUNCA sugieras publicar ofertas, descuentos o promociones de algo que está AGOTADO o en importación.
- Si un juego YA APARECE en las ventas de Pipe Games de este año (lista de más vendidos), ya lo vendes: NO es un lanzamiento para ti y NO lo nombres en ninguna parte (eso es de Mati), aunque haya salido hace poco.
- REPARTO DEL EQUIPO: recomprar juegos que ya salieron hace tiempo (como Mario Kart 8 Deluxe) es trabajo de MATI, no tuyo. Tú NUNCA recomiendas recomprar un juego viejo ni hablas de su stock. Solo hablas de juegos que salen en los próximos 3 meses o que salieron en las últimas 4 semanas, y de noticias de lanzamientos (fechas nuevas, retrasos, ediciones especiales). Si un cliente en espera pide un juego viejo, ignóralo: eso lo maneja Mati.
- Tu trabajo son LANZAMIENTOS (juegos y ediciones nuevas, fechas, retrasos). IGNORA las ofertas y descuentos de tiendas o de fabricantes (Black Friday, Cyber Monday, rebajas de Nintendo o Sony): no son lanzamientos y no los menciones.
- "avisar_clientes": solo cuando un cliente en espera pide un LANZAMIENTO de tu lista (un juego nuevo o próximo) y hay una novedad real: ya tiene fecha, ya salió o ya tienes stock.
- Lee bien la lista de espera: si un cliente pide una CONSOLA (por ejemplo "Switch 2 edición Zelda"), no la confundas con un JUEGO del mismo nombre.
- "preventas": solo los que de verdad conviene pedir ya, con cantidad realista (1 a 6).
- "avisar_clientes": juegos que coinciden con la lista de espera.

CÓMO ESCRIBIR (Felipe lo lee rápido en el celular): español claro, frases completas, sin abreviaturas ni jerga. Fechas como "12 de diciembre de 2026".
${ESTILO_RESUMEN}
- En el "resumen" y en las alertas, CADA juego que nombres lleva entre paréntesis su consola o consolas y su fecha exacta si la tiene, por ejemplo: "Until Dawn 2 (PS5, 15 de enero de 2027)", "Professor Layton (Switch y Switch 2, 4 de diciembre de 2026)". Si la fecha no está confirmada escribe "fecha por confirmar" o el mes anunciado. Si un juego ya salió, di la fecha en que salió.
- COHERENCIA DE FECHAS: hoy es ${d.hoy}. Compara cada fecha con hoy: si ya pasó, escribe "salió el 19 de noviembre de 2026" (nunca "llega" ni "sale"). Si das una fecha exacta, NO digas que está sin confirmar; si de verdad no está confirmada, no pongas día exacto: escribe "fecha por confirmar" o solo el mes. Nunca mezcles las dos cosas.
- Cada línea dice QUÉ pasa, POR QUÉ te importa y QUÉ hacer, con una acción concreta y medible (por ejemplo "pide 3 unidades", "abre la preventa en Instagram", "avisa a los 2 clientes en espera"). Prohibidas las acciones vagas como "verifica tu stock" o "revisa".

LO MÁS VENDIDO EN PIPE GAMES ESTE AÑO (producto · consola (unidades)):
${d.masVendidos.join("\n") || "(sin datos de ventas)"}

CATÁLOGO ACTUAL CON STOCK (producto · consola: stock):
${d.catalogo.join("; ")}

LISTA DE ESPERA (clientes esperando):
${d.espera.join("; ") || "(vacía)"}

RESULTADOS DE BÚSQUEDA (título | fecha | url | texto):
${d.resultados.map(r => [r.titulo, r.fecha, r.url, r.texto].join(" | ")).join("\n")}

${d.listas.map(l => "PÁGINA CON LISTA DE LANZAMIENTOS (" + l.url + "):\n" + l.texto).join("\n\n")}

RESPONDE SOLO con JSON válido, sin texto antes ni después, con esta forma:
{"resumen":"3 a 5 líneas, cada una empieza con \"- \" y van separadas por \\n","lanzamientos":[{"titulo":"","consolas":["PS5"],"fecha":"12 de diciembre de 2026","fecha_iso":"2026-12-12","fecha_confirmada":true,"interes":"alta|media|baja","por_que":"una frase","accion":"una frase que empiece con un verbo","fuente":"url"}],"preventas":[{"titulo":"","consola":"","cantidad":0,"por_que":""}],"avisar_clientes":[{"titulo":"","que_decir":"mensaje corto para el cliente"}],"alertas":[{"tipo":"oportunidad|evitar|revisar","titulo":"","que_pasa":"","que_hacer":""}]}
Ordena "lanzamientos" por fecha. Máximo 15 lanzamientos, 6 preventas, 6 avisar_clientes, 4 alertas. Cada "por_que" y "accion" de máximo 20 palabras. Si no hay fecha exacta usa fecha_iso con el primer día del mes o del año. No uses bloques de código.`;
  const { informe, j } = await pedirJSON(env, prompt, "\n\nIMPORTANTE: sé muy breve (máximo 12 lanzamientos, frases de máximo 12 palabras) y responde SOLO el JSON, sin ``` ni texto adicional.");
  // seguro: fuera lo que Pipe Games ya vende (tiene ventas este año); eso es trabajo de Mati
  const norm = t => String(t || "").toUpperCase().normalize("NFD").replace(/\(.*?\)/g, "").replace(/[^A-Z0-9]/g, "").replace(/^THE/, "");
  const vendidos = d.yaVendidos.map(norm).filter(x => x.length >= 6);
  const yaLoVende = t => { const n = norm(t); return n.length >= 6 && vendidos.some(v => v === n || v.includes(n) || n.includes(v)); };
  const quitados = (informe.lanzamientos || []).filter(x => yaLoVende(x.titulo)).map(x => x.titulo);
  for (const campo of ["lanzamientos", "preventas", "avisar_clientes"]) if (Array.isArray(informe[campo])) informe[campo] = informe[campo].filter(x => !yaLoVende(x.titulo));
  if (quitados.length) informe.quitados = quitados;
  // clientes de la lista de espera interesados en cada preventa (para avisarles cuando la abras)
  const coincide = (a, b) => { const x = norm(a), y = norm(b); return x.length >= 5 && y.length >= 5 && (x.includes(y) || y.includes(x)); };
  const lz = informe.lanzamientos || [];
  for (const p of informe.preventas || []) {
    p.interesados = d.esperaRaw.filter(x => coincide(x.titulo, p.titulo)).slice(0, 15).map(x => ({ nombre: x.nombre || "", contacto: x.contacto || "", canal: x.canal || "", consola: x.consola || "" }));
    const l = lz.find(x => coincide(x.titulo, p.titulo)); if (l) { p.fecha = l.fecha; p.fecha_iso = l.fecha_iso; p.fecha_confirmada = l.fecha_confirmada; }
  }
  // seguro: lo que ya salió queda marcado como salido y con fecha confirmada
  for (const x of informe.lanzamientos || []) if (x.fecha_iso && x.fecha_iso < d.hoy && x.fecha_confirmada !== false) x.ya_salio = true;
  informe.hoy = d.hoy;
  informe.datos = { resultados: d.resultados.length, paginas: d.listas.map(l => l.url), tokens: j.usage || null };
  const t = await guardarInforme(env, tk, "tomi", informe);
  const top = (informe.lanzamientos || []).filter(x => x.interes === "alta").slice(0, 3).map(x => x.titulo + " (" + x.fecha + ")").join(", ");
  await notificar(env, "🎮 Tomi: lanzamientos de las próximas semanas", (informe.resumen || "") + (top ? "\nPara tener en cuenta: " + top : "") + "\nVer en pipegames.com.co/equipo/", 3, ["video_game"]);
  return { ok: true, informe, t };
}

/* ---------- Anto · Revisora de Precios ----------
   Compara tus precios con los de otras tiendas en Colombia (Google Shopping vía Serper) para los productos
   que más vendes y los que tienes en stock, y te dice qué subir, qué bajar y qué está bien. Nunca cambia precios sola. */
function precioCOP(t) {
  let x = String(t || "").replace(/[^\d.,]/g, "");
  if (!x) return null;
  x = x.replace(/[.,]\d{2}$/, "");          // centavos
  const n = Number(x.replace(/[.,]/g, ""));
  return n >= 10000 && n <= 20000000 ? n : null;
}
const PLATAFORMAS = /mercado ?libre|falabella|[eé]xito|linio|amazon|rappi|temu|aliexpress/i;
const NO_SIRVE = /usad|reacondicion|seminuev|digital|c[oó]digo|key\b|cuenta|alquiler|renta|\bcase\b|funda|skin|poster|figura|amiibo|soundtrack|gu[ií]a/i;
async function datosAnto(env, tk) {
  if (!env.SERPER_API_KEY) throw new Error("falta el secreto SERPER_API_KEY");
  const bog = new Date(Date.now() - 5 * 3600000), anio = bog.getUTCFullYear();
  const stock = (await (await fetch("https://pipegames.com.co/stock.json?t=" + Date.now())).json()).productos || {};
  const txt = await (await fetch("https://pipegames.com.co/mensajeria/productos-catalogo.js?t=" + Date.now())).text();
  const catalogo = JSON.parse(txt.slice(txt.indexOf("["), txt.lastIndexOf("]") + 1));
  // ventas del año por producto: unidades y costo promedio (venta - ganancia)
  const v = await leerDocFS(env, tk, "privado/ventas_" + anio);
  const conf = JSON.parse(((await leerDocFS(env, tk, "privado/equipo_mati_alias")) || {}).mapa || "{}");
  const vent = {};
  for (const [, k0, , , u, vv, g] of JSON.parse((v && v.filas) || "[]")) {
    const k = (conf[k0] && conf[k0] !== "AGOTADO") ? conf[k0] : unificarClave(k0);
    const x = vent[k] ||= { u: 0, v: 0, g: 0 }; x.u += Number(u) || 0; x.v += Number(vv) || 0; x.g += Number(g) || 0;
  }
  const filas = catalogo.filter(p => p.v > 0 && p.a !== false).map(p => {
    const k = [].concat(p.k || []);
    const st = cantidadClaves(stock, k.length > 1 ? k : k[0]);
    const s = k.reduce((a, kk) => { const x = vent[kk]; if (x) { a.u += x.u; a.v += x.v; a.g += x.g; } return a; }, { u: 0, v: 0, g: 0 });
    return { producto: p.n, consola: p.p, precio: p.v, stock: st, vendidas: s.u, costo: s.u ? Math.round((s.v - s.g) / s.u) : null, precio_promedio_venta: s.u ? Math.round(s.v / s.u) : null };
  }).filter(f => f.stock > 0);
  // los que más vendes primero, luego los que más plata tienen parada
  const elegidos = [...filas].sort((a, b) => b.vendidas - a.vendidas || b.stock * b.precio - a.stock * a.precio).slice(0, 30);
  const buscar = async f => {
    const q = f.producto + " " + (f.consola === "OTROS" ? "" : f.consola.replace("SWITCH 2", "Nintendo Switch 2").replace(/^SWITCH$/, "Nintendo Switch"));
    const j = await serper(env, "shopping", { q, gl: "co", hl: "es", num: 20 }).catch(() => ({}));
    f.ofertas = (j.shopping || []).map(o => ({ tienda: o.source, titulo: String(o.title || "").slice(0, 90), precio: precioCOP(o.price) }))
      .filter(o => o.precio && !NO_SIRVE.test(o.titulo) && !/pipe ?games/i.test(o.tienda || "")).slice(0, 10);
    // Plataformas (marketplaces): tus precios ahí son otros (los pones a mano), así que no se comparan con el catálogo
    for (const o of f.ofertas) o.plataforma = PLATAFORMAS.test(o.tienda || "");
    const ps = f.ofertas.filter(o => !o.plataforma).map(o => o.precio).sort((a, b) => a - b);
    f.competencia_min = ps[0] || null; f.competencia_mediana = ps.length ? ps[Math.floor(ps.length / 2)] : null;
  };
  for (let i = 0; i < elegidos.length; i += 6) await Promise.all(elegidos.slice(i, i + 6).map(buscar));
  return { hoy: bog.toISOString().slice(0, 10), productos: elegidos };
}
async function correrAnto(env, forzado) {
  if (!env.FIREBASE_SA || !env.ANTHROPIC_API_KEY) throw new Error("faltan FIREBASE_SA o ANTHROPIC_API_KEY");
  const QUIEN = "anto";
  const tk = await tokenServicio(env);
  const previo = await leerDocFS(env, tk, "privado/equipo_anto");
  if (!forzado && previo && Date.now() - Number(previo.t || 0) < 12 * 3600000) return { ok: true, omitido: "ya hay informe de hoy" };
  if (!forzado && !(await primerIntento(env, tk, QUIEN))) return { ok: true, omitido: "ya se intentó hace poco" };
  const d = await datosAnto(env, tk);
  const tabla = d.productos.map(f => `${f.producto} · ${f.consola} | tu precio ${f.precio} | stock ${f.stock} | vendidas ${f.vendidas} | costo aprox ${f.costo ?? "?"} | tiendas directas: ${f.ofertas.filter(o => !o.plataforma).map(o => o.tienda + " " + o.precio + " (" + o.titulo + ")").join("; ") || "sin resultados"} | plataformas (solo referencia): ${f.ofertas.filter(o => o.plataforma).map(o => o.tienda + " " + o.precio).join("; ") || "ninguna"}`).join("\n");
  const prompt = `Eres Anto, la Revisora de Precios de Pipe Games, tienda virtual de videojuegos físicos NUEVOS en Bogotá, Colombia (PS4, PS5, Switch, Switch 2, consolas y accesorios). Felipe vende por Instagram, WhatsApp, su página y Mercado Libre, con envío a todo el país.

Hoy es ${d.hoy}. TU TAREA: comparar el precio del CATÁLOGO de Felipe (pipegames.com.co, Instagram y WhatsApp) con el de otras tiendas en Colombia y decirle qué SUBIR, qué BAJAR y qué está BIEN. Tú no cambias precios: Felipe decide.

MUY IMPORTANTE: los precios de Felipe en Mercado Libre, Falabella y Éxito son DISTINTOS a los del catálogo (los pone a mano porque esas plataformas cobran comisión) y tú todavía no los conoces. Por eso:
- Compara el precio del catálogo SOLO contra "tiendas directas" (tiendas de videojuegos, Alkosto, Ktronix, Panamericana, tiendas con página propia).
- Las ofertas de "plataformas" (Mercado Libre, Falabella, Éxito, Amazon…) son SOLO REFERENCIA: no las uses para decidir subir o bajar el catálogo, y nunca digas que el catálogo debe igualar el precio de una plataforma. Puedes mencionarlas en una alerta si una plataforma está muy por debajo de tu catálogo.

REGLAS:
- Usa SOLO las ofertas de abajo. Descarta las que no sean el mismo producto: otra consola, otra edición, usado, digital, accesorio o paquete con otra cosa. Si después de descartar no queda nada comparable, ponlo en "sin_datos".
- Compara contra tiendas directas serias. Un precio muy bajo y aislado puede ser error o usado: no lo tomes como referencia única.
- "bajar": tu precio está claramente por encima (más de 8 %) del precio típico de la competencia y el producto no se está vendiendo bien. Sugiere un precio concreto, redondeado a miles terminados en 000 o 900.
- "subir": estás claramente por debajo (más de 8 %) y lo vendes bien, o estás por debajo de todas las tiendas. Sugiere un precio concreto.
- NUNCA sugieras un precio por debajo del costo aproximado + 10 %. Si para competir tendrías que vender a pérdida, dilo en una alerta.
- "bien": precio en línea con el mercado (dentro de ±8 %). Solo los más relevantes.
- Ten en cuenta que Felipe da atención personalizada y envío: no tiene que ser el más barato, sino estar en un rango razonable.

CÓMO ESCRIBIR (Felipe lo lee rápido en el celular): español claro, frases completas, sin abreviaturas. Precios como $189.900.
${ESTILO_RESUMEN}
- Cada línea del resumen dice el producto (consola), tu precio, el precio de referencia y qué hacer, por ejemplo: "- Mario Kart World (Switch 2): tu catálogo $289.900 y Alkosto $259.900; baja a $269.900."

PRODUCTOS (producto · consola | tu precio de catálogo | stock | vendidas este año | costo aprox | tiendas directas: tienda precio (título) | plataformas, solo referencia):
${tabla}

RESPONDE SOLO con JSON válido, sin texto antes ni después:
{"resumen":"3 a 5 líneas, cada una empieza con \\"- \\"","bajar":[{"producto":"","consola":"","tu_precio":0,"referencia":0,"tienda_referencia":"","sugerido":0,"motivo":"una frase"}],"subir":[{"producto":"","consola":"","tu_precio":0,"referencia":0,"tienda_referencia":"","sugerido":0,"motivo":""}],"bien":[{"producto":"","consola":"","tu_precio":0,"referencia":0,"motivo":""}],"sin_datos":[{"producto":"","consola":""}],"alertas":[{"tipo":"revisar|oportunidad|evitar","titulo":"","que_pasa":"","que_hacer":""}]}
Máximo 10 en bajar, 10 en subir, 8 en bien, 4 alertas. Cada "motivo" de máximo 20 palabras. No uses bloques de código.`;
  const { informe, j } = await pedirJSON(env, prompt, "\n\nIMPORTANTE: sé muy breve (máximo 6 por lista, motivos de 12 palabras) y responde SOLO el JSON.");
  informe.datos = { productos: d.productos.length, conOfertas: d.productos.filter(f => f.ofertas.length).length, tokens: j.usage || null };
  const t = await guardarInforme(env, tk, "anto", informe);
  await notificar(env, "💲 Anto: revisión de precios lista", (informe.resumen || "") + "\nVer en pipegames.com.co/equipo/", 3, ["moneybag"]);
  return { ok: true, informe, t };
}

/* ---------- Preguntas en la reunión: Felipe habla y Mati o Tomi responden con sus datos ---------- */
async function preguntarEquipo(env, quien, pregunta) {
  if (!env.FIREBASE_SA || !env.ANTHROPIC_API_KEY) throw new Error("faltan FIREBASE_SA o ANTHROPIC_API_KEY");
  pregunta = String(pregunta || "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 400);
  if (!pregunta) throw new Error("no escuché la pregunta");
  quien = quien === "tomi" ? "tomi" : "mati";
  const tk = await tokenServicio(env);
  const bog = new Date(Date.now() - 5 * 3600000), hoy = bog.toISOString().slice(0, 10);
  let contexto, persona;
  if (quien === "mati") {
    const cv = await contextoVentas(env, tk);
    const stock = (await (await fetch("https://pipegames.com.co/stock.json?t=" + Date.now())).json()).productos || {};
    const porProd = {};
    for (const [m, k0, n, pl, u, v, g] of cv.filas) {
      const k = (cv.conf[k0] && cv.conf[k0] !== "AGOTADO") ? cv.conf[k0] : unificarClave(k0);
      const x = porProd[k] ||= { n, pl, m: {} }; const y = x.m[m] ||= [0, 0, 0]; y[0] += Number(u) || 0; y[1] += Number(v) || 0; y[2] += Number(g) || 0;
    }
    const ventas = Object.values(porProd).map(x => x.n + " · " + x.pl + ": " + Object.entries(x.m).sort().map(([m, y]) => m.slice(5) + "=" + y.join("/")).join(" ")).join("\n");
    const cat = cv.catalogo.map(p => { const k = [].concat(p.k || []); let q = cantidadClaves(stock, k.length > 1 ? k : k[0]); if (q === undefined && p.e) q = 0;
      return p.n + " · " + p.p + ": precio " + p.v + ", " + (q === undefined ? "sin dato" : q > 0 ? q + " en stock" : q < 0 ? "en importación" : "agotado"); }).join("\n");
    const ult = await leerDocFS(env, tk, "privado/equipo_mati");
    persona = "Eres Mati, el Analista de Inventario de Pipe Games (tienda virtual de videojuegos físicos en Bogotá de Felipe). Respondes preguntas sobre ventas, ganancias, stock y precios usando SOLO los datos de abajo.";
    contexto = `Hoy es ${hoy}. VENTAS DE ${hoy.slice(0, 4)} por producto (mes=unidades/ventas en pesos/ganancia en pesos):\n${ventas}\n\nCATÁLOGO CON PRECIO Y STOCK:\n${cat}\n\nTU ÚLTIMO INFORME (resumen):\n${ult && ult.informe ? (JSON.parse(ult.informe).resumen || "") : "(sin informe)"}`;
  } else {
    const ult = await leerDocFS(env, tk, "privado/equipo_tomi");
    const inf = ult && ult.informe ? JSON.parse(ult.informe) : {};
    let web = "";
    if (env.SERPER_API_KEY) {
      const [a, b] = await Promise.all([serper(env, "search", { q: pregunta + " release date", gl: "us", hl: "en", num: 6 }).catch(() => ({})), serper(env, "news", { q: pregunta, gl: "us", hl: "en", num: 6 }).catch(() => ({}))]);
      web = [...(a.organic || []), ...(b.news || [])].map(x => `${x.title} | ${x.date || ""} | ${x.snippet || ""}`).join("\n");
    }
    persona = "Eres Tomi, el Vigía de Lanzamientos de Pipe Games (tienda virtual de videojuegos físicos en Bogotá de Felipe; vende PS4, PS5, Switch y Switch 2, no Xbox). Respondes preguntas sobre lanzamientos, fechas y novedades usando SOLO tu último informe y los resultados de búsqueda de abajo.";
    contexto = `Hoy es ${hoy}. TU ÚLTIMO INFORME:\n${JSON.stringify({ resumen: inf.resumen, lanzamientos: (inf.lanzamientos || []).map(x => [x.titulo, (x.consolas || []).join("/"), x.fecha, x.fecha_confirmada ? "confirmada" : "por confirmar"].join(" | ")) })}\n\nBÚSQUEDA EN INTERNET SOBRE LA PREGUNTA:\n${web || "(sin resultados)"}`;
  }
  const reglas = `\n\nCÓMO RESPONDER: te escuchan en voz alta durante una reunión. Responde en español, en 1 a 4 frases cortas, directo al punto, sin listas, sin viñetas, sin markdown ni emojis. Di los productos con su consola. Si te piden una cifra, calcúlala con los datos y dila clara (por ejemplo "vendiste 6 unidades por 1.380.000 pesos"). Si el dato no está, dilo con honestidad y sugiere cómo conseguirlo. No inventes.`;
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST", headers: { "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: env.ANTHROPIC_MODEL || "claude-sonnet-5-5", max_tokens: 500,
      system: [{ type: "text", text: persona + reglas }, { type: "text", text: contexto, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: pregunta }] })
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("Claude " + r.status + ": " + ((j.error && j.error.message) || ""));
  const respuesta = (j.content || []).filter(c => c.type === "text").map(c => c.text).join(" ").replace(/[*_#`]/g, "").trim();
  return { ok: true, quien, respuesta: respuesta || "No tengo una respuesta para eso.", uso: j.usage || null };
}
async function borrarInforme(env, quien, t) {
  t = Number(t); if (!t) throw new Error("falta el informe");
  const tk = await tokenServicio(env);
  let lista = (await leerInformes(env, tk, quien)).historial.filter(x => Number(x.t) !== t);
  await escribirDocFS(env, tk, "privado/equipo_" + quien + "_hist", { t: Date.now(), lista: JSON.stringify(lista) });
  const actual = await leerDocFS(env, tk, "privado/equipo_" + quien);
  if (actual && Number(actual.t) === t) { const sig = lista[0]; await escribirDocFS(env, tk, "privado/equipo_" + quien, sig ? { t: Number(sig.t), informe: JSON.stringify(sig.informe) } : { t: 0, informe: "" }); }
  return { ok: true, quedan: lista.length };
}
// Eliminar un informe del historial (si era el último, queda como último el anterior)
async function borrarMati(env, t) {
  t = Number(t); if (!t) throw new Error("falta el informe");
  const tk = await tokenServicio(env);
  const h = await leerDocFS(env, tk, "privado/equipo_mati_hist");
  let lista = JSON.parse((h && h.lista) || "[]");
  const actual = await leerDocFS(env, tk, "privado/equipo_mati");
  if (!lista.length && actual) lista = [{ t: Number(actual.t), informe: JSON.parse(actual.informe || "{}") }];
  lista = lista.filter(x => Number(x.t) !== t);
  await escribirDocFS(env, tk, "privado/equipo_mati_hist", { t: Date.now(), lista: JSON.stringify(lista) });
  if (actual && Number(actual.t) === t) {
    // t viejo = el lunes siguiente igual genera uno nuevo
    const sig = lista[0];
    await escribirDocFS(env, tk, "privado/equipo_mati", sig ? { t: Number(sig.t), informe: JSON.stringify(sig.informe) } : { t: 0, informe: "" });
  }
  return { ok: true, quedan: lista.length };
}
const claveNombre = (n, c) => (String(n || "") + "|" + String(c || "")).toUpperCase().normalize("NFD").replace(/[^A-Z0-9|]/g, "");
// Felipe marca que un producto llegó hace poco (no es stock quieto); vacío = deshacer
async function llegadaMati(env, producto, consola, hecho) {
  const tk = await tokenServicio(env);
  const d = await leerDocFS(env, tk, "privado/equipo_mati_llegadas");
  const mapa = JSON.parse((d && d.mapa) || "{}"), k = claveNombre(producto, consola).slice(0, 200);
  if (hecho) mapa[k] = Date.now(); else delete mapa[k];
  for (const [kk, t] of Object.entries(mapa)) if (Date.now() - t > 60 * 86400000) delete mapa[kk];   // a los 60 días ya no hace falta
  await escribirDocFS(env, tk, "privado/equipo_mati_llegadas", { t: Date.now(), mapa: JSON.stringify(mapa) });
  return { ok: true };
}
// Felipe confirma una duda de Mati: el nombre de ventas es tal producto del stock, o sí está agotado ("AGOTADO"); vacío = deshacer
async function confirmarMati(env, clave, destino) {
  const tk = await tokenServicio(env);
  const d = await leerDocFS(env, tk, "privado/equipo_mati_alias");
  const mapa = JSON.parse((d && d.mapa) || "{}");
  clave = String(clave || "").slice(0, 200); destino = String(destino || "").slice(0, 200);
  if (!clave) throw new Error("falta la clave");
  if (destino) mapa[clave] = destino; else delete mapa[clave];
  await escribirDocFS(env, tk, "privado/equipo_mati_alias", { t: Date.now(), mapa: JSON.stringify(mapa) });
  return { ok: true };
}
// "Ya lo compré" / "Hecho" en una recomendación de Mati
async function marcarMati(env, clave, hecho, cantidad) {
  const tk = await tokenServicio(env);
  const d = await leerDocFS(env, tk, "privado/equipo_mati_marcas");
  const mapa = JSON.parse((d && d.mapa) || "{}");
  if (hecho) {
    // se guarda cuánto se había vendido hasta hoy, para saber en un mes si la compra se vendió
    const [, producto = "", consola = ""] = String(clave).split("|");
    const base = await contextoVentas(env, tk).then(cv => unidadesDe(cv, producto, consola)).catch(() => 0);
    mapa[String(clave).slice(0, 200)] = { t: Date.now(), base, cant: Number(cantidad) || null };
  } else delete mapa[clave];
  const tt = v => typeof v === "number" ? v : (v && v.t) || 0;
  const claves = Object.keys(mapa).sort((a, b) => tt(mapa[b]) - tt(mapa[a])).slice(0, 400);
  await escribirDocFS(env, tk, "privado/equipo_mati_marcas", { t: Date.now(), mapa: JSON.stringify(Object.fromEntries(claves.map(k => [k, mapa[k]]))) });
  return { ok: true };
}


/* ---------- Mercado Libre: conexión OAuth (para Luca · Mercado Ads, y luego stock) ----------
   Secretos en este Worker: ML_CLIENT_ID y ML_CLIENT_SECRET (de developers.mercadolibre.com.co → Mis aplicaciones).
   En la aplicación de Mercado Libre, la URL de redireccionamiento debe ser exactamente ML_CALLBACK.
   El token queda en Firebase (privado/ml) y se renueva solo. */
const ML_CALLBACK = "https://skydropx-pipegames.pipe-games22.workers.dev/ml/callback";
const paginaML = (titulo, texto, ok = true) => new Response(`<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${titulo}</title><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0f1115;color:#f2f2f2;font-family:system-ui,sans-serif;padding:16px"><div style="max-width:520px;background:#181b22;border-radius:14px;padding:26px"><h1 style="font-size:21px;margin:0 0 10px;color:${ok ? "#ffe600" : "#ff7b7b"}">${titulo}</h1><p style="color:#c8ccd4;line-height:1.5">${texto}</p></div></body></html>`, { status: ok ? 200 : 400, headers: { "Content-Type": "text/html; charset=utf-8" } });
async function rutasML(req, env, url, responder) {
  const ruta = url.pathname;
  if (!env.ML_CLIENT_ID || !env.ML_CLIENT_SECRET) return paginaML("Falta configurar Mercado Libre", "Agrega los secretos ML_CLIENT_ID y ML_CLIENT_SECRET en el Worker de Cloudflare.", false);
  const tk = await tokenServicio(env);
  if (ruta === "/ml/conectar") {
    if (!env.CLAVE_AGENTE || url.searchParams.get("clave") !== env.CLAVE_AGENTE) return paginaML("No autorizado", "Abre este enlace agregando ?clave= con tu CLAVE_AGENTE.", false);
    const estado = crypto.randomUUID();
    await escribirDocFS(env, tk, "privado/ml_estado", { estado, t: Date.now() });
    const u = new URL("https://auth.mercadolibre.com.co/authorization");
    u.searchParams.set("response_type", "code"); u.searchParams.set("client_id", env.ML_CLIENT_ID);
    u.searchParams.set("redirect_uri", ML_CALLBACK); u.searchParams.set("state", estado);
    return Response.redirect(u.toString(), 302);
  }
  if (ruta === "/ml/callback") {
    if (url.searchParams.get("error")) return paginaML("Mercado Libre no autorizó", String(url.searchParams.get("error_description") || url.searchParams.get("error")).replace(/[<>&]/g, ""), false);
    const st = await leerDocFS(env, tk, "privado/ml_estado");
    if (!st || st.estado !== url.searchParams.get("state") || Date.now() - Number(st.t) > 15 * 60000) return paginaML("Enlace vencido", "Vuelve a abrir el enlace de conexión (/ml/conectar).", false);
    const r = await fetch("https://api.mercadolibre.com/oauth/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ grant_type: "authorization_code", client_id: env.ML_CLIENT_ID, client_secret: env.ML_CLIENT_SECRET, code: url.searchParams.get("code") || "", redirect_uri: ML_CALLBACK }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.access_token) return paginaML("No se pudo conectar", "Mercado Libre respondió: " + String(j.message || j.error || r.status).replace(/[<>&]/g, ""), false);
    await guardarTokenML(env, tk, j);
    await escribirDocFS(env, tk, "privado/ml_estado", { estado: "usado", t: Date.now() });
    const yo = await (await fetch("https://api.mercadolibre.com/users/me", { headers: { Authorization: "Bearer " + j.access_token } })).json().catch(() => ({}));
    await notificar(env, "🟡 Mercado Libre conectado", `Cuenta ${yo.nickname || j.user_id} conectada a Pipe Games.`, 3, ["handshake"]);
    return paginaML("¡Mercado Libre conectado!", `La cuenta <b>${String(yo.nickname || j.user_id).replace(/[<>&]/g, "")}</b> quedó conectada. Ya puedes cerrar esta página.`);
  }
  if (ruta === "/ml/estado") {
    if (!env.CLAVE_AGENTE || url.searchParams.get("clave") !== env.CLAVE_AGENTE) return responder({ ok: false, error: "Agrega ?clave= con tu CLAVE_AGENTE" }, 401);
    try { return responder(await estadoML(env)); } catch (e) { return responder({ ok: false, error: String(e.message || e) }, 500); }
  }
  return responder({ error: "Ruta no encontrada" }, 404);
}
// Copia en memoria del token de Mercado Libre: sin ella, cada consulta a Mercado Libre leía Firebase (miles de lecturas por hora)
let cacheML = { token: "", userId: "", expira: 0 };
async function guardarTokenML(env, tk, j) {
  cacheML = { token: j.access_token, userId: String(j.user_id || cacheML.userId || ""), expira: Date.now() + (Number(j.expires_in) || 21600) * 1000 - 300000 };
  await escribirDocFS(env, tk, "privado/ml", { access_token: j.access_token, refresh_token: j.refresh_token || "", user_id: String(j.user_id || ""), expira: Date.now() + (Number(j.expires_in) || 21600) * 1000 - 300000, t: Date.now() });
}
// Token vigente de Mercado Libre (se renueva con el refresh_token cuando vence; Mercado Libre entrega uno nuevo cada vez)
async function tokenML(env) {
  if (cacheML.token && Date.now() < cacheML.expira) return { token: cacheML.token, userId: cacheML.userId };
  const tk = await tokenServicio(env);
  const d = await leerDocFS(env, tk, "privado/ml");
  if (!d || !d.access_token) throw new Error("Mercado Libre no está conectado: abre /ml/conectar");
  if (Date.now() < Number(d.expira)) { cacheML = { token: d.access_token, userId: d.user_id, expira: Number(d.expira) }; return { token: d.access_token, userId: d.user_id }; }
  const r = await fetch("https://api.mercadolibre.com/oauth/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams({ grant_type: "refresh_token", client_id: env.ML_CLIENT_ID, client_secret: env.ML_CLIENT_SECRET, refresh_token: d.refresh_token }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) { await alertaError(env, "Mercado Libre desconectado", "No se pudo renovar el acceso: " + (j.message || r.status) + ". Vuelve a abrir /ml/conectar."); throw new Error("Mercado Libre: hay que volver a conectar (" + (j.message || r.status) + ")"); }
  await guardarTokenML(env, tk, j);
  return { token: j.access_token, userId: String(j.user_id || d.user_id) };
}
async function apiML(env, ruta, extra = {}) {
  const { token } = await tokenML(env);
  const r = await fetch("https://api.mercadolibre.com" + ruta, { ...extra, headers: { Authorization: "Bearer " + token, Accept: "application/json", ...(extra.headers || {}) } });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, status: r.status, j };
}
async function estadoML(env) {
  const yo = await apiML(env, "/users/me");
  if (!yo.ok) return { ok: false, error: "users/me " + yo.status, detalle: yo.j };
  // ¿Tiene Product Ads (Mercado Ads) habilitado? → anunciante
  const ads = await apiML(env, "/advertising/advertisers?product_id=PADS", { headers: { "Api-Version": "1" } });
  return { ok: true, cuenta: { id: yo.j.id, nickname: yo.j.nickname, sitio: yo.j.site_id, reputacion: yo.j.seller_reputation && yo.j.seller_reputation.power_seller_status },
    mercadoAds: ads.ok ? (ads.j.advertisers || ads.j).slice ? (ads.j.advertisers || []).map(a => ({ id: a.advertiser_id, sitio: a.site_id, nombre: a.advertiser_name })) : ads.j : { error: ads.status, detalle: ads.j } };
}

// Puerta de la sincronización de stock: { metodo, ruta, cuerpo } → API de Mercado Libre con el token guardado.
// Lectura: publicaciones, pedidos y la cuenta. Escritura: solo la CANTIDAD disponible de una publicación (o de sus variantes).
const ML_LEER = /^\/(users\/me|users\/\d+\/items\/search(\?[^\s#]*)?|items\?ids=[A-Z0-9,]+(&attributes=[a-z_,]+)?|items\/MCO\d+(\/variations)?|orders\/search(\?[^\s#]*)?|shipments\/\d+|orders\/\d+\/billing_info|sites\/MCO\/listing_prices\?[^\s#]*|users\/\d+\/shipping_options\/free\?[^\s#]*)$/;
const ML_ESCRIBIR = /^\/items\/MCO\d+$/;
// cuentas con varios depósitos (multi-origen): el stock se cambia en el "user product" por depósito
const ML_UP_LEER = /^\/user-products\/MCOU\d+\/stock$/;
const ML_UP_ESCRIBIR = /^\/user-products\/MCOU\d+\/stock\/type\/(seller_warehouse|selling_address)$/;
async function proxyML(req, env, responder) {
  if (!env.CLAVE_AGENTE || req.headers.get("X-Clave") !== env.CLAVE_AGENTE) return responder({ ok: false, error: "No autorizado" }, 401);
  let b; try { b = await req.json(); } catch { return responder({ ok: false, error: "JSON inválido" }, 400); }
  const metodo = String(b.metodo || "GET").toUpperCase(), ruta = String(b.ruta || "");
  try {
    if (metodo === "GET" && ML_UP_LEER.test(ruta)) {
      const { token } = await tokenML(env);
      const r = await fetch("https://api.mercadolibre.com" + ruta, { headers: { Authorization: "Bearer " + token, Accept: "application/json" } });
      const j = await r.json().catch(() => ({}));
      return responder({ ok: r.ok, status: r.status, datos: { ...j, x_version: r.headers.get("x-version") } }, r.ok ? 200 : 502);
    }
    if (metodo === "PUT" && ML_UP_ESCRIBIR.test(ruta)) {
      const c = b.cuerpo || {}, v = String(b.version || "");
      let limpio = null;
      if (Number.isInteger(c.quantity) && c.quantity >= 0) limpio = { quantity: c.quantity };
      else if (Array.isArray(c.locations)) limpio = { locations: c.locations.filter(l => l && Number.isInteger(l.quantity) && l.quantity >= 0).map(l => ({ store_id: String(l.store_id || ""), network_node_id: String(l.network_node_id || ""), quantity: l.quantity })) };
      if (!limpio || !/^\d+$/.test(v)) return responder({ ok: false, error: "Solo cantidad (quantity o locations) y la versión x-version" }, 400);
      const { token } = await tokenML(env);
      const r = await fetch("https://api.mercadolibre.com" + ruta, { method: "PUT", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json", "x-version": v }, body: JSON.stringify(limpio) });
      const j = await r.json().catch(() => ({}));
      return responder({ ok: r.ok, status: r.status, datos: j }, r.ok ? 200 : 502);
    }
    if (metodo === "GET") {
      if (!ML_LEER.test(ruta)) return responder({ ok: false, error: "Ruta no permitida: " + ruta }, 403);
      const r = await apiML(env, ruta);
      return responder({ ok: r.ok, status: r.status, datos: r.j }, r.ok ? 200 : 502);
    }
    if (metodo === "PUT") {
      if (!ML_ESCRIBIR.test(ruta)) return responder({ ok: false, error: "Ruta no permitida: " + ruta }, 403);
      const c = b.cuerpo || {}, limpio = {};
      if (Number.isInteger(c.available_quantity) && c.available_quantity >= 0) limpio.available_quantity = c.available_quantity;
      // precio: solo lo usan las llegadas de importación con precio en LISTADO (marketplaces/precios.js)
      else if (Number.isInteger(c.price) && c.price >= 1000 && c.price <= 50000000) limpio.price = c.price;
      // reactivar una publicación pausada cuando llega mercancía con precio en LISTADO (nunca pausar ni cerrar desde aquí)
      else if (c.status === "active" && Object.keys(c).length === 1) limpio.status = "active";
      else if (Array.isArray(c.variations)) limpio.variations = c.variations.filter(v => v && v.id && Number.isInteger(v.available_quantity) && v.available_quantity >= 0).map(v => ({ id: v.id, available_quantity: v.available_quantity }));
      if (!Object.keys(limpio).length) return responder({ ok: false, error: "Solo se puede cambiar available_quantity, price o status=active" }, 400);
      const r = await apiML(env, ruta, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(limpio) });
      return responder({ ok: r.ok, status: r.status, datos: r.ok ? { id: r.j.id, available_quantity: r.j.available_quantity, price: r.j.price, status: r.j.status } : r.j }, r.ok ? 200 : 502);
    }
    return responder({ ok: false, error: "Método no permitido" }, 405);
  } catch (e) { return responder({ ok: false, error: String(e.message || e) }, 500); }
}

/* ---------- Pedidos de Mercado Libre, Falabella y Éxito ----------
   Firebase privado/pedidos = { desde (ms), lista: JSON { "ML-<id>" | "FA-<id>" | "EX-<orden>": pedido } } (últimos 20 días).
   pedido = { id, canal: "ML"|"FA", fecha, estado, items: [{ ref, var, titulo, cant, unit }], cliente, plataforma,
              neto, detalle, llaves: [llave del Excel por ítem] (las pone la sincronización), anotado: 0|fecha }
   - La sincronización de stock (GitHub) lee /sync/pedidos?para=sync (sin datos de clientes) y descuenta en las dos
     plataformas los pedidos que el Excel todavía no anotó.
   - La macro del Excel lee /sync/pedidos?para=excel (con cliente y precio) y los anota; luego marca /sync/anotados.
   Secretos opcionales: FALABELLA_USER_ID y FALABELLA_API_KEY (pedidos de Falabella), GITHUB_TOKEN (dispara la sincronización al llegar un pedido). */
// retenciones: Mercado Libre no le reporta impuestos a Felipe → no se descuentan (regla de Felipe, 10-dic-2026: "solo el total que indica el sistema")
const RET_ML = 0;
let ULTIMO_ERROR_MP = "", COSTOS_FLEX = {};
const FLEX_ML = 10000;        // costo del mensajero en una venta Flex (Esneyder)
async function leerPedidos(env, tk) {
  const d = await leerDocFS(env, tk, "privado/pedidos");
  let lista = {}; try { lista = JSON.parse(d && d.lista || "{}"); } catch {}
  const desde = Number(d && d.desde) || 0;
  // solo cuentan las ventas hechas desde el inicio del sistema: un aviso de un pedido viejo (envío, entrega, calificación) no es venta nueva
  if (desde) for (const [k, v] of Object.entries(lista)) if (Date.parse(v.fecha) < desde) delete lista[k];
  return { desde, lista };
}
async function guardarPedidos(env, tk, p) {
  const limite = Date.now() - 20 * 864e5;
  // 14-dic-2026: dos procesos pueden guardar casi al tiempo (sincronización de ML, de Falabella, la macro del Excel,
  // la revisión programada). Antes de guardar se vuelve a leer lo último y se conserva lo que otro proceso ya dejó:
  // la marca de anotado, las llaves del Excel y los pedidos nuevos. Así una corrida no borra lo que guardó otra
  // (pasó con Ghost of Tsushima y Spider-Man Miles Morales: quedaron "sin anotar" y se restaban dos veces).
  try {
    const ult = await leerPedidos(env, tk);
    for (const [k, v] of Object.entries(ult.lista || {})) {
      const m = p.lista[k];
      if (!m) { p.lista[k] = v; continue; }
      // DESMARCAR (21-dic-2026): la marca "desm" (hora en que se desmarcó) manda sobre la de anotado: si lo guardado
      // se desmarcó después de que este proceso leyó, se toma lo guardado; si este proceso es el que desmarca, se respeta
      const dv = Number(v.desm) || 0, dm = Number(m.desm) || 0;
      if (dv > dm) { m.desm = dv; m.anotado = v.anotado; }
      else if (dm > dv) { /* este proceso desmarcó: no se vuelve a poner la marca vieja */ }
      else if (v.anotado && !m.anotado) m.anotado = v.anotado;
      if (v.nv) m.nv = 1;
      if (v.av) m.av = 1;
      if ((v.llaves || []).some(Boolean) && !(m.llaves || []).some(Boolean)) m.llaves = v.llaves;
    }
    if (!p.desde && ult.desde) p.desde = ult.desde;
  } catch (e) { /* si la relectura falla, se guarda como antes */ }
  for (const [k, v] of Object.entries(p.lista)) if (Date.parse(v.fecha) < limite) delete p.lista[k];
  await escribirDocFS(env, tk, "privado/pedidos", { desde: p.desde || Date.now(), lista: JSON.stringify(p.lista) });
}
const nombreBonito = t => String(t || "").trim().replace(/\s+/g, " ").toUpperCase();
// Un pedido de Mercado Libre con su envío y lo que te queda.
// REGLA DE FELIPE (10-dic-2026): el PRECIO VENTA es el NETO que muestra Mercado Libre (ya sin comisión, impuestos
// ni envío). El ÚNICO cálculo es en Flex: neto − $10.000 (mensajero). El neto se toma de Mercado Pago
// (net_received_amount de cada pago aprobado). Si Mercado Pago no responde, se usa el cálculo aproximado de antes
// y el detalle lo dice ("cálculo aprox.") para revisarlo a mano.
async function netoMercadoPago(env, j) {
  try {
    const { token } = await tokenML(env);
    let suma = 0, pagos = 0, envioDescontado = false;
    for (const p of (j.payments || [])) {
      if (p.status !== "approved") continue;
      const r = await fetch("https://api.mercadopago.com/v1/payments/" + p.id, { headers: { Authorization: "Bearer " + token, Accept: "application/json" } });
      const pj = await r.json().catch(() => ({}));
      // el neto ("Total" del detalle de la venta en ML: precio − cargos + bonificaciones − impuestos − envío) está en transaction_details
      const net = typeof pj.net_received_amount === "number" ? pj.net_received_amount : pj.transaction_details && pj.transaction_details.net_received_amount;
      if (!r.ok || typeof net !== "number") { ULTIMO_ERROR_MP = `pago ${p.id}: HTTP ${r.status} sin neto (${Object.keys(pj.transaction_details || {}).join(",")})`; return null; }
      suma += net; pagos++;
      if ((pj.fee_details || []).some(f => /shipping/i.test(String(f.type || "")))) envioDescontado = true;
    }
    if (!pagos) ULTIMO_ERROR_MP = "sin pagos aprobados: " + JSON.stringify((j.payments || []).map(p => [p.id, p.status]));
    return pagos ? { neto: suma, envioDescontado } : null;
  } catch (e) { ULTIMO_ERROR_MP = "excepción " + e.message; return null; }
}
// Día en que hay que despachar un envío de Mercado Libre (aaaa-mm-dd), según /shipments/{id}:
// Flex (self_service) = día de entrega; agencia/colecta = día límite de despacho (pay_before); si Mercado Libre
// retiene la etiqueta hasta otro día (buffering) y es más tarde, ese día. "" si no se sabe (la macro lo deja en la lista).
function fechaDespachoML(s) {
  const so = s.shipping_option || {}, et = so.estimated_delivery_time || {}, d = x => (x ? String(x).slice(0, 10) : "");
  const buf = d(so.buffering && so.buffering.date);
  let f = /self_service/.test(s.logistic_type || "") ? d(et.date) : d(et.pay_before);
  if (buf && (!f || buf > f)) f = buf;
  return f;
}
async function pedidoML(env, id) {
  const o = await apiML(env, "/orders/" + id);
  if (!o.ok) throw new Error("orders/" + id + " " + o.status);
  const j = o.j;
  let logistica = "", cliente = "", costoEnvio = 0, bonifEnvio = 0;
  if (j.shipping && j.shipping.id) {
    const sh = await apiML(env, "/shipments/" + j.shipping.id, { headers: { "x-format-new": "true" } });
    if (sh.ok) { logistica = sh.j.logistic_type || (sh.j.logistic && sh.j.logistic.type) || ""; cliente = (sh.j.destination && sh.j.destination.receiver_name) || (sh.j.receiver_address && sh.j.receiver_address.receiver_name) || ""; }
    const c = await apiML(env, "/shipments/" + j.shipping.id + "/costs");
    if (c.ok && Array.isArray(c.j.senders)) {
      costoEnvio = c.j.senders.reduce((a, x) => a + (Number(x.cost) || 0), 0);
      bonifEnvio = c.j.senders.reduce((a, x) => a + (Number(x.save) || 0), 0);   // en Flex: "Bonificación por envío" que suma Mercado Libre
    }
    if (c.ok && /self_service/.test(logistica)) COSTOS_FLEX[j.id] = JSON.stringify(c.j).slice(0, 700);
  }
  if (!cliente && j.buyer) cliente = [j.buyer.first_name, j.buyer.last_name].filter(Boolean).join(" ") || j.buyer.nickname || "";
  const flex = /self_service/.test(logistica);
  const items = (j.order_items || []).map(x => ({ ref: x.item && x.item.id, var: x.item && x.item.variation_id || "", titulo: x.item && x.item.title, cant: Number(x.quantity) || 1, unit: Number(x.unit_price) || 0, fee: Number(x.sale_fee) || 0 }));
  const bruto = items.reduce((a, x) => a + x.unit * x.cant, 0), comision = items.reduce((a, x) => a + x.fee * x.cant, 0);
  const extra = flex ? FLEX_ML : 0;
  // Igual que el detalle de la venta en Mercado Libre (regla de Felipe, 10-dic-2026):
  //   normal: precio − cargo por venta − envío;  Flex: precio − cargo por venta + bonificación por envío − $10.000 del mensajero
  //   − impuestos (cuando Mercado Libre los cobra). Primero se usa el neto de Mercado Pago (= "Total" del detalle de la venta);
  //   si Mercado Pago no responde, el cálculo de abajo (sin impuestos) y la verificación de las 20 h / 3 días lo corrige.
  const mp = await netoMercadoPago(env, j);
  let neto, detalle;
  if (mp) {
    // si Mercado Pago aún no descontó el envío que paga el vendedor (agencia), se resta aquí para llegar al neto de ML
    // el cobro de Mercado Pago YA trae descontado el envío (Elden Ring 5-dic: MP $250.580 = total ML con envío −$8.100): no se resta otra vez
    const envioAparte = 0;
    // en Flex, la "Bonificación por envío" de ML no viene en el cobro de Mercado Pago: se suma (Fire Emblem 9-dic: MP $277.449 + $990 = total ML $278.439)
    const bonifMP = flex ? Math.round(bonifEnvio) : 0;
    neto = Math.round(mp.neto - envioAparte + bonifMP - extra);
    detalle = `Mercado Libre pedido ${j.id}: cobro Mercado Pago $${Math.round(mp.neto - envioAparte)} (venta $${bruto} − cargo $${Math.round(comision)} y demás cargos/impuestos)` + (bonifMP ? ` + bonificación envío $${bonifMP}` : "") + (envioAparte ? ` − envío $${envioAparte}` : "") + (flex ? ` − Flex $${extra}` : "") + ` = $${neto}`;
  } else {
    const envio = flex ? 0 : Math.round(costoEnvio), bonif = flex ? Math.round(bonifEnvio) : 0, ret = Math.round(bruto * RET_ML);
    neto = Math.round(bruto - comision - envio + bonif - ret - extra);
    detalle = `Mercado Libre pedido ${j.id}: venta $${bruto} − cargo por venta $${Math.round(comision)}` + (envio ? ` − envío $${envio}` : "") + (bonif ? ` + bonificación envío $${bonif}` : "") + (ret ? ` − retenciones $${ret}` : "") + (flex ? ` − Flex $${extra}` : "") + ` = $${neto}`;
  }
  return { id: "ML-" + j.id, canal: "ML", fecha: j.date_created, estado: j.status, items, cliente: nombreBonito(cliente), envio: String((j.shipping && j.shipping.id) || ""),
    plataforma: flex ? "MERCADO FLEX ESNEYDER" : "MERCADO LIBRE", neto, detalle };
}
const pedidoViejo = fecha => Date.now() - Date.parse(fecha) > 19 * 864e5;   // ya salió (o está por salir) de la memoria de pedidos
async function avisoML(req, env) {
  const b = await req.json().catch(() => ({}));
  if (!/^orders/.test(String(b.topic || "")) || !/^\/orders\/\d+$/.test(String(b.resource || ""))) return;
  const tk = await tokenServicio(env);
  const p = await leerPedidos(env, tk);
  const ped = await pedidoML(env, b.resource.split("/").pop());
  if (Date.parse(ped.fecha) < (p.desde || Date.now())) return;   // pedido anterior al inicio: ya está en el Excel
  const viejo = p.lista[ped.id];
  if (viejo && viejo.estado === ped.estado) return;
  // 29-dic-2026: guardarPedidos borra los pedidos de más de 20 días; si Mercado Libre manda un movimiento de uno de ellos
  // (p. ej. liberación del pago a los 21 días) NO es una venta nueva (llegaron avisos falsos de Wolverine, GTA VI y Zelda del 8-dic)
  if (!viejo && ped.estado !== "cancelled" && pedidoViejo(ped.fecha)) return;
  p.lista[ped.id] = { ...ped, llaves: viejo ? viejo.llaves : [], anotado: viejo ? viejo.anotado : 0, ...(viejo ? {} : { nv: 1 }) };
  await guardarPedidos(env, tk, p);
  if (!viejo && ped.estado !== "cancelled") {
    await dispararSync(env);   // primero el descuento de stock: no depende de que salga el aviso
    if (await avisarVentaUnaVez(env, ped.id, "🟡 Venta en Mercado Libre", textoVentaML(ped))) await marcarAvisadas(env, tk, [ped.id]);
  }
  if (ped.estado === "cancelled" && (!viejo || viejo.estado !== "cancelled")) await avisarCanceladaML(env, ped, viejo && viejo.anotado);
}
// Firma de Falabella (HMAC-SHA256)
async function apiFA(env, accion, extra = {}) {
  const usuario = String(env.FALABELLA_USER_ID || "").trim(), clave = String(env.FALABELLA_API_KEY || "").trim();   // sin espacios ni saltos de línea pegados por error
  const p = { Action: accion, Format: "JSON", Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00"), UserID: usuario, Version: "1.0", ...extra };
  const enc = x => encodeURIComponent(x).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  const cadena = Object.keys(p).sort().map(k => enc(k) + "=" + enc(String(p[k]))).join("&");
  const llave = await crypto.subtle.importKey("raw", new TextEncoder().encode(clave), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const firma = [...new Uint8Array(await crypto.subtle.sign("HMAC", llave, new TextEncoder().encode(cadena)))].map(b => b.toString(16).padStart(2, "0")).join("");
  const r = await fetch("https://sellercenter-api.falabella.com/?" + cadena + "&Signature=" + firma, { headers: { "User-Agent": "PIPEGAMES/Worker/PROPIA/FACO", Accept: "application/json" } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.ErrorResponse) throw new Error("Falabella " + accion + " " + r.status + " " + JSON.stringify(j.ErrorResponse || j).slice(0, 200));
  return (j.SuccessResponse && j.SuccessResponse.Body) || {};
}
const listaFA = x => Array.isArray(x) ? x : x ? [x] : [];
async function pedidosFA(env, desde) {
  const b = await apiFA(env, "GetOrders", { CreatedAfter: new Date(desde).toISOString().replace(/\.\d{3}Z$/, "+00:00"), Limit: "100" });
  const os = listaFA(b.Orders && (b.Orders.Order || b.Orders));
  if (!os.length) return [];
  const bi = await apiFA(env, "GetMultipleOrderItems", { OrderIdList: "[" + os.map(o => o.OrderId).join(",") + "]" });
  const items = {};
  for (const o of listaFA(bi.Orders && (bi.Orders.Order || bi.Orders))) items[o.OrderId] = listaFA(o.OrderItems && (o.OrderItems.OrderItem || o.OrderItems));
  return os.map(o => {
    const its = items[o.OrderId] || [];
    const prov = norm2(its.map(x => [x.ShipmentProvider, x.ShippingProviderType, x.ShippingType, x.DeliveryType].join(" ")).join(" "));
    const plataforma = /SERVIENTREGA/.test(prov) ? "FALABELLA SERVIENTREGA" : /IBIS/.test(prov) ? "FALABELLA IBIS" : /OWN|PROPI|DIRECT|SELLER/.test(prov) ? "FALABELLA DIRECTO ESNEYDER" : "FALABELLA IBIS";
    const envio = /DIRECTO/.test(plataforma) ? 10000 : 8800;
    const lineas = its.filter(x => !/CANCEL/.test(norm2(x.Status))).map(x => ({ ref: String(x.Sku || ""), var: "", titulo: x.Name, cant: 1, unit: Number(x.PaidPrice || x.ItemPrice) || 0 }));
    const bruto = lineas.reduce((a, x) => a + x.unit, 0);
    const neto = Math.round(bruto - bruto * 0.02 - bruto * 0.15 - envio * (lineas.length ? 1 : 0));
    const estados = listaFA(o.Statuses && (o.Statuses.Status || o.Statuses)).map(String).join(",");
    return { id: "FA-" + o.OrderId, canal: "FA", fecha: new Date(String(o.CreatedAt).replace(" ", "T") + "-05:00").toISOString(), estado: /canceled|cancelled/.test(estados) && !lineas.length ? "cancelled" : estados || "pending",
      items: lineas, cliente: nombreBonito([o.CustomerFirstName, o.CustomerLastName].filter(Boolean).join(" ")), plataforma, neto,
      detalle: `Falabella pedido ${o.OrderNumber || o.OrderId}: venta $${bruto} − impuesto 2% − comisión 15% − envío $${envio} = $${neto}` };
  });
}
const norm2 = t => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase();
// Revisión periódica (cron): pedidos de los últimos 2 días que no hayan llegado por aviso
async function revisarPedidos(env) {
  if (!env.FIREBASE_SA) return;
  const tk = await tokenServicio(env);
  const p = await leerPedidos(env, tk);
  if (!p.desde) { p.desde = Date.now(); await guardarPedidos(env, tk, p); return; }   // arranque: solo cuentan los pedidos desde hoy
  const desde = Math.max(p.desde, Date.now() - 2 * 864e5);
  let nuevos = 0, cambios = 0;
  // 22-dic-2026: si el aviso instantáneo de Mercado Libre no llega, esta revisión también notifica la venta o la
  // cancelación al celular (antes solo la registraba en silencio)
  const porAvisar = [];
  if (env.ML_CLIENT_ID) {
    try {
      const { userId } = await tokenML(env);
      const f = new Date(desde).toISOString().replace("Z", "-00:00");
      const r = await apiML(env, `/orders/search?seller=${userId}&order.date_created.from=${encodeURIComponent(f)}&sort=date_desc&limit=50`);
      for (const o of (r.ok && r.j.results) || []) {
        const k = "ML-" + o.id, v = p.lista[k];
        if (v && v.estado === o.status) continue;
        const ped = await pedidoML(env, o.id);
        p.lista[k] = { ...ped, llaves: v ? v.llaves : [], anotado: v ? v.anotado : 0, ...(v ? {} : { nv: 1 }) };
        v ? cambios++ : nuevos++;
        if (ped.estado === "cancelled" ? (!v || v.estado !== "cancelled") : !v) porAvisar.push(ped);
      }
    } catch (e) { await alertaError(env, "Pedidos de Mercado Libre", String(e.message || e)); }
  }
  if (false && env.FALABELLA_USER_ID && env.FALABELLA_API_KEY) {   // Falabella bloquea las consultas desde Cloudflare: los pedidos los envía GitHub (/sync/pedidos-fa)
    try {
      for (const ped of await pedidosFA(env, desde)) {
        const v = p.lista[ped.id];
        if (v && v.estado === ped.estado) continue;
        p.lista[ped.id] = { ...ped, llaves: v ? v.llaves : [], anotado: v ? v.anotado : 0 };
        if (!v && ped.estado !== "cancelled") await avisarVentaUnaVez(env, ped.id, "🟢 Venta en Falabella", `${ped.items.map(x => x.titulo).join(", ")} · ${ped.plataforma}`);
        v ? cambios++ : nuevos++;
      }
    } catch (e) { await alertaError(env, "Pedidos de Falabella", String(e.message || e)); }
  }
  if (nuevos || cambios) {
    // si mientras tanto el aviso instantáneo ya registró el pedido, él ya notificó: no se repite
    let ult = {};
    if (porAvisar.length) try { ult = (await leerPedidos(env, tk)).lista; } catch {}
    await guardarPedidos(env, tk, p);
    for (const ped of porAvisar) {
      const u = ult[ped.id];
      if (ped.estado === "cancelled") { if (!u || u.estado !== "cancelled") await avisarCanceladaML(env, ped, (u && u.anotado) || p.lista[ped.id] && p.lista[ped.id].anotado); }
    }
    if (nuevos) await dispararSync(env);
  }
  // ventas de Mercado Libre de las últimas 24 horas cuyo aviso todavía no salió (nuevas o que fallaron antes)
  const faltan = Object.values(p.lista).filter(x => x.nv && !x.av && x.estado !== "cancelled" && Date.now() - Date.parse(x.fecha) < 864e5).slice(0, 5);
  if (faltan.length) {
    let ult = {}; try { ult = (await leerPedidos(env, tk)).lista; } catch {}
    const listas = [];
    for (const ped of faltan) {
      if (ult[ped.id] && ult[ped.id].av) continue;
      // false también cuando otro proceso lo está enviando en este momento: se vuelve a mirar en la próxima revisión
      if (await avisarVentaUnaVez(env, ped.id, "🟡 Venta en Mercado Libre", textoVentaML(ped))) listas.push(ped.id);
    }
    await marcarAvisadas(env, tk, listas);
  }
}
// Lanza la sincronización de stock en GitHub (si hay GITHUB_TOKEN); si no, la sincronización corre sola cada 10 minutos
async function dispararSync(env) {
  if (!env.GITHUB_TOKEN) return;
  await fetch("https://api.github.com/repos/pipegamess/Pipe-Games/dispatches", { method: "POST",
    headers: { Authorization: "Bearer " + env.GITHUB_TOKEN, Accept: "application/vnd.github+json", "User-Agent": "pipe-games-worker" },
    body: JSON.stringify({ event_type: "pedido-nuevo" }) }).catch(() => {});
}
/* ---------- Envíos nacionales de Skydropx (Envía, Interrapidísimo) → Excel (13-dic-2026) ----------
   Una vez al día desde las 4:00 p. m. (hora Colombia; regla de Felipe) se leen los envíos recientes de Skydropx y su
   estado de rastreo, en tandas de 6 cada 5 minutos hasta revisarlos todos. Se guardan en privado/entregados
   con el mismo formato de Mercado Libre y Falabella: canal "SK" = entregado, "SKS" = despachado (en camino).
   La macro del Excel (MarcarEntregados) los reconoce por nombre del cliente + fecha en las ventas con PLATAFORMA
   ENVIA o INTERRAPIDISIMO: PEND IMPRESION / PEND ENVIO → ENVIADO y ENVIADO → ENTREGADO.
   privado/skx_envios = { t, lista: JSON { idEnvío: { f (aaaa-mm-dd), c (transportadora), n (destinatario), st ("" | "S" | "E"), r, raw } } } */
const SKX_ENTREGADO = /deliver|entregad/i;
const SKX_EN_CAMINO = /picked|pick_up|transit|recolect|camino|ruta|route|reparto|out_for|despach|distribu|shipped|en_proceso|arrived|llego|bodega|warehouse|delivery_attempt|intento/i;
function hallarSkx(o, clave, prof = 0) {
  if (!o || typeof o !== "object" || prof > 8) return undefined;
  if (o[clave] != null && o[clave] !== "") return o[clave];
  for (const v of Object.values(o)) { const x = hallarSkx(v, clave, prof + 1); if (x != null && x !== "") return x; }
  return undefined;
}
// todos los textos de estado de rastreo (sin el estado de la etiqueta ni del pago)
function estadosSkx(o, prof = 0, out = []) {
  if (!o || typeof o !== "object" || prof > 7) return out;
  for (const [k, v] of Object.entries(o)) {
    if (typeof v === "string" && /status|estado|state/i.test(k) && !/workflow|payment|pago|label|etiqueta|address|country/i.test(k)) out.push(v);
    else if (v && typeof v === "object") estadosSkx(v, prof + 1, out);
  }
  return out;
}
function destinatarioSkx(j) {
  const inc = (j && j.included) || [];
  const dirs = inc.filter(x => /address/i.test(String(x.type || ""))).map(x => x.attributes || {});
  const esRemitente = d => /PIPE ?GAMES|FELIPE CASAS/i.test(String(d.name || "") + " " + String(d.company || ""));
  const a = dirs.find(d => /to|destin|recipient/i.test(String(d.address_type || d.kind || d.role || "")) && !esRemitente(d)) || dirs.find(d => d.name && !esRemitente(d));
  if (a) return String(a.name || "");
  const t = hallarSkx(j, "address_to");
  return String((t && t.name) || "");
}
async function revisarSkydropx(env, diag = false) {
  if (!env.SKYDROPX_CLIENT_ID || !env.SKYDROPX_CLIENT_SECRET || !env.FIREBASE_SA) return { omitido: "faltan credenciales" };
  const tk = await tokenServicio(env);
  const est = (await leerDocFS(env, tk, "privado/skx_envios")) || {};
  // una vez al día desde las 4:00 p. m. (hora Colombia)
  const bog = new Date(Date.now() - 5 * 3600e3), hoy = bog.toISOString().slice(0, 10);
  const inicio = Date.parse(hoy + "T16:00:00-05:00");
  if (!diag && (Date.now() < inicio || est.dia === hoy)) return { omitido: "fuera de horario o ya revisado hoy" };
  let vistos = {}; try { vistos = JSON.parse(est.lista || "{}"); } catch {}
  let terminado = false;
  const guardar = () => escribirDocFS(env, tk, "privado/skx_envios", { t: Date.now(), dia: terminado && !diag ? hoy : String(est.dia || ""), lista: JSON.stringify(vistos) });
  const info = { revisados: [], nuevos: 0 };
  try {
    const base = (env.SKYDROPX_BASE || BASE_POR_DEFECTO).replace(/\/+$/, "");
    const tkS = await tokenDeSkydropx(env, base);
    const get = async ruta => {
      const r = await llamar(base, ruta, "GET", null, tkS);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error("Skydropx " + r.status + " " + ruta.split("?")[0]);
      return j;
    };
    const dia = iso => new Date(Date.parse(iso) - 5 * 3600e3).toISOString().slice(0, 10);
    // la lista viene de la más vieja a la más nueva: se leen las dos últimas páginas
    const p1 = await get("/shipments?page=1");
    const meta = p1.meta || {}, links = p1.links || {};
    const deLink = String(links.last || "").match(/page(?:%5Bnumber%5D|\[number\])?=(\d+)/);
    let pag = +(deLink && deLink[1] || meta.total_pages || meta.last_page || (meta.pagination && meta.pagination.total_pages) || 0);
    const total = +(meta.total_count || meta.total || (meta.pagination && meta.pagination.total_count) || 0), porPag = (p1.data || []).length || 1;
    if (!pag && total) pag = Math.ceil(total / porPag);
    let lista = p1.data || [];
    if (pag > 1) { lista = (await get("/shipments?page=" + pag)).data || []; if (pag > 2 && lista.length < 15) lista = ((await get("/shipments?page=" + (pag - 1))).data || []).concat(lista); }
    info.paginas = pag; info.enLista = lista.length;
    const limite = Date.now() - 40 * 864e5;
    for (const x of lista) {
      const a = x.attributes || x, id = String(x.id || a.id || "");
      if (!id || !a.created_at || Date.parse(a.created_at) < limite) continue;
      if (/cancel|error|fail/i.test(String(a.workflow_status || ""))) continue;
      if (!vistos[id]) { vistos[id] = { f: dia(a.created_at), c: String(a.carrier_name || "").slice(0, 30), n: "", st: "", r: 0 }; info.nuevos++; }
    }
    // se revisan hasta 6 envíos no entregados por vez (los que llevan más tiempo sin revisar)
    for (const [id, v] of Object.entries(vistos)) if (Date.parse(v.f) < limite) delete vistos[id];
    const faltan = Object.entries(vistos).filter(([, v]) => v.st !== "E" && (diag || (v.r || 0) < inicio)).sort((a, b) => (a[1].r || 0) - (b[1].r || 0));
    const pend = faltan.slice(0, 6);
    terminado = faltan.length <= 6;
    info.faltanHoy = Math.max(0, faltan.length - 6);
    let muestra = null;
    for (const [id, v] of pend) {
      await new Promise(r => setTimeout(r, 1200));   // Skydropx limita la velocidad (error 429)
      const j = await get("/shipments/" + id);
      if (!muestra) muestra = j;
      if (!v.n) v.n = destinatarioSkx(j).toUpperCase().slice(0, 80);
      let sts = estadosSkx(j.data || j);
      const tn = hallarSkx(j, "tracking_number");
      if (!sts.some(t => SKX_ENTREGADO.test(t) || SKX_EN_CAMINO.test(t)) && tn) {
        try { sts = sts.concat(estadosSkx(await get("/shipments/tracking/" + encodeURIComponent(tn)))); } catch {}
      }
      v.st = sts.some(t => SKX_ENTREGADO.test(t)) ? "E" : sts.some(t => SKX_EN_CAMINO.test(t)) ? "S" : v.st || "";
      v.r = Date.now(); v.raw = [...new Set(sts)].slice(0, 6).join(",").slice(0, 120);
      info.revisados.push({ id, fecha: v.f, transportadora: v.c, estado: v.st, textos: v.raw, conNombre: !!v.n });
    }
    // al Excel (privado/entregados): SK = entregado, SKS = despachado
    const ent = await leerDocFS(env, tk, "privado/entregados");
    const le = JSON.parse((ent && ent.lista) || "{}");
    let cambios = 0;
    for (const [id, v] of Object.entries(vistos)) {
      if (!v.n) continue;
      if (v.st === "E" && !le["SK-" + id]) { le["SK-" + id] = { c: "SK", f: v.f, n: v.n }; delete le["S-SK-" + id]; cambios++; }
      else if (v.st === "S" && !le["S-SK-" + id] && !le["SK-" + id]) { le["S-SK-" + id] = { c: "SKS", f: v.f, n: v.n, b: 1 }; cambios++; }
    }
    if (cambios) await escribirDocFS(env, tk, "privado/entregados", { t: Date.now(), lista: JSON.stringify(le) });
    info.alExcel = cambios;
    if (diag && muestra) info.muestra = JSON.stringify(muestra, (k, val) => typeof val === "string" && k && !/status|state|estado|type|carrier|provider|service|kind|role|created_at|updated_at|occurred_at/i.test(k) ? "…" : val).slice(0, 4000);   // solo estados y tipos: el registro de GitHub es público
  } finally { await guardar(); }
  return info;
}
/* ---------- Entregas DIRECTAS del panel de despacho (Bogotá, Chía, Soacha) → Excel (13-dic-2026) ----------
   Una vez al día desde las 9:30 p. m. (hora Colombia; regla de Felipe) se leen las guías del panel de los últimos 21 días
   que son de entrega directa (sin Mercado Libre ni Falabella) y se guardan en privado/entregados: canal "PD" = entregada,
   "PDS" = tomada / recogida / en camino. La macro del Excel (MarcarEntregados) las reconoce por nombre del cliente + fecha
   en las ventas con PLATAFORMA ESNEYDER: PEND → ENVIADO y ENVIADO → ENTREGADO.
   privado/pd_estado = { dia } (último día revisado) */
async function revisarEntregasLocales(env, diag = false) {
  if (!env.FIREBASE_SA || !env.FIREBASE_PROJECT) return { omitido: "faltan credenciales" };
  const tk = await tokenServicio(env);
  const hoy = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);
  const est = (await leerDocFS(env, tk, "privado/pd_estado")) || {};
  if (!diag && (Date.now() < Date.parse(hoy + "T21:30:00-05:00") || est.dia === hoy)) return { omitido: "fuera de horario o ya revisado hoy" };
  const desde = Date.now() - 21 * 864e5;
  const r = await fetch("https://firestore.googleapis.com/v1/projects/" + env.FIREBASE_PROJECT + "/databases/(default)/documents:runQuery", {
    method: "POST", headers: { Authorization: "Bearer " + tk, "Content-Type": "application/json" },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: "guias" }], where: { fieldFilter: { field: { fieldPath: "creado" }, op: "GREATER_THAN", value: { integerValue: String(desde) } } }, limit: 400 } })
  });
  if (!r.ok) throw new Error("consulta guias " + r.status + ": " + (await r.text()).slice(0, 150));
  const guias = (await r.json()).filter(x => x.document).map(x => ({ id: x.document.name.split("/").pop(), ...Object.fromEntries(Object.entries(x.document.fields || {}).map(([k, v]) => [k, deFS(v)])) }));
  const dia = t => new Date(Number(t) - 5 * 3600e3).toISOString().slice(0, 10);
  const ent = await leerDocFS(env, tk, "privado/entregados");
  const le = JSON.parse((ent && ent.lista) || "{}");
  const info = { guias: guias.length, directas: 0, entregadas: 0, enCamino: 0, alExcel: 0 };
  for (const g of guias) {
    // solo entregas directas: las de Mercado Libre (Flex) y Falabella ya las marca su propia plataforma
    if (g.marketplace || /MERCADO|FALABELLA|FLEX/i.test(String(g.tipoEnvio || ""))) continue;
    if (!g.cliente || !g.creado) continue;
    info.directas++;
    const id = String(g.numero || g.id), n = String(g.cliente).toUpperCase().slice(0, 80), f = dia(g.creado);
    if (g.estado === "entregada") {
      info.entregadas++;
      if (!le["PD-" + id]) { le["PD-" + id] = { c: "PD", f, n }; delete le["S-PD-" + id]; info.alExcel++; }
    } else if (/tomada|recogida|en_camino/.test(String(g.estado || ""))) {
      info.enCamino++;
      if (!le["S-PD-" + id] && !le["PD-" + id]) { le["S-PD-" + id] = { c: "PDS", f, n, b: 1 }; info.alExcel++; }
    }
  }
  if (info.alExcel) await escribirDocFS(env, tk, "privado/entregados", { t: Date.now(), lista: JSON.stringify(le) });
  if (!diag) await escribirDocFS(env, tk, "privado/pd_estado", { t: Date.now(), dia: hoy });
  return info;
}
async function rutasSync(req, env, url, responder, ctx) {
  if (!env.CLAVE_AGENTE || (req.headers.get("X-Clave") || url.searchParams.get("clave")) !== env.CLAVE_AGENTE) return responder({ ok: false, error: "No autorizado" }, 401);
  const tk = await tokenServicio(env);
  try {
    if (req.method === "GET" && url.pathname === "/sync/pedidos") {
      if (url.searchParams.get("revisar") === "1") await revisarPedidos(env);
      const p = await leerPedidos(env, tk);
      const todos = Object.values(p.lista).sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)));
      if (url.searchParams.get("para") === "excel") {
        let completados = 0;
        for (const x of todos) if (x.canal === "ML" && !x.anotado && x.estado !== "cancelled" && x.envio === undefined && completados < 10) {
          try { const o = await apiML(env, "/orders/" + x.id.slice(3)); if (o.ok) { x.envio = String((o.j.shipping && o.j.shipping.id) || ""); p.lista[x.id] = x; completados++; } } catch {}
        }
        // VERIFICACIÓN DE PRECIOS (regla de Felipe, 7-dic-2026): al anotar, Mercado Libre a veces aún no muestra la
        // comisión o el envío y el precio queda errado. Cada venta de ML ya anotada se recalcula 2 veces: después de
        // 20 horas y después de 3 días; si el neto cambió, la macro corrige el PRECIO VENTA (líneas P).
        // REVISIÓN ÚNICA (10-dic-2026): con la regla nueva del neto (neto de Mercado Libre; Flex − $10.000), cada venta
        // de ML de los últimos 20 días se revisa UNA vez más (marca rn), sin esperar las 20 horas / 3 días.
        // Si Mercado Pago no responde, se reintenta hasta 3 veces y luego se deja.
        let verificados = 0;
        for (const x of todos) {
          if (verificados >= 4) break;
          if (x.canal !== "ML" || !x.anotado || x.estado === "cancelled") continue;
          const horas = (Date.now() - Date.parse(x.fecha)) / 3600e3, pase = x.rv || 0;
          const unica = x.rn !== 1 && (x.rnInt || 0) < 3;
          if (!(unica || (pase < 1 && horas >= 20) || (pase < 2 && horas >= 72))) continue;
          verificados++;
          try {
            const n = await pedidoML(env, x.id.slice(3));
            x.rv = horas >= 72 ? 2 : horas >= 20 ? Math.max(pase, 1) : pase;
            if (/cálculo aprox/.test(n.detalle || "")) x.rnInt = (x.rnInt || 0) + 1; else x.rn = 1;
            if (n.estado === "cancelled") { x.estado = "cancelled"; await avisarCanceladaML(env, { ...n, cliente: n.cliente || x.cliente }, x.anotado); }
            else if (Math.abs((Number(n.neto) || 0) - (Number(x.neto) || 0)) >= 100) {
              if (x.corr === undefined) x.prev = x.neto;       // lo que quedó anotado en el Excel
              x.neto = n.neto; x.detalle = n.detalle; x.corr = Date.now();
            }
            p.lista[x.id] = x; completados++;
          } catch {}
        }
        if (completados) await guardarPedidos(env, tk, p);
        // líneas P (7 campos): P, id, neto nuevo, neto anotado, detalle, cantidad, fecha → la macro corrige el PRECIO VENTA
        const corr = todos.filter(x => x.corr && x.anotado && x.estado !== "cancelled").map(x => ["P", x.id, x.neto, x.prev, x.detalle, (x.items[0] && x.items[0].cant) || 1,
          new Date(Date.parse(x.fecha) - 5 * 3600e3).toISOString().slice(0, 10)].map(v => String(v ?? "").replace(/[\t\r\n]+/g, " ")).join("\t"));
        // para la macro: pedidos sin anotar, con cliente y precio (texto plano por línea, fácil de leer en VBA)
        const pend = todos.filter(x => !x.anotado && x.estado !== "cancelled");
        const lin = [];
        // PEDIDOS CON VARIOS ARTÍCULOS (13-dic-2026): el neto del pedido se reparte entre los artículos según su precio
        // (antes iba todo en el primero y los demás quedaban en $0). La suma de las partes es igual al neto del pedido.
        const partes = x => {
          const pesos = x.items.map(it => (Number(it.unit) || 0) * (Number(it.cant) || 1));
          const suma = pesos.reduce((a, b) => a + b, 0), total = Number(x.neto) || 0;
          if (x.items.length < 2) return [total];
          const r = pesos.map(w => Math.round(total * (suma ? w / suma : 1 / x.items.length)));
          r[r.length - 1] += total - r.reduce((a, b) => a + b, 0);
          return r;
        };
        for (const x of pend) { const nx = partes(x); x.items.forEach((it, i) => lin.push([x.id, i, new Date(Date.parse(x.fecha) - 5 * 3600e3).toISOString().slice(0, 10), (x.llaves && x.llaves[i]) || "", it.titulo, x.cliente, x.plataforma, nx[i], it.cant,
          x.detalle + (x.items.length > 1 ? ` · este artículo $${nx[i]} de ${x.items.length}` : ""), x.envio || ""].map(v => String(v ?? "").replace(/[\t\r\n]+/g, " ")).join("\t"))); }
        // pedidos ENTREGADOS (Mercado Libre y Falabella, últimos ~60 días): la macro pasa ENVIADO → ENTREGADO
        // líneas de 5 campos: E, canal, id, fecha aaaa-mm-dd, nombre (las macros viejas las ignoran: piden 10 campos)
        try {
          const ent = await leerDocFS(env, tk, "privado/entregados");
          const le = JSON.parse((ent && ent.lista) || "{}");
          for (const [id, e] of Object.entries(le)) lin.push(["E", e.c, id.replace(/^S-/, ""), e.f, e.n].map(v => String(v ?? "").replace(/[\t\r\n]+/g, " ")).join("\t"));
        } catch {}
        // VENTAS CANCELADAS (13-dic-2026): pedidos de Mercado Libre o Falabella que ya estaban anotados en el Excel y la
        // plataforma canceló. Líneas C (6 campos): C, id, canal, fecha aaaa-mm-dd, envío, cliente → la macro RevisarCanceladas
        // elimina la fila (si aún no se despachó) y devuelve la unidad a STOCK/LISTADO; luego avisa { cancelados: [...] }.
        const canc = todos.filter(x => x.estado === "cancelled" && x.anotado && !x.cancRev).map(x => ["C", x.id, x.canal,
          new Date(Date.parse(x.fecha) - 5 * 3600e3).toISOString().slice(0, 10), x.envio || "", x.cliente].map(v => String(v ?? "").replace(/[\t\r\n]+/g, " ")).join("\t"));
        return new Response(lin.concat(corr, canc).join("\n"), { headers: { "Content-Type": "text/plain; charset=utf-8" } });
      }
      // para la sincronización: sin datos de clientes ni precios
      return responder({ ok: true, desde: p.desde, pedidos: todos.map(x => ({ id: x.id, canal: x.canal, fecha: x.fecha, estado: x.estado, anotado: !!x.anotado, llaves: x.llaves || [], items: x.items.map(i => ({ ref: i.ref, var: i.var, titulo: i.titulo, cant: i.cant })) })) });
    }
    if (req.method === "POST" && url.pathname === "/sync/pedidos-fa") {
      // la sincronización de Falabella (GitHub) envía los pedidos recientes de Falabella
      const b = await req.json().catch(() => ({}));
      const p = await leerPedidos(env, tk);
      if (!p.desde) p.desde = Date.now();
      let nuevos = 0, cambios = 0;
      for (const x of (b.pedidos || []).slice(0, 200)) {
        if (!x || !/^FA-\d+$/.test(String(x.id)) || Date.parse(x.fecha) < p.desde) continue;
        if (!p.lista[String(x.id)] && pedidoViejo(x.fecha)) continue;   // pedido viejo que ya salió de la memoria: no es venta nueva
        const ped = { id: String(x.id), canal: "FA", fecha: String(x.fecha), estado: String(x.estado || "pending").slice(0, 60),
          items: (x.items || []).slice(0, 20).map(i => ({ ref: String(i.ref || "").slice(0, 40), var: "", titulo: String(i.titulo || "").slice(0, 200), cant: Number(i.cant) || 1, unit: Number(i.unit) || 0 })),
          cliente: nombreBonito(String(x.cliente || "").slice(0, 80)), plataforma: String(x.plataforma || "FALABELLA IBIS").slice(0, 40), neto: Math.round(Number(x.neto) || 0), detalle: String(x.detalle || "").slice(0, 300),
          // número de ORDEN de Falabella (el que empieza por 32…), para la nota del Excel en lugar del número de envío
          envio: /^\d{6,15}$/.test(String(x.numero || "")) ? "ORDEN " + x.numero : "" };
        const v = p.lista[ped.id];
        if (v && v.estado === ped.estado && (v.envio || !ped.envio)) continue;
        p.lista[ped.id] = { ...ped, llaves: v ? v.llaves : [], anotado: v ? v.anotado : 0 };
        if (!v && ped.estado !== "cancelled") { nuevos++; await avisarVentaUnaVez(env, ped.id, "🟢 Venta en Falabella", `${ped.items.map(i => i.titulo).join(", ")} · ${ped.plataforma}`); }
        else cambios++;
        if (v && ped.estado === "cancelled" && v.anotado) await notificar(env, "⚠️ Venta de Falabella cancelada", `${ped.items.map(i => i.titulo).join(", ")} ya estaba anotada en el Excel: revísala.`, 4, ["warning"]);
      }
      if (nuevos || cambios) await guardarPedidos(env, tk, p);
      if (nuevos) ctx.waitUntil(dispararSync(env));
      return responder({ ok: true, nuevos, cambios, desde: p.desde });
    }
    if (req.method === "POST" && url.pathname === "/sync/pedidos-ex") {
      // PEDIDOS DE ÉXITO (15-dic-2026): la sincronización de Éxito (GitHub, API de órdenes) envía los pedidos recientes.
      // Quedan como canal "EX": la sincronización los descuenta en Mercado Libre y Falabella mientras el Excel no los
      // anote, y la macro los anota sola (PLATAFORMA ÉXITO COORDINADORA, neto = total − comisión − IVA de la comisión).
      // Las llaves del Excel las calcula GitHub (código de barras o nombre y consola).
      const b = await req.json().catch(() => ({}));
      const p = await leerPedidos(env, tk);
      if (!p.desde) p.desde = Date.now();
      let nuevos = 0, cambios = 0;
      for (const x of (b.pedidos || []).slice(0, 200)) {
        if (!x || !/^EX-\d+$/.test(String(x.id)) || Date.parse(x.fecha) < p.desde) continue;
        if (!p.lista[String(x.id)] && pedidoViejo(x.fecha)) continue;   // pedido viejo que ya salió de la memoria: no es venta nueva
        const ped = { id: String(x.id), canal: "EX", fecha: String(x.fecha), estado: String(x.estado || "pending").slice(0, 60),
          items: (x.items || []).slice(0, 20).map(i => ({ ref: String(i.ref || "").slice(0, 40), var: "", titulo: String(i.titulo || "").slice(0, 200), cant: Number(i.cant) || 1, unit: Number(i.unit) || 0 })),
          cliente: nombreBonito(String(x.cliente || "").slice(0, 80)), plataforma: "ÉXITO COORDINADORA", neto: Math.round(Number(x.neto) || 0), detalle: String(x.detalle || "").slice(0, 300),
          envio: /^\d{6,20}$/.test(String(x.guia || "")) ? String(x.guia) : "" };
        const ll = Array.isArray(x.llaves) ? x.llaves.map(v => String(v || "").slice(0, 90)) : [];
        const v = p.lista[ped.id];
        if (v && v.estado === ped.estado && (v.envio || !ped.envio) && JSON.stringify(v.llaves || []) === JSON.stringify(ll.length ? ll : v.llaves || [])) continue;
        p.lista[ped.id] = { ...ped, llaves: ll.length ? ll : (v ? v.llaves : []), anotado: v ? v.anotado : 0 };
        if (!v && ped.estado !== "cancelled") {
          nuevos++;
          const sin = ped.items.filter((it, i) => !(p.lista[ped.id].llaves || [])[i]).map(it => it.titulo);
          await avisarVentaUnaVez(env, ped.id, "🟢 Venta en Éxito", `${ped.items.map(i => i.titulo).join(", ")}` + (sin.length ? ` · ⚠️ sin enlazar con el Excel: anótala a mano (${sin.join(", ")})` : ""));
        }
        else cambios++;
        if (v && ped.estado === "cancelled" && v.estado !== "cancelled" && v.anotado) await notificar(env, "⚠️ Venta de Éxito cancelada", `${ped.items.map(i => i.titulo).join(", ")} ya estaba anotada en el Excel: revísala.`, 4, ["warning"]);
      }
      if (nuevos || cambios) await guardarPedidos(env, tk, p);
      if (nuevos) ctx.waitUntil(dispararSync(env));
      return responder({ ok: true, nuevos, cambios, desde: p.desde });
    }
    // Pedidos entregados (los arma GitHub: Mercado Libre por la API vía este Worker, Falabella directo)
    if (url.pathname === "/sync/entregados") {
      const ent = await leerDocFS(env, tk, "privado/entregados");
      const le = JSON.parse((ent && ent.lista) || "{}");
      if (req.method === "GET") return responder({ ok: true, ids: Object.keys(le), sinComprador: Object.keys(le).filter(id => id.startsWith("ML-") && !le[id].b) });
      if (req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        let nuevos = 0;
        for (const [id, e] of Object.entries(b.nuevos || {})) if (!le[id] && e && /^\d{4}-\d{2}-\d{2}$/.test(String(e.f))) {
          le[id] = { c: e.c === "FA" ? "FA" : "ML", f: String(e.f), n: String(e.n || "").toUpperCase().slice(0, 80) }; nuevos++;
        }
        // DESPACHADOS sin entregar (lista completa cada noche): canal MLS / FAS, reemplaza la anterior.
        // La macro los usa para pasar PEND ENVIO / PEND IMPRESION -> ENVIADO (las macros viejas los ignoran).
        if (b.enviados && typeof b.enviados === "object") {
          for (const [id, e] of Object.entries(le)) if (e.c === "MLS" || e.c === "FAS") delete le[id];
          for (const [id, e] of Object.entries(b.enviados)) if (e && /^\d{4}-\d{2}-\d{2}$/.test(String(e.f)))
            le["S-" + id] = { c: e.c === "FA" ? "FAS" : "MLS", f: String(e.f), n: String(e.n || "").toUpperCase().slice(0, 160), b: 1 };
          nuevos++;
        }
        // nombre del COMPRADOR (en Mercado Libre el pedido trae el de quien recibe): se agrega al nombre
        for (const [id, nom] of Object.entries(b.compradores || {})) if (le[id] && !le[id].b) {
          const c = String(nom || "").toUpperCase().slice(0, 80);
          le[id].b = 1; if (c && !le[id].n.includes(c)) le[id].n = (le[id].n + " | " + c).slice(0, 160); nuevos++;
        }
        const limite = new Date(Date.now() - 100 * 864e5).toISOString().slice(0, 10);
        let viejos = 0; for (const [id, e] of Object.entries(le)) if (e.f < limite) { delete le[id]; viejos++; }
        if (nuevos || viejos) await escribirDocFS(env, tk, "privado/entregados", { t: Date.now(), lista: JSON.stringify(le) });
        return responder({ ok: true, nuevos, total: Object.keys(le).length });
      }
    }
    // Envíos de Skydropx: GET /sync/skydropx (revisa ya y muestra el resultado, sin datos de clientes; para probar)
    if (req.method === "GET" && url.pathname === "/sync/skydropx") return responder({ ok: true, ...(await revisarSkydropx(env, true)) });
    // Entregas directas del panel: GET /sync/locales (revisa ya y muestra solo cantidades; para probar)
    if (req.method === "GET" && url.pathname === "/sync/locales") return responder({ ok: true, ...(await revisarEntregasLocales(env, true)) });
    if (req.method === "POST" && url.pathname === "/sync/llaves") {
      // la sincronización informa a qué producto del Excel corresponde cada ítem: { "ML-123": ["LLAVE|PS5"], ... }
      const b = await req.json();
      const p = await leerPedidos(env, tk);
      let n = 0;
      for (const [id, ll] of Object.entries(b || {})) if (p.lista[id] && Array.isArray(ll)) { p.lista[id].llaves = ll.map(x => String(x || "").slice(0, 90)); n++; }
      if (n) await guardarPedidos(env, tk, p);
      return responder({ ok: true, actualizados: n });
    }
    // REVISIÓN COMPLETA DE PRECIOS DE MERCADO LIBRE (a pedido de Felipe): recalcula de a 6 ventas por llamada
    // (neto real de Mercado Pago − envío − $10.000 si es Flex) y deja la corrección para el Excel (líneas P)
    if (req.method === "POST" && url.pathname === "/sync/revisar-ml") {
      const tk = await tokenServicio(env);
      const p = await leerPedidos(env, tk);
      const todosML = Object.values(p.lista).filter(x => x.canal === "ML" && x.anotado && x.estado !== "cancelled").sort((a, b) => String(a.id).localeCompare(String(b.id)));
      const desde = Math.max(0, Number(url.searchParams.get("desde")) || 0);
      const cambios = [], errores = [];
      for (const x of todosML.slice(desde, desde + 6)) {
        try {
          const n = await pedidoML(env, x.id.slice(3));
          x.rv = 2;
          if (n.estado === "cancelled") { x.estado = "cancelled"; await avisarCanceladaML(env, n, x.anotado); cambios.push({ id: x.id, titulo: (x.items[0] || {}).titulo, cancelada: true }); }
          else if (url.searchParams.get("todas") === "1" || Math.abs((Number(n.neto) || 0) - (Number(x.neto) || 0)) >= 100) {
            if (x.corr === undefined) x.prev = x.neto;
            cambios.push({ id: x.id, titulo: (x.items[0] || {}).titulo, antes: x.neto, ahora: n.neto, flex: /FLEX/.test(n.plataforma), detalle: n.detalle });
            x.neto = n.neto; x.detalle = n.detalle; x.corr = Date.now();
          }
          p.lista[x.id] = x;
        } catch (e) { errores.push(x.id + ": " + e.message); }
      }
      await guardarPedidos(env, tk, p);
      const sig = desde + 6 < todosML.length ? desde + 6 : null;
      return responder({ ok: true, total: todosML.length, siguiente: sig, cambios, errores, errorMP: ULTIMO_ERROR_MP, costosFlex: COSTOS_FLEX,
        revisadas: todosML.slice(desde, desde + 6).map(x => ({ id: x.id, titulo: (x.items[0] || {}).titulo, neto: x.neto, fecha: x.fecha })) });
    }
    // Avisos que ntfy no aceptó desde Cloudflare: el flujo enviar-avisos.yml lee el texto (GET) y lo borra al enviarlo (DELETE)
    if (url.pathname === "/sync/aviso") {
      const id = url.searchParams.get("id") || "";
      if (!/^[0-9a-f-]{36}$/.test(id)) return responder({ error: "id no válido" }, 400);
      if (req.method === "DELETE") { await novBorrar(env, "avisos/" + id); return responder({ ok: true }); }
      const a = await novLeer(env, "avisos/" + id);
      if (!a) return responder({ error: "no existe" }, 404);
      return responder({ title: a.titulo, message: a.mensaje, priority: Number(a.prioridad) || 3, tags: String(a.etiquetas || "").split(",").filter(Boolean) });
    }
    if (req.method === "POST" && url.pathname === "/sync/anotados") {
      // la macro avisa qué pedidos ya quedaron anotados en el Excel: { ids: ["ML-123", ...] }
      const b = await req.json().catch(() => ({}));
      // FECHA DE DESPACHO (19-dic-2026): el botón "Exportar PEND IMPRESION" pregunta primero qué día toca despachar
      // cada venta de Mercado Libre: { despachos: ["48888814776", ...] } (números de envío de la columna K)
      // → { hoy: "aaaa-mm-dd", despachos: { envío: "aaaa-mm-dd" } }. Flex: el día de entrega; agencia/colecta: el día
      // límite para despachar; si Mercado Libre retiene la etiqueta hasta otro día (buffering), ese día.
      if (Array.isArray(b.despachos)) {
        const ids = [...new Set(b.despachos.map(x => String(x).replace(/\D/g, "")).filter(Boolean))].slice(0, 80);
        const fechas = {}, errores = [];
        for (let i = 0; i < ids.length; i += 10) await Promise.all(ids.slice(i, i + 10).map(async id => {
          try { const r = await apiML(env, "/shipments/" + id); if (r.ok) fechas[id] = fechaDespachoML(r.j); else errores.push(id + ": " + r.status); }
          catch (e) { errores.push(id + ": " + String(e.message || e).slice(0, 80)); }
        }));
        return responder({ ok: true, hoy: diaBogota(), despachos: fechas, errores });
      }
      // botón del Excel "Exportar PEND IMPRESION": manda la lista al celular solo cuando Felipe lo pide
      // { pendImpresion: ["C1 | PRODUCTO | PS5", ...] }
      if (Array.isArray(b.pendImpresion)) {
        // v8 de la macro (23-dic-2026): cada línea trae la cantidad y la plataforma, los renglones "--- … ---" son
        // subtítulos (sin viñeta) y "unidades" es el total de juegos (el título cuenta unidades, no renglones)
        const l = b.pendImpresion.map(x => { const t = String(x).slice(0, 200); return /^---/.test(t) ? "\n" + t : "• " + t; });
        const und = Number.isFinite(b.unidades) ? b.unidades : l.length;
        const msg = l.length ? "Artículos pendientes de impresión:\n" + l.join("\n") : "No hay artículos pendientes de impresión.";
        const env1 = await enviarNtfy(env, "🖨️ Pendientes de impresión: " + und + (Number.isFinite(b.unidades) ? (und === 1 ? " unidad" : " unidades") : ""), msg, 4, ["printer"]);
        // la macro busca "aviso" en la respuesta para decir "enviado": solo va si de verdad salió
        if (!(b.ids || []).length) return responder(env1.ok ? { ok: true, aviso: l.length, via: env1.via, ntfy: env1.estado } : { ok: false, error: env1.error });
      }
      const p = await leerPedidos(env, tk);
      // DESMARCAR (21-dic-2026): ventas marcadas como anotadas cuyas filas se perdieron en el Excel (no se guardó):
      // { desmarcar: ["ML-123", "FA-456"] } → vuelven a salir en /sync/pedidos?para=excel y la macro las anota otra vez
      if (Array.isArray(b.desmarcar)) {
        const hechos = [];
        for (const id of b.desmarcar) if (p.lista[id] && p.lista[id].anotado && p.lista[id].estado !== "cancelled") { p.lista[id].anotado = 0; p.lista[id].desm = Date.now(); hechos.push(id); }
        if (hechos.length) await guardarPedidos(env, tk, p);
        return responder({ ok: true, desmarcados: hechos });
      }
      let n = 0;
      for (const id of b.ids || []) if (p.lista[id] && !p.lista[id].anotado) { p.lista[id].anotado = Date.now(); n++; }
      // ventas canceladas que la macro ya revisó (eliminó la fila o avisó): no se vuelven a mandar
      let k = 0;
      for (const id of b.cancelados || []) if (p.lista[id] && !p.lista[id].cancRev) { p.lista[id].cancRev = Date.now(); k++; }
      if (k && !n && !(b.corregidos || []).length) { await guardarPedidos(env, tk, p); ctx.waitUntil(dispararSync(env)); return responder({ ok: true, cancelados: k }); }
      // precios ya corregidos en el Excel (o que Felipe cambió a mano): no se vuelven a mandar
      let c = 0;
      for (const id of b.corregidos || []) if (p.lista[id] && p.lista[id].corr) { delete p.lista[id].corr; delete p.lista[id].prev; c++; }
      if (c && !n) { await guardarPedidos(env, tk, p); return responder({ ok: true, corregidos: c }); }
      if (n || k) { await guardarPedidos(env, tk, p); ctx.waitUntil(dispararSync(env)); }
      return responder({ ok: true, marcados: n, cancelados: k });
    }
    return responder({ ok: false, error: "Ruta no encontrada" }, 404);
  } catch (e) { return responder({ ok: false, error: String(e.message || e) }, 500); }
}
