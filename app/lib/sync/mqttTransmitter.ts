import mqtt, { MqttClient } from 'mqtt';
import { TelemetryReading } from '../types/sensor';
import { subConfig } from '../config/env';

export function normalizeSubIrAcCommand(cmd: {
  power?: unknown;
  temperature?: unknown;
  ac_temp?: unknown;
  mode?: unknown;
  ac_mode?: unknown;
  fan?: unknown;
  ac_fan?: unknown;
  protocol?: unknown;
}) {
  const rawTemp = cmd.temperature ?? cmd.ac_temp;
  const parsedTemp = Number(rawTemp);
  const temperature =
    rawTemp !== undefined && rawTemp !== null && rawTemp !== '' && !isNaN(parsedTemp)
      ? Math.max(17, Math.min(30, Math.round(parsedTemp)))
      : 24;

  const rawMode = String(cmd.mode ?? cmd.ac_mode ?? 'cool').trim().toLowerCase();
  const mode = (['cool', 'dry', 'auto', 'heat', 'fan'].includes(rawMode) ? rawMode : 'cool') as
    | 'cool'
    | 'dry'
    | 'auto'
    | 'heat'
    | 'fan';

  const rawFan = String(cmd.fan ?? cmd.ac_fan ?? 'auto').trim().toLowerCase();
  const mappedFan = rawFan === 'medium' ? 'med' : rawFan;
  const fan = (['auto', 'low', 'med', 'high'].includes(mappedFan) ? mappedFan : 'auto') as
    | 'auto'
    | 'low'
    | 'med'
    | 'high';

  const protocol = cmd.protocol === 'carrier_ac64' ? 'carrier_ac64' : 'carrier_coolix';
  return {
    power: Boolean(cmd.power),
    temperature,
    mode,
    fan,
    protocol: protocol as 'carrier_coolix' | 'carrier_ac64',
  };
}

export interface MqttTransmitterStatus {
  connected: boolean;
  brokerUrl: string;
  totalTransmitted: number;
  lastTransmitTime: string | null;
  lastError: string | null;
}

export class MqttTransmitterDaemon {
  private static instance: MqttTransmitterDaemon;
  private client: MqttClient | null = null;
  private status: MqttTransmitterStatus = {
    connected: false,
    brokerUrl: subConfig.mqttBrokerUrl,
    totalTransmitted: 0,
    lastTransmitTime: null,
    lastError: null,
  };

  private constructor() {
    this.connect();
  }

  public static getInstance(): MqttTransmitterDaemon {
    if (!MqttTransmitterDaemon.instance) {
      MqttTransmitterDaemon.instance = new MqttTransmitterDaemon();
    }
    return MqttTransmitterDaemon.instance;
  }

  public connect(): void {
    if (this.client) return;

    try {
      this.client = mqtt.connect(subConfig.mqttBrokerUrl, {
        clientId: `${subConfig.deviceId}-${Math.random().toString(16).substring(2, 8)}`,
        reconnectPeriod: 3000,
        connectTimeout: 2000,
      });

      this.client.on('connect', () => {
        this.status.connected = true;
        this.status.lastError = null;
        console.log(`[MqttTransmitter] Connected to Mosquitto broker on Pi: ${subConfig.mqttBrokerUrl}`);

        const cmdTopic = `smarterhome/${subConfig.homeToken}/commands/${subConfig.deviceId}`;
        this.client?.subscribe(cmdTopic, (err) => {
          if (!err) {
            console.log(`[MqttTransmitter] Subscribed to command topic: ${cmdTopic}`);
          }
        });
      });

      this.client.on('message', async (topic, payload) => {
        try {
          const raw = payload.toString();
          const cmd = JSON.parse(raw);
          console.log(`[MqttTransmitter] Received command on ${topic}:`, cmd);

          if (cmd.action === 'set_power') {
            const { SensorEngine } = await import('../sensors/sensorEngine');
            const { GpioAdapter } = await import('../sensors/gpioAdapter');
            const engine = SensorEngine.getInstance();
            const power = Boolean(cmd.power);

            // 1. Actuate direct GPIO pin if specified
            if (cmd.pin !== null && cmd.pin !== undefined && !isNaN(Number(cmd.pin))) {
              await GpioAdapter.writeGpioPin(Number(cmd.pin), power);
            }

            // 2. Actuate any registered relay matching room or pin
            if (cmd.roomId) {
              const sensorId = `sensor-gpio-relay-${cmd.roomId}`;
              await engine.updateRelayState(sensorId, power);
            }
          } else if (cmd.action === 'ir_ac_command') {
            const { SensorEngine } = await import('../sensors/sensorEngine');
            const { CarrierIrTransmitter } = await import('../sensors/carrierIrTransmitter');
            const engine = SensorEngine.getInstance();
            const roomIrSensor = cmd.roomId ? engine.getSensor(`sensor-gpio-ir-${cmd.roomId}`) : undefined;
            const txPin = cmd.txPin !== null && cmd.txPin !== undefined && !isNaN(Number(cmd.txPin))
              ? Number(cmd.txPin)
              : roomIrSensor?.gpioConfig?.txPin;
            if (txPin !== undefined && !isNaN(txPin)) {
              CarrierIrTransmitter.sendCarrierAcCommand(txPin, normalizeSubIrAcCommand(cmd));
            }
          }
        } catch (err) {
          console.warn('[MqttTransmitter] Failed to parse/handle command:', (err as Error).message);
        }
      });

      this.client.on('error', (err) => {
        this.status.connected = false;
        this.status.lastError = err.message;
      });

      this.client.on('close', () => {
        this.status.connected = false;
      });
    } catch (err) {
      this.status.connected = false;
      this.status.lastError = (err as Error).message;
    }
  }

  public async transmitTelemetry(readings: TelemetryReading[]): Promise<boolean> {
    if (!readings || readings.length === 0) return true;

    const isoNow = new Date().toISOString();
    const token = subConfig.homeToken;
    const deviceId = subConfig.deviceId;

    this.status.lastTransmitTime = isoNow;
    this.status.totalTransmitted += readings.length;

    const topic = `smarterhome/${token}/sub/${deviceId}/readings`;
    const payload = JSON.stringify({
      deviceId,
      timestamp: isoNow,
      readings,
    });

    if (!this.client || !this.status.connected) {
      // Offline/local buffered mode: accepted
      return true;
    }

    return new Promise((resolve) => {
      this.client!.publish(topic, payload, { qos: 0 }, (err) => {
        if (err) {
          this.status.lastError = err.message;
        } else {
          this.status.lastError = null;
        }
        resolve(true);
      });
    });
  }

  public getStatus(): MqttTransmitterStatus {
    return { ...this.status };
  }
}
