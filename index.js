require('dotenv').config();

// open-wa needs the zstd binary; make sure its folder is on PATH even in stale terminals
if (process.env.ZSTD_DIR) {
  process.env.PATH = `${process.env.ZSTD_DIR};${process.env.PATH}`;
}

const express = require('express');
const QRCode = require('qrcode');
const wa = require('@open-wa/wa-automate');

const PORT = process.env.PORT || 3000;
const GROUP_ID = process.env.GROUP_ID;
const SESSION_ID = 'ORDER_BOT';

// --- WhatsApp connection state ---
let client = null;
let latestQr = null; // raw QR string emitted by open-wa
let waStatus = 'starting'; // starting | qr | ready | error

wa.ev.on(`qr.${SESSION_ID}`, (qrData) => {
  latestQr = qrData;
  waStatus = 'qr';
  console.log(`📲 QR ready — open http://localhost:${PORT}/qr to scan it`);
});

function formatOrderMessage(order) {
  const lines = [
    '🛎️ *New Order Received!*',
    '',
    `🆔 *Order ID:* #${order.orderId || '-'}`,
    `📌 *Status:* ${order.status || 'New Order'}`,
    `🛍️ *Order Type:* ${order.orderType || '-'}`,
    `🏪 *Branch:* ${order.branch || '-'}`,
    `📞 *Customer Phone:* ${order.customerPhone || '-'}`,
    `💰 *Payment / Total:* ${order.total || '-'} EGP`,
    `📅 *Order Date:* ${order.orderDate || new Date().toLocaleString('en-EG')}`,
    `👤 *Created By:* ${order.createdBy || '-'}`,
  ];
  return lines.join('\n');
}

// --- Express app (starts immediately so /qr works during login) ---
const app = express();
app.use(express.json());

app.get('/health', (req, res) => {
  res.json({ status: 'ok', whatsapp: waStatus });
});

// Connection status used by the QR page to auto-update
app.get('/status', (req, res) => {
  res.json({ status: waStatus });
});

// QR code as a PNG image
app.get('/qr.png', async (req, res) => {
  if (!latestQr || waStatus !== 'qr') {
    return res.status(404).send('No QR code available');
  }
  try {
    const png = await QRCode.toBuffer(latestQr, { width: 320, margin: 2 });
    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', 'no-store');
    res.send(png);
  } catch (err) {
    console.error('Failed to render QR:', err);
    res.status(500).send('Failed to render QR');
  }
});

