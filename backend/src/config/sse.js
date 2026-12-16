// Manajer Server-Sent Events (SSE) untuk sinkronisasi real-time pembayaran & scan QR
const clients = new Map();

export function addSseClient(channelKey, res) {
  if (!clients.has(channelKey)) {
    clients.set(channelKey, new Set());
  }
  clients.get(channelKey).add(res);

  res.on('close', () => {
    const set = clients.get(channelKey);
    if (set) {
      set.delete(res);
      if (set.size === 0) clients.delete(channelKey);
    }
  });
}

export function broadcastSse(channelKey, eventName, payload) {
  const set = clients.get(channelKey);
  if (!set) return;
  const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of set) {
    res.write(data);
  }
}
