/**
 * scripts_j2/hybrid_scoring.js — Ticket [Q3-02]
 * Parsing robuste (fiches .txt, JSON, CV libre prof) + Scoring deterministe 3v3
 * + Extraction JSON tolerante aux parasites Ollama + Fallback hors-ligne.
 *
 * Compatible n8n Code Node & Node.js CommonJS (0 dependance externe).
 */

'use strict';

const ROLES = Object.freeze({
  STRIKER: '1st Man Striker',
  PLAYMAKER: '2nd Man Playmaker',
  ANCHOR: '3rd Man Anchor',
});

const SAFE_DEFAULTS = Object.freeze({
  pseudo: 'Joueur Inconnu',
  role: ROLES.PLAYMAKER,
  mmr: 2150,
  comportement: {
    sang_froid: 7.0,
    communication: 7.0,
    agressivite: 7.0,
    notes: 'Profil normalise par defaut (donnees partielles).',
  },
  stats_trn: {
    wins: 1500,
    goals: 3200,
    shots: 9200,
    goal_ratio: 34.8,
    assists: 2100,
    saves: 3800,
    mvps: 750,
    trn_score: 1850000,
  },
  metrics_3v3: {
    gpg: 0.78,
    apg: 0.65,
    spg: 1.65,
    shooting_pct: 34.8,
    boost_per_min: 390,
    demos_per_game: 1.2,
    clears_per_game: 3.8,
    pass_accuracy: 80.0,
  },
});

/**
 * Nettoie un nombre : rejette NaN, Infinity, valeurs negatives, et borne au max.
 */
function sanitizeNumber(val, fallback, opts = {}) {
  const { min = 0, max = Number.MAX_SAFE_INTEGER, allowZero = false, warnings = null, field = '' } = opts;
  if (val === null || val === undefined || val === '') {
    if (warnings && field) warnings.push(`${field}: absent -> defaut ${fallback}`);
    return fallback;
  }
  const cleaned = typeof val === 'string'
    ? parseFloat(val.replace(/\s+/g, '').replace(',', '.').replace(/[^0-9.\-]/g, ''))
    : Number(val);

  if (!Number.isFinite(cleaned)) {
    if (warnings && field) warnings.push(`${field}: non numerique (${val}) -> defaut ${fallback}`);
    return fallback;
  }
  if (cleaned < 0 || (!allowZero && cleaned === 0 && min > 0)) {
    if (warnings && field) warnings.push(`${field}: valeur negative/invalide (${cleaned}) -> defaut ${fallback}`);
    return fallback;
  }
  if (cleaned < min) {
    if (warnings && field) warnings.push(`${field}: sous le minimum (${cleaned} < ${min}) -> defaut ${fallback}`);
    return fallback;
  }
  if (cleaned > max) {
    if (warnings && field) warnings.push(`${field}: hors plafond (${cleaned} > ${max}) -> borne a ${max}`);
    return max;
  }
  return Math.round(cleaned * 100) / 100;
}

/**
 * Normalise un libelle de role vers les 3 roles RLCS officiels.
 */
function normalizeRole(rawRole, metrics = {}, textContext = '', warnings = []) {
  const combined = `${rawRole || ''} ${textContext || ''}`.toLowerCase();

  if (/1st\s*man|striker|buteur|attaquant|finisseur|premier\s*rideau/.test(combined)) {
    return ROLES.STRIKER;
  }
  if (/3rd\s*man|anchor|gardien|defenseur|défenseur|libero|dernier\s*rempart/.test(combined)) {
    return ROLES.ANCHOR;
  }
  if (/2nd\s*man|playmaker|passeur|milieu|soutien|relais|creatif|créatif/.test(combined)) {
    return ROLES.PLAYMAKER;
  }

  // Inference deterministe par les metriques si le texte ne nomme pas de role
  const spg = Number(metrics.spg) || 0;
  const apg = Number(metrics.apg) || 0;
  const gpg = Number(metrics.gpg) || 0;

  if (spg >= 2.05) {
    warnings.push('role: absent -> infere 3rd Man Anchor via SPG');
    return ROLES.ANCHOR;
  }
  if (gpg >= 1.0 && gpg >= apg + 0.3) {
    warnings.push('role: absent -> infere 1st Man Striker via GPG');
    return ROLES.STRIKER;
  }
  warnings.push('role: absent -> defaut 2nd Man Playmaker');
  return ROLES.PLAYMAKER;
}

