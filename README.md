# Photo Backup

Auto photo backup for a phone, in the style of Synology Photos, with Home Assistant as storage.

Two parts:

| Folder | What it is |
| --- | --- |
| `photobackup/` | Home Assistant add-on: login server, photo API, gallery web page. Saves files in `/media/photobackup`. All its files are in this one folder, with no subfolders. |
| `android-app/` | Android app: watches the camera folder and uploads every new photo by itself. |
| `repository.yaml` | Makes this folder an add-on repository for Home Assistant. |

## 1. Install the add-on

1. Put this folder in a GitHub repository (public). Upload `repository.yaml` and every
   file inside the `photobackup` folder. The add-on folder must have no subfolders.
2. In Home Assistant: **Settings > Add-ons > Add-on store > ⋮ > Repositories**, paste the repository URL, add it.
3. Install **Photo Backup**, then **Start** it.
4. Open the add-on. You can use the web UI from the sidebar, or `http://<home-assistant>:8099`.
5. Click **สมัครใหม่** (register) and make an account.

Photos land in `/media/photobackup/<user-folder>/<year>/<month>/`. They also show up in
**Home Assistant > Media**.

Add-on options:

| Option | Meaning |
| --- | --- |
| `max_upload_mb` | Largest single file the server accepts (default 200). |

The account data and the signing key live in `/data/db.json` inside the add-on. Add-on
backups include it.

## 2. Install the app

Requires Android 7.0 or newer.

Build:

```bash
cd android-app
./gradlew assembleDebug
```

The APK is at `app/build/outputs/apk/debug/app-debug.apk`. A built copy is also in
`dist/photo-backup-0.1.3-debug.apk`. Install it on the phone (copy the file, or
`adb install -r dist/photo-backup-0.1.3-debug.apk`). The phone must allow install from
unknown sources. Debug builds are signed with the same debug key, so a new build installs
over the old one.

Use:

1. Open the app. Server address: `http://homeassistant.local:8099` (or your HA IP and port).
   If the name does not work, use the IP address, for example `http://192.168.1.55:8099`.
2. Tap **ทดสอบเซิร์ฟเวอร์** (test server). The app must say `เซิร์ฟเวอร์ตอบแล้ว`. If it says
   `ทดสอบไม่ผ่าน`, the add-on is not reachable: see **The app cannot connect** below.
3. Enter the same email and password as the web UI, then tap **เข้าสู่ระบบ**.
4. Allow photo access when the phone asks.
5. Tap **ตั้งค่าแบตเตอรี่ให้ทำงานเบื้องหลัง** and allow Photo Backup to run without limits.
   Without this, Android may stop the backup after a while.
6. Keep **สำรองอัตโนมัติ** on. A notification stays visible: that is the backup service.

The service starts again after a phone restart.

On the first run the app uploads every photo that is already on the phone, then only new
photos. The server skips photos it already has.

## How it works

* The app reads the phone gallery through `MediaStore`, keeps the last uploaded photo id,
  and uploads anything newer. A `ContentObserver` reacts as soon as a new photo appears,
  and a 30 second poll covers missed events.
* Upload is `PUT /api/photos` with the raw file bytes. The file hash is sent in
  `X-File-Sha256`, so a photo that is uploaded twice is stored once.
* Login returns a signed token that lasts 30 days.

## API

All photo routes need `Authorization: Bearer <token>`.

| Route | Purpose |
| --- | --- |
| `POST /api/auth/register` | `{email, password}` → `{token, user}` |
| `POST /api/auth/login` | `{email, password}` → `{token, user}` |
| `GET /api/me` | current user and usage |
| `PUT /api/photos` | raw image body, headers `X-File-Sha256`, `X-File-Name` (URL encoded), `X-Taken-At` (ms) |
| `GET /api/photos?limit=60&before=<ms>` | newest first, paged by taken time |
| `GET /api/photos/:id/file` | original file |
| `GET /api/photos/:id/download` | original file as attachment |
| `DELETE /api/photos/:id` | delete file and record |

## Development

```bash
cd photobackup
DATA_DIR=/tmp/pb-data MEDIA_DIR=/tmp/pb-media PORT=8099 node server.js
```

No npm dependencies. Node 18 or newer.

## The app cannot connect

`เข้าสู่ระบบไม่สำเร็จ: เชื่อมต่อเซิร์ฟเวอร์ไม่ได้` means the phone did not reach the add-on.
The app is not the cause. Check these in order:

1. On the phone, open a browser and go to `http://<HA-IP>:8099/api/health`. You must see
   `{"ok":true,"version":"0.1.3"}`.
2. If the browser fails too, open Home Assistant > **Settings > Add-ons > Photo Backup**.
   The add-on must be **installed** and **Started**.
3. Open its **Log** tab. It must show `[photobackup] listening on 0.0.0.0:8099`.
4. Check the add-on **Configuration** tab: it must show the port `8099/tcp` in the network
   section. When the add-on starts, that port is open on the Home Assistant host.
5. The phone and Home Assistant must be on the same Wi-Fi. Turn off mobile data only
   networks and VPN apps during the test.

The APK alone does nothing: the add-on must run first, because it holds the account and the
photo folder.

## Upload says "could not store file"

The add-on could not write the file into the media folder. Check these:

1. Home Assistant > **Settings > Add-ons > Photo Backup > Configuration**. The `map`
   section must map `media` with `read_only: false`.
2. Open the **Log** tab. It must show `[photobackup] media folder is writable:
   /media/photobackup`. If it shows `NOT writable`, the folder is read-only.
3. The error text ends with a short code in brackets, for example `(EACCES)`. Send that code.

## If the app stops

Version 0.1.1 and newer save the last crash and show it on the next start.

1. Open the app. If it closed by itself before, a box **แอปหยุดทำงานครั้งล่าสุด** shows the
   error text.
2. Tap **คัดลอก** (copy) and send that text.
3. If the box does not appear, connect the phone with a USB cable, turn on USB debugging, and run:

```bash
adb logcat -s AndroidRuntime PhotoBackup
```

Then open the app again and copy the lines that start with `E/AndroidRuntime`.

## Limits

* One photo at a time, no parallel uploads, no chunked resume.
* The server trusts the file hash that the client sends, but it also computes the hash
  itself and rejects a mismatch.
* iOS is not covered. iOS does not let an app watch the camera folder in the background
  the way Android does.
