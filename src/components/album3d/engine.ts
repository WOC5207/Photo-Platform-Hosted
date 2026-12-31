import {
  ACESFilmicToneMapping,
  BoxGeometry,
  BufferAttribute,
  CanvasTexture,
  Color,
  CylinderGeometry,
  FramebufferTexture,
  Fog,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  MathUtils,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  type MeshBasicMaterial,
  OrthographicCamera,
  PCFShadowMap,
  PerspectiveCamera,
  PlaneGeometry,
  Raycaster,
  Scene,
  SRGBColorSpace,
  ShaderChunk,
  ShaderMaterial,
  Vector2,
  Vector3,
  WebGLRenderer
} from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { addLighting, fitText, imageMaterial, loadImage, makeTexture, photoTexture, restoreLighting, screenStep, setShadows } from "./kit";
import { createCarousel, type Carousel, type CarouselCard } from "./carousel";
import { createLightTable, type LightTable, type TablePrint } from "./lightTable";
import type { Board } from "./board";
import type { Deck } from "./deck";
import type { PosterStage } from "./poster";
import type { Reel } from "./reel";
import type { Rack } from "./rack";
import type { Shelf } from "./shelf";
import { STAGE_CONTEXT, onSheet } from "./types";
import {
  columnStrength,
  damp,
  DragSpeed,
  FLING_FRICTION,
  idleWave,
  IDLE_WAVES,
  nearestOccurrence,
  selectionWave,
  settled,
  settlingWave,
  smooth,
  spring,
  stairDrop,
  wrap,
  type Follow,
  type Motion,
  type Spring
} from "./motion";

/**
 * The three.js side of the 3D album, built on the RhineLabUI archive
 * (https://github.com/LBEILC/RhineLabUI, MIT, Copyright (c) 2026 LBEILC): its
 * card proportions, long-lens camera, studio lighting and selection motion,
 * with each archive card carrying an album instead of a lore file.
 *
 * Two views share one renderer. The archive is a looping field of cards
 * (columns are photographers, rows are their albums) where the selected card
 * lifts a little in preview and rises out for the detail view, showing the
 * album cover. The study is a 360° view of one
 * album's cassette that can be taken apart along its thickness.
 *
 * It renders on demand: nothing is drawn while everything is at rest.
 */

export interface EnginePrint {
  thumb: string;
  med: string;
  width: number;
  height: number;
  /** The blurred stand-in (base64 WebP), drawn until the thumbnail arrives. */
  placeholder?: string;
}

export interface EngineFile {
  column: number;
  title: string;
  owner: string;
  prints: EnginePrint[];
}

/** Palette tokens, resolved to `rgb()` strings. */
export interface EnginePalette {
  page: string;
  surface: string;
  raised: string;
  control: string;
  fg: string;
  subtle: string;
  accent: string;
  dark: boolean;
  fontMeta: string;
  fontSans: string;
}

export type EngineMove = { axis: "file" | "column"; direction: 1 | -1 };

/** Taps, swipes and the wheel on the booking board or the prize deck, for the screen to act on. */
export type StageInput =
  /** `moved`: a drag or the wheel left the table, the reel or the album rail on this item (not a tap). */
  | { kind: "pick"; index: number; part?: number; moved?: boolean }
  | { kind: "swipe"; x: -1 | 0 | 1; y: -1 | 0 | 1 }
  | { kind: "wheel"; direction: 1 | -1 };

/**
 * Raw pointers and the wheel on the stage, for screens that edit what is on
 * it (the poster creators). A screen that answers true to "down" or "wheel"
 * takes that pointer, or that wheel step, and the engine's taps and swipes
 * leave it alone. "hover" is a mouse moving with no button down: a screen
 * that answers true has set the pointer's shape with `cursor`.
 */
export type StageDrag =
  | { phase: "down" | "move" | "up" | "cancel"; id: number; clientX: number; clientY: number; rect: DOMRect }
  | { phase: "hover"; clientX: number; clientY: number; rect: DOMRect; cursor: (shape: string) => void }
  | { phase: "wheel"; deltaY: number; clientX: number; clientY: number; rect: DOMRect };

/** What the engine needs from a scene module it loads on demand. */
interface StageModule {
  scene: Scene;
  camera: PerspectiveCamera;
  settle(): void;
  setHover(index: number): void;
  pick(clientX: number, clientY: number, rect: DOMRect): number;
  /** A part of the picked thing, such as a switch position, when the stage has parts. */
  pickPart?(clientX: number, clientY: number, rect: DOMRect): number;
  /** Stages a drag carries along under the finger (the reel, the album rail). */
  follow?: Follow;
  setFocus?(index: number): void;
  step(dt: number): boolean;
  resize(width: number, height: number): void;
  setPalette(palette: EnginePalette): void;
  dispose(): void;
}

export interface EngineOptions {
  files: EngineFile[];
  /** Current HTML cover previews, keyed by their thumbnail URL. */
  previews: ReadonlyMap<string, HTMLImageElement>;
  columns: number[][];
  palette: EnginePalette;
  reducedMotion: boolean;
  /** Phones and other coarse pointers: no shadows, smaller textures. */
  lowPower: boolean;
  /** Printed on labels. */
  archiveLabel: string;
  onPick: (fileIndex: number) => void;
  onOpen: (fileIndex: number) => void;
  /** The raised album was tapped: open its light table. */
  onEnter: (fileIndex: number) => void;
  onStep: (move: EngineMove) => void;
  /** Photographer select cards, in column order. */
  cards: CarouselCard[];
  /** A photographer card was tapped: focus it, or open it when already focused. */
  onCard: (index: number, open: boolean) => void;
  /** A print on the light table was tapped, or the wheel moved the focus. */
  onPrint: (index: number, open: boolean) => void;
  /** The opened print reached the photo box (true) or started back down. */
  onRaised?: (raised: boolean) => void;
  /**
   * The scene can't carry on well: "slow" once frames stay slow at the lowest
   * quality (again after motion is reduced), "lost" when the browser dropped
   * WebGL and didn't give it back.
   */
  onTrouble: (kind: "slow" | "lost" | "restored") => void;
  /** A print tapped in the 360° study, by its place in the album's prints. */
  onStudyPick?: (index: number) => void;
  /** The album under the mouse while the overview can be browsed (see setBrowse) or on an ejected album (see setFeatured), or -1. */
  onHover?: (fileIndex: number) => void;
}

export interface ArchiveEngine {
  /** The file next to the selected card on the endless grid; select it next. */
  neighbour(move: EngineMove): number;
  select(fileIndex: number, move?: EngineMove): void;
  setDetail(detail: boolean): void;
  /** Title and menu screens: pull back and let the field idle behind the HUD. */
  setOverview(overview: boolean): void;
  /**
   * Let the overview's field be browsed behind its menu: cards lift under the
   * mouse, the wheel and a finger move along them, and a tap opens the album
   * under it (onOpen) rather than selecting it first.
   */
  setBrowse(browse: boolean): void;
  /**
   * The home screen's recently updated albums, most recent first: once the
   * overview settles, a few of them eject from the field (see EJECT_LIFT),
   * and a tap opens the one tapped (onOpen).
   */
  setFeatured(fileIndexes: number[]): void;
  /**
   * Keep to one photographer's lane (their column), or -1 for all: the other
   * lanes sink and fog over, and taps and swipes stay in the lane. A column
   * past the last keeps to none, so every lane sinks.
   */
  setLane(column: number): void;
  /**
   * Take the raised album apart, then call `done` to move on to its light
   * table; at once when the album isn't raised or motion is reduced.
   */
  openAlbum(done: () => void): void;
  openStudy(fileIndex: number): void;
  closeStudy(): void;
  setExploded(exploded: boolean): void;
  /** Bring one of the study's prints to the front of the stack. */
  setStudyFocus(index: number): void;
  resetView(): void;
  setPalette(palette: EnginePalette): void;
  setReducedMotion(reduced: boolean): void;
  /**
   * A phone's page covers the scene, which shows only as a dimmed backdrop:
   * its idle motion (the field's breathing, the cards' bob) holds still.
   */
  setBackdrop(backdrop: boolean): void;
  /** Suspend drawing while HTML completely covers the canvas. */
  setPaused(paused: boolean): void;
  /** Back to the archive field from the carousel, the light table or the study. */
  showField(): void;
  /** Photographer select; `standing` raises the focused card for its own screen. */
  showCarousel(focus: number, standing: boolean): void;
  /** One album's prints on the light table; `raised` lifts the focused one for the photo screen. */
  showTable(key: string, prints: TablePrint[], focus: number, raised: boolean): void;
  /** Mark picked prints and the cover on the light table (the Dashboard's photo manager). */
  markTable(picked: number[], cover: number): void;
  /** The booking board, loaded the first time it is shown. */
  showBoard(): Promise<Board | null>;
  /** The prize deck, loaded the first time it is shown. */
  showDeck(): Promise<Deck | null>;
  /** The poster creators' easel, loaded the first time it is shown. */
  showPoster(): Promise<PosterStage | null>;
  /** The Dashboard's events reel, loaded the first time it is shown. */
  showReel(): Promise<Reel | null>;
  showRack(): Promise<Rack | null>;
  /** A photographer's own albums as cards, loaded the first time it is shown. */
  showShelf(): Promise<Shelf | null>;
  /** Fetches the Dashboard's scenes ahead of their first use. */
  prefetchStages(): void;
  /** Where taps, swipes and the wheel on the board or the deck go. */
  setStageHandler(handler: ((input: StageInput) => void) | null): void;
  /** Where raw pointers on the stage go first (see StageDrag). */
  setStageDrag(handler: ((input: StageDrag) => boolean) | null): void;
  dispose(): void;
}

// Reference geometry, in world units.
const CARD_W = 5;
const CARD_H = 3.7;
const CARD_D = 0.31;
const COLUMN_SPACING = 5.2;
const ROW_SPACING = 0.62;
const BASE_Y = -4.6;
const SLOT_Z = -2.17;
const ROW_ORIGIN = 12;
// The selected album stands far enough out of the stack to show most of its
// cover; the reference's 0.4 left only a sliver of it above the next card.
const PREVIEW_LIFT = 2.3;
const DETAIL_LIFT = 4.05;
const HOVER_LIFT = 0.28;
/**
 * In a browsable overview the album pointed at stands up out of the stack
 * with the next few behind it in its lane, one after another, as a staircase
 * that climbs away from the camera, so several covers show at once: the
 * album pointed at stands this far out (a phone's standing album as
 * PREVIEW_LIFT), each behind it this much higher, this many of them, and the
 * seconds between one starting up and the next.
 */
const RISE_FRONT = 1.9;
const RISE_STEP = 1.1;
const RISE_BEHIND = 3;
const RISE_STAGGER_S = 0.07;
/**
 * When the overview becomes browsable, half the photographer's albums (one
 * card each, in view) stand up this far, one after another, and stay up.
 */
const STANDBY_LIFT = 1.5;
const STANDBY_STAGGER_S = 0.12;
/**
 * On the home screen the recently updated albums eject from the field, one
 * after another, far enough to show their covers, and stay up: this many on
 * wide screens, on compact screens and phones, and on the narrowest phones.
 */
const EJECT_LIFT = 2.3;
const EJECT_STAGGER_S = 0.08;
const EJECT_COUNT = { wide: 7, compact: 5, narrow: 3 };
const MAX_ROTATION = 0.8;
// Opening an album turns it this far so its parts fan out as they separate.
const APART_TURN = 0.5;
const PHOTO_W = 4.25;
const PHOTO_H = 3.0;

/**
 * An album's card stands landscape or portrait, after its cover, so the
 * cover always fits its window whole: the field and the raised card show
 * the same uncropped photograph. Both stand as tall as each other, so the
 * stack keeps its skyline; a portrait card is narrower.
 */
interface CardShape {
  cardW: number;
  photoW: number;
  photoH: number;
}
const LANDSCAPE: CardShape = { cardW: CARD_W, photoW: PHOTO_W, photoH: PHOTO_H };
const PORTRAIT_PHOTO_W = (PHOTO_H * PHOTO_H) / PHOTO_W;
const PORTRAIT: CardShape = { cardW: PORTRAIT_PHOTO_W + (CARD_W - PHOTO_W), photoW: PORTRAIT_PHOTO_W, photoH: PHOTO_H };
const shapeFor = (aspect: number) => (aspect > 0 && aspect < 1 ? PORTRAIT : LANDSCAPE);
const printAspect = (print?: EnginePrint) => (print && print.width > 0 && print.height > 0 ? print.width / print.height : 0);

/** A photograph of this aspect fitted whole inside the shape's window. */
function fitPhoto(shape: CardShape, aspect: number) {
  if (!(aspect > 0)) return { w: shape.photoW, h: shape.photoH };
  return aspect > shape.photoW / shape.photoH
    ? { w: shape.photoW, h: shape.photoW / aspect }
    : { w: shape.photoH * aspect, h: shape.photoH };
}

// Reference camera: a long lens, 59° azimuth and 19° elevation in the
// archive, turning to an almost frontal view of the raised card.
const direction = (yawDeg: number, elevationDeg: number) => {
  const yaw = MathUtils.degToRad(yawDeg);
  const elevation = MathUtils.degToRad(elevationDeg);
  return new Vector3(
    -Math.sin(yaw) * Math.cos(elevation),
    Math.sin(elevation),
    Math.cos(yaw) * Math.cos(elevation)
  );
};
const ARCHIVE_DIRECTION = direction(59, 19);
const DETAIL_DIRECTION = new Vector3(-0.277, 0.238, 0.931).normalize();
const ARCHIVE_AIM = new Vector3(-1.091, -0.045, 0.481);
const ARCHIVE_RAISE = 1.4;
const ARCHIVE_DISTANCE = 140;
const DETAIL_DISTANCE = 72;
const ARCHIVE_SPAN = 7.33;
const DETAIL_SPAN = 5.9;
const DESKTOP_DETAIL_SPAN = 7.6;

// Study view.
const STUDY_HOME = new Vector3(7.2, 3.8, 12);
const STUDY_EXPLODED = new Vector3(9.8, 4.6, 14.5);

type Cell = { lane: number; row: number };
/**
 * A cell of the endless grid as one number, so the field's per-frame layout
 * looks cells up without building a string for each card. Lanes and rows stay
 * well inside ±2^20 however far the field is dragged.
 */
const KEY_BIAS = 2 ** 20;
const KEY_SPAN = 2 ** 21;
const keyOf = (lane: number, row: number) => (lane + KEY_BIAS) * KEY_SPAN + (row + KEY_BIAS);
const cellKey = (c: Cell) => keyOf(c.lane, c.row);
const laneOf = (key: number) => Math.floor(key / KEY_SPAN) - KEY_BIAS;
const rowOf = (key: number) => (key % KEY_SPAN) - KEY_BIAS;

/** The card body: origin at the bottom centre, darkening toward its base. */
function cardGeometry(width = CARD_W) {
  const geometry = new BoxGeometry(width, CARD_H, CARD_D, 1, 6, 1);
  geometry.translate(0, CARD_H / 2, 0);
  const position = geometry.getAttribute("position");
  const colors = new Float32Array(position.count * 3);
  const low = new Color(0.4, 0.3, 0.2);
  const high = new Color(1, 0.98, 0.94);
  const mixed = new Color();
  for (let i = 0; i < position.count; i++) {
    const t = smooth((position.getY(i) / CARD_H - 0.1) / 0.9);
    mixed.copy(low).lerp(high, 0.35 + 0.65 * t);
    colors.set([mixed.r, mixed.g, mixed.b], i * 3);
  }
  geometry.setAttribute("color", new BufferAttribute(colors, 3));
  return geometry;
}

