"use client";

import { Grid } from "@react-three/drei";
import { Canvas, useFrame } from "@react-three/fiber";
import { Bloom, EffectComposer, Vignette } from "@react-three/postprocessing";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import * as THREE from "three";
import { rowStyle } from "@/game/row-style";
import type { Frame, PlayerState, Point, Snapshot } from "@/game/contracts";

const amber = new THREE.Color("#ffb547");
const green = new THREE.Color("#3ecf8e");
const white = new THREE.Color("#d9fff4");
const pink = new THREE.Color("#ff7ab6");
const red = new THREE.Color("#ff4b2b");
const blue = new THREE.Color("#7cc4ff");

const particleSlots = 1_400;
const lineSlots = 192;
const beamLifetime = 0.47;
const beamGeometry = new THREE.CylinderGeometry(1, 1, 1, 6);
const worldUp = new THREE.Vector3(0, 1, 0);
const capacity = 100;
const columns = new THREE.CylinderGeometry(0.57, 0.86, 1, 6);
const tops = new THREE.CylinderGeometry(0.68, 0.78, 0.13, 6);
const shieldGeometry = new THREE.IcosahedronGeometry(1, 1);
const scorchGeometry = new THREE.RingGeometry(0.81, 0.99, 6).rotateX(-Math.PI / 2);

type Motion = {
  player: PlayerState;
  x: number;
  z: number;
  height: number;
  flash: number;
  paint: THREE.Color;
  fromX: number;
  fromZ: number;
  moveAt: number;
};

type Burst = { x: number; z: number; y: number; vx: number; vy: number; vz: number; born: number; color: THREE.Color };
type Wreck = { x: number; z: number; height: number; born: number; color: THREE.Color };
type Ray = { from: THREE.Vector3; to: THREE.Vector3; born: number; color: THREE.Color };

function height(hp: number) {
  return 2 + hp * 0.09;
}

function bolt(a: Point, b: Point, now: number, color: THREE.Color, y = 4): Ray {
  return { from: new THREE.Vector3(a.x, y, a.y), to: new THREE.Vector3(b.x, y, b.y), born: now, color };
}

