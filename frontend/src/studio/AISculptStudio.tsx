import { useEffect, useMemo, useState } from 'react'
import { GeneratedModelPreview } from './GeneratedModelPreview'
import { MeshConditionedStudio } from './MeshConditionedStudio'

const API = import.meta.env.VITE_API_BASE_URL ?? 'http://localhost:8000'
type SourceImage = { filename: string; angle: number; ring: string; captured_at?: string }
type SourceScan = { id: string; name: string; status: string; images: SourceImage[] }
type SculptJob = {
  id: string; status: string; stage: string; progress: number; error?: string; note?: string
  edited_reference?: boolean
}

export function AISculptStudio() {
  const [workflow, setWorkflow] = useState<'image' | 'mesh'>('image')
  const [scans, setScans] = useState<SourceScan[]>([])
  const [scanId, setScanId] = useState('')
  const [imageFilename, setImageFilename] = useState('')
  const [prompt, setPrompt] = useState('Turn my clay sculpture into a friendly fantasy dragon. Keep its original pose and overall silhouette, add a long tail, small horns, expressive eyes and textured scales.')
  const [preservation, setPreservation] = useState(75)
  const [job, setJob] = useState<SculptJob | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [apiConfigured, setApiConfigured] = useState<boolean | null>(null)

  const selectedScan = scans.find(scan => scan.id === scanId)
  const images = selectedScan?.images ?? []
  const selectedImage = images.find(image => image.filename === imageFilename) ?? images[0]
  const imageUrl = selectedImage ? API + '/api/ai-sculpt/scans/' + scanId + '/images/' + encodeURIComponent(selectedImage.filename) : ''
  const modelUrl = job?.status === 'complete' && job.id ? API + '/api/ai-sculpt/jobs/' + job.id + '/model' : ''
  const referenceUrl = job?.edited_reference && job.id ? API + '/api/ai-sculpt/jobs/' + job.id + '/reference' : ''

  useEffect(() => {
    let active = true
    Promise.all([
      fetch(API + '/api/ai-sculpt/scans').then(response => response.ok ? response.json() : []),
      fetch(API + '/api/health').then(response => response.ok ? response.json() : {}),
    ]).then(([sourceScans, health]) => {
      if (!active) return
      setScans(sourceScans)
      setScanId(sourceScans[0]?.id ?? '')
      setImageFilename(sourceScans[0]?.images?.[0]?.filename ?? '')
      setApiConfigured(Boolean((health as { tripo_available?: boolean }).tripo_available))
    }).catch(() => { if (active) setError('Could not connect to the ClayStudio API.') })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!job?.id || !['queued', 'running'].includes(job.status)) return
    let active = true
    const poll = async () => {
      try {
        const response = await fetch(API + '/api/ai-sculpt/jobs/' + job.id)
        if (!response.ok) throw new Error('Could not retrieve generation status')
        const updated = await response.json() as SculptJob
        if (active) setJob(updated)
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : 'Status check failed')
      }
    }
    const timer = window.setInterval(() => { void poll() }, 4000)
    return () => { active = false; window.clearInterval(timer) }
  }, [job?.id, job?.status])

  const preservationLabel = useMemo(() => preservation >= 80 ? 'Strict' : preservation >= 45 ? 'Balanced' : 'Creative', [preservation])

  async function generate() {
    if (!selectedScan || !selectedImage || prompt.trim().length < 5) return
    setLoading(true); setError(''); setJob(null)
    try {
      const response = await fetch(API + '/api/ai-sculpt/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scan_id: scanId, image_filename: selectedImage.filename, prompt: prompt.trim(), preservation }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.detail ?? 'Could not start AI sculpting')
      setJob(data)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not start AI sculpting')
    } finally { setLoading(false) }
  }

  return <section className="ai-sculpt-studio">
    <header className="scan-header">
      <div><div className="panel-heading">GENERATIVE WORKSPACE</div><h2>AI Sculpting</h2><p className="muted">Start with a real clay sculpture. Describe what it should become.</p></div>
      <span className={apiConfigured ? 'ai-provider-badge ready' : 'ai-provider-badge'}>{apiConfigured === null ? 'CHECKING PROVIDER' : apiConfigured ? 'TRIPO CONNECTED' : 'PROVIDER NOT CONFIGURED'}</span>
    </header>

    <div className="ai-workflow-tabs"><button className={workflow === 'image' ? 'active' : ''} onClick={() => setWorkflow('image')}>Image-guided generation</button><button className={workflow === 'mesh' ? 'active' : ''} onClick={() => setWorkflow('mesh')}>Mesh-conditioned workflow</button></div>
    {workflow === 'mesh' ? <MeshConditionedStudio apiConfigured={apiConfigured}/> : <div className="ai-sculpt-layout">
      <div className="ai-sculpt-inputs">
        <section className="ai-card">
          <div className="panel-heading">01 · CHOOSE A SCAN</div>
          {scans.length ? <>
            <label className="field-label" htmlFor="ai-scan-select">Source scan</label>
            <select id="ai-scan-select" value={scanId} onChange={event => {
              const next = scans.find(scan => scan.id === event.target.value)
              setScanId(event.target.value); setImageFilename(next?.images[0]?.filename ?? ''); setJob(null)
            }}>
              {scans.map(scan => <option key={scan.id} value={scan.id}>{scan.name} · {scan.images.length} photos</option>)}
            </select>
            <label className="field-label" htmlFor="ai-image-select">Reference photograph</label>
            <select id="ai-image-select" value={selectedImage?.filename ?? ''} onChange={event => setImageFilename(event.target.value)}>
              {images.map((image, index) => <option key={image.filename} value={image.filename}>{index + 1}. {image.ring} · {image.angle}°</option>)}
            </select>
            {imageUrl && <img className="ai-source-image" src={imageUrl} alt="Selected photograph of the clay sculpture"/>}
            <p className="muted">Choose the clearest front or three-quarter view. The AI uses this image as the visual starting point.</p>
          </> : <div className="ai-empty-source"><strong>No scan photographs found</strong><p>Capture an object in 3D Scan first. The current scan reconstruction is a sparse point cloud; this workflow uses one of the original scan photos as its visual reference.</p></div>}
        </section>

        <section className="ai-card">
          <div className="panel-heading">02 · DESCRIBE THE TRANSFORMATION</div>
          <label className="field-label" htmlFor="ai-sculpt-prompt">What should your sculpture become?</label>
          <textarea id="ai-sculpt-prompt" rows={5} maxLength={1800} value={prompt} onChange={event => setPrompt(event.target.value)} placeholder="Describe the shape, features, style and details you want..."/>
          <div className="ai-prompt-meta"><span>Natural-language instructions</span><span>{prompt.length}/1800</span></div>
          <label className="field-label" htmlFor="ai-preservation">Preserve original shape <strong>{preservation}% · {preservationLabel}</strong></label>
          <input id="ai-preservation" type="range" min="0" max="100" step="5" value={preservation} onChange={event => setPreservation(Number(event.target.value))}/>
          <div className="ai-range-labels"><span>Creative reinterpretation</span><span>Keep my sculpture</span></div>
          <button className="capture-button ai-generate-button" disabled={!selectedImage || loading || prompt.trim().length < 5 || apiConfigured === false} onClick={() => void generate()}>
            {loading ? 'Starting…' : job && ['queued', 'running'].includes(job.status) ? 'Generation running…' : '✦ Generate 3D interpretation'}
          </button>
          {!apiConfigured && <p className="muted">Configure TRIPO_API_KEY in the backend environment to enable generation.</p>}
        </section>
      </div>

      <div className="ai-result-column">
        <section className="ai-card ai-result-card">
          <div className="panel-heading">03 · GENERATION RESULT</div>
          {job && ['queued', 'running'].includes(job.status) && <div className="ai-progress">
            <div className="ai-progress-heading"><strong>{job.stage}</strong><span>{job.progress}%</span></div>
            <div className="progress-track"><i style={{ width: job.progress + '%' }}/></div>
            <p className="muted">The workflow edits your selected reference image, generates consistent views, then reconstructs a new textured 3D mesh. This can take several minutes.</p>
          </div>}
          {job?.status === 'failed' && <div className="ai-error"><strong>Generation failed</strong><p>{job.error}</p></div>}
          {job?.status === 'complete' && <>
            <GeneratedModelPreview url={modelUrl}/>
            <div className="ai-result-actions"><a className="model-download" href={modelUrl}>Download generated GLB</a></div>
            <div className="ai-reference-result"><div><strong>AI-edited reference</strong><small>Intermediate design used to rebuild the 3D model</small></div><img src={referenceUrl} alt="AI transformed sculpture reference"/></div>
            <p className="muted">{job.note}</p>
          </>}
          {!job && <div className="ai-result-placeholder"><span>✦</span><strong>Your next sculpture starts here</strong><p>Choose a scan, describe the transformation and generate a new 3D interpretation.</p></div>}
          {job?.status === 'queued' && <p className="muted">Waiting for the generation worker…</p>}
        </section>
        {error && <p className="error-message">{error}</p>}
        <div className="ai-workflow-note"><strong>What this first version does</strong><p>It sends your selected scan photo and prompt to Tripo's cloud API, edits that image, generates four consistent views and builds a new 3D model. It does not yet deform the original scan's vertices or guarantee exact silhouette preservation. Your source scan remains untouched.</p></div>
      </div></div>}
  </section>
}
