// Diagnóstico sin datos privados: cuántas correcciones de precio (líneas P) tiene pendientes el Worker para el Excel
(async () => {
  const r = await fetch("https://skydropx-pipegames.pipe-games22.workers.dev/sync/pedidos?para=excel", { headers: { "X-Clave": process.env.ML_WORKER_CLAVE } });
  const t = await r.text();
  const l = t.split("\n");
  console.log("lineas P (correcciones): " + l.filter(x => x.startsWith("P\t")).length + " · ventas sin anotar: " + l.filter(x => /^(ML|FA)-/.test(x)).length + " · E: " + l.filter(x => x.startsWith("E\t")).length);
})();
