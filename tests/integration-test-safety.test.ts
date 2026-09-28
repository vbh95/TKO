import assert from "node:assert/strict";
import test from "node:test";
import {
  getValidatedTestDatabaseUrl,
  REQUIRED_TEST_DATABASE_CONFIRMATION,
} from "../scripts/integration-test-safety";

const validTestUrl = "postgresql://test_user:test_password@test-host:5432/tko_test";

test("missing TEST_DATABASE_URL fails closed instead of using DATABASE_URL", () => {
  assert.throws(
    () => getValidatedTestDatabaseUrl({
      DATABASE_URL: "postgresql://app:secret@dev-host:5432/app",
      TEST_DATABASE_CONFIRMATION: REQUIRED_TEST_DATABASE_CONFIRMATION,
    }),
    /TEST_DATABASE_URL is required/,
  );
});

test("a database other than tko_test is refused", () => {
  assert.throws(
    () => getValidatedTestDatabaseUrl({
      TEST_DATABASE_URL: "postgresql://test_user:test_password@test-host:5432/neondb",
      TEST_DATABASE_CONFIRMATION: REQUIRED_TEST_DATABASE_CONFIRMATION,
    }),
    /database named tko_test/,
  );
});

test("an explicit disposable-test confirmation is required", () => {
  assert.throws(
    () => getValidatedTestDatabaseUrl({ TEST_DATABASE_URL: validTestUrl }),
    /TEST_DATABASE_CONFIRMATION/,
  );
});

test("the test database must be isolated from the application database host", () => {
  assert.throws(
    () => getValidatedTestDatabaseUrl({
      TEST_DATABASE_URL: validTestUrl,
      TEST_DATABASE_CONFIRMATION: REQUIRED_TEST_DATABASE_CONFIRMATION,
      DATABASE_URL: "postgresql://app:secret@test-host:6432/app",
    }),
    /different database host/,
  );
});

test("a correctly identified test database URL is selected explicitly", () => {
  assert.equal(
    getValidatedTestDatabaseUrl({
      TEST_DATABASE_URL: validTestUrl,
      TEST_DATABASE_CONFIRMATION: REQUIRED_TEST_DATABASE_CONFIRMATION,
      DATABASE_URL: "postgresql://app:secret@development-host:5432/app",
    }),
    validTestUrl,
  );
});