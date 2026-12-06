// Synthetic schema for offline CLI compatibility checks; never a live migration.
import { integer, pgTable, text } from "drizzle-orm/pg-core";

export const securityFixture = pgTable("security_fixture", {
  id: integer("id").primaryKey(),
  label: text("label").notNull(),
});
