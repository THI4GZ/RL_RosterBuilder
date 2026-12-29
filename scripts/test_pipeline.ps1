$ErrorActionPreference = "Stop"
$BaseUrl = "http://localhost:5678/webhook"

Write-Host "=== [Q1-01] Check Ollama via n8n ===" -ForegroundColor Cyan
try {
    $q101 = Invoke-RestMethod -Uri "$BaseUrl/ollama-check" -Method GET
    $q101 | ConvertTo-Json -Depth 5
} catch {
    Write-Host "Erreur Q1-01: $_" -ForegroundColor Red
}

Write-Host "`n=== [TEST 1] Trio nominal complet ===" -ForegroundColor Cyan
$mockData = Get-Content -Raw -Path "$PSScriptRoot\..\data\mock_players.json" | ConvertFrom-Json
$nominalPayload = @{
    team_name = "Trio Nominal"
    players   = $mockData.players[0..2]
} | ConvertTo-Json -Depth 5

$t1 = Invoke-RestMethod -Uri "$BaseUrl/rl-ingest" -Method POST -ContentType "application/json" -Body $nominalPayload
$t1 | ConvertTo-Json -Depth 6

Write-Host "`n=== [TEST 2] Joueur avec donnees sales / nulles / aberrantes ===" -ForegroundColor Cyan
$dirtyPayload = @{
    team_name = "Dirty Roster"
    players   = @(
        @{
            player_id      = "rl_dirty"
            name           = "Glitch"
            mmr            = -150
            gpg            = $null
            apg            = ""
            spg            = "2,40"
            shooting_pct   = 145
            boost_per_min  = "NaN"
            demos_per_game = -3
            playstyle      = "carry"
        }
    )
} | ConvertTo-Json -Depth 5

$t2 = Invoke-RestMethod -Uri "$BaseUrl/rl-ingest" -Method POST -ContentType "application/json" -Body $dirtyPayload
$t2 | ConvertTo-Json -Depth 6

Write-Host "`n=== [TEST 3] Payload invalide (attendu HTTP 400) ===" -ForegroundColor Cyan
$invalidPayload = '{"players": "pas-un-tableau"}'
try {
    Invoke-RestMethod -Uri "$BaseUrl/rl-ingest" -Method POST -ContentType "application/json" -Body $invalidPayload
    Write-Host "ERREUR: aurait du renvoyer 400!" -ForegroundColor Red
} catch {
    $resp = $_.Exception.Response
    if ($resp) {
        Write-Host "HTTP Status: $([int]$resp.StatusCode)" -ForegroundColor Green
        $reader = New-Object System.IO.StreamReader($resp.GetResponseStream())
        Write-Host $reader.ReadToEnd()
    } else {
        Write-Host "Erreur reseau: $_" -ForegroundColor Red
    }
}

Write-Host "`n=== [TEST 4] Jeu complet des 6 joueurs mockes ===" -ForegroundColor Cyan
$fullPayload = Get-Content -Raw -Path "$PSScriptRoot\..\data\mock_players.json"
$t4 = Invoke-RestMethod -Uri "$BaseUrl/rl-ingest" -Method POST -ContentType "application/json" -Body $fullPayload
$t4 | ConvertTo-Json -Depth 6
