'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const utils = require('@iobroker/adapter-core');
const {
	createHomebridgeConfig,
	writeHomebridgeConfig,
	homekitSetupUri,
	homekitQrCode,
} = require('./lib/homebridge-config');
const { cameraChannelId, cameraStreamUrl, snapshotDataUrl } = require('./lib/protect-media');

class Unifybridge extends utils.Adapter {
	constructor(options) {
		super({
			...options,
			name: 'unifybridge',
		});

		this.homebridgeProcess = null;
		this.homebridgeConfigPath = null;
		this.pairingInitialization = null;
		this.restartTimer = null;
		this.restartDelay = 1000;
		this.protectClient = null;
		this.mediaAbortController = null;
		this.protectConnectPromise = null;
		this.protectConnectAbortController = null;
		this.protectRetryTimer = null;
		this.protectRetryDelay = 5000;
		this.mediaRefreshTimer = null;
		this.snapshotIntervalMs = 60_000;
		this.lastSnapshotAt = new Map();
		this.mediaRefreshRunning = false;
		this.mediaRefreshPromise = null;
		this.shuttingDown = false;
		this.on('ready', () => {
			this.pairingInitialization = this.onReady();
			void this.pairingInitialization.catch(error =>
				this.log.error(`Unable to initialize the adapter: ${error.message}`),
			);
		});
		this.on('unload', this.onUnload.bind(this));
		this.on('message', this.onMessage.bind(this));
	}

	async onReady() {
		await this.setStateAsync('info.connection', false, true);
		for (const [id, name] of [
			['homekitSetupCode', 'HomeKit setup code'],
			['homekitSetupUri', 'HomeKit setup URI'],
			['homekitSetupQrCode', 'HomeKit QR code file'],
		]) {
			await this.setObjectNotExistsAsync(`info.${id}`, {
				type: 'state',
				common: { name, role: 'text', type: 'string', read: true, write: false },
				native: {},
			});
			await this.setStateChangedAsync(`info.${id}`, '', true);
		}

		if (
			['protectHost', 'protectUsername', 'protectPassword'].some(
				key => typeof this.config[key] !== 'string' || !this.config[key].trim(),
			)
		) {
			this.log.warn('Configure the Protect host and dedicated local-user credentials in the adapter settings');
			return;
		}

		try {
			await this.setObjectNotExistsAsync('cameras', {
				type: 'channel',
				common: { name: 'Cameras' },
				native: {},
			});
			const homebridgeDir = path.join(utils.getAbsoluteInstanceDataDir(this), 'homebridge');
			const config = createHomebridgeConfig(this.config, this.namespace);
			this.homebridgeConfigPath = await writeHomebridgeConfig(homebridgeDir, config);

			const setupUri = homekitSetupUri(config.bridge.pin, this.namespace);
			const qrCode = await homekitQrCode(config.bridge.pin, this.namespace);
			let qrCodeFile = '';
			try {
				await this.setObjectNotExistsAsync('files', {
					type: 'meta',
					common: { name: 'HomeKit pairing files', type: 'meta.user' },
					native: {},
				});
				await this.writeFileAsync(`${this.namespace}.files`, 'homekit-qr.png', qrCode);
				qrCodeFile = `/files/${this.namespace}.files/homekit-qr.png`;
			} catch (error) {
				this.log.warn(
					`Unable to store the HomeKit QR image; use the adapter settings instead: ${error.message}`,
				);
			}
			await this.setStateAsync('info.homekitSetupCode', config.bridge.pin, true);
			await this.setStateAsync('info.homekitSetupUri', setupUri, true);
			await this.setStateAsync('info.homekitSetupQrCode', qrCodeFile, true);
			this.startHomebridge(homebridgeDir);
			void this.startProtectMedia();
		} catch (error) {
			this.log.error(`Unable to start the HomeKit bridge: ${error.message}`);
		}
	}

