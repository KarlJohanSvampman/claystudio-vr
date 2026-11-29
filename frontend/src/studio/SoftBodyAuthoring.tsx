import { useEffect, useMemo, useState } from 'react'
import { SoftBodyRegionPainter } from './SoftBodyRegionPainter'
import type { SoftBodyKind, SoftBodyRegion } from './SoftBodyRegionPainter'

const API = (import.meta as ImportMeta & { env: { VITE_API_BASE_URL?: string } }).env.VITE_API_BASE_URL ?? 'http://localhost:8000'
const KINDS: { value: SoftBodyKind; label: string; description: string }[] = [
  { value: 'cloth', label: 'Cloth / fabric', description: 'Surface cloth: folds, stretches and bends; pin attachment edges later.' },
  { value: 'hair', label: 'Hair / fur strands', description: 'Strand-like secondary motion with roots anchored to the head or body.' },
  { value: 'fur', label: 'Fur / soft coat', description: 'Short dense flexible surface tufts; lighter motion than long hair.' },
  { value: 'soft_accessory', label: 'Soft accessory', description: 'Scarves, floppy ears, dangling fabric, soft bags and similar parts.' },
  { value: 'flexible', label: 'Flexible body part', description: 'Rubbery or fleshy secondary deformation such as tails, cheeks or tentacles.' },
]
const PALETTE = ['#e7a36f', '#76b7d1', '#a88bd4', '#8ebc91', '#d77f91', '#d4c16d']

