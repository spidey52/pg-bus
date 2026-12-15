// `bun run db:generate` writes a migration for a change in src/db/schema.ts (no database needed);
// `bun run db:migrate` applies them to DATABASE_URL. Drizzle's defaults: tables in `public`, the log in `drizzle`.
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./src/db/migrations",
});
