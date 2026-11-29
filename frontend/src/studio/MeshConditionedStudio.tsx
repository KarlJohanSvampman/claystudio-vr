import { useEffect, useState } from 'react'
import { GeneratedModelPreview } from './GeneratedModelPreview'

const API = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:8000'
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

export function MeshConditionedStudio({ apiConfigured }: { apiConfigured: boolean | null }) {
  const [file, setFile] = useState<File | null>(null)
  const [localUrl, setLocalUrl] = useState('')
  const [prompt, setPrompt] = useState('A handmade clay creature. Identify the head, body, limbs, tail and any separate sculpted accessories.')
  const [job, setJob] = useState<MeshJob | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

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
    if (!file || prompt.trim().length < 3) return
    setBusy(true); setError(''); setJob(null)
    try {
      const body = new FormData()
      body.append('file', file, file.name)
      body.append('prompt', prompt.trim())
      const response = await fetch(API + '/api/ai-sculpt/mesh-jobs', { method: 'POST', body })
      const data = await response.json()
      if (!response.ok) throw new Error(data.detail ?? 'Could not start mesh processing')
      setJob(data)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not start mesh processing')
    } finally { setBusy(false) }
  }

  const segmentedUrl = job?.status === 'complete' ? API + '/api/ai-sculpt/mesh-jobs/' + job.id + '/segmented' : ''

  return <div className="mesh-conditioned-workspace">
    <div className="ai-mesh-intro">
      <div><div className="panel-heading">MESH-CONDITIONED WORKFLOW · FOUNDATION</div><h3>Start with actual 3D geometry</h3><p>Upload a GLB made from your scan or another 3D tool. The mesh itself is sent to Tripo for semantic part identification — this is not a single-photo reconstruction.</p></div>
      <span className="ai-provider-badge">GLB · MAX 150 MB</span>
    </div>

    <div className="mesh-conditioned-grid">
      <div className="ai-card">
        <div className="panel-heading">01 · SOURCE MESH</div>
        <label className="field-label" htmlFor="mesh-source-file">Choose a GLB file</label>
        <input id="mesh-source-file" className="mesh-file-input" type="file" accept=".glb,model/gltf-binary" onChange={event => {
          setFile(event.target.files?.[0] ?? null); setJob(null); setError('')
        }}/>
        <p className="muted">Use a watertight or mostly complete GLB mesh. This first mesh-aware step accepts GLB only, up to 150 MB. The source file is retained unchanged.</p>
        {localUrl && <div className="mesh-preview-block"><div className="mesh-preview-title">Original mesh · local preview</div><GeneratedModelPreview url={localUrl}/></div>}
        <label className="field-label" htmlFor="mesh-segmentation-hint">What should the AI identify?</label>
        <textarea id="mesh-segmentation-hint" rows={4} maxLength={500} value={prompt} onChange={event => setPrompt(event.target.value)} placeholder="Describe the parts or regions you want identified..."/>
        <div className="ai-prompt-meta"><span>Segmentation guidance, not a shape-edit prompt</span><span>{prompt.length}/500</span></div>
        <button className="capture-button ai-generate-button" disabled={!file || busy || prompt.trim().length < 3 || apiConfigured === false} onClick={() => void processMesh()}>
          {busy ? 'Starting…' : job && ['queued', 'running'].includes(job.status) ? 'Processing…' : '✦ Identify parts in this mesh'}
        </button>
        {!apiConfigured && <p className="muted">Configure TRIPO_API_KEY in the backend environment.</p>}
      </div>

      <div className="ai-card mesh-result-card">
        <div className="panel-heading">02 · AI MESH ANALYSIS</div>
        {job && ['queued', 'running'].includes(job.status) && <div className="ai-progress">
          <div className="ai-progress-heading"><strong>{job.stage}</strong><span>{job.progress}%</span></div>
          <div className="progress-track"><i style={{ width: job.progress + '%' }}/></div>
          <p className="muted">Tripo is analyzing the uploaded GLB and separating semantic parts. This may take a few minutes.</p>
        </div>}
        {job?.status === 'failed' && <div className="ai-error"><strong>Mesh processing failed</strong><p>{job.error}</p></div>}
        {job?.status === 'complete' && <>
          <div className="mesh-preview-block"><div className="mesh-preview-title">AI segmented mesh</div><GeneratedModelPreview url={segmentedUrl}/></div>
          {job.segmentation_prompt && <div className="mesh-part-summary"><strong>Parts identified</strong><p>{job.segmentation_prompt}</p></div>}
          <a className="model-download" href={segmentedUrl}>Download segmented GLB</a>
          {job.has_mask && <a className="model-download" href={API + '/api/ai-sculpt/mesh-jobs/' + job.id + '/mask'}>Download segmentation mask</a>}
          <p className="muted">{job.note}</p>
        </>}
        {!job && <div className="ai-result-placeholder"><span>⬡</span><strong>Mesh analysis will appear here</strong><p>Upload a GLB, add a short hint and ask the AI to identify meaningful parts.</p></div>}
        {job?.status === 'queued' && <p className="muted">Waiting for the mesh worker…</p>}
        {error && <p className="error-message">{error}</p>}
      </div>
    </div>

    <div className="ai-workflow-note mesh-roadmap-note"><strong>Why this milestone matters</strong><p>ClayStudio now has a geometry-first path: it uploads the actual GLB mesh, keeps the original, and asks the AI to segment that mesh into semantic parts. The provider's current public mesh API supports segmentation and missing-geometry completion, but does not expose a general text-prompt operation that reshapes arbitrary existing vertices. Prompt-guided deformation and painted-region edits are the next layer; this step establishes the real mesh input and part structure they need.</p></div>
  </div>
}
