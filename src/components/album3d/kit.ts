import {
  CanvasTexture,
  ClampToEdgeWrapping,
  MeshBasicMaterial,
  type MeshBasicMaterialParameters,
  DirectionalLight,
  HemisphereLight,
  PMREMGenerator,
  RepeatWrapping,
  SRGBColorSpace,
  Texture,
  Vector3,
  type Camera,
  type Scene,
  type WebGLRenderer,
  type WebGLRenderTarget
} from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

/**
 * Pieces shared by the 3D site's scenes (the archive field, the cassette
 * study, the photographer carousel and the light table).
 */

/**
 * An image, decoded before it resolves: decode() runs off the main thread,
 * where a first draw of an undecoded image would decode it mid-frame.
 */
export function loadImage(src: string, preview?: HTMLImageElement): Promise<HTMLImageElement> {
  // The recent strip may already be painting this exact cover. Decoding
  // that element avoids starting a second request, even with a cold cache.
  const image = preview && (!preview.complete || preview.naturalWidth) ? preview : new Image();
  if (image !== preview) {
    image.decoding = "async";
    image.src = src;
  }
  return image.decode().then(
    () => image,
    // decode() can reject for an image that loaded and can still be drawn.
    (error) => (image.naturalWidth ? image : Promise.reject(error))
  );
}

export function fitText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  // The longest start that fits with an ellipsis, by halving rather than one
  // character at a time: labels are drawn on every album step.
  let fits = 1;
  let over = text.length;
  while (over - fits > 1) {
    const mid = (fits + over) >> 1;
    if (ctx.measureText(`${text.slice(0, mid)}…`).width > maxWidth) over = mid;
    else fits = mid;
  }
  return `${text.slice(0, fits)}…`;
}

/**
 * For photographs and posters: shown exactly as they are, without the
 * scene's lighting, reflections or tone mapping, which washed them out.
 */
export function imageMaterial(parameters: MeshBasicMaterialParameters = {}) {
  return new MeshBasicMaterial({ toneMapped: false, ...parameters });
}

export function makeTexture(canvas: HTMLCanvasElement, renderer: WebGLRenderer) {
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  return texture;
}

export function photoTexture(image: HTMLImageElement, renderer: WebGLRenderer, planeAspect: number) {
  const texture = new Texture(image);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  texture.wrapS = texture.wrapT = ClampToEdgeWrapping;
  // Cover crop onto the plane.
  const imageAspect = image.naturalWidth / Math.max(1, image.naturalHeight);
  if (imageAspect > planeAspect) {
    texture.repeat.set(planeAspect / imageAspect, 1);
    texture.offset.set((1 - texture.repeat.x) / 2, 0);
  } else {
    texture.repeat.set(1, imageAspect / planeAspect);
    texture.offset.set(0, (1 - texture.repeat.y) / 2);
  }
  texture.needsUpdate = true;
  return texture;
}

// All scenes on a renderer use the same room. Generating the lighting map
// involves several render passes, so keep one until the last scene leaves.
interface Studio {
  room: WebGLRenderTarget;
  keys: Map<Scene, DirectionalLight | null>;
  shadows: boolean;
}

const studios = new WeakMap<WebGLRenderer, Studio>();

function renderRoom(renderer: WebGLRenderer) {
  const pmrem = new PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  try {
    return pmrem.fromScene(room, 0.04);
  } finally {
    room.dispose();
    pmrem.dispose();
  }
}

export function setShadows(renderer: WebGLRenderer, on: boolean) {
  const studio = studios.get(renderer);
  if (!studio) return;
  studio.shadows = on;
  for (const key of studio.keys.values()) if (key) key.castShadow = on;
}

// Render targets lose their contents when the WebGL context is lost.
export function restoreLighting(renderer: WebGLRenderer) {
  const studio = studios.get(renderer);
  if (!studio) return;
  studio.room.dispose();
  studio.room = renderRoom(renderer);
  for (const scene of studio.keys.keys()) scene.environment = studio.room.texture;
}

export function addLighting(renderer: WebGLRenderer, scene: Scene, shadows: boolean) {
  const studio = studios.get(renderer) ?? {
    room: renderRoom(renderer),
    keys: new Map<Scene, DirectionalLight | null>(),
    shadows: true
  };
  studios.set(renderer, studio);
  scene.environment = studio.room.texture;
  scene.environmentIntensity = 0.48;
  const hemi = new HemisphereLight("#fffaf5", "#b4a18c", 0.65);
  const key = new DirectionalLight("#fff7ed", 1.4);
  key.position.set(-6, 14, -5);
  const fill = new DirectionalLight("#ffffff", 0.6);
  fill.position.set(7, 8, -10);
  if (shadows) {
    key.castShadow = studio.shadows;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.normalBias = 0.035;
    key.shadow.bias = -0.0003;
    Object.assign(key.shadow.camera, { left: -14, right: 14, top: 14, bottom: -14, near: 1, far: 80 });
  }
  scene.add(hemi, key, key.target, fill);
  studio.keys.set(scene, shadows ? key : null);
  return {
    hemi, key,
    dispose() {
      if (!studio.keys.delete(scene)) return;
      scene.environment = null;
      key.shadow.dispose();
      if (!studio.keys.size) {
        studios.delete(renderer);
        studio.room.dispose();
      }
    }
  };
}

/**
 * A ruled surface for the light table and the carousel floor: a fine grid
 * with registration ticks, tiled across the plane.
 */
export function gridTexture(renderer: WebGLRenderer, line: string, tick: string, background: string) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 256;
  const c = canvas.getContext("2d") as CanvasRenderingContext2D;
  c.fillStyle = background;
  c.fillRect(0, 0, 256, 256);
  c.strokeStyle = line;
  c.lineWidth = 1;
  for (let i = 0; i <= 256; i += 32) {
    c.beginPath();
    c.moveTo(i + 0.5, 0);
    c.lineTo(i + 0.5, 256);
    c.moveTo(0, i + 0.5);
    c.lineTo(256, i + 0.5);
    c.stroke();
  }
  c.strokeStyle = tick;
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(118, 128);
  c.lineTo(138, 128);
  c.moveTo(128, 118);
  c.lineTo(128, 138);
  c.stroke();
  const texture = makeTexture(canvas, renderer);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  return texture;
}

const pitchFrom = new Vector3();
const pitchTo = new Vector3();
/**
 * Where world point `to` lands on screen relative to `from`, in pixels (y
 * down) for a canvas `width` x `height` pixels: how a finger has to move to
 * carry a stage from one item to the next.
 */
export function screenStep(camera: Camera, from: Vector3, to: Vector3, width: number, height: number) {
  camera.updateMatrixWorld();
  pitchFrom.copy(from).project(camera);
  pitchTo.copy(to).project(camera);
  return { x: ((pitchTo.x - pitchFrom.x) * width) / 2, y: ((pitchFrom.y - pitchTo.y) * height) / 2 };
}

/** Screen pixels between two world points along `axis`, at least 8. */
export function screenPitch(camera: Camera, from: Vector3, to: Vector3, width: number, height: number, axis: "x" | "y") {
  const step = screenStep(camera, from, to, width, height);
  return Math.max(8, Math.abs(axis === "x" ? step.x : step.y));
}
