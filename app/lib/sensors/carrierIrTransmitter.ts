import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';

export type CarrierAcMode = 'cool' | 'dry' | 'auto' | 'heat' | 'fan';
export type CarrierAcFan = 'auto' | 'low' | 'med' | 'high';
export type CarrierProtocol = 'carrier_coolix' | 'carrier_ac64';

export interface CarrierAcCommand {
  power: boolean;
  temperature?: number;
  mode?: CarrierAcMode;
  fan?: CarrierAcFan;
  protocol?: CarrierProtocol;
}

export interface CarrierIrResult {
  success: boolean;
  brand: 'carrier';
  protocol: CarrierProtocol;
  carrierHz: 38000;
  txPin: number;
  hexCode: string;
  pulsesUs: number[];
  backend: 'ir-ctl' | 'lgpio' | 'simulated';
  timestamp: string;
}

const COOLIX_TEMP_MAP: Record<number, number> = {
  17: 0x0, 18: 0x1, 19: 0x3, 20: 0x2, 21: 0x6, 22: 0x7, 23: 0x5,
  24: 0x4, 25: 0xC, 26: 0xD, 27: 0x9, 28: 0x8, 29: 0xA, 30: 0xB,
};

const COOLIX_MODE_BITS: Record<CarrierAcMode, number> = {
  cool: 0x0, dry: 0x1, auto: 0x2, heat: 0x3, fan: 0x1,
};

const COOLIX_FAN_BITS: Record<CarrierAcFan, number> = {
  auto: 0xB, low: 0x9, med: 0x5, high: 0x3,
};

function appendByteMsb(pulses: number[], byte: number): void {
  for (let bit = 7; bit >= 0; bit--) {
    pulses.push(560);
    pulses.push(((byte >> bit) & 1) ? 1690 : 560);
  }
}

export function encodeCarrierAcPulses(command: CarrierAcCommand): { hexCode: string; pulsesUs: number[]; protocol: CarrierProtocol } {
  const protocol: CarrierProtocol = command.protocol || 'carrier_coolix';
  const temp = Math.max(17, Math.min(30, Math.round(typeof command.temperature === 'number' && !isNaN(command.temperature) ? command.temperature : 24)));
  const mode: CarrierAcMode = command.mode || 'cool';
  const fan: CarrierAcFan = command.fan || 'auto';
  const pulsesUs: number[] = [];

  if (protocol === 'carrier_ac64') {
    const b0 = 0x4D;
    const b1 = command.power ? 0xB2 : 0x7B;
    const b2 = (((fan === 'low' ? 1 : fan === 'med' ? 2 : fan === 'high' ? 3 : 0) & 0x3) << 6) |
      (((COOLIX_MODE_BITS[mode] ?? 0) & 0x3) << 4) |
      ((temp - 16) & 0xF);
    const b3 = (b0 + b1 + b2) & 0xFF;
    const bytes = [b0, (~b0) & 0xFF, b1, (~b1) & 0xFF, b2, (~b2) & 0xFF, b3, (~b3) & 0xFF];
    pulsesUs.push(9000, 4500);
    for (const b of bytes) appendByteMsb(pulsesUs, b);
    pulsesUs.push(560);
    return {
      hexCode: '0x' + bytes.map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase(),
      pulsesUs,
      protocol,
    };
  }

  const b0 = 0xB2;
  const b1 = command.power ? (((COOLIX_FAN_BITS[fan] ?? 0xB) & 0xF) << 4) | 0xF : 0x7B;
  const b2 = command.power
    ? (((mode === 'fan' ? 0xE : (COOLIX_TEMP_MAP[temp] ?? 0x4)) & 0xF) << 4) | (((COOLIX_MODE_BITS[mode] ?? 0) << 2) & 0x0C)
    : 0xE0;

  const frame = [b0, (~b0) & 0xFF, b1, (~b1) & 0xFF, b2, (~b2) & 0xFF];
  for (let r = 0; r < 2; r++) {
    pulsesUs.push(4500, 4500);
    for (const b of frame) appendByteMsb(pulsesUs, b);
    pulsesUs.push(560);
    if (r === 0) pulsesUs.push(5200);
  }

  return {
    hexCode: '0x' + [b0, b1, b2].map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase(),
    pulsesUs,
    protocol,
  };
}