/**
 * Extrait un nombre via regex dans du texte libre (ex: CV prof ou fiche .txt).
 */
function matchMetric(text, patterns) {
  for (const regex of patterns) {
    const m = text.match(regex);
    if (m && m[1] !== undefined) {
      return m[1];
    }
  }
  return undefined;
}

/**
 * Parse une fiche .txt structuree OU un CV en texte libre OU un objet JSON partiel.
 * Ne jette jamais d'exception (0 crash).
 */
function parsePlayerProfile(rawInput, fallbackPseudo = SAFE_DEFAULTS.pseudo) {
  const warnings = [];

  if (rawInput === null || rawInput === undefined) {
    warnings.push('entree vide/nulle -> profil par defaut');
    return buildNormalizedObject({ pseudo: fallbackPseudo }, warnings, '');
  }

  // Cas 1 : deja un objet JSON
  if (typeof rawInput === 'object' && !Array.isArray(rawInput)) {
    return buildNormalizedObject(rawInput, warnings, JSON.stringify(rawInput));
  }

  const text = String(rawInput).trim();
  if (!text) {
    warnings.push('fichier texte vide -> profil par defaut');
    return buildNormalizedObject({ pseudo: fallbackPseudo }, warnings, '');
  }

  // Cas 2 : chaine JSON
  if (text.startsWith('{') && text.endsWith('}')) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') {
        return buildNormalizedObject(parsed, warnings, text);
      }
    } catch (_) {
      warnings.push('chaine JSON invalide -> tentative de parsing texte');
    }
  }

  // Cas 3 : Fiche .txt ou CV en texte libre
  const pseudoMatch =
    matchMetric(text, [
      /(?:pseudo|nom|joueur|candidat|tag)\s*[:=\-]\s*([^\r\n,;]+)/i,
      /FICHE JOUEUR[^\n—-]*[—-]\s*([^\r\n]+)/i,
      /(?:je m'appelle|je suis|profil de)\s+([A-Za-z0-9_\-]+(?:\s+[A-Za-z0-9_\-]+)?)(?=\s+(?:et|pour|qui|avec|sur|en|dans)\b|[.,;!\r\n]|$)/i,
    ]);

  let pseudo = pseudoMatch ? pseudoMatch.trim() : '';
  if (!pseudo) {
    const firstLine = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length >= 2 && l.length <= 40);
    if (firstLine && !/[:=]/.test(firstLine) && !firstLine.startsWith('[')) {
      pseudo = firstLine.replace(/[^A-Za-z0-9_\- ]/g, '').trim();
    }
  }
  if (!pseudo) {
    pseudo = fallbackPseudo;
    warnings.push(`pseudo: absent -> defaut "${fallbackPseudo}"`);
  }

  const roleMatch = matchMetric(text, [
    /(?:role\s*3v3|role|poste)\s*[:=\-]\s*([^\r\n]+)/i,
  ]);

  // Extraction MMR (y compris mentions approximatives de rangs dans un CV libre)
  let mmrRaw = matchMetric(text, [
    /mmr\s*(?:actuel|estime|env\.?|environ|~|:|=)?\s*[:=~]?\s*(-?\d{3,4})/i,
    /(-?\d{3,4})\s*(?:de\s*)?mmr/i,
  ]);
  if (mmrRaw === undefined) {
    if (/supersonic\s*legend|\bssl\b/i.test(text)) {
      mmrRaw = 2150;
      warnings.push('mmr: estime depuis rang SSL -> 2150');
    } else if (/grand\s*champion\s*3|\bgc3\b/i.test(text)) {
      mmrRaw = 1780;
      warnings.push('mmr: estime depuis rang GC3 -> 1780');
    } else if (/grand\s*champion|\bgc\b/i.test(text)) {
      mmrRaw = 1600;
      warnings.push('mmr: estime depuis rang GC -> 1600');
    }
  }

  const extracted = {
    pseudo,
    role: roleMatch,
    mmr: mmrRaw,
    comportement: {
      sang_froid: matchMetric(text, [/sang[\s\-]*froid\s*[:=\-]\s*(-?\d+(?:[.,]\d+)?)/i]),
      communication: matchMetric(text, [/communication\s*[:=\-]\s*(-?\d+(?:[.,]\d+)?)/i]),
      agressivite: matchMetric(text, [/agressivit[eé]\s*[:=\-]\s*(-?\d+(?:[.,]\d+)?)/i]),
      notes: matchMetric(text, [/notes?\s*[:=\-]\s*([^\r\n]+)/i]) || text.slice(0, 180).replace(/\s+/g, ' '),
    },
    stats_trn: {
      wins: matchMetric(text, [/(?:wins|victoires)\s*[:=\-]\s*(-?\d+)/i]),
      goals: matchMetric(text, [/(?:goals|buts\s*totaux)\s*[:=\-]\s*(-?\d+)/i]),
      shots: matchMetric(text, [/(?:shots|tirs\s*totaux)\s*[:=\-]\s*(-?\d+)/i]),
      goal_ratio: matchMetric(text, [/(?:goal[\s_]*ratio|ratio\s*buts)\s*[:=\-]\s*(-?\d+(?:[.,]\d+)?)/i]),
      assists: matchMetric(text, [/(?:assists|passes\s*decisives)\s*[:=\-]\s*(-?\d+)/i]),
      saves: matchMetric(text, [/(?:saves|arrets\s*totaux)\s*[:=\-]\s*(-?\d+)/i]),
      mvps: matchMetric(text, [/mvps?\s*[:=\-]\s*(-?\d+)/i]),
      trn_score: matchMetric(text, [/trn[\s_]*score\s*[:=\-]\s*(-?\d+)/i]),
    },
    metrics_3v3: {
      gpg: matchMetric(text, [
        /(?:gpg|buts\s*(?:par|\/)\s*match)\s*[:=\-]?\s*(-?\d+(?:[.,]\d+)?)/i,
        /(-?\d+(?:[.,]\d+)?)\s*buts?\s*(?:par|\/)\s*match/i,
      ]),
      apg: matchMetric(text, [
        /(?:apg|passes\s*(?:par|\/)\s*match)\s*[:=\-]?\s*(-?\d+(?:[.,]\d+)?)/i,
        /(-?\d+(?:[.,]\d+)?)\s*passes?\s*(?:par|\/)\s*match/i,
      ]),
      spg: matchMetric(text, [
        /(?:spg|arr[eê]ts\s*(?:par|\/)\s*match)\s*[:=\-]?\s*(-?\d+(?:[.,]\d+)?)/i,
        /(-?\d+(?:[.,]\d+)?)\s*arr[eê]ts?\s*(?:par|\/)\s*match/i,
      ]),
      shooting_pct: matchMetric(text, [
        /(?:shooting\s*%?|pr[eé]cision\s*tir)\s*[:=\-]?\s*(-?\d+(?:[.,]\d+)?)/i,
      ]),
      boost_per_min: matchMetric(text, [
        /(?:boost\s*\/?\s*min|boost_per_min)\s*[:=\-]?\s*(-?\d+(?:[.,]\d+)?)/i,
        /(-?\d+(?:[.,]\d+)?)\s*boost\s*(?:par|\/)\s*min/i,
      ]),
      demos_per_game: matchMetric(text, [
        /(?:demos?\s*\/?\s*(?:match|game)|demos_per_game)\s*[:=\-]?\s*(-?\d+(?:[.,]\d+)?)/i,
        /(-?\d+(?:[.,]\d+)?)\s*d[eé]mos?\s*(?:par|\/)\s*match/i,
      ]),
      clears_per_game: matchMetric(text, [
        /(?:clears?\s*\/?\s*(?:match|game)|d[eé]gagements?)\s*[:=\-]?\s*(-?\d+(?:[.,]\d+)?)/i,
      ]),
      pass_accuracy: matchMetric(text, [
        /(?:pass[\s_]*accuracy|pr[eé]cision\s*(?:de\s*)?passe)\s*[:=\-]?\s*(-?\d+(?:[.,]\d+)?)/i,
      ]),
    },
  };

  return buildNormalizedObject(extracted, warnings, text);
}

