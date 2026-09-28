import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import pg from "pg";
import { getValidatedTestDatabaseUrl } from "./integration-test-safety";

async function main(): Promise<void> {
  const testDatabaseUrl = getValidatedTestDatabaseUrl(process.env);
  const testsDirectory = resolve(process.cwd(), "tests");
  const integrationTests = readdirSync(testsDirectory)
    .filter((file) => file.endsWith(".integration.ts"))
    .map((file) => resolve(testsDirectory, file));

  if (integrationTests.length === 0) {
    throw new Error(
      "No database integration tests exist yet. No database connection was opened.",
    );
  }

  const pool = new pg.Pool({
    connectionString: testDatabaseUrl,
    connectionTimeoutMillis: 10_000,
    max: 1,
  });

  try {
    const result = await pool.query<{ database_name: string }>(
      "SELECT current_database() AS database_name",
    );
    if (result.rows[0]?.database_name !== "tko_test") {
      throw new Error(
        "Connected database identity is not tko_test; refusing to run integration tests.",
      );
    }
  } finally {
    await pool.end();
  }

  // server/db.ts reads DATABASE_URL. Override it in this child process with the
  // already-validated TEST_DATABASE_URL; never inherit the app DB as a fallback.
  const childEnvironment = {
    ...process.env,
    DATABASE_URL: testDatabaseUrl,
    NODE_ENV: "test",
  };
  const child = spawnSync("tsx", ["--test", ...integrationTests], {
    env: childEnvironment,
    stdio: "inherit",
  });

  if (child.error) {
    throw child.error;
  }
  process.exitCode = child.status ?? 1;
}

main().catch((error: unknown) => {
  console.error(
    `Integration test runner stopped: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
});