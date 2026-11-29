import { Suspense } from 'react'
import { Canvas } from '@react-three/fiber'
import { Bounds, Center, OrbitControls, useGLTF } from '@react-three/drei'

function Model({ url }: { url: string }) {
  const { scene } = useGLTF(url)
  return <primitive object={scene.clone()} />
}

export function GeneratedModelPreview({ url }: { url: string }) {
  return <div className="generated-model-preview">
    <Canvas camera={{ position: [3, 2.2, 3], fov: 42 }}>
      <color attach="background" args={['#10151a']} />
      <ambientLight intensity={1.4} />
      <directionalLight position={[4, 6, 5]} intensity={2} />
      <Suspense fallback={null}>
        <Bounds fit clip observe margin={1.25}>
          <Center><Model url={url} /></Center>
        </Bounds>
      </Suspense>
      <OrbitControls makeDefault />
    </Canvas>
    <span className="point-cloud-label">GENERATED MESH · DRAG TO ORBIT · SCROLL TO ZOOM</span>
  </div>
}
