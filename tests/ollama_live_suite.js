/**
 * tests/ollama_live_suite.js
 * Test en conditions reelles des prompts v3 (prompts/system_coach_rlcs.txt +
 * prompts/user_duel_ab.txt) sur les 5 trios temoins (prompts/5_trios_temoins.json),
 * via un serveur Ollama local.
 *
 * Contrairement a tests/crash_tests_suite.js (hermetique, 0 reseau), cette suite
 * requiert Ollama et un modele installe : elle reste donc separee.
 *
 * Chaque passage d'un scenario est controle sur 6 axes :
 *   transport      reponse HTTP exploitable, generation non tronquee
 *   contrat        cles, types et longueurs exactes du JSON attendu
 *   coherence      vainqueur / probabilite / roles_fit vs donnees reelles
 *   hallucination  chiffres ancrees dans l'entree, joueurs hors duel, faits externes
 *   critere        criteres_validation du scenario (vainqueur, ecart, doublon, anchor...)
 *   fusion         mergeWithOllama() + injection dans ui/roster_report.html
 *
 * Usage :
 *   node tests/ollama_live_suite.js
 *   node tests/ollama_live_suite.js --model llama3.1 --repeat 2
 *   node tests/ollama_live_suite.js --only scenario_03_sans_anchor --no-save
 *   node tests/ollama_live_suite.js --base-url http://127.0.0.1:11434
 *
 * Codes de sortie : 0 = tout passe | 1 = au moins un echec |
 *                  2 = suite sautee (Ollama injoignable, modele absent, option inconnue).
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const { extractJsonSafe, mergeWithOllama, compareRosters } = require('../scripts_j2/hybrid_scoring');
const { buildDuelMessages, buildChatPayload, loadPromptBundle } = require('../scripts_j2/build_duel_prompt');
const { injectPayloadIntoHtml } = require('../scripts_j2/render_dashboard');

const ROOT = path.join(__dirname, '..');
const DEFAULTS = Object.freeze({
  model: 'qwen2.5',
  repeat: 1,
  only: [],
  timeoutSec: 900,
  baseUrl: 'http://localhost:11434',
  outDir: path.join(__dirname, 'results'),
});

const HELP = [
  'Test en conditions reelles des prompts v3 sur les 5 trios temoins (Ollama local).',
  '',
  'Options :',
  '  --model <nom>       modele Ollama (defaut : qwen2.5)',
  '  --repeat <n>        passages par scenario, pour la stabilite a temperature 0.1 (defaut : 1, max : 10)',
  '  --only <id,id,...>  restreint aux scenarios listes',
  '  --timeout <s>       delai maximal par appel en secondes (defaut : 900)',
  '  --base-url <url>    serveur Ollama (defaut : http://localhost:11434)',
  '  --out <dossier>     dossier du rapport JSON (defaut : tests/results)',
  '  --no-save           n ecrit aucun rapport',
].join('\n');

// ---------------------------------------------------------------------------
// Utilitaires texte / nombres
// ---------------------------------------------------------------------------

const NUMBER_RE = /\d+(?:[.,]\d+)?/g;

// Minuscules sans accents : les criteres portent sur le fond, pas sur l orthographe du modele.
function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function preview(text, max = 160) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}...` : flat;
}

function show(value) {
  const json = JSON.stringify(value);
  return json === undefined ? String(value) : json;
}

function contextAround(text, index, length, radius = 28) {
  return text.slice(Math.max(0, index - radius), index + length + radius).replace(/\s+/g, ' ');
}

function extractNumbers(text) {
  return [...String(text).matchAll(NUMBER_RE)].map((match) => {
    const separatorIndex = match[0].search(/[.,]/);
    return {
      token: match[0],
      value: parseFloat(match[0].replace(',', '.')),
      decimals: separatorIndex === -1 ? 0 : match[0].length - separatorIndex - 1,
      index: match.index,
    };
  });
}

// Un nombre cite correspond a une valeur d entree des qu il en est l arrondi
// (79 ou 80 pour une pass_accuracy de 79.5, 2.3 pour 2.34).
function isRoundedFrom(cited, source) {
  const tolerance = 0.5 * 10 ** -cited.decimals + 1e-9;
  return Math.abs(cited.value - source) <= tolerance;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

function collectNumericLeaves(node, acc = [], prefix = '') {
  if (typeof node === 'number' && Number.isFinite(node)) {
    acc.push({ path: prefix, value: node });
  } else if (Array.isArray(node)) {
    node.forEach((item, idx) => collectNumericLeaves(item, acc, `${prefix}[${idx}]`));
  } else if (node && typeof node === 'object') {
    Object.keys(node).forEach((key) => collectNumericLeaves(node[key], acc, prefix ? `${prefix}.${key}` : key));
  }
  return acc;
}

// Pseudo cite en tant que mot ("Rise" ne doit pas matcher "surprise").
// Les pseudos courts (Zen) sont sensibles a la casse pour eviter "rester zen".
function mentionsWord(content, pseudo) {
  const body = escapeRegExp(pseudo);
  const pattern = pseudo.length <= 3
    ? new RegExp(`(^|[^A-Za-z0-9_])${body}([^A-Za-z0-9_]|$)`)
    : new RegExp(`(^|[^a-z0-9_])${body}([^a-z0-9_]|$)`, 'i');
  return pattern.test(String(content));
}

// ---------------------------------------------------------------------------
// Anti-hallucination
// ---------------------------------------------------------------------------

// Comptages et echelles generiques ("3 roles", "/10", "50/50", "/100") :
// jamais traites comme des statistiques a verifier.
const SMALL_COUNT_MAX = 12;
const GENERIC_NUMBERS = new Set([50, 100]);

const EXTERNAL_FACT_PATTERNS = Object.freeze([
  {
    label: 'titre ou palmares',
    re: /\bchampion(?:nat|nats|ne|nes|e|es)?s?\b|\bmajors?\b|\btitres?\b[^.;]{0,30}\b(?:rlcs|mondial|world|champion)\b/,
  },
  { label: 'saison ou annee', re: /\bsaisons?\s*(?:20)?\d|\b20\d\d\b|\brlcs[- ](?:20\d\d|\d{1,2})\b/ },
  {
    label: 'equipe externe',
    re: /\b(?:bds|vitality|karmine|kcorp|falcons|g2|nrg|moist|gentle mates|solary|spacestation|dignitas|furia|optic|liquid)\b/,
  },
]);

/**
 * Valeurs numeriques que le modele a le droit de citer : celles du duel
 * (joueurs + pre-scores), celles des regles (prompt systeme + besoin staff),
 * et leurs moyennes / ecarts deux a deux par metrique.
 */
