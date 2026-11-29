# ClayStudio VR

A PC-first stop-motion and 3D capture workbench with VR as a spatial interface.

## Current MVP
- React + TypeScript + Three.js studio worktable
- FastAPI backend and health endpoint
- Browser camera access through `getUserMedia`, including selection and hot-plug refresh for external cameras exposed by the browser
- Stop-motion capture, local IndexedDB storage, timeline, onion skin and playback
- Guided photogrammetry capture studio with 24 equator views and 12 elevated views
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

The current integrated reconstruction runs COLMAP in CPU mode. It estimates camera poses and generates a **sparse colored point cloud**. Dense multi-view stereo, a watertight surface mesh and texture atlas are not included yet; those require a dense reconstruction stage and suitable GPU-enabled COLMAP support. The backend Docker image installs COLMAP from Debian Bookworm. Reconstruction jobs run in the FastAPI background task and write logs under each scan's `reconstruction/reconstruction.log`. Reflective, transparent, textureless or moving objects are difficult to reconstruct. Use diffuse lighting, a stable background and roughly 60–80% overlap between adjacent photos. Keep the object stationary while moving the camera; a turntable workflow with a fixed camera needs background masking, which this pipeline does not currently perform.

Scan photographs are stored on the backend host in the Docker-mounted `./storage/scans` directory. Stop-motion frames remain in the browser's IndexedDB storage.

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


### Geometry-first AI mesh workflow (new foundation)
The **AI Sculpt → Mesh-conditioned workflow** accepts an existing binary GLB mesh (up to 150 MB). It uploads the actual geometry to Tripo's mesh smart-segmentation API, with the user's hint used to identify relevant semantic parts, and returns a segmented GLB plus the original source. Both files are retained in the AI job storage.

This is the first geometry-conditioned step: it operates on a real mesh rather than reconstructing from a single photograph. The Tripo smart-segmentation endpoint currently identifies and separates parts; it does **not** provide a general natural-language vertex-deformation operation. The hint is used for part identification, not to reshape the sculpture. Prompt-guided geometry changes and painted-region editing are still future work. The Tripo API key is sent only from the backend; the source GLB and prompt are uploaded to Tripo's cloud service for processing.

Tripo API references: Mesh Smart Segmentation and Mesh Part Completion. The latter can complete missing regions on segmented mesh parts, but is not a general-purpose prompt-driven sculpt tool.
