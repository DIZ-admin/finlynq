import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import pg from "pg";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { sql } from "drizzle-orm";

// Never consume DATABASE_URL or use the opt-in shared-database fixtures.
// Only this suite's disposable container can be connected to or stopped.
const state = vi.hoisted(() => ({ beforeInsert: undefined as (() => Promise<void>) | undefined }));
vi.mock("@/lib/diagnostics/log", () => ({ instrumentPool: () => {} }));
vi.mock("@/lib/securities/resolve", () => ({
  resolveOrCreateSecurity: async () => {
    // With a null DEK the real resolver returns null. This seam commits a
    // second connection's winner precisely between our SELECT and INSERT.
    const hook = state.beforeInsert;
    state.beforeInsert = undefined;
    if (hook) await hook();
    return null;
  },
}));

import { db, PostgresAdapter, resetDb, setAdapter, withDbTransaction } from "@/db";
import { backfillInvestmentAccount, getOrCreateCashHolding } from "@/lib/investment-account";

const IMAGE = "postgres:16.16-alpine@sha256:f2f98726820d0342055351c6e9d36e705f5bfffb3dd53ff556325114b08afb6d";
const identity = randomUUID().replaceAll("-", "");
const databaseName = `cash_test_${identity}`;
const databaseUser = `cash_${identity.slice(0, 16)}`;
const databasePassword = randomUUID(); // ephemeral fixture only; never printed
let endpoint = "";
const docker = (...args: string[]) => execFileSync("docker", endpoint ? ["--host", endpoint, ...args] : args, {
  encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"],
  // Ignore inherited remote contexts/DOCKER_HOST/TLS settings. Discovery uses
  // the saved context; every subsequent command explicitly pins a local socket.
  env: { NODE_ENV: "test", PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
    POSTGRES_PASSWORD: databasePassword },
}).trim();
let container = ""; // preassigned unique NAME, retained until cleanup succeeds
let pool: pg.Pool | undefined;
let adapter: PostgresAdapter | undefined;

function assertFixtureIdentity(server: { database: string; role: string; cluster: string }) {
  if (server.database !== databaseName || server.role !== databaseUser || server.cluster !== identity) {
    throw new Error("disposable PostgreSQL identity mismatch; refusing DDL");
  }
}

describe("disposable database identity gate", () => {
  it.each(["database", "role", "cluster"])("rejects a different %s before DDL", (key) => {
    const expected = { database: databaseName, role: databaseUser, cluster: identity };
    expect(() => assertFixtureIdentity(expected)).not.toThrow();
    expect(() => assertFixtureIdentity({ ...expected, [key]: "not-this-fixture" })).toThrow("refusing DDL");
  });
});

async function cleanup() {
  const currentAdapter = adapter;
  const currentPool = pool;
  adapter = undefined;
  pool = undefined;
  try {
    await currentAdapter?.close();
  } finally {
    try {
      await currentPool?.end();
    } finally {
      resetDb();
      if (container) {
        let owner: string;
        try {
          owner = docker("inspect", "--format", '{{index .Config.Labels "finlynq.test-id"}}', container);
        } catch (error) {
          // Creation may still be in flight after a CLI timeout. Retain the
          // name for afterAll retries; absence is not confirmed cleanup.
          if (/No such (?:object|container)/i.test(String(error))) return;
          throw error;
        }
        if (owner !== identity) throw new Error("refusing to stop a non-owned test container");
        try { docker("stop", "--time", "2", container); }
        catch { docker("rm", "--force", container); }
        container = "";
      }
    }
  }
}

