// Pone en Mercado Libre y Falabella el precio que deja NETO el valor indicado (pedido puntual de Felipe).
// NETO=365000 LLAVE="UNIDADDEDISCOPARAPS5|PS5" ML="MCO1,MCO2" FA="01051" MODO=prueba|real
// Solo cambia el precio (en Falabella, el de oferta). El stock se reenvía igual al que tiene Falabella en ese momento.
const { ml } = require("./comun");
const { precioFalabella, precioMercadoLibre } = require("./precios");
const { llamar, lista } = require("./falabella");
const neto = Number(process.env.NETO), llave = String(process.env.LLAVE || ""), REAL = process.env.MODO === "real";
const cod = v => String(v || "").split(/[ ,]+/).filter(Boolean);
const esperar = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  if (!(neto > 1000) || !/\|/.test(llave)) throw new Error("NETO o LLAVE no válidos");
  let mal = 0;
  const yo = await ml("/users/me"), items = [];
  for (const id of cod(process.env.ML)) items.push(await ml("/items/" + id));
  const calc = [];
  for (const it of items) { if (it.seller_id !== yo.id) throw new Error(it.id + " no es tuya"); calc.push(await precioMercadoLibre(ml, yo.id, { id: it.id, lt: it.listing_type_id, cat: it.category_id, k: llave }, neto)); }
  const pML = Math.max(...calc.map(c => c.precio));   // publicaciones del mismo producto: un solo precio
  for (const [i, it] of items.entries()) {
    console.log("ML", it.id, "antes", it.price, "nuevo", pML, "| queda", calc[i].queda, "|", calc[i].detalle);
    if (REAL && Number(it.price) !== pML) for (let k = 0; ; k++) {
      try { await ml("/items/" + it.id, "PUT", { price: pML }); break; }
      catch (e) { if (k < 3 && /409|conflict/i.test(e.message)) { await esperar(5000 * (k + 1)); continue; } console.log("ML", it.id, "aviso:", e.message.slice(0, 300)); break; }   // catálogo y tradicional seguidas dan 409
    }
  }
  if (REAL && items.length) { await esperar(8000); for (const it of items) { const n = await ml("/items/" + it.id); console.log("ML QUEDÓ", n.id, n.price, n.status, "stock", n.available_quantity); if (Number(n.price) !== pML) mal++; } }
  for (const sku of cod(process.env.FA)) {
    const leer = async () => { const b = (await llamar("GetProducts", { Filter: "all", SkuSellerList: JSON.stringify([sku]) })).SuccessResponse.Body; const p = lista(b.Products && (b.Products.Product || b.Products))[0]; return p && lista(p.BusinessUnits && p.BusinessUnits.BusinessUnit)[0]; };
    const bu = await leer(); if (!bu || !/^\d+$/.test(String(bu.Stock))) throw new Error("no se pudo leer " + sku);
    const r = precioFalabella(llave, neto);
    console.log("FA", sku, "antes", bu.SpecialPrice, "normal", bu.Price, "nuevo", r.precio, "| queda", r.queda, "|", r.detalle);
    if (!(r.precio < Number(bu.Price))) throw new Error("el nuevo no queda por debajo del precio normal");
    if (!REAL) continue;
    const hoy = new Date().toISOString().slice(0, 10), fin = new Date(Date.now() + 365 * 864e5).toISOString().slice(0, 10);
    await llamar("ProductUpdate", {}, `<?xml version="1.0" encoding="UTF-8" ?>\n<Request><Product><SellerSku>${sku}</SellerSku><BusinessUnits><BusinessUnit><OperatorCode>${bu.OperatorCode}</OperatorCode><Price>${Math.round(Number(bu.Price))}</Price><SpecialPrice>${r.precio}</SpecialPrice><SpecialFromDate>${hoy} 00:00:00</SpecialFromDate><SpecialToDate>${fin} 23:59:59</SpecialToDate><Stock>${bu.Stock}</Stock></BusinessUnit></BusinessUnits></Product></Request>`);
    let n; for (let i = 0; i < 8; i++) { await esperar(12000); n = await leer(); if (Number(n.SpecialPrice) === r.precio) break; }
    console.log("FA QUEDÓ", sku, n.SpecialPrice, "normal", n.Price, n.Status, "stock", n.Stock); if (Number(n.SpecialPrice) !== r.precio) mal++;
  }
  if (mal) process.exit(1);
})().catch(e => { console.error("ERROR", e.message); process.exit(1); });
