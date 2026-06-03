/* User data-access helpers (:User nodes in Neo4j).
   Passwords are stored as bcrypt hashes; the hash never leaves this layer
   except where explicitly needed for verification. */
import bcrypt from "bcryptjs";
import { v4 as uuid } from "uuid";

export const ROLES = ["viewer", "admin", "superadmin"];

/* Strip sensitive fields before returning a user to the client. */
export function publicUser(props) {
  if (!props) return null;
  return {
    id: props.id,
    email: props.email,
    name: props.name,
    role: props.role,
  };
}

export async function findUserByEmail(session, email) {
  const result = await session.run(
    `MATCH (u:User { email: $email })
     WHERE coalesce(u.isDeleted, false) = false
     RETURN u`,
    { email: (email || "").toLowerCase().trim() }
  );
  return result.records.length ? result.records[0].get("u").properties : null;
}

export async function findUserById(session, id) {
  const result = await session.run(
    `MATCH (u:User { id: $id })
     WHERE coalesce(u.isDeleted, false) = false
     RETURN u`,
    { id }
  );
  return result.records.length ? result.records[0].get("u").properties : null;
}

export async function verifyPassword(plain, hash) {
  if (!hash) return false;
  return bcrypt.compare(plain, hash);
}

/* Create a user (used by seed-users and, in Phase 2, by Super Admin). */
export async function createUser(session, { email, password, name, role }) {
  const now = new Date().toISOString();
  const passwordHash = await bcrypt.hash(password, 10);
  const result = await session.run(
    `
    CREATE (u:User {
      id: $id, email: $email, name: $name, role: $role,
      passwordHash: $passwordHash,
      createdAt: $now, updatedAt: $now, isDeleted: false
    })
    RETURN u
    `,
    {
      id: uuid(),
      email: email.toLowerCase().trim(),
      name: name || email,
      role: ROLES.includes(role) ? role : "viewer",
      passwordHash,
      now,
    }
  );
  return result.records[0].get("u").properties;
}