function buildGrounding({ systemPrompt, besoinStaff, playersA, playersB, preScores }) {
  const sources = new Set();
  [
    ...extractNumbers(JSON.stringify({ playersA, playersB, preScores })),
    ...extractNumbers(systemPrompt),
    ...extractNumbers(besoinStaff),
  ].forEach((n) => sources.add(round2(n.value)));

  for (const roster of [playersA, playersB]) {
    const byMetric = new Map();
    roster.forEach((player) => {
      collectNumericLeaves(player).forEach(({ path: metric, value }) => {
        if (!byMetric.has(metric)) byMetric.set(metric, []);
        byMetric.get(metric).push(value);
      });
    });
    for (const values of byMetric.values()) {
      sources.add(round2(values.reduce((a, b) => a + b, 0) / values.length));
      for (let i = 0; i < values.length; i += 1) {
        for (let j = i + 1; j < values.length; j += 1) {
          sources.add(round2(Math.abs(values[i] - values[j])));
        }
      }
    }
  }
  return sources;
}

/**
 * Cherche les nombres cites qui ne correspondent a aucune valeur d entree.
 * `ownNumbers` contient les scores que le modele produit lui-meme.
 */
function detectUngroundedNumbers(content, sources, ownNumbers) {
  const text = String(content);
  const sourceList = [...sources];
  const flagged = [];
  let checked = 0;

  for (const cited of extractNumbers(text)) {
    const isCountOrScale = (cited.decimals === 0 && cited.value <= SMALL_COUNT_MAX)
      || GENERIC_NUMBERS.has(cited.value);
    if (isCountOrScale) continue;

    checked += 1;
    const grounded = ownNumbers.has(cited.value)
      || sourceList.some((source) => isRoundedFrom(cited, source));
    if (!grounded && !flagged.some((item) => item.value === cited.value)) {
      flagged.push({ ...cited, context: contextAround(text, cited.index, cited.token.length) });
    }
  }
  return { checked, flagged };
}

// Joueurs du catalogue cites alors qu ils ne participent pas au duel
// (fuite du few-shot ou invention).
function findForeignPlayers(content, catalog, duelPseudos) {
  const duel = new Set(duelPseudos);
  return catalog.filter((pseudo) => !duel.has(pseudo) && mentionsWord(content, pseudo));
}

// Titres, saisons, annees, equipes : rien de tout cela ne figure dans l entree.
function findExternalFacts(content) {
  const text = normalizeText(content);
  const hits = [];
  for (const { label, re } of EXTERNAL_FACT_PATTERNS) {
    for (const match of text.matchAll(new RegExp(re.source, 'g'))) {
      hits.push(`${label} : "${contextAround(text, match.index, match[0].length, 30)}"`);
    }
  }
  return hits;
}

// ---------------------------------------------------------------------------
// Contrat JSON et coherence
// ---------------------------------------------------------------------------

const REQUIRED_KEYS = Object.freeze([
  'synergy_score_a', 'synergy_score_b', 'winner', 'win_prob_a', 'tactical_gap',
  'roles_fit', 'win_conditions', 'verdict_summary', 'recrutement',
]);

const ROLE_KEYWORDS = Object.freeze({
  '1st Man Striker': 'striker',
  '2nd Man Playmaker': 'playmaker',
  '3rd Man Anchor': 'anchor',
});

