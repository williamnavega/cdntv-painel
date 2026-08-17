let token = localStorage.getItem("cdnMonitorToken");
let currentUser = JSON.parse(localStorage.getItem("cdnMonitorUser") || "null");
let page = 1;
let charts = {};
let pendingPhoneLogin = "";
let pendingResetToken = "";
let currentM3uBulkJobId = "";
let attentionAutoRefreshTimer = null;
let attentionLoading = false;
let nocOscillationPage = 1;
let nocReliabilityPage = 1;
let nocOscillationRows = [];
let nocReliabilityRows = [];
let currentCdnMigrationJobId = "";
let cdnMigrationProgressTimer = null;
let currentStreamNormalizerJobId = "";
let currentStreamNormalizerApplyJobId = "";
let streamNormalizerTimer = null;
let channelSearchTimer = null;
const selectedSwapChannels = new Map();
const rememberedEmail = localStorage.getItem("cdnMonitorRememberedEmail") || "";
const adminRoutes = new Set(["settings", "users", "m3u", "streamSwap", "cdnMigration", "audit", "cdnAuth", "bridge", "devices", "cdnResources", "smartOrganizer"]);
const roleLabels = { admin: "Administrador", operator: "Operador", viewer: "Somente visualização" };
const themeStorageKey = "cdnMonitorTheme";
const validThemes = new Set(["light", "dark"]);
const dashboardBlocks = {
  kpis: { elementId: "dashboardKpis", buttonId: "toggleKpis", hideText: "KPIs", showText: "KPIs ocultos" },
  charts: { elementId: "dashboardCharts", buttonId: "toggleCharts", hideText: "Gráficos", showText: "Gráficos ocultos" },
  details: { elementId: "dashboardDetails", buttonId: "toggleDetails", hideText: "Detalhes", showText: "Detalhes ocultos" }
};
applyTheme(getStoredTheme(), { persist: false, refreshCharts: false });

const api = async (path, options = {}) => {
  const response = await fetch(path, {
    ...options,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...(options.headers || {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 || data.error === "Sessao invalida") {
    localStorage.removeItem("cdnMonitorToken");
    localStorage.removeItem("cdnMonitorUser");
    token = null;
    currentUser = null;
    showLogin();
    loginError.textContent = "Sessão expirada. Entre novamente.";
    throw new Error("Sessão expirada. Entre novamente.");
  }
  if (!response.ok) throw new Error(data.error || "Erro na API");
  return data;
};

function showApp() {
  document.getElementById("loginView").classList.add("hidden");
  document.getElementById("appView").classList.remove("hidden");
  applySidebarState();
  applyDashboardVisibility();
  document.getElementById("userBadge").textContent = currentUser.name || currentUser.email;
  document.getElementById("profileButton").title = `${currentUser.email} · ${roleLabels[currentUser.role] || currentUser.role}`;
  document.querySelectorAll("[data-admin-only]").forEach((el) => el.style.display = currentUser.role === "admin" ? "" : "none");
  document.getElementById("collectNow").style.display = currentUser.role === "admin" ? "" : "none";
  if (window.lucide) lucide.createIcons();
  route();
}

function showLogin() {
  document.getElementById("loginView").classList.remove("hidden");
  document.getElementById("appView").classList.add("hidden");
}

document.getElementById("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const body = JSON.stringify({ email: email.value, password: password.value });
    const response = await fetch("/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Login inválido");
    token = data.token;
    currentUser = data.user;
    localStorage.setItem("cdnMonitorToken", token);
    localStorage.setItem("cdnMonitorUser", JSON.stringify(currentUser));
    if (rememberLogin.checked) {
      localStorage.setItem("cdnMonitorRememberedEmail", email.value.trim());
    } else {
      localStorage.removeItem("cdnMonitorRememberedEmail");
    }
    showApp();
  } catch (error) {
    loginError.textContent = error.message;
  }
});

if (rememberedEmail) {
  email.value = rememberedEmail;
  rememberLogin.checked = true;
}

passwordLoginTab.onclick = () => {
  showLoginMode("password");
};

phoneLoginTab.onclick = () => {
  showLoginMode("phone");
};

forgotLoginTab.onclick = () => showLoginMode("forgot");
registerLoginTab.onclick = () => showLoginMode("register");
forgotPasswordShortcut.onclick = () => {
  forgotEmail.value = email.value || localStorage.getItem("cdnMonitorRememberedEmail") || "";
  showLoginMode("forgot");
};

function showLoginMode(mode) {
  passwordLoginTab.classList.toggle("active", mode === "password");
  phoneLoginTab.classList.toggle("active", mode === "phone");
  forgotLoginTab.classList.toggle("active", mode === "forgot");
  registerLoginTab.classList.toggle("active", mode === "register");
  loginForm.classList.toggle("hidden", mode !== "password");
  phoneLoginForm.classList.toggle("hidden", mode !== "phone");
  codeLoginForm.classList.add("hidden");
  forgotPasswordForm.classList.toggle("hidden", mode !== "forgot");
  resetPasswordForm.classList.toggle("hidden", mode !== "reset");
  registerRequestForm.classList.toggle("hidden", mode !== "register");
}

phoneLoginForm.onsubmit = async (event) => {
  event.preventDefault();
  phoneLoginMessage.textContent = "";
  pendingPhoneLogin = loginPhone.value;
  try {
    const response = await fetch("/api/auth/request-code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: pendingPhoneLogin })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Falha ao enviar código");
    phoneLoginForm.classList.add("hidden");
    codeLoginForm.classList.remove("hidden");
    codeLoginMessage.textContent = data.message || "Código enviado.";
    loginCode.focus();
  } catch (error) {
    phoneLoginMessage.textContent = error.message;
  }
};

codeLoginForm.onsubmit = async (event) => {
  event.preventDefault();
  try {
    const response = await fetch("/api/auth/verify-code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: pendingPhoneLogin, code: loginCode.value })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Código inválido");
    token = data.token;
    currentUser = data.user;
    localStorage.setItem("cdnMonitorToken", token);
    localStorage.setItem("cdnMonitorUser", JSON.stringify(currentUser));
    showApp();
  } catch (error) {
    codeLoginMessage.textContent = error.message;
  }
};

backToPhone.onclick = () => {
  codeLoginForm.classList.add("hidden");
  phoneLoginForm.classList.remove("hidden");
  loginCode.value = "";
  codeLoginMessage.textContent = "";
};

forgotPasswordForm.onsubmit = async (event) => {
  event.preventDefault();
  forgotPasswordMessage.textContent = "";
  try {
    const response = await fetch("/api/auth/forgot-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: forgotEmail.value })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Falha ao enviar e-mail");
    forgotPasswordMessage.textContent = data.message || "Verifique seu e-mail.";
  } catch (error) {
    forgotPasswordMessage.textContent = error.message;
  }
};

resetPasswordForm.onsubmit = async (event) => {
  event.preventDefault();
  resetPasswordMessage.textContent = "";
  if (resetNewPassword.value !== resetConfirmPassword.value) {
    resetPasswordMessage.textContent = "A confirmação não confere.";
    return;
  }
  try {
    const response = await fetch("/api/auth/reset-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: pendingResetToken, newPassword: resetNewPassword.value })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Falha ao alterar senha");
    resetPasswordForm.reset();
    resetPasswordMessage.textContent = "Senha alterada. Faça login com a nova senha.";
    setTimeout(() => showLoginMode("password"), 1200);
  } catch (error) {
    resetPasswordMessage.textContent = error.message;
  }
};

registerRequestForm.onsubmit = async (event) => {
  event.preventDefault();
  registerRequestMessage.textContent = "";
  try {
    const response = await fetch("/api/auth/register-request", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: registerName.value,
        email: registerEmail.value,
        phone: registerPhone.value,
        requestedRole: registerRole.value,
        password: registerPassword.value || undefined
      })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Falha ao solicitar acesso");
    registerRequestForm.reset();
    registerRequestMessage.textContent = data.message || "Solicitação enviada.";
  } catch (error) {
    registerRequestMessage.textContent = error.message;
  }
};

document.getElementById("logout").onclick = () => {
  localStorage.removeItem("cdnMonitorToken");
  localStorage.removeItem("cdnMonitorUser");
  token = null;
  currentUser = null;
  showLogin();
};

profileButton.onclick = () => {
  location.hash = "profile";
  setTimeout(route, 0);
};

changePasswordShortcut.onclick = () => {
  location.hash = "profile";
  setTimeout(() => {
    route();
    setTimeout(() => passwordForm.currentPassword?.focus(), 150);
  }, 0);
};

sidebarToggle.onclick = () => {
  const collapsed = !appView.classList.contains("sidebar-collapsed");
  localStorage.setItem("cdnMonitorSidebarCollapsed", collapsed ? "true" : "false");
  applySidebarState();
};

const mobileSidebarToggleButton = document.getElementById("mobileSidebarToggle");
const mobileSidebarBackdropButton = document.getElementById("mobileSidebarBackdrop");

function setMobileSidebar(open) {
  const nextOpen = Boolean(open);
  appView.classList.toggle("mobile-sidebar-open", nextOpen);
  mobileSidebarToggleButton?.setAttribute("aria-expanded", nextOpen ? "true" : "false");
  mobileSidebarToggleButton?.setAttribute("aria-label", nextOpen ? "Fechar menu" : "Abrir menu");
  if (mobileSidebarToggleButton) mobileSidebarToggleButton.title = nextOpen ? "Fechar menu" : "Abrir menu";
}

mobileSidebarToggleButton?.addEventListener("click", () => {
  setMobileSidebar(!appView.classList.contains("mobile-sidebar-open"));
});
mobileSidebarBackdropButton?.addEventListener("click", () => setMobileSidebar(false));

toggleKpis.onclick = () => toggleDashboardBlock("kpis");
toggleCharts.onclick = () => toggleDashboardBlock("charts");
toggleDetails.onclick = () => toggleDashboardBlock("details");
showDashboardAll.onclick = () => {
  localStorage.setItem("cdnMonitorDashboardHidden", JSON.stringify({}));
  applyDashboardVisibility();
};
if (typeof dashboardRefresh !== "undefined") {
  dashboardRefresh.onclick = () => loadDashboard();
}
const themeToggleButton = document.getElementById("themeToggle");
if (themeToggleButton) {
  themeToggleButton.onclick = () => {
    const nextTheme = document.body.classList.contains("theme-dark") ? "light" : "dark";
    applyTheme(nextTheme, { persist: true, refreshCharts: true });
  };
}

function getStoredTheme() {
  const stored = localStorage.getItem(themeStorageKey);
  if (validThemes.has(stored)) return stored;
  return "dark";
}

function applyTheme(theme, options = {}) {
  const normalized = validThemes.has(theme) ? theme : "dark";
  const persist = options.persist !== false;
  document.body.classList.toggle("theme-dark", normalized === "dark");
  document.body.classList.toggle("theme-light", normalized === "light");
  document.body.dataset.theme = normalized;
  if (persist) localStorage.setItem(themeStorageKey, normalized);
  const button = document.getElementById("themeToggle");
  if (button) {
    const isDark = normalized === "dark";
    button.title = isDark ? "Usar tema claro" : "Usar tema escuro";
    button.setAttribute("aria-label", button.title);
    button.innerHTML = `<i data-lucide="${isDark ? "sun" : "moon"}"></i><span>${isDark ? "Claro" : "Escuro"}</span>`;
  }
  if (window.lucide) lucide.createIcons();
  if (options.refreshCharts) route();
}

function isDarkTheme() {
  return document.body.classList.contains("theme-dark");
}

function applySidebarState() {
  const collapsed = localStorage.getItem("cdnMonitorSidebarCollapsed") === "true";
  appView.classList.toggle("sidebar-collapsed", collapsed);
  sidebarToggle.title = collapsed ? "Expandir menu" : "Recolher menu";
  sidebarToggle.innerHTML = collapsed ? '<i data-lucide="panel-left-open"></i>' : '<i data-lucide="panel-left-close"></i>';
  if (window.lucide) lucide.createIcons();
}

function dashboardHiddenState() {
  try {
    return JSON.parse(localStorage.getItem("cdnMonitorDashboardHidden") || "{}") || {};
  } catch {
    return {};
  }
}

function toggleDashboardBlock(key) {
  const hidden = dashboardHiddenState();
  hidden[key] = !hidden[key];
  localStorage.setItem("cdnMonitorDashboardHidden", JSON.stringify(hidden));
  applyDashboardVisibility();
}

function applyDashboardVisibility() {
  const hidden = dashboardHiddenState();
  for (const [key, config] of Object.entries(dashboardBlocks)) {
    const element = document.getElementById(config.elementId);
    const button = document.getElementById(config.buttonId);
    if (!element || !button) continue;
    element.classList.toggle("hidden", Boolean(hidden[key]));
    button.textContent = hidden[key] ? config.showText : config.hideText;
  }
}

function applySlaInfoVisibility() {
  const hidden = localStorage.getItem("cdnMonitorHideSlaInfo") === "true";
  if (typeof slaInfoBox !== "undefined" && slaInfoBox) slaInfoBox.classList.toggle("hidden", hidden);
  if (typeof hideSlaInfo !== "undefined" && hideSlaInfo) hideSlaInfo.textContent = hidden ? "Mostrar explicação" : "Ocultar explicação";
}

if (typeof hideSlaInfo !== "undefined" && hideSlaInfo) {
  hideSlaInfo.onclick = () => {
    const hidden = localStorage.getItem("cdnMonitorHideSlaInfo") === "true";
    localStorage.setItem("cdnMonitorHideSlaInfo", hidden ? "false" : "true");
    applySlaInfoVisibility();
  };
}

document.querySelectorAll(".sidebar a").forEach((link) => {
  link.onclick = () => {
    setMobileSidebar(false);
    setTimeout(route, 0);
  };
});
document.querySelectorAll(".segmented a[href^='#']").forEach((link) => {
  link.onclick = () => setTimeout(route, 0);
});
document.querySelectorAll(".top-modules button[data-route]").forEach((button) => {
  button.onclick = () => {
    location.hash = button.dataset.route;
    setTimeout(route, 0);
  };
});
globalSearch.onkeydown = (event) => {
  if (event.key !== "Enter") return;
  event.preventDefault();
  const term = globalSearch.value.trim();
  if (!term) return;
  location.hash = "channels";
  setTimeout(() => {
    channelSearch.value = term;
    page = 1;
    route();
  }, 0);
};

async function route() {
  let target = location.hash.replace("#", "") || "dashboard";
  if (currentUser?.role !== "admin" && adminRoutes.has(target)) {
    target = "dashboard";
    location.hash = "dashboard";
  }
  document.querySelectorAll(".sidebar a").forEach((a) => a.classList.toggle("active", a.getAttribute("href") === `#${target}`));
  document.querySelectorAll(".segmented a").forEach((a) => a.classList.toggle("active", a.getAttribute("href") === `#${target}`));
  document.querySelectorAll(".top-modules button[data-route]").forEach((button) => button.classList.toggle("active", button.dataset.route === target));
  document.querySelectorAll(".page").forEach((el) => el.classList.add("hidden"));
  document.getElementById(`${target}Page`)?.classList.remove("hidden");
  document.body.classList.toggle("dashboard-mode", target === "dashboard");
  configureAttentionAutoRefresh(target);
  const titles = {
    dashboard: "Dashboard",
    channels: "Canais",
    network: "Rede",
    alerts: "Alertas",
    attention: "Canais em Atenção",
    noc: "NOC ao vivo",
    audience: "Mais assistidos",
    settings: "Configurações",
    users: "Usuários",
    m3u: "Buscar M3U",
    streamSwap: "Troca de Fluxos",
    cdnMigration: "Migração entre CDNs",
    audit: "Logs / Auditoria",
    operation: "Operação",
    cdnAuth: "Auth CDN",
    bridge: "Ponte CDN TV",
    devices: "Limpar dispositivos",
    cdnResources: "Recursos CDN",
    smartOrganizer: "Organização Inteligente",
    profile: "Meu perfil",
    help: "Ajuda"
  };
  pageTitle.textContent = titles[target] || "Dashboard";
  clearRouteError(target);
  try {
    if (target === "dashboard") await loadDashboard();
    if (target === "channels") await loadChannels();
    if (target === "network") await loadNetwork();
    if (target === "alerts") await loadAlertsPage();
    if (target === "attention") await loadAttention();
    if (target === "noc") await loadNoc();
    if (target === "audience") await loadAudience();
    if (target === "settings") await loadSettings();
    if (target === "users") await loadUsers();
    if (target === "m3u") await loadM3u();
    if (target === "streamSwap") await loadStreamSwap();
    if (target === "cdnMigration") await loadCdnMigration();
    if (target === "audit") await loadAudit();
    if (target === "cdnAuth") await loadCdnAuth();
    if (target === "bridge") await loadBridge();
    if (target === "devices") await loadDevices();
    if (target === "cdnResources") await loadCdnResources();
    if (target === "smartOrganizer") await loadSmartOrganizer();
    if (target === "operation") await loadOperation();
    if (target === "profile") await loadProfile();
  } catch (error) {
    if (token && currentUser) showRouteError(target, error);
  }
}