function ArenaGeometry({ snapshot, frame, labels }: {
  snapshot: Snapshot;
  frame: Frame | null;
  labels: RefObject<Map<string, HTMLDivElement>>;
}) {
  const body = useRef<THREE.InstancedMesh>(null!);
  const cap = useRef<THREE.InstancedMesh>(null!);
  const shields = useRef<THREE.InstancedMesh>(null!);
  const scorch = useRef<THREE.InstancedMesh>(null!);
  const storm = useRef<THREE.Group>(null!);
  const particles = useRef<THREE.Points>(null!);
  const lines = useRef<THREE.LineSegments>(null!);
  const beams = useRef<THREE.InstancedMesh>(null!);
  const beamDirection = useMemo(() => new THREE.Vector3(), []);
  const motions = useRef(new Map<string, Motion>());
  const bursts = useRef<Burst[]>([]);
  const rays = useRef<Ray[]>([]);
  const wrecks = useRef<Wreck[]>([]);
  const recent = useRef<Frame | null>(null);
  const shake = useRef(0);
  const sceneClock = useRef(0);
  const authoritativeClock = useRef({ timestamp: 0, receivedAt: 0 });
  const scratch = useMemo(() => new THREE.Object3D(), []);
  const shade = useMemo(() => new THREE.Color(), []);
  const labelPoint = useMemo(() => new THREE.Vector3(), []);
  const cameraFocus = useMemo(() => new THREE.Vector3(), []);
  const buffers = useMemo(() => ({
    sparks: new Float32Array(particleSlots * 3),
    sparkColors: new Float32Array(particleSlots * 3),
    segments: new Float32Array(lineSlots * 6),
    segmentColors: new Float32Array(lineSlots * 6),
  }), []);

  useLayoutEffect(() => {
    authoritativeClock.current = { timestamp: Date.parse(snapshot.serverTime), receivedAt: performance.now() };
    const now = sceneClock.current;
    const positions = new Map([...motions.current].map(([id, motion]) => [id, motion.player.position]));
    for (const player of snapshot.players) {
      positions.set(player.id, player.position);
      const previous = motions.current.get(player.id);
      if (previous) {
        if (player.position.x !== previous.player.position.x || player.position.y !== previous.player.position.y) {
          previous.fromX = previous.x;
          previous.fromZ = previous.z;
          previous.moveAt = now;
        }
        if (player.character !== previous.player.character) {
          previous.paint.set(rowStyle(player.id, player.character).color);
        }
        previous.player = player;
      }
      else motions.current.set(player.id, {
        player, x: player.position.x, z: player.position.y,
        fromX: player.position.x, fromZ: player.position.y, moveAt: now, height: height(player.hp), flash: -10, paint: new THREE.Color(rowStyle(player.id, player.character).color),
      });
    }

    const effects = frame && recent.current !== frame ? frame.effects : [];
    recent.current = frame;
    for (const effect of effects) {
      if (effect.kind === "shot") {
        const from = positions.get(effect.playerId);
        const to = effect.targetId ? positions.get(effect.targetId) : undefined;
        if (effect.targetId && motions.current.has(effect.targetId)) {
          motions.current.get(effect.targetId)!.flash = now;
        }
        if (from && to) {
          const color = effect.blocked ? blue : red;
          rays.current.push(bolt(from, to, now, color));
          for (let index = 0; index < 12; index++) {
            const angle = index * Math.PI * 2 / 12;
            bursts.current.push({
              x: to.x, z: to.y, y: 4,
              vx: Math.cos(angle) * 5, vz: Math.sin(angle) * 5, vy: 2 + index % 4,
              born: now, color: index % 3 ? color : white,
            });
          }
          shake.current = Math.max(shake.current, effect.blocked ? 0.18 : 0.3);
        }
      } else if (effect.kind === "allied" || effect.kind === "betrayed") {
        const from = positions.get(effect.playerId);
        const to = positions.get(effect.partnerId);
        if (from && to) rays.current.push(bolt(from, to, now, effect.kind === "allied" ? pink : red));
      } else if (effect.kind === "eliminated") {
        shake.current = Math.min(1.9, shake.current + 0.65);
        const color = effect.cause === "cascade" ? pink : effect.cause === "storm" ? red : amber;
        wrecks.current.push({
          x: effect.position.x, z: effect.position.y,
          height: motions.current.get(effect.playerId)?.height ?? 5, born: now, color,
        });
        for (let index = 0; index < 44; index++) {
          const angle = index * 2.39996;
          const energy = 2 + Math.random() * 13;
          bursts.current.push({
            x: effect.position.x, z: effect.position.y,
            y: 0.2 + Math.random() * 9,
            vx: Math.cos(angle) * energy, vz: Math.sin(angle) * energy,
            vy: 3 + Math.random() * 12, born: now, color: index % 4 ? color : white,
          });
        }
      } else if (effect.kind === "winner") {
        const position = positions.get(effect.playerId);
        if (!position) continue;
        for (let index = 0; index < 180; index++) {
          const angle = index * 2.39996;
          const energy = 1 + Math.random() * 17;
          bursts.current.push({
            x: position.x, z: position.y, y: Math.random() * 11,
            vx: Math.cos(angle) * energy, vz: Math.sin(angle) * energy, vy: 7 + Math.random() * 17,
            born: now, color: index % 3 ? green : white,
          });
        }
      }
    }
    const living = new Set(snapshot.players.map(({ id }) => id));
    for (const id of motions.current.keys()) {
      if (!living.has(id)) motions.current.delete(id);
    }
  }, [frame, snapshot]);

  useFrame(({ clock, camera, size }, delta) => {
    const now = clock.elapsedTime;
    sceneClock.current = now;
    const epoch = authoritativeClock.current.timestamp + performance.now() - authoritativeClock.current.receivedAt;
    const factor = 1 - Math.exp(-delta * 10);
    const radius = snapshot.match.stormRadius;
    const motionShake = shake.current;
    shake.current = THREE.MathUtils.damp(motionShake, 0, 6, delta);
    let row = 0;
    let shieldRow = 0;
    for (const motion of motions.current.values()) {
      const { player } = motion;
      const movement = Math.min(1, (now - motion.moveAt) / 0.19);
      motion.x = THREE.MathUtils.lerp(motion.fromX, player.position.x, movement);
      motion.z = THREE.MathUtils.lerp(motion.fromZ, player.position.y, movement);
      motion.height = THREE.MathUtils.lerp(motion.height, height(player.hp), factor);
      const pulse = Math.sin(now * 24 + row) * 0.5 + 0.5;
      const isCharging = Boolean(player.chargingSince);
      const flash = Math.max(0, 1 - (now - motion.flash) * 3.5);
      const color = player.hp <= 25 ? red : player.hp <= 55 ? amber : motion.paint;
      shade.copy(player.allyId ? pink : color).lerp(white, Math.max(flash, isCharging ? pulse * 0.55 : 0));
      if (snapshot.match.bountyTargetId === player.id) shade.lerp(amber, 0.5 + pulse * 0.4);

      scratch.position.set(motion.x, motion.height * 0.5, motion.z);
      scratch.rotation.set(0, Math.PI / 6, 0);
      scratch.scale.set(1, motion.height, 1);
      scratch.updateMatrix();
      body.current.setMatrixAt(row, scratch.matrix);
      body.current.setColorAt(row, shade.multiplyScalar(1.15));

      scratch.position.y = motion.height;
      scratch.scale.set(1.08, 1, 1.08);
      scratch.updateMatrix();
      cap.current.setMatrixAt(row, scratch.matrix);
      cap.current.setColorAt(row, shade.copy(motion.paint).lerp(white, 0.32).multiplyScalar(2.1));

      if (player.shieldUntil && Date.parse(player.shieldUntil) > epoch) {
        scratch.position.y = motion.height * 0.5;
        scratch.rotation.y = now * 0.65;
        scratch.scale.set(2.25 + pulse * 0.15, motion.height * 0.64, 2.25 + pulse * 0.15);
        scratch.updateMatrix();
        shields.current.setMatrixAt(shieldRow++, scratch.matrix);
      }
      row++;
    }
    const liveCaps = row;
    let scorchRow = 0;
    wrecks.current = wrecks.current.filter((wreck) => now - wreck.born < 4).slice(-capacity);
    for (const wreck of wrecks.current) {
      const age = now - wreck.born;
      const progress = Math.min(1, age / 0.48);
      if (progress < 1 && row < capacity) {
        const fallingHeight = Math.max(0.02, wreck.height * (1 - progress ** 2));
        scratch.position.set(wreck.x, fallingHeight * 0.42, wreck.z);
        scratch.rotation.set(progress * 0.65, progress * 0.8, progress * 0.5);
        scratch.scale.set(1 - progress * 0.35, fallingHeight, 1 - progress * 0.35);
        scratch.updateMatrix();
        body.current.setMatrixAt(row, scratch.matrix);
        body.current.setColorAt(row++, shade.copy(wreck.color).multiplyScalar(1 - progress * 0.75));
      }
      scratch.position.set(wreck.x, 0.06, wreck.z);
      scratch.rotation.set(0, 0, 0);
      scratch.scale.setScalar(1 + Math.min(age, 1.3) * 0.46);
      scratch.updateMatrix();
      scorch.current.setMatrixAt(scorchRow, scratch.matrix);
      scorch.current.setColorAt(scorchRow++, shade.copy(wreck.color).multiplyScalar(Math.max(0, 0.8 - age * 0.18)));
    }
    body.current.count = row;
    cap.current.count = liveCaps;
    shields.current.count = shieldRow;
    scorch.current.count = scorchRow;
    for (const mesh of [body.current, cap.current, shields.current, scorch.current]) {
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }

    storm.current.scale.x = THREE.MathUtils.damp(storm.current.scale.x, Math.max(radius, 0.01), 7, delta);
    storm.current.scale.z = storm.current.scale.x;

    bursts.current = bursts.current.filter((particle) => now - particle.born < 1.6).slice(-particleSlots);
    for (const [index, particle] of bursts.current.entries()) {
      const age = now - particle.born;
      const offset = index * 3;
      buffers.sparks[offset] = particle.x + particle.vx * age;
      buffers.sparks[offset + 1] = Math.max(0.08, particle.y + particle.vy * age - 13 * age * age);
      buffers.sparks[offset + 2] = particle.z + particle.vz * age;
      shade.copy(particle.color).multiplyScalar(2.2 * (1 - age / 1.6)).toArray(buffers.sparkColors, offset);
    }
    particles.current.geometry.setDrawRange(0, bursts.current.length);
    particles.current.geometry.attributes.position.needsUpdate = true;
    particles.current.geometry.attributes.color.needsUpdate = true;

    rays.current = rays.current.filter((ray) => now - ray.born < beamLifetime).slice(-lineSlots);
    let beamIndex = 0;
    for (const ray of rays.current) {
      const fade = 1 - (now - ray.born) / beamLifetime;
      beamDirection.subVectors(ray.to, ray.from);
      const distance = beamDirection.length();
      if (distance === 0) continue;
      scratch.quaternion.setFromUnitVectors(worldUp, beamDirection.multiplyScalar(1 / distance));
      scratch.position.addVectors(ray.from, ray.to).multiplyScalar(0.5);
      scratch.scale.set(0.18 * fade, distance, 0.18 * fade);
      scratch.updateMatrix();
      beams.current.setMatrixAt(beamIndex, scratch.matrix);
      beams.current.setColorAt(beamIndex++, shade.copy(ray.color).multiplyScalar(1.4 + fade * 2));
    }
    beams.current.count = beamIndex;
    beams.current.instanceMatrix.needsUpdate = true;
    if (beams.current.instanceColor) beams.current.instanceColor.needsUpdate = true;

    let segment = 0;
    if (segment < lineSlots) {
      for (const { player, x, z } of motions.current.values()) {
        if (segment >= lineSlots) break;
        if (!player.allyId || player.id >= player.allyId) continue;
        const partner = motions.current.get(player.allyId);
        if (!partner) continue;
        const offset = segment++ * 6;
        buffers.segments.set([x, 1.5, z, partner.x, 1.5, partner.z], offset);
        shade.copy(pink).multiplyScalar(0.65 + 0.25 * Math.sin(now * 5));
        shade.toArray(buffers.segmentColors, offset);
        shade.toArray(buffers.segmentColors, offset + 3);
      }
    }
    lines.current.geometry.setDrawRange(0, segment * 2);
    lines.current.geometry.attributes.position.needsUpdate = true;
    lines.current.geometry.attributes.color.needsUpdate = true;

    const winner = snapshot.match.winnerId ? motions.current.get(snapshot.match.winnerId) : undefined;
    const orbit = now * (winner ? 0.12 : 0.036) + 0.9;
    const distance = winner ? 27 : 61 + Math.sin(now * 0.11) * 3;
    const targetX = winner?.x ?? 0;
    const targetZ = winner?.z ?? 0;
    camera.position.x = THREE.MathUtils.damp(camera.position.x, targetX + Math.cos(orbit) * distance, 2, delta);
    camera.position.y = THREE.MathUtils.damp(camera.position.y, winner ? 16 : 45, 2, delta);
    camera.position.z = THREE.MathUtils.damp(camera.position.z, targetZ + Math.sin(orbit) * distance, 2, delta);
    cameraFocus.x = THREE.MathUtils.damp(cameraFocus.x, targetX, 2, delta);
    cameraFocus.z = THREE.MathUtils.damp(cameraFocus.z, targetZ, 2, delta);
    camera.lookAt(cameraFocus.x + Math.sin(now * 48) * motionShake, winner ? 5 : 0, cameraFocus.z);
    camera.updateMatrixWorld();

    for (const [id, element] of labels.current) {
      const motion = motions.current.get(id);
      if (!motion) continue;
      labelPoint.set(motion.x, motion.height + 1, motion.z).project(camera);
      element.style.visibility = labelPoint.z < 1 && Math.abs(labelPoint.x) < 1 && Math.abs(labelPoint.y) < 1
        ? "visible" : "hidden";
      element.style.transform = `translate3d(${(labelPoint.x + 1) * size.width / 2}px, ${(1 - labelPoint.y) * size.height / 2}px, 0) translate(-50%, -100%)`;
    }
  });

  return (
    <>
      <fog attach="fog" args={["#04060a", 76, 160]} />
      <ambientLight intensity={1.2} />
      <directionalLight position={[12, 22, -12]} color="#a3ffdb" intensity={1.5} />
      <mesh rotation-x={-Math.PI / 2} position-y={-0.12}>
        <circleGeometry args={[32, 128]} />
        <meshStandardMaterial color="#0c1715" metalness={0.52} roughness={0.73} />
      </mesh>
      <Grid
        args={[128, 128]} cellSize={1.5} sectionSize={7.5} cellThickness={0.38}
        sectionThickness={0.8} cellColor="#173823" sectionColor="#316345" fadeDistance={85}
        fadeStrength={1.7} position={[0, -0.07, 0]}
      />
      {[8, 16, 24, 32, 35].map((radius) => (
        <mesh key={radius} rotation-x={-Math.PI / 2} position-y={0.03}>
          <ringGeometry args={[radius - 0.035, radius, 128]} />
          <meshBasicMaterial color={radius === 32 ? "#3ecf8e" : "#365348"} opacity={radius === 32 ? 0.68 : 0.42} transparent />
        </mesh>
      ))}
      <group ref={storm} scale={[32, 1, 32]}>
        <mesh rotation-x={-Math.PI / 2} position-y={0.2}>
          <torusGeometry args={[1, 0.006, 8, 144]} />
          <meshBasicMaterial color={[3, 0.28, 0.1]} toneMapped={false} />
        </mesh>
        <mesh position-y={1.7}>
          <cylinderGeometry args={[1, 1, 3.4, 128, 1, true]} />
          <meshBasicMaterial color="#ff4b2b" side={THREE.DoubleSide} opacity={0.12} transparent depthWrite={false} />
        </mesh>
      </group>
      <instancedMesh ref={body} args={[columns, undefined, capacity]} frustumCulled={false}>
        <meshStandardMaterial metalness={0.27} roughness={0.37} />
      </instancedMesh>
      <instancedMesh ref={cap} args={[tops, undefined, capacity]} frustumCulled={false}>
        <meshBasicMaterial toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={scorch} args={[scorchGeometry, undefined, capacity]} frustumCulled={false}>
        <meshBasicMaterial toneMapped={false} />
      </instancedMesh>
      <instancedMesh ref={shields} args={[shieldGeometry, undefined, capacity]} frustumCulled={false}>
        <meshBasicMaterial color="#7cc4ff" wireframe transparent opacity={0.48} depthWrite={false} />
      </instancedMesh>
      <points ref={particles} frustumCulled={false}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[buffers.sparks, 3]} />
          <bufferAttribute attach="attributes-color" args={[buffers.sparkColors, 3]} />
        </bufferGeometry>
        <pointsMaterial size={0.34} vertexColors transparent depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} />
      </points>
      <instancedMesh ref={beams} args={[beamGeometry, undefined, lineSlots]} count={0} frustumCulled={false}>
        <meshBasicMaterial toneMapped={false} />
      </instancedMesh>
      <lineSegments ref={lines} frustumCulled={false}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[buffers.segments, 3]} />
          <bufferAttribute attach="attributes-color" args={[buffers.segmentColors, 3]} />
        </bufferGeometry>
        <lineBasicMaterial vertexColors toneMapped={false} transparent blending={THREE.AdditiveBlending} />
      </lineSegments>
    </>
  );
}