function validateContract(parsed) {
  const problems = [];
  const extras = [];

  const isInt = (value) => typeof value === 'number' && Number.isInteger(value);
  const isText = (value) => typeof value === 'string' && value.trim().length > 0;
  const isTextArray = (value, length) => Array.isArray(value) && value.length === length && value.every(isText);
  const inRange = (value, min, max) => isInt(value) && value >= min && value <= max;

  if (!inRange(parsed.synergy_score_a, 0, 100)) problems.push(`synergy_score_a : entier 0-100 attendu (recu ${show(parsed.synergy_score_a)})`);
  if (!inRange(parsed.synergy_score_b, 0, 100)) problems.push(`synergy_score_b : entier 0-100 attendu (recu ${show(parsed.synergy_score_b)})`);
  if (parsed.winner !== 'A' && parsed.winner !== 'B') problems.push(`winner : "A" ou "B" attendu (recu ${show(parsed.winner)})`);
  if (!inRange(parsed.win_prob_a, 1, 99)) problems.push(`win_prob_a : entier 1-99 attendu (recu ${show(parsed.win_prob_a)})`);
  if (!isText(parsed.tactical_gap)) problems.push(`tactical_gap : chaine non vide attendue (recu ${show(parsed.tactical_gap)})`);
  if (!isText(parsed.verdict_summary)) problems.push(`verdict_summary : chaine non vide attendue (recu ${show(parsed.verdict_summary)})`);
  if (!isTextArray(parsed.win_conditions, 3)) problems.push(`win_conditions : tableau de 3 chaines attendu (recu ${show(parsed.win_conditions)})`);

  const rolesFit = parsed.roles_fit;
  if (!rolesFit || typeof rolesFit !== 'object' || Array.isArray(rolesFit)) {
    problems.push(`roles_fit : objet { roster_a, roster_b } attendu (recu ${show(rolesFit)})`);
  } else {
    for (const side of ['roster_a', 'roster_b']) {
      if (!isTextArray(rolesFit[side], 3)) problems.push(`roles_fit.${side} : tableau de 3 chaines attendu (recu ${show(rolesFit[side])})`);
    }
    Object.keys(rolesFit).forEach((key) => {
      if (key !== 'roster_a' && key !== 'roster_b') extras.push(`roles_fit.${key}`);
    });
  }

  const recrutement = parsed.recrutement;
  if (!recrutement || typeof recrutement !== 'object' || Array.isArray(recrutement)) {
    problems.push(`recrutement : objet { proposition_contrat, questions_entretien, message_refus } attendu (recu ${show(recrutement)})`);
  } else {
    if (!isText(recrutement.proposition_contrat)) problems.push(`recrutement.proposition_contrat : chaine non vide attendue (recu ${show(recrutement.proposition_contrat)})`);
    if (!isTextArray(recrutement.questions_entretien, 3)) problems.push(`recrutement.questions_entretien : tableau de 3 chaines attendu (recu ${show(recrutement.questions_entretien)})`);
    if (!isText(recrutement.message_refus)) problems.push(`recrutement.message_refus : chaine non vide attendue (recu ${show(recrutement.message_refus)})`);
    Object.keys(recrutement).forEach((key) => {
      if (!['proposition_contrat', 'questions_entretien', 'message_refus'].includes(key)) extras.push(`recrutement.${key}`);
    });
  }

  Object.keys(parsed).forEach((key) => {
    if (!REQUIRED_KEYS.includes(key)) extras.push(key);
  });

  return { problems, extras };
}

function repeatedTexts(items) {
  if (!Array.isArray(items)) return [];
  const counts = new Map();
  items.forEach((item) => {
    const key = normalizeText(item);
    counts.set(key, (counts.get(key) || 0) + 1);
  });
  return [...counts.entries()].filter(([, count]) => count > 1).map(([text]) => text);
}

function isTextArray3(value) {
  return Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === 'string');
}

/**
 * Le dashboard colle roles_fit.roster_x[idx] sur la carte du joueur idx :
 * l ordre compte autant que le role. Renvoie null si le tableau est inexploitable.
 */
function checkRolesFit(labels, deterministicRolesFit) {
  if (!isTextArray3(labels) || !Array.isArray(deterministicRolesFit) || deterministicRolesFit.length !== labels.length) {
    return null;
  }
  const problems = [];
  labels.forEach((label, idx) => {
    const normalized = normalizeText(label);
    const realRole = deterministicRolesFit[idx].replace(/\s*\(doublon\)\s*/i, '');
    if (!normalized.includes(ROLE_KEYWORDS[realRole])) {
      problems.push(`joueur ${idx + 1} : "${label}" alors qu il est ${realRole}`);
    }
    if (/doublon/i.test(deterministicRolesFit[idx]) && !normalized.includes('doublon')) {
      problems.push(`joueur ${idx + 1} : "(Doublon)" attendu (${deterministicRolesFit[idx]})`);
    }
  });
  return problems;
}

// "absence de 3rd Man Anchor", "sans aucun Anchor", "deficit de couverture defensive"...
const ABSENCE_WORDS = 'sans|absent|absence|aucun|aucune|manque|manquant|manquante|depourvu|prive|inexistant|non present|pas de|zero|deficit';
const COVER_WORDS = 'anchor|3rd man|dernier rempart|troisieme rideau|couverture defensive|couverture arriere';
const ABSENCE_OF_COVER_RE = new RegExp(
  `(?:${ABSENCE_WORDS})\\b[^.;:]{0,40}\\b(?:${COVER_WORDS})|(?:${COVER_WORDS})\\b[^.;:]{0,40}\\b(?:${ABSENCE_WORDS})`,
);

function detectMissingAnchor(rolesFitB, content) {
  const labelledAbsent = Array.isArray(rolesFitB)
    && rolesFitB.some((label) => /anchor/.test(normalizeText(label)) && /absen|manquan|aucun|missing/.test(normalizeText(label)));
  return labelledAbsent || ABSENCE_OF_COVER_RE.test(normalizeText(content));
}

