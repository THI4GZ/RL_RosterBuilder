/**
 * scripts_j2/build_duel_prompt.js
 * Assemble les messages d'un duel (Roster A vs Roster B) pour l'endpoint
 * /api/chat d'Ollama a partir des prompts v3 :
 *   prompts/system_coach_rlcs.txt -> message systeme
 *   prompts/user_duel_ab.txt      -> template few-shot et ses placeholders
 *
 * Placeholders remplis :
 *   {{BESOIN_STAFF}}       contenu de data/besoin_staff.txt
 *   {{HYBRID_PRE_SCORES}}  sortie compactee de compareRosters() (hybrid_scoring.js)
 *   {{ROSTER_A_JSON}}      joueurs normalises du Roster A
 *   {{ROSTER_B_JSON}}      joueurs normalises du Roster B
 *
 * 0 dependance externe. Compatible Node.js CommonJS, navigateur
 * (window.RLBuildDuelPrompt) et n8n Code Node (coller hybrid_scoring.js
 * juste au-dessus dans le meme noeud).
 */

(function (root, factory) {
  const isCommonJs = typeof module === 'object' && module.exports && typeof require === 'function';
  if (isCommonJs) {
    module.exports = factory(require('./hybrid_scoring'));
  } else {
    root.RLBuildDuelPrompt = factory(root.RLHybridScoring);
  }
})(typeof self !== 'undefined' ? self : this, function (RLHybridScoring) {
  'use strict';

  const PLACEHOLDER_KEYS = Object.freeze(['BESOIN_STAFF', 'HYBRID_PRE_SCORES', 'ROSTER_A_JSON', 'ROSTER_B_JSON']);
  const PLACEHOLDER_RE = /\{\{\s*([A-Z0-9_]+)\s*\}\}/g;

  /**
   * Recupere l'API de scoring : module CommonJS, global navigateur, ou fonctions
   * de hybrid_scoring.js collees dans le meme noeud de code n8n.
   */
  function resolveScoringApi(api) {
    if (api && typeof api.compareRosters === 'function') {
      return api;
    }
    if (typeof normalizePlayer === 'function' && typeof compareRosters === 'function') {
      return { normalizePlayer, compareRosters };
    }
    throw new Error('hybrid_scoring.js doit etre charge avant build_duel_prompt.js');
  }

  const scoringApi = resolveScoringApi(RLHybridScoring);
  // Noms distincts de ceux de hybrid_scoring.js : resolveScoringApi doit pouvoir
  // tester les fonctions globales (repli n8n) sans tomber dans la TDZ de ces const.
  const normalizePlayerApi = scoringApi.normalizePlayer;
  const compareRostersApi = scoringApi.compareRosters;

  /**
   * Formate un joueur pour le prompt : valeurs normalisees et bornees,
   * sans id ni avertissements de parsing.
   */
  function playerForPrompt(rawPlayer, fallbackPseudo) {
    const p = normalizePlayerApi(rawPlayer, fallbackPseudo);
    return {
      pseudo: p.pseudo,
      role: p.role,
      mmr: p.mmr,
      comportement: {
        sang_froid: p.comportement.sang_froid,
        communication: p.comportement.communication,
        agressivite: p.comportement.agressivite,
        notes: p.comportement.notes,
      },
      stats_trn: { ...p.stats_trn },
      metrics_3v3: { ...p.metrics_3v3 },
    };
  }

  /**
   * Pre-scores deterministes donnes a Ollama ({{HYBRID_PRE_SCORES}}).
   * Les joueurs sont deja fournis par {{ROSTER_A_JSON}} / {{ROSTER_B_JSON}} :
   * on ne garde que les indicateurs pour alleger le prompt.
   */
  function buildPreScores(rosterA, rosterB) {
    const cmp = compareRostersApi(rosterA, rosterB);
    const compact = (evalRoster) => {
      const indicators = { ...evalRoster };
      delete indicators.players;
      return indicators;
    };

    return {
      roster_a: compact(cmp.roster_a),
      roster_b: compact(cmp.roster_b),
      winner: cmp.winner,
      win_prob_a: cmp.win_prob_a,
      score_diff: cmp.score_diff,
    };
  }

  /**
   * Remplace les placeholders {{CLE}} du template. Jette une erreur explicite si un
   * placeholder reste sans valeur (n8n prefere un echec net a un prompt troue).
   */
  function fillTemplate(template, values) {
    const missing = new Set();
    // Replacement par fonction : le contenu insere n'est jamais re-scanne, donc un
    // `{{...}}` present dans une fiche joueur ne peut pas etre substitue a son tour.
    const filled = String(template).replace(PLACEHOLDER_RE, (match, key) => {
      if (Object.prototype.hasOwnProperty.call(values, key)) {
        return String(values[key]);
      }
      missing.add(key);
      return match;
    });

    if (missing.size > 0) {
      throw new Error(`Placeholders sans valeur dans le template utilisateur : ${[...missing].join(', ')}`);
    }
    return filled;
  }

  /**
   * Construit les messages /api/chat d'un duel.
   * Retourne { messages, preScores, playersA, playersB }.
   */
  function buildDuelMessages({ systemPrompt, userTemplate, besoinStaff = '', rosterA = [], rosterB = [] }) {
    if (typeof systemPrompt !== 'string' || !systemPrompt.trim()) {
      throw new Error('Prompt systeme vide : prompts/system_coach_rlcs.txt attendu.');
    }
    if (typeof userTemplate !== 'string' || !userTemplate.trim()) {
      throw new Error('Template utilisateur vide : prompts/user_duel_ab.txt attendu.');
    }
    for (const key of ['ROSTER_A_JSON', 'ROSTER_B_JSON']) {
      if (!new RegExp(`\\{\\{\\s*${key}\\s*\\}\\}`).test(userTemplate)) {
        throw new Error(`Placeholder {{${key}}} introuvable dans le template utilisateur.`);
      }
    }
    if (!Array.isArray(rosterA) || rosterA.length === 0) {
      throw new Error('Roster A vide : impossible de construire le duel.');
    }
    if (!Array.isArray(rosterB) || rosterB.length === 0) {
      throw new Error('Roster B vide : impossible de construire le duel.');
    }

    const playersA = rosterA.slice(0, 3).map((p, idx) => playerForPrompt(p, `Joueur_A_${idx + 1}`));
    const playersB = rosterB.slice(0, 3).map((p, idx) => playerForPrompt(p, `Joueur_B_${idx + 1}`));
    const preScores = buildPreScores(playersA, playersB);

    const userContent = fillTemplate(userTemplate, {
      BESOIN_STAFF: String(besoinStaff).trim(),
      HYBRID_PRE_SCORES: JSON.stringify(preScores, null, 2),
      ROSTER_A_JSON: JSON.stringify(playersA, null, 2),
      ROSTER_B_JSON: JSON.stringify(playersB, null, 2),
    });

    return {
      messages: [
        { role: 'system', content: systemPrompt.trim() },
        { role: 'user', content: userContent },
      ],
      preScores,
      playersA,
      playersB,
    };
  }

  /**
   * Corps de la requete /api/chat conforme au reglage valide du projet
   * (temperature 0.1, format "json", reponse non streamee).
   *
   * Reglages de contexte calibres en conditions reelles (Ollama 0.40.21, qwen2.5 7B) :
   * le prompt v3 complet fait ~5422 tokens et Ollama tronque l'entree a
   * num_ctx/2 + 2 tokens (WARN "truncating input prompt", limite 2050 par defaut),
   * ce qui ejecte le prompt systeme et le few-shot et fait imiter au modele
   * le bloc des pre-scores. num_ctx 12288 porte la limite a 6146 tokens ;
   * num_predict 1024 borne la generation et reserve la place du verdict.
   */
  function buildChatPayload(model, messages, options = {}) {
    return {
      model,
      messages,
      stream: false,
      format: 'json',
      options: {
        temperature: 0.1,
        num_ctx: 12288,
        num_predict: 1024,
        ...options,
      },
    };
  }

  /**
   * Charge les fichiers de prompt (Node.js uniquement : dans n8n les textes
   * sont passes en dur au workflow). Renvoie null si `require` est indisponible.
   */
  function loadPromptBundle(rootDir) {
    if (typeof require !== 'function') {
      return null;
    }
    const fs = require('fs');
    const path = require('path');
    const read = (relPath) => fs.readFileSync(path.join(rootDir, relPath), 'utf8');

    return {
      systemPrompt: read('prompts/system_coach_rlcs.txt'),
      userTemplate: read('prompts/user_duel_ab.txt'),
      besoinStaff: read('data/besoin_staff.txt'),
    };
  }

  return {
    PLACEHOLDER_KEYS,
    playerForPrompt,
    buildPreScores,
    fillTemplate,
    buildDuelMessages,
    buildChatPayload,
    loadPromptBundle,
  };
});