// Login page that shows the QR code and refreshes automatically
app.get('/qr', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>WhatsApp Login</title>
  <style>
    body { font-family: system-ui, sans-serif; display: flex; flex-direction: column;
           align-items: center; justify-content: center; min-height: 100vh;
           margin: 0; background: #111b21; color: #e9edef; }
    .card { background: #202c33; padding: 2rem 3rem; border-radius: 12px; text-align: center; }
    img { border-radius: 8px; background: #fff; padding: 8px; }
    h1 { font-size: 1.3rem; }
    p { color: #8696a0; }
    .ok { color: #00a884; font-size: 3rem; }
  </style>
</head>
<body>
  <div class="card">
    <h1>WhatsApp Order Bot</h1>
    <div id="content"><p>Loading…</p></div>
    <p id="hint"></p>
  </div>
  <script>
    async function refresh() {
      const { status } = await (await fetch('/status')).json();
      const content = document.getElementById('content');
      const hint = document.getElementById('hint');
      if (status === 'ready') {
        content.innerHTML = '<div class="ok">✅</div><p>Connected! You can close this page.</p>';
        hint.textContent = '';
        return; // stop polling
      } else if (status === 'qr') {
        content.innerHTML = '<img src="/qr.png?t=' + Date.now() + '" width="320" height="320" alt="QR code">';
        hint.textContent = 'WhatsApp → Linked Devices → Link a Device → scan this code';
      } else if (status === 'error') {
        content.innerHTML = '<p>❌ WhatsApp client failed to start. Check the server logs.</p>';
      } else {
        content.innerHTML = '<p>⏳ Starting WhatsApp…</p>';
      }
      setTimeout(refresh, 3000);
    }
    refresh();
  </script>
</body>
</html>`);
});

// List all WhatsApp groups (use this to find your GROUP_ID)
app.get('/groups', async (req, res) => {
  if (!client) {
    return res.status(503).json({ error: 'WhatsApp is not connected yet', status: waStatus });
  }
  try {
    const chats = await client.getAllChats();
    const groups = chats
      .filter((chat) => chat.isGroup)
      .map((chat) => ({ id: chat.id._serialized || chat.id, name: chat.name }));
    res.json(groups);
  } catch (err) {
    console.error('Failed to list groups:', err);
    res.status(500).json({ error: 'Failed to list groups' });
  }
});

// Send with one automatic recovery attempt: if the page-side call fails
// (e.g. WhatsApp Web got disconnected after a long idle), refresh and retry.
async function sendToGroup(message) {
  try {
    return await client.sendText(GROUP_ID, message);
  } catch (err) {
    console.error(`⚠️ [order] First send attempt failed (code: ${err.code || '?'}, outcome: ${err.outcome || '?'}):`, err.message);
    if (err.cause) console.error('   ↳ cause:', err.cause.message || err.cause);

    console.log('🔄 [order] Refreshing WhatsApp Web session and retrying...');
    try {
      await client.refresh();
      console.log('🔄 [order] Session refreshed, retrying send...');
    } catch (refreshErr) {
      console.error('❌ [order] Session refresh failed:', refreshErr.message || refreshErr);
      throw err;
    }
    return await client.sendText(GROUP_ID, message);
  }
}

// Receive restaurant order and forward it to the WhatsApp group
app.post('/order', async (req, res) => {
  console.log(`📥 [order] Incoming order request:`, JSON.stringify(req.body));

  if (!client) {
    console.warn(`⚠️ [order] Rejected — WhatsApp not connected (status: ${waStatus})`);
    return res.status(503).json({ error: 'WhatsApp is not connected yet', status: waStatus });
  }
  if (!GROUP_ID) {
    console.warn('⚠️ [order] Rejected — GROUP_ID is not configured in .env');
    return res.status(500).json({ error: 'GROUP_ID is not configured in .env' });
  }

  const order = req.body;
  if (!order || Object.keys(order).length === 0) {
    console.warn('⚠️ [order] Rejected — empty request body');
    return res.status(400).json({ error: 'Order data is required in the request body' });
  }

  try {
    const message = formatOrderMessage(order);
    console.log(`📤 [order] Sending order #${order.orderId || '?'} to group ${GROUP_ID}...`);
    const startedAt = Date.now();
    const result = await sendToGroup(message);
    const durationMs = Date.now() - startedAt;
    console.log(`📬 [order] sendText result (${durationMs}ms):`, JSON.stringify(result));

    // open-wa returns a message id on success; false/error strings mean failure
    if (result === false || (typeof result === 'string' && !result.includes('@'))) {
      console.error(`❌ [order] Send failed — unexpected result: ${result}`);
      return res.status(500).json({ error: 'WhatsApp refused the message', result });
    }

    console.log(`✅ [order] Order #${order.orderId || '?'} delivered to ${GROUP_ID}`);
    res.json({ success: true, sentTo: GROUP_ID, messageId: result });
  } catch (err) {
    console.error(`❌ [order] Failed to send order to group ${GROUP_ID} (code: ${err.code || '?'}, outcome: ${err.outcome || '?'}):`, err.message);
    if (err.cause) console.error('   ↳ cause:', err.cause);
    res.status(500).json({
      error: 'Failed to send order to WhatsApp group',
      code: err.code,
      outcome: err.outcome,
      details: err.message || String(err),
    });
  }
});

app.listen(PORT, () => {
  console.log(`✅ Order server listening on http://localhost:${PORT}`);
  console.log(`🔑 WhatsApp login page: http://localhost:${PORT}/qr`);
  if (!GROUP_ID) {
    console.warn('⚠️  GROUP_ID is not set. Call GET /groups to find your group ID, then add it to .env');
  }
});

// --- Start the WhatsApp client ---
wa.create({
  sessionId: SESSION_ID,
  multiDevice: true,
  headless: true,
  qrTimeout: 0, // wait forever for QR scan
  authTimeout: 0,
})
  .then((c) => {
    client = c;
    waStatus = 'ready';
    latestQr = null;
    console.log('✅ WhatsApp connected');

    // Track connection state so /status reflects reality after long idle periods
    client.onStateChanged((state) => {
      console.log(`🔔 [wa] Connection state changed: ${state}`);
      waStatus = state === 'CONNECTED' ? 'ready' : 'disconnected';
    });
  })
  .catch((err) => {
    waStatus = 'error';
    console.error('Failed to start WhatsApp client:', err);
  });
