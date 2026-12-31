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
    this.pendingRoomAction = null;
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
        if (message.type === 'room_created' || message.type === 'room_joined') {
          this.#settlePendingRoomAction(message);
        } else if (message.type === 'error' && this.pendingRoomAction) {
          const error = new Error(message.message || 'Portal could not join the destination region.');
          error.reported = true;
          this.#settlePendingRoomAction(null, error);
        }
        this.onMessage(message);
      });
      socket.addEventListener('close', () => {
        this.#stopHeartbeat();
        this.#settlePendingRoomAction(null, new Error('Connection to the Portal region was closed.'));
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

  async takeOverSupportPlayer() {
    await this.connect();
    this.#send({type:'support_takeover',accountToken:this.#readAuthToken()});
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

  sendVoiceSignal(targetPlayerId, signal) { this.#send({ type: 'voice_signal', targetPlayerId, signal }); }

  async joinRoom(roomCode, name, gameId) {
    await this.connect();
    this.#send({ type: 'join', roomCode, name, gameId, accountToken: this.#readAuthToken() });
  }

  async quickJoinPublicRoom(name, gameId) {
    await this.connect();
    this.#send({ type: 'quick_join_public', name, gameId, accountToken: this.#readAuthToken() });
  }

  async quickJoinPublicRoomAndWait(name, gameId, timeoutMs = 9000) {
    await this.connect();
    if (this.pendingRoomAction) throw new Error('A Portal region handoff is already in progress.');
    return new Promise((resolve, reject) => {
      const pending = {
        resolve,
        reject,
        timer: setTimeout(() => {
          if (this.pendingRoomAction !== pending) return;
          this.pendingRoomAction = null;
          reject(new Error('Portal is taking too long to connect to that destination. Try travelling again.'));
        }, timeoutMs)
      };
      this.pendingRoomAction = pending;
      try {
        this.#send({ type: 'quick_join_public', name, gameId, accountToken: this.#readAuthToken() });
      } catch (error) {
        this.#settlePendingRoomAction(null, error);
      }
    });
  }

  #settlePendingRoomAction(result, error = null) {
    const pending = this.pendingRoomAction;
    if (!pending) return;
    this.pendingRoomAction = null;
    clearTimeout(pending.timer);
    if (error) pending.reject(error);
    else pending.resolve(result);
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
    this.#settlePendingRoomAction(null, new Error('You left the Portal region.'));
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


export class PortalVoiceChat {
  constructor({ client, getIceServers = async () => [], onStatus = () => {}, onMicState = () => {} } = {}) {
    this.client = client;
    this.getIceServers = getIceServers;
    this.onStatus = onStatus;
    this.onMicState = onMicState;
    this.localPlayerId = '';
    this.players = new Map();
    this.peers = new Map();
    this.pendingPeers = new Map();
    this.localStream = null;
    this.active = false;
    this.muted = false;
  }

  async start(localPlayerId, players = []) {
    if (!localPlayerId) throw new Error('Join the Admin Voice Lounge before starting voice.');
    if (!this.localStream) throw new Error('Allow microphone access before joining voice.');
    if (typeof RTCPeerConnection !== 'function') throw new Error('This browser does not support WebRTC voice chat.');

    this.localPlayerId = String(localPlayerId);
    this.active = true;
    for (const player of players) {
      if (!player?.playerId || player.playerId === this.localPlayerId) continue;
      this.players.set(player.playerId, player);
      this.announcePeer(player.playerId);
    }
    this.#updateStatus();
  }

  async addPeer(player) {
    const id = typeof player === 'string' ? player : player?.playerId;
    if (!this.active || !id || id === this.localPlayerId) return null;
    if (typeof player === 'object') this.players.set(id, player);
    if (this.peers.has(id)) return this.peers.get(id);
    if (this.pendingPeers.has(id)) return this.pendingPeers.get(id);
    const creating = (async () => {
      const localTrack = this.localStream?.getAudioTracks?.()[0];
      if (!localTrack) { this.onStatus('Your microphone is not ready. Leave voice and join again.'); return null; }
      let iceServers;
      try { iceServers = await this.getIceServers(); }
      catch (error) { this.onStatus(error?.message || 'Portal could not load voice relay credentials.'); return null; }
      if (!this.active) return null;
      const hasTurnRelay = Array.isArray(iceServers) && iceServers.some((server) => {
        const urls = Array.isArray(server?.urls) ? server.urls : [server?.urls];
        return urls.some((url) => typeof url === 'string' && /^turns?:/i.test(url))
          && typeof server?.username === 'string' && typeof server?.credential === 'string';
      });
      if (!hasTurnRelay) { this.onStatus('Portal did not receive TURN relay credentials. Check the server relay setup.'); return null; }
      let pc;
      try { pc = new RTCPeerConnection({ iceServers, iceTransportPolicy: 'relay' }); }
      catch { this.onStatus('Your browser could not start the secure voice relay connection.'); return null; }
      let sender;
      try { sender = pc.addTrack(localTrack, this.localStream); }
      catch {
        try { pc.close(); } catch { /* ignore */ }
        this.onStatus('Your microphone could not be attached to the voice connection.');
        return null;
      }
      const peer = { pc, sender, pendingCandidates: [], state: 'connecting', audio: null, remoteStream: null };
      this.peers.set(id, peer);
      pc.onicecandidate = (event) => {
        if (event.candidate && this.active) this.#send(id, { candidate: event.candidate.toJSON() });
      };
      pc.ontrack = (event) => this.#attachRemoteAudio(peer, event);
      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === 'failed') this.onStatus('The voice relay could not connect. Check both internet connections and rejoin voice.');
        else if (pc.iceConnectionState === 'disconnected') this.onStatus('Voice relay connection interrupted. Trying to reconnect…');
      };
      pc.onconnectionstatechange = () => {
        peer.state = pc.connectionState || 'connecting';
        if (peer.state === 'failed') this.onStatus('Voice connection failed. Check both devices’ network connections and rejoin voice.');
        else this.#updateStatus();
      };
      if (this.localPlayerId.localeCompare(id) < 0) await this.#makeOffer(id, peer);
      this.#updateStatus();
      return peer;
    })();
    this.pendingPeers.set(id, creating);
    try { return await creating; }
    finally { if (this.pendingPeers.get(id) === creating) this.pendingPeers.delete(id); }
  }

  announcePeer(id) {
    if (this.active && id && id !== this.localPlayerId) this.#send(id, { type: 'ready' });
  }

  async handleSignal(from, signal) {
    if (!this.active || !from || from === this.localPlayerId || !signal) return;
    if (signal.type === 'left') { this.removePeer(from); return; }
    if (signal.type === 'ready') {
      const peer = await this.addPeer(this.players.get(from) || from);
      if (peer) this.#send(from, { type: 'ready_ack' });
      return;
    }
    if (signal.type === 'ready_ack') {
      await this.addPeer(this.players.get(from) || from);
      return;
    }
    let peer = this.peers.get(from);
    if (!peer) peer = await this.addPeer(this.players.get(from) || from);
    if (!peer) return;
    try {
      if (signal.description) {
        await peer.pc.setRemoteDescription(signal.description);
        for (const candidate of peer.pendingCandidates.splice(0)) await peer.pc.addIceCandidate(candidate).catch(() => {});
        if (signal.description.type === 'offer') {
          const answer = await peer.pc.createAnswer();
          await peer.pc.setLocalDescription(answer);
          this.#send(from, { description: peer.pc.localDescription?.toJSON?.() || peer.pc.localDescription });
        }
      } else if (signal.candidate) {
        if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(signal.candidate);
        else peer.pendingCandidates.push(signal.candidate);
      }
    } catch { this.onStatus('Could not establish a two-way voice connection. Try leaving and rejoining voice.'); }
  }

  async enableMicrophone() {
    if (this.localStream) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone access needs HTTPS and a browser with microphone support. Open Portal over its secure website.');
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      video: false
    });
    const track = stream.getAudioTracks()[0];
    if (!track) {
      stream.getTracks().forEach((item) => item.stop());
      throw new Error('No microphone audio track was found.');
    }

    this.localStream = stream;
    this.muted = false;
    for (const peer of this.peers.values()) {
      try { await peer.sender.replaceTrack(track); } catch { /* the peer will be recreated on reconnect */ }
    }
    this.onMicState({ enabled: true, muted: false });
    this.#updateStatus();
  }

  #attachRemoteAudio(peer, event) {
    const remoteStream = event.streams?.[0] || new MediaStream([event.track]);
    peer.remoteStream = remoteStream;
    if (!peer.audio) {
      const audio = new Audio();
      audio.autoplay = true;
      audio.playsInline = true;
      audio.muted = false;
      audio.volume = 1;
      audio.setAttribute('autoplay', '');
      audio.setAttribute('playsinline', '');
      audio.setAttribute('aria-label', 'Admin voice chat audio');
      Object.assign(audio.style, {
        position: 'fixed', width: '1px', height: '1px',
        opacity: '0', pointerEvents: 'none'
      });
      peer.audio = audio;
      document.body.append(audio);
    }
    peer.audio.srcObject = remoteStream;
    peer.audio.muted = false;
    peer.audio.volume = 1;
    void this.#tryPlayRemoteAudio(peer);
  }

  async #tryPlayRemoteAudio(peer) {
    if (!this.active || !peer?.audio || !peer.remoteStream) return false;
    try {
      peer.audio.muted = false;
      peer.audio.volume = 1;
      await peer.audio.play();
      peer.audioBlocked = false;
      return true;
    } catch {
      peer.audioBlocked = true;
      this.onStatus('Your browser blocked incoming sound. Tap Enable speaker in the voice panel.');
      return false;
    }
  }

  async resumeAudioOutput() {
    const peers = [...this.peers.values()].filter((peer) => peer.remoteStream && peer.audio);
    if (!peers.length) {
      this.onStatus('Voice is connected, but no incoming audio track has arrived yet. Ask your friend to check their microphone.');
      return false;
    }
    const results = await Promise.all(peers.map((peer) => this.#tryPlayRemoteAudio(peer)));
    if (results.every(Boolean)) {
      this.onStatus('Speaker output enabled.');
      return true;
    }
    this.onStatus('Your browser blocked speaker playback. Check the tab/site sound permission, then tap Enable speaker again.');
    return false;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    for (const track of this.localStream?.getAudioTracks?.() || []) track.enabled = !this.muted;
    // Unmute is also a fresh user gesture, so use it to recover suspended
    // mobile/browser audio contexts.
    if (!this.muted) void this.resumeAudioOutput();
    this.onMicState({ enabled: Boolean(this.localStream), muted: this.muted });
  }

  removePeer(id) {
    const peer = this.peers.get(id);
    if (!peer) return;
    this.peers.delete(id);
    this.players.delete(id);
    try { peer.pc.close(); } catch { /* ignore */ }
    if (peer.audio) {
      peer.audio.pause();
      peer.audio.srcObject = null;
      peer.audio.remove();
    }
    this.#updateStatus();
  }

  stop({ notify = true } = {}) {
    if (notify && this.active) {
      for (const id of this.peers.keys()) this.#send(id, { type: 'left' });
    }
    this.active = false;
    this.pendingPeers.clear();
    for (const [id, peer] of this.peers) {
      try { peer.pc.close(); } catch { /* ignore */ }
      if (peer.audio) {
        peer.audio.pause();
        peer.audio.srcObject = null;
        peer.audio.remove();
      }
      this.peers.delete(id);
    }
    for (const track of this.localStream?.getTracks?.() || []) track.stop();
    this.localStream = null;
    this.muted = false;
    this.onMicState({ enabled: false, muted: false });
    this.onStatus('Voice disconnected. You are still in the Admin Lounge.');
  }

  async #makeOffer(id, peer) {
    try {
      const offer = await peer.pc.createOffer();
      await peer.pc.setLocalDescription(offer);
      this.#send(id, { description: peer.pc.localDescription?.toJSON?.() || peer.pc.localDescription });
    } catch {
      this.onStatus('Could not start a voice connection. Try reconnecting voice.');
    }
  }

  #send(id, signal) {
    try {
      if (this.client?.connected) this.client.sendVoiceSignal(id, signal);
    } catch {
      this.onStatus('The Portal voice connection was interrupted.');
    }
  }

  #updateStatus() {
    if (!this.active) return;
    const count = this.peers.size;
    const connected = [...this.peers.values()].filter((peer) => peer.state === 'connected').length;
    if (!count) this.onStatus('Waiting for other admins to join…');
    else if (connected) this.onStatus('Connected to ' + connected + ' admin' + (connected === 1 ? '' : 's') + (this.localStream ? '.' : ' · microphone is off.'));
    else this.onStatus('Connecting to ' + count + ' admin' + (count === 1 ? '' : 's') + '…');
  }
}
