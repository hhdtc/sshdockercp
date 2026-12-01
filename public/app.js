const $ = (id) => document.getElementById(id);
let profiles = [],
  containers = [],
  saved = {},
  jobs = [],
  selected = [];
let hostId = null,
  selectedHostId = null,
  pendingHostId = null,
  working = false,
  connectionBusy = false,
  profileBusy = false,
  isUnlocked = false;
let currentView = null;
let formHostId;
const workspaceViews = ["deploy", "files", "terminal", "hosts", "add-host"];
let browseVersion = 0;
let sftpDirectory = null;
let fileOperation = false;
let terminalSession;
let terminalGeneration = 0;
const hostErrors = new Set(),
  remotePaths = new Map();

async function api(url, body, method = "POST") {
  const options = { headers: { "X-DockPort": "1" } };
  if (hostId) options.headers["X-DockPort-Host"] = hostId;
  if (body !== undefined) {
    options.method = method;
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
      tab(currentView);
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
  if (!workspaceViews.includes(name)) name = "deploy";
  if (!selectedHostId) name = "add-host";
  if (name !== "add-host" && selectedHostId !== hostId) name = "hosts";
  currentView = name;
  for (const n of workspaceViews) {
    $("tab-" + n).hidden = n !== name;
    const button = document.querySelector('[data-tab="' + n + '"]');
    if (!button) continue;
    button.classList.toggle("selected", n === name);
    if (n === name) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  if (updateHash && location.hash !== "#" + name)
    history.replaceState(null, "", "#" + name);
  $("host-heading").hidden = name === "add-host";
  $("workspace-tabs").hidden = name === "add-host";
  $("add-host").classList.toggle("selected", name === "add-host");
  if (name === "add-host") $("add-host").setAttribute("aria-current", "page");
  else $("add-host").removeAttribute("aria-current");
  if (name === "hosts" || name === "add-host") renderHostForm();
  else if (formHostId !== undefined) {
    $("host-form").reset();
    formHostId = undefined;
  }
  renderHostContext();
  renderConnectionActions();
}
document.querySelectorAll("[data-tab]").forEach(
  (button) =>
    (button.onclick = action(async () => {
      if (working || connectionBusy || profileBusy)
        throw Error("Wait for the current operation before changing views.");
      tab(button.dataset.tab);
      if (currentView === "files" && hostId) await browse();
    })),
);
window.addEventListener("hashchange", () => {
  const view = location.hash.slice(1);
  if (
    isUnlocked &&
    !working &&
    !connectionBusy &&
    !profileBusy &&
    workspaceViews.includes(view)
  ) {
    tab(view, false);
    renderSidebar();
  }
});

function renderHostContext() {
  const profile = profiles.find(
    (p) => p.id === (pendingHostId || selectedHostId),
  );
  const connected = !!hostId && hostId === profile?.id;
  $("breadcrumb-host").textContent =
    isUnlocked && currentView === "add-host"
      ? "Add host"
      : profile?.name || "Select a host";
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
    : connected
      ? "SSH connected"
      : "Not connected";
  $("connection-dot").className =
    "dot" + (connectionBusy ? " pending" : connected ? " online" : "");
  $("workspace").setAttribute("aria-busy", String(connectionBusy));
}
function renderSidebar() {
  const list = $("host-list");
  list.replaceChildren();
  $("host-count").textContent = String(profiles.length);
  $("host-search").disabled = !isUnlocked;
  $("add-host").disabled =
    !isUnlocked || working || connectionBusy || profileBusy;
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
      selected = p.id === selectedHostId && currentView !== "add-host",
      pending = p.id === pendingHostId;
    const address = p.host.includes(":") ? "[" + p.host + "]" : p.host;
    const endpoint = address + ":" + p.port;
    const status = pending
      ? "Connecting…"
      : active
        ? "Connected"
        : hostErrors.has(p.id)
          ? "Connection failed · retry"
          : "Saved connection";
    const entry = node(
      "div",
      undefined,
      "host-entry" +
        (selected ? " selected" : "") +
        (pending ? " pending" : ""),
    );
    const button = node("button", undefined, "host-item");
    button.type = "button";
    button.disabled = working || connectionBusy || profileBusy;
    button.setAttribute(
      "aria-label",
      p.name +
        ", " +
        endpoint +
        ", " +
        (pending ? "connecting" : active ? "connected" : "connect to host"),
    );
    button.setAttribute("aria-pressed", String(selected));
    const name = node("span", p.name, "host-name");
    name.title = p.name;
    const hostAddress = node("span", endpoint, "host-address");
    hostAddress.title = endpoint;
    const state = node(
      "span",
      undefined,
      "host-state" + (active ? " online" : ""),
    );
    const dot = node(
      "span",
      undefined,
      "dot" + (pending ? " pending" : active ? " online" : ""),
    );
    dot.setAttribute("aria-hidden", "true");
    state.append(dot, node("span", status));
    button.append(name, hostAddress, state);
    button.onclick = action(async () => {
      if (!active) return connectHost(p);
      selectedHostId = p.id;
      tab("deploy");
      renderSidebar();
    });
    const settings = node("button", undefined, "host-settings");
    settings.type = "button";
    settings.disabled = button.disabled;
    settings.setAttribute("aria-label", "Edit connection for " + p.name);
    settings.title = "Edit connection for " + p.name;
    if (selected && currentView === "hosts")
      settings.setAttribute("aria-current", "page");
    settings.append(icon("settings"));
    settings.onclick = () => {
      selectedHostId = p.id;
      notice("");
      tab("hosts");
      renderSidebar();
      $("host-name").focus();
    };
    entry.append(button, settings);
    list.append(entry);
  }
}
$("host-search").oninput = renderSidebar;
$("add-host").onclick = action(async () => {
  if (location.hash !== "#add-host") history.pushState(null, "", "#add-host");
  tab("add-host");
  renderSidebar();
  $("host-name").focus();
});
function renderConnectionActions() {
  const connected = !!hostId && hostId === selectedHostId;
  $("connect-selected").hidden = connected;
  $("connect-selected").disabled = working || connectionBusy || profileBusy;
  $("delete-host").disabled = working || connectionBusy || profileBusy;
  for (const name of ["files", "deploy", "terminal"])
    document.querySelector('[data-tab="' + name + '"]').disabled = !connected;
}
async function loadProfiles() {
  profiles = await api("profiles");
  renderSidebar();
  renderHostContext();
  renderConnectionActions();
}
function resetHostWorkspace() {
  browseVersion++;
  sftpDirectory = null;
  setFileStatus("");
  updateFileActions();
  closeTerminal();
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
    selectedHostId = hostId ?? profiles[0]?.id ?? null;
    tab(
      workspaceViews.includes(location.hash.slice(1))
        ? location.hash.slice(1)
        : profiles.length
          ? "deploy"
          : "add-host",
    );
    renderSidebar();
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
  if (working || connectionBusy || profileBusy)
    throw Error("Wait for the current operation before locking.");
  await api("lock", {});
  profiles = [];
  hostId = null;
  selectedHostId = null;
  formHostId = undefined;
  isUnlocked = false;
  resetHostWorkspace();
  $("host-search").value = "";
  $("host-form").reset();
  hostErrors.clear();
  remotePaths.clear();
  notice("");
  await bootstrap();
});
async function connectHost(profile) {
  if (working || connectionBusy || profileBusy)
    throw Error("Wait for the current operation before switching hosts.");
  if (hostId) remotePaths.set(hostId, $("remote-path").value);
  connectionBusy = true;
  pendingHostId = profile.id;
  renderSidebar();
  renderConnectionActions();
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
    selectedHostId = profile.id;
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
    renderConnectionActions();
    renderHostContext();
    updateTarget();
  }
  if (success) {
    tab("deploy");
    renderSidebar();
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
  $("browse-destination").disabled =
    !hostId || container?.State !== "running" || connectionBusy || working;
  $("files").disabled = connectionBusy || working;
  $("folder").disabled = connectionBusy || working;
  $("clear-files").disabled = connectionBusy || working;
}
$("destination").oninput = updateTarget;

