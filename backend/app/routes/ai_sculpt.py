import json
import os
import re
import time
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

import cv2
import httpx
import numpy as np
from fastapi import APIRouter, BackgroundTasks, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

router = APIRouter(prefix="/ai-sculpt", tags=["AI sculpting"])
SCAN_ROOT = Path("/storage/scans")
JOB_ROOT = Path("/storage/ai-sculpt/jobs")
TRIPO_BASE = "https://openapi.tripo3d.ai/v3"
MAX_PROMPT_LENGTH = 1800


class SculptJobCreate(BaseModel):
    scan_id: str = Field(min_length=36, max_length=36)
    image_filename: str = Field(min_length=1, max_length=180)
    prompt: str = Field(min_length=5, max_length=MAX_PROMPT_LENGTH)
    preservation: int = Field(default=75, ge=0, le=100)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _job_dir(job_id: str) -> Path:
    if not re.fullmatch(r"[a-f0-9-]{36}", job_id):
        raise HTTPException(status_code=400, detail="Invalid AI sculpt job id")
    path = JOB_ROOT / job_id
    if not path.is_dir():
        raise HTTPException(status_code=404, detail="AI sculpt job not found")
    return path


def _read_job(path: Path) -> dict:
    return json.loads((path / "job.json").read_text(encoding="utf-8"))


def _write_job(path: Path, job: dict) -> None:
    job["updated_at"] = _now()
    (path / "job.json").write_text(json.dumps(job, indent=2), encoding="utf-8")


def _headers() -> dict:
    key = os.getenv("TRIPO_API_KEY", "").strip()
    if not key:
        raise RuntimeError("TRIPO_API_KEY is not configured. Add it to the backend environment and restart the API.")
    return {"Authorization": f"Bearer {key}"}


def _api_json(client: httpx.Client, method: str, endpoint: str, **kwargs) -> dict:
    response = client.request(method, f"{TRIPO_BASE}{endpoint}", headers=_headers(), **kwargs)
    try:
        payload = response.json()
    except ValueError:
        payload = {}
    if response.is_error or (isinstance(payload, dict) and payload.get("code", 0) not in (0, None)):
        detail = payload.get("message") or payload.get("detail") or response.text[:500] or f"Tripo request failed ({response.status_code})"
        raise RuntimeError(str(detail))
    return payload.get("data", payload)


def _upload_image(client: httpx.Client, image_path: Path) -> str:
    mime = "image/jpeg" if image_path.suffix.lower() in {".jpg", ".jpeg"} else "image/png"
    with image_path.open("rb") as source:
        data = _api_json(client, "POST", "/files", files={"file": (image_path.name, source, mime)})
    token = data.get("file_token")
    if not token:
        raise RuntimeError("Tripo did not return a file token for the source image.")
    return token


def _create_task(client: httpx.Client, endpoint: str, payload: dict) -> str:
    data = _api_json(client, "POST", endpoint, json=payload)
    task_id = data.get("task_id")
    if not task_id:
        raise RuntimeError(f"Tripo did not return a task id for {endpoint}.")
    return task_id


def _wait_task(client: httpx.Client, task_id: str, path: Path, job: dict, stage: str, base_progress: int, span: int) -> dict:
    deadline = time.monotonic() + 1200
    while time.monotonic() < deadline:
        data = _api_json(client, "GET", f"/tasks/{task_id}")
        status = str(data.get("status", "unknown")).lower()
        progress = max(0, min(100, int(data.get("progress") or 0)))
        job["stage"] = stage
        job["progress"] = min(95, base_progress + int(span * progress / 100))
        job["provider_status"] = status
        job["provider_task_id"] = task_id
        _write_job(path, job)
        if status == "success":
            return data
        if status in {"failed", "cancelled", "banned", "expired"}:
            raise RuntimeError(data.get("error_message") or f"Tripo task {status}.")
        time.sleep(4)
    raise RuntimeError(f"Timed out while waiting for Tripo stage: {stage}.")