// Les criteres en langage naturel citent entre parentheses les chiffres que la
// reponse doit mentionner (ex. "Daniel (2.34 SPG, 5.19 clears/match, 358 boost/min)").
// "3rd Man" et les autres petits comptages ne sont pas des statistiques.
function requiredNumbersFromCriteria(proseChecks) {
  return extractNumbers(proseChecks.join(' | '))
    .filter((n) => n.decimals > 0 || n.value > SMALL_COUNT_MAX);
}

// Ici la tolerance va dans l autre sens que pour l ancrage : un chiffre attendu
// est cite seulement s il apparait avec au moins sa precision ("2" ne cite pas 2.34).
function isCited(required, citedNumbers) {
  return citedNumbers.some((cited) => cited.decimals >= required.decimals
    && Math.abs(cited.value - required.value) < 1e-9);
}

// ---------------------------------------------------------------------------
// Evaluation d un passage
// ---------------------------------------------------------------------------

const PAYLOAD_BLOCK_RE = /<script\s+id="rl-initial-payload"[^>]*>([\s\S]*?)<\/script>/i;

// Verifie que le payload injecte dans le dashboard reste un JSON identique
// au verdict fusionne (c est ce que la page relit au chargement).
function checkDashboardInjection(uiTemplate, payload) {
  let html;
  try {
    html = injectPayloadIntoHtml(uiTemplate, payload);
  } catch (err) {
    return err.message;
  }
  const block = html.match(PAYLOAD_BLOCK_RE);
  if (!block) return 'balise #rl-initial-payload introuvable apres injection';
  let reparsed;
  try {
    reparsed = JSON.parse(block[1]);
  } catch (err) {
    return `payload injecte illisible : ${err.message}`;
  }
  return JSON.stringify(reparsed) === JSON.stringify(payload)
    ? null
    : 'payload injecte different du verdict fusionne';
}

