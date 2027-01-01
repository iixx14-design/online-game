import { mountPortalNexus } from "./universe-3d.js";
import { getPortalConnectedTravelRoute, isPortalConnectedWorldLocation } from "./connected-universe.js";

const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
let state = { games: [], recentIds: [], favorites: [], username: "", isAdmin: false, currentGameId: "", currentGameTitle: "", vehicle: null };
let live = new Map();
let liveReady = false;
let liveFailed = false;
let liveLoading = false;
// Portal connectivity is checked separately from public-room activity. An empty
// or temporarily unavailable server list must never label the whole platform offline.
let networkOnline = false;
let networkChecking = true;
let networkHealthLoading = false;
let gate;
let transition;
let refreshTimer;
let healthTimer;
let eventsTimer;
let events = [];
let eventsLoading = false;
let eventsLoaded = false;
let eventsError = '';
let eventActions = new Set();
let started = false;
let nexusScene = null;
let atlasOpening = false;
let passport = null;
let passportLoading = false;
let passportLoaded = false;
let passportError = "";
let passportAccount = "";
let passportRefreshAgain = false;

function api() { return window.PortalExperienceBridge || null; }
function clean(value, fallback) { return typeof value === "string" && value.trim() ? value.trim() : fallback; }
function games() {
  return (state.games || []).filter((g) => g && g.id && g.title
    && (!g.adminOnly || state.isAdmin)
    && (g.universeId || "portal") === "portal");
}
function make(tag, cls, value) { const el = document.createElement(tag); if (cls) el.className = cls; if (value !== undefined) el.textContent = value; return el; }
function currentStarwayRegionId() {
  const current = games().find((world) => world.id === state.currentGameId);
  if (isPortalConnectedWorldLocation(state.currentGameId)) return state.currentGameId;
  if (isPortalConnectedWorldLocation(current?.parentLocationId)) return current.parentLocationId;
  return "portal-plaza";
}
function routeLabel(worldId) {
  const route = getPortalConnectedTravelRoute(currentStarwayRegionId(), worldId);
  if (!route || route.legs < 1) return "";
  return "STARWAY · " + route.legs + " LEG" + (route.legs === 1 ? "" : "S") + " · " + route.distance + " SECTORS";
}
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
  if (id === state.currentGameId) { closeGate(); notice("You are already at this location."); return; }
  closeGate();
  if (transition) {
    const lightspeed = method === "lightspeed";
    $("#universeTravelKicker", transition).textContent = lightspeed ? "PULSE COURIER · FTL TRANSIT" : "PORTAL STARWAY TRANSIT";
    $("#universeTravelTitle", transition).textContent = lightspeed
      ? "LIGHTSPEED TO " + clean(world.title, "new destination").toUpperCase()
      : (world.mode === "planet" ? "Teleporting to " : "Entering ") + clean(world.title, "new destination");
    $("#universeTravelCaption", transition).textContent = lightspeed
      ? "Plotting hyperspace coordinates · keeping your Portal session"
      : "Preparing Starway route · keeping your Portal session";
    transition.classList.toggle("is-lightspeed", lightspeed);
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
  transition.classList.remove("is-lightspeed");
  transition.classList.add("is-leaving");
  setTimeout(() => { if (transition) transition.hidden = true; transition?.classList.remove("is-leaving"); }, 360);
}
function tile(world, compact) {
  const card = make("article", compact ? "universe-world-tile universe-world-tile-compact" : "universe-world-tile");
  const art = make("div", "universe-world-art");
  art.style.setProperty("--world-accent", clean(world.accent, "linear-gradient(135deg,#4559a8,#805ce8)"));
  art.append(make("span", "universe-world-symbol", clean(world.symbol, "◈")), make("span", "universe-world-tag", clean(world.locationType, world.category || "LOCATION").toUpperCase()));
  const body = make("div", "universe-world-body");
  const isPlanet = world.mode === "planet";
  const alreadyThere = world.id === state.currentGameId;
  body.append(make("h3", "", clean(world.title, "Untitled world")), make("p", "", clean(world.description, "A place in the Portal universe.")), make("span", "universe-world-activity", activity(world.id)));
  const route = routeLabel(world.id);
  if (route) body.append(make("span", "universe-world-route", route));
  const button = make("button", "universe-world-enter", alreadyThere ? "CURRENT LOCATION" : isPlanet ? "TELEPORT · " + Number(world.travelCostBytes || 0) + " B" : "TRAVEL TO LOCATION");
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
  if (!world) { slot.append(make("p", "universe-empty-copy", "New locations will appear here after Portal review.")); return; }
  const feature = make("article", "universe-featured-world");
  const art = make("div", "universe-featured-art");
  art.style.setProperty("--world-accent", clean(world.accent, "linear-gradient(135deg,#4559a8,#805ce8)"));
  art.append(make("span", "universe-featured-halo"), make("span", "universe-featured-symbol", clean(world.symbol, "◈")), make("span", "universe-featured-badge", "FEATURED DESTINATION"));
  const body = make("div", "universe-featured-details");
  body.append(make("span", "universe-world-category", clean(world.locationType, world.category || "LOCATION").toUpperCase()), make("h3", "", world.title), make("p", "", clean(world.description, "Explore another place in the Portal universe.")), make("span", "universe-world-activity", activity(world.id)));
  const route = routeLabel(world.id);
  if (route) body.append(make("span", "universe-world-route", route));
  const button = make("button", "universe-featured-enter", world.id === state.currentGameId ? "YOU ARE HERE" : "TRAVEL HERE");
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
    empty.append(make("strong", "", "Your journey starts here"), make("p", "", "Sign in to save your level, location visits and achievements across devices."));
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
  metrics.children[0].append(make("strong", "", String(passport.uniqueWorlds || 0)), make("span", "", "LOCATIONS"));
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
  if (!recentWorlds.length) visited.append(make("p", "universe-passport-status", "Visit a Portal location to add it to your Passport."));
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
    host.append(make('p', 'universe-events-empty', 'No live events are scheduled yet. Check back for Portal meetups, Portal launches and community events.'));
    return;
  }
  for (const event of events) {
    const card = make('article', 'universe-event-card');
    const top = make('div', 'universe-event-top');
    const status = eventStatus(event);
    const statusBadge = make('span', 'universe-event-status ' + (status === 'LIVE NOW' ? 'live' : status === 'ENDED' ? 'ended' : 'upcoming'), status);
    const type = make('span', 'universe-event-type', clean(games().find((game) => game.id === event.gameId)?.title, 'PORTAL LOCATION'));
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
      const travel = make('button', 'universe-event-travel', status === 'LIVE NOW' ? 'TRAVEL THERE ↗' : 'VIEW LOCATION ↗');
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
      text.append(make("strong", "", "Your journey starts here"), make("p", "", "Visit a location and Portal will save your journey here."));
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
  const activePlayers = data.reduce((n, item) => n + item.players, 0);
  const activeServers = data.reduce((n, item) => n + item.servers, 0);
  nexusScene?.setNetworkStats({
    players: activePlayers,
    servers: activeServers,
    online: networkOnline,
    checking: networkChecking,
    activityAvailable: liveReady && !liveFailed
  });
  $("#universeServerCount") && ($("#universeServerCount").textContent = liveReady && !liveFailed ? String(activeServers).padStart(2, "0") : "—");
  $("#universePlayerCount") && ($("#universePlayerCount").textContent = liveReady && !liveFailed ? String(activePlayers).padStart(2, "0") : "—");
  const network = $("#universeNetworkStatus");
  if (network) {
    network.textContent = networkChecking ? "CONNECTING TO PORTAL" : networkOnline ? "PORTAL NETWORK ONLINE" : "PORTAL CONNECTION LOST";
    network.classList.toggle("is-online", networkOnline);
  }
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
async function refreshPortalHealth() {
  if (networkHealthLoading) return;
  networkHealthLoading = true;
  if (!networkOnline) networkChecking = true;
  try {
    const response = await fetch("/healthz", { cache: "no-store", headers: { accept: "application/json" } });
    if (!response.ok) throw new Error("Portal health endpoint returned HTTP " + response.status + ".");
    const data = await response.json();
    if (data?.ok !== true) throw new Error("Portal health endpoint returned an invalid response.");
    networkOnline = true;
  } catch (error) {
    networkOnline = false;
    console.warn("Portal connection health check failed:", error?.message || error);
  } finally {
    networkChecking = false;
    networkHealthLoading = false;
    render();
  }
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
  } catch (error) {
    live = new Map();
    liveFailed = true;
    console.warn("Portal public server activity check failed:", error?.message || error);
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
  hub.innerHTML = '<div class="nexus-immersive-stage"><canvas id="portalNexusCanvas" aria-label="Interactive 3D Portal Nexus environment"></canvas><div class="nexus-vignette"></div><div class="nexus-hud nexus-hud-top"><div class="nexus-brand-lockup"><span class="nexus-brand-glyph">P</span><span><strong>PORTAL NEXUS</strong><small>ONE UNIVERSE · LIVE</small></span></div><div class="nexus-hud-status"><span class="universe-live-pulse"></span><span id="universeNetworkStatus">CONNECTING TO NETWORK</span></div><div class="nexus-top-actions"><button type="button" class="nexus-menu-button" id="nexusMenuButton" aria-expanded="false">MENU</button><button type="button" class="nexus-vr-button" id="nexusVrButton" disabled>ENTER H1 VR</button><button type="button" class="nexus-account-button" id="universeIdentityButton">SIGN IN</button></div></div><div class="nexus-hud nexus-hud-bottom"><div class="nexus-location"><span class="nexus-location-kicker">CURRENT DESTINATION</span><strong>THE NEXUS</strong><small>Your starting point for the Portal universe</small></div><div class="nexus-actions"><button type="button" class="nexus-action nexus-action-primary" id="universeEnterPlazaButton">ENTER THE NEXUS</button><button type="button" class="nexus-action" id="universeExploreButton">UNIVERSE ATLAS</button><button type="button" class="nexus-action nexus-action-quiet" data-universe-view="friends">SOCIAL</button></div></div><div class="nexus-world-hint" aria-hidden="true"><span class="nexus-hint-key">G</span> OPEN UNIVERSE ATLAS</div><div class="nexus-mobile-look" aria-hidden="true">DRAG TO LOOK · TAP A PLANET KIOSK TO TRAVEL</div><a class="nexus-asset-credit" href="https://polyhaven.com" target="_blank" rel="noopener noreferrer">3D ASSETS · POWERED BY POLY HAVEN</a><div id="universeNotice" class="universe-notice" role="status" aria-live="polite"></div></div><div class="nexus-hidden-data" aria-hidden="true"><span id="universeGreeting">WELCOME TO PORTAL</span><span id="universeWorldCount">—</span><span id="universeServerCount">—</span><span id="universePlayerCount">—</span><span id="universeSavedCount">—</span><div id="universeFeatureSlot"></div><span id="universeIdentity">Your Portal identity</span><div id="universePassportSlot"></div><div id="universeEventsCount"></div><div id="universeEventsList"></div><div id="universeRecentList"></div><div id="universeAtlas"><div id="universeAtlasCount"></div><div id="universeWorldGrid"></div></div></div>';
  browse.insertBefore(hub, browse.querySelector(".hero") || browse.firstChild);
  document.body.classList.add("portal-universe-ready");
  
  $("#nexusVrButton", hub).addEventListener("click", () => {
    if (nexusScene?.enterVR) void nexusScene.enterVR();
    else notice("The Portal Nexus renderer is not ready yet.");
  });
  window.addEventListener("portal:nexus-vr-status", (event) => {
    const message = event.detail?.message;
    if (message) notice(message);
  });
  window.dispatchEvent(new CustomEvent("portal:nexus-renderer-status", { detail: { status: "starting" } }));
  try {
    nexusScene = mountPortalNexus($("#portalNexusCanvas", hub));
    if (!nexusScene) throw new Error("The Nexus 3D renderer did not mount. Check WebGL or the Three.js module imports.");
    window.dispatchEvent(new CustomEvent("portal:nexus-renderer-status", { detail: { status: "mounted" } }));
    Promise.allSettled(nexusScene.modelLoads || []).then((results) => {
      const failed = results.filter((result) => result.status === "rejected").length;
      window.dispatchEvent(new CustomEvent("portal:nexus-renderer-status", {
        detail: { status: failed ? "partial" : "scene ready", message: results.length + " Nexus asset tasks finished; vehicle status is listed separately." }
      }));
    });
  } catch (error) {
    console.error("Portal Nexus startup failed:", error);
    window.dispatchEvent(new CustomEvent("portal:nexus-renderer-status", {
      detail: { status: "error", message: error?.message || String(error) }
    }));
  }
  $("#universeEnterPlazaButton", hub).addEventListener("click", () => enter("portal-plaza"));
  $("#universeLibraryButton", hub).addEventListener("click", () => api()?.navigate?.("library"));
  $("#universeIdentityButton", hub).addEventListener("click", () => $("#accountButton")?.click());
  $("#nexusMenuButton", hub)?.addEventListener("click", (event) => {
    const open = document.body.classList.toggle("nexus-menu-open");
    event.currentTarget.setAttribute("aria-expanded", String(open));
  });
  $$("[data-universe-view]", hub).forEach((b) => b.addEventListener("click", () => api()?.navigate?.(b.dataset.universeView)));
}
function createGate() {
  gate = document.createElement("div");
  gate.id = "portalWorldGate";
  gate.className = "universe-gate-modal";
  gate.hidden = true;
  gate.innerHTML = '<button class="universe-gate-backdrop" type="button" data-gate-close aria-label="Close destination atlas"></button><section class="universe-gate-dialog" role="dialog" aria-modal="true" aria-labelledby="universeGateTitle"><header class="universe-gate-header"><div><p class="universe-section-kicker">PORTAL UNIVERSE ATLAS</p><h2 id="universeGateTitle">Choose a destination</h2><p>Every destination belongs to the same Portal universe. Use a gate or travel aboard a Pulse Courier at lightspeed.</p></div><button type="button" class="universe-gate-close" data-gate-close aria-label="Close">×</button></header><div class="universe-gate-current" id="universeGateCurrent">CURRENT LOCATION · Portal</div><div class="universe-gate-world-grid" id="universeGateWorldGrid"></div><footer class="universe-gate-footer"><span>PORTAL GATES · ONE SHARED UNIVERSE</span><span>LIGHTSPEED · PULSE COURIER</span></footer></section>';
  document.body.append(gate);
  gate.addEventListener("click", (event) => { if (event.target.closest("[data-gate-close]")) closeGate(); });
}
function renderGate() {
  if (!gate) return;
  const grid = $("#universeGateWorldGrid", gate);
  const available = games();
  $("#universeGateCurrent", gate).textContent = "CURRENT LOCATION · " + (state.currentGameTitle || "Portal");
  grid.replaceChildren();
  available.forEach((g) => grid.append(tile(g, true)));
  if (!available.length) {
    grid.append(make("p", "universe-empty-copy", "No destinations loaded yet. Use RETRY to check the Portal Atlas again."));
    const retry = make("button", "universe-world-enter", "RETRY ATLAS");
    retry.type = "button";
    retry.addEventListener("click", () => { void openGate(); });
    grid.append(retry);
  }
}
async function openGate() {
  if (atlasOpening) return;
  atlasOpening = true;
  try {
    sync();
    let available = games();

    // Do not let an empty startup snapshot make the Atlas button appear dead.
    // Retry the built-in catalogue directly if the Player bridge has not filled
    // its catalogue yet (or its initial API refresh failed).
    if (!available.length) {
      try {
        const response = await fetch("./games/catalog.json", { cache: "no-store" });
        if (!response.ok) throw new Error("Catalogue request returned HTTP " + response.status + ".");
        const data = await response.json();
        if (Array.isArray(data.games)) {
          state.games = data.games
            .filter((world) => world && typeof world.id === "string" && typeof world.title === "string")
            .map((world) => ({
              ...world,
              universeId: "portal",
              locationType: typeof world.locationType === "string" ? world.locationType : (world.category || "location")
            }));
          available = games();
        }
      } catch (error) {
        console.warn("Portal Atlas catalogue retry failed:", error?.message || error);
      }
    }

    if (!gate || !document.body.contains(gate)) createGate();
    const destinations = available.map((world) => ({
      ...world,
      lightSpeed: Boolean(state.vehicle?.lightSpeed),
      activity: activity(world.id)
    }));

    // Warm official scenes while the atlas is open so a selected destination can
    // move straight into transit instead of starting a cold download.
    void api()?.prefetchLocationScenes?.(destinations
      .filter((world) => world.creator === "Portal Team")
      .map((world) => world.id));

    // In a normal browser, use the accessible DOM atlas as the primary interface.
    // The canvas-only hologram remains available inside the actual VR session.
    if (document.body.classList.contains("nexus-vr-active") && nexusScene?.openAtlas?.(destinations)) {
      document.body.classList.add("nexus-atlas-open");
      return;
    }
    nexusScene?.closeAtlas?.();
    document.body.classList.remove("nexus-atlas-open");
    renderGate();
    gate.hidden = false;
    gate.style.display = "grid";
    document.body.classList.add("universe-gate-open");
    $(".universe-gate-close", gate)?.focus({ preventScroll: true });
    if (!available.length) notice("The Atlas opened, but Portal has not loaded any destinations yet. Use RETRY ATLAS.");
  } catch (error) {
    console.error("Portal Atlas could not open:", error);
    if (!gate || !document.body.contains(gate)) createGate();
    renderGate();
    gate.hidden = false;
    gate.style.display = "grid";
    document.body.classList.add("universe-gate-open");
    notice("Portal Atlas could not load: " + (error?.message || "unknown error"));
  } finally {
    atlasOpening = false;
  }
}
function closeGate() {
  nexusScene?.closeAtlas?.();
  document.body.classList.remove("nexus-atlas-open");
  if (!gate) return;
  gate.hidden = true;
  gate.style.display = "none";
  document.body.classList.remove("universe-gate-open");
  $("#worldGateButton")?.focus({ preventScroll: true });
}
function start() {
  if (started) return; started = true;
  buildHub(); createGate();
  window.addEventListener("portal:nexus-open-atlas", () => { void openGate(); });
  window.addEventListener("portal:nexus-select-world", (event) => {
    const worldId = event.detail?.worldId;
    if (typeof worldId === "string" && games().some((world) => world.id === worldId)) enter(worldId);
  });
  window.addEventListener("portal:nexus-close-atlas", () => document.body.classList.remove("nexus-atlas-open"));
  transition = document.createElement("div");
  transition.className = "universe-travel-transition";
  transition.hidden = true;
  transition.innerHTML = '<div class="universe-transition-warp-field" aria-hidden="true"></div><div class="universe-transition-portal"><span></span><span></span><span></span></div><p class="universe-transition-kicker" id="universeTravelKicker">PORTAL STARWAY TRANSIT</p><strong id="universeTravelTitle">Travelling to a new place</strong><span class="universe-transition-caption" id="universeTravelCaption">Preparing Starway route · keeping your Portal session</span><div class="universe-transition-progress"><span></span></div>';
  document.body.append(transition);
  document.addEventListener("click", (event) => {
    const trigger = event.target instanceof Element ? event.target.closest("#universeExploreButton, #worldGateButton") : null;
    if (!trigger) return;
    event.preventDefault();
    void openGate();
  }, true);
  window.addEventListener("keydown", (event) => {
    if (event.code === "Escape" && ((gate && !gate.hidden) || document.body.classList.contains("nexus-atlas-open"))) { event.preventDefault(); closeGate(); return; }
    if (event.code === "KeyE" && !event.repeat && !$("#playerView")?.hidden) {
      const snapshot = api()?.getSnapshot?.();
      if (snapshot?.currentGameId === "portal-plaza" && Array.isArray(snapshot.playerPosition)) {
        const [px, , pz] = snapshot.playerPosition;
        const nearbyGate = [[0, -49], [-48, -6], [48, -6]]
          .some(([gx, gz]) => Math.hypot(px - gx, pz - gz) <= 8);
        if (nearbyGate) { event.preventDefault(); openGate(); return; }
      }
    }
    if (event.code === "KeyG" && !event.repeat && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName)) {
      const playerScreen = Boolean($("#playerView") && !$("#playerView").hidden);
      const hubScreen = Boolean($("#browseView") && !$("#browseView").hidden
        && document.body.classList.contains("portal-universe-ready"));
      const chatOpen = Boolean($("#gameChatOverlay") && !$("#gameChatOverlay").hidden);
      const gameMenuOpen = Boolean($("#gameMenuOverlay") && !$("#gameMenuOverlay").hidden);
      if ((!playerScreen && !hubScreen) || (playerScreen && (chatOpen || gameMenuOpen))) return;
      event.preventDefault();
      const atlasOpen = Boolean((gate && !gate.hidden) || document.body.classList.contains("nexus-atlas-open"));
      atlasOpen ? closeGate() : void openGate();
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
  if (button) { button.title = "Open the Portal Universe Atlas · G"; button.setAttribute("aria-label", "Open the Portal Universe Atlas"); }
  sync();
  void refreshPortalHealth();
  void refreshLive();
  void refreshEvents(true);
  healthTimer = setInterval(() => { void refreshPortalHealth(); }, 15000);
  refreshTimer = setInterval(() => { void refreshLive(true); }, 45000);
  eventsTimer = setInterval(() => { eventsLoaded = false; void refreshEvents(true); }, 60000);
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true }); else start();
window.addEventListener("pagehide", () => {
  if (healthTimer) clearInterval(healthTimer);
  if (refreshTimer) clearInterval(refreshTimer);
  if (eventsTimer) clearInterval(eventsTimer);
});
