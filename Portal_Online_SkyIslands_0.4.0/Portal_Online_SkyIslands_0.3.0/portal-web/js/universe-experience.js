const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
let state = { games: [], recentIds: [], favorites: [], username: "", isAdmin: false, currentGameId: "", currentGameTitle: "", vehicle: null };
let live = new Map();
let liveReady = false;
let liveFailed = false;
let liveLoading = false;
let gate;
let transition;
let refreshTimer;
let eventsTimer;
let events = [];
let eventsLoading = false;
let eventsLoaded = false;
let eventsError = '';
let eventActions = new Set();
let started = false;
let passport = null;
let passportLoading = false;
let passportLoaded = false;
let passportError = "";
let passportAccount = "";
let passportRefreshAgain = false;

function api() { return window.PortalExperienceBridge || null; }
function clean(value, fallback) { return typeof value === "string" && value.trim() ? value.trim() : fallback; }
function games() { return (state.games || []).filter((g) => g && g.id && g.title && (!g.adminOnly || state.isAdmin)); }
function make(tag, cls, value) { const el = document.createElement(tag); if (cls) el.className = cls; if (value !== undefined) el.textContent = value; return el; }
function activity(id) {
  const item = live.get(id);
  if (!liveReady) return "Checking public servers…";
  if (liveFailed) return "Activity unavailable";
  if (!item) return "No public servers yet";
  return item.servers ? item.servers + " public server" + (item.servers === 1 ? "" : "s") + " · " + item.players + " player" + (item.players === 1 ? "" : "s") : "No public servers yet";
}
function notice(message) {
  const el = $("#universeNotice");
  if (!el) return;
  el.textContent = message;
  el.classList.add("visible");
  clearTimeout(el._timer);
  el._timer = setTimeout(() => el.classList.remove("visible"), 3000);
}
function enter(id, method = "teleport") {
  const world = games().find((g) => g.id === id);
  if (!world) { notice("That destination is no longer available. Refresh Portal and try again."); sync(); return; }
  if (id === state.currentGameId) { closeGate(); notice("You are already in this world."); return; }
  closeGate();
  if (transition) {
    $("#universeTravelTitle", transition).textContent = method === "lightspeed" ? "LIGHTSPEED TO " + clean(world.title, "new world").toUpperCase() : (world.mode === "planet" ? "Teleporting to " : "Entering ") + clean(world.title, "new world");
    transition.hidden = false;
    transition.classList.remove("is-leaving");
    void transition.offsetWidth;
    transition.classList.add("is-entering");
  }
  setTimeout(() => {
    try {
      const result = world.mode === "planet"
        ? api()?.travelToPlanet?.(world.planetId, method)
        : api()?.launchWorld?.(id);
      Promise.resolve(result).catch((error) => notice(error?.message || "Portal could not complete that journey.")).finally(hideTransition);
    } catch { hideTransition(); notice("Portal could not complete that journey."); }
  }, 210);
}
function hideTransition() {
  if (!transition) return;
  transition.classList.remove("is-entering");
  transition.classList.add("is-leaving");
  setTimeout(() => { if (transition) transition.hidden = true; transition?.classList.remove("is-leaving"); }, 360);
}
function tile(world, compact) {
  const card = make("article", compact ? "universe-world-tile universe-world-tile-compact" : "universe-world-tile");
  const art = make("div", "universe-world-art");
  art.style.setProperty("--world-accent", clean(world.accent, "linear-gradient(135deg,#4559a8,#805ce8)"));
  art.append(make("span", "universe-world-symbol", clean(world.symbol, "◈")), make("span", "universe-world-tag", clean(world.category, "WORLD").toUpperCase()));
  const body = make("div", "universe-world-body");
  const isPlanet = world.mode === "planet";
  const alreadyThere = world.id === state.currentGameId;
  body.append(make("h3", "", clean(world.title, "Untitled world")), make("p", "", clean(world.description, "A world in the Portal universe.")), make("span", "universe-world-activity", activity(world.id)));
  const button = make("button", "universe-world-enter", alreadyThere ? "CURRENT WORLD" : isPlanet ? "TELEPORT · " + Number(world.travelCostBytes || 0) + " B" : "ENTER WORLD");
  button.type = "button";
  button.disabled = alreadyThere;
  button.addEventListener("click", () => enter(world.id, "teleport"));
  body.append(button);
  if (isPlanet) {
    const warp = make("button", "universe-world-warp", state.vehicle?.lightSpeed ? "LIGHTSPEED · FREE" : "LIGHTSPEED · PULSE COURIER REQUIRED");
    warp.type = "button";
    warp.disabled = alreadyThere || !state.vehicle?.lightSpeed;
    warp.addEventListener("click", () => enter(world.id, "lightspeed"));
    body.append(warp, make("span", "universe-planet-cost", "Teleport fare · " + Number(world.travelCostBytes || 0) + " Bytes"));
  }
  card.append(art, body); return card;
}
function renderFeatured(world) {
  const slot = $("#universeFeatureSlot");
  if (!slot) return;
  slot.replaceChildren();
  if (!world) { slot.append(make("p", "universe-empty-copy", "Published experiences will appear here after approval.")); return; }
  const feature = make("article", "universe-featured-world");
  const art = make("div", "universe-featured-art");
  art.style.setProperty("--world-accent", clean(world.accent, "linear-gradient(135deg,#4559a8,#805ce8)"));
  art.append(make("span", "universe-featured-halo"), make("span", "universe-featured-symbol", clean(world.symbol, "◈")), make("span", "universe-featured-badge", "FEATURED DESTINATION"));
  const body = make("div", "universe-featured-details");
  body.append(make("span", "universe-world-category", clean(world.category, "WORLD").toUpperCase()), make("h3", "", world.title), make("p", "", clean(world.description, "Explore a Portal destination.")), make("span", "universe-world-activity", activity(world.id)));
  const button = make("button", "universe-featured-enter", world.id === state.currentGameId ? "YOU ARE HERE" : "ENTER THIS WORLD");
  button.type = "button"; button.disabled = world.id === state.currentGameId; button.addEventListener("click", () => enter(world.id));
  body.append(button); feature.append(art, body); slot.append(feature);
}