def _run_pipeline(job_id: str, scan_id: str, image_filename: str, prompt: str, preservation: int) -> None:
    path = JOB_ROOT / job_id
    job = json.loads((path / "job.json").read_text(encoding="utf-8"))
    try:
        job["status"] = "running"
        job["stage"] = "Preparing source photograph"
        _write_job(path, job)
        if not re.fullmatch(r"[a-f0-9-]{36}", scan_id):
            raise RuntimeError("Invalid source scan id.")
        source_dir = SCAN_ROOT / scan_id / "images"
        source_path = source_dir / Path(image_filename).name
        if not source_path.is_file() or source_path.parent != source_dir:
            raise RuntimeError("The selected source photograph is no longer available.")
        upload_source_path = source_path
        if source_path.suffix.lower() == ".webp" or source_path.stat().st_size > 20 * 1024 * 1024:
            decoded = cv2.imdecode(np.fromfile(str(source_path), dtype=np.uint8), cv2.IMREAD_COLOR)
            if decoded is None:
                raise RuntimeError("Could not decode the selected scan photograph for AI upload.")
            encoded_ok, encoded = cv2.imencode(".jpg", decoded, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
            if not encoded_ok:
                raise RuntimeError("Could not prepare the selected scan photograph for AI upload.")
            upload_source_path = path / "source-reference.jpg"
            upload_source_path.write_bytes(encoded.tobytes())
        if upload_source_path.stat().st_size > 20 * 1024 * 1024:
            raise RuntimeError("The selected photograph is too large for the AI provider upload limit.")

        with httpx.Client(timeout=httpx.Timeout(120.0, connect=30.0), follow_redirects=True) as client:
            job["stage"] = "Uploading source photograph"
            job["progress"] = 5
            _write_job(path, job)
            source_token = _upload_image(client, upload_source_path)

            if preservation >= 80:
                guidance = "Preserve the original sculpture's silhouette, overall proportions, pose, and recognizable structure as closely as possible. Make only the requested changes and details."
            elif preservation >= 45:
                guidance = "Keep the main silhouette, pose, and proportions recognizable, while allowing meaningful shape changes required by the description."
            else:
                guidance = "Treat the original sculpture as loose inspiration. You may substantially redesign its silhouette and proportions while retaining a recognizable connection to the source."

            edit_prompt = f"{prompt.strip()}\n\nShape preservation: {guidance} Create one complete, isolated 3D subject on a clean, neutral background. Keep the whole subject visible."
            job["stage"] = "Interpreting prompt and reshaping reference"
            job["progress"] = 10
            _write_job(path, job)
            edit_id = _create_task(client, "/generation/image-to-image", {
                "input": source_token,
                "prompt": edit_prompt,
                "model": "chat_image_2.5_sunburst",
                "size": "2048x2048",
                "output_format": "png",
            })
            edited = _wait_task(client, edit_id, path, job, "Reshaping reference image", 10, 25)
            edited_url = (edited.get("output") or {}).get("generated_image_url")
            if not edited_url:
                raise RuntimeError("The image-editing task completed without a generated image.")
            image_response = client.get(edited_url)
            image_response.raise_for_status()
            edited_path = path / "edited-reference.png"
            edited_path.write_bytes(image_response.content)
            job["edited_reference"] = True
            _write_job(path, job)

            job["stage"] = "Uploading transformed reference"
            job["progress"] = 38
            _write_job(path, job)
            edited_token = _upload_image(client, edited_path)

            multiview_id = _create_task(client, "/generation/image-to-multiview", {"input": edited_token})
            multiview = _wait_task(client, multiview_id, path, job, "Creating consistent views", 40, 20)
            views = (multiview.get("output") or {}).get("generate_multiview_image") or {}
            required = ["front_view_url", "left_view_url", "back_view_url", "right_view_url"]
            if not views.get("front_view_url") or not views.get("left_view_url"):
                raise RuntimeError("Tripo could not create the required front and side views.")
            inputs = []
            for key, view_key in zip(required, ["front", "left", "back", "right"]):
                if views.get(key):
                    inputs.append({view_key: views[key]})

            model_id = _create_task(client, "/generation/multiview-to-model", {
                "inputs": inputs,
                "model": "v3.1-20260211",
                "texture": True,
                "pbr": True,
                "face_limit": 100000,
            })
            model_task = _wait_task(client, model_id, path, job, "Building the 3D mesh", 62, 33)
            model_url = (model_task.get("output") or {}).get("model_url")
            if not model_url:
                raise RuntimeError("The 3D generation task completed without a model URL.")
            model_response = client.get(model_url)
            model_response.raise_for_status()
            (path / "generated-model.glb").write_bytes(model_response.content)

        job["status"] = "complete"
        job["stage"] = "3D model ready"
        job["progress"] = 100
        job["completed_at"] = _now()
        job["model_file"] = "generated-model.glb"
        job["note"] = "Generated from an AI-edited view of the scan. This is a new reconstruction, not a vertex-preserving deformation of the original scan mesh."
        _write_job(path, job)
    except Exception as error:
        job["status"] = "failed"
        job["stage"] = "Generation failed"
        job["error"] = str(error)[:1200]
        _write_job(path, job)


@router.get("/scans")
def list_sculpt_sources():
    SCAN_ROOT.mkdir(parents=True, exist_ok=True)
    results = []
    for manifest_path in SCAN_ROOT.glob("*/manifest.json"):
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            images = [
                {"filename": image["filename"], "angle": image.get("angle", 0), "ring": image.get("ring", "equator"), "captured_at": image.get("captured_at")}
                for image in manifest.get("images", [])
                if isinstance(image.get("filename"), str)
            ]
            if images:
                results.append({"id": manifest["id"], "name": manifest.get("name", "Untitled scan"), "status": manifest.get("status", "capturing"), "images": images})
        except (OSError, ValueError, KeyError):
            continue
    return sorted(results, key=lambda item: item["name"].lower())


@router.get("/scans/{scan_id}/images/{filename}")
def get_sculpt_source_image(scan_id: str, filename: str):
    if not re.fullmatch(r"[a-f0-9-]{36}", scan_id):
        raise HTTPException(status_code=400, detail="Invalid scan id")
    manifest_path = SCAN_ROOT / scan_id / "manifest.json"
    if not manifest_path.is_file():
        raise HTTPException(status_code=404, detail="Scan not found")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    allowed = {item.get("filename") for item in manifest.get("images", [])}
    if filename not in allowed:
        raise HTTPException(status_code=404, detail="Image is not part of this scan")
    image_path = SCAN_ROOT / scan_id / "images" / filename
    if not image_path.is_file():
        raise HTTPException(status_code=404, detail="Scan image not found")
    return FileResponse(image_path)


@router.post("/jobs", status_code=202)
def create_sculpt_job(payload: SculptJobCreate, background_tasks: BackgroundTasks):
    if not os.getenv("TRIPO_API_KEY", "").strip():
        raise HTTPException(status_code=503, detail="AI sculpting is not configured yet. Set TRIPO_API_KEY in the backend environment.")
    if not re.fullmatch(r"[a-f0-9-]{36}", payload.scan_id):
        raise HTTPException(status_code=400, detail="Invalid scan id")
    manifest_path = SCAN_ROOT / payload.scan_id / "manifest.json"
    if not manifest_path.is_file():
        raise HTTPException(status_code=404, detail="Source scan not found")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    allowed = {item.get("filename") for item in manifest.get("images", [])}
    if payload.image_filename not in allowed:
        raise HTTPException(status_code=400, detail="Choose a photograph from the selected scan")
    job_id = str(uuid4())
    path = JOB_ROOT / job_id
    path.mkdir(parents=True, exist_ok=False)
    job = {
        "id": job_id, "status": "queued", "stage": "Waiting for AI worker", "progress": 0,
        "scan_id": payload.scan_id, "source_image": payload.image_filename,
        "prompt": payload.prompt.strip(), "preservation": payload.preservation,
        "created_at": _now(), "updated_at": _now(),
    }
    _write_job(path, job)
    background_tasks.add_task(_run_pipeline, job_id, payload.scan_id, payload.image_filename, payload.prompt, payload.preservation)
    return job


@router.get("/jobs/{job_id}")
def get_sculpt_job(job_id: str):
    return _read_job(_job_dir(job_id))


@router.get("/jobs/{job_id}/model")
def get_sculpt_model(job_id: str):
    path = _job_dir(job_id)
    job = _read_job(path)
    if job.get("status") != "complete":
        raise HTTPException(status_code=409, detail="Generated model is not ready")
    model_path = path / "generated-model.glb"
    if not model_path.is_file():
        raise HTTPException(status_code=404, detail="Generated model file is missing")
    return FileResponse(model_path, media_type="model/gltf-binary", filename="claystudio-ai-sculpt.glb")


@router.get("/jobs/{job_id}/reference")
def get_sculpt_reference(job_id: str):
    path = _job_dir(job_id)
    job = _read_job(path)
    if not job.get("edited_reference"):
        raise HTTPException(status_code=404, detail="Edited reference is not ready")
    image_path = path / "edited-reference.png"
    if not image_path.is_file():
        raise HTTPException(status_code=404, detail="Edited reference is missing")
    return FileResponse(image_path, media_type="image/png")



# Mesh-conditioned preparation: the original GLB is retained and Tripo's
# semantic mesh segmentation produces an editable, part-separated GLB.
MAX_MODEL_BYTES = 150 * 1024 * 1024
GLB_MAGIC = b"glTF"
IDENTITY_TRANSFORM = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]


