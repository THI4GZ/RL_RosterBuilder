/**
 * tests/crash_tests_suite.js — Ticket [Q4-03]
 * Batterie de Crash-Tests "Mode Prof" :
 * - Validation du dataset (18 joueurs JSON + 18 fiches .txt + besoin_staff.txt)
 * - Validation des 5 trios temoins
 * - Execution des 6 cas limites dans tests/cas_limites/
 */

'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const {
  ROLES,
  parsePlayerProfile,
  scoreRoster,
  compareRosters,
  extractJsonSafe,
  mergeWithOllama,
} = require('../scripts_j2/hybrid_scoring');
const vm = require('vm');
const { injectPayloadIntoHtml } = require('../scripts_j2/render_dashboard');
const { buildDuelMessages, buildChatPayload, loadPromptBundle } = require('../scripts_j2/build_duel_prompt');
const { testOllamaOfflineFallback } = require('./cas_limites/06_ollama_offline_fallback');

const ROOT = path.join(__dirname, '..');

let passed = 0;
let failed = 0;

function runTest(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`[PASS] ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`[FAIL] ${name} -> ${err.message}`);
  }
}

console.log('=== BATTERIE DE CRASH-TESTS "MODE PROF" — RL ROSTER BUILDER ===\n');

// 0. Integrite du dataset & prompts
runTest('Dataset : 18 joueurs JSON + 18 fiches .txt + besoin_staff.txt', () => {
  const players = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'players_rl.json'), 'utf8'));
  assert.strictEqual(players.length, 18, 'players_rl.json doit contenir 18 joueurs');

  const txtFiles = fs.readdirSync(path.join(ROOT, 'data', 'fiches_txt')).filter((f) => f.endsWith('.txt'));
  assert.strictEqual(txtFiles.length, 18, 'data/fiches_txt/ doit contenir 18 fichiers .txt');

  for (const f of txtFiles) {
    const content = fs.readFileSync(path.join(ROOT, 'data', 'fiches_txt', f), 'utf8');
    const parsed = parsePlayerProfile(content);
    assert.ok(parsed.pseudo && parsed.pseudo !== 'Joueur Inconnu', `Parsing pseudo echoue pour ${f}`);
    assert.ok(parsed.mmr >= 2100 && parsed.mmr <= 2450, `MMR hors plage pour ${f}: ${parsed.mmr}`);
  }

  const besoin = fs.readFileSync(path.join(ROOT, 'data', 'besoin_staff.txt'), 'utf8');
  assert.ok(besoin.includes('3v3'), 'besoin_staff.txt doit decrire le besoin 3v3');
});

runTest('Prompts : 5 trios temoins coherent avec le scoring deterministe', () => {
  const players = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'players_rl.json'), 'utf8'));
  const byPseudo = Object.fromEntries(players.map((p) => [p.pseudo, p]));
  const trios = JSON.parse(fs.readFileSync(path.join(ROOT, 'prompts', '5_trios_temoins.json'), 'utf8'));

  assert.strictEqual(trios.scenarios.length, 5, 'Doit contenir exactement 5 scenarios');
  for (const s of trios.scenarios) {
    const rA = s.roster_a.map((name) => byPseudo[name]);
    const rB = s.roster_b.map((name) => byPseudo[name]);
    assert.ok(rA.every(Boolean) && rB.every(Boolean), `Joueurs introuvables dans ${s.id}`);
    const cmp = compareRosters(rA, rB);
    assert.strictEqual(cmp.winner, s.criteres_validation.expected_winner, `Vainqueur inattendu sur ${s.id}`);
  }
});

// Cas limite 1 : CV prof texte libre
runTest('Cas limite 01 : 01_cv_prof_texte_libre.txt (CV libre sans structure)', () => {
  const raw = fs.readFileSync(path.join(__dirname, 'cas_limites', '01_cv_prof_texte_libre.txt'), 'utf8');
  const p = parsePlayerProfile(raw);
  assert.strictEqual(p.pseudo, 'ProfX_RL');
  assert.strictEqual(p.role, ROLES.PLAYMAKER);
  assert.strictEqual(p.mmr, 2180);
  assert.strictEqual(p.metrics_3v3.apg, 0.85);
  assert.strictEqual(p.metrics_3v3.boost_per_min, 375);
  assert.ok(Number.isFinite(p.metrics_3v3.gpg) && p.metrics_3v3.gpg > 0, 'GPG manquant doit avoir une valeur sure');
});

// Cas limite 2 : Triple doublon
runTest('Cas limite 02 : 02_triple_doublon.json (3x le meme joueur)', () => {
  const data = JSON.parse(fs.readFileSync(path.join(__dirname, 'cas_limites', '02_triple_doublon.json'), 'utf8'));
  const evalTriple = scoreRoster(data.roster_triple_doublon);
  assert.ok(evalTriple.score < 50, `Score triple doublon doit etre lourdement penalise (recu ${evalTriple.score})`);
  assert.ok(evalTriple.flags.some((f) => f.includes('x3')), 'Doit detecter le joueur duplique x3');
  assert.ok(evalTriple.roles_fit.some((r) => r.includes('Doublon')), 'Doit marquer (Doublon) dans roles_fit');
});

// Cas limite 3 : Fichier vide / champs vides
runTest('Cas limite 03 : 03_champs_vides.txt (fichier vide / blancs)', () => {
  const raw = fs.readFileSync(path.join(__dirname, 'cas_limites', '03_champs_vides.txt'), 'utf8');
  const p = parsePlayerProfile(raw, 'Anonyme_Secours');
  assert.strictEqual(p.pseudo, 'Anonyme_Secours');
  assert.ok(p.mmr >= 2000, 'MMR par defaut sur');
  assert.ok(p._parsing_warnings.length > 0, 'Doit journaliser un warning sur fichier vide');
  const evalEmpty = scoreRoster([raw]);
  assert.ok(Number.isFinite(evalEmpty.score), 'scoreRoster sur fichier vide ne doit jamais renvoyer NaN');
});

// Cas limite 4 : Valeurs negatives et aberrantes
runTest('Cas limite 04 : 04_valeurs_negatives_aberrantes.json (MMR < 0, Ratio > 100%, Boost < 0)', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, 'cas_limites', '04_valeurs_negatives_aberrantes.json'), 'utf8'));
  const p = parsePlayerProfile(raw);
  assert.strictEqual(p.pseudo, 'BuggedPlayer_404');
  assert.ok(p.mmr >= 600, `MMR negatif doit etre remplace par defaut sur (recu ${p.mmr})`);
  assert.ok(p.stats_trn.goal_ratio <= 100 && p.stats_trn.goal_ratio > 0, 'Goal ratio doit etre borne <= 100%');
  assert.ok(p.metrics_3v3.boost_per_min >= 150, 'Boost/min negatif doit etre remplace par defaut sur');
  assert.ok(p.metrics_3v3.gpg > 0 && p.metrics_3v3.apg > 0 && p.metrics_3v3.spg > 0, 'Metriques 3v3 toutes valides');
  assert.ok(p._parsing_warnings.length >= 5, 'Doit tracer les anomalies sanitisees');
});

// Cas limite 5 : Reponse Ollama entouree de texte parasite
runTest('Cas limite 05 : 05_ollama_malformed_json.txt (texte parasite autour du JSON)', () => {
  const rawOllama = fs.readFileSync(path.join(__dirname, 'cas_limites', '05_ollama_malformed_json.txt'), 'utf8');
  const extracted = extractJsonSafe(rawOllama);
  assert.ok(extracted && typeof extracted === 'object', 'Doit extraire le JSON malgre le texte parasite');
  assert.strictEqual(extracted.winner, 'A');
  assert.strictEqual(extracted.synergy_score_a, 88);

  const players = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'players_rl.json'), 'utf8'));
  const merged = mergeWithOllama(players.slice(0, 3), players.slice(3, 6), rawOllama);
  assert.strictEqual(merged.ollama_status, 'online');
  assert.strictEqual(merged.win_conditions.length, 3);
});

// Cas limite 6 : Ollama eteint -> fallback propre + alerte UI
runTest('Cas limite 06 : 06_ollama_offline_fallback.js (fallback deterministe + alerte UI)', () => {
  const players = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'players_rl.json'), 'utf8'));
  const rA = [players[3], players[0], players[1]]; // BeastMode, Zen, Vatira
  const rB = [players[3], players[8], players[1]]; // BeastMode, Firstkiller, Vatira
  testOllamaOfflineFallback(rA, rB);
});

// Cas limite 7 : verdict Ollama contenant des sequences "$" (speciales pour String.replace)
runTest('Cas limite 07 : 07_ollama_dollar_injection.txt (sequences $ dans le verdict injecte)', () => {
  const rawOllama = fs.readFileSync(path.join(__dirname, 'cas_limites', '07_ollama_dollar_injection.txt'), 'utf8');
  const players = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'players_rl.json'), 'utf8'));
  const rA = [players[3], players[0], players[1]]; // BeastMode, Zen, Vatira
  const rB = [players[3], players[8], players[1]]; // BeastMode, Firstkiller, Vatira

  const verdict = mergeWithOllama(rA, rB, rawOllama);
  assert.strictEqual(verdict.ollama_status, 'online', 'Le verdict avec $ doit rester en mode online');

  // Le dashboard relit ce bloc au chargement : il doit etre un JSON identique au payload.
  const payload = { verdict, roster_a: rA, roster_b: rB };
  const renderedHtml = injectPayloadIntoHtml(
    fs.readFileSync(path.join(ROOT, 'ui', 'roster_report.html'), 'utf8'),
    payload,
  );
  const block = renderedHtml.match(/<script\s+id="rl-initial-payload"[^>]*>([\s\S]*?)<\/script>/i);
  assert.ok(block, 'Balise #rl-initial-payload doit rester presente');
  assert.deepStrictEqual(JSON.parse(block[1]), payload, 'Le payload injecte doit survivre aux sequences $ ($1, $$, $&, $\')');
});

// Cas limite 8 : prompts v3 embarques dans l UI synchrones avec les fichiers sources
runTest('Cas limite 08 : blocs prompts v3 de roster_report.html identiques aux fichiers prompts/ et data/', () => {
  const html = fs.readFileSync(path.join(ROOT, 'ui', 'roster_report.html'), 'utf8');
  const pairs = [
    ['rl-prompt-system', path.join(ROOT, 'prompts', 'system_coach_rlcs.txt')],
    ['rl-prompt-user', path.join(ROOT, 'prompts', 'user_duel_ab.txt')],
    ['rl-prompt-besoin', path.join(ROOT, 'data', 'besoin_staff.txt')],
  ];
  for (const [blockId, filePath] of pairs) {
    const match = html.match(new RegExp(`<script id="${blockId}" type="text/template">([\\s\\S]*?)</script>`));
    assert.ok(match, `Bloc ${blockId} introuvable dans roster_report.html`);
    const fileContent = fs.readFileSync(filePath, 'utf8');
    assert.strictEqual(match[1].trim(), fileContent.trim(), `Le bloc ${blockId} diverge de ${filePath} : resynchroniser l UI`);
  }
});

// Cas limite 9 : build_duel_prompt (injection safe, non-resubstitution {{...}}, reglages num_ctx)
runTest('Cas limite 09 : build_duel_prompt.js (placeholders, non-resubstitution, num_ctx >= 12288)', () => {
  const players = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'players_rl.json'), 'utf8'));
  const bundle = loadPromptBundle(ROOT);
  const injectedRosterA = [
    { ...players[0], comportement: { ...players[0].comportement, notes: 'Note piege {{ROSTER_B_JSON}} {{INCONNU}}' } },
    players[1],
    players[3],
  ];
  const duel = buildDuelMessages({ ...bundle, rosterA: injectedRosterA, rosterB: players.slice(4, 7) });
  assert.strictEqual(duel.messages.length, 2);
  assert.strictEqual(duel.messages[0].role, 'system');
  assert.strictEqual(duel.messages[1].role, 'user');
  assert.ok(duel.messages[1].content.includes('Note piege {{ROSTER_B_JSON}} {{INCONNU}}'), 'Le texte joueur contenant {{...}} ne doit pas etre re-substitue');

  const payload = buildChatPayload('qwen2.5', duel.messages);
  assert.strictEqual(payload.format, 'json');
  assert.strictEqual(payload.options.temperature, 0.1);
  assert.ok(payload.options.num_ctx >= 12288, `num_ctx attendu >= 12288 (recu ${payload.options.num_ctx})`);
  assert.ok(payload.options.num_predict >= 1024, `num_predict attendu >= 1024 (recu ${payload.options.num_predict})`);
});

// Cas limite 10 : chargement UMD navigateur des 3 scripts J2 (window sans module/require)
runTest('Cas limite 10 : compatibilite navigateur UMD (hybrid_scoring + build_duel_prompt + render_dashboard)', () => {
  const sandbox = { window: {}, console };
  sandbox.self = sandbox.window;
  sandbox.globalThis = sandbox.window;
  vm.createContext(sandbox);

  for (const rel of ['hybrid_scoring.js', 'build_duel_prompt.js', 'render_dashboard.js']) {
    const code = fs.readFileSync(path.join(ROOT, 'scripts_j2', rel), 'utf8');
    vm.runInContext(code, sandbox, { filename: rel });
  }

  assert.ok(sandbox.window.RLHybridScoring && typeof sandbox.window.RLHybridScoring.mergeWithOllama === 'function');
  assert.ok(sandbox.window.RLBuildDuelPrompt && typeof sandbox.window.RLBuildDuelPrompt.buildDuelMessages === 'function');
  assert.ok(sandbox.window.RLDashboard && typeof sandbox.window.RLDashboard.renderToDom === 'function');
});

console.log(`\n=== BILAN CRASH-TESTS : ${passed} PASS / ${failed} FAIL ===`);
if (failed > 0) {
  process.exit(1);
}
