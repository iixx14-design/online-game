export class PortalMultiplayer {
  constructor({ onMessage = () => {}, onStatus = () => {}, apiBase = location.origin } = {}) {
    this.onMessage = onMessage;
    this.onStatus = onStatus;
    this.apiBase = String(apiBase).replace(/\/+$/, '');
    this.socket = null;
    this.playerId = null;
    this.roomCode = null;
    this.connected = false;
    this.closedByUser = false;
    this.heartbeatTimer = null;
  }

  async #post(path, payload) {
    const response = await fetch(this.apiBase + path, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload || {})
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Portal matchmaking request failed (' + response.status + ').');
    return data;
  }

  async #allocate(gameId) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(String(gameId || ''))) {
      throw new Error('Choose a game from the Portal catalogue first.');
    }
    this.onStatus('Finding a dedicated game server…');
    return this.#post('/api/matchmaking/allocate', { gameId });
  }

  async quickJoin(name, gameId) {
    const assignment = await this.#allocate(gameId);
    return this.#connectAssigned(assignment, { intent: 'quick_join', name, gameId });
  }

  async createRoom(name, gameId) {
    const assignment = await this.#allocate(gameId);
    return this.#connectAssigned(assignment, { intent: 'create', name, gameId });
  }

  async joinServer(serverId, name, gameId) {
    if (!/^[0-9a-f-]{36}$/i.test(String(serverId || ''))) throw new Error('Choose an available server from the list.');
    const assignment = await this.#post('/api/games/' + encodeURIComponent(gameId) + '/servers/' + encodeURIComponent(serverId) + '/allocate', {});
    return this.#connectAssigned(assignment, { intent: 'quick_join', name, gameId });
  }

  async joinRoom(roomCode, name, gameId) {
    const code = String(roomCode || '').trim().toUpperCase();
    if (!/^[A-HJ-NP-Z2-9]{6}$/.test(code)) throw new Error('Enter the six-character room code from your friend.');
    const assignment = await this.#post('/api/matchmaking/rooms/' + encodeURIComponent(code) + '/allocate', {});
    return this.#connectAssigned(assignment, { intent: 'join', name, gameId, roomCode: code });
  }

  async #connectAssigned(assignment, intent) {
    if (!assignment || !assignment.endpointUrl || !assignment.reservationId || !assignment.reservationToken) {
      throw new Error('Portal did not return a valid dedicated-server reservation.');
    }
    let endpoint;
    try { endpoint = new URL(assignment.endpointUrl); } catch { throw new Error('Portal returned an invalid game-server address.'); }
    if (!['https:', 'http:'].includes(endpoint.protocol)) throw new Error('The dedicated game server must use HTTPS.');
    const scheme = endpoint.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = scheme + '//' + endpoint.host + '/multiplayer';
    this.leave();
    this.closedByUser = false;
    this.onStatus('Connecting to dedicated game server…');

    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      this.socket = socket;
      let settled = false;
      let authenticated = false;
      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { socket.close(); } catch {}
          reject(new Error('Dedicated game server did not respond. It may be starting up; please try again.'));
        }
      }, 20_000);

      const fail = (error) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(error);
        }
      };

      socket.addEventListener('open', () => {
        if (this.socket !== socket) return;
        try {
          socket.send(JSON.stringify({
            type: 'server_auth',
            reservationId: assignment.reservationId,
            reservationToken: assignment.reservationToken,
            intent: intent.intent,
            gameId: intent.gameId,
            roomCode: intent.roomCode || '',
            name: intent.name || 'Player'
          }));
        } catch { fail(new Error('Could not send the dedicated-server join reservation.')); }
      });

      socket.addEventListener('message', (event) => {
        if (this.socket !== socket) return;
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (message.playerId) this.playerId = message.playerId;
        if (message.roomCode) this.roomCode = message.roomCode;
        if (message.type === 'server_authenticated') {
          authenticated = true;
          this.connected = true;
          this.onStatus('Connected to Portal dedicated server');
          this.#startHeartbeat();
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            resolve();
          }
          return;
        }
        if (message.type === 'error' && !authenticated) {
          fail(new Error(message.message || 'The dedicated server rejected this join reservation.'));
          try { socket.close(1008, 'join rejected'); } catch {}
          return;
        }
        this.onMessage(message);
      });

      socket.addEventListener('close', () => {
        if (this.socket !== socket) return;
        clearTimeout(timeout);
        this.#stopHeartbeat();
        this.connected = false;
        this.roomCode = null;
        this.playerId = null;
        this.onStatus(this.closedByUser ? 'Disconnected' : 'Connection lost');
        if (!settled) fail(new Error('Connection to the dedicated Portal server was closed.'));
      });
      socket.addEventListener('error', () => {
        if (this.socket !== socket) return;
        this.onStatus('Connection error');
        fail(new Error('Could not reach the dedicated Portal game server.'));
      });
    });
  }

  sendState(state) {
    if (!this.connected || this.socket?.readyState !== WebSocket.OPEN || !this.roomCode) return;
    this.#send({ type: 'state', state });
  }

  openNearestCache() { this.#send({ type: 'open_cache' }); }
  buildBridgeBlock() { this.#send({ type: 'build_bridge' }); }

  leave() {
    this.closedByUser = true;
    this.#stopHeartbeat();
    if (this.socket?.readyState === WebSocket.OPEN) {
      try { this.#send({ type: 'leave' }); } catch {}
      this.socket.close(1000, 'left game');
    }
    this.connected = false;
    this.roomCode = null;
    this.playerId = null;
    this.socket = null;
  }

  #send(message) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) throw new Error('Not connected to the dedicated Portal server.');
    this.socket.send(JSON.stringify(message));
  }

  #startHeartbeat() {
    this.#stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (this.socket?.readyState === WebSocket.OPEN) this.#send({ type: 'heartbeat', at: Date.now() });
    }, 20_000);
  }

  #stopHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }
}
