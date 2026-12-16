import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['app/test/**/*.test.{ts,tsx,js,jsx}'],
    exclude: [
      'app/test/**/*.hardware.test.{ts,tsx,js,jsx}',
      'app/test/hardware/**',
      'node_modules/**',
    ],
    env: {
      SIMULATE_HARDWARE: 'true',
      FORCE_SIMULATION: 'true',
      HARDWARE_TESTS: 'false',
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './'),
    },
  },
});