window.addEventListener("hashchange", () => {
  if (/^#reset-password\?token=/.test(location.hash)) return;
  if (token && currentUser) route();
});

function showRouteError(target, error) {
  if (!token || !currentUser) return;
  const page = document.getElementById(`${target}Page`);
  if (!page) return;
  let box = page.querySelector(".route-error");
  if (!box) {
    box = document.createElement("div");
    box.className = "notice route-error";
    page.prepend(box);
  }
  box.textContent = error instanceof Error ? error.message : "Falha ao carregar dados da tela.";
}

function clearRouteError(target) {
  const page = document.getElementById(`${target}Page`);
  page?.querySelector(".route-error")?.remove();
}

async function refreshMe() {
  const data = await api("/api/auth/me");
  currentUser = data.user;
  localStorage.setItem("cdnMonitorUser", JSON.stringify(currentUser));
  userBadge.textContent = currentUser.name || currentUser.email;
  profileButton.title = `${currentUser.email} · ${roleLabels[currentUser.role] || currentUser.role}`;
  return data;
}

async function loadProfile() {
  await refreshMe();
  profileForm.name.value = currentUser.name || "";
  profileForm.email.value = currentUser.email || "";
  profileForm.phone.value = currentUser.phone || "";
  profileForm.role.value = roleLabels[currentUser.role] || currentUser.role;
  const permissions = currentUser.role === "admin"
    ? ["Acesso completo ao painel.", "Pode coletar agora, alterar configurações, gerenciar usuários, M3U, autenticação e dispositivos.", "Todas as ações críticas ficam registradas em auditoria."]
    : currentUser.role === "operator"
      ? ["Acesso operacional de leitura ao monitoramento.", "Não altera configurações, usuários, M3U, autenticação ou dispositivos.", "Pode acompanhar dashboards, canais, rede e alertas."]
      : ["Acesso somente visualização.", "Não executa coleta manual nem ações administrativas.", "Pode consultar dashboards, canais, rede, alertas e o próprio perfil."];
  permissionSummary.innerHTML = permissions.map((item) => `<p>${escapeHtml(item)}</p>`).join("");
}

profileForm.onsubmit = async (event) => {
  event.preventDefault();
  profileMessage.textContent = "";
  const form = new FormData(profileForm);
  try {
    const data = await api("/api/auth/profile", {
      method: "PATCH",
      body: JSON.stringify({ name: form.get("name"), email: form.get("email"), phone: form.get("phone") })
    });
    token = data.token;
    currentUser = data.user;
    localStorage.setItem("cdnMonitorToken", token);
    localStorage.setItem("cdnMonitorUser", JSON.stringify(currentUser));
    profileMessage.textContent = "Perfil atualizado.";
    showApp();
  } catch (error) {
    profileMessage.textContent = error.message;
  }
};

passwordForm.onsubmit = async (event) => {
  event.preventDefault();
  passwordMessage.textContent = "";
  const form = new FormData(passwordForm);
  if (form.get("newPassword") !== form.get("confirmPassword")) {
    passwordMessage.textContent = "A confirmação não confere.";
    return;
  }
  try {
    await api("/api/auth/password", {
      method: "PATCH",
      body: JSON.stringify({ currentPassword: form.get("currentPassword"), newPassword: form.get("newPassword") })
    });
    passwordForm.reset();
    passwordMessage.textContent = "Senha alterada com sucesso.";
  } catch (error) {
    passwordMessage.textContent = error.message;
  }
};

async function loadDashboard() {
  const [data, ops, noc, bridge] = await Promise.all([
    api("/api/dashboard"),
    api("/api/ops-overview").catch((error) => ({ error: error.message })),
    api("/api/noc/overview").catch((error) => ({ error: error.message })),
    currentUser?.role === "admin" ? api("/api/admin/cdntv/dashboard").catch((error) => ({ error: error.message })) : Promise.resolve(null)
  ]);
  const totalChannels = Number(data.kpi?.total || 0);
  const stableChannels = Number(data.kpi?.stable || 0);
  const healthPercent = totalChannels ? Math.round((stableChannels / totalChannels) * 1000) / 10 : 0;
  const lastRunDate = data.lastRun?.finished_at ? new Date(data.lastRun.finished_at) : null;
  const totalMbps = Number(ops?.network?.total_kbps || 0) / 1000;
  const nocState = noc?.status || "unknown";
  setText("kpiStable", data.kpi?.stable || 0);
  setText("kpiUnstable", data.kpi?.unstable || 0);
  setText("kpiOffline", data.kpi?.offline || 0);
  setText("kpiFallen", data.kpi?.fallen_today || 0);
  setText("kpiLast", lastRunDate ? lastRunDate.toLocaleTimeString("pt-BR") : "-");
  setText("kpiCollectorStatus", data.lastRun?.status ? `Coleta ${data.lastRun.status}` : "Worker automático");
  setText("kpiConnections", data.channelConnections?.total || 0);
  setText("kpiHealth", `${healthPercent.toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`);
  setText("kpiNetwork", totalMbps.toLocaleString("pt-BR", { maximumFractionDigits: 1 }));
  setText("dashboardStatusTotal", `${totalChannels} canais`);
  setText("dashboardNocState", dashboardNocStateLabel(nocState));
  setHtml("dashboardOnlineBadge", noc?.watchdog?.healthy === false ? `<i data-lucide="triangle-alert"></i>Atenção` : `<i data-lucide="wifi"></i>Online`);
  dashboardOnlineBadge?.classList.toggle("online", noc?.watchdog?.healthy !== false);
  dashboardOnlineBadge?.classList.toggle("alert", noc?.watchdog?.healthy === false);
  setText("dashboardBitrateSummary", `${noc?.bitrateOscillation?.channels?.length || 0} canais`);
  renderChart("hourlyChart", "line", data.hourly.map((x) => new Date(x.bucket).getHours() + "h"), data.hourly.map((x) => x.unstable), "Instáveis");
  renderChart("statusChart", "doughnut", data.statusPie.map((x) => x.status), data.statusPie.map((x) => x.total), "Canais");
  renderChart("fallsChart", "bar", data.falls.map((x) => x.name), data.falls.map((x) => x.falls), "Quedas");
  renderMultiChart("runsChart", "line", data.runs.map((x) => new Date(x.bucket).getHours() + "h"), [
    { label: "Stable", data: data.runs.map((x) => x.stable), borderColor: "#009b63", backgroundColor: "rgba(0,155,99,.14)" },
    { label: "Unstable", data: data.runs.map((x) => x.unstable), borderColor: "#f59e0b", backgroundColor: "rgba(245,158,11,.14)" },
    { label: "Offline", data: data.runs.map((x) => x.offline), borderColor: "#dc2626", backgroundColor: "rgba(220,38,38,.14)" }
  ]);
  renderChart("channelConnectionsChart", "bar", (data.channelConnections?.channels || []).map((x) => x.name), (data.channelConnections?.channels || []).map((x) => x.connections), "Conexões");
  renderChart("bitrateOscillationChart", "doughnut", (noc?.bitrateOscillation?.summary || []).map((x) => x.severity), (noc?.bitrateOscillation?.summary || []).map((x) => x.total), "Oscilação");
  renderChart("authStatusChart", "doughnut", (bridge?.authStatus || []).map((x) => x.status), (bridge?.authStatus || []).map((x) => x.total), "Auth");
  setText("channelConnectionsSource", data.channelConnections?.source || "Sessões ativas da CDN.");
  renderDashboardSla(noc?.reliability || []);
  renderDashboardNocBoard({ data, ops, noc, bridge });
  renderDashboardAlerts({ data, ops, noc, bridge });
  setHtml("channelConnectionsBody", (data.channelConnections?.channels || []).map((item) => `
    <tr>
      <td><strong>${escapeHtml(item.name)}</strong></td>
      <td>${item.connections}</td>
    </tr>
  `).join("") || `<tr><td colspan="2">Nenhuma conexão por canal detectada agora. A métrica de viewers retornou ${data.channelConnections?.total || 0} conexões.</td></tr>`);
  setHtml("recentEventsList", data.recentEvents.map((event) => `
    <p><strong>${escapeHtml(event.name)}</strong> · ${labelStatus(event.from_status || "unknown")} → ${labelStatus(event.to_status)}<br><small>${new Date(event.occurred_at).toLocaleString("pt-BR")}</small></p>
  `).join("") || "<p>Sem eventos recentes.</p>");
  setHtml("problemChannelsBody", data.problemChannels.map((channel) => `
    <tr>
      <td>${channel.number ?? ""}</td>
      <td><strong>${escapeHtml(channel.name)}</strong><br><small>${escapeHtml(channel.current_status || "-")} · ${escapeHtml(channel.runtime || "-")}</small></td>
      <td><span class="status ${channel.normalized_status}">${labelStatus(channel.normalized_status)}</span></td>
      <td>${channel.bitrate_kbps ?? 0} kbps</td>
      <td>${formatSeconds(channel.unstable_seconds)}</td>
      <td><button class="ghost" onclick="openHistory('${channel.id}')">Histórico</button></td>
    </tr>
  `).join("") || `<tr><td colspan="6">Nenhum canal instável ou offline agora.</td></tr>`);
  setHtml("unstableRankingBody", data.unstableRanking.map((channel) => `
    <tr>
      <td><strong>${escapeHtml(channel.name)}</strong><br><small>N. ${channel.number ?? "-"}</small></td>
      <td>${channel.falls}</td>
      <td>${formatSeconds(channel.downtime_seconds)}</td>
      <td>${channel.alerts_sent}</td>
    </tr>
  `).join("") || `<tr><td colspan="4">Sem instabilidade registrada no período.</td></tr>`);
  renderDashboardDevices(window.lastDashCdnSessions || []);
  if (window.lucide) lucide.createIcons();
}

function renderDashboardSla(rows) {
  setHtml("dashboardSlaBody", (rows || []).slice(0, 7).map((item, index) => `
    <tr>
      <td>${index + 1}</td>
      <td><strong>${escapeHtml(item.name)}</strong><br><small>N. ${item.number ?? "-"}</small></td>
      <td><span class="status ${item.normalized_status}">${labelStatus(item.normalized_status)}</span></td>
      <td><strong>${Number(item.uptime_percent || 0).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%</strong></td>
      <td>${item.falls || 0}</td>
      <td>${formatSeconds(item.downtime_seconds || 0)}</td>
    </tr>
  `).join("") || `<tr><td colspan="6">Sem queda relevante no período monitorado.</td></tr>`);
}

function renderDashboardNocBoard({ data, ops, noc, bridge }) {
  const lastRun = data.lastRun?.finished_at ? new Date(data.lastRun.finished_at).toLocaleString("pt-BR") : "-";
  const cards = [
    { icon: "activity", label: "Watchdog da coleta", value: noc?.watchdog?.healthy ? "OK" : "Atenção", tone: noc?.watchdog?.healthy ? "ok" : "danger", detail: `Última coleta: ${lastRun}` },
    { icon: "radio-tower", label: "Rede estimada", value: `${mbps(ops?.network?.total_kbps)} Mbps`, tone: "info", detail: `${ops?.network?.total_channels || data.kpi?.total || 0} canais no cálculo` },
    { icon: "signal-low", label: "Queda de bitrate", value: `${noc?.bitrateAnomalies?.channels?.length || 0}`, tone: (noc?.bitrateAnomalies?.channels?.length || 0) ? "warning" : "ok", detail: `Limite ${noc?.bitrateAnomalies?.thresholdPercent || "-"}%` },
    { icon: "bell-ring", label: "Alertas recentes", value: `${ops?.deliveries?.length || 0}`, tone: "warning", detail: "Últimos envios registrados" },
    { icon: "route", label: "Auth CDN 24h", value: bridge?.kpi ? `${bridge.kpi.authorized || 0}/${bridge.kpi.total || 0}` : "-", tone: bridge?.kpi?.offline ? "danger" : "ok", detail: bridge?.kpi ? `${bridge.kpi.denied || 0} negadas · ${bridge.kpi.avg_ms || 0}ms médio` : "Disponível para admin" },
    { icon: "users", label: "Audiência agora", value: `${data.channelConnections?.total || 0}`, tone: "info", detail: data.channelConnections?.source || "Viewers CDN" }
  ];
  setHtml("dashboardNocBoard", cards.map((card) => `
    <div class="noc-live-item ${card.tone}">
      <i data-lucide="${card.icon}"></i>
      <div><strong>${escapeHtml(card.value)}</strong><span>${escapeHtml(card.label)}</span><small>${escapeHtml(card.detail)}</small></div>
    </div>
  `).join(""));
  if (window.lucide) lucide.createIcons();
}

function renderDashboardAlerts({ data, ops, noc, bridge }) {
  const rows = [
    ...(data.problemChannels || []).slice(0, 3).map((item) => ({
      tone: item.normalized_status === "offline" ? "danger" : "warning",
      title: item.name,
      detail: `${labelStatus(item.normalized_status)} · ruim há ${formatSeconds(item.unstable_seconds)} · ${item.bitrate_kbps ?? 0} kbps`
    })),
    ...(noc?.bitrateAnomalies?.channels || []).slice(0, 3).map((item) => ({
      tone: "warning",
      title: item.name,
      detail: `Bitrate caiu ${item.drop_percent}% · atual ${item.current_kbps} kbps`
    })),
    ...(bridge?.failures || []).slice(0, 2).map((item) => ({
      tone: "danger",
      title: item.provider,
      detail: `${item.total} falhas de autenticação nas últimas 24h`
    })),
    ...(ops?.deliveries || []).slice(0, 2).map((item) => ({
      tone: item.status === "sent" ? "ok" : "warning",
      title: item.channel_name || "Alerta",
      detail: `${item.status || "-"} · ${item.sent_at ? new Date(item.sent_at).toLocaleString("pt-BR") : "-"}`
    }))
  ].slice(0, 8);
  setHtml("dashboardAlertsList", rows.map((item) => `
    <p class="alert-line ${item.tone}"><strong>${escapeHtml(item.title)}</strong><br><small>${escapeHtml(item.detail)}</small></p>
  `).join("") || "<p>Nenhum alerta ativo ou recente com dados reais.</p>");
}

function dashboardNocStateLabel(status) {
  return { healthy: "Operação normal", degraded: "Degradado", attention: "Atenção", critical: "Crítico", unknown: "Sem leitura" }[status] || status;
}

async function loadDashboardDevices(refresh = true) {
  setText("dashDevicesStatus", "Consultando sessões ativas na CDN...");
  dashLoadDevices.disabled = true;
  try {
    const data = await api(`/api/cdn-devices/options?refresh=${refresh ? "true" : "false"}`);
    window.lastDashCdnSessions = data.activeSessions || [];
    setText("dashDevicesStatus", `${window.lastDashCdnSessions.length} sessão(ões) ativa(s) encontrada(s). ${data.cached ? "Resultado em cache curto." : "Leitura atualizada."}`);
    renderDashboardDevices(window.lastDashCdnSessions);
  } catch (error) {
    setText("dashDevicesStatus", error.message);
  } finally {
    dashLoadDevices.disabled = false;
  }
}

function renderDashboardDevices(sessions) {
  const visible = (sessions || []).slice(0, 8);
  setHtml("dashDevicesList", visible.map((item) => `
    <label class="device-row compact-device-row">
      <input type="checkbox" value="${escapeAttr(item.id)}" />
      <strong>${escapeHtml(item.user)}</strong>
      <span>${escapeHtml(item.agent)}<br><small>${escapeHtml(item.lastAccess || "-")}</small></span>
      <span>${escapeHtml(item.active || "-")}</span>
    </label>
  `).join("") || "<p>Nenhuma sessão carregada na tela inicial.</p>");
  const hasSessions = Boolean((sessions || []).length);
  dashSelectDevices.disabled = !hasSessions;
  dashClearSelectedDevices.disabled = !hasSessions;
}

function setText(id, value) {
  const element = document.getElementById(id);
  if (element) element.textContent = value;
}

function setHtml(id, value) {
  const element = document.getElementById(id);
  if (element) element.innerHTML = value;
}

function renderChart(id, type, labels, values, label) {
  charts[id]?.destroy();
  const canvas = document.getElementById(id);
  if (!canvas || !window.Chart) return;
  const dark = isDarkTheme();
  const gridColor = dark ? "rgba(148,163,184,.16)" : "rgba(100,116,139,.18)";
  const tickColor = dark ? "#a8bbd4" : "#64748b";
  charts[id] = new Chart(canvas, {
    type,
    data: { labels, datasets: [{ label, data: values, borderColor: dark ? "#38bdf8" : "#009b63", backgroundColor: ["#2388ff", "#ff9f1c", "#ef4444", "#22c55e", "#8b5cf6", "#14b8a6"] }] },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: type === "doughnut", labels: { color: tickColor, boxWidth: 10 } } },
      scales: type === "doughnut" ? undefined : {
        x: { grid: { color: gridColor }, ticks: { color: tickColor, maxRotation: 45, minRotation: 0 } },
        y: { grid: { color: gridColor }, ticks: { color: tickColor } }
      }
    }
  });
}

function renderMultiChart(id, type, labels, datasets) {
  charts[id]?.destroy();
  const canvas = document.getElementById(id);
  if (!canvas || !window.Chart) return;
  const dark = isDarkTheme();
  const gridColor = dark ? "rgba(148,163,184,.16)" : "rgba(100,116,139,.18)";
  const tickColor = dark ? "#a8bbd4" : "#64748b";
  charts[id] = new Chart(canvas, {
    type,
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: true, labels: { color: tickColor, boxWidth: 10 } } },
      interaction: { intersect: false, mode: "index" },
      scales: {
        x: { grid: { color: gridColor }, ticks: { color: tickColor } },
        y: { grid: { color: gridColor }, ticks: { color: tickColor } }
      }
    }
  });
}

async function loadChannels() {
  const params = new URLSearchParams({ page, limit: 25, search: channelSearch.value, status: statusFilter.value });
  const data = await api(`/api/channels?${params}`);
  clearRouteError("channels");
  const summary = data.summary || {};
  const totalPages = Math.max(Math.ceil(data.total / data.limit), 1);
  const firstResult = data.total ? ((data.page - 1) * data.limit) + 1 : 0;
  const lastResult = Math.min(data.page * data.limit, data.total);
  setText("channelSummaryTotal", Number(summary.total || 0).toLocaleString("pt-BR"));
  setText("channelSummaryStable", Number(summary.stable || 0).toLocaleString("pt-BR"));
  setText("channelSummaryAttention", Number(summary.attention || 0).toLocaleString("pt-BR"));
  setText("channelSummaryLast", summary.last_collection_at ? new Date(summary.last_collection_at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "-");
  setText("channelResultCount", `${Number(data.total || 0).toLocaleString("pt-BR")} canal(is) encontrado(s)`);
  setText("channelPageRange", data.total ? `Exibindo ${firstResult}–${lastResult} de ${Number(data.total).toLocaleString("pt-BR")} canais` : "Nenhum canal encontrado");
  channelsBody.innerHTML = data.data.map((ch) => `
    <tr>
      <td data-label="Número">${ch.number ?? ""}</td>
      <td class="channel-cell"><strong>${escapeHtml(ch.name)}</strong><br><small>${ch.bitrate_kbps ?? 0} kbps · ${escapeHtml(ch.runtime || "-")}</small></td>
      <td data-label="Status"><span class="status ${ch.normalized_status}">${labelStatus(ch.normalized_status)}</span></td>
      <td data-label="Última mudança">${new Date(ch.last_changed_at).toLocaleString("pt-BR")}</td>
      <td data-label="Quedas">${ch.falls}</td>
      <td data-label="Tempo instável">${formatSeconds(ch.unstable_seconds)}</td>
      <td class="channel-actions-cell"><div class="row-actions">
        <button class="channel-action channel-action-history" onclick="openHistory('${ch.id}')">Histórico</button>
        <button class="channel-action channel-action-streams" type="button" data-channel-streams="${escapeAttr(channelStreamsPayload(ch))}" ${ch.external_id && canOperateStreams() ? "" : "disabled"} title="${canOperateStreams() ? "Editar fluxos deste canal" : "Permissao de operador obrigatoria"}">Fluxos</button>
        ${channelPowerButton(ch)}
      </div></td>
    </tr>`).join("") || `<tr class="empty-row"><td colspan="7">Nenhum canal corresponde aos filtros selecionados.</td></tr>`;
  document.querySelectorAll("[data-channel-streams]").forEach((button) => {
    button.onclick = () => {
      const payload = JSON.parse(decodeURIComponent(button.dataset.channelStreams || "%7B%7D"));
      openChannelStreams(payload.externalId, payload.name);
    };
  });
  document.querySelectorAll("[data-channel-power]").forEach((button) => {
    button.onclick = () => {
      const payload = JSON.parse(decodeURIComponent(button.dataset.channelPower || "%7B%7D"));
      toggleCdnChannelPower(payload, button);
    };
  });
  pageInfo.textContent = `${data.page} / ${totalPages}`;
  prevPage.disabled = data.page <= 1;
  nextPage.disabled = data.page >= totalPages;
  if (window.lucide) lucide.createIcons();
}

function channelStreamsPayload(channel) {
  return encodeURIComponent(JSON.stringify({ externalId: channel.external_id || "", name: channel.name || "" }));
}

function channelPowerButton(channel) {
  const shouldEnable = channel.normalized_status === "disabled";
  const action = shouldEnable ? "turn-on" : "turn-off";
  const label = shouldEnable ? "Habilitar" : "Desabilitar";
  const className = shouldEnable
    ? "channel-action channel-action-enable"
    : "channel-action channel-action-disable";
  const allowed = Boolean(channel.external_id && canOperateStreams());
  const title = !channel.external_id
    ? "Canal sem ID externo da CDN"
    : canOperateStreams()
      ? `${label} este canal na CDN`
      : "Permissao de operador obrigatoria";
  return `<button class="${className}" type="button" data-channel-power="${escapeAttr(channelPowerPayload(channel, action))}" ${allowed ? "" : "disabled"} title="${escapeAttr(title)}">${label}</button>`;
}

function channelPowerPayload(channel, action) {
  return encodeURIComponent(JSON.stringify({ externalId: channel.external_id || "", name: channel.name || "", action }));
}

function canOperateStreams() {
  return currentUser?.role === "admin" || currentUser?.role === "operator";
}

function labelStatus(status) {
  return { stable: "Stable", unstable: "Unstable", offline: "Offline", disabled: "Desligado", unknown: "Unknown" }[status] || status;
}

function formatSeconds(seconds) {
  if (!seconds) return "-";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return `${h}h ${m}m`;
}

function mbps(kbps) {
  return (Number(kbps || 0) / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#039;" }[char]));
}

function escapeAttr(value) {
  return escapeHtml(value);
}

window.openHistory = async (id) => {
  const data = await api(`/api/channels/${id}/history`);
  historyContent.innerHTML = `<h4>Eventos</h4>${data.events.map((e) => `<p>${new Date(e.occurred_at).toLocaleString("pt-BR")} · ${e.from_status || "novo"} → ${e.to_status}</p>`).join("") || "<p>Sem eventos.</p>"}
  <h4>Amostras recentes</h4>${data.samples.slice(0, 50).map((s) => `<p>${new Date(s.collected_at).toLocaleString("pt-BR")} · ${labelStatus(s.normalized_status)} · ${s.bitrate_kbps ?? 0} kbps</p>`).join("")}`;
  historyDialog.showModal();
};

async function toggleCdnChannelPower(payload, button) {
  const externalId = String(payload?.externalId || "").trim();
  const action = payload?.action === "turn-on" || payload?.action === "turn-off" ? payload.action : "";
  const channelName = String(payload?.name || externalId);
  const verb = action === "turn-on" ? "habilitar" : "desabilitar";
  const progressLabel = action === "turn-on" ? "Habilitando..." : "Desabilitando...";
  const doneLabel = action === "turn-on" ? "habilitação" : "desabilitação";
  if (!externalId || !action) {
    alert("Canal CDN invalido para habilitar/desabilitar.");
    return;
  }
  if (!confirm(`Confirmar ${verb} o canal "${channelName}" na CDN?`)) return;
  const originalText = button?.textContent || "";
  if (button) {
    button.disabled = true;
    button.textContent = progressLabel;
  }
  try {
    await api(`/api/cdn-channels/${encodeURIComponent(externalId)}/power`, {
      method: "POST",
      body: JSON.stringify({ action })
    });
    await loadChannels();
    alert(`A solicitação de ${doneLabel} foi enviada à CDN. A coleta pode levar alguns segundos para refletir o novo status.`);
  } catch (error) {
    alert(error.message || `Falha ao ${verb} canal na CDN.`);
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = originalText;
    }
  }
}

let currentChannelStreamsExternalId = "";

async function openChannelStreams(externalId, channelName) {
  currentChannelStreamsExternalId = String(externalId || "");
  const dialog = document.getElementById("channelStreamsDialog");
  const title = document.getElementById("channelStreamsTitle");
  const status = document.getElementById("channelStreamsStatus");
  const content = document.getElementById("channelStreamsContent");
  if (!dialog || !title || !status || !content || !currentChannelStreamsExternalId) return;
  title.textContent = `Fluxos do canal · ${channelName || currentChannelStreamsExternalId}`;
  status.textContent = "Carregando grupos de entrada direto da CDN...";
  content.innerHTML = "";
  dialog.showModal();
  try {
    const data = await api(`/api/cdn-streams/${encodeURIComponent(currentChannelStreamsExternalId)}`);
    renderChannelStreams(data.streams || []);
    status.textContent = data.streams?.length
      ? "Edite a URL/tipo/grupo e salve um fluxo por vez. Para novo grupo, use o formulario Adicionar fluxo."
      : "Nenhum grupo de entrada encontrado na CDN. Informe uma URL abaixo para adicionar o primeiro fluxo.";
  } catch (error) {
    status.textContent = error.message || "Falha ao carregar fluxos do canal.";
  }
}

function renderChannelStreams(streams) {
  const content = document.getElementById("channelStreamsContent");
  if (!content) return;
  const createForm = `
    <form class="stream-row stream-row-create" onsubmit="createChannelStream(event)">
      <div class="stream-row-head">
        <strong>Adicionar fluxo</strong>
        <span class="status unknown">Novo</span>
      </div>
      <label>URL do fluxo<input name="uri" placeholder="http://origem/canal ou https://...m3u8" required /></label>
      <label>Tipo<select name="type">
        <option value="">Detectar pela URL</option>
        ${streamTypeOptions("")}
      </select></label>
      <label>Grupo<input name="group" inputmode="numeric" pattern="\\d{1,2}" value="${nextStreamGroup(streams)}" required /></label>
      <small>Use quando a CDN retornar o canal sem grupo de entrada cadastrado. A criacao so ocorre apos confirmar.</small>
      <button type="submit">Adicionar fluxo</button>
    </form>
  `;
  const existing = streams.map((stream) => `
    <form class="stream-row" onsubmit="saveChannelStream(event, '${escapeAttr(stream.id)}')">
      <div class="stream-row-head">
        <strong>ID ${escapeHtml(stream.id)} · Grupo ${escapeHtml(stream.group || "-")}</strong>
        <span class="status ${stream.enabled ? "stable" : "disabled"}">${stream.enabled ? "Habilitado" : "Desligado"}</span>
      </div>
      <label>URL do fluxo<input name="uri" value="${escapeAttr(stream.uri)}" required /></label>
      <label>Tipo<select name="type">
        <option value="">Detectar pela URL</option>
        ${streamTypeOptions(stream.typeLabel)}
      </select></label>
      <label>Grupo<input name="group" inputmode="numeric" pattern="\\d{1,2}" value="${escapeAttr(stream.group || "1")}" required /></label>
      <small>Tipo atual: ${escapeHtml(stream.typeLabel || "-")} · Vídeo ${escapeHtml(stream.video || "-")} · Áudio ${escapeHtml(stream.audio || "-")}</small>
      <button type="submit">Salvar fluxo</button>
    </form>
  `).join("");
  content.innerHTML = `${createForm}${existing || "<p>Nenhum fluxo existente listado pela CDN para este canal.</p>"}`;
}

function nextStreamGroup(streams) {
  const used = new Set((streams || []).map((stream) => Number(stream.group || 0)).filter((value) => Number.isFinite(value) && value > 0));
  let group = 1;
  while (used.has(group) && group < 99) group += 1;
  return String(group);
}

function streamTypeOptions(currentLabel) {
  const current = streamTypeValueFromLabel(currentLabel);
  const options = [
    ["pulledmpts", "Pulled MPTS over HTTP"],
    ["pulledhls", "Pulled HLS"],
    ["pulledrtmp", "Pulled RTMP"],
    ["pulledrtsp", "Pulled RTSP"],
    ["pulledsrt", "Pulled MPTS over SRT"],
    ["pulleddash", "Pulled DASH"],
    ["pulledshoutcast", "Pulled ICE/SHOUT"],
    ["pushedsrt", "Pushed MPTS over SRT"],
    ["pushedmpts", "Pushed MPTS over RTP/UDP"]
  ];
  return options.map(([value, label]) => `<option value="${value}" ${value === current ? "selected" : ""}>${label}</option>`).join("");
}

function streamTypeValueFromLabel(label) {
  const value = String(label || "").toLowerCase();
  if (value.includes("hls")) return "pulledhls";
  if (value.includes("rtmp")) return "pulledrtmp";
  if (value.includes("rtsp")) return "pulledrtsp";
  if (value.includes("srt") && value.includes("pushed")) return "pushedsrt";
  if (value.includes("srt")) return "pulledsrt";
  if (value.includes("dash")) return "pulleddash";
  if (value.includes("ice") || value.includes("shout")) return "pulledshoutcast";
  if (value.includes("rtp") || value.includes("udp")) return "pushedmpts";
  if (value.includes("http")) return "pulledmpts";
  return "";
}

window.saveChannelStream = async (event, streamId) => {
  event.preventDefault();
  const status = document.getElementById("channelStreamsStatus");
  const button = event.currentTarget.querySelector('button[type="submit"]');
  const form = new FormData(event.currentTarget);
  if (!currentChannelStreamsExternalId || !streamId) return;
  if (!confirm("Confirmar alteração deste fluxo na CDN?")) return;
  if (button) button.disabled = true;
  if (status) status.textContent = "Salvando fluxo na CDN e validando persistência...";
  try {
    await api(`/api/cdn-streams/${encodeURIComponent(currentChannelStreamsExternalId)}/${encodeURIComponent(streamId)}`, {
      method: "PATCH",
      body: JSON.stringify({
        uri: form.get("uri"),
        type: form.get("type") || "",
        group: form.get("group")
      })
    });
    const data = await api(`/api/cdn-streams/${encodeURIComponent(currentChannelStreamsExternalId)}`);
    renderChannelStreams(data.streams || []);
    if (status) status.textContent = "Fluxo salvo e recarregado da CDN.";
  } catch (error) {
    if (status) status.textContent = error.message || "Falha ao salvar fluxo.";
  } finally {
    if (button) button.disabled = false;
  }
};

window.createChannelStream = async (event) => {
  event.preventDefault();
  const status = document.getElementById("channelStreamsStatus");
  const button = event.currentTarget.querySelector('button[type="submit"]');
  const form = new FormData(event.currentTarget);
  if (!currentChannelStreamsExternalId) return;
  if (!confirm("Confirmar criação deste fluxo na CDN?")) return;
  if (button) button.disabled = true;
  if (status) status.textContent = "Criando fluxo na CDN e validando persistência...";
  try {
    await api(`/api/cdn-streams/${encodeURIComponent(currentChannelStreamsExternalId)}`, {
      method: "POST",
      body: JSON.stringify({
        uri: form.get("uri"),
        type: form.get("type") || "",
        group: form.get("group")
      })
    });
    const data = await api(`/api/cdn-streams/${encodeURIComponent(currentChannelStreamsExternalId)}`);
    renderChannelStreams(data.streams || []);
    event.currentTarget.reset();
    if (status) status.textContent = "Fluxo criado e recarregado da CDN.";
  } catch (error) {
    if (status) status.textContent = error.message || "Falha ao criar fluxo.";
  } finally {
    if (button) button.disabled = false;
  }
};

channelSearch.oninput = () => {
  page = 1;
  if (channelSearchTimer) clearTimeout(channelSearchTimer);
  channelSearchTimer = setTimeout(() => loadChannels().catch((error) => showRouteError("channels", error)), 250);
};
statusFilter.onchange = () => { page = 1; loadChannels(); };
prevPage.onclick = () => { page = Math.max(1, page - 1); loadChannels(); };
nextPage.onclick = () => { page += 1; loadChannels(); };
document.getElementById("refreshChannels")?.addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const originalHtml = button.innerHTML;
  button.disabled = true;
  button.innerHTML = '<i data-lucide="loader-circle"></i><span>Atualizando...</span>';
  if (window.lucide) lucide.createIcons();
  try {
    await loadChannels();
  } catch (error) {
    showRouteError("channels", error);
  } finally {
    button.disabled = false;
    button.innerHTML = originalHtml;
    if (window.lucide) lucide.createIcons();
  }
});
collectNow.onclick = async () => { await api("/api/collect-now", { method: "POST" }); await loadDashboard(); };

