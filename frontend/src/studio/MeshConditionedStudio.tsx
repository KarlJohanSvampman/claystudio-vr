import { useEffect, useState } from 'react'
import { GeneratedModelPreview } from './GeneratedModelPreview'\nimport { SoftBodyAuthoring } from './SoftBodyAuthoring'

const API = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:8000'
type SourceImage = { filename: string; angle: number; ring: string }
type SourceScan = { id: string; name: string; images: SourceImage[] }
type ViewKey = 'front' | 'left' | 'back' | 'right'
type MeshJob = {
  id: string
  status: string
  stage: string
  progress: number
  error?: string
  note?: string
  segmentation_prompt?: string
  has_mask?: boolean
}

const VIEW_ANGLES: Record<ViewKey, number> = { front: 0, left: 90, back: 180, right: 270 }

export function MeshConditionedStudio({ apiConfigured }: { apiConfigured: boolean | null }) {
  const [sourceMode, setSourceMode] = useState<'scan' | 'upload'>('scan')
  const [scans, setScans] = useState<SourceScan[]>([])
  const [scanId, setScanId] = useState('')
  const [viewFiles, setViewFiles] = useState<Record<ViewKey, string>>({ front: '', left: '', back: '', right: '' })
  const [file, setFile] = useState<File | null>(null)
  const [localUrl, setLocalUrl] = useState('')
  const [prompt, setPrompt] = useState('A handmade clay creature. Identify the head, body, limbs, tail and any separate sculpted accessories.')
  const [job, setJob] = useState<MeshJob | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const selectedScan = scans.find(scan => scan.id === scanId)
  const equatorImages = selectedScan?.images.filter(image => image.ring === 'equator') ?? []
  const selectedViews = (Object.keys(VIEW_ANGLES) as ViewKey[]).map(key => ({
    key,
    image: selectedScan?.images.find(image => image.filename === viewFiles[key]),
  }))

  useEffect(() => {
    let active = true
    fetch(API + '/api/ai-sculpt/scans')
      .then(response => response.ok ? response.json() : [])
      .then((items: SourceScan[]) => {
        if (!active) return
        setScans(items)
        setScanId(items[0]?.id ?? '')
      })
      .catch(() => { if (active) setError('Could not load saved scan sessions.') })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!selectedScan) return
    const candidates = equatorImages.length ? equatorImages : selectedScan.images
    const closest = (target: number) => candidates.reduce<SourceImage | undefined>((best, image) => {
      if (!best) return image
      const distance = (angle: number) => Math.min(Math.abs(angle - target), 360 - Math.abs(angle - target))
      return distance(image.angle) < distance(best.angle) ? image : best
    }, undefined)?.filename ?? ''
    setViewFiles({
      front: closest(VIEW_ANGLES.front),
      left: closest(VIEW_ANGLES.left),
      back: closest(VIEW_ANGLES.back),
      right: closest(VIEW_ANGLES.right),
    })
    setJob(null)
  }, [scanId, scans])

  useEffect(() => {
    if (!file) { setLocalUrl(''); return }
    const url = URL.createObjectURL(file)
    setLocalUrl(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  useEffect(() => {
    if (!job?.id || !['queued', 'running'].includes(job.status)) return
    let active = true
    const poll = async () => {
      try {
        const response = await fetch(API + '/api/ai-sculpt/mesh-jobs/' + job.id)
        if (!response.ok) throw new Error('Could not retrieve mesh processing status')
        const updated = await response.json() as MeshJob
        if (active) setJob(updated)
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : 'Mesh status check failed')
      }
    }
    const timer = window.setInterval(() => { void poll() }, 4000)
    return () => { active = false; window.clearInterval(timer) }
  }, [job?.id, job?.status])

  async function processMesh() {
    if (prompt.trim().length < 3) return
    setBusy(true); setError(''); setJob(null)
    try {
      let response: Response
      if (sourceMode === 'scan') {
        if (!selectedScan || !viewFiles.front || !viewFiles.left || !viewFiles.back || !viewFiles.right) {
          throw new Error('Choose a saved scan and four reference views.')
        }
        response = await fetch(API + '/api/ai-sculpt/mesh-jobs/from-scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            scan_id: scanId,
            front_image: viewFiles.front,
            left_image: viewFiles.left,
            back_image: viewFiles.back,
            right_image: viewFiles.right,
            prompt: prompt.trim(),
          }),
        })
      } else {
        if (!file) throw new Error('Choose a GLB mesh to upload.')
        const body = new FormData()
        body.append('file', file, file.name)
        body.append('prompt', prompt.trim())
        response = await fetch(API + '/api/ai-sculpt/mesh-jobs', { method: 'POST', body })
      }
      const data = await response.json()
      if (!response.ok) throw new Error(data.detail ?? 'Could not start mesh processing')
      setJob(data)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not start mesh processing')
    } finally { setBusy(false) }
  }

  const sourceModelUrl = job?.status === 'complete' ? API + '/api/ai-sculpt/mesh-jobs/' + job.id + '/source' : ''
  const segmentedUrl = job?.status === 'complete' ? API + '/api/ai-sculpt/mesh-jobs/' + job.id + '/segmented' : ''
  const canStart = sourceMode === 'scan'
    ? Boolean(selectedScan && viewFiles.front && viewFiles.left && viewFiles.back && viewFiles.right)
    : Boolean(file)

  return <div className="mesh-conditioned-workspace">
    <div className="ai-mesh-intro">
      <div><div className="panel-heading">MESH-CONDITIONED WORKFLOW · FOUNDATION</div><h3>Start with actual 3D geometry</h3><p>Build a mesh from four views of a saved clay scan, or upload an existing GLB. The mesh itself is then sent to Tripo for semantic part identification — not just reconstructed from one photograph.</p></div>
      <span className="ai-provider-badge">GLB · MAX 150 MB</span>
    </div>

    <div className="ai-card mesh-source-card">
      <div className="panel-heading">01 · CHOOSE THE GEOMETRY SOURCE</div>
      <div className="ai-source-tabs"><button className={sourceMode === 'scan' ? 'active' : ''} onClick={() => { setSourceMode('scan'); setJob(null) }}>Build from saved scan</button><button className={sourceMode === 'upload' ? 'active' : ''} onClick={() => { setSourceMode('upload'); setJob(null) }}>Upload existing GLB</button></div>

      {sourceMode === 'scan' ? <div className="scan-mesh-source">
        {scans.length ? <>
          <label className="field-label" htmlFor="mesh-scan-select">Saved scan</label>
          <select id="mesh-scan-select" value={scanId} onChange={event => setScanId(event.target.value)}>
            {scans.map(scan => <option key={scan.id} value={scan.id}>{scan.name} · {scan.images.length} photos</option>)}
          </select>
          <p className="muted">Choose four photographs around the object. Defaults are the closest equator images to 0°, 90°, 180° and 270°; adjust them if the automatic choices are not good views.</p>
          <div className="scan-view-selectors">
            {(Object.keys(VIEW_ANGLES) as ViewKey[]).map(key => <div key={key}>
              <label className="field-label" htmlFor={'mesh-view-' + key}>{key} view · target {VIEW_ANGLES[key]}°</label>
              <select id={'mesh-view-' + key} value={viewFiles[key]} onChange={event => setViewFiles(current => ({ ...current, [key]: event.target.value }))}>
                {(selectedScan?.images ?? []).map(image => <option key={image.filename} value={image.filename}>{image.ring} · {image.angle}° · {image.filename}</option>)}
              </select>
            </div>)}
          </div>
          <div className="scan-view-thumbnails">{selectedViews.map(({ key, image }) => image && <div key={key}><img src={API + '/api/ai-sculpt/scans/' + scanId + '/images/' + encodeURIComponent(image.filename)} alt={key + ' scan view'}/><small>{key.toUpperCase()} · {image.angle}°</small></div>)}</div>
        </> : <div className="ai-empty-source"><strong>No saved scan photos</strong><p>Capture and save a scan in 3D Scan first. The multi-view mesh builder uses four original photographs.</p></div>}
      </div> : <div>
        <label className="field-label" htmlFor="mesh-source-file">Choose a GLB file</label>
        <input id="mesh-source-file" className="mesh-file-input" type="file" accept=".glb,model/gltf-binary" onChange={event => {
          setFile(event.target.files?.[0] ?? null); setJob(null); setError('')
        }}/>
        <p className="muted">Use a watertight or mostly complete GLB mesh. This upload path accepts GLB only, up to 150 MB. The source file is retained unchanged.</p>
        {localUrl && <div className="mesh-preview-block"><div className="mesh-preview-title">Original mesh · local preview</div><GeneratedModelPreview url={localUrl}/></div>}
      </div>}
    </div>

    <div className="mesh-conditioned-grid">
      <div className="ai-card">
        <div className="panel-heading">02 · GUIDE THE AI PART IDENTIFICATION</div>
        <label className="field-label" htmlFor="mesh-segmentation-hint">What should the AI identify?</label>
        <textarea id="mesh-segmentation-hint" rows={4} maxLength={500} value={prompt} onChange={event => setPrompt(event.target.value)} placeholder="Describe the parts or regions you want identified..."/>
        <div className="ai-prompt-meta"><span>Segmentation guidance, not a shape-edit prompt</span><span>{prompt.length}/500</span></div>
        <button className="capture-button ai-generate-button" disabled={!canStart || busy || prompt.trim().length < 3 || apiConfigured === false} onClick={() => void processMesh()}>
          {busy ? 'Starting…' : job && ['queued', 'running'].includes(job.status) ? 'Processing…' : '✦ Build mesh & identify parts'}
        </button>
        {!apiConfigured && <p className="muted">Configure TRIPO_API_KEY in the backend environment.</p>}
      </div>

      <div className="ai-card mesh-result-card">
        <div className="panel-heading">03 · AI MESH RESULT</div>
        {job && ['queued', 'running'].includes(job.status) && <div className="ai-progress">
          <div className="ai-progress-heading"><strong>{job.stage}</strong><span>{job.progress}%</span></div>
          <div className="progress-track"><i style={{ width: job.progress + '%' }}/></div>
          <p className="muted">The workflow creates a textured GLB from the four scan views (or imports your GLB), then runs semantic mesh segmentation. This may take several minutes.</p>
        </div>}
        {job?.status === 'failed' && <div className="ai-error"><strong>Mesh processing failed</strong><p>{job.error}</p></div>}
        {job?.status === 'complete' && <>
          <div className="mesh-preview-block"><div className="mesh-preview-title">Scan-derived / uploaded source mesh</div><GeneratedModelPreview url={sourceModelUrl}/></div>
          <div className="mesh-preview-block"><div className="mesh-preview-title">AI segmented mesh</div><GeneratedModelPreview url={segmentedUrl}/></div>
          {job.segmentation_prompt && <div className="mesh-part-summary"><strong>Parts identified</strong><p>{job.segmentation_prompt}</p></div>}
          <a className="model-download" href={sourceModelUrl}>Download source GLB</a>
          <a className="model-download" href={segmentedUrl}>Download segmented GLB</a>
          {job.has_mask && <a className="model-download" href={API + '/api/ai-sculpt/mesh-jobs/' + job.id + '/mask'}>Download segmentation mask</a>}
          <p className="muted">{job.note}</p>
        </>}
        {!job && <div className="ai-result-placeholder"><span>⬡</span><strong>Your scan-derived mesh will appear here</strong><p>Choose four scan views or upload a GLB, add a part-identification hint and process the geometry.</p></div>}
        {job?.status === 'queued' && <p className="muted">Waiting for the mesh worker…</p>}
        {error && <p className="error-message">{error}</p>}
      </div>
    </div>

    {job?.status === 'complete' && <SoftBodyAuthoring jobId={job.id} modelUrl={segmentedUrl}/>}

    <div className="ai-workflow-note mesh-roadmap-note"><strong>Why this milestone matters</strong><p>ClayStudio now has a geometry-first path: four original scan photographs are used to reconstruct a textured GLB, or an existing GLB can be supplied directly. That actual mesh is then uploaded to Tripo for semantic part segmentation, and the original source is kept separately. The current public mesh API supports segmentation and missing-geometry completion, but does not expose a general natural-language operation that reshapes arbitrary existing vertices. Prompt-guided geometry changes and painted-region edits are the next layer; this establishes the scan-to-mesh and part-structure foundation they need.</p></div>
  </div>
}
