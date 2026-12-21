// Diagnóstico (solo lectura): estado de los pedidos de Éxito en el Worker. No imprime datos de clientes.
const W = "https://skydropx-pipegames.pipe-games22.workers.dev", K = process.env.ML_WORKER_CLAVE;
(async () => {
  const r = await fetch(W + "/sync/pedidos", { headers: { "X-Clave": K } });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { console.log("no json", r.status, t.slice(0, 200)); return; }
  console.log("claves:", Object.keys(j).join(","), "desde:", j.desde && new Date(j.desde).toISOString());
  const l = Array.isArray(j) ? j : (j.pedidos || j.lista || []);
  const arr = Array.isArray(l) ? l : Object.values(l);
  const desde = process.env.DESDE || "";   // con DESDE (aaaa-mm-ddThh): todos los canales desde esa fecha (UTC)
  for (const x of arr) if (desde ? String(x.fecha) >= desde : String(x.id).startsWith("EX-")) console.log(x.id, x.fecha, x.estado, "anotado=" + x.anotado, JSON.stringify(x.llaves));
  console.log("total pedidos:", arr.length, "últimos:", arr.slice(-3).map(x => x.id + " " + x.fecha).join(" | "));
})();
