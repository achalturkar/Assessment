const token = localStorage.getItem("cw_admin_token");
if (!token) window.location.href = "admin-login.html";

document.getElementById("logoutBtn").addEventListener("click", () => {
  localStorage.removeItem("cw_admin_token");
  window.location.href = "admin-login.html";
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

/* ---- Tabs ---- */
document.querySelectorAll(".tabs button").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tabs button").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    const tab = btn.dataset.tab;
    document.getElementById("tab-users").style.display = tab === "users" ? "block" : "none";
    document.getElementById("tab-results").style.display = tab === "results" ? "block" : "none";
    if (tab === "results") loadResults();
  });
});

/* ---- Create candidate ---- */
document.getElementById("createUserForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const errEl = document.getElementById("createErr");
  const okEl = document.getElementById("createOk");
  errEl.textContent = "";
  okEl.textContent = "";

  const name = document.getElementById("uName").value.trim();
  const email = document.getElementById("uEmail").value.trim();
  const password = document.getElementById("uPassword").value;

  try {
    await api("/api/admin/users", { method: "POST", body: JSON.stringify({ name, email, password }) });
    okEl.textContent = `Candidate created. Share login details with ${email}.`;
    e.target.reset();
    loadUsers();
  } catch (err) {
    errEl.textContent = err.message;
  }
});

/* ---- Load candidates ---- */
async function loadUsers() {
  const users = await api("/api/admin/users");
  const body = document.getElementById("usersBody");
  body.innerHTML = users
    .map(
      (u) => `
    <tr>
      <td>${escapeHtml(u.name)}</td>
      <td>${escapeHtml(u.email)}</td>
      <td>${new Date(u.created_at).toLocaleDateString()}</td>
      <td>${u.completed_tests > 0 ? "Completed" : "Not started"}</td>
      <td><a class="link-btn" data-id="${u.id}" data-action="delete">Remove</a></td>
    </tr>`
    )
    .join("");

  body.querySelectorAll('[data-action="delete"]').forEach((el) => {
    el.addEventListener("click", async () => {
      if (!confirm("Remove this candidate? This cannot be undone.")) return;
      await api(`/api/admin/users/${el.dataset.id}`, { method: "DELETE" });
      loadUsers();
    });
  });
}

/* ---- Load results ---- */
async function loadResults() {
  const results = await api("/api/admin/results");
  const body = document.getElementById("resultsBody");
  body.innerHTML = results
    .map((r) => {
      const badgeClass =
        r.category.startsWith("Strong") ? "strong" : r.category.startsWith("Potential") ? "potential" : "limited";
      return `
    <tr>
      <td>${escapeHtml(r.user_name)}<br><span class="hint">${escapeHtml(r.user_email)}</span></td>
      <td>${r.overall_score}%</td>
      <td><span class="badge ${badgeClass}">${escapeHtml(r.category)}</span></td>
      <td>${new Date(r.created_at).toLocaleString()}${r.submitted_late ? " (late)" : ""}</td>
      <td><a class="link-btn" data-id="${r.id}" data-action="view">View breakdown</a></td>
    </tr>`;
    })
    .join("");

  body.querySelectorAll('[data-action="view"]').forEach((el) => {
    el.addEventListener("click", () => showResultModal(el.dataset.id));
  });
}

async function showResultModal(id) {
  const r = await api(`/api/admin/results/${id}`);
  const traitRows = Object.entries(r.trait_scores)
    .map(
      ([trait, pct]) => `
      <div class="trait-row">
        <div class="trait-name">${trait.replace(/_/g, " ")}</div>
        <div class="trait-bar-bg"><div class="trait-bar-fill" style="width:${pct}%"></div></div>
        <div class="trait-pct">${pct}%</div>
      </div>`
    )
    .join("");

  document.getElementById("modalRoot").innerHTML = `
    <div class="modal-overlay" id="overlay">
      <div class="modal">
        <span class="close" id="closeModal">&times;</span>
        <h2>${escapeHtml(r.user_name)}</h2>
        <p class="hint">${escapeHtml(r.user_email)} &middot; submitted ${new Date(r.created_at).toLocaleString()}</p>
        <p><strong>Overall score:</strong> ${r.overall_score}% &mdash; ${escapeHtml(r.category)}</p>
        <h2 style="margin-top:18px;">Trait Breakdown</h2>
        ${traitRows}
      </div>
    </div>`;

  document.getElementById("closeModal").addEventListener("click", () => {
    document.getElementById("modalRoot").innerHTML = "";
  });
  document.getElementById("overlay").addEventListener("click", (e) => {
    if (e.target.id === "overlay") document.getElementById("modalRoot").innerHTML = "";
  });
}

function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

loadUsers();
