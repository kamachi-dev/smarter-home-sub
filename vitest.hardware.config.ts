import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: [
      'app/test/**/*.hardware.test.{ts,tsx,js,jsx}',
      'app/test/hardware/**/*.test.{ts,tsx,js,jsx}',
    ],
    exclude: ['node_modules/**'],
    passWithNoTests: true,
    env: {
      SIMULATE_HARDWARE: 'false',
      FORCE_SIMULATION: 'false',
      HARDWARE_TESTS: 'true',
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './'),
    },
  },
});
