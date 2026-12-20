const path = require('path');
const assert = require('node:assert/strict');
const { tests } = require('@iobroker/testing');
const { homekitQrCode } = require('../lib/homebridge-config');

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
	},
});