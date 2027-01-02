$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$BaseUrl = "http://localhost:5678/webhook"
$ValidVerdicts = @("ACCEPTE", "A_L_ESSAI", "REFUSE")
$ValidRoles = @("1st_man", "2nd_man", "3rd_man")

function Invoke-JsonPost {
    param(
        [string]$Uri,
        [string]$JsonBody,
        [int]$TimeoutSec = 70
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

Write-Host "=== [TEST 0] Non-regression Monde 1 (/webhook/ollama-check) ===" -ForegroundColor Cyan
$q101 = Invoke-RestMethod -Uri "$BaseUrl/ollama-check" -Method GET -TimeoutSec 15
Assert-True ($q101.models.Count -ge 1) "Aucun modele Ollama detecte"
Write-Host "OK - Modele detecte: $($q101.models[0].name)" -ForegroundColor Green

Write-Host "`n=== [TEST 1] Scout complet sur les 6 joueurs de mock_players.json (payload brut + criteres) ===" -ForegroundColor Cyan
$mockData = Get-Content -Raw -Encoding UTF8 -Path "$PSScriptRoot\..\data\mock_players.json" | ConvertFrom-Json
$payload1 = @{
    team_name = $mockData.team_name
    criteria  = @{
        min_mmr        = 1700
        required_roles = @("1st_man", "2nd_man", "3rd_man")
        notes          = "Selection du trio titulaire 3v3 pour la ligue L3."
    }
    players   = $mockData.players
} | ConvertTo-Json -Depth 6

$r1 = Invoke-JsonPost -Uri "$BaseUrl/rl-scout" -JsonBody $payload1 -TimeoutSec 75
$r1 | ConvertTo-Json -Depth 8

Assert-True ($r1.status -eq "ok") "status doit etre ok"
Assert-True ($r1.schema_version -eq "2.0") "schema_version doit etre 2.0"
Assert-True ($r1.players_evaluation.Count -eq 6) "6 joueurs doivent etre evalues"
foreach ($ev in $r1.players_evaluation) {
    Assert-True ($ValidVerdicts -contains $ev.verdict) "Verdict invalide pour $($ev.player_id): $($ev.verdict)"
    Assert-True ($ValidRoles -contains $ev.recommended_role) "Role invalide pour $($ev.player_id): $($ev.recommended_role)"
    Assert-True ($ev.strengths.Count -ge 1) "strengths vide pour $($ev.player_id)"
    Assert-True (-not [string]::IsNullOrWhiteSpace($ev.justification)) "justification vide pour $($ev.player_id)"
    if ($ev.mmr -lt 1700) {
        Assert-True ($ev.verdict -eq "REFUSE") "$($ev.name) sous min_mmr (1700) doit etre REFUSE"
    }
}
Assert-True ($r1.recommended_trio.is_complete_trio -eq $true) "Trio recommande doit etre complet"
$trioIds = @(
    $r1.recommended_trio.'1st_man'.player_id,
    $r1.recommended_trio.'2nd_man'.player_id,
    $r1.recommended_trio.'3rd_man'.player_id
)
Assert-True (($trioIds | Select-Object -Unique).Count -eq 3) "Le trio doit contenir 3 joueurs distincts"
Assert-True ($r1.recommended_trio.synergy_score -ge 0 -and $r1.recommended_trio.synergy_score -le 100) "synergy_score hors bornes"
Write-Host "OK - Trio recommande: 1st=$($r1.recommended_trio.'1st_man'.name), 2nd=$($r1.recommended_trio.'2nd_man'.name), 3rd=$($r1.recommended_trio.'3rd_man'.name) (Synergie: $($r1.recommended_trio.synergy_score)/100)" -ForegroundColor Green

Write-Host "`n=== [TEST 2] Enchainement depuis sortie normalisee Monde 1 + joueur avec mismatch/warnings ===" -ForegroundColor Cyan
$dirtyAndCleanPayload = @{
    team_name = "Test Mismatch & Warnings"
    players   = @(
        $mockData.players[0],
        $mockData.players[1],
        @{
            player_id      = "rl_mismatch"
            name           = "Chaos"
            mmr            = 1760
            gpg            = 0.40
            apg            = 0.65
            spg            = "2,80"
            shooting_pct   = 21.0
            boost_per_min  = $null
            demos_per_game = 0.8
            playstyle      = "1st_man"
        }
    )
} | ConvertTo-Json -Depth 6

$normM1 = Invoke-JsonPost -Uri "$BaseUrl/rl-ingest" -JsonBody $dirtyAndCleanPayload -TimeoutSec 15
Assert-True ($normM1.schema_version -eq "1.0") "Monde 1 doit retourner schema_version 1.0"
$normWithCriteria = @{
    schema_version = $normM1.schema_version
    status         = $normM1.status
    ingested_at    = $normM1.ingested_at
    team_name      = $normM1.team_name
    valid_count    = $normM1.valid_count
    rejected_count = $normM1.rejected_count
    warnings_total = $normM1.warnings_total
    players        = $normM1.players
    rejected       = $normM1.rejected
    criteria       = @{
        min_mmr        = 1600
        allow_mismatch = $false
    }
} | ConvertTo-Json -Depth 8

$r2 = Invoke-JsonPost -Uri "$BaseUrl/rl-scout" -JsonBody $normWithCriteria -TimeoutSec 75
$r2 | ConvertTo-Json -Depth 8
$chaosEval = $r2.players_evaluation | Where-Object { $_.player_id -eq "rl_mismatch" }
Assert-True ($null -ne $chaosEval) "Chaos doit etre present dans l'evaluation"
Assert-True ($chaosEval.playstyle_mismatch -eq $true) "Chaos doit avoir playstyle_mismatch=true"
Assert-True ($chaosEval.concerns.Count -ge 1) "Chaos doit avoir des concerns (mismatch/warnings)"
Assert-True ($chaosEval.verdict -ne "ACCEPTE") "Chaos avec allow_mismatch=false ne doit pas etre ACCEPTE"
Write-Host "OK - Entree deja normalisee Monde 1 acceptee et mismatch/warnings traces." -ForegroundColor Green

Write-Host "`n=== [TEST 3] Payload invalide (attendu HTTP 400) ===" -ForegroundColor Cyan
try {
    Invoke-JsonPost -Uri "$BaseUrl/rl-scout" -JsonBody '{"players": "invalide"}' -TimeoutSec 15
    throw "Aurait du renvoyer HTTP 400"
} catch {
    $resp = $_.Exception.Response
    Assert-True ($null -ne $resp -and [int]$resp.StatusCode -eq 400) "Attendu HTTP 400"
    Write-Host "OK - HTTP 400 recu." -ForegroundColor Green
}

Write-Host "`n=== [TEST 4] Aucun joueur exploitable (attendu HTTP 422) ===" -ForegroundColor Cyan
try {
    Invoke-JsonPost -Uri "$BaseUrl/rl-scout" -JsonBody '{"players": [{"mmr": 1500}]}' -TimeoutSec 15
    throw "Aurait du renvoyer HTTP 422"
} catch {
    $resp = $_.Exception.Response
    Assert-True ($null -ne $resp -and [int]$resp.StatusCode -eq 422) "Attendu HTTP 422"
    Write-Host "OK - HTTP 422 recu." -ForegroundColor Green
}

Write-Host "`n=== [TEST 5] Scout IA directement depuis des fiches .txt (data/fiches_txt + besoin_staff.txt) ===" -ForegroundColor Cyan
$txtPayload = @{
    team_name = "RLCS TXT Selection"
    source    = "fiches_txt"
    files     = @("beastmode.txt", "zen.txt", "vatira.txt", "firstkiller.txt")
} | ConvertTo-Json -Depth 4

$r5 = Invoke-JsonPost -Uri "$BaseUrl/rl-scout" -JsonBody $txtPayload -TimeoutSec 75
Assert-True ($r5.status -eq "ok") "status doit etre ok pour fiches_txt"
Assert-True ($r5.players_evaluation.Count -eq 4) "4 joueurs .txt doivent etre evalues"
Assert-True ($r5.criteria.min_mmr -eq 2100) "min_mmr doit etre extrait automatiquement de besoin_staff.txt (2100)"
Assert-True ($r5.recommended_trio.is_complete_trio -eq $true) "Trio recommande doit etre complet"
Write-Host "OK - Scout .txt reussi ! Trio recommande: 1st=$($r5.recommended_trio.'1st_man'.name), 2nd=$($r5.recommended_trio.'2nd_man'.name), 3rd=$($r5.recommended_trio.'3rd_man'.name) (Synergie: $($r5.recommended_trio.synergy_score)/100)" -ForegroundColor Green

Write-Host "`nTOUS LES TESTS MONDE 2 ONT REUSSI !" -ForegroundColor Green
