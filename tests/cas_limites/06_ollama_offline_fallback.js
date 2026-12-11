/**
 * tests/cas_limites/06_ollama_offline_fallback.js
 * Verifie le comportement propre quand Ollama est eteint (ECONNREFUSED / timeout / null)
 * et verifie que l'alerte UI claire est generee dans le HTML final.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { mergeWithOllama } = require('../../scripts_j2/hybrid_scoring');
const { injectPayloadIntoHtml } = require('../../scripts_j2/render_dashboard');

function testOllamaOfflineFallback(rosterA, rosterB) {
  // Simulation d'un appel Ollama echoue (retour null + forceOffline)
  const result = mergeWithOllama(rosterA, rosterB, null, { forceOffline: true });

  assert.strictEqual(result.ollama_status, 'offline_fallback', 'Doit signaler offline_fallback');
  assert.strictEqual(result.source, 'deterministic_fallback', 'Doit utiliser deterministic_fallback');
  assert.ok(result.alert_banner && result.alert_banner.includes('Ollama'), 'Doit fournir un message alerte UI clair');
  assert.ok(result.winner === 'A' || result.winner === 'B', 'Doit determiner un vainqueur valide');
  assert.ok(result.synergy_score_a >= 0 && result.synergy_score_a <= 100, 'Score A borne 0-100');
  assert.ok(result.synergy_score_b >= 0 && result.synergy_score_b <= 100, 'Score B borne 0-100');
  assert.strictEqual(result.win_conditions.length, 3, 'Doit conserver exactement 3 win_conditions');
  assert.ok(result.recrutement && result.recrutement.questions_entretien.length === 3, 'Doit conserver 3 questions entretien');

  // Verification injection dans le template UI HTML
  const templatePath = path.join(__dirname, '..', '..', 'ui', 'roster_report.html');
  const htmlTemplate = fs.readFileSync(templatePath, 'utf8');
  const renderedHtml = injectPayloadIntoHtml(htmlTemplate, {
    verdict: result,
    roster_a: rosterA,
    roster_b: rosterB,
  });

  assert.ok(renderedHtml.includes('offline_fallback'), 'Le HTML injecte doit contenir le statut offline_fallback');
  assert.ok(renderedHtml.includes('Mode degrade actif'), 'Le HTML injecte doit contenir le texte alerte UI');

  return result;
}

module.exports = { testOllamaOfflineFallback };
