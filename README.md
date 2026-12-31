# Alana's 3D Studio

A joyful, kid-friendly, iPad-ready **3D model creator, AI idea maker, FDM slicer, and Wi-Fi print studio** built specifically for the **Entina Tina 2 Plus v3** (100 × 110 × 100 mm build volume, heated PEI plate, 0.4 mm nozzle, Marlin 2.x + ESP32 Wi-Fi).

Replace the frustrating stock app with a fast, sunlit home studio that runs right on your Mac, Windows PC, or Raspberry Pi!

![Alana's 3D Studio — AI Idea Maker & 3D Viewport](docs/screenshots/studio-ai-maker.png)

## What Alana Can Do

- **AI Idea Maker** — type *"cute cat wearing a crown"*, *"keychain that says 'ALANA'"*, *"fairy-tale castle"*, or *"magic unicorn"* to instantly build a printable 3D model, voxel sculpture, or doodle! Works **zero-key out of the box** via the built-in Smart Composer, and automatically upgrades when you add optional Gemini, OpenAI, Meshy, or Tripo API keys in Settings.
- **4 Instant 3D Creators**
  - **Nameplate & Keychain Maker** — custom text, 3 fonts, 6 plate shapes (Pill, Cloud, Heart, Star, Crown, Tag), side charms, keychain loop.
  - **3D Voxel Block Builder** — tap directly on the 3D build plate or block faces to stack/erase blocks with Mirror-X symmetry, starter templates, Undo, and floating-block auto-fix.
  - **Doodle-to-3D Pad** — draw with a finger, mouse, or Apple Pencil (or use stamps / AI auto-draw) and extrude into a Relief Plaque, Keychain Charm, or Cookie Cutter.
  - **Toy Workshop** — parametric Spiral Pencil Cup, Maker Crown, Crowned Kitty, Rocket Ship, Heart Dish, and Fidget Top.
- **Import & Library** — drag-and-drop `.stl` or `.obj` files from Printables or Thingiverse with automatic centering and bed auto-fit. Comes pre-loaded with 6 starter prints!
- **Real Built-in Slicer & Estimates** — slices directly on your home server (Powered by Clipper2) into valid Entina Tina 2 Plus v3 Marlin `.gcode`, with:
  - Accurate **build time estimate** + kid-friendly comparison (*"About 1 cartoon episode!"*)
  - **Filament usage** (`g`, `m`, and estimated cost)
  - **Overhang check** & optional **Supports / Extra Grip Brim**
  - Interactive **3D Layer Preview** with color-coded walls, infill, brim, supports, and an animated **Play Build** slider!
- **One-Click Wi-Fi Printing + TF Card Fallback** — sends sliced `.gcode` straight to your Tina 2 Plus v3 over home Wi-Fi (or downloads firmware-safe `<= 20 char` `.gcode` files for the microSD/TF card).

## Screenshots

| Built-in Slicer & 3D Layer Preview | Nameplate & Keychain Maker |
| :---: | :---: |
| ![Built-in Slicer & 3D Layer Preview](docs/screenshots/layer-preview.png) | ![Nameplate & Keychain Maker](docs/screenshots/creator-nameplate.png) |
| Color-coded walls, infill, brim, supports, and an animated layer scrubber. | Custom text, plate shapes, side charms, and keychain ring loops. |

| 3D Voxel Block Builder | Doodle-to-3D Pad |
| :---: | :---: |
| ![3D Voxel Block Builder](docs/screenshots/creator-voxel.png) | ![Doodle-to-3D Pad](docs/screenshots/creator-doodle.png) |
| Tap straight on the build plate or blocks with Mirror-X symmetry and templates. | Draw or stamp a doodle and extrude it into a relief plaque, charm, or cutter. |

## Quick Start at Home (2 Steps)

Requires **Node.js 20+** (free from https://nodejs.org).

### Option A: One-Click Launcher
- **Mac / Linux / Raspberry Pi:**
  ```bash
  ./start.sh
  ```
- **Windows:** double-click `start.bat`

### Option B: Terminal
```bash
npm --prefix server install
npm --prefix client install
npm run build
npm start
```

When it starts, you will see your local URL and your home Wi-Fi URL (for example `http://192.168.1.25:3000`).

## Open on Alana's iPad

1. Click the **iPad** button in the top bar of the studio.
2. Scan the QR code with the iPad Camera (same home Wi-Fi).
3. Tap **Share → Add to Home Screen** so Alana gets a dedicated **Alana 3D** app icon!

## Connecting Your Entina Tina 2 Plus v3 over Wi-Fi

1. Make sure the printer is connected to your **2.4 GHz home Wi-Fi** (via PoloPrint once during unboxing or the printer menu) and keep a **microSD / TF card inserted** in the printer (required for Wi-Fi uploads).
2. Click **Settings** in the studio and choose **Tina 2 Plus Wi-Fi**.
3. Tap **Auto-Find on Wi-Fi**, or read the IP on the printer screen under **Control → WiFi Network → Show IP**.
4. Tap **Test Connection** to verify the printer responds and the TF card is ready.
5. **Exact firmware match (recommended once):** upload any sample `.gcode` file from the TF card that came with your Tina 2 Plus v3 using **Match Sample `.gcode`**. The studio automatically extracts its exact `;MachineType:...` header and start/end scripts!

> **Note:** Until you enter your printer's IP, the studio runs in **Virtual Demo Mode** so Alana can design, slice, preview layers, and practice starting/pausing prints safely right away.

### Wi-Fi Upload Progress, Retries & Duplicate-Print Protection

The Tina 2 Plus v3's ESP32 Wi-Fi module can occasionally stall or reset TCP connections (`ECONNRESET`) on multi-megabyte `.gcode` uploads. When you tap **Slice & Print on Tina 2 Plus**, the studio handles this automatically:

- **Live Upload Progress Modal** — opens on desktop, iPad, and phone showing each stage (*Slicing*, *Uploading* with live bytes & percent streamed over SSE with automatic polling fallback on connection blips, *Waiting for printer*, *Retrying*, *Done*, or *Failed* with a manual **Retry** button). You can tap **Hide** to keep an upload running in the background and reopen progress from the Print panel.
- **Stall Detection & Automatic Retries** — streams the firmware-compatible multipart body in `16 KB` chunks (with explicit `Content-Length` and `Connection: close`, never chunked transfer encoding). If no bytes move or no response arrives for **25 s** (or total attempt time exceeds **5 min**), the upload aborts cleanly and retries up to **3 attempts total** with **3 s** and **6 s** backoff delays (`Retrying (2/3)` / `Retrying (3/3)`). Non-retryable HTTP errors (such as `409 Conflict`) fail immediately without retrying.
- **Duplicate-Print Protection** — prevents overlapping uploads to the same printer (HTTP `409` lock), deduplicates lost-response upload requests by client request ID, and checks `GET /api/printer` and `GET /api/job` (matching the Tina 2 Plus microSD's FAT 8.3 short filenames like `MINI_C~1.GCO`) before retrying or resending `print=true` jobs after failures, cancellations, or lost responses. If the printer already started printing the file, the studio confirms success instead of uploading again; if all bytes were sent and the printer cannot be reached to verify state, automatic retry stops and warns you to check the printer screen first.

## Optional AI Upgrades (In Settings)

All keys are stored locally in `data/settings.json` (git-ignored — never committed or exposed in full to the browser):
- **Gemini (`GEMINI_API_KEY`)** or **OpenAI (`OPENAI_API_KEY`)** — upgrades the AI Idea Maker, Voxel AI, and Doodle AI to open-ended LLM 3D scene composition.
- **Meshy (`MESHY_API_KEY`)** or **Tripo (`TRIPO_API_KEY`)** — unlocks sculpted Text-to-3D organic meshes.

## Optional External Slicer

The built-in Clipper2 slicer works out of the box with zero extra installs. If you install **PrusaSlicer** or **OrcaSlicer**, the studio automatically detects it and lets you toggle it inside **Settings**.

## Printer Safety Rules Built In

- **100 × 110 × 100 mm** exact Tina 2 Plus v3 bed envelope (`Y = 0` front)
- No `T0` suffixes on `M104`/`M109`/`M140`/`M190` (Tina 2 Marlin firmware compatibility)
- Automatic `G29` 9-point bed leveling + front purge line + forward plate presentation at print end
- Firmware-safe `.gcode` filenames capped at `20` ASCII characters before `.gcode`
- Printable limits: nozzle max `245°C`, PEI bed max `80°C`, TPU capped at `40 mm/s`
- Remember: 3D printer nozzles reach `210–235°C` — supervise younger makers and let the PEI plate cool before flexing prints off!

## Running Automated Tests

```bash
npm test
```

## License

This project is licensed under the [MIT License](LICENSE).
