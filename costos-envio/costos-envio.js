// Costos de envío de importación: reparte el total cobrado (flete + FEE) por peso y saca el costo por artículo.
// No guarda nada en el repositorio: los valores escritos quedan solo en el navegador (localStorage).

// Acepta 5.50 · 5,50 · 1.476.853 · 1,476,853.50
// miles=true: un solo separador seguido de 3 cifras es de miles (dinero). miles=false: es decimal (libras).
export function leerNumero(v, miles = true) {
  let t = String(v ?? "").replace(/[^\d.,]/g, "");
  if (!/\d/.test(t)) return 0;
  const seps = t.match(/[.,]/g) || [];
  if (seps.length) {
    const ult = seps[seps.length - 1], pos = t.lastIndexOf(ult), cola = t.length - pos - 1;
    const repetido = seps.length > 1 && seps.every(s => s === ult);
    const esMiles = repetido || (seps.length === 1 && miles && cola === 3 && !/^0/.test(t));
    t = esMiles ? t.replace(/[.,]/g, "") : t.slice(0, pos).replace(/[.,]/g, "") + "." + t.slice(pos + 1);
  }
  return Number(t) || 0;
}

export function calcularCostos({ cajas, libraUsd, fee1 = 0, fee2 = 0, totalUsd = 0, totalCop }) {
  const usadas = cajas.filter(c => c.libras > 0 || c.articulos > 0);
  const faltan = [];
  if (!usadas.length) faltan.push("las libras y los artículos de cada caja");
  else if (usadas.some(c => !(c.libras > 0))) faltan.push("las libras de una caja");
  else if (usadas.some(c => !(c.articulos > 0))) faltan.push("los artículos de una caja");
  if (!(totalCop > 0)) faltan.push("el total cobrado en pesos");
  if (!(totalUsd > 0) && !(libraUsd > 0)) faltan.push("el valor de la libra o el total en USD");
  if (faltan.length) return { faltan };
  const libras = usadas.reduce((s, c) => s + c.libras, 0);
  const calculadoUsd = libraUsd > 0 ? libras * libraUsd + fee1 + fee2 : 0;
  const usd = totalUsd > 0 ? totalUsd : calculadoUsd;
  return {
    faltan, libras, calculadoUsd, usd, tasa: totalCop / usd, copLibra: totalCop / libras,
    diferenciaUsd: totalUsd > 0 && calculadoUsd > 0 ? totalUsd - calculadoUsd : 0,
    cajas: usadas.map(c => {
      const cop = totalCop * c.libras / libras, u = usd * c.libras / libras;
      return { ...c, cop, usd: u, unidadCop: cop / c.articulos, unidadUsd: u / c.articulos };
    }),
  };
}

const CLAVE = "pg_costos_envio";
const LIBRA_USD = "5,50"; // valor predeterminado de la libra; se puede cambiar en la casilla
const usdTxt = v => new Intl.NumberFormat("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v) + " USD";
const numTxt = v => new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 }).format(v);

