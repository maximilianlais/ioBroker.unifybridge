const path = require('path');
const assert = require('node:assert/strict');
const net = require('node:net');
const { tests } = require('@iobroker/testing');
const { bridgePin, homekitQrCode, homekitSetupUri } = require('../lib/homebridge-config');

// Run integration tests - See https://github.com/ioBroker/testing for a detailed explanation and further options
tests.integration(path.join(__dirname, '..'), {
	defineAdditionalTests({ suite }) {
		suite('Apple Home pairing settings', getHarness => {
			let harness;

			before(async () => {
				harness = getHarness();
				await harness.changeAdapterConfig('unifybridge', {
					common: { messagebox: true, supportedMessages: { custom: true, help: true } },
				});
				await harness.startAdapterAndWait();
			});

			it('answers help and returns no QR code before configuration', async () => {
				const send = command =>
					new Promise(resolve => harness.sendTo('unifybridge.0', command, {}, resolve));
				const help = await send('help');
				assert.ok(help.commands.some(entry => entry.command === 'getHomekitQrCode'));
				assert.equal(await send('getHomekitQrCode'), '');
			});

			it('returns the QR image for the currently published pairing code', async () => {
				const pin = '482-17-639';
				await harness.states.setState('unifybridge.0.info.homekitSetupCode', { val: pin, ack: true });
				const image = await new Promise(resolve =>
					harness.sendTo('unifybridge.0', 'getHomekitQrCode', {}, resolve),
				);
				const expected = await homekitQrCode(pin, 'unifybridge.0');
				assert.equal(image, `data:image/png;base64,${expected.toString('base64')}`);
			});
		});

		suite('Configured HomeKit bridge', getHarness => {
			let harness;
			const mockProtect = net.createServer(socket => socket.destroy());

			before(async () => {
				harness = getHarness();
				await new Promise(resolve => mockProtect.listen(0, '127.0.0.1', () => resolve(undefined)));
				const address = mockProtect.address();
				assert.ok(address && typeof address !== 'string');
				await harness.changeAdapterConfig('unifybridge', {
					common: { messagebox: true, supportedMessages: { custom: true, help: true } },
					native: {
						protectHost: `127.0.0.1:${address.port}`,
						protectUsername: 'test-user',
						protectPassword: 'test-password',
						bridgePin: '',
					},
				});
				await harness.startAdapterAndWait();
			});

			after(async () => {
				await new Promise((resolve, reject) =>
					mockProtect.close(error => (error ? reject(error) : resolve(undefined))),
				);
			});

			it('creates a meta file store and publishes the matching QR code', async () => {
				const image = await new Promise(resolve =>
					harness.sendTo('unifybridge.0', 'getHomekitQrCode', {}, resolve),
				);
				const object = await harness.objects.getObjectAsync('unifybridge.0.files');
				const pin = await harness.states.getStateAsync('unifybridge.0.info.homekitSetupCode');
				const uri = await harness.states.getStateAsync('unifybridge.0.info.homekitSetupUri');
				const qrPath = await harness.states.getStateAsync('unifybridge.0.info.homekitSetupQrCode');
				const result = await harness.objects.readFile('unifybridge.0.files', 'homekit-qr.png');
				const expected = await homekitQrCode(bridgePin('unifybridge.0'), 'unifybridge.0');

				assert.equal(object.type, 'meta');
				assert.equal(pin.val, bridgePin('unifybridge.0'));
				assert.equal(uri.val, homekitSetupUri(pin.val, 'unifybridge.0'));
				assert.equal(qrPath.val, '/files/unifybridge.0.files/homekit-qr.png');
				assert.deepEqual(result.file, expected);
				assert.equal(image, `data:image/png;base64,${expected.toString('base64')}`);
				assert.ok(!harness.hasLog(/Unable to start the HomeKit bridge/, 'error'));
			});
		});

		suite('Unavailable QR file storage', getHarness => {
			let harness;
			const mockProtect = net.createServer(socket => socket.destroy());

			before(async () => {
				harness = getHarness();
				await new Promise(resolve => mockProtect.listen(0, '127.0.0.1', () => resolve(undefined)));
				const address = mockProtect.address();
				assert.ok(address && typeof address !== 'string');
				await harness.objects.setObjectAsync('unifybridge.0.files', {
					type: 'channel',
					common: { name: 'Existing object' },
					native: {},
				});
				await harness.changeAdapterConfig('unifybridge', {
					common: { messagebox: true, supportedMessages: { custom: true, help: true } },
					native: {
						protectHost: `127.0.0.1:${address.port}`,
						protectUsername: 'test-user',
						protectPassword: 'test-password',
						bridgePin: '48217639',
					},
				});
				await harness.startAdapterAndWait();
			});

			after(async () => {
				await new Promise((resolve, reject) =>
					mockProtect.close(error => (error ? reject(error) : resolve(undefined))),
				);
			});

			it('still starts the bridge and returns a QR code in the settings', async () => {
				const image = await new Promise(resolve =>
					harness.sendTo('unifybridge.0', 'getHomekitQrCode', {}, resolve),
				);
				const qrPath = await harness.states.getStateAsync('unifybridge.0.info.homekitSetupQrCode');
				const expected = await homekitQrCode('482-17-639', 'unifybridge.0');

				assert.equal(qrPath.val, '');
				assert.equal(image, `data:image/png;base64,${expected.toString('base64')}`);
				assert.ok(harness.hasLog(/Unable to store the HomeKit QR image/, 'warn'));
				assert.ok(!harness.hasLog(/Unable to start the HomeKit bridge/, 'error'));
			});
		});
	},
});