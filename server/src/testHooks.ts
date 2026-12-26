/** True only for an explicitly opted-in test server; production cannot opt in. */
export function rummyTestDealEnabled(nodeEnv: string, env: NodeJS.ProcessEnv): boolean {
  return nodeEnv === "test" && env.NODE_ENV === "test" && env.STJ_ENABLE_TEST_RUMMY_DEAL === "1";
}
