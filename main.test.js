'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Accessory, Categories, Characteristic, Service } = require('@homebridge/hap-nodejs');
const { NativeHomekit, homekitAccessoryPorts } = require('./lib/native-homekit');
const {
	bridgeUsername,
	bridgePin,
	homekitSetupUri,
	homekitQrCode,
	createHomebridgeConfig,
	writeHomebridgeConfig,
} = require('./lib/homebridge-config');
const ioPackage = require('./io-package.json');

const validSettings = {
	protectHost: '192.168.1.1',
	protectUsername: 'homebridge',
	protectPassword: 'local-password',
	verifyTls: false,
	bridgeName: 'Protect cameras',
	bridgePin: '482-17-639',
	bridgePort: 51826,
};

describe('Homebridge configuration', () => {
	it('assigns external accessories ports separate from the bridge port', () => {
		assert.deepEqual(homekitAccessoryPorts(51826, 3), [51827, 51828, 51829]);
		assert.deepEqual(homekitAccessoryPorts(51826, 0), []);
		assert.throws(() => homekitAccessoryPorts(65534, 2), /no available ports/);
	});

	it('sets the HomeKit bridge information from the local route and adapter version', async () => {
		const bridge = new NativeHomekit(
			{ name: 'unifybridge', log: { warn: message => assert.fail(message) } },
			{ bridgeName: 'Test bridge', username: 'AA:BB:CC:DD:EE:FF', protectHost: '127.0.0.1:12345' },
		);
		const hapBridge = await bridge.createBridge();
		const info = hapBridge.getService(Service.AccessoryInformation);
		assert.ok(info);

		assert.equal(info.getCharacteristic(Characteristic.Manufacturer).value, 'ioBroker');
		assert.equal(info.getCharacteristic(Characteristic.SerialNumber).value, '127.0.0.1');
		assert.equal(info.getCharacteristic(Characteristic.Model).value, 'unifybridge');
		assert.equal(info.getCharacteristic(Characteristic.FirmwareRevision).value, require('./package.json').version);
	});

	it('reports an unavailable bridge address without preventing bridge creation', async () => {
		const warnings = [];
		const bridge = new NativeHomekit(
			{ name: 'unifybridge', log: { warn: message => warnings.push(message) } },
			{ bridgeName: 'Test bridge', username: 'AA:BB:CC:DD:EE:FF', protectHost: 'not a valid host %' },
		);
		const hapBridge = await bridge.createBridge();
		const info = hapBridge.getService(Service.AccessoryInformation);
		assert.ok(info);

		assert.equal(info.getCharacteristic(Characteristic.SerialNumber).value, 'Unavailable');
		assert.match(warnings[0], /Unable to determine the bridge IP address/);
	});

	it('does not depend on a separate Homebridge process', () => {
		assert.equal(Object.prototype.hasOwnProperty.call(require('./package.json').dependencies, 'homebridge'), false);
		assert.equal(require('./package.json').dependencies['@homebridge/hap-nodejs'] !== undefined, true);
	});

	it('marks the Protect password as both protected and encrypted in ioBroker', () => {
		assert.ok(ioPackage.protectedNative.includes('protectPassword'));
		assert.ok(ioPackage.encryptedNative.includes('protectPassword'));
	});

	it('creates a Protect platform and a stable locally administered bridge identity', () => {
		const config = createHomebridgeConfig(validSettings, 'unifybridge.0');
		const platform = config.platforms[0];
		const mac = config.bridge.username.split(':').map(byte => Number.parseInt(byte, 16));

		assert.equal(platform.platform, 'UniFi Protect');
		assert.deepEqual(platform.controllers[0], {
			address: validSettings.protectHost,
			username: validSettings.protectUsername,
			password: validSettings.protectPassword,
			verifyTls: false,
		});
		assert.equal(config.bridge.username, bridgeUsername('unifybridge.0'));
		assert.equal(bridgeUsername('unifybridge.0'), bridgeUsername('unifybridge.0'));
		assert.equal(mac.length, 6);
		assert.equal(mac[0] & 3, 2);
	});

	it('generates a stable unique pairing code and setup URI when the code is empty', () => {
		const settings = { ...validSettings, bridgePin: '' };
		const first = createHomebridgeConfig(settings, 'unifybridge.0');
		const second = createHomebridgeConfig(settings, 'unifybridge.0');

		assert.equal(first.bridge.pin, second.bridge.pin);
		assert.match(first.bridge.pin, /^\d{3}-\d{2}-\d{3}$/);
		assert.ok(!/^(.)\1{7}$/.test(first.bridge.pin.replaceAll('-', '')));
		assert.equal(bridgePin('unifybridge.0'), first.bridge.pin);
		assert.match(homekitSetupUri(first.bridge.pin, 'unifybridge.0'), /^X-HM:\/\/[0-9A-Z]{13}$/);
	});

	it('generates a PNG QR code for the HomeKit setup URI', async () => {
		const qrCode = await homekitQrCode(validSettings.bridgePin, 'unifybridge.0');
		assert.ok(Buffer.isBuffer(qrCode));
		assert.equal(qrCode.subarray(1, 4).toString('ascii'), 'PNG');
	});

	it('accepts eight digits without separators and formats them for Homebridge', () => {
		const config = createHomebridgeConfig({ ...validSettings, bridgePin: '48217639' }, 'unifybridge.0');
		assert.equal(config.bridge.pin, '482-17-639');
	});

	it('explains how to correct an invalid setup code', () => {
		for (const pin of ['123-45-678', '87654321', '111-11-111', '482-17639', 'abcd']) {
			assert.throws(
				() => createHomebridgeConfig({ ...validSettings, bridgePin: pin }, 'unifybridge.0'),
				/clear the setup code field/,
			);
		}
	});

	it('uses the same setup ID and URI as the Homebridge accessory', () => {
		const config = createHomebridgeConfig(validSettings, 'unifybridge.0');
		const accessory = new Accessory('Test bridge', '00000000-0000-4000-8000-000000000001');
		Object.assign(accessory, {
			_accessoryInfo: { pincode: config.bridge.pin, category: Categories.BRIDGE },
			_setupID: config.bridge.setupID,
		});

		assert.equal(homekitSetupUri(config.bridge.pin, 'unifybridge.0'), accessory.setupURI());
	});

	it('rejects invalid controller addresses, missing credentials, ports, and pairing codes', () => {
		for (const [key, value] of [
			['protectHost', 'https://192.168.1.1'],
			['protectUsername', ''],
			['protectPassword', ''],
			['bridgePort', 80],
			['bridgePin', '12345678'],
			['bridgePin', '111-11-111'],
		]) {
			assert.throws(() => createHomebridgeConfig({ ...validSettings, [key]: value }, 'unifybridge.0'));
		}
	});

	it('writes credentials only to a private Homebridge config file', async () => {
		const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'unifybridge-'));
		try {
			const configPath = await writeHomebridgeConfig(
				directory,
				createHomebridgeConfig(validSettings, 'unifybridge.0'),
			);
			const file = await fs.stat(configPath);
			const dir = await fs.stat(directory);

			assert.equal(
				JSON.parse(await fs.readFile(configPath, 'utf8')).platforms[0].controllers[0].password,
				'local-password',
			);
			if (process.platform !== 'win32') {
				assert.equal(file.mode & 0o777, 0o600);
				assert.equal(dir.mode & 0o777, 0o700);
			}
		} finally {
			await fs.rm(directory, { recursive: true, force: true });
		}
	});
});
