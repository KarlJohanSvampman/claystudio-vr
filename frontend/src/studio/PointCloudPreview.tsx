import { Suspense, useEffect, useMemo, useState } from 'react'
import { Canvas, useLoader } from '@react-three/fiber'
import { Grid, OrbitControls } from '@react-three/drei'
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader'
import { Vector3, type BufferGeometry, type PerspectiveCamera } from 'three'
import { useThree } from '@react-three/fiber'

function ClipPlanes({ near, far }: { near: number; far: number }) {
  const camera = useThree(state => state.camera)
  useEffect(() => {
    const perspective = camera as PerspectiveCamera
    perspective.near = near
    perspective.far = far
    perspective.updateProjectionMatrix()
  }, [camera, near, far])
  return null
}

function Cloud({ url }: { url: string }) {
  const loaded = useLoader(PLYLoader, url) as BufferGeometry
  const geometry = useMemo(() => {
    const copy = loaded.clone()
    copy.computeBoundingBox()
    copy.center()
    const bounds = copy.boundingBox
    if (bounds) {
      const size = bounds.getSize(new Vector3())
      const maxDimension = Math.max(size.x, size.y, size.z, 0.001)
      copy.scale(2.6 / maxDimension, 2.6 / maxDimension, 2.6 / maxDimension)
    }
    return copy
  }, [loaded])
  const hasColors = Boolean(geometry.getAttribute('color'))
  return <points geometry={geometry}>
    <pointsMaterial size={0.022} sizeAttenuation vertexColors={hasColors} color={hasColors ? '#ffffff' : '#e5a47c'} />
  </points>
}

export function PointCloudPreview({ url }: { url: string }) {
  const [near, setNear] = useState(0.01)
  const [far, setFar] = useState(100)
  return <div className="point-cloud-preview-wrap">
    <div className="clip-plane-controls">
      <label>Near <input type="number" min="0.001" max="10" step="0.01" value={near} onChange={event => setNear(Math.min(far - 0.01, Math.max(0.001, Math.min(10, Number(event.target.value) || 0.001))))}/></label>
      <label>Far <input type="number" min="0.1" max="10000" step="1" value={far} onChange={event => setFar(Math.max(near + 0.01, Math.min(10000, Number(event.target.value) || 100)))}/></label>
      <small>3D viewer clipping only · not physical camera focus or distance</small>
    </div>
    <div className="point-cloud-preview">
    <Canvas camera={{ position: [3.2, 2.4, 3.2], fov: 48, near, far }}>
      <color attach="background" args={['#10151a']} />
      <ambientLight intensity={1.1} />
      <Grid args={[5, 5]} cellSize={0.25} cellThickness={0.5} sectionSize={1} sectionThickness={1} fadeDistance={8} />
      <Suspense fallback={null}><Cloud url={url} /></Suspense>
      <ClipPlanes near={near} far={far}/>
      <OrbitControls makeDefault />
    </Canvas>
    <span className="point-cloud-label">SPARSE RECONSTRUCTION · ORBIT TO INSPECT</span>
    </div>
  </div>
}
