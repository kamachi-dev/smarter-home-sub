import { describe, it, expect, afterEach } from 'vitest';
import { GpioAdapter } from '../lib/sensors/gpioAdapter';
import { SensorEngine } from '../lib/sensors/sensorEngine';
import { POST as assignPinPost } from '../api/pins/assign/route';

describe('Sub-Controller Dual-Pin IR Sensor Integration (RX + TX)', () => {
  afterEach(() => {
    GpioAdapter.clearVirtualPin(22);
    GpioAdapter.clearVirtualPin(23);
    GpioAdapter.clearVirtualPin(27);
    const engine = SensorEngine.getInstance();
    engine.unregisterSensor('sensor-gpio-ir-room-ir-test');
    engine.unregisterSensor('sensor-gpio-ir-test-1');
  });

  it('reads active-low IR receiver pin (RX) and drives transmitter pin (TX) via GpioAdapter', async () => {
    const config = {
      id: 'sensor-gpio-ir-test-1',
      name: 'Hallway IR Sensor',
      type: 'ir' as const,
      transport: 'gpio' as const,
      gpioConfig: { pin: 22, txPin: 23, txEnabled: true, direction: 'in' as const, activeLow: true, irModel: 'FC-51' as const },
      roomId: 'room-hallway',
      roomName: 'Hallway',
      enabled: true,
    };

    // Pin LOW (false) -> activeLow means detected = true
    await GpioAdapter.writeGpioPin(22, false);
    const detectedReading = await GpioAdapter.readGpio(config, 'sub-node-01');
    expect(detectedReading.type).toBe('ir');
    expect(detectedReading.value).toBe(true);
    expect(detectedReading.unit).toBe('ir');
    expect(detectedReading.room).toBe('Hallway');
    // Transmitter pin 23 should be driven HIGH
    expect(GpioAdapter.getPinState(23)).toBe(true);

    // Pin HIGH (true) -> activeLow means detected = false
    await GpioAdapter.writeGpioPin(22, true);
    const clearReading = await GpioAdapter.readGpio(config, 'sub-node-01');
    expect(clearReading.value).toBe(false);
  });

  it('assigns both ir_rx_gpio and ir_tx_gpio through SensorEngine and /api/pins/assign', async () => {
    const rxReq = new Request('http://localhost/api/pins/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        roomId: 'room-ir-test',
        roomName: 'Kitchen',
        property: 'ir_rx_gpio',
        pin: 22,
      }),
    });

    const rxRes = await assignPinPost(rxReq);
    expect(rxRes.status).toBe(200);

    const txReq = new Request('http://localhost/api/pins/assign', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        roomId: 'room-ir-test',
        roomName: 'Kitchen',
        property: 'ir_tx_gpio',
        pin: 23,
      }),
    });

    const txRes = await assignPinPost(txReq);
    expect(txRes.status).toBe(200);

    const engine = SensorEngine.getInstance();
    const sensor = engine.getSensor('sensor-gpio-ir-room-ir-test');
    expect(sensor).toBeDefined();
    expect(sensor?.type).toBe('ir');
    expect(sensor?.gpioConfig?.pin).toBe(22);
    expect(sensor?.gpioConfig?.txPin).toBe(23);
    expect(sensor?.gpioConfig?.txEnabled).toBe(true);

    // Unassign RX removes the sensor
    engine.assignRoomPin('room-ir-test', 'ir_rx_gpio', null, 'Kitchen');
    expect(engine.getSensor('sensor-gpio-ir-room-ir-test')).toBeUndefined();
  });

  it('encodes and transmits Carrier AC 38kHz IR commands on TX GPIO pin and decodes on RX', async () => {
    const { CarrierIrTransmitter, decodeCarrierAcPulses } = await import('../lib/sensors/carrierIrTransmitter');
    const onRes = CarrierIrTransmitter.sendCarrierAcCommand(23, { power: true, temperature: 23, mode: 'cool', fan: 'med' });
    expect(onRes.success).toBe(true);
    expect(onRes.brand).toBe('carrier');
    expect(onRes.carrierHz).toBe(38000);
    expect(onRes.txPin).toBe(23);
    expect(onRes.pulsesUs.length).toBe(199);

    // Feed transmitted pulses (with ±10% receiver jitter) into RX decoder
    const jittered = onRes.pulsesUs.map((us, i) => Math.round(us * (i % 2 === 0 ? 1.1 : 0.9)));
    const decodedOn = decodeCarrierAcPulses(jittered);
    expect(decodedOn).not.toBeNull();
    expect(decodedOn?.power).toBe(true);
    expect(decodedOn?.temperature).toBe(23);
    expect(decodedOn?.mode).toBe('cool');
    expect(decodedOn?.fan).toBe('med');

    const offRes = CarrierIrTransmitter.sendCarrierAcCommand(23, { power: false });
    expect(offRes.hexCode).toBe('0xB27BE0');
    const decodedOff = decodeCarrierAcPulses(offRes.pulsesUs);
    expect(decodedOff?.power).toBe(false);

    expect(decodeCarrierAcPulses([100, 200, 300])).toBeNull();
  });

  it('normalizes incoming MQTT ir_ac_command payloads (temp clamping, fan mapping, mode fallback)', async () => {
    const { normalizeSubIrAcCommand } = await import('../lib/sync/mqttTransmitter');
    const normalized = normalizeSubIrAcCommand({
      power: true,
      temperature: 12,
      mode: 'DRY',
      fan: 'medium',
    });
    expect(normalized).toEqual({
      power: true,
      temperature: 17,
      mode: 'dry',
      fan: 'med',
      protocol: 'carrier_coolix',
    });

    const fallback = normalizeSubIrAcCommand({
      power: false,
      ac_temp: 35,
      ac_mode: 'invalid',
      ac_fan: 'high',
    });
    expect(fallback).toEqual({
      power: false,
      temperature: 30,
      mode: 'cool',
      fan: 'high',
      protocol: 'carrier_coolix',
    });
  });
});
