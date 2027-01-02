$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$BaseUrl = "http://localhost:5678/webhook"

Write-Host "=== [TXT-1] Lecture directe du dossier data/fiches_txt/ (18 fiches) ===" -ForegroundColor Cyan
$r1 = Invoke-RestMethod -Uri "$BaseUrl/rl-ingest" -Method POST -ContentType "application/json" -Body '{"source":"fiches_txt"}'
Write-Host ("valid_count={0} rejected_count={1} warnings_total={2} input_source={3}" -f $r1.valid_count, $r1.rejected_count, $r1.warnings_total, $r1.input_source) -ForegroundColor Green
if ($r1.valid_count -ne 18) { throw "Attendu 18 fiches .txt valides, recu $($r1.valid_count)" }
if ($r1.warnings_total -ne 0) { throw "Attendu 0 warning sur les 18 fiches .txt propres, recu $($r1.warnings_total)" }

Write-Host "`n=== [TXT-2] Envoi brut text/plain (data/fiches_txt/zen.txt) ===" -ForegroundColor Cyan
$zenBytes = [System.IO.File]::ReadAllBytes((Resolve-Path "$PSScriptRoot\..\data\fiches_txt\zen.txt"))
$r2 = Invoke-RestMethod -Uri "$BaseUrl/rl-ingest" -Method POST -ContentType "text/plain; charset=utf-8" -Body $zenBytes
Write-Host ("valid_count={0} name={1} mmr={2} role={3} warnings={4}" -f $r2.valid_count, $r2.players[0].name, $r2.players[0].mmr, $r2.players[0].role, $r2.warnings_total) -ForegroundColor Green
if ($r2.players[0].name -ne "Zen" -or $r2.players[0].mmr -ne 2445) { throw "Parsing Zen .txt incorrect" }

Write-Host "`n=== [TXT-3] Upload multipart de fichiers .txt (vatira.txt + 01_cv_prof_texte_libre.txt) ===" -ForegroundColor Cyan
$r3Raw = curl.exe -s -F "f1=@$PSScriptRoot\..\data\fiches_txt\vatira.txt" -F "f2=@$PSScriptRoot\..\tests\cas_limites\01_cv_prof_texte_libre.txt" "$BaseUrl/rl-ingest"
$r3 = $r3Raw | ConvertFrom-Json
$names3 = ($r3.players | ForEach-Object { $_.name }) -join ", "
$profX = $r3.players | Where-Object { $_.name -eq "ProfX_RL" }
Write-Host ("valid_count={0} names=[{1}] ProfX_apg={2} ProfX_offense={3} warnings_total={4}" -f $r3.valid_count, $names3, $profX.apg, $profX.metrics.offense_index, $r3.warnings_total) -ForegroundColor Green
if ($r3.valid_count -ne 2) { throw "Attendu 2 joueurs uploades en .txt, recu $($r3.valid_count)" }
if ($profX.apg -ne 0.85) { throw "Attendu apg=0.85 pour ProfX_RL, recu $($profX.apg)" }

Write-Host "`n=== [TXT-4] Corps text/plain vide (03_champs_vides.txt -> attendu HTTP 400) ===" -ForegroundColor Cyan
$httpCode4 = curl.exe -s -o nul -w "%{http_code}" -H "Content-Type: text/plain" --data-binary "@$PSScriptRoot\..\tests\cas_limites\03_champs_vides.txt" "$BaseUrl/rl-ingest"
Write-Host "HTTP Status: $httpCode4" -ForegroundColor Green
if ($httpCode4 -ne "400") { throw "Attendu HTTP 400 sur text/plain vide, recu $httpCode4" }

Write-Host "`n=== [TXT-5] Upload fichier .txt vide (03_champs_vides.txt -> attendu HTTP 422) ===" -ForegroundColor Cyan
$httpCode5 = curl.exe -s -o nul -w "%{http_code}" -F "file=@$PSScriptRoot\..\tests\cas_limites\03_champs_vides.txt" "$BaseUrl/rl-ingest"
Write-Host "HTTP Status: $httpCode5" -ForegroundColor Green
if ($httpCode5 -ne "422") { throw "Attendu HTTP 422 sur fichier .txt vide uploade, recu $httpCode5" }

Write-Host "`n=== [TXT-6] CV libre imprevu du prof (branche extraction IA qwen2.5:3b) ===" -ForegroundColor Cyan
$profImprevu = "Salut les coachs ! Moi c'est Lucas (pseudo SkyZ), je suis Champion 3 en 3v3 avec environ 1380 de cote. Sur mes dernieres parties je marque 1,5 but par partie, je fais 0,7 passe par partie et surtout 2,2 arrets par game car je reste souvent dans les cages pour couvrir mes mates. J'utilise autour de 365 boost par min."
$r6Body = @{ raw_text = $profImprevu } | ConvertTo-Json -Depth 3
$r6Bytes = [System.Text.Encoding]::UTF8.GetBytes($r6Body)
$r6 = Invoke-RestMethod -Uri "$BaseUrl/rl-ingest" -Method POST -ContentType "application/json; charset=utf-8" -Body $r6Bytes -TimeoutSec 50
$p6 = $r6.players[0]
Write-Host ("name={0} mmr={1} gpg={2} apg={3} spg={4} boost={5} role={6} ai_extracted={7}" -f $p6.name, $p6.mmr, $p6.gpg, $p6.apg, $p6.spg, $p6.boost_per_min, $p6.playstyle, $p6.ai_extracted) -ForegroundColor Green
if ($p6.name -notmatch "SkyZ|Lucas") { throw "Nom inattendu: $($p6.name)" }
if ($p6.mmr -ne 1380) { throw "MMR attendu 1380 (depuis '1380 de cote'), recu $($p6.mmr)" }
if ($p6.playstyle -ne "3rd_man") { throw "Playstyle attendu 3rd_man (depuis 'dans les cages'), recu $($p6.playstyle)" }
if ($p6.ai_extracted -ne $true) { throw "ai_extracted doit etre true" }

Write-Host "`nTOUS LES TESTS D'INGESTION .TXT (+ IA) ONT REUSSI !" -ForegroundColor Green
