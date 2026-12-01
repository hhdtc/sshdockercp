const $ = (id) => document.getElementById(id);
let profiles = [],
  containers = [],
  saved = {},
  jobs = [],
  selected = [];
let hostId = null,
  pendingHostId = null,
  working = false,
  connectionBusy = false,
  isUnlocked = false;
let browseVersion = 0;
const hostErrors = new Set(),
  remotePaths = new Map();

async function api(url, body) {
  const options = { headers: { "X-DockPort": "1" } };
  if (hostId) options.headers["X-DockPort-Host"] = hostId;
  if (body !== undefined) {
    options.method = "POST";
    if (body instanceof FormData) options.body = body;
    else {
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
  }
  const res = await fetch("/api/" + url, options);
  const data = await res.json();
  if (!res.ok) {
    if (data.error === "Connect to a host first" && hostId) {
      hostId = null;
      resetHostWorkspace();
      renderSidebar();
      renderProfiles();
    }
    const e = Error(data.error || "Request failed");
    e.fingerprint = data.fingerprint;
    throw e;
  }
  return data;
}
function notice(message) {
  $("notice").textContent = message;
  $("notice").hidden = !message;
}
function action(fn) {
  return async (event) => {
    event?.preventDefault();
    const button =
      event?.submitter ||
      (event?.currentTarget?.tagName === "BUTTON" ? event.currentTarget : null);
    if (button) {
      button.disabled = true;
      button.setAttribute("aria-busy", "true");
    }
    try {
      await fn(event);
    } catch (e) {
      notice(e.message);
    } finally {
      if (button) {
        button.disabled = false;
        button.removeAttribute("aria-busy");
      }
      updateTarget();
    }
  };
}
function node(tag, text, cls) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}
function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", "/icons.svg#" + name);
  svg.append(use);
  return svg;
}
function emptyState(container, name, title, detail) {
  container.replaceChildren(icon(name), node("h4", title), node("p", detail));
  container.classList.add("empty");
}
function tab(name, updateHash = true) {
  if (!["deploy", "files", "hosts"].includes(name)) name = "deploy";
  for (const n of ["deploy", "files", "hosts"]) {
    $("tab-" + n).hidden = n !== name;
    const button = document.querySelector('[data-tab="' + n + '"]');
    button.classList.toggle("selected", n === name);
    if (n === name) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  if (updateHash && location.hash !== "#" + name)
    history.replaceState(null, "", "#" + name);
}
document.querySelectorAll("[data-tab]").forEach(
  (button) =>
    (button.onclick = action(async () => {
      if (working || connectionBusy)
        throw Error("Wait for the current operation before changing views.");
      tab(button.dataset.tab);
      if (button.dataset.tab === "files" && hostId) await browse();
    })),
);
window.addEventListener("hashchange", () => {
  const view = location.hash.slice(1);
  if (
    isUnlocked &&
    !working &&
    !connectionBusy &&
    ["deploy", "files", "hosts"].includes(view)
  )
    tab(view, false);
});

function renderHostContext() {
  const profile = profiles.find((p) => p.id === (pendingHostId || hostId));
  $("breadcrumb-host").textContent = profile?.name || "Select a host";
  $("current-host-name").textContent =
    profile?.name || "Your next connection starts here.";
  $("current-host-endpoint").textContent = profile
    ? profile.username + "@" + profile.host + ":" + profile.port
    : "Choose a saved host from the sidebar, or add a new one.";
  $("stat-host").textContent =
    profiles.find((p) => p.id === hostId)?.name || "No host selected";
  $("stat-host-detail").textContent = hostId
    ? "Verified SSH / SFTP"
    : "Choose a host to connect";
  $("connection-label").textContent = connectionBusy
    ? "Connecting…"
    : hostId
      ? "SSH connected"
      : "Not connected";
  $("connection-dot").className =
    "dot" + (connectionBusy ? " pending" : hostId ? " online" : "");
  $("workspace").setAttribute("aria-busy", String(connectionBusy));
}
function renderSidebar() {
  const list = $("host-list");
  list.replaceChildren();
  $("host-count").textContent = String(profiles.length);
  $("host-search").disabled = !isUnlocked;
  $("add-host").disabled = !isUnlocked || working || connectionBusy;
  if (!isUnlocked) {
    list.append(
      node("p", "Unlock your vault to see your hosts.", "sidebar-empty"),
    );
    return;
  }
  const query = $("host-search").value.trim().toLowerCase();
  const filtered = profiles.filter((p) =>
    [p.name, p.host, p.username].some((value) =>
      value.toLowerCase().includes(query),
    ),
  );
  if (!filtered.length)
    list.append(
      node(
        "p",
        profiles.length
          ? "No matching hosts."
          : "Your first host belongs here. Add a connection to get started.",
        "sidebar-empty",
      ),
    );
  for (const p of filtered) {
    const active = p.id === hostId,
      pending = p.id === pendingHostId;
    const button = node(
      "button",
      undefined,
      "host-item" + (active ? " selected" : "") + (pending ? " pending" : ""),
    );
    button.type = "button";
    button.disabled = working || connectionBusy;
    button.setAttribute(
      "aria-label",
      p.name +
        ", " +
        p.host +
        ", " +
        (pending ? "connecting" : active ? "connected" : "connect to host"),
    );
    button.setAttribute("aria-pressed", String(active));
    const text = node("span");
    text.append(
      node("span", p.name, "host-name"),
      node("span", p.host + ":" + p.port, "host-address"),
      node(
        "span",
        pending
          ? "Connecting…"
          : active
            ? "Connected"
            : hostErrors.has(p.id)
              ? "Connection failed · retry"
              : "Saved connection",
        "host-state",
      ),
    );
    button.append(
      icon("server"),
      text,
      node(
        "span",
        undefined,
        "dot" + (pending ? " pending" : active ? " online" : ""),
      ),
    );
    button.onclick = action(() =>
      active ? (tab("deploy"), Promise.resolve()) : connectHost(p),
    );
    list.append(button);
  }
}
$("host-search").oninput = renderSidebar;
$("add-host").onclick = action(async () => {
  tab("hosts");
  $("host-name").focus();
});
function renderProfiles() {
  $("profiles").replaceChildren();
  if (!profiles.length) {
    $("profiles").append(
      node("p", "No connections yet. Add your first SSH host.", "help"),
    );
    return;
  }
  for (const p of profiles) {
    const row = node("div", undefined, "profile-row"),
      info = node("div");
    info.append(
      node("h4", p.name),
      node("p", p.username + "@" + p.host + ":" + p.port),
    );
    const button = node(
      "button",
      p.id === hostId ? "Connected" : "Connect",
      "secondary",
    );
    button.disabled = p.id === hostId || connectionBusy || working;
    button.onclick = action(() => connectHost(p));
    row.append(info, button);
    $("profiles").append(row);
  }
}
async function loadProfiles() {
  profiles = await api("profiles");
  renderSidebar();
  renderProfiles();
  renderHostContext();
}
function resetHostWorkspace() {
  browseVersion++;
  containers = [];
  jobs = [];
  saved = {};
  $("container").replaceChildren(
    node("option", "Connect a host to load containers"),
  );
  $("container").firstChild.value = "";
  $("destination").value = "/var/www/html";
  $("stat-containers").textContent = "—";
  $("remote-path").value = remotePaths.get(hostId) || "/";
  $("files").value = "";
  $("folder").value = "";
  selectFiles([]);
  emptyState(
    $("browser"),
    "folder",
    "Ready to explore.",
    "Open a directory on the connected host.",
  );
  emptyState(
    $("history"),
    "archive",
    "A clean release history.",
    "Deployments for the connected host will appear here.",
  );
  renderContainers();
  renderHostContext();
  updateTarget();
}
async function bootstrap() {
  const state = await api("bootstrap");
  isUnlocked = state.unlocked;
  hostId = state.connected;
  $("vault-panel").hidden = isUnlocked;
  $("workspace").hidden = !isUnlocked;
  $("lock").hidden = !isUnlocked;
  $("unlock").firstChild.textContent = state.exists
    ? "Unlock workspace "
    : "Create encrypted vault ";
  $("vault-help").textContent = state.exists
    ? "Enter your vault passphrase. Credentials are decrypted only in app memory."
    : "Choose at least 12 characters. There is no recovery if you forget this passphrase.";
  if (isUnlocked) {
    await loadProfiles();
    tab(
      ["deploy", "files", "hosts"].includes(location.hash.slice(1))
        ? location.hash.slice(1)
        : profiles.length
          ? "deploy"
          : "hosts",
    );
    if (hostId) {
      resetHostWorkspace();
      await refresh();
    }
  } else renderSidebar();
}
$("vault-form").onsubmit = action(async () => {
  await api("unlock", { passphrase: $("vault-pass").value });
  $("vault-pass").value = "";
  notice("");
  await bootstrap();
});
$("lock").onclick = action(async () => {
  if (working || connectionBusy)
    throw Error("Wait for the current operation before locking.");
  await api("lock", {});
  profiles = [];
  hostId = null;
  isUnlocked = false;
  resetHostWorkspace();
  $("profiles").replaceChildren();
  $("host-search").value = "";
  $("host-form").reset();
  hostErrors.clear();
  remotePaths.clear();
  notice("");
  await bootstrap();
});
async function connectHost(profile) {
  if (working || connectionBusy)
    throw Error("Wait for the current operation before switching hosts.");
  if (hostId) remotePaths.set(hostId, $("remote-path").value);
  connectionBusy = true;
  pendingHostId = profile.id;
  renderSidebar();
  renderProfiles();
  renderHostContext();
  updateTarget();
  notice("Connecting to " + profile.name + " and verifying the host…");
  let success = false;
  try {
    try {
      await api("connect", { id: profile.id });
    } catch (error) {
      if (!error.fingerprint) throw error;
      const pin = prompt(
        "SSH fingerprint for " +
          profile.host +
          ":\n\n" +
          error.fingerprint +
          "\n\nVerify this against your administrator or server console, then paste the verified fingerprint to trust this host.",
      );
      if (!pin) {
        notice(
          "Connection cancelled. Credentials were not sent to the unverified host.",
        );
        return;
      }
      if (pin.trim() !== error.fingerprint)
        throw Error("Fingerprint does not match the observed host key");
      await api("connect", { id: profile.id, fingerprint: pin.trim() });
    }
    hostId = profile.id;
    success = true;
    hostErrors.delete(profile.id);
    resetHostWorkspace();
  } catch (error) {
    hostErrors.add(profile.id);
    throw error;
  } finally {
    connectionBusy = false;
    pendingHostId = null;
    renderSidebar();
    renderProfiles();
    renderHostContext();
    updateTarget();
  }
  if (success) {
    tab("deploy");
    window.scrollTo({ top: 0, behavior: "instant" });
    notice("Connected to " + profile.name + " over verified SSH.");
    try {
      await refresh();
    } catch (error) {
      notice(
        "SSH connected. Container status is unavailable: " +
          error.message +
          ". You can still browse Host files.",
      );
    }
  }
}
function renderContainers() {
  const list = $("container-list");
  list.replaceChildren();
  if (!containers.length) {
    const empty = node("div", undefined, "small-empty");
    empty.append(
      icon("cube"),
      node(
        "p",
        hostId
          ? "No containers loaded. Refresh to check this host."
          : "Connect to a host to see its containers.",
      ),
    );
    list.append(empty);
    return;
  }
  for (const container of containers) {
    const row = node("div", undefined, "container-row"),
      info = node("div");
    info.append(
      node("strong", container.Names),
      node("small", container.Image),
    );
    row.append(
      icon("cube"),
      info,
      node(
        "span",
        container.State,
        "status-pill" + (container.State === "running" ? " running" : ""),
      ),
    );
    list.append(row);
  }
}
function updateTarget() {
  const container = containers.find((c) => c.ID === $("container").value),
    profile = profiles.find((p) => p.id === hostId);
  $("target-preview").textContent =
    container && profile
      ? profile.name + " / " + container.Names + ":" + $("destination").value
      : "Choose a container to continue";
  $("deploy-button").disabled =
    !hostId || !container || !selected.length || working || connectionBusy;
  $("container").disabled = !hostId || connectionBusy || working;
  $("destination").disabled = !hostId || connectionBusy || working;
  $("files").disabled = connectionBusy || working;
  $("folder").disabled = connectionBusy || working;
  $("clear-files").disabled = connectionBusy || working;
}
$("destination").oninput = updateTarget;
$("clear-files").onclick = () => {
  $("files").value = "";
  $("folder").value = "";
  selectFiles([]);
};

function hostPayload() {
  return {
    name: $("host-name").value,
    host: $("host").value,
    port: Number($("port").value),
    username: $("username").value,
    password: $("password").value,
    privateKey: $("private-key").value,
    passphrase: $("key-pass").value,
    fingerprint: $("fingerprint").value.trim(),
  };
}
$("host-form").onsubmit = action(async () => {
  await api("profiles", hostPayload());
  $("host-form").reset();
  $("port").value = "22";
  await loadProfiles();
  notice(
    "Connection encrypted and saved. Choose it from the host sidebar to connect.",
  );
});
$("key-file").onchange = action(async (e) => {
  if (e.target.files[0])
    $("private-key").value = await e.target.files[0].text();
  e.target.value = "";
});
$("import-profile").onchange = action(async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  if (file.size > 1024 * 1024) throw Error("Credential file too large");
  const p = JSON.parse(await file.text());
  const map = {
    name: "host-name",
    host: "host",
    port: "port",
    username: "username",
    password: "password",
    privateKey: "private-key",
    passphrase: "key-pass",
    fingerprint: "fingerprint",
  };
  for (const [k, id] of Object.entries(map))
    $(id).value = p[k] ?? (k === "port" ? 22 : "");
  e.target.value = "";
  notice(
    "Credentials imported into the form. Review and save to encrypt them.",
  );
});
async function refresh() {
  if (!hostId) {
    tab("hosts");
    throw Error("Connect a host first");
  }
  const context = hostId,
    previous = $("container").value;
  const [cs, state] = await Promise.all([api("containers"), api("state")]);
  if (context !== hostId) return;
  containers = cs;
  saved = state.destinations;
  jobs = state.jobs;
  $("container").replaceChildren(node("option", "Select a running container"));
  $("container").firstChild.value = "";
  for (const c of cs) {
    const option = node("option", c.Names + " · " + c.State + " · " + c.Image);
    option.value = c.ID;
    option.disabled = c.State !== "running";
    $("container").append(option);
  }
  $("container").value = cs.some(
    (c) => c.ID === previous && c.State === "running",
  )
    ? previous
    : cs.find((c) => c.State === "running")?.ID || "";
  $("stat-containers").textContent =
    cs.filter((c) => c.State === "running").length + " / " + cs.length;
  renderHostContext();
  renderContainers();
  renderSidebar();
  destinationChanged();
  renderHistory();
}
function destinationChanged() {
  $("destination").value =
    saved[hostId + ":" + $("container").value] || "/var/www/html";
  updateTarget();
}
$("container").onchange = destinationChanged;
$("refresh").onclick = action(refresh);
function selectFiles(files) {
  selected = [...files];
  const bytes = selected.reduce((sum, file) => sum + file.size, 0);
  $("file-summary").textContent = selected.length
    ? selected.length +
      (selected.length === 1 ? " file · " : " files · ") +
      (bytes / 1024 / 1024).toFixed(2) +
      " MB selected"
    : "No files selected";
  $("clear-files").hidden = !selected.length;
  $("file-list").replaceChildren();
  for (const file of selected.slice(0, 100)) {
    const li = node("li");
    li.append(icon("file"), node("span", file.webkitRelativePath || file.name));
    $("file-list").append(li);
  }
  if (selected.length > 100)
    $("file-list").append(
      node("li", "… and " + (selected.length - 100) + " more files"),
    );
  updateTarget();
}
for (const id of ["files", "folder"])
  $(id).onchange = (e) => selectFiles(e.target.files);