	/**
	 * @param {ioBroker.Message} message Incoming adapter message
	 */
	async onMessage(message) {
		if (!message?.callback) {
			return;
		}
		if (message.command === 'help') {
			this.sendTo(
				message.from,
				message.command,
				{
					help:
						'Bridges UniFi Protect devices to Apple Home.\nCommands (sendTo unifybridge.0):\n' +
						'- help {}: returns this description and the command list.\n' +
						'- getHomekitQrCode: for the settings, not for agents.',
					commands: [
						{ command: 'help', write: false },
						{ command: 'getHomekitQrCode', write: false },
					],
				},
				message.callback,
			);
			return;
		}
		if (message.command === 'getHomekitQrCode') {
			try {
				await this.pairingInitialization;
				const state = await this.getStateAsync('info.homekitSetupCode');
				const image =
					typeof state?.val === 'string' && state.val
						? `data:image/png;base64,${(await homekitQrCode(state.val, this.namespace)).toString('base64')}`
						: '';
				this.sendTo(message.from, message.command, image, message.callback);
			} catch (error) {
				this.log.error(`Unable to generate the HomeKit QR code: ${error.message}`);
				this.sendTo(message.from, message.command, '', message.callback);
			}
			return;
		}
		this.sendTo(message.from, message.command, { error: `Unknown command: ${message.command}` }, message.callback);
	}

	startProtectMedia() {
		if (this.shuttingDown || this.protectClient || this.protectConnectPromise) {
			return this.protectConnectPromise;
		}

		this.protectConnectPromise = this.connectProtectMedia();
		return this.protectConnectPromise;
	}

	async connectProtectMedia() {
		this.protectConnectAbortController = new AbortController();
		try {
			const { ProtectClient } = await import('unifi-protect');
			if (this.shuttingDown) {
				return;
			}

			const client = await ProtectClient.connect({
				host: this.config.protectHost,
				username: this.config.protectUsername,
				password: this.config.protectPassword,
				verifyTls: this.config.verifyTls === true,
				signal: this.protectConnectAbortController.signal,
			});
			if (this.shuttingDown) {
				await client[Symbol.asyncDispose]();
				return;
			}

			this.protectClient = client;
			this.mediaAbortController = new AbortController();
			this.protectRetryDelay = 5000;
			const configuredInterval = Number(this.config.snapshotInterval);
			this.snapshotIntervalMs =
				Number.isFinite(configuredInterval) && configuredInterval >= 0 && configuredInterval <= 3600
					? configuredInterval * 1000
					: 60_000;
			await this.refreshCameraDatapoints();
			this.mediaRefreshTimer = setInterval(
				() => {
					void this.refreshCameraDatapoints();
				},
				Math.max(1000, Math.min(60_000, this.snapshotIntervalMs || 60_000)),
			);
			this.mediaRefreshTimer.unref();
		} catch (error) {
			if (!this.shuttingDown) {
				this.log.warn(`Unable to connect to Protect for camera media datapoints: ${error.message}`);
				this.scheduleProtectRetry();
			}
		} finally {
			this.protectConnectAbortController = null;
			this.protectConnectPromise = null;
		}
	}

	scheduleProtectRetry() {
		if (this.shuttingDown || this.protectRetryTimer) {
			return;
		}

		const delay = this.protectRetryDelay;
		this.protectRetryDelay = Math.min(this.protectRetryDelay * 2, 60_000);
		this.protectRetryTimer = setTimeout(() => {
			this.protectRetryTimer = null;
			void this.startProtectMedia();
		}, delay);
		this.protectRetryTimer.unref();
	}

	async refreshCameraDatapoints() {
		const client = this.protectClient;
		if (!client || this.shuttingDown) {
			return;
		}
		if (this.mediaRefreshRunning) {
			return this.mediaRefreshPromise;
		}

		this.mediaRefreshRunning = true;
		this.mediaRefreshPromise = this.updateCameraDatapoints(client);
		try {
			await this.mediaRefreshPromise;
		} finally {
			this.mediaRefreshRunning = false;
			this.mediaRefreshPromise = null;
		}
	}

