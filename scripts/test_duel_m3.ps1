$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$BaseUrl = "http://localhost:5678/webhook"

function Invoke-JsonPost {
    param(
        [string]$Uri,
        [string]$JsonBody,
        [int]$TimeoutSec = 180
    )
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($JsonBody)
    return Invoke-RestMethod -Uri $Uri -Method POST -ContentType "application/json; charset=utf-8" -Body $bytes -TimeoutSec $TimeoutSec
}

function Assert-True {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) {
        throw "ASSERTION FAILED: $Message"
    }
}

Write-Host "=== [DUEL-1] Test fiches .txt + mode secours (force_offline=true) + generation HTML ===" -ForegroundColor Cyan
$p1 = @{
    roster_a      = @("beastmode.txt", "zen.txt", "vatira.txt")
    roster_b      = @("beastmode.txt", "firstkiller.txt", "vatira.txt")
    force_offline = $true
} | ConvertTo-Json -Depth 4

$r1 = Invoke-JsonPost -Uri "$BaseUrl/rl-duel" -JsonBody $p1 -TimeoutSec 30
Assert-True ($r1.status -eq "ok") "status doit etre ok"
Assert-True ($r1.verdict.ollama_status -eq "offline_fallback") "Attendu offline_fallback"
Assert-True ($r1.verdict.winner -eq "A") "Roster A (Zen) doit battre Roster B (Firstkiller doublon)"
Assert-True ($r1.roster_a[1].metrics_3v3.gpg -eq 0.96) "Zen doit conserver son GPG exact (0.96) depuis zen.txt"
Assert-True (Test-Path "$PSScriptRoot\..\output\roster_report_latest.html") "Le fichier output/roster_report_latest.html doit exister"
Write-Host ("OK - Winner={0} ({1} vs {2}) | HTML genere: {3}" -f $r1.verdict.winner, $r1.verdict.synergy_score_a, $r1.verdict.synergy_score_b, $r1.report_file) -ForegroundColor Green

Write-Host "`n=== [DUEL-2] Test boucle de retry reelle (modele inexistant -> 2 tentatives -> fallback propre) ===" -ForegroundColor Cyan
$pRetry = @{
    roster_a     = @("beastmode.txt", "zen.txt", "vatira.txt")
    roster_b     = @("beastmode.txt", "firstkiller.txt", "vatira.txt")
    model        = "modele-inexistant-test"
    max_retries  = 1
    bypass_cache = $true
} | ConvertTo-Json -Depth 4

$rRetry = Invoke-JsonPost -Uri "$BaseUrl/rl-duel" -JsonBody $pRetry -TimeoutSec 30
Assert-True ($rRetry.attempts -eq 2) "Attendu 2 tentatives (1 initial + 1 retry), recu $($rRetry.attempts)"
Assert-True ($rRetry.retry_history.Count -eq 2) "retry_history doit tracer les 2 echecs"
Assert-True ($rRetry.verdict.ollama_status -eq "offline_fallback") "Fallback doit s'activer apres les retries"
Write-Host ("OK - Boucle retry verifiee: attempts={0}, fallback actif." -f $rRetry.attempts) -ForegroundColor Green

Write-Host "`n=== [DUEL-3] Duel reel Ollama (qwen2.5:3b, fast_mode=true) depuis fiches .txt ===" -ForegroundColor Cyan
$pLive = @{
    roster_a     = @("beastmode.txt", "zen.txt", "vatira.txt")
    roster_b     = @("beastmode.txt", "firstkiller.txt", "vatira.txt")
    model        = "qwen2.5:3b"
    fast_mode    = $true
    bypass_cache = $true
    max_retries  = 1
} | ConvertTo-Json -Depth 4

$sw = [System.Diagnostics.Stopwatch]::StartNew()
$rLive = Invoke-JsonPost -Uri "$BaseUrl/rl-duel" -JsonBody $pLive -TimeoutSec 240
$sw.Stop()
Assert-True ($rLive.status -eq "ok") "status doit etre ok"
Assert-True ($rLive.verdict.ollama_status -eq "online") "Attendu ollama_status=online (recu $($rLive.verdict.ollama_status))"
Assert-True ($rLive.verdict.source -eq "hybrid_ollama") "Attendu source=hybrid_ollama"
Assert-True ($rLive.verdict.winner -eq "A") "Roster A doit gagner sur le duel temoin"
Write-Host ("OK - Duel live Ollama reussi en {0}s ! Winner={1} ({2} vs {3}) | Attempts={4} | CacheKey={5}" -f [math]::Round($sw.Elapsed.TotalSeconds, 1), $rLive.verdict.winner, $rLive.verdict.synergy_score_a, $rLive.verdict.synergy_score_b, $rLive.attempts, $rLive.cache_key) -ForegroundColor Green

Write-Host "`n=== [DUEL-4] Verification du Cache (meme requete -> cache_hit=true instantane) ===" -ForegroundColor Cyan
$pCache = @{
    roster_a  = @("beastmode.txt", "zen.txt", "vatira.txt")
    roster_b  = @("beastmode.txt", "firstkiller.txt", "vatira.txt")
    model     = "qwen2.5:3b"
    fast_mode = $true
} | ConvertTo-Json -Depth 4

$swCache = [System.Diagnostics.Stopwatch]::StartNew()
$rCache = Invoke-JsonPost -Uri "$BaseUrl/rl-duel" -JsonBody $pCache -TimeoutSec 15
$swCache.Stop()
Assert-True ($rCache.cache_hit -eq $true) "cache_hit doit etre true"
Assert-True ($rCache.verdict.winner -eq $rLive.verdict.winner) "Le verdict en cache doit correspondre"
Write-Host ("OK - Cache Hit verifie en {0} ms !" -f $swCache.ElapsedMilliseconds) -ForegroundColor Green

Write-Host "`n=== [DUEL-5] Payload invalide (attendu HTTP 400) ===" -ForegroundColor Cyan
try {
    Invoke-JsonPost -Uri "$BaseUrl/rl-duel" -JsonBody '{"roster_a": []}' -TimeoutSec 15
    throw "Aurait du renvoyer HTTP 400"
} catch {
    $resp = $_.Exception.Response
    Assert-True ($null -ne $resp -and [int]$resp.StatusCode -eq 400) "Attendu HTTP 400"
    Write-Host "OK - HTTP 400 recu." -ForegroundColor Green
}

Write-Host "`nTOUS LES TESTS DU WORKFLOW 3 (DUEL A vs B) ONT REUSSI !" -ForegroundColor Green