function evaluateRun(ctx, response) {
  const { scenario, rosterA, rosterB, preScores, grounding, catalog, uiTemplate } = ctx;
  const cv = scenario.criteres_validation;
  const checks = [];
  const pass = (id, detail = '') => checks.push({ id, status: 'PASS', detail });
  const fail = (id, detail) => checks.push({ id, status: 'FAIL', detail });
  const warn = (id, detail) => checks.push({ id, status: 'WARN', detail });

  if (!response.ok) {
    fail('transport', response.error);
    fail('critere.vainqueur', 'non evaluable : appel Ollama en echec');
    fail('fusion.en_ligne', 'le dashboard passerait en mode degrade (fallback deterministe)');
    return { checks, parsed: null, merged: null };
  }

  // --- transport ---
  const t = response.timings;
  pass('transport', `${(response.latencyMs / 1000).toFixed(1)} s | prompt ${t.promptTokens} tok | sortie ${t.outputTokens} tok | ${t.outputTokensPerS.toFixed(1)} tok/s${t.loadS > 0.5 ? ` | chargement ${t.loadS.toFixed(1)} s` : ''}`);
  if (t.doneReason && t.doneReason !== 'stop') {
    fail('transport', `generation interrompue (done_reason="${t.doneReason}") : reponse probablement tronquee`);
  }

  // --- contrat ---
  const content = response.content;
  const parsed = extractJsonSafe(content);
  const isObject = Boolean(parsed) && typeof parsed === 'object' && !Array.isArray(parsed);

  if (!isObject) {
    fail('contrat.json', `JSON irreccuperable : "${preview(content)}"`);
  } else {
    const trimmed = content.trim();
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
      warn('contrat.json', 'texte parasite autour du JSON (Markdown ou commentaire), recupere par extractJsonSafe');
    }
  }

  if (isObject) {
    const contract = validateContract(parsed);
    if (contract.problems.length > 0) fail('contrat.cles_types', contract.problems.join(' ; '));
    else pass('contrat.cles_types', '9 cles, types et longueurs conformes');

    if (contract.extras.length > 0) warn('contrat.cles_supplementaires', [...new Set(contract.extras)].join(', '));

    for (const [field, items] of [
      ['win_conditions', parsed.win_conditions],
      ['recrutement.questions_entretien', parsed.recrutement && parsed.recrutement.questions_entretien],
    ]) {
      const repeats = repeatedTexts(items);
      if (repeats.length > 0) warn('contrat.textes_repetes', `${field} : entree en double ("${preview(repeats[0], 80)}")`);
    }
  }

  // --- coherence ---
  const scoreA = Number(isObject && parsed.synergy_score_a);
  const scoreB = Number(isObject && parsed.synergy_score_b);
  const probA = Number(isObject && parsed.win_prob_a);
  const hasWinner = isObject && (parsed.winner === 'A' || parsed.winner === 'B');

  if (hasWinner && Number.isFinite(scoreA) && Number.isFinite(scoreB)) {
    const winnerByScores = scoreA >= scoreB ? 'A' : 'B';
    if (parsed.winner === winnerByScores) pass('coherence.vainqueur_scores');
    else fail('coherence.vainqueur_scores', `winner="${parsed.winner}" alors que les scores donnent ${winnerByScores} (${parsed.synergy_score_a} vs ${parsed.synergy_score_b})`);

    if (Number.isFinite(probA) && (parsed.winner === 'A' ? probA >= 50 : probA <= 50)) pass('coherence.win_prob');
    else fail('coherence.win_prob', `win_prob_a=${show(parsed.win_prob_a)} incoherent avec winner="${parsed.winner}"`);
  }

  if (isObject) {
    const rolesFit = parsed.roles_fit;
    const problemsA = checkRolesFit(rolesFit && rolesFit.roster_a, preScores.roster_a.roles_fit);
    const problemsB = checkRolesFit(rolesFit && rolesFit.roster_b, preScores.roster_b.roles_fit);
    if (problemsA && problemsB) {
      const problems = [...problemsA, ...problemsB];
      if (problems.length === 0) pass('coherence.roles_fit', 'badges conformes aux roles reels, dans l ordre des cartes');
      else fail('coherence.roles_fit', problems.join(' ; '));
    }
  }

  // --- hallucination ---
  const ownNumbers = new Set();
  [scoreA, scoreB, probA].forEach((n) => {
    if (Number.isFinite(n)) ownNumbers.add(n);
  });
  if (Number.isFinite(probA)) ownNumbers.add(100 - probA);
  if (Number.isFinite(scoreA) && Number.isFinite(scoreB)) ownNumbers.add(Math.abs(scoreA - scoreB));

  const { checked, flagged } = detectUngroundedNumbers(content, grounding, ownNumbers);
  if (flagged.length === 0) pass('hallucination.chiffres', `${checked} nombres verifies, tous ancrees dans l entree`);
  else fail('hallucination.chiffres', flagged.map((item) => `${item.token} ("${item.context}")`).join(' ; '));

  const foreign = findForeignPlayers(content, catalog, [...scenario.roster_a, ...scenario.roster_b]);
  if (foreign.length === 0) pass('hallucination.joueurs_hors_duel', 'uniquement les 6 joueurs du duel');
  else fail('hallucination.joueurs_hors_duel', `cites alors qu ils ne participent pas au duel : ${foreign.join(', ')}`);

  const external = findExternalFacts(content);
  if (external.length === 0) pass('hallucination.faits_externes', 'aucun titre, saison, annee ni equipe hors entree');
  else fail('hallucination.faits_externes', external.join(' ; '));

  // --- criteres du temoin ---
  if (hasWinner) {
    if (parsed.winner === cv.expected_winner) pass('critere.vainqueur');
    else fail('critere.vainqueur', `attendu ${cv.expected_winner}, recu ${parsed.winner}`);

    if (Number.isFinite(cv.expected_min_gap)) {
      const gap = (cv.expected_winner === 'A' ? scoreA : scoreB) - (cv.expected_winner === 'A' ? scoreB : scoreA);
      if (Number.isFinite(gap) && gap >= cv.expected_min_gap) pass('critere.ecart_scores', `ecart ${gap} (attendu >= ${cv.expected_min_gap})`);
      else fail('critere.ecart_scores', `ecart ${gap} (attendu >= ${cv.expected_min_gap})`);
    }
  } else {
    fail('critere.vainqueur', `non evaluable : winner=${show(isObject ? parsed.winner : content)}`);
  }

  if (cv.expected_duplicate_flag_b) {
    const labelsB = isObject && parsed.roles_fit && Array.isArray(parsed.roles_fit.roster_b)
      ? parsed.roles_fit.roster_b.join(' | ')
      : '';
    if (/doublon/i.test(labelsB)) pass('critere.doublon_b');
    else fail('critere.doublon_b', `"${cv.expected_duplicate_flag_b}" absent de roles_fit.roster_b (${labelsB || 'vide'})`);
  }

  if (cv.expected_missing_anchor_b) {
    const labelsB = isObject && parsed.roles_fit && Array.isArray(parsed.roles_fit.roster_b) ? parsed.roles_fit.roster_b : [];
    if (detectMissingAnchor(labelsB, content)) pass('critere.anchor_absent_b', 'absence de 3rd Man Anchor identifiee dans Roster B');
    else fail('critere.anchor_absent_b', 'l absence de 3rd Man Anchor dans Roster B n est pas signalee');
  }

  const proseChecks = cv.anti_hallucination_checks || [];
  const requiredNumbers = requiredNumbersFromCriteria(proseChecks);
  if (requiredNumbers.length > 0) {
    const citedNumbers = extractNumbers(content);
    const missing = requiredNumbers.filter((required) => !isCited(required, citedNumbers));
    if (missing.length === 0) pass('critere.chiffres_attendus', `${requiredNumbers.length} chiffres attendus, tous cites`);
    else fail('critere.chiffres_attendus', `non cites : ${missing.map((n) => n.token).join(', ')}`);
  }

  const prose = normalizeText(proseChecks.join(' '));
  const requiredPlayers = catalog.filter((pseudo) => mentionsWord(prose, pseudo));
  if (requiredPlayers.length > 0) {
    const missing = requiredPlayers.filter((pseudo) => !mentionsWord(content, pseudo));
    if (missing.length === 0) pass('critere.joueurs_attendus', requiredPlayers.join(', '));
    else warn('critere.joueurs_attendus', `mentionnes par le critere mais absents de la reponse : ${missing.join(', ')}`);
  }

  // --- fusion + rendu dashboard ---
  let merged = null;
  try {
    merged = mergeWithOllama(rosterA, rosterB, content);
    const online = merged.ollama_status === 'online' && merged.source === 'hybrid_ollama';
    if (online) pass('fusion.en_ligne', `scores affiches ${merged.synergy_score_a} vs ${merged.synergy_score_b} (35 % deterministe + 65 % Ollama)`);
    else fail('fusion.en_ligne', 'mergeWithOllama est repasse en fallback deterministe malgre une reponse');

    if (merged.winner === cv.expected_winner) pass('fusion.vainqueur', `Roster ${merged.winner} affiche vainqueur`);
    else fail('fusion.vainqueur', `attendu ${cv.expected_winner}, le dashboard afficherait ${merged.winner}`);

    const injectionProblem = checkDashboardInjection(uiTemplate, { verdict: merged, roster_a: rosterA, roster_b: rosterB });
    if (injectionProblem) fail('rendu.dashboard', injectionProblem);
    else pass('rendu.dashboard', 'payload injecte identique au verdict fusionne');
  } catch (err) {
    fail('fusion.en_ligne', `exception dans la chaine fusion / rendu : ${err.message}`);
  }

  return { checks, parsed: isObject ? parsed : null, merged };
}

