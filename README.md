# MoneyMap AI

MoneyMap now supports:

- Expo Android app wrapper (`expo-app/`) linked to `mutahbn`
- backend with **real Postgres storage** (`backend/server.js`)
- short-lived access tokens + refresh-token rotation
- strict backend validation for full app state payloads
- EAS profiles for Play internal testing (`expo-app/eas.json`)

## Expo / EAS linkage

- owner: `mutahbn`
- slug: `moneymap-ai`
- project id: `976a959e-81e7-4d91-9ca3-5f5b01994827`

Verify any time:

```bash
cd expo-app
npx eas project:info
```

## Backend (Postgres or Supabase Postgres)

### 1) Configure env

Copy and edit:

```bash
copy backend\.env.example backend\.env
```

Required fields:

- `DATABASE_URL` (Postgres connection string)
- `JWT_SECRET`
- optional `DB_SSL` (`false` for local non-SSL postgres)

Supabase Postgres works by using its pooled connection URL as `DATABASE_URL`.
Schema reference: `backend/schema.sql`

### 2) Start backend

```bash
npm install
npm run backend
```

Server runs on `http://localhost:4000`.

### 3) API endpoints

- `GET /api/health`
- `POST /api/auth/signup`
- `POST /api/auth/login`
- `POST /api/auth/refresh`
- `POST /api/auth/logout`
- `GET /api/state`
- `PUT /api/state`
- `GET /api/coach/messages`
- `POST /api/coach/stream` (real-time token streaming)
- `GET /app` (serves web app)

## Auth model

- Access token: JWT (default 15m)
- Refresh token: DB-backed, hashed, revocable, rotating
- On refresh:
  - previous refresh token is revoked
  - a new refresh token is issued
- Web app auto-refreshes access token on `401`

## Full payload validation

`PUT /api/state` validates the entire state shape with Zod:

- profile, goals, transactions, subscriptions, debts, hustle, streak, coach, route, strategy
- numeric bounds, enum checks, array limits
- invalid payloads are rejected with `400`

## Real-time AI Coach

- Chat history persists in Postgres tables:
  - `coach_threads`
  - `coach_messages`
- The Coach UI streams tokens from backend endpoint `POST /api/coach/stream`.
- If `OPENAI_API_KEY` is set, backend uses OpenAI model streaming (`OPENAI_MODEL`).
- If no key is set, backend falls back to deterministic local coaching text so the app still functions.

## Expo app (physical device + emulator)

`expo-app/App.tsx` resolves backend URL as:

1. `expo.extra.backendUrl` from `app.json` (if not `auto`)
2. auto-detect LAN host from Expo debugger host and use `http://<host>:4000` (best for physical devices)
3. fallback `http://10.0.2.2:4000` (Android emulator)

Current `app.json` uses:

```json
"extra": { "backendUrl": "auto" }
```

This means physical devices auto-use your Expo LAN host (`http://<your-lan-ip>:4000`) when possible.

### Run Expo

```bash
cd expo-app
npm install
npm run android
```

## EAS build profiles (Play internal ready)

`expo-app/eas.json` includes:

- `development`
- `preview`
- `production` (AAB)
- `play-internal` (extends production, AAB, internal track submit profile)

### Build command (cloud, Android AAB)

From repo root:

```bash
npm run expo:eas:build:play-internal
```

### Submit command (Play internal track)

```bash
npm run expo:eas:submit:play-internal
```

### First-time EAS credentials step

The first cloud build needs Android keystore setup once (interactive):

```bash
cd expo-app
npx eas build --platform android --profile play-internal
```

Then future CI/non-interactive builds can use:

```bash
cd expo-app
npx eas build --platform android --profile play-internal --non-interactive --no-wait
```

## Optional Capacitor wrapper

The Capacitor Android project remains available:

```bash
npm run sync
npm run open:android
```

---

Made with [Cursor](https://cursor.com).
