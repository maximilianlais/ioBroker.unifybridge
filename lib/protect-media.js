'use strict';

/**
 * Creates a safe ioBroker channel ID for a Protect camera.
 *
 * @param {string} cameraId Protect camera ID
 * @returns {string} ioBroker channel ID
 */
function cameraChannelId(cameraId) {
	return `cameras.${Buffer.from(String(cameraId)).toString('base64url')}`;
}

/**
 * Builds an RTSP-over-TLS URL for an enabled Protect RTSP channel.
 *
 * @param {string} host Protect host
 * @param {number} port Protect RTSP port
 * @param {object} channel Protect camera channel
 * @returns {string} RTSP URL or an empty string when the channel is unavailable
 */
function rtspUrl(host, port, channel) {
	if (
		!channel ||
		channel.isRtspEnabled !== true ||
		typeof channel.rtspAlias !== 'string' ||
		!channel.rtspAlias.trim() ||
		!Number.isInteger(port) ||
		port < 1 ||
		port > 65535
	) {
		return '';
	}

	const authorityHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
	const url = new URL(`rtsps://${authorityHost}:${port}`);
	return `rtsps://${url.host}/${channel.rtspAlias}?enableSrtp`;
}

/**
 * Selects the highest-resolution enabled RTSP channel for a camera.
 *
 * @param {string} host Protect host
 * @param {number} port Protect RTSP port
 * @param {object[]} channels Protect camera channels
 * @returns {string} RTSP URL or an empty string when no channel is enabled
 */
function cameraStreamUrl(host, port, channels) {
	const enabledChannels = (Array.isArray(channels) ? channels : [])
		.filter(channel => channel.isRtspEnabled === true && channel.rtspAlias)
		.sort((left, right) => right.width * right.height - left.width * left.height);

	return rtspUrl(host, port, enabledChannels[0]);
}

/**
 * Encodes JPEG bytes for use in an image URL state.
 *
 * @param {Buffer} image JPEG image bytes
 * @returns {string} JPEG data URL
 */
function snapshotDataUrl(image) {
	return `data:image/jpeg;base64,${image.toString('base64')}`;
}

module.exports = { cameraChannelId, cameraStreamUrl, snapshotDataUrl };
