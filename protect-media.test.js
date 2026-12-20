'use strict';

const assert = require('node:assert/strict');
const { cameraChannelId, cameraStreamUrl, snapshotDataUrl } = require('./lib/protect-media');

describe('Protect camera media datapoints', () => {
	it('creates safe, distinct ioBroker channel IDs from camera IDs', () => {
		assert.match(cameraChannelId('aa:bb:cc'), /^cameras\.[A-Za-z0-9_-]+$/);
		assert.notEqual(cameraChannelId('aa:bb:cc'), cameraChannelId('aa_bb_cc'));
	});

	it('publishes the highest-resolution enabled RTSP channel with SRTP', () => {
		const url = cameraStreamUrl('protect.local', 7441, [
			{ isRtspEnabled: true, rtspAlias: 'low', width: 640, height: 360 },
			{ isRtspEnabled: true, rtspAlias: 'high', width: 1920, height: 1080 },
			{ isRtspEnabled: false, rtspAlias: 'disabled', width: 3840, height: 2160 },
		]);

		assert.equal(url, 'rtsps://protect.local:7441/high?enableSrtp');
	});

	it('does not publish a stream URL when RTSP is disabled', () => {
		assert.equal(
			cameraStreamUrl('protect.local', 7441, [
				{ isRtspEnabled: false, rtspAlias: 'disabled', width: 1920, height: 1080 },
			]),
			'',
		);
	});

	it('formats IPv6 hosts and snapshot bytes as URLs', () => {
		assert.equal(
			cameraStreamUrl('2001:db8::1', 7441, [
				{ isRtspEnabled: true, rtspAlias: 'camera', width: 1920, height: 1080 },
			]),
			'rtsps://[2001:db8::1]:7441/camera?enableSrtp',
		);
		assert.equal(snapshotDataUrl(Buffer.from('jpeg')), 'data:image/jpeg;base64,anBlZw==');
	});
});
