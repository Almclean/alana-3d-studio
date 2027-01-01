import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  Box,
  Crosshair,
  Layers,
  Maximize2,
  Pause,
  Play,
  RotateCw,
  Scan,
  Sparkles,
} from 'lucide-react';
import {
  FILAMENT_COLORS,
  TINA2_PLUS_SPECS,
  printerToThree,
  type AiGenJobStatus,
  type LayerPreviewData,
  type Vec3,
} from '@shared/types';

export interface VoxelInteractionProps {
  active: boolean;
  tool: 'add' | 'erase';
  mirrorX: boolean;
  voxelSize: number;
  voxels: Vec3[];
  onToggleVoxel: (coord: Vec3, mode: 'add' | 'erase') => void;
}

interface Viewport3DProps {
  geometry: THREE.BufferGeometry | null;
  modelTitle: string;
  filamentColor: string;
  onColorChange: (hex: string) => void;
  scale: number;
  onScaleChange: (scale: number) => void;
  rotationZ: number;
  onRotate90: () => void;
  onAutoFit: () => void;
  onCenter: () => void;
  fitsBed: boolean;
  preview: LayerPreviewData | null;
  viewMode: 'solid' | 'layers';
  onViewModeChange: (mode: 'solid' | 'layers') => void;
  voxelInteraction: VoxelInteractionProps;
  aiJob?: AiGenJobStatus | null;
  kidMode?: boolean;
}

function createPeiPlateTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 1126;
  const ctx = c.getContext('2d')!;

  // Warm textured gold-amber PEI sheet
  const grad = ctx.createLinearGradient(0, 0, c.width, c.height);
  grad.addColorStop(0, '#f4e6c7');
  grad.addColorStop(0.5, '#ebd8b2');
  grad.addColorStop(1, '#e4cea1');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, c.width, c.height);

  // Subtle tactile speckling (PEI powder coat)
  ctx.fillStyle = 'rgba(130, 96, 44, 0.08)';
  for (let i = 0; i < 3200; i++) {
    const x = (i * 197) % c.width;
    const y = (i * 353) % c.height;
    ctx.fillRect(x, y, 2, 2);
  }

  // Grid lines every 10 mm (X: 100mm -> 10 cells, Y: 110mm -> 11 cells)
  const stepX = c.width / 10;
  const stepY = c.height / 11;

  ctx.strokeStyle = 'rgba(92, 68, 36, 0.25)';
  ctx.lineWidth = 2;
  for (let i = 0; i <= 10; i++) {
    ctx.beginPath();
    ctx.moveTo(i * stepX, 0);
    ctx.lineTo(i * stepX, c.height);
    ctx.stroke();
  }
  for (let j = 0; j <= 11; j++) {
    ctx.beginPath();
    ctx.moveTo(0, j * stepY);
    ctx.lineTo(c.width, j * stepY);
    ctx.stroke();
  }

  // Center crosshairs
  ctx.strokeStyle = 'rgba(232, 72, 85, 0.45)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(c.width / 2, 0);
  ctx.lineTo(c.width / 2, c.height);
  ctx.moveTo(0, c.height / 2);
  ctx.lineTo(c.width, c.height / 2);
  ctx.stroke();

  // Safe inner border
  ctx.strokeStyle = 'rgba(92, 68, 36, 0.5)';
  ctx.lineWidth = 4;
  ctx.strokeRect(20, 20, c.width - 40, c.height - 40);

  // Subtle corner ruler numbers & label
  ctx.fillStyle = '#5a4326';
  ctx.font = 'bold 28px "Plus Jakarta Sans", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('TINA 2 PLUS v3  •  100 × 110 mm PEI PLATE', c.width / 2, 62);
  ctx.font = 'bold 34px "Fredoka", system-ui, sans-serif';
  ctx.fillStyle = '#b8303c';
  ctx.fillText('▲ FRONT', c.width / 2, c.height - 34);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export function Viewport3D({
  geometry,
  modelTitle,
  filamentColor,
  onColorChange,
  scale,
  onScaleChange,
  rotationZ,
  onRotate90,
  onAutoFit,
  onCenter,
  fitsBed,
  preview,
  viewMode,
  onViewModeChange,
  voxelInteraction,
  aiJob,
  kidMode = false,
}: Viewport3DProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [webglError, setWebglError] = useState(false);
  const [maxVisibleLayer, setMaxVisibleLayer] = useState(1);
  const [isPlaying, setIsPlaying] = useState(false);

  const sceneRef = useRef<{
    scene: THREE.Scene;
    camera: THREE.PerspectiveCamera;
    renderer: THREE.WebGLRenderer;
    controls: OrbitControls;
    modelGroup: THREE.Group;
    modelMesh: THREE.Mesh;
    layerGroup: THREE.Group;
    boundsBox: THREE.LineSegments;
    bedMesh: THREE.Mesh;
    voxelGhost: THREE.Mesh;
    voxelPickGroup: THREE.Group;
    resetCamera: () => void;
  } | null>(null);

  const voxelCbRef = useRef(voxelInteraction);
  voxelCbRef.current = voxelInteraction;

  const totalLayers = preview?.layers.length ?? 0;

  useEffect(() => {
    if (preview && preview.layers.length > 0) {
      setMaxVisibleLayer(preview.layers.length);
      setIsPlaying(false);
    }
  }, [preview]);

  useEffect(() => {
    if (!isPlaying || !preview || totalLayers === 0) return;
    const id = window.setInterval(() => {
      setMaxVisibleLayer((cur) => {
        if (cur >= totalLayers) {
          setIsPlaying(false);
          return totalLayers;
        }
        return cur + 1;
      });
    }, Math.max(25, Math.min(140, Math.round(3800 / totalLayers))));
    return () => window.clearInterval(id);
  }, [isPlaying, preview, totalLayers]);

  // Initialize Three.js scene once
  useEffect(() => {
    const host = containerRef.current;
    if (!host) return;

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
    } catch {
      setWebglError(true);
      return;
    }

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;
    renderer.setSize(host.clientWidth || 640, host.clientHeight || 420);
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();

    const camera = new THREE.PerspectiveCamera(38, (host.clientWidth || 640) / (host.clientHeight || 420), 1, 1000);
    const defaultPos = new THREE.Vector3(108, 92, 138);
    camera.position.copy(defaultPos);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, 22, 0);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 40;
    controls.maxDistance = 320;
    controls.maxPolarAngle = Math.PI * 0.495;
    controls.update();

    // Sunlit workshop lighting
    scene.add(new THREE.HemisphereLight('#fffaf0', '#d8c5a8', 1.15));
    const keyLight = new THREE.DirectionalLight('#fff6e8', 1.35);
    keyLight.position.set(80, 150, 110);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 20;
    keyLight.shadow.camera.far = 420;
    keyLight.shadow.camera.left = -80;
    keyLight.shadow.camera.right = 80;
    keyLight.shadow.camera.top = 100;
    keyLight.shadow.camera.bottom = -80;
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight('#cceeea', 0.65);
    rimLight.position.set(-90, 70, -80);
    scene.add(rimLight);

    // Entina Tina 2 Plus v3 magnetic PEI build plate (100 x 110 mm)
    const plateTex = createPeiPlateTexture();
    const bedGeo = new THREE.BoxGeometry(TINA2_PLUS_SPECS.bedX, 3, TINA2_PLUS_SPECS.bedY);
    const sideMat = new THREE.MeshStandardMaterial({ color: '#424856', roughness: 0.7, metalness: 0.2 });
    const topMat = new THREE.MeshStandardMaterial({ map: plateTex, roughness: 0.55, metalness: 0.08 });
    const bedMesh = new THREE.Mesh(bedGeo, [sideMat, sideMat, topMat, sideMat, sideMat, sideMat]);
    bedMesh.position.set(0, -1.5, 0);
    bedMesh.receiveShadow = true;
    scene.add(bedMesh);

    // Subtle build-volume guide box (100 x 100 x 110 mm)
    const volGeo = new THREE.BoxGeometry(TINA2_PLUS_SPECS.bedX, TINA2_PLUS_SPECS.bedZ, TINA2_PLUS_SPECS.bedY);
    const volEdges = new THREE.EdgesGeometry(volGeo);
    volGeo.dispose();
    const boundsBox = new THREE.LineSegments(
      volEdges,
      new THREE.LineBasicMaterial({ color: '#a8967a', transparent: true, opacity: 0.35 }),
    );
    boundsBox.position.set(0, TINA2_PLUS_SPECS.bedZ / 2, 0);
    scene.add(boundsBox);

    // Model group & mesh
    const modelGroup = new THREE.Group();
    const modelMat = new THREE.MeshStandardMaterial({
      color: filamentColor,
      roughness: 0.38,
      metalness: 0.05,
    });
    const modelMesh = new THREE.Mesh(new THREE.BufferGeometry(), modelMat);
    modelMesh.castShadow = true;
    modelMesh.receiveShadow = true;
    modelGroup.add(modelMesh);
    scene.add(modelGroup);

    // Layer preview toolpath group
    const layerGroup = new THREE.Group();
    scene.add(layerGroup);

    // Interactive voxel helpers
    const voxelPickGroup = new THREE.Group();
    scene.add(voxelPickGroup);
    const voxelGhost = new THREE.Mesh(
      new THREE.BoxGeometry(5, 5, 5),
      new THREE.MeshBasicMaterial({ color: '#0b8a89', transparent: true, opacity: 0.42, depthWrite: false }),
    );
    voxelGhost.visible = false;
    scene.add(voxelGhost);

    const resetCamera = () => {
      camera.position.copy(defaultPos);
      controls.target.set(0, 22, 0);
      controls.update();
    };

    sceneRef.current = {
      scene,
      camera,
      renderer,
      controls,
      modelGroup,
      modelMesh,
      layerGroup,
      boundsBox,
      bedMesh,
      voxelGhost,
      voxelPickGroup,
      resetCamera,
    };

    // Raycasting for interactive Voxel taps
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downX = 0;
    let downY = 0;

    const getVoxelHit = (ev: PointerEvent): { coord: Vec3; mode: 'add' | 'erase' } | null => {
      const vi = voxelCbRef.current;
      if (!vi.active) return null;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);

      const targets: THREE.Object3D[] = [...voxelPickGroup.children, bedMesh];
      const hits = raycaster.intersectObjects(targets, false);
      if (hits.length === 0) return null;
      const hit = hits[0];
      const s = vi.voxelSize;
      if (hit.object === bedMesh) {
        if (vi.tool === 'erase') return null;
        const gx = Math.round(hit.point.x / s);
        const gz = Math.round(hit.point.z / s);
        return { coord: [Math.max(-9, Math.min(9, gx)), 0, Math.max(-9, Math.min(9, gz))], mode: 'add' };
      }
      const base = hit.object.userData.coord as Vec3;
      if (vi.tool === 'erase') {
        return { coord: base, mode: 'erase' };
      }
      const n = hit.face?.normal ?? new THREE.Vector3(0, 1, 0);
      const next: Vec3 = [
        Math.max(-9, Math.min(9, base[0] + Math.round(n.x))),
        Math.max(0, Math.min(16, base[1] + Math.round(n.y))),
        Math.max(-9, Math.min(9, base[2] + Math.round(n.z))),
      ];
      return { coord: next, mode: 'add' };
    };

    const onPointerDown = (e: PointerEvent) => {
      downX = e.clientX;
      downY = e.clientY;
    };
    const onPointerMove = (e: PointerEvent) => {
      const vi = voxelCbRef.current;
      if (!vi.active) {
        voxelGhost.visible = false;
        return;
      }
      const hit = getVoxelHit(e);
      if (!hit) {
        voxelGhost.visible = false;
        return;
      }
      voxelGhost.scale.setScalar(vi.voxelSize / 5);
      voxelGhost.position.set(hit.coord[0] * vi.voxelSize, hit.coord[1] * vi.voxelSize + vi.voxelSize / 2, hit.coord[2] * vi.voxelSize);
      (voxelGhost.material as THREE.MeshBasicMaterial).color.set(hit.mode === 'erase' ? '#e84855' : '#0b8a89');
      voxelGhost.visible = true;
    };
    const onPointerUp = (e: PointerEvent) => {
      if (!voxelCbRef.current.active) return;
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 6) return; // orbit drag
      const hit = getVoxelHit(e);
      if (hit) voxelCbRef.current.onToggleVoxel(hit.coord, hit.mode);
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    const ro = new ResizeObserver(() => {
      const w = host.clientWidth || 640;
      const h = host.clientHeight || 420;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    });
    ro.observe(host);

    let rafId = 0;
    const loop = () => {
      rafId = requestAnimationFrame(loop);
      controls.update();
      renderer.render(scene, camera);
    };
    loop();

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      controls.dispose();
      plateTex.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === host) host.removeChild(renderer.domElement);
      sceneRef.current = null;
    };
  }, []);

  // Update model geometry, color, scale, rotation, and visibility
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    const mat = ctx.modelMesh.material as THREE.MeshStandardMaterial;
    mat.color.set(filamentColor);

    if (geometry) {
      ctx.modelMesh.geometry = geometry;
      ctx.modelMesh.scale.setScalar(scale);
      // Match printer Z-up yaw rotation around vertical Y axis
      ctx.modelMesh.rotation.set(0, (rotationZ * Math.PI) / 180, 0);
      ctx.modelMesh.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(ctx.modelMesh);
      ctx.modelMesh.position.y -= box.min.y;
    }

    ctx.modelGroup.visible = viewMode === 'solid' && Boolean(geometry);
    const bMat = ctx.boundsBox.material as THREE.LineBasicMaterial;
    bMat.color.set(fitsBed ? '#a8967a' : '#e84855');
    bMat.opacity = fitsBed ? 0.35 : 0.85;
  }, [geometry, filamentColor, scale, rotationZ, viewMode, fitsBed]);

  // Populate invisible voxel pick boxes when voxel mode is active
  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    const grp = ctx.voxelPickGroup;
    while (grp.children.length > 0) {
      const child = grp.children.pop() as THREE.Mesh;
      child.geometry.dispose();
    }
    if (!voxelInteraction.active || viewMode !== 'solid') {
      ctx.voxelGhost.visible = false;
      return;
    }
    const s = voxelInteraction.voxelSize;
    const pickMat = new THREE.MeshBasicMaterial({ visible: false });
    const sharedGeo = new THREE.BoxGeometry(s, s, s);
    for (const v of voxelInteraction.voxels) {
      const m = new THREE.Mesh(sharedGeo, pickMat);
      m.position.set(v[0] * s, v[1] * s + s / 2, v[2] * s);
      m.userData.coord = v;
      grp.add(m);
    }
  }, [voxelInteraction.active, voxelInteraction.voxels, voxelInteraction.voxelSize, viewMode]);

  // Pre-build color-coded 3D layer preview toolpaths ONCE per slice preview
  const layerBundle = useMemo(() => {
    if (!preview || preview.layers.length === 0) return null;
    const wallsPts: number[] = [];
    const infillPts: number[] = [];
    const supportPts: number[] = [];
    const brimPts: number[] = [];

    const wallsCounts: number[] = [];
    const infillCounts: number[] = [];
    const supportCounts: number[] = [];
    const brimCounts: number[] = [];

    const pushSegs = (arr: number[], z: number, target: number[]) => {
      for (let j = 0; j < arr.length; j += 4) {
        const p0 = printerToThree(arr[j], arr[j + 1], z);
        const p1 = printerToThree(arr[j + 2], arr[j + 3], z);
        target.push(p0[0], p0[1], p0[2], p1[0], p1[1], p1[2]);
      }
    };

    for (let i = 0; i < preview.layers.length; i++) {
      const l = preview.layers[i];
      pushSegs(l.walls, l.z, wallsPts);
      pushSegs(l.infill, l.z, infillPts);
      pushSegs(l.support, l.z, supportPts);
      pushSegs(l.brim, l.z, brimPts);
      wallsCounts.push(wallsPts.length / 3);
      infillCounts.push(infillPts.length / 3);
      supportCounts.push(supportPts.length / 3);
      brimCounts.push(brimPts.length / 3);
    }

    const buildBuf = (pts: number[]) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      return g;
    };

    return {
      walls: { geo: buildBuf(wallsPts), counts: wallsCounts },
      infill: { geo: buildBuf(infillPts), counts: infillCounts },
      support: { geo: buildBuf(supportPts), counts: supportCounts },
      brim: { geo: buildBuf(brimPts), counts: brimCounts },
    };
  }, [preview]);

  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    const grp = ctx.layerGroup;
    while (grp.children.length > 0) {
      const child = grp.children.pop() as THREE.LineSegments;
      (child.material as THREE.Material).dispose();
    }
    grp.visible = viewMode === 'layers' && Boolean(layerBundle);
    if (!layerBundle) return;

    const addLines = (geo: THREE.BufferGeometry, color: string, opacity = 0.95) => {
      if (geo.getAttribute('position').count === 0) return;
      const lines = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity }));
      lines.frustumCulled = false;
      grp.add(lines);
    };
    addLines(layerBundle.walls.geo, '#e84855', 0.96);
    addLines(layerBundle.infill.geo, '#f59e0b', 0.68);
    addLines(layerBundle.support.geo, '#8b5cf6', 0.7);
    addLines(layerBundle.brim.geo, '#0d8c63', 0.85);

    return () => {
      while (grp.children.length > 0) {
        const child = grp.children.pop() as THREE.LineSegments;
        (child.material as THREE.Material).dispose();
      }
      layerBundle.walls.geo.dispose();
      layerBundle.infill.geo.dispose();
      layerBundle.support.geo.dispose();
      layerBundle.brim.geo.dispose();
    };
  }, [layerBundle]);

  useEffect(() => {
    const ctx = sceneRef.current;
    if (!ctx) return;
    ctx.layerGroup.visible = viewMode === 'layers' && Boolean(layerBundle);
    if (!layerBundle) return;
    const idx = Math.max(0, Math.min(maxVisibleLayer, layerBundle.walls.counts.length) - 1);
    layerBundle.walls.geo.setDrawRange(0, layerBundle.walls.counts[idx] ?? 0);
    layerBundle.infill.geo.setDrawRange(0, layerBundle.infill.counts[idx] ?? 0);
    layerBundle.support.geo.setDrawRange(0, layerBundle.support.counts[idx] ?? 0);
    layerBundle.brim.geo.setDrawRange(0, layerBundle.brim.counts[idx] ?? 0);
  }, [layerBundle, maxVisibleLayer, viewMode]);

  return (
    <section className={`card viewport-card${kidMode ? ' viewport-card--kid' : ''}`} aria-label="3D build plate preview">
      <div className="viewport-stage" ref={containerRef}>
        {webglError && (
          <div style={{ padding: '2rem', textAlign: 'center' }}>
            <h2>3D preview needs WebGL</h2>
            <p className="field-hint">Your model is still ready to slice and send to the Tina 2 Plus v3!</p>
          </div>
        )}

        <div className="viewport-top-overlay">
          <div className="viewport-pill">
            <Box size={16} aria-hidden="true" />
            <span>{modelTitle}</span>
          </div>

          {!kidMode ? (
            <div className="viewport-pill" role="group" aria-label="Preview mode">
              <button
                type="button"
                className={`btn btn-soft ${viewMode === 'solid' ? 'active' : ''}`}
                style={{ minHeight: 34, padding: '0.2rem 0.65rem', fontSize: '0.8rem' }}
                onClick={() => onViewModeChange('solid')}
              >
                <Box size={14} aria-hidden="true" /> 3D
              </button>
              <button
                type="button"
                className={`btn btn-soft ${viewMode === 'layers' ? 'active' : ''}`}
                style={{ minHeight: 34, padding: '0.2rem 0.65rem', fontSize: '0.8rem' }}
                disabled={!preview}
                onClick={() => onViewModeChange('layers')}
              >
                <Layers size={14} aria-hidden="true" /> Layers
              </button>
            </div>
          ) : viewMode === 'layers' ? (
            <div className="viewport-pill">
              <button
                type="button"
                className="btn btn-teal"
                style={{ minHeight: 34, padding: '0.2rem 0.75rem', fontSize: '0.82rem' }}
                onClick={() => onViewModeChange('solid')}
              >
                <Box size={14} aria-hidden="true" /> Back to 3D
              </button>
            </div>
          ) : null}
        </div>

        {aiJob?.status === 'running' && (() => {
          const modelName = aiJob.model || aiJob.engine || 'AI';
          const sec = (Math.max(0, aiJob.elapsedMs) / 1000).toFixed(1);
          const meshing = aiJob.phase === 'meshing';
          const headline = meshing ? `Blending your clay model… ${sec}s` : aiJob.phase === 'streaming'
            ? `Sculpting blueprint with ${modelName}… ${sec}s`
            : aiJob.phase === 'parsing'
              ? `Checking geometry… ${sec}s`
              : aiJob.phase === 'thinking'
                ? `Thinking with ${modelName}… ${sec}s`
                : `Connecting to ${modelName}… ${sec}s`;
          const thoughtLines = aiJob.thoughtText
            .replace(/\*\*/g, '')
            .replace(/__/g, '')
            .split(/\n+/)
            .map((s) => s.trim())
            .filter(Boolean);
          const sub = meshing ? 'Smoothing the surface and checking the base…' : thoughtLines[thoughtLines.length - 1]
            || (aiJob.outputChars > 0
              ? `Streaming 3D model (${aiJob.outputChars} chars)…`
              : 'Waiting for first response from API…');
          return (
            <div className="viewport-thinking-banner" role="status" aria-live="polite">
              <span className="thinking-pulse" style={{ width: 28, height: 28 }} aria-hidden="true">
                <Sparkles size={14} className="thinking-spin" />
              </span>
              <div className="viewport-thinking-text">
                <span className="thinking-title" style={{ fontSize: '0.84rem' }}>{headline}</span>
                <span className="viewport-thinking-sub">{sub}</span>
              </div>
            </div>
          );
        })()}
      </div>

      {viewMode === 'layers' && preview && totalLayers > 0 && (
        <div className="layer-scrubber">
          <div className="card-header">
            <button
              type="button"
              className="btn btn-soft"
              style={{ minHeight: 36 }}
              onClick={() => {
                if (maxVisibleLayer >= totalLayers) setMaxVisibleLayer(1);
                setIsPlaying((p) => !p);
              }}
            >
              {isPlaying ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
              {isPlaying ? 'Pause' : 'Play build'}
            </button>
            <span className="mono" style={{ fontSize: '0.86rem', fontWeight: 700 }}>
              Layer {Math.min(maxVisibleLayer, totalLayers)} / {totalLayers}
              {' '}({preview.layers[Math.min(maxVisibleLayer, totalLayers) - 1]?.z.toFixed(1)} mm)
            </span>
          </div>
          <label htmlFor="layer-slider" className="visually-hidden">Visible layer</label>
          <input
            id="layer-slider"
            type="range"
            min={1}
            max={totalLayers}
            value={Math.min(maxVisibleLayer, totalLayers)}
            onChange={(e) => {
              setIsPlaying(false);
              setMaxVisibleLayer(Number(e.target.value));
            }}
          />
          <div className="layer-legend">
            <span><i className="legend-dot" style={{ background: '#e84855' }} />Walls</span>
            <span><i className="legend-dot" style={{ background: '#f59e0b' }} />Infill / Skin</span>
            <span><i className="legend-dot" style={{ background: '#0d8c63' }} />Skirt / Brim</span>
            <span><i className="legend-dot" style={{ background: '#8b5cf6' }} />Supports</span>
          </div>
        </div>
      )}

      <div className="swatch-row">
        {!kidMode && (
          <span style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--ink-muted)' }}>
            Filament Preview:
          </span>
        )}
        <div className="swatches" role="group" aria-label="Filament color preview">
          {FILAMENT_COLORS.map((c) => (
            <button
              key={c.hex}
              type="button"
              className="swatch"
              style={{ background: c.hex }}
              aria-label={`Preview in ${c.name}`}
              aria-pressed={filamentColor.toLowerCase() === c.hex.toLowerCase()}
              title={c.name}
              onClick={() => onColorChange(c.hex)}
            />
          ))}
        </div>
      </div>

      {kidMode ? (
        !fitsBed && (
          <div className="kid-fit-banner">
            <span>This toy is a little too big!</span>
            <button type="button" className="btn btn-teal" onClick={onAutoFit}>
              <Maximize2 size={16} aria-hidden="true" /> Make It Fit!
            </button>
          </div>
        )
      ) : (
        <div className="transform-bar">
          <button type="button" className="btn btn-soft" onClick={onCenter}>
            <Crosshair size={15} aria-hidden="true" /> Center
          </button>
          <button type="button" className="btn btn-soft" onClick={onAutoFit}>
            <Maximize2 size={15} aria-hidden="true" /> Auto-Fit
          </button>
          <button type="button" className="btn btn-soft" onClick={onRotate90}>
            <RotateCw size={15} aria-hidden="true" /> Turn 90°
          </button>
          <button type="button" className="btn btn-soft" onClick={() => sceneRef.current?.resetCamera()}>
            <Scan size={15} aria-hidden="true" /> Reset View
          </button>

          <div className="scale-inline">
            <label htmlFor="model-scale">Size {Math.round(scale * 100)}%</label>
            <input
              id="model-scale"
              type="range"
              min={0.25}
              max={2.0}
              step={0.05}
              value={scale}
              style={{ width: 92 }}
              onChange={(e) => onScaleChange(Number(e.target.value))}
            />
          </div>
        </div>
      )}
    </section>
  );
}