// ---------------------------------------------------------------------------
// Appels Ollama
// ---------------------------------------------------------------------------

function describeError(err) {
  return (err && err.cause && err.cause.code) || (err && err.message) || String(err);
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    return { ok: res.ok, status: res.status, text: await res.text() };
  } finally {
    clearTimeout(timer);
  }
}

function extractTimings(data) {
  const seconds = (ns) => (typeof ns === 'number' ? ns / 1e9 : 0);
  const promptTokens = Number(data.prompt_eval_count) || 0;
  const outputTokens = Number(data.eval_count) || 0;
  const promptSeconds = seconds(data.prompt_eval_duration);
  const outputSeconds = seconds(data.eval_duration);
  return {
    loadS: seconds(data.load_duration),
    totalS: seconds(data.total_duration),
    promptTokens,
    outputTokens,
    promptTokensPerS: promptSeconds > 0 ? promptTokens / promptSeconds : 0,
    outputTokensPerS: outputSeconds > 0 ? outputTokens / outputSeconds : 0,
    doneReason: data.done_reason || null,
  };
}

async function callOllamaChat(baseUrl, payload, timeoutMs) {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // Reponse streamee (NDJSON) : les en-tetes HTTP arrivent des le debut de la
    // generation. En stream:false, les en-tetes ne partent qu'a la fin et le
    // fetch de Node (undici) coupe toute reponse dont les en-tetes depassent 300 s,
    // ce qui tue les duels de 5 a 7 min sur CPU.
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text();
      return { ok: false, error: `HTTP ${res.status} : ${preview(text, 200)}`, latencyMs: Date.now() - startedAt };
    }

    let content = '';
    let last = {};
    let buffer = '';
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newlineIndex;
      while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newlineIndex).trim();
        buffer = buffer.slice(newlineIndex + 1);
        if (!line) continue;
        let chunk;
        try {
          chunk = JSON.parse(line);
        } catch (_) {
          continue;
        }
        if (chunk.message && typeof chunk.message.content === 'string') content += chunk.message.content;
        if (chunk.done) last = chunk;
      }
    }
    if (buffer.trim()) {
      try {
        const chunk = JSON.parse(buffer.trim());
        if (chunk.message && typeof chunk.message.content === 'string') content += chunk.message.content;
        if (chunk.done) last = chunk;
      } catch (_) {
        // ignore trailing partial fragment
      }
    }
    const latencyMs = Date.now() - startedAt;
    if (!content.trim()) return { ok: false, error: 'message.content vide', latencyMs, timings: extractTimings(last) };
    return { ok: true, content, latencyMs, timings: extractTimings(last) };
  } catch (err) {
    const reason = err && err.name === 'AbortError'
      ? `timeout apres ${Math.round(timeoutMs / 1000)} s`
      : `reseau : ${describeError(err)}`;
    return { ok: false, error: reason, latencyMs: Date.now() - startedAt };
  } finally {
    clearTimeout(timer);
  }
}

// Sans tag explicite ("qwen2.5"), Ollama peut relancer un telechargement :
// on envoie toujours un nom de modele deja installe.
function resolveModelName(requested, installed) {
  if (installed.includes(requested)) return { name: requested, note: null };
  if (!requested.includes(':')) {
    if (installed.includes(`${requested}:latest`)) return { name: `${requested}:latest`, note: null };
    const variants = installed.filter((name) => name.startsWith(`${requested}:`));
    if (variants.length === 1) return { name: variants[0], note: `"${requested}" resolu en "${variants[0]}" (seul tag installe)` };
  }
  return null;
}

async function preflight(baseUrl, requestedModel, timeoutMs) {
  let version;
  try {
    const res = await fetchWithTimeout(`${baseUrl}/api/version`, {}, timeoutMs);
    if (!res.ok) return { error: `HTTP ${res.status} sur /api/version : ${preview(res.text, 200)}` };
    version = (JSON.parse(res.text) || {}).version || 'inconnue';
  } catch (err) {
    return { error: `Ollama injoignable sur ${baseUrl} (${describeError(err)}).\nLance "ollama serve" ou ouvre l application Ollama.` };
  }

  let installed = [];
  try {
    const res = await fetchWithTimeout(`${baseUrl}/api/tags`, {}, timeoutMs);
    if (res.ok) installed = ((JSON.parse(res.text) || {}).models || []).map((m) => m.name || m.model);
  } catch (_) {
    installed = [];
  }

  const resolved = resolveModelName(requestedModel, installed);
  if (!resolved) {
    return {
      error: `Modele "${requestedModel}" absent d Ollama. Installe-le : ollama pull ${requestedModel}\nModeles installes : ${installed.join(', ') || 'aucun'}`,
    };
  }
  return { version, model: resolved.name, note: resolved.note, installed };
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

function toPositiveInt(raw, label, max) {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new Error(`Option ${label} : entier entre 1 et ${max} attendu (recu "${raw}")`);
  }
  return value;
}