async function loadOpsOverview() {
  return api("/api/ops-overview");
}

async function loadNetwork() {
  const data = await loadOpsOverview();
  netTotal.textContent = mbps(data.network.total_kbps);
  netStable.textContent = mbps(data.network.stable_kbps);
  netUnstable.textContent = mbps(data.network.unstable_kbps);
  netOffline.textContent = mbps(data.network.offline_kbps);
  netChannels.textContent = data.network.total_channels || 0;
  networkTopList.innerHTML = data.topTraffic.map((item) => `
    <p><strong>${escapeHtml(item.name)}</strong> · ${mbps(item.bitrate_kbps)} Mbps · <span class="status ${item.normalized_status}">${labelStatus(item.normalized_status)}</span><br><small>N. ${item.number ?? "-"} · ${escapeHtml(item.runtime || "-")}</small></p>
  `).join("") || "<p>Sem consumo coletado.</p>";
}

async function loadAlertsPage() {
  const data = await loadOpsOverview();
  alertsProblemList.innerHTML = data.problems.map((item) => `
    <p><span class="pulse-dot ${item.normalized_status}"></span><strong>${escapeHtml(item.name)}</strong> · ${labelStatus(item.normalized_status)} · ruim há ${formatSeconds(item.unstable_seconds)}<br><small>N. ${item.number ?? "-"} · ${item.bitrate_kbps ?? 0} kbps</small></p>
  `).join("") || "<p>Nenhum canal em alerta agora.</p>";
  alertsDeliveryList.innerHTML = data.deliveries.map((item) => `
    <p><strong>${escapeHtml(item.channel_name || "-")}</strong> · ${escapeHtml(item.status)} · ${escapeHtml(item.to_status || "-")}<br><small>${new Date(item.sent_at).toLocaleString("pt-BR")} · ${escapeHtml(item.destination || "-")} · ${escapeHtml(item.reason || "")}</small></p>
  `).join("") || "<p>Sem alertas enviados.</p>";
}

async function loadAttention() {
  if (attentionLoading) return;
  attentionLoading = true;
  reloadAttention.disabled = true;
  try {
    const data = await api("/api/attention-channels");
    const term = attentionSearch.value.toLowerCase();
    const severityFilter = attentionSeverity.value;
    const rows = data.channels.filter((item) => {
      const matchesText = `${item.name} ${item.number || ""}`.toLowerCase().includes(term);
      const matchesSeverity = !severityFilter || item.severity === severityFilter;
      return matchesText && matchesSeverity;
    });
    attentionBody.innerHTML = rows.map((item) => `
      <tr>
        <td><strong>${escapeHtml(item.name)}</strong><br><small>N. ${item.number ?? "-"} ${item.muted ? "· silenciado" : ""} ${item.watch ? "· acompanhando" : ""}</small></td>
        <td><span class="status ${item.normalized_status}">${labelStatus(item.normalized_status)}</span></td>
        <td><span class="severity ${severityClass(item.severity)}">${escapeHtml(item.severity)}</span></td>
        <td>${item.falls_today}</td>
        <td>${formatSeconds(item.downtime_today)}</td>
        <td>${formatSeconds(item.longest_today)}</td>
        <td>${item.alerts_today}</td>
        <td class="row-actions">
          <button class="ghost" onclick="toggleChannelMute('${item.id}', ${!item.muted})">${item.muted ? "Reativar" : "Silenciar"}</button>
          <button class="ghost" onclick="toggleChannelWatch('${item.id}', ${!item.watch})">${item.watch ? "Parar" : "Acompanhar"}</button>
          <button class="ghost" onclick="resolveAttention('${item.id}')">Resolvido</button>
        </td>
      </tr>
    `).join("") || `<tr><td colspan="8">Nenhum canal em atenção no filtro atual.</td></tr>`;
    if (typeof attentionAutoStatus !== "undefined" && attentionAutoStatus) {
      attentionAutoStatus.textContent = `Atualizado ${new Date().toLocaleTimeString("pt-BR")} · auto 30s`;
    }
  } finally {
    attentionLoading = false;
    reloadAttention.disabled = false;
  }
}

function configureAttentionAutoRefresh(target) {
  if (attentionAutoRefreshTimer) {
    clearInterval(attentionAutoRefreshTimer);
    attentionAutoRefreshTimer = null;
  }
  if (target !== "attention") return;
  attentionAutoRefreshTimer = setInterval(() => {
    if (document.hidden || location.hash.replace("#", "") !== "attention") return;
    loadAttention().catch((error) => {
      if (typeof attentionAutoStatus !== "undefined" && attentionAutoStatus) {
        attentionAutoStatus.textContent = error.message || "Falha ao auto atualizar.";
      }
    });
  }, 30000);
}

function severityClass(value) {
  return { "Crítico": "critical", "Alto": "high", "Médio": "medium", "Baixo": "low" }[value] || "low";
}

window.toggleChannelMute = async (id, muted) => {
  await api(`/api/attention-channels/${id}`, { method: "PATCH", body: JSON.stringify({ muted }) });
  await loadAttention();
};

window.toggleChannelWatch = async (id, watch) => {
  await api(`/api/attention-channels/${id}`, { method: "PATCH", body: JSON.stringify({ watch }) });
  await loadAttention();
};

window.resolveAttention = async (id) => {
  await api(`/api/attention-channels/${id}`, { method: "PATCH", body: JSON.stringify({ resolved: true }) });
  await loadAttention();
};

attentionSearch.oninput = () => loadAttention();
attentionSeverity.onchange = () => loadAttention();
reloadAttention.onclick = () => loadAttention();
exportBadChannelsCsv.onclick = () => downloadBadChannelsReport("csv");
exportBadChannelsPdf.onclick = () => downloadBadChannelsReport("pdf");

async function downloadBadChannelsReport(format) {
  const period = encodeURIComponent(badChannelReportPeriod.value || "7 days");
  const button = format === "pdf" ? exportBadChannelsPdf : exportBadChannelsCsv;
  const originalText = button.textContent;
  button.disabled = true;
  button.textContent = "Gerando...";
  try {
    const date = new Date().toISOString().slice(0, 10);
    if (format === "pdf") {
      await downloadBinaryFile(`/api/reports/bad-channels/export.pdf?period=${period}`, `relatorio-canais-ruins-${date}.pdf`, "application/pdf");
    } else {
      await downloadBinaryFile(`/api/reports/bad-channels/export?period=${period}`, `relatorio-canais-ruins-${date}.csv`, "text/csv;charset=utf-16le");
    }
  } finally {
    button.disabled = false;
    button.textContent = originalText;
  }
}

