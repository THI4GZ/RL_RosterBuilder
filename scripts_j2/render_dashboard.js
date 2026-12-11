/**
 * scripts_j2/render_dashboard.js — Tickets [Q4-01] & [Q4-02]
 * Injecte le contrat JSON Ollama + les donnees des Rosters A et B dans le DOM
 * (cote navigateur) ou genere un rapport HTML pre-rempli (cote Node.js / n8n).
 */

(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.RLDashboard = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatNumber(n) {
    const num = Number(n);
    if (!Number.isFinite(num)) return '0';
    return num.toLocaleString('fr-FR');
  }

  function getRoleClass(roleLabel) {
    const r = String(roleLabel || '').toLowerCase();
    if (r.includes('1st') || r.includes('striker')) return 'role-striker';
    if (r.includes('3rd') || r.includes('anchor')) return 'role-anchor';
    return 'role-playmaker';
  }

  /**
   * Construit le HTML d'une carte joueur detaillee (TRN + metriques 3v3 + comportement).
   */
  function buildPlayerCardHtml(player, roleFitLabel, accentClass) {
    const comp = player.comportement || {};
    const trn = player.stats_trn || {};
    const m3 = player.metrics_3v3 || {};
    const roleText = roleFitLabel || player.role || '2nd Man Playmaker';
    const isDuplicate = String(roleText).toLowerCase().includes('doublon');
    const roleClass = getRoleClass(roleText);

    return `
      <article class="player-card ${accentClass}">
        <div class="player-header">
          <div>
            <h4 class="player-name">${escapeHtml(player.pseudo)}</h4>
            <div class="player-mmr">${formatNumber(player.mmr)} MMR</div>
          </div>
          <span class="role-badge ${roleClass} ${isDuplicate ? 'role-duplicate' : ''}">
            ${escapeHtml(roleText)}
          </span>
        </div>

        <div class="behavior-row">
          <span>Sang-froid <strong>${escapeHtml(comp.sang_froid ?? '-')}/10</strong></span>
          <span>Comm <strong>${escapeHtml(comp.communication ?? '-')}/10</strong></span>
          <span>Agressivite <strong>${escapeHtml(comp.agressivite ?? '-')}/10</strong></span>
        </div>

        <div class="stats-section-title">RL Tracker (TRN)</div>
        <div class="stats-grid-4">
          <div class="stat-pill"><span>Wins</span><strong>${formatNumber(trn.wins)}</strong></div>
          <div class="stat-pill"><span>Goals</span><strong>${formatNumber(trn.goals)}</strong></div>
          <div class="stat-pill"><span>Shots</span><strong>${formatNumber(trn.shots)}</strong></div>
          <div class="stat-pill"><span>Goal Ratio</span><strong>${escapeHtml(trn.goal_ratio)}%</strong></div>
          <div class="stat-pill"><span>Assists</span><strong>${formatNumber(trn.assists)}</strong></div>
          <div class="stat-pill"><span>Saves</span><strong>${formatNumber(trn.saves)}</strong></div>
          <div class="stat-pill"><span>MVPs</span><strong>${formatNumber(trn.mvps)}</strong></div>
          <div class="stat-pill"><span>TRN Score</span><strong>${formatNumber(trn.trn_score)}</strong></div>
        </div>

        <div class="stats-section-title">Metriques 3v3</div>
        <div class="stats-grid-3">
          <div class="stat-pill"><span>GPG</span><strong>${escapeHtml(m3.gpg)}</strong></div>
          <div class="stat-pill"><span>APG</span><strong>${escapeHtml(m3.apg)}</strong></div>
          <div class="stat-pill"><span>SPG</span><strong>${escapeHtml(m3.spg)}</strong></div>
          <div class="stat-pill"><span>Boost/min</span><strong>${escapeHtml(m3.boost_per_min)}</strong></div>
          <div class="stat-pill"><span>Demos</span><strong>${escapeHtml(m3.demos_per_game)}</strong></div>
          <div class="stat-pill"><span>Clears</span><strong>${escapeHtml(m3.clears_per_game)}</strong></div>
        </div>
      </article>
    `;
  }

  /**
   * Injecte le verdict JSON Ollama et les deux rosters dans le DOM du dashboard.
   */
  function renderToDom(doc, payload) {
    if (!doc || !payload) return;

    const verdict = payload.verdict || payload;
    const rosterA = payload.roster_a || [];
    const rosterB = payload.roster_b || [];

    // Alerte mode degrade / Ollama offline
    const alertBox = doc.getElementById('ollama-alert-banner');
    if (alertBox) {
      if (verdict.alert_banner || verdict.ollama_status === 'offline_fallback') {
        alertBox.textContent = verdict.alert_banner || 'Alerte : Ollama hors ligne — resultats en mode deterministe.';
        alertBox.classList.remove('hidden');
      } else {
        alertBox.classList.add('hidden');
      }
    }

    // Jauges de synergie /100
    const scoreA = Math.max(0, Math.min(100, Number(verdict.synergy_score_a) || 0));
    const scoreB = Math.max(0, Math.min(100, Number(verdict.synergy_score_b) || 0));

    const elScoreA = doc.getElementById('score-a-val');
    const elBarA = doc.getElementById('score-a-bar');
    if (elScoreA) elScoreA.textContent = `${scoreA}/100`;
    if (elBarA) elBarA.style.width = `${scoreA}%`;

    const elScoreB = doc.getElementById('score-b-val');
    const elBarB = doc.getElementById('score-b-bar');
    if (elScoreB) elScoreB.textContent = `${scoreB}/100`;
    if (elBarB) elBarB.style.width = `${scoreB}%`;

    // Cartes joueurs Roster A & B
    const rolesA = (verdict.roles_fit && verdict.roles_fit.roster_a) || [];
    const rolesB = (verdict.roles_fit && verdict.roles_fit.roster_b) || [];

    const containerA = doc.getElementById('roster-a-cards');
    if (containerA) {
      containerA.innerHTML = rosterA
        .map((p, idx) => buildPlayerCardHtml(p, rolesA[idx], 'card-roster-a'))
        .join('');
    }

    const containerB = doc.getElementById('roster-b-cards');
    if (containerB) {
      containerB.innerHTML = rosterB
        .map((p, idx) => buildPlayerCardHtml(p, rolesB[idx], 'card-roster-b'))
        .join('');
    }

    // Bandeau Verdict Ollama
    const winnerBadge = doc.getElementById('verdict-winner-badge');
    const winProbEl = doc.getElementById('verdict-win-prob');
    const summaryEl = doc.getElementById('verdict-summary');
    const gapEl = doc.getElementById('verdict-tactical-gap');

    const winner = verdict.winner === 'B' ? 'B' : 'A';
    const winProb = winner === 'A'
      ? (Number(verdict.win_prob_a) || 50)
      : (100 - (Number(verdict.win_prob_a) || 50));

    if (winnerBadge) winnerBadge.textContent = `VAINQUEUR : ROSTER ${winner}`;
    if (winProbEl) winProbEl.textContent = `Probabilite victoire : ${winProb}%`;
    if (summaryEl) summaryEl.textContent = verdict.verdict_summary || '';
    if (gapEl) gapEl.textContent = verdict.tactical_gap || '';

    // 3 Win Conditions tactiques
    const wcList = doc.getElementById('win-conditions-list');
    if (wcList) {
      const wcs = Array.isArray(verdict.win_conditions) ? verdict.win_conditions : [];
      wcList.innerHTML = wcs
        .map((item, idx) => `<li><span class="wc-index">0${idx + 1}</span><span>${escapeHtml(item)}</span></li>`)
        .join('');
    }

    // Section Recrutement Staff
    const rec = verdict.recrutement || {};
    const contractEl = doc.getElementById('recrutement-contrat');
    const questionsEl = doc.getElementById('recrutement-questions');
    const refusalEl = doc.getElementById('recrutement-refus');

    if (contractEl) contractEl.textContent = rec.proposition_contrat || '';
    if (questionsEl) {
      const qs = Array.isArray(rec.questions_entretien) ? rec.questions_entretien : [];
      questionsEl.innerHTML = qs.map((q) => `<li>${escapeHtml(q)}</li>`).join('');
    }
    if (refusalEl) refusalEl.textContent = rec.message_refus || '';
  }

  /**
   * Cote Node.js / n8n : injecte un payload JSON dans le template HTML et retourne le HTML final.
   */
  function injectPayloadIntoHtml(htmlTemplate, payload) {
    const serialized = JSON.stringify(payload, null, 2).replace(/<\/script>/gi, '<\\/script>');
    const markerRegex = /(<script\s+id="rl-initial-payload"\s+type="application\/json">)[\s\S]*?(<\/script>)/i;
    if (!markerRegex.test(htmlTemplate)) {
      throw new Error('Balise #rl-initial-payload introuvable dans le template HTML.');
    }
    // Remplacement par fonction : les sequences "$" d un verdict Ollama ($1, $$, $&...)
    // ne doivent pas etre interpretees comme des references de capture.
    return htmlTemplate.replace(markerRegex, (match, openTag, closeTag) => `${openTag}\n${serialized}\n${closeTag}`);
  }

  return {
    escapeHtml,
    buildPlayerCardHtml,
    renderToDom,
    injectPayloadIntoHtml,
  };
});
