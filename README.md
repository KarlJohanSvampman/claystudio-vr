# ClayStudio VR

A PC-first stop-motion and 3D capture workbench with VR as a spatial interface.

## Current MVP
- React + TypeScript + Three.js studio worktable
- FastAPI backend and health endpoint
- Browser camera access through `getUserMedia`, including selection and hot-plug refresh for external cameras exposed by the browser
- Stop-motion capture, local IndexedDB storage, timeline, onion skin and playback
- Guided photogrammetry capture studio with action-figure-scale profiles (apple-sized face/head and 15–20 cm full figures), 24 equator views and 12 elevated views
- Live image-based lighting diagnostics for dark regions, uneven illumination, glare and lighting drift
- Per-image capture metadata for object scale, supported camera settings and lighting assessment
- CPU-based COLMAP structure-from-motion reconstruction with camera-pose estimation and a colored sparse point cloud
- Interactive Three.js PLY point-cloud preview and download
- Scan sessions and uploaded photographs stored under `/storage/scans`
- Resume saved scan sessions after restarting the browser
- Server-side image validation for format, minimum resolution and blur warnings
- Export complete scan photo sets as ZIP archives with angle metadata and a manifest

### 3D scanning workflow
1. Open **3D Scan** in the desktop workspace.
2. Create a scan session, choose a camera input, then connect a webcam or supported external camera. Plug-and-play USB webcams and HDMI capture cards that appear as browser video devices are supported; direct DSLR control depends on the camera manufacturer's software/driver and is not provided by the browser.
3. Keep the object stationary. Move the camera around it, keeping distance, focus and lighting as consistent as possible.
4. Capture the 24 equator positions, moving the camera about 15 degrees around the object between shots.
5. Capture the optional 12 elevated views, raising the camera and angling it down while maintaining overlap.
6. Capture at least 12 images before reconstruction (24 equator views plus elevated views are recommended). Select **Build 3D point cloud**. COLMAP extracts features, matches images, estimates camera poses and creates a sparse colored point cloud.
7. Inspect the point cloud in the embedded 3D viewer or download the PLY file. The original photo set can still be exported as ZIP.

The current integrated reconstruction runs COLMAP in CPU mode. It estimates camera poses and generates a **sparse colored point cloud**. Dense multi-view stereo, a watertight surface mesh and texture atlas are not included yet; those require a dense reconstruction stage and suitable GPU-enabled COLMAP support. The backend Docker image installs COLMAP from Debian Bookworm. Reconstruction jobs run in the FastAPI background task and write logs under each scan's `reconstruction/reconstruction.log`. Reflective, transparent, textureless or moving objects are difficult to reconstruct. Use a large diffuse primary light directly above the figure with gentle front fill, a stable background and roughly 60–80% overlap between adjacent photos. The live lighting indicator samples the central image area for low brightness, dark-pixel coverage, uneven brightness, clipped highlights and frame-to-frame brightness changes. It is an image heuristic, not a calibrated lux meter: dark paint, strong texture and background content can trigger false warnings, and it cannot prove the light is physically overhead. Use it as a warning aid, not a guarantee that every surface is visible. Keep the object stationary while moving the camera; a turntable workflow with a fixed camera needs background masking, which this pipeline does not currently perform.

The scan manifest records the selected subject category and measured height. Each photo records the live lighting assessment and camera settings that the browser exposes (for example resolution, zoom or focus distance when supported). These values help document the capture conditions; the current COLMAP pipeline does not yet use the physical dimensions to rescale its reconstruction.

The point-cloud viewer has separate near/far clipping controls. These affect only the virtual 3D viewport and do not move the physical camera or change lens focus.

Scan photographs are stored on the backend host in the Docker-mounted `./storage/scans` directory. Stop-motion frames remain in the browser's IndexedDB storage.


### Soft-body region authoring
After a mesh-conditioned job completes, open **Soft-body region authoring** below the mesh results. Add one region per flexible part, select its type, and paint the mesh surface by clicking or dragging. Regions are independently colored and can be named and tuned with stiffness, damping, gravity influence and collision-intent settings.

Supported region intents:
- **Cloth / fabric** — clothing panels, capes, skirts and other foldable surfaces.
- **Hair / fur strands** — anchored strand-like motion and short dense coats.
- **Soft accessory** — scarves, floppy ears, dangling fabric and similar parts.
- **Flexible body part** — tails, tentacles, cheeks and rubbery or fleshy secondary motion.

Painted selections are stored as mesh-local vertex indices against the exact generated GLB job. Use **Save region setup** to persist them on the backend, or **Export region JSON** to keep a portable copy. Each region includes its type, color, selected mesh, vertex mask and initial physical-intent parameters.

This is an authoring/data milestone, not a live physics simulation yet. It does not currently deform the mesh, generate hair strands, pin cloth attachment points, or solve collisions. The saved masks are the input foundation for the next runtime milestone: generating cloth/strand simulation meshes, attaching roots or pinned boundaries to rigid geometry, and simulating secondary motion. Re-run or replace the mesh and the vertex masks must be reviewed/repainted because their indices belong to that specific GLB.

## Development
Requirements: Node.js 20+, Python 3.11+.