/**
 * One album cassette, front to back: fasteners, a clear cover with its
 * label, the print stack, a substrate with the light guide, and the
 * carrier. Origin at the bottom centre; `layout` moves the parts along the
 * thickness axis.
 */
interface Cassette {
  group: Group;
  parts: { screws: Group; cover: Group; prints: Mesh[]; substrate: Group; carrier: Mesh };
  setPhoto(index: number, image: HTMLImageElement): void;
  layout(explode: number, printOffsets?: number[]): void;
  /** Frees its geometry and pictures but keeps its materials, which keep their shader programs (see retire). */
  release(): void;
  dispose(): void;
}

/** Behind the menus the raised card's photograph is veiled with the field's covers. */
interface MenuVeil {
  amount: { value: number };
  color: { value: Color };
}

/**
 * Lets an instanced field mesh stand clear of the fog by its instances'
 * `aClear` (0 to 1), so the home screen's ejected albums show wherever they
 * stand. Meshes without the attribute read 0 and fog as usual.
 */
function clearOfFog(shader: { vertexShader: string; fragmentShader: string }) {
  shader.vertexShader = `attribute float aClear;\nvarying float vClear;\n${shader.vertexShader}`.replace(
    "#include <fog_vertex>",
    "#include <fog_vertex>\n  vClear = aClear;"
  );
  shader.fragmentShader = `varying float vClear;\n${shader.fragmentShader}`.replace(
    "#include <fog_fragment>",
    ShaderChunk.fog_fragment.replace("fogColor, fogFactor", "fogColor, fogFactor * (1.0 - vClear)")
  );
}

/** The map veiled toward `uVeilColor` by `veil`, for photographs that sit behind the menus. */
function veiledMap(veil: string) {
  return `#include <map_fragment>\n  diffuseColor.rgb = mix(diffuseColor.rgb, uVeilColor, ${veil});`;
}

function buildCassette(
  renderer: WebGLRenderer,
  palette: EnginePalette,
  archiveLabel: string,
  carrierMaterial: MeshStandardMaterial,
  carrierGeometry: BoxGeometry,
  file: EngineFile,
  prints: EnginePrint[],
  veil?: MenuVeil
): Cassette {
  const shape = shapeFor(printAspect(file.prints[0]));
  const cardW = shape.cardW;
  const owned: { dispose(): void }[] = [];
  const materials: { dispose(): void }[] = [];
  const own = <T extends { dispose(): void }>(thing: T) => {
    ((thing as { isMaterial?: boolean }).isMaterial ? materials : owned).push(thing);
    return thing;
  };
  const color = (css: string) => new Color().setStyle(css, SRGBColorSpace);
  const group = new Group();
  const front = CARD_D / 2;

  const carrier = new Mesh(carrierGeometry, carrierMaterial);
  group.add(carrier);

  // Substrate and its amber light guide.
  const substrate = new Group();
  const plate = new Mesh(
    own(new BoxGeometry(cardW - 0.24, CARD_H - 0.24, 0.02)),
    own(new MeshStandardMaterial({ color: color(palette.raised), roughness: 0.8 }))
  );
  plate.position.y = CARD_H / 2;
  const guideMaterial = own(new MeshStandardMaterial({ color: color(palette.accent), roughness: 0.35, metalness: 0.15 }));
  guideMaterial.emissive.copy(guideMaterial.color).multiplyScalar(0.18);
  // The guide sits a hair from the cover in the reference; offset the depth
  // test rather than the geometry so it never stripes at grazing angles.
  guideMaterial.polygonOffset = true;
  guideMaterial.polygonOffsetFactor = -1;
  guideMaterial.polygonOffsetUnits = -2;
  const guide = new Mesh(own(new BoxGeometry(0.07, CARD_H - 0.42, 0.03)), guideMaterial);
  guide.position.set(-cardW / 2 + 0.2, CARD_H / 2, 0.02);
  substrate.add(plate, guide);
  group.add(substrate);

  // Prints fit inside the window whole, the cover included: nothing is cropped.
  const photoMaterials: MeshBasicMaterial[] = [];
  const photoAspects: number[] = [];
  const printEdge = own(new MeshStandardMaterial({ color: 0xfbf8f2, roughness: 0.7 }));
  const printMeshes = prints.map((print) => {
    const { w, h } = fitPhoto(shape, printAspect(print));
    // The raised card leans away from the camera into the field's fog;
    // its photographs stay clear of it.
    const face = own(imageMaterial({ color: color(palette.control), fog: false }));
    if (veil) {
      face.onBeforeCompile = (shader) => {
        shader.uniforms.uVeil = veil.amount;
        shader.uniforms.uVeilColor = veil.color;
        shader.fragmentShader = `uniform float uVeil;\nuniform vec3 uVeilColor;\n${shader.fragmentShader}`.replace("#include <map_fragment>", veiledMap("uVeil"));
      };
      face.customProgramCacheKey = () => "album-archive-raised-print";
    }
    photoMaterials.push(face);
    photoAspects.push(w / h);
    const mesh = new Mesh(own(new BoxGeometry(w, h, 0.006)), [printEdge, printEdge, printEdge, printEdge, face, printEdge]);
    mesh.position.set(0.12, CARD_H / 2 + 0.02, 0);
    group.add(mesh);
    return mesh;
  });

  // The cover is clear glass: only its label shows over the photograph.
  const cover = new Group();
  const labelCanvas = document.createElement("canvas");
  labelCanvas.width = 512;
  labelCanvas.height = 220;
  const labelMap = own(makeTexture(labelCanvas, renderer));
  const label = new Mesh(
    own(new PlaneGeometry(1.1, 0.473)),
    own(new MeshStandardMaterial({ map: labelMap, roughness: 0.55 }))
  );
  // The reference prints its label top left; here it sits in the bottom
  // corner so it covers as little of the photograph as possible.
  label.position.set(-cardW / 2 + 0.92, 0.62, 0.004);
  label.renderOrder = 3;
  cover.add(label);
  group.add(cover);

  // Fasteners at the four corners.
  const screws = new Group();
  const screwMaterial = own(new MeshStandardMaterial({ color: color(palette.subtle), roughness: 0.3, metalness: 0.6 }));
  const screwGeometry = own(new CylinderGeometry(0.075, 0.075, 0.03, 16));
  for (const [x, y] of [
    [-cardW / 2 + 0.22, 0.22],
    [cardW / 2 - 0.22, 0.22],
    [-cardW / 2 + 0.22, CARD_H - 0.22],
    [cardW / 2 - 0.22, CARD_H - 0.22]
  ]) {
    const screw = new Mesh(screwGeometry, screwMaterial);
    screw.rotation.x = Math.PI / 2;
    screw.position.set(x, y, 0);
    screws.add(screw);
  }
  group.add(screws);

  const l = labelCanvas.getContext("2d") as CanvasRenderingContext2D;
  l.fillStyle = "#f9f7f2";
  l.fillRect(0, 0, 512, 220);
  l.strokeStyle = "rgba(30, 28, 24, 0.25)";
  l.strokeRect(1, 1, 510, 218);
  l.fillStyle = "#1c1a16";
  l.font = `600 30px ${palette.fontSans}`;
  l.fillText(fitText(l, archiveLabel.toUpperCase(), 330), 26, 52);
  l.fillRect(390, 26, 90, 12);
  l.font = `600 18px ${palette.fontSans}`;
  l.fillText("INFO", 420, 64);
  // The album's name where the reference prints its file number, as large
  // as fits beside the aperture mark.
  let size = 56;
  l.font = `600 ${size}px ${palette.fontSans}`;
  while (size > 30 && l.measureText(file.title).width > 390) {
    size -= 2;
    l.font = `600 ${size}px ${palette.fontSans}`;
  }
  l.fillText(fitText(l, file.title, 390), 24, 154);
  l.font = `500 22px ${palette.fontSans}`;
  l.fillStyle = "#5a5349";
  l.fillText(fitText(l, file.owner.toUpperCase(), 380), 26, 200);
  // An aperture mark where the reference prints its infinity sign.
  l.strokeStyle = "#1c1a16";
  l.lineWidth = 5;
  for (const r of [24, 9]) {
    l.beginPath();
    l.arc(452, 136, r, 0, Math.PI * 2);
    l.stroke();
  }

  function layout(explode: number, printOffsets?: number[]) {
    const n = printMeshes.length;
    const at = (assembled: number, exploded: number) => MathUtils.lerp(assembled, exploded, explode);
    const printTop = front + 0.024 + n * 0.004;
    const explodedPrintTop = 0.3 + Math.max(0, n - 1) * 0.42;
    carrier.position.z = at(0, -1.5);
    substrate.position.z = at(front + 0.01, -0.55);
    printMeshes.forEach((mesh, j) => {
      const depth = n - 1 - j;
      mesh.position.z = printOffsets?.[j] ?? at(front + 0.024 + depth * 0.004, 0.3 + depth * 0.42);
    });
    cover.position.z = at(printTop + 0.012, explodedPrintTop + 0.95);
    screws.position.z = at(printTop + 0.028, explodedPrintTop + 1.85);
  }
  layout(0);

  function release() {
    for (const material of photoMaterials) {
      material.map?.dispose();
      material.map = null;
    }
    for (const thing of owned) thing.dispose();
    owned.length = 0;
  }

  return {
    group,
    parts: { screws, cover, prints: printMeshes, substrate, carrier },
    setPhoto(index, image) {
      const material = photoMaterials[index];
      if (!material) return;
      material.map?.dispose();
      material.map = photoTexture(image, renderer, photoAspects[index]);
      material.color.set(0xffffff);
      material.needsUpdate = true;
    },
    layout,
    release,
    dispose() {
      release();
      for (const material of materials) material.dispose();
    }
  };
}