	async updateCameraDatapoints(client) {
		try {
			const cameras = client.cameras;
			const activeCameraIds = new Set(cameras.map(camera => camera.id));
			for (const camera of cameras) {
				if (this.shuttingDown) {
					break;
				}

				const channelId = cameraChannelId(camera.id);
				const streamId = `${channelId}.liveStream`;
				const snapshotId = `${channelId}.snapshot`;
				try {
					await this.setObjectNotExistsAsync(channelId, {
						type: 'channel',
						common: { name: camera.name },
						native: { protectId: camera.id },
					});
					await this.setObjectNotExistsAsync(streamId, {
						type: 'state',
						common: {
							name: `${camera.name} live stream`,
							type: 'string',
							role: 'url.cam',
							read: true,
							write: false,
						},
						native: { protectId: camera.id },
					});
					await this.setObjectNotExistsAsync(snapshotId, {
						type: 'state',
						common: {
							name: `${camera.name} snapshot`,
							type: 'string',
							role: 'text.url',
							read: true,
							write: false,
						},
						native: { protectId: camera.id },
					});

					const streamUrl = cameraStreamUrl(
						this.config.protectHost,
						client.nvr.rtspPort,
						camera.config.channels,
					);
					await this.setStateAsync(streamId, streamUrl, true);

					const lastSnapshotAt = this.lastSnapshotAt.get(camera.id) || 0;
					if (this.snapshotIntervalMs === 0 || Date.now() - lastSnapshotAt < this.snapshotIntervalMs) {
						continue;
					}

					try {
						const snapshot = await camera.snapshot({
							width: 640,
							signal: this.mediaAbortController?.signal,
						});
						await this.setStateAsync(snapshotId, snapshotDataUrl(snapshot), true);
						this.lastSnapshotAt.set(camera.id, Date.now());
					} catch (error) {
						if (!this.shuttingDown) {
							this.log.warn(
								`Unable to refresh snapshot for Protect camera ${camera.id}: ${error.message}`,
							);
						}
					}
				} catch (error) {
					if (!this.shuttingDown) {
						this.log.warn(
							`Unable to update media datapoints for Protect camera ${camera.id}: ${error.message}`,
						);
					}
				}
			}
			await this.removeStaleCameraChannels(activeCameraIds);
		} catch (error) {
			if (!this.shuttingDown) {
				this.log.warn(`Unable to enumerate Protect cameras for media datapoints: ${error.message}`);
			}
		}
	}

	async removeStaleCameraChannels(activeCameraIds) {
		const prefix = `${this.namespace}.cameras.`;
		try {
			const { rows } = await this.getObjectListAsync({ startkey: prefix, endkey: `${prefix}\u9999` });
			for (const row of rows) {
				if (
					row.value.type !== 'channel' ||
					!row.value.native?.protectId ||
					activeCameraIds.has(row.value.native.protectId) ||
					!row.id.startsWith(`${this.namespace}.`)
				) {
					continue;
				}

				await this.delObjectAsync(row.id.slice(this.namespace.length + 1), { recursive: true });
			}
		} catch (error) {
			if (!this.shuttingDown) {
				this.log.warn(`Unable to remove stale Protect camera datapoints: ${error.message}`);
			}
		}
	}

