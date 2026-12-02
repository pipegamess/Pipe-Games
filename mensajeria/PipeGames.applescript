-- =====================================================================
--  PIPE GAMES - Script del Mac para el Excel (PipeGames.scpt)
--  Va en: ~/Library/Application Scripts/com.microsoft.Excel/PipeGames.scpt
--  Junto a: github_token.txt (la clave de GitHub, en una sola linea)
--
--  publicarStock(json): sube stock.json al repositorio pipegamess/Pipe-Games
--  buscarCodigo(cod):   busca el nombre de un codigo de barras en UPCitemdb
--  leerPreciosFalabella(x): trae los precios publicados en Falabella (precios-falabella.json)
-- =====================================================================

property CARPETA : "Library/Application Scripts/com.microsoft.Excel/"

on publicarStock(json)
	try
		set dir to (POSIX path of (path to home folder)) & CARPETA
		set tmp to "/tmp/pipegames_stock.json"
		-- el JSON se guarda en un archivo temporal con el shell (sin "open for access", que falla en algunos Mac)
		do shell script "/usr/bin/printf '%s' " & quoted form of (json as text) & " > " & quoted form of tmp
		set sh to "TOKEN=$(cat \"$1/github_token.txt\" 2>/dev/null | tr -d ' \\r\\n')
if [ -z \"$TOKEN\" ]; then echo SINTOKEN; exit 0; fi
API=https://api.github.com/repos/pipegamess/Pipe-Games/contents/stock.json
H1=\"Authorization: Bearer $TOKEN\"; H2=\"Accept: application/vnd.github+json\"
SHA=$(curl -s --max-time 20 -H \"$H1\" -H \"$H2\" \"$API\" | grep -m1 '\"sha\"' | sed -E 's/.*\"sha\": *\"([^\"]+)\".*/\\1/')
B64=$(base64 < \"$2\" | tr -d '\\n')
if [ -n \"$SHA\" ]; then EXTRA=\",\\\"sha\\\":\\\"$SHA\\\"\"; else EXTRA=\"\"; fi
printf '{\"message\":\"Stock actualizado desde Excel\",\"content\":\"%s\"%s}' \"$B64\" \"$EXTRA\" > /tmp/pipegames_body.json
CODE=$(curl -s --max-time 30 -o /tmp/pipegames_resp.json -w '%{http_code}' -X PUT -H \"$H1\" -H \"$H2\" -H \"Content-Type: application/json\" \"$API\" --data-binary @/tmp/pipegames_body.json)
if [ \"$CODE\" = 200 ] || [ \"$CODE\" = 201 ]; then echo OK; else
MSG=$(grep -m1 '\"message\"' /tmp/pipegames_resp.json | sed -E 's/.*\"message\": *\"([^\"]*)\".*/\\1/')
if [ \"$CODE\" = 000 ]; then MSG=\"sin conexion a internet\"; fi
if [ \"$CODE\" = 401 ]; then MSG=\"la clave de GitHub vencio o no es valida (github_token.txt)\"; fi
echo \"error $CODE: $MSG\"; fi"
		return do shell script "/bin/bash -c " & quoted form of sh & " _ " & quoted form of dir & " " & quoted form of tmp
	on error e
		return "error del script: " & e
	end try
end publicarStock

on buscarCodigo(cod)
	try
		return do shell script "curl -s --max-time 15 " & quoted form of ("https://api.upcitemdb.com/prod/trial/lookup?upc=" & cod)
	on error e
		return ""
	end try
end buscarCodigo

on leerPreciosFalabella(x)
	try
		return do shell script "curl -s --max-time 15 -H 'Cache-Control: no-cache' " & quoted form of "https://raw.githubusercontent.com/pipegamess/Pipe-Games/main/marketplaces/precios-falabella.json"
	on error e
		return ""
	end try
end leerPreciosFalabella