export function ArenaScene({ snapshot, frame }: { snapshot: Snapshot; frame: Frame | null }) {
  const labels = useRef(new Map<string, HTMLDivElement>());
  const [webgl, setWebgl] = useState<boolean | null>(null);
  useEffect(() => {
    const probe = document.createElement("canvas").getContext("webgl2");
    setWebgl(Boolean(probe));
    probe?.getExtension("WEBGL_lose_context")?.loseContext();
  }, []);

  if (webgl === null) return null;
  if (!webgl) return <PlanarArena snapshot={snapshot} />;
  return (
    <>
    <Canvas dpr={[1, 1.5]} camera={{ position: [39, 45, 48], fov: 48, near: 0.1, far: 170 }} gl={{ antialias: false, alpha: true }}>
      <ArenaGeometry snapshot={snapshot} frame={frame} labels={labels} />
      <EffectComposer multisampling={0}>
        <Bloom luminanceThreshold={0.66} luminanceSmoothing={0.3} intensity={0.92} mipmapBlur />
        <Vignette eskil={false} offset={0.3} darkness={0.7} />
      </EffectComposer>
    </Canvas>
    <div className="arena-label-layer" aria-hidden="true">
      {snapshot.players.map((player) => {
        const style = rowStyle(player.id, player.character);
        return <div key={player.id} className="arena-player-label" ref={(element) => {
          if (element) labels.current.set(player.id, element);
          else labels.current.delete(player.id);
        }}><span style={{ color: style.color }}>{style.symbol}</span> {player.name}</div>;
      })}
    </div>
    </>
  );
}

function PlanarArena({ snapshot }: { snapshot: Snapshot }) {
  return (
    <div className="arena-planar" aria-label="Overhead arena">
      <div className="arena-planar-storm" style={{ width: `${snapshot.match.stormRadius / 32 * 100}%` }} />
      {snapshot.players.map((player) => (
        <div
          className="arena-planar-player"
          key={player.id}
          title={player.name}
          style={{
            left: `${(player.position.x + 32) / 64 * 100}%`,
            top: `${(player.position.y + 32) / 64 * 100}%`,
            width: `${6 + player.hp * 0.11}px`,
            background: player.hp < 30 ? "var(--color-signal)" : player.allyId ? "var(--color-alliance)" : rowStyle(player.id, player.character).color,
          }}
        ><span className="arena-planar-name">{player.name}</span></div>
      ))}
    </div>
  );
}