export class CarrierIrTransmitter {
  private static lastResult: CarrierIrResult | null = null;
  private static txCount = 0;

  public static getStats() {
    return { txCount: this.txCount, lastResult: this.lastResult };
  }

  public static sendCarrierAcCommand(txPin: number, command: CarrierAcCommand): CarrierIrResult {
    const encoded = encodeCarrierAcPulses(command);
    let backend: 'ir-ctl' | 'lgpio' | 'simulated' = 'simulated';
    const allowHw =
      process.platform === 'linux' &&
      process.env.SIMULATE_HARDWARE !== 'true' &&
      process.env.FORCE_SIMULATION !== 'true' &&
      (process.env.NODE_ENV !== 'test' || process.env.HARDWARE_TESTS === 'true');

    if (allowHw) {
      if (fs.existsSync('/dev/lirc0') && fs.existsSync('/usr/bin/ir-ctl')) {
        const tmpFile = path.join(os.tmpdir(), `sub-carrier-ir-${Date.now()}.txt`);
        try {
          const mode2 = encoded.pulsesUs.map((us, i) => `${i % 2 === 0 ? 'pulse' : 'space'} ${us}`).join('\n') + '\n';
          fs.writeFileSync(tmpFile, mode2, 'utf8');
          const res = spawnSync('/usr/bin/ir-ctl', ['-d', '/dev/lirc0', '--carrier=38000', `--send=${tmpFile}`], { timeout: 4000 });
          if (res.status === 0) backend = 'ir-ctl';
        } catch {} finally {
          try { fs.unlinkSync(tmpFile); } catch {}
        }
      }

      if (backend === 'simulated') {
        const py = [
          'import os, time, lgpio',
          `pin = ${txPin}`,
          `pulses = [${encoded.pulsesUs.join(',')}]`,
          'h = lgpio.gpiochip_open(4) if os.path.exists("/dev/gpiochip4") else lgpio.gpiochip_open(0)',
          'try:',
          '  lgpio.gpio_claim_output(h, pin, 0)',
          '  for i, us in enumerate(pulses):',
          '    lgpio.tx_pwm(h, pin, 38000, 33) if i % 2 == 0 else lgpio.tx_pwm(h, pin, 0, 0)',
          '    end = time.perf_counter_ns() + us * 1000',
          '    while time.perf_counter_ns() < end: pass',
          '  lgpio.tx_pwm(h, pin, 0, 0)',
          '  lgpio.gpio_write(h, pin, 0)',
          'finally:',
          '  lgpio.gpiochip_close(h)',
        ].join('\n');
        try {
          const res = spawnSync('python3', ['-c', py], { timeout: 4000 });
          if (res.status === 0) backend = 'lgpio';
        } catch {}
      }
    }

    this.txCount += 1;
    const result: CarrierIrResult = {
      success: true,
      brand: 'carrier',
      protocol: encoded.protocol,
      carrierHz: 38000,
      txPin,
      hexCode: encoded.hexCode,
      pulsesUs: encoded.pulsesUs,
      backend,
      timestamp: new Date().toISOString(),
    };
    this.lastResult = result;
    return result;
  }
}

export interface DecodedCarrierStatus {
  brand: 'carrier';
  protocol: CarrierProtocol;
  power: boolean;
  temperature: number | null;
  mode: CarrierAcMode;
  fan: CarrierAcFan;
  hexCode: string;
}

const TEMP_REVERSE: Record<number, number> = Object.fromEntries(
  Object.entries(COOLIX_TEMP_MAP).map(([t, c]) => [c, Number(t)])
);
const MODE_REVERSE: Record<number, CarrierAcMode> = { 0x0: 'cool', 0x1: 'dry', 0x2: 'auto', 0x3: 'heat' };
const FAN_REVERSE: Record<number, CarrierAcFan> = { 0xB: 'auto', 0x9: 'low', 0x5: 'med', 0x3: 'high' };

