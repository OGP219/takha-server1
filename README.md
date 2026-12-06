# Room server (free hosting)

A tiny Node.js WebSocket server. It only creates rooms, hands out room codes and relays
messages, so it needs almost no CPU and fits on a free plan.

## Deploy on Render (free)

1. Put this project on GitHub (the whole project, or just the `server` folder).
2. Go to https://render.com -> **New +** -> **Web Service** -> pick your repo.
3. Settings:
   - **Root Directory:** `server`  (leave empty if the repo contains only the server files)
   - **Runtime:** Node
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** Free
4. Click **Create Web Service**. When it says "Live", copy the URL, e.g.
   `https://zombie-rooms.onrender.com`.
5. In Godot open `scripts/net.gd` and set
   `DEFAULT_SERVER_URL := "wss://zombie-rooms.onrender.com"` (`https` becomes `wss`).
   Or type it in the game under **Server settings**.

Free-plan notes (checked Dec 2026):
- The server sleeps after 15 minutes with no traffic and takes about a minute to wake up.
  The game retries automatically and shows "Waking up the free server...".
- While people are playing, WebSocket traffic keeps it awake.
- Free instances get 750 hours per month, enough for one always-on service.

## Run locally to test

```
cd server
npm install
npm start          # listens on ws://localhost:8080
npm test           # automated check of rooms, relay, host migration
```
In the game, set the server address to `ws://localhost:8080`.
(Android phones can't use "localhost": use your PC's LAN IP, e.g. `ws://192.168.1.20:8080`.)

## Other free hosts
Anything that runs Node and supports WebSockets works (Koyeb, Fly.io free allowance, a home PC
or Raspberry Pi with a tunnel...). Only requirement: it must provide the `PORT` env variable
or you set it. Optional env vars: `MAX_PLAYERS` (default 8), `MAX_ROOMS` (default 300).
