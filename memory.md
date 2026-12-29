# Memory — Avancement Monde 1 & Monde 2 (eSport Scouting & Roster Builder — Rocket League 3v3)

**Projet :** `eSport Scouting & Roster Builder` (binôme L3 — partie Joueur 1 : Monde 1 *"Ingestion & Data RL"* + Monde 2 *"Analyse IA & Roster Builder"*)  
**Workspace :** `c:\Users\gweno\OneDrive\Documents\Information\FAC\Année 2026-2027\semestre1\ia\tp_note`  
**Dernière mise à jour :** 2026-12-11

---

## 1. État des quêtes StudiQuest

| Quête / Monde | Description | Statut | Preuve / Validation |
| :--- | :--- | :--- | :--- |
| **`[Q1-01]`** (100 XP) | Setup arène locale `n8n` + `Ollama` et vérification `/api/tags` | **Terminé & Vérifié** | `GET http://localhost:5678/webhook/ollama-check` retourne `qwen2.5:3b` (`3.1B`, `Q4_K_M`) via `http://ollama:11434/api/tags`. |
| **`[Q1-03]`** (250 XP) | Pipeline n8n d'ingestion, typage et calcul de métriques dérivées | **Terminé & Vérifié** | `POST http://localhost:5678/webhook/rl-ingest` normalise 3 et 6 joueurs (`offense_index`, `defense_index`, `overall_rating`, `playstyle_infered`, `playstyle_mismatch`). |
| **`[Q1-04]`** (100 XP) | Bouclier anti-données incomplètes (`IF` + fallbacks + `warnings`) | **Terminé & Vérifié** | Aucun crash sur données nulles/négatives/chaînes/aberrantes (`warnings_total: 7` tracés) ; HTTP `400` sur payload invalide, HTTP `422` si 0 joueur exploitable. |
| **`[Monde 2 — M2-01]`** | Scout IA Ollama (`qwen2.5:3b`) + Roster Builder 3v3 + Bouclier anti-hallucination | **Terminé & Vérifié** | `POST http://localhost:5678/webhook/rl-scout` (ID `M201ScoutOllama001`) évalue les 6 joueurs de `data/mock_players.json`, recommande le trio `Zenith + Koda + Bastion` (`85/100`), accepte les payloads bruts ou déjà normalisés Monde 1, et gère `400` / `422` / `502` + réparation JSON/fallback déterministe. |

---

## 2. Infrastructure Docker & Modèle LLM

Définie dans `docker-compose.yml` :
- **`rl-ollama`** (`ollama/ollama:latest`)
  - Port exposé hôte : `11435:11434` (pour éviter un conflit avec l'installation Windows locale d'Ollama sur `11434`).
  - Adresse interne depuis n8n : `http://ollama:11434`.
  - Modèle téléchargé et présent : **`qwen2.5:3b`** (`1.9 Go`, `Q4_K_M`, contexte `32768`).
- **`rl-n8n`** (`docker.n8n.io/n8nio/n8n:latest`, version observée **`2.49.8`**)
  - Interface web & webhooks : `http://localhost:5678`
  - Volume de persistance dédié : `tp_note_n8n_data`
  - Montage des workflows : `./n8n/workflows:/backup/workflows:ro`
  - Note : le compte administrateur local de l'interface web (`http://localhost:5678`) a été configuré par l'utilisateur le 2026-12-11.

---

## 3. Fichiers créés dans le workspace

- `docker-compose.yml` — Orchestration des conteneurs `rl-ollama` et `rl-n8n`.
- `data/mock_players.json` — Contrat JSON d'entrée (J1 ↔ J2) avec 6 joueurs mockés (`Zenith`, `Koda`, `Bastion`, `Valkyr`, `Pulse`, `Anchor`).
- `n8n/workflows/q1-01-ollama-check.json` — Workflow `[Q1-01] Check Ollama Connection` (ID `Q101OllamaCheck001`, importé et publié).
- `n8n/workflows/q1-03-04-ingestion-shield.json` — Workflow `[Q1-03 & Q1-04] RL Ingestion & Shield` (ID `Q103Q104IngestionShield001`, importé et publié).
- `n8n/workflows/m2-scout-ollama.json` — Workflow `[M2-01] RL Scout & Roster Builder (Ollama)` (ID `M201ScoutOllama001`, importé et publié).
- `scripts/test_pipeline.ps1` — Batterie de tests PowerShell Monde 1 (Q1-01 + 4 tests pipeline).
- `scripts/test_monde2.ps1` — Batterie de tests PowerShell Monde 2 (non-régression + 6 joueurs + entrée normalisée Monde 1 + `400` / `422`).
- `README.md` — Documentation rapide de démarrage et des endpoints.
- `memory.md` — Ce journal d'avancement.

