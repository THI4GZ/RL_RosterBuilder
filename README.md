# RL_RosterBuilder — eSport Scouting & Roster Builder (Rocket League 3v3)

Projet universitaire L3 (binôme) combinant **n8n** et **Ollama local** (`qwen2.5` / `llama3.1`) pour comparer deux trios Rocket League 3v3, calculer un score hybride (déterministe + IA) et générer un rapport Dark Mode prêt pour le coaching staff.

## Répartition du binôme

- **Joueur 1 (Backend / Orchestration)** : workflows n8n, ingestion des fiches, appels HTTP Ollama, boucle de retry et cache.
- **Joueur 2 (Data Scout / Prompt Engineer / Frontend / QA)** : dataset Rocket League, prompts v3 anti-hallucination, moteur de scoring hybride, dashboard HTML/CSS/JS et batterie de crash-tests.

## Arborescence du projet

```text
RL_RosterBuilder/
├── docker-compose.yml           # Stack locale rl-n8n + rl-ollama (J1)
├── memory.md                    # Journal d'avancement Monde 1 & Monde 2 (J1)
├── n8n/
│   └── workflows/
│       ├── q1-01-ollama-check.json          # [Q1-01] Test connexion n8n → Ollama
│       ├── q1-03-04-ingestion-shield.json   # [Q1-03/04] Ingestion, normalisation & bouclier
│       └── m2-scout-ollama.json             # [M2-01] Scout IA Ollama & Roster Builder 3v3
├── scripts/
│   ├── test_pipeline.ps1        # Tests PowerShell Monde 1 (DoD)
│   └── test_monde2.ps1          # Tests PowerShell Monde 2
├── data/
│   ├── mock_players.json        # Contrat JSON d'entrée (J1 ↔ J2) + 6 joueurs mockés
│   ├── custom_players.json      # Jeu de test joueurs personnalisés (J1)
│   ├── custom_players_result.json # Résultat de test joueurs personnalisés (J1)
│   ├── players_rl.json          # 18 profils RLCS (rôles 3v3, MMR, TRN, métriques 3v3)
│   ├── besoin_staff.txt         # Critères de recrutement du coaching staff
│   └── fiches_txt/              # 18 fiches individuelles .txt pour ingestion dossier
├── prompts/
│   ├── system_coach_rlcs.txt    # Prompt système v3 (temperature 0.1, format json)
│   ├── user_duel_ab.txt         # Template few-shot + placeholders {{...}}
│   └── 5_trios_temoins.json     # 5 scénarios calibrés anti-hallucination
├── scripts_j2/
│   ├── hybrid_scoring.js        # Parsing robuste, scoring déterministe, fusion Ollama & fallback
│   ├── build_duel_prompt.js     # Assemblage des prompts v3 & payload Ollama (num_ctx 12288)
│   └── render_dashboard.js      # Injection JSON -> DOM ou template HTML
├── ui/
│   └── roster_report.html       # Dashboard Dark Mode (Roster A vs B, Verdict, Recrutement)
└── tests/
    ├── crash_tests_suite.js     # Suite QA hors-ligne (12 assertions : cas limites + UMD + prompts)
    ├── ollama_live_suite.js     # Suite de validation live sur Ollama local (5 trios témoins)
    ├── cas_limites/             # Fichiers de test "Mode Prof" (CV libre, doublons, valeurs aberrantes...)
    └── results/                 # Rapports JSON horodatés des runs Ollama live
```

## Stack locale n8n + Ollama (Joueur 1)

### Démarrage rapide

```powershell
docker-compose up -d
docker exec -it rl-ollama ollama pull qwen2.5:3b
```

### Endpoints n8n

- `GET http://localhost:5678/webhook/ollama-check` (`[Q1-01]`)
- `POST http://localhost:5678/webhook/rl-ingest` (`[Q1-03]` & `[Q1-04]`)
- `POST http://localhost:5678/webhook/rl-scout` (`[M2-01]`)

### Lancer les tests PowerShell (J1)

```powershell
.\scripts\test_pipeline.ps1
.\scripts\test_monde2.ps1
```

## Intégration n8n (Joueur 1)

1. **Construction du prompt Ollama** (`scripts_j2/build_duel_prompt.js`) :
   - Utiliser `buildDuelMessages(...)` et `buildChatPayload(model, messages)`.
   - Paramètres Ollama validés : `temperature: 0.1`, `format: "json"`, `num_ctx: 12288`, `num_predict: 1024` (évite la troncature à 2050 tokens sous Ollama `num_ctx: 4096`).
2. **Nœud Code n8n (Scoring & Fusion)** (`scripts_j2/hybrid_scoring.js`) :
   - `parsePlayerProfile(rawTextOrJson)` normalise toute fiche `.txt`, JSON ou CV libre sans crash.
   - `runN8nNode(items)` ou `mergeWithOllama(rosterA, rosterB, ollamaRaw)` fusionne le score déterministe (35 %) et Ollama (65 %), ou bascule en mode `offline_fallback` avec bannière d'alerte UI.
3. **Génération du rapport HTML** (`scripts_j2/render_dashboard.js`) :
   - `injectPayloadIntoHtml(htmlTemplate, { verdict, roster_a, roster_b })` génère un rapport `roster_report.html` autonome ouvrable hors ligne.

## Tests & Validation

Prérequis : **Node.js 20+** (validé sur Node `v24.21.0`) et **Ollama** local pour les tests live.

```powershell
# 1. Batterie de crash-tests hors-ligne (12 PASS / 0 FAIL)
node tests/crash_tests_suite.js

# 2. Validation live sur 1 scénario témoin (avec Ollama lancé)
node tests/ollama_live_suite.js --only scenario_01_equilibre_parfait

# 3. Validation live complète sur les 5 scénarios
node tests/ollama_live_suite.js
```

## Workflow Git recommandé (binôme)

- `main` : version stable intégrée.
- `feat/j1-n8n` : workflows n8n, retry et cache (Joueur 1).
- `feat/j2-scouting-ui` : évolutions prompts, scoring, UI et QA (Joueur 2).
- Toujours faire `git pull --rebase origin main` avant d'ouvrir une Pull Request.
