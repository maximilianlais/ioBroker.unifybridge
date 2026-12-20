'use strict';

const { createHash, randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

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
	const bridgePin = typeof settings.bridgePin === 'string' ? settings.bridgePin.trim() : '';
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
	const pinDigits = bridgePin.replaceAll('-', '');
	if (
		!/^\d{3}-\d{2}-\d{3}$/.test(bridgePin) ||
		/^(.)\1{7}$/.test(pinDigits) ||
		['12345678', '87654321'].includes(pinDigits)
	) {
		throw new Error('Enter a unique HomeKit setup code in the format 123-45-678');
	}
	if (!Number.isInteger(bridgePort) || bridgePort < 1024 || bridgePort > 65535) {
		throw new Error('The HomeKit bridge port must be between 1024 and 65535');
	}

	return {
		bridge: {
			name: bridgeName,
			username: bridgeUsername(namespace),
			port: bridgePort,
			pin: bridgePin,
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

module.exports = { bridgeUsername, createHomebridgeConfig, writeHomebridgeConfig };