async function downloadBinaryFile(path, name, type) {
  const response = await fetch(path, { headers: { Authorization: `Bearer ${token}` } });
  if (response.status === 401) {
    localStorage.removeItem("cdnMonitorToken");
    localStorage.removeItem("cdnMonitorUser");
    token = null;
    currentUser = null;
    showLogin();
    loginError.textContent = "Sessão expirada. Entre novamente.";
    throw new Error("Sessão expirada. Entre novamente.");
  }
  if (!response.ok) throw new Error(await response.text() || "Falha ao gerar arquivo");
  const blob = new Blob([await response.arrayBuffer()], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}

async function downloadFile(path, name, type) {
  const response = await fetch(path, { headers: { Authorization: `Bearer ${token}` } });
  const text = await response.text();
  if (response.status === 401) {
    localStorage.removeItem("cdnMonitorToken");
    localStorage.removeItem("cdnMonitorUser");
    token = null;
    currentUser = null;
    showLogin();
    loginError.textContent = "Sessão expirada. Entre novamente.";
    throw new Error("Sessão expirada. Entre novamente.");
  }
  if (!response.ok) throw new Error(text || "Falha ao gerar arquivo");
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
}

async function loadNoc() {
  applySlaInfoVisibility();
  const [overview, reliability, maintenance] = await Promise.all([
    api("/api/noc/overview"),
    api(`/api/noc/reliability?period=${encodeURIComponent(nocReliabilityPeriod.value || "7 days")}`),
    currentUser?.role === "admin" ? api("/api/maintenance-windows") : Promise.resolve({ windows: [] })
  ]);
  const statusLabels = { healthy: "OK", degraded: "Degradado", attention: "Atenção", critical: "Crítico" };
  nocStatus.textContent = statusLabels[overview.status] || overview.status;
  nocWatchdog.textContent = overview.watchdog.healthy ? "OK" : "Falha";
  nocMass.textContent = overview.massOutage.events.length;
  nocBitrate.textContent = overview.bitrateAnomalies.channels.length;
  nocMaintenance.textContent = overview.activeMaintenance.length;
  const oscillationSummary = overview.bitrateOscillation?.summary || [];
  const oscillationChannels = overview.bitrateOscillation?.channels || [];
  renderChart(
    "nocBitrateOscillationChart",
    "doughnut",
    oscillationSummary.map((item) => item.severity),
    oscillationSummary.map((item) => item.total),
    "Canais"
  );
  nocOscillationRows = oscillationChannels;
  nocReliabilityRows = reliability.channels || [];
  renderNocOscillationPage();
  renderNocReliabilityPage();

  const mass = overview.massOutage.events.map((item) => `<p><span class="pulse-dot offline"></span><strong>Falha em massa</strong> · ${item.falls} canais<br><small>${new Date(item.bucket).toLocaleString("pt-BR")} · limite ${overview.massOutage.threshold}</small></p>`).join("");
  const bitrate = overview.bitrateAnomalies.channels.map((item) => `<p><strong>${escapeHtml(item.name)}</strong> · queda ${item.drop_percent}% no bitrate há ${formatSeconds(item.duration_seconds || 0)}<br><small>Atual ${item.current_kbps} kbps · menor ${item.min_kbps ?? item.current_kbps} kbps · média ${item.avg_kbps} kbps</small></p>`).join("");
  const oscillation = oscillationChannels.slice(0, 5).map((item) => `<p><strong>${escapeHtml(item.name)}</strong> · oscilação ${item.variation_percent}% no bitrate<br><small>Média ${item.avg_kbps} kbps · ${escapeHtml(item.severity)}</small></p>`).join("");
  const watchdog = overview.watchdog.healthy ? "" : `<p><span class="pulse-dot offline"></span><strong>Watchdog da coleta</strong><br><small>Última coleta atrasada ou falhou. Limite ${overview.watchdog.maxDelayMinutes} min.</small></p>`;
  const maintenanceActive = overview.activeMaintenance.map((item) => `<p><strong>Manutenção ativa</strong> · ${escapeHtml(item.title)}<br><small>${escapeHtml(item.channel_name || item.scope)} · até ${new Date(item.ends_at).toLocaleString("pt-BR")}</small></p>`).join("");
  nocSignalsList.innerHTML = watchdog + mass + bitrate + oscillation + maintenanceActive || "<p>Sem sinais críticos no momento.</p>";

  if (currentUser?.role === "admin") {
    maintenanceList.innerHTML = maintenance.windows.map((item) => `<p><strong>${escapeHtml(item.title)}</strong> · ${item.active ? "ativa" : "inativa"} · ${escapeHtml(item.channel_name || item.scope)}<br><small>${new Date(item.starts_at).toLocaleString("pt-BR")} até ${new Date(item.ends_at).toLocaleString("pt-BR")} · ${escapeHtml(item.notes || "")}</small><br><button class="ghost" onclick="toggleMaintenance('${item.id}', ${!item.active})">${item.active ? "Desativar" : "Ativar"}</button></p>`).join("") || "<p>Nenhuma janela cadastrada.</p>";
  }
}

function paginateRows(rows, page, size) {
  const totalPages = Math.max(1, Math.ceil(rows.length / size));
  const current = Math.min(Math.max(page, 1), totalPages);
  return { current, totalPages, items: rows.slice((current - 1) * size, current * size) };
}

function renderNocOscillationPage() {
  const pageData = paginateRows(nocOscillationRows, nocOscillationPage, 8);
  nocOscillationPage = pageData.current;
  nocBitrateOscillationList.innerHTML = pageData.items.map((item) => `
    <p><strong>${escapeHtml(item.name)}</strong> · oscilação ${item.variation_percent}% · ${escapeHtml(item.severity)}<br><small>Média ${item.avg_kbps} kbps · mínimo ${item.min_kbps} kbps · máximo ${item.max_kbps} kbps · ${item.samples} amostras</small></p>
  `).join("") || "<p>Sem oscilação relevante nas últimas 2 horas.</p>";
  nocOscillationPageInfo.textContent = `${pageData.current}/${pageData.totalPages} · ${nocOscillationRows.length} itens`;
  prevNocOscillation.disabled = pageData.current <= 1;
  nextNocOscillation.disabled = pageData.current >= pageData.totalPages;
}

function renderNocReliabilityPage() {
  const pageData = paginateRows(nocReliabilityRows, nocReliabilityPage, 10);
  nocReliabilityPage = pageData.current;
  nocReliabilityBody.innerHTML = pageData.items.map((item) => `
    <tr>
      <td><strong>${escapeHtml(item.name)}</strong><br><small>N. ${item.number ?? "-"}</small></td>
      <td><span class="status ${item.normalized_status}">${labelStatus(item.normalized_status)}</span></td>
      <td>${Number(item.uptime_percent || 0).toFixed(3)}%</td>
      <td>${item.falls}</td>
      <td>${formatSeconds(item.downtime_seconds)}</td>
      <td>${formatSeconds(item.mttr_seconds)}</td>
      <td>${formatSeconds(item.mtbf_seconds)}</td>
    </tr>
  `).join("") || `<tr><td colspan="7">Sem quedas no período selecionado.</td></tr>`;
  nocReliabilityPageInfo.textContent = `${pageData.current}/${pageData.totalPages} · ${nocReliabilityRows.length} itens`;
  prevNocReliability.disabled = pageData.current <= 1;
  nextNocReliability.disabled = pageData.current >= pageData.totalPages;
}

async function loadOperation() {
  const data = await loadOpsOverview();
  opLast.textContent = data.lastRun?.finished_at ? new Date(data.lastRun.finished_at).toLocaleTimeString("pt-BR") : "-";
  opProblems.textContent = data.problems.length;
  opProviders.textContent = data.providers.active || 0;
  opProvidersOffline.textContent = data.providers.offline || 0;
  opTraffic.textContent = mbps(data.network.total_kbps);
  operationSummary.innerHTML = `
    <p><strong>Coleta</strong><br><small>Status: ${escapeHtml(data.lastRun?.status || "-")} · Canais: ${data.lastRun?.total_channels ?? "-"} · Stable: ${data.lastRun?.stable_channels ?? "-"} · Unstable: ${data.lastRun?.unstable_channels ?? "-"} · Offline: ${data.lastRun?.offline_channels ?? "-"}</small></p>
    <p><strong>Ponte de autenticação</strong><br><small>${data.providers.active || 0} URLs ativas, ${data.providers.online || 0} online, ${data.providers.offline || 0} offline.</small></p>
    <p><strong>Tráfego CDN</strong><br><small>${mbps(data.network.total_kbps)} Mbps estimados na última coleta.</small></p>`;
}

reloadNetwork.onclick = () => loadNetwork();
reloadAlerts.onclick = () => loadAlertsPage();
reloadOperation.onclick = () => loadOperation();
reloadNoc.onclick = () => loadNoc();
nocReliabilityPeriod.onchange = () => { nocReliabilityPage = 1; loadNoc(); };
prevNocOscillation.onclick = () => { nocOscillationPage -= 1; renderNocOscillationPage(); };
nextNocOscillation.onclick = () => { nocOscillationPage += 1; renderNocOscillationPage(); };
prevNocReliability.onclick = () => { nocReliabilityPage -= 1; renderNocReliabilityPage(); };
nextNocReliability.onclick = () => { nocReliabilityPage += 1; renderNocReliabilityPage(); };

maintenanceForm.onsubmit = async (event) => {
  event.preventDefault();
  const form = new FormData(maintenanceForm);
  const startsAt = new Date(form.get("startsAt")).toISOString();
  const endsAt = new Date(form.get("endsAt")).toISOString();
  await api("/api/maintenance-windows", {
    method: "POST",
    body: JSON.stringify({
      title: form.get("title"),
      scope: form.get("scope"),
      channelId: form.get("channelId") || null,
      startsAt,
      endsAt,
      active: form.get("active") === "true",
      notes: form.get("notes") || ""
    })
  });
  maintenanceForm.reset();
  await loadNoc();
};

window.toggleMaintenance = async (id, active) => {
  await api(`/api/maintenance-windows/${id}`, { method: "PATCH", body: JSON.stringify({ active }) });
  await loadNoc();
};

async function loadSettings() {
  const data = await api("/api/settings");
  const map = Object.fromEntries(data.settings.map((x) => [x.key, x.value]));
  settingsForm.cdnBaseUrl.value = map["cdn.baseUrl"] || "";
  settingsForm.cdnChannelPath.value = map["cdn.channelPath"] || "/origin/channel/index";
  settingsForm.cdnOrganizationName.value = map["cdn.organizationName"] || "Main Org.";
  settingsForm.cdnUsername.value = map["cdn.username"] || "";
  settingsForm.collectIntervalSeconds.value = map["collector.intervalSeconds"] || 60;
  settingsForm.channelRestartEnabled.checked = map["cdn.autoRestart.enabled"] !== "false";
  settingsForm.channelStartDisabled.checked = map["cdn.channelStart.disabled"] !== "false";
  settingsForm.channelRestartTime.value = map["cdn.autoRestart.time"] || "04:00";
  settingsForm.channelRestartTimezone.value = map["cdn.autoRestart.timezone"] || "America/Bahia";
  settingsForm.channelRestartWindowMinutes.value = map["cdn.autoRestart.windowMinutes"] || 90;
  settingsForm.alertsEnabled.checked = map["alerts.enabled"] === "true";
  settingsForm.alertCooldownMinutes.value = map["alerts.cooldownMinutes"] || 15;
  settingsForm.alertMinProblemSeconds.value = map["alerts.minProblemSeconds"] || 120;
  settingsForm.alertMinRecoverySeconds.value = map["alerts.minRecoverySeconds"] || 120;
  settingsForm.alertMaxPerChannelHour.value = map["alerts.maxPerChannelHour"] || 4;
  settingsForm.alertMaxPerChannelDay.value = map["alerts.maxPerChannelDay"] || 3;
  settingsForm.alertRecurringFallsPerHour.value = map["alerts.recurringFallsPerHour"] || 3;
  settingsForm.alertRecurringFallsPerDay.value = map["alerts.recurringFallsPerDay"] || 5;
  settingsForm.alertRecurringCooldownHours.value = map["alerts.recurringCooldownHours"] || 6;
  settingsForm.alertSummaryEnabled.checked = map["alerts.summaryEnabled"] !== "false";
  settingsForm.alertSummaryTime1.value = map["alerts.summaryTime1"] || "12:00";
  settingsForm.alertSummaryTime2.value = map["alerts.summaryTime2"] || "00:00";
  settingsForm.alertSummarySendIfEmpty.checked = map["alerts.summarySendIfEmpty"] === "true";
  settingsForm.alertSummaryLimitMode.value = map["alerts.summaryLimitMode"] || "top10";
  settingsForm.alertSummaryMaxChannels.value = map["alerts.summaryMaxChannels"] || 10;
  settingsForm.alertNightlyEnabled.checked = map["alerts.nightlyEnabled"] !== "false";
  settingsForm.alertNightlyTime.value = map["alerts.nightlyTime"] || "23:55";
  settingsForm.alertNightlyTopChannels.value = map["alerts.nightlyTopChannels"] || 10;
  settingsForm.alertNightlyTopVod.value = map["alerts.nightlyTopVod"] || 10;
  settingsForm.alertSendRecovery.checked = map["alerts.sendRecovery"] !== "false";
  settingsForm.alertGroupThreshold.value = map["alerts.groupThreshold"] || 5;
  settingsForm.whatsappProvider.value = map["whatsapp.provider"] || "external_send";
  settingsForm.whatsappEvolutionServer.value = map["whatsapp.evolutionServer"] || "";
  settingsForm.whatsappInstanceName.value = map["whatsapp.instanceName"] || "";
  settingsForm.whatsappDestination.value = map["whatsapp.destination"] || "";
  settingsForm.whatsappConnectionName.value = map["whatsapp.connectionName"] || "";
  settingsForm.whatsappConnectionId.value = map["whatsapp.connectionId"] || "";
  settingsForm.emailEnabled.checked = map["email.enabled"] === "true";
  settingsForm.emailSmtpHost.value = map["email.smtpHost"] || "";
  settingsForm.emailSmtpPort.value = map["email.smtpPort"] || 587;
  settingsForm.emailSmtpSecure.checked = map["email.smtpSecure"] === "true";
  settingsForm.emailSmtpUser.value = map["email.smtpUser"] || "";
  settingsForm.emailFrom.value = map["email.from"] || "";
  settingsForm.emailAdminNotify.value = map["email.adminNotify"] || "";
  settingsForm.emailBccDefault.value = map["email.bccDefault"] || "";
  settingsForm.emailResetTokenMinutes.value = map["email.resetTokenMinutes"] || 30;
  settingsForm.nocWatchdogMaxDelayMinutes.value = map["noc.watchdogMaxDelayMinutes"] || 5;
  settingsForm.nocMassOutageThreshold.value = map["noc.massOutageThreshold"] || 10;
  settingsForm.nocBitrateDropPercent.value = map["noc.bitrateDropPercent"] || 60;
  settingsForm.nocBitrateDropMinSeconds.value = map["noc.bitrateDropMinSeconds"] || 120;
  settingsForm.nocBitrateMinBaselineKbps.value = map["noc.bitrateMinBaselineKbps"] || 300;
  const recipients = await api("/api/alert-recipients");
  recipientsList.innerHTML = recipients.recipients.map((r) => `
    <form class="recipient-row" onsubmit="saveRecipient(event, '${r.id}')">
      <input name="name" value="${escapeAttr(r.name)}" required />
      <input name="phone" value="${escapeAttr(r.phone)}" required />
      <select name="active"><option value="true" ${r.active ? "selected" : ""}>Ativo</option><option value="false" ${!r.active ? "selected" : ""}>Inativo</option></select>
      <label class="check"><input name="alertIndividual" type="checkbox" ${r.alert_individual ? "checked" : ""} /> Individual</label>
      <label class="check"><input name="alertSummary" type="checkbox" ${r.alert_summary ? "checked" : ""} /> Resumo</label>
      <label class="check"><input name="alertNightly" type="checkbox" ${r.alert_nightly ? "checked" : ""} /> Noite</label>
      <label class="check"><input name="alertAutomation" type="checkbox" ${r.alert_automation ? "checked" : ""} /> Automação</label>
      <input name="quietStart" type="time" value="${escapeAttr(r.quiet_start || "")}" title="Início do silêncio" />
      <input name="quietEnd" type="time" value="${escapeAttr(r.quiet_end || "")}" title="Fim do silêncio" />
      <input name="notes" value="${escapeAttr(r.notes || "")}" placeholder="Observação" />
      <div class="row-actions">
        <button type="submit">Salvar</button>
        <button type="button" class="ghost" onclick="toggleRecipient('${r.id}', ${!r.active})">${r.active ? "Desativar" : "Ativar"}</button>
      </div>
    </form>`).join("") || "<p>Nenhum número cadastrado.</p>";
  await loadChannelRestartAutomation();
}

async function loadChannelRestartAutomation() {
  const statusEl = document.getElementById("channelRestartAutomationStatus");
  const runsEl = document.getElementById("channelRestartRuns");
  if (!statusEl || !runsEl) return;
  const data = await api("/api/channel-restart-automation");
  const settings = data.settings || {};
  const restartButton = document.getElementById("restartChannelsNow");
  const locked = Boolean(settings.startDisabled);
  statusEl.textContent = `${locked ? "Start/reinício bloqueado" : settings.enabled ? "Automação ativa" : "Automação desativada"} · ${settings.time || "04:00"} · ${settings.timezone || "America/Bahia"} · janela ${settings.windowMinutes || 90} min · ${locked ? "backend bloqueia /origin/channel/restart-all" : "usa POST /origin/channel/restart-all"}`;
  if (restartButton) {
    restartButton.disabled = locked;
    restartButton.textContent = locked ? "Start desabilitado" : "Reiniciar agora";
    restartButton.title = locked ? "A trava Bloquear start/reinício de canais está ativa nas configurações." : "Enviar restart-all para a CDN";
  }
  runsEl.innerHTML = (data.runs || []).map((run) => `
    <p><strong>${run.trigger_type === "manual" ? "Manual" : "Agendada"} · ${escapeHtml(run.status)}</strong><br>
    <small>${new Date(run.started_at).toLocaleString("pt-BR")} ${run.finished_at ? `até ${new Date(run.finished_at).toLocaleString("pt-BR")}` : ""} · canais: ${run.channel_count || 0} · HTTP ${run.response_status || "-"}${run.error_message ? ` · ${escapeHtml(run.error_message)}` : ""}</small></p>
  `).join("") || "<p>Nenhuma execução registrada.</p>";
}

async function loadUsers() {
  const [users, registrations] = await Promise.all([api("/api/users"), api("/api/registration-requests")]);
  registrationRequestsList.innerHTML = registrations.requests.map((request) => `
    <div class="event-list-item">
      <p><strong>${escapeHtml(request.name)}</strong> · ${escapeHtml(request.email)} · ${escapeHtml(request.phone)}<br>
      <small>Status: ${escapeHtml(request.status)} · Perfil: ${escapeHtml(request.requested_role)} · ${new Date(request.created_at).toLocaleString("pt-BR")}</small></p>
      ${request.status === "pending" ? `<div class="row-actions">
        <select id="role-${request.id}"><option value="viewer">Visualização</option><option value="operator">Operador</option></select>
        <button type="button" onclick="approveRegistration('${request.id}')">Aprovar</button>
        <button type="button" class="danger" onclick="rejectRegistration('${request.id}')">Rejeitar</button>
      </div>` : `<small>Revisado por ${escapeHtml(request.reviewed_by_email || "-")} ${request.reviewed_at ? new Date(request.reviewed_at).toLocaleString("pt-BR") : ""}</small>`}
    </div>
  `).join("") || "<p>Nenhuma solicitação de acesso.</p>";
  usersList.innerHTML = users.users.map((u) => `
    <form class="user-row" onsubmit="savePanelUser(event, '${u.id}')">
      <div><strong>${escapeHtml(u.active ? "Ativo" : "Bloqueado")}</strong><br><small>${u.last_login_at ? `último acesso ${new Date(u.last_login_at).toLocaleString("pt-BR")}` : "sem acesso recente"}${u.last_code_at ? ` · código ${new Date(u.last_code_at).toLocaleString("pt-BR")}` : ""}</small></div>
      <input name="name" value="${escapeAttr(u.name)}" required />
      <input name="email" type="email" value="${escapeAttr(u.email)}" required />
      <input name="phone" inputmode="tel" value="${escapeAttr(u.phone || "")}" placeholder="Telefone" required />
      <select name="role">
        <option value="viewer" ${u.role === "viewer" ? "selected" : ""}>Visualização</option>
        <option value="operator" ${u.role === "operator" ? "selected" : ""}>Operador</option>
        <option value="admin" ${u.role === "admin" ? "selected" : ""}>Admin</option>
      </select>
      <select name="active"><option value="true" ${u.active ? "selected" : ""}>Ativo</option><option value="false" ${!u.active ? "selected" : ""}>Inativo</option></select>
      <div class="row-actions">
        <input name="password" type="password" placeholder="Nova senha" />
        <button type="submit">Salvar</button>
        <button type="button" class="ghost" onclick="togglePanelUser('${u.id}', ${!u.active})">${u.active ? "Bloquear" : "Liberar"}</button>
        <button type="button" class="ghost" onclick="resetPanelUserPassword('${u.id}')">Reset senha</button>
        <button type="button" class="ghost" onclick="sendPanelUserCode('${u.id}')">Enviar código</button>
        <button type="button" class="danger" onclick="deletePanelUser('${u.id}')">Excluir</button>
      </div>
    </form>`).join("");
}

window.approveRegistration = async (id) => {
  const role = document.getElementById(`role-${id}`)?.value || "viewer";
  await api(`/api/registration-requests/${id}/approve`, { method: "POST", body: JSON.stringify({ role }) });
  await loadUsers();
};

window.rejectRegistration = async (id) => {
  const notes = prompt("Motivo da rejeição (opcional):") || "";
  await api(`/api/registration-requests/${id}/reject`, { method: "POST", body: JSON.stringify({ notes }) });
  await loadUsers();
};

settingsForm.onsubmit = async (event) => {
  event.preventDefault();
  const form = new FormData(settingsForm);
  await api("/api/settings", {
    method: "PUT",
    body: JSON.stringify({
      cdnBaseUrl: form.get("cdnBaseUrl"),
      cdnChannelPath: form.get("cdnChannelPath"),
      cdnOrganizationName: form.get("cdnOrganizationName"),
      cdnUsername: form.get("cdnUsername"),
      cdnPassword: form.get("cdnPassword") || undefined,
      collectIntervalSeconds: Number(form.get("collectIntervalSeconds")),
      channelRestartEnabled: settingsForm.channelRestartEnabled.checked,
      channelStartDisabled: settingsForm.channelStartDisabled.checked,
      channelRestartTime: form.get("channelRestartTime"),
      channelRestartTimezone: form.get("channelRestartTimezone"),
      channelRestartWindowMinutes: Number(form.get("channelRestartWindowMinutes")),
      alertsEnabled: settingsForm.alertsEnabled.checked,
      alertCooldownMinutes: Number(form.get("alertCooldownMinutes")),
      alertMinProblemSeconds: Number(form.get("alertMinProblemSeconds")),
      alertMinRecoverySeconds: Number(form.get("alertMinRecoverySeconds")),
      alertMaxPerChannelHour: Number(form.get("alertMaxPerChannelHour")),
      alertMaxPerChannelDay: Number(form.get("alertMaxPerChannelDay")),
      alertRecurringFallsPerHour: Number(form.get("alertRecurringFallsPerHour")),
      alertRecurringFallsPerDay: Number(form.get("alertRecurringFallsPerDay")),
      alertRecurringCooldownHours: Number(form.get("alertRecurringCooldownHours")),
      alertSummaryEnabled: settingsForm.alertSummaryEnabled.checked,
      alertSummaryTime1: form.get("alertSummaryTime1"),
      alertSummaryTime2: form.get("alertSummaryTime2"),
      alertSummarySendIfEmpty: settingsForm.alertSummarySendIfEmpty.checked,
      alertSummaryLimitMode: form.get("alertSummaryLimitMode"),
      alertSummaryMaxChannels: Number(form.get("alertSummaryMaxChannels")),
      alertNightlyEnabled: settingsForm.alertNightlyEnabled.checked,
      alertNightlyTime: form.get("alertNightlyTime"),
      alertNightlyTopChannels: Number(form.get("alertNightlyTopChannels")),
      alertNightlyTopVod: Number(form.get("alertNightlyTopVod")),
      alertSendRecovery: settingsForm.alertSendRecovery.checked,
      alertGroupThreshold: Number(form.get("alertGroupThreshold")),
      whatsappProvider: form.get("whatsappProvider"),
      whatsappEvolutionServer: form.get("whatsappEvolutionServer") || undefined,
      whatsappInstanceName: form.get("whatsappInstanceName") || undefined,
      whatsappInstanceToken: form.get("whatsappInstanceToken") || undefined,
      whatsappDestination: form.get("whatsappDestination"),
      whatsappConnectionName: form.get("whatsappConnectionName"),
      whatsappConnectionId: form.get("whatsappConnectionId"),
      emailEnabled: settingsForm.emailEnabled.checked,
      emailSmtpHost: form.get("emailSmtpHost") || undefined,
      emailSmtpPort: Number(form.get("emailSmtpPort")),
      emailSmtpSecure: settingsForm.emailSmtpSecure.checked,
      emailSmtpUser: form.get("emailSmtpUser") || undefined,
      emailSmtpPass: form.get("emailSmtpPass") || undefined,
      emailFrom: form.get("emailFrom") || undefined,
      emailAdminNotify: form.get("emailAdminNotify") || "",
      emailBccDefault: form.get("emailBccDefault") || "",
      emailResetTokenMinutes: Number(form.get("emailResetTokenMinutes")),
      nocWatchdogMaxDelayMinutes: Number(form.get("nocWatchdogMaxDelayMinutes")),
      nocMassOutageThreshold: Number(form.get("nocMassOutageThreshold")),
      nocBitrateDropPercent: Number(form.get("nocBitrateDropPercent")),
      nocBitrateDropMinSeconds: Number(form.get("nocBitrateDropMinSeconds")),
      nocBitrateMinBaselineKbps: Number(form.get("nocBitrateMinBaselineKbps"))
    })
  });
  await loadSettings();
};

document.getElementById("restartChannelsNow")?.addEventListener("click", async () => {
  if (!confirm("Confirmar reinício imediato dos canais na CDN?")) return;
  const button = document.getElementById("restartChannelsNow");
  const oldText = button?.textContent || "Reiniciar agora";
  if (button) {
    button.disabled = true;
    button.textContent = "Reiniciando...";
  }
  try {
    const result = await api("/api/channel-restart-automation/run-now", { method: "POST" });
    alert(`Reinício enviado para a CDN. HTTP ${result.responseStatus || "-"}.`);
    await loadChannelRestartAutomation();
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = oldText;
    }
  }
});

userForm.onsubmit = async (event) => {
  event.preventDefault();
  const form = new FormData(userForm);
  await api("/api/users", {
    method: "POST",
    body: JSON.stringify({
      name: form.get("name"),
      email: form.get("email"),
      phone: form.get("phone"),
      role: form.get("role"),
      password: form.get("password"),
      active: true
    })
  });
  userForm.reset();
  await loadUsers();
};

window.savePanelUser = async (event, id) => {
  event.preventDefault();
  const form = new FormData(event.target);
  const password = form.get("password");
  await api(`/api/users/${id}`, {
    method: "PATCH",
    body: JSON.stringify({
      name: form.get("name"),
      email: form.get("email"),
      phone: form.get("phone"),
      role: form.get("role"),
      active: form.get("active") === "true",
      password: password ? password : undefined
    })
  });
  await loadUsers();
};

window.deletePanelUser = async (id) => {
  if (!confirm("Excluir este usuário de acesso?")) return;
  await api(`/api/users/${id}`, { method: "DELETE" });
  await loadUsers();
};

window.togglePanelUser = async (id, active) => {
  await api(`/api/users/${id}/block`, { method: "POST", body: JSON.stringify({ active }) });
  await loadUsers();
};

window.resetPanelUserPassword = async (id) => {
  const sendWhatsapp = confirm("Avisar o usuário por WhatsApp que a senha foi redefinida? A senha temporária não será enviada por mensagem.");
  const result = await api(`/api/users/${id}/reset-password`, { method: "POST", body: JSON.stringify({ sendWhatsapp }) });
  alert(`Senha temporária: ${result.temporaryPassword}${result.whatsappSent ? "\n\nAviso enviado por WhatsApp sem expor a senha." : ""}`);
  await loadUsers();
};

window.sendPanelUserCode = async (id) => {
  const result = await api(`/api/users/${id}/send-code`, { method: "POST" });
  alert(result.message || "Código enviado.");
  await loadUsers();
};

recipientForm.onsubmit = async (event) => {
  event.preventDefault();
  const form = new FormData(recipientForm);
  await api("/api/alert-recipients", {
    method: "POST",
    body: JSON.stringify(recipientPayload(form, recipientForm))
  });
  recipientForm.reset();
  recipientForm.name.value = "Operação";
  await loadSettings();
};

window.toggleRecipient = async (id, active) => {
  await api(`/api/alert-recipients/${id}`, { method: "PATCH", body: JSON.stringify({ active }) });
  await loadSettings();
};

window.saveRecipient = async (event, id) => {
  event.preventDefault();
  const form = new FormData(event.target);
  await api(`/api/alert-recipients/${id}`, { method: "PATCH", body: JSON.stringify(recipientPayload(form, event.target)) });
  await loadSettings();
};

function recipientPayload(form, element) {
  return {
    name: form.get("name"),
    phone: form.get("phone"),
    active: form.get("active") === "true",
    alertIndividual: element.alertIndividual.checked,
    alertSummary: element.alertSummary.checked,
    alertNightly: element.alertNightly.checked,
    alertAutomation: element.alertAutomation.checked,
    quietStart: form.get("quietStart") || "",
    quietEnd: form.get("quietEnd") || "",
    notes: form.get("notes") || ""
  };
}

async function loadDevices() {
  const data = await api("/api/cdn-devices/options");
  window.lastCdnSessions = data.activeSessions;
  window.lastCdnAccountMatches = [];
  cdnSessionForm.lifetime.value = data.settings.lifetime || 864000;
  cdnSessionForm.economic.value = data.settings.economic ? "true" : "false";
  cdnSessionForm.lifetime.min = data.settings.minLifetime || 30;
  cdnSessionForm.lifetime.max = data.settings.maxLifetime || 864000;
  if (deviceSearchStatus) deviceSearchStatus.textContent = `${data.activeSessions.length} sessão(ões) ativa(s) carregada(s) pela grid real da CDN.`;
  renderDevicesList();
}

function renderDevicesList() {
  const term = (deviceSearch?.value || "").toLowerCase();
  const sessions = (window.lastCdnSessions || []).filter((item) => `${item.user} ${item.agent} ${item.id} ${item.createdAt} ${item.lastAccess}`.toLowerCase().includes(term));
  const accounts = (window.lastCdnAccountMatches || []).filter((item) => `${item.name} ${item.username} ${item.email} ${item.id}`.toLowerCase().includes(term));
  const sessionRows = sessions.map((item) => `
    <label class="device-row">
      <input type="checkbox" value="${escapeAttr(item.id)}" />
      <strong>${escapeHtml(item.user)}</strong>
      <span>${escapeHtml(item.agent)}<br><small>ID CDN: ${escapeHtml(item.id)}</small></span>
      <span>${escapeHtml(item.createdAt)}</span>
      <span>${escapeHtml(item.lastAccess)}</span>
      <span>${escapeHtml(item.active)}</span>
    </label>`).join("");
  const accountRows = accounts.map((item) => `
    <label class="device-row">
      <input type="checkbox" value="${escapeAttr(item.id)}" />
      <strong>${escapeHtml(item.username)}</strong>
      <span>Conta CDN encontrada<br><small>ID CDN: ${escapeHtml(item.id)} · ${escapeHtml(item.email || "-")}</small></span>
      <span>${escapeHtml(item.name || "-")}</span>
      <span>Conta local</span>
      <span>Limpeza disponível</span>
    </label>`).join("");
  cdnDevicesList.innerHTML = sessionRows + accountRows || "<p>Nenhuma sessão ativa encontrada na CDN. Use Buscar conta para localizar pelo login e liberar dispositivos.</p>";
  clearSelectedDevices.disabled = !(sessions.length || accounts.length);
  clearAllDevices.disabled = !(window.lastCdnSessions || []).length;
  selectAllDevices.disabled = !(sessions.length || accounts.length);
}

cdnSessionForm.onsubmit = async (event) => {
  event.preventDefault();
  await api("/api/cdn-devices/session", {
    method: "PUT",
    body: JSON.stringify({ lifetime: Number(cdnSessionForm.lifetime.value), economic: cdnSessionForm.economic.value === "true" })
  });
  await loadDevices();
};

reloadDevices.onclick = () => loadDevices();
deviceSearch.oninput = () => renderDevicesList();
searchCdnAccountDevices.onclick = async () => {
  const term = (deviceSearch.value || "").trim();
  if (term.length < 3) return alert("Informe ao menos 3 caracteres do login.");
  deviceSearchStatus.textContent = "Buscando conta diretamente na CDN...";
  const data = await api(`/api/cdn-devices/search?term=${encodeURIComponent(term)}`);
  window.lastCdnAccountMatches = data.accounts || [];
  deviceSearchStatus.textContent = window.lastCdnAccountMatches.length
    ? `${window.lastCdnAccountMatches.length} conta(s) encontrada(s). Selecione e limpe ou use Limpar login informado.`
    : "Nenhuma conta local encontrada para este login na CDN.";
  renderDevicesList();
};
clearLoginDevices.onclick = async () => {
  const login = (deviceSearch.value || "").trim();
  if (login.length < 3) return alert("Informe o login do cliente antes de limpar.");
  if (!confirm(`Limpar dispositivos da conta CDN vinculada ao login ${login}?`)) return;
  deviceSearchStatus.textContent = "Limpando dispositivos pela rota oficial da CDN...";
  const data = await api("/api/cdn-devices/clear-login", { method: "POST", body: JSON.stringify({ login }) });
  window.lastCdnSessions = data.activeSessions || [];
  window.lastCdnAccountMatches = data.matchedAccounts || [];
  deviceSearchStatus.textContent = data.cleared
    ? `Limpeza enviada para ${data.cleared} conta(s) CDN encontrada(s).`
    : "Nenhuma conta CDN encontrada para limpar.";
  renderDevicesList();
};
selectAllDevices.onclick = () => cdnDevicesList.querySelectorAll("input[type='checkbox']").forEach((input) => input.checked = true);
clearAllDevices.onclick = async () => {
  const ids = (window.lastCdnSessions || []).map((item) => item.id);
  await api("/api/cdn-devices/clear", { method: "POST", body: JSON.stringify({ ids }) });
  await loadDevices();
};