const directoryDialog = $("destination-dialog");
const directoryTree = $("directory-tree");
let directoryPicker;

function directoryContextIsCurrent(picker) {
  return picker.host === hostId && picker.container === $("container").value;
}

function directoryPickerIsOpen(picker) {
  return directoryDialog.open && directoryPicker === picker;
}

function createDirectoryEntry(picker, name, parent = null) {
  const path = !parent
    ? "/"
    : (parent.path === "/" ? "" : parent.path) + "/" + name;
  const item = node("li", undefined, "directory-tree-entry");
  item.setAttribute("role", "treeitem");
  item.setAttribute("aria-label", name);
  item.setAttribute("aria-selected", "false");
  item.setAttribute("aria-expanded", "false");
  item.tabIndex = -1;

  const row = node("div", undefined, "directory-row");
  const toggle = node("span", undefined, "directory-toggle");
  toggle.setAttribute("aria-hidden", "true");
  toggle.append(icon("chevron"));
  const label = node("span", name, "directory-name");
  const status = node("span", undefined, "directory-branch-status");
  row.append(toggle, icon("folder"), label, status);
  const group = node("ul");
  group.setAttribute("role", "group");
  group.hidden = true;
  item.append(row, group);

  const entry = {
    name,
    path,
    parent,
    item,
    group,
    status,
    expanded: false,
    children: [],
  };
  picker.entries.set(item, entry);
  row.onclick = (event) => {
    picker.interacted = true;
    focusDirectoryEntry(picker, entry);
    if (toggle.contains(event.target)) toggleDirectoryEntry(picker, entry);
    else void selectDirectoryEntry(picker, entry);
  };
  return entry;
}

