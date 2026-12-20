'use strict';

const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const QRCode = require('qrcode');

/**
 * Derives a stable locally administered MAC address for the HomeKit bridge.
 *
 * @param {string} namespace ioBroker adapter namespace
 * @returns {string} HomeKit bridge MAC address
 */
function bridgeUsername(namespace) {
	const bytes = createHash('sha256').update(namespace).digest().subarray(0, 6);
	bytes[0] = (bytes[0] & 0xfe) | 0x02;
	return [...bytes]
		.map(byte => byte.toString(16).padStart(2, '0'))
		.join(':')
		.toUpperCase();
}

/**
 * Creates a stable unique HomeKit setup code for an adapter instance.
 *
 * @param {string} namespace ioBroker adapter namespace
 * @returns {string} HomeKit setup code
 */
function bridgePin(namespace) {
	const digest = createHash('sha256').update(`${namespace}:homekit-setup-pin`).digest();
	let value = digest.readUInt32BE(0) % 100000000;

	const format = value => {
		const digits = value.toString().padStart(8, '0');
		return `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`;
	};

	let candidate = format(value);
	let salt = 1;
	while (
		/^(.)\1{7}$/.test(candidate.replaceAll('-', '')) ||
		['12345678', '87654321'].includes(candidate.replaceAll('-', ''))
	) {
		value =
			createHash('sha256').update(`${namespace}:homekit-setup-pin:${salt}`).digest().readUInt32BE(0) % 100000000;
		candidate = format(value);
		salt++;
	}
	return candidate;
}

/**
 * Creates a stable four-character setup ID for HomeKit pairing.
 *
 * @param {string} namespace ioBroker adapter namespace
 * @returns {string} HomeKit setup ID
 */
function homekitSetupId(namespace) {
	const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
	const digest = createHash('sha256').update(`${namespace}:homekit-setup-id`).digest();
	return [...digest.subarray(0, 4)].map(byte => alphabet[byte % alphabet.length]).join('');
}

/**
 * Creates the HomeKit setup URI used for pairing and QR code generation.
 *
 * @param {string} pin HomeKit setup code
 * @param {string} namespace ioBroker adapter namespace
 * @returns {string} HomeKit setup URI
 */
function homekitSetupUri(pin, namespace) {
	const pinDigits = pin.replaceAll('-', '');
	if (!/^\d{8}$/.test(pinDigits)) {
		throw new Error('Enter a valid HomeKit setup code');
	}

	const buffer = Buffer.alloc(8);
	let valueLow = Number.parseInt(pinDigits, 10);
	valueLow |= 1 << 28;
	buffer.writeUInt32BE(2 >> 1, 0);
	buffer.writeUInt32BE(valueLow, 4);
	let payload = (buffer.readUInt32BE(4) + buffer.readUInt32BE(0) * 0x100000000).toString(36).toUpperCase();
	payload = payload.padStart(9, '0');
	return `X-HM://${payload}${homekitSetupId(namespace)}`;
}

/**
 * Generates a PNG QR code for a HomeKit setup URI.
 *
 * @param {string} pin HomeKit setup code
 * @param {string} namespace ioBroker adapter namespace
 * @returns {Promise<Buffer>} PNG image
 */
async function homekitQrCode(pin, namespace) {
	return QRCode.toBuffer(homekitSetupUri(pin, namespace), {
		type: 'png',
		width: 512,
		errorCorrectionLevel: 'M',
		margin: 4,
	});
}

/**
 * Validates adapter settings and creates the Homebridge configuration.
 *
 * @param {object} settings Adapter native configuration
 * @param {string} namespace ioBroker adapter namespace
 * @returns {object} Homebridge configuration
 */
function createHomebridgeConfig(settings, namespace) {
	const host = typeof settings.protectHost === 'string' ? settings.protectHost.trim() : '';
	const username = typeof settings.protectUsername === 'string' ? settings.protectUsername.trim() : '';
	const password = typeof settings.protectPassword === 'string' ? settings.protectPassword : '';
	const bridgeName = typeof settings.bridgeName === 'string' ? settings.bridgeName.trim() : '';
	const bridgePinSetting = typeof settings.bridgePin === 'string' ? settings.bridgePin.trim() : '';
	let resolvedBridgePin = bridgePinSetting || bridgePin(namespace);
	const bridgePort = Number(settings.bridgePort);

	if (!host || /[/?#@\s]/.test(host) || host.includes('://')) {
		throw new Error('Enter a Protect hostname or IP address without a URL scheme or path');
	}
	if (!username || !password) {
		throw new Error('Enter the credentials of a dedicated Protect local-access user');
	}
	if (!bridgeName || bridgeName.length > 64) {
		throw new Error('Enter a HomeKit bridge name (maximum 64 characters)');
	}
	const pinDigits = resolvedBridgePin.replaceAll('-', '');
	if (
		!/^(\d{8}|\d{3}-\d{2}-\d{3})$/.test(resolvedBridgePin) ||
		/^(.)\1{7}$/.test(pinDigits) ||
		['12345678', '87654321'].includes(pinDigits)
	) {
		throw new Error(
			'Invalid HomeKit setup code: enter eight digits, not all identical or sequential, or clear the setup code field to generate one',
		);
	}
	resolvedBridgePin = `${pinDigits.slice(0, 3)}-${pinDigits.slice(3, 5)}-${pinDigits.slice(5)}`;
	if (!Number.isInteger(bridgePort) || bridgePort < 1024 || bridgePort > 65535) {
		throw new Error('The HomeKit bridge port must be between 1024 and 65535');
	}

	return {
		bridge: {
			name: bridgeName,
			username: bridgeUsername(namespace),
			port: bridgePort,
			pin: resolvedBridgePin,
			setupID: homekitSetupId(namespace),
			advertiser: 'ciao',
		},
		accessories: [],
		platforms: [
			{
				platform: 'UniFi Protect',
				name: 'UniFi Protect',
				options: [],
				controllers: [
					{
						address: host,
						username,
						password,
						verifyTls: settings.verifyTls === true,
					},
				],
			},
		],
	};
}

/**
 * Stores the Homebridge configuration with restrictive file permissions.
 *
 * @param {string} directory Private Homebridge user directory
 * @param {object} config Homebridge configuration
 * @returns {Promise<string>} Path to the generated configuration file
 */
async function writeHomebridgeConfig(directory, config) {
	await fs.mkdir(directory, { recursive: true, mode: 0o700 });
	await fs.chmod(directory, 0o700);

	const configPath = path.join(directory, 'config.json');
	const temporaryPath = `${configPath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
	try {
		await fs.writeFile(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
		await fs.chmod(temporaryPath, 0o600);
		await fs.rename(temporaryPath, configPath);
		await fs.chmod(configPath, 0o600);
	} catch (error) {
		await fs.rm(temporaryPath, { force: true });
		throw error;
	}
	return configPath;
}

module.exports = {
	bridgeUsername,
	bridgePin,
	homekitSetupId,
	homekitSetupUri,
	homekitQrCode,
	createHomebridgeConfig,
	writeHomebridgeConfig,
};
