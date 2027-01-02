# Memory — Avancement Complet Joueur 1 (eSport Scouting & Roster Builder — Rocket League 3v3)

**Projet :** `RL_RosterBuilder` (binôme L3 — partie Joueur 1 : Workflows n8n, ingestion `.txt`/JSON, Ollama, boucle de retry, cache et génération rapport HTML)  
**Dépôt GitHub :** `https://github.com/THI4GZ/RL_RosterBuilder`  
**Workspace :** `c:\Users\gweno\OneDrive\Documents\Information\FAC\Année 2026-2027\semestre1\ia\tp_note`  
**Dernière mise à jour :** 2026-12-29

---

## 1. État complet des workflows n8n (Joueur 1)

| Workflow | Fichier | Webhook | Statut | Rôle concret |
| :--- | :--- | :--- | :--- | :--- |
| **`[Q1-01]`** | `n8n/workflows/q1-01-ollama-check.json` | `GET /webhook/ollama-check` | **Terminé & Vérifié** | Vérifie la connexion entre `rl-n8n` et `rl-ollama` (`qwen2.5:3b`). |
| **`[Q1-03 & Q1-04]`** | `n8n/workflows/q1-03-04-ingestion-shield.json` | `POST /webhook/rl-ingest` | **Terminé & Vérifié** | Lit et nettoie les fiches joueurs en **`.txt`** (upload fichier, texte brut, dossier `data/fiches_txt/`, CV texte libre avec **branche d'extraction IA `qwen2.5:3b`**) et en **JSON** ; gère fallbacks, `warnings[]`, `400` et `422`. |
| **`[M2-01]`** | `n8n/workflows/m2-scout-ollama.json` | `POST /webhook/rl-scout` | **Terminé & Vérifié** | Scout IA (`qwen2.5:3b`) sur fiches `.txt` ou JSON (+ lecture auto de `data/besoin_staff.txt`) : verdicts individuels, meilleur trio 3v3, bouclier anti-hallucination et réparation JSON. |
| **`[M3-01]`** | `n8n/workflows/m3-duel-orchestrator.json` | `POST /webhook/rl-duel` | **Terminé & Vérifié** | Orchestration complète Duel A vs B (fiches `.txt` + prompts v3 de J2 + **cache SHA-256** + **boucle de retry** Ollama + fusion hybride 35 %/65 % + fallback hors-ligne + **rapport HTML** `output/roster_report_latest.html`). |

---

## 2. Infrastructure Docker & Volumes partagés

Définie dans `docker-compose.yml` :
- **`rl-ollama`** (`ollama/ollama:latest`)
  - Port hôte : `11435:11434` ; adresse interne depuis n8n : `http://ollama:11434`.
  - Modèle présent : **`qwen2.5:3b`** (`1.9 Go`, `Q4_K_M`).
- **`rl-n8n`** (`docker.n8n.io/n8nio/n8n:latest`, version **`2.49.8`**)
  - Webhooks : `http://localhost:5678`
  - Variable ajoutée : `NODE_FUNCTION_ALLOW_BUILTIN=fs,path,crypto` (lecture directe des `.txt`, prompts v3, scripts J2 et écriture du cache/HTML).
  - Volumes montés :
    - `./n8n/workflows:/backup/workflows:ro`
    - `./data:/workspace/data:ro`
    - `./prompts:/workspace/prompts:ro`
    - `./scripts_j2:/workspace/scripts_j2:ro`
    - `./ui:/workspace/ui:ro`
    - `./output:/workspace/output` (rapports HTML générés + cache JSON dans `output/cache/`).

---

## 3. Résultats des batteries de tests (2026-12-29)

1. **`scripts/test_pipeline.ps1` (Monde 1 JSON)** : **5/5 passés** (`ollama-check`, trio nominal, données sales `Glitch` avec 7 warnings, payload invalide `400`, 6 joueurs `mock_players.json`).
2. **`scripts/test_txt_ingest.ps1` (Ingestion `.txt` + IA)** : **6/6 passés** :
   - `[TXT-1]` Lecture directe des **18 fiches `.txt`** dans `data/fiches_txt/` → `valid_count=18`, `warnings_total=0`.
   - `[TXT-2]` Envoi brut `text/plain` (`zen.txt`) → `Zen`, `2445 MMR`, `2nd Man Playmaker`, `warnings=0`.
   - `[TXT-3]` Upload multipart de fichiers `.txt` (`vatira.txt` + `01_cv_prof_texte_libre.txt`) → `valid_count=2` (`Vatira`, `ProfX_RL` avec `apg=0.85`), `warnings_total=4`.
   - `[TXT-4]` Corps `text/plain` vide (`03_champs_vides.txt`) → `HTTP 400`.
   - `[TXT-5]` Upload fichier `.txt` vide (`03_champs_vides.txt`) → `HTTP 422`.
   - `[TXT-6]` CV libre imprévu du prof (*"1380 de cote, 1,5 but par partie, dans les cages..."*) → extraction IA `qwen2.5:3b` (`SkyZ`, `1380`, `1.5`, `0.7`, `2.2`, `365`, `3rd_man`, `ai_extracted=true`).
3. **`scripts/test_monde2.ps1` (Monde 2 Scout IA + `.txt`)** : **6/6 passés** :
   - Non-régression `ollama-check`, 6 joueurs `mock_players.json`, entrée déjà normalisée Monde 1 + mismatch/warnings, erreurs `400` / `422`, et `[TEST 5]` Scout IA directement sur les fiches `.txt` (`beastmode.txt`, `zen.txt`, `vatira.txt`, `firstkiller.txt` + `besoin_staff.txt` `min_mmr=2100`) → trio `BeastMode + Zen + Vatira` (`85/100`).
4. **`scripts/test_duel_m3.ps1` (Workflow 3 Duel A vs B)** : **5/5 passés** :
   - `[DUEL-1]` Fiches `.txt` (`Zen` `GPG=0.96` exact) + `force_offline=true` → `Winner=A (97 vs 79)`, génération de `output/roster_report_latest.html`.
   - `[DUEL-2]` Boucle de retry réelle (modèle inexistant, `max_retries=1`) → `attempts=2`, bascule propre sur `offline_fallback`.
   - `[DUEL-3]` Duel live Ollama (`qwen2.5:3b`, `fast_mode=true`) sur 6 fiches `.txt` → `online`, `hybrid_ollama`, `Winner=A (99 vs 70)` en `47.4 s` (`Attempts=1`), sauvegarde du cache `960e48fdcaec0cae`.
   - `[DUEL-4]` Cache Hit sur le même duel → `cache_hit=true` en `224 ms`.
   - `[DUEL-5]` Payload invalide → `HTTP 400`.

---

## 4. Incident Log (notes techniques résolues)

1. **Port `11434` / `5678` sous Windows** : `rl-ollama` exposé sur `11435:11434` côté hôte ; `rl-n8n` utilise `http://ollama:11434` en interne.
2. **CLI n8n `2.49.8`** : toujours utiliser `n8n publish:workflow --id=...` suivi de `docker restart rl-n8n` après `n8n import:workflow`.
3. **Chargement des scripts J2 dans n8n (`DisallowedModuleError`)** : n8n `2.49.8` bloque `require('/workspace/scripts_j2/...')` dans le task runner ; résolu en chargeant les scripts UMD via `fs.readFileSync` + `new Function(...)` avec `NODE_FUNCTION_ALLOW_BUILTIN=fs,path,crypto`.
4. **Latence CPU `qwen2.5:3b`** : dans `m2-scout-ollama.json`, prompt tabulaire compact (`num_predict: 320`, `~34-37s`) ; dans `m3-duel-orchestrator.json`, `timeout: 360000 ms` + option `fast_mode: true` (`~164s` en live, puis `201 ms` via cache).

---

## 5. Commandes utiles

- Démarrer la stack : `docker compose up -d`
- Tester Workflow 1 (JSON + `.txt`) :
  - `powershell -ExecutionPolicy Bypass -File .\scripts\test_pipeline.ps1`
  - `powershell -ExecutionPolicy Bypass -File .\scripts\test_txt_ingest.ps1`
- Tester Workflow 2 (Scout IA + `.txt`) :
  - `powershell -ExecutionPolicy Bypass -File .\scripts\test_monde2.ps1`
- Tester Workflow 3 (Duel A vs B, Cache, Retry, HTML) :
  - `powershell -ExecutionPolicy Bypass -File .\scripts\test_duel_m3.ps1`
- Ouvrir le rapport HTML généré : `output/roster_report_latest.html`
