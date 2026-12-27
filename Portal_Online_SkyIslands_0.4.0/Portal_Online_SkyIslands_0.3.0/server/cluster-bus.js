import { randomUUID } from 'node:crypto';

const CHANNEL = 'portal_cluster_bus';
const HEARTBEAT_MS = 4000;
const ROOM_SYNC_MS = 1500;
const STALE_INSTANCE_MS = 15_000;
const MAX_NOTIFY_BYTES = 7800;

export class PortalClusterBus {
  constructor({ pool, hub, onMessage = () => {}, onOffline = () => {}, getActiveConnections = () => 0, instanceId = randomUUID(), now = () => Date.now() } = {}) {
    if (!pool || !hub) throw new TypeError('PortalClusterBus requires a PostgreSQL pool and a RoomHub.');
    this.pool = pool;
    this.hub = hub;
    this.instanceId = instanceId;
    this.now = now;
    this.onMessage = onMessage;
    this.onOffline = onOffline;
    this.getActiveConnections = getActiveConnections;
    this.listener = null;
    this.connected = false;
    this.started = false;
    this.stopping = false;
    this.heartbeatTimer = null;
    this.roomSyncTimer = null;
    this.roomClaimTimer = null;
    this.lastRoomSnapshot = '';
    this.lastRoomSyncAt = 0;
    this.syncingRooms = false;
    this.reconnectTimer = null;
    this.reconnectPromise = null;
  }

  async start() {
    if (this.started) return;
    this.started = true;
    try { await this.#connectListener(); }
    catch (error) { console.error('Portal cluster LISTEN connection will retry:', error?.message || error); }
    await this.pool.query(
      'INSERT INTO portal_server_instances (instance_id, hostname, process_id, last_seen_at) VALUES ($1,$2,$3,NOW()) ' +
      'ON CONFLICT (instance_id) DO UPDATE SET last_seen_at=NOW()',
      [this.instanceId, process.env.RENDER_INSTANCE_ID || process.env.HOSTNAME || 'portal-node', process.pid]
    );
    await this.#claimOrphanedRooms();
    await this.syncRooms();
    await this.heartbeat();
    this.heartbeatTimer = setInterval(() => { void this.heartbeat(); }, HEARTBEAT_MS);
    this.roomSyncTimer = setInterval(() => { void this.syncRooms(); }, ROOM_SYNC_MS);
    this.roomClaimTimer = setInterval(() => { void this.#claimOrphanedRooms().catch((error) => console.error('Portal persistent world recovery failed:', error?.message || error)); }, 6000);
    this.heartbeatTimer.unref?.();
    this.roomSyncTimer.unref?.();
    this.roomClaimTimer.unref?.();
  }

  setMessageHandler(handler) {
    this.onMessage = typeof handler === 'function' ? handler : () => {};
  }

  async #connectListener() {
    if (this.stopping || this.listener || this.reconnectPromise) return;
    this.reconnectPromise = (async () => {
      let client;
      try {
        client = await this.pool.connect();
        client.on('notification', (notification) => {
          if (notification.channel !== CHANNEL || !notification.payload) return;
          let message;
          try { message = JSON.parse(notification.payload); } catch { return; }
          if (message.to !== this.instanceId || typeof message.kind !== 'string') return;
          Promise.resolve(this.onMessage(message)).catch((error) => {
            console.error('Portal cluster message handler failed:', error?.message || error);
          });
        });
        client.on('error', (error) => {
          if (this.listener !== client) return;
          this.listener = null;
          this.connected = false;
          try { client.release(true); } catch { /* the pool may already have released it */ }
          console.error('Portal cluster listener disconnected:', error?.message || error);
          try { this.onOffline(); } catch { /* keep the cluster transport recoverable */ }
          this.#scheduleReconnect();
        });
        await client.query('LISTEN ' + CHANNEL);
        this.listener = client;
        this.connected = true;
      } catch (error) {
        if (client) {
          try { client.release(true); } catch { /* ignore */ }
        }
        this.listener = null;
        this.connected = false;
        console.error('Portal cluster listener could not connect:', error?.message || error);
        this.#scheduleReconnect();
        throw error;
      } finally {
        this.reconnectPromise = null;
      }
    })();
    return this.reconnectPromise;
  }

  #scheduleReconnect() {
    if (this.stopping || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.#connectListener().catch(() => {});
    }, 2500);
    this.reconnectTimer.unref?.();
  }

