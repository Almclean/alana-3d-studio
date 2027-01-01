# Alana's 3D Studio

A joyful, kid-friendly, iPad-first **3D model creator, AI idea maker, FDM slicer, and Wi-Fi print studio** built specifically for the **Entina Tina 2 Plus v3** (100 × 110 × 100 mm build volume, heated PEI plate, 0.4 mm nozzle, Marlin 2.x + ESP32 Wi-Fi).

Replace the frustrating stock app with a fast, sunlit home studio designed for a 6-year-old on an iPad — with every advanced slicer, printer, and AI setting tucked cleanly behind a **Grown-ups** panel!

![Alana's 3D Studio — Kid Mode AI Idea Maker & 3D Preview](docs/screenshots/studio-ai-maker.png)

## Kid Mode Home Screen (Default)

Kid Mode opens directly to the **AI Idea Maker** with large tap targets, minimal text, and portrait-friendly layouts for iPad and phone:

- **One Big Idea Box & Make Button** — type *"cute cat wearing a crown"*, *"keychain that says 'ALANA'"*, *"fairy-tale castle"*, or *"magic unicorn"* (iPad keyboard dictation works right inside the standard text box), or tap one of the **4 illustrated idea chips** (*Cat with Crown*, *ALANA Keychain*, *Castle*, *Unicorn*). The built-in Smart Composer works offline. Add an optional Gemini or OpenAI key in Grown-ups for open-ended designs.
- **Big 3D Preview & One Big Print Button** — inspect the model on the gold PEI build plate, pick a filament preview color, and tap **Print!** to slice and send using the live upload progress modal.
- **5 Large Picture Creators Below** — each opens with simplified, kid-sized controls alongside the 3D preview and Print button:
  - **Doodle** — square finger / Apple Pencil drawing pad, picture stamps (*Heart, Star, Crown, Cat, Flower*), *Plaque / Keychain / Cutter* buttons, and Undo / Clear.
  - **Blocks** — tap straight on the 3D build plate or blocks with big *Add Block / Erase*, *Mirror*, *Undo*, *Fix*, *Clear*, and 4 starter shapes (*Heart, Robot, Castle, Crown*).
  - **Name Tag** — name box, visual shape buttons (*Pill, Cloud, Heart, Star, Crown, Tag*), visual side charms, and a *Keychain Ring* toggle.
  - **Toy Shop** — one-tap picture cards for *Crown Kitty*, *Rocket Ship*, *Heart Dish*, *Fidget Top*, *Pencil Cup*, and *Maker Crown*.
  - **My Toys (Library & Import)** — tap any saved or starter model to load it, *Save This* to keep a creation, or *Open File* to import `.stl` / `.obj` files with automatic bed auto-fit.

## Grown-ups Panel & Full Studio Mode

Everything advanced is moved — nothing removed — behind the **Grown-ups** button in the top-right corner:

- **Kid Mode Switch** — toggle **Kid Mode (Simple View for Alana)** off to bring back the full 3-column Studio UI (complete with advanced creator sliders, AI style & remix tools, and inline slicer/printer panels). The choice is saved on each device (`localStorage`), and a **Kid Mode** button in the full top bar (or Settings) switches right back.
- **Slicer & Layers** — print time & filament/cost estimates, quality presets (*Quiet, Balanced, Smooth, Strong*), material selection (*PLA, PLA+, PETG, TPU*), *Extra Grip Brim*, *Supports*, model position/size controls, **Slice & Preview Layers** (interactive 3D layer scrubber & Play build), **Download `.gcode` (TF)**, **Export `.stl`**, and **Save to Library**.
- **Printer Setup** — live Tina 2 Plus v3 temperatures & controls (*Home, Preheat, Cool, Pause, Resume, Stop*), *Virtual Demo* vs *Tina 2 Plus Wi-Fi*, IP & port, **Auto-Find on Wi-Fi**, **Test Connection**, firmware `MachineType` & **Match Sample `.gcode`**, and external slicer preference.
- **AI & Keys** — optional Gemini, OpenAI, Meshy, and Tripo API keys, Gemini model & thinking-depth controls, key testing, and the last **AI Response Trace**.
- **iPad QR** — quick QR code to open the studio on Alana's iPad over home Wi-Fi.

## Screenshots

| Kid Mode (iPad Portrait) | Grown-ups Panel |
| :---: | :---: |
| ![Kid Mode on iPad Portrait](docs/screenshots/kid-home-portrait.png) | ![Grown-ups Panel](docs/screenshots/grownups-panel.png) |
| AI Idea Maker, illustrated chips, 3D preview, big Print button, and 5 creator tiles below. | Kid Mode switch, slicer presets, brim/supports, TF `.gcode`, printer setup, and AI keys. |

| Name Tag Creator | 3D Block Builder |
| :---: | :---: |
| ![Name Tag Creator](docs/screenshots/creator-nameplate.png) | ![3D Block Builder](docs/screenshots/creator-voxel.png) |
| Visual tag shapes, side charms, and a big keychain ring toggle. | Tap on the build plate or blocks with Add/Erase, Mirror, and starter shapes. |

| Doodle-to-3D Pad | Built-in Slicer & 3D Layer Preview |
| :---: | :---: |
| ![Doodle-to-3D Pad](docs/screenshots/creator-doodle.png) | ![Built-in Slicer & 3D Layer Preview](docs/screenshots/layer-preview.png) |
| Draw or stamp a picture and extrude it into a Plaque, Keychain, or Cutter. | Color-coded walls, infill, brim, supports, and an animated layer scrubber (via Grown-ups). |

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

1. Tap **Grown-ups → iPad QR** (or **iPad** in the full Studio top bar).
2. Scan the QR code with the iPad Camera (same home Wi-Fi).
3. Tap **Share → Add to Home Screen** so Alana gets a dedicated **Alana 3D** app icon!

## Connecting Your Entina Tina 2 Plus v3 over Wi-Fi

1. Make sure the printer is connected to your **2.4 GHz home Wi-Fi** (via PoloPrint once during unboxing or the printer menu) and keep a **microSD / TF card inserted** in the printer (required for Wi-Fi uploads).
2. Open **Grown-ups → Printer Setup** (or **Settings** in full mode) and choose **Tina 2 Plus Wi-Fi**.
3. Tap **Auto-Find on Wi-Fi**, or read the IP on the printer screen under **Control → WiFi Network → Show IP**.
4. Tap **Test Connection** to verify the printer responds and the TF card is ready.
5. **Exact firmware match (recommended once):** upload any sample `.gcode` file from the TF card that came with your Tina 2 Plus v3 using **Match Sample `.gcode`**. The studio automatically extracts its exact `;MachineType:...` header and start/end scripts!

> **Note:** Until you enter your printer's IP, the studio runs in **Virtual Demo Mode** so Alana can design, slice, preview layers, and practice starting/pausing prints safely right away.

### Wi-Fi Upload Progress, Retries & Duplicate-Print Protection

The Tina 2 Plus v3's ESP32 Wi-Fi module can occasionally stall or reset TCP connections (`ECONNRESET`) on multi-megabyte `.gcode` uploads. When you tap **Print!** (or **Slice & Print on Tina 2 Plus** in full mode), the studio handles this automatically:

- **Live Upload Progress Modal** — opens on desktop, iPad, and phone showing each stage (*Slicing*, *Uploading* with live bytes & percent streamed over SSE with automatic polling fallback on connection blips, *Waiting for printer*, *Retrying*, *Done*, or *Failed* with a manual **Retry** button). You can tap **Hide** to keep an upload running in the background and reopen progress from the Print button.
- **Stall Detection & Automatic Retries** — streams the firmware-compatible multipart body in `16 KB` chunks (with explicit `Content-Length` and `Connection: close`, never chunked transfer encoding). If no bytes move or no response arrives for **25 s** (or total attempt time exceeds **5 min**), the upload aborts cleanly and retries up to **3 attempts total** with **3 s** and **6 s** backoff delays (`Retrying (2/3)` / `Retrying (3/3)`). Non-retryable HTTP errors (such as `409 Conflict`) fail immediately without retrying.
- **Duplicate-Print Protection** — prevents overlapping uploads to the same printer (HTTP `409` lock), deduplicates lost-response upload requests by client request ID, and checks `GET /api/printer` and `GET /api/job` (matching the Tina 2 Plus microSD's FAT 8.3 short filenames like `MINI_C~1.GCO`) before retrying or resending `print=true` jobs after failures, cancellations, or lost responses. If the printer already started printing the file, the studio confirms success instead of uploading again; if all bytes were sent and the printer cannot be reached to verify state, automatic retry stops and warns you to check the printer screen first.

## Clay Sculpt (SDF)

Try **“cute horse with a keyring loop”**, **“cat wearing a crown”**, or **“unicorn”** in the AI Idea Maker. Kid Mode and Full Studio start with Clay Sculpt. It blends the body, limbs and small details into a single smooth model. A loop alone keeps the sculpted style. Asking for a name tag or *“keychain that says ‘ALANA’”* automatically uses **Classic Shapes** for sharp raised letters. Full Studio also lets you select Classic Shapes, Voxel Blocks or Doodle Art directly.

![Local Clay Sculpt STL renders of the horse keyring, crowned cat and spiral-horned unicorn](docs/screenshots/clay-sculpt.png)

**No key is required.** The studio server builds the mesh locally for free. With an optional Gemini Helium or OpenAI key, the language model designs a JSON blueprint from your prompt. If the response fails validation or is cut short, the studio uses a built-in design. Offline choices include the three figures above, a bunny, a puppy and a little bear for unfamiliar creatures.

Use **Preview Layers** to check the feet, loop and overhangs. A raised chin or tail may need **Supports**. Export the STL or choose **Save to Library** to keep the figure. Generating a model leaves your library unchanged.

### How the sculptor works

- A [sculpt blueprint](shared/types.ts) lists signed distance field (SDF) primitives in millimetres. Y points up from the bed at zero, +X points right and +Z points forward. Use ellipsoids, spheres, capsules, tapered rounded cones, toruses, rounded boxes, cones and cylinders. Set `mirrorX` on a part to reflect its shape and orientation.
- The compiler combines parts in order with `smoothUnion` (default), `union`, `smoothSubtract`, `subtract` or `intersect`. The blend radius `k` defaults to 2.5 mm and accepts 0–18 mm. `flatBase` defaults to true and cuts a level contact patch. The [example designs](server/src/ai/sculpt/templates.ts) also supply the three examples in the [Gemini prompt](server/src/ai/sculpt/prompt.ts).
- A cancellable Node worker skips empty and interior blocks, then runs Marching Cubes near the surface. Typical fine spacing is 0.45–0.6 mm. Larger or more complex shapes use a coarser grid to limit triangle count. The worker keeps the largest connected surface, checks manifold edges and vertices, applies three Taubin smoothing passes and fits the STL to the centered 96 × 106 × 96 mm printer envelope. Output stays below 500,000 triangles.
- Primitive radii start at 0.7 mm and torus tubes at 1.8 mm. Deep cuts and scaling can still leave thin walls, so review small details in the layer preview.

For API clients, send `{"style":"sculpt","prompt":"cute horse with a keyring loop"}` to `POST /api/ai/generate`, or use `POST /api/ai/generate-job` and poll `GET /api/ai/gen/:jobId`. A sculpt result includes `sculpt`, `stats` and a temporary `stlUrl`. The server keeps these binary STLs in memory for up to 15 minutes and evicts the oldest first at 64 MiB. Once loaded, the viewport holds its own copy for slicing, saving and export.

## Optional AI Upgrades (In Grown-ups → AI & Keys)

All keys are stored locally in `data/settings.json` (git-ignored — never committed or exposed in full to the browser):
- **Gemini (`GEMINI_API_KEY`)** or **OpenAI (`OPENAI_API_KEY`)** — upgrades the AI Idea Maker, Voxel AI, and Doodle AI to open-ended LLM 3D scene composition.
- **Meshy (`MESHY_API_KEY`)** or **Tripo (`TRIPO_API_KEY`)** — enables the separate cloud mesh button in Full Studio. Clay Sculpt works independently of these providers.

## Built-in slicer on the Tina 2 Plus v3

In **Grown-ups → Slicer & Layers**, turn on **Supports** for models with steep overhangs. Supports and **Extra Grip Brim** remain separate options, both off by default. Re-slice a model to use the changes below. Previously saved G-code keeps its original toolpaths and temperatures.

- **Supports** use a closed 0.48 mm perimeter with ribs spaced 1.44 mm apart, alternating X and Y on successive layers. The slicer skips tiny isolated overhangs and builds posts at least 2.4 mm across, including the bead. It slows supports to at most 55 mm/s and uses the normal first-layer speed on the bed.
- **Support feet** spread up to 1.44 mm on each side where there is room. The bed pad is solid even with Extra Grip Brim off. A support can also start on a solid part of the model. Side clearance and a vertical release gap of about 0.2 mm help the supports peel off. At Balanced quality this leaves one empty layer at each part contact.
- **Travel** of 1 mm or more retracts 1.5 mm of filament at 35 mm/s and restores the same amount before extrusion resumes. The slicer prefers nearby ends of skin, infill and support lines to reduce trips across open air. It adds no Z-hop. A correction to polygon corners also keeps wall and skin paths from spiking out toward the bed edge.
- **Balanced PLA** uses a 205 °C nozzle and 55 °C bed. The standard start sequence uses `M104 S150` during leveling, `M109 S205` for printing and `M107` for first-layer adhesion. Full cooling starts on the second layer (`;LAYER:1`, `M106 S255`). Quiet mode, other materials, explicit overrides and custom start/end scripts retain their own settings.

Time estimates include the revised travel paths and retraction timing. They can be considerably shorter on models that previously generated stray wall and skin lines. Check **Slice & Preview Layers** before printing.

## Optional External Slicer

The built-in Clipper2 slicer works out of the box with zero extra installs. If you install **PrusaSlicer** or **OrcaSlicer**, the studio automatically detects it and lets you toggle it inside **Grown-ups → Printer Setup**.

## Printer Safety Rules Built In

- **100 × 110 × 100 mm** exact Tina 2 Plus v3 bed envelope (`Y = 0` front)
- No `T0` suffixes on `M104`/`M109`/`M140`/`M190` (Tina 2 Marlin firmware compatibility)
- Automatic `G29` 9-point bed leveling + front purge line + forward plate presentation at print end
- Firmware-safe `.gcode` filenames capped at `20` ASCII characters before `.gcode`
- Printable limits: nozzle max `245°C`, PEI bed max `80°C`, TPU capped at `40 mm/s`
- The standard material profiles heat the nozzle to `205–235°C`. Supervise younger makers and let the PEI plate cool before flexing prints off!

## Running Automated Tests

```bash
npm run build
npm test
```

## License

This project is licensed under the [MIT License](LICENSE).
