import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { GpioAdapter } from '../lib/sensors/gpioAdapter';

describe('Sub-Controller Hardware Safety & Software-First Test Separation', () => {
  it('enforces simulated GPIO mode and safety env flags during default software tests', () => {
    expect(process.env.SIMULATE_HARDWARE).toBe('true');
    expect(process.env.FORCE_SIMULATION).toBe('true');
    expect(process.env.HARDWARE_TESTS).toBe('false');
    expect(GpioAdapter.isSimulatedMode()).toBe(true);
  });

  it('divides Vitest configs and package.json scripts into software-first and opt-in hardware suites', () => {
    const rootDir = process.cwd();
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    const softwareConfig = fs.readFileSync(path.join(rootDir, 'vitest.config.ts'), 'utf8');
    const hardwareConfig = fs.readFileSync(path.join(rootDir, 'vitest.hardware.config.ts'), 'utf8');

    expect(pkg.scripts.test).toBe('vitest run');
    expect(pkg.scripts['test:software']).toBe('vitest run --config vitest.config.ts');
    expect(pkg.scripts['test:hardware']).toBe('vitest run --config vitest.hardware.config.ts');
    expect(pkg.scripts['test:all']).toBe('npm run test:software && npm run test:hardware');

    expect(softwareConfig).toContain('*.hardware.test.');
    expect(softwareConfig).toContain('app/test/hardware/**');
    expect(softwareConfig).toContain("HARDWARE_TESTS: 'false'");

    expect(hardwareConfig).toContain('*.hardware.test.');
    expect(hardwareConfig).toContain("HARDWARE_TESTS: 'true'");
  });
});
