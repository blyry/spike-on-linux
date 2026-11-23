const { SerialPort } = require('serialport');

class UsbHubs {
  constructor(notify) {
    this.notify = notify;
    this.ports = new Map();
    this.detected = new Map();
    this.scanTimer = null;
  }

  async devices() {
    const ports = await SerialPort.list();
    return ports.filter(({ vendorId }) => parseInt(vendorId, 16) === 0x0694).map((port) => ({
      id: port.path,
      name: 'LEGO SPIKE Hub',
      type: 'usb',
      serial: { vendorId: 0x0694, productId: parseInt(port.productId, 16) },
    }));
  }

  async scan() {
    const devices = await this.devices();
    if (!this.scanTimer) return;
    this.detected = new Map(devices.map((device) => [device.id, device]));
    for (const device of devices) this.notify('deviceFound', { device });
  }

  async startscan({ type }) {
    if (type !== 'usb' || this.scanTimer) return {};
    this.scanTimer = setInterval(() => {
      this.scan().catch((error) => console.warn('USB scan:', error.message));
    }, 1000);
    await this.scan();
    return {};
  }

  stopscan({ type }) {
    if (type === 'usb') {
      clearInterval(this.scanTimer);
      this.scanTimer = null;
    }
    this.notify('scanningStopped', { type });
    return {};
  }

  connections() {
    return { devices: [...this.ports.values()].filter(({ port }) => port.isOpen).map(({ device }) => device) };
  }

  async connect({ device: { id } }) {
    if (this.ports.has(id)) return {};
    const device = this.detected.get(id);
    if (!device || !(await this.devices()).some((candidate) => candidate.id === id)) {
      throw new Error('SPIKE USB hub is unavailable');
    }
    if (this.ports.has(id)) return {};
    const port = new SerialPort({ path: id, baudRate: 115200, autoOpen: false });
    this.ports.set(id, { device, port });
    port.on('error', (error) => console.warn('SPIKE USB:', error.message));
    port.once('close', () => {
      this.ports.delete(id);
      this.notify('disconnected', { id });
    });
    try {
      await new Promise((resolve, reject) => port.open((error) => error ? reject(error) : resolve()));
    } catch (error) {
      this.ports.delete(id);
      throw error;
    }
    port.on('data', (data) => this.notify('message', { id, message: data.toString('base64') }));
    this.notify('connected', { id });
    return {};
  }

  async disconnect({ id }) {
    const port = this.ports.get(id)?.port;
    if (port?.isOpen) await new Promise((resolve, reject) => port.close((error) => error ? reject(error) : resolve()));
    return {};
  }

  async send({ id, message }) {
    const port = this.ports.get(id)?.port;
    if (!port?.isOpen) throw new Error('SPIKE hub is disconnected');
    await new Promise((resolve, reject) => {
      port.write(Buffer.from(message, 'base64'), (error) => error ? reject(error) : resolve());
    });
    return {};
  }
}

module.exports = { UsbHubs };