export function SoftBodyAuthoring({ jobId, modelUrl }: { jobId: string; modelUrl: string }) {
  const [regions, setRegions] = useState<SoftBodyRegion[]>([])
  const [activeId, setActiveId] = useState('')
  const [brushRadius, setBrushRadius] = useState(0.08)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const activeRegion = regions.find(region => region.id === activeId)
  const totalVertices = useMemo(() => regions.reduce((sum, region) => sum + region.vertex_indices.length, 0), [regions])

  useEffect(() => {
    let active = true
    fetch(API + '/api/ai-sculpt/mesh-jobs/' + jobId + '/soft-body-regions')
      .then(response => response.ok ? response.json() : Promise.reject(new Error('Could not load saved region annotations')))
      .then(data => {
        if (!active) return
        const loaded = Array.isArray(data.regions) ? data.regions as SoftBodyRegion[] : []
        setRegions(loaded)
        setActiveId(loaded[0]?.id ?? '')
      })
      .catch(cause => { if (active) setError(cause instanceof Error ? cause.message : 'Could not load region data') })
    return () => { active = false }
  }, [jobId])

  function addRegion() {
    const index = regions.length
    const kind: SoftBodyKind = 'cloth'
    const region: SoftBodyRegion = {
      id: crypto.randomUUID(),
      name: 'Soft region ' + (index + 1),
      kind,
      color: PALETTE[index % PALETTE.length],
      mesh_key: '',
      vertex_indices: [],
      stiffness: kind === 'cloth' ? 35 : 25,
      damping: 45,
      gravity: 70,
      collision: true,
    }
    setRegions(current => [...current, region])
    setActiveId(region.id)
    setMessage('New region created. Paint its surface on the model.')
    setError('')
  }

  function paint(meshKey: string, indices: number[]) {
    if (!activeId) return
    const currentRegion = regions.find(region => region.id === activeId)
    if (currentRegion?.mesh_key && currentRegion.mesh_key !== meshKey) {
      setMessage('A region is bound to one mesh object. Add another region to paint a separate mesh part.')
      return
    }
    setRegions(current => current.map(region => {
      if (region.id !== activeId) return region
      const combined = new Set(region.vertex_indices)
      indices.forEach(index => combined.add(index))
      return { ...region, mesh_key: meshKey, vertex_indices: [...combined] }
    }))
    setMessage('')
  }

  function updateActive(patch: Partial<SoftBodyRegion>) {
    setRegions(current => current.map(region => region.id === activeId ? { ...region, ...patch } : region))
  }

  async function save() {
    setBusy(true); setError(''); setMessage('')
    try {
      const response = await fetch(API + '/api/ai-sculpt/mesh-jobs/' + jobId + '/soft-body-regions', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ regions }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.detail ?? 'Could not save soft-body regions')
      setMessage('Saved ' + data.region_count + ' regions and ' + data.vertex_count.toLocaleString() + ' vertex assignments to this mesh job.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save soft-body regions')
    } finally { setBusy(false) }
  }

  function exportJson() {
    const blob = new Blob([JSON.stringify({ version: 1, mesh_job_id: jobId, regions }, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = 'claystudio-soft-body-regions.json'
    anchor.click()
    URL.revokeObjectURL(url)
  }

  function clearActive() {
    if (!activeId) return
    updateActive({ vertex_indices: [], mesh_key: '' })
    setMessage('The selected region mask has been cleared.')
  }

  return <section className="ai-card soft-body-authoring">
    <div className="soft-body-heading">
      <div><div className="panel-heading">04 · SOFT-BODY REGION AUTHORING</div><h3>Mark flexible surface areas</h3><p className="muted">Create typed regions, then paint their vertices directly onto the mesh. Each region keeps its own mask and physical-intent settings.</p></div>
      <span className="ai-provider-badge">{regions.length} REGIONS · {totalVertices.toLocaleString()} VERTICES</span>
    </div>

    <div className="soft-body-editor-grid">
      <div className="soft-body-controls">
        <div className="soft-body-region-list">
          {regions.map(region => <button key={region.id} className={'soft-body-region-item ' + (activeId === region.id ? 'active' : '')} onClick={() => setActiveId(activeId === region.id ? '' : region.id)}>
            <i style={{ background: region.color }}/><span><strong>{region.name}</strong><small>{KINDS.find(kind => kind.value === region.kind)?.label} · {region.vertex_indices.length.toLocaleString()} verts</small></span>
          </button>)}
          {!regions.length && <p className="muted">No regions yet. Add one for each cloth panel, hair mass, tail, floppy ear or other flexible part.</p>}
        </div>
        <button className="secondary-button" onClick={addRegion}>＋ Add soft-body region</button>

        {activeRegion && <div className="soft-body-region-settings">
          <label className="field-label">Region name</label>
          <input value={activeRegion.name} maxLength={100} onChange={event => updateActive({ name: event.target.value })}/>
          <label className="field-label">Simulation intent</label>
          <select value={activeRegion.kind} onChange={event => updateActive({ kind: event.target.value as SoftBodyKind })}>
            {KINDS.map(kind => <option key={kind.value} value={kind.value}>{kind.label}</option>)}
          </select>
          <p className="muted">{KINDS.find(kind => kind.value === activeRegion.kind)?.description}</p>
          <label className="field-label">Mask color</label>
          <input className="soft-body-color" type="color" value={activeRegion.color} onChange={event => updateActive({ color: event.target.value })}/>
          <label className="field-label">Stiffness <strong>{activeRegion.stiffness}%</strong></label>
          <input type="range" min="0" max="100" value={activeRegion.stiffness} onChange={event => updateActive({ stiffness: Number(event.target.value) })}/>
          <label className="field-label">Damping <strong>{activeRegion.damping}%</strong></label>
          <input type="range" min="0" max="100" value={activeRegion.damping} onChange={event => updateActive({ damping: Number(event.target.value) })}/>
          <label className="field-label">Gravity influence <strong>{activeRegion.gravity}%</strong></label>
          <input type="range" min="0" max="100" value={activeRegion.gravity} onChange={event => updateActive({ gravity: Number(event.target.value) })}/>
          <label className="soft-body-checkbox"><input type="checkbox" checked={activeRegion.collision} onChange={event => updateActive({ collision: event.target.checked })}/> Enable collision intent</label>
          <button className="secondary-button" onClick={clearActive}>Clear this painted mask</button>
          <button className="secondary-button danger-button" onClick={() => {
            setRegions(current => current.filter(region => region.id !== activeId))
            setActiveId(regions.find(region => region.id !== activeId)?.id ?? '')
          }}>Delete region</button>
        </div>}
      </div>

      <div className="soft-body-paint-column">
        <div className="soft-body-paint-toolbar">
          <span>{activeRegion ? 'PAINTING: ' + activeRegion.name : 'ADD A REGION TO START PAINTING'}</span>
          <label>Brush <strong>{brushRadius.toFixed(2)}</strong><input type="range" min="0.015" max="0.3" step="0.005" value={brushRadius} onChange={event => setBrushRadius(Number(event.target.value))}/></label>
        </div>
        <SoftBodyRegionPainter url={modelUrl} regions={regions} activeRegionId={activeId} brushRadius={brushRadius} onPaint={paint}/>
        <p className="muted">Select a region, then click or drag across the model to paint. Click the selected region again to leave paint mode and orbit the model. The mask is stored as mesh-local vertex indices, so it remains tied to this exact generated GLB.</p>
        <div className="soft-body-actions">
          <button className="capture-button" disabled={busy || !regions.length} onClick={() => void save()}>{busy ? 'Saving…' : 'Save region setup'}</button>
          <button className="secondary-button" disabled={!regions.length} onClick={exportJson}>Export region JSON</button>
        </div>
        {message && <p className="soft-body-success">{message}</p>}
        {error && <p className="error-message">{error}</p>}
      </div>
    </div>

    <div className="ai-workflow-note"><strong>Important — authoring data, not live physics yet</strong><p>These painted masks and settings are persisted with the mesh job and can be exported. They define which vertices should become cloth, hair, fur or other deformable elements. Actual simulation, collision solving, strand generation and attachment/pinning are the next runtime milestone; this editor does not pretend those effects are already running.</p></div>
  </section>
}
