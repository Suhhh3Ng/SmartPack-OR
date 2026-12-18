import React, { useEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Edges, Grid, Html, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import type { PackedBin, PackingConstraints, Placement } from '../types/packing';

const SCALE = 0.01; // 100 mm -> 1 Three.js world unit

interface PackingCanvas3DProps {
  bin: PackedBin | null;
  constraints?: PackingConstraints;
  visibleStep: number;
  selectedItemId: string | null;
  onSelectItem: (id: string | null) => void;
  showCoG: boolean;
  exploded: boolean;
  showLabels?: boolean;
  isLocked?: boolean;
}

/**
 * Auto-fits OrbitControls target and camera distance smoothly when carton size changes.
 */
function CameraRig({ bin }: { bin: PackedBin | null }) {
  const { camera } = useThree();
  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const lastSizeKey = useRef<string>('');

  useEffect(() => {
    if (!bin) return;
    const sizeKey = `${bin.length}x${bin.width}x${bin.height}`;
    if (sizeKey === lastSizeKey.current) return;
    lastSizeKey.current = sizeKey;

    const bL = bin.length * SCALE;
    const bH = bin.height * SCALE;
    const bW = bin.width * SCALE;
    const diag = Math.sqrt(bL * bL + bH * bH + bW * bW);
    const dist = Math.max(5.2, diag * 1.45);

    camera.position.set(dist * 0.78, Math.max(3.6, bH + dist * 0.56), dist * 0.82);
    if (controlsRef.current) {
      controlsRef.current.target.set(0, bH * 0.42, 0);
      controlsRef.current.update();
    }
  }, [bin, camera]);

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enableDamping
      dampingFactor={0.08}
      minDistance={2.5}
      maxDistance={28}
    />
  );
}

/**
 * Animated 3D packed item box with damped drop-in entry & exploded view transitions.
 * Coordinate mapping:
 * Backend (X=Length, Y=Width, Z=Height UP) -> Three.js (x=X-L/2, y=Z, z=Y-W/2)
 */