	startHomebridge(homebridgeDir) {
		const packageDir = path.resolve(path.dirname(require.resolve('homebridge')), '..');
		const executable = path.join(packageDir, 'bin', 'homebridge');
		const pluginDir = path.resolve(__dirname, 'node_modules');

		this.log.info('Starting the managed Homebridge service');
		const child = spawn(
			process.execPath,
			[executable, '-U', homebridgeDir, '-P', pluginDir, '--strict-plugin-resolution'],
			{
				cwd: homebridgeDir,
				stdio: ['ignore', 'pipe', 'pipe'],
				windowsHide: true,
			},
		);
		this.homebridgeProcess = child;

		readline
			.createInterface({ input: child.stdout })
			.on('line', line => line && this.log.info(`Homebridge: ${line}`));
		readline
			.createInterface({ input: child.stderr })
			.on('line', line => line && this.log.warn(`Homebridge: ${line}`));

		const stableTimer = setTimeout(() => {
			this.restartDelay = 1000;
		}, 60_000);
		stableTimer.unref();
		child.once('spawn', () => {
			void this.setStateAsync('info.connection', true, true);
		});
		child.once('error', error => {
			clearTimeout(stableTimer);
			this.log.error(`Homebridge process error: ${error.message}`);
			this.scheduleRestart(child, homebridgeDir);
		});
		child.once('exit', (code, signal) => {
			clearTimeout(stableTimer);
			if (code !== 0 && !this.shuttingDown) {
				this.log.warn(`Homebridge exited (code ${code ?? 'unknown'}, signal ${signal ?? 'none'})`);
			}
			this.scheduleRestart(child, homebridgeDir);
		});
	}

	scheduleRestart(child, homebridgeDir) {
		if (this.shuttingDown || this.homebridgeProcess !== child || this.restartTimer) {
			return;
		}

		this.homebridgeProcess = null;
		void this.setStateAsync('info.connection', false, true);
		const delay = this.restartDelay;
		this.restartDelay = Math.min(this.restartDelay * 2, 60_000);
		this.log.warn(`Restarting Homebridge in ${delay / 1000} seconds`);
		this.restartTimer = setTimeout(() => {
			this.restartTimer = null;
			if (!this.shuttingDown) {
				this.startHomebridge(homebridgeDir);
			}
		}, delay);
		this.restartTimer.unref();
	}

	onUnload(callback) {
		this.shuttingDown = true;
		if (this.restartTimer) {
			clearTimeout(this.restartTimer);
			this.restartTimer = null;
		}

		const child = this.homebridgeProcess;
		this.homebridgeProcess = null;
		if (!child || child.exitCode !== null || child.signalCode !== null) {
			void this.finishUnload(callback);
			return;
		}

		let finished = false;
		const finish = async () => {
			if (finished) {
				return;
			}
			finished = true;
			clearTimeout(killTimer);
			await this.finishUnload(callback);
		};
		const killTimer = setTimeout(() => {
			child.kill('SIGKILL');
			finish();
		}, 5000);
		killTimer.unref();
		child.once('exit', finish);
		child.kill('SIGTERM');
	}

	async finishUnload(callback) {
		try {
			if (this.mediaRefreshTimer) {
				clearInterval(this.mediaRefreshTimer);
				this.mediaRefreshTimer = null;
			}
			if (this.protectRetryTimer) {
				clearTimeout(this.protectRetryTimer);
				this.protectRetryTimer = null;
			}
			this.protectConnectAbortController?.abort();
			this.mediaAbortController?.abort();
			if (this.protectConnectPromise) {
				await this.protectConnectPromise;
			}
			if (this.mediaRefreshPromise) {
				await this.mediaRefreshPromise;
			}
			if (this.protectClient) {
				await this.protectClient[Symbol.asyncDispose]();
			}
			this.protectClient = null;
			this.mediaAbortController = null;
			if (this.homebridgeConfigPath) {
				await fs.rm(this.homebridgeConfigPath, { force: true });
				this.homebridgeConfigPath = null;
			}
		} catch (error) {
			this.log.warn(`Unable to remove the temporary Homebridge credentials file: ${error.message}`);
		} finally {
			callback();
		}
	}
}

if (require.main !== module) {
	module.exports = options => new Unifybridge(options);
} else {
	new Unifybridge();
}