def _upload_model(client: httpx.Client, model_path: Path) -> str:
    with model_path.open("rb") as source:
        data = _api_json(
            client,
            "POST",
            "/files",
            files={"file": (model_path.name, source, "model/gltf-binary")},
        )
    token = data.get("file_token")
    if not token:
        raise RuntimeError("Tripo did not return a file token for the source GLB.")
    return token


def _run_mesh_segment_job(job_id: str, prompt: str) -> None:
    path = JOB_ROOT / job_id
    job = json.loads((path / "job.json").read_text(encoding="utf-8"))
    try:
        job["status"] = "running"
        job["stage"] = "Uploading original mesh"
        job["progress"] = 5
        _write_job(path, job)
        source_path = path / "source-model.glb"
        if not source_path.is_file():
            raise RuntimeError("The uploaded source mesh is missing.")

        with httpx.Client(timeout=httpx.Timeout(180.0, connect=30.0), follow_redirects=True) as client:
            file_token = _upload_model(client, source_path)
            job["stage"] = "AI is identifying mesh parts"
            job["progress"] = 15
            _write_job(path, job)
            task_id = _create_task(client, "/mesh/smartsegment", {
                "seg_type": "model",
                "input": file_token,
                "transform": IDENTITY_TRANSFORM,
                "granularity": "fine",
                "hint": prompt[:500],
            })
            result = _wait_task(client, task_id, path, job, "Segmenting the source mesh", 15, 75)
            output = result.get("output") or {}
            model_url = output.get("seg_model_url") or output.get("model_url")
            if not model_url:
                raise RuntimeError("Tripo segmentation completed without returning a segmented GLB.")
            response = client.get(model_url)
            response.raise_for_status()
            content = response.content
            if not content.startswith(GLB_MAGIC):
                raise RuntimeError("Tripo returned a file that is not a valid GLB model.")
            (path / "segmented-model.glb").write_bytes(content)

            mask_url = output.get("mask_url")
            if mask_url:
                mask_response = client.get(mask_url)
                mask_response.raise_for_status()
                (path / "segmentation-mask.png").write_bytes(mask_response.content)

        job["status"] = "complete"
        job["stage"] = "Mesh parts identified"
        job["progress"] = 100
        job["completed_at"] = _now()
        job["segmented_model_file"] = "segmented-model.glb"
        job["segmentation_prompt"] = output.get("prompt")
        job["segmentation_task_id"] = output.get("seg_task_id")
        job["model_task_id"] = output.get("model_task_id")
        job["has_mask"] = bool(output.get("mask_url"))
        job["note"] = "The original mesh was uploaded as the geometry source and retained unchanged. This operation identifies and separates semantic parts; it does not yet reshape geometry from a freeform prompt. The hint guides part identification."
        _write_job(path, job)
    except Exception as error:
        job["status"] = "failed"
        job["stage"] = "Mesh processing failed"
        job["error"] = str(error)[:1200]
        _write_job(path, job)


