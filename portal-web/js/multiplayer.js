export class PortalMultiplayer {
  constructor({ onMessage = () => {}, onStatus = () => {}, getAuthToken = () => '' } = {}) {
    this.onMessage = onMessage;
    this.onStatus = onStatus;
    this.getAuthToken = getAuthToken;
    this.socket = null;
    this.playerId = null;
    this.roomCode = null;
    this.connected = false;
    this.closedByUser = false;
    this.heartbeatTimer = null;
  }

  connect() {
    if (this.socket?.readyState === WebSocket.OPEN) return Promise.resolve();
    if (this.socket?.readyState === WebSocket.CONNECTING) {
      return new Promise((resolve, reject) => {
        const check = () => {
          if (this.connected) resolve();
          else if (!this.socket || this.socket.readyState === WebSocket.CLOSED) reject(new Error('Could not connect to Portal multiplayer.'));
          else setTimeout(check, 30);
        };
        check();
      });
    }
    if (!['http:', 'https:'].includes(location.protocol)) {
      return Promise.reject(new Error('Multiplayer needs the Portal website to be opened through the Portal server, not as a file.'));
    }
    const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${scheme}//${location.host}/multiplayer`;
    this.closedByUser = false;
    this.onStatus('Connecting…');
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      this.socket = socket;
      let settled = false;
      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { socket.close(); } catch { /* ignore */ }
          reject(new Error('Portal server did not respond. Check that the server is running on the PC.'));
        }
      }, 8000);
      socket.addEventListener('open', () => {
        this.connected = true;
        this.onStatus('Connected to Portal server');
        this.#startHeartbeat();
        if (!settled) { settled = true; clearTimeout(timeout); resolve(); }
      });
      socket.addEventListener('message', (event) => {
        let message;
        try { message = JSON.parse(event.data); }
        catch { return; }
        if (message.playerId) this.playerId = message.playerId;
        if (message.roomCode) this.roomCode = message.roomCode;
        this.onMessage(message);
      });
      socket.addEventListener('close', () => {
        this.#stopHeartbeat();
        this.connected = false;
        this.roomCode = null;
        this.playerId = null;
        this.onStatus(this.closedByUser ? 'Disconnected' : 'Connection lost');
        if (!settled) { settled = true; clearTimeout(timeout); reject(new Error('Connection to Portal server was closed.')); }
      });
      socket.addEventListener('error', () => {
        this.onStatus('Connection error');
        if (!settled) { settled = true; clearTimeout(timeout); reject(new Error('Could not reach the Portal server. Check the server address and Wi-Fi connection.')); }
      });
    });
  }

  async createRoom(name, gameId) {
    await this.connect();
    this.#send({ type: 'create', name, gameId, accountToken: this.#readAuthToken() });
  }

  async createPublicRoom(name, gameId) {
    await this.connect();
    this.#send({ type: 'create_public', name, gameId, accountToken: this.#readAuthToken() });
  }

  sendChat(text) {
    this.#send({ type: 'chat', text });
  }

  async joinRoom(roomCode, name, gameId) {
    await this.connect();
    this.#send({ type: 'join', roomCode, name, gameId, accountToken: this.#readAuthToken() });
  }

  async quickJoinPublicRoom(name, gameId) {
    await this.connect();
    this.#send({ type: 'quick_join_public', name, gameId, accountToken: this.#readAuthToken() });
  }

  #readAuthToken() {
    try {
      const token = this.getAuthToken?.();
      return typeof token === 'string' ? token : '';
    } catch {
      return '';
    }
  }

  sendState(state) {
    if (!this.connected || this.socket?.readyState !== WebSocket.OPEN || !this.roomCode) return;
    this.#send({ type: 'state', state });
  }

  openNearestCache() { this.#send({ type: 'open_cache' }); }
  buildBridgeBlock() { this.#send({ type: 'build_bridge' }); }
  placeTagPortal(color) { this.#send({ type: 'place_portal', color }); }

  leave() {
    this.closedByUser = true;
    this.#stopHeartbeat();
    if (this.socket?.readyState === WebSocket.OPEN) {
      try { this.#send({ type: 'leave' }); } catch { /* ignore */ }
      this.socket.close(1000, 'left game');
    }
    this.connected = false;
    this.roomCode = null;
    this.playerId = null;
  }

  #send(message) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) throw new Error('Not connected to the Portal server.');
    this.socket.send(JSON.stringify(message));
  }

  #startHeartbeat() {
    this.#stopHeartbeat();
    // Keeps a free hobby-hosted service aware of an active session while the room is idle.
    this.heartbeatTimer = setInterval(() => {
      if (this.socket?.readyState === WebSocket.OPEN) this.#send({ type: 'heartbeat', at: Date.now() });
    }, 20_000);
  }

  #stopHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }
}
