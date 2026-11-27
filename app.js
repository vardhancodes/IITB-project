const C = window.APP_CONFIG;
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const CATS = ["Bags", "Electronics", "ID & Cards", "Keys", "Books & Notes", "Bottles", "Clothing", "Other"];

let session = JSON.parse(localStorage.getItem("lf_session") || "null");
let mode = "signin";
let contactId = null;

/* ---------- Cognito (plain REST, no SDK needed) ---------- */
async function cognito(target, body) {
  const r = await fetch(`https://cognito-idp.${C.region}.amazonaws.com/`, {
    method: "POST",
    headers: { "Content-Type": "application/x-amz-json-1.1", "X-Amz-Target": `AWSCognitoIdentityProviderService.${target}` },
    body: JSON.stringify(body)
  });
  const d = await r.json();
  if (!r.ok) throw new Error((d.message || d.__type || "Auth error").replace("PreSignUp failed with error ", ""));
  return d;
}

function saveSession() { localStorage.setItem("lf_session", JSON.stringify(session)); }

async function signIn(email, password) {
  const d = await cognito("InitiateAuth", {
    AuthFlow: "USER_PASSWORD_AUTH", ClientId: C.clientId,
    AuthParameters: { USERNAME: email, PASSWORD: password }
  });
  const a = d.AuthenticationResult;
  session = { email, idToken: a.IdToken, refreshToken: a.RefreshToken };
  saveSession();
  showApp();
}

async function refresh() {
  try {
    const d = await cognito("InitiateAuth", {
      AuthFlow: "REFRESH_TOKEN_AUTH", ClientId: C.clientId,
      AuthParameters: { REFRESH_TOKEN: session.refreshToken }
    });
    session.idToken = d.AuthenticationResult.IdToken;
    saveSession();
    return true;
  } catch { return false; }
}

function logout() {
  session = null;
  localStorage.removeItem("lf_session");
  $("#app").hidden = true; $("#userbar").hidden = true; $("#auth").hidden = false;
  setMode("signin");
}

async function api(path, method = "GET", body) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await fetch(C.apiUrl + path, {
      method,
      headers: { Authorization: session.idToken, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined
    });
    if (r.status === 401) {
      if (attempt === 0 && await refresh()) continue;
      logout();
      throw new Error("Session expired, please sign in again");
    }
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || d.message || "Request failed");
    return d;
  }
}

/* ---------- Auth UI ---------- */
function setMode(m) {
  mode = m;
  $("#authTitle").textContent = { signin: "Sign in", signup: "Create account", confirm: "Verify your email" }[m];
  $("#authBtn").textContent = { signin: "Sign in", signup: "Sign up", confirm: "Verify" }[m];
  $("#code").hidden = m !== "confirm";
  $("#password").hidden = m === "confirm";
  $("#toggleAuth").textContent = m === "signin" ? "New here? Create an account" : "Have an account? Sign in";
  $("#authMsg").textContent = "";
}

$("#toggleAuth").onclick = e => { e.preventDefault(); setMode(mode === "signin" ? "signup" : "signin"); };

$("#authBtn").onclick = async () => {
  const email = $("#email").value.trim().toLowerCase(), password = $("#password").value;
  const msg = $("#authMsg"); msg.textContent = "";
  $("#authBtn").disabled = true;
  try {
    if (mode === "signup") {
      await cognito("SignUp", { ClientId: C.clientId, Username: email, Password: password });
      setMode("confirm"); $("#authMsg").textContent = "We emailed you a verification code.";
    } else if (mode === "confirm") {
      await cognito("ConfirmSignUp", { ClientId: C.clientId, Username: email, ConfirmationCode: $("#code").value.trim() });
      await signIn(email, password);
    } else {
      await signIn(email, password);
    }
  } catch (e) { msg.textContent = e.message; }
  $("#authBtn").disabled = false;
};

$("#logout").onclick = logout;

/* ---------- App ---------- */
function showApp() {
  $("#auth").hidden = true; $("#app").hidden = false; $("#userbar").hidden = false;
  $("#who").textContent = session.email;
  loadBrowse();
}

document.querySelectorAll(".tabbtn").forEach(b => b.onclick = () => {
  document.querySelectorAll(".tabbtn").forEach(x => x.classList.toggle("active", x === b));
  document.querySelectorAll(".tab").forEach(t => t.hidden = t.id !== b.dataset.tab);
  if (b.dataset.tab === "browse") loadBrowse();
  if (b.dataset.tab === "mine") loadMine();
});

const ago = ts => {
  const m = Math.max(1, Math.round((Date.now() / 1000 - ts) / 60));
  return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};