clearSelectedDevices.onclick = async () => {
  const ids = [...cdnDevicesList.querySelectorAll("input:checked")].map((input) => input.value);
  await api("/api/cdn-devices/clear", { method: "POST", body: JSON.stringify({ ids }) });
  await loadDevices();
};

dashLoadDevices.onclick = () => loadDashboardDevices(true);
dashOpenDevices.onclick = () => {
  location.hash = "devices";
  route();
};
dashSelectDevices.onclick = () => dashDevicesList.querySelectorAll("input[type='checkbox']").forEach((input) => input.checked = true);
dashClearSelectedDevices.onclick = async () => {
  const ids = [...dashDevicesList.querySelectorAll("input:checked")].map((input) => input.value);
  if (!ids.length) return alert("Selecione ao menos um dispositivo.");
  await api("/api/cdn-devices/clear", { method: "POST", body: JSON.stringify({ ids }) });
  await loadDashboardDevices(true);
};

async function loadCdnResources() {
  const [data] = await Promise.all([api("/api/cdn-resources"), loadCdnOrganizerJobs(), loadStreamNormalizerJobs()]);
  cdnResourcesMeta.textContent = `Origem: ${data.baseUrl || "-"} · leitura: ${new Date(data.scannedAt).toLocaleString("pt-BR")} · rota: ${data.scannedPath}`;
  cdnResourcesBody.innerHTML = data.resources.map((item) => `
    <tr>
      <td><strong>${escapeHtml(item.module || item.label)}</strong><br><small>${escapeHtml(item.label || "")}</small></td>
      <td><code>${escapeHtml(item.path)}</code></td>
      <td><span class="status ${item.status === "integrated" ? "stable" : item.status === "mapped" ? "unstable" : "offline"}">${item.status === "integrated" ? "Integrado" : item.status === "mapped" ? "Mapeado" : "Pendente"}</span></td>
      <td><a class="ghost-link" href="${escapeAttr(item.localRoute || "#cdnResources")}">Abrir</a></td>
      <td>${escapeHtml(item.note || "-")}</td>
    </tr>
  `).join("") || `<tr><td colspan="5">Nenhum recurso encontrado na leitura atual.</td></tr>`;
  const formText = (data.forms || []).map((form) => `<p><strong>Formulário</strong> · ${escapeHtml(form.method)} · ${escapeHtml(form.action || "rota atual")}</p>`).join("");
  const buttonText = (data.buttons || []).map((button) => `<p><strong>Botão</strong> · ${escapeHtml(button.label)}</p>`).join("");
  cdnResourcesActions.innerHTML = formText + buttonText || "<p>Nenhum formulário/botão detectado nesta página.</p>";
}

reloadCdnResources.onclick = () => loadCdnResources();

async function loadStreamNormalizerJobs() {
  if (typeof streamNormalizerJobs === "undefined" || !streamNormalizerJobs) return;
  const data = await api("/api/cdn-stream-normalizer/jobs");
  streamNormalizerJobs.innerHTML = data.jobs.map((job) => `
    <p>
      <strong>${streamNormalizerModeLabel(job.mode)}</strong> · ${escapeHtml(job.status)} · ${job.progress || 0}%
      <small>${new Date(job.createdAt).toLocaleString("pt-BR")} · ${escapeHtml(job.message || "-")}</small>
      ${job.error ? `<code>${escapeHtml(job.error)}</code>` : ""}
      <span class="row-actions"><button class="ghost" type="button" onclick="watchStreamNormalizerJob('${job.id}')">Acompanhar</button></span>
    </p>
  `).join("") || "<p>Nenhuma normalização executada ainda.</p>";
}

function streamNormalizerModeLabel(mode) {
  return mode === "apply" ? "Aplicação" : mode === "rollback" ? "Rollback" : "Dry-run";
}

startStreamNormalizerDryRun.onclick = async () => {
  applyStreamNormalizer.disabled = true;
  rollbackStreamNormalizer.disabled = true;
  streamNormalizerStatus.textContent = "Iniciando auditoria em dry-run. A CDN será consultada de forma sequencial para não gerar carga excessiva.";
  streamNormalizerReport.innerHTML = "";
  streamNormalizerSummary.innerHTML = "";
  const data = await api("/api/cdn-stream-normalizer/dry-run", { method: "POST" });
  currentStreamNormalizerJobId = data.job.id;
  await loadStreamNormalizerJobs();
  watchStreamNormalizerJob(currentStreamNormalizerJobId);
};

applyStreamNormalizer.onclick = async () => {
  if (!currentStreamNormalizerJobId) return alert("Execute um dry-run primeiro.");
  if (!confirm("Aplicar a normalização na CDN 45.184.114.99? Será criado backup antes de remover entradas duplicadas.")) return;
  applyStreamNormalizer.disabled = true;
  rollbackStreamNormalizer.disabled = true;
  streamNormalizerStatus.textContent = "Aplicando correção com backup. Não feche esta tela até acompanhar o status.";
  const data = await api(`/api/cdn-stream-normalizer/jobs/${currentStreamNormalizerJobId}/apply`, { method: "POST" });
  currentStreamNormalizerApplyJobId = data.job.id;
  await loadStreamNormalizerJobs();
  watchStreamNormalizerJob(currentStreamNormalizerApplyJobId);
};

rollbackStreamNormalizer.onclick = async () => {
  if (!currentStreamNormalizerApplyJobId) return alert("Nenhum apply concluído nesta sessão para rollback.");
  if (!confirm("Restaurar as entradas removidas no último apply? O rollback recria os fluxos a partir do backup.")) return;
  rollbackStreamNormalizer.disabled = true;
  const data = await api(`/api/cdn-stream-normalizer/jobs/${currentStreamNormalizerApplyJobId}/rollback`, { method: "POST" });
  await loadStreamNormalizerJobs();
  watchStreamNormalizerJob(data.job.id);
};

window.watchStreamNormalizerJob = async (id) => {
  if (streamNormalizerTimer) clearTimeout(streamNormalizerTimer);
  const data = await api(`/api/cdn-stream-normalizer/jobs/${id}`);
  const job = data.job;
  streamNormalizerStatus.textContent = `${streamNormalizerModeLabel(job.mode)}: ${job.status} · ${job.progress || 0}% · ${job.message || "-"}`;
  if (job.report) renderStreamNormalizerReport(job);
  if (job.status === "running" || job.status === "pending") {
    streamNormalizerTimer = setTimeout(() => watchStreamNormalizerJob(id), 4000);
  } else {
    if (job.mode === "dry-run" && job.status === "completed") {
      currentStreamNormalizerJobId = job.id;
      applyStreamNormalizer.disabled = !(job.report?.plannedRemovals > 0);
    }
    if (job.mode === "apply" && job.status === "completed") {
      currentStreamNormalizerApplyJobId = job.id;
      rollbackStreamNormalizer.disabled = !job.report?.backupFile;
    }
    await loadStreamNormalizerJobs();
  }
};

function renderStreamNormalizerReport(job) {
  const report = job.report;
  streamNormalizerSummary.innerHTML = `
    <article><span>Canais auditados</span><strong>${report.scannedChannels || 0}</strong><small>Somente ${escapeHtml(report.targetHost || "45.184.114.99")}</small></article>
    <article><span>Afetados</span><strong>${report.affectedChannels || 0}</strong><small>Com correção sugerida</small></article>
    <article><span>Grupos duplicados</span><strong>${report.duplicateGroupChannels || 0}</strong><small>Por posição/group</small></article>
    <article><span>RTMP misturado</span><strong>${report.rtmpMixedChannels || 0}</strong><small>RTMP + hplay/hubby</small></article>
    <article><span>Remoções</span><strong>${report.plannedRemovals || 0}</strong><small>Entradas, não canais</small></article>
    <article><span>Moves</span><strong>${report.plannedMoves || 0}</strong><small>Trocas de group</small></article>
  `;
  const items = (report.channels || []).slice(0, 120);
  streamNormalizerReport.innerHTML = `
    <table>
      <thead><tr><th>Canal</th><th>Motivo</th><th>Manter</th><th>Remover</th><th>Mover group</th><th>Grupos</th></tr></thead>
      <tbody>${items.map((item) => `
        <tr>
          <td><strong>${escapeHtml(item.channel.name)}</strong><br><small>ID ${escapeHtml(item.channel.externalId)} · N. ${item.channel.number ?? "-"}</small></td>
          <td>${escapeHtml((item.reasons || []).join(" · ") || "-")}</td>
          <td>${item.keep ? `<strong>${escapeHtml(item.keep.typeLabel)}</strong><br><code>${escapeHtml(item.keep.uri)}</code><small>grupo ${escapeHtml(item.keep.group)} · id ${escapeHtml(item.keep.id)}</small>` : "-"}</td>
          <td>${(item.remove || []).map((stream) => `<p><strong>${escapeHtml(stream.typeLabel)}</strong> · grupo ${escapeHtml(stream.group)} · id ${escapeHtml(stream.id)}<br><code>${escapeHtml(stream.uri)}</code></p>`).join("") || "-"}</td>
          <td>${(item.move || []).map((move) => `<p><strong>${escapeHtml(move.stream.typeLabel)}</strong> · id ${escapeHtml(move.stream.id)}<br>grupo ${escapeHtml(move.stream.group)} → ${escapeHtml(move.targetGroup)}<br><code>${escapeHtml(move.stream.uri)}</code></p>`).join("") || "-"}</td>
          <td>${escapeHtml((item.duplicateGroups || []).join(", ") || "-")}</td>
        </tr>`).join("") || `<tr><td colspan="6">Nenhuma alteração sugerida.</td></tr>`}</tbody>
    </table>
    ${(report.channels || []).length > items.length ? `<p class="muted-text">Mostrando ${items.length} de ${report.channels.length} canais afetados.</p>` : ""}
    ${report.apply ? `<p class="notice">Aplicação: ${report.apply.deleted} entradas removidas, ${(report.apply.moveResults || []).filter((item) => item.status === "moved").length} groups movidos, ${report.apply.failed} falhas.</p>` : ""}
    ${report.rollback ? `<p class="notice">Rollback: ${report.rollback.restored} entradas restauradas, ${report.rollback.failed} falhas.</p>` : ""}
    ${(report.errors || []).length ? `<p class="notice">Erros na auditoria: ${report.errors.length}. Veja logs/auditoria para detalhes.</p>` : ""}
  `;
}

async function loadCdnOrganizerJobs() {
  const data = await api("/api/cdn-organizer/jobs");
  cdnOrganizerJobs.innerHTML = data.jobs.map((job) => `
    <p>
      <strong>${job.type === "sort_numbers_priority" ? "Prioridade + audiência" : job.type === "sort_numbers_az" ? "Ordenação A-Z" : "Categorias dos canais"}</strong> · ${escapeHtml(job.status)}
      <small>${new Date(job.created_at).toLocaleString("pt-BR")} · ${job.processed_items}/${job.total_items || "-"} processados · ${job.failed_items} falhas</small>
      ${job.error_message ? `<code>${escapeHtml(job.error_message)}</code>` : ""}
      <span class="row-actions"><button class="ghost" type="button" onclick="watchCdnOrganizerJob('${job.id}')">Acompanhar</button></span>
    </p>
  `).join("") || "<p>Nenhuma organização executada ainda.</p>";
  if (typeof smartOrganizerJobs !== "undefined" && smartOrganizerJobs) {
    smartOrganizerJobs.innerHTML = data.jobs.map((job) => `
      <p>
        <strong>${organizerJobLabel(job.type)}</strong> · ${escapeHtml(job.status)}
        <small>${new Date(job.created_at).toLocaleString("pt-BR")} · ${job.processed_items}/${job.total_items || "-"} processados · ${job.failed_items} falhas</small>
        ${job.result_json?.audienceUsed ? `<small>Audiência usada: ${escapeHtml(job.result_json.audienceUsed)}</small>` : ""}
        ${job.error_message ? `<code>${escapeHtml(job.error_message)}</code>` : ""}
        <span class="row-actions"><button class="ghost" type="button" onclick="watchCdnOrganizerJob('${job.id}')">Acompanhar</button></span>
      </p>
    `).join("") || "<p>Nenhuma organização executada ainda.</p>";
  }
}

function organizerJobLabel(type) {
  if (type === "sort_numbers_smart") return "Organização inteligente";
  if (type === "sort_numbers_priority") return "Prioridade + audiência";
  if (type === "sort_numbers_az") return "Ordenação A-Z";
  return "Categorias dos canais";
}

async function startCdnOrganizerJob(path, payload, message) {
  if (!confirm(message)) return;
  cdnOrganizerStatus.textContent = "Job enviado. Acompanhe o progresso abaixo.";
  const data = await api(path, { method: "POST", body: JSON.stringify(payload || {}) });
  await loadCdnOrganizerJobs();
  watchCdnOrganizerJob(data.job.id);
}

window.watchCdnOrganizerJob = async (id) => {
  const data = await api(`/api/cdn-organizer/jobs/${id}`);
  const job = data.job;
  const text = `${organizerJobLabel(job.type)}: ${job.status} · ${job.processed_items}/${job.total_items || "-"} processados · ${job.failed_items} falhas.`;
  if (typeof cdnOrganizerStatus !== "undefined" && cdnOrganizerStatus) cdnOrganizerStatus.textContent = text;
  if (typeof smartOrganizerStatus !== "undefined" && smartOrganizerStatus) smartOrganizerStatus.textContent = text;
  if (job.status === "running" || job.status === "pending") {
    setTimeout(() => watchCdnOrganizerJob(id), 5000);
  } else {
    await loadCdnOrganizerJobs();
  }
};

async function loadSmartOrganizer() {
  const [settings] = await Promise.all([api("/api/cdn-organizer/smart/settings"), loadCdnOrganizerJobs()]);
  const s = settings.settings || {};
  smartOrganizerForm.enabled.checked = Boolean(s.enabled);
  smartOrganizerForm.useCdnAudience.checked = Boolean(s.useCdnAudience);
  smartOrganizerForm.audiencePeriod.value = s.audiencePeriod || "7d";
  smartOrganizerForm.prioritizeBahia.checked = Boolean(s.prioritizeBahia);
  smartOrganizerForm.prioritizeSports.checked = Boolean(s.prioritizeSports);
  smartOrganizerForm.groupRadios.checked = Boolean(s.groupRadios);
  smartOrganizerForm.groupOpenBroadcasters.checked = Boolean(s.groupOpenBroadcasters);
  smartOrganizerForm.sortRestAz.checked = Boolean(s.sortRestAz);
}

smartOrganizerForm.onsubmit = async (event) => {
  event.preventDefault();
  const form = smartOrganizerForm;
  await api("/api/cdn-organizer/smart/settings", {
    method: "PUT",
    body: JSON.stringify({
      enabled: form.enabled.checked,
      useCdnAudience: form.useCdnAudience.checked,
      audiencePeriod: form.audiencePeriod.value,
      prioritizeBahia: form.prioritizeBahia.checked,
      prioritizeSports: form.prioritizeSports.checked,
      groupRadios: form.groupRadios.checked,
      groupOpenBroadcasters: form.groupOpenBroadcasters.checked,
      sortRestAz: form.sortRestAz.checked
    })
  });
  smartOrganizerStatus.textContent = "Regras salvas.";
};

reloadSmartOrganizer.onclick = () => loadSmartOrganizer();

previewSmartOrganizer.onclick = async () => {
  smartOrganizerStatus.textContent = "Calculando audiência real, grupos e nova posição sem alterar a CDN...";
  applySmartOrganizer.disabled = true;
  const data = await api("/api/cdn-organizer/smart/preview");
  smartOrganizerSummary.textContent = `${data.total} canais analisados · ${data.moved} mudariam de posição · fonte: ${data.audienceUsed === "cdn" ? "audiência real CDN" : "ranking padrão como fallback"}.`;
  smartOrganizerStatus.textContent = "Prévia gerada. Revise o topo antes de aplicar.";
  smartOrganizerPreview.innerHTML = `
    <table>
      <thead><tr><th>Nova posição</th><th>Canal</th><th>Grupo</th><th>Conexões agora</th><th>Score</th><th>Fonte</th></tr></thead>
      <tbody>${data.items.map((item) => `
        <tr>
          <td>${item.targetNumber}</td>
          <td><strong>${escapeHtml(item.name)}</strong><br><small>Atual: ${item.number ?? "-"} · ID ${escapeHtml(item.externalId || "-")}</small></td>
          <td>${escapeHtml(smartGroupLabel(item.smartGroup))}</td>
          <td>${item.currentConnections || 0}</td>
          <td>${Math.round(item.audienceScore || 0)}</td>
          <td>${item.audienceSource === "cdn" ? "CDN" : item.audienceSource === "fallback" ? "Fallback Brasil" : "-"}</td>
        </tr>`).join("")}</tbody>
    </table>`;
  applySmartOrganizer.disabled = !data.total;
};

applySmartOrganizer.onclick = () => startCdnOrganizerJob(
  "/api/cdn-organizer/sort-numbers-smart",
  {},
  "Aplicar a organização inteligente diretamente nos números dos canais da CDN? A prévia usa audiência real quando existir e registra auditoria."
);

function smartGroupLabel(group) {
  return {
    abertos: "Canais abertos",
    esportes: "Esportes",
    filmes_series: "Filmes e séries",
    infantil: "Infantil",
    documentarios: "Documentários",
    noticias: "Notícias",
    radios: "Rádios",
    demais: "Demais canais"
  }[group] || group;
}

previewCdnCategoryOrganizer.onclick = async () => {
  cdnOrganizerStatus.textContent = "Gerando prévia das categorias pela CDN...";
  const data = await api("/api/cdn-organizer/categories/preview");
  cdnOrganizerStatus.textContent = `Prévia: ${data.total} canais analisados, ${data.updates} com ajuste sugerido.`;
  cdnOrganizerPreview.innerHTML = `
    <table>
      <thead><tr><th>Canal</th><th>Status</th><th>Categorias atuais</th><th>Sugestão</th><th>Ação</th></tr></thead>
      <tbody>${data.items.map((item) => `
        <tr>
          <td><strong>${escapeHtml(item.name)}</strong><br><small>${escapeHtml(item.externalId)}</small></td>
          <td><span class="status ${escapeHtml(item.normalizedStatus)}">${escapeHtml(labelStatus(item.normalizedStatus))}</span></td>
          <td>${escapeHtml((item.currentCategories || []).join(", ") || "-")}</td>
          <td>${escapeHtml((item.suggestedCategories || []).join(", ") || "-")}</td>
          <td>${item.action === "update" ? "Ajustar" : "Manter"}</td>
        </tr>`).join("")}</tbody>
    </table>`;
};

sortCdnNumbersAz.onclick = () => startCdnOrganizerJob(
  "/api/cdn-organizer/sort-numbers-az",
  {},
  "Ordenar o número dos canais em A-Z diretamente na CDN? A rotina cria números temporários para evitar conflito e registra auditoria."
);

sortCdnNumbersPriority.onclick = () => startCdnOrganizerJob(
  "/api/cdn-organizer/sort-numbers-priority",
  {},
  "Ordenar com canais abertos principais primeiro, depois canais mais assistidos do dashboard e o restante em A-Z?"
);

syncCdnCategoriesMerge.onclick = () => startCdnOrganizerJob(
  "/api/cdn-organizer/sync-categories",
  { mode: "merge" },
  "Completar categorias sugeridas sem remover as categorias atuais?"
);

syncCdnCategoriesReplace.onclick = () => startCdnOrganizerJob(
  "/api/cdn-organizer/sync-categories",
  { mode: "replace" },
  "Reclassificar categorias dos canais pela regra automática? Isso pode remover categorias atuais que não combinarem com o nome do canal."
);

async function loadM3u() {
  const data = await api("/api/m3u/links");
  m3uLinksList.innerHTML = data.links.map((link) => `
    <form class="m3u-row" onsubmit="saveM3uLink(event, '${link.id}')">
      <input name="name" value="${escapeAttr(link.name)}" required />
      <input name="sourceUrl" value="${escapeAttr(link.source_url)}" required />
      <input name="providerName" value="${escapeAttr(link.provider_name || "")}" placeholder="Provedor" />
      <select name="active"><option value="true" ${link.active ? "selected" : ""}>Ativo</option><option value="false" ${!link.active ? "selected" : ""}>Inativo</option></select>
      <small>${escapeHtml(link.last_status || "sem teste")} · ${link.channel_count ?? "-"} canais · ${link.last_error ? escapeHtml(link.last_error) : ""}</small>
      <div class="row-actions">
        <button type="submit">Salvar</button>
        <button type="button" class="ghost" onclick="testM3uLink('${link.id}')">Testar</button>
        <button type="button" class="ghost" onclick="downloadM3uLink('${link.id}', '${escapeAttr(link.name)}')">Baixar M3U</button>
        <button type="button" class="danger" onclick="deleteM3uLink('${link.id}')">Excluir</button>
      </div>
      <textarea name="notes" placeholder="Observações">${escapeHtml(link.notes || "")}</textarea>
    </form>`).join("") || "<p>Nenhum link M3U/stream cadastrado.</p>";
}

async function loadStreamSwap() {
  await Promise.all([loadSwapChannels(), loadM3uBulkJobs()]);
  renderSwapSelected();
  updateSwapWizard();
}

async function loadCdnMigration() {
  await Promise.all([loadCdnDestinations(), loadCdnMigrationJobs()]);
  renderCdnMigrationItems([]);
  updateCdnMigrationKpis(null, []);
}

