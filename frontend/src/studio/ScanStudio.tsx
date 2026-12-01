import { useEffect, useRef, useState } from 'react'
import { PointCloudPreview } from './PointCloudPreview'

const API = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:8000'
type Ring = 'equator' | 'upper'
type CaptureMode = 'camera_orbit' | 'turntable'
type TurntablePhase = 'background' | 'object'
type ObjectScale = 'face' | 'head' | 'full_body'
type LightingStatus = 'calibrating' | 'good' | 'dark' | 'uneven' | 'changing' | 'glare'
type LightingAssessment = { status: LightingStatus; brightness: number; darkFraction: number; clippedFraction: number; unevenness: number; change: number; darkestZone: string; tileLevels: number[] }
type ObjectRegion = { left: number; top: number; width: number; height: number }
type ScanManifest = { id: string; name: string; status: string; capture_mode?: CaptureMode; background_images?: Array<{ filename: string; angle: number; ring: string }>; object_type?: ObjectScale; object_height_mm?: number; images: Array<{ filename: string; angle: number; ring: string }>; reconstruction?: { status: string; stage?: string; error?: string; note?: string; completed_at?: string } }
type SavedScan = { id: string; name: string; status: string; image_count: number; created_at: string }

export function ScanStudio() {
  const [scanName, setScanName] = useState('ClayStudio scan')
  const [objectScale, setObjectScale] = useState<ObjectScale>('full_body')
  const [captureMode, setCaptureMode] = useState<CaptureMode>('camera_orbit')
  const [turntablePhase, setTurntablePhase] = useState<TurntablePhase>('background')
  const [turntableRpm, setTurntableRpm] = useState(0.25)
  const [autoCapture, setAutoCapture] = useState(false)
  const autoHasCapturedRef = useRef(false)
  const lastAutoCaptureAtRef = useRef<number | null>(null)
  const [objectHeightMm, setObjectHeightMm] = useState(170)
  const [lighting, setLighting] = useState<LightingAssessment>({ status: 'calibrating', brightness: 0, darkFraction: 0, clippedFraction: 0, unevenness: 0, change: 0, darkestZone: 'centre', tileLevels: Array(9).fill(0) })
  const [objectRegion, setObjectRegion] = useState<ObjectRegion>({ left: 18, top: 12, width: 64, height: 76 })
  const [scan, setScan] = useState<ScanManifest | null>(null)
  const [savedScans, setSavedScans] = useState<SavedScan[]>([])
  const [ring, setRing] = useState<Ring>('equator')
  const [step, setStep] = useState(0)
  const [cameraReady, setCameraReady] = useState(false)
  const [cameraDevices, setCameraDevices] = useState<MediaDeviceInfo[]>([])
  const [selectedCameraId, setSelectedCameraId] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('Create a scan session, connect a camera, then photograph the object from overlapping angles.')
  const [error, setError] = useState('')
  const [lastImage, setLastImage] = useState<string | null>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const lastImageUrlRef = useRef<string | null>(null)
  const lightingBaselineRef = useRef<number | null>(null)
  const lightingSamplesRef = useRef(0)
  const lightingAssessmentRef = useRef<LightingAssessment>({ status: 'calibrating', brightness: 0, darkFraction: 0, clippedFraction: 0, unevenness: 0, change: 0, darkestZone: 'centre', tileLevels: Array(9).fill(0) })

  const ringSteps = captureMode === 'turntable' ? 24 : ring === 'equator' ? 24 : 12
  const angle = Math.round(step * (360 / ringSteps))
  const ringCount = scan?.images.filter(image => image.ring === ring).length ?? 0
  const totalCount = scan?.images.length ?? 0
  const equatorCount = scan?.images.filter(image => image.ring === 'equator').length ?? 0
  const upperCount = scan?.images.filter(image => image.ring === 'upper').length ?? 0
  const backgroundCount = scan?.background_images?.filter(image => image.ring === 'equator').length ?? 0
  const turntableObjectCount = scan?.images.filter(image => image.ring === 'equator').length ?? 0

  useEffect(() => {
    fetch(API + '/api/scans').then(response => response.ok ? response.json() : []).then(setSavedScans).catch(() => setSavedScans([]))
  }, [])

  useEffect(() => {
    if (!scan?.id || scan.reconstruction?.status !== 'running' && scan.reconstruction?.status !== 'queued') return
    const timer = window.setInterval(() => {
      fetch(API + '/api/scans/' + scan.id).then(response => response.ok ? response.json() : null).then((updated: ScanManifest | null) => {
        if (updated) setScan(updated)
      }).catch(() => undefined)
    }, 4000)
    return () => window.clearInterval(timer)
  }, [scan?.id, scan?.reconstruction?.status])

  useEffect(() => {
    if (videoRef.current && streamRef.current) videoRef.current.srcObject = streamRef.current
  }, [cameraReady])

  useEffect(() => () => {
    streamRef.current?.getTracks().forEach(track => track.stop())
    if (lastImageUrlRef.current) URL.revokeObjectURL(lastImageUrlRef.current)
  }, [])

  async function startScan() {
    setBusy(true); setError('')
    try {
      const response = await fetch(`${API}/api/scans`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: scanName.trim() || 'Untitled scan', capture_mode: captureMode, object_type: objectScale, object_height_mm: objectHeightMm }),
      })
      if (!response.ok) throw new Error((await response.json()).detail ?? 'Could not create scan session')
      const created = await response.json() as ScanManifest
      setScan(created)
      lightingBaselineRef.current = null; lightingSamplesRef.current = 0
      setLighting({ status: 'calibrating', brightness: 0, darkFraction: 0, clippedFraction: 0, unevenness: 0, change: 0, darkestZone: 'centre', tileLevels: Array(9).fill(0) })
      setSavedScans(current => [{ id: created.id, name: created.name, status: created.status, image_count: 0, created_at: new Date().toISOString() }, ...current])
      setRing('equator'); setStep(0); setTurntablePhase('background'); setAutoCapture(false); autoHasCapturedRef.current = false; lastAutoCaptureAtRef.current = null
      setMessage(captureMode === 'turntable' ? 'Scan session created. Connect your fixed camera and begin the empty-platform reference pass.' : 'Scan session created. Connect your camera and follow the angle guide.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create scan')
    } finally { setBusy(false) }
  }

  async function resumeScan(id: string) {
    setBusy(true); setError('')
    try {
      const response = await fetch(API + '/api/scans/' + id)
      if (!response.ok) throw new Error('Could not open saved scan')
      const loaded = await response.json() as ScanManifest
      setScan(loaded)
      setAutoCapture(false); autoHasCapturedRef.current = false
      const loadedMode = loaded.capture_mode ?? 'camera_orbit'
      setCaptureMode(loadedMode)
      setTurntablePhase(loadedMode === 'turntable' && (loaded.background_images?.filter(image => image.ring === 'equator').length ?? 0) >= 24 ? 'object' : 'background')
      lightingBaselineRef.current = null; lightingSamplesRef.current = 0
      setLighting({ status: 'calibrating', brightness: 0, darkFraction: 0, clippedFraction: 0, unevenness: 0, change: 0, darkestZone: 'centre', tileLevels: Array(9).fill(0) })
      setObjectScale(loaded.object_type ?? 'full_body')
      setObjectHeightMm(loaded.object_height_mm ?? 170)
      const equator = loaded.images.filter(image => image.ring === 'equator').length
      const upper = loaded.images.filter(image => image.ring === 'upper').length
      const backgrounds = loaded.background_images?.filter(image => image.ring === 'equator').length ?? 0
      const nextRing: Ring = loadedMode === 'turntable' ? 'equator' : equator < 24 ? 'equator' : 'upper'
      setRing(nextRing)
      setStep(loadedMode === 'turntable' ? (loaded.background_images?.length ?? 0) < 24 ? backgrounds % 24 : equator % 24 : nextRing === 'equator' ? equator % 24 : upper % 12)
      setMessage(loadedMode === 'turntable' ? 'Turntable scan reopened. Keep the camera fixed; capture any missing empty-platform references before the object pass.' : 'Saved scan reopened. Continue capturing or export the photo set.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not reopen scan')
    } finally { setBusy(false) }
  }

  async function refreshCameraDevices() {
    if (!navigator.mediaDevices?.enumerateDevices) return
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter(device => device.kind === 'videoinput')
    setCameraDevices(devices)
    return devices
  }

  async function connectCamera(deviceId = selectedCameraId) {
    setError('')
    if (!navigator.mediaDevices?.getUserMedia) {
      setError('Camera access requires localhost or HTTPS in a supported browser.')
      return
    }
    try {
      const video: MediaTrackConstraints = { width: { ideal: 1920 }, height: { ideal: 1080 } }
      if (deviceId) video.deviceId = { exact: deviceId }
      const stream = await navigator.mediaDevices.getUserMedia({ video, audio: false })
      streamRef.current?.getTracks().forEach(track => track.stop())
      streamRef.current = stream
      if (videoRef.current) videoRef.current.srcObject = stream
      const activeId = stream.getVideoTracks()[0]?.getSettings().deviceId ?? deviceId
      if (activeId) setSelectedCameraId(activeId)
      setCameraReady(true)
      await refreshCameraDevices()
      lightingBaselineRef.current = null; lightingSamplesRef.current = 0
      setLighting({ status: 'calibrating', brightness: 0, darkFraction: 0, clippedFraction: 0, unevenness: 0, change: 0, darkestZone: 'centre', tileLevels: Array(9).fill(0) })
      setMessage('Camera ready. Lighting monitor is calibrating; keep the object and overhead light fixed while you capture.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not access camera')
    }
  }

  async function selectCamera(deviceId: string) {
    setSelectedCameraId(deviceId)
    if (cameraReady) await connectCamera(deviceId)
  }

  function disconnectCamera() {
    streamRef.current?.getTracks().forEach(track => track.stop())
    streamRef.current = null
    if (videoRef.current) videoRef.current.srcObject = null
    setCameraReady(false)
    lightingBaselineRef.current = null; lightingSamplesRef.current = 0
    setLighting({ status: 'calibrating', brightness: 0, darkFraction: 0, clippedFraction: 0, unevenness: 0, change: 0, darkestZone: 'centre' })
  }

  useEffect(() => {
    void refreshCameraDevices()
    const handleDeviceChange = () => { void refreshCameraDevices() }
    navigator.mediaDevices?.addEventListener?.('devicechange', handleDeviceChange)
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', handleDeviceChange)
  }, [])


  // Image-based lighting heuristic. It reports likely underexposure, uneven shadows,
  // clipped highlights and frame-to-frame changes; it cannot measure lux or infer
  // the physical direction of a light source.
  useEffect(() => {
    if (!cameraReady) return
    const video = videoRef.current
    if (!video) return
    const canvas = document.createElement('canvas')
    canvas.width = 96; canvas.height = 72
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) return
    const timer = window.setInterval(() => {
      if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth) return
      const cropLeft = video.videoWidth * objectRegion.left / 100
      const cropTop = video.videoHeight * objectRegion.top / 100
      const cropWidth = video.videoWidth * objectRegion.width / 100
      const cropHeight = video.videoHeight * objectRegion.height / 100
      context.drawImage(video, cropLeft, cropTop, cropWidth, cropHeight, 0, 0, canvas.width, canvas.height)
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
      const tileSums = Array(9).fill(0)
      const tileCounts = Array(9).fill(0)
      let total = 0, dark = 0, clipped = 0, count = 0
      for (let y = 0; y < 72; y++) for (let x = 0; x < 96; x++) {
        const offset = (y * 96 + x) * 4
        const luma = 0.2126 * pixels[offset] + 0.7152 * pixels[offset + 1] + 0.0722 * pixels[offset + 2]
        const tile = Math.min(2, Math.floor(y / 24)) * 3 + Math.min(2, Math.floor(x / 32))
        total += luma; tileSums[tile] += luma; tileCounts[tile]++; count++
        if (luma < 35) dark++
        if (luma > 248) clipped++
      }
      const brightness = total / count
      const tileMeans = tileSums.map((sum, index) => sum / Math.max(1, tileCounts[index]))
      const unevenness = Math.max(...tileMeans) - Math.min(...tileMeans)
      const darkestZone = ['upper-left', 'upper-centre', 'upper-right', 'middle-left', 'centre', 'middle-right', 'lower-left', 'lower-centre', 'lower-right'][tileMeans.indexOf(Math.min(...tileMeans))]
      if (lightingBaselineRef.current === null) lightingBaselineRef.current = brightness
      const change = Math.abs(brightness - lightingBaselineRef.current)
      lightingSamplesRef.current += 1
      const darkFraction = dark / count
      const clippedFraction = clipped / count
      let status: LightingStatus = 'good'
      if (lightingSamplesRef.current < 4) status = 'calibrating'
      else if (brightness < 48 || darkFraction > 0.3) status = 'dark'
      else if (clippedFraction > 0.12) status = 'glare'
      else if (change > 18 || change > lightingBaselineRef.current * 0.22) status = 'changing'
      else if (unevenness > 62) status = 'uneven'
      const assessment = { status, brightness: Math.round(brightness), darkFraction, clippedFraction, unevenness: Math.round(unevenness), change: Math.round(change), darkestZone, tileLevels: tileMeans.map(value => Math.round(value)) }
      lightingAssessmentRef.current = assessment
      setLighting(assessment)
    }, 650)
    return () => window.clearInterval(timer)
  }, [cameraReady, objectRegion])

  function recalibrateLighting() {
    lightingBaselineRef.current = null
    lightingSamplesRef.current = 0
    const reset: LightingAssessment = { status: 'calibrating', brightness: 0, darkFraction: 0, clippedFraction: 0, unevenness: 0, change: 0, darkestZone: 'centre', tileLevels: Array(9).fill(0) }
    lightingAssessmentRef.current = reset
    setLighting(reset)
  }

  async function captureView() {
    const video = videoRef.current
    if (!scan || !video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth) return
    setBusy(true); setError('')
    try {
      const canvas = document.createElement('canvas')
      canvas.width = video.videoWidth; canvas.height = video.videoHeight
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Could not prepare camera frame')
      context.drawImage(video, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.94))
      if (!blob) throw new Error('Could not encode camera image')
      const form = new FormData()
      form.append('file', blob, `view_${ring}_${String(angle).padStart(3, '0')}.jpg`)
      form.append('angle', String(angle))
      form.append('ring', ring)
      if (captureMode === 'turntable' && turntablePhase === 'background') {
        const response = await fetch(`${API}/api/scans/${scan.id}/background-images`, { method: 'POST', body: form })
        if (!response.ok) {
          const body = await response.json().catch(() => ({}))
          throw new Error(body.detail ?? 'Could not save empty-platform reference')
        }
        const result = await response.json()
        setScan(current => current ? { ...current, background_images: [...(current.background_images ?? []).filter(item => !(item.angle === angle && item.ring === ring)), result.background] } : current)
        const nextStep = step + 1
        setStep(nextStep % ringSteps)
        setMessage(`Saved empty-platform reference at ${angle}°. Automatic capture progress: ${Math.min(nextStep, 24)} / 24.`)
        if (nextStep >= 24) { setAutoCapture(false); setMessage('Empty-platform reference pass complete. Place the sculpture on the platform without moving the camera, then switch to the object pass.') }
        return
      }
      const track = streamRef.current?.getVideoTracks()[0]
      const rawSettings = track?.getSettings() ?? {}
      const cameraSettings: Record<string, unknown> = {}
      for (const key of ['width', 'height', 'frameRate', 'facingMode', 'zoom', 'focusMode', 'focusDistance', 'exposureMode', 'exposureCompensation', 'whiteBalanceMode', 'colorTemperature'] as const) {
        const value = (rawSettings as Record<string, unknown>)[key]
        if (value !== undefined) cameraSettings[key] = value
      }
      form.append('capture_metadata', JSON.stringify({
        object_type: scan.object_type ?? objectScale,
        object_height_mm: scan.object_height_mm ?? objectHeightMm,
        camera_settings: cameraSettings,
        lighting: lightingAssessmentRef.current,
        capture_mode: captureMode,
        turntable_phase: turntablePhase,
      }))
      const response = await fetch(`${API}/api/scans/${scan.id}/images`, { method: 'POST', body: form })
      if (!response.ok) {
        const body = await response.json().catch(() => ({}))
        throw new Error(body.detail ?? 'Could not upload scan image')
      }
      const result = await response.json()
      setScan(current => current ? { ...current, images: [...current.images, result.image] } : current)
      setSavedScans(current => current.map(item => item.id === scan.id ? { ...item, image_count: result.image_count } : item))
      if (lastImageUrlRef.current) URL.revokeObjectURL(lastImageUrlRef.current)
      const previewUrl = URL.createObjectURL(blob)
      lastImageUrlRef.current = previewUrl
      setLastImage(previewUrl)
      const nextStep = (step + 1) % ringSteps
      setStep(nextStep)
      setMessage(result.quality_warning || (lightingAssessmentRef.current.status !== 'good' ? 'Photo saved, but lighting needs attention: ' + lightingAssessmentRef.current.status + '. ' : '') + (captureMode === 'turntable' ? `Saved turntable view at ${angle}°. Foreground mask: ${Math.round((result.image.foreground_fraction ?? 0) * 100)}%.` : `Saved view at ${angle}°. Move the camera approximately ${Math.round(360 / ringSteps)}° around the stationary object for the next overlapping view.`))
      if (captureMode === 'turntable' && turntablePhase === 'object' && turntableObjectCount + 1 >= 24) setAutoCapture(false)
    } catch (cause) {
      setAutoCapture(false)
      setError(cause instanceof Error ? cause.message : 'Capture failed')
    } finally { setBusy(false) }
  }

  useEffect(() => {
    if (!autoCapture || captureMode !== 'turntable' || !cameraReady || !scan || scan.status !== 'capturing') return
    const capturedCount = turntablePhase === 'background' ? backgroundCount : turntableObjectCount
    if (capturedCount >= 24) { setAutoCapture(false); return }
    if (busy) return
    const intervalMs = 60000 / (turntableRpm * 24)
    const elapsed = lastAutoCaptureAtRef.current === null ? intervalMs : Date.now() - lastAutoCaptureAtRef.current
    const delay = autoHasCapturedRef.current ? Math.max(0, intervalMs - elapsed) : 0
    const timer = window.setTimeout(() => { autoHasCapturedRef.current = true; lastAutoCaptureAtRef.current = Date.now(); void captureView() }, delay)
    return () => window.clearTimeout(timer)
  }, [autoCapture, captureMode, cameraReady, scan?.id, scan?.status, turntablePhase, backgroundCount, turntableObjectCount, busy, step, turntableRpm])

  async function completeScan() {
    if (!scan) return
    setBusy(true); setError('')
    try {
      const response = await fetch(`${API}/api/scans/${scan.id}/complete`, { method: 'POST' })
      if (!response.ok) {
        const body = await response.json().catch(() => ({}))
        throw new Error(body.detail ?? 'Could not complete scan')
      }
      const completed = await response.json() as ScanManifest
      setScan(completed)
      setSavedScans(current => current.map(item => item.id === completed.id ? { ...item, status: completed.status, image_count: completed.images.length } : item))
      setMessage('Photo set complete and saved on the ClayStudio host. Export it for photogrammetry reconstruction.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not complete scan')
    } finally { setBusy(false) }
  }

  async function startReconstruction() {
    if (!scan) return
    setBusy(true); setError('')
    try {
      const response = await fetch(API + '/api/scans/' + scan.id + '/reconstruct', { method: 'POST' })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body.detail ?? 'Could not start reconstruction')
      setScan(body as ScanManifest)
      setMessage('Reconstruction queued. COLMAP is extracting features, matching views and solving camera positions. This can take several minutes.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not start reconstruction')
    } finally { setBusy(false) }
  }

  async function exportScan() {
    if (!scan) return
    setBusy(true); setError('')
    try {
      const response = await fetch(`${API}/api/scans/${scan.id}/export`)
      if (!response.ok) throw new Error('Could not export scan')
      const blob = await response.blob()
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url; anchor.download = `${scan.name.replace(/[^a-z0-9._-]+/gi, '_')}_photogrammetry.zip`
      anchor.click()
      URL.revokeObjectURL(url)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Export failed')
    } finally { setBusy(false) }
  }

  return <section className="scan-studio">
    <div className="scan-header">
      <div><div className="panel-heading">3D WORKSHOP / PHOTOGRAMMETRY</div><h2>Object scanning</h2><p className="muted">Capture a set of overlapping photographs to reconstruct a 3D object.</p></div>
      <span className="stage-badge">DESKTOP SCAN MODE</span>
    </div>
    <div className="scan-notice"><strong>Photogrammetry capture</strong><span>{captureMode === 'turntable' ? 'Keep the camera locked, set a constant turntable speed, align the front mark, then start automatic 15° interval capture. Background-reference masks suppress the fixed scene so COLMAP can focus on the rotating sculpture.' : 'Capture overlapping photographs, then run CPU-based COLMAP reconstruction to estimate camera poses and create a sparse colored point cloud.'} Dense surface and textured mesh generation will follow in a later GPU-enabled milestone.</span></div>
    {!scan ? <div className="scan-start-card">
      <div className="scan-start-icon">⬡</div>
      <h3>Start a new scan</h3>
      <p>{captureMode === 'turntable' ? 'Mount the camera securely and centre the rotating platform in frame. ClayStudio will capture an empty-platform reference pass first, then compare the object photos against those references to mask the static background.' : 'Place a textured object on a steady surface. Keep the object still and move the camera around it between photographs.'}</p>
      <label className="field-label" htmlFor="scan-name">Scan name</label>
      <input id="scan-name" value={scanName} onChange={event => setScanName(event.target.value)} maxLength={120}/>
      <label className="field-label" htmlFor="scan-capture-mode">Capture method</label>
      <select id="scan-capture-mode" value={captureMode} onChange={event => setCaptureMode(event.target.value as CaptureMode)}>
        <option value="camera_orbit">Move camera around stationary sculpture</option>
        <option value="turntable">Fixed camera · rotating platform</option>
      </select>
      <small className="muted">{captureMode === 'turntable' ? 'Two passes: empty platform, then sculpture. Set the motor speed manually; ClayStudio captures the front-facing first view immediately, then every 15° interval, and stops after 24 photos per pass.' : 'Keep the sculpture still and move the camera around it.'}</small>
      <label className="field-label" htmlFor="scan-object-scale">Sculpture scale</label>
      <select id="scan-object-scale" value={objectScale} onChange={event => { const value = event.target.value as ObjectScale; setObjectScale(value); setObjectHeightMm(value === 'face' ? 80 : value === 'head' ? 90 : 170) }}>
        <option value="face">Face close-up · about 8 cm</option>
        <option value="head">Head / bust · about 9 cm</option>
        <option value="full_body">Full action-figure body · about 17 cm</option>
      </select>
      <label className="field-label" htmlFor="scan-object-height">Actual object height (mm)</label>
      <input id="scan-object-height" type="number" min="40" max="250" step="1" value={objectHeightMm} onChange={event => setObjectHeightMm(Math.max(40, Math.min(250, Number(event.target.value) || 40)))}/>
      <small className="muted">ClayStudio is calibrated around apple-sized parts and 15–20 cm full figures, not life-sized subjects.</small>
      <button className="capture-button" onClick={startScan} disabled={busy}>Create scan session</button>
      {savedScans.length > 0 && <div className="saved-scans"><div className="panel-heading">SAVED SCAN SESSIONS</div>{savedScans.map(item => <button key={item.id} className="saved-scan-row" onClick={() => resumeScan(item.id)} disabled={busy}><span><strong>{item.name}</strong><small>{item.image_count} photos · {item.status.replace("_", " ")}</small></span><em>OPEN →</em></button>)}</div>}
    </div> : <>
      <div className="scan-workspace">
        <div className="scan-camera-column">
          <div className="scan-camera-preview">
            <video ref={videoRef} autoPlay muted playsInline/>
            {!cameraReady && <div className="camera-placeholder"><span>◎</span><strong>Camera not connected</strong><small>Connect a camera to capture scan views.</small></div>}
            {cameraReady && <div className={`lighting-indicator lighting-${lighting.status}`} role="status" aria-live="polite">
              <span className="lighting-indicator-dot"/>
              <strong>{lighting.status === 'good' ? 'LIGHTING STABLE' : lighting.status === 'calibrating' ? 'CHECKING LIGHT' : lighting.status === 'dark' ? 'DARK / SHADOW RISK' : lighting.status === 'glare' ? 'HIGHLIGHT GLARE' : lighting.status === 'changing' ? 'LIGHTING CHANGED' : 'UNEVEN LIGHT'}</strong>
              <small>Image level {lighting.brightness}/255 · dark area {Math.round(lighting.darkFraction * 100)}% · darkest: {lighting.darkestZone}</small>
            </div>}
            {cameraReady && <div className="object-region-overlay" style={{ left: `${objectRegion.left}%`, top: `${objectRegion.top}%`, width: `${objectRegion.width}%`, height: `${objectRegion.height}%` }} aria-hidden="true">
              <div className="object-region-grid">{lighting.tileLevels.map((level, index) => <span key={index} className={level < 48 ? 'region-tile region-dark' : level > 225 ? 'region-tile region-bright' : 'region-tile'} title={`Zone brightness ${level}/255`}/>)}</div>
              <b>OBJECT ANALYSIS REGION</b>
            </div>}
            <div className="scan-angle-marker"><span>{ring === 'equator' ? 'EQUATOR' : 'UPPER RING'}</span><strong>{String(angle).padStart(3, '0')}°</strong><small>VIEW {step + 1} / {ringSteps}</small></div>
          </div>
          <div className="camera-device-picker">
            <label className="field-label" htmlFor="scan-camera-device">Camera input</label>
            <select id="scan-camera-device" value={selectedCameraId} onChange={event => void selectCamera(event.target.value)}>
              <option value="">Default camera</option>
              {cameraDevices.map((device, index) => <option key={device.deviceId || index} value={device.deviceId}>{device.label || `Camera ${index + 1}`}</option>)}
            </select>
            <small className="muted">USB webcams, DSLR capture devices and other cameras appear here when exposed by your browser.</small>
          </div>
          <div className="object-region-controls">
            <strong>Object analysis region</strong>
            <p>Adjust this box so it contains the sculpture and excludes as much background as possible. The 3×3 overlay highlights dark or clipped zones inside it.</p>
            <label>Horizontal position <input type="range" min="0" max={100 - objectRegion.width} value={objectRegion.left} onChange={event => setObjectRegion(current => ({ ...current, left: Number(event.target.value) }))}/></label>
            <label>Vertical position <input type="range" min="0" max={100 - objectRegion.height} value={objectRegion.top} onChange={event => setObjectRegion(current => ({ ...current, top: Number(event.target.value) }))}/></label>
            <label>Region width <input type="range" min="25" max="100" value={objectRegion.width} onChange={event => setObjectRegion(current => ({ ...current, width: Number(event.target.value), left: Math.min(current.left, 100 - Number(event.target.value)) }))}/></label>
            <label>Region height <input type="range" min="25" max="100" value={objectRegion.height} onChange={event => setObjectRegion(current => ({ ...current, height: Number(event.target.value), top: Math.min(current.top, 100 - Number(event.target.value)) }))}/></label>
            <button type="button" className="lighting-recalibrate" onClick={recalibrateLighting}>Calibrate for this object region</button>
          </div>
          <div className="lighting-readout">
            <strong>Lighting check</strong>
            <span>{lighting.status === 'good' ? 'Stable exposure and no strong dark-region warning.' : lighting.status === 'calibrating' ? 'Hold the camera steady while exposure is sampled.' : lighting.status === 'dark' ? 'Possible under-lit or shadowed areas. Add diffuse overhead light and a soft front fill.' : lighting.status === 'glare' ? 'Bright clipped regions detected. Diffuse or reduce the light.' : lighting.status === 'changing' ? 'Brightness is drifting between frames. Lock exposure/white balance if your camera supports it.' : 'Uneven brightness detected. Check for side shadows and illuminate from above.'}</span>
            <small>Approximate image analysis, not a light meter. Keep the main diffuse light directly above the figure; use gentle front fill to reveal the face and underside. Darkest sampled area: {lighting.darkestZone}. This analyzes your selected rectangular region, not a true object mask; dark paint, texture or background included in the box can cause false warnings.</small><button type="button" className="lighting-recalibrate" onClick={recalibrateLighting}>Recalibrate lighting baseline</button>
          </div>
          <div className="camera-actions">
            {cameraReady
              ? <button className="secondary-button" onClick={disconnectCamera}>Disconnect camera</button>
              : <button className="secondary-button" onClick={() => void connectCamera()}>Connect camera</button>}
            <button className="capture-button" onClick={captureView} disabled={!cameraReady || busy || autoCapture || scan.status !== 'capturing' || (captureMode === 'turntable' && turntablePhase === 'object' && turntableObjectCount >= 24) || (captureMode === 'turntable' && turntablePhase === 'background' && backgroundCount >= 24)}>● {captureMode === 'turntable' && turntablePhase === 'background' ? 'Capture empty platform' : 'Capture scan view'}</button>
          </div>
          {lastImage && <div className="last-capture"><img src={lastImage} alt="Last captured scan view"/><span>Last uploaded view</span></div>}
        </div>
        <div className="scan-guide">
          <div className="panel-heading">CAPTURE PLAN</div>
          {captureMode === 'turntable' && <div className="turntable-phase-card">
            <div className="panel-heading">TURNTABLE CAPTURE</div>
            <div className="turntable-phase-tabs">
              <span className={turntablePhase === 'background' ? 'active' : ''}>1 · Empty platform</span>
              <span className={turntablePhase === 'object' ? 'active' : ''}>2 · Sculpture</span>
            </div>
            <p>{turntablePhase === 'background' ? 'Photograph the empty platform at all 24 positions. Keep the camera, tripod, lighting and exposure fixed. Rotate only the platform.' : 'Place the sculpture on the platform. Repeat the same 24 positions and let it settle before each photo. The matching empty-platform frames are used to create foreground masks.'}</p>
            <div className="turntable-auto-controls">
              <label htmlFor="turntable-rpm">Turntable speed <strong>{turntableRpm.toFixed(2)} RPM</strong></label>
              <input id="turntable-rpm" type="range" min="0.10" max="2.00" step="0.05" value={turntableRpm} onChange={event => setTurntableRpm(Number(event.target.value))} disabled={autoCapture}/>
              <small>24 photos per revolution · capture interval {(60 / (turntableRpm * 24)).toFixed(2)} seconds. The motor is not controlled by the app; use a slow, steady speed so each upload finishes before the next interval.</small>
              <div className="turntable-auto-actions">
                {!autoCapture ? <button className="capture-button" onClick={() => { setAutoCapture(true); setMessage('Automatic capture armed. Run the platform at the selected speed, with its front mark aligned. The first photo is taken immediately.') }} disabled={!cameraReady || busy || (turntablePhase === 'background' ? backgroundCount >= 24 : turntableObjectCount >= 24)}>▶ {turntablePhase === 'background' ? 'Start auto background capture' : 'Start auto object capture'}</button> : <button className="secondary-button" onClick={() => { setAutoCapture(false); autoHasCapturedRef.current = false; lastAutoCaptureAtRef.current = null; setMessage('Auto capture paused. Stop the motor and realign its front mark before starting again; the next start takes a fresh front-facing frame.') }}>Ⅱ Pause auto capture</button>}
                {autoCapture && <button className="secondary-button" onClick={() => { setAutoCapture(false); autoHasCapturedRef.current = false; lastAutoCaptureAtRef.current = null }}>■ Stop & reset auto capture</button>}
              </div>
              <small className="turntable-auto-state">{autoCapture ? 'AUTO CAPTURE RUNNING · stops automatically after 24 views' : 'Align the front mark before starting. Manual capture is still available.'}</small>
            </div>
            <div className="scan-progress"><div><span>{turntablePhase === 'background' ? 'Background references' : 'Object views'}</span><strong>{turntablePhase === 'background' ? backgroundCount : turntableObjectCount} / 24</strong></div><div className="progress-track"><i style={{ width: `${Math.min(100, (turntablePhase === 'background' ? backgroundCount : turntableObjectCount) / 24 * 100)}%` }}/></div></div>
            {turntablePhase === 'background' && backgroundCount >= 24 && <button className="capture-button" onClick={() => { setAutoCapture(false); autoHasCapturedRef.current = false; setTurntablePhase('object'); setStep(0); setMessage('Background pass complete. Place the sculpture on the platform, then capture the same 24 angles. Do not move the camera or lighting.') }}>Background pass complete · start object pass →</button>}
            {turntablePhase === 'object' && <button className="secondary-button" onClick={() => { setAutoCapture(false); autoHasCapturedRef.current = false; setTurntablePhase('background'); setStep(0); setMessage('Re-entering the background pass. Remove the sculpture and capture the empty platform at the required angles.') }}>Redo background pass</button>}
          </div>}

          {captureMode === 'camera_orbit' && <><div className="scan-progress"><div><span>Equator ring</span><strong>{equatorCount} / 24</strong></div><div className="progress-track"><i style={{ width: `${Math.min(100, equatorCount / 24 * 100)}%` }}/></div></div>
          <div className="scan-progress"><div><span>Upper ring</span><strong>{upperCount} / 12</strong></div><div className="progress-track"><i style={{ width: `${Math.min(100, upperCount / 12 * 100)}%` }}/></div></div></>}
          {captureMode === 'camera_orbit' && <div className="ring-selector">
            <button className={ring === 'equator' ? 'ring-choice active' : 'ring-choice'} onClick={() => { setRing('equator'); setStep(equatorCount % 24) }}>Equator · 15° steps</button>
            <button className={ring === 'upper' ? 'ring-choice active' : 'ring-choice'} onClick={() => { setRing('upper'); setStep(upperCount % 12) }}>Upper · 30° steps</button>
          </div>}
          <div className="angle-wheel" aria-label={`Capture position ${angle} degrees`}>
            {Array.from({ length: ringSteps }, (_, index) => <span key={index} className={index < ringCount ? 'angle-dot done' : index === step ? 'angle-dot current' : 'angle-dot'} style={{ transform: `rotate(${index * 360 / ringSteps}deg) translateY(-75px)` }}/>)}
            <div className="angle-wheel-center"><strong>{captureMode === 'turntable' && turntablePhase === 'background' ? backgroundCount : totalCount}</strong><small>{captureMode === 'turntable' && turntablePhase === 'background' ? 'REFERENCES' : 'PHOTOS'}</small></div>
          </div>
          <p className="muted scan-instruction">{message}</p>
          <div className="scan-tips"><strong>For a good reconstruction</strong><ul><li>Use a large diffuse key light directly above the figure, with gentle front fill; avoid hard side shadows.</li><li>Keep exposure, white balance and lights fixed for the entire photo set. Watch the live lighting indicator.</li><li>Choose a matte object with visible surface texture.</li><li>{captureMode === 'turntable' ? 'Lock the camera and rotate only the platform. Repeat the exact same 24 platform positions for both passes; keep tripod, framing, zoom, focus and lighting unchanged.' : 'Keep the object stationary; move the camera around it and avoid changing zoom.'}</li><li>Keep the figure filling most of the frame without cropping it; move closer for apple-sized face/head details and use a macro-capable lens if needed.</li><li>Overlap adjacent views by roughly 60–80%.</li><li>Use a plain, non-reflective background.</li></ul></div>
          <div className="scan-footer-actions">
            <button className="secondary-button" onClick={completeScan} disabled={busy || totalCount < (captureMode === 'turntable' ? 24 : 8) || (captureMode === 'turntable' && (backgroundCount < 24 || turntableObjectCount < 24)) || scan.status !== 'capturing'}>Finish photo set</button>
            <button className="capture-button" onClick={exportScan} disabled={busy || totalCount === 0}>Export photos (.zip)</button>
          </div>
          <div className="reconstruction-actions">
            <div className="panel-heading">3D RECONSTRUCTION</div>
            <p className="muted">{scan.reconstruction?.stage ?? 'Capture at least 12 views (24 for turntable mode), then run COLMAP to estimate camera positions and generate a sparse 3D point cloud.'}</p>
            {scan.reconstruction?.status === 'failed' && <><p className="error-message">{scan.reconstruction.error}</p><a className="model-download" href={API + '/api/scans/' + scan.id + '/reconstruction-log'} target="_blank" rel="noreferrer">Open reconstruction log</a></>}
            <button className="capture-button" onClick={startReconstruction} disabled={busy || totalCount < 12 || scan.reconstruction?.status === 'running' || scan.reconstruction?.status === 'queued'}>
              {scan.reconstruction?.status === 'running' || scan.reconstruction?.status === 'queued' ? 'Reconstruction running…' : scan.reconstruction?.status === 'complete' ? 'Rebuild 3D point cloud' : 'Build 3D point cloud'}
            </button>
            {scan.reconstruction?.status === 'complete' && <>
              <p className="muted">{scan.reconstruction.note}</p>
              <a className="model-download" href={API + '/api/scans/' + scan.id + '/point-cloud'} download>Download point cloud (.ply)</a>
              <PointCloudPreview key={scan.id + (scan.reconstruction.completed_at ?? '')} url={API + '/api/scans/' + scan.id + '/point-cloud?v=' + encodeURIComponent(scan.reconstruction.completed_at ?? '')} />
            </>}
          </div>
        </div>
      </div>
      <div className="scan-session-footer"><span>SESSION {scan.id.slice(0, 8).toUpperCase()} · {scan.status.toUpperCase()}</span><span>{totalCount} object images{captureMode === 'turntable' ? ` · ${backgroundCount} background references` : ''} · saved to backend storage</span></div>
    </>}
    {error && <p className="error-message" role="alert">{error}</p>}
  </section>
}