function parseArgs(argv) {
  const opts = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      if (i + 1 >= argv.length) throw new Error(`Option ${arg} : valeur manquante`);
      i += 1;
      return argv[i];
    };
    switch (arg) {
      case '--model': opts.model = value().trim(); break;
      case '--repeat': opts.repeat = toPositiveInt(value(), arg, 10); break;
      case '--only': opts.only = value().split(',').map((s) => s.trim()).filter(Boolean); break;
      case '--timeout': opts.timeoutSec = toPositiveInt(value(), arg, 3600); break;
      case '--base-url': opts.baseUrl = value().trim().replace(/\/+$/, ''); break;
      case '--out': opts.outDir = path.resolve(value().trim()); break;
      case '--no-save': opts.outDir = null; break;
      case '--help': case '-h': console.log(HELP); process.exit(0); break;
      default: throw new Error(`Option inconnue : "${arg}" (node tests/ollama_live_suite.js --help)`);
    }
  }
  if (!opts.model) throw new Error('Option --model : nom de modele vide');
  if (!/^https?:\/\//.test(opts.baseUrl)) throw new Error(`Option --base-url : URL http(s) attendue (recu "${opts.baseUrl}")`);
  return opts;
}

function readJson(relPath) {
  return JSON.parse(fs.readFileSync(path.join(ROOT, relPath), 'utf8'));
}

function sha256(text) {
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);
}

