const token = localStorage.getItem("cw_user_token");
if (!token) window.location.href = "login.html";

let sessionId = null;
let expiresAt = null;
let timerInterval = null;

document.getElementById("logoutBtn").addEventListener("click", () => {
  localStorage.removeItem("cw_user_token");
  window.location.href = "login.html";
});

async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...(opts.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

function renderForcedChoice(block, index) {
  return `
    <div class="question-block" data-block-type="forced_choice" data-block-id="${block.id}">
      <div class="qtext">${index + 1}. Rank these statements as they apply to you at work.</div>
      <div class="hint" style="margin-bottom:10px;">Choose the one that's <strong>most</strong> like you and the one that's <strong>least</strong> like you.</div>
      <table class="fc-table">
        <thead>
          <tr><th style="width:60%;">Statement</th><th style="width:20%;text-align:center;">Most like me</th><th style="width:20%;text-align:center;">Least like me</th></tr>
        </thead>
        <tbody>
          ${block.items
            .map(
              (item) => `
            <tr>
              <td>${escapeHtml(item.text)}</td>
              <td style="text-align:center;"><input type="radio" name="most_${block.id}" value="${item.id}" required /></td>
              <td style="text-align:center;"><input type="radio" name="least_${block.id}" value="${item.id}" required /></td>
            </tr>`
            )
            .join("")}
        </tbody>
      </table>
    </div>`;
}

function renderSjq(block, index) {
  return `
    <div class="question-block" data-block-type="sjq" data-block-id="${block.id}">
      <div class="qtext">${index + 1}. ${escapeHtml(block.scenario)}</div>
      <div class="hint" style="margin-bottom:10px;">Choose the response you believe is most effective.</div>
      ${block.options
        .map(
          (opt) => `
        <label class="opt-row">
          <input type="radio" name="sjq_${block.id}" value="${opt.id}" required />
          <span>${escapeHtml(opt.text)}</span>
        </label>`
        )
        .join("")}
    </div>`;
}

function renderBlocks(blocks) {
  const container = document.getElementById("questionsContainer");
  container.innerHTML = blocks
    .map((b, i) => (b.type === "forced_choice" ? renderForcedChoice(b, i) : renderSjq(b, i)))
    .join("");

  // enforce that "most" and "least" can't be the same statement within a quad
  container.querySelectorAll('[data-block-type="forced_choice"]').forEach((el) => {
    const blockId = el.dataset.blockId;
    const mostInputs = el.querySelectorAll(`input[name="most_${blockId}"]`);
    const leastInputs = el.querySelectorAll(`input[name="least_${blockId}"]`);
    const sync = () => {
      const mostVal = el.querySelector(`input[name="most_${blockId}"]:checked`)?.value;
      const leastVal = el.querySelector(`input[name="least_${blockId}"]:checked`)?.value;
      leastInputs.forEach((li) => (li.disabled = mostVal !== undefined && li.value === mostVal));
      mostInputs.forEach((mi) => (mi.disabled = leastVal !== undefined && mi.value === leastVal));
    };
    mostInputs.forEach((i) => i.addEventListener("change", sync));
    leastInputs.forEach((i) => i.addEventListener("change", sync));
  });
}

function startClock() {
  clearInterval(timerInterval);
  timerInterval = setInterval(() => {
    const remainingMs = new Date(expiresAt).getTime() - Date.now();
    if (remainingMs <= 0) {
      clearInterval(timerInterval);
      document.getElementById("clock").textContent = "00:00";
      submitAnswers(true);
      return;
    }
    const totalSec = Math.floor(remainingMs / 1000);
    const m = String(Math.floor(totalSec / 60)).padStart(2, "0");
    const s = String(totalSec % 60).padStart(2, "0");
    const clockEl = document.getElementById("clock");
    clockEl.textContent = `${m}:${s}`;
    clockEl.classList.toggle("low", totalSec < 60);
  }, 250);
}

function showTestScreen() {
  document.getElementById("preScreen").style.display = "none";
  document.getElementById("testScreen").style.display = "block";
}

function collectAnswers() {
  const forcedChoice = [];
  document.querySelectorAll('[data-block-type="forced_choice"]').forEach((el) => {
    const blockId = el.dataset.blockId;
    const most = el.querySelector(`input[name="most_${blockId}"]:checked`)?.value;
    const least = el.querySelector(`input[name="least_${blockId}"]:checked`)?.value;
    if (most && least) forcedChoice.push({ quadId: blockId, mostId: most, leastId: least });
  });

  const sjqAnswers = [];
  document.querySelectorAll('[data-block-type="sjq"]').forEach((el) => {
    const blockId = el.dataset.blockId;
    const chosen = el.querySelector(`input[name="sjq_${blockId}"]:checked`)?.value;
    if (chosen) sjqAnswers.push({ sjqId: blockId, optionId: chosen });
  });

  return { forcedChoice, sjqAnswers };
}

async function submitAnswers(auto = false) {
  const errEl = document.getElementById("testErr");
  errEl.textContent = "";
  const { forcedChoice, sjqAnswers } = collectAnswers();

  if (!auto) {
    const totalBlocks = document.querySelectorAll(".question-block").length;
    const answered = forcedChoice.length + sjqAnswers.length;
    if (answered < totalBlocks) {
      errEl.textContent = `Please complete every question before submitting (${answered}/${totalBlocks} answered).`;
      return;
    }
  }

  document.getElementById("submitBtn").disabled = true;
  try {
    clearInterval(timerInterval);
    await api("/api/test/submit", {
      method: "POST",
      body: JSON.stringify({ sessionId, forcedChoice, sjqAnswers }),
    });
    window.location.href = "result.html";
  } catch (err) {
    errEl.textContent = err.message;
    document.getElementById("submitBtn").disabled = false;
  }
}

document.getElementById("submitBtn").addEventListener("click", () => submitAnswers(false));

document.getElementById("startBtn").addEventListener("click", async () => {
  const errEl = document.getElementById("preErr");
  errEl.textContent = "";
  try {
    const data = await api("/api/test/start", { method: "POST" });
    sessionId = data.sessionId;
    expiresAt = data.expiresAt;
    renderBlocks(data.blocks);
    showTestScreen();
    startClock();
  } catch (err) {
    errEl.textContent = err.message;
  }
});

(async function init() {
  try {
    const status = await api("/api/test/status");
    if (status.status === "completed") {
      window.location.href = "result.html";
    } else if (status.status === "in_progress") {
      sessionId = status.sessionId;
      expiresAt = status.expiresAt;
      renderBlocks(status.blocks);
      showTestScreen();
      startClock();
    }
  } catch {
    localStorage.removeItem("cw_user_token");
    window.location.href = "login.html";
  }
})();