function focusDirectoryEntry(picker, entry) {
  if (picker.focused) picker.focused.item.tabIndex = -1;
  picker.focused = entry;
  entry.item.tabIndex = 0;
  entry.item.focus({ preventScroll: true });
  entry.item.firstElementChild.scrollIntoView({
    block: "nearest",
    inline: "nearest",
  });
}

function renderDirectoryBranch(entry) {
  if (entry.result && !entry.children.length) {
    entry.expanded = false;
    entry.item.removeAttribute("aria-expanded");
  } else {
    entry.item.setAttribute("aria-expanded", String(entry.expanded));
  }
  entry.group.hidden = !entry.expanded || !entry.children.length;
  entry.status.textContent = entry.request
    ? "Loading…"
    : entry.error
      ? "Expand to retry"
      : "";
  if (entry.status.textContent) {
    entry.item.setAttribute("aria-description", entry.status.textContent);
  } else {
    entry.item.removeAttribute("aria-description");
  }
}

function setDirectoryStatus(message) {
  $("directory-status").textContent = message;
  $("directory-status").hidden = !message;
}

function renderDirectorySelection(picker) {
  const entry = picker.selected;
  $("directory-path").textContent = entry?.path ?? "Choose a folder";
  $("directory-use").disabled =
    !entry?.result ||
    !!entry.result.selectionError ||
    !directoryContextIsCurrent(picker);
  setDirectoryStatus(
    entry?.error ||
      entry?.result?.selectionError ||
      (entry?.request ? "Checking directory…" : ""),
  );
}

function loadDirectoryBranch(picker, entry) {
  if (entry.result) return;
  if (entry.request) return entry.request;
  if (!directoryContextIsCurrent(picker)) {
    entry.error = "The deployment target changed. Reopen Browse.";
    renderDirectoryBranch(entry);
    return;
  }
  entry.error = null;
  entry.request = (async () => {
    try {
      const result = await api(
        "containers/" +
          picker.container +
          "/directories?path=" +
          encodeURIComponent(entry.path),
      );
      if (!directoryPickerIsOpen(picker)) return;
      if (!directoryContextIsCurrent(picker))
        throw Error("The deployment target changed. Reopen Browse.");
      entry.result = result;
      entry.children = result.folders.map((name) =>
        createDirectoryEntry(picker, name, entry),
      );
      entry.group.replaceChildren(...entry.children.map((child) => child.item));
    } catch (error) {
      entry.error = error.message;
    } finally {
      entry.request = null;
      if (directoryPickerIsOpen(picker)) {
        renderDirectoryBranch(entry);
        if (picker.selected === entry) renderDirectorySelection(picker);
      }
    }
  })();
  renderDirectoryBranch(entry);
  return entry.request;
}