function card(i) {
  const action = i.status !== "OPEN" ? `<p class="muted">✅ Closed</p>`
    : i.mine ? `<button data-claim="${esc(i.itemId)}">Mark as returned</button>`
    : `<button data-contact="${esc(i.itemId)}">${i.type === "FOUND" ? "This is mine" : "I found it"}</button>`;
  return `<article class="item ${i.status === "CLAIMED" ? "done" : ""}">
    ${i.imageUrl ? `<img src="${esc(i.imageUrl)}" alt="" loading="lazy">` : `<div class="noimg">📦</div>`}
    <div class="body">
      <span class="tag ${esc(i.type)}">${esc(i.type)}</span>
      <h3>${esc(i.title)}</h3>
      <p>${esc(i.description)}</p>
      <p class="muted">📍 ${esc(i.location || "—")} · ${esc(i.category || "")} · ${ago(i.createdAt)}</p>
      <div>${(i.labels || []).slice(0, 4).map(l => `<span class="chip">${esc(l)}</span>`).join("")}</div>
      ${action}
    </div></article>`;
}

async function fill(el, path) {
  el.innerHTML = `<p class="empty">Loading...</p>`;
  try {
    const items = await api(path);
    el.innerHTML = items.length ? items.map(card).join("") : `<p class="empty">Nothing here yet.</p>`;
  } catch (e) { el.innerHTML = `<p class="empty">${esc(e.message)}</p>`; }
}

function loadBrowse() {
  const p = new URLSearchParams();
  if ($("#q").value.trim()) p.set("q", $("#q").value.trim());
  if ($("#typeFilter").value) p.set("type", $("#typeFilter").value);
  return fill($("#grid"), "/items?" + p);
}
const loadMine = () => fill($("#myGrid"), "/my-items");

$("#searchBtn").onclick = loadBrowse;
$("#q").onkeydown = e => { if (e.key === "Enter") loadBrowse(); };
$("#typeFilter").onchange = loadBrowse;

document.addEventListener("click", async e => {
  const claim = e.target.dataset?.claim, contact = e.target.dataset?.contact;
  if (claim) {
    if (!confirm("Mark this post as returned/resolved?")) return;
    try { await api(`/items/${claim}/claim`, "PATCH"); loadMine(); loadBrowse(); } catch (err) { alert(err.message); }
  }
  if (contact) { contactId = contact; $("#contactMsg").value = ""; $("#contactStatus").textContent = ""; $("#contactDlg").showModal(); }
});

$("#cancelContact").onclick = () => $("#contactDlg").close();
$("#sendContact").onclick = async () => {
  const st = $("#contactStatus"); st.className = "msg"; st.textContent = "";
  try {
    await api(`/items/${contactId}/contact`, "POST", { message: $("#contactMsg").value });
    st.className = "msg ok"; st.textContent = "Sent! They will reply to your email.";
    setTimeout(() => $("#contactDlg").close(), 1500);
  } catch (err) { st.textContent = err.message; }
};

/* ---------- Report form ---------- */
$("#category").innerHTML = CATS.map(c => `<option>${esc(c)}</option>`).join("");
document.querySelectorAll('input[name="type"]').forEach(r => r.onchange = () => {
  $("#secretDetail").hidden = document.querySelector('input[name="type"]:checked').value !== "FOUND";
});

function toJpeg(file, max = 1024) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas");
      c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      c.toBlob(b => b ? res(b) : rej(new Error("Image error")), "image/jpeg", 0.82);
    };
    img.onerror = () => rej(new Error("Could not read that image"));
    img.src = URL.createObjectURL(file);
  });
}

$("#reportForm").onsubmit = async e => {
  e.preventDefault();
  const form = e.target, fd = new FormData(form), msg = $("#reportMsg"), btn = $("#submitBtn");
  msg.className = "msg"; msg.textContent = ""; btn.disabled = true;
  try {
    let imageKey = "";
    const file = fd.get("photo");
    if (file && file.size) {
      const blob = await toJpeg(file);
      const up = await api("/upload-url", "POST");
      const r = await fetch(up.uploadUrl, { method: "PUT", headers: { "Content-Type": "image/jpeg" }, body: blob });
      if (!r.ok) throw new Error("Photo upload failed");
      imageKey = up.imageKey;
    }
    await api("/items", "POST", {
      type: fd.get("type"), title: fd.get("title"), description: fd.get("description"),
      location: fd.get("location"), category: fd.get("category"),
      secretDetail: fd.get("type") === "FOUND" ? fd.get("secretDetail") : "", imageKey
    });
    form.reset(); $("#secretDetail").hidden = true;
    msg.className = "msg ok"; msg.textContent = "Posted! We'll email you if a match appears.";
  } catch (err) { msg.textContent = err.message; }
  btn.disabled = false;
};

/* ---------- Boot ---------- */
if (C.allowedDomain) $("#domainHint").textContent = `Use your @${C.allowedDomain} email.`;
setMode("signin");
if (session) showApp();
