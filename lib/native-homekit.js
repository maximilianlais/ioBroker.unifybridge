'use strict';

const { EventEmitter } = require('node:events');
const { lookup } = require('node:dns/promises');
const { createSocket } = require('node:dgram');
const { isIP, createServer } = require('node:net');
const hap = require('@homebridge/hap-nodejs');
const { version } = require('../package.json');

const APIEvent = Object.freeze({
	DID_FINISH_LAUNCHING: 'didFinishLaunching',
	SHUTDOWN: 'shutdown',
});

/** Minimal PlatformAccessory mirror used by the UniFi Protect platform. */
class PlatformAccessory extends EventEmitter {
	/** Constructs a HAP-backed platform accessory. */
	/**
	 * @param displayName Accessory name
	 * @param uuid Stable accessory UUID
	 * @param category Optional HAP category
	 */
	constructor(displayName, uuid, category) {
		super();
		this._associatedPlugin = undefined;
		this._associatedPlatform = undefined;
		this.context = {};
		this._associatedHAPAccessory = new hap.Accessory(displayName, uuid);
		if (category) {
			this._associatedHAPAccessory.category = category;
		}
		this.displayName = this._associatedHAPAccessory.displayName;
		this.UUID = this._associatedHAPAccessory.UUID;
		this.category = category || hap.Categories.OTHER;
		this.services = this._associatedHAPAccessory.services;
		this._associatedHAPAccessory.on(hap.AccessoryEventTypes.IDENTIFY, (paired, callback) => {
			this.emit('identify', paired, () => {});
			callback();
		});
	}

	/** Updates the accessory display name. */
	/** @param name New display name */
	updateDisplayName(name) {
		if (name) {
			this.displayName = name;
			this._associatedHAPAccessory.displayName = name;
		}
	}

	/** Adds a service to the accessory. */
	/**
	 * @param service Service constructor or instance
	 * @param args Constructor arguments
	 */
	addService(service, ...args) {
		return this._associatedHAPAccessory.addService(service, ...args);
	}

	/** Removes a service from the accessory. */
	/** @param service Service to remove */
	removeService(service) {
		this._associatedHAPAccessory.removeService(service);
	}

	/** Finds a service by name or constructor. */
	/** @param name Service name or constructor */
	getService(name) {
		return this._associatedHAPAccessory.getService(name);
	}

	/** Finds a service by UUID and subtype. */
	/**
	 * @param uuid Service UUID
	 * @param subType Optional service subtype
	 */
	getServiceById(uuid, subType) {
		return this._associatedHAPAccessory.getServiceById(uuid, subType);
	}

	/** Configures a HAP controller. */
	/** @param controller HAP controller */
	configureController(controller) {
		this._associatedHAPAccessory.configureController(controller);
	}

	/** Removes a HAP controller. */
	/** @param controller HAP controller */
	removeController(controller) {
		this._associatedHAPAccessory.removeController(controller);
	}
}

/** HAP API surface exposed to the UniFi Protect platform. */
class NativeHomekitApi extends EventEmitter {
	/** Creates the native platform API. */
	constructor() {
		super();
		this.hap = hap;
		this.platformAccessory = PlatformAccessory;
		this.platforms = [];
		this.accessories = new Map();
		this.externalAccessories = new Map();
		this.bridge = null;
		this.adapter = null;
	}

	/** Registers a UniFi Protect platform class. */
	/**
	 * @param plugin Plugin identifier
	 * @param platformName Platform name
	 * @param platformClass Platform class
	 */
	registerPlatform(plugin, platformName, platformClass) {
		this.platformName = platformName;
		this.platformClass = platformClass;
	}

	/** Registers bridged accessories with the native HAP bridge. */
	/**
	 * @param plugin Plugin identifier
	 * @param platformName Platform name
	 * @param accessories Accessory list
	 */
	registerPlatformAccessories(plugin, platformName, accessories) {
		for (const accessory of accessories) {
			accessory._associatedPlugin = plugin;
			accessory._associatedPlatform = platformName;
			this.accessories.set(accessory.UUID, accessory);
			if (this.bridge) {
				this.bridge.addBridgedAccessory(accessory._associatedHAPAccessory, true);
			}
		}
	}

	/** Records external accessories for native HAP publication. */
	/**
	 * @param plugin Plugin identifier
	 * @param accessories External accessory list
	 */
	publishExternalAccessories(plugin, accessories) {
		for (const accessory of accessories) {
			accessory._associatedPlugin = plugin;
			this.externalAccessories.set(accessory.UUID, accessory);
		}
	}

	/** Accepts accessory updates from the platform. */
	/** @param _accessories Updated accessories */
	updatePlatformAccessories(_accessories) {}

	/** Removes accessories from the native HAP bridge. */
	/**
	 * @param plugin Plugin identifier
	 * @param platformName Platform name
	 * @param accessories Accessory list
	 */
	unregisterPlatformAccessories(plugin, platformName, accessories) {
		for (const accessory of accessories) {
			this.accessories.delete(accessory.UUID);
			if (this.bridge) {
				this.bridge.removeBridgedAccessory(accessory._associatedHAPAccessory);
			}
		}
	}
}