@router.post("/mesh-jobs", status_code=202)
async def create_mesh_conditioned_job(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(...),
    prompt: str = Form(..., min_length=3, max_length=500),
):
    if not os.getenv("TRIPO_API_KEY", "").strip():
        raise HTTPException(status_code=503, detail="AI sculpting is not configured. Set TRIPO_API_KEY in the backend environment.")
    if Path(file.filename or "").suffix.lower() != ".glb":
        raise HTTPException(status_code=415, detail="Upload a .glb mesh. Other formats can be converted to GLB before using this workflow.")
    content = await file.read(MAX_MODEL_BYTES + 1)
    if len(content) > MAX_MODEL_BYTES:
        raise HTTPException(status_code=413, detail="GLB file exceeds Tripo's 150 MB model upload limit.")
    if len(content) < 20 or not content.startswith(GLB_MAGIC):
        raise HTTPException(status_code=400, detail="The uploaded file is not a valid binary glTF (GLB) mesh.")
    job_id = str(uuid4())
    path = JOB_ROOT / job_id
    path.mkdir(parents=True, exist_ok=False)
    (path / "source-model.glb").write_bytes(content)
    job = {
        "id": job_id,
        "type": "mesh_segment",
        "status": "queued",
        "stage": "Waiting for mesh worker",
        "progress": 0,
        "source_filename": Path(file.filename or "source.glb").name,
        "source_bytes": len(content),
        "prompt": prompt.strip(),
        "created_at": _now(),
        "updated_at": _now(),
    }
    _write_job(path, job)
    background_tasks.add_task(_run_mesh_segment_job, job_id, prompt.strip())
    return job