function ItemMesh({
  placement,
  binL,
  binW,
  isSelected,
  isLatest,
  exploded,
  showLabel,
  onSelect,
}: {
  placement: Placement;
  binL: number;
  binW: number;
  isSelected: boolean;
  isLatest: boolean;
  exploded: boolean;
  showLabel: boolean;
  onSelect: () => void;
}) {
  const groupRef = useRef<THREE.Group | null>(null);
  const mountedRef = useRef<boolean>(false);

  const sx = placement.placed_l * SCALE;
  const sy = placement.placed_h * SCALE;
  const sz = placement.placed_w * SCALE;

  const explodeFactor = exploded ? 1.28 : 1.0;
  const targetX = (placement.x + placement.placed_l / 2 - binL / 2) * SCALE * explodeFactor;
  const targetY = (placement.z + placement.placed_h / 2) * SCALE * (exploded ? 1.22 : 1.0);
  const targetZ = (placement.y + placement.placed_w / 2 - binW / 2) * SCALE * explodeFactor;

  const isUrgent = placement.instance_id.startsWith('URG-');

  // Set initial drop-in height on first mount (only dramatic drop when arriving as latest step)
  useEffect(() => {
    if (!groupRef.current || mountedRef.current) return;
    mountedRef.current = true;
    const dropOffset = isLatest ? 1.9 : 0.0;
    groupRef.current.position.set(targetX, targetY + dropOffset, targetZ);
  }, [isLatest, targetX, targetY, targetZ]);

  useFrame((_, delta) => {
    if (!groupRef.current) return;
    const alpha = 1 - Math.exp(-11 * Math.min(delta, 0.08));
    groupRef.current.position.x = THREE.MathUtils.lerp(groupRef.current.position.x, targetX, alpha);
    groupRef.current.position.y = THREE.MathUtils.lerp(groupRef.current.position.y, targetY, alpha);
    groupRef.current.position.z = THREE.MathUtils.lerp(groupRef.current.position.z, targetZ, alpha);
  });

  const edgeColor = isSelected
    ? '#facc15'
    : isUrgent
      ? '#22d3ee'
      : placement.fragile
        ? '#fca5a5'
        : isLatest
          ? '#e0f2fe'
          : '#0f172a';

  return (
    <group ref={groupRef} position={[targetX, targetY, targetZ]}>
      <mesh
        onClick={(e) => {
          e.stopPropagation();
          onSelect();
        }}
        castShadow
        receiveShadow
      >
        <boxGeometry args={[Math.max(0.05, sx - 0.025), Math.max(0.05, sy - 0.025), Math.max(0.05, sz - 0.025)]} />
        <meshStandardMaterial
          color={placement.color}
          opacity={isSelected ? 0.99 : isLatest ? 0.95 : 0.85}
          transparent
          roughness={0.34}
          metalness={0.14}
          emissive={
            isSelected
              ? '#fde047'
              : isUrgent
                ? '#06b6d4'
                : isLatest
                  ? placement.color
                  : '#000000'
          }
          emissiveIntensity={isSelected ? 0.28 : isUrgent ? 0.35 : isLatest ? 0.18 : 0}
        />
        <Edges scale={1.003} color={edgeColor} />
      </mesh>

      {/* Top warning cap strip for fragile items */}
      {placement.fragile && (
        <mesh position={[0, sy / 2 - 0.004, 0]} rotation={[-Math.PI / 2, 0, 0]}>
          <planeGeometry args={[Math.max(0.04, sx - 0.08), Math.max(0.04, sz - 0.08)]} />
          <meshBasicMaterial color="#ef4444" opacity={0.42} transparent />
        </mesh>
      )}

      {/* Subtle floating step tag for selected / latest / all (when enabled) */}
      {(showLabel || isSelected || (isUrgent && isLatest)) && (
        <Html
          position={[0, sy / 2 + 0.14, 0]}
          center
          distanceFactor={9}
          style={{ pointerEvents: 'none' }}
        >
          <div
            className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] font-semibold shadow-md ${
              isSelected
                ? 'bg-amber-400 text-slate-950'
                : isUrgent
                  ? 'bg-cyan-400 text-slate-950'
                  : 'border border-slate-700 bg-slate-900/90 text-slate-100'
            }`}
          >
            #{placement.step_order} {isSelected || isUrgent ? placement.name : ''}
            {placement.fragile ? ' ⚠' : ''}
          </div>
        </Html>
      )}
    </group>
  );
}

function CartonScene({
  bin,
  constraints,
  visibleStep,
  selectedItemId,
  onSelectItem,
  showCoG,
  exploded,
  showLabels = false,
  isLocked = false,
}: PackingCanvas3DProps) {
  const visiblePlacements = useMemo(() => {
    if (!bin) return [];
    return bin.placements.filter((p) => p.step_order <= visibleStep);
  }, [bin, visibleStep]);

  if (!bin) return null;

  const bL = bin.length * SCALE;
  const bH = bin.height * SCALE;
  const bW = bin.width * SCALE;

  const safeOffsetRatio = constraints?.max_cog_offset_ratio ?? 0.18;
  const safeW = bin.length * (safeOffsetRatio * 2) * SCALE;
  const safeD = bin.width * (safeOffsetRatio * 2) * SCALE;

  const cogX = (bin.cog.x - bin.length / 2) * SCALE;
  const cogY = bin.cog.z * SCALE;
  const cogZ = (bin.cog.y - bin.width / 2) * SCALE;
  const lockedVisual = isLocked || bin.locked;

  return (
    <group>
      {/* Translucent Carton Shell */}
      <mesh position={[0, bH / 2, 0]}>
        <boxGeometry args={[bL, bH, bW]} />
        <meshStandardMaterial
          color={lockedVisual ? '#f59e0b' : '#94a3b8'}
          opacity={lockedVisual ? 0.09 : 0.06}
          transparent
          depthWrite={false}
        />
        <Edges color={lockedVisual ? '#fbbf24' : '#38bdf8'} />
      </mesh>

      {/* Carton Floor Plate */}
      <mesh position={[0, 0.004, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[bL, bW]} />
        <meshStandardMaterial color="#1e293b" opacity={0.8} transparent />
      </mesh>

      {/* Safe CoG Zone Projection on Floor + 3D CoG Sphere */}
      {showCoG && (
        <group>
          <mesh position={[0, 0.015, 0]} rotation={[-Math.PI / 2, 0, 0]}>
            <planeGeometry args={[safeW, safeD]} />
            <meshBasicMaterial
              color={bin.cog.is_within_safe_zone ? '#22c55e' : '#ef4444'}
              opacity={0.3}
              transparent
            />
          </mesh>
          {/* Projected floor dot */}
          <mesh position={[cogX, 0.022, cogZ]} rotation={[-Math.PI / 2, 0, 0]}>
            <circleGeometry args={[0.09, 20]} />
            <meshBasicMaterial color={bin.cog.is_within_safe_zone ? '#4ade80' : '#f87171'} />
          </mesh>
          {/* 3D Center of Gravity Sphere */}
          <mesh position={[cogX, cogY, cogZ]}>
            <sphereGeometry args={[0.145, 24, 24]} />
            <meshStandardMaterial
              color={bin.cog.is_within_safe_zone ? '#f43f5e' : '#ef4444'}
              emissive="#ef4444"
              emissiveIntensity={0.75}
            />
          </mesh>
          {/* Vertical Drop Line from CoG to Floor */}
          <mesh position={[cogX, cogY / 2, cogZ]}>
            <cylinderGeometry args={[0.02, 0.02, Math.max(0.05, cogY), 8]} />
            <meshBasicMaterial color="#fb7185" />
          </mesh>
          <Html
            position={[cogX, cogY + 0.24, cogZ]}
            center
            distanceFactor={10}
            style={{ pointerEvents: 'none' }}
          >
            <div
              className={`whitespace-nowrap rounded-full px-1.5 py-0.5 text-[9px] font-bold shadow ${
                bin.cog.is_within_safe_zone
                  ? 'border border-emerald-400/50 bg-slate-950/85 text-emerald-300'
                  : 'border border-rose-400/60 bg-rose-950/90 text-rose-200'
              }`}
            >
              CoG {bin.cog.is_within_safe_zone ? '安全' : '越界'}
            </div>
          </Html>
        </group>
      )}

      {/* Packed Items */}
      {visiblePlacements.map((p) => (
        <ItemMesh
          key={`${bin.bin_id}-${p.instance_id}`}
          placement={p}
          binL={bin.length}
          binW={bin.width}
          isSelected={p.instance_id === selectedItemId}
          isLatest={p.step_order === visibleStep}
          exploded={exploded}
          showLabel={showLabels && visiblePlacements.length <= 24}
          onSelect={() => onSelectItem(p.instance_id === selectedItemId ? null : p.instance_id)}
        />
      ))}

      <Grid
        position={[0, -0.01, 0]}
        args={[22, 22]}
        cellSize={0.5}
        sectionSize={2}
        cellColor="#1e293b"
        sectionColor="#334155"
        fadeDistance={24}
      />
    </group>
  );
}

export const PackingCanvas3D: React.FC<PackingCanvas3DProps> = (props) => {
  const lockedVisual = Boolean(props.isLocked || props.bin?.locked);
  return (
    <div className="relative h-full w-full overflow-hidden rounded-xl border border-slate-800 bg-slate-900/70">
      <Canvas
        shadows
        camera={{ position: [6.8, 5.4, 7.2], fov: 42 }}
        onPointerMissed={() => props.onSelectItem(null)}
      >
        <color attach="background" args={['#090f1d']} />
        <ambientLight intensity={0.72} />
        <directionalLight position={[9, 14, 9]} intensity={1.15} castShadow />
        <directionalLight position={[-6, 6, -6]} intensity={0.35} />
        <CartonScene {...props} />
        <CameraRig bin={props.bin} />
      </Canvas>

      {/* Top-left Sealed/Locked Stamp */}
      {lockedVisual && (
        <div className="pointer-events-none absolute left-3 top-3 rounded-md border border-amber-400/50 bg-amber-500/20 px-2.5 py-1 text-[11px] font-semibold text-amber-200 backdrop-blur-sm">
          🔒 已锁定封箱（局部重优化时免拆箱）
        </div>
      )}

      {/* Bottom-left Legend */}
      <div className="pointer-events-none absolute bottom-2.5 left-3 flex flex-wrap items-center gap-2.5 rounded-md border border-slate-800/90 bg-slate-950/75 px-2.5 py-1 text-[10px] text-slate-300 backdrop-blur-sm">
        <span className="flex items-center gap-1">
          <span className="h-2 w-2 rounded-full bg-rose-500" />
          重心球 CoG
        </span>
        <span className="flex items-center gap-1">
          <span className="h-2 w-2 rounded-sm border border-rose-300 bg-rose-500/60" />
          易碎禁压
        </span>
        <span className="flex items-center gap-1">
          <span className="h-2 w-2 rounded-sm border border-cyan-300 bg-cyan-500/60" />
          急单新增
        </span>
        <span className="flex items-center gap-1">
          <span className="h-2 w-2 rounded-sm border border-amber-300 bg-amber-500/40" />
          锁定封箱
        </span>
      </div>

      {/* Bottom-right Controls Hint */}
      <div className="pointer-events-none absolute bottom-2.5 right-3 hidden rounded-md border border-slate-800/80 bg-slate-950/70 px-2 py-1 text-[10px] text-slate-400 sm:block">
        左键旋转 · 滚轮缩放 · 点击物料查看 SOP
      </div>
    </div>
  );
};