/** Creates an adapter-backed logger for the UniFi Protect platform. */
/** @param adapter ioBroker adapter instance */
function adapterLogger(adapter) {
	const log =
		level =>
		(...args) => {
			const text = args
				.map(value => (typeof value === 'string' ? value : String(value)))
				.join(' ')
				.replaceAll('Homebridge', 'UniFi HomeKit')
				.replaceAll('homebridge', 'UniFi HomeKit');
			if (level === 'debug') {
				adapter.log.debug(text);
			} else if (level === 'warn') {
				adapter.log.warn(text);
			} else if (level === 'error') {
				adapter.log.error(text);
			} else {
				adapter.log.info(text);
			}
		};
	return {
		debug: log('debug'),
		info: log('info'),
		warn: log('warn'),
		error: log('error'),
		success: log('info'),
	};
}

/** Native HAP runtime that hosts the UniFi Protect platform. */
class NativeHomekit {
	/** Constructs the native HAP runtime. */
	/**
	 * @param adapter ioBroker adapter instance
	 * @param settings Native bridge settings
	 */
	constructor(adapter, settings) {
		this.adapter = adapter;
		this.settings = settings;
		this.api = new NativeHomekitApi();
		this.api.adapter = adapter;
		this.bridge = null;
		this.platform = null;
		this.stopping = false;
		this.status = 'starting';
		this.lastError = '';
		this.statusTimer = null;
	}

	/** Starts the native HAP bridge and Protect platform. */
	async start() {
		hap.HAPStorage.setCustomStoragePath(this.settings.storageDir);

		this.bridge = await this.createBridge();
		this.api.bridge = this.bridge;
		this.bridge.on(hap.AccessoryEventTypes.LISTENING, () => {
			this.status = 'published';
			void this.adapter.setStateAsync('info.homekitStatus', 'published', true);
		});

		const { default: registerPlugin } = await import('homebridge-unifi-protect');
		registerPlugin(this.api);
		if (!this.api.platformClass) {
			throw new Error('UniFi Protect platform is not registered');
		}

		this.platform = new this.api.platformClass(
			adapterLogger(this.adapter),
			{
				controllers: [
					{
						address: this.settings.protectHost,
						username: this.settings.protectUsername,
						password: this.settings.protectPassword,
						verifyTls: this.settings.verifyTls,
					},
				],
				options: [],
				debug: false,
			},
			this.api,
		);

		await this.platform.launchControllers();

		const ports = homekitAccessoryPorts(this.settings.bridgePort, this.api.externalAccessories.size);
		await assertTcpPortAvailable(this.settings.bridgePort);
		await Promise.all(ports.map(port => assertTcpPortAvailable(port)));

		let externalIndex = 0;
		for (const accessory of this.api.externalAccessories.values()) {
			try {
				await accessory._associatedHAPAccessory.publish(
					{
						username: bridgeUsernameForAccessory(accessory.UUID),
						pincode: this.settings.bridgePin,
						category: accessory.category,
						setupID: this.settings.setupId,
						port: ports[externalIndex],
						bind: '0.0.0.0',
						advertiser: hap.MDNSAdvertiser.CIAO,
					},
					false,
				);
				externalIndex++;
			} catch (error) {
				this.status = 'error';
				this.lastError = error.message;
				await this.adapter.setStateAsync('info.homekitStatus', 'error', true);
				throw error;
			}
		}

		try {
			await this.bridge.publish(
				{
					username: this.settings.username,
					pincode: this.settings.bridgePin,
					setupID: this.settings.setupId,
					port: this.settings.bridgePort,
					bind: '0.0.0.0',
					category: hap.Categories.BRIDGE,
					advertiser: hap.MDNSAdvertiser.CIAO,
				},
				false,
			);
		} catch (error) {
			this.status = 'error';
			this.lastError = error.message;
			await this.adapter.setStateAsync('info.homekitStatus', 'error', true);
			throw error;
		}
		this.status = 'published';
		await this.adapter.setStateAsync('info.homekitStatus', 'published', true);
		this.statusTimer = this.adapter.setInterval(() => {
			void this.updateStatus();
		}, 5000);
		await this.updateStatus();
	}

	/** Creates the bridge and sets its Apple Home information. */
	async createBridge() {
		const bridge = new hap.Bridge(this.settings.bridgeName, hap.uuid.generate(this.settings.username));
		let address;
		try {
			address = await localAddressForHost(this.settings.protectHost);
		} catch (error) {
			address = 'Unavailable';
			this.adapter.log.warn(`Unable to determine the bridge IP address for Apple Home: ${error.message}`);
		}
		const information = bridge.getService(hap.Service.AccessoryInformation);
		if (!information) {
			throw new Error('HomeKit bridge accessory information is unavailable');
		}
		information
			.setCharacteristic(hap.Characteristic.Manufacturer, 'ioBroker')
			.setCharacteristic(hap.Characteristic.SerialNumber, address)
			.setCharacteristic(hap.Characteristic.Model, this.adapter.name)
			.setCharacteristic(hap.Characteristic.FirmwareRevision, version);
		return bridge;
	}

