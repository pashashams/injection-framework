# Injection Framework — React (Vite, JS) + Express + Neo4j

An interactive "Injection Framework" graph. The React frontend (Vite, JavaScript)
renders the graph and now loads its data from an Express API backed by a Neo4j
graph database, instead of a hardcoded object.

```
React Vite Frontend  ──fetch()──▶  Node/Express API  ──neo4j-driver──▶  Neo4j
```

The frontend keeps everything it had before: EN/FA language toggle, RTL Persian,
dark/light theme, expandable heads, clickable nodes, the node detail panel,
expand-all / collapse-all, and reset. The static graph object is kept inside the
app **only as an offline fallback** — the live data comes from `GET /api/graph`.

## Project structure

```
injection-framework/
  docker-compose.yml          # Neo4j container
  package.json                # frontend + backend deps & scripts
  index.html
  vite.config.js
  .env.local                  # VITE_API_URL for the frontend
  .gitignore
  server/
    .env.example              # copy to .env
    .env                      # local credentials (not for production)
    index.js                  # Express app + CORS + boot
    neo4j.js                  # driver singleton + session helpers
    seed.js                   # seeds the real graph data into Neo4j
    controllers/
      graph.controller.js     # all endpoint handlers (parameterized Cypher)
    routes/
      graph.routes.js         # route definitions
  src/
    main.jsx
    App.jsx
    InjectionGraph.jsx        # the graph component (now data-driven)
    graph-seed-data.js        # single source of truth: DATA / HEAD_IDS / HEAD_ANGLES
    styles.css
    api/
      graphApi.js             # fetch helpers (getGraph, etc.)
```

`src/graph-seed-data.js` is imported by **both** the frontend (fallback + layout
constants) and `server/seed.js` (what gets written to Neo4j), so there is exactly
one copy of the graph data.

## Prerequisites

- Node.js 18+ (`node -v`)
- Docker Desktop (for the Neo4j container)

## Install

```bash
npm install
```

This installs both the frontend (react, react-dom, vite, lucide-react) and the
backend (express, cors, dotenv, neo4j-driver) plus dev tools (nodemon, concurrently).

## Run everything

### Initial setup (first time only)

```bash
docker compose up -d                 # 1. start Neo4j (first run pulls the image)
npm install                          # 2. install dependencies
cp server/.env.example server/.env   # 3. backend credentials (already included here)
npm run seed                         # 4. load the initial graph into Neo4j (create-only)
npm run seed:users                   # 5. create the Super Admin login
npm run dev:full                     # 6. API on :4000 + frontend on :5173
```

### Daily run (every time after that)

```bash
docker compose up -d
npm run dev:full
```

**Do NOT run `npm run seed` on every start.** It isn't needed after the first
setup, and although it is now safe (create-only — see below), the daily flow is
just `docker compose up -d` + `npm run dev:full`.

Then open the app:

```
http://localhost:5173
```

## Seeding & persistence (IMPORTANT)

Admin edits are written to Neo4j and must survive restarts and re-seeds. The seed
commands are therefore split:

| Command | Behavior |
| --- | --- |
| `npm run seed` | **Safe / idempotent / initial-only.** Never deletes anything. Uses `ON CREATE SET`, so it only fills in nodes/relationships that don't exist yet. Existing records — including Admin edits, Admin-created nodes/links, and **soft-deleted** items — are left completely untouched. New entries added to `src/graph-seed-data.js` are created. |
| `npm run seed:reset` | **DESTRUCTIVE.** Wipes all `:GraphNode` (and `:AINode`) data and rebuilds from the seed file. Admin edits are lost. Use only when you intentionally want a clean slate. |
| `npm run seed:users` | Creates the Super Admin **only if it doesn't already exist**. Never resets existing users, roles, passwords, or `isDeleted` flags. |

So `npm run seed` can be re-run any time without overwriting Admin changes; a soft-deleted
node stays hidden, and an edited title/description/content/tags/etc. is preserved.

## Admin editing & auth

Sign in (button in the top controls) as the seeded Super Admin
(`SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` in `server/.env`, default
`admin@injection.local` / `changeme123`), then toggle **Edit Mode** to add/edit/
soft-delete nodes and relationships. All writes are authorized **server-side**
(JWT httpOnly cookie + CSRF), persisted to Neo4j, audited (`:AuditLog`), and
shown to all viewers after refresh. Roles: `viewer` / `admin` / `superadmin`.

## Test the backend

```
http://localhost:4000/api/health     →  { "status": "ok", "database": "connected" }
http://localhost:4000/api/graph       →  { "data": { ... }, "headIds": [...], "headAngles": {...} }
```

Other endpoints:

```
# public reads (soft-deleted records excluded)
GET  /api/nodes/:id            →  { node, children, parents, connected }
GET  /api/nodes/:id/children   →  { children: [...] }   (ordered)

# auth
POST /api/auth/login           →  sets httpOnly JWT + CSRF cookies
GET  /api/auth/me              →  current user (or 401)
POST /api/auth/logout          →  clears cookies

# graph writes — require admin/superadmin (cookie + CSRF) → 401/403 otherwise
POST   /api/graph/nodes              PATCH /api/graph/nodes/:id          DELETE /api/graph/nodes/:id
POST   /api/graph/relationships      PATCH /api/graph/relationships/:id  DELETE /api/graph/relationships/:id
```

## Inspect Neo4j Browser

Open `http://localhost:7474`, log in with:

```
username: neo4j
password: injection123456
```

Then run:

```cypher
MATCH (n:GraphNode) RETURN n LIMIT 25;
```

Useful queries:

```cypher
// the four heads under the framework, in order
MATCH (:Framework)-[r:HAS_HEAD]->(h) RETURN h.id, r.order ORDER BY r.order;

// investor sub-branch children
MATCH (:GraphNode {id:"investor"})-[r:HAS_BRANCH]->(c) RETURN c.id, r.order ORDER BY r.order;
```

## How to extend later

Add a node, then attach it to a parent with an order:

```bash
# create the node
curl -X POST http://localhost:4000/api/nodes \
  -H "Content-Type: application/json" \
  -d '{"id":"new-node-id","title":"New Node","category":"Talent Injection","type":"child","description":"...","whyItMatters":"...","examples":["Example 1","Example 2"]}'

# attach it under "talent" as a branch at position 99
curl -X POST http://localhost:4000/api/relationships \
  -H "Content-Type: application/json" \
  -d '{"sourceId":"talent","targetId":"new-node-id","type":"HAS_BRANCH","order":99}'
```

Refresh the app and the new node appears under its parent (order controls fan
position). To make a change permanent in the seed, also add it to
`src/graph-seed-data.js`.

For a brand-new head, add it to `framework.children`, give it an entry in
`HEAD_ANGLES`, and add an icon in the `ICONS` map inside `InjectionGraph.jsx`.

## Notes

- Credentials in `server/.env` are for local development only — do not commit real
  secrets or reuse this password in production.
- If the app shows "Couldn't load the graph", the API or Neo4j isn't running. Start
  Neo4j (`docker compose up -d`), run `npm run seed`, start `npm run server`, then
  click **Retry**.
- Persian localization currently lives in the frontend and is applied on top of the
  English data returned by the API, exactly as before.