describe.runIf(process.env.FINLYNQ_CASH_PG_TEST === "1")("cash sleeves on disposable PostgreSQL", () => {
  beforeAll(async () => {
    try {
      endpoint = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}");
      if (!endpoint.startsWith("unix:///") || !statSync(endpoint.slice(7)).isSocket()) {
        throw new Error("disposable database requires a local Docker Unix socket");
      }
      container = `finlynq-cash-${identity}`; // cleanup survives a timed-out run
      const id = docker("run", "--detach", "--rm", "--name", container,
        "--label", "finlynq.scope=synthetic-cash-test", "--label", `finlynq.test-id=${identity}`,
        "--tmpfs", "/var/lib/postgresql/data", "--publish", "127.0.0.1::5432",
        "--env", "POSTGRES_PASSWORD", "--env", `POSTGRES_USER=${databaseUser}`,
        "--env", `POSTGRES_DB=${databaseName}`, IMAGE, "postgres", "-c", `cluster_name=${identity}`);
      if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("invalid disposable container id");
      const binding = docker("port", container, "5432/tcp");
      const port = /^127\.0\.0\.1:(\d+)$/.exec(binding)?.[1];
      if (!port) throw new Error("disposable database must bind loopback only");
      const url = `postgresql://${databaseUser}:${databasePassword}@127.0.0.1:${port}/${databaseName}`;
      pool = new pg.Pool({ connectionString: url, connectionTimeoutMillis: 1_000, query_timeout: 5_000 });
      let ready = false;
      for (let attempt = 0; attempt < 80; attempt++) {
        try { await pool.query("SELECT 1"); ready = true; break; }
        catch { await new Promise((resolve) => setTimeout(resolve, 250)); }
      }
      if (!ready) throw new Error("disposable PostgreSQL did not become ready");
      // Gate all DDL on this run's database, role AND server identity. A local
      // socket can itself be forwarded; a loopback port alone is not identity.
      const { rows: [server] } = await pool.query(`SELECT current_database() AS database,
        current_user AS role, current_setting('cluster_name') AS cluster`);
      assertFixtureIdentity(server);
      // Minimal synthetic schema for the real helper's queries, including
      // PostgreSQL's real partial unique index and holding/account pairing.
      await pool.query(`
        CREATE TABLE accounts (id integer PRIMARY KEY, user_id text NOT NULL,
          currency text NOT NULL, note text NOT NULL DEFAULT 'before');
        CREATE TABLE portfolio_holdings (id serial PRIMARY KEY, user_id text NOT NULL,
          account_id integer REFERENCES accounts(id), security_id integer,
          currency text NOT NULL DEFAULT 'CAD', is_crypto integer DEFAULT 0,
          is_cash boolean NOT NULL DEFAULT false, note text DEFAULT '',
          name_ct text, name_lookup text, symbol_ct text, symbol_lookup text);
        CREATE UNIQUE INDEX portfolio_holdings_one_cash_per_account_currency
          ON portfolio_holdings(user_id, account_id, currency) WHERE is_cash = true;
        CREATE UNIQUE INDEX portfolio_holdings_user_account_lookup_uniq
          ON portfolio_holdings(user_id, account_id, name_lookup)
          WHERE name_lookup IS NOT NULL AND account_id IS NOT NULL;
        CREATE TABLE holding_accounts (holding_id integer NOT NULL REFERENCES portfolio_holdings(id) ON DELETE CASCADE,
          account_id integer NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, user_id text NOT NULL,
          qty double precision NOT NULL DEFAULT 0, cost_basis double precision NOT NULL DEFAULT 0,
          is_primary boolean NOT NULL DEFAULT false,
          created_at timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (holding_id, account_id));
        CREATE TABLE transactions (id serial PRIMARY KEY, user_id text NOT NULL,
          account_id integer REFERENCES accounts(id), portfolio_holding_id integer
          REFERENCES portfolio_holdings(id), updated_at timestamptz DEFAULT now());
      `);
      adapter = new PostgresAdapter();
      await adapter.initialize({ dialect: "postgres", postgres: { connectionString: url, userId: "fixture" } });
      setAdapter(adapter);
    } catch (error) {
      await cleanup();
      throw error;
    }
  }, 180_000);
  afterAll(async () => {
    for (let attempt = 0; attempt < 4; attempt++) {
      await cleanup();
      if (!container) return;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    // Do not silently claim cleanup for a possibly late daemon create. Keep
    // the exact handle in the failure for operator reconciliation, no secrets.
    throw new Error(`disposable container cleanup unconfirmed: ${container}`);
  }, 30_000);
  beforeEach(async () => {
    state.beforeInsert = undefined;
    await pool!.query("TRUNCATE transactions, holding_accounts, portfolio_holdings, accounts RESTART IDENTITY");
    await pool!.query("INSERT INTO accounts(id,user_id,currency) VALUES (1,'fixture','CAD')");
  });

  it("reuses a currency-coded explicit cash sleeve on repeated repair/edit", async () => {
    const { rows } = await pool!.query(`INSERT INTO portfolio_holdings
      (user_id,account_id,currency,is_cash,symbol_ct) VALUES
      ('fixture',1,'CAD',true,'synthetic-encrypted-CAD') RETURNING id`);
    const winner = rows[0].id;
    await pool!.query("INSERT INTO transactions(user_id,account_id) VALUES ('fixture',1)");
    await withDbTransaction(async () => {
      await db.execute(sql`UPDATE accounts SET note = 'renamed' WHERE id = 1`);
      expect((await backfillInvestmentAccount("fixture", 1, null)).cashHoldingId).toBe(winner);
      expect((await backfillInvestmentAccount("fixture", 1, null)).reassignedCount).toBe(0);
    });
    expect((await pool!.query("SELECT note FROM accounts WHERE id=1")).rows[0].note).toBe("renamed");
    expect((await pool!.query("SELECT portfolio_holding_id FROM transactions")).rows[0].portfolio_holding_id).toBe(winner);
    expect((await pool!.query("SELECT count(*) FROM portfolio_holdings")).rows[0].count).toBe("1");
  });

  it.each([
    { scope: "user", user: "other", account: 1, currency: "CAD" },
    { scope: "account", user: "fixture", account: 2, currency: "CAD" },
    { scope: "currency", user: "fixture", account: 1, currency: "USD" },
  ])("preserves legacy null-symbol matching without crossing the $scope boundary", async ({ user, account, currency }) => {
    await pool!.query("INSERT INTO accounts(id,user_id,currency) VALUES (2,'fixture','CAD')");
    await pool!.query(`INSERT INTO portfolio_holdings(user_id,account_id,currency,is_cash,symbol_ct)
      VALUES ('other',1,'CAD',true,'other'), ('fixture',2,'CAD',true,'other'),
      ('fixture',1,'USD',true,'other'), ('fixture',1,'CAD',false,'equity')`);
    // Insert the out-of-scope legacy candidate first: an unscoped NULL-symbol
    // OR branch would select its lower ID instead of the valid legacy sleeve.
    await pool!.query(`INSERT INTO portfolio_holdings(user_id,account_id,currency,is_cash,symbol_ct)
      VALUES ($1,$2,$3,false,NULL)`, [user, account, currency]);
    const { rows } = await pool!.query(`INSERT INTO portfolio_holdings
      (user_id,account_id,currency,is_cash) VALUES ('fixture',1,'CAD',false) RETURNING id`);
    expect(await getOrCreateCashHolding("fixture", 1, null)).toBe(rows[0].id);
  });

  it("creates and pairs a new sleeve when none exists", async () => {
    const id = await withDbTransaction(() => getOrCreateCashHolding("fixture", 1, null));
    expect((await pool!.query("SELECT holding_id FROM holding_accounts WHERE account_id=1")).rows).toEqual([{ holding_id: id }]);
    expect(await getOrCreateCashHolding("fixture", 1, null)).toBe(id);
  });

  it("keeps the enclosing account edit usable when a second connection wins the insert", async () => {
    let winner = 0;
    state.beforeInsert = async () => {
      const { rows } = await pool!.query(`INSERT INTO portfolio_holdings
        (user_id,account_id,currency,is_cash,symbol_ct) VALUES
        ('fixture',1,'CAD',true,'synthetic-encrypted-CAD') RETURNING id`);
      winner = rows[0].id;
      await pool!.query(`INSERT INTO holding_accounts
        (holding_id,account_id,user_id,qty,cost_basis,is_primary) VALUES ($1,1,'fixture',0,0,true)`, [winner]);
    };
    await withDbTransaction(async () => {
      await db.execute(sql`UPDATE accounts SET note = 'edited' WHERE id = 1`);
      expect(await getOrCreateCashHolding("fixture", 1, null)).toBe(winner);
      // This SELECT fails with 25P02 if a caught 23505 poisoned the transaction.
      await db.execute(sql`SELECT 1`);
    });
    expect(winner).toBeGreaterThan(0);
    expect((await pool!.query("SELECT note FROM accounts WHERE id=1")).rows[0].note).toBe("edited");
    expect((await pool!.query("SELECT count(*) FROM portfolio_holdings")).rows[0].count).toBe("1");
  });

  it("still rolls back the edit, new sleeve and pairing on a later failure", async () => {
    await expect(withDbTransaction(async () => {
      await db.execute(sql`UPDATE accounts SET note = 'must roll back' WHERE id = 1`);
      await getOrCreateCashHolding("fixture", 1, null);
      throw new Error("synthetic later failure");
    })).rejects.toThrow("synthetic later failure");
    expect((await pool!.query("SELECT note FROM accounts WHERE id=1")).rows[0].note).toBe("before");
    expect((await pool!.query("SELECT count(*) FROM portfolio_holdings")).rows[0].count).toBe("0");
    expect((await pool!.query("SELECT count(*) FROM holding_accounts")).rows[0].count).toBe("0");
  });
});