@router.get("/mesh-jobs/{job_id}")
def get_mesh_conditioned_job(job_id: str):
    return _read_job(_job_dir(job_id))


@router.get("/mesh-jobs/{job_id}/source")
def get_mesh_conditioned_source(job_id: str):
    path = _job_dir(job_id)
    source_path = path / "source-model.glb"
    if not source_path.is_file():
        raise HTTPException(status_code=404, detail="Source mesh is missing")
    return FileResponse(source_path, media_type="model/gltf-binary", filename="claystudio-source.glb")


@router.get("/mesh-jobs/{job_id}/segmented")
def get_mesh_conditioned_result(job_id: str):
    path = _job_dir(job_id)
    job = _read_job(path)
    if job.get("status") != "complete":
        raise HTTPException(status_code=409, detail="Segmented mesh is not ready")
    model_path = path / "segmented-model.glb"
    if not model_path.is_file():
        raise HTTPException(status_code=404, detail="Segmented mesh file is missing")
    return FileResponse(model_path, media_type="model/gltf-binary", filename="claystudio-segmented-mesh.glb")


@router.get("/mesh-jobs/{job_id}/mask")
def get_mesh_conditioned_mask(job_id: str):
    path = _job_dir(job_id)
    mask_path = path / "segmentation-mask.png"
    if not mask_path.is_file():
        raise HTTPException(status_code=404, detail="Segmentation mask is not available")
    return FileResponse(mask_path, media_type="image/png")


class ScanMeshJobCreate(BaseModel):
    scan_id: str = Field(min_length=36, max_length=36)
    front_image: str = Field(min_length=1, max_length=180)
    left_image: str = Field(min_length=1, max_length=180)
    back_image: str = Field(min_length=1, max_length=180)
    right_image: str = Field(min_length=1, max_length=180)
    prompt: str = Field(min_length=3, max_length=500)


