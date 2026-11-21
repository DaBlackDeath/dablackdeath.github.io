// Web Bluetooth transport using the Nordic UART Service (NUS).
import { ByteBuf } from './bytebuf.js';

export const NUS_SERVICE = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
export const NUS_RX_CHAR = '6e400002-b5a3-f393-e0a9-e50e24dcca9e'; // we write here
export const NUS_TX_CHAR = '6e400003-b5a3-f393-e0a9-e50e24dcca9e'; // device notifies here

export const bus = new EventTarget();
const emit = (type, detail) => bus.dispatchEvent(new CustomEvent(type, { detail }));

let device = null;
let writeChar = null;

export function isSupported() {
  return typeof navigator !== 'undefined' && !!navigator.bluetooth;
}

export async function connect() {
  try {
    device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [NUS_SERVICE] }],
      optionalServices: [NUS_SERVICE],
    });
    device.addEventListener('gattserverdisconnected', () => emit('disconnected'));
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService(NUS_SERVICE);
    writeChar = await service.getCharacteristic(NUS_RX_CHAR);
    const notifyChar = await service.getCharacteristic(NUS_TX_CHAR);
    notifyChar.addEventListener('characteristicvaluechanged', e => {
      const v = e.target.value;
      const buf = v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
      console.debug('rx', ByteBuf.hex(new Uint8Array(buf)));
      emit('rx', buf);
    });
    await notifyChar.startNotifications();
    emit('connected', device.name);
  } catch (err) {
    console.error(err);
    emit('connect_error', err);
  }
}

export function disconnect() {
  if (device && device.gatt.connected) device.gatt.disconnect();
  device = null;
  writeChar = null;
}

export function send(u8) {
  console.debug('tx', ByteBuf.hex(u8));
  if (!writeChar) return Promise.reject(new Error('not connected'));
  return writeChar.writeValue(u8);
}