  async sendTo(instanceId, message) {
    if (!this.listener || !this.connected || !instanceId) return false;
    const payload = JSON.stringify({ ...message, to: instanceId, from: this.instanceId });
    if (Buffer.byteLength(payload, 'utf8') > MAX_NOTIFY_BYTES) {
      console.warn('Portal cluster message exceeded the PostgreSQL notification size limit.');
      return false;
    }
    try {
      await this.listener.query('SELECT pg_notify($1,$2)', [CHANNEL, payload]);
      return true;
    } catch (error) {
      console.error('Portal cluster message could not be sent:', error?.message || error);
      return false;
    }
  }

  async heartbeat() {
    if (this.stopping) return;
    try {
      await this.pool.query(
        'UPDATE portal_server_instances SET last_seen_at=NOW(), active_connections=$2, active_rooms=$3 WHERE instance_id=$1',
        [this.instanceId, Math.max(0, Number(this.getActiveConnections()) || 0), this.hub.getStats().rooms]
      );
    } catch (error) {
      console.error('Portal cluster heartbeat failed:', error?.message || error);
    }
  }

  async syncRooms() {
    if (this.stopping || this.syncingRooms) return;
    this.syncingRooms = true;
    const rooms = this.hub.listClusterRooms();
    const keys = rooms.map((room) => room.roomCode);
    const snapshot = JSON.stringify(rooms);
    const now = this.now();
    if (snapshot === this.lastRoomSnapshot && now - this.lastRoomSyncAt < 10_000) {
      this.syncingRooms = false;
      return;
    }
    try {
      if (rooms.length) {
        await this.pool.query(
          `INSERT INTO portal_cluster_rooms
             (room_code, owner_instance_id, game_id, is_public, admin_only, persistent,
              player_count, max_players, phase, created_at, updated_at, players)
           SELECT x.room_code, $1, x.game_id, x.is_public, x.admin_only, x.persistent,
                  x.player_count, x.max_players, x.phase, x.created_at, NOW(), x.players
           FROM jsonb_to_recordset($2::jsonb) AS x(
             room_code text, game_id text, is_public boolean, admin_only boolean, persistent boolean,
             player_count integer, max_players integer, phase text, created_at timestamptz, players jsonb
           )
           ON CONFLICT (room_code) DO UPDATE SET
             owner_instance_id=EXCLUDED.owner_instance_id,
             game_id=EXCLUDED.game_id,
             is_public=EXCLUDED.is_public,
             admin_only=EXCLUDED.admin_only,
             persistent=EXCLUDED.persistent,
             player_count=EXCLUDED.player_count,
             max_players=EXCLUDED.max_players,
             phase=EXCLUDED.phase,
             updated_at=NOW(),
             players=EXCLUDED.players
           WHERE portal_cluster_rooms.owner_instance_id=EXCLUDED.owner_instance_id OR portal_cluster_rooms.owner_instance_id IS NULL`,
          [this.instanceId, snapshot]
        );
      }
      await this.pool.query(
        'DELETE FROM portal_cluster_rooms WHERE owner_instance_id=$1 AND NOT (room_code = ANY($2::text[]))',
        [this.instanceId, keys]
      );
      this.lastRoomSnapshot = snapshot;
      this.lastRoomSyncAt = now;
    } catch (error) {
      console.error('Portal room directory sync failed:', error?.message || error);
    } finally {
      this.syncingRooms = false;
    }
  }