function toggleDirectoryEntry(picker, entry) {
  if (entry.result && !entry.children.length) return;
  if (entry.expanded && !entry.error) {
    entry.expanded = false;
    renderDirectoryBranch(entry);
    return;
  }
  entry.expanded = true;
  renderDirectoryBranch(entry);
  return loadDirectoryBranch(picker, entry);
}

async function selectDirectoryEntry(picker, entry) {
  picker.selected?.item.setAttribute("aria-selected", "false");
  picker.selected = entry;
  entry.item.setAttribute("aria-selected", "true");
  const loaded = loadDirectoryBranch(picker, entry);
  renderDirectorySelection(picker);
  await loaded;
}

async function revealDirectoryPath(picker, path) {
  let entry = picker.root;
  entry.expanded = true;
  await loadDirectoryBranch(picker, entry);
  for (const name of path.split("/").filter(Boolean)) {
    if (!directoryPickerIsOpen(picker) || picker.interacted) return;
    const child = entry.children.find((folder) => folder.name === name);
    if (!child) {
      setDirectoryStatus(
        entry.error ||
          "The current path was not found. Choose a folder from the tree.",
      );
      return;
    }
    entry = child;
    entry.expanded = true;
    await loadDirectoryBranch(picker, entry);
  }
  if (!directoryPickerIsOpen(picker) || picker.interacted) return;
  renderDirectoryBranch(entry);
  if (path !== "/") await selectDirectoryEntry(picker, entry);
  else if (entry.error) setDirectoryStatus(entry.error);
  if (
    directoryPickerIsOpen(picker) &&
    !picker.interacted &&
    directoryTree.contains(document.activeElement)
  )
    focusDirectoryEntry(picker, entry);
}

directoryTree.onkeydown = (event) => {
  const picker = directoryPicker;
  const entry = picker?.entries.get(event.target);
  if (
    !entry ||
    ![
      "ArrowUp",
      "ArrowDown",
      "ArrowRight",
      "ArrowLeft",
      "Home",
      "End",
      "Enter",
      " ",
    ].includes(event.key)
  )
    return;
  event.preventDefault();
  picker.interacted = true;
  if (event.key === "Enter" || event.key === " ") {
    void selectDirectoryEntry(picker, entry);
  } else if (event.key === "ArrowRight") {
    if (!entry.expanded || entry.error)
      void toggleDirectoryEntry(picker, entry);
    else if (entry.children.length)
      focusDirectoryEntry(picker, entry.children[0]);
  } else if (event.key === "ArrowLeft") {
    if (entry.expanded) {
      entry.expanded = false;
      renderDirectoryBranch(entry);
    } else if (entry.parent) focusDirectoryEntry(picker, entry.parent);
  } else {
    const visible = Array.from(
      directoryTree.querySelectorAll('[role="treeitem"]'),
    ).filter((item) => !item.closest("[hidden]"));
    const index = visible.indexOf(entry.item);
    const next = {
      ArrowUp: visible[index - 1],
      ArrowDown: visible[index + 1],
      Home: visible[0],
      End: visible.at(-1),
    }[event.key];
    if (next) focusDirectoryEntry(picker, picker.entries.get(next));
  }
};