async function confirm(title, detail) {
  $("confirm-title").textContent = title;
  $("confirm-detail").textContent = detail;
  $("ack").checked = false;
  $("confirm-dialog").returnValue = "";
  $("confirm-dialog").showModal();
  return new Promise((resolve) =>
    $("confirm-dialog").addEventListener(
      "close",
      () => resolve($("confirm-dialog").returnValue === "proceed"),
      { once: true },
    ),
  );
}
$("deploy-form").onsubmit = action(async () => {
  if (!hostId) throw Error("Connect a host first");
  if (working || connectionBusy) throw Error("Wait for the current operation");
  if (!selected.length) throw Error("Select files or a folder");
  if (selected.reduce((sum, file) => sum + file.size, 0) > 512 * 1024 * 1024)
    throw Error("Upload exceeds 512 MB total");
  if (
    selected.length > 2000 ||
    selected.some((f) => f.size > 100 * 1024 * 1024)
  )
    throw Error("Limit: 2,000 files, 100 MB per file");
  const deploymentHost = hostId;
  const container = $("container").value,
    dest = $("destination").value,
    c = containers.find((c) => c.ID === container);
  if (!c) throw Error("Select a running container");
  if (
    !(await confirm(
      "Back up & deploy",
      `${selected.length} ${selected.length === 1 ? "file" : "files"} → ${c.Names}:${dest}. A selected folder keeps its top-level folder name. Existing matching files will be overwritten. The entire current project directory is retained for rollback.`,
    ))
  )
    return;
  if (deploymentHost !== hostId)
    throw Error("Host changed. Review this deployment again.");
  const form = new FormData();
  form.append("container", container);
  form.append("dest", dest);
  form.append("confirm", "BACKUP AND DEPLOY");
  form.append(
    "paths",
    JSON.stringify(selected.map((f) => f.webkitRelativePath || f.name)),
  );
  for (const file of selected) form.append("files", file, file.name);
  working = true;
  renderSidebar();
  renderProfiles();
  updateTarget();
  notice(
    "Uploading files over SFTP. Keep this page open until staging finishes…",
  );
  try {
    const job = await api("deploy", form);
    notice(
      "Staging finished. Deployment is running on the SSH host. Refresh history to see the outcome.",
    );
    await refreshHistory();
    await refreshJob(job.id);
  } finally {
    working = false;
    renderSidebar();
    renderProfiles();
    updateTarget();
  }
});
function renderHistory() {
  $("history").replaceChildren();
  $("history").classList.toggle("empty", !jobs.length);
  if (!jobs.length) {
    emptyState(
      $("history"),
      "archive",
      "A clean release history.",
      "No deployments for this host yet. Your recovery details will appear here.",
    );
    return;
  }
  for (const job of jobs) {
    const row = node("div", undefined, "history-row"),
      info = node("div");
    const title = node("strong", job.dest);
    title.append(node("span", job.status, "badge " + job.status));
    info.append(
      title,
      node(
        "p",
        `${new Date(job.created).toLocaleString()} · ${job.files} files · ${job.container.slice(0, 12)}`,
      ),
    );
    const details = node("details"),
      summary = node("summary", "Recovery details & operation log");
    details.append(
      summary,
      node(
        "p",
        `Host backup: ${job.recovery || "/tmp/dockport-" + job.id}/backup.tar`,
      ),
      node(
        "p",
        `Recovery script: sh ${job.recovery || "/tmp/dockport-" + job.id}/rollback.sh`,
      ),
      node("p", `Transaction: ${job.id}`),
    );
    if (job.log || job.error) details.append(node("pre", job.log || job.error));
    info.append(details);
    const actions = node("div", undefined, "button-row");
    const refresh = node("button", "Check status", "secondary");
    refresh.onclick = action(() => refreshJob(job.id));
    actions.append(refresh);
    if (job.status !== "rolled-back") {
      const rollback = node("button", "Roll back", "secondary");
      rollback.onclick = action(async () => {
        if (
          !(await confirm(
            "Restore previous version",
            `Restore the directory retained before deployment ${job.id.slice(0, 8)} at ${job.dest}. Changes made after deployment will move to a retained recovery directory. Roll back newest deployments first.`,
          ))
        )
          return;
        notice("Restoring previous project directory…");
        await api(`jobs/${job.id}/rollback`, { confirm: "ROLL BACK" });
        await refreshHistory();
        notice(
          "Previous directory restored. Verify the app before ending maintenance mode.",
        );
      });
      actions.append(rollback);
    }
    row.append(info, actions);
    $("history").append(row);
  }
}
async function refreshHistory() {
  const context = hostId,
    state = await api("state");
  if (context !== hostId) return;
  jobs = state.jobs;
  saved = state.destinations;
  renderHistory();
}
async function refreshJob(id) {
  const context = hostId,
    updated = await api("jobs/" + id + "/refresh", {});
  if (context !== hostId) return;
  jobs = jobs.map((j) => (j.id === id ? updated : j));
  renderHistory();
}
$("history-refresh").onclick = action(async () => {
  await refreshHistory();
  for (const job of [...jobs].slice(0, 20)) await refreshJob(job.id);
});
async function browse() {
  if (!hostId) throw Error("Choose a host from the sidebar and connect first.");
  if (connectionBusy) throw Error("Wait for the host connection to finish.");
  const context = hostId,
    version = ++browseVersion,
    remote = $("remote-path").value;
  const list = await api("browse?path=" + encodeURIComponent(remote));
  if (context !== hostId || version !== browseVersion) return;
  remotePaths.set(context, remote);
  const table = node("table", undefined, "file-table"),
    head = node("thead"),
    header = node("tr");
  for (const name of ["NAME", "SIZE", "MODIFIED"])
    header.append(node("th", name));
  head.append(header);
  table.append(head);
  const body = node("tbody");
  for (const file of list) {
    const row = node("tr"),
      name = node("td"),
      full = remote.replace(/\/$/, "") + "/" + file.name;
    if (file.directory) {
      const button = node("button", undefined, "file-link");
      button.append(icon("folder"), node("span", file.name));
      button.onclick = action(async () => {
        $("remote-path").value = full;
        await browse();
      });
      name.append(button);
    } else if (file.symlink)
      name.append(node("span", file.name + " (symlink)"));
    else {
      const link = node("a", undefined, "file-link");
      link.append(icon("file"), node("span", file.name));
      link.href =
        "/api/download?profile=" +
        encodeURIComponent(context) +
        "&path=" +
        encodeURIComponent(full);
      link.download = file.name;
      name.append(link);
    }
    row.append(
      name,
      node("td", file.directory ? "—" : (file.size / 1024).toFixed(1) + " KB"),
      node("td", new Date(file.modified * 1000).toLocaleString()),
    );
    body.append(row);
  }
  table.append(body);
  $("browser").classList.remove("empty");
  $("browser").replaceChildren(table);
  if (!list.length)
    emptyState($("browser"), "folder", "This directory is empty.", remote);
}
$("browse-form").onsubmit = action(browse);
$("parent").onclick = action(async () => {
  $("remote-path").value =
    $("remote-path")
      .value.replace(/\/$/, "")
      .split("/")
      .slice(0, -1)
      .join("/") || "/";
  await browse();
});
window.addEventListener("beforeunload", (event) => {
  if (working) {
    event.preventDefault();
    event.returnValue = "";
  }
});
bootstrap().catch((e) => notice(e.message));