---

## 4. Architecture du pipeline n8n & Contrats JSON

### Monde 1 — Ingestion (`POST /webhook/rl-ingest`)
```json
{
  "team_name": "Scouting Pool Alpha",
  "players": [
    {
      "player_id": "rl_001",
      "name": "Zenith",
      "mmr": 1840,
      "gpg": 1.35,
      "apg": 0.85,
      "spg": 1.40,
      "shooting_pct": 34.5,
      "boost_per_min": 410,
      "demos_per_game": 2.4,
      "playstyle": "1st_man"
    }
  ]
}
```
- **Normalisation & fallbacks** (`Code - Normalize & Shield`) : identité (`player_id`/`name`), bornage stats, tolérance virgules/`%`, métriques dérivées (`offense_index`, `defense_index`, `overall_rating`), `playstyle_infered`, `playstyle_mismatch` et `warnings[]`.
- **Sortie Monde 1** (`schema_version: "1.0"`, HTTP `200`) : prête à être consommée directement par Monde 2.

### Monde 2 — Analyse IA & Roster Builder (`POST /webhook/rl-scout`)
- **Entrée acceptée :**
  - Soit un payload brut (`{ team_name, criteria?, players }`, `criteria` optionnel : `min_mmr`, `required_roles`, `max_warnings`, `allow_mismatch`, `notes`) → délègue automatiquement à `POST http://localhost:5678/webhook/rl-ingest` ;
  - Soit la sortie déjà normalisée du Monde 1 (`schema_version === "1.0"` + `metrics` & `warnings` présents) + `criteria` optionnel.
- **Appel Ollama (`HTTP Request - Ollama Chat`) :**
  - `POST http://ollama:11434/api/chat` (`model: "qwen2.5:3b"`, `stream: false`, `format: "json"`, `keep_alive: "15m"`, `temperature: 0.1`, `num_predict: 320`, timeout `60000` ms).
  - Prompt tabulaire compact plaçant `recommended_trio` en tête de réponse pour respecter le budget CPU (~34-37s par appel).