export function montarCostos(raiz, { cop, copiar }) {
  const $ = s => raiz.querySelector(s);
  const campos = ["libraUsd", "fee1", "fee2", "totalUsd", "totalCop"];
  const el = { libraUsd: $("#ceLibra"), fee1: $("#ceFee1"), fee2: $("#ceFee2"), totalUsd: $("#ceUsd"), totalCop: $("#ceCop") };
  const vacias = () => [{ libras: "", articulos: "" }, { libras: "", articulos: "" }];
  let cajas = vacias(), texto = "";
  try {
    const g = JSON.parse(localStorage.getItem(CLAVE) || "null");
    if (g) { campos.forEach(k => el[k].value = g[k] || ""); if (Array.isArray(g.cajas) && g.cajas.length) cajas = g.cajas.map(c => ({ libras: String(c.libras ?? ""), articulos: String(c.articulos ?? "") })); }
  } catch {}

  if (!el.libraUsd.value.trim()) el.libraUsd.value = LIBRA_USD;

  function pintarCajas() {
    const cont = $("#ceCajas"); cont.replaceChildren();
    cajas.forEach((c, i) => {
      const f = document.createElement("div"); f.className = "ce-caja";
      f.innerHTML = `<b>Caja ${i + 1}</b><label>Libras<input data-k="libras" inputmode="decimal" autocomplete="off"></label><label>Artículos<input data-k="articulos" inputmode="numeric" autocomplete="off"></label><button class="btn sec chico" type="button" aria-label="Quitar caja ${i + 1}">✕</button>`;
      f.querySelectorAll("input").forEach(inp => { inp.value = c[inp.dataset.k]; inp.oninput = () => { c[inp.dataset.k] = inp.value; actualizar(); }; });
      const q = f.querySelector("button"); q.disabled = cajas.length === 1;
      q.onclick = () => { cajas.splice(i, 1); pintarCajas(); actualizar(); };
      cont.append(f);
    });
  }

  function actualizar() {
    try { localStorage.setItem(CLAVE, JSON.stringify({ ...Object.fromEntries(campos.map(k => [k, el[k].value])), cajas })); } catch {}
    const r = calcularCostos({
      ...Object.fromEntries(campos.map(k => [k, leerNumero(el[k].value)])),
      cajas: cajas.map((c, i) => ({ n: i + 1, libras: leerNumero(c.libras, false), articulos: Math.floor(leerNumero(c.articulos)) })),
    });
    const res = $("#ceRes"); $("#ceCopiar").disabled = !!r.faltan.length;
    if (r.faltan.length) { texto = ""; res.innerHTML = `<span class="nota">Falta: ${r.faltan.join(" · ")}.</span>`; return; }
    const dif = Math.abs(r.diferenciaUsd) >= 0.05
      ? `<div class="aviso" style="color:var(--warn)">Revisa los datos: libras × valor + FEE da ${usdTxt(r.calculadoUsd)}, pero el total cobrado es ${usdTxt(r.usd)}. El costo se calculó con el total cobrado.</div>` : "";
    res.innerHTML = `<h3>Costo de envío por artículo</h3>${r.cajas.map(c => `<div class="ce-res"><div><b>Caja ${c.n}</b><span class="nota">${numTxt(c.libras)} lb · ${c.articulos} artículo${c.articulos === 1 ? "" : "s"} · caja ${cop(c.cop)}</span></div><div class="ce-val"><b>${cop(c.unidadCop)}</b><span class="nota">${usdTxt(c.unidadUsd)}</span></div></div>`).join("")}
      <dl class="kv"><dt>Total libras</dt><dd>${numTxt(r.libras)} lb</dd><dt>Total en USD</dt><dd>${usdTxt(r.usd)}</dd><dt>Tasa aplicada</dt><dd>$ ${numTxt(r.tasa)} por USD</dd><dt>Costo real por libra</dt><dd>${cop(r.copLibra)}</dd></dl>${dif}`;
    texto = ["Costos de envío (FEE incluidos)", ...r.cajas.map(c => `Caja ${c.n}: ${numTxt(c.libras)} lb, ${c.articulos} artículos → ${cop(c.unidadCop)} por artículo (${usdTxt(c.unidadUsd)})`),
      `Total: ${cop(leerNumero(el.totalCop.value))} · ${usdTxt(r.usd)} · tasa $ ${numTxt(r.tasa)}`, `Costo real por libra: ${cop(r.copLibra)}`].join("\n");
  }

  campos.forEach(k => el[k].addEventListener("input", actualizar));
  $("#ceMas").onclick = () => { cajas.push({ libras: "", articulos: "" }); pintarCajas(); actualizar(); $("#ceCajas").lastElementChild.querySelector("input").focus(); };
  // "Nuevo envío" conserva los FEE y vuelve la libra a su valor predeterminado
  $("#ceNuevo").onclick = () => { cajas = vacias(); el.libraUsd.value = LIBRA_USD; el.totalUsd.value = el.totalCop.value = ""; pintarCajas(); actualizar(); };
  $("#ceCopiar").onclick = () => { if (texto) copiar(texto, "Resultado copiado"); };
  raiz.querySelector("form").onsubmit = e => e.preventDefault();
  pintarCajas(); actualizar();
}
