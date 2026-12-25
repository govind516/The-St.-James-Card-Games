module.exports = {
  testEnvironment: "node",
  roots: ["<rootDir>/shared/tests", "<rootDir>/server/tests"],
  testPathIgnorePatterns: ["/node_modules/", "/dist/"],
  transform: {
    "^.+\\.tsx?$": [
      "ts-jest",
      {
        tsconfig: "<rootDir>/tsconfig.test.json",
        diagnostics: { warnOnly: true },
      },
    ],
  },
  moduleNameMapper: {
    "^@stj/shared$": "<rootDir>/shared/src/index.ts",
  },
  testTimeout: 30000,
};
