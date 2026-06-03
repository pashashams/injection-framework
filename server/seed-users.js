/* Seed script for the auth layer.

   - Creates uniqueness constraints on :User(email), :User(id) and :GraphNode(id).
   - Creates one Super Admin from env (SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD).

   Idempotent: re-running won't duplicate the admin (it checks first) and the
   constraint creation uses IF NOT EXISTS. Run with `npm run seed:users`. */
import dotenv from "dotenv";
import { getSession, closeDriver } from "./neo4j.js";
import { findUserByEmail, createUser } from "./lib/users.js";

dotenv.config();

const ADMIN_EMAIL = process.env.SEED_ADMIN_EMAIL || "admin@injection.local";
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD || "changeme123";
const ADMIN_NAME = process.env.SEED_ADMIN_NAME || "Super Admin";

async function ensureConstraints(session) {
  console.log("[seed:users] ensuring constraints…");
  await session.run(
    "CREATE CONSTRAINT user_email_unique IF NOT EXISTS FOR (u:User) REQUIRE u.email IS UNIQUE"
  );
  await session.run(
    "CREATE CONSTRAINT user_id_unique IF NOT EXISTS FOR (u:User) REQUIRE u.id IS UNIQUE"
  );
  await session.run(
    "CREATE CONSTRAINT graphnode_id_unique IF NOT EXISTS FOR (n:GraphNode) REQUIRE n.id IS UNIQUE"
  );
}

async function seedUsers() {
  const session = getSession();
  try {
    await ensureConstraints(session);

    const existing = await findUserByEmail(session, ADMIN_EMAIL);
    if (existing) {
      console.log(`[seed:users] Super Admin already exists: ${ADMIN_EMAIL} (role=${existing.role})`);
    } else {
      await createUser(session, {
        email: ADMIN_EMAIL,
        password: ADMIN_PASSWORD,
        name: ADMIN_NAME,
        role: "superadmin",
      });
      console.log(`[seed:users] created Super Admin: ${ADMIN_EMAIL}`);
      console.log(`[seed:users] password: ${ADMIN_PASSWORD}  (change it after first login)`);
    }

    console.log("[seed:users] done ✓");
  } catch (err) {
    console.error("[seed:users] FAILED:", err.message);
    process.exitCode = 1;
  } finally {
    await session.close();
    await closeDriver();
  }
}

seedUsers();