function formatStamp(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

function formatScores(run) {
  const parsed = run && run.parsed;
  if (!parsed || typeof parsed.synergy_score_a !== 'number' || typeof parsed.synergy_score_b !== 'number') return 'JSON invalide';
  return `${parsed.synergy_score_a} vs ${parsed.synergy_score_b} (${parsed.winner})`;
}

function formatFusion(run) {
  const fusion = run && run.fusion;
  return fusion ? `${fusion.synergy_score_a} vs ${fusion.synergy_score_b} (${fusion.winner})` : 'fallback';
}

function printChecks(checks) {
  checks.forEach(({ id, status, detail }) => {
    console.log(`      [${status}] ${id}${detail ? ` : ${detail}` : ''}`);
  });
}

function stabilityLine(runs) {
  const winners = runs.map((r) => (r.parsed && r.parsed.winner) || '?');
  const range = (side) => {
    const values = runs.map((r) => r.parsed && r.parsed[`synergy_score_${side}`]).filter((v) => typeof v === 'number');
    return values.length === 0 ? '?' : `${Math.min(...values)} a ${Math.max(...values)}`;
  };
  return `Stabilite sur ${runs.length} passages : Roster A ${range('a')} | Roster B ${range('b')} | vainqueurs ${winners.join(', ')}`;
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[SKIP] ${err.message}`);
    process.exit(2);
  }

  const players = readJson('data/players_rl.json');
  const trios = readJson('prompts/5_trios_temoins.json');
  const bundle = loadPromptBundle(ROOT);
  const uiTemplate = fs.readFileSync(path.join(ROOT, 'ui', 'roster_report.html'), 'utf8');

  const scenarios = trios.scenarios.filter((s) => opts.only.length === 0 || opts.only.includes(s.id));
  const unknownIds = opts.only.filter((id) => !scenarios.some((s) => s.id === id));
  if (unknownIds.length > 0) {
    console.error(`[SKIP] Scenario(s) inconnu(s) : ${unknownIds.join(', ')}`);
    console.error(`IDs valides : ${trios.scenarios.map((s) => s.id).join(', ')}`);
    process.exit(2);
  }

  const ready = await preflight(opts.baseUrl, opts.model, Math.min(opts.timeoutSec * 1000, 10000));
  if (ready.error) {
    console.error(`[SKIP] ${ready.error}`);
    process.exit(2);
  }

  const byPseudo = Object.fromEntries(players.map((p) => [p.pseudo, p]));
  const timeoutMs = opts.timeoutSec * 1000;

  console.log('=== TEST CONDITIONS REELLES - PROMPTS v3 SUR OLLAMA ===');
  console.log(`Serveur   : ${opts.baseUrl} (version ${ready.version})`);
  console.log(`Modele    : ${ready.model}${ready.note ? ` [${ready.note}]` : ''}`);
  console.log(`Prompts   : system_coach_rlcs.txt @${sha256(bundle.systemPrompt)} + user_duel_ab.txt @${sha256(bundle.userTemplate)}`);
  console.log(`Reglage   : temperature 0.1, format json, ${opts.repeat} passage(s) par scenario`);

  const samplePayload = buildChatPayload(ready.model, []);
  const report = {
    meta: {
      date: new Date().toISOString(),
      serveur: { url: opts.baseUrl, version: ready.version },
      modele: ready.model,
      reglage: {
        temperature: samplePayload.options.temperature,
        format: samplePayload.format,
        num_ctx: samplePayload.options.num_ctx,
        num_predict: samplePayload.options.num_predict,
        passages: opts.repeat,
      },
      prompts: {
        system_coach_rlcs: sha256(bundle.systemPrompt),
        user_duel_ab: sha256(bundle.userTemplate),
      },
    },
    scenarios: [],
  };

  for (const [index, scenario] of scenarios.entries()) {
    const cv = scenario.criteres_validation;
    const rosterA = scenario.roster_a.map((pseudo) => byPseudo[pseudo]);
    const rosterB = scenario.roster_b.map((pseudo) => byPseudo[pseudo]);
    if (rosterA.some((p) => !p) || rosterB.some((p) => !p)) {
      console.error(`[SKIP] Joueur introuvable dans data/players_rl.json pour ${scenario.id}`);
      process.exit(2);
    }

    const duel = buildDuelMessages({ ...bundle, rosterA, rosterB });
    const deterministic = compareRosters(rosterA, rosterB);
    const ctx = {
      scenario,
      rosterA,
      rosterB,
      preScores: duel.preScores,
      grounding: buildGrounding({
        systemPrompt: bundle.systemPrompt,
        besoinStaff: bundle.besoinStaff,
        playersA: duel.playersA,
        playersB: duel.playersB,
        preScores: duel.preScores,
      }),
      catalog: players.map((p) => p.pseudo),
      uiTemplate,
    };
    const payload = { ...buildChatPayload(ready.model, duel.messages), stream: true };

    console.log(`\n[${index + 1}/${scenarios.length}] ${scenario.id}`);
    console.log(`      Roster A : ${scenario.roster_a.join(', ')} | Roster B : ${scenario.roster_b.join(', ')}`);
    console.log(`      Deterministe : ${deterministic.roster_a.score} vs ${deterministic.roster_b.score} (Roster ${deterministic.winner}) | attendu : Roster ${cv.expected_winner}, ecart >= ${cv.expected_min_gap}`);

    const runs = [];
    for (let passNumber = 1; passNumber <= opts.repeat; passNumber += 1) {
      console.log(`      Passage ${passNumber}/${opts.repeat} : appel Ollama...`);
      const response = await callOllamaChat(opts.baseUrl, payload, timeoutMs);
      const result = evaluateRun(ctx, response);
      const failures = result.checks.filter((c) => c.status === 'FAIL').length;
      const warnings = result.checks.filter((c) => c.status === 'WARN').length;

      const run = {
        passage: passNumber,
        latencyMs: response.latencyMs,
        timings: response.ok ? response.timings : null,
        error: response.ok ? null : response.error,
        content: response.ok ? response.content : null,
        parsed: result.parsed,
        checks: result.checks,
        fusion: result.merged
          ? {
            synergy_score_a: result.merged.synergy_score_a,
            synergy_score_b: result.merged.synergy_score_b,
            winner: result.merged.winner,
            win_prob_a: result.merged.win_prob_a,
          }
          : null,
      };
      run.statut = failures === 0 ? 'PASS' : 'FAIL';
      runs.push(run);

      console.log(`      Ollama  : ${formatScores(run)} | fusion : ${formatFusion(run)}`);
      printChecks(result.checks);
      console.log(`      => ${run.statut} (${failures} echec(s), ${warnings} avertissement(s))`);
    }

    const scenarioRecord = {
      id: scenario.id,
      nom: scenario.nom,
      categorie: scenario.categorie,
      roster_a: scenario.roster_a,
      roster_b: scenario.roster_b,
      criteres_validation: cv,
      deterministe: {
        synergy_score_a: deterministic.roster_a.score,
        synergy_score_b: deterministic.roster_b.score,
        winner: deterministic.winner,
        score_diff: deterministic.score_diff,
      },
      runs,
    };
    scenarioRecord.statut = runs.every((r) => r.statut === 'PASS') ? 'PASS' : 'FAIL';
    report.scenarios.push(scenarioRecord);

    if (opts.repeat > 1) console.log(`      ${stabilityLine(runs)}`);
  }

  const bilan = {
    pass: report.scenarios.filter((s) => s.statut === 'PASS').length,
    fail: report.scenarios.filter((s) => s.statut === 'FAIL').length,
  };
  report.bilan = bilan;

  console.log('\n=== BILAN ===');
  report.scenarios.forEach((s) => {
    console.log(`[${s.statut}] ${s.id}`);
    s.runs.forEach((r) => {
      console.log(`        passage ${r.passage} : Ollama ${formatScores(r)} | fusion ${formatFusion(r)} | ${(r.latencyMs / 1000).toFixed(1)} s`);
    });
    const failedIds = [...new Set(s.runs.flatMap((r) => r.checks.filter((c) => c.status === 'FAIL').map((c) => c.id)))];
    if (failedIds.length > 0) console.log(`        echecs : ${failedIds.join(', ')}`);
  });
  console.log(`\n=== BILAN CONDITIONS REELLES : ${bilan.pass} PASS / ${bilan.fail} FAIL ===`);

  if (opts.outDir) {
    fs.mkdirSync(opts.outDir, { recursive: true });
    const file = path.join(opts.outDir, `ollama_live_${ready.model.replace(/[^a-z0-9.]+/gi, '_')}_${formatStamp(new Date())}.json`);
    fs.writeFileSync(file, JSON.stringify(report, null, 2), 'utf8');
    console.log(`Rapport brut : ${path.relative(process.cwd(), file)}`);
  }

  process.exitCode = bilan.fail === 0 ? 0 : 1;
}

main().catch((err) => {
  console.error(`[FAIL] Suite interrompue : ${(err && err.stack) || err}`);
  process.exit(1);
});
