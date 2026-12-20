'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const utils = require('@iobroker/adapter-core');
const { createHomebridgeConfig, writeHomebridgeConfig } = require('./lib/homebridge-config');

class Unifybridge extends utils.Adapter {
	constructor(options) {
		super({
			...options,
			name: 'unifybridge',
		});

		this.homebridgeProcess = null;
		this.homebridgeConfigPath = null;
		this.restartTimer = null;
		this.restartDelay = 1000;
		this.shuttingDown = false;
		this.on('ready', this.onReady.bind(this));
		this.on('unload', this.onUnload.bind(this));
	}

	async onReady() {
		await this.setStateAsync('info.connection', false, true);

		if (
			['protectHost', 'protectUsername', 'protectPassword'].some(
				key => typeof this.config[key] !== 'string' || !this.config[key].trim(),
			)
		) {
			this.log.warn('Configure the Protect host and dedicated local-user credentials in the adapter settings');
			return;
		}

		try {
			const homebridgeDir = path.join(utils.getAbsoluteInstanceDataDir(this), 'homebridge');
			const config = createHomebridgeConfig(this.config, this.namespace);
			this.homebridgeConfigPath = await writeHomebridgeConfig(homebridgeDir, config);
			this.startHomebridge(homebridgeDir);
		} catch (error) {
			this.log.error(`Unable to start the HomeKit bridge: ${error.message}`);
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
