const clients = new Map();
const MAX_CLIENTS_PER_CHANNEL = 10;

export function addSseClient(channelKey, res) {
  if (!clients.has(channelKey)) {
    clients.set(channelKey, new Set());
  }
  const set = clients.get(channelKey);
  if (set.size >= MAX_CLIENTS_PER_CHANNEL) {
    const oldest = set.values().next().value;
    if (oldest) {
      set.delete(oldest);
      try { oldest.end(); } catch { /* ignore */ }
    }
  }
  set.add(res);

  res.on('close', () => {
    const current = clients.get(channelKey);
    if (current) {
      current.delete(res);
      if (current.size === 0) clients.delete(channelKey);
    }
  });
}

export function broadcastSse(channelKey, eventName, payload) {
  const set = clients.get(channelKey);
  if (!set) return;
  const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of set) {
    try {
      res.write(data);
    } catch {
      set.delete(res);
    }
  }
  if (set.size === 0) clients.delete(channelKey);
}