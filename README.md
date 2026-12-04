# Zalo Order Desk

A local web dashboard that runs a `zca-js` listener for one Zalo group, records orders in a strict format, and exports `.xlsx` reports. Keep the Node.js server running for continuous monitoring.

## Order format

Send one item per line using this exact five-field format. Multiple items may be included in one message, one per line:

```text
Khoa - Phòng - Tên - Món - SL
Nội tổng hợp - P.203 - Nguyễn Văn An - Cơm gà - 1
Nội tổng hợp - P.203 - Nguyễn Văn An - Trà đào - 2
```

The order includes department, room, customer name, item, and quantity. Each non-empty line is processed independently; successfully recorded lines receive a heart reaction on their containing message. If a message does not match the order format, the bot does not reply and reacts with a crying face. If a correctly formatted order cannot be recorded or changed, the bot replies with the reason. To change an order, reply to the original hearted order with the same five fields and updated quantity. To cancel, reply to the order message and send `huy`, `hủy`, or `huỷ`; if that message contains multiple order lines, all of its recorded lines are canceled. Sending the same item again without replying will not change the existing order. Use `!chotdon` in the configured group to create an Excel file. `!donhang` reports the current counts.

## Setup

1. Install Node.js 20 or later.
2. Run `npm install`.
3. Copy `.env.example` to `.env` and set `MONGODB_URI`, `MONGODB_DB`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, and `ADMIN_SESSION_SECRET`. Use an admin password with at least 8 characters and a random session secret with at least 32 characters. The dashboard supports one admin account.
5. Run `npm start`. This builds the React + Tailwind dashboard and starts the local server. Open <http://127.0.0.1:3000>, sign in with the admin credentials, then click **Chạy bot**.
6. On first run, scan the QR shown on the page. The page updates when login succeeds. The local Zalo session is stored under `data/zalo-session.json` and refreshed while the process runs; later starts try to restore it and only ask for a new QR if the session expired.
7. Leave the Node.js server running and avoid opening the same account in Zalo Web while the listener is active; Zalo may close the competing web listener. The dashboard may be closed and reopened while the server remains running. Click **Xuất Excel** or send `!chotdon`; files are written under `exports/`.

The dashboard listens on `127.0.0.1` only so the login QR and bot controls are local to this computer.

## Notes

- `zca-js` is an unofficial personal-account integration that simulates Zalo Web. It may stop working when Zalo changes its web client, and its maintainers warn that using it can put an account at risk. Use a dedicated account if appropriate and review the library's current terms and risks.
- The app does not backfill messages sent before it starts. Run it continuously while orders are being placed.
- Orders, processed message IDs, and messages that were not accepted or could not be hearted are stored in MongoDB (`orders`, `processed_messages`, and `unrecorded_messages` collections). The Excel export has a `Chưa được thả tim` sheet with the original message, rejected line, sender, and reason. On first connection, existing data from `data/orders.json` is copied into MongoDB if the order collections are empty. The Zalo login session and selected group setting remain local in `data/`.
- Choose the target Zalo group from the **Bot Zalo** page after starting the bot; the selection is saved locally in `data/settings.json`.
- Each new message line has a unique Zalo message ID to prevent duplicate processing. Commands are only honored in the configured group.
- The session file contains login credentials and must remain private. It is ignored by Git.
