import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import dotenv from "dotenv";

import graphRoutes from "./routes/graph.routes.js";
import authRoutes from "./routes/auth.routes.js";
import adminRoutes from "./routes/admin.routes.js";
import { verifyConnectivity, closeDriver } from "./neo4j.js";

dotenv.config();

const PORT = process.env.PORT || 4000;

const app = express();

/* ---- CORS: only allow the local Vite/CRA dev servers ----
   credentials:true is required so the browser sends/receives the auth cookie;
   it also forces an explicit origin (never "*"), which the allow-list provides. */
const ALLOWED_ORIGINS = ["http://localhost:5173", "http://localhost:3000"];
app.use(
  cors({
    credentials: true,
    origin(origin, callback) {
      // allow same-origin / curl / server-to-server (no Origin header)
      if (!origin || ALLOWED_ORIGINS.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error(`CORS blocked for origin: ${origin}`));
    },
  })
);

app.use(express.json());
app.use(cookieParser());

/* ---- Routes ---- */
app.use("/api/auth", authRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api", graphRoutes);

/* ---- 404 + error handlers ---- */
app.use((req, res) => {
  res.status(404).json({ error: "Not found" });
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error("[server] unhandled error:", err.message);
  res.status(500).json({ error: "Internal server error" });
});

/* ---- Boot ---- */
const server = app.listen(PORT, async () => {
  console.log(`[server] API listening on http://localhost:${PORT}`);
  try {
    await verifyConnectivity();
    console.log("[server] Neo4j connection verified");
  } catch (err) {
    console.warn(
      "[server] WARNING: could not reach Neo4j yet. Is the container up? " +
        "Run `docker compose up -d`. Details:",
      err.message
    );
  }
});

/* ---- Graceful shutdown ---- */
async function shutdown(signal) {
  console.log(`\n[server] ${signal} received, shutting down…`);
  server.close(async () => {
    await closeDriver();
    process.exit(0);
  });
}
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