def _provider_ready_image(source_path: Path, target_dir: Path) -> Path:
    if source_path.suffix.lower() in {".jpg", ".jpeg", ".png"} and source_path.stat().st_size <= 20 * 1024 * 1024:
        return source_path
    decoded = cv2.imdecode(np.fromfile(str(source_path), dtype=np.uint8), cv2.IMREAD_COLOR)
    if decoded is None:
        raise RuntimeError(f"Could not decode scan photograph {source_path.name}.")
    encoded_ok, encoded = cv2.imencode(".jpg", decoded, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
    if not encoded_ok:
        raise RuntimeError(f"Could not prepare scan photograph {source_path.name} for AI upload.")
    prepared = target_dir / f"provider-{source_path.stem}.jpg"
    prepared.write_bytes(encoded.tobytes())
    if prepared.stat().st_size > 20 * 1024 * 1024:
        raise RuntimeError(f"Prepared scan photograph {source_path.name} exceeds Tripo's 20 MB image limit.")
    return prepared


def _run_scan_mesh_job(job_id: str, scan_id: str, views: dict, prompt: str) -> None:
    path = JOB_ROOT / job_id
    job = json.loads((path / "job.json").read_text(encoding="utf-8"))
    try:
        job["status"] = "running"
        job["stage"] = "Preparing original scan views"
        job["progress"] = 3
        _write_job(path, job)
        scan_path = SCAN_ROOT / scan_id
        manifest_path = scan_path / "manifest.json"
        if not manifest_path.is_file():
            raise RuntimeError("The source scan no longer exists.")
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        allowed = {item.get("filename") for item in manifest.get("images", [])}
        inputs = []
        with httpx.Client(timeout=httpx.Timeout(180.0, connect=30.0), follow_redirects=True) as client:
            for index, view in enumerate(("front", "left", "back", "right")):
                filename = views[view]
                if filename not in allowed:
                    raise RuntimeError(f"The selected {view} photograph is not part of this scan.")
                source_path = scan_path / "images" / Path(filename).name
                if not source_path.is_file():
                    raise RuntimeError(f"The selected {view} photograph is missing.")
                prepared_path = _provider_ready_image(source_path, path)
                job["stage"] = f"Uploading original {view} view"
                job["progress"] = 4 + index * 3
                _write_job(path, job)
                token = _upload_image(client, prepared_path)
                inputs.append({view: token})

            job["stage"] = "Reconstructing a mesh from the original scan views"
            job["progress"] = 18
            _write_job(path, job)
            model_task_id = _create_task(client, "/generation/multiview-to-model", {
                "inputs": inputs,
                "model": "v3.1-20260211",
                "texture": True,
                "pbr": True,
                "face_limit": 100000,
            })
            model_task = _wait_task(client, model_task_id, path, job, "Building a scan-conditioned 3D mesh", 18, 42)
            model_url = (model_task.get("output") or {}).get("model_url")
            if not model_url:
                raise RuntimeError("Tripo completed multi-view generation without returning a GLB model.")
            model_response = client.get(model_url)
            model_response.raise_for_status()
            source_model = model_response.content
            if not source_model.startswith(GLB_MAGIC):
                raise RuntimeError("Tripo's multi-view result was not a valid GLB model.")
            source_model_path = path / "source-model.glb"
            source_model_path.write_bytes(source_model)

            job["stage"] = "Uploading scan-derived mesh for part analysis"
            job["progress"] = 63
            _write_job(path, job)
            model_token = _upload_model(client, source_model_path)
            segment_task_id = _create_task(client, "/mesh/smartsegment", {
                "seg_type": "model",
                "input": model_token,
                "transform": IDENTITY_TRANSFORM,
                "granularity": "fine",
                "hint": prompt[:500],
            })
            segment_task = _wait_task(client, segment_task_id, path, job, "Identifying semantic mesh parts", 65, 30)
            output = segment_task.get("output") or {}
            segmented_url = output.get("seg_model_url") or output.get("model_url")
            if not segmented_url:
                raise RuntimeError("Mesh segmentation completed without returning a segmented GLB.")
            segmented_response = client.get(segmented_url)
            segmented_response.raise_for_status()
            segmented_bytes = segmented_response.content
            if not segmented_bytes.startswith(GLB_MAGIC):
                raise RuntimeError("Tripo returned an invalid segmented GLB.")
            (path / "segmented-model.glb").write_bytes(segmented_bytes)
            if output.get("mask_url"):
                mask_response = client.get(output["mask_url"])
                mask_response.raise_for_status()
                (path / "segmentation-mask.png").write_bytes(mask_response.content)

        job["status"] = "complete"
        job["stage"] = "Scan-derived mesh ready"
        job["progress"] = 100
        job["completed_at"] = _now()
        job["segmentation_prompt"] = output.get("prompt")
        job["segmentation_task_id"] = output.get("seg_task_id")
        job["model_task_id"] = output.get("model_task_id")
        job["has_mask"] = bool(output.get("mask_url"))
        job["note"] = "The original scan photographs were used as four views to reconstruct a textured GLB mesh. Tripo then segmented that mesh into semantic parts. This is a multi-view AI reconstruction from the photographs, not a dense COLMAP surface mesh or a vertex-preserving conversion of the sparse point cloud. The hint guides segmentation only; freeform prompt-driven deformation is not yet available."
        _write_job(path, job)
    except Exception as error:
        job["status"] = "failed"
        job["stage"] = "Scan-to-mesh processing failed"
        job["error"] = str(error)[:1200]
        _write_job(path, job)


@router.post("/mesh-jobs/from-scan", status_code=202)
def create_scan_mesh_job(payload: ScanMeshJobCreate, background_tasks: BackgroundTasks):
    if not os.getenv("TRIPO_API_KEY", "").strip():
        raise HTTPException(status_code=503, detail="AI sculpting is not configured. Set TRIPO_API_KEY in the backend environment.")
    if not re.fullmatch(r"[a-f0-9-]{36}", payload.scan_id):
        raise HTTPException(status_code=400, detail="Invalid scan id")
    manifest_path = SCAN_ROOT / payload.scan_id / "manifest.json"
    if not manifest_path.is_file():
        raise HTTPException(status_code=404, detail="Source scan not found")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    allowed = {item.get("filename") for item in manifest.get("images", [])}
    views = {
        "front": payload.front_image,
        "left": payload.left_image,
        "back": payload.back_image,
        "right": payload.right_image,
    }
    if len(set(views.values())) < 2:
        raise HTTPException(status_code=400, detail="Choose at least two different scan photographs for multi-view reconstruction.")
    for view, filename in views.items():
        if filename not in allowed:
            raise HTTPException(status_code=400, detail=f"Selected {view} photograph is not part of this scan.")
    job_id = str(uuid4())
    path = JOB_ROOT / job_id
    path.mkdir(parents=True, exist_ok=False)
    job = {
        "id": job_id,
        "type": "scan_mesh",
        "status": "queued",
        "stage": "Waiting for scan-to-mesh worker",
        "progress": 0,
        "scan_id": payload.scan_id,
        "source_views": views,
        "prompt": payload.prompt.strip(),
        "created_at": _now(),
        "updated_at": _now(),
    }
    _write_job(path, job)
    background_tasks.add_task(_run_scan_mesh_job, job_id, payload.scan_id, views, payload.prompt.strip())
    return job


# Soft-body authoring metadata. These masks bind vertex selections on the
# generated GLB to future cloth, hair, fur, and secondary-motion solvers.
from typing import Literal


class SoftBodyRegion(BaseModel):
    id: str = Field(min_length=1, max_length=80)
    name: str = Field(min_length=1, max_length=100)
    kind: Literal["cloth", "hair", "fur", "soft_accessory", "flexible"]
    color: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")
    mesh_key: str = Field(min_length=1, max_length=180)
    vertex_indices: list[int] = Field(default_factory=list, max_length=200000)
    stiffness: int = Field(default=35, ge=0, le=100)
    damping: int = Field(default=45, ge=0, le=100)
    gravity: int = Field(default=70, ge=0, le=100)
    collision: bool = True


class SoftBodyRegionsPayload(BaseModel):
    regions: list[SoftBodyRegion] = Field(default_factory=list, max_length=100)


@router.get("/mesh-jobs/{job_id}/soft-body-regions")
def get_soft_body_regions(job_id: str):
    path = _job_dir(job_id)
    regions_path = path / "soft-body-regions.json"
    if not regions_path.is_file():
        return {"regions": []}
    try:
        return json.loads(regions_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        raise HTTPException(status_code=500, detail="Saved soft-body region data is unreadable")


@router.put("/mesh-jobs/{job_id}/soft-body-regions")
def save_soft_body_regions(job_id: str, payload: SoftBodyRegionsPayload):
    path = _job_dir(job_id)
    total_vertices = sum(len(region.vertex_indices) for region in payload.regions)
    if total_vertices > 500000:
        raise HTTPException(status_code=413, detail="Soft-body region selection exceeds the 500,000 vertex limit.")
    for region in payload.regions:
        if len(set(region.vertex_indices)) != len(region.vertex_indices):
            raise HTTPException(status_code=400, detail=f"Region '{region.name}' contains duplicate vertex indices.")
    regions_path = path / "soft-body-regions.json"
    temporary_path = path / "soft-body-regions.json.tmp"
    temporary_path.write_text(payload.model_dump_json(indent=2), encoding="utf-8")
    temporary_path.replace(regions_path)
    return {"saved": True, "region_count": len(payload.regions), "vertex_count": total_vertices}
