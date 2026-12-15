import { useMemo, useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import { useReducedMotion } from 'framer-motion';
import * as THREE from 'three';

interface Props { /** Disposition counts drive node colours and particle volume (derived from real records). */ distribution: Record<string, number>; total: number }

const COLORS: Record<string, string> = { APPROVE: '#20a779', DENY: '#dc5555', PEND: '#e9a23b', NURSE_REVIEW: '#9d83ff', DECISION_SUPPORT_UNAVAILABLE: '#8b98aa' };

function fib(n: number, r: number): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  const g = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < n; i++) {
    const y = 1 - (i / (n - 1)) * 2, rad = Math.sqrt(1 - y * y), t = g * i;
    pts.push(new THREE.Vector3(Math.cos(t) * rad * r, y * r, Math.sin(t) * rad * r));
  }
  return pts;
}

function Globe({ distribution, total, animate }: Props & { animate: boolean }) {
  const group = useRef<THREE.Group>(null);
  const R = 1.5;
  const base = useMemo(() => fib(520, R), []);
  const nodes = useMemo(() => {
    // One highlighted node per real authorization (capped) so the globe scales with actual volume.
    const n = Math.min(Math.max(total, 0), 60);
    const order = Object.entries(distribution).flatMap(([k, v]) => Array(v).fill(k) as string[]).slice(0, n);
    const pts = fib(Math.max(n, 2) + 20, R * 1.02).filter((_, i) => i % 1 === 0);
    return order.map((k, i) => ({ pos: pts[(i * 7) % pts.length], color: COLORS[k] ?? '#35c6e8' }));
  }, [distribution, total]);
  const arcs = useMemo(() => {
    const out: THREE.Vector3[][] = [];
    for (let i = 0; i + 1 < nodes.length; i += 2) {
      const a = nodes[i].pos, b = nodes[i + 1].pos;
      const mid = a.clone().add(b).multiplyScalar(0.5).normalize().multiplyScalar(R * 1.45);
      out.push(new THREE.QuadraticBezierCurve3(a, mid, b).getPoints(32));
    }
    return out;
  }, [nodes]);
  const pointsGeo = useMemo(() => new THREE.BufferGeometry().setFromPoints(base), [base]);
  const arcGeos = useMemo(() => arcs.map((p) => new THREE.BufferGeometry().setFromPoints(p)), [arcs]);
  const pulse = useRef<THREE.Mesh[]>([]);

  useFrame((s, dt) => {
    if (!animate) return;
    if (group.current) group.current.rotation.y += dt * 0.12;
    pulse.current.forEach((m, i) => {
      const curve = arcs[i];
      if (!m || !curve) return;
      const t = ((s.clock.elapsedTime * 0.25 + i * 0.17) % 1) * (curve.length - 1);
      const p = curve[Math.floor(t)];
      m.position.copy(p);
    });
  });

  return (
    <group ref={group} rotation={[0.35, 0, 0.1]}>
      <mesh><sphereGeometry args={[R * 0.985, 48, 48]} /><meshBasicMaterial color="#0d2447" transparent opacity={0.85} /></mesh>
      <points geometry={pointsGeo}><pointsMaterial color="#35c6e8" size={0.022} sizeAttenuation transparent opacity={0.7} /></points>
      {nodes.map((n, i) => (<mesh key={i} position={n.pos}><sphereGeometry args={[0.04, 10, 10]} /><meshBasicMaterial color={n.color} /></mesh>))}
      {arcGeos.map((g, i) => (<line key={i}><primitive object={g} attach="geometry" /><lineBasicMaterial color="#5b8cff" transparent opacity={0.45} /></line>))}
      {arcs.map((_, i) => (<mesh key={i} ref={(m) => { if (m) pulse.current[i] = m; }}><sphereGeometry args={[0.03, 8, 8]} /><meshBasicMaterial color="#ffffff" /></mesh>))}
    </group>
  );
}

export default function DataGlobe(props: Props) {
  const reduce = !!useReducedMotion();
  return (
    <Canvas camera={{ position: [0, 0, 4.6], fov: 42 }} dpr={[1, 1.75]} frameloop={reduce ? 'demand' : 'always'} gl={{ antialias: true, powerPreference: 'low-power' }} aria-label="Interactive authorization activity globe">
      <Globe {...props} animate={!reduce} />
    </Canvas>
  );
}