  async #claimOrphanedRooms() {
    const availableSlots = Math.max(0, Number(this.hub.maxRooms || 0) - this.hub.rooms.size);
    if (!availableSlots) return;
    const client = await this.pool.connect();
    const adopted = [];
    try {
      await client.query('BEGIN');
      const found = await client.query(
        `SELECT r.room_code AS "roomCode", r.game_id AS "gameId", r.created_at AS "createdAt"
         FROM portal_cluster_rooms r
         LEFT JOIN portal_server_instances i ON i.instance_id=r.owner_instance_id
         WHERE r.persistent=TRUE
           AND (r.owner_instance_id IS NULL OR i.instance_id IS NULL OR i.last_seen_at < NOW() - ($1::int * INTERVAL '1 millisecond'))
         ORDER BY r.created_at ASC
         LIMIT 128
         FOR UPDATE OF r SKIP LOCKED`,
        [STALE_INSTANCE_MS]
      );
      for (const room of found.rows) {
        const updated = await client.query(
          'UPDATE portal_cluster_rooms SET owner_instance_id=$2, player_count=0, players=\'[]\'::jsonb, phase=\'waiting\', updated_at=NOW() WHERE room_code=$1 RETURNING room_code',
          [room.roomCode, this.instanceId]
        );
        if (updated.rowCount) adopted.push(room);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    for (const room of adopted) this.hub.restorePersistentRoom(room.roomCode, room.gameId, room.createdAt);
  }

  async findRoom(roomCode) {
    if (typeof roomCode !== 'string' || !/^[A-HJ-NP-Z2-9]{6}$/.test(roomCode)) return null;
    const result = await this.pool.query(
      `SELECT r.room_code AS "roomCode", r.game_id AS "gameId",
              r.owner_instance_id AS "ownerInstanceId", r.is_public AS "isPublic",
              r.admin_only AS "adminOnly", r.player_count AS "playerCount",
              r.max_players AS "maxPlayers", r.phase, r.persistent
       FROM portal_cluster_rooms r
       LEFT JOIN portal_server_instances i ON i.instance_id=r.owner_instance_id
       WHERE r.room_code=$1
         AND i.last_seen_at > NOW() - ($2::int * INTERVAL '1 millisecond')
       LIMIT 1`,
      [roomCode, STALE_INSTANCE_MS]
    );
    return result.rows[0] || null;
  }

  async findAvailableRoom(gameId) {
    const result = await this.pool.query(
      `SELECT r.room_code AS "roomCode", r.game_id AS "gameId",
              r.owner_instance_id AS "ownerInstanceId", r.player_count AS "playerCount",
              r.max_players AS "maxPlayers", r.phase
       FROM portal_cluster_rooms r
       JOIN portal_server_instances i ON i.instance_id=r.owner_instance_id
       WHERE r.is_public=TRUE AND r.admin_only=FALSE AND r.game_id=$1
         AND r.player_count < r.max_players
         AND COALESCE(r.phase,'waiting') IN ('waiting','countdown')
         AND i.last_seen_at > NOW() - ($2::int * INTERVAL '1 millisecond')
       ORDER BY r.player_count DESC, r.created_at ASC
       LIMIT 1`,
      [gameId, STALE_INSTANCE_MS]
    );
    return result.rows[0] || null;
  }


  async isInstanceAlive(instanceId) {
    if (!instanceId) return false;
    const result = await this.pool.query(
      'SELECT 1 FROM portal_server_instances WHERE instance_id=$1 AND last_seen_at > NOW() - ($2::int * INTERVAL \'1 millisecond\') LIMIT 1',
      [instanceId, STALE_INSTANCE_MS]
    );
    return result.rowCount > 0;
  }

  async listPublicRooms(gameId = '') {
    const result = await this.pool.query(
      `SELECT r.room_code AS "roomCode", r.game_id AS "gameId",
              r.player_count AS "playerCount", r.max_players AS "maxPlayers",
              r.created_at AS "createdAt"
       FROM portal_cluster_rooms r
       JOIN portal_server_instances i ON i.instance_id=r.owner_instance_id
       WHERE r.is_public=TRUE AND r.admin_only=FALSE
         AND ($1='' OR r.game_id=$1)
         AND r.player_count < r.max_players
         AND COALESCE(r.phase,'waiting') IN ('waiting','countdown')
         AND i.last_seen_at > NOW() - ($2::int * INTERVAL '1 millisecond')
       ORDER BY r.created_at ASC LIMIT 500`,
      [gameId, STALE_INSTANCE_MS]
    );
    return result.rows;
  }

  async listAccountPresence(accountIds = []) {
    const ids = Array.isArray(accountIds) ? accountIds.filter((id) => typeof id === 'string') : [];
    if (!ids.length) return [];
    const result = await this.pool.query(
      `SELECT r.room_code AS "roomCode", r.game_id AS "gameId", r.is_public AS "isPublic",
              r.player_count AS "playerCount", r.max_players AS "maxPlayers", r.phase,
              p->>'accountId' AS "accountId"
       FROM portal_cluster_rooms r
       JOIN portal_server_instances i ON i.instance_id=r.owner_instance_id
       CROSS JOIN LATERAL jsonb_array_elements(r.players) AS p
       WHERE r.admin_only=FALSE AND p->>'accountId'=ANY($1::text[])
         AND i.last_seen_at > NOW() - ($2::int * INTERVAL '1 millisecond')
       ORDER BY r.updated_at DESC`,
      [ids, STALE_INSTANCE_MS]
    );
    const used = new Set();
    return result.rows.filter((row) => {
      if (used.has(row.accountId)) return false;
      used.add(row.accountId);
      return true;
    }).map((row) => ({
      accountId: row.accountId,
      gameId: row.gameId,
      isPublic: Boolean(row.isPublic),
      roomCode: row.isPublic ? row.roomCode : null,
      playerCount: Number(row.playerCount) || 0,
      maxPlayers: Number(row.maxPlayers) || 8,
      isJoinable: Boolean(row.isPublic && Number(row.playerCount) < Number(row.maxPlayers)
        && ['waiting', 'countdown'].includes(row.phase || 'waiting'))
    }));
  }

  async isAccountInGame(accountId, gameId) {
    const result = await this.pool.query(
      `SELECT 1 FROM portal_cluster_rooms r
       JOIN portal_server_instances i ON i.instance_id=r.owner_instance_id
       CROSS JOIN LATERAL jsonb_array_elements(r.players) AS p
       WHERE p->>'accountId'=$1 AND r.game_id=$2 AND i.last_seen_at > NOW() - ($3::int * INTERVAL '1 millisecond')
       LIMIT 1`,
      [accountId, gameId, STALE_INSTANCE_MS]
    );
    return result.rowCount > 0;
  }

  async stop() {
    if (this.stopping) return;
    this.stopping = true;
    clearInterval(this.heartbeatTimer);
    clearInterval(this.roomSyncTimer);
    clearInterval(this.roomClaimTimer);
    clearTimeout(this.reconnectTimer);
    try {
      await this.pool.query(
        `UPDATE portal_cluster_rooms
         SET owner_instance_id=NULL, player_count=0, players='[]'::jsonb, phase='waiting', updated_at=NOW()
         WHERE owner_instance_id=$1 AND persistent=TRUE`,
        [this.instanceId]
      );
      await this.pool.query('DELETE FROM portal_cluster_rooms WHERE owner_instance_id=$1 AND persistent=FALSE', [this.instanceId]);
      await this.pool.query('DELETE FROM portal_server_instances WHERE instance_id=$1', [this.instanceId]);
    } catch (error) {
      console.error('Portal cluster shutdown cleanup failed:', error?.message || error);
    }
    if (this.listener) {
      try { await this.listener.query('UNLISTEN ' + CHANNEL); } catch { /* ignore */ }
      this.listener.release();
      this.listener = null;
    }
    this.connected = false;
  }
}