async function loadCdnDestinations() {
  const [data, sourceData] = await Promise.all([
    api("/api/cdn-migration/destinations"),
    api("/api/cdn-migration/sources")
  ]);
  cdnMigrationPreviewForm.sourceId.innerHTML = (sourceData.sources || []).map((source) =>
    `<option value="${escapeAttr(source.id)}">${escapeHtml(source.name)} · ${escapeHtml(source.base_url || "-")}${source.current ? " · atual monitorada" : ""}</option>`
  ).join("");
  const destinationsAllowed = data.destinations.filter((destination) => destination.active && destination.use_as_destination);
  cdnMigrationPreviewForm.destinationId.innerHTML = destinationsAllowed.map((destination) =>
    `<option value="${destination.id}">${escapeHtml(destination.name)} · ${escapeHtml(destination.base_url)}</option>`
  ).join("");
  selectPreferredCdnMigrationRoute(sourceData.sources || [], destinationsAllowed);
  cdnDestinationsList.innerHTML = data.destinations.map((destination) => `
    <div class="cdn-node-row">
      <div>
        <strong>${escapeHtml(destination.name)}</strong>
        <small>${escapeHtml(destination.base_url)} · usuário ${escapeHtml(destination.username_redacted || destination.username)} · org ${escapeHtml(destination.organization_name || "Main Org.")}</small>
      </div>
      <div class="cdn-node-badges">
        <span class="mini-badge ${destination.use_as_source ? "ok" : "off"}">${destination.use_as_source ? "Origem" : "Não origem"}</span>
        <span class="mini-badge ${destination.use_as_destination ? "ok" : "off"}">${destination.use_as_destination ? "Destino" : "Não destino"}</span>
        <span class="mini-badge ${destination.active ? "ok" : "off"}">${destination.active ? "Ativa" : "Inativa"}</span>
        <span class="mini-badge ${destination.last_status === "online" ? "ok" : destination.last_status === "offline" ? "off" : ""}">${escapeHtml(destination.last_status || "Sem teste")}</span>
      </div>
      ${destination.last_error ? `<code>${escapeHtml(destination.last_error)}</code>` : ""}
      <span class="row-actions">
        <button class="ghost" type="button" onclick="editCdnDestination('${destination.id}')">Editar</button>
        <button class="ghost" type="button" onclick="testCdnDestination('${destination.id}')">Testar conexão</button>
        <button class="danger" type="button" onclick="deleteCdnDestination('${destination.id}')">Excluir</button>
      </span>
    </div>
  `).join("") || "<p>Nenhuma CDN cadastrada.</p>";
  window.cdnDestinationCache = data.destinations;
}

function selectPreferredCdnMigrationRoute(sources, destinations) {
  const source = sources.find((item) => /45\.184\.114\.99/.test(String(item.base_url || "")));
  const destination = destinations.find((item) => /191\.227\.132\.53/.test(String(item.base_url || "")));
  if (source) cdnMigrationPreviewForm.sourceId.value = source.id;
  if (destination) cdnMigrationPreviewForm.destinationId.value = destination.id;
  if (source && destination) {
    cdnMigrationStatus.textContent = "Direção padrão selecionada: 45.184.114.99 → 191.227.132.53.";
  }
}

window.editCdnDestination = (id) => {
  const destination = (window.cdnDestinationCache || []).find((item) => item.id === id);
  if (!destination) return;
  cdnDestinationForm.id.value = destination.id;
  cdnDestinationForm.name.value = destination.name;
  cdnDestinationForm.baseUrl.value = destination.base_url;
  cdnDestinationForm.username.value = destination.username;
  cdnDestinationForm.password.value = "";
  cdnDestinationForm.organizationName.value = destination.organization_name || "Main Org.";
  cdnDestinationForm.active.value = String(Boolean(destination.active));
  cdnDestinationForm.useAsSource.checked = destination.use_as_source !== false;
  cdnDestinationForm.useAsDestination.checked = destination.use_as_destination !== false;
  cdnDestinationForm.notes.value = destination.notes || "";
  cdnDestinationForm.scrollIntoView({ behavior: "smooth", block: "center" });
};

window.testCdnDestination = async (id) => {
  cdnMigrationStatus.textContent = "Testando conexão com a CDN...";
  const result = await api(`/api/cdn-migration/destinations/${id}/test`, { method: "POST" });
  cdnMigrationStatus.textContent = result.ok ? `Conexão OK. ${result.channels} canais encontrados.` : `Falha na CDN: ${result.error}`;
  await loadCdnDestinations();
};

window.deleteCdnDestination = async (id) => {
  if (!confirm("Excluir esta CDN? Operações já registradas bloqueiam exclusão para preservar auditoria.")) return;
  await api(`/api/cdn-migration/destinations/${id}`, { method: "DELETE" });
  await loadCdnDestinations();
};

cdnDestinationForm.onsubmit = async (event) => {
  event.preventDefault();
  const form = new FormData(cdnDestinationForm);
  const id = form.get("id");
  const payload = {
    name: form.get("name"),
    baseUrl: form.get("baseUrl"),
    username: form.get("username"),
    password: form.get("password") || undefined,
    organizationName: form.get("organizationName") || "Main Org.",
    active: form.get("active") === "true",
    useAsSource: form.get("useAsSource") === "on",
    useAsDestination: form.get("useAsDestination") === "on",
    notes: form.get("notes") || undefined
  };
  if (!id && !payload.password) {
    cdnMigrationStatus.textContent = "Senha obrigatória ao cadastrar nova CDN.";
    return;
  }
  await api(id ? `/api/cdn-migration/destinations/${id}` : "/api/cdn-migration/destinations", {
    method: id ? "PATCH" : "POST",
    body: JSON.stringify(payload)
  });
  cdnDestinationForm.reset();
  cdnDestinationForm.organizationName.value = "Main Org.";
  cdnDestinationForm.useAsSource.checked = true;
  cdnDestinationForm.useAsDestination.checked = true;
  await loadCdnDestinations();
};

cdnMigrationPreviewForm.onsubmit = async (event) => {
  event.preventDefault();
  const form = new FormData(cdnMigrationPreviewForm);
  const sourceId = String(form.get("sourceId") || "current");
  const destinationId = String(form.get("destinationId") || "");
  const sourceLabel = cdnMigrationPreviewForm.sourceId.selectedOptions[0]?.textContent || "";
  const destinationLabel = cdnMigrationPreviewForm.destinationId.selectedOptions[0]?.textContent || "";
  if (sourceId !== "current" && sourceId === destinationId) {
    cdnMigrationStatus.textContent = "CDN origem e CDN destino não podem ser a mesma.";
    return;
  }
  if (/191\.227\.132\.53/.test(sourceLabel) && /45\.184\.114\.99/.test(destinationLabel)) {
    cdnMigrationStatus.textContent = "Direção invertida bloqueada. Use origem 45.184.114.99 e destino 191.227.132.53.";
    return;
  }
  startCdnMigrationProgress("Gerando prévia segura");
  try {
    cdnMigrationStatus.textContent = "Gerando prévia: lendo origem e consultando CDN destino...";
    const data = await api("/api/cdn-migration/preview", {
      method: "POST",
      body: JSON.stringify({
        sourceId,
        destinationId,
        options: {
          stableOnly: form.get("stableOnly") === "on",
          ignoreOffline: form.get("ignoreOffline") === "on",
          ignoreUnstable: form.get("ignoreUnstable") === "on",
          ignoreDisabled: form.get("ignoreDisabled") === "on",
          allowCreate: form.get("allowCreate") === "on",
          allowUpdate: form.get("allowUpdate") === "on",
          limit: Number(form.get("limit") || 500)
        }
      })
    });
    currentCdnMigrationJobId = data.job.id;
    finishCdnMigrationProgress(true);
    renderCdnMigrationJob(data);
    await loadCdnMigrationJobs();
  } catch (error) {
    finishCdnMigrationProgress(false);
    cdnMigrationStatus.textContent = error.message || "Falha ao gerar prévia.";
  }
};

mapCdnMigrationChannels.onclick = () => cdnMigrationPreviewForm.requestSubmit();

function renderCdnMigrationJob(data) {
  const sourceName = data.job.external_source_name || data.job.source_name || "CDN monitorada atual";
  cdnMigrationStatus.textContent = `Prévia criada: ${sourceName} → ${data.job.destination_name}. ${data.job.total_items} canais, ${data.job.update_items} atualizações, ${data.job.create_items} criações, ${data.job.ignored_items} ignorados.`;
  updateCdnMigrationKpis(data.job, data.items || []);
  renderCdnMigrationItems(data.items || []);
}

function startCdnMigrationProgress(title) {
  clearInterval(cdnMigrationProgressTimer);
  const startedAt = Date.now();
  const steps = [cdnProgressStepSource, cdnProgressStepDestination, cdnProgressStepCompare, cdnProgressStepPersist];
  cdnMigrationProgress.classList.remove("hidden");
  cdnMigrationProgressTitle.textContent = title;
  cdnMigrationProgressBar.classList.add("running");
  cdnMigrationProgressBar.style.width = "8%";
  steps.forEach((step) => step.className = "");
  cdnMigrationProgressTimer = setInterval(() => {
    const seconds = Math.floor((Date.now() - startedAt) / 1000);
    cdnMigrationProgressElapsed.textContent = `${seconds}s`;
    const progress = Math.min(92, 8 + seconds * 4);
    cdnMigrationProgressBar.style.width = `${progress}%`;
    steps.forEach((step, index) => {
      step.className = seconds >= index * 6 ? "active" : "";
      if (seconds > (index + 1) * 6) step.className = "done";
    });
  }, 500);
}

function finishCdnMigrationProgress(ok) {
  clearInterval(cdnMigrationProgressTimer);
  cdnMigrationProgressTimer = null;
  cdnMigrationProgressBar.classList.remove("running");
  cdnMigrationProgressBar.style.width = ok ? "100%" : "34%";
  [cdnProgressStepSource, cdnProgressStepDestination, cdnProgressStepCompare, cdnProgressStepPersist].forEach((step) => {
    step.className = ok ? "done" : "";
  });
  if (!ok) cdnProgressStepDestination.className = "active";
}

function renderCdnMigrationItems(items) {
  if (!items.length) {
    cdnMigrationItems.innerHTML = "<p class='muted-text'>Nenhuma prévia carregada.</p>";
    updateCdnMigrationSelection();
    return;
  }
  cdnMigrationItems.innerHTML = `
    <section class="migration-panel">
      <div class="migration-panel-head">
        <h3>Canais na CDN Origem <span>(${items.length})</span></h3>
        <input id="cdnMigrationSearchOrigin" placeholder="Buscar canal na origem..." />
      </div>
      <div class="migration-list">
        ${items.map((item) => migrationSourceRow(item)).join("")}
      </div>
    </section>
    <section class="migration-actions-column" aria-label="Ações da prévia">
      ${items.map((item) => `<button type="button" class="migration-action-pill ${item.action}" onclick="toggleCdnMigrationItem('${item.id}')" ${item.action === "ignore" ? "disabled" : ""}>${migrationActionLabel(item.action)}</button>`).join("")}
    </section>
    <section class="migration-panel">
      <div class="migration-panel-head">
        <h3>Canais na CDN Destino</h3>
        <input id="cdnMigrationSearchDestination" placeholder="Buscar canal no destino..." />
      </div>
      <div class="migration-list">
        ${items.map((item) => migrationDestinationRow(item)).join("")}
      </div>
    </section>`;
  document.querySelectorAll(".cdn-migration-check").forEach((input) => input.onchange = updateCdnMigrationSelection);
  const filterRows = (value) => {
    const q = normalizeSearch(value);
    document.querySelectorAll(".migration-row").forEach((row) => {
      row.classList.toggle("hidden", q && !normalizeSearch(row.dataset.search || "").includes(q));
    });
  };
  const originSearch = document.getElementById("cdnMigrationSearchOrigin");
  const destinationSearch = document.getElementById("cdnMigrationSearchDestination");
  if (originSearch) originSearch.oninput = (event) => filterRows(event.target.value);
  if (destinationSearch) destinationSearch.oninput = (event) => filterRows(event.target.value);
  updateCdnMigrationSelection();
}

function migrationSourceRow(item) {
  return `
    <article class="migration-row" data-id="${escapeAttr(item.id)}" data-search="${escapeAttr(`${item.source_name} ${item.destination_name || ""} ${item.source_external_id || ""}`)}">
      <input type="checkbox" class="cdn-migration-check" data-action="${escapeAttr(item.action)}" value="${item.id}" ${item.selected && item.action !== "ignore" ? "checked" : ""} ${item.action === "ignore" ? "disabled" : ""} />
      <span class="migration-logo">${item.source_logo_url ? `<img src="${escapeAttr(item.source_logo_url)}" alt="">` : escapeHtml((item.source_name || "?").slice(0, 2).toUpperCase())}</span>
      <div>
        <strong>${escapeHtml(item.source_name)}</strong>
        <small>Nº ${escapeHtml(item.source_number ?? "-")} · ID ${escapeHtml(item.source_external_id || "-")}</small>
      </div>
      <span class="status ${item.source_status}">${escapeHtml(labelStatus(item.source_status))}</span>
      <code>${escapeHtml(item.source_stream_url || "-")}</code>
    </article>`;
}

function migrationDestinationRow(item) {
  const oldStreamWillBeDeleted = item.action === "update" && Boolean(item.stream_diff);
  const oldStreamDeleteStatus = item.old_streams_delete_status || (oldStreamWillBeDeleted ? "previsto" : "not_required");
  return `
    <article class="migration-row" data-id="${escapeAttr(item.id)}" data-search="${escapeAttr(`${item.destination_name || ""} ${item.source_name} ${item.destination_channel_id || ""}`)}">
      <span class="migration-sync-icon">⇄</span>
      <span class="migration-logo muted">${item.destination_name ? escapeHtml((item.destination_name || "?").slice(0, 2).toUpperCase()) : "+"}</span>
      <div>
        <strong>${item.destination_name ? escapeHtml(item.destination_name) : "Não existe no destino"}</strong>
        <small>${item.destination_channel_id ? `ID ${escapeHtml(item.destination_channel_id)} · confiança ${item.match_confidence}%` : "Será criado se selecionado"}</small>
      </div>
      <span class="migration-action-badge ${item.action}">${migrationActionLabel(item.action)}</span>
      <small>Fluxo antigo será excluído: ${oldStreamWillBeDeleted ? "sim" : "não"} · ${escapeHtml(oldStreamDeleteStatus)}${item.error_message ? ` · ${escapeHtml(item.error_message)}` : ""}</small>
    </article>`;
}

function updateCdnMigrationKpis(job, items) {
  const total = Number(job?.total_items || items.length || 0);
  const creates = Number(job?.create_items || items.filter((item) => item.action === "create").length || 0);
  const updates = Number(job?.update_items || items.filter((item) => item.action === "update").length || 0);
  const ignored = Number(job?.ignored_items || items.filter((item) => item.action === "ignore").length || 0);
  const errors = Number(job?.failed_items || items.filter((item) => item.error_message && item.action !== "ignore").length || 0);
  const existing = Math.max(0, total - creates - ignored);
  if (window.cdnMigTotal) cdnMigTotal.textContent = total;
  if (window.cdnMigExisting) cdnMigExisting.textContent = existing;
  if (window.cdnMigCreates) cdnMigCreates.textContent = creates;
  if (window.cdnMigUpdates) cdnMigUpdates.textContent = updates;
  if (window.cdnMigCategories) cdnMigCategories.textContent = Number(job?.category_create_items || 0);
  if (window.cdnMigErrors) cdnMigErrors.textContent = errors;
}

function migrationActionLabel(action) {
  return action === "update" ? "Atualizar fluxo" : action === "create" ? "Criar canal" : "Ignorar";
}

function normalizeSearch(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

function updateCdnMigrationSelection() {
  const checks = [...document.querySelectorAll(".cdn-migration-check:not(:disabled)")];
  const selected = checks.filter((input) => input.checked);
  cdnMigrationSelectionCount.textContent = `${selected.length} selecionados`;
  selectAllCdnMigrationReady.disabled = !checks.length;
  selectCdnMigrationCreates.disabled = !checks.some((input) => migrationItemAction(input.value) === "create");
  selectCdnMigrationUpdates.disabled = !checks.some((input) => migrationItemAction(input.value) === "update");
  selectCdnMigrationAllSync.disabled = !checks.length;
  clearCdnMigrationSelection.disabled = !checks.length;
  applyCdnMigrationSelected.disabled = !selected.length || !currentCdnMigrationJobId;
  exportCdnMigrationCsv.disabled = !currentCdnMigrationJobId;
  syncCdnMigrationCategories.disabled = !currentCdnMigrationJobId;
  rollbackCdnMigrationLast.disabled = !currentCdnMigrationJobId;
}

selectAllCdnMigrationReady.onclick = () => {
  document.querySelectorAll(".cdn-migration-check:not(:disabled)").forEach((input) => input.checked = true);
  updateCdnMigrationSelection();
};

clearCdnMigrationSelection.onclick = () => {
  document.querySelectorAll(".cdn-migration-check").forEach((input) => input.checked = false);
  updateCdnMigrationSelection();
};

selectCdnMigrationCreates.onclick = () => selectCdnMigrationByAction("create");
selectCdnMigrationUpdates.onclick = () => selectCdnMigrationByAction("update");
selectCdnMigrationAllSync.onclick = () => {
  document.querySelectorAll(".cdn-migration-check:not(:disabled)").forEach((input) => input.checked = true);
  updateCdnMigrationSelection();
};

window.toggleCdnMigrationItem = (id) => {
  document.querySelectorAll(`.cdn-migration-check[value="${id}"]`).forEach((input) => input.checked = !input.checked);
  updateCdnMigrationSelection();
};

function selectCdnMigrationByAction(action) {
  document.querySelectorAll(".cdn-migration-check").forEach((input) => {
    input.checked = !input.disabled && migrationItemAction(input.value) === action;
  });
  updateCdnMigrationSelection();
}

function migrationItemAction(id) {
  return document.querySelector(`.cdn-migration-check[value="${id}"]`)?.dataset.action || "ignore";
}

applyCdnMigrationSelected.onclick = async () => {
  const itemIds = [...new Set([...document.querySelectorAll(".cdn-migration-check:checked")].map((input) => input.value))];
  if (!itemIds.length) return;
  const hasUpdates = itemIds.some((id) => migrationItemAction(id) === "update");
  if (hasUpdates) {
    const expected = "Confirmo que desejo atualizar os fluxos da CDN 191 e remover os fluxos antigos dos canais alterados.";
    const typed = prompt(`Confirmação final obrigatória para atualizar a CDN destino e remover apenas os fluxos antigos dos canais alterados com sucesso.\n\nDigite exatamente:\n${expected}`);
    if (typed !== expected) {
      cdnMigrationStatus.textContent = "Aplicação cancelada: confirmação final não corresponde ao texto exigido.";
      return;
    }
    window.cdnMigrationLastConfirmationText = typed;
  } else if (!confirm(`Aplicar ${itemIds.length} criação(ões) na CDN destino? A operação cria logs e não apaga canais.`)) return;
  let data = null;
  const batches = chunkArray(itemIds, 40);
  for (let index = 0; index < batches.length; index++) {
    cdnMigrationStatus.textContent = `Aplicando lote ${index + 1}/${batches.length} na CDN destino...`;
    data = await api(`/api/cdn-migration/jobs/${currentCdnMigrationJobId}/apply`, {
      method: "POST",
      body: JSON.stringify({ itemIds: batches[index], confirmationText: hasUpdates ? window.cdnMigrationLastConfirmationText : undefined })
    });
  }
  if (data) renderCdnMigrationJob(data);
  await loadCdnMigrationJobs();
};

exportCdnMigrationCsv.onclick = async () => {
  if (!currentCdnMigrationJobId) return;
  const response = await fetch(`/api/cdn-migration/jobs/${currentCdnMigrationJobId}/export`, { headers: { Authorization: `Bearer ${token}` } });
  const text = await response.text();
  if (!response.ok) throw new Error(text || "Falha ao exportar CSV");
  const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `migracao-cdn-${currentCdnMigrationJobId}.csv`;
  anchor.click();
  URL.revokeObjectURL(url);
};

syncCdnMigrationCategories.onclick = async () => {
  if (!currentCdnMigrationJobId) return;
  if (!confirm("Criar categorias faltantes e vincular canais na CDN destino conforme a CDN origem?")) return;
  cdnMigrationStatus.textContent = "Sincronizando categorias na CDN destino...";
  const data = await api(`/api/cdn-migration/jobs/${currentCdnMigrationJobId}/sync-categories`, { method: "POST" });
  cdnMigrationStatus.textContent = `Categorias sincronizadas: ${data.synced} canais, ${data.createdCategories.length} categorias criadas, ${data.skipped} ignorados, ${data.failed} falhas.`;
};

rollbackCdnMigrationLast.onclick = async () => {
  if (!currentCdnMigrationJobId) return;
  if (!confirm("Desfazer atualizações de fluxo possíveis desta operação? Canais criados não serão apagados automaticamente.")) return;
  cdnMigrationStatus.textContent = "Desfazendo atualizações possíveis...";
  const data = await api(`/api/cdn-migration/jobs/${currentCdnMigrationJobId}/rollback`, { method: "POST" });
  renderCdnMigrationJob(data);
  await loadCdnMigrationJobs();
};

async function loadCdnMigrationJobs() {
  const data = await api("/api/cdn-migration/jobs");
  cdnMigrationJobs.innerHTML = data.jobs.map((job) => `
    <p>
      <strong>${escapeHtml(job.destination_name)}</strong> · ${escapeHtml(job.status)}
      <small>${escapeHtml(job.external_source_name || job.source_name || "CDN monitorada atual")} → ${escapeHtml(job.destination_name)} · ${new Date(job.created_at).toLocaleString("pt-BR")} · ${job.total_items} itens · ${job.applied_items} aplicados · ${job.failed_items} falhas</small>
      <span class="row-actions"><button class="ghost" type="button" onclick="openCdnMigrationJob('${job.id}')">Abrir prévia</button></span>
    </p>
  `).join("") || "<p>Nenhuma operação de migração registrada.</p>";
}

window.openCdnMigrationJob = async (id) => {
  currentCdnMigrationJobId = id;
  const data = await api(`/api/cdn-migration/jobs/${id}`);
  renderCdnMigrationJob(data);
  cdnMigrationItems.scrollIntoView({ behavior: "smooth", block: "start" });
};

async function loadSwapChannels() {
  const params = new URLSearchParams({
    page: "1",
    limit: "80",
    search: swapChannelSearch.value.trim(),
    status: swapStatusFilter.value
  });
  const data = await api(`/api/channels?${params.toString()}`);
  swapChannelsBody.innerHTML = data.data.map((channel) => `
    <tr>
      <td><input type="checkbox" class="swap-channel-check" value="${channel.id}" ${selectedSwapChannels.has(channel.id) ? "checked" : ""} /></td>
      <td>${channel.number ?? ""}</td>
      <td><strong>${escapeHtml(channel.name)}</strong><br><small>${escapeHtml(channel.external_id || "")}</small></td>
      <td><span class="status ${channel.normalized_status}">${labelStatus(channel.normalized_status)}</span></td>
      <td>${channel.bitrate_kbps ?? "-"} kbps</td>
      <td>${channel.last_seen_at ? new Date(channel.last_seen_at).toLocaleString("pt-BR") : "-"}</td>
    </tr>
  `).join("") || `<tr><td colspan="6">Nenhum canal encontrado para a busca.</td></tr>`;
  document.querySelectorAll(".swap-channel-check").forEach((input) => {
    input.onchange = () => {
      const channel = data.data.find((item) => item.id === input.value);
      if (!channel) return;
      if (input.checked) {
        selectedSwapChannels.set(channel.id, channel);
      } else {
        selectedSwapChannels.delete(channel.id);
      }
      renderSwapSelected();
    };
  });
  updateSwapWizard();
}

function renderSwapSelected() {
  const channels = [...selectedSwapChannels.values()];
  swapSelectedList.innerHTML = channels.length ? channels.map((channel) => `
    <button type="button" class="selected-chip" onclick="removeSwapChannel('${channel.id}')">
      ${escapeHtml(channel.name)} <span>${escapeHtml(labelStatus(channel.normalized_status))}</span>
    </button>
  `).join("") : `<p class="muted-text">Nenhum canal selecionado. Selecione na tabela abaixo antes de gerar a prévia.</p>`;
  if (channels.length === 1 && channels[0].external_id && duplicateChannelInput && !duplicateChannelInput.value) {
    duplicateChannelInput.value = channels[0].external_id;
  }
  updateSwapWizard();
}

window.removeSwapChannel = (channelId) => {
  selectedSwapChannels.delete(channelId);
  renderSwapSelected();
  document.querySelectorAll(`.swap-channel-check[value="${channelId}"]`).forEach((input) => input.checked = false);
};

searchSwapChannels.onclick = () => loadSwapChannels();
swapChannelSearch.onkeydown = (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    loadSwapChannels();
  }
};
swapStatusFilter.onchange = () => loadSwapChannels();