/**
 * Construit un objet joueur normalise et borne toutes les valeurs numeriques.
 */
function buildNormalizedObject(raw, warnings, textContext) {
  const srcTrn = raw.stats_trn || raw;
  const srcM3 = raw.metrics_3v3 || raw;
  const srcComp = (raw.comportement && typeof raw.comportement === 'object') ? raw.comportement : {};

  const pseudo = (typeof raw.pseudo === 'string' && raw.pseudo.trim())
    ? raw.pseudo.trim()
    : SAFE_DEFAULTS.pseudo;

  const metrics_3v3 = {
    gpg: sanitizeNumber(srcM3.gpg, SAFE_DEFAULTS.metrics_3v3.gpg, { min: 0.05, max: 5, warnings, field: 'gpg' }),
    apg: sanitizeNumber(srcM3.apg, SAFE_DEFAULTS.metrics_3v3.apg, { min: 0.05, max: 5, warnings, field: 'apg' }),
    spg: sanitizeNumber(srcM3.spg, SAFE_DEFAULTS.metrics_3v3.spg, { min: 0.1, max: 8, warnings, field: 'spg' }),
    shooting_pct: sanitizeNumber(srcM3.shooting_pct, SAFE_DEFAULTS.metrics_3v3.shooting_pct, { min: 1, max: 100, warnings, field: 'shooting_pct' }),
    boost_per_min: sanitizeNumber(srcM3.boost_per_min, SAFE_DEFAULTS.metrics_3v3.boost_per_min, { min: 150, max: 650, warnings, field: 'boost_per_min' }),
    demos_per_game: sanitizeNumber(srcM3.demos_per_game, SAFE_DEFAULTS.metrics_3v3.demos_per_game, { min: 0, max: 12, allowZero: true, warnings, field: 'demos_per_game' }),
    clears_per_game: sanitizeNumber(srcM3.clears_per_game, SAFE_DEFAULTS.metrics_3v3.clears_per_game, { min: 0.2, max: 15, warnings, field: 'clears_per_game' }),
    pass_accuracy: sanitizeNumber(srcM3.pass_accuracy, SAFE_DEFAULTS.metrics_3v3.pass_accuracy, { min: 10, max: 100, warnings, field: 'pass_accuracy' }),
  };

  const stats_trn = {
    wins: Math.round(sanitizeNumber(srcTrn.wins, SAFE_DEFAULTS.stats_trn.wins, { min: 1, max: 50000, warnings, field: 'wins' })),
    goals: Math.round(sanitizeNumber(srcTrn.goals, SAFE_DEFAULTS.stats_trn.goals, { min: 1, max: 200000, warnings, field: 'goals' })),
    shots: Math.round(sanitizeNumber(srcTrn.shots, SAFE_DEFAULTS.stats_trn.shots, { min: 1, max: 500000, warnings, field: 'shots' })),
    goal_ratio: sanitizeNumber(srcTrn.goal_ratio, SAFE_DEFAULTS.stats_trn.goal_ratio, { min: 1, max: 100, warnings, field: 'goal_ratio' }),
    assists: Math.round(sanitizeNumber(srcTrn.assists, SAFE_DEFAULTS.stats_trn.assists, { min: 0, max: 200000, allowZero: true, warnings, field: 'assists' })),
    saves: Math.round(sanitizeNumber(srcTrn.saves, SAFE_DEFAULTS.stats_trn.saves, { min: 0, max: 200000, allowZero: true, warnings, field: 'saves' })),
    mvps: Math.round(sanitizeNumber(srcTrn.mvps, SAFE_DEFAULTS.stats_trn.mvps, { min: 0, max: 100000, allowZero: true, warnings, field: 'mvps' })),
    trn_score: Math.round(sanitizeNumber(srcTrn.trn_score, SAFE_DEFAULTS.stats_trn.trn_score, { min: 1000, max: 50000000, warnings, field: 'trn_score' })),
  };

  const comportement = {
    sang_froid: sanitizeNumber(srcComp.sang_froid, SAFE_DEFAULTS.comportement.sang_froid, { min: 1, max: 10, warnings, field: 'sang_froid' }),
    communication: sanitizeNumber(srcComp.communication, SAFE_DEFAULTS.comportement.communication, { min: 1, max: 10, warnings, field: 'communication' }),
    agressivite: sanitizeNumber(srcComp.agressivite, SAFE_DEFAULTS.comportement.agressivite, { min: 1, max: 10, warnings, field: 'agressivite' }),
    notes: typeof raw.comportement === 'string'
      ? raw.comportement
      : (srcComp.notes || SAFE_DEFAULTS.comportement.notes),
  };

  const mmr = Math.round(sanitizeNumber(raw.mmr, SAFE_DEFAULTS.mmr, { min: 600, max: 2650, warnings, field: 'mmr' }));
  const role = normalizeRole(raw.role, metrics_3v3, textContext, warnings);

  return {
    id: raw.id || `custom_${pseudo.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`,
    pseudo,
    role,
    mmr,
    comportement,
    stats_trn,
    metrics_3v3,
    _parsing_warnings: warnings,
  };
}