function renderPassport() {
  const slot = $("#universePassportSlot");
  if (!slot) return;
  slot.replaceChildren();
  const header = make("div", "universe-passport-heading");
  header.append(make("span", "universe-section-kicker", "PORTAL PASSPORT"));
  const refresh = make("button", "universe-passport-refresh", "↻");
  refresh.type = "button";
  refresh.title = "Refresh your Portal Passport";
  refresh.setAttribute("aria-label", "Refresh your Portal Passport");
  refresh.addEventListener("click", () => void refreshPassport(true));
  header.append(refresh);
  slot.append(header);

  if (!state.username) {
    const empty = make("div", "universe-passport-empty");
    empty.append(make("strong", "", "Your journey starts here"), make("p", "", "Sign in to save your level, world visits and achievements across devices."));
    slot.append(empty);
    return;
  }
  if (passportLoading) {
    slot.append(make("p", "universe-passport-status", "Syncing your universe identity…"));
    return;
  }
  if (passportError) {
    const error = make("div", "universe-passport-empty");
    error.append(make("strong", "", "Passport unavailable"), make("p", "", passportError));
    slot.append(error);
    return;
  }
  if (!passport) {
    slot.append(make("p", "universe-passport-status", passportLoaded ? "Your Passport is ready for its first journey." : "Loading your universe identity…"));
    return;
  }

  const levelRow = make("div", "universe-passport-level-row");
  const levelOrb = make("div", "universe-passport-level-orb", String(passport.level || 1));
  const levelCopy = make("div", "universe-passport-level-copy");
  levelCopy.append(make("strong", "", clean(passport.title, "New Arrival")), make("span", "", "LEVEL " + String(passport.level || 1)));
  levelRow.append(levelOrb, levelCopy);
  const xpLine = make("div", "universe-passport-xp-line");
  xpLine.append(make("span", "", (Number(passport.xp) || 0).toLocaleString() + " XP"), make("span", "", (Number(passport.xpToNextLevel) || 250) + " XP TO NEXT LEVEL"));
  const track = make("div", "universe-passport-progress");
  const fill = make("span", "");
  fill.style.width = Math.max(0, Math.min(100, (Number(passport.xpIntoLevel) || 0) / 250 * 100)) + "%";
  track.append(fill);
  const metrics = make("div", "universe-passport-metrics");
  metrics.append(
    make("div", "", ""),
    make("div", "", "")
  );
  metrics.children[0].append(make("strong", "", String(passport.uniqueWorlds || 0)), make("span", "", "WORLDS"));
  metrics.children[1].append(make("strong", "", String(passport.totalVisits || 0)), make("span", "", "VISITS"));
  const badges = make("div", "universe-passport-badges");
  (passport.badges || []).forEach((badge) => {
    const item = make("div", "universe-passport-badge" + (badge.unlocked ? " unlocked" : ""));
    const icon = make("span", "universe-passport-badge-icon",
      ({ "first-gate": "◈", "atlas-explorer": "✧", "nexus-regular": "◎", "world-hopper": "↗" })[badge.id] || "◇");
    const copy = make("span", "universe-passport-badge-copy");
    copy.append(make("strong", "", badge.name), make("small", "", badge.unlocked ? "UNLOCKED" : String(badge.progress || 0) + " / " + String(badge.goal || 1)));
    item.append(icon, copy);
    item.title = badge.description || badge.name;
    badges.append(item);
  });
  const visited = make("div", "universe-passport-worlds");
  visited.append(make("span", "universe-passport-subhead", "RECENTLY EXPLORED"));
  const recentWorlds = (passport.worlds || []).slice(0, 3);
  if (!recentWorlds.length) visited.append(make("p", "universe-passport-status", "Enter a public Portal world to add it to your Passport."));
  recentWorlds.forEach((entry) => {
    const world = games().find((game) => game.id === entry.gameId);
    const line = make("div", "universe-passport-world");
    line.append(make("span", "", clean(world?.title, entry.gameId)), make("small", "", String(entry.visitCount || 1) + " VISIT" + (Number(entry.visitCount) === 1 ? "" : "S")));
    visited.append(line);
  });
  slot.append(levelRow, xpLine, track, metrics, badges, visited);
}
async function refreshPassport(force = false) {
  if (passportLoading) { if (force) passportRefreshAgain = true; return; }
  if (!force && passportLoaded) return;
  if (!state.username) {
    passport = null; passportLoaded = true; passportError = "";
    renderPassport();
    return;
  }
  const bridge = api();
  if (typeof bridge?.loadPassport !== "function") return;
  passportLoading = true; passportError = "";
  renderPassport();
  try {
    passport = await bridge.loadPassport();
    passportLoaded = true;
  } catch (error) {
    passportError = error?.message || "Could not sync your Portal Passport.";
    passportLoaded = true;
  } finally {
    passportLoading = false;
    renderPassport();
    if (passportRefreshAgain) { passportRefreshAgain = false; void refreshPassport(true); }
  }
}
async function recordPassportVisit(gameId) {
  if (!state.username || !gameId || !games().some((world) => world.id === gameId)) return;
  const bridge = api();
  if (typeof bridge?.recordWorldVisit !== "function") return;
  try {
    const result = await bridge.recordWorldVisit(gameId);
    if (!result?.recorded) return;
    await refreshPassport(true);
    if (Number(result.xpAwarded) > 0) notice("Portal Passport updated · +" + result.xpAwarded + " XP");
  } catch (error) {
    console.warn("Portal Passport visit could not be saved:", error);
  }
}


function eventDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Time to be confirmed' : date.toLocaleString(undefined, {
    weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
  });
}
function eventStatus(event) {
  const start = new Date(event.startsAt).getTime();
  const end = new Date(event.endsAt).getTime();
  const now = Date.now();
  if (event.status === 'cancelled') return 'CANCELLED';
  if (Number.isFinite(start) && Number.isFinite(end) && now >= start && now < end) return 'LIVE NOW';
  if (Number.isFinite(end) && now >= end) return 'ENDED';
  return 'UPCOMING';
}
async function refreshEvents(force = false) {
  if (eventsLoading || (!force && eventsLoaded)) return;
  const host = $('#universeEventsList');
  if (!host) return;
  eventsLoading = true;
  eventsError = '';
  try {
    const response = await fetch('/api/events', { cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Portal events are unavailable.');
    events = Array.isArray(data.events) ? data.events : [];
    eventsLoaded = true;
  } catch (error) {
    eventsError = error?.message || 'Portal events could not be loaded.';
    events = [];
  } finally {
    eventsLoading = false;
    renderEvents();
  }
}
function renderEvents() {
  const host = $('#universeEventsList');
  const count = $('#universeEventsCount');
  if (!host) return;
  host.replaceChildren();
  if (count) count.textContent = events.length + ' EVENTS';
  if (eventsLoading && !eventsLoaded) {
    host.append(make('p', 'universe-events-empty', 'Connecting to the Portal events calendar…'));
    return;
  }
  if (eventsError) {
    host.append(make('p', 'universe-events-empty', eventsError));
    const retry = make('button', 'universe-secondary-action universe-events-retry', 'TRY AGAIN');
    retry.type = 'button';
    retry.addEventListener('click', () => void refreshEvents(true));
    host.append(retry);
    return;
  }
  if (!events.length) {
    host.append(make('p', 'universe-events-empty', 'No live events are scheduled yet. Check back for Portal meetups, game launches and community events.'));
    return;
  }
  for (const event of events) {
    const card = make('article', 'universe-event-card');
    const top = make('div', 'universe-event-top');
    const status = eventStatus(event);
    const statusBadge = make('span', 'universe-event-status ' + (status === 'LIVE NOW' ? 'live' : status === 'ENDED' ? 'ended' : 'upcoming'), status);
    const type = make('span', 'universe-event-type', clean(games().find((game) => game.id === event.gameId)?.title, 'PORTAL WORLD'));
    top.append(statusBadge, type);
    const title = make('h3', '', clean(event.title, 'Portal event'));
    const description = make('p', 'universe-event-description', clean(event.description, 'Join the Portal community for this event.'));
    const time = make('div', 'universe-event-time');
    time.append(make('span', '', 'STARTS'), make('strong', '', eventDate(event.startsAt)));
    const meta = make('div', 'universe-event-meta');
    meta.append(
      make('span', '', 'HOST · ' + clean(event.host, 'Portal Team')),
      make('span', '', String(event.attendeeCount || 0) + ' / ' + String(event.capacity || 0) + ' ATTENDEES')
    );
    const actions = make('div', 'universe-event-actions');
    const action = make('button', 'universe-event-action', '');
    action.type = 'button';
    const full = Number(event.attendeeCount || 0) >= Number(event.capacity || 0);
    const isBusy = eventActions.has(event.id);
    const canRsvp = ['UPCOMING', 'LIVE NOW'].includes(status);
    if (event.isAttending) {
      action.textContent = status === 'LIVE NOW' ? 'YOU ARE GOING' : 'CANCEL RSVP';
      action.disabled = isBusy || status === 'ENDED' || status === 'CANCELLED';
      action.classList.add(status === 'LIVE NOW' ? 'is-confirmed' : 'is-secondary');
      if (status !== 'LIVE NOW') action.addEventListener('click', () => void updateEventRsvp(event, true));
    } else {
      action.textContent = !state.username ? 'SIGN IN TO RSVP' : full ? 'EVENT FULL' : 'RSVP';
      action.disabled = isBusy || !canRsvp || full;
      action.addEventListener('click', () => {
        if (!state.username) { document.querySelector('#accountButton')?.click(); return; }
        void updateEventRsvp(event, false);
      });
    }
    actions.append(action);
    if (status === 'LIVE NOW' || status === 'UPCOMING') {
      const travel = make('button', 'universe-event-travel', status === 'LIVE NOW' ? 'ENTER WORLD ↗' : 'VIEW WORLD ↗');
      travel.type = 'button';
      travel.addEventListener('click', () => enter(event.gameId));
      actions.append(travel);
    }
    card.append(top, title, description, time, meta, actions);
    host.append(card);
  }
}
async function updateEventRsvp(event, cancel) {
  const bridge = api();
  if (!state.username) { document.querySelector('#accountButton')?.click(); return; }
  if (eventActions.has(event.id)) return;
  eventActions.add(event.id);
  renderEvents();
  try {
    if (cancel) await bridge?.cancelEventRsvp?.(event.id);
    else await bridge?.rsvpEvent?.(event.id);
    notice(cancel ? 'Your Portal event RSVP was cancelled.' : 'You are on the event list. See you there!');
    eventsLoaded = false;
    await refreshEvents(true);
  } catch (error) {
    notice(error?.message || 'Portal could not update your event RSVP.');
  } finally {
    eventActions.delete(event.id);
    renderEvents();
  }
}

function render() {
  const available = games();
  const greeting = $("#universeGreeting");
  if (greeting) greeting.textContent = state.username ? "WELCOME BACK, " + state.username.toUpperCase() : "WELCOME TO PORTAL";
  const identity = $("#universeIdentity");
  if (identity) identity.textContent = state.username ? "Signed in as " + state.username : "Sign in to save your identity across devices";
  const identityButton = $("#universeIdentityButton");
  if (identityButton) identityButton.textContent = state.username ? "VIEW ACCOUNT" : "SIGN IN";
  const preferred = ["portal-plaza", "portal-first-world", "portal-tag", "sky-islands-survival"];
  const featured = preferred.map((id) => available.find((g) => g.id === id)).find(Boolean) || available[0];
  renderFeatured(featured);
  renderPassport();
  renderEvents();
  const recent = $("#universeRecentList");
  if (recent) {
    recent.replaceChildren();
    const byId = new Map(available.map((g) => [g.id, g]));
    const items = (state.recentIds || []).map((id) => byId.get(id)).filter(Boolean).slice(0, 3);
    if (!items.length) {
      const empty = make("div", "universe-recent-empty");
      empty.append(make("span", "universe-empty-icon", "◈"), make("div", "", ""));
      const text = empty.lastElementChild;
      text.append(make("strong", "", "Your journey starts here"), make("p", "", "Enter a world and Portal will keep it here for your next visit."));
      recent.append(empty);
    } else items.forEach((g) => recent.append(tile(g, true)));
  }
  const grid = $("#universeWorldGrid");
  if (grid) {
    grid.replaceChildren();
    if (!available.length) grid.append(make("p", "universe-empty-copy", "Destinations will appear after experiences are approved."));
    else available.forEach((g) => grid.append(tile(g, false)));
  }
  const count = $("#universeAtlasCount");
  if (count) count.textContent = available.length + " DESTINATION" + (available.length === 1 ? "" : "S");
  $("#universeWorldCount") && ($("#universeWorldCount").textContent = String(available.length).padStart(2, "0"));
  $("#universeSavedCount") && ($("#universeSavedCount").textContent = String((state.favorites || []).length).padStart(2, "0"));
  const availableIds = new Set(available.map((game) => game.id));
  const data = [...live.entries()].filter(([id]) => availableIds.has(id)).map(([, value]) => value);
  $("#universeServerCount") && ($("#universeServerCount").textContent = liveReady && !liveFailed ? String(data.reduce((n, v) => n + v.servers, 0)).padStart(2, "0") : "—");
  $("#universePlayerCount") && ($("#universePlayerCount").textContent = liveReady && !liveFailed ? String(data.reduce((n, v) => n + v.players, 0)).padStart(2, "0") : "—");
  const network = $("#universeNetworkStatus");
  if (network) { network.textContent = liveReady ? "PUBLIC SERVER DATA UPDATED" : "CONNECTING TO NETWORK"; network.classList.toggle("is-online", liveReady); }
  const title = clean($("#sectionTitle")?.textContent, "").toLowerCase();
  const hub = $("#portalUniverseHub");
  if (hub) hub.hidden = title.includes("library");
  renderGate();
}
function sync() {
  const bridge = api();
  if (!bridge?.getSnapshot) return;
  try {
    const next = bridge.getSnapshot();
    const previousUsername = state.username;
    state = {
      games: Array.isArray(next.games) ? next.games : [],
      recentIds: Array.isArray(next.recentIds) ? next.recentIds : [],
      favorites: Array.isArray(next.favorites) ? next.favorites : [],
      username: clean(next.username, ""),
      isAdmin: Boolean(next.isAdmin),
      currentGameId: clean(next.currentGameId, ""),
      currentGameTitle: clean(next.currentGameTitle, ""),
      vehicle: next.vehicle && typeof next.vehicle.id === "string" ? { id: next.vehicle.id, lightSpeed: Boolean(next.vehicle.lightSpeed) } : null
    };
    if (state.username !== previousUsername || state.username !== passportAccount) {
      passportAccount = state.username;
      passport = null;
      passportLoaded = false;
      passportError = "";
      if (state.username) void refreshPassport(true);
    }
    render();
  } catch (error) { console.warn("Portal Universe sync failed:", error); }
}
async function refreshLive(force = false) {
  if (liveLoading || (!force && liveReady)) return;
  liveLoading = true;
  try {
    const response = await fetch("/api/servers", { cache: "no-store" });
    if (!response.ok) throw new Error("Public server activity is unavailable.");
    const data = await response.json();
    const next = new Map();
    for (const server of Array.isArray(data.servers) ? data.servers : []) {
      if (!server || typeof server.gameId !== "string" || !server.gameId) continue;
      const item = next.get(server.gameId) || { servers: 0, players: 0 };
      item.servers += 1;
      item.players += Math.max(0, Number.isFinite(Number(server.playerCount)) ? Number(server.playerCount) : 0);
      next.set(server.gameId, item);
    }
    live = next;
    liveFailed = false;
  } catch {
    live = new Map();
    liveFailed = true;
  } finally {
    liveReady = true;
    liveLoading = false;
    render();
  }
}
function buildHub() {
  const browse = $("#browseView");
  if (!browse || $("#portalUniverseHub")) return;
  const hub = document.createElement("section");
  hub.id = "portalUniverseHub";
  hub.className = "universe-hub";
  hub.innerHTML = '<div class="universe-arrival"><div class="universe-arrival-copy"><p class="universe-kicker"><span class="universe-kicker-dot"></span> PORTAL WORLD NETWORK</p><p class="universe-greeting" id="universeGreeting">WELCOME TO PORTAL</p><h1>Your world.<br><span>Beyond worlds.</span></h1><p class="universe-intro">One identity, many destinations. Explore player-made worlds, meet people along the way and build somewhere of your own.</p><div class="universe-arrival-actions"><button type="button" class="universe-primary-action" id="universeEnterPlazaButton">ENTER PORTAL NEXUS ↗</button><button type="button" class="universe-secondary-action" id="universeExploreButton">EXPLORE THE ATLAS</button><label class="universe-secondary-action universe-upload-action" for="sceneUploadBottom">OPEN WORLD FILE</label></div><div class="universe-network-line"><span class="universe-live-pulse"></span><span id="universeNetworkStatus">CONNECTING TO NETWORK</span><span class="universe-network-divider"></span><span>YOUR UNIVERSE STARTS HERE</span></div></div><div class="universe-arrival-art" aria-hidden="true"><div class="universe-starfield"></div><div class="universe-orbit universe-orbit-one"></div><div class="universe-orbit universe-orbit-two"></div><div class="universe-orbit universe-orbit-three"></div><div class="universe-gate-visual"><span class="universe-gate-halo"></span><span class="universe-gate-ring"></span><span class="universe-gate-inner"><img src="./icons/portal.svg" alt=""></span></div><span class="universe-star star-one"></span><span class="universe-star star-two"></span><span class="universe-star star-three"></span><span class="universe-coordinate coordinate-one">N 04.27 / WORLD 01</span><span class="universe-coordinate coordinate-two">GATE LINK / STABLE</span><span class="universe-orbit-label orbit-label-one">EXPLORE</span><span class="universe-orbit-label orbit-label-two">CREATE</span></div></div><div class="universe-stat-strip"><div><span>AVAILABLE WORLDS</span><strong id="universeWorldCount">—</strong></div><div><span>AVAILABLE PUBLIC SERVERS</span><strong id="universeServerCount">—</strong></div><div><span>PLAYERS IN AVAILABLE SERVERS</span><strong id="universePlayerCount">—</strong></div><div><span>SAVED DESTINATIONS</span><strong id="universeSavedCount">—</strong></div></div><div class="universe-personal-grid"><section class="universe-feature-panel"><div class="universe-section-topline"><div><p class="universe-section-kicker">A GOOD PLACE TO START</p><h2>Featured destination</h2></div><span class="universe-section-mark">01 / GATE</span></div><div id="universeFeatureSlot"></div></section><aside class="universe-companion-panel"><div class="universe-section-topline"><div><p class="universe-section-kicker">YOUR PORTAL ID</p><h2>Your identity</h2></div><span class="universe-identity-mark">◉</span></div><div class="universe-identity-orb">P</div><strong class="universe-identity-name" id="universeIdentity">Sign in to save your identity across devices</strong><p>Keep your avatar and experiences connected as Portal grows.</p><button type="button" class="universe-outline-action" id="universeIdentityButton">SIGN IN</button><div class="universe-shortcut-row"><button type="button" data-universe-view="avatar"><span>◉</span> Avatar</button><button type="button" data-universe-view="friends"><span>♧</span> Friends</button><button type="button" data-universe-view="creator"><span>✦</span> Create</button></div><div class="universe-passport-slot" id="universePassportSlot"></div></aside></div><section class="universe-events-panel" id="universeEventsPanel"><div class="universe-section-topline"><div><p class="universe-section-kicker">HAPPENING IN PORTAL</p><h2>Live events & meetups</h2><p class="universe-section-description">Find community sessions, experience launches and meet players across the Portal universe.</p></div><span class="universe-section-mark" id="universeEventsCount">EVENTS</span></div><div class="universe-events-list" id="universeEventsList"><p class="universe-events-empty">Connecting to the Portal events calendar…</p></div></section><section class="universe-recent-panel"><div class="universe-section-topline"><div><p class="universe-section-kicker">PICK UP WHERE YOU LEFT OFF</p><h2>Continue your journey</h2></div><button type="button" class="universe-text-action" id="universeLibraryButton">OPEN LIBRARY ↗</button></div><div id="universeRecentList" class="universe-recent-list"></div></section><section class="universe-atlas-panel" id="universeAtlas"><div class="universe-section-topline"><div><p class="universe-section-kicker">FIND SOMEWHERE NEW</p><h2>World atlas</h2><p class="universe-section-description">Every destination has its own style, rules and community. Choose a gate and step inside.</p></div><span class="universe-section-mark" id="universeAtlasCount">WORLD INDEX</span></div><div class="universe-world-grid" id="universeWorldGrid"></div></section><div class="universe-notice" id="universeNotice" role="status" aria-live="polite"></div>';
  browse.insertBefore(hub, browse.querySelector(".hero") || browse.firstChild);
  document.body.classList.add("portal-universe-ready");
  $("#universeExploreButton", hub).addEventListener("click", () => $("#universeAtlas")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  $("#universeEnterPlazaButton", hub).addEventListener("click", () => enter("portal-plaza"));
  $("#universeLibraryButton", hub).addEventListener("click", () => api()?.navigate?.("library"));
  $("#universeIdentityButton", hub).addEventListener("click", () => $("#accountButton")?.click());
  $$("[data-universe-view]", hub).forEach((b) => b.addEventListener("click", () => api()?.navigate?.(b.dataset.universeView)));
}
function createGate() {
  gate = document.createElement("div");
  gate.id = "portalWorldGate";
  gate.className = "universe-gate-modal";
  gate.hidden = true;
  gate.innerHTML = '<button class="universe-gate-backdrop" type="button" data-gate-close aria-label="Close world gate"></button><section class="universe-gate-dialog" role="dialog" aria-modal="true" aria-labelledby="universeGateTitle"><header class="universe-gate-header"><div><p class="universe-section-kicker">OASIS PLANETARY TRANSIT</p><h2 id="universeGateTitle">Choose a planet</h2><p>Teleportation costs Bytes. Board a Pulse Courier to cross the system at lightspeed without a teleport fare.</p></div><button type="button" class="universe-gate-close" data-gate-close aria-label="Close">×</button></header><div class="universe-gate-current" id="universeGateCurrent">CURRENT LOCATION · Portal</div><div class="universe-gate-world-grid" id="universeGateWorldGrid"></div><footer class="universe-gate-footer"><span>PLANETARY GATES · BYTE-CHARGED TELEPORTS</span><span>LIGHTSPEED · PULSE COURIER ONLY</span></footer></section>';
  document.body.append(gate);
  gate.addEventListener("click", (event) => { if (event.target.closest("[data-gate-close]")) closeGate(); });
}
function renderGate() {
  if (!gate) return;
  const grid = $("#universeGateWorldGrid", gate);
  $("#universeGateCurrent", gate).textContent = "CURRENT LOCATION · " + (state.currentGameTitle || "Portal");
  grid.replaceChildren();
  games().forEach((g) => grid.append(tile(g, true)));
  if (!games().length) grid.append(make("p", "universe-empty-copy", "No destinations are available right now."));
}
function openGate() { sync(); if (!games().length) return; renderGate(); gate.hidden = false; document.body.classList.add("universe-gate-open"); $(".universe-gate-close", gate)?.focus({ preventScroll: true }); }
function closeGate() { if (!gate) return; gate.hidden = true; document.body.classList.remove("universe-gate-open"); $("#worldGateButton")?.focus({ preventScroll: true }); }
function start() {
  if (started) return; started = true;
  buildHub(); createGate();
  transition = document.createElement("div");
  transition.className = "universe-travel-transition";
  transition.hidden = true;
  transition.innerHTML = '<div class="universe-transition-portal"><span></span><span></span><span></span></div><p class="universe-transition-kicker">PORTAL TRANSIT</p><strong id="universeTravelTitle">Entering a new world</strong><span class="universe-transition-caption">Establishing destination link…</span>';
  document.body.append(transition);
  $("#worldGateButton")?.addEventListener("click", openGate);
  window.addEventListener("keydown", (event) => {
    if (event.code === "Escape" && gate && !gate.hidden) { event.preventDefault(); closeGate(); return; }
    if (event.code === "KeyE" && !event.repeat && !$("#playerView")?.hidden) {
      const snapshot = api()?.getSnapshot?.();
      if (snapshot?.currentGameId === "portal-plaza" && Array.isArray(snapshot.playerPosition)) {
        const [px, , pz] = snapshot.playerPosition;
        const nearbyGate = [[0, -49], [-48, -6], [48, -6]]
          .some(([gx, gz]) => Math.hypot(px - gx, pz - gz) <= 8);
        if (nearbyGate) { event.preventDefault(); openGate(); return; }
      }
    }
    if (event.code === "KeyG" && !$("#playerView")?.hidden && !event.repeat && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName) && $("#gameChatOverlay")?.hidden && $("#gameMenuOverlay")?.hidden) {
      event.preventDefault(); gate.hidden ? openGate() : closeGate();
    }
  });
  window.addEventListener("portal:catalog-updated", () => { sync(); void refreshLive(); });
  window.addEventListener("portal:library-updated", sync);
  window.addEventListener("portal:account-updated", sync);
  window.addEventListener("portal:game-entered", sync);
  window.addEventListener("portal:world-session-ready", () => { sync(); if (state.currentGameId) void recordPassportVisit(state.currentGameId); });
  window.addEventListener("portal:game-left", sync);
  window.addEventListener("portal:events-updated", () => { eventsLoaded = false; void refreshEvents(true); });
  window.addEventListener("portal:bridge-ready", sync);
  const title = $("#sectionTitle");
  if (title && typeof MutationObserver !== "undefined") new MutationObserver(sync).observe(title, { childList: true, characterData: true, subtree: true });
  const button = $("#worldGateButton");
  if (button) { button.title = "Open the Portal planetary atlas · G"; button.setAttribute("aria-label", "Open the Portal planetary atlas"); }
  sync(); void refreshLive(); void refreshEvents(true);
  refreshTimer = setInterval(() => { void refreshLive(true); }, 45000);
  eventsTimer = setInterval(() => { eventsLoaded = false; void refreshEvents(true); }, 60000);
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true }); else start();
window.addEventListener("pagehide", () => { if (refreshTimer) clearInterval(refreshTimer); if (eventsTimer) clearInterval(eventsTimer); });
