# ioBroker UniFi Protect Bridge

This adapter runs a native HAP-NodeJS bridge managed directly by ioBroker and connects it to a UniFi Protect console. The UniFi Protect platform implementation exposes supported Protect cameras and other devices directly to Apple Home, including live video, motion and doorbell events, and HomeKit Secure Video (where supported by the device and Apple Home setup).

## Requirements

- ioBroker with Node.js 22.20 or newer.
- A UniFi Protect console reachable on the local network.
- A dedicated **Local Access Only** Protect user. View permissions are sufficient for basic camera access; advanced control features may require administrator permissions.
- An Apple Home hub and iCloud+ plan for HomeKit Secure Video recording.

The adapter has no separate Homebridge process. Camera streaming and recording require FFmpeg. The bundled UniFi Protect implementation resolves FFmpeg on the adapter host.

## Configuration

In the adapter instance settings, enter:

- The Protect hostname or IP address (without `https://` or a path).
- The username and password of the dedicated local Protect account.
- The HomeKit bridge name, optional pairing code, and port.
- Whether to verify the Protect TLS certificate.

Leave the pairing code empty to generate a stable, instance-specific code automatically. Save the settings and start the adapter, then open the **Apple Home pairing** tab to see the code and QR code. The code and setup URI are also published as `info.homekitSetupCode` and `info.homekitSetupUri`; a PNG QR code is available at `/files/unifybridge.<instance>.files/homekit-qr.png`. You can also enter your own eight-digit code, with or without separators. Codes with eight repeated digits or the sequences `12345678` and `87654321` are not allowed. Add the bridge to Apple Home using the code or QR code.

The automatic code is derived from the instance name and is predictable, including across different ioBroker installations. Set your own unique code instead.

The `help` message lists the adapter's messages for scripts and AI agents.

Protect uses a self-signed certificate by default. TLS verification is therefore disabled initially for compatibility with standard consoles. Enable verification when your console presents a certificate trusted by the adapter host. Without verification, a network attacker could impersonate the console; keep Protect and ioBroker on a trusted network.

The adapter stores HAP pairing and accessory persistence under the ioBroker instance data directory with restrictive POSIX permissions. Protect credentials are never written to adapter logs.

Apple Home displays the bridge manufacturer as `ioBroker`, the model as `unifybridge`, and the firmware as the installed adapter version. Its serial number is the local IP address selected for the route to the Protect controller, determined at adapter startup. If the address cannot be determined, the serial number is `Unavailable` and the adapter logs a warning. Restart the adapter after an IP address change.

## Camera media datapoints

For each discovered camera, the adapter creates `cameras.<encoded-camera-id>.liveStream` and `cameras.<encoded-camera-id>.snapshot` states. `liveStream` contains an RTSPS URL for the highest-resolution channel that is enabled for RTSP in Protect; enable RTSP for a camera in Protect before using its URL in an RTSP-compatible player. The URL is blank when no channel is available. `snapshot` contains a JPEG data URL and refreshes every 60 seconds by default; set the snapshot refresh interval to `0` to disable automatic snapshots.

The streams and snapshots are available to ioBroker consumers; Apple Home camera streaming and HomeKit Secure Video are served directly by the native HAP bridge.

## Supported devices and features

Device and feature support follows the upstream [Homebridge UniFi Protect plugin](https://github.com/hjdhjd/homebridge-unifi-protect), which discovers supported devices automatically and supports cameras, doorbells, sensors, lights, chimes, and other Protect devices. Upstream documentation describes model-specific support, feature options, video requirements, and HomeKit Secure Video limitations.

This adapter is not affiliated with Ubiquiti or Apple.

## Development

```sh
npm install
npm test
npm run lint
npm run check
```

## License

MIT