/**
 * Alias explicite pour l'API publique.
 */
function normalizePlayer(input, fallbackName) {
  return parsePlayerProfile(input, fallbackName);
}

/**
 * Calcule un score deterministe de synergie 3v3 sur 100 points.
 */
function scoreRoster(rawPlayers) {
  const list = Array.isArray(rawPlayers) ? rawPlayers : [];
  const players = list.slice(0, 3).map((p, idx) => normalizePlayer(p, `Joueur_${idx + 1}`));
  const flags = [];

  if (players.length === 0) {
    return {
      score: 0,
      players: [],
      roles_fit: [],
      flags: ['Roster vide'],
      breakdown: { roles: 0, mmr: 0, boost_metrics: 0, mental: 0 },
    };
  }

  // 1. Complementarite des roles (40 pts max) + detection doublons / triplons
  const roleCounts = {
    [ROLES.STRIKER]: 0,
    [ROLES.PLAYMAKER]: 0,
    [ROLES.ANCHOR]: 0,
  };
  const pseudoCounts = {};
  const rolesFit = [];

  for (const p of players) {
    roleCounts[p.role] = (roleCounts[p.role] || 0) + 1;
    const key = p.pseudo.toLowerCase();
    pseudoCounts[key] = (pseudoCounts[key] || 0) + 1;
    rolesFit.push(roleCounts[p.role] > 1 ? `${p.role} (Doublon)` : p.role);
  }

  let roleScore = 40;
  const duplicates = Object.values(roleCounts).reduce((acc, c) => acc + Math.max(0, c - 1), 0);
  if (duplicates > 0) {
    roleScore -= duplicates * 15;
    flags.push(`Doublon(s) de role detecte(s) : -${duplicates * 15} pts`);
  }
  if (roleCounts[ROLES.ANCHOR] === 0) {
    roleScore -= 14;
    flags.push('Absence critique de 3rd Man Anchor : -14 pts');
  }
  if (roleCounts[ROLES.STRIKER] === 0) {
    roleScore -= 8;
    flags.push('Absence de 1st Man Striker : -8 pts');
  }

  const maxSamePseudo = Math.max(...Object.values(pseudoCounts));
  if (maxSamePseudo >= 2) {
    const penalty = maxSamePseudo >= 3 ? 25 : 15;
    roleScore -= penalty;
    flags.push(`Joueur duplique x${maxSamePseudo} dans le meme roster : -${penalty} pts`);
  }
  if (players.length < 3) {
    roleScore -= (3 - players.length) * 12;
    flags.push(`Roster incomplet (${players.length}/3 joueurs)`);
  }
  roleScore = Math.max(0, roleScore);

  // 2. Cohesion & Niveau MMR (25 pts max)
  const mmrs = players.map((p) => p.mmr);
  const avgMmr = mmrs.reduce((a, b) => a + b, 0) / mmrs.length;
  const mmrSpread = Math.max(...mmrs) - Math.min(...mmrs);

  const mmrLevelScore = Math.max(0, Math.min(15, ((avgMmr - 2000) / 450) * 15));
  let mmrCohesionScore = 10;
  if (mmrSpread > 120) {
    mmrCohesionScore = Math.max(0, 10 - ((mmrSpread - 120) / 30));
  }
  if (mmrSpread > 180) {
    flags.push(`Ecart MMR important (${mmrSpread} pts)`);
  }
  const mmrScore = Math.round((mmrLevelScore + mmrCohesionScore) * 10) / 10;

  // 3. Economie du Boost & Impact 3v3 (20 pts max)
  const boosts = players.map((p) => p.metrics_3v3.boost_per_min);
  const avgBoost = boosts.reduce((a, b) => a + b, 0) / boosts.length;
  const highConsumers = boosts.filter((b) => b > 420).length;
  const hasEconomicalAnchor = players.some((p) => p.role === ROLES.ANCHOR && p.metrics_3v3.boost_per_min <= 385);

  let boostScore = 12;
  if (avgBoost > 415) boostScore -= Math.min(6, (avgBoost - 415) * 0.18);
  if (highConsumers >= 2 && !hasEconomicalAnchor) {
    boostScore -= 5;
    flags.push('Risque de boost starvation (2+ gros consommateurs sans Anchor econome)');
  }

  const avgPass = players.reduce((a, p) => a + p.metrics_3v3.pass_accuracy, 0) / players.length;
  const avgClears = players.reduce((a, p) => a + p.metrics_3v3.clears_per_game, 0) / players.length;
  const avgDemos = players.reduce((a, p) => a + p.metrics_3v3.demos_per_game, 0) / players.length;
  const tacticalBonus = Math.min(8, ((avgPass - 70) * 0.22) + (avgClears * 0.6) + (avgDemos * 0.7));
  const boostMetricsScore = Math.max(0, Math.min(20, Math.round((boostScore + tacticalBonus) * 10) / 10));

  // 4. Comportement & Mental (15 pts max)
  const avgCalm = players.reduce((a, p) => a + p.comportement.sang_froid, 0) / players.length;
  const avgComm = players.reduce((a, p) => a + p.comportement.communication, 0) / players.length;
  const mentalScore = Math.max(0, Math.min(15, Math.round((((avgCalm + avgComm) / 20) * 15) * 10) / 10));

  const total = Math.max(0, Math.min(100, Math.round(roleScore + mmrScore + boostMetricsScore + mentalScore)));

  return {
    score: total,
    avg_mmr: Math.round(avgMmr),
    mmr_spread: mmrSpread,
    avg_boost_per_min: Math.round(avgBoost),
    players,
    roles_fit: rolesFit,
    flags,
    breakdown: {
      roles: Math.round(roleScore),
      mmr: Math.round(mmrScore),
      boost_metrics: Math.round(boostMetricsScore),
      mental: Math.round(mentalScore),
    },
  };
}

