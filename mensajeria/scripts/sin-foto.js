// ¿Apareció en el catálogo un producto ACTIVO sin foto? (22-dic-2026)
// Compara index.html con la versión que había al empezar (archivo que llega como argumento). Imprime los nuevos sin foto,
// uno por línea. Solo cuenta los que no estaban antes: así no se pide la foto una y otra vez si Falabella no la tiene.
const fs = require("fs"), path = require("path");
const sinFoto = t => new Set([...t.matchAll(/\{"name":"((?:[^"\\]|\\.)*)","platform":"([^"]*)","price":"[^"]*","active":true,"img":""/g)].map(m => m[1] + " (" + m[2] + ")"));
let antes = ""; try { antes = fs.readFileSync(process.argv[2], "utf8"); } catch {}
if (!antes) process.exit(0);
const ya = sinFoto(antes);
for (const x of sinFoto(fs.readFileSync(path.join(__dirname, "..", "..", "index.html"), "utf8"))) if (!ya.has(x)) console.log(x);
