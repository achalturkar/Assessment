const quads = require("../data/forced_choice_quads.json");
const sjqs = require("../data/sjq.json");

// Lookup maps
const itemToCategory = {}; // forced-choice item id -> category
const quadById = {};
for (const q of quads) {
  quadById[q.id] = q;
  for (const item of q.items) itemToCategory[item.id] = item.category;
}
const sjqById = Object.fromEntries(sjqs.map((s) => [s.id, s]));

// Determine scoring bounds per category from the fixed item set (computed once, not hardcoded,
// so this stays correct if the question banks are edited later).
function computeBounds() {
  const bounds = {};
  const ensure = (cat) => (bounds[cat] ||= { max: 0, min: 0 });

  for (const q of quads) {
    for (const item of q.items) {
      const b = ensure(item.category);
      b.max += 1; // best case: always chosen "most like me"
      b.min -= 1; // worst case: always chosen "least like me"
    }
  }
  for (const s of sjqs) {
    const scores = s.options.map((o) => o.score);
    const b = ensure(s.category);
    b.max += Math.max(...scores);
    b.min += Math.min(...scores);
  }
  return bounds;
}
const BOUNDS = computeBounds();

/**
 * forcedChoice: [{ quadId, mostId, leastId }]
 * sjqAnswers:   [{ sjqId, optionId }]
 */
function scoreAssessment(forcedChoice, sjqAnswers) {
  const raw = {}; // category -> accumulated points
  const bump = (cat, amount) => {
    raw[cat] = (raw[cat] || 0) + amount;
  };

  for (const { quadId, mostId, leastId } of forcedChoice || []) {
    const quad = quadById[quadId];
    if (!quad) continue;
    const validIds = new Set(quad.items.map((i) => i.id));
    if (!validIds.has(mostId) || !validIds.has(leastId) || mostId === leastId) continue;
    bump(itemToCategory[mostId], 1);
    bump(itemToCategory[leastId], -1);
  }

  for (const { sjqId, optionId } of sjqAnswers || []) {
    const sjq = sjqById[sjqId];
    if (!sjq) continue;
    const option = sjq.options.find((o) => o.id === optionId);
    if (!option) continue;
    bump(sjq.category, option.score);
  }

  const categoryScores = {};
  for (const [cat, bound] of Object.entries(BOUNDS)) {
    const value = raw[cat] || bound.min; // unanswered categories score at the floor
    const range = bound.max - bound.min || 1;
    categoryScores[cat] = Math.round(((value - bound.min) / range) * 100);
  }

  const values = Object.values(categoryScores);
  const overallScore = values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : 0;

  let category;
  if (overallScore >= 75) category = "Strong Fit for Managerial Role";
  else if (overallScore >= 60) category = "Potential Fit – Development Recommended";
  else category = "Limited Fit at Present";

  return { categoryScores, overallScore, category };
}

module.exports = { scoreAssessment, quads, sjqs, quadById, sjqById, itemToCategory };
