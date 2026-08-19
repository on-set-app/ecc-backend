const baseConfig = require('../jest.config.cjs');

module.exports = {
  ...baseConfig,
  rootDir: '..',
  testMatch: ['<rootDir>/test/integration/**/*.spec.ts'],
  testPathIgnorePatterns: ['/node_modules/', '/dist/'],
  // expo-server-sdk@6 is ESM-only, so Jest's CommonJS transform cannot
  // require it. AppModule pulls it in transitively, which broke every suite
  // that boots the real app. Unit specs keep their own inline jest.mock.
  moduleNameMapper: {
    ...baseConfig.moduleNameMapper,
    '^expo-server-sdk$': '<rootDir>/test/helpers/expo-server-sdk.stub.ts',
  },
  globalSetup: '<rootDir>/test/helpers/global-setup.ts',
  globalTeardown: '<rootDir>/test/helpers/global-teardown.ts',
  testTimeout: 60_000,
};