/**
 * Compare deux rosters de facon deterministe avant ou en appui d'Ollama.
 */
function compareRosters(rosterAInput, rosterBInput) {
  const evalA = scoreRoster(rosterAInput);
  const evalB = scoreRoster(rosterBInput);
  const diff = evalA.score - evalB.score;
  const winner = diff >= 0 ? 'A' : 'B';
  // Fonction logistique douce pour estimer la probabilite de victoire
  const winProbA = Math.max(5, Math.min(95, Math.round(100 / (1 + Math.exp(-diff * 0.08)))));

  return {
    roster_a: evalA,
    roster_b: evalB,
    winner,
    win_prob_a: winProbA,
    score_diff: diff,
  };
}

/**
 * Extrait un JSON propre meme si Ollama ajoute des balises Markdown ou du texte parasite.
 * Retourne null si aucun JSON valide n'est recuperable (0 crash).
 */
function extractJsonSafe(rawText) {
  if (!rawText) return null;
  if (typeof rawText === 'object') return rawText;

  const str = String(rawText).trim();
  if (!str) return null;

  // 1. Tentative directe
  try {
    return JSON.parse(str);
  } catch (_) {
    // continue
  }

  // 2. Retrait des blocs ```json ... ```
  const fenceMatch = str.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    try {
      return JSON.parse(fenceMatch[1].trim());
    } catch (_) {
      // continue
    }
  }

  // 3. Extraction entre la premiere accolade ouvrante et la derniere fermante
  const firstBrace = str.indexOf('{');
  const lastBrace = str.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const candidate = str.slice(firstBrace, lastBrace + 1);
    try {
      return JSON.parse(candidate);
    } catch (_) {
      return null;
    }
  }

  return null;
}

