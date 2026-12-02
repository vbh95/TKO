export const EXPECTED_TEST_DATABASE_NAME = "tko_test";
export const REQUIRED_TEST_DATABASE_CONFIRMATION = "tko-test-disposable";

export interface IntegrationTestEnvironment {
  TEST_DATABASE_URL?: string;
  TEST_DATABASE_CONFIRMATION?: string;
  DATABASE_URL?: string;
}

/**
 * Selects the integration-test database exclusively from TEST_DATABASE_URL
 * and validates the operator's explicit test-database confirmation.
 */
export function getValidatedTestDatabaseUrl(
  environment: IntegrationTestEnvironment,
): string {
  const testDatabaseUrl = environment.TEST_DATABASE_URL?.trim();
  if (!testDatabaseUrl) {
    throw new Error(
      "TEST_DATABASE_URL is required. Integration tests never fall back to DATABASE_URL.",
    );
  }

  let testUrl: URL;
  try {
    testUrl = new URL(testDatabaseUrl);
  } catch {
    throw new Error("TEST_DATABASE_URL must be a valid PostgreSQL connection URL.");
  }

  if (testUrl.protocol !== "postgres:" && testUrl.protocol !== "postgresql:") {
    throw new Error("TEST_DATABASE_URL must use the postgres or postgresql protocol.");
  }
  if (!testUrl.hostname) {
    throw new Error("TEST_DATABASE_URL must identify a database host.");
  }

  let databaseName: string;
  try {
    databaseName = decodeURIComponent(testUrl.pathname.replace(/^\/+/, ""));
  } catch {
    throw new Error("TEST_DATABASE_URL has an invalid database name.");
  }

  if (databaseName !== EXPECTED_TEST_DATABASE_NAME) {
    throw new Error(
      `Integration tests require a database named ${EXPECTED_TEST_DATABASE_NAME}.`,
    );
  }

  if (environment.TEST_DATABASE_CONFIRMATION !== REQUIRED_TEST_DATABASE_CONFIRMATION) {
    throw new Error(
      `Set TEST_DATABASE_CONFIRMATION=${REQUIRED_TEST_DATABASE_CONFIRMATION} only for the dedicated disposable test database.`,
    );
  }

  const applicationDatabaseUrl = environment.DATABASE_URL?.trim();
  if (applicationDatabaseUrl) {
    let applicationUrl: URL;
    try {
      applicationUrl = new URL(applicationDatabaseUrl);
    } catch {
      throw new Error(
        "Cannot verify test database isolation because DATABASE_URL is not a valid URL.",
      );
    }

    if (applicationUrl.hostname.toLowerCase() === testUrl.hostname.toLowerCase()) {
      throw new Error(
        "The test database must use a different database host from DATABASE_URL.",
      );
    }
  }

  return testDatabaseUrl;
}