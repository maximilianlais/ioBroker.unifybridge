# ioBroker-UniFi-Protect-Bridge

Dieser Adapter startet direkt eine native HAP-NodeJS-Bridge, die von ioBroker verwaltet wird, und verbindet sie mit einer UniFi-Protect-Konsole. Die UniFi-Protect-Plattform stellt unterstützte Protect-Kameras und andere Geräte direkt in Apple Home bereit, einschließlich Livestream, Bewegungs- und Türklingelereignissen sowie HomeKit Secure Video, soweit Gerät und Apple-Home-Konfiguration dies unterstützen.

## Voraussetzungen

- ioBroker mit Node.js 22.20 oder neuer.
- Eine im lokalen Netzwerk erreichbare UniFi-Protect-Konsole.
- Ein eigener Protect-Benutzer mit ausschließlich lokalem Zugriff. Für den einfachen Kamerazugriff reichen Leserechte; erweiterte Steuerungsfunktionen können Administratorrechte benötigen.
- Ein Apple-Home-Hub und ein iCloud+-Tarif für die Aufzeichnung mit HomeKit Secure Video.

Der Adapter startet keinen eigenen Homebridge-Prozess. Für Kamerastreams und Aufzeichnungen wird FFmpeg benötigt. Die gebündelte UniFi-Protect-Implementierung ermittelt FFmpeg auf dem Adapter-Host.

## Konfiguration

In den Adapter-Einstellungen sind einzugeben:

- Der Protect-Hostname oder die IP-Adresse ohne `https://` oder Pfad.
- Benutzername und Passwort des eigenen lokalen Protect-Benutzers.
- Der Name der HomeKit-Bridge, optional der Kopplungscode und der Port.
- Ob Protect-TLS-Zertifikate geprüft werden sollen.

Wenn das Feld für den Kopplungscode leer bleibt, erzeugt der Adapter einen stabilen, instanzspezifischen Code automatisch. Speichere die Einstellungen und starte den Adapter. Im Reiter **Apple-Home-Kopplung** werden anschließend Code und QR-Code angezeigt. Der Code und die Setup-URI werden auch in `info.homekitSetupCode` und `info.homekitSetupUri` veröffentlicht. Der PNG-QR-Code ist unter `/files/unifybridge.<instanz>.files/homekit-qr.png` verfügbar. Alternativ kann ein eigener achtstelliger Code mit oder ohne Trennzeichen eingetragen werden. Acht gleiche Ziffern sowie die Folgen `12345678` und `87654321` sind nicht zulässig. Die Bridge wird in Apple Home mit dem Code oder QR-Code hinzugefügt.

Der automatische Code wird aus dem Instanznamen abgeleitet und ist auch installationsübergreifend vorhersehbar. Lege stattdessen einen eigenen eindeutigen Code fest.

Die Nachricht `help` listet die Adapter-Nachrichten für Skripte und KI-Agenten auf.

Protect verwendet standardmäßig ein selbstsigniertes Zertifikat. Daher ist die TLS-Prüfung zunächst aus Kompatibilitätsgründen deaktiviert. Aktivieren Sie die Prüfung, wenn die Konsole ein vom ioBroker-System als vertrauenswürdig erkanntes Zertifikat verwendet. Ohne Prüfung könnte ein Angreifer die Konsole in einem lokalen Netzwerk simulieren; betreiben Sie Protect und ioBroker daher in einem vertrauenswürdigen Netzwerk.

Der Adapter speichert HAP-Kopplungsdaten und Zubehörpersistenz im Datenverzeichnis der ioBroker-Instanz mit eingeschränkten POSIX-Rechten. Protect-Zugangsdaten werden nicht in Adapter-Logs geschrieben.

Apple Home zeigt für die Bridge `ioBroker` als Hersteller, `unifybridge` als Modell und die installierte Adapterversion als Firmware an. Als Seriennummer dient die beim Adapterstart ermittelte lokale IP-Adresse für die Verbindung zum Protect-Controller. Kann die Adresse nicht ermittelt werden, lautet die Seriennummer `Unavailable` und der Adapter protokolliert eine Warnung. Nach einer Änderung der IP-Adresse den Adapter neu starten.

## Kameradatenpunkte

Für jede erkannte Kamera erstellt der Adapter die Datenpunkte `cameras.<codierte-kamera-id>.liveStream` und `cameras.<codierte-kamera-id>.snapshot`. `liveStream` enthält die RTSPS-URL des höchstauflösenden in Protect für RTSP aktivierten Kanals; RTSP muss für eine Kamera in Protect aktiviert sein, bevor die URL in einem RTSPS-kompatiblen Player verwendet wird. Ist kein Kanal verfügbar, bleibt die URL leer. `snapshot` enthält ein JPEG-Data-URL-Bild und wird standardmäßig alle 60 Sekunden aktualisiert; mit dem Intervall `0` werden automatische Snapshots deaktiviert.

Die Streams und Snapshots stehen ioBroker-Clients zur Verfügung. Apple-Home-Kamerastreaming und HomeKit Secure Video werden direkt durch die native HAP-Bridge bereitgestellt.

## Unterstützte Geräte und Funktionen

Unterstützte Geräte und Funktionen folgen dem Upstream-[Homebridge-UniFi-Protect-Plugin](https://github.com/hjdhjd/homebridge-unifi-protect). Das Plugin erkennt unterstützte Geräte automatisch und unterstützt Kameras, Türklingeln, Sensoren, Lampen, Klingeln und weitere Protect-Geräte. Die Upstream-Dokumentation beschreibt modellabhängige Funktionen, Videoanforderungen und Einschränkungen von HomeKit Secure Video.

Dieser Adapter ist weder mit Ubiquiti noch mit Apple verbunden.

## Entwicklung

```sh
npm install
npm test
npm run lint
npm run check
```

## Lizenz

MIT