$("browse-destination").onclick = () => {
  const container = containers.find((item) => item.ID === $("container").value);
  const host = profiles.find((profile) => profile.id === hostId);
  if (!host || container?.State !== "running") return;
  const typedPath = $("destination").value.trim();
  const picker = {
    host: host.id,
    container: container.ID,
    entries: new Map(),
    interacted: false,
  };
  picker.root = createDirectoryEntry(picker, "Container root");
  directoryPicker = picker;
  directoryTree.replaceChildren(picker.root.item);
  $("directory-context").textContent = host.name + " / " + container.Names;
  renderDirectorySelection(picker);
  directoryDialog.returnValue = "";
  directoryDialog.showModal();
  focusDirectoryEntry(picker, picker.root);
  void revealDirectoryPath(picker, typedPath.startsWith("/") ? typedPath : "/");
};

directoryDialog.addEventListener("close", () => {
  const picker = directoryPicker;
  directoryPicker = null;
  if (
    directoryDialog.returnValue === "select" &&
    picker?.selected?.result &&
    !picker.selected.result.selectionError &&
    directoryContextIsCurrent(picker)
  ) {
    $("destination").value = picker.selected.path;
    updateTarget();
  }
  $("browse-destination").focus();
});
$("clear-files").onclick = () => {
  $("files").value = "";
  $("folder").value = "";
  selectFiles([]);
};

function renderHostForm() {
  const profile =
    currentView === "hosts"
      ? profiles.find((p) => p.id === selectedHostId)
      : undefined;
  const id = profile?.id ?? null;
  if (formHostId === id) return;
  formHostId = id;
  $("host-form").reset();
  $(profile ? "edit-host-form-slot" : "add-host-form-slot").append(
    $("host-form-card"),
  );
  $("host-form-title").textContent = profile
    ? "SSH settings for " + profile.name
    : "SSH settings";
  $("save-host-label").textContent = profile ? "Save changes" : "Save host";
  $("cancel-add-host").hidden = !!profile || !selectedHostId;
  $("edit-credential-help").hidden = !profile;
  document
    .querySelectorAll(".credential-clear")
    .forEach((label) => (label.hidden = !profile));
  if (!profile) return;
  $("host-name").value = profile.name;
  $("host").value = profile.host;
  $("port").value = profile.port;
  $("username").value = profile.username;
  $("fingerprint").value = profile.fingerprint || "";
}

function hostPayload(profile) {
  const payload = {
    name: $("host-name").value,
    host: $("host").value.trim(),
    port: Number($("port").value),
    username: $("username").value.trim(),
    fingerprint: $("fingerprint").value.trim(),
  };
  if (
    profile &&
    (profile.host !== payload.host || profile.port !== payload.port) &&
    payload.fingerprint === profile.fingerprint
  )
    payload.fingerprint = "";
  for (const [key, field, clear] of [
    ["password", "password", "clear-host-password"],
    ["privateKey", "private-key", "clear-host-key"],
    ["passphrase", "key-pass", "clear-host-passphrase"],
  ]) {
    const value = $(field).value;
    if (profile && $(clear).checked) payload[key] = "";
    else if (value) payload[key] = value;
  }
  return payload;
}

async function manageProfile(operation) {
  if (working || connectionBusy || profileBusy)
    throw Error("Wait for the current operation.");
  profileBusy = true;
  renderSidebar();
  renderConnectionActions();
  try {
    await operation();
  } finally {
    profileBusy = false;
    renderSidebar();
    renderConnectionActions();
  }
}