Backend:
```bash
cd backend
python -m venv .venv
# Windows: .venv\\Scripts\\activate
# macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

Frontend:
```bash
cd frontend
npm install
npm run dev
```

The frontend defaults to API base URL http://localhost:8000. Camera selection is available in both Animation and 3D Scan. Connect the camera once to grant browser permission; the device list then shows available camera inputs. If a camera is connected or removed while the app is open, the list refreshes automatically. Use a UVC-compatible USB camera or capture card for the broadest compatibility.

## Docker
From the repository root:
```bash
docker compose up --build
```
Open http://localhost:5173.


### AI Sculpting workflow
1. Capture a clay sculpture in **3D Scan** and save a set of overlapping photographs.
2. Open **AI Sculpt** and choose the scan plus a clear front or three-quarter photograph.
3. Describe the desired transformation in natural language and set the shape-preservation guidance.
4. Start generation. The backend uploads the reference image to Tripo, uses its image-editing model to interpret the prompt, generates consistent multi-view images, then reconstructs a textured GLB model.
5. Inspect the result in the embedded 3D viewer and download the GLB. The original scan and photographs are never overwritten.

AI Sculpting requires a Tripo API key. Copy .env.example to .env, set TRIPO_API_KEY to your own key, then rebuild/restart the stack with docker compose up --build. Keep the key private and do not commit .env.

**Important limitation:** this first implementation is an image-guided reconstruction pipeline, not direct mesh-conditioned sculpting. The current COLMAP scan output is a sparse point cloud, not a watertight mesh. The AI edits one selected scan photograph, creates synthetic consistent views and builds a new mesh from those views. The preservation control guides the image-editing model but cannot guarantee exact geometry or preserve the original scan vertices. Direct mesh editing and spatially localized brush guidance remain future work.


### Geometry-first AI mesh workflow
The **AI Sculpt → Mesh-conditioned workflow** has two source paths:
1. **Build from saved scan:** choose a saved scan and four original photographs (front, left, back and right). ClayStudio uploads those views to Tripo's multi-view generation endpoint to create a textured GLB mesh, then runs semantic mesh segmentation on that generated geometry.
2. **Upload existing GLB:** upload a binary GLB mesh (up to 150 MB) directly. ClayStudio sends the actual geometry to Tripo's smart-segmentation API.

Both paths return a segmented GLB, retain the source GLB and show previews/downloads for both. The segmentation hint helps identify relevant semantic parts. The source photographs or source GLB and prompt are uploaded to Tripo's cloud service for processing; the API key remains on the backend.

**Important limitation:** the saved-scan path creates a new mesh from four photographs. It is not a dense COLMAP surface reconstruction and does not preserve the sparse point cloud's vertices. Tripo's current public mesh endpoints support segmentation and missing-geometry completion, but do **not** expose a general natural-language operation that reshapes arbitrary existing vertices. The hint is used for part identification, not deformation. Prompt-guided geometry changes and painted-region editing remain future work.

Tripo API references: Multi-view to 3D Model, Smart Segmentation and Mesh Part Completion. Mesh Part Completion can fill missing regions on segmented mesh parts, but is not a general-purpose prompt-driven sculpt tool.


### Object-focused lighting analysis

The scan preview includes an adjustable rectangular object-analysis region. Position and resize it around the sculpture to reduce background influence. A 3×3 brightness overlay then highlights likely dark/shadowed or clipped-highlight zones within that region, and the lighting baseline can be recalibrated after framing the object. This is a user-defined image region, not automatic foreground segmentation or a calibrated illumination measurement; dark clay, painted details, reflections, and background accidentally included in the box can still affect the result. It does not identify exact surface normals or prove that the key light is overhead.


### Rotating-platform (turntable) scan mode

The **3D Scan** setup offers two capture methods: move the camera around a stationary sculpture, or keep the camera fixed and rotate the platform. Turntable mode uses a two-pass capture to handle the otherwise-static room/background:

1. Fix the camera, tripod, focus, exposure, white balance and lighting. Keep the platform centred in frame.
2. With the platform empty, capture 24 reference frames at 15° increments. Rotate only the platform and allow it to settle at each position.
3. Place the sculpture on the platform without moving the camera or lights. Repeat the same 24 platform positions.
4. For each object photo, the backend compares it with the matching empty-platform reference, builds a foreground mask, and stores the mask alongside the photo.
5. COLMAP feature extraction uses those masks to ignore unchanged background pixels. Scan ZIP exports include the references and masks.

For a motorized platform, set its speed manually in the turntable panel (0.10–2.00 RPM). The interval is calculated as `60 / (RPM × 24)` seconds. Align the platform's front mark, run the motor at the selected constant speed, and press **Start auto capture**: ClayStudio takes the first front-facing photo immediately, then captures at the calculated interval and stops after 24 views. Pause/resume and stop/reset are available; manual single-frame capture remains available when auto capture is paused. Repeat the same speed and starting orientation for the object pass. The app does not connect to or control the motor, and it cannot verify actual RPM or detect missed steps; motor speed must remain stable. Camera upload/processing time can limit the achievable cadence, so use a slow speed and test one revolution before relying on a full scan. The difference mask remains a practical background-removal heuristic, not semantic segmentation: shadows, reflections, platform wobble, changing exposure or other scene changes may be included in the foreground mask. Inspect the exported images/masks if reconstruction fails. This captures a single equator ring; elevated coverage and dense mesh reconstruction remain future improvements. The camera-orbit mode retains its equator and upper-ring workflow.
