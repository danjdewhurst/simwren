/** Without a database the PostgreSQL tests skip. The CI job sets the second variable, so there they fail. */
export const connectionString = process.env.SIMWREN_TEST_POSTGRES_URL;
if (!connectionString && process.env.SIMWREN_REQUIRE_POSTGRES)
  throw new Error("Set SIMWREN_TEST_POSTGRES_URL to run the PostgreSQL tests.");
