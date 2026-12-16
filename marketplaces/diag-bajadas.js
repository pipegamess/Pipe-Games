// Diagnóstico (solo lectura, sin datos de clientes): pedidos del Worker (ML, Falabella, Éxito) de los últimos 20 días
// para las llaves dadas en LLAVES (separadas por coma), con su estado y si ya están anotados en el Excel.
const CLAVE = process.env.ML_WORKER_CLAVE || "";
const LL = String(process.env.LLAVES || "").split(",").map(s => s.trim()).filter(Boolean);
(async () => {
  const r = await fetch("https://skydropx-pipegames.pipe-games22.workers.dev/sync/pedidos?para=sync", { headers: { "X-Clave": CLAVE } });
  const d = await r.json();
  console.log("desde", new Date(Number(d.desde)).toISOString(), "· pedidos", (d.pedidos || []).length);
  for (const p of d.pedidos || []) p.items.forEach((it, i) => {
    const k = (p.llaves || [])[i] || "";
    if (LL.some(l => k === l || (it.titulo || "").toUpperCase().includes(l.split("|")[0].slice(0, 10))))
      console.log("PED", p.id, p.fecha, p.estado, p.anotado ? "ANOTADO" : "SIN ANOTAR", k, "|", it.titulo, "x", it.cant);
  });
})().catch(e => { console.error("ERROR", e.message); process.exit(1); });
