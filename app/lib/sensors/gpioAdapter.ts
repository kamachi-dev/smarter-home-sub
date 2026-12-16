import fs from 'fs';
import { execSync } from 'child_process';
import { TelemetryReading, SensorConfig } from '../types/sensor';

export class GpioAdapter {
  private static virtualState: Map<number, boolean | number> = new Map();

  public static isSimulatedMode(): boolean {
    return (
      process.platform !== 'linux' ||
      process.env.SIMULATE_HARDWARE === 'true' ||
      process.env.FORCE_SIMULATION === 'true' ||
      (process.env.NODE_ENV === 'test' && process.env.HARDWARE_TESTS !== 'true')
    );
  }

  private static readHardwarePin(pin: number): 0 | 1 | null {
    if (this.isSimulatedMode()) {
      return null;
    }

    if (fs.existsSync('/usr/bin/pinctrl')) {
      try {
        const out = execSync(`/usr/bin/pinctrl get ${pin}`, { encoding: 'utf8', timeout: 1000 }).trim();
        if (out.includes('| hi') || out.includes('dh')) return 1;
        if (out.includes('| lo') || out.includes('dl')) return 0;
      } catch {
        // Fallback to sysfs or virtual state
      }
    }

    try {
      const valuePath = `/sys/class/gpio/gpio${pin}/value`;
      if (fs.existsSync(valuePath)) {
        const val = fs.readFileSync(valuePath, 'utf8').trim();
        return parseInt(val, 10) ? 1 : 0;
      }
    } catch {
      // Fallback to virtual state
    }

    return null;
  }

  public static async readGpio(config: SensorConfig, deviceId: string): Promise<TelemetryReading> {
    const gpioCfg = config.gpioConfig || { pin: 4 };
    const pin = gpioCfg.pin;

    // Ensure IR transmitter pin is driven if configured
    if (config.type === 'ir' && gpioCfg.txPin !== undefined && !isNaN(gpioCfg.txPin)) {
      const txShouldBeHigh = gpioCfg.txEnabled !== undefined ? gpioCfg.txEnabled : true;
      if (this.virtualState.get(gpioCfg.txPin) !== txShouldBeHigh) {
        await this.writeGpioPin(gpioCfg.txPin, txShouldBeHigh);
      }
    }

    let rawValue: boolean | number;
    if (this.virtualState.has(pin)) {
      rawValue = this.virtualState.get(pin)!;
    } else if (config.type === 'ir') {
      const hwBit = this.readHardwarePin(pin);
      if (hwBit !== null) {
        rawValue = hwBit === 1;
      } else {
        // Default clear state when simulated: activeLow -> HIGH (true), activeHigh -> LOW (false)
        const isActiveLow = gpioCfg.activeLow !== undefined ? gpioCfg.activeLow : gpioCfg.irModel !== 'HC-SR501';
        rawValue = isActiveLow;
      }
    } else {
      if (config.type === 'temperature') {
        rawValue = Number((20 + Math.random() * 5).toFixed(1));
      } else if (config.type === 'humidity') {
        rawValue = Number((45 + Math.random() * 15).toFixed(1));
      } else if (config.type === 'relay') {
        rawValue = false;
      } else {
        rawValue = true;
      }
      this.virtualState.set(pin, rawValue);
    }

    let effectiveValue: boolean | number = rawValue;
    if (config.type === 'ir') {
      const isActiveLow = gpioCfg.activeLow !== undefined ? gpioCfg.activeLow : gpioCfg.irModel !== 'HC-SR501';
      const bitHigh = typeof rawValue === 'number' ? rawValue !== 0 : Boolean(rawValue);
      effectiveValue = isActiveLow ? !bitHigh : bitHigh;
    } else if (gpioCfg.activeLow && typeof rawValue === 'boolean') {
      effectiveValue = !rawValue;
    }

    let unit = '';
    if (config.type === 'temperature') unit = '°C';
    else if (config.type === 'humidity') unit = '%';
    else if (config.type === 'ir') unit = 'ir';

    return {
      sensorId: config.id,
      sensorName: config.name,
      type: config.type,
      transport: 'gpio',
      value: effectiveValue,
      unit,
      timestamp: new Date().toISOString(),
      deviceId,
      roomId: config.roomId,
      room: config.roomName || config.roomId,
    };
  }

  public static async writeGpioPin(pin: number, value: boolean): Promise<boolean> {
    this.virtualState.set(pin, value);
    if (!this.isSimulatedMode() && fs.existsSync('/usr/bin/pinctrl')) {
      try {
        execSync(`/usr/bin/pinctrl set ${pin} op ${value ? 'dh' : 'dl'}`, { stdio: 'ignore', timeout: 1000 });
      } catch {
        // Keep virtual state fallback
      }
    }
    return true;
  }

  public static clearVirtualPin(pin: number): void {
    this.virtualState.delete(pin);
  }

  public static getPinState(pin: number): boolean | number | undefined {
    return this.virtualState.get(pin);
  }
}
