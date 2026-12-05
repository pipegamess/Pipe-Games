// Prueba: ¿el usuario de Falabella de GitHub puede leer pedidos (GetOrders)? Solo imprime el resultado, sin datos de clientes.
const crypto = require("crypto");
const USER = (process.env.FALABELLA_USER_ID || "").trim(), KEY = (process.env.FALABELLA_API_KEY || "").trim();
const enc = s => encodeURIComponent(s).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
async function llamar(accion, extra = {}) {
  const p = { Action: accion, Format: "JSON", Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00"), UserID: USER, Version: "1.0", ...extra };
  const cadena = Object.keys(p).sort().map(k => enc(k) + "=" + enc(String(p[k]))).join("&");
  const r = await fetch("https://sellercenter-api.falabella.com/?" + cadena + "&Signature=" + crypto.createHmac("sha256", KEY).update(cadena).digest("hex"), { headers: { "User-Agent": "PIPEGAMES/Node/20/PROPIA/FACO", Accept: "application/json" } });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, error: j.ErrorResponse && j.ErrorResponse.Head, body: j.SuccessResponse && j.SuccessResponse.Body };
}
(async () => {
  console.log("Usuario termina en:", USER.slice(-12), "· largo de la API key:", KEY.length);
  const a = await llamar("GetOrders", { CreatedAfter: new Date(Date.now() - 3 * 864e5).toISOString().replace(/\.\d{3}Z$/, "+00:00"), Limit: "5" });
  const os = a.body && a.body.Orders && (a.body.Orders.Order || a.body.Orders);
  console.log("GetOrders:", a.status, a.error ? JSON.stringify(a.error) : "OK · pedidos en 3 días: " + (Array.isArray(os) ? os.length : os ? 1 : 0));
  const b = await llamar("GetProducts", { Filter: "all", Limit: "1" });
  console.log("GetProducts:", b.status, b.error ? JSON.stringify(b.error) : "OK");
})();