$("host-form").onsubmit = action(() =>
  manageProfile(async () => {
    const profile = profiles.find((p) => p.id === formHostId);
    if (currentView === "hosts" && (!profile || profile.id !== selectedHostId))
      throw Error("Select a host before saving.");
    const response = profile
      ? await api(
          "profiles/" + encodeURIComponent(profile.id),
          hostPayload(profile),
          "PATCH",
        )
      : await api("profiles", hostPayload());
    const wasConnected = !!profile && hostId === profile.id;
    if (profile) {
      if (hostId !== response.connected) {
        hostId = response.connected;
        resetHostWorkspace();
      }
      hostErrors.delete(profile.id);
      if (response.id !== profile.id) remotePaths.delete(profile.id);
    } else {
      $("host-search").value = "";
    }
    selectedHostId = response.id;
    formHostId = undefined;
    $("host-form").reset();
    await loadProfiles();
    tab("hosts");
    notice(
      wasConnected && !hostId
        ? "Changes saved. Reconnect to use the updated SSH settings."
        : profile
          ? "Connection updated."
          : "Host saved. Select Connect when you’re ready.",
    );
  }),
);
$("cancel-add-host").onclick = () => {
  tab(selectedHostId === hostId ? "deploy" : "hosts");
  renderSidebar();
};
$("connect-selected").onclick = action(async () => {
  const profile = profiles.find((p) => p.id === selectedHostId);
  if (profile) await connectHost(profile);
});
$("delete-host").onclick = () =>
  void action(async () => {
    const profile = profiles.find((p) => p.id === selectedHostId);
    if (!profile) return;
    const dialog = $("delete-host-dialog");
    $("delete-host-detail").textContent =
      "Remove " +
      profile.name +
      " and its saved SSH credentials from this vault?";
    dialog.returnValue = "";
    dialog.showModal();
    await new Promise((resolve) =>
      dialog.addEventListener("close", resolve, { once: true }),
    );
    if (dialog.returnValue !== "delete") return;
    await manageProfile(async () => {
      if (selectedHostId !== profile.id)
        throw Error("The selected host changed.");
      const response = await api(
        "profiles/" + encodeURIComponent(profile.id),
        {},
        "DELETE",
      );
      if (hostId !== response.connected) {
        hostId = response.connected;
        resetHostWorkspace();
      }
      hostErrors.delete(profile.id);
      remotePaths.delete(profile.id);
      profiles = profiles.filter((p) => p.id !== profile.id);
      selectedHostId = hostId ?? profiles[0]?.id ?? null;
      await loadProfiles();
      tab(selectedHostId ? "hosts" : "add-host");
      notice("Deleted " + profile.name + ".");
      $(selectedHostId ? "connection-heading" : "host-name").focus();
    });
  })();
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
  const context = hostId;
  const [cs, state] = await Promise.all([api("containers"), api("state")]);
  if (context !== hostId) return;
  const previous = $("container").value;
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
  if ($("container").value !== previous) destinationChanged();
  else updateTarget();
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
  renderConnectionActions();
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
    renderConnectionActions();
    updateTarget();
  }
});
async function downloadDeploymentBackup(job) {
  const context = hostId;
  const url =
    "/api/jobs/" +
    encodeURIComponent(job.id) +
    "/backup?profile=" +
    encodeURIComponent(context);
  const response = await fetch(url, {
    method: "HEAD",
    headers: { "X-DockPort": "1" },
  });
  if (context !== hostId) return;
  if (response.status === 404)
    throw Error("This deployment has no downloadable backup archive.");
  if (!response.ok)
    throw Error(
      "Couldn’t reach the backup. Check the SSH connection and try again.",
    );
  const link = node("a");
  link.href = url;
  link.download = "sshdockercp-backup-" + job.id + ".tar";
  document.body.append(link);
  link.click();
  link.remove();
}