export function createArchiveEngine(canvas: HTMLCanvasElement, options: EngineOptions): ArchiveEngine {
  const { files, columns } = options;
  let palette = options.palette;
  let reduced = options.reducedMotion;
  const lowPower = options.lowPower;

  // Quality tiers, dropped one at a time while frames run slow: 0 has
  // shadows and up to 2x pixels, 1 no shadows and 1.5x, 2 1x. Phones and
  // small screens start at 1. Motion is never cut here: past the last tier
  // the visitor is asked to reduce it (onTrouble).
  let tier = lowPower ? 1 : 0;
  const TIER_PIXELS = [2, 1.5, 1];
  const TIER_SLOW_MS = [20, 26, 45];
  // Shown on the canvas for checking a device in the browser's inspector.
  canvas.dataset.tier = String(tier);
  // Stage wipes and WebGL context loss (see below); declared early because
  // invalidate() reads them during setup.
  let wipe = 1;
  let wipeReady = false;
  let wipeWarmup: Promise<unknown> | null = null;
  let lost = false;
  let lostTimer = 0;
  // The next idle frame's timer (see AMBIENT_WAIT_MS), and whether a phone's
  // page covers the scene (see setBackdrop), which holds its idle motion still.
  let ambientTimer = 0;
  let backdrop = false;
  let paused = false;

  const renderer = new WebGLRenderer({ canvas, ...STAGE_CONTEXT });
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = !lowPower;
  renderer.shadowMap.type = PCFShadowMap;
  // Reading each new shader's error log makes the frame wait for it to link.
  renderer.debug.checkShaderErrors = process.env.NODE_ENV !== "production";

  // ---------------------------------------------------------------- field --
  const field = new Scene();
  field.fog = new Fog(0xeae5e1, 22, 47);
  const camera = new PerspectiveCamera(3, 16 / 9, 5, 300);
  const cameraAim = ARCHIVE_AIM.clone();
  camera.position.copy(ARCHIVE_AIM).addScaledVector(ARCHIVE_DIRECTION, ARCHIVE_DISTANCE);
  camera.lookAt(cameraAim);
  const fieldLights = addLighting(renderer, field, !lowPower);

  const cardGeo = cardGeometry();
  const portraitCardGeo = cardGeometry(PORTRAIT.cardW);
  const carrierFor = (file: EngineFile) => (shapeFor(printAspect(file.prints[0])) === PORTRAIT ? portraitCardGeo : cardGeo);
  const cardMaterial = new MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0 });
  cardMaterial.onBeforeCompile = clearOfFog;
  cardMaterial.customProgramCacheKey = () => "album-archive-cards";
  const MAX_INSTANCES = 2600;
  // How far each card stands clear of the fog (see clearOfFog); the cassettes share the material, not this.
  const cardClear = new InstancedBufferAttribute(new Float32Array(MAX_INSTANCES), 1);
  const fieldCardGeo = cardGeo.clone();
  fieldCardGeo.setAttribute("aClear", cardClear);
  const cards = new InstancedMesh(fieldCardGeo, cardMaterial, MAX_INSTANCES);
  cards.castShadow = !lowPower;
  cards.receiveShadow = !lowPower;
  cards.frustumCulled = false;
  const screwGeo = new CylinderGeometry(0.07, 0.07, 0.03, 12);
  screwGeo.rotateX(Math.PI / 2);
  screwGeo.setAttribute("aClear", cardClear);
  const screwMaterial = new MeshStandardMaterial({ roughness: 0.35, metalness: 0.5 });
  screwMaterial.onBeforeCompile = clearOfFog;
  screwMaterial.customProgramCacheKey = () => "album-archive-screws";
  const cardScrews = new InstancedMesh(screwGeo, screwMaterial, MAX_INSTANCES);
  cardScrews.frustumCulled = false;
  field.add(cards, cardScrews);
  // The cell each card instance stands on, as of the last layout.
  const instanceLane = new Int32Array(MAX_INSTANCES);
  const instanceRow = new Int32Array(MAX_INSTANCES);
  let instanceCount = 0;
  /** The cells the field's cards stand on, for choosing standby and ejected albums. */
  const instanceCells = () => Array.from({ length: instanceCount }, (_, i) => ({ lane: instanceLane[i], row: instanceRow[i] }));

  // Every other card shows its album's cover, so the
  // field reads as albums and any of them can be found by its picture. The
  // covers share one atlas, filled as their cards come into view; when it is
  // full, the cover seen longest ago gives up its cell. Cells are square so
  // a landscape or a portrait cover fits whole along its long side.
  const ATLAS_COLUMNS = 10;
  const ATLAS_ROWS = 14;
  const cell = lowPower ? 102 : 204;
  const atlasCanvas = document.createElement("canvas");
  atlasCanvas.width = ATLAS_COLUMNS * cell;
  atlasCanvas.height = ATLAS_ROWS * cell;
  const atlasContext = atlasCanvas.getContext("2d") as CanvasRenderingContext2D;
  const atlas = makeTexture(atlasCanvas, renderer);
  const slotOf = new Map<number, number>();
  const slotFile: number[] = [];
  const slotSeen: number[] = [];
  const slotReady: boolean[] = [];
  /** Each ready cell's cover, drawn whole from its top left corner, in pixels. */
  const slotSize: [number, number][] = [];
  // Covers that arrived since the last frame. Each goes to the GPU on its own
  // (a cell is 204 px square, 166 KB), not as the whole 2040 x 2856 sheet again.
  const atlasPending: number[] = [];
  const cellCanvas = document.createElement("canvas");
  cellCanvas.width = cellCanvas.height = cell;
  const cellContext = cellCanvas.getContext("2d") as CanvasRenderingContext2D;
  const cellTexture = new CanvasTexture(cellCanvas);
  const cellAt = new Vector2();
  /** Sends arrived covers to the atlas, a few a frame, rebuilding its mipmaps once; true while more wait. */
  function uploadCovers() {
    if (!atlasPending.length) return false;
    const batch = atlasPending.splice(0, 12);
    batch.forEach((slot, i) => {
      const x = (slot % ATLAS_COLUMNS) * cell;
      const y = Math.floor(slot / ATLAS_COLUMNS) * cell;
      cellContext.clearRect(0, 0, cell, cell);
      cellContext.drawImage(atlasCanvas, x, y, cell, cell, 0, 0, cell, cell);
      // The atlas is uploaded flipped, so its rows count from the bottom.
      cellAt.set(x, atlasCanvas.height - y - cell);
      atlas.generateMipmaps = i === batch.length - 1;
      renderer.copyTextureToTexture(cellTexture, atlas, null, cellAt);
    });
    atlas.generateMipmaps = true;
    return atlasPending.length > 0;
  }
  function coverSlot(index: number): number {
    const known = slotOf.get(index);
    if (known !== undefined) {
      slotSeen[known] = clock;
      return slotReady[known] ? known : -1;
    }
    const cover = files[index]?.prints[0];
    if (!cover) return -1;
    let slot = slotFile.length;
    if (slot >= ATLAS_COLUMNS * ATLAS_ROWS) {
      slot = -1;
      let oldest = clock;
      for (let i = 0; i < slotSeen.length; i++) {
        if (slotSeen[i] < oldest) {
          oldest = slotSeen[i];
          slot = i;
        }
      }
      if (slot < 0) return -1;
      slotOf.delete(slotFile[slot]);
    }
    slotOf.set(index, slot);
    slotFile[slot] = index;
    slotSeen[slot] = clock;
    slotReady[slot] = false;
    let sharp = false;
    const draw = (image: HTMLImageElement) => {
      // The whole cover, as the cassette holds it: nothing is cropped.
      const x = (slot % ATLAS_COLUMNS) * cell;
      const y = Math.floor(slot / ATLAS_COLUMNS) * cell;
      const scale = cell / Math.max(image.naturalWidth, image.naturalHeight, 1);
      const w = Math.max(2, Math.round(image.naturalWidth * scale));
      const h = Math.max(2, Math.round(image.naturalHeight * scale));
      atlasContext.imageSmoothingQuality = "high";
      // The rest of the cell takes the cover's colours, so the softened
      // mip levels behind the menus don't darken its edges.
      atlasContext.drawImage(image, x, y, cell, cell);
      atlasContext.drawImage(image, x, y, w, h);
      slotSize[slot] = [w, h];
      slotReady[slot] = true;
      if (!atlasPending.includes(slot)) atlasPending.push(slot);
      invalidate();
    };
    // The cover's 20 px placeholder is in the page already, so the card shows
    // the cover's colours at once and sharpens when the thumbnail arrives.
    if (cover.placeholder) {
      loadImage(`data:image/webp;base64,${cover.placeholder}`)
        .then((image) => {
          if (!disposed && !sharp && slotFile[slot] === index) draw(image);
        })
        .catch(() => undefined);
    }
    loadImage(cover.thumb, options.previews.get(cover.thumb))
      .then((image) => {
        if (disposed || slotFile[slot] !== index) return;
        sharp = true;
        draw(image);
      })
      .catch(() => undefined);
    return -1;
  }
  const faceGeo = new PlaneGeometry(PHOTO_W, PHOTO_H);
  const faceCells = new InstancedBufferAttribute(new Float32Array(MAX_INSTANCES * 4), 4);
  faceGeo.setAttribute("aCell", faceCells);
  // How far each cover is fogged over: its lane is not the one kept to.
  const faceFog = new InstancedBufferAttribute(new Float32Array(MAX_INSTANCES), 1);
  faceGeo.setAttribute("aFog", faceFog);
  const veil = { value: 0 };
  const veilColor = { value: new Color() };
  const faceMaterial = imageMaterial({ map: atlas });
  // Just in front of the card face; offset the depth test, not the geometry.
  faceMaterial.polygonOffset = true;
  faceMaterial.polygonOffsetFactor = -1;
  faceMaterial.polygonOffsetUnits = -2;
  faceMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.uVeil = veil;
    shader.uniforms.uVeilColor = veilColor;
    shader.vertexShader = `attribute vec4 aCell;\nattribute float aFog;\nvarying float vFog;\n${shader.vertexShader}`.replace(
      "#include <uv_vertex>",
      "#include <uv_vertex>\n  vMapUv = aCell.xy + uv * aCell.zw;\n  vFog = aFog;"
    );
    // A negative aFog is an ejected cover's, clearing of the veil and the fog as it comes up.
    shader.fragmentShader = `uniform float uVeil;\nuniform vec3 uVeilColor;\nvarying float vFog;\n${shader.fragmentShader}`
      .replace("#include <map_fragment>", veiledMap("vFog < 0.0 ? uVeil * (1.0 + vFog) : max(uVeil, vFog)"))
      .replace("#include <fog_fragment>", ShaderChunk.fog_fragment.replace("fogColor, fogFactor", "fogColor, fogFactor * (1.0 + min(vFog, 0.0))"));
  };
  faceMaterial.customProgramCacheKey = () => "album-archive-faces";
  const faces = new InstancedMesh(faceGeo, faceMaterial, MAX_INSTANCES);
  faces.frustumCulled = false;
  faces.count = 0;
  field.add(faces);

  // Files lie on an endless grid: lanes wrap over photographers and rows wrap
  // over that photographer's albums.
  const columnCount = Math.max(1, columns.length);
  // A card can stand in for an ejected album whose own cards are out of view (see chooseFeatured).
  const standIns = new Map<number, number>();
  const fileOn = (lane: number, row: number) => {
    if (standIns.size) {
      const standIn = standIns.get(keyOf(lane, row));
      if (standIn !== undefined) return standIn;
    }
    const list = columns[wrap(lane, columnCount)] ?? [];
    return list.length ? list[wrap(row - ROW_ORIGIN, list.length)] : 0;
  };
  const fileAt = (at: Cell) => fileOn(at.lane, at.row);
  const homeCell = (index: number): Cell => {
    const file = files[index];
    const list = columns[file?.column ?? 0] ?? [];
    return { lane: file?.column ?? 0, row: ROW_ORIGIN + Math.max(0, list.indexOf(index)) };
  };

  let selectedIndex = -1;
  let selectedCell: Cell = homeCell(0);
  let pendingCell: Cell | null = null;
  const lift = spring(0);
  const shoulder = spring(selectedCell.row);
  const laneFocus = spring(selectedCell.lane);
  const trackX = spring(selectedCell.lane * COLUMN_SPACING);
  const rail = spring(SLOT_Z - selectedCell.row * ROW_SPACING);
  const rotation = spring(0);
  let targetRotation = 0;
  // Opening the raised album takes it apart before the light table wipes in.
  const apart = spring(0);
  let apartTarget = 0;
  let opened: (() => void) | null = null;
  let openTimer = 0;
  const outgoing = new Map<number, { cell: Cell; lift: Spring }>();
  const hoverLifts = new Map<number, number>();
  /**
   * A browsable overview's popped-up staircase (see RISE_FRONT): the card it
   * stands on, when it started, and how far each card stands. Moving onto a
   * card already up keeps the staircase where it is.
   */
  let rise: Cell | null = null;
  let riseAt = 0;
  let pointedAt = 0;
  const rises = new Map<number, Spring>();
  /** The standby cards (see STANDBY_LIFT), by key, with when each starts up; null until chosen. */
  let standby: Map<number, number> | null = null;
  /** The home screen's albums to eject, and whether the standby cards are those (ejected) or a photographer's. */
  let featured: number[] = [];
  let lastFeatured: number[] = [];
  let ejecting = false;
  let hoverCell: Cell | null = null;
  let pulses: { row: number; lane: number; time: number }[] = [];
  let pulseGain = 1;
  let idleGain = 0;
  // The breathing's own time, which stands still while it is paused (see
  // setBackdrop), so it carries on from where it was instead of jumping.
  let idleClock = 0;
  let lastInteraction = 0;
  let detailTarget = false;
  let detail = 0;
  let overviewTarget = false;
  let overview = 0;
  let browse = false;
  let browseFade = 0;
  // The selected card sits in the stack in a browsable overview, so it lifts under the mouse too.
  let hoverSelected = false;
  // The lane kept to (a photographer's column), or -1, and how far the rest have faded.
  let laneLock = -1;
  const isolate = spring(0);
  const locked = (lane: number) => laneLock >= 0 && wrap(lane, columnCount) !== laneLock;
  let clock = performance.now() / 1000;
  /**
   * A drag carrying the carousel, the light table or a stage along under the
   * finger, as RhineLabUI's archive drag does: it follows the finger exactly,
   * then coasts at the release speed onto the nearest item.
   */
  let carry: { follow: Follow; id: number; axis: "x" | "y"; anchor: number; start: number; position: number; pitch: number; from: number } | null = null;
  const carrySpeed = new DragSpeed();
  /** The same for the album field, which moves both ways: lanes across, files up and down. */
  let fieldDrag: {
    id: number;
    x: number;
    y: number;
    lane: number;
    row: number;
    at: { lane: number; row: number };
    perLane: { x: number; y: number };
    perRow: { x: number; y: number };
  } | null = null;
  const laneSpeed = new DragSpeed();
  const rowSpeed = new DragSpeed();

  /**
   * Cassettes taken off the stage. Disposing one frees its materials, and
   * three.js then deletes their shader programs, which the next album's
   * cassette compiles again on its first frame: four compiles, and a stalled
   * frame, on every album step. The last few are kept, with their geometry
   * and pictures freed, so their materials keep those programs alive.
   */
  const retired: Cassette[] = [];
  function retire(cassette: Cassette | null) {
    if (!cassette) return;
    cassette.group.removeFromParent();
    cassette.release();
    retired.push(cassette);
    while (retired.length > 3) retired.shift()?.dispose();
  }

  // The selected card is a full cassette; every other card is an instance.
  let selected: Cassette | null = null;
  let selectedToken = 0;
  let sharpenSelected: (() => void) | null = null;
  function buildSelected(index: number) {
    retire(selected);
    const file = files[index];
    const cassette = buildCassette(renderer, palette, options.archiveLabel, cardMaterial, carrierFor(file), file, file.prints.slice(0, 1), { amount: veil, color: veilColor });
    cassette.parts.carrier.castShadow = !lowPower;
    field.add(cassette.group);
    selected = cassette;
    apart.value = apart.velocity = 0;
    const token = ++selectedToken;
    const cover = file.prints[0];
    sharpenSelected = null;
    if (!cover) return;
    const show = (image: HTMLImageElement) => {
      if (disposed || token !== selectedToken) return;
      cassette.setPhoto(0, image);
      invalidate();
    };
    const sharpen = () => loadImage(cover.med).then(show).catch(() => undefined);
    // The larger rendition only matters once the card is raised.
    loadImage(cover.thumb, options.previews.get(cover.thumb))
      .then((image) => {
        if (disposed || token !== selectedToken) return;
        show(image);
        if (detailTarget && !ambientStill()) sharpen();
        else if (token === selectedToken) sharpenSelected = sharpen;
      })
      .catch(() => undefined);
  }

  function select(index: number, move?: EngineMove) {
    if (!files[index]) return;
    lastInteraction = clock;
    let cell: Cell;
    const nextRow = { lane: selectedCell.lane, row: selectedCell.row + (move?.direction ?? 0) };
    // A card in a lane that's sunk out of the way (see setLane) is never the one to raise.
    if (pendingCell && fileAt(pendingCell) === index && !locked(pendingCell.lane)) cell = pendingCell;
    else if (move?.axis === "file" && fileAt(nextRow) === index) cell = nextRow;
    else {
      const home = homeCell(index);
      const period = Math.max(1, (columns[files[index].column] ?? [index]).length);
      const lane = move?.axis === "column" && wrap(selectedCell.lane + move.direction, columnCount) === home.lane
        ? selectedCell.lane + move.direction
        : nearestOccurrence(home.lane, selectedCell.lane, columnCount);
      cell = { lane, row: nearestOccurrence(home.row, selectedCell.row, period) };
    }
    pendingCell = null;
    cancelOpen();
    const first = selectedIndex < 0;
    const changed = cell.lane !== selectedCell.lane || cell.row !== selectedCell.row;
    if (changed) {
      if (lift.value > 1e-3) outgoing.set(cellKey(selectedCell), { cell: selectedCell, lift: { ...lift } });
      const back = outgoing.get(cellKey(cell));
      outgoing.delete(cellKey(cell));
      // An ejected album opened goes on up from where it stands, and its
      // rise hands over to the lift (it would add to it once the card is left).
      lift.value = back?.lift.value ?? riseLift(cellKey(cell));
      lift.velocity = back?.lift.velocity ?? 0;
      rises.delete(cellKey(cell));
      rotation.value = rotation.velocity = targetRotation = 0;
      if (!reduced) {
        pulses.push({ ...cell, time: clock });
        pulses = pulses.slice(-6);
      }
    }
    selectedCell = cell;
    if (first) {
      // Arrive settled: no sweep across the archive on page load.
      shoulder.value = cell.row;
      laneFocus.value = cell.lane;
      trackX.value = cell.lane * COLUMN_SPACING;
      rail.value = SLOT_Z - cell.row * ROW_SPACING;
    }
    if (changed || index !== selectedIndex) {
      selectedIndex = index;
      buildSelected(index);
    }
    invalidate();
  }

  function setDetail(next: boolean) {
    detailTarget = next;
    lastInteraction = clock;
    if (next) {
      if (!ambientStill()) sharpenSelected?.();
      sharpenSelected = null;
    } else {
      targetRotation = 0;
      cancelOpen();
    }
    invalidate();
  }

  function openAlbum(done: () => void) {
    if (mode !== "field" || !detailTarget || !selected || reduced) return done();
    const first = !opened;
    opened = done;
    if (!first) return;
    apartTarget = 1;
    targetRotation = targetRotation < -0.2 ? -APART_TURN : APART_TURN;
    // Hidden tabs draw no frames; move on regardless.
    openTimer = window.setTimeout(finishOpen, 450);
    lastInteraction = clock;
    invalidate();
  }

  function finishOpen() {
    window.clearTimeout(openTimer);
    const done = opened;
    opened = null;
    done?.();
  }

  /** Put the album back together, dropping a pending open. */
  function cancelOpen() {
    window.clearTimeout(openTimer);
    opened = null;
    apartTarget = 0;
  }

  // --------------------------------------------------------------- rises --
  /** How far a card stands in the staircase, or 0 outside it. */
  function riseHeight(at: Cell) {
    if (!rise || at.lane !== rise.lane) return 0;
    const behind = rise.row - at.row;
    // A lane of a few albums doesn't show the same one twice.
    const albums = columns[wrap(rise.lane, columnCount)]?.length ?? 1;
    if (behind < 0 || behind > Math.min(riseReach(), albums - 1)) return 0;
    return (width < height * 1.05 ? PREVIEW_LIFT : RISE_FRONT) + behind * RISE_STEP;
  }

  /** How many cards behind the one pointed at stand up with it: on a photographer's album select, none. */
  function riseReach() {
    return overviewTarget ? RISE_BEHIND : 0;
  }

  /** How far a card stands up now (the selected card's is its lift). */
  function riseLift(key: number) {
    return rises.get(key)?.value ?? 0;
  }

  const standbyAt = new Vector3();
  /** Whether a card's top is in view, clear of the menu on the left of wide screens. */
  function inView(at: Cell) {
    standbyAt.set(at.lane * COLUMN_SPACING - trackX.value, BASE_Y + CARD_H, at.row * ROW_SPACING + rail.value).project(camera);
    const left = width < height * 1.05 ? -0.85 : -0.15;
    return standbyAt.x > left && standbyAt.x < 0.9 && standbyAt.y > -0.85 && standbyAt.y < 0.75;
  }

  /**
   * Where an ejected card would stand on the canvas, in pixels from the top
   * left, when all of it is in view: under the header, and on a phone above
   * the home screen's title, which covers the lower half of the field.
   */
  function ejectSpot(at: Cell): { x: number; y: number } | null {
    const x = at.lane * COLUMN_SPACING - trackX.value;
    const z = at.row * ROW_SPACING + rail.value;
    const portrait = width < height * 1.05;
    const base = BASE_Y + height3(at.row, at.lane) + CARD_H;
    standbyAt.set(x, base, z).project(camera);
    const spot = { x: ((standbyAt.x + 1) / 2) * width, y: ((1 - standbyAt.y) / 2) * height };
    const bottom = portrait ? 0.41 * height : 0.8 * height;
    if (standbyAt.x < (portrait ? -0.8 : -0.1) || standbyAt.x > 0.82 || spot.y > bottom) return null;
    standbyAt.set(x, base + EJECT_LIFT, z).project(camera);
    return ((1 - standbyAt.y) / 2) * height > (portrait ? 150 : 110) ? spot : null;
  }

  /**
   * Once the home screen's overview has settled, choose where its albums
   * eject: at a card of their own where one is in view, or else at a card
   * that stands in for them, nearest the middle first and spread out so no
   * two covers overlap.
   */
  function chooseFeatured() {
    if (!featured.length || laneLock >= 0) return;
    standby = new Map();
    ejecting = true;
    const portrait = width < height * 1.05;
    const count = portrait && width < 360 ? EJECT_COUNT.narrow : portrait || width < 1100 ? EJECT_COUNT.compact : EJECT_COUNT.wide;
    // Where the field's covers show clear of its fog: on a phone, just above the title.
    const middle = { x: width * (portrait ? 0.5 : 0.62), y: height * (portrait ? 0.42 : 0.5) };
    const free = instanceCells()
      .filter((at) => cellKey(at) !== cellKey(selectedCell))
      .map((at) => ({ at, spot: ejectSpot(at) }))
      .filter((c): c is { at: Cell; spot: { x: number; y: number } } => c.spot !== null)
      .sort((a, b) => Math.hypot(a.spot.x - middle.x, a.spot.y - middle.y) - Math.hypot(b.spot.x - middle.x, b.spot.y - middle.y));
    // A cover's width on screen, give or take, from two neighbouring lanes.
    const a = new Vector3(0, BASE_Y, SLOT_Z).project(camera);
    const b = new Vector3(CARD_W, BASE_Y, SLOT_Z).project(camera);
    const gap = Math.hypot(((b.x - a.x) / 2) * width, ((b.y - a.y) / 2) * height) * 0.95;
    const taken: { x: number; y: number }[] = [];
    const clear = (spot: { x: number; y: number }) => taken.every((t) => Math.hypot(t.x - spot.x, t.y - spot.y) > gap);
    for (const index of featured.slice(0, count)) {
      const own = free.find((c) => fileAt(c.at) === index && clear(c.spot));
      const pick = own ?? free.find((c) => !standby?.has(cellKey(c.at)) && clear(c.spot));
      if (!pick) continue;
      const key = cellKey(pick.at);
      if (!own) standIns.set(key, index);
      taken.push(pick.spot);
      standby.set(key, clock + standby.size * EJECT_STAGGER_S);
    }
  }

  /** Whether a card has ejected far enough to be tapped. */
  function ejected(at: Cell) {
    const key = cellKey(at);
    return ejecting && Boolean(standby?.has(key)) && riseLift(key) > EJECT_LIFT * 0.5;
  }

  /**
   * Once the browsable overview has settled, choose its standby cards: half
   * the photographer's albums, at random, each at one of its cards in view.
   */
  function chooseStandby() {
    if (standby || !overviewTarget || overview < 0.98 || mode !== "field") return;
    if (!browse) return chooseFeatured();
    ejecting = false;
    const lane = columns[laneLock];
    if (laneLock < 0 || !lane?.length) return;
    standby = new Map();
    const wanted = [...lane].sort(() => Math.random() - 0.5).slice(0, Math.ceil(lane.length / 2));
    const free = instanceCells().filter((at) => !locked(at.lane) && inView(at));
    // Nearest the middle of the view first, so the albums stand where they're seen.
    free.sort((a, b) => Math.abs(a.row - selectedCell.row) - Math.abs(b.row - selectedCell.row));
    for (const index of wanted) {
      const at = free.find((cell) => fileAt(cell) === index && !standby?.has(cellKey(cell)) && cellKey(cell) !== cellKey(selectedCell));
      if (at) standby.set(cellKey(at), clock + standby.size * STANDBY_STAGGER_S);
    }
  }

  /** Stand the staircase's and the standby cards up one after another, and the rest back down; true while any moves. */
  function stepRises(dt: number): boolean {
    let moving = false;
    chooseStandby();
    for (const key of standby?.keys() ?? []) if (!rises.has(key)) rises.set(key, spring(0));
    if (rise) {
      for (let behind = 0; behind <= RISE_BEHIND; behind++) {
        const key = cellKey({ lane: rise.lane, row: rise.row - behind });
        if (!rises.has(key)) rises.set(key, spring(0));
      }
    }
    for (const [key, card] of rises) {
      const lane = laneOf(key);
      const row = rowOf(key);
      const selectedHere = lane === selectedCell.lane && row === selectedCell.row;
      const stair = riseHeight({ lane, row });
      const standsBy = standby?.get(key);
      // The staircase's cards go up one after another, and so do the standby cards.
      const due = reduced || (stair > 0 ? !rise || clock - riseAt >= (rise.row - row) * RISE_STAGGER_S : standsBy !== undefined && clock >= standsBy);
      const target = selectedHere || !due ? 0 : stair || (standsBy !== undefined ? (ejecting ? EJECT_LIFT : STANDBY_LIFT) : 0);
      damp(card, target, reduced ? 1000 : 6, dt);
      if (!settled(card, target) || !due) moving = true;
      if (target === 0 && settled(card, 0) && (due || standsBy === undefined)) rises.delete(key);
    }
    return moving;
  }

  // -------------------------------------------------------------- framing --
  let width = 1;
  let height = 1;

  /** The reference's viewport framing for desktop, compact and portrait. */
  function framing(d: number) {
    const aspect = width / height;
    const portrait = aspect < 1.05;
    const compact = !portrait && width < 1100;
    // Wide screens keep the raised card clear of the text on either side,
    // so it is framed a little smaller and nearer the middle than the
    // reference's 5.9 span at 550 x 560.
    const detailSpan = portrait || compact ? DETAIL_SPAN : DESKTOP_DETAIL_SPAN;
    const baseSpan = ARCHIVE_SPAN + (detailSpan - ARCHIVE_SPAN) * d;
    const portraitDetailSpan = Math.max(6.3 / aspect, (3.7 * height) / Math.max(100, 0.54 * height - 156));
    const span = portrait
      ? Math.max(baseSpan, 8.4 / aspect + (portraitDetailSpan - 8.4 / aspect) * d)
      : Math.max(baseSpan, (baseSpan * (16 / 9)) / aspect);
    return {
      span,
      portrait,
      previewY: portrait ? 0.34 : 0.5,
      detailX: portrait ? 0.5 : compact ? 0.27 : 0.375,
      detailY: portrait ? 0.27 + 34 / height : compact ? 0.49 : 0.535
    };
  }

  // ---------------------------------------------------------------- study --
  const study = new Scene();
  study.fog = new Fog(0xeae5e1, 10, 30);
  const studyCamera = new PerspectiveCamera(34, 1, 0.3, 120);
  studyCamera.position.copy(STUDY_HOME);
  const studyLights = addLighting(renderer, study, false);
  const controls = new OrbitControls(studyCamera, canvas);
  controls.enabled = false;
  controls.enableDamping = !reduced;
  controls.dampingFactor = 0.08;
  controls.minDistance = 5;
  controls.maxDistance = 28;
  controls.keyPanSpeed = 14;
  let studyCassette: Cassette | null = null;
  let studyFile = -1;
  let studyToken = 0;
  let sharpeners: (() => void)[] = [];
  const explode = spring(0);
  let exploded = false;
  // The print brought to the front, and where each print stands now.
  let studyFocus = 0;
  let printZ: number[] = [];
  let cameraGoal: Vector3 | null = null;
  let mode: "field" | "study" | "carousel" | "table" | "stage" = "field";
  let carousel: Carousel | null = null;
  let preparingCarousel = false;
  let table: LightTable | null = null;
  // The booking board, the prize deck, the poster easel and the events reel: loaded on demand, one shown at a time.
  let stage: StageModule | null = null;
  const stages: { board?: Board; deck?: Deck; poster?: PosterStage; reel?: Reel; rack?: Rack; shelf?: Shelf } = {};
  let stageToken = 0;
  let stageHandler: ((input: StageInput) => void) | null = null;
  let stageDrag: ((input: StageDrag) => boolean) | null = null;
  /** Pointers a screen took on "down"; their moves and release go to it. */
  const dragged = new Set<number>();
  const stageContext = () => ({ renderer, palette, reduced: () => reduced, lowPower, tier: () => tier, invalidate });

  function buildStudy(index: number) {
    retire(studyCassette);
    const file = files[index];
    const token = ++studyToken;
    const cassette = buildCassette(renderer, palette, options.archiveLabel, cardMaterial, carrierFor(file), file, file.prints);
    cassette.group.position.y = -CARD_H / 2;
    study.add(cassette.group);
    studyCassette = cassette;
    printZ = [];
    sharpeners = [];
    file.prints.forEach((print, j) => {
      const show = (image: HTMLImageElement) => {
        if (token !== studyToken) return;
        cassette.setPhoto(j, image);
        invalidate();
      };
      // Only the front print is fully visible while assembled; the others
      // start as thumbnails and sharpen when the cassette is taken apart.
      if (j === 0 || j === studyFocus || exploded) loadImage(print.med).then(show).catch(() => undefined);
      else {
        loadImage(print.thumb).then(show).catch(() => undefined);
        sharpeners.push(() => loadImage(print.med).then(show).catch(() => undefined));
      }
    });
  }

  function openStudy(index: number) {
    if (!files[index]) return;
    if (mode === "study" && studyFile === index) return;
    if (mode !== "study") enter("study");
    studyFile = index;
    exploded = false;
    studyFocus = 0;
    explode.value = explode.velocity = 0;
    buildStudy(index);
    mode = "study";
    studyCamera.position.copy(STUDY_HOME);
    controls.target.set(0, 0, 0);
    cameraGoal = null;
    controls.enabled = true;
    controls.listenToKeyEvents(window);
    controls.update();
    invalidate();
  }

  function closeStudy() {
    if (mode !== "study") return;
    snapshot();
    leaveStudy();
    mode = "field";
    snapCamera = true;
    invalidate();
  }

  function leaveStudy() {
    controls.enabled = false;
    controls.stopListenToKeyEvents();
    studyToken += 1;
    retire(studyCassette);
    studyCassette = null;
    studyFile = -1;
  }

  function dropEjected() {
    standby = null;
    ejecting = false;
    rises.clear();
  }

  /** Switch the rendered stage, tidying up the one being left. */
  function enter(next: typeof mode) {
    if (mode === next) return false;
    snapshot();
    settleUntil = performance.now() + 1000;
    if (mode === "study") leaveStudy();
    // An album taken apart on the way out goes back together on return.
    if (mode === "field") {
      cancelOpen();
      targetRotation = 0;
      // Each return to the home screen ejects its albums again.
      if (ejecting) dropEjected();
    }
    if (mode === "carousel") carousel?.setHover(-1);
    if (mode === "table") table?.setHover(-1);
    if (mode === "stage") stage?.setHover(-1);
    // A board or deck still loading must not take over another screen.
    if (next !== "stage") stageToken += 1;
    mode = next;
    canvas.style.cursor = "";
    if (next === "field") snapCamera = true;
    invalidate();
    return true;
  }

  let disposed = false;
  const loading: Partial<Record<keyof typeof stages, Promise<StageModule>>> = {};
  /** Load (once) and show the board or the deck, unless another screen took over meanwhile. */
  function showStage<K extends keyof typeof stages>(name: K, create: () => Promise<NonNullable<(typeof stages)[K]>>) {
    const token = ++stageToken;
    let ready = loading[name] as Promise<NonNullable<(typeof stages)[K]>> | undefined;
    if (!ready) {
      ready = create().then(async (module) => {
        if (disposed) module.dispose();
        else {
          stages[name] = module;
          module.resize(width, height);
          // Compile its shaders before it shows, so the wipe into it doesn't stall on them.
          await renderer.compileAsync(module.scene, module.camera).catch(() => undefined);
        }
        return module;
      });
      loading[name] = ready as Promise<StageModule>;
    }
    return ready.then((module) => {
      if (disposed || token !== stageToken) return null;
      const switching = stage !== module;
      if (switching && mode === "stage") snapshot();
      stage = module;
      if (enter("stage") || switching) module.settle();
      invalidate();
      return module;
    });
  }

  controls.addEventListener("start", () => {
    cameraGoal = null;
  });
  controls.addEventListener("change", () => invalidate());

  // ------------------------------------------------------------- palette --
  const toColor = (css: string) => new Color().setStyle(css, SRGBColorSpace);
  function applyPalette() {
    const page = toColor(palette.page);
    renderer.setClearColor(page);
    for (const scene of [field, study]) {
      scene.background = page;
      (scene.fog as Fog).color.copy(page);
      scene.environmentIntensity = palette.dark ? 0.22 : 0.48;
    }
    const card = palette.dark
      ? toColor(palette.raised).lerp(toColor(palette.surface), 0.3)
      : toColor(palette.raised).lerp(page, 0.25);
    cardMaterial.color.copy(card);
    veilColor.value.copy(card);
    screwMaterial.color.copy(toColor(palette.subtle)).lerp(card, 0.3);
    for (const lights of [fieldLights, studyLights]) {
      lights.hemi.intensity = palette.dark ? 0.35 : 0.65;
      lights.key.intensity = palette.dark ? 1.1 : 1.4;
    }
    if (selectedIndex >= 0) buildSelected(selectedIndex);
    if (studyFile >= 0) buildStudy(studyFile);
    carousel?.setPalette(palette);
    table?.setPalette(palette);
    for (const module of Object.values(stages)) module.setPalette(palette);
  }

  // --------------------------------------------------------------- sizing --
  let snapCamera = true;
  // The canvas's place on the page, read once and kept while a pointer moves:
  // reading it on every pointer event can force a layout mid-drag. Forgotten
  // on resize, scroll, and each new pointer, the times it can have moved.
  let rectCache: DOMRect | null = null;
  const canvasRect = () => (rectCache ??= canvas.getBoundingClientRect());
  const forgetRect = () => {
    rectCache = null;
  };
  function resize() {
    forgetRect();
    const rect = canvas.parentElement?.getBoundingClientRect();
    width = Math.max(1, Math.round(rect?.width ?? canvas.clientWidth));
    height = Math.max(1, Math.round(rect?.height ?? canvas.clientHeight));
    // A sheet also reports changes to its height. Reframe without
    // reallocating the canvas if the drawing buffer hasn't changed.
    setPixels(tierPixels());
    camera.aspect = width / height;
    studyCamera.aspect = width / height;
    studyCamera.fov = width / height < 0.8 ? 52 : 34;
    studyCamera.updateProjectionMatrix();
    carousel?.resize(width, height);
    table?.resize(width, height);
    for (const module of Object.values(stages)) module.resize(width, height);
    snapCamera = true;
    invalidate();
  }

  const tierPixels = () => Math.min(window.devicePixelRatio || 1, ambientStill() ? 1 : TIER_PIXELS[tier]);
  // A still frame is drawn at the screen's full density (3x on most phones),
  // past the moving tiers' cap, so cards, posters and text aren't upscaled.
  const restPixels = () => Math.min(window.devicePixelRatio || 1, ambientStill() ? 1 : 3);
  // When things started moving, and whether a frame came slow since.
  let movingSince = -1;
  let slowMove = false;
  // Whether the tier's ratio is held for a move that just ended, and the timer
  // that sharpens the picture once things stay still.
  let lowered = false;
  let sharpenTimer = 0;
  /** How long things stay still before the picture is redrawn sharp. */
  const SHARPEN_MS = 250;
  const logicalSize = new Vector2();
  function setPixels(ratio: number) {
    renderer.getSize(logicalSize);
    if (renderer.getPixelRatio() === ratio && logicalSize.x === width && logicalSize.y === height) return;
    // setPixelRatio already calls setSize. Update all three in one pass.
    renderer.setDrawingBufferSize(width, height, ratio);
  }

  // ----------------------------------------------------------------- loop --
  let raf = 0;
  let last = 0;
  function invalidate() {
    if (disposed || lost || paused || document.hidden) return;
    if (ambientTimer) {
      window.clearTimeout(ambientTimer);
      ambientTimer = 0;
    }
    if (!raf) raf = requestAnimationFrame(frame);
  }
  /**
   * Frames where only idle motion moves (the field's breathing, the cards'
   * bob) come at about 30 a second instead of the screen's 60 or 120: that
   * motion moves a fraction of a pixel a frame, so it looks the same, and an
   * idle title screen no longer keeps the phone drawing flat out. The next
   * one waits AMBIENT_WAIT_MS, then takes the next screen refresh.
   */
  const AMBIENT_WAIT_MS = 24;
  let ambientBefore = false;
  const ambientStill = () => backdrop && width < height * 1.05;
  function ambientFrame() {
    ambientTimer = 0;
    invalidate();
  }

  function visibilityChanged() {
    last = 0;
    if (paused || document.hidden) {
      cancelAnimationFrame(raf);
      raf = 0;
      window.clearTimeout(ambientTimer);
      ambientTimer = 0;
    } else {
      invalidate();
    }
  }

  const worldUp = new Vector3(0, 1, 0);
  const right = new Vector3();
  const up = new Vector3();
  const viewDirection = new Vector3();
  const aim = new Vector3();
  const detailAim = new Vector3();
  const cardPosition = new Vector3();
  const cameraPosition = new Vector3();
  const origin = new Vector3();

  // The field's layout, per frame: the ridge as a row part times a lane part,
  // and the idle waves as row and lane parts (see IDLE_WAVES), each worked out
  // once for the rows and lanes in view rather than once per card.
  const MAX_ROWS = 2 * 46 + 1;
  const MAX_LANES = 2 * 8 + 1;
  const rowRidge = new Float64Array(MAX_ROWS);
  const laneRidge = new Float64Array(MAX_LANES);
  const rowIdle = IDLE_WAVES.map(() => ({ sin: new Float64Array(MAX_ROWS), cos: new Float64Array(MAX_ROWS) }));
  const laneIdle = IDLE_WAVES.map(() => ({ sin: new Float64Array(MAX_LANES), cos: new Float64Array(MAX_LANES) }));
  const cardMatrices = cards.instanceMatrix.array as Float32Array;
  const screwMatrices = cardScrews.instanceMatrix.array as Float32Array;
  const faceMatrices = faces.instanceMatrix.array as Float32Array;
  /** Sends only the instances in use to the GPU, not all MAX_INSTANCES. */
  function upload(attribute: BufferAttribute, items: number) {
    attribute.clearUpdateRanges();
    attribute.addUpdateRange(0, Math.max(1, items) * attribute.itemSize);
    attribute.needsUpdate = true;
  }

  function height3(row: number, lane: number) {
    const ridge = (settlingWave(row - shoulder.value) - stairDrop(row - shoulder.value)) * columnStrength(lane, laneFocus.value);
    let ripple = 0;
    for (const p of pulses) ripple += selectionWave(Math.hypot(row - p.row, (lane - p.lane) * 2.2), clock - p.time);
    const breathing = idleGain > 0 ? idleWave(row, lane, idleClock) * idleGain : 0;
    return ridge + MathUtils.clamp(ripple, -0.6, 0.6) * pulseGain + breathing;
  }

  function stepField(dt: number): Motion {
    let moving = false;
    const rate = (r: number) => (reduced || ambientStill() ? 1000 : r);
    const railTarget = SLOT_Z - selectedCell.row * ROW_SPACING;
    damp(shoulder, selectedCell.row, rate(5), dt);
    damp(laneFocus, selectedCell.lane, rate(4), dt);
    if (!fieldDrag) {
      damp(trackX, selectedCell.lane * COLUMN_SPACING, rate(3.7), dt);
      damp(rail, railTarget, rate(3.7), dt);
    }
    damp(rotation, targetRotation, rate(9), dt);
    damp(apart, apartTarget, rate(13), dt);
    moving ||= !settled(apart, apartTarget);
    if (opened && apart.value > 0.8) finishOpen();
    // Turn back to face the slot before descending, as the reference does.
    // A dragged archive lowers the raised card back into the stack until it settles.
    // Phones have no mouse to point with, so a browsable overview's staircase
    // stands on the album a tap opens there.
    const portrait = width < height * 1.05;
    const browsing = browse && overviewTarget && !fieldDrag;
    // On a photographer's album select the album under the mouse slides up alone.
    const sliding = laneLock >= 0 && !overviewTarget && !detailTarget && !fieldDrag;
    const pointed = browsing ? (portrait || hoverSelected ? selectedCell : hoverCell) : sliding ? hoverCell : null;
    if (pointed) pointedAt = clock;
    // The mouse crossing a gap between two of its cards doesn't bring the staircase down.
    if (!pointed && (browsing || sliding) && clock - pointedAt < 0.3) moving = true;
    else if (!pointed || locked(pointed.lane)) rise = null;
    else if (portrait || !rise || pointed.lane !== rise.lane || rise.row - pointed.row < 0 || rise.row - pointed.row > riseReach()) {
      if (pointed.lane !== rise?.lane || pointed.row !== rise.row) riseAt = clock;
      rise = { ...pointed };
    }
    const liftTarget = fieldDrag
      ? 0
      : overviewTarget
        ? riseHeight(selectedCell)
        : detailTarget ? DETAIL_LIFT : Math.abs(rotation.value) < 0.02 ? PREVIEW_LIFT : lift.value;
    damp(lift, liftTarget, rate(detailTarget ? 8 : 5.5), dt);
    moving ||= !settled(shoulder, selectedCell.row) || !settled(laneFocus, selectedCell.lane);
    moving ||= !fieldDrag && (!settled(trackX, selectedCell.lane * COLUMN_SPACING) || !settled(rail, railTarget));
    moving ||= !settled(lift, liftTarget) || !settled(rotation, targetRotation);

    for (const [key, o] of outgoing) {
      damp(o.lift, 0, rate(4.5), dt);
      if (settled(o.lift, 0)) outgoing.delete(key);
      else moving = true;
    }
    const hoverKey = hoverCell && (!overviewTarget || ejected(hoverCell)) && laneLock < 0 ? cellKey(hoverCell) : null;
    if (hoverKey !== null && !hoverLifts.has(hoverKey)) hoverLifts.set(hoverKey, 0);
    for (const [key, value] of hoverLifts) {
      const target = key === hoverKey ? HOVER_LIFT : 0;
      const next = reduced ? target : MathUtils.lerp(value, target, 1 - Math.exp(-dt * 14));
      if (Math.abs(next - target) > 1e-3) moving = true;
      if (target === 0 && next < 1e-3) hoverLifts.delete(key);
      else hoverLifts.set(key, next);
    }
    if (stepRises(dt)) moving = true;

    if (pulses.length && clock - pulses[0].time >= 3.2) pulses = pulses.filter((p) => clock - p.time < 3.2);
    if (pulses.length) moving = true;
    pulseGain = MathUtils.lerp(pulseGain, detailTarget ? 0 : 1, 1 - Math.exp(-dt * 8));
    // Idle breathing after 2.5 s.
    const idle = !reduced && !ambientStill() && !detailTarget && detail < 0.01 && (overviewTarget || clock - lastInteraction > 2.5);
    idleGain = reduced || ambientStill() ? 0 : MathUtils.lerp(idleGain, idle ? 1 : 0, 1 - Math.exp(-dt * (idle ? 0.8 : 4)));
    // Only the breathing moves: the engine draws it at the ambient rate.
    const ambient = idleGain > 1e-3;
    if (!ambient) idleGain = 0;
    else idleClock += dt;

    const detailGoal = detailTarget
      ? smooth((lift.value - PREVIEW_LIFT) / (DETAIL_LIFT - 0.85 - PREVIEW_LIFT))
      : smooth((lift.value - PREVIEW_LIFT) / (DETAIL_LIFT - PREVIEW_LIFT));
    detail = reduced ? detailGoal : MathUtils.lerp(detail, detailGoal, 1 - Math.exp(-dt * 10));
    if (Math.abs(detail - detailGoal) > 1e-3) moving = true;
    else detail = detailGoal;

    // Menus pull the camera back so the field reads as a backdrop.
    const overviewGoal = overviewTarget ? 1 : 0;
    overview = reduced || ambientStill() ? overviewGoal : MathUtils.lerp(overview, overviewGoal, 1 - Math.exp(-dt * 6));
    if (Math.abs(overview - overviewGoal) > 1e-3) moving = true;
    else overview = overviewGoal;
    const browseGoal = browse ? 1 : 0;
    browseFade = reduced ? browseGoal : MathUtils.lerp(browseFade, browseGoal, 1 - Math.exp(-dt * 3));
    if (Math.abs(browseFade - browseGoal) > 1e-3) moving = true;
    else browseFade = browseGoal;

    damp(isolate, laneLock >= 0 ? 1 : 0, reduced ? 60 : 4, dt);
    if (!settled(isolate, laneLock >= 0 ? 1 : 0)) moving = true;

    // Lay out the visible window of the endless grid.
    const f = framing(detail);
    // Phones browse the field at the archive's own size, not the menus' pulled-back one.
    const span = f.span * (1 + 0.85 * overview * (f.portrait ? 1 - browseFade : 1));
    const lanesHalf = Math.min(8, Math.ceil((span * 1.15) / COLUMN_SPACING) + 2);
    const rowsHalf = Math.min(46, Math.ceil((span * 2.6) / ROW_SPACING) + 6);
    const centerLane = Math.round(trackX.value / COLUMN_SPACING);
    const centerRow = Math.round((SLOT_Z - rail.value) / ROW_SPACING);
    const firstLane = centerLane - lanesHalf;
    const firstRow = centerRow - rowsHalf;
    for (let r = 0; r <= 2 * rowsHalf; r++) {
      const row = firstRow + r;
      rowRidge[r] = settlingWave(row - shoulder.value) - stairDrop(row - shoulder.value);
    }
    for (let l = 0; l <= 2 * lanesHalf; l++) laneRidge[l] = columnStrength(firstLane + l, laneFocus.value);
    if (idleGain > 0) {
      IDLE_WAVES.forEach((w, i) => {
        const phase = (idleClock * Math.PI * 2) / w.period;
        for (let r = 0; r <= 2 * rowsHalf; r++) {
          const a = phase + (firstRow + r) * w.perRow;
          rowIdle[i].sin[r] = Math.sin(a);
          rowIdle[i].cos[r] = Math.cos(a);
        }
        for (let l = 0; l <= 2 * lanesHalf; l++) {
          const b = (firstLane + l) * w.perLane;
          laneIdle[i].sin[l] = Math.sin(b);
          laneIdle[i].cos[l] = Math.cos(b);
        }
      });
    }
    let count = 0;
    let faceCount = 0;
    // Nearest first (the camera sits on the -x, +z side), so the depth test
    // rejects the hidden faces of the dense stack instead of shading them.
    // The field's cards never turn, so each matrix is a scale and a move,
    // written straight into the instance buffers (identity elsewhere).
    for (let l = 0; l <= 2 * lanesHalf; l++) {
      const lane = firstLane + l;
      const x = lane * COLUMN_SPACING - trackX.value;
      // Other photographers' lanes sink out of the way while one is kept to.
      const away = locked(lane) ? isolate.value : 0;
      for (let r = 2 * rowsHalf; r >= 0 && count < MAX_INSTANCES; r--) {
        const row = firstRow + r;
        if (lane === selectedCell.lane && row === selectedCell.row) continue;
        const key = keyOf(lane, row);
        // As height3, from the parts above.
        let y = rowRidge[r] * laneRidge[l];
        if (pulses.length) {
          let ripple = 0;
          for (const p of pulses) ripple += selectionWave(Math.hypot(row - p.row, (lane - p.lane) * 2.2), clock - p.time);
          y += MathUtils.clamp(ripple, -0.6, 0.6) * pulseGain;
        }
        if (idleGain > 0) {
          let breathing = 0;
          for (let i = 0; i < IDLE_WAVES.length; i++) {
            breathing += IDLE_WAVES[i].amp * (rowIdle[i].sin[r] * laneIdle[i].cos[l] + rowIdle[i].cos[r] * laneIdle[i].sin[l]);
          }
          y += breathing * idleGain;
        }
        const raised = rises.size ? riseLift(key) : 0;
        y += BASE_Y - away * 1.6 + raised;
        if (outgoing.size) y += outgoing.get(key)?.lift.value ?? 0;
        if (hoverLifts.size) y += hoverLifts.get(key) ?? 0;
        const z = row * ROW_SPACING + rail.value;
        const index = fileOn(lane, row);
        const slot = coverSlot(index);
        // The card stands after its cover (see CardShape).
        const size = slot >= 0 ? slotSize[slot] : undefined;
        const aspect = printAspect(files[index]?.prints[0]) || (size ? size[0] / size[1] : 0);
        const shape = shapeFor(aspect);
        const o = count * 16;
        cardMatrices[o] = shape.cardW / CARD_W;
        cardMatrices[o + 12] = x;
        cardMatrices[o + 13] = y;
        cardMatrices[o + 14] = z;
        screwMatrices[o + 12] = x + shape.cardW / 2 - 0.24;
        screwMatrices[o + 13] = y + CARD_H - 0.2;
        screwMatrices[o + 14] = z + CARD_D / 2;
        const clear = ejecting && standby?.has(key) ? Math.min(1, raised / EJECT_LIFT) : 0;
        cardClear.setX(count, clear);
        instanceLane[count] = lane;
        instanceRow[count] = row;
        count += 1;
        if (size) {
          // Where the cassette holds its front print, at the size it holds it (see fitPhoto).
          const wide = aspect > shape.photoW / shape.photoH;
          const fitW = !(aspect > 0) || wide ? shape.photoW : shape.photoH * aspect;
          const fitH = !(aspect > 0) ? shape.photoH : wide ? shape.photoW / aspect : shape.photoH;
          const f16 = faceCount * 16;
          faceMatrices[f16] = fitW / PHOTO_W;
          faceMatrices[f16 + 5] = fitH / PHOTO_H;
          faceMatrices[f16 + 12] = x + 0.12;
          faceMatrices[f16 + 13] = y + CARD_H / 2 + 0.02;
          faceMatrices[f16 + 14] = z + CARD_D / 2;
          // The cover's part of its cell, inset half a pixel against bleeding from its neighbours.
          const u = ((slot % ATLAS_COLUMNS) * cell + 0.5) / atlasCanvas.width;
          const v = 1 - (Math.floor(slot / ATLAS_COLUMNS) * cell + size[1] - 0.5) / atlasCanvas.height;
          faceCells.setXYZW(faceCount, u, v, (size[0] - 1) / atlasCanvas.width, (size[1] - 1) / atlasCanvas.height);
          // An ejected cover clears of the menus' veil as it comes up (see veiledMap's use).
          faceFog.setX(faceCount, clear > 0 ? -clear : away * 0.92);
          faceCount += 1;
        }
      }
    }
    instanceCount = count;
    cards.count = cardScrews.count = count;
    upload(cards.instanceMatrix, count);
    upload(cardScrews.instanceMatrix, count);
    upload(cardClear, count);
    faces.count = faceCount;
    upload(faces.instanceMatrix, faceCount);
    upload(faceCells, faceCount);
    upload(faceFog, faceCount);
    if (uploadCovers()) moving = true;
    // Covers show as they are; menus veil them behind their text, the
    // raised card's photograph with them, and less where they can be browsed:
    // not at all in a phone's window, where no text sits over them and a
    // light page's veil reads as a haze.
    veil.value = overview * (0.5 - (f.portrait ? 0.5 : 0.3) * browseFade);

    cardPosition.set(
      selectedCell.lane * COLUMN_SPACING - trackX.value,
      BASE_Y + height3(selectedCell.row, selectedCell.lane) + lift.value,
      selectedCell.row * ROW_SPACING + rail.value
    );
    // A lane kept to none takes the selected card down with the rest.
    const selectedAway = locked(selectedCell.lane) ? isolate.value : 0;
    cardPosition.y -= selectedAway * 1.6;
    if (selected) {
      selected.group.position.copy(cardPosition);
      selected.group.rotation.y = rotation.value;
      selected.group.visible = selectedAway < 0.5;
      selected.layout(apart.value);
    }

    // The camera holds still in the archive (the array moves under it), then
    // turns toward the raised card and keeps it at the framing anchor.
    viewDirection.copy(ARCHIVE_DIRECTION).lerp(DETAIL_DIRECTION, detail).normalize();
    const distance = MathUtils.lerp(ARCHIVE_DISTANCE, DETAIL_DISTANCE, detail);
    right.crossVectors(worldUp, viewDirection).normalize();
    up.crossVectors(viewDirection, right).normalize();
    const pixelScale = height / span;
    if (f.portrait) {
      aim.set(0, BASE_Y + settlingWave(0) + PREVIEW_LIFT + CARD_H / 2, SLOT_Z);
      aim.addScaledVector(up, ((f.previewY - 0.5) * height) / pixelScale);
    } else {
      // Look a little higher than the reference so the standing card keeps
      // its top in frame; menus drop back to the reference view.
      aim.copy(ARCHIVE_AIM);
      aim.y += ARCHIVE_RAISE * (1 - overview);
    }
    detailAim.copy(cardPosition).setY(cardPosition.y + CARD_H / 2);
    detailAim.addScaledVector(right, ((0.5 - f.detailX) * width) / pixelScale);
    detailAim.addScaledVector(up, ((f.detailY - 0.5) * height) / pixelScale);
    aim.lerp(detailAim, detail);
    // Leave the left side of wide screens to the menu.
    if (!f.portrait) aim.addScaledVector(right, (-0.17 * width * overview) / pixelScale);
    cameraPosition.copy(aim).addScaledVector(viewDirection, distance);
    const blend = reduced || snapCamera || ambientStill() ? 1 : 1 - Math.exp(-dt * 8);
    snapCamera = false;
    camera.position.lerp(cameraPosition, blend);
    cameraAim.lerp(aim, blend);
    camera.lookAt(cameraAim);
    const fov = MathUtils.radToDeg(2 * Math.atan(span / (2 * distance)));
    camera.fov = MathUtils.lerp(camera.fov, fov, blend);
    camera.updateProjectionMatrix();
    if (camera.position.distanceTo(cameraPosition) > 1e-3 || Math.abs(camera.fov - fov) > 1e-5) moving = true;
    const fog = field.fog as Fog;
    const rendered = camera.position.distanceTo(cameraAim);
    // A phone's window onto a browsable field keeps its far rows clear too.
    const clear = f.portrait ? browseFade : 0;
    fog.near = rendered + MathUtils.lerp(5, -1, detail) + 10 * clear;
    fog.far = rendered + MathUtils.lerp(25, 12, detail) + 18 * overview + 20 * clear;
    fieldLights.key.position.set(cameraAim.x - 6, cameraAim.y + 14, cameraAim.z - 5);
    fieldLights.key.target.position.copy(cameraAim);
    return moving || (ambient ? "ambient" : false);
  }

  function stepStudy(dt: number): boolean {
    let moving = false;
    const target = exploded ? 1 : 0;
    damp(explode, target, reduced ? 35 : 3.6, dt);
    if (!settled(explode, target)) moving = true;
    if (studyCassette) {
      const prints = studyCassette.parts.prints;
      const n = prints.length;
      const lead = Math.min(studyFocus, n - 1);
      const k = reduced ? 1 : 1 - Math.exp(-dt * 7);
      // Prints peel off one after another rather than as a block; the one
      // brought forward takes the front of the stack and the rest keep order.
      const offsets = prints.map((mesh, j) => {
        const place = j === lead ? 0 : j < lead ? j + 1 : j;
        const depth = n - 1 - place;
        const t = reduced
          ? explode.value
          : MathUtils.clamp(explode.value * (1 + n * 0.06) - (exploded ? place : depth) * 0.06, 0, 1);
        const goal = MathUtils.lerp(CARD_D / 2 + 0.024 + depth * 0.004, 0.3 + depth * 0.42, smooth(t));
        const z = printZ[j] === undefined ? goal : MathUtils.lerp(printZ[j], goal, k);
        if (Math.abs(z - goal) > 1e-4) moving = true;
        printZ[j] = z;
        // Taken apart, the print brought forward rises a little out of the stack.
        const rise = j === lead && lead > 0 ? 0.35 * smooth(explode.value) : 0;
        mesh.position.y = MathUtils.lerp(mesh.position.y, CARD_H / 2 + 0.02 + rise, k);
        return z;
      });
      studyCassette.layout(explode.value, offsets);
      // Keep the exploded stack centred on the orbit target.
      const front = 0.3 + Math.max(0, n - 1) * 0.42 + 1.85;
      studyCassette.group.position.z = MathUtils.lerp(0, -(front - 1.5) / 2, explode.value);
    }
    if (cameraGoal) {
      const k = reduced ? 1 : 1 - Math.exp(-dt * 5.5);
      studyCamera.position.lerp(cameraGoal, k);
      controls.target.lerp(origin, k);
      if (studyCamera.position.distanceTo(cameraGoal) < 0.01) cameraGoal = null;
      moving = true;
    }
    if (controls.update()) moving = true;
    const fog = study.fog as Fog;
    const distance = studyCamera.position.distanceTo(controls.target);
    fog.near = distance - 1;
    fog.far = distance + 12;
    return moving;
  }

  /** The scene and camera on screen now. */
  function view(): [Scene, PerspectiveCamera] {
    if (mode === "carousel" && carousel) return [carousel.scene, carousel.camera];
    if (mode === "table" && table) return [table.scene, table.camera];
    if (mode === "stage" && stage) return [stage.scene, stage.camera];
    if (mode === "study") return [study, studyCamera];
    return [field, camera];
  }

  function frame(now: number) {
    raf = 0;
    const ms = last ? now - last : 0;
    const dt = last ? Math.min(0.05, ms / 1000) : 1 / 60;
    last = now;
    clock = now / 1000;
    let moving: Motion;
    if (mode === "carousel" && carousel) {
      moving = carousel.step(dt);
      // Start decoding the covers while the GPU links the shaders. The
      // previous scene stays visible until this one can draw without blocking.
      if (preparingCarousel) return;
    } else if (mode === "table" && table) moving = table.step(dt);
    else if (mode === "stage" && stage) moving = stage.step(dt);
    else if (mode === "study") moving = stepStudy(dt);
    else moving = stepField(dt);
    // The tier's pixel ratio holds while things move, and a still poster,
    // cover or print is redrawn at the screen's own once things have stayed
    // still for SHARPEN_MS, so it is never left upscaled and soft. A finger
    // carrying the stage drops to the tier from its first frame, so a swipe
    // never starts on the most expensive frames; the wait before sharpening
    // means swipes in quick succession don't resize the buffers between them.
    // A short move without a finger (a hover, a step) keeps the screen's own,
    // unless its frames come slow, so the picture doesn't soften and sharpen
    // again on every touch.
    const held = carry !== null || fieldDrag !== null || dragged.size > 0;
    const active = moving !== false || wipe < 1 || held;
    if (!active) {
      movingSince = -1;
      slowMove = false;
    } else {
      if (movingSince < 0) movingSince = now;
      if (ms > 26) slowMove = true;
    }
    if (active && (held || slowMove || now - movingSince >= 150)) {
      window.clearTimeout(sharpenTimer);
      sharpenTimer = 0;
      lowered = true;
      setPixels(tierPixels());
    } else if (lowered) {
      if (!sharpenTimer) {
        sharpenTimer = window.setTimeout(() => {
          sharpenTimer = 0;
          lowered = false;
          invalidate();
        }, SHARPEN_MS);
      }
    } else {
      setPixels(restPixels());
    }
    renderer.render(...view());
    if (!reduced && !wipeWarmup) {
      // Link the shared transition after the first frame. A very early
      // navigation can cut directly instead of waiting on a program query.
      const task = renderer.compileAsync(wipeScene, wipeCamera);
      wipeWarmup = task;
      task.then(() => {
        if (task === wipeWarmup) wipeReady = true;
      }).catch(() => undefined);
    }
    if (wipe < 1) {
      wipe = reduced ? 1 : Math.min(1, wipe + dt / wipeSeconds);
      // Easing out, so the edge is on screen from the first frames.
      wipeUniforms.progress.value = 1 - (1 - wipe) ** 2;
      renderer.autoClear = false;
      renderer.render(wipeScene, wipeCamera);
      renderer.autoClear = true;
      moving = true;
    }
    // Idle frames come at the ambient rate, so their spacing says nothing about the device.
    const ambient = moving === "ambient" && !held;
    if (ms && !ambient && !ambientBefore) measure(ms, now);
    ambientBefore = ambient;
    if (ambient) {
      if (ambientStill()) last = 0;
      else ambientTimer = window.setTimeout(ambientFrame, AMBIENT_WAIT_MS);
    } else if (moving) invalidate();
    else last = 0;
  }

  // ------------------------------------------------------------- quality --
  let samples = 0;
  let sampleMs = 0;
  let slowReported = false;
  // A tier dropped for one slow stretch (a tab coming back, a big texture
  // upload) comes back after FAST_RUNS fast measurements in a row, under the
  // better tier's limit with room to spare (85% of it: a 60 Hz screen's frames
  // are 16.7 ms, so tier 0's 20 ms leaves 17). A tier that drops again after
  // coming back stays, so a device on the edge doesn't flip between the two.
  const FAST_RUNS = 5;
  const firstTier = tier;
  let fastRuns = 0;
  let cameBack = false;
  let recovered = false;
  // Shader compiles and texture uploads stall the first frames of a stage.
  let settleUntil = performance.now() + 2000;
  /** Average frame times while things move; a slow run drops a tier. */
  function measure(ms: number, now: number) {
    if (document.hidden || now < settleUntil) {
      samples = sampleMs = 0;
      return;
    }
    // A stalled frame counts as 250 ms, so one long task can't decide alone.
    samples += 1;
    sampleMs += Math.min(ms, 250);
    if (samples < 40 && (samples < 6 || sampleMs < 1500)) return;
    const average = sampleMs / samples;
    samples = sampleMs = 0;
    if (average <= TIER_SLOW_MS[tier]) {
      fastRuns = tier > firstTier && !recovered && average < TIER_SLOW_MS[tier - 1] * 0.85 ? fastRuns + 1 : 0;
      if (fastRuns < FAST_RUNS) return;
      fastRuns = 0;
      cameBack = true;
      tier -= 1;
      canvas.dataset.tier = String(tier);
      setShadows(renderer, tier === 0);
      resize();
      settleUntil = now + 500;
      return;
    }
    fastRuns = 0;
    if (tier < 2) {
      recovered = cameBack;
      tier += 1;
      canvas.dataset.tier = String(tier);
      setShadows(renderer, false);
      resize();
      settleUntil = now + 500;
    } else if (!slowReported) {
      slowReported = true;
      options.onTrouble("slow");
    }
  }

  // --------------------------------------------------------- transitions --
  // Moving between stages wipes the old stage's last frame away along a
  // diagonal with an accent edge, instead of cutting. Reduced motion cuts.
  const WIPE_SECONDS = 0.3;
  let wipeTexture: FramebufferTexture | null = null;
  const bufferSize = new Vector2();
  const wipeUniforms = {
    map: { value: null as FramebufferTexture | null },
    progress: { value: 1 },
    edge: { value: new Color() },
    // 1 for a colour change: the new colours spread out from the middle instead of wiping across.
    spread: { value: 0 },
    aspect: { value: 1 }
  };
  let wipeSeconds = WIPE_SECONDS;
  const wipeScene = new Scene();
  const wipeCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const wipeQuad = new Mesh(
    new PlaneGeometry(2, 2),
    new ShaderMaterial({
      uniforms: wipeUniforms,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
      fragmentShader: `
        uniform sampler2D map;
        uniform float progress;
        uniform vec3 edge;
        uniform float spread;
        uniform float aspect;
        varying vec2 vUv;
        void main() {
          vec3 old = texture2D(map, vUv).rgb;
          if (spread > 0.5) {
            float r = length((vUv - 0.5) * vec2(aspect, 1.0)) / length(vec2(aspect, 1.0) * 0.5);
            gl_FragColor = vec4(old, smoothstep(0.0, 0.25, r - (progress * 1.25 - 0.25)));
            return;
          }
          float k = vUv.x * 0.82 + (1.0 - vUv.y) * 0.18 - (progress * 1.3 - 0.15);
          if (k < 0.0) discard;
          float band = 1.0 - smoothstep(0.0, 0.012, k);
          float shade = 1.0 - smoothstep(0.0, 0.08, k);
          gl_FragColor = vec4(mix(old * (1.0 - shade * 0.18), edge, band), 1.0);
        }`
    })
  );
  wipeQuad.frustumCulled = false;
  wipeScene.add(wipeQuad);

  /** Keep the frame on screen now, to wipe away once the next stage draws (or, `spread`, to fade out from the middle). */
  function snapshot(spread = false) {
    if (reduced || !wipeReady || lost || paused || ambientStill()) return;
    if (mode === "carousel" && preparingCarousel) return;
    renderer.render(...view());
    // A wipe still running stays in the picture, so leaving again mid-wipe
    // carries on from what is on screen instead of jumping.
    if (wipe < 1 && wipeUniforms.map.value) {
      renderer.autoClear = false;
      renderer.render(wipeScene, wipeCamera);
      renderer.autoClear = true;
    }
    renderer.getDrawingBufferSize(bufferSize);
    if (!wipeTexture || wipeTexture.image.width !== bufferSize.x || wipeTexture.image.height !== bufferSize.y) {
      wipeTexture?.dispose();
      wipeTexture = new FramebufferTexture(bufferSize.x, bufferSize.y);
    }
    renderer.copyFramebufferToTexture(wipeTexture);
    wipeUniforms.map.value = wipeTexture;
    wipeUniforms.edge.value.setStyle(palette.accent, SRGBColorSpace).convertLinearToSRGB();
    wipeUniforms.spread.value = spread ? 1 : 0;
    wipeUniforms.aspect.value = width / height;
    wipeSeconds = spread ? 0.32 : WIPE_SECONDS;
    wipe = 0;
    invalidate();
  }

  // ---------------------------------------------------------- context loss --
  // Mobile Safari drops WebGL under memory pressure. three.js keeps the
  // context restorable; if it isn't back soon, the site offers the classic page.
  function onContextLost() {
    lost = true;
    window.clearTimeout(ambientTimer);
    ambientTimer = 0;
    cancelAnimationFrame(raf);
    raf = 0;
    lostTimer = window.setTimeout(() => options.onTrouble("lost"), 3000);
  }
  function onContextRestored() {
    lost = false;
    clearTimeout(lostTimer);
    wipeReady = false;
    wipeWarmup = null;
    restoreLighting(renderer);
    wipeTexture?.dispose();
    wipeTexture = null;
    wipe = 1;
    last = 0;
    resize();
    options.onTrouble("restored");
  }
  canvas.addEventListener("webglcontextlost", onContextLost);
  canvas.addEventListener("webglcontextrestored", onContextRestored);

  // ------------------------------------------------------------- pointers --
  const raycaster = new Raycaster();
  const pointer = new Vector2();
  let down: { x: number; y: number; t: number; id: number; rotation: number } | null = null;
  let hoverFrame = 0;

  function pick(clientX: number, clientY: number): { cell: Cell; selected: boolean } | null {
    const rect = canvasRect();
    pointer.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const targets: Object3D[] = [cards];
    if (selected && !locked(selectedCell.lane)) targets.push(selected.group);
    const hit = raycaster.intersectObjects(targets, true)[0];
    if (!hit) return null;
    if (hit.object === cards && hit.instanceId !== undefined && hit.instanceId < instanceCount) {
      const cell = { lane: instanceLane[hit.instanceId], row: instanceRow[hit.instanceId] };
      return !locked(cell.lane) ? { cell, selected: false } : null;
    }
    return { cell: selectedCell, selected: true };
  }

  /** Whether a point on the canvas lies on the selected card. */
  function onSelected(clientX: number, clientY: number) {
    if (!selected) return false;
    const rect = canvasRect();
    pointer.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    return raycaster.intersectObject(selected.group, true).length > 0;
  }

  /** Taps and swipes on the carousel and the light table. */
  function stagePointerUp(e: PointerEvent, dx: number, dy: number, elapsed: number) {
    if (e.type === "pointercancel") return;
    const rect = canvasRect();
    const tap = Math.hypot(dx, dy) < 8 && elapsed < 600;
    if (mode === "carousel" && carousel) {
      if (tap) {
        const index = carousel.pick(e.clientX, e.clientY, rect);
        if (index >= 0) options.onCard(index, index === carousel.focus());
      } else if (Math.abs(dx) > 36 && Math.abs(dx) > Math.abs(dy) * 1.3 && elapsed < 1400) {
        options.onCard(carousel.focus() + (dx < 0 ? 1 : -1), false);
      }
    } else if (mode === "table" && table && tableRaised) {
      if (!tap && Math.abs(dx) > 36 && Math.abs(dx) > Math.abs(dy) * 1.3 && elapsed < 1400) {
        options.onPrint(table.focus() + (dx < 0 ? 1 : -1), true);
      }
    } else if (mode === "table" && table && !tableRaised) {
      // A screen that manages the prints (the Dashboard) takes the table's taps and swipes.
      if (tap) {
        const index = table.pick(e.clientX, e.clientY, rect);
        if (index >= 0) {
          if (stageHandler) stageHandler({ kind: "pick", index });
          else options.onPrint(index, true);
        }
      } else if (Math.abs(dy) > 36 && Math.abs(dy) > Math.abs(dx) * 1.3 && elapsed < 1400) {
        const direction = dy < 0 ? 1 : -1;
        if (stageHandler) stageHandler({ kind: "wheel", direction });
        else options.onPrint(table.focus() + direction * table.columns(), false);
      }
    } else if (mode === "stage" && stage) {
      if (tap) {
        const index = stage.pick(e.clientX, e.clientY, rect);
        if (index >= 0) stageHandler?.({ kind: "pick", index, part: stage.pickPart?.(e.clientX, e.clientY, rect) ?? -1 });
        return;
      }
      const major = Math.max(Math.abs(dx), Math.abs(dy));
      if (major < 36 || major < Math.min(Math.abs(dx), Math.abs(dy)) * 1.3 || elapsed > 1400) return;
      if (Math.abs(dx) > Math.abs(dy)) stageHandler?.({ kind: "swipe", x: dx < 0 ? 1 : -1, y: 0 });
      else stageHandler?.({ kind: "swipe", x: 0, y: dy < 0 ? 1 : -1 });
    }
  }

  function stagePointerMove(e: PointerEvent) {
    if (e.pointerType !== "mouse" || hoverFrame) return;
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0;
      const rect = canvasRect();
      if (mode === "carousel" && carousel) {
        carousel.setPointer(((e.clientX - rect.left) / rect.width) * 2 - 1, ((e.clientY - rect.top) / rect.height) * 2 - 1);
        const index = carousel.pick(e.clientX, e.clientY, rect);
        carousel.setHover(index);
        canvas.style.cursor = index >= 0 ? "pointer" : "";
      } else if (mode === "table" && table) {
        const index = tableRaised ? -1 : table.pick(e.clientX, e.clientY, rect);
        table.setHover(index);
        canvas.style.cursor = index >= 0 ? "pointer" : "";
      } else if (mode === "stage" && stage) {
        const index = stage.pick(e.clientX, e.clientY, rect);
        stage.setHover(index);
        canvas.style.cursor = index >= 0 ? "pointer" : "";
      }
    });
  }

  // ------------------------------------------------------------- dragging --
  /** What a drag carries now: the carousel, the light table or a stage that follows drags. */
  function follower(): Follow | null {
    if (mode === "carousel") return carousel?.follow ?? null;
    if (mode === "table") return tableRaised ? null : (table?.follow ?? null);
    if (mode === "stage") return stage?.follow ?? null;
    return null;
  }

  /** Tells the screen which item a drag or the wheel left the carousel, the table or a stage on. */
  function commitFocus(index: number) {
    if (mode === "carousel") options.onCard(index, false);
    else if (mode === "table") {
      if (stageHandler) stageHandler({ kind: "pick", index, moved: true });
      else options.onPrint(index, false);
    } else if (mode === "stage") stageHandler?.({ kind: "pick", index, moved: true });
  }

  /** Past 10 px along the stage's own direction, a press becomes a drag that carries the stage. */
  function carryMove(e: PointerEvent) {
    if (carry) {
      if (carry.id !== e.pointerId) return true;
      carry.position = carry.start - ((carry.axis === "x" ? e.clientX : e.clientY) - carry.anchor) / carry.pitch;
      carry.follow.hold(carry.position);
      carrySpeed.push(performance.now(), carry.position);
      return true;
    }
    if (!down || down.id !== e.pointerId) return false;
    const follow = follower();
    const axes = follow?.dragAxis();
    if (!follow || !axes || (follow.fingersOnly && e.pointerType === "mouse")) return false;
    const axis = axes === "xy" ? (Math.abs(e.clientX - down.x) >= Math.abs(e.clientY - down.y) ? "x" : "y") : axes;
    const along = axis === "x" ? e.clientX - down.x : e.clientY - down.y;
    const across = axis === "x" ? e.clientY - down.y : e.clientX - down.x;
    if (Math.abs(along) < 10 || Math.abs(along) <= Math.abs(across)) return false;
    const start = follow.grab(axis);
    carry = { follow, id: e.pointerId, axis, anchor: axis === "x" ? e.clientX : e.clientY, start, position: start, pitch: follow.pitch(axis), from: follow.index() };
    carrySpeed.clear();
    carrySpeed.push(performance.now(), start);
    canvas.setPointerCapture(e.pointerId);
    carousel?.setHover(-1);
    table?.setHover(-1);
    stage?.setHover(-1);
    canvas.style.cursor = "grabbing";
    return true;
  }

  /** Lets a carried stage go at the finger's speed; it comes to rest on the item it coasts to. */
  function carryUp(e: PointerEvent) {
    const drag = carry;
    if (!drag || drag.id !== e.pointerId) return false;
    carry = null;
    canvas.style.cursor = "";
    const cancelled = e.type === "pointercancel";
    const now = performance.now();
    const velocity = cancelled || reduced ? 0 : carrySpeed.speed(now);
    carrySpeed.clear();
    // A clear swipe (RhineLabUI's 36 px within 1.4 s) moves at least one item.
    let swipe = 0;
    if (!cancelled && down) {
      const moved = drag.axis === "x" ? e.clientX - down.x : e.clientY - down.y;
      if (Math.abs(moved) > 36 && now - down.t < 1400) swipe = moved < 0 ? 1 : -1;
    }
    down = null;
    const index = drag.follow.release(drag.position + velocity / FLING_FRICTION, velocity, swipe);
    // Unless another screen took over meanwhile, it tells the screen where it stopped.
    if (follower() === drag.follow && index !== drag.from) commitFocus(index);
    lastInteraction = clock;
    return true;
  }

  const dragFrom = new Vector3();
  const dragTo = new Vector3();
  /** The album field moves under a finger both ways: lanes across, files up and down. */
  function fieldMove(e: PointerEvent) {
    const drag = fieldDrag;
    if (drag) {
      if (drag.id !== e.pointerId) return true;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      const { perLane: a, perRow: b } = drag;
      // The card under the finger stays under it: solve the screen move for lanes and rows.
      const det = a.x * b.y - a.y * b.x;
      let lanes = 0;
      let rows: number;
      if (laneLock >= 0 || Math.abs(det) < 1) rows = -(dx * b.x + dy * b.y) / Math.max(1, b.x * b.x + b.y * b.y);
      else {
        lanes = (-dx * b.y + dy * b.x) / det;
        rows = (dx * a.y - dy * a.x) / det;
      }
      drag.at = { lane: drag.lane + lanes, row: drag.row + rows };
      trackX.value = drag.at.lane * COLUMN_SPACING;
      rail.value = SLOT_Z - drag.at.row * ROW_SPACING;
      trackX.velocity = rail.velocity = 0;
      const now = performance.now();
      laneSpeed.push(now, drag.at.lane);
      rowSpeed.push(now, drag.at.row);
      lastInteraction = clock;
      invalidate();
      return true;
    }
    if (!down || down.id !== e.pointerId || detailTarget || (overviewTarget && !browse)) return false;
    if (Math.hypot(e.clientX - down.x, e.clientY - down.y) < 10) return false;
    const y = BASE_Y + CARD_H / 2;
    dragFrom.set(0, y, SLOT_Z);
    const perLane = screenStep(camera, dragFrom, dragTo.set(COLUMN_SPACING, y, SLOT_Z), width, height);
    const perRow = screenStep(camera, dragFrom, dragTo.set(0, y, SLOT_Z + ROW_SPACING), width, height);
    const lane = trackX.value / COLUMN_SPACING;
    const row = (SLOT_Z - rail.value) / ROW_SPACING;
    fieldDrag = { id: e.pointerId, x: e.clientX, y: e.clientY, lane, row, at: { lane, row }, perLane, perRow };
    trackX.velocity = rail.velocity = 0;
    laneSpeed.clear();
    rowSpeed.clear();
    laneSpeed.push(performance.now(), lane);
    rowSpeed.push(performance.now(), row);
    canvas.setPointerCapture(e.pointerId);
    setHover(null, false);
    canvas.style.cursor = "grabbing";
    invalidate();
    return true;
  }

  /** The field coasts on at the finger's speed and the album it stops on rises. */
  function fieldUp(e: PointerEvent) {
    const drag = fieldDrag;
    if (!drag || drag.id !== e.pointerId) return false;
    fieldDrag = null;
    canvas.style.cursor = "";
    const cancelled = e.type === "pointercancel";
    const now = performance.now();
    const still = cancelled || reduced;
    const vLane = still || laneLock >= 0 ? 0 : laneSpeed.speed(now);
    const vRow = still ? 0 : rowSpeed.speed(now);
    const cell = {
      lane: laneLock >= 0 ? selectedCell.lane : Math.round(drag.at.lane + vLane / FLING_FRICTION),
      row: Math.round(drag.at.row + vRow / FLING_FRICTION)
    };
    // A clear swipe that would settle back still moves one album, along the way it went furthest.
    if (!cancelled && down && cell.lane === selectedCell.lane && cell.row === selectedCell.row) {
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      if (moved > 36 && now - down.t < 1400) {
        const lanes = drag.at.lane - drag.lane;
        const rows = drag.at.row - drag.row;
        const lanePixels = laneLock >= 0 ? 0 : Math.abs(lanes) * Math.hypot(drag.perLane.x, drag.perLane.y);
        const rowPixels = Math.abs(rows) * Math.hypot(drag.perRow.x, drag.perRow.y);
        if (lanePixels > rowPixels) cell.lane += Math.sign(lanes);
        else if (rows) cell.row += Math.sign(rows);
      }
    }
    down = null;
    trackX.velocity = vLane * COLUMN_SPACING;
    rail.velocity = -vRow * ROW_SPACING;
    laneSpeed.clear();
    rowSpeed.clear();
    const index = fileAt(cell);
    pendingCell = cell;
    select(index);
    options.onPick(index);
    return true;
  }

  function onPointerDown(e: PointerEvent) {
    forgetRect();
    if (mode === "stage" && stageDrag?.({ phase: "down", id: e.pointerId, clientX: e.clientX, clientY: e.clientY, rect: canvasRect() })) {
      dragged.add(e.pointerId);
      canvas.setPointerCapture(e.pointerId);
      return;
    }
    if (mode === "carousel" || mode === "table" || mode === "stage" || mode === "study") {
      down = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId, rotation: 0 };
      return;
    }
    if (mode !== "field") return;
    down = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId, rotation: targetRotation };
    if (detailTarget) canvas.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e: PointerEvent) {
    if (dragged.has(e.pointerId)) {
      stageDrag?.({ phase: "move", id: e.pointerId, clientX: e.clientX, clientY: e.clientY, rect: canvasRect() });
      return;
    }
    if (mode === "carousel" || mode === "table" || mode === "stage") {
      if (carryMove(e)) return;
      if (
        mode === "stage" &&
        e.pointerType === "mouse" &&
        e.buttons === 0 &&
        stageDrag?.({ phase: "hover", clientX: e.clientX, clientY: e.clientY, rect: canvasRect(), cursor: (shape) => (canvas.style.cursor = shape) })
      ) {
        return;
      }
      return stagePointerMove(e);
    }
    if (mode !== "field") return;
    if (down && down.id === e.pointerId && detailTarget && !opened && lift.value > 3.3) {
      // Drag to inspect the raised card, within the reference's ±0.8 rad.
      targetRotation = MathUtils.clamp(down.rotation + (e.clientX - down.x) * 0.006, -MAX_ROTATION, MAX_ROTATION);
      lastInteraction = clock;
      invalidate();
      return;
    }
    if (fieldMove(e)) return;
    if (e.pointerType !== "mouse" || (overviewTarget && !browse && !ejecting) || hoverFrame) return;
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = 0;
      if (mode !== "field" || (overviewTarget && !browse && !ejecting)) return;
      // The home screen's field answers only on its ejected albums.
      if (overviewTarget && !browse) {
        const hit = pick(e.clientX, e.clientY);
        const on = hit && !hit.selected && ejected(hit.cell) ? hit.cell : null;
        canvas.style.cursor = on ? "pointer" : "";
        setHover(on, false);
        return;
      }
      // The raised album opens on a tap; the cards below it don't.
      if (detailTarget) {
        canvas.style.cursor = onSelected(e.clientX, e.clientY) ? "pointer" : "";
        return;
      }
      const hit = pick(e.clientX, e.clientY);
      canvas.style.cursor = hit ? "pointer" : "";
      setHover(hit && !hit.selected ? hit.cell : null, Boolean(hit?.selected) && overviewTarget);
    });
  }

  /** The card under the mouse, lifted a little, and told to the browsable overview. */
  function setHover(cell: Cell | null, onSelectedCard: boolean) {
    if (cell?.lane === hoverCell?.lane && cell?.row === hoverCell?.row && onSelectedCard === hoverSelected) return;
    hoverCell = cell;
    hoverSelected = onSelectedCard;
    invalidate();
    if (browse || ejecting) options.onHover?.(hoverSelected ? selectedIndex : hoverCell ? fileAt(hoverCell) : -1);
  }

  function onPointerUp(e: PointerEvent) {
    if (dragged.delete(e.pointerId)) {
      const phase = e.type === "pointercancel" ? "cancel" : "up";
      stageDrag?.({ phase, id: e.pointerId, clientX: e.clientX, clientY: e.clientY, rect: canvasRect() });
      return;
    }
    if (carryUp(e) || fieldUp(e)) return;
    if (!down || down.id !== e.pointerId) return;
    const dx = e.clientX - down.x;
    const dy = e.clientY - down.y;
    const elapsed = performance.now() - down.t;
    down = null;
    if (mode === "carousel" || mode === "table" || mode === "stage") return stagePointerUp(e, dx, dy, elapsed);
    if (mode === "study") {
      // A tap (not an orbit) on a print brings it forward.
      if (Math.hypot(dx, dy) >= 6 || elapsed > 600 || !studyCassette) return;
      const rect = canvasRect();
      pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(pointer, studyCamera);
      const prints = studyCassette.parts.prints;
      const hit = raycaster.intersectObjects([...prints, studyCassette.parts.cover], true)[0];
      const index = hit ? prints.indexOf(hit.object as Mesh) : -1;
      if (index >= 0) options.onStudyPick?.(index);
      return;
    }
    if (mode !== "field" || e.type === "pointercancel") return;
    const tap = Math.hypot(dx, dy) < 8 && elapsed < 600;
    if (overviewTarget) {
      // A browsable overview opens the album tapped, selected or not, and the home screen an ejected album.
      const hit = tap ? pick(e.clientX, e.clientY) : null;
      if (!hit || (!browse && (hit.selected || !ejected(hit.cell)))) return;
      if (!hit.selected) pendingCell = hit.cell;
      options.onOpen(hit.selected ? selectedIndex : fileAt(hit.cell));
      return;
    }
    if (detailTarget) {
      if (tap && onSelected(e.clientX, e.clientY)) options.onEnter(selectedIndex);
      return;
    }
    if (tap) {
      const hit = pick(e.clientX, e.clientY);
      if (!hit) return;
      if (hit.selected) options.onOpen(selectedIndex);
      else {
        pendingCell = hit.cell;
        options.onPick(fileAt(hit.cell));
      }
      return;
    }
    // Reference swipe rules: 36 px, a clear main direction, within 1.4 s.
    const major = Math.max(Math.abs(dx), Math.abs(dy));
    const minor = Math.min(Math.abs(dx), Math.abs(dy));
    if (major < 36 || major < minor * 1.3 || elapsed > 1400) return;
    if (Math.abs(dx) > Math.abs(dy)) {
      if (laneLock < 0) options.onStep({ axis: "column", direction: dx < 0 ? 1 : -1 });
    } else options.onStep({ axis: "file", direction: dy < 0 ? 1 : -1 });
  }

  function onPointerLeave() {
    carousel?.setHover(-1);
    carousel?.setPointer(0, 0);
    table?.setHover(-1);
    stage?.setHover(-1);
    setHover(null, false);
  }

  let wheelAt = 0;
  let wheelSum = 0;
  let tableRaised = false;
  /** Whole steps the wheel has added up to: 100 px a step, at most 3 at once, as RhineLabUI's wheel. */
  function wheelSteps(e: WheelEvent) {
    const now = performance.now();
    const delta = e.deltaY * (e.deltaMode === 1 ? 34 : e.deltaMode === 2 ? height : 1);
    if (now - wheelAt > 180 || Math.sign(delta) !== Math.sign(wheelSum)) wheelSum = 0;
    wheelAt = now;
    wheelSum += delta;
    const steps = Math.trunc(wheelSum / 100);
    wheelSum -= steps * 100;
    return MathUtils.clamp(steps, -3, 3);
  }

  function onWheel(e: WheelEvent) {
    if (mode === "study") return;
    e.preventDefault();
    if (mode === "stage" && stageDrag?.({ phase: "wheel", deltaY: e.deltaY, clientX: e.clientX, clientY: e.clientY, rect: canvasRect() })) return;
    if (carry || fieldDrag) return;
    if (mode === "carousel" || mode === "table" || mode === "stage") {
      const steps = wheelSteps(e);
      if (!steps) return;
      if (mode === "table" && tableRaised && table) {
        options.onPrint(table.focus() + (steps > 0 ? 1 : -1), true);
        return;
      }
      // Several steps land at once, so the stage takes its new focus here and the screen follows.
      const follow = follower();
      if (mode === "carousel" && carousel) {
        const from = carousel.focus();
        carousel.setFocus(from + steps);
        if (carousel.focus() !== from) commitFocus(carousel.focus());
      } else if (mode === "table" && table) {
        const from = table.focus();
        table.setFocus(from + steps * table.columns());
        if (table.focus() !== from) commitFocus(table.focus());
      } else if (mode === "stage" && follow?.dragAxis() && !follow.fingersOnly && stage?.setFocus) {
        const from = follow.index();
        stage.setFocus(from + steps);
        if (follow.index() !== from) commitFocus(follow.index());
      } else if (mode === "stage") stageHandler?.({ kind: "wheel", direction: steps > 0 ? 1 : -1 });
      return;
    }
    if (detailTarget || (overviewTarget && !browse)) return;
    const steps = wheelSteps(e);
    if (!steps) return;
    const cell = { lane: selectedCell.lane, row: selectedCell.row + steps };
    const index = fileAt(cell);
    pendingCell = cell;
    select(index);
    options.onPick(index);
  }

  document.addEventListener("visibilitychange", visibilityChanged);
  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);
  canvas.addEventListener("pointerleave", onPointerLeave);
  canvas.addEventListener("wheel", onWheel, { passive: false });
  canvas.addEventListener("pointerenter", forgetRect);
  window.addEventListener("scroll", forgetRect, { capture: true, passive: true });
  const observer = new ResizeObserver(resize);
  if (canvas.parentElement) observer.observe(canvas.parentElement);
  // A phone's bottom sheet growing or shrinking changes the room the scenes frame into.
  onSheet(resize);

  applyPalette();
  resize();

  return {
    neighbour(move) {
      const cell = move.axis === "file"
        ? { lane: selectedCell.lane, row: selectedCell.row + move.direction }
        : { lane: selectedCell.lane + move.direction, row: selectedCell.row };
      pendingCell = cell;
      return fileAt(cell);
    },
    select,
    setDetail,
    openAlbum,
    setLane(column) {
      if (column === laneLock) return;
      laneLock = column;
      standby = null;
      // The home screen's ejected albums can stand on another photographer's
      // card (see chooseFeatured). Kept to the album's own lane, that card
      // would sink with the rest and take the raised album out of view, so
      // the album moves to its nearest card of its own.
      if (selectedIndex >= 0 && files[selectedIndex]?.column === column && locked(selectedCell.lane)) select(selectedIndex);
      invalidate();
    },
    setStudyFocus(index) {
      if (index === studyFocus) return;
      studyFocus = index;
      const print = studyFile >= 0 ? files[studyFile]?.prints[index] : undefined;
      const token = studyToken;
      if (print && studyCassette) {
        const cassette = studyCassette;
        loadImage(print.med)
          .then((image) => {
            if (token !== studyToken) return;
            cassette.setPhoto(index, image);
            invalidate();
          })
          .catch(() => undefined);
      }
      invalidate();
    },
    setOverview(next) {
      if (!next && ejecting) {
        standby = null;
        ejecting = false;
      }
      overviewTarget = next;
      if (next) setHover(null, false);
      lastInteraction = clock;
      invalidate();
    },
    setFeatured(next) {
      const same = (list: number[]) => list.length === next.length && list.every((index, i) => index === next[i]);
      if (same(featured)) return;
      // Stand-ins stay put while the same albums come and go, so a card keeps its cover.
      if (next.length && !same(lastFeatured)) standIns.clear();
      if (next.length) lastFeatured = next;
      featured = next.filter((index) => files[index]);
      // The ejected cards sink back into the field, to eject again next time.
      if (ejecting) {
        standby = null;
        ejecting = false;
      }
      setHover(null, false);
      invalidate();
    },
    setBrowse(next) {
      if (next === browse) return;
      setHover(null, false);
      browse = next;
      // Each visit to the overview stands its own standby cards up.
      standby = null;
      if (!next) canvas.style.cursor = "";
      invalidate();
    },
    openStudy,
    closeStudy,
    setExploded(next) {
      if (mode !== "study") return;
      exploded = next;
      if (next) {
        for (const sharpen of sharpeners) sharpen();
        sharpeners = [];
      }
      cameraGoal = (exploded ? STUDY_EXPLODED : STUDY_HOME).clone();
      invalidate();
    },
    resetView() {
      if (mode !== "study") return;
      cameraGoal = (exploded ? STUDY_EXPLODED : STUDY_HOME).clone();
      invalidate();
    },
    setPalette(next) {
      // The root's style changes for other reasons too; only real colour changes count.
      if ((Object.keys(next) as (keyof EnginePalette)[]).every((k) => next[k] === palette[k])) return;
      // A theme or colour change spreads out over the scene, unless a wipe already hides it.
      if (wipe >= 1) snapshot(true);
      palette = next;
      applyPalette();
      invalidate();
    },
    setPaused(next) {
      if (next === paused) return;
      paused = next;
      visibilityChanged();
    },
    setBackdrop(next) {
      if (next === backdrop) return;
      backdrop = next;
      invalidate();
    },
    setReducedMotion(next) {
      // Still slow with less motion: say so again, for the classic site.
      if (next && !reduced) {
        slowReported = false;
        samples = sampleMs = 0;
        settleUntil = performance.now() + 500;
      }
      reduced = next;
      controls.enableDamping = !next;
      if (next) {
        pulses = [];
        wipe = 1;
        if (opened) finishOpen();
      }
      invalidate();
    },
    showField() {
      enter("field");
    },
    showCarousel(focus, standing) {
      if (!carousel) {
        carousel = createCarousel({ ...stageContext(), cards: options.cards, previews: options.previews });
        carousel.resize(width, height);
        preparingCarousel = true;
        renderer.compileAsync(carousel.scene, carousel.camera).catch(() => undefined).then(() => {
          preparingCarousel = false;
          if (mode === "carousel") invalidate();
        });
      }
      carousel.setFocus(focus);
      carousel.setStanding(standing);
      if (enter("carousel")) carousel.settle();
      invalidate();
    },
    showTable(key, prints, focus, raised) {
      if (!table) {
        table = createLightTable({ ...stageContext(), onRaised: options.onRaised });
        table.resize(width, height);
      }
      table.setPrints(key, prints);
      table.setFocus(focus);
      table.setRaised(raised);
      tableRaised = raised;
      if (raised) table.setHover(-1);
      if (enter("table")) table.settle();
      invalidate();
    },
    markTable(picked, cover) {
      table?.setMarks(picked, cover);
    },
    showBoard() {
      return showStage("board", () => import("./board").then((m) => m.createBoard(stageContext())));
    },
    showDeck() {
      return showStage("deck", () => import("./deck").then((m) => m.createDeck(stageContext())));
    },
    showPoster() {
      return showStage("poster", () => import("./poster").then((m) => m.createPosterStage(stageContext())));
    },
    showReel() {
      return showStage("reel", () => import("./reel").then((m) => m.createReel(stageContext())));
    },
    showRack() {
      return showStage("rack", () => import("./rack").then((m) => m.createRack(stageContext())));
    },
    showShelf() {
      return showStage("shelf", () => import("./shelf").then((m) => m.createShelf(stageContext())));
    },
    prefetchStages() {
      void Promise.all([import("./board"), import("./deck"), import("./poster"), import("./reel"), import("./rack")]).catch(() => undefined);
    },
    setStageHandler(handler) {
      stageHandler = handler;
    },
    setStageDrag(handler) {
      stageDrag = handler;
      if (!handler) dragged.clear();
    },
    dispose() {
      disposed = true;
      selectedToken++;
      studyToken++;
      cancelAnimationFrame(raf);
      clearTimeout(lostTimer);
      clearTimeout(sharpenTimer);
      clearTimeout(openTimer);
      clearTimeout(ambientTimer);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      wipeTexture?.dispose();
      wipeQuad.geometry.dispose();
      (wipeQuad.material as ShaderMaterial).dispose();
      cancelAnimationFrame(hoverFrame);
      observer.disconnect();
      onSheet(null);
      document.removeEventListener("visibilitychange", visibilityChanged);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("pointerleave", onPointerLeave);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("pointerenter", forgetRect);
      window.removeEventListener("scroll", forgetRect, { capture: true });
      controls.stopListenToKeyEvents();
      controls.dispose();
      selected?.dispose();
      studyCassette?.dispose();
      for (const cassette of retired) cassette.dispose();
      carousel?.dispose();
      table?.dispose();
      for (const module of Object.values(stages)) module.dispose();
      for (const thing of [cardGeo, fieldCardGeo, portraitCardGeo, screwGeo, cardMaterial, screwMaterial, faceGeo, faceMaterial, atlas, fieldLights, studyLights])
        thing.dispose();
      cellTexture.dispose();
      cards.dispose();
      cardScrews.dispose();
      faces.dispose();
      renderer.dispose();
    }
  };
}
