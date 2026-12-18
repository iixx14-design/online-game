const byUser = new Map();

export function setPresence(userId, socket, details) {
  if (!userId || !socket || !details?.gameId || !details?.roomCode) return;
  let sessions = byUser.get(userId);
  if (!sessions) { sessions = new Map(); byUser.set(userId, sessions); }
  sessions.set(socket, {
    gameId: String(details.gameId),
    roomCode: String(details.roomCode),
    roomPublic: Boolean(details.roomPublic),
    updatedAt: Date.now()
  });
}

export function touchPresence(userId, socket) {
  const entry = byUser.get(userId)?.get(socket);
  if (entry) entry.updatedAt = Date.now();
}

export function clearPresence(userId, socket) {
  const sessions = byUser.get(userId);
  if (!sessions) return;
  sessions.delete(socket);
  if (!sessions.size) byUser.delete(userId);
}

export function getPresence(userId) {
  const sessions = byUser.get(userId);
  if (!sessions) return null;
  const now = Date.now();
  let selected = null;
  for (const [socket, entry] of sessions) {
    if (socket.destroyed || now - entry.updatedAt > 90_000) {
      sessions.delete(socket);
      continue;
    }
    if (!selected || entry.updatedAt > selected.updatedAt) selected = entry;
  }
  if (!sessions.size) byUser.delete(userId);
  return selected ? { ...selected, online: true } : null;
}
