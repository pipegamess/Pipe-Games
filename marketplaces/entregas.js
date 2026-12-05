// Pedidos ENTREGADOS de Mercado Libre y Falabella → Worker (privado/entregados), para que el Excel pase ENVIADO → ENTREGADO.
// Va aparte de la sincronización de stock para no demorarla. En el registro solo se ven cantidades (sin nombres).
const { enviarEntregas } = require("./falabella");
enviarEntregas().then(r => console.log("Entregados enviados al Worker: " + JSON.stringify(r)))
  .catch(e => { console.error("ERROR:", e.message); process.exit(1); });