- **Bouclier anti-hallucination & JSON cassé (`Code - Validate & Shield LLM Output`) :**
  - Nettoyage des fences markdown, extraction `{...}` et réparation automatique des JSON tronqués (fermeture chaînes/crochets/accolades, suppression de propriété incomplète).
  - Rejet de toute entrée joueur hallucinée (inconnue de l'entrée), validation stricte des enums (`verdict`: `"ACCEPTE" | "A_L_ESSAI" | "REFUSE"`, `recommended_role`: `"1st_man" | "2nd_man" | "3rd_man"`).
  - Garde-fous durs sur les critères (`min_mmr`, `max_warnings`, `allow_mismatch`) et remontée systématique de `playstyle_mismatch` et `warnings[]` dans `concerns[]`.
  - Validation du `recommended_trio` (3 `player_id` distincts couvrant `1st_man`, `2nd_man`, `3rd_man`, en évitant les joueurs `REFUSE` si possible) avec recalcul déterministe si le trio LLM est incomplet/dupliqué/incohérent.
  - Traçabilité complète dans `llm_validation` (`valid_json`, `fallback_used`, `trio_fallback_used`, `issues[]`, `eval_duration_ms`).
- **Gestion d'erreurs `IF` :**
  - HTTP `400` (`INVALID_PAYLOAD`) si `players` absent/vide ;
  - HTTP `422` (`NO_VALID_PLAYERS`) si aucun joueur exploitable après ingestion Monde 1 ;
  - HTTP `502` (`OLLAMA_BAD_GATEWAY` / `INVALID_LLM_RESPONSE` / `INGESTION_BAD_GATEWAY`) si Ollama timeout/erre ou renvoie une réponse non-JSON inexploitable.

---

## 5. Résultats de tests exécutés (2026-12-11)

### Monde 1 (`scripts/test_pipeline.ps1`) — 5/5 passés
1. **`[Q1-01]` Check Ollama (`GET /webhook/ollama-check`)** : OK, modèle `qwen2.5:3b` détecté.
2. **`[TEST 1]` Trio nominal (3 joueurs)** : OK, `valid_count: 3`, `warnings_total: 0`.
3. **`[TEST 2]` Données sales (`Glitch`)** : OK, `valid_count: 1`, `warnings_total: 7`.
4. **`[TEST 3]` Payload invalide** : OK, `HTTP 400`.
5. **`[TEST 4]` Jeu complet 6 joueurs (`data/mock_players.json`)** : OK, `valid_count: 6`, `warnings_total: 0`.

### Monde 2 (`scripts/test_monde2.ps1`) — 5/5 passés
1. **`[TEST 0]` Non-régression Monde 1** : OK (`qwen2.5:3b` détecté).
2. **`[TEST 1]` 6 joueurs bruts (`data/mock_players.json`) + `min_mmr: 1700`** : OK (`eval_duration_ms: 36594`), `Zenith` / `Koda` / `Bastion` / `Pulse` `ACCEPTE`, `Valkyr` (`1680`) et `Anchor` (`1690`) `REFUSE`, trio recommandé `Zenith (1st_man) + Koda (2nd_man) + Bastion (3rd_man)` (synergie `85/100`), réparation JSON + fallback déterministe validés sur les joueurs tronqués en fin de flux.
3. **`[TEST 2]` Sortie normalisée Monde 1 + joueur `Chaos` (`playstyle_mismatch: true`, `warnings_count: 1`, `allow_mismatch: false`)** : OK (`eval_duration_ms: 34182`, `valid_json: true`, `trio_fallback_used: false`), `mismatch` et `warning` tracés dans `concerns[]`.
4. **`[TEST 3]` Payload invalide** : OK (`HTTP 400`).
5. **`[TEST 4]` 0 joueur exploitable** : OK (`HTTP 422`).

---

## 6. Incident Log (problèmes rencontrés et résolus)

1. **Port `11434` potentiellement occupé sur l'hôte Windows** : Ollama Desktop Windows utilisait déjà `127.0.0.1:11434`. Mapping hôte changé en `11435:11434` dans `docker-compose.yml` ; n8n continue d'utiliser `http://ollama:11434` sur le réseau Docker interne.
2. **Conflit sur le port `5678` au démarrage de `rl-n8n`** : un ancien conteneur Docker nommé `n8n` (créé 2 semaines plus tôt) écoutait déjà sur `5678`. Résolu par `docker stop n8n` (conservé intact sans suppression) puis `docker-compose up -d --force-recreate n8n`.
3. **CLI n8n `2.49.8` pour activation des workflows** : la commande `n8n update:workflow` est dépréciée ; utilisation de `n8n publish:workflow --id=...` suivie d'un `docker restart rl-n8n` pour enregistrer les webhooks actifs.
4. **Écran "Set up owner account" à l'ouverture de `http://localhost:5678`** : normal car `rl-n8n` utilise un nouveau volume isolé (`tp_note_n8n_data`) et les workflows avaient été importés via CLI avant la création du compte web.
5. **Budget latence `qwen2.5:3b` sur CPU sous timeout `60000 ms` (Monde 2)** : sur cet hôte CPU Docker (`~24-35 t/s` en prompt, `~10 t/s` en génération) et sans modifier `num_ctx` (qui déclenchait un redémarrage de `llama-server` de `11s`), un prompt JSON verbeux (`773–1332` tokens) dépassait `60000 ms`. Résolu en utilisant un tableau compact (`~310` tokens en entrée), `keep_alive: "15m"`, `num_predict: 320` et `recommended_trio` en tête du JSON de sortie, combiné au bouclier de réparation/fallback déterministe (`~34-37s` par appel).

---

## 7. Commandes utiles & Suite

- Démarrer la stack : `docker-compose up -d`
- Tester Monde 1 : `powershell -ExecutionPolicy Bypass -File .\scripts\test_pipeline.ps1`
- Tester Monde 2 : `powershell -ExecutionPolicy Bypass -File .\scripts\test_monde2.ps1`
- Interface n8n : `http://localhost:5678`
- **Prochaine étape :** brancher le dataset final de J2 (`[Q1-02]`) et connecter l'interface / présentation finale.
