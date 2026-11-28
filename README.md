# WhatsApp Order Bot

Express server that receives restaurant order data and forwards it to a WhatsApp group using [open-wa](https://github.com/open-wa/wa-automate-nodejs).

## Requirements

- **Node.js** 18+ (tested on v26)
- **zstd** — required by open-wa for session storage. Install on Windows:
  ```
  winget install -e --id Meta.Zstandard
  ```
  Then **open a new terminal** (or restart VS Code) so it is on your PATH.
  If your terminal still can't find it, set `ZSTD_DIR` in `.env` to the folder containing `zstd.exe`.
- An internet connection on first run (open-wa downloads its own Chrome build).

## Setup

1. Install dependencies:
   ```
   npm install
   ```
2. Copy `.env.example` to `.env` and fill it in:

   | Variable | Description |
   |---|---|
   | `PORT` | Express port (default `3000`) |
   | `GROUP_ID` | WhatsApp group to send orders to, e.g. `120363415114882838@g.us` |
   | `ZSTD_DIR` | Optional — folder containing `zstd.exe` if it's not on PATH |

3. Start the server:
   ```
   npm start
   ```
   For development with auto-reload:
   ```
   npm run dev
   ```
   (nodemon is configured via `nodemon.json` to ignore open-wa session files — without that it restarts in an endless loop.)

4. **Log in to WhatsApp**: open http://localhost:3000/qr in your browser and scan the QR code with your phone (**WhatsApp → Linked Devices → Link a Device**). The page shows ✅ when connected. The login is saved to `ORDER_BOT.data.json`, so you only scan once.

5. **Find your group ID** (first time only): open http://localhost:3000/groups, copy the ID of your group, put it in `.env` as `GROUP_ID`, and restart the server.

## API

### `POST /order`

Send order data as JSON (all fields optional — missing ones show as `-`):

```json
{
  "orderId": "1024",
  "status": "New Order",
  "orderType": "Branch Pickup",
  "branch": "Nasr City",
  "customerPhone": "+201001234567",
  "total": "350",
  "orderDate": "2026-11-28 14:30",
  "createdBy": "Cashier 1"
}
```

Success response:

```json
{ "success": true, "sentTo": "<group id>", "messageId": "..." }
```

Error responses:
- `503` — WhatsApp not connected yet (server just started or disconnected). Retry after a few seconds.
- `400` — empty request body.
- `500` — send failed; response includes `code`, `outcome` and `details`. `outcome: "unknown"` means the message *may* have been sent — check the chat before retrying.

If a send fails because the idle WhatsApp Web session got disconnected, the server automatically refreshes the session and retries once.

Example with curl (CMD):

```
curl -X POST http://localhost:3000/order -H "Content-Type: application/json" -d "{\"orderId\":\"1024\",\"orderType\":\"Branch Pickup\",\"branch\":\"Nasr City\",\"customerPhone\":\"+201001234567\",\"total\":\"350\",\"createdBy\":\"Cashier 1\"}"
```

### `GET /qr`

Browser login page — shows the QR code and auto-updates until connected.

### `GET /status`

WhatsApp connection state: `starting` | `qr` | `ready` | `disconnected` | `error`.
Wait for `ready` before posting orders.

### `GET /groups`

Lists all WhatsApp groups with their IDs — use it to find `GROUP_ID`.

### `GET /health`

Health check (includes WhatsApp status).

## Troubleshooting

| Problem | Fix |
|---|---|
| `Can not access zstd!` on startup | Install zstd (see Requirements) or set `ZSTD_DIR` in `.env` |
| Always `{"status":"starting"}` | If using nodemon, make sure `nodemon.json` exists (it stops restart loops caused by session file writes) — or just use `npm start` |
| `sendText could not confirm the result` | WhatsApp Web idle-disconnected; the server now auto-refreshes and retries. Check `/status` |
| Orders rejected with 503 | Server just started — wait ~20s for `✅ WhatsApp connected` in the logs |
| Need to log in again | Delete `ORDER_BOT.data.json` and restart, then scan at `/qr` |

## Files

- `index.js` — the whole server (Express + open-wa)
- `.env` — configuration (never commit this)
- `nodemon.json` — dev watcher config (ignores session files)
- `ORDER_BOT.data.json` — saved WhatsApp login session (auto-generated, never commit)