	/** Reads the current Protect connection state. */
	getProtectStatus() {
		const controller = this.platform?.controllers?.[0];
		if (!controller || !controller.client?.connection) {
			return { connected: false, status: 'starting', detail: '' };
		}
		return {
			connected: controller.isAvailable === true,
			status: controller.phase || (controller.isAvailable ? 'running' : 'lost'),
			detail: controller.client?.connection?.state || '',
		};
	}

	/** Updates adapter connection and status states. */
	/** Updates adapter connection and status states. */
	async updateStatus() {
		const protect = this.getProtectStatus();
		await this.adapter.setStateAsync('info.protectStatus', protect.detail || protect.status, true);
		await this.adapter.setStateAsync('info.connection', this.status === 'published' && protect.connected, true);
	}

	/** Stops the HAP bridge and Protect platform. */
	/** Stops the native HAP runtime. */
	async stop() {
		if (this.stopping) {
			return;
		}
		this.stopping = true;
		if (this.statusTimer) {
			this.adapter.clearInterval(this.statusTimer);
			this.statusTimer = null;
		}
		this.api.emit(APIEvent.SHUTDOWN);
		for (const accessory of this.api.externalAccessories.values()) {
			try {
				await accessory._associatedHAPAccessory.unpublish();
			} catch (error) {
				this.adapter.log.warn(
					`Unable to stop external HomeKit accessory ${accessory.displayName}: ${error.message}`,
				);
			}
		}
		if (this.bridge) {
			await this.bridge.unpublish();
		}
		await this.adapter.setStateAsync('info.homekitStatus', 'stopped', true);
		await this.adapter.setStateAsync('info.protectStatus', 'stopped', true);
		await this.adapter.setStateAsync('info.connection', false, true);
	}
}

/** @param {string} host Protect controller hostname or IP address */
async function localAddressForHost(host) {
	const target = host.trim();
	const hostname = isIP(target) ? target : new URL(`https://${target}`).hostname.replace(/^\[|\]$/g, '');
	const { address, family } = await lookup(hostname);
	const socket = createSocket(family === 6 ? 'udp6' : 'udp4');
	try {
		await new Promise((resolve, reject) => {
			socket.once('error', reject);
			socket.connect(9, address, () => resolve(undefined));
		});
		return socket.address().address;
	} finally {
		socket.close();
	}
}

function bridgeUsernameForAccessory(uuid) {
	const digest = require('node:crypto').createHash('sha256').update(uuid).digest();
	const bytes = [...digest.subarray(0, 6)];
	bytes[0] = (bytes[0] & 0xfe) | 0x02;
	return bytes
		.map(byte => byte.toString(16).padStart(2, '0'))
		.join(':')
		.toUpperCase();
}

/**
 * Creates unique TCP ports for external HAP accessories.
 *
 * @param {number} bridgePort Base HomeKit bridge port
 * @param {number} externalAccessoryCount Number of external accessories
 * @returns {number[]} Assigned external accessory ports
 */
function homekitAccessoryPorts(bridgePort, externalAccessoryCount) {
	if (!Number.isInteger(bridgePort) || bridgePort < 1024 || bridgePort > 65535) {
		throw new Error('The HomeKit bridge port must be between 1024 and 65535');
	}
	if (!Number.isInteger(externalAccessoryCount) || externalAccessoryCount < 0) {
		throw new Error('Invalid external accessory count');
	}
	const lastPort = bridgePort + externalAccessoryCount;
	if (lastPort > 65535) {
		throw new Error(
			`The configured HomeKit bridge port leaves no available ports for ${externalAccessoryCount} external accessories`,
		);
	}
	return Array.from({ length: externalAccessoryCount }, (_, index) => bridgePort + index + 1);
}

/**
 * Checks whether a TCP port can be bound on all local IPv4 interfaces.
 *
 * @param {number} port TCP port to check
 * @returns {Promise<void>}
 */
async function assertTcpPortAvailable(port) {
	await new Promise((resolve, reject) => {
		const server = createServer();
		server.unref();
		server.once('error', error => {
			if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'EADDRINUSE') {
				reject(
					new Error(
						`TCP port ${port} is already in use. Configure a different HomeKit bridge port or stop the program using this port.`,
					),
				);
			} else {
				reject(error);
			}
		});
		server.listen({ port, host: '0.0.0.0', exclusive: true }, () => {
			server.close(() => resolve(undefined));
		});
	});
}

module.exports = {
	NativeHomekit,
	PlatformAccessory,
	APIEvent,
	homekitAccessoryPorts,
	assertTcpPortAvailable,
};
