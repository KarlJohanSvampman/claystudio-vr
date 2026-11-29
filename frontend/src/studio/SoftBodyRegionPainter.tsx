import { Suspense, useEffect, useMemo } from 'react'
import { Canvas } from '@react-three/fiber'
import { Bounds, Center, OrbitControls, useGLTF } from '@react-three/drei'
import type { ThreeEvent } from '@react-three/fiber'
import * as THREE from 'three'

export type SoftBodyKind = 'cloth' | 'hair' | 'fur' | 'soft_accessory' | 'flexible'
export type SoftBodyRegion = {
  id: string
  name: string
  kind: SoftBodyKind
  color: string
  mesh_key: string
  vertex_indices: number[]
  stiffness: number
  damping: number
  gravity: number
  collision: boolean
}

type Props = {
  url: string
  regions: SoftBodyRegion[]
  activeRegionId: string
  brushRadius: number
  onPaint: (meshKey: string, vertexIndices: number[]) => void
}

function PaintableScene({ url, regions, activeRegionId, brushRadius, onPaint }: Props) {
  const { scene } = useGLTF(url)
  const paintScene = useMemo(() => {
    const clone = scene.clone(true)
    let meshIndex = 0
    clone.traverse(object => {
      const mesh = object as THREE.Mesh
      if (!mesh.isMesh || !mesh.geometry) return
      const key = mesh.name ? mesh.name + (meshIndex ? '-' + meshIndex : '') : 'mesh-' + meshIndex
      mesh.userData.claystudioMeshKey = key
      meshIndex += 1
      mesh.geometry = mesh.geometry.clone()
      const count = mesh.geometry.getAttribute('position').count
      const base = new Float32Array(count * 3)
      base.fill(1)
      mesh.geometry.setAttribute('color', new THREE.BufferAttribute(base, 3))
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      const cloned = materials.map(material => {
        const copy = material.clone() as THREE.MeshStandardMaterial
        copy.vertexColors = true
        return copy
      })
      mesh.material = Array.isArray(mesh.material) ? cloned : cloned[0]
    })
    return clone
  }, [scene])

  useEffect(() => {
    paintScene.traverse(object => {
      const mesh = object as THREE.Mesh
      if (!mesh.isMesh || !mesh.geometry?.getAttribute('color')) return
      const colors = mesh.geometry.getAttribute('color') as THREE.BufferAttribute
      for (let i = 0; i < colors.count; i++) colors.setXYZ(i, 1, 1, 1)
      const key = String(mesh.userData.claystudioMeshKey ?? '')
      regions.forEach(region => {
        if (region.mesh_key !== key) return
        const color = new THREE.Color(region.color)
        region.vertex_indices.forEach(index => {
          if (index >= 0 && index < colors.count) colors.setXYZ(index, color.r, color.g, color.b)
        })
      })
      colors.needsUpdate = true
    })
  }, [paintScene, regions])

  function paint(event: ThreeEvent<PointerEvent>) {
    if (!activeRegionId) return
    const mesh = event.object as THREE.Mesh
    const position = mesh.geometry?.getAttribute('position') as THREE.BufferAttribute | undefined
    if (!position) return
    event.stopPropagation()
    const localPoint = mesh.worldToLocal(event.point.clone())
    const radiusSquared = brushRadius * brushRadius
    const selected: number[] = []
    const vertex = new THREE.Vector3()
    for (let index = 0; index < position.count; index++) {
      vertex.fromBufferAttribute(position, index)
      if (vertex.distanceToSquared(localPoint) <= radiusSquared) selected.push(index)
    }
    if (selected.length) onPaint(String(mesh.userData.claystudioMeshKey ?? mesh.name), selected)
  }

  return <primitive object={paintScene}
    onPointerDown={paint}
    onPointerMove={(event: ThreeEvent<PointerEvent>) => { if (event.buttons === 1) paint(event) }}
  />
}

export function SoftBodyRegionPainter(props: Props) {
  return <div className="soft-body-painter">
    <Canvas camera={{ position: [3, 2.2, 3], fov: 42 }}>
      <color attach="background" args={['#10151a']} />
      <ambientLight intensity={1.5} />
      <directionalLight position={[4, 6, 5]} intensity={2} />
      <Suspense fallback={null}>
        <Bounds fit clip observe margin={1.2}>
          <Center><PaintableScene {...props}/></Center>
        </Bounds>
      </Suspense>
      <OrbitControls makeDefault enableRotate={!props.activeRegionId} />
    </Canvas>
    <span className="point-cloud-label">PAINT SURFACE REGIONS · DRAG TO ORBIT · SCROLL TO ZOOM</span>
  </div>
}
