require("dotenv").config();
const path = require("path");
const express = require("express");
const cors = require("cors");
const bcrypt = require("bcryptjs");
const db = require("./db");
const { signToken, requireUser, requireAdmin } = require("./auth");
const { scoreAssessment, quads, sjqs, quadById, sjqById } = require("./scoring");

const app = express();
const PORT = process.env.PORT || 4000;
const TEST_DURATION_MINUTES = Number(process.env.TEST_DURATION_MINUTES || 25);

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "..", "public")));

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// The bank is a fixed, hand-balanced set (every category appears the same number of
// times), so "randomized, no duplicates" means: shuffle item order within each block,
// shuffle block order, and shuffle the full set vs SJQ interleave. No two candidates see
// the questions in the same order, and nothing repeats because the full set is used once.
function buildAssessment() {
  const blocks = [
    ...quads.map((q) => ({
      type: "forced_choice",
      id: q.id,
      items: shuffle(q.items.map((i) => ({ id: i.id, text: i.text }))),
    })),
    ...sjqs.map((s) => ({
      type: "sjq",
      id: s.id,
      scenario: s.scenario,
      options: shuffle(s.options.map((o) => ({ id: o.id, text: o.text }))),
    })),
  ];
  return shuffle(blocks);
}

/* ---------------- ADMIN AUTH ---------------- */

app.post("/api/admin/login", (req, res) => {
  const { email, password } = req.body || {};
  const admin = db.prepare("SELECT * FROM admins WHERE email = ?").get(email);
  if (!admin || !bcrypt.compareSync(password || "", admin.password_hash)) {
    return res.status(401).json({ error: "Invalid email or password" });
  }
  const token = signToken({ id: admin.id, role: "admin" });
  res.json({ token, name: admin.name, email: admin.email });
});

/* ---------------- ADMIN: MANAGE USERS ---------------- */

app.post("/api/admin/users", requireAdmin, (req, res) => {
  const { name, email, password } = req.body || {};
  if (!name || !email || !password) {
    return res.status(400).json({ error: "name, email and password are required" });
  }
  const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
  if (existing) return res.status(409).json({ error: "A user with this email already exists" });

  const hash = bcrypt.hashSync(password, 10);
  const info = db
    .prepare(
      "INSERT INTO users (name, email, password_hash, created_by_admin_id) VALUES (?, ?, ?, ?)"
    )
    .run(name, email, hash, req.adminId);

  res.status(201).json({ id: info.lastInsertRowid, name, email });
});

app.get("/api/admin/users", requireAdmin, (req, res) => {
  const users = db
    .prepare(
      `SELECT u.id, u.name, u.email, u.created_at,
              (SELECT COUNT(*) FROM results r WHERE r.user_id = u.id) AS completed_tests
       FROM users u ORDER BY u.created_at DESC`
    )
    .all();
  res.json(users);
});

app.delete("/api/admin/users/:id", requireAdmin, (req, res) => {
  db.prepare("DELETE FROM users WHERE id = ?").run(req.params.id);
  res.json({ ok: true });
});

/* ---------------- ADMIN: RESULTS ---------------- */

app.get("/api/admin/results", requireAdmin, (req, res) => {
  const rows = db
    .prepare(
      `SELECT r.id, r.overall_score, r.category, r.submitted_late, r.created_at,
              u.id AS user_id, u.name AS user_name, u.email AS user_email
       FROM results r JOIN users u ON u.id = r.user_id
       ORDER BY r.created_at DESC`
    )
    .all();
  res.json(rows);
});

app.get("/api/admin/results/:id", requireAdmin, (req, res) => {
  const row = db
    .prepare(
      `SELECT r.*, u.name AS user_name, u.email AS user_email
       FROM results r JOIN users u ON u.id = r.user_id
       WHERE r.id = ?`
    )
    .get(req.params.id);
  if (!row) return res.status(404).json({ error: "Result not found" });
  res.json({
    ...row,
    answers: JSON.parse(row.answers),
    trait_scores: JSON.parse(row.trait_scores),
  });
});

/* ---------------- USER AUTH ---------------- */

app.post("/api/auth/login", (req, res) => {
  const { email, password } = req.body || {};
  const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
  if (!user || !bcrypt.compareSync(password || "", user.password_hash)) {
    return res.status(401).json({ error: "Invalid email or password" });
  }
  const token = signToken({ id: user.id, role: "user" });
  res.json({ token, name: user.name, email: user.email });
});

/* ---------------- USER: TEST FLOW ---------------- */

