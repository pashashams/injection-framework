import neo4j from "neo4j-driver";
import dotenv from "dotenv";

dotenv.config();

const URI = process.env.NEO4J_URI || "bolt://localhost:7687";
const USER = process.env.NEO4J_USER || "neo4j";
const PASSWORD = process.env.NEO4J_PASSWORD || "injection123456";

/* A single shared driver instance for the whole process.
   The driver is thread-safe and manages its own connection pool — you create
   one per application, not one per request. Sessions are short-lived and are
   opened/closed per query (see getSession + the controllers). */
let driver;

export function getDriver() {
  if (!driver) {
    driver = neo4j.driver(URI, neo4j.auth.basic(USER, PASSWORD), {
      // Fail fast-ish instead of hanging forever if Neo4j is down.
      connectionAcquisitionTimeout: 10000,
    });
    console.log(`[neo4j] driver created for ${URI}`);
  }
  return driver;
}

/* Open a new session. Always close it in a finally block. */
export function getSession() {
  return getDriver().session();
}

/* Verify the database is reachable (used by the health endpoint and on boot). */
export async function verifyConnectivity() {
  const d = getDriver();
  await d.verifyConnectivity();
  return true;
}

/* Gracefully close the driver on shutdown. */
export async function closeDriver() {
  if (driver) {
    await driver.close();
    driver = undefined;
    console.log("[neo4j] driver closed");
  }
}

/* neo4j returns Integer objects for numbers; this safely converts them. */
export function toNumber(value) {
  if (value == null) return value;
  if (neo4j.isInt(value)) return value.toNumber();
  return value;
}
