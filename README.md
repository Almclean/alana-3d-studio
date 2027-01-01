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

Requires **Node.js 20+** (free from https://nodejs.org). For procedural Clay Sculpt on Linux ARM64 or x64, use Node.js 22.8+ (tested with 24), a C compiler, Node development headers and Linux headers. The server build compiles the [sandbox guard](server/sculpt-sandbox/lock.c) locally.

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

**No key is required.** The [built-in designs](server/src/ai/sculpt/templates.ts) work offline and provide a fallback if cloud generation fails. OpenAI continues to return a clay blueprint. With a Gemini key, Clay Sculpt uses **Gemini Helium with high thinking** for JavaScript generation and vision reviews. Other creation styles keep the model and thinking settings selected in the studio.

### Procedural Clay Sculpt

Helium writes a JavaScript function body with loops, helpers, math and the [`s` builder](server/src/ai/sculpt/codeToolkit.ts). The [three executable examples](server/src/ai/sculpt/prompt.ts) show a pony with layered locks and a keyring, a seated cat with a recessed crown, and a unicorn with a spiral horn. This smaller example shows how to build a face with recessed eyes and curved ears.

```js
const pair = { mirrorX: true }
s.ellipsoid([0, 13, 0], [17, 16, 13])
s.splineTube([[8, 23, 0], [10, 33, -2], [8, 42, 1]], [5, 4, 2], pair)
s.smoothSubtract(0.6).sphere([6, 16, 12], 3.6, pair)
s.sphere([5.7, 16, 11], 3, { ...pair, k: 0.6 })
```

- Work in millimetres with Y up, the bed at Y=0, +X right and +Z forward. Centred brushes take XYZ rotations in degrees. `mirrorX` reflects a whole brush, including a tilted cutter.
- Use `sphere`, `ellipsoid`, `capsule`, `roundedCone`, `torus`, `roundedBox`, `cylinder`, `cone` and `prism`. Calls change one solid in order. Choose `union()`, `subtract()`, `intersect()` or their smooth variants `smoothUnion(k)`, `smoothSubtract(k)` and `smoothIntersect(k)`. The default smooth union blends over 2.5 mm.
- `splineTube(points, radii, opts)` follows a Catmull–Rom curve. `bezierSweep(p0, p1, p2, p3, rStart, rEnd, steps, opts)` follows a cubic Bézier. Each tapered sweep blends as a single brush. `strandFan` and `hairCluster` spread wavy locks along a shared path. Local `twist` and `bend` warp the field before `grooves`, `wave` and `fbm` add relief near the surface.
- A cancellable worker skips blocks away from the surface and runs Marching Cubes at a target of 156 cells along the longest axis. It drops detached shells, checks closed vertex links and winding, cuts a flat contact patch, applies three Taubin smoothing passes and centres the Z-up STL inside a 96 × 106 × 96 mm envelope. Large meshes use a coarser grid to stay below 500,000 triangles.
- Radii start at 0.7 mm and loop wire radii at 1.8 mm. The worker estimates wall thickness from opposing faces **after scaling** and rejects substantial patches below about 1.2 mm. This sample can miss narrow details. Check feet, loops and overhangs in **Preview Layers** and enable **Supports** where needed.

### Isolation and limits

The server sends the program to a [one-shot child](server/src/ai/sculpt/codeSandbox.ts) with an empty environment and a private temporary directory. A Linux [seccomp filter](https://man7.org/linux/man-pages/man2/seccomp.2.html) restricts every child thread before compiling the program. It blocks opening files, creating sockets, launching programs and creating threads. If isolation cannot be installed, the child exits without running the program.

The builder lives inside a frozen, null-prototype [Node VM context](https://nodejs.org/api/vm.html#vmconstantsdont_contextify) with deterministic randomness and no host objects, module loading, dynamic code generation or WebAssembly. The child has a 64 MiB old-space limit, a 1 GiB address-space limit, one CPU second and a 1.5 second wall timeout. The server validates the returned geometry independently and caps it at 1,536 primitives or sweep segments combined and 12 field modifiers. Only validated geometry reaches the mesh worker.

### Polish with AI Vision

Kid Mode and Full Studio default to one generation. In Full Studio, enable **Polish with AI Vision** for a Gemini clay design to request up to five reviews. Each review sends a 1024 × 1024 PNG to Gemini. A local [software rasterizer](server/src/ai/sculpt/multiviewRenderer.ts) draws four views with a depth buffer, key, fill and rim lighting. The top row shows the front and front-left. The bottom row shows the right side and elevated rear.

![Four copper-clay views of the procedural pony example, rendered locally](docs/screenshots/procedural-pony.png)

Helium scores the displayed version for silhouette and proportions, flow, detail and printability. It lists visible flaws and supplies a full revision. The [refinement loop](server/src/ai/sculpt/hillClimb.ts) checks and renders the revision before scoring it. It keeps the highest-scoring printable version and stops at 92/100, the round cap, or the time limit. If a review fails or times out, the best valid mesh already built remains available. The API Response Trace shows the scores, critiques and selected round. Reviews use additional Gemini calls.

Both `POST /api/ai/generate` and `POST /api/ai/generate-job` accept this request. Poll queued work at `GET /api/ai/gen/:jobId` and cancel with `POST /api/ai/gen/:jobId/cancel`.

```json
{
  "style": "sculpt",
  "prompt": "cute horse with a keyring loop",
  "refine": true,
  "maxRounds": 5,
  "timeLimitMs": 240000
}
```

Omit `refine` for a single generation. Refinement accepts 5–8 total rounds and a budget of 1–600,000 ms, defaulting to five rounds and four minutes. Optional `referenceImageBase64` accepts a base64 PNG or JPEG, raw or a data URL, up to 10 million characters. With refinement enabled the reference goes to Gemini for generation and each review. A full five-round run normally uses six calls, including initial generation. The result includes `sculpt`, `stats`, a temporary `stlUrl` and, for Helium, `sculptHistory` with zero-based rounds, objective checks, timings and call counts. The in-memory STL cache holds up to 64 MiB for up to 15 minutes. Export the STL or choose **Save to Library** to keep it.

### Benchmark the examples

After `npm run build`, run the three example programs through the sandbox, mesher, renderer and built-in Balanced PLA slicer locally. This mode skips credentials, photos and Gemini.

```bash
node scripts/hillclimb-benchmark.mjs ./data/sculpt-examples --offline
```

To benchmark Helium, use a fresh output directory. The command below reads the Gemini key from `~/alana-3d-studio/data/settings.json` in read-only mode and makes billable requests. It sends the horse and Pikachu references from `~/alana-sculpt-work/horse_reference_photo.jpg` and `~/alana-sculpt-work/pikachu_reference.png`. The other two prompts are “cat wearing a crown” and “unicorn”. The Pikachu example is for personal home use.

```bash
node scripts/hillclimb-benchmark.mjs ./data/sculpt-benchmark --rounds 5 --time-limit-ms 240000
```

Each prompt directory contains round PNGs and JSON, `history.json`, `best.stl`, `best.png`, `checks.json` and `slice.json` with layers, estimated time, filament and warnings. The root `summary.json` records the total Helium calls. Slicing stays local and the CLI has no printer connection.

## Optional AI Upgrades (In Grown-ups → AI & Keys)

All keys are stored locally in `data/settings.json` (git-ignored — never committed or exposed in full to the browser):
- **Gemini (`GEMINI_API_KEY`)** or **OpenAI (`OPENAI_API_KEY`)** — upgrades the AI Idea Maker, Voxel AI, and Doodle AI to open-ended LLM 3D scene composition.
- **Meshy (`MESHY_API_KEY`)** or **Tripo (`TRIPO_API_KEY`)** — enables the separate cloud mesh button in Full Studio. Clay Sculpt works independently of these providers.

## Built-in slicer on the Tina 2 Plus v3

Use **Scale** in the print panel or **Grown-ups → Slicer & Layers** to check size, bed fit, contact and warnings before slicing. Both print buttons ask for adult confirmation on high-risk slices. Re-slice saved models to use these changes. Existing G-code keeps its old settings.

- **Brim** defaults to Auto. A connected 5.88 mm brim helps models with under 400 mm² of contact, small islands or a height over twice the narrowest side. Check the warning if there is too little room for the full brim.
- **Stand** adds a permanent 2.2 mm rounded base to the slice. Choose On or Auto for imported figurines with small or separate feet. The original STL stays unchanged. New clay figurines with separate feet get a merged base during sculpting.
- **Supports** default to Auto. The slicer checks successive layers for steep slopes, unsupported bridges and sections that start in mid-air. Posts follow curved surfaces with a closed 0.48 mm perimeter and alternating ribs spaced 1.44 mm apart. Support speed is capped at 55 mm/s.
- **Support feet** spread up to 1.44 mm on each side where there is room. The bed pad is solid even with Extra Grip Brim off. A support can also start on a solid part of the model. Side clearance and a vertical release gap of about 0.2 mm help the supports peel off. At Balanced quality this leaves one empty layer at each part contact.
- **Travel** of 1 mm or more retracts 1.5 mm of filament at 35 mm/s and restores the same amount before extrusion resumes. The slicer prefers nearby ends of skin, infill and support lines to reduce trips across open air. It adds no Z-hop. A correction to polygon corners also keeps wall and skin paths from spiking out toward the bed edge.
- **Balanced PLA** starts at 20 mm/s with a 210 °C nozzle and 60 °C bed. The nozzle drops to 205 °C after layer 0. Print speeds ramp through 50%, 75% and 100% on layers 1–3. Cooling stays off for layers 0–1, reaches half the target on layer 2 and the full target on layer 3. Check custom start scripts for hard-coded temperatures or fan settings.

`POST /api/printability` takes the same model and settings as `POST /api/slice` and returns the same built-in `printability` assessment without creating a job. Metrics distinguish projected contact within 0.05 mm of the bed, the first model section and the area enclosed by the outer wall. Unsupported distance is sampled on a 0.48 mm grid. Use `scale: 0.65` for 65%. Omit `brim` and `supports` for automatic protection. Explicit booleans are respected, and `brimMode` (`auto`, `on`, `off`) overrides `brim`. The optional `addPlinth` accepts `true`, `false` (default) or `"auto"`.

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