/**
 * Fusionne le scoring deterministe et la reponse Ollama, ou produit un fallback propre si Ollama est HS.
 */
function mergeWithOllama(rosterAInput, rosterBInput, ollamaRawResponse, options = {}) {
  const comparison = compareRosters(rosterAInput, rosterBInput);
  const parsedOllama = extractJsonSafe(ollamaRawResponse);
  const isOffline = !parsedOllama || options.forceOffline === true;

  const pA = comparison.roster_a.players;
  const pB = comparison.roster_b.players;
  const keyPlayerA = pA[1] || pA[0] || normalizePlayer(null, 'Candidat A');
  const keyPlayerB = pB[1] || pB[0] || normalizePlayer(null, 'Candidat B');

  if (isOffline) {
    const winner = comparison.winner;
    const winRoster = winner === 'A' ? comparison.roster_a : comparison.roster_b;
    const loseRoster = winner === 'A' ? comparison.roster_b : comparison.roster_a;
    const retained = winner === 'A' ? keyPlayerA : keyPlayerB;
    const rejected = winner === 'A' ? keyPlayerB : keyPlayerA;

    return {
      source: 'deterministic_fallback',
      ollama_status: 'offline_fallback',
      alert_banner: 'Mode degrade actif : serveur Ollama local injoignable ou reponse invalide. Arbitrage calcule via le moteur deterministe J2.',
      synergy_score_a: comparison.roster_a.score,
      synergy_score_b: comparison.roster_b.score,
      winner,
      win_prob_a: comparison.win_prob_a,
      tactical_gap: winRoster.flags.length === 0
        ? `Le Roster ${winner} presente une structure 3v3 equilibree (${winRoster.avg_mmr} MMR moyen, ${winRoster.avg_boost_per_min} boost/min) face a un Roster adverse penalise (${loseRoster.flags.join(' ; ') || 'ecart de synergie'}).`
        : `Arbitrage deterministe favorable au Roster ${winner} (${winRoster.score}/100 vs ${loseRoster.score}/100). Alertes relevees : ${loseRoster.flags.join(' ; ') || 'rendement inferieur'}.`,
      roles_fit: {
        roster_a: comparison.roster_a.roles_fit,
        roster_b: comparison.roster_b.roles_fit,
      },
      win_conditions: [
        `Rotations 3v3 : exploiter l'equilibre de roles du Roster ${winner} (${winRoster.roles_fit.join(' / ')}).`,
        `Gestion du boost : maintenir une moyenne maitrisee autour de ${winRoster.avg_boost_per_min} boost/min pour eviter le boost starvation.`,
        `Couverture defensive : s'appuyer sur les degagements et arrets du 3rd Man pour verrouiller les contre-attaques adverses.`,
      ],
      verdict_summary: `[Mode Hors-Ligne] Roster ${winner} retenu (${comparison.roster_a.score} vs ${comparison.roster_b.score}) par le scoring hybride deterministe.`,
      recrutement: {
        proposition_contrat: `Proposition de contrat 3v3 pour ${retained.pseudo} au poste de ${retained.role} (${retained.mmr} MMR, ${retained.metrics_3v3.gpg} GPG, ${retained.metrics_3v3.apg} APG, ${retained.metrics_3v3.spg} SPG).`,
        questions_entretien: [
          `Comment geres-tu la gestion du boost a ${retained.metrics_3v3.boost_per_min} boost/min lors des phases de pressing prolonge ?`,
          `Avec ${retained.metrics_3v3.pass_accuracy}% de precision de passe, comment adaptes-tu tes relances sous pression en 3v3 ?`,
          `Quel est ton protocole de communication en cas de double commit devant le filet ?`,
        ],
        message_refus: `Merci pour ta candidature ${rejected.pseudo} (${rejected.mmr} MMR, ${rejected.role}). Le scoring technique montre un meilleur ajustement collectif avec ${retained.pseudo} sur l'equilibre des roles et la gestion du boost (${retained.metrics_3v3.boost_per_min} vs ${rejected.metrics_3v3.boost_per_min} boost/min).`,
      },
      hybrid_details: comparison,
    };
  }

  // Fusion ponderee : 35% deterministe J2 + 65% Ollama (evite les ecarts aberrants)
  const ollamaScoreA = sanitizeNumber(parsedOllama.synergy_score_a, comparison.roster_a.score, { min: 0, max: 100 });
  const ollamaScoreB = sanitizeNumber(parsedOllama.synergy_score_b, comparison.roster_b.score, { min: 0, max: 100 });
  const blendedA = Math.round(comparison.roster_a.score * 0.35 + ollamaScoreA * 0.65);
  const blendedB = Math.round(comparison.roster_b.score * 0.35 + ollamaScoreB * 0.65);
  const finalWinner = (parsedOllama.winner === 'A' || parsedOllama.winner === 'B')
    ? (Math.abs(blendedA - blendedB) >= 5 ? (blendedA >= blendedB ? 'A' : 'B') : parsedOllama.winner)
    : (blendedA >= blendedB ? 'A' : 'B');

  return {
    source: 'hybrid_ollama',
    ollama_status: 'online',
    alert_banner: null,
    synergy_score_a: blendedA,
    synergy_score_b: blendedB,
    winner: finalWinner,
    win_prob_a: Math.round(sanitizeNumber(parsedOllama.win_prob_a, comparison.win_prob_a, { min: 1, max: 99 })),
    tactical_gap: parsedOllama.tactical_gap || 'Analyse tactique generee par Ollama.',
    roles_fit: parsedOllama.roles_fit || {
      roster_a: comparison.roster_a.roles_fit,
      roster_b: comparison.roster_b.roles_fit,
    },
    win_conditions: Array.isArray(parsedOllama.win_conditions) && parsedOllama.win_conditions.length === 3
      ? parsedOllama.win_conditions
      : [
          'Maintenir une rotation en triangle stricte.',
          'Optimiser la gestion des pads de 12 boost en transition.',
          'Verrouiller le backboard sur les contres rapides.',
        ],
    verdict_summary: parsedOllama.verdict_summary || `Victoire du Roster ${finalWinner} (${blendedA} vs ${blendedB}).`,
    recrutement: parsedOllama.recrutement || {
      proposition_contrat: `Proposition de contrat pour le joueur retenu du Roster ${finalWinner}.`,
      questions_entretien: [
        'Comment organises-tu la rotation arriere ?',
        'Quelle est ta gestion du boost en transition ?',
        'Comment communiques-tu en overtime ?',
      ],
      message_refus: 'Merci pour ta participation aux essais ; le profil concurrent repond mieux au besoin tactique actuel.',
    },
    hybrid_details: comparison,
  };
}

/**
 * Helper pret pour un noeud Code n8n :
 *   const items = $input.all();
 *   return runN8nNode(items);
 */
function runN8nNode(items) {
  const payload = (items && items[0] && items[0].json) ? items[0].json : {};
  const rosterA = payload.roster_a || [];
  const rosterB = payload.roster_b || [];
  const ollamaRaw = payload.ollama_response || payload.response || null;
  const result = mergeWithOllama(rosterA, rosterB, ollamaRaw, payload.options || {});
  return [{ json: result }];
}

const exportedApi = {
  ROLES,
  SAFE_DEFAULTS,
  sanitizeNumber,
  normalizeRole,
  parsePlayerProfile,
  normalizePlayer,
  scoreRoster,
  compareRosters,
  extractJsonSafe,
  mergeWithOllama,
  runN8nNode,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = exportedApi;
}
if (typeof window !== 'undefined') {
  window.RLHybridScoring = exportedApi;
}