// Returns whether the user has an in-progress or completed session
app.get("/api/test/status", requireUser, (req, res) => {
  const completed = db
    .prepare("SELECT id, created_at FROM results WHERE user_id = ? ORDER BY created_at DESC LIMIT 1")
    .get(req.userId);
  if (completed) return res.json({ status: "completed", completedAt: completed.created_at });

  const session = db
    .prepare(
      "SELECT * FROM test_sessions WHERE user_id = ? AND status = 'in_progress' ORDER BY id DESC LIMIT 1"
    )
    .get(req.userId);
  if (!session) return res.json({ status: "not_started" });

  if (new Date(session.expires_at) < new Date()) {
    db.prepare("UPDATE test_sessions SET status = 'expired' WHERE id = ?").run(session.id);
    return res.json({ status: "not_started" });
  }

  const blocks = JSON.parse(session.question_ids); // column repurposed to hold full block structure
  res.json({ status: "in_progress", sessionId: session.id, expiresAt: session.expires_at, blocks });
});

// Starts a fresh randomized, timed session
app.post("/api/test/start", requireUser, (req, res) => {
  const completed = db.prepare("SELECT id FROM results WHERE user_id = ?").get(req.userId);
  if (completed) return res.status(409).json({ error: "You have already completed this assessment" });

  const existing = db
    .prepare("SELECT * FROM test_sessions WHERE user_id = ? AND status = 'in_progress'")
    .get(req.userId);
  if (existing && new Date(existing.expires_at) > new Date()) {
    return res.status(409).json({ error: "A session is already in progress. Refresh the test page." });
  }

  const blocks = buildAssessment();
  const startedAt = new Date();
  const expiresAt = new Date(startedAt.getTime() + TEST_DURATION_MINUTES * 60 * 1000);

  const info = db
    .prepare(
      "INSERT INTO test_sessions (user_id, question_ids, started_at, expires_at, status) VALUES (?, ?, ?, ?, 'in_progress')"
    )
    .run(req.userId, JSON.stringify(blocks), startedAt.toISOString(), expiresAt.toISOString());

  res.json({ sessionId: info.lastInsertRowid, expiresAt: expiresAt.toISOString(), blocks });
});

app.post("/api/test/submit", requireUser, (req, res) => {
  const { sessionId, forcedChoice, sjqAnswers } = req.body || {};
  const session = db
    .prepare("SELECT * FROM test_sessions WHERE id = ? AND user_id = ?")
    .get(sessionId, req.userId);
  if (!session) return res.status(404).json({ error: "Session not found" });
  if (session.status === "submitted") return res.status(409).json({ error: "Already submitted" });

  const blocks = JSON.parse(session.question_ids);
  const allowedQuadIds = new Set(blocks.filter((b) => b.type === "forced_choice").map((b) => b.id));
  const allowedSjqIds = new Set(blocks.filter((b) => b.type === "sjq").map((b) => b.id));

  const cleanFC = [];
  const seenFC = new Set();
  for (const a of forcedChoice || []) {
    if (!allowedQuadIds.has(a.quadId) || seenFC.has(a.quadId)) continue;
    const quad = quadById[a.quadId];
    const validIds = new Set(quad.items.map((i) => i.id));
    if (!validIds.has(a.mostId) || !validIds.has(a.leastId) || a.mostId === a.leastId) continue;
    seenFC.add(a.quadId);
    cleanFC.push({ quadId: a.quadId, mostId: a.mostId, leastId: a.leastId });
  }

  const cleanSJQ = [];
  const seenSJQ = new Set();
  for (const a of sjqAnswers || []) {
    if (!allowedSjqIds.has(a.sjqId) || seenSJQ.has(a.sjqId)) continue;
    const sjq = sjqById[a.sjqId];
    if (!sjq.options.some((o) => o.id === a.optionId)) continue;
    seenSJQ.add(a.sjqId);
    cleanSJQ.push({ sjqId: a.sjqId, optionId: a.optionId });
  }

  const late = new Date() > new Date(session.expires_at);
  const { categoryScores, overallScore, category } = scoreAssessment(cleanFC, cleanSJQ);

  db.prepare(
    "INSERT INTO results (session_id, user_id, answers, trait_scores, overall_score, category, submitted_late) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(
    session.id,
    req.userId,
    JSON.stringify({ forcedChoice: cleanFC, sjqAnswers: cleanSJQ }),
    JSON.stringify(categoryScores),
    overallScore,
    category,
    late ? 1 : 0
  );

  db.prepare("UPDATE test_sessions SET status = 'submitted', submitted_at = ? WHERE id = ?").run(
    new Date().toISOString(),
    session.id
  );

  res.json({ ok: true, submittedLate: late });
});

app.listen(PORT, () => {
  console.log(`Managerial assessment server running at http://localhost:${PORT}`);
});