function approxUs(actual: number, expected: number, tol = 0.35): boolean {
  return Math.abs(actual - expected) <= expected * tol;
}

function decodeMsbBytes(pulses: number[], start: number, count: number): number[] | null {
  if (start + count * 16 > pulses.length) return null;
  const out: number[] = [];
  let idx = start;
  for (let b = 0; b < count; b++) {
    let val = 0;
    for (let bit = 7; bit >= 0; bit--) {
      const m = pulses[idx++];
      const s = pulses[idx++];
      if (!approxUs(m, 560, 0.45)) return null;
      if (approxUs(s, 1690, 0.35)) val |= 1 << bit;
      else if (!approxUs(s, 560, 0.45)) return null;
    }
    out.push(val);
  }
  return out;
}

export function decodeCarrierAcPulses(pulsesUs: number[]): DecodedCarrierStatus | null {
  if (!Array.isArray(pulsesUs) || pulsesUs.length < 98) return null;

  if (approxUs(pulsesUs[0], 4500) && approxUs(pulsesUs[1], 4500)) {
    const bytes = decodeMsbBytes(pulsesUs, 2, 6);
    if (!bytes) return null;
    const [b0, nb0, b1, nb1, b2, nb2] = bytes;
    if (((b0 ^ nb0) & 0xFF) !== 0xFF || ((b1 ^ nb1) & 0xFF) !== 0xFF || ((b2 ^ nb2) & 0xFF) !== 0xFF) return null;
    if (b0 !== 0xB2) return null;

    const hexCode = '0x' + [b0, b1, b2].map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    if (b1 === 0x7B && b2 === 0xE0) {
      return { brand: 'carrier', protocol: 'carrier_coolix', power: false, temperature: null, mode: 'cool', fan: 'auto', hexCode };
    }

    const fanNibble = (b1 >> 4) & 0xF;
    const tempNibble = (b2 >> 4) & 0xF;
    const modeBits = (b2 >> 2) & 0x3;
    const isFan = tempNibble === 0xE && modeBits === 0x1;
    return {
      brand: 'carrier',
      protocol: 'carrier_coolix',
      power: true,
      temperature: isFan ? null : (TEMP_REVERSE[tempNibble] ?? 24),
      mode: isFan ? 'fan' : (MODE_REVERSE[modeBits] ?? 'cool'),
      fan: FAN_REVERSE[fanNibble] ?? 'auto',
      hexCode,
    };
  }

  if (approxUs(pulsesUs[0], 9000) && approxUs(pulsesUs[1], 4500) && pulsesUs.length >= 130) {
    const bytes = decodeMsbBytes(pulsesUs, 2, 8);
    if (!bytes) return null;
    const [b0, nb0, b1, nb1, b2, nb2, b3, nb3] = bytes;
    if (((b0 ^ nb0) & 0xFF) !== 0xFF || ((b1 ^ nb1) & 0xFF) !== 0xFF || ((b2 ^ nb2) & 0xFF) !== 0xFF || ((b3 ^ nb3) & 0xFF) !== 0xFF) return null;
    if (b0 !== 0x4D || ((b0 + b1 + b2) & 0xFF) !== b3) return null;

    const power = b1 !== 0x7B;
    const fanBits = (b2 >> 6) & 0x3;
    const modeBits = (b2 >> 4) & 0x3;
    return {
      brand: 'carrier',
      protocol: 'carrier_ac64',
      power,
      temperature: power ? (b2 & 0xF) + 16 : null,
      mode: MODE_REVERSE[modeBits] ?? 'cool',
      fan: fanBits === 1 ? 'low' : fanBits === 2 ? 'med' : fanBits === 3 ? 'high' : 'auto',
      hexCode: '0x' + bytes.map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase(),
    };
  }

  return null;
}