function setWizardStep(index, state) {
  const steps = document.querySelectorAll(".wizard-step");
  const step = steps[index];
  if (!step) return;
  step.classList.toggle("active", state === "active");
  step.classList.toggle("done", state === "done");
}

function updateSwapWizard(summary = {}) {
  const hasList = Boolean(m3uBulkForm?.elements?.m3uText?.value?.trim() || m3uBulkForm?.elements?.sourceUrl?.value?.trim());
  const selected = selectedSwapChannels.size;
  const pendingChecks = document.querySelectorAll(".m3u-bulk-check:checked").length;
  if (wizardListStatus) wizardListStatus.textContent = hasList ? "Lista carregada" : "Aguardando M3U";
  if (wizardChannelStatus) wizardChannelStatus.textContent = selected ? `${selected} canal(is) selecionado(s)` : "Nenhum canal selecionado";
  if (wizardPreviewStatus) wizardPreviewStatus.textContent = summary.preview || (currentM3uBulkJobId ? "Prévia gerada" : "Não gerada");
  if (wizardApplyStatus) wizardApplyStatus.textContent = pendingChecks ? `${pendingChecks} pronto(s) para aplicar` : "Bloqueada até revisar";
  setWizardStep(0, hasList ? "done" : "active");
  setWizardStep(1, selected ? "done" : hasList ? "active" : "");
  setWizardStep(2, currentM3uBulkJobId ? "done" : selected ? "active" : "");
  setWizardStep(3, pendingChecks ? "active" : "");
}

m3uForm.onsubmit = async (event) => {
  event.preventDefault();
  const form = new FormData(m3uForm);
  await api("/api/m3u/links", {
    method: "POST",
    body: JSON.stringify({
      name: form.get("name"),
      sourceUrl: form.get("sourceUrl"),
      providerName: form.get("providerName") || undefined,
      active: form.get("active") === "true",
      notes: form.get("notes") || undefined
    })
  });
  m3uForm.reset();
  await loadM3u();
};

window.saveM3uLink = async (event, id) => {
  event.preventDefault();
  const form = new FormData(event.target);
  await api(`/api/m3u/links/${id}`, {
    method: "PATCH",
    body: JSON.stringify({
      name: form.get("name"),
      sourceUrl: form.get("sourceUrl"),
      providerName: form.get("providerName") || undefined,
      active: form.get("active") === "true",
      notes: form.get("notes") || undefined
    })
  });
  await loadM3u();
};

window.testM3uLink = async (id) => {
  await api(`/api/m3u/links/${id}/test`, { method: "POST" });
  await loadM3u();
};

window.deleteM3uLink = async (id) => {
  if (!confirm("Excluir este link M3U/stream?")) return;
  await api(`/api/m3u/links/${id}`, { method: "DELETE" });
  await loadM3u();
};

window.downloadM3uLink = async (id, name) => {
  const response = await fetch(`/api/m3u/links/${id}/export?removeOffline=true`, { headers: { Authorization: `Bearer ${token}` } });
  const text = await response.text();
  if (!response.ok) throw new Error(text || "Falha ao gerar M3U");
  const blob = new Blob([text], { type: "audio/x-mpegurl" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${String(name || "lista-xui").replace(/[^a-z0-9_-]+/gi, "_")}.m3u`;
  anchor.click();
  URL.revokeObjectURL(url);
};

async function downloadM3uUrl(path, name) {
  setM3uProgress(10, "Preparando geração da lista...");
  const response = await fetch(path, { headers: { Authorization: `Bearer ${token}` } });
  setM3uProgress(70, "Recebendo lista da CDN...");
  const text = await response.text();
  if (!response.ok) throw new Error(text || "Falha ao gerar M3U");
  const blob = new Blob([text], { type: "audio/x-mpegurl" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  URL.revokeObjectURL(url);
  setM3uProgress(100, `Lista gerada com ${Math.max(text.split("#EXTINF").length - 1, 0)} canais.`);
}

previewCdnAutoM3u.onclick = async () => {
  previewCdnAutoM3u.disabled = true;
  setM3uProgress(15, "Conectando na CDN...");
  try {
  setM3uProgress(45, "Lendo métricas e UIDs dos canais...");
  const data = await api("/api/m3u/cdn-auto/preview?removeOffline=true");
  setM3uProgress(100, `CDN retornou ${data.total} canais. A lista automática exportará ${data.exported} canais usando ${data.streamBase}.`);
  } finally {
    previewCdnAutoM3u.disabled = false;
  }
};
downloadCdnAutoM3u.onclick = () => withM3uButton(downloadCdnAutoM3u, () => downloadM3uUrl("/api/m3u/cdn-auto/export?removeOffline=true", "cdn-tv-auto.m3u"));
downloadCdnAutoActiveM3u.onclick = () => withM3uButton(downloadCdnAutoActiveM3u, () => downloadM3uUrl("/api/m3u/cdn-auto/export?activeOnly=true&removeOffline=true", "cdn-tv-ativos.m3u"));
downloadCdnAutoStableM3u.onclick = () => withM3uButton(downloadCdnAutoStableM3u, () => downloadM3uUrl("/api/m3u/cdn-auto/export?stableOnly=true", "cdn-tv-stable.m3u"));
downloadUnifiedM3u.onclick = () => withM3uButton(downloadUnifiedM3u, () => downloadM3uUrl("/api/m3u/export-unified?removeOffline=true", "cdn-tv-unificado.m3u"));

scanM3uLinks.onclick = async () => {
  scanM3uLinks.disabled = true;
  setM3uProgress(10, "Autenticando na CDN...");
  m3uScanResults.innerHTML = "<p>Buscando links no painel CDN...</p>";
  try {
  setM3uProgress(35, "Varrendo páginas do painel e canais...");
  const data = await api("/api/m3u/scan-cdn?save=true");
  setM3uProgress(85, "Organizando links encontrados...");
  m3uScanResults.innerHTML = data.links.slice(0, 80).map((link) => `
    <p><strong>${escapeHtml(link.label)}</strong><br><small>${escapeHtml(link.page)} · ${escapeHtml(link.url)}</small>
    <br><button class="ghost" onclick="useScannedM3u('${escapeAttr(link.url)}', '${escapeAttr(link.label)}')">Usar este link</button></p>
  `).join("") || "<p>Nenhum link extra foi encontrado no HTML do painel. Para gerar a lista, use os botões de Geração automática pela CDN acima; eles não dependem desta busca.</p>";
  if (data.links.length > 80) m3uScanResults.insertAdjacentHTML("beforeend", `<p><strong>...mais ${data.links.length - 80} links importados.</strong></p>`);
  await loadM3u();
  setM3uProgress(100, data.links.length ? `Busca concluída. ${data.links.length} links encontrados e ${data.imported || 0} salvos. O botão "Baixar M3U único cadastrado" já usa estes links.` : "Busca concluída sem links extras. Use Baixar M3U automático para gerar a lista pelos canais da CDN.");
  } finally {
    scanM3uLinks.disabled = false;
  }
};

async function withM3uButton(button, action) {
  button.disabled = true;
  try {
    await action();
  } catch (error) {
    setM3uProgress(100, error.message || "Falha na operação M3U.");
    throw error;
  } finally {
    button.disabled = false;
  }
}

function setM3uProgress(percent, message) {
  m3uProgressBar.style.width = `${percent}%`;
  m3uProgressBar.classList.toggle("running", percent > 0 && percent < 100);
  m3uAutoStatus.textContent = message;
}

window.useScannedM3u = (url, label) => {
  m3uForm.name.value = label || "Lista CDN";
  m3uForm.sourceUrl.value = url;
};

let uploadedM3uEntries = [];
let uploadSelectedChannelIds = new Set();
const m3uBulkFileInput = document.getElementById("m3uBulkFile");
const m3uFileEditorBox = document.getElementById("m3uFileEditor");
const m3uFileRowsBox = document.getElementById("m3uFileRows");
const m3uFileSummaryText = document.getElementById("m3uFileSummary");
const clearM3uFileEditorButton = document.getElementById("clearM3uFileEditor");
const clearUploadedM3uTopButton = document.getElementById("clearUploadedM3uTop");
const m3uOnlyCdnChannels = document.getElementById("m3uOnlyCdnChannels");

if (m3uBulkFileInput) {
  m3uBulkFileInput.addEventListener("change", async () => {
    const file = m3uBulkFileInput.files?.[0];
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      m3uBulkStatus.textContent = "Arquivo muito grande. Envie uma M3U de ate 5 MB para esta operacao.";
      m3uBulkFileInput.value = "";
      return;
    }
    try {
      const text = await file.text();
      m3uBulkStatus.textContent = "Organizando M3U pela base real de canais da CDN...";
      const localEntries = parseClientM3u(text).slice(0, 500);
      const analyzed = await api("/api/m3u/bulk/analyze-upload", {
        method: "POST",
        body: JSON.stringify({ m3uText: text })
      });
      const onlyCdn = m3uOnlyCdnChannels?.checked !== false;
      uploadedM3uEntries = analyzed.entries
        .filter((entry) => !onlyCdn || (entry.matched && !entry.disabled && entry.channelStatus !== "offline" && entry.channelStatus !== "disabled"))
        .slice(0, 500)
        .map((entry) => ({
          name: entry.channelName || entry.name,
          originalName: entry.name,
          url: entry.url,
          group: entry.group,
          category: classifyM3uEntry(entry.url, entry.group, entry.name),
          type: shortStreamType(entry.streamType),
        matchScore: entry.matchScore,
        channelId: entry.channelId,
        channelName: entry.channelName,
        channelExternalId: entry.channelExternalId,
        channelStatus: entry.channelStatus,
        removed: false
      }));
      if (!uploadedM3uEntries.length && localEntries.length) {
        uploadedM3uEntries = onlyCdn ? [] : localEntries;
      }
      if (!uploadedM3uEntries.length) {
        m3uBulkStatus.textContent = "Arquivo lido, mas nenhum canal da lista foi encontrado ativo na base da CDN.";
        return;
      }
      m3uBulkForm.elements.name.value ||= file.name.replace(/\.[^.]+$/, "");
      m3uBulkForm.elements.sourceUrl.value = "";
    renderUploadedM3uEditor();
    syncUploadedM3uText();
    autoSelectUploadedChannels();
    const live = uploadedM3uEntries.filter((entry) => entry.category === "live").length;
    const ignored = analyzed.notFound + analyzed.offlineOrDisabled + (analyzed.total - analyzed.analyzed);
    m3uBulkStatus.textContent = `${live} canal(is) organizados pela CDN e selecionados automaticamente. ${ignored} item(ns) fora da lista de trabalho por não existir, estar offline/desativado ou exceder o limite. Clique em Gerar prévia segura para revisar antes de aplicar.`;
      if (clearUploadedM3uTopButton) clearUploadedM3uTopButton.disabled = false;
      updateSwapWizard();
    } catch (error) {
      uploadedM3uEntries = [];
      renderUploadedM3uEditor();
      m3uBulkStatus.textContent = error.message || "Falha ao organizar a M3U enviada.";
      if (clearUploadedM3uTopButton) clearUploadedM3uTopButton.disabled = false;
    }
  });
}

function clearUploadedM3uList() {
  uploadedM3uEntries = [];
  for (const channelId of uploadSelectedChannelIds) selectedSwapChannels.delete(channelId);
  uploadSelectedChannelIds = new Set();
  if (m3uBulkFileInput) m3uBulkFileInput.value = "";
  if (clearUploadedM3uTopButton) clearUploadedM3uTopButton.disabled = true;
  currentM3uBulkJobId = null;
  m3uBulkForm.elements.m3uText.value = "";
  m3uBulkForm.elements.sourceUrl.value = "";
  m3uBulkItems.innerHTML = "";
  applyM3uBulkSelected.disabled = true;
  updateM3uBulkSelectionControls();
  renderUploadedM3uEditor();
  m3uBulkStatus.textContent = "Lista enviada excluída desta operação.";
  updateSwapWizard();
}

if (clearM3uFileEditorButton) clearM3uFileEditorButton.addEventListener("click", clearUploadedM3uList);
if (clearUploadedM3uTopButton) clearUploadedM3uTopButton.addEventListener("click", clearUploadedM3uList);

function parseClientM3u(text) {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const entries = [];
  let info = "";
  for (const line of lines) {
    if (line.startsWith("#EXTINF")) {
      info = line;
      continue;
    }
    if (line.startsWith("#")) continue;
    if (/^(https?|rtmp|rtsp|srt):\/\//i.test(line)) {
      const name = (info.split(",").pop() || line).trim();
      const group = info.match(/group-title=["']([^"']+)["']/i)?.[1] || "";
      const category = classifyM3uEntry(line, group, name);
      entries.push({ name, url: line, group, category, info: info || `#EXTINF:-1,${name}`, removed: category !== "live" });
      info = "";
    }
  }
  return entries;
}

function classifyM3uEntry(url, group, name) {
  const value = `${url} ${group} ${name}`.toLowerCase();
  if (/\/(?:movie|series)\//i.test(url)) return "vod";
  if (/^\s*xxx\s*$/i.test(group) || /^\s*\[xxx\]/i.test(name)) return "vod";
  if (/\bvod\b|on\s*demand|ondemand/i.test(group)) return "vod";
  return "live";
}

function shortStreamType(type) {
  return {
    pulledhls: "hls",
    pulledmpts: "http",
    pulledrtmp: "rtmp",
    pulledrtsp: "rtsp",
    pulledsrt: "srt",
    pulleddash: "dash"
  }[type] || "";
}

function renderUploadedM3uEditor() {
  if (!m3uFileEditorBox || !m3uFileRowsBox || !m3uFileSummaryText) return;
  m3uFileEditorBox.classList.toggle("hidden", uploadedM3uEntries.length === 0);
  const active = uploadedM3uEntries.filter((entry) => !entry.removed).length;
  const live = uploadedM3uEntries.filter((entry) => entry.category === "live").length;
  const vod = uploadedM3uEntries.filter((entry) => entry.category !== "live").length;
  m3uFileSummaryText.textContent = uploadedM3uEntries.length ? `${active}/${uploadedM3uEntries.length} itens ativos para a previa. Live TV: ${live}. VOD/filmes fora da troca: ${vod}. Lista já organizada pelos canais encontrados na CDN.` : "";
  m3uFileRowsBox.innerHTML = uploadedM3uEntries.map((entry, index) => `
    <div class="m3u-file-row ${entry.removed ? "removed" : ""}">
      <input value="${escapeAttr(entry.name)}" placeholder="Nome do canal" oninput="updateUploadedM3u(${index}, 'name', this.value)" ${entry.removed ? "disabled" : ""} />
      <input value="${escapeAttr(entry.url)}" placeholder="URL do fluxo" oninput="updateUploadedM3u(${index}, 'url', this.value)" ${entry.removed ? "disabled" : ""} />
      <select onchange="updateUploadedM3u(${index}, 'type', this.value)" ${entry.removed ? "disabled" : ""}>
        <option value="">Auto</option>
        <option value="hls" ${entry.type === "hls" ? "selected" : ""}>HLS</option>
        <option value="http" ${entry.type === "http" ? "selected" : ""}>HTTP</option>
        <option value="rtmp" ${entry.type === "rtmp" ? "selected" : ""}>RTMP</option>
        <option value="rtsp" ${entry.type === "rtsp" ? "selected" : ""}>RTSP</option>
        <option value="srt" ${entry.type === "srt" ? "selected" : ""}>SRT</option>
      </select>
      <button type="button" class="${entry.removed ? "ghost" : "danger"}" onclick="toggleUploadedM3u(${index})">${entry.removed ? "Usar" : "Tirar"}</button>
      <small>${entry.channelName ? `CDN: ${escapeHtml(entry.channelName)} · ID ${escapeHtml(entry.channelExternalId || "-")} · confiança ${Number(entry.matchScore || 0)}%` : (entry.category === "live" ? "Live TV" : "VOD/filme fora da troca")}</small>
    </div>
  `).join("");
}

function syncUploadedM3uText() {
  if (!uploadedM3uEntries.length) return;
  const content = ["#EXTM3U"];
  for (const entry of uploadedM3uEntries.filter((item) => !item.removed)) {
    const name = (entry.name || "").trim();
    const url = (entry.url || "").trim();
    if (!name || !url) continue;
    const type = entry.type ? ` stream-type="${entry.type}"` : "";
    content.push(`#EXTINF:-1 tvg-name="${name.replaceAll('"', "'")}"${type},${name.replaceAll(",", " ")}`);
    content.push(url);
  }
  m3uBulkForm.elements.m3uText.value = content.join("\n") + "\n";
  updateSwapWizard();
}

function autoSelectUploadedChannels() {
  for (const channelId of uploadSelectedChannelIds) selectedSwapChannels.delete(channelId);
  uploadSelectedChannelIds = new Set();
  let added = 0;
  for (const entry of uploadedM3uEntries) {
    if (entry.removed || !entry.channelId) continue;
    if (!selectedSwapChannels.has(entry.channelId)) added += 1;
    uploadSelectedChannelIds.add(entry.channelId);
    selectedSwapChannels.set(entry.channelId, {
      id: entry.channelId,
      name: entry.channelName || entry.name,
      external_id: entry.channelExternalId || "",
      normalized_status: entry.channelStatus || "stable",
      bitrate_kbps: null,
      last_seen_at: null
    });
  }
  renderSwapSelected();
  return added;
}

window.updateUploadedM3u = (index, field, value) => {
  if (!uploadedM3uEntries[index]) return;
  uploadedM3uEntries[index][field] = value;
  syncUploadedM3uText();
};

window.toggleUploadedM3u = (index) => {
  if (!uploadedM3uEntries[index]) return;
  uploadedM3uEntries[index].removed = !uploadedM3uEntries[index].removed;
  renderUploadedM3uEditor();
  syncUploadedM3uText();
  autoSelectUploadedChannels();
};

m3uBulkForm.onsubmit = async (event) => {
  event.preventDefault();
  syncUploadedM3uText();
  if (!selectedSwapChannels.size && uploadedM3uEntries.some((entry) => entry.channelId && !entry.removed)) {
    autoSelectUploadedChannels();
  }
  const channelIds = [...selectedSwapChannels.keys()];
  if (!channelIds.length) {
    m3uBulkStatus.textContent = "Selecione ao menos um canal antes de gerar a prévia.";
    return;
  }
  const form = new FormData(m3uBulkForm);
  const submitButton = m3uBulkForm.querySelector('button[type="submit"]');
  if (submitButton) submitButton.disabled = true;
  m3uBulkStatus.textContent = "Gerando prévia sem alterar a CDN...";
  try {
    const data = await api("/api/m3u/bulk/preview", {
      method: "POST",
      body: JSON.stringify({
        name: form.get("name"),
        sourceUrl: form.get("sourceUrl") || undefined,
        mode: form.get("mode"),
        m3uText: form.get("m3uText") || undefined,
        channelIds
      })
    });
    currentM3uBulkJobId = data.job.id;
    renderM3uBulkJob(data);
    m3uBulkStatus.scrollIntoView({ behavior: "smooth", block: "center" });
    await loadM3uBulkJobs();
    updateSwapWizard();
  } catch (error) {
    currentM3uBulkJobId = null;
    m3uBulkStatus.textContent = error.message || "Falha ao gerar a prévia segura.";
    m3uBulkItems.innerHTML = "";
    applyM3uBulkSelected.disabled = true;
    updateSwapWizard();
  } finally {
    if (submitButton) submitButton.disabled = false;
  }
};

applyM3uBulkSelected.onclick = async () => {
  const selected = [...document.querySelectorAll(".m3u-bulk-check:checked")].map((input) => input.value);
  if (!currentM3uBulkJobId || !selected.length) return;
  if (!confirm(`Aplicar ${selected.length} fluxo(s) selecionado(s) na CDN? Esta ação altera Grupos de Entrada no painel original.`)) return;
  const batches = chunkArray(selected, 25);
  applyM3uBulkSelected.disabled = true;
  selectAllM3uBulkReady.disabled = true;
  clearAllM3uBulkReady.disabled = true;
  m3uBulkStatus.textContent = `Aplicando ${selected.length} fluxo(s) em ${batches.length} lote(s) controlados...`;
  try {
    let latestData = null;
    for (let index = 0; index < batches.length; index += 1) {
      m3uBulkStatus.textContent = `Aplicando lote ${index + 1}/${batches.length} (${batches[index].length} canal(is)). Aguarde sem atualizar a página.`;
      latestData = await api(`/api/m3u/bulk/jobs/${currentM3uBulkJobId}/apply`, {
        method: "POST",
        body: JSON.stringify({ itemIds: batches[index] })
      });
      renderM3uBulkJob(latestData);
      if (index < batches.length - 1) await wait(900);
    }
    if (latestData) renderM3uBulkJob(latestData);
    await loadM3uBulkJobs();
    updateSwapWizard();
  } catch (error) {
    m3uBulkStatus.textContent = error.message || "Falha ao aplicar os fluxos selecionados na CDN.";
  } finally {
    applyM3uBulkSelected.disabled = false;
    updateM3uBulkSelectionControls();
  }
};

function chunkArray(items, size) {
  const chunks = [];
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size));
  return chunks;
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