async function deleteDeploymentRecord(job, button) {
  const context = hostId;
  const dialog = $("delete-record-dialog");
  $("delete-record-detail").textContent =
    `Remove the ${new Date(job.created).toLocaleString()} record for ${job.dest} from deployment history? The backup archive and recovery files stay on the SSH host.`;
  dialog.returnValue = "";
  dialog.showModal();
  await new Promise((resolve) =>
    dialog.addEventListener("close", resolve, { once: true }),
  );
  if (dialog.returnValue !== "delete" || context !== hostId) return;
  button.disabled = true;
  try {
    await api(
      "jobs/" + encodeURIComponent(job.id),
      { confirm: "DELETE RECORD" },
      "DELETE",
    );
    if (context !== hostId) return;
    jobs = jobs.filter((entry) => entry.id !== job.id);
    renderHistory();
    $("history-refresh").focus();
    notice(
      "Deployment record deleted. Recovery files are still on the SSH host.",
    );
    await refreshHistory();
  } finally {
    button.disabled = false;
    if (button.isConnected) button.focus();
  }
}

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
    const download = node("button", "Download backup", "secondary");
    download.onclick = action(() => downloadDeploymentBackup(job));
    actions.append(download);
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
    if (job.recordDeletable) {
      const remove = node(
        "button",
        "Delete record…",
        "secondary danger-button",
      );
      remove.onclick = () =>
        void action(() => deleteDeploymentRecord(job, remove))();
      actions.append(remove);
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
async function refreshJob(id, reload = true) {
  const context = hostId;
  await api("jobs/" + id + "/refresh", {});
  if (reload && context === hostId) await refreshHistory();
}
$("history-refresh").onclick = action(async () => {
  const context = hostId;
  await refreshHistory();
  for (const job of jobs.slice(0, 20)) {
    if (context !== hostId) return;
    await refreshJob(job.id, false);
  }
  if (context === hostId) await refreshHistory();
});
function setFileStatus(message) {
  $("sftp-status").textContent = message;
  $("sftp-status").hidden = !message;
}

function updateFileActions() {
  const disabled = !hostId || !sftpDirectory || fileOperation;
  $("sftp-new-folder").disabled = disabled;
  $("sftp-upload").disabled = disabled;
}

async function changeRemoteFiles(operation) {
  if (fileOperation) throw Error("Wait for the current file operation.");
  fileOperation = true;
  updateFileActions();
  try {
    return await operation();
  } finally {
    fileOperation = false;
    updateFileActions();
  }
}

async function editRemoteFile(kind, target, name = "") {
  if (!sftpDirectory || fileOperation) return;
  const context = hostId;
  const folder = sftpDirectory;
  const dialog = $("sftp-dialog");
  const field = $("sftp-name");
  const deleting = kind === "delete";
  const creating = kind === "mkdir";
  $("sftp-dialog-title").textContent = deleting
    ? "Delete " + name + "?"
    : creating
      ? "New folder"
      : "Rename or move";
  $("sftp-dialog-detail").textContent = deleting
    ? "Permanently remove " +
      target +
      " from the SSH host. Folders must be empty."
    : creating
      ? "Create a folder in " + folder
      : "Enter a new name or an absolute destination path.";
  $("sftp-name-field").hidden = deleting;
  $("sftp-name-label").textContent = creating
    ? "Folder name"
    : "New name or path";
  field.required = !deleting;
  field.value = deleting || creating ? "" : name;
  $("sftp-confirm").textContent = deleting
    ? "Delete"
    : creating
      ? "Create folder"
      : "Save";
  $("sftp-confirm").className = deleting
    ? "secondary danger-button"
    : "primary";
  dialog.returnValue = "";
  dialog.showModal();
  if (!deleting) field.select();
  await new Promise((resolve) =>
    dialog.addEventListener("close", resolve, { once: true }),
  );
  if (
    dialog.returnValue !== "confirm" ||
    hostId !== context ||
    folder !== sftpDirectory
  )
    return;
  const newName = field.value;
  if (
    !deleting &&
    (newName === "." ||
      newName === ".." ||
      (newName.includes("/") && (creating || !newName.startsWith("/"))))
  ) {
    throw Error(
      "Enter a single name or use an absolute path when moving an item.",
    );
  }
  const newPath = newName.startsWith("/")
    ? newName
    : folder.replace(/\/$/, "") + "/" + newName;
  await changeRemoteFiles(async () => {
    await api("files/action", {
      operation: kind,
      path: creating ? newPath : target,
      destination: kind === "rename" ? newPath : undefined,
      confirm: deleting,
    });
    if (context !== hostId || folder !== sftpDirectory) return;
    await browse();
    setFileStatus(
      deleting
        ? "Deleted " + name + "."
        : creating
          ? "Folder created."
          : "Item updated.",
    );
  });
}

$("sftp-new-folder").onclick = () =>
  void action(() => editRemoteFile("mkdir"))();
$("sftp-upload").onchange = action(async (event) => {
  const files = [...event.target.files];
  event.target.value = "";
  const folder = sftpDirectory;
  const context = hostId;
  if (!files.length || !folder || !context) return;
  const form = new FormData();
  form.append("path", folder);
  form.append("names", JSON.stringify(files.map((file) => file.name)));
  for (const file of files) form.append("files", file);
  await changeRemoteFiles(async () => {
    setFileStatus("Uploading " + files.length + " file(s)…");
    try {
      const result = await api("files/upload", form);
      if (context !== hostId || folder !== sftpDirectory) return;
      await browse();
      setFileStatus(
        result.uploaded +
          " file(s) uploaded." +
          (result.error ? " Upload stopped: " + result.error : ""),
      );
    } catch (error) {
      if (context === hostId && folder === sftpDirectory)
        setFileStatus(error.message);
    }
  });
});

function closeTerminal() {
  terminalGeneration++;
  terminalSession?.dispose();
  terminalSession = undefined;
  $("terminal-screen").hidden = true;
  $("terminal-open").disabled = false;
  $("terminal-close").hidden = true;
  $("terminal-status").textContent = "No terminal session open.";
}

$("terminal-open").onclick = async () => {
  if (!hostId || selectedHostId !== hostId) return;
  closeTerminal();
  const generation = terminalGeneration;
  const context = hostId;
  $("terminal-open").disabled = true;
  $("terminal-close").hidden = false;
  $("terminal-status").textContent = "Opening SSH session…";
  try {
    const { openTerminal } = await import("/terminal-ui.js");
    if (generation !== terminalGeneration || context !== hostId) return;
    $("terminal-screen").hidden = false;
    terminalSession = openTerminal(
      context,
      $("terminal-screen"),
      (message, connected) => {
        if (generation !== terminalGeneration) return;
        $("terminal-status").textContent = message;
        $("terminal-open").disabled = connected;
        $("terminal-close").hidden = !connected;
      },
    );
  } catch (error) {
    if (generation !== terminalGeneration) return;
    closeTerminal();
    $("terminal-status").textContent =
      "Couldn’t open the terminal: " + error.message;
  }
};
$("terminal-close").onclick = () => {
  closeTerminal();
  $("terminal-open").focus();
};

async function browse() {
  if (!hostId) throw Error("Choose a host from the sidebar and connect first.");
  if (connectionBusy) throw Error("Wait for the host connection to finish.");
  const context = hostId,
    version = ++browseVersion,
    remote = $("remote-path").value;
  const list = await api("browse?path=" + encodeURIComponent(remote));
  if (context !== hostId || version !== browseVersion) return;
  remotePaths.set(context, remote);
  sftpDirectory = remote;
  setFileStatus("");
  updateFileActions();
  const table = node("table", undefined, "file-table"),
    head = node("thead"),
    header = node("tr");
  for (const name of ["NAME", "SIZE", "MODIFIED", "ACTIONS"])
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
    else if (file.regular) {
      const link = node("a", undefined, "file-link");
      link.append(icon("file"), node("span", file.name));
      link.href =
        "/api/download?profile=" +
        encodeURIComponent(context) +
        "&path=" +
        encodeURIComponent(full);
      link.download = file.name;
      name.append(link);
    } else name.append(node("span", file.name));
    const actions = node("td");
    const controls = node("div", undefined, "sftp-row-actions");
    for (const [label, kind] of [
      ["Rename", "rename"],
      ["Delete", "delete"],
    ]) {
      const button = node(
        "button",
        label,
        "subtle" + (kind === "delete" ? " danger-button" : ""),
      );
      button.type = "button";
      button.setAttribute("aria-label", label + " " + file.name);
      button.onclick = () =>
        void action(() => editRemoteFile(kind, full, file.name))();
      controls.append(button);
    }
    actions.append(controls);
    row.append(
      name,
      node("td", file.directory ? "—" : (file.size / 1024).toFixed(1) + " KB"),
      node("td", new Date(file.modified * 1000).toLocaleString()),
      actions,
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
  if (working || fileOperation) {
    event.preventDefault();
    event.returnValue = "";
  }
});
bootstrap().catch((e) => notice(e.message));