selectAllM3uBulkReady.onclick = () => {
  document.querySelectorAll(".m3u-bulk-check").forEach((input) => input.checked = true);
  updateM3uBulkSelectionControls();
};

clearAllM3uBulkReady.onclick = () => {
  document.querySelectorAll(".m3u-bulk-check").forEach((input) => input.checked = false);
  updateM3uBulkSelectionControls();
};

async function loadM3uBulkJobs() {
  const data = await api("/api/m3u/bulk/jobs");
  m3uBulkJobs.innerHTML = data.jobs.map((job) => `
    <p><strong>${escapeHtml(job.name)}</strong> · ${escapeHtml(job.mode === "replace" ? "Troca" : "Adição")} · ${escapeHtml(job.status)}
    <br><small>${new Date(job.created_at).toLocaleString("pt-BR")} · ${job.matched_items}/${job.total_items} casados · ${job.applied_items} aplicados · ${job.failed_items} falhas</small>
    <br><button class="ghost" type="button" onclick="openM3uBulkJob('${job.id}')">Ver prévia</button></p>
  `).join("") || "<p>Nenhuma operação em massa criada.</p>";
}

window.openM3uBulkJob = async (jobId) => {
  const data = await api(`/api/m3u/bulk/jobs/${jobId}`);
  currentM3uBulkJobId = jobId;
  renderM3uBulkJob(data);
};

function renderM3uBulkJob(data) {
  const items = data.items || [];
  const pending = items.filter((item) => item.match_status === "matched" && item.apply_status === "pending" && item.action !== "skip");
  const counts = {
    matched: items.filter((item) => item.match_status === "matched").length,
    skipped: items.filter((item) => item.match_status !== "matched").length,
    pending: pending.length,
    applied: items.filter((item) => item.apply_status === "applied").length,
    failed: items.filter((item) => item.apply_status === "failed").length
  };
  m3uBulkStatus.textContent = `Prévia ${data.job.name}: ${counts.matched} canais casados, ${counts.skipped} ignorados, ${counts.pending} prontos para aplicar, ${counts.applied} aplicados, ${counts.failed} falhas.`;
  updateSwapWizard({ preview: `${counts.pending} pronto(s), ${counts.skipped} ignorado(s)` });
  m3uBulkItems.innerHTML = `
    <table>
      <thead><tr><th></th><th>Canal CDN</th><th>Nome na M3U</th><th>Confiança</th><th>Tipo</th><th>Nova URL</th><th>Status</th><th>Aplicação</th></tr></thead>
      <tbody>
        ${items.map((item) => `
          <tr>
            <td>${item.match_status === "matched" && item.apply_status === "pending" && item.action !== "skip" ? `<input class="m3u-bulk-check" type="checkbox" value="${item.id}" checked />` : ""}</td>
            <td><strong>${escapeHtml(item.channel_name || "-")}</strong><br><small>${escapeHtml(item.channel_external_id || "")}</small></td>
            <td>${escapeHtml(item.m3u_name)}</td>
            <td>${Number(item.match_score || 0)}%</td>
            <td>${escapeHtml(item.type_label || item.stream_type)}</td>
            <td><code>${escapeHtml(item.new_uri)}</code></td>
            <td><span class="status ${item.match_status === "matched" ? "stable" : item.match_status === "not_found" ? "unstable" : "offline"}">${bulkMatchLabel(item.match_status)}</span></td>
            <td>${bulkApplyLabel(item.apply_status)}${item.error_message ? `<br><small>${escapeHtml(item.error_message)}</small>` : ""}</td>
          </tr>
        `).join("")}
      </tbody>
    </table>`;
  document.querySelectorAll(".m3u-bulk-check").forEach((input) => input.onchange = updateM3uBulkSelectionControls);
  updateM3uBulkSelectionControls();
}

function updateM3uBulkSelectionControls() {
  const ready = [...document.querySelectorAll(".m3u-bulk-check")];
  const selected = ready.filter((input) => input.checked);
  if (m3uBulkSelectionCount) m3uBulkSelectionCount.textContent = `${selected.length}/${ready.length} selecionados`;
  if (selectAllM3uBulkReady) selectAllM3uBulkReady.disabled = ready.length === 0;
  if (clearAllM3uBulkReady) clearAllM3uBulkReady.disabled = ready.length === 0 || selected.length === 0;
  if (applyM3uBulkSelected) applyM3uBulkSelected.disabled = selected.length === 0;
  updateSwapWizard();
}

function bulkMatchLabel(status) {
  return {
    matched: "Casado",
    not_found: "Não encontrado",
    skipped_offline: "Offline ignorado",
    skipped_disabled: "Desativado ignorado"
  }[status] || status;
}

function bulkApplyLabel(status) {
  return {
    pending: "Pendente",
    applied: "Aplicado",
    failed: "Falhou",
    skipped: "Ignorado"
  }[status] || status;
}

let duplicatePreview = null;

previewDuplicateStreams.onclick = async () => {
  const externalId = duplicateChannelInput.value.trim();
  if (!externalId) {
    duplicateStreamsStatus.textContent = "Informe o ID externo do canal CDN ou selecione um canal na lista.";
    return;
  }
  duplicateStreamsStatus.textContent = "Lendo grupos de entrada no painel CDN...";
  duplicatePreview = await api(`/api/cdn-streams/${encodeURIComponent(externalId)}/duplicates`);
  renderDuplicateStreams(duplicatePreview);
};

cleanupDuplicateStreams.onclick = async () => {
  const externalId = duplicateChannelInput.value.trim();
  const selected = [...document.querySelectorAll(".duplicate-stream-check:checked")].map((input) => input.value);
  if (!externalId || !selected.length) return;
  if (!confirm(`Remover ${selected.length} entrada(s) duplicada(s) deste canal? Esta ação exclui grupos de entrada no painel CDN.`)) return;
  cleanupDuplicateStreams.disabled = true;
  duplicateStreamsStatus.textContent = "Removendo duplicados selecionados na CDN...";
  try {
    const result = await api(`/api/cdn-streams/${encodeURIComponent(externalId)}/duplicates/cleanup`, {
      method: "POST",
      body: JSON.stringify({ streamIds: selected })
    });
    const deleted = result.results.filter((item) => item.status === "deleted").length;
    const failed = result.results.filter((item) => item.status === "failed").length;
    duplicateStreamsStatus.textContent = `Limpeza concluída: ${deleted} removido(s), ${failed} falha(s).`;
    duplicatePreview = await api(`/api/cdn-streams/${encodeURIComponent(externalId)}/duplicates`);
    renderDuplicateStreams(duplicatePreview);
  } finally {
    cleanupDuplicateStreams.disabled = false;
  }
};

cleanupManualStreams.onclick = async () => {
  const externalId = duplicateChannelInput.value.trim();
  const streamIds = manualStreamIdsInput.value
    .split(/[,\s;]+/g)
    .map((value) => value.trim())
    .filter(Boolean);
  if (!streamIds.length) {
    duplicateStreamsStatus.textContent = "Informe ao menos um ID de entrada da CDN para excluir.";
    return;
  }
  if (!streamIds.every((id) => /^\d+$/.test(id))) {
    duplicateStreamsStatus.textContent = "Use somente IDs numéricos das entradas, separados por vírgula.";
    return;
  }
  if (!confirm(`Excluir manualmente ${streamIds.length} entrada(s) da CDN? Use apenas IDs revisados no painel original.`)) return;
  cleanupManualStreams.disabled = true;
  duplicateStreamsStatus.textContent = "Excluindo entradas informadas diretamente na CDN...";
  try {
    const result = await api("/api/cdn-streams/manual-cleanup", {
      method: "POST",
      body: JSON.stringify({ externalId: externalId || undefined, streamIds })
    });
    const deleted = result.results.filter((item) => item.status === "deleted").length;
    const failed = result.results.filter((item) => item.status === "failed").length;
    duplicateStreamsStatus.textContent = `Exclusão manual concluída: ${deleted} removida(s), ${failed} falha(s).`;
    if (externalId) {
      duplicatePreview = await api(`/api/cdn-streams/${encodeURIComponent(externalId)}/duplicates`).catch(() => null);
      if (duplicatePreview) renderDuplicateStreams(duplicatePreview);
    }
  } catch (error) {
    duplicateStreamsStatus.textContent = error.message || "Falha ao excluir entradas informadas.";
  } finally {
    cleanupManualStreams.disabled = false;
  }
};

function renderDuplicateStreams(data) {
  const streams = data.streams || [];
  const removable = streams.filter((stream) => !stream.keep && stream.deleteHref);
  duplicateStreamsStatus.textContent = `${data.total} entrada(s) encontradas. ${removable.length} duplicada(s) removível(is).`;
  cleanupDuplicateStreams.disabled = removable.length === 0;
  duplicateStreamsList.innerHTML = streams.length ? `
    <table>
      <thead><tr><th></th><th>#</th><th>Grupo</th><th>Tipo</th><th>URL</th><th>Decisão</th></tr></thead>
      <tbody>
        ${streams.map((stream) => `
          <tr>
            <td>${!stream.keep && stream.deleteHref ? `<input class="duplicate-stream-check" type="checkbox" value="${escapeAttr(stream.id)}" checked />` : ""}</td>
            <td>${escapeHtml(stream.id)}</td>
            <td>${escapeHtml(stream.group || "-")}</td>
            <td>${escapeHtml(stream.typeLabel || "-")}</td>
            <td><code>${escapeHtml(stream.uri || "-")}</code></td>
            <td><span class="status ${stream.keep ? "stable" : "unstable"}">${stream.keep ? "Manter" : `Duplicado: ${escapeHtml(stream.duplicateReason)}`}</span></td>
          </tr>
        `).join("")}
      </tbody>
    </table>
  ` : "<p>Nenhuma entrada de fluxo retornada pela CDN para este canal.</p>";
}

async function loadAudit() {
  const data = await api(`/api/audit-logs?action=${encodeURIComponent(auditActionFilter.value)}`);
  auditLogsList.innerHTML = data.logs.map((log) => `
    <p><strong>${escapeHtml(log.action)}</strong> · ${new Date(log.created_at).toLocaleString("pt-BR")}
    <br><small>${escapeHtml(log.user_email || log.user_name || "sistema")} · ${escapeHtml(log.ip || "-")}</small>
    <br><code>${escapeHtml(JSON.stringify(log.metadata || {}))}</code></p>
  `).join("") || "<p>Sem eventos de auditoria.</p>";
}

auditActionFilter.oninput = () => loadAudit();
reloadAudit.onclick = () => loadAudit();

async function loadAudience() {
  const data = await api("/api/audience");
  const channels = data.channelViewers || [];
  audienceSource.textContent = `${data.source || "Prometheus viewers"} · ${data.totalConnections || 0} conexões ativas`;
  renderChart("audienceBitrateChart", "bar", channels.map((x) => x.name), channels.map((x) => x.connections || 0), "Conexões");
  audienceTopList.innerHTML = channels.slice(0, 10).map((channel, index) => `
    <p><strong>${index + 1}. ${escapeHtml(channel.name)}</strong> · ${channel.connections || 0} conexões · <span class="status ${channel.normalized_status || "unknown"}">${labelStatus(channel.normalized_status || "unknown")}</span><br><small>N. ${channel.number ?? "-"} · ${channel.last_seen_at ? new Date(channel.last_seen_at).toLocaleString("pt-BR") : "-"}</small></p>
  `).join("") || "<p>Nenhum viewer/conexão retornado pelo Prometheus agora.</p>";
  audienceSessions.innerHTML = data.activeSessions.map((session) => `
    <p><strong>${escapeHtml(session.user)}</strong> · ${escapeHtml(session.agent || "-")}<br><small>${escapeHtml(session.lastAccess || "-")} · ID ${escapeHtml(session.id)}</small></p>
  `).join("") || "<p>Nenhuma sessão ativa encontrada na CDN agora.</p>";
  audienceChannels.innerHTML = channels.map((channel) => `
    <tr>
      <td><strong>${escapeHtml(channel.name)}</strong></td>
      <td>${channel.number ?? ""}</td>
      <td><span class="status ${channel.normalized_status || "unknown"}">${labelStatus(channel.normalized_status || "unknown")}</span></td>
      <td>${channel.connections || 0}</td>
      <td>${escapeHtml(channel.runtime || "-")}</td>
      <td>${channel.last_seen_at ? new Date(channel.last_seen_at).toLocaleString("pt-BR") : "-"}</td>
    </tr>`).join("") || `<tr><td colspan="6">Sem conexões por canal retornadas agora.</td></tr>`;
}

reloadAudience.onclick = () => loadAudience();

async function loadCdnAuth() {
  cdnAuthUrl.textContent = `${location.origin}/cdn-auth/auth`;
  const [users, logs] = await Promise.all([api("/api/cdn-auth-users"), api("/api/cdn-auth-logs")]);
  cdnAuthUsersList.innerHTML = users.users.map((u) => `<p><strong>${escapeHtml(u.username)}</strong> · pacote ${escapeHtml(u.package_name)} · ${u.active ? "ativo" : "inativo"}</p>`).join("") || "<p>Nenhum usuário cadastrado.</p>";
  cdnAuthLogs.innerHTML = logs.logs.map((l) => `<p>${new Date(l.created_at).toLocaleString("pt-BR")} · ${escapeHtml(l.method)} · ${escapeHtml(l.username)} · HTTP ${l.result_status} · ${escapeHtml(l.package_name || "-")}</p>`).join("") || "<p>Sem logs.</p>";
}

cdnAuthUserForm.onsubmit = async (event) => {
  event.preventDefault();
  const form = new FormData(cdnAuthUserForm);
  await api("/api/cdn-auth-users", {
    method: "POST",
    body: JSON.stringify({
      username: form.get("username"),
      password: form.get("password"),
      packageName: form.get("packageName"),
      active: form.get("active") === "true"
    })
  });
  cdnAuthUserForm.reset();
  cdnAuthUserForm.packageName.value = "Total";
  await loadCdnAuth();
};

async function loadBridge() {
  bridgeUrl.textContent = `${location.origin}/api/cdntv/auth`;
  const [dash, providers, logs, credentials, mkLogs, proxySettings, disabledChannels] = await Promise.all([
    api("/api/admin/cdntv/dashboard"),
    api("/api/admin/cdntv/providers"),
    api(`/api/admin/cdntv/logs?login=${encodeURIComponent(bridgeLogSearch.value)}&status=${encodeURIComponent(bridgeLogStatus.value)}`),
    api("/api/admin/cdntv/credentials"),
    api("/api/admin/cdntv/mkauth/logs"),
    api("/api/admin/cdntv/proxy-settings"),
    api("/api/admin/cdntv/disabled-channels")
  ]);
  const settingsMap = proxySettings.settings || {};
  bridgeTotal.textContent = dash.kpi.total || 0;
  bridgeAuthorized.textContent = dash.kpi.authorized || 0;
  bridgeDenied.textContent = dash.kpi.denied || 0;
  bridgeTimeouts.textContent = dash.kpi.timeouts || 0;
  bridgeAvg.textContent = `${dash.kpi.avg_ms || 0}ms`;
  providersList.innerHTML = providers.providers.map((p) => `
    <p><strong>${escapeHtml(p.priority)}. ${escapeHtml(p.name)}</strong> · ${escapeHtml(p.integration_type)} · ${escapeHtml(p.method)} · ${p.active ? "ativo" : "inativo"} · ${escapeHtml(p.last_status || "sem check")} · ${p.last_response_ms ?? "-"}ms
    <br><small>${escapeHtml(p.api_url)}</small>
    <br><button class="ghost" onclick="testProvider('${p.id}')">Testar</button> <button class="danger" onclick="deleteProvider('${p.id}')">Excluir</button></p>`).join("") || "<p>Nenhum provedor cadastrado.</p>";
  credentialsList.innerHTML = credentials.credentials.map((c) => `<p><strong>${escapeHtml(c.name)}</strong> · ${escapeHtml(c.integration_key || "-")} · ${c.active ? "ativo" : "inativo"} · último uso ${c.last_used_at ? new Date(c.last_used_at).toLocaleString("pt-BR") : "-"} <button class="danger" onclick="deleteCredential('${c.id}')">Excluir</button></p>`).join("") || "<p>Nenhuma credencial cadastrada.</p>";
  mkauthForm.enabled.value = settingsMap["mkauth.enabled"] || "false";
  mkauthForm.host.value = settingsMap["mkauth.host"] || "http://45.184.112.245";
  mkauthForm.endpoint.value = settingsMap["mkauth.endpoint"] || "";
  mkauthForm.method.value = settingsMap["mkauth.method"] || "GET";
  mkauthForm.timeoutMs.value = settingsMap["mkauth.timeoutMs"] || 8000;
  mkauthForm.cacheTtlSeconds.value = settingsMap["mkauth.cacheTtlSeconds"] || 120;
  mkauthForm.offlinePolicy.value = settingsMap["mkauth.offlinePolicy"] || "allow";
  mkauthForm.channelAutoEnabled.value = settingsMap["channelAuto.enabled"] || "false";
  mkauthForm.channelAutoMinUnstableMinutes.value = settingsMap["channelAuto.minUnstableMinutes"] || 30;
  mkauthForm.channelAutoOccurrences.value = settingsMap["channelAuto.occurrences"] || 3;
  mkauthForm.channelAutoMode.value = settingsMap["channelAuto.mode"] || "suggest";
  mkauthForm.channelAutoNotifyBeforeDisable.value = settingsMap["channelAuto.notifyBeforeDisable"] || "true";
  mkauthForm.credentialId.innerHTML = `<option value="">Sem credencial</option>${credentials.credentials.map((c) => `<option value="${c.id}" ${settingsMap["mkauth.credentialId"] === c.id ? "selected" : ""}>${escapeHtml(c.name)}</option>`).join("")}`;
  mkauthLogs.innerHTML = mkLogs.logs.slice(0, 20).map((l) => `<p>${new Date(l.created_at).toLocaleString("pt-BR")} · ${escapeHtml(l.login || "-")} · ${escapeHtml(l.status)} · ${escapeHtml(l.rule)} · ${escapeHtml(l.error_message || l.response_body || "-")}</p>`).join("") || "<p>Sem logs MKAuth.</p>";
  disabledChannelsList.innerHTML = disabledChannels.channels.map((d) => `<p><strong>${escapeHtml(d.name)}</strong> · ${escapeHtml(d.status)} · ${escapeHtml(d.reason)} ${d.status !== "reactivated" ? `<button class="ghost" onclick="reactivateDisabledChannel('${d.id}')">Reativar</button>` : ""}</p>`).join("") || "<p>Nenhum canal sugerido/desativado.</p>";
  bridgeLogs.innerHTML = logs.logs.map((l) => `<p>${new Date(l.created_at).toLocaleString("pt-BR")} · ${escapeHtml(l.login || "-")} · ${escapeHtml(l.provider_name || "-")} · ${escapeHtml(l.status)} · HTTP ${l.http_status || "-"} · ${l.response_ms || "-"}ms</p>`).join("") || "<p>Sem logs.</p>";
  renderChart("bridgeHourlyChart", "line", dash.hourly.map((x) => new Date(x.bucket).getHours() + "h"), dash.hourly.map((x) => x.total), "Consultas");
  renderChart("bridgeAuthChart", "doughnut", dash.authStatus.map((x) => x.status), dash.authStatus.map((x) => x.total), "Auth");
  renderChart("bridgeFailuresChart", "bar", dash.failures.map((x) => x.provider), dash.failures.map((x) => x.total), "Falhas");
  renderChart("bridgeUsedChart", "bar", dash.used.map((x) => x.provider), dash.used.map((x) => x.total), "Usos");
  renderChart("bridgeAvgChart", "bar", dash.avgByProvider.map((x) => x.provider), dash.avgByProvider.map((x) => x.avg_ms), "ms");
  renderChart("mkauthBlockedChart", "line", dash.mkauthBlocked.map((x) => new Date(x.bucket).getHours() + "h"), dash.mkauthBlocked.map((x) => x.total), "Bloqueios");
}

credentialForm.onsubmit = async (event) => {
  event.preventDefault();
  const form = new FormData(credentialForm);
  await api("/api/admin/cdntv/credentials", {
    method: "POST",
    body: JSON.stringify({
      name: form.get("name"),
      integrationKey: form.get("integrationKey") || undefined,
      key: form.get("key") || undefined,
      token: form.get("token") || undefined,
      secret: form.get("secret") || undefined,
      active: form.get("active") === "true",
      notes: form.get("notes") || undefined
    })
  });
  credentialForm.reset();
  await loadBridge();
};

mkauthForm.onsubmit = async (event) => {
  event.preventDefault();
  const form = new FormData(mkauthForm);
  await api("/api/admin/cdntv/proxy-settings", {
    method: "PUT",
    body: JSON.stringify(Object.fromEntries(form.entries()))
  });
  await loadBridge();
};

providerForm.onsubmit = async (event) => {
  event.preventDefault();
  const form = new FormData(providerForm);
  await api("/api/admin/cdntv/providers", {
    method: "POST",
    body: JSON.stringify({
      name: form.get("name"),
      apiUrl: form.get("apiUrl"),
      integrationType: form.get("integrationType"),
      method: form.get("method"),
      priority: Number(form.get("priority")),
      timeoutMs: Number(form.get("timeoutMs")),
      token: form.get("token") || undefined,
      active: form.get("active") === "true",
      customHeaders: {},
      notes: form.get("notes") || undefined
    })
  });
  providerForm.reset();
  providerForm.priority.value = 10;
  providerForm.timeoutMs.value = 8000;
  await loadBridge();
};

window.testProvider = async (id) => {
  await api(`/api/admin/cdntv/providers/${id}/test`, { method: "POST", body: JSON.stringify({ params: { username: "teste", ip: "127.0.0.1" } }) });
  await loadBridge();
};

window.deleteProvider = async (id) => {
  await api(`/api/admin/cdntv/providers/${id}`, { method: "DELETE" });
  await loadBridge();
};

window.deleteCredential = async (id) => {
  await api(`/api/admin/cdntv/credentials/${id}`, { method: "DELETE" });
  await loadBridge();
};

window.reactivateDisabledChannel = async (id) => {
  await api(`/api/admin/cdntv/disabled-channels/${id}/reactivate`, { method: "POST" });
  await loadBridge();
};

bridgeLogSearch.oninput = () => loadBridge();
bridgeLogStatus.onchange = () => loadBridge();

const resetMatch = /^#reset-password\?token=(.+)$/.exec(location.hash);
if (resetMatch) {
  pendingResetToken = decodeURIComponent(resetMatch[1]);
  showLogin();
  showLoginMode("reset");
} else if (token && currentUser) showApp(); else showLogin();
